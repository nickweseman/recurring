import {
  constantTimeEqual,
  Env,
  getPublicOrigin,
  jsonResponse,
  pkceS256Challenge,
  randomToken,
  sha256Hex,
  todayIso,
} from './env';
import { listAccounts, listFindings, listSeries, recomputeAll } from './db';
import { buildForecast } from '../engine/forecast';
import { daysBetween } from '../engine/normalize';

const MAX_DCR_CLIENTS = 50;
const DCR_RATE_LIMIT_PER_HOUR = 15;
const ACCESS_TOKEN_TTL_SEC = 3600;
const REFRESH_TOKEN_TTL_SEC = 60 * 60 * 24 * 30;
const AUTH_CODE_TTL_SEC = 300;

export interface AuthContext {
  method: 'bearer' | 'oauth';
  scopes: Set<string>;
  clientId?: string;
}

/**
 * RFC 9728 Protected Resource Metadata
 */
export function handleProtectedResourceMetadata(request: Request, env: Env): Response {
  const origin = getPublicOrigin(request, env);
  return jsonResponse({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: ['recurring:read', 'recurring:write'],
    bearer_methods_supported: ['header'],
  });
}

/**
 * RFC 8414 Authorization Server Metadata
 */
export function handleAuthorizationServerMetadata(request: Request, env: Env): Response {
  const origin = getPublicOrigin(request, env);
  return jsonResponse({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: ['recurring:read', 'recurring:write'],
  });
}

/**
 * RFC 7591 Dynamic Client Registration (rate-limited, capped).
 */
export async function handleOAuthRegister(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405);

  // Rate limit by client IP
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = new Date();
  const hourBucket = now.toISOString().slice(0, 13);
  const rl = await env.DB.prepare('SELECT window_start, count FROM oauth_dcr_rate_limit WHERE ip_key = ?')
    .bind(ip)
    .first<{ window_start: string; count: number }>();

  if (rl && rl.window_start === hourBucket && rl.count >= DCR_RATE_LIMIT_PER_HOUR) {
    return jsonResponse({ error: 'too_many_requests', error_description: 'DCR rate limit exceeded' }, 429);
  }

  const countRow = await env.DB.prepare('SELECT COUNT(*) as c FROM oauth_clients').first<{ c: number }>();
  if ((countRow?.c || 0) >= MAX_DCR_CLIENTS) {
    return jsonResponse({ error: 'server_error', error_description: 'Registered client cap reached' }, 429);
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'invalid_client_metadata' }, 400);
  }

  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u) => typeof u === 'string') : [];
  if (redirectUris.length === 0) {
    return jsonResponse({ error: 'invalid_redirect_uri', error_description: 'At least one redirect_uri is required' }, 400);
  }

  const clientId = `dcr_${randomToken(18)}`;
  const clientName = typeof body.client_name === 'string' ? body.client_name.slice(0, 80) : 'MCP Client';
  const authMethod =
    typeof body.token_endpoint_auth_method === 'string' ? body.token_endpoint_auth_method : 'none';
  const grantTypes = ['authorization_code', 'refresh_token'];

  let clientSecret: string | undefined;
  let clientSecretHash: string | null = null;
  if (authMethod !== 'none') {
    clientSecret = randomToken(32);
    clientSecretHash = await sha256Hex(clientSecret);
  }

  await env.DB.prepare(
    `INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris_json, grant_types_json, token_endpoint_auth_method, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      clientId,
      clientSecretHash,
      clientName,
      JSON.stringify(redirectUris),
      JSON.stringify(grantTypes),
      authMethod,
      now.toISOString()
    )
    .run();

  await env.DB.prepare(
    `INSERT INTO oauth_dcr_rate_limit (ip_key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(ip_key) DO UPDATE SET
       count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
       window_start = excluded.window_start`
  )
    .bind(ip, hourBucket)
    .run();

  return jsonResponse(
    {
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      token_endpoint_auth_method: authMethod,
    },
    201
  );
}

/**
 * OAuth 2.1 Authorization Endpoint (lives behind Cloudflare Access PIN).
 * Requires PKCE S256 and explicit consent with CSRF protection.
 */
export async function handleOAuthAuthorize(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = getPublicOrigin(request, env);

  if (request.method === 'GET') {
    const clientId = url.searchParams.get('client_id') || '';
    const redirectUri = url.searchParams.get('redirect_uri') || '';
    const responseType = url.searchParams.get('response_type') || '';
    const codeChallenge = url.searchParams.get('code_challenge') || '';
    const codeChallengeMethod = url.searchParams.get('code_challenge_method') || '';
    const state = url.searchParams.get('state') || '';
    const requestedScope = url.searchParams.get('scope') || 'recurring:read';
    const resource = url.searchParams.get('resource') || `${origin}/mcp`;

    if (responseType !== 'code') return new Response('Unsupported response_type', { status: 400 });
    if (codeChallengeMethod !== 'S256' || !codeChallenge) {
      return new Response('PKCE S256 is required', { status: 400 });
    }

    const client = await lookupClient(env, clientId, redirectUri);
    if (!client) return new Response('Invalid client_id or redirect_uri', { status: 400 });

    const csrfToken = randomToken(24);
    const wantsWrite = requestedScope.split(/\s+/).includes('recurring:write');

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Approve Recurring Auditor MCP</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; padding:16px; }
  .card { background:#1e293b; border:1px solid #334155; border-radius:14px; padding:24px; max-width:440px; width:100%; }
  h1 { margin:0 0 8px; font-size:20px; }
  p { color:#94a3b8; font-size:14px; line-height:1.5; }
  .scope { background:#0f172a; border:1px solid #334155; border-radius:8px; padding:12px; margin:12px 0; }
  label { display:flex; gap:10px; align-items:flex-start; cursor:pointer; font-size:14px; }
  .actions { display:flex; gap:10px; margin-top:20px; }
  button { flex:1; padding:10px 14px; border-radius:8px; border:0; font-weight:600; cursor:pointer; }
  .approve { background:#38bdf8; color:#0f172a; }
  .deny { background:#334155; color:#e2e8f0; }
</style></head><body>
<div class="card">
  <h1>Approve Recurring Auditor MCP</h1>
  <p><strong>${escapeHtml(client.client_name)}</strong> is requesting access to <code>${escapeHtml(resource)}</code>.</p>
  <form method="POST" action="/oauth/authorize">
    <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
    <input type="hidden" name="client_id" value="${escapeHtml(clientId)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}">
    <input type="hidden" name="code_challenge_method" value="S256">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <input type="hidden" name="resource" value="${escapeHtml(resource)}">
    <div class="scope">
      <label><input type="checkbox" name="scope_read" value="1" checked disabled><span><strong>recurring:read</strong> — List series, forecast, findings, cancel-by dates, search.</span></label>
    </div>
    ${
      wantsWrite
        ? `<div class="scope">
            <label><input type="checkbox" name="scope_write" value="1"><span><strong>recurring:write</strong> — Apply explicit series corrections (opt-in required).</span></label>
           </div>`
        : ''
    }
    <div class="actions">
      <button type="submit" name="decision" value="deny" class="deny">Deny</button>
      <button type="submit" name="decision" value="approve" class="approve">Approve</button>
    </div>
  </form>
</div></body></html>`;

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': `oauth_csrf=${csrfToken}; HttpOnly; SameSite=Lax; Path=/oauth/authorize; Max-Age=600`,
      },
    });
  }

  if (request.method === 'POST') {
    const form = await request.formData();
    const csrfCookie = (request.headers.get('Cookie') || '')
      .split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('oauth_csrf='))
      ?.slice('oauth_csrf='.length);
    const csrfForm = String(form.get('csrf') || '');
    if (!csrfCookie || !csrfForm || !constantTimeEqual(csrfCookie, csrfForm)) {
      return new Response('CSRF verification failed', { status: 403 });
    }

    const clientId = String(form.get('client_id') || '');
    const redirectUri = String(form.get('redirect_uri') || '');
    const codeChallenge = String(form.get('code_challenge') || '');
    const state = String(form.get('state') || '');
    const resource = String(form.get('resource') || `${origin}/mcp`);
    const decision = String(form.get('decision') || 'deny');

    const client = await lookupClient(env, clientId, redirectUri);
    if (!client) return new Response('Invalid client', { status: 400 });

    const redir = new URL(redirectUri);
    if (decision !== 'approve') {
      redir.searchParams.set('error', 'access_denied');
      if (state) redir.searchParams.set('state', state);
      return Response.redirect(redir.toString(), 302);
    }

    const scopes = ['recurring:read'];
    if (form.get('scope_write') === '1') scopes.push('recurring:write');

    const rawCode = randomToken(32);
    const codeHash = await sha256Hex(rawCode);
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_SEC * 1000).toISOString();

    await env.DB.prepare(
      `INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, code_challenge_method, scope, resource, expires_at, used, created_at)
       VALUES (?, ?, ?, ?, 'S256', ?, ?, ?, 0, ?)`
    )
      .bind(codeHash, clientId, redirectUri, codeChallenge, scopes.join(' '), resource, expiresAt, new Date().toISOString())
      .run();

    redir.searchParams.set('code', rawCode);
    if (state) redir.searchParams.set('state', state);
    return Response.redirect(redir.toString(), 302);
  }

  return jsonResponse({ error: 'method_not_allowed' }, 405);
}

/**
 * OAuth 2.1 Token Endpoint (authorization_code with PKCE S256 + rotating refresh_token with reuse revocation).
 */
export async function handleOAuthToken(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405);

  const contentType = request.headers.get('content-type') || '';
  let params: URLSearchParams;
  if (contentType.includes('application/x-www-form-urlencoded')) {
    params = new URLSearchParams(await request.text());
  } else {
    const json = (await request.json().catch(() => ({}))) as Record<string, string>;
    params = new URLSearchParams(json);
  }

  const grantType = params.get('grant_type') || '';
  let clientId = params.get('client_id') || '';
  let clientSecret = params.get('client_secret') || '';

  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Basic ')) {
    const decoded = atob(authHeader.slice(6));
    const idx = decoded.indexOf(':');
    if (idx > 0) {
      clientId = decoded.slice(0, idx);
      clientSecret = decoded.slice(idx + 1);
    }
  }

  const origin = getPublicOrigin(request, env);
  const audience = `${origin}/mcp`;

  if (grantType === 'authorization_code') {
    const code = params.get('code') || '';
    const codeVerifier = params.get('code_verifier') || '';
    const redirectUri = params.get('redirect_uri') || '';
    if (!code || !codeVerifier) {
      return jsonResponse({ error: 'invalid_request', error_description: 'code and code_verifier required' }, 400);
    }

    const codeHash = await sha256Hex(code);
    const row = await env.DB.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?')
      .bind(codeHash)
      .first<Record<string, unknown>>();

    if (!row || Number(row.used) === 1 || String(row.expires_at) < new Date().toISOString()) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'Code invalid or expired' }, 400);
    }
    if (clientId && String(row.client_id) !== clientId) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'client_id mismatch' }, 400);
    }
    if (redirectUri && String(row.redirect_uri) !== redirectUri) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, 400);
    }

    // Verify PKCE S256
    const computedChallenge = await pkceS256Challenge(codeVerifier);
    if (!constantTimeEqual(computedChallenge, String(row.code_challenge))) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'PKCE S256 verification failed' }, 400);
    }

    // Verify static client secret if configured
    if (!(await verifyClientSecretIfRequired(env, String(row.client_id), clientSecret))) {
      return jsonResponse({ error: 'invalid_client' }, 401);
    }

    await env.DB.prepare('UPDATE oauth_codes SET used = 1 WHERE code_hash = ?').bind(codeHash).run();

    const familyId = `fam_${randomToken(12)}`;
    return issueTokenPair(env, String(row.client_id), String(row.scope), String(row.resource || audience), familyId);
  }

  if (grantType === 'refresh_token') {
    const refreshToken = params.get('refresh_token') || '';
    if (!refreshToken) return jsonResponse({ error: 'invalid_request' }, 400);

    const refreshHash = await sha256Hex(refreshToken);
    const row = await env.DB.prepare(
      "SELECT * FROM oauth_tokens WHERE token_hash = ? AND token_type = 'refresh'"
    )
      .bind(refreshHash)
      .first<Record<string, unknown>>();

    if (!row) return jsonResponse({ error: 'invalid_grant' }, 400);

    // Refresh token reuse detection -> revoke entire token family!
    if (Number(row.revoked) === 1 || row.rotated_to_hash) {
      await env.DB.prepare('UPDATE oauth_tokens SET revoked = 1 WHERE family_id = ?')
        .bind(String(row.family_id))
        .run();
      return jsonResponse({ error: 'invalid_grant', error_description: 'Refresh token reuse detected; family revoked' }, 400);
    }

    if (String(row.expires_at) < new Date().toISOString()) {
      return jsonResponse({ error: 'invalid_grant', error_description: 'Refresh token expired' }, 400);
    }

    const pair = await issueTokenPair(
      env,
      String(row.client_id),
      String(row.scope),
      String(row.audience || audience),
      String(row.family_id),
      refreshHash
    );
    return pair;
  }

  return jsonResponse({ error: 'unsupported_grant_type' }, 400);
}

async function issueTokenPair(
  env: Env,
  clientId: string,
  scope: string,
  audience: string,
  familyId: string,
  previousRefreshHash?: string
): Promise<Response> {
  const accessToken = `ra_at_${randomToken(32)}`;
  const refreshToken = `ra_rt_${randomToken(32)}`;
  const accessHash = await sha256Hex(accessToken);
  const refreshHash = await sha256Hex(refreshToken);
  const now = new Date();
  const accessExp = new Date(now.getTime() + ACCESS_TOKEN_TTL_SEC * 1000).toISOString();
  const refreshExp = new Date(now.getTime() + REFRESH_TOKEN_TTL_SEC * 1000).toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO oauth_tokens (token_hash, token_type, family_id, client_id, scope, audience, expires_at, revoked, created_at)
       VALUES (?, 'access', ?, ?, ?, ?, ?, 0, ?)`
    ).bind(accessHash, familyId, clientId, scope, audience, accessExp, now.toISOString()),
    env.DB.prepare(
      `INSERT INTO oauth_tokens (token_hash, token_type, family_id, client_id, scope, audience, expires_at, revoked, created_at)
       VALUES (?, 'refresh', ?, ?, ?, ?, ?, 0, ?)`
    ).bind(refreshHash, familyId, clientId, scope, audience, refreshExp, now.toISOString()),
    ...(previousRefreshHash
      ? [
          env.DB.prepare('UPDATE oauth_tokens SET revoked = 1, rotated_to_hash = ? WHERE token_hash = ?').bind(
            refreshHash,
            previousRefreshHash
          ),
        ]
      : []),
  ]);

  return jsonResponse({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_SEC,
    refresh_token: refreshToken,
    scope,
  });
}

async function lookupClient(
  env: Env,
  clientId: string,
  redirectUri: string
): Promise<{ client_id: string; client_name: string } | null> {
  if (env.OAUTH_STATIC_CLIENT_ID && clientId === env.OAUTH_STATIC_CLIENT_ID) {
    return { client_id: clientId, client_name: 'Configured OAuth Client' };
  }
  const row = await env.DB.prepare('SELECT client_id, client_name, redirect_uris_json FROM oauth_clients WHERE client_id = ?')
    .bind(clientId)
    .first<{ client_id: string; client_name: string; redirect_uris_json: string }>();
  if (!row) return null;
  const uris = JSON.parse(row.redirect_uris_json) as string[];
  if (!uris.includes(redirectUri)) return null;
  return { client_id: row.client_id, client_name: row.client_name };
}

async function verifyClientSecretIfRequired(env: Env, clientId: string, secret: string): Promise<boolean> {
  if (env.OAUTH_STATIC_CLIENT_ID && clientId === env.OAUTH_STATIC_CLIENT_ID && env.OAUTH_STATIC_CLIENT_SECRET_HASH) {
    if (!secret) return false;
    return constantTimeEqual(await sha256Hex(secret), env.OAUTH_STATIC_CLIENT_SECRET_HASH);
  }
  const row = await env.DB.prepare('SELECT client_secret_hash FROM oauth_clients WHERE client_id = ?')
    .bind(clientId)
    .first<{ client_secret_hash: string | null }>();
  if (!row || !row.client_secret_hash) return true;
  if (!secret) return false;
  return constantTimeEqual(await sha256Hex(secret), row.client_secret_hash);
}

/**
 * Dual-auth verifier for /mcp: static bearer token OR OAuth 2.1 access token with audience + scope check.
 */
export async function authenticateMcpRequest(request: Request, env: Env): Promise<AuthContext | null> {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;

  const tokenHash = await sha256Hex(token);

  // 1. Static bearer token (constant-time comparison against stored SHA-256 hash)
  if (env.MCP_BEARER_TOKEN_HASH && constantTimeEqual(tokenHash, env.MCP_BEARER_TOKEN_HASH.toLowerCase())) {
    return {
      method: 'bearer',
      scopes: new Set(['recurring:read', 'recurring:write']),
    };
  }

  // 2. OAuth 2.1 access token (must be unrevoked, unexpired, and match resource audience)
  const expectedAud = `${getPublicOrigin(request, env)}/mcp`;
  const row = await env.DB.prepare(
    "SELECT client_id, scope, audience, expires_at, revoked FROM oauth_tokens WHERE token_hash = ? AND token_type = 'access'"
  )
    .bind(tokenHash)
    .first<{ client_id: string; scope: string; audience: string; expires_at: string; revoked: number }>();

  if (!row) return null;
  if (row.revoked === 1) return null;
  if (row.expires_at < new Date().toISOString()) return null;
  if (row.audience !== expectedAud) return null;

  return {
    method: 'oauth',
    clientId: row.client_id,
    scopes: new Set(row.scope.split(/\s+/).filter(Boolean)),
  };
}

const MCP_TOOLS = [
  {
    name: 'list_series',
    description: 'List detected recurring series (filterable by status, cadence, type, owner_tag).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        series_type: { type: 'string' },
        owner_tag: { type: 'string' },
      },
    },
  },
  {
    name: 'get_series',
    description: 'Get detailed information for a single recurring series by ID.',
    inputSchema: { type: 'object', properties: { series_id: { type: 'string' } }, required: ['series_id'] },
  },
  {
    name: 'forecast',
    description: 'Return upcoming expected recurring outflows over the next N days (default 90).',
    inputSchema: { type: 'object', properties: { days: { type: 'number' } } },
  },
  {
    name: 'findings',
    description: 'List open recurring auditor findings (price increases, duplicates, overdue, cancel-by, moved card).',
    inputSchema: { type: 'object', properties: { status: { type: 'string' } } },
  },
  {
    name: 'cancel_by_upcoming',
    description: 'List upcoming cancel-by deadlines within the next N days (default 30).',
    inputSchema: { type: 'object', properties: { days: { type: 'number' } } },
  },
  {
    name: 'search',
    description: 'Search recurring series by merchant name, category, or notes.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'apply_correction',
    description: 'Apply an explicit user correction to a series (requires recurring:write scope).',
    inputSchema: {
      type: 'object',
      properties: {
        series_id: { type: 'string' },
        action: { type: 'string', enum: ['dismiss', 'cancel', 'confirm', 'rename', 'owner', 'tax', 'notes'] },
        payload: { type: 'object' },
      },
      required: ['series_id', 'action'],
    },
  },
];

export async function handleMcpEndpoint(request: Request, env: Env): Promise<Response> {
  const origin = getPublicOrigin(request, env);
  const wwwAuth = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;

  if (request.method === 'DELETE') {
    return new Response(null, { status: 204 });
  }

  if (request.method === 'GET') {
    return jsonResponse(
      { error: 'method_not_allowed', message: 'Use POST for JSON-RPC MCP requests' },
      405,
      { 'WWW-Authenticate': wwwAuth }
    );
  }

  const auth = await authenticateMcpRequest(request, env);
  if (!auth) {
    return jsonResponse({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': wwwAuth });
  }

  let rpc: { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> };
  try {
    rpc = (await request.json()) as typeof rpc;
  } catch {
    return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }

  // JSON-RPC notifications (e.g., notifications/initialized) must return 202 Accepted per MCP Streamable HTTP spec
  if (rpc.method?.startsWith('notifications/') || (rpc.id === undefined && rpc.method)) {
    return new Response(null, { status: 202 });
  }

  const id = rpc.id ?? null;

  if (rpc.method === 'ping') {
    return jsonResponse({ jsonrpc: '2.0', id, result: {} });
  }

  if (rpc.method === 'initialize') {
    const requestedVersion =
      typeof rpc.params?.protocolVersion === 'string' ? rpc.params.protocolVersion : '2025-03-26';
    return jsonResponse({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requestedVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'recurring-auditor-mcp', version: '1.0.0' },
      },
    });
  }

  if (rpc.method === 'tools/list') {
    return jsonResponse({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
  }

  if (rpc.method === 'tools/call') {
    const toolName = String(rpc.params?.name || '');
    const args = (rpc.params?.arguments || {}) as Record<string, unknown>;

    if (toolName === 'apply_correction') {
      if (!auth.scopes.has('recurring:write')) {
        return jsonResponse(
          {
            jsonrpc: '2.0',
            id,
            error: { code: -32003, message: 'Insufficient scope: recurring:write required' },
          },
          403
        );
      }
      const seriesId = String(args.series_id || '');
      const action = String(args.action || '');
      const allSeries = await listSeries(env.DB);
      const target = allSeries.find((s) => s.id === seriesId);
      if (!target) {
        return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Series not found' } }, 404);
      }
      await env.DB.prepare(
        `INSERT INTO series_corrections (id, series_id, merchant_key, account_id, action, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          `cor_${crypto.randomUUID().slice(0, 12)}`,
          target.id,
          target.merchant_key,
          target.account_id,
          action,
          JSON.stringify(args.payload || {}),
          new Date().toISOString()
        )
        .run();
      await recomputeAll(env.DB);
      return jsonResponse({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, series_id: seriesId, action }) }] },
      });
    }

    if (!auth.scopes.has('recurring:read')) {
      return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32003, message: 'Insufficient scope' } }, 403);
    }

    const asOf = todayIso();
    let payload: unknown;

    if (toolName === 'list_series') {
      let list = await listSeries(env.DB);
      if (args.status) list = list.filter((s) => s.status === args.status);
      if (args.series_type) list = list.filter((s) => s.series_type === args.series_type);
      if (args.owner_tag) list = list.filter((s) => s.owner_tag === args.owner_tag);
      payload = { count: list.length, series: list };
    } else if (toolName === 'get_series') {
      const list = await listSeries(env.DB);
      payload = list.find((s) => s.id === args.series_id) || null;
    } else if (toolName === 'forecast') {
      const [accounts, series] = await Promise.all([listAccounts(env.DB), listSeries(env.DB)]);
      payload = buildForecast(accounts, series, asOf, Number(args.days || 90));
    } else if (toolName === 'findings') {
      payload = await listFindings(env.DB, args.status ? String(args.status) : 'open');
    } else if (toolName === 'cancel_by_upcoming') {
      const horizon = Number(args.days || 30);
      const list = await listSeries(env.DB);
      payload = list
        .filter((s) => (s.status === 'active' || s.status === 'review' || s.status === 'predicted_from_email') && s.series_type === 'expense')
        .filter((s) => {
          const d = daysBetween(asOf, s.cancel_by_date);
          return d >= 0 && d <= horizon;
        })
        .sort((a, b) => a.cancel_by_date.localeCompare(b.cancel_by_date));
    } else if (toolName === 'search') {
      const q = String(args.query || '').toLowerCase();
      const list = await listSeries(env.DB);
      payload = list.filter((s) =>
        `${s.display_name} ${s.merchant_key} ${s.category_inferred || ''} ${s.notes || ''}`.toLowerCase().includes(q)
      );
    } else {
      return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${toolName}` } }, 404);
    }

    return jsonResponse({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
    });
  }

  return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }, 404);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
