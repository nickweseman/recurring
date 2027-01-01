import { Env } from './env';
import { handleApiRequest } from './api';
import {
  handleAuthorizationServerMetadata,
  handleMcpEndpoint,
  handleOAuthAuthorize,
  handleOAuthRegister,
  handleOAuthToken,
  handleProtectedResourceMetadata,
} from './mcp-server';
import { syncMonarchChunk, syncYahooEmailReceipts } from './mcp-client';
import { runDigest } from './digest';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // OAuth 2.1 Discovery & Endpoints (exempt from bearer auth; /oauth/authorize sits behind Access PIN)
    if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') {
      return handleProtectedResourceMetadata(request, env);
    }
    if (path === '/.well-known/oauth-authorization-server') {
      return handleAuthorizationServerMetadata(request, env);
    }
    if (path === '/oauth/register') {
      return handleOAuthRegister(request, env);
    }
    if (path === '/oauth/authorize') {
      return handleOAuthAuthorize(request, env);
    }
    if (path === '/oauth/token') {
      return handleOAuthToken(request, env);
    }

    // Dual-auth MCP endpoint
    if (path === '/mcp') {
      return handleMcpEndpoint(request, env);
    }

    // REST API for SPA
    if (path.startsWith('/api/')) {
      return handleApiRequest(request, env);
    }

    // Static SPA assets with safe no-cache HTML headers
    const assetResp = await env.ASSETS.fetch(request);
    const contentType = assetResp.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      const headers = new Headers(assetResp.headers);
      headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      return new Response(assetResp.body, { status: assetResp.status, headers });
    }
    return assetResp;
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await syncMonarchChunk(env);
        await syncYahooEmailReceipts(env);
        const now = new Date();
        const isQuarterlyDay = [0, 3, 6, 9].includes(now.getUTCMonth()) && now.getUTCDate() === 1 && now.getUTCHours() < 6;
        await runDigest(env, { quarterly: isQuarterlyDay });
      })()
    );
  },
};
