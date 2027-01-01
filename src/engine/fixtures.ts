import { Account, CardRule, Transaction } from './types';

export interface SyntheticDataset {
  asOfDate: string;
  accounts: Account[];
  transactions: Transaction[];
  cardRules: CardRule[];
}

function makeMonthlyDates(startYear: number, startMonth: number, count: number, day: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const total = startYear * 12 + (startMonth - 1) + i;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    const maxD = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const d = Math.min(day, maxD);
    out.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return out;
}

/**
 * 18-month generic synthetic dataset covering every spec scenario (zero personal data).
 */
export function buildSyntheticDataset(asOfDate = '2027-01-01'): SyntheticDataset {
  const accounts: Account[] = [
    {
      id: 'acc_checking_main',
      name: 'Main Checking',
      institution: 'First Demo Bank',
      type: 'checking',
      mask: '1042',
      current_balance: 4850.0,
      currency: 'USD',
      is_active: true,
      last_synced_at: '2027-01-01T06:00:00Z',
      last_transaction_date: '2026-12-30',
    },
    {
      id: 'acc_visa_primary',
      name: 'Primary Cashback Visa',
      institution: 'Demo National',
      type: 'credit',
      mask: '4421',
      current_balance: -1820.5,
      currency: 'USD',
      is_active: true,
      last_synced_at: '2027-01-01T06:00:00Z',
      last_transaction_date: '2026-12-29',
    },
    {
      id: 'acc_visa_partner',
      name: 'Secondary Rewards Visa',
      institution: 'Demo National',
      type: 'credit',
      mask: '8830',
      current_balance: -640.0,
      currency: 'USD',
      is_active: true,
      last_synced_at: '2027-01-01T06:00:00Z',
      last_transaction_date: '2026-12-28',
    },
    {
      id: 'acc_amex_old',
      name: 'Legacy Travel Card',
      institution: 'Demo Express',
      type: 'credit',
      mask: '3009',
      current_balance: -120.0,
      currency: 'USD',
      is_active: true,
      last_synced_at: '2027-01-01T06:00:00Z',
      last_transaction_date: '2026-10-12',
    },
    {
      id: 'acc_checking_stale',
      name: 'Utility Checking (Stale)',
      institution: 'Regional Credit Union',
      type: 'checking',
      mask: '7712',
      current_balance: 920.0,
      currency: 'USD',
      is_active: true,
      last_synced_at: '2026-12-01T06:00:00Z', // 31 days stale!
      last_transaction_date: '2026-11-22',
    },
  ];

  const txs: Transaction[] = [];
  let seq = 1;
  const push = (
    account_id: string,
    date: string,
    amount: number,
    merchant_raw: string,
    category: string,
    extra?: Partial<Transaction>
  ) => {
    txs.push({
      id: `tx_${seq++}`,
      account_id,
      date,
      amount,
      merchant_raw,
      category,
      is_pending: false,
      is_transfer: false,
      ...extra,
    });
  };

  // 1. Fixed monthly with price step-change: Netflix $15.99 -> $19.99 (15 months)
  const netflixDates = makeMonthlyDates(2025, 10, 15, 14);
  netflixDates.forEach((d, idx) => {
    push('acc_visa_primary', d, idx < 11 ? -15.99 : -19.99, 'NETFLIX.COM *8842', 'streaming');
  });

  // 2. Multiple Apple subscriptions on the SAME card (same merchant, distinct amounts/days)
  makeMonthlyDates(2025, 10, 15, 4).forEach((d) => {
    push('acc_visa_primary', d, -2.99, 'APPLE.COM/BILL', 'cloud_storage');
  });
  makeMonthlyDates(2025, 10, 15, 18).forEach((d) => {
    push('acc_visa_primary', d, -9.99, 'APPLE.COM/BILL', 'streaming');
  });
  makeMonthlyDates(2025, 10, 15, 25).forEach((d) => {
    push('acc_visa_primary', d, -10.99, 'APPLE.COM/BILL', 'music');
  });

  // 3. Duplicate across accounts: Spotify on Primary Visa AND Secondary Visa
  makeMonthlyDates(2026, 2, 11, 8).forEach((d) => {
    push('acc_visa_primary', d, -11.99, 'SPOTIFY USA', 'music');
    push('acc_visa_partner', d, -11.99, 'SPOTIFY USA', 'music');
  });

  // 4. Semantic overlap: Dropbox + iCloud+ (both cloud storage)
  makeMonthlyDates(2026, 1, 12, 12).forEach((d) => {
    push('acc_visa_primary', d, -11.99, 'DROPBOX*PLUS', 'cloud_storage');
  });

  // 5. Variable utility with summer seasonality: Metro Electric (on Main Checking)
  const electricAmounts = [118, 112, 125, 134, 128, 115, 122, 165, 218, 232, 194, 140, 121, 116, 129];
  makeMonthlyDates(2025, 10, 15, 19).forEach((d, i) => {
    push('acc_checking_main', d, -electricAmounts[i], 'ACH DEBIT METRO ELECTRIC', 'utilities');
  });

  // 6. Twice-monthly odd anchor days (5th & 20th): Green Lawn Service
  for (let mOff = 0; mOff < 8; mOff++) {
    const total = 2026 * 12 + 4 + mOff;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    push('acc_checking_main', `${y}-${String(m).padStart(2, '0')}-05`, -65.0, 'SQ *GREEN LAWN CARE', 'home_services');
    push('acc_checking_main', `${y}-${String(m).padStart(2, '0')}-20`, -65.0, 'SQ *GREEN LAWN CARE', 'home_services');
  }

  // 7. Annual single-occurrence 11 months ago (Feb 2026) — must be predicted, never dropped!
  push('acc_visa_primary', '2026-01-22', -1240.0, 'PROGRESSIVE AUTO INSURANCE', 'insurance');
  push('acc_visa_primary', '2026-01-18', -48.0, 'CLOUDFLARE REGISTRAR', 'software');

  // 8. Trial -> paid conversion: News Plus ($0.99 intro -> $14.99/mo)
  push('acc_visa_primary', '2026-09-10', -0.99, 'NEWS PLUS DIGITAL', 'news');
  push('acc_visa_primary', '2026-10-10', -14.99, 'NEWS PLUS DIGITAL', 'news');
  push('acc_visa_primary', '2026-11-10', -14.99, 'NEWS PLUS DIGITAL', 'news');
  push('acc_visa_primary', '2026-12-10', -14.99, 'NEWS PLUS DIGITAL', 'news');

  // 9. Moved card continuity: FitClub Gym stopped on Legacy Card (Oct), resumed on Primary Visa (Nov & Dec)
  makeMonthlyDates(2026, 3, 7, 15).forEach((d) => {
    push('acc_amex_old', d, -49.0, 'FITCLUB GYM #441', 'fitness');
  });
  push('acc_visa_primary', '2026-11-15', -49.0, 'FITCLUB GYM #441', 'fitness');
  push('acc_visa_primary', '2026-12-15', -49.0, 'FITCLUB GYM #441', 'fitness');

  // 10. Refunded annual renewal (must be excluded from detection!)
  push('acc_visa_primary', '2026-11-02', -199.0, 'PRO DESIGN SUITE ANNUAL', 'software');
  push('acc_visa_primary', '2026-11-06', 199.0, 'PRO DESIGN SUITE ANNUAL', 'software');

  // 11. Stale account bill: Regional Water on Stale Checking (last seen Nov 22, account stale since Dec 1)
  makeMonthlyDates(2026, 5, 7, 22).forEach((d) => {
    push('acc_checking_stale', d, -54.0, 'REGIONAL WATER UTILITY', 'utilities');
  });

  // 12. Overdue bill on freshly synced card: Cloud Backup expected Dec 20, missing (account synced Jan 1)
  makeMonthlyDates(2026, 6, 6, 20).forEach((d) => {
    push('acc_visa_primary', d, -9.0, 'BACKBLAZE CLOUD BACKUP', 'software');
  });

  // 13. Pending transaction (must NOT be treated as posted ground truth)
  push('acc_visa_primary', '2027-01-01', -19.99, 'GITHUB PRO', 'software', { is_pending: true });
  makeMonthlyDates(2026, 6, 7, 1).forEach((d) => {
    push('acc_visa_primary', d, -10.0, 'GITHUB PRO', 'software');
  });

  // 14. Checking-account cash-flow items: Mortgage, CC Autopay, Paycheck Income
  makeMonthlyDates(2026, 1, 12, 1).forEach((d) => {
    push('acc_checking_main', d, -2250.0, 'HOMESTEAD MORTGAGE', 'housing');
  });
  makeMonthlyDates(2026, 1, 12, 26).forEach((d) => {
    push('acc_checking_main', d, -1800.0, 'AUTOPAY DEMO NATIONAL VISA', 'cc_payment');
  });
  // Biweekly paycheck
  let payDate = '2026-01-09';
  for (let i = 0; i < 26; i++) {
    push('acc_checking_main', payDate, 2950.0, 'EMPLOYER PAYROLL DIRECT DEP', 'income');
    const dt = new Date(`${payDate}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + 14);
    payDate = dt.toISOString().slice(0, 10);
  }

  const cardRules: CardRule[] = [
    {
      id: 'card_primary',
      account_id: 'acc_visa_primary',
      card_name: 'Primary Cashback Visa',
      base_rate_pct: 2.0,
      category_rates: { streaming: 2.0, software: 2.0, music: 2.0 },
      annual_fee: 0,
      annual_credits: [],
    },
    {
      id: 'card_partner',
      account_id: 'acc_visa_partner',
      card_name: 'Secondary Rewards Visa',
      base_rate_pct: 2.625,
      category_rates: { streaming: 3.5, music: 3.5, cloud_storage: 3.0 },
      annual_fee: 95,
      annual_credits: [
        { name: 'Streaming Credit', amount: 60, used: 60 },
        { name: 'Travel Credit', amount: 100, used: 40 },
      ],
    },
  ];

  return { asOfDate, accounts, transactions: txs, cardRules };
}
