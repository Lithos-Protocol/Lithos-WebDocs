/* Profit and loss for what you lend: a bond or share position, and a lend offer through the
 * bonds it bought. Everything is in the bond's own market. A live position is marked at the
 * best bid for the maturity it has left (what a lend offer would pay for it now); a bond no
 * bid can price (maturity rule, or no offer covers it) is marked at its accrued value. */
import { useMemo } from 'react';
import { rateBook } from './market';
import { DAY, SHARES, YEAR, priceForYield, yieldForPrice, lineAt } from './math';

const COVERS = [125, 150, 175, 200, 250];
export const PNL_HELP = 'Marked at the best bid for the maturity left: what a lend offer would pay for it now. Bonds no bid can price are marked at their accrued value. Before fees.';

export const fracOf = p => (p.kind === 'shares' ? p.units / SHARES : 1);
export const paidOf = p => p.paid ?? p.bond.principal * fracOf(p);

/* A settlement can hold ERG and SigUSD; value it in the bond's market at the oracle price. */
export function settlementValue(settlement, market, oracle) {
  return Object.entries(settlement || {}).reduce((n, [m, v]) => n + (m === market ? v : market === 'SigUSD' ? v * oracle : v / oracle), 0);
}

/* Best-bid lines by market and cover level, built once per store revision. A bond can be sold to
 * any offer whose floor is at or under its cover, so it is marked on the line for the highest
 * level its cover reaches. */
export function useBidLines(st) {
  return useMemo(() => {
    const cache = new Map();
    return (market, cover) => {
      const level = [...COVERS].reverse().find(c => c <= (cover ?? 125)) ?? 125;
      const key = `${market}|${level}`;
      if (!cache.has(key)) cache.set(key, rateBook(st, market, { coverage: level, kind: 'all', matchable: true }).bidLine);
      return cache.get(key);
    };
  }, [st.revision, st.height, st.oracle.age]);
}

/* One lend position. `lines` comes from useBidLines; `cover` is its oracle cover now. */
export function positionPnl(p, st, lines, cover) {
  const b = p.bond, h = st.height, market = b.market;
  const face = b.repayment * fracOf(p), paid = paidOf(p), at = p.at ?? b.start;
  const entry = yieldForPrice(face, paid, b.maturity - at);
  const held = Math.max(0, Math.min(h, b.maturity) - at), left = b.maturity - h;
  const accrued = paid * (1 + (entry || 0) / 10000 * held / YEAR);
  let value = null, bid = null, basis = null;
  if (p.status === 'live' && left > 0) {
    bid = b.rule === 'oracle' ? lineAt(lines(market, cover), left) : null;
    if (bid != null) { value = priceForYield(face, bid, left); basis = 'bid'; } else { value = accrued; basis = 'accrual'; }
  } else if (p.settlement) { value = settlementValue(p.settlement, market, st.oracle.price); basis = 'settled'; }
  else if (p.status === 'repaid') { value = face; basis = 'settled'; }
  const pnl = value == null ? null : value - paid;
  return {
    market, face, paid, at, entry, held, left, bid, value, basis, accrued, pnl,
    pnlPct: pnl == null ? null : pnl / paid * 100,
    // The APR the holding has earned so far if it were sold at this value now. Under a day it is noise.
    heldApr: pnl == null || held < DAY ? null : (value / paid - 1) * YEAR / held * 10000,
    vsAccrual: value == null || basis !== 'bid' ? null : value - accrued,
    atMaturity: face - paid,
  };
}

/* A lend offer: its capital plus the bonds it bought that you still hold. */
export function offerPnl(o, st, lines, coverOf) {
  const rows = st.positions.filter(p => p.side === 'lend' && p.via === o.id).map(p => ({ p, x: positionPnl(p, st, lines, coverOf(p)) }));
  const deployed = rows.reduce((n, r) => n + r.x.paid, 0);
  const valued = rows.filter(r => r.x.value != null);
  const value = valued.reduce((n, r) => n + r.x.value, 0);
  const pnl = valued.reduce((n, r) => n + r.x.pnl, 0) + (o.realized || 0);
  const funded = o.funded ?? o.capital + deployed;
  return {
    rows, deployed, value, pnl, funded, realized: o.realized || 0,
    pnlPct: funded ? pnl / funded * 100 : null,
    avgEntry: deployed ? rows.reduce((n, r) => n + r.x.paid * (r.x.entry || 0), 0) / deployed : null,
    atMaturity: rows.reduce((n, r) => n + r.x.atMaturity, 0),
    used: funded ? deployed / funded * 100 : 0,
  };
}

/* Signed amount and percent, for P&L cells. */
export const signed = (v, fmt) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))}`);
export const tone = v => (v == null || Math.abs(v) < 1e-9 ? null : v > 0 ? 'bid' : 'bad');
