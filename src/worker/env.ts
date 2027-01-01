export interface EmailSendBinding {
  send(message: {
    from: string | { email: string; name?: string };
    to: string | string[];
    subject: string;
    html?: string;
    text?: string;
    replyTo?: string;
  }): Promise<{ messageId?: string } | void>;
}

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: Ai;
  EMAIL?: EmailSendBinding;
  APP_NAME?: string;
  DEFAULT_TIMEZONE?: string;
  PUBLIC_ORIGIN?: string;
  MONARCH_MCP_URL?: string;
  MONARCH_MCP_TOKEN?: string;
  YAHOO_MCP_URL?: string;
  YAHOO_MCP_TOKEN?: string;
  MCP_BEARER_TOKEN_HASH?: string;
  OAUTH_STATIC_CLIENT_ID?: string;
  OAUTH_STATIC_CLIENT_SECRET_HASH?: string;
  DIGEST_TO_EMAIL?: string;
  DIGEST_FROM_EMAIL?: string;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function pkceS256Challenge(verifier: string): Promise<string> {
  const bytes = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const bin = String.fromCharCode(...new Uint8Array(digest));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ba = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

export function randomToken(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  const bin = String.fromCharCode(...bytes);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getPublicOrigin(request: Request, env: Env): string {
  if (env.PUBLIC_ORIGIN) return env.PUBLIC_ORIGIN.replace(/\/+$/, '');
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

export function jsonResponse(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(headers || {}),
    },
  });
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
