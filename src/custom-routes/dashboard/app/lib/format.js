/** Display formatting helpers. */

export function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** "in 2h 5m" / "3m ago". */
export function relative(iso) {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const units = [
    ['d', 86_400_000],
    ['h', 3_600_000],
    ['m', 60_000],
    ['s', 1000],
  ];
  const parts = [];
  let rest = abs;
  for (const [label, ms] of units) {
    if (rest >= ms && parts.length < 2) {
      parts.push(`${Math.floor(rest / ms)}${label}`);
      rest %= ms;
    }
  }
  const text = parts.join(' ') || '0s';
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

/** Onboarding tiers (API value -> label and what runs). Same values as the API. */
export const TIERS = {
  'caller-id-only': { label: 'Caller ID only', runs: 'OTP + line type. Enough to place calls.' },
  'caller-id-sim-swap': { label: 'Caller ID + SIM swap check', runs: 'Adds a SIM swap check, and identity match if you add identity details.' },
};
const LEGACY_TIERS = { trial: 'caller-id-only', full: 'caller-id-sim-swap' };
export const tierValue = (tier) => LEGACY_TIERS[tier] ?? tier;
export const tierLabel = (tier) => TIERS[tierValue(tier)]?.label ?? tier;

export const SCENARIOS = {
  'on-behalf-of': { n: 1, label: "On behalf of (user's own number)" },
  'business-with-proxy': { n: 2, label: 'Business with proxy (leased)' },
  'business-one-way': { n: 3, label: 'Business one-way (shared)' },
  unique: { n: 4, label: 'Unique (dedicated)' },
};

export const scenarioLabel = (type) => (SCENARIOS[type] ? `${SCENARIOS[type].n} · ${SCENARIOS[type].label}` : type);

/** Pull a human message out of an ApiError body. */
export function errorText(err) {
  const body = err?.body;
  if (body?.issues?.length) return body.issues.map((i) => `${i.path || 'body'}: ${i.message}`).join('; ');
  if (body?.reasons?.length) return `${body.status ?? 'denied'}: ${body.reasons.join(', ')}`;
  return body?.error || body?.message || err?.message || String(err);
}
