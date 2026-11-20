/** Summary tiles: headline numbers from /dashboard/api/stats. */
import { relative } from '../lib/format.js';
import { html } from '../lib/ui.js';

function Tile({ label, value, detail, tone }) {
  return html`
    <div class=${`tile${tone ? ` tile-${tone}` : ''}`}>
      <div class="tile-label">${label}</div>
      <div class="tile-value">${value}</div>
      ${detail && html`<div class="tile-detail">${detail}</div>`}
    </div>
  `;
}

/** A free/used bar, e.g. leased pool. */
function Bar({ used, total }) {
  const pct = total ? Math.round((used / total) * 100) : 0;
  return html`<div class="bar" title=${`${pct}%`}><div class="bar-fill" style=${{ width: `${pct}%` }}></div></div>`;
}

export function Tiles({ stats }) {
  if (!stats) return html`<div class="tiles tiles-loading">Loading…</div>`;
  const { users, leasedPool, oneWayPool, dedicated, verifiedCallerIds, calls24h, activeCalls, peakLeases24h } = stats;
  const peakPct = peakLeases24h.poolSize ? Math.round((peakLeases24h.peak / peakLeases24h.poolSize) * 100) : 0;

  return html`
    <div class="tiles">
      <${Tile}
        label="Verified caller IDs"
        value=${verifiedCallerIds.verified}
        detail=${`${verifiedCallerIds.pending} pending verification`}
      />
      <${Tile}
        label="Leased pool"
        value=${html`${leasedPool.freeNumbers}<span class="tile-of"> free / ${leasedPool.total}</span>`}
        detail=${html`<${Bar} used=${leasedPool.leasedNumbers} total=${leasedPool.total} />
          ${`${leasedPool.leasedNumbers} ${leasedPool.leasedNumbers === 1 ? 'number' : 'numbers'} leased · ${leasedPool.activeLeases} active ${leasedPool.activeLeases === 1 ? 'lease' : 'leases'}`}`}
      />
      <${Tile}
        label="One-way pool"
        value=${oneWayPool.total}
        detail=${`${oneWayPool.usedLast24h} used in last 24h · never reserved`}
      />
      <${Tile} label="Dedicated numbers" value=${dedicated.assigned} detail="bought on demand, one per user" />
      <${Tile}
        label="Registered users"
        value=${users.total}
        detail=${`${users.callerIdOnly} caller ID only · ${users.callerIdSimSwap} + SIM swap · ${users.expired} expired · ${users.possessionApproved} OTP approved`}
      />
      <${Tile}
        label="Peak concurrent leases (24h)"
        value=${html`${peakLeases24h.peak}<span class="tile-of"> / ${peakLeases24h.poolSize}</span>`}
        detail=${peakLeases24h.peakAt ? `${peakPct}% of pool · ${relative(peakLeases24h.peakAt)}` : 'no leases in 24h'}
        tone=${peakPct >= 80 ? 'warn' : undefined}
      />
      <${Tile}
        label="Active calls"
        value=${activeCalls}
        detail="in progress right now"
        tone=${activeCalls > 0 ? 'live' : undefined}
      />
      <${Tile}
        label="Calls (24h)"
        value=${calls24h.placed + calls24h.inbound}
        detail=${`${calls24h.placed} out · ${calls24h.inbound} in · ${calls24h.rejected} rejected · ${calls24h.sharedNumberMessages} shared-number msgs`}
      />
    </div>
  `;
}
