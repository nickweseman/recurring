import { Account, Transaction } from '../engine/types';
import { addDays, normalizeMerchant, round2 } from '../engine/normalize';
import { Env, todayIso } from './env';
import { recomputeAll, upsertAccounts, upsertTransactions } from './db';

interface JsonRpcResponse {
  jsonrpc: string;
  id?: string | number;
  result?: unknown;
  error?: { code: number; message: string };
}

interface UpstreamMcpSession {
  url: string;
  bearerToken: string;
  sessionId?: string | null;
}

async function rawMcpPost(
  session: UpstreamMcpSession,
  payload: Record<string, unknown>
): Promise<{ status: number; sessionId: string | null; data: JsonRpcResponse | null; rawText: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${session.bearerToken}`,
  };
  if (session.sessionId) {
    headers['Mcp-Session-Id'] = session.sessionId;
  }

  const resp = await fetch(session.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const newSessionId = resp.headers.get('mcp-session-id') || resp.headers.get('Mcp-Session-Id');
  const contentType = resp.headers.get('content-type') || '';
  const rawText = await resp.text();

  if (!resp.ok) {
    return { status: resp.status, sessionId: newSessionId, data: null, rawText };
  }

  if (!rawText.trim()) {
    return { status: resp.status, sessionId: newSessionId, data: null, rawText };
  }

  if (contentType.includes('text/event-stream') || rawText.includes('\ndata:') || rawText.startsWith('event:') || rawText.startsWith('data:')) {
    const dataLine = rawText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('data:'))
      .pop();
    if (!dataLine) {
      return { status: resp.status, sessionId: newSessionId, data: null, rawText };
    }
    return {
      status: resp.status,
      sessionId: newSessionId,
      data: JSON.parse(dataLine.slice(5).trim()) as JsonRpcResponse,
      rawText,
    };
  }

  return {
    status: resp.status,
    sessionId: newSessionId,
    data: JSON.parse(rawText) as JsonRpcResponse,
    rawText,
  };
}

async function openUpstreamSession(url: string, bearerToken: string): Promise<UpstreamMcpSession> {
  const session: UpstreamMcpSession = { url, bearerToken, sessionId: null };
  const initRes = await rawMcpPost(session, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'recurring-auditor', version: '1.0.0' },
    },
  });

  if (initRes.status >= 400) {
    throw new Error(
      `Upstream MCP HTTP ${initRes.status} on initialize from ${new URL(url).host}: ${initRes.rawText.slice(0, 200)}`
    );
  }
  if (initRes.data?.error) {
    throw new Error(`Upstream MCP initialize error: ${initRes.data.error.message}`);
  }
  if (initRes.sessionId) {
    session.sessionId = initRes.sessionId;
  }

  // Best-effort notifications/initialized (some servers expect it before tools/list)
  await rawMcpPost(session, {
    jsonrpc: '2.0',
    method: 'notifications/initialized',
    params: {},
  }).catch(() => undefined);

  return session;
}

async function callUpstreamMcp(
  url: string,
  bearerToken: string,
  method: string,
  params?: Record<string, unknown>,
  existingSession?: UpstreamMcpSession
): Promise<unknown> {
  const session = existingSession || (await openUpstreamSession(url, bearerToken));
  const res = await rawMcpPost(session, {
    jsonrpc: '2.0',
    id: Date.now(),
    method,
    params: params || {},
  });

  if (res.status >= 400) {
    throw new Error(
      `Upstream MCP HTTP ${res.status} on ${method} from ${new URL(url).host}: ${res.rawText.slice(0, 200)}`
    );
  }
  if (res.data?.error) {
    throw new Error(res.data.error.message);
  }
  return res.data?.result;
}

function extractMcpToolPayload(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const r = result as { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown };
  if (r.structuredContent) return r.structuredContent;
  const firstText = r.content?.find((c) => c.type === 'text' && c.text)?.text;
  if (firstText) {
    try {
      return JSON.parse(firstText);
    } catch {
      return firstText;
    }
  }
  return result;
}

export interface MonarchSchemaInspection {
  reachable: boolean;
  tools: string[];
  accountsTool: string | null;
  transactionsTool: string | null;
  notes: string[];
}

export async function inspectMonarchSchema(env: Env): Promise<MonarchSchemaInspection> {
  if (!env.MONARCH_MCP_URL || !env.MONARCH_MCP_TOKEN) {
    return {
      reachable: false,
      tools: [],
      accountsTool: null,
      transactionsTool: null,
      notes: ['MONARCH_MCP_URL or MONARCH_MCP_TOKEN not configured yet.'],
    };
  }
  try {
    const res = (await callUpstreamMcp(env.MONARCH_MCP_URL, env.MONARCH_MCP_TOKEN, 'tools/list')) as {
      tools?: Array<{ name: string }>;
    };
    const tools = (res?.tools || []).map((t) => t.name);
    const accountsTool = tools.find((t) => /account/i.test(t) && /list|get/i.test(t)) || tools.find((t) => /account/i.test(t)) || null;
    const transactionsTool = tools.find((t) => /transaction/i.test(t) && /list|get|search/i.test(t)) || tools.find((t) => /transaction/i.test(t)) || null;
    return {
      reachable: true,
      tools,
      accountsTool,
      transactionsTool,
      notes: [
        accountsTool ? `Using accounts tool: ${accountsTool}` : 'No accounts tool matched automatically',
        transactionsTool ? `Using transactions tool: ${transactionsTool}` : 'No transactions tool matched automatically',
      ],
    };
  } catch (err) {
    return {
      reachable: false,
      tools: [],
      accountsTool: null,
      transactionsTool: null,
      notes: [`Monarch MCP unreachable: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
}

export interface SyncRunResult {
  source: 'monarch' | 'yahoo';
  status: 'ok' | 'degraded' | 'unconfigured';
  accountsSynced?: number;
  transactionsSynced?: number;
  emailsParsed?: number;
  hasMoreChunks?: boolean;
  message: string;
}

/**
 * Chunked, cursor-based sync from Monarch MCP (default 90-day chunks over 18 months).
 * Degrades honestly when PC is asleep/unreachable without corrupting D1.
 */
export async function syncMonarchChunk(env: Env, options?: { fullReset?: boolean }): Promise<SyncRunResult> {
  const now = new Date().toISOString();
  if (!env.MONARCH_MCP_URL || !env.MONARCH_MCP_TOKEN) {
    return {
      source: 'monarch',
      status: 'unconfigured',
      message: 'MONARCH_MCP_URL or MONARCH_MCP_TOKEN secret is not set. Using local D1 cache.',
    };
  }

  await env.DB.prepare(
    `INSERT INTO sync_state (source, status, last_attempt_at, updated_at)
     VALUES ('monarch', 'running', ?, ?)
     ON CONFLICT(source) DO UPDATE SET status='running', last_attempt_at=excluded.last_attempt_at, updated_at=excluded.updated_at`
  )
    .bind(now, now)
    .run();

  try {
    const session = await openUpstreamSession(env.MONARCH_MCP_URL, env.MONARCH_MCP_TOKEN);
    const listRes = (await callUpstreamMcp(env.MONARCH_MCP_URL, env.MONARCH_MCP_TOKEN, 'tools/list', {}, session)) as {
      tools?: Array<{ name: string }>;
    };
    const tools = (listRes?.tools || []).map((t) => t.name);
    const accountsTool =
      tools.find((t) => /account/i.test(t) && /list|get/i.test(t)) || tools.find((t) => /account/i.test(t)) || null;
    const transactionsTool =
      tools.find((t) => /transaction/i.test(t) && /list|get|search/i.test(t)) ||
      tools.find((t) => /transaction/i.test(t)) ||
      null;
    if (!accountsTool || !transactionsTool) {
      throw new Error(`Missing expected tools on Monarch MCP. Found: ${tools.join(', ') || 'none'}`);
    }

    // 1. Fetch accounts
    const rawAccRes = await callUpstreamMcp(
      env.MONARCH_MCP_URL,
      env.MONARCH_MCP_TOKEN,
      'tools/call',
      { name: accountsTool, arguments: {} },
      session
    );
    const accPayload = extractMcpToolPayload(rawAccRes);
    const rawAccounts = Array.isArray(accPayload)
      ? accPayload
      : Array.isArray((accPayload as Record<string, unknown>)?.accounts)
        ? ((accPayload as Record<string, unknown>).accounts as Record<string, unknown>[])
        : [];

    const mappedAccounts: Account[] = rawAccounts.map((a: Record<string, unknown>) => {
      const rawType = String(a.type || a.accountType || 'other').toLowerCase();
      let type: Account['type'] = 'other';
      if (rawType.includes('check')) type = 'checking';
      else if (rawType.includes('sav')) type = 'savings';
      else if (rawType.includes('credit')) type = 'credit';
      else if (rawType.includes('loan') || rawType.includes('mortgage')) type = 'loan';
      else if (rawType.includes('invest') || rawType.includes('broker')) type = 'investment';

      return {
        id: String(a.id || a.accountId),
        name: String(a.displayName || a.name || 'Account'),
        institution: (a.institutionName as string) || ((a.institution as Record<string, unknown>)?.name as string) || null,
        type,
        subtype: (a.subtype as string) || null,
        mask: (a.mask as string) || null,
        current_balance: typeof a.currentBalance === 'number' ? a.currentBalance : typeof a.balance === 'number' ? a.balance : null,
        currency: String(a.currency || 'USD'),
        is_active: a.isHidden ? false : true,
        last_synced_at: String(a.updatedAt || a.lastSyncedAt || a.syncUpdatedAt || now),
        last_transaction_date: (a.lastTransactionDate as string) || null,
      };
    });

    if (mappedAccounts.length > 0) {
      await upsertAccounts(env.DB, mappedAccounts);
    }

    // 2. Determine chunk window (90-day chunks going back 18 months)
    const stateRow = await env.DB.prepare("SELECT cursor_json FROM sync_state WHERE source = 'monarch'").first<{
      cursor_json: string | null;
    }>();
    const today = todayIso();
    const oldestTarget = addDays(today, -545); // ~18 months
    let cursor = { nextEndDate: today, backfillComplete: false };
    if (!options?.fullReset && stateRow?.cursor_json) {
      try {
        cursor = JSON.parse(stateRow.cursor_json);
      } catch {
        // reset
      }
    }

    const endDate = cursor.backfillComplete ? today : cursor.nextEndDate;
    const startDate = cursor.backfillComplete ? addDays(today, -35) : addDays(endDate, -90);
    const clampedStart = startDate < oldestTarget ? oldestTarget : startDate;

    const rawTxRes = await callUpstreamMcp(
      env.MONARCH_MCP_URL,
      env.MONARCH_MCP_TOKEN,
      'tools/call',
      {
        name: transactionsTool,
        arguments: {
          start_date: clampedStart,
          end_date: endDate,
          limit: 1000,
        },
      },
      session
    );
    const txPayload = extractMcpToolPayload(rawTxRes);
    const rawTxs = Array.isArray(txPayload)
      ? txPayload
      : Array.isArray((txPayload as Record<string, unknown>)?.transactions)
        ? ((txPayload as Record<string, unknown>).transactions as Record<string, unknown>[])
        : [];

    const mappedTxs: Transaction[] = rawTxs
      .filter((t: Record<string, unknown>) => t.id && (t.date || t.transactionDate))
      .map((t: Record<string, unknown>) => {
        const merchantRaw = String(
          (t.merchant as Record<string, unknown>)?.name || t.merchantName || t.plaidName || t.description || 'Unknown'
        );
        return {
          id: String(t.id),
          account_id: String((t.account as Record<string, unknown>)?.id || t.accountId || 'unknown'),
          date: String(t.date || t.transactionDate).slice(0, 10),
          amount: Number(t.amount || 0),
          merchant_raw: merchantRaw,
          merchant_normalized: normalizeMerchant(merchantRaw).key,
          category: String((t.category as Record<string, unknown>)?.name || t.categoryName || '') || null,
          is_pending: Boolean(t.pending || t.isPending),
          is_transfer: Boolean(t.isTransfer),
          notes: (t.notes as string) || null,
        };
      });

    if (mappedTxs.length > 0) {
      await upsertTransactions(env.DB, mappedTxs);
    }

    const backfillDone = cursor.backfillComplete || clampedStart <= oldestTarget;
    const nextCursor = {
      nextEndDate: backfillDone ? today : addDays(clampedStart, -1),
      backfillComplete: backfillDone,
    };

    await env.DB.prepare(
      `UPDATE sync_state
       SET status='ok', cursor_json=?, last_success_at=?, last_error=NULL,
           accounts_synced=?, transactions_synced=transactions_synced + ?, updated_at=?
       WHERE source='monarch'`
    )
      .bind(JSON.stringify(nextCursor), now, mappedAccounts.length, mappedTxs.length, now)
      .run();

    await recomputeAll(env.DB, today);

    return {
      source: 'monarch',
      status: 'ok',
      accountsSynced: mappedAccounts.length,
      transactionsSynced: mappedTxs.length,
      hasMoreChunks: !backfillDone,
      message: `Synced ${mappedAccounts.length} accounts and ${mappedTxs.length} transactions (${clampedStart} to ${endDate}).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await env.DB.prepare(
      `UPDATE sync_state SET status='degraded', last_error=?, updated_at=? WHERE source='monarch'`
    )
      .bind(msg, now)
      .run();
    return {
      source: 'monarch',
      status: 'degraded',
      message: `Monarch sync degraded (home PC may be asleep or unreachable): ${msg}`,
    };
  }
}

const TRANSACTIONAL_SUBJECT_RX = /\b(receipt|invoice|order\s+confirmation|trial|subscription|auto-?renew|renewal|billing|membership|price\s+change|plan\s+update)\b/i;
const MARKETING_NOISE_RX = /\b(start\s+your\s+free\s+trial|limited\s+time\s+offer|save\s+\d+%|black\s+friday|cyber\s+monday|unsubscribe\s+from\s+promos)\b/i;

/**
 * Pass 2 Tier B: Yahoo MCP read-only transactional email ingestion.
 * Scopes queries to receipts/trials/renewals and lands items in Review queue (`predicted_from_email`).
 */
export async function syncYahooEmailReceipts(env: Env): Promise<SyncRunResult> {
  const now = new Date().toISOString();
  if (!env.YAHOO_MCP_URL || !env.YAHOO_MCP_TOKEN) {
    return {
      source: 'yahoo',
      status: 'unconfigured',
      message: 'YAHOO_MCP_URL or YAHOO_MCP_TOKEN secret is not set.',
    };
  }

  try {
    const session = await openUpstreamSession(env.YAHOO_MCP_URL, env.YAHOO_MCP_TOKEN);
    const toolsRes = (await callUpstreamMcp(env.YAHOO_MCP_URL, env.YAHOO_MCP_TOKEN, 'tools/list', {}, session)) as {
      tools?: Array<{ name: string }>;
    };
    const tools = (toolsRes?.tools || []).map((t) => t.name);
    const searchTool = tools.find((t) => /search/i.test(t) && /mail|message|email/i.test(t)) || tools.find((t) => /search/i.test(t));
    if (!searchTool) {
      throw new Error(`No email search tool found on Yahoo MCP. Found: ${tools.join(', ') || 'none'}`);
    }

    const rawRes = await callUpstreamMcp(
      env.YAHOO_MCP_URL,
      env.YAHOO_MCP_TOKEN,
      'tools/call',
      {
        name: searchTool,
        arguments: {
          query: 'receipt OR invoice OR subscription OR "free trial" OR "auto-renew" OR renewal',
          limit: 30,
        },
      },
      session
    );
    const payload = extractMcpToolPayload(rawRes);
    const messages = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as Record<string, unknown>)?.messages)
        ? ((payload as Record<string, unknown>).messages as Record<string, unknown>[])
        : [];

    let parsedCount = 0;
    const today = todayIso();

    for (const m of messages as Record<string, unknown>[]) {
      const subject = String(m.subject || '');
      const snippet = String(m.snippet || m.preview || m.body || '').slice(0, 400);
      const sender = String(m.from || m.sender || 'unknown');
      const messageId = String(m.id || m.uid || `${sender}:${subject}:${m.date || today}`);

      if (!TRANSACTIONAL_SUBJECT_RX.test(`${subject} ${snippet}`)) continue;
      if (MARKETING_NOISE_RX.test(subject)) continue;

      const amtMatch = `${subject} ${snippet}`.match(/\$\s*(\d+(?:,\d{3})*(?:\.\d{2})?)/);
      const amount = amtMatch ? round2(Number(amtMatch[1].replace(/,/g, ''))) : 0;
      const isTrial = /\btrial\b/i.test(`${subject} ${snippet}`);
      const isPriceChange = /\bprice\s+(?:change|increase|update)\b/i.test(`${subject} ${snippet}`);
      const isRenewal = /\brenewal|auto-?renew\b/i.test(`${subject} ${snippet}`);
      const signalType = isTrial ? 'trial' : isPriceChange ? 'price_change' : isRenewal ? 'renewal' : 'receipt';

      const merchantHint = sender.replace(/<[^>]+>/g, '').replace(/["']/g, '').trim() || subject.slice(0, 32);
      const norm = normalizeMerchant(merchantHint);
      const cancelBy = addDays(today, isTrial ? 7 : 14);
      const seriesId = `ser_email_${norm.key}`;

      await env.DB.prepare(
        `INSERT OR IGNORE INTO email_evidence
         (id, series_id, message_id, sender, subject, received_at, signal_type, extracted_merchant, extracted_amount, extracted_cancel_by, snippet, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          `em_${crypto.randomUUID().slice(0, 12)}`,
          seriesId,
          messageId,
          sender,
          subject,
          String(m.date || now),
          signalType,
          norm.displayName,
          amount || null,
          cancelBy,
          snippet,
          now
        )
        .run();

      // Land in Review queue as predicted_from_email (never auto-promote to active)
      await env.DB.prepare(
        `INSERT OR IGNORE INTO series (
           id, merchant_key, display_name, account_id, series_type, status, cadence, cadence_days,
           anchor_days_json, amount_model, expected_amount, amount_min, amount_max, amount_median,
           confidence, confidence_reason, evidence_tx_ids_json, first_seen, last_seen,
           next_expected_date, next_window_days, cancel_by_date, cancel_lead_days,
           tax_relevant, source, is_locked, updated_at
         ) VALUES (?, ?, ?, 'email_unassigned', 'expense', 'predicted_from_email', 'monthly', 30, '[]', 'fixed', ?, ?, ?, ?, 0.45, ?, '[]', ?, ?, ?, 7, ?, 7, 0, 'email', 0, ?)`
      )
        .bind(
          seriesId,
          norm.key,
          norm.displayName,
          amount,
          amount,
          amount,
          amount,
          `Predicted from ${signalType} email: "${subject.slice(0, 60)}"`,
          today,
          today,
          addDays(cancelBy, 3),
          cancelBy,
          now
        )
        .run();

      parsedCount++;
    }

    await env.DB.prepare(
      `INSERT INTO sync_state (source, status, last_attempt_at, last_success_at, last_error, transactions_synced, updated_at)
       VALUES ('yahoo', 'ok', ?, ?, NULL, ?, ?)
       ON CONFLICT(source) DO UPDATE SET status='ok', last_attempt_at=excluded.last_attempt_at, last_success_at=excluded.last_success_at, last_error=NULL, transactions_synced=excluded.transactions_synced, updated_at=excluded.updated_at`
    )
      .bind(now, now, parsedCount, now)
      .run();

    return {
      source: 'yahoo',
      status: 'ok',
      emailsParsed: parsedCount,
      message: `Parsed ${parsedCount} transactional email signal(s) into the Review queue.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await env.DB.prepare(
      `INSERT INTO sync_state (source, status, last_attempt_at, last_error, updated_at)
       VALUES ('yahoo', 'degraded', ?, ?, ?)
       ON CONFLICT(source) DO UPDATE SET status='degraded', last_attempt_at=excluded.last_attempt_at, last_error=excluded.last_error, updated_at=excluded.updated_at`
    )
      .bind(now, msg, now)
      .run();
    return {
      source: 'yahoo',
      status: 'degraded',
      message: `Yahoo MCP email sync degraded: ${msg}`,
    };
  }
}
