import { Finding, Series } from '../engine/types';
import { addDays, annualizeAmount, round2 } from '../engine/normalize';
import { Env, todayIso } from './env';

export interface DecodedDescriptor {
  descriptor: string;
  decoded_name: string;
  category: string;
  confidence: number;
  source: 'workers_ai' | 'heuristic' | 'user';
}

export interface ActionPacket {
  series_id: string;
  merchant: string;
  cancel_url?: string | null;
  cancel_steps: string[];
  retention_script: string;
  expected_save_offer: string;
  disclaimer: string;
  generated_at: string;
  expires_at: string;
  source: 'workers_ai' | 'heuristic';
}

export interface OverlapGroup {
  overlap_key: string;
  category: string;
  series: Array<{ id: string; display_name: string; annual_cost: number; account_id: string }>;
  combined_annual_cost: number;
  inference_note: string;
}

const KNOWN_CANCEL_LINKS: Record<string, { url: string; steps: string[]; offer: string }> = {
  netflix: {
    url: 'https://www.netflix.com/cancelplan',
    steps: ['Sign in to Netflix Account', 'Open Membership & Billing', 'Click Cancel Membership'],
    offer: 'Occasionally offers a lower ad-supported tier or pause option.',
  },
  spotify: {
    url: 'https://www.spotify.com/account/subscription/change/',
    steps: ['Open Spotify Account Overview', 'Select Your Plan → Change Plan', 'Scroll to Cancel Premium'],
    offer: 'May offer 1–3 months discounted rate when downgrading.',
  },
  apple: {
    url: 'https://apps.apple.com/account/subscriptions',
    steps: ['Open Settings → Apple Account → Subscriptions', 'Select the specific sub-service', 'Tap Cancel Subscription'],
    offer: 'Check annual billing vs monthly for ~15% savings.',
  },
  dropbox: {
    url: 'https://www.dropbox.com/account/plan',
    steps: ['Open Dropbox Account → Plan', 'Click Cancel Plan at bottom of page'],
    offer: 'Often offers 20–30% off annual renewal during cancellation flow.',
  },
  adobe: {
    url: 'https://account.adobe.com/plans',
    steps: ['Sign in to Adobe Account → Plans', 'Click Manage Plan → Cancel your plan'],
    offer: 'Retention flow frequently offers 2 free months or 40% off for a year.',
  },
  nytimes: {
    url: 'https://myaccount.nytimes.com/seg/subscription',
    steps: ['Open NYTimes Account → Subscription Overview', 'Click Cancel Subscription (chat or self-serve)'],
    offer: 'Retention chat routinely offers $4/month promotional rate for 12 months.',
  },
  xfinity: {
    url: 'https://www.xfinity.com/support/account-management',
    steps: ['Contact Xfinity retention / loyalty team', 'Ask for current new-customer promotional tier'],
    offer: 'Typically $15–$30/mo off for a 12-month promotional agreement.',
  },
};

const OVERLAP_CATEGORY_MAP: Array<{ category: string; rx: RegExp }> = [
  { category: 'Cloud Storage', rx: /\b(icloud|dropbox|google\s*one|onedrive|backblaze|box\.com|pcloud)\b/i },
  { category: 'Music Streaming', rx: /\b(spotify|apple\s*music|youtube\s*music|tidal|pandora|amazon\s*music)\b/i },
  { category: 'Video Streaming', rx: /\b(netflix|hulu|disney|max|peacock|paramount|apple\s*tv|youtube\s*tv)\b/i },
  { category: 'VPN & Security', rx: /\b(nordvpn|expressvpn|mullvad|proton\s*vpn|norton|mcafee|bitdefender|malwarebytes)\b/i },
  { category: 'Password Manager', rx: /\b(1password|bitwarden|dashlane|lastpass|keeper)\b/i },
  { category: 'AI Assistants', rx: /\b(openai|chatgpt|anthropic|claude|perplexity|cursor|copilot)\b/i },
];

async function runWorkersAiJson<T>(env: Env, systemPrompt: string, userPrompt: string): Promise<T | null> {
  if (!env.AI) return null;
  try {
    const resp = (await env.AI.run('@cf/meta/llama-3.1-8b-instruct' as keyof AiModels, {
      messages: [
        { role: 'system', content: `${systemPrompt} Respond ONLY with valid compact JSON.` },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: 450,
    })) as { response?: string };
    const text = resp?.response || '';
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    return JSON.parse(match[0]) as T;
  } catch {
    return null;
  }
}

export async function decodeDescriptor(env: Env, descriptor: string): Promise<DecodedDescriptor> {
  const key = descriptor.trim();
  const cached = await env.DB.prepare('SELECT * FROM descriptor_cache WHERE descriptor = ?')
    .bind(key)
    .first<Record<string, unknown>>();
  if (cached) {
    return {
      descriptor: key,
      decoded_name: String(cached.decoded_name),
      category: String(cached.category || 'general'),
      confidence: Number(cached.confidence || 0.7),
      source: cached.source as DecodedDescriptor['source'],
    };
  }

  const aiRes = await runWorkersAiJson<{ decoded_name?: string; category?: string; confidence?: number }>(
    env,
    'You decode cryptic bank/credit card merchant descriptors into clean consumer merchant names and a short category.',
    `Descriptor: "${key}". Return {"decoded_name":"...","category":"...","confidence":0.0}`
  );

  const decoded: DecodedDescriptor = aiRes?.decoded_name
    ? {
        descriptor: key,
        decoded_name: aiRes.decoded_name,
        category: aiRes.category || 'general',
        confidence: Math.min(0.95, Math.max(0.3, Number(aiRes.confidence || 0.72))),
        source: 'workers_ai',
      }
    : {
        descriptor: key,
        decoded_name: key.replace(/[*#_]+/g, ' ').replace(/\s+/g, ' ').trim(),
        category: 'general',
        confidence: 0.5,
        source: 'heuristic',
      };

  await env.DB.prepare(
    `INSERT INTO descriptor_cache (descriptor, decoded_name, category, confidence, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(descriptor) DO UPDATE SET decoded_name=excluded.decoded_name, category=excluded.category, confidence=excluded.confidence, source=excluded.source, updated_at=excluded.updated_at`
  )
    .bind(decoded.descriptor, decoded.decoded_name, decoded.category, decoded.confidence, decoded.source, new Date().toISOString())
    .run();

  return decoded;
}

/**
 * Generate on-demand Action Packet (cached 30 days, always labeled to verify current terms).
 */
export async function getOrGenerateActionPacket(
  env: Env,
  series: Series,
  relatedFindings: Finding[]
): Promise<ActionPacket> {
  const nowDate = todayIso();
  const cached = await env.DB.prepare('SELECT packet_json, expires_at FROM action_packet_cache WHERE series_id = ?')
    .bind(series.id)
    .first<{ packet_json: string; expires_at: string }>();

  if (cached && cached.expires_at >= nowDate) {
    try {
      return JSON.parse(cached.packet_json) as ActionPacket;
    } catch {
      // regenerate
    }
  }

  const known = KNOWN_CANCEL_LINKS[series.merchant_key];
  const annualCost = annualizeAmount(series.expected_amount, series.cadence_days);
  const priceContext = relatedFindings.map((f) => f.title).join('; ');

  let packet: ActionPacket;
  const aiPacket = await runWorkersAiJson<{
    cancel_steps?: string[];
    retention_script?: string;
    expected_save_offer?: string;
  }>(
    env,
    'You help consumers cancel or negotiate recurring subscriptions politely and concisely.',
    `Service: ${series.display_name}, $${series.expected_amount}/${series.cadence} (~$${annualCost}/yr). Findings: ${priceContext || 'general review'}. Return {"cancel_steps":["..."],"retention_script":"...","expected_save_offer":"..."}.`
  );

  const generatedAt = new Date().toISOString();
  const expiresAt = addDays(nowDate, 30);

  if (aiPacket?.retention_script) {
    packet = {
      series_id: series.id,
      merchant: series.display_name,
      cancel_url: known?.url || null,
      cancel_steps: aiPacket.cancel_steps?.length
        ? aiPacket.cancel_steps
        : known?.steps || ['Log into your account billing portal', 'Navigate to Subscription / Plan settings', 'Select Cancel or Downgrade'],
      retention_script: aiPacket.retention_script,
      expected_save_offer: aiPacket.expected_save_offer || known?.offer || 'Ask for an annual discount or loyalty promo rate.',
      disclaimer: 'Verify current terms and pricing directly with the merchant before acting. Findings only — no automatic action is taken.',
      generated_at: generatedAt,
      expires_at: expiresAt,
      source: 'workers_ai',
    };
  } else {
    packet = {
      series_id: series.id,
      merchant: series.display_name,
      cancel_url: known?.url || null,
      cancel_steps: known?.steps || [
        `Sign in to your ${series.display_name} billing portal`,
        'Open Plan / Membership settings',
        'Review cancellation terms and save confirmation number',
      ],
      retention_script: `"Hi, I've been a ${series.display_name} customer since ${series.first_seen || 'a while ago'}, and I'm reviewing my recurring bills ($${annualCost.toFixed(2)}/yr). Before I cancel, do you have a loyalty rate or promotional discount available?"`,
      expected_save_offer: known?.offer || 'Many subscriptions offer 15–30% off or 1–2 free months in their cancellation flow.',
      disclaimer: 'Verify current terms and pricing directly with the merchant before acting. Findings only — no automatic action is taken.',
      generated_at: generatedAt,
      expires_at: expiresAt,
      source: 'heuristic',
    };
  }

  await env.DB.prepare(
    `INSERT INTO action_packet_cache (series_id, packet_json, generated_at, expires_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(series_id) DO UPDATE SET packet_json=excluded.packet_json, generated_at=excluded.generated_at, expires_at=excluded.expires_at`
  )
    .bind(series.id, JSON.stringify(packet), generatedAt, expiresAt)
    .run();

  return packet;
}

/**
 * Semantic overlap detection across active expense series (labeled as inference, dismissible forever).
 */
export function detectSemanticOverlaps(seriesList: Series[], dismissedKeys: Set<string>): OverlapGroup[] {
  const active = seriesList.filter((s) => s.status === 'active' && s.series_type === 'expense');
  const groups = new Map<string, Array<{ id: string; display_name: string; annual_cost: number; account_id: string }>>();

  for (const s of active) {
    const text = `${s.display_name} ${s.merchant_key} ${s.category_inferred || ''}`;
    let matchedCat: string | null = null;
    for (const rule of OVERLAP_CATEGORY_MAP) {
      if (rule.rx.test(text)) {
        matchedCat = rule.category;
        break;
      }
    }
    if (!matchedCat && s.category_inferred) {
      const cat = s.category_inferred.toLowerCase();
      if (cat === 'cloud_storage') matchedCat = 'Cloud Storage';
      else if (cat === 'music') matchedCat = 'Music Streaming';
      else if (cat === 'streaming') matchedCat = 'Video Streaming';
    }
    if (!matchedCat) continue;
    const list = groups.get(matchedCat) || [];
    list.push({
      id: s.id,
      display_name: s.display_name,
      annual_cost: annualizeAmount(s.expected_amount, s.cadence_days),
      account_id: s.account_id,
    });
    groups.set(matchedCat, list);
  }

  const overlaps: OverlapGroup[] = [];
  for (const [category, items] of groups.entries()) {
    // Only flag when >= 2 distinct services exist in the same functional category
    const uniqueNames = new Set(items.map((i) => i.display_name.toLowerCase()));
    if (items.length >= 2 && uniqueNames.size >= 2) {
      const overlapKey = `overlap:${category.toLowerCase().replace(/\s+/g, '_')}:${items.map((i) => i.id).sort().join(',')}`;
      if (dismissedKeys.has(overlapKey)) continue;
      overlaps.push({
        overlap_key: overlapKey,
        category,
        series: items,
        combined_annual_cost: round2(items.reduce((a, b) => a + b.annual_cost, 0)),
        inference_note: 'Inferred functional category overlap — dismissible permanently if intentional.',
      });
    }
  }

  return overlaps.sort((a, b) => b.combined_annual_cost - a.combined_annual_cost);
}
