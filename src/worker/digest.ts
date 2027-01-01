import { Env, todayIso } from './env';
import { getSettings, listFindings, listSeries } from './db';
import { buildQuarterlyReview } from '../engine/forecast';

export interface DigestResult {
  sent: boolean;
  reason: string;
  findingsIncluded: number;
  reviewQueueCount: number;
  subject?: string;
}

/**
 * Anti-nag digest: silent by default; only sends when un-emailed open findings exist
 * (or when forceQuarterly=true for the quarterly review ritual).
 */
export async function runDigest(
  env: Env,
  options?: { force?: boolean; quarterly?: boolean }
): Promise<DigestResult> {
  const [settings, findings, series] = await Promise.all([
    getSettings(env.DB),
    listFindings(env.DB, 'open'),
    listSeries(env.DB),
  ]);

  const unemailed = findings.filter((f) => !f.emailed_at);
  const reviewCount = series.filter((s) => s.status === 'review' || s.status === 'predicted_from_email').length;

  if (!options?.force && !options?.quarterly && unemailed.length === 0) {
    return {
      sent: false,
      reason: 'No new findings since last digest (silent by default).',
      findingsIncluded: 0,
      reviewQueueCount: reviewCount,
    };
  }

  const asOf = todayIso();
  const quarterly = options?.quarterly ? buildQuarterlyReview(series, findings, asOf) : null;
  const subject = options?.quarterly
    ? `Recurring Auditor — Quarterly Review (${asOf})`
    : `Recurring Auditor — ${unemailed.length} update${unemailed.length === 1 ? '' : 's'} (${asOf})`;

  const lines: string[] = [];
  if (quarterly) {
    lines.push(`Quarterly Recurring Burn: $${quarterly.monthly_burn.toFixed(2)}/mo ($${quarterly.annual_burn.toFixed(2)}/yr)`);
    lines.push(`Price changes: ${quarterly.price_changes.length}`);
    lines.push(`Unused 60+ days: ${quarterly.unused_60d.length}`);
    lines.push(`Upcoming annual renewals (90d): ${quarterly.upcoming_annuals_90d.length}`);
    lines.push(`Decisions due (30d): ${quarterly.decisions_due_30d.length}`);
    lines.push('');
  }

  for (const f of unemailed.slice(0, 20)) {
    const impact = f.annual_impact !== 0 ? ` [${f.annual_impact > 0 ? '+' : ''}$${f.annual_impact.toFixed(2)}/yr]` : '';
    lines.push(`• [${f.type}] ${f.title}${impact}`);
    lines.push(`  ${f.summary}`);
    lines.push(`  Suggested: ${f.suggested_action}`);
  }

  if (reviewCount > 0) {
    lines.push('');
    lines.push(`Review queue: ${reviewCount} low-confidence/email-predicted item(s) waiting (no per-item alerts).`);
  }

  const textBody = lines.join('\n');
  const htmlItems = unemailed
    .slice(0, 20)
    .map(
      (f) =>
        `<li style="margin-bottom:10px;"><strong>${escapeHtml(f.title)}</strong>` +
        (f.annual_impact !== 0
          ? ` <span style="color:#b45309;">(${f.annual_impact > 0 ? '+' : ''}$${f.annual_impact.toFixed(2)}/yr)</span>`
          : '') +
        `<br/><span style="color:#475569;">${escapeHtml(f.summary)}</span></li>`
    )
    .join('');

  const htmlBody = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:0 auto;color:#0f172a;">
      <h2 style="margin-bottom:4px;">${escapeHtml(subject)}</h2>
      ${
        quarterly
          ? `<p style="background:#f8fafc;padding:12px;border-radius:8px;">
               <strong>Monthly Burn:</strong> $${quarterly.monthly_burn.toFixed(2)} &nbsp;|&nbsp;
               <strong>Annualized:</strong> $${quarterly.annual_burn.toFixed(2)}<br/>
               Unused 60+ days: ${quarterly.unused_60d.length} &middot; Decisions due (30d): ${quarterly.decisions_due_30d.length}
             </p>`
          : ''
      }
      <ul style="padding-left:18px;">${htmlItems || '<li>No open findings.</li>'}</ul>
      ${
        reviewCount > 0
          ? `<p style="font-size:13px;color:#64748b;">Review queue: ${reviewCount} item(s) waiting when you have a moment.</p>`
          : ''
      }
    </div>
  `.trim();

  if (settings.digest_channel === 'in_app' || !env.EMAIL || !env.DIGEST_TO_EMAIL) {
    return {
      sent: false,
      reason:
        settings.digest_channel === 'in_app'
          ? 'Digest channel set to in-app only.'
          : 'EMAIL binding or DIGEST_TO_EMAIL secret not configured yet.',
      findingsIncluded: unemailed.length,
      reviewQueueCount: reviewCount,
      subject,
    };
  }

  const fromEmail = env.DIGEST_FROM_EMAIL || `recurring@${new URL(env.PUBLIC_ORIGIN || 'https://example.com').hostname.replace(/^[^.]+\./, '')}`;

  await env.EMAIL.send({
    from: { email: fromEmail, name: 'Recurring Auditor' },
    to: env.DIGEST_TO_EMAIL,
    subject,
    html: htmlBody,
    text: textBody,
  });

  const now = new Date().toISOString();
  const stmts = unemailed.map((f) =>
    env.DB.prepare('UPDATE findings SET emailed_at = ? WHERE id = ?').bind(now, f.id)
  );
  for (let i = 0; i < stmts.length; i += 50) {
    await env.DB.batch(stmts.slice(i, i + 50));
  }

  return {
    sent: true,
    reason: 'Digest email sent via Cloudflare Email Sending.',
    findingsIncluded: unemailed.length,
    reviewQueueCount: reviewCount,
    subject,
  };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
