/* Profit and loss helpers for lending positions and lend offers.
 * Cost basis and mark-to-market values come from the Lithos Client (`GET /sigmafi/zc/portfolio`).
 * When a position has no recorded acquisition cost (`p.cost == null`), P&L reads as unpriced. */
import { DAY, SHARES, YEAR, yieldForPrice } from './math';

export const PNL_HELP = 'Marked at the best bid for the maturity left: what a lend offer would pay for it now. Bonds no bid can price are marked at their accrued value. Before fees.';

export const fracOf = p => (p.kind === 'shares' ? p.units / SHARES : 1);
export const paidOf = p => p.paid ?? (p.cost?.paid ?? null);

/** Value a settlement dictionary in the bond's market at the oracle price. */
export function settlementValue(settlement, market, oracle) {
  if (!settlement) return 0;
  return Object.entries(settlement).reduce((n, [m, v]) => {
    if (m === market) return n + v;
    if (m === 'ERG' && market === 'SigUSD' && oracle > 0) return n + v * oracle;
    if (m === 'SigUSD' && market === 'ERG' && oracle > 0) return n + v / oracle;
    return n;
  }, 0);
}

/** Read one lend position's server-computed mark and cost basis into the UI's P&L shape. */
export function positionPnl(p, st) {
  const b = p.bond, h = st.height, market = b.market || 'SigUSD';
  const face = (b.repayment || 0) * fracOf(p);
  const paid = paidOf(p);
  const at = p.at ?? p.cost?.height ?? b.start ?? h;
  const mark = p.mark || null;
  const entry = paid != null && b.maturity > at ? yieldForPrice(face, paid, b.maturity - at) : (mark?.entry ?? null);
  const held = Math.max(0, Math.min(h, b.maturity || h) - at);
  const left = (b.maturity || h) - h;
  const accrued = paid != null && entry != null ? paid * (1 + (entry / 10000) * (held / YEAR)) : null;

  const value = mark?.value ?? (p.settlement ? settlementValue(p.settlement, market, st.oracle?.price || 0) : null);
  const bid = mark?.bid ?? null;
  const basis = mark?.basis ?? (p.settlement ? 'settled' : null);
  const pnl = mark?.pnl != null ? mark.pnl : (paid != null && value != null ? value - paid : null);

  return {
    market,
    face,
    paid,
    at,
    entry,
    held,
    left,
    bid,
    value,
    basis,
    accrued,
    pnl,
    pnlPct: pnl != null && paid ? (pnl / paid) * 100 : null,
    heldApr: pnl == null || !paid || held < DAY ? null : ((value / paid) - 1) * (YEAR / held) * 10000,
    vsAccrual: value == null || accrued == null || basis !== 'bid' ? null : value - accrued,
    atMaturity: paid != null ? face - paid : null,
  };
}

/** Aggregate an owned lend offer's performance from the portfolio positions it bought. */
export function offerPnl(o, st) {
  const ids = new Set([o.id, o.chainId].filter(Boolean));
  const rows = (st.positions || [])
    .filter(p => p.side === 'lend' && p.via && ids.has(p.via))
    .map(p => ({ p, x: positionPnl(p, st) }));
  const deployed = rows.reduce((n, r) => n + (r.x.paid ?? 0), 0);
  const valued = rows.filter(r => r.x.value != null);
  const value = valued.reduce((n, r) => n + r.x.value, 0);
  const pnl = valued.reduce((n, r) => n + (r.x.pnl ?? 0), 0);
  const funded = o.funded ?? (o.capital + deployed);
  return {
    rows,
    deployed,
    value,
    pnl: rows.length ? pnl : 0,
    funded,
    realized: 0,
    pnlPct: funded ? (pnl / funded) * 100 : null,
    avgEntry: deployed ? rows.reduce((n, r) => n + (r.x.paid || 0) * (r.x.entry || 0), 0) / deployed : null,
    atMaturity: rows.reduce((n, r) => n + (r.x.atMaturity ?? 0), 0),
    used: funded ? (deployed / funded) * 100 : 0,
  };
}

export const signed = (v, fmt) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))}`);
export const tone = v => (v == null || Math.abs(v) < 1e-9 ? null : v > 0 ? 'bid' : 'bad');
