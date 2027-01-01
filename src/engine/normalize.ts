const PROCESSOR_PREFIXES = [
  /^SQ\s*\*\s*/i,
  /^TST\s*\*\s*/i,
  /^PAYPAL\s*\*\s*/i,
  /^PP\s*\*\s*/i,
  /^SP\s+/i,
  /^APLPAY\s+/i,
  /^GOOGLE\s*\*\s*/i,
  /^AMZN\s+MKTP\s+US\s*\*?\s*/i,
  /^AMAZON\.COM\s*\*?\s*/i,
  /^POS\s+DEBIT\s+/i,
  /^ACH\s+(?:DEBIT|CREDIT)\s+/i,
  /^RECURRING\s+PAYMENT\s+/i,
  /^CHECKCARD\s+\d{4}\s+/i,
  /^DEBIT\s+CARD\s+PURCHASE\s+/i,
];

const KNOWN_CANONICAL: Array<[RegExp, string]> = [
  [/^APPLE\.COM\/BILL/i, 'Apple'],
  [/^APPLE\s+SERVICES/i, 'Apple'],
  [/^AMAZON\s+PRIME/i, 'Amazon Prime'],
  [/^AWS\b/i, 'AWS'],
  [/^NETFLIX/i, 'Netflix'],
  [/^SPOTIFY/i, 'Spotify'],
  [/^YOUTUBE\s*PREMIUM/i, 'YouTube Premium'],
  [/^HULU/i, 'Hulu'],
  [/^DISNEY\s*PLUS|^DISNEY\+/i, 'Disney+'],
  [/^CLOUDFLARE/i, 'Cloudflare'],
  [/^GITHUB/i, 'GitHub'],
  [/^OPENAI/i, 'OpenAI'],
  [/^ANTHROPIC/i, 'Anthropic'],
  [/^COSTCO/i, 'Costco'],
  [/^STATE\s+FARM/i, 'State Farm'],
  [/^GEICO/i, 'GEICO'],
  [/^PROGRESSIVE/i, 'Progressive'],
  [/^COMCAST|^XFINITY/i, 'Xfinity'],
  [/^AT&T|^ATT\b/i, 'AT&T'],
  [/^VERIZON/i, 'Verizon'],
  [/^T-MOBILE|^TMOBILE/i, 'T-Mobile'],
  [/^ICLOUD/i, 'iCloud+'],
  [/^DROPBOX/i, 'Dropbox'],
  [/^MICROSOFT\s*365|^MSFT/i, 'Microsoft 365'],
  [/^ADOBE/i, 'Adobe'],
  [/^1PASSWORD/i, '1Password'],
  [/^NYTIMES|^NEW\s+YORK\s+TIMES/i, 'NYTimes'],
];

export function normalizeMerchant(raw: string, aliases?: Record<string, string>): {
  key: string;
  displayName: string;
} {
  let cleaned = (raw || 'Unknown').trim();

  // Preserve Amazon Prime before stripping AMZN prefix
  const isAmazonPrime = /AMAZON\s+PRIME|AMZN\s+PRIME/i.test(cleaned);

  for (const rx of PROCESSOR_PREFIXES) {
    if (!isAmazonPrime) {
      cleaned = cleaned.replace(rx, '');
    }
  }

  // Strip URL paths/order tokens, store numbers, phone numbers, dates, state suffixes
  cleaned = cleaned
    .replace(/\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/g, ' ')
    .replace(/#[A-Z0-9-]+/gi, ' ')
    .replace(/\bSTORE\s*\d+\b/gi, ' ')
    .replace(/\b[A-Z0-9]{8,}\b/g, (token) => (/\d/.test(token) ? ' ' : token))
    .replace(/\b(?:INC|LLC|CORP|CO|LTD|USA|US)\.?\b/gi, ' ')
    .replace(/[*_/|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Check canonical rules
  for (const [rx, name] of KNOWN_CANONICAL) {
    if (rx.test(raw) || rx.test(cleaned)) {
      cleaned = name;
      break;
    }
  }

  const key = cleaned
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, '_');

  if (aliases && aliases[key]) {
    const aliased = aliases[key];
    return {
      key: aliased.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
      displayName: aliased,
    };
  }

  const displayName = cleaned
    ? cleaned
        .split(' ')
        .map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
        .join(' ')
    : 'Unknown Merchant';

  return { key: key || 'unknown', displayName };
}

export function daysBetween(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  return Math.round((tb - ta) / 86_400_000);
}

export function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dayOfMonth(dateStr: string): number {
  return Number(dateStr.slice(8, 10));
}

export function monthOfDate(dateStr: string): number {
  return Number(dateStr.slice(5, 7));
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function annualizeAmount(amount: number, cadenceDays: number): number {
  if (cadenceDays <= 0) return 0;
  return round2((amount * 365) / cadenceDays);
}

export function monthlyAmount(amount: number, cadenceDays: number): number {
  return round2(annualizeAmount(amount, cadenceDays) / 12);
}
