import { describe, it, expect } from 'vitest';
import worker from '../src/worker/index';
import { Env, pkceS256Challenge, sha256Hex } from '../src/worker/env';

/**
 * Minimal in-memory D1 mock supporting the exact OAuth & MCP queries for unit tests.
 */
function createMockDb(): D1Database {
  const clients = new Map<string, Record<string, unknown>>();
  const codes = new Map<string, Record<string, unknown>>();
  const tokens = new Map<string, Record<string, unknown>>();
  const rl = new Map<string, { window_start: string; count: number }>();

  const makeStmt = (sql: string, binds: unknown[] = []) => {
    const stmt = {
      bind(...args: unknown[]) {
        return makeStmt(sql, args);
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        if (sql.includes('FROM oauth_dcr_rate_limit')) {
          return (rl.get(String(binds[0])) as T) || null;
        }
        if (sql.includes('SELECT COUNT(*) as c FROM oauth_clients')) {
          return { c: clients.size } as T;
        }
        if (sql.includes('FROM oauth_clients WHERE client_id')) {
          return (clients.get(String(binds[0])) as T) || null;
        }
        if (sql.includes('FROM oauth_codes WHERE code_hash')) {
          return (codes.get(String(binds[0])) as T) || null;
        }
        if (sql.includes('FROM oauth_tokens WHERE token_hash')) {
          const row = tokens.get(String(binds[0]));
          if (!row) return null;
          if (sql.includes("token_type = 'access'") && row.token_type !== 'access') return null;
          if (sql.includes("token_type = 'refresh'") && row.token_type !== 'refresh') return null;
          return row as T;
        }
        return null;
      },
      async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
        return { results: [] };
      },
      async run() {
        if (sql.includes('INSERT INTO oauth_clients')) {
          clients.set(String(binds[0]), {
            client_id: binds[0],
            client_secret_hash: binds[1],
            client_name: binds[2],
            redirect_uris_json: binds[3],
            grant_types_json: binds[4],
            token_endpoint_auth_method: binds[5],
            created_at: binds[6],
          });
        } else if (sql.includes('INSERT INTO oauth_dcr_rate_limit')) {
          const key = String(binds[0]);
          const win = String(binds[1]);
          const cur = rl.get(key);
          rl.set(key, { window_start: win, count: cur && cur.window_start === win ? cur.count + 1 : 1 });
        } else if (sql.includes('INSERT INTO oauth_codes')) {
          codes.set(String(binds[0]), {
            code_hash: binds[0],
            client_id: binds[1],
            redirect_uri: binds[2],
            code_challenge: binds[3],
            code_challenge_method: 'S256',
            scope: binds[4],
            resource: binds[5],
            expires_at: binds[6],
            used: 0,
            created_at: binds[7],
          });
        } else if (sql.includes('UPDATE oauth_codes SET used = 1')) {
          const c = codes.get(String(binds[0]));
          if (c) c.used = 1;
        } else if (sql.includes('INSERT INTO oauth_tokens')) {
          const type = sql.includes("'access'") ? 'access' : 'refresh';
          tokens.set(String(binds[0]), {
            token_hash: binds[0],
            token_type: type,
            family_id: binds[1],
            client_id: binds[2],
            scope: binds[3],
            audience: binds[4],
            expires_at: binds[5],
            revoked: 0,
            rotated_to_hash: null,
            created_at: binds[6],
          });
        } else if (sql.includes('UPDATE oauth_tokens SET revoked = 1, rotated_to_hash')) {
          const t = tokens.get(String(binds[1]));
          if (t) {
            t.revoked = 1;
            t.rotated_to_hash = binds[0];
          }
        } else if (sql.includes('UPDATE oauth_tokens SET revoked = 1 WHERE family_id')) {
          for (const t of tokens.values()) {
            if (t.family_id === binds[0]) t.revoked = 1;
          }
        }
        return { success: true };
      },
    };
    return stmt;
  };

  return {
    prepare: (sql: string) => makeStmt(sql),
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

describe('Dual-Auth MCP Server & OAuth 2.1', () => {
  const origin = 'https://recurring.example.com';

  async function makeEnv(): Promise<{ env: Env; staticBearer: string }> {
    const staticBearer = 'test-static-bearer-secret-value-12345';
    const hash = await sha256Hex(staticBearer);
    const env: Env = {
      DB: createMockDb(),
      ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
      PUBLIC_ORIGIN: origin,
      MCP_BEARER_TOKEN_HASH: hash,
    };
    return { env, staticBearer };
  }

  it('returns 401 with resource_metadata on unauthenticated /mcp', async () => {
    const { env } = await makeEnv();
    const res = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain(`${origin}/.well-known/oauth-protected-resource`);
  });

  it('accepts static bearer token unchanged', async () => {
    const { env, staticBearer } = await makeEnv();
    const res = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staticBearer}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { result: { tools: Array<{ name: string }> } };
    expect(data.result.tools.some((t) => t.name === 'list_series')).toBe(true);
  });

  it('runs full OAuth 2.1 flow (discovery -> DCR -> PKCE S256 authorize -> token -> /mcp -> scope & refresh reuse revocation)', async () => {
    const { env } = await makeEnv();

    // 1. Discovery
    const prm = await worker.fetch(new Request(`${origin}/.well-known/oauth-protected-resource`), env);
    expect(prm.status).toBe(200);
    const prmJson = (await prm.json()) as { resource: string; authorization_servers: string[] };
    expect(prmJson.resource).toBe(`${origin}/mcp`);

    // 2. DCR
    const reg = await worker.fetch(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Test Gemini Client',
          redirect_uris: ['https://client.example.com/callback'],
          token_endpoint_auth_method: 'none',
        }),
      }),
      env
    );
    expect(reg.status).toBe(201);
    const client = (await reg.json()) as { client_id: string };

    // 3. Reject missing/plain PKCE
    const badAuth = await worker.fetch(
      new Request(
        `${origin}/oauth/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=https://client.example.com/callback&code_challenge=abc&code_challenge_method=plain`
      ),
      env
    );
    expect(badAuth.status).toBe(400);

    // 4. GET consent page with PKCE S256
    const verifier = 'verifier-secret-string-0123456789abcdef0123456789';
    const challenge = await pkceS256Challenge(verifier);
    const authGet = await worker.fetch(
      new Request(
        `${origin}/oauth/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=https://client.example.com/callback&code_challenge=${challenge}&code_challenge_method=S256&scope=recurring:read&state=xyz`
      ),
      env
    );
    expect(authGet.status).toBe(200);
    const cookie = authGet.headers.get('Set-Cookie') || '';
    const csrf = cookie.match(/oauth_csrf=([^;]+)/)?.[1] || '';
    expect(csrf.length).toBeGreaterThan(10);

    // 5. POST consent approve
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('client_id', client.client_id);
    form.set('redirect_uri', 'https://client.example.com/callback');
    form.set('code_challenge', challenge);
    form.set('state', 'xyz');
    form.set('resource', `${origin}/mcp`);
    form.set('decision', 'approve');
    const authPost = await worker.fetch(
      new Request(`${origin}/oauth/authorize`, {
        method: 'POST',
        headers: { Cookie: `oauth_csrf=${csrf}` },
        body: form,
      }),
      env
    );
    expect(authPost.status).toBe(302);
    const loc = new URL(authPost.headers.get('Location')!);
    const code = loc.searchParams.get('code')!;
    expect(code).toBeTruthy();

    // 6. Exchange code for tokens with PKCE S256
    const tokRes = await worker.fetch(
      new Request(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          client_id: client.client_id,
          redirect_uri: 'https://client.example.com/callback',
        }),
      }),
      env
    );
    expect(tokRes.status).toBe(200);
    const tok = (await tokRes.json()) as { access_token: string; refresh_token: string; scope: string };
    expect(tok.scope).toBe('recurring:read');

    // 7. Read tool succeeds
    const readRes = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_series', arguments: {} } }),
      }),
      env
    );
    expect(readRes.status).toBe(200);

    // 8. Write tool rejected with 403 for read-only token
    const writeRes = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.access_token}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'apply_correction', arguments: { series_id: 's1', action: 'dismiss' } },
        }),
      }),
      env
    );
    expect(writeRes.status).toBe(403);

    // 9. Refresh rotates token; reusing old refresh token revokes the whole family
    const ref1 = await worker.fetch(
      new Request(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token }),
      }),
      env
    );
    expect(ref1.status).toBe(200);
    const ref1Json = (await ref1.json()) as { access_token: string };

    // Reuse old refresh token -> fails & revokes family
    const reuse = await worker.fetch(
      new Request(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token }),
      }),
      env
    );
    expect(reuse.status).toBe(400);

    // Newly rotated access token from same family is now revoked -> 401
    const afterRevoke = await worker.fetch(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ref1Json.access_token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
      }),
      env
    );
    expect(afterRevoke.status).toBe(401);
  });
});
