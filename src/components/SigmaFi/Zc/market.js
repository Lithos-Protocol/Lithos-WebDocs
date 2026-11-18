/* Derived market views: order status, the rate book and the demo batcher. */
import {
  DAY, GRID, SHARES, TENOR_BINS, askQuote, windowBest, coverage, offerYieldAt, yieldForPrice,
  pickWindowMaturity, bidEnvelope, askEnvelope, lineAt,
} from './math';

export const BID_SEARCH = 40;   // the rate book evaluates the 40 best bids by minimum yield...
export const ASK_SEARCH = 60;   // ...and the 60 best asks by yield now

export const bondOf = ask => (ask.kind === 'order' ? ask : ask.bond);
const unverified = f => !f.origin ? 'Origin not verified' : !f.expression ? 'Unknown expression' : !f.disclosed ? 'Script not disclosed' : null;

/* Whether an ask can trade now, and its quote. Paused covers stale oracles, guards and
 * bonds already under their own liquidation ratio (zcs1: liquidate those instead). */
export function askInfo(ask, s, pick) {
  const h = s.height;
  const q = ask.pricing === 'window' && pick == null ? windowBest(ask, h) : askQuote(ask, h, pick);
  const bond = bondOf(ask);
  const cov = bond.rule === 'oracle' ? coverage(bond.collateral, bond.repayment, ask.market, s.oracle.price) : null;
  const flag = unverified(ask.flags || {});
  const dynamic = ask.pricing !== 'fixed';
  let status = 'ok', reason = null;
  const guard = ask.kind === 'order' ? (ask.guard ? { ratio: ask.guard, age: bond.oracleAge } : null) : ask.guard;
  if (flag) { status = 'flagged'; reason = flag; }
  else if (h + (dynamic ? 3 : 1) >= ask.expiry || !q) { status = 'expired'; reason = 'Expired'; }
  else if (bond.rule === 'oracle' && s.oracle.age > bond.oracleAge) { status = 'paused'; reason = 'Oracle stale'; }
  else if (guard && (s.oracle.age > guard.age || cov < guard.ratio)) { status = 'paused'; reason = `Guard ${guard.ratio}%`; }
  else if (bond.rule === 'oracle' && cov < bond.ratio) { status = 'paused'; reason = 'Under its ratio'; }
  return { a: ask, q, cov, bond, guard, status, reason, ok: status === 'ok' };
}

export function offerInfo(o, s) {
  let status = 'ok', reason = null;
  if (s.height + 1 >= o.expiry) { status = 'expired'; reason = 'Expired'; }
  else if (s.oracle.age > o.oracleAge) { status = 'paused'; reason = 'Oracle stale'; }
  else if (o.capital < (o.market === 'ERG' ? o.fee * 2 : 1)) { status = 'paused'; reason = 'Spent'; }
  return { o, status, reason, ok: status === 'ok' };
}

const kindMatches = (a, kind) => kind === 'all' || (kind === 'new' ? a.kind === 'order' : kind === 'shares' ? a.kind === 'shares' : a.kind !== 'order');
/* On the 30-day maturity grid: a fixed maturity on a grid height, or a window that can pick one. */
const onGrid = a => (a.kind === 'order' ? (a.mode === 'fixed' ? a.maturity % GRID === 0 : a.mode === 'window') : a.bond.maturity % GRID === 0);
export function windowSamples(a) {
  const { min, max } = a.window;
  const ds = new Set([min, max, ...a.points.map(p => p.d)]);
  for (let i = 0; i < TENOR_BINS.length - 1; i++) { const m = (TENOR_BINS[i] + TENOR_BINS[i + 1]) / 2; if (m > min && m < max) ds.add(Math.round(m)); }
  return [...ds].filter(d => d >= min && d <= max);
}

/* The rate book: filtered asks and bids, the searched subset, and both best curves. */
export function rateBook(s, market, f) {
  const asksAll = s.asks.filter(a => a.market === market && kindMatches(a, f.kind) && (!f.grid || onGrid(a))).map(a => askInfo(a, s))
    .filter(x => x.status !== 'expired' && x.q && x.cov != null && x.cov >= f.coverage && (!f.matchable || x.ok));
  const bidsAll = s.offers.filter(o => o.market === market && o.floor <= f.coverage && (f.kind !== 'shares' || o.shares)).map(o => offerInfo(o, s))
    .filter(x => x.status !== 'expired' && (!f.matchable || x.ok));
  const bids = [...bidsAll].sort((x, y) => x.o.minYield - y.o.minYield).slice(0, BID_SEARCH);
  const asks = [...asksAll].sort((x, y) => y.q.yield - x.q.yield).slice(0, ASK_SEARCH);
  const quotes = [];
  for (const x of asks) {
    if (x.a.pricing === 'window') for (const d of windowSamples(x.a)) { const q = askQuote(x.a, s.height, d); if (q) quotes.push({ d, yield: q.yield, id: x.a.id, window: true }); }
    else quotes.push({ d: x.q.d, yield: x.q.yield, id: x.a.id, ok: x.ok });
  }
  const far = Math.max(365 * DAY, ...quotes.map(q => q.d));
  const domain = [0, Math.min(730 * DAY, Math.ceil(far / (30 * DAY)) * 30 * DAY)];
  const bidLine = bidEnvelope(bids.filter(x => x.ok || !f.matchable).map(x => x.o), [DAY, domain[1]]);
  const askLine = askEnvelope(quotes.filter(q => q.ok !== false || !f.matchable));
  return { asks, bids, quotes, bidLine, askLine, domain, searched: { bids: bids.length, bidTotal: bidsAll.length, asks: asks.length, askTotal: asksAll.length } };
}

/* The best bid among offers that could fund a given order: same rules as the batcher apart from
 * price (not your own offers, live, and whatever `accept` adds: cover floor, capital, rule). */
export function bidLineFor(s, market, accept, hi = 730 * DAY) {
  const offers = s.offers.filter(o => o.market === market && !o.owner && offerInfo(o, s).ok && accept(o));
  return bidEnvelope(offers, [1, hi]);
}

/* The asks a given lend offer could buy apart from price, as a best-ask line and dots. */
export function askViewFor(s, market, accept) {
  const quotes = [];
  for (const a of s.asks) {
    if (a.market !== market || a.owner) continue;
    const x = askInfo(a, s);
    if (!x.ok || !x.q || !accept(x)) continue;
    if (a.pricing === 'window') for (const d of windowSamples(a)) { const q = askQuote(a, s.height, d); if (q) quotes.push({ d, yield: q.yield, id: a.id, window: true }); }
    else quotes.push({ d: x.q.d, yield: x.q.yield, id: a.id });
  }
  return { askLine: askEnvelope(quotes), dots: quotes.filter(q => !q.window), quotes };
}

export const bandFor = T => Math.max(3 * DAY, Math.round(T * 0.22));

/* The order book at one tenor: asks near it (or covering it, for windows) and every bid's yield there. */
export function bookAt(rb, s, T) {
  const W = bandFor(T);
  const asks = [];
  for (const x of rb.asks) {
    const q = x.a.pricing === 'window' ? (T >= x.a.window.min && T <= x.a.window.max ? askQuote(x.a, s.height, T) : null) : (Math.abs(x.q.d - T) <= W ? x.q : null);
    if (q) asks.push({ ...x, q, y: q.yield, size: q.cost });
  }
  const bids = [];
  for (const x of rb.bids) { const y = offerYieldAt(x.o, T); if (y != null) bids.push({ ...x, y, size: x.o.capital }); }
  asks.sort((p, q) => p.y - q.y);   // ascending: the best (highest) ask sits next to the spread
  bids.sort((p, q) => p.y - q.y);   // ascending: the best (lowest) bid sits next to the spread
  const bestAsk = asks.filter(r => r.ok).reduce((m, r) => (m == null || r.y > m ? r.y : m), null);
  const bestBid = bids.filter(r => r.ok).reduce((m, r) => (m == null || r.y < m ? r.y : m), null);
  return { asks, bids, bestAsk, bestBid, spread: bestAsk != null && bestBid != null ? bestBid - bestAsk : null, band: W, lo: T - W, hi: T + W };
}

/* The order book over a maturity range (1 block to X): every ask maturing inside it, at its own
 * maturity (a window order at its best inside the range), and every bid whose maturity window
 * overlaps it, at the lowest APR it accepts there. Best bid and best ask can sit at different
 * maturities, so the spread is a guide; a match still needs one bid to accept one ask. */
export function bookIn(rb, s, lo, hi) {
  const asks = [];
  for (const x of rb.asks) {
    let q = null;
    if (x.a.pricing === 'window') {
      const a0 = Math.max(lo, x.a.window.min), a1 = Math.min(hi, x.a.window.max);
      if (a0 <= a1) for (const d of new Set([a0, a1, ...x.a.points.map(p => p.d).filter(d => d > a0 && d < a1)])) { const v = askQuote(x.a, s.height, d); if (v && (!q || v.yield > q.yield)) q = v; }
    } else if (x.q.d >= lo && x.q.d <= hi) q = x.q;
    if (q) asks.push({ ...x, q, y: q.yield, size: q.cost });
  }
  const bids = [];
  for (const x of rb.bids) {
    const a0 = Math.max(lo, x.o.minBlocks), a1 = Math.min(hi, x.o.maxBlocks);
    if (a0 > a1) continue;
    let y = null;
    for (const d of new Set([a0, a1, ...x.o.points.map(p => p.d).filter(d => d > a0 && d < a1)])) { const v = offerYieldAt(x.o, d); if (v != null && (y == null || v < y)) y = v; }
    if (y != null) bids.push({ ...x, y, size: x.o.capital, range: [a0, a1] });
  }
  asks.sort((p, q) => p.y - q.y);
  bids.sort((p, q) => p.y - q.y);
  const bestAsk = asks.filter(r => r.ok).reduce((m, r) => (m == null || r.y > m ? r.y : m), null);
  const bestBid = bids.filter(r => r.ok).reduce((m, r) => (m == null || r.y < m ? r.y : m), null);
  return { asks, bids, bestAsk, bestBid, spread: bestAsk != null && bestBid != null ? bestBid - bestAsk : null, band: null, lo, hi, range: true };
}

export const curveAtTenor = (line, T) => lineAt(line.filter(p => p.y != null), T);

export function fillsFor(s, market, f, window = 5040) {
  return s.fills.filter(x => x.market === market && x.h > s.height - window && (f.kind === 'all' || (f.kind === 'new' ? x.kind === 'new' : f.kind === 'shares' ? x.kind === 'shares' : x.kind !== 'new')));
}

/* Demo batcher (zcs1 matching order): offers by highest fee first; each takes the source that
 * gives it the highest yield; window orders at the zcs1 maturity. Runs until nothing crosses. */
export function bestSourceFor(o, s) {
  let best = null;
  for (const a of s.asks) {
    if (a.market !== o.market || a.owner && o.owner) continue;
    const info = askInfo(a, s);
    if (!info.ok) continue;
    const b = info.bond;
    if (b.rule !== 'oracle' || b.ratio < o.floor || info.cov < o.floor || b.oracleAge < o.oracleAge) continue;
    if (a.kind === 'shares' && !(o.shares && b.vault)) continue;
    let q = info.q, pick = null;
    if (a.pricing === 'window') { const p = pickWindowMaturity(a, o, s.height); if (!p) continue; q = p.q; pick = p.d; }
    const need = offerYieldAt(o, q.d);
    if (need == null) continue;
    const fee = o.market === 'ERG' ? o.fee : 0;
    let units = a.kind === 'shares' ? a.units : 1, cost = q.cost, face = q.face;
    if (a.kind === 'shares' && cost + fee > o.capital) {
      units = Math.floor(a.units * (o.capital - fee) / cost / 1e4) * 1e4;
      if (units < Math.max(a.minFill, SHARES / 1000)) continue;
      cost = q.cost * units / a.units; face = q.face * units / a.units;
    }
    if (cost + fee > o.capital) continue;
    const y = yieldForPrice(face, cost + fee, q.d);
    if (y < need) continue;
    if (!best || q.yield > best.q.yield) best = { a, q, pick, units, cost, face };
  }
  return best;
}

/* Imported lazily by settle, so the store's realize helper does not form an import cycle at load. */
let realizeFn = null;
export const setRealize = fn => { realizeFn = fn; };

export function runBatcher(s, notes) {
  for (let round = 0; round < 60; round++) {
    const offers = s.offers.filter(o => offerInfo(o, s).ok).sort((x, y) => y.fee - x.fee || (x.id < y.id ? -1 : 1));
    let matched = false;
    for (const o of offers) {
      const m = bestSourceFor(o, s);
      if (!m) continue;
      settle(s, o, m, notes);
      matched = true; break;
    }
    if (!matched) break;
  }
}

function settle(s, o, m, notes) {
  const { a, q, pick, units, cost, face } = m;
  const unitsBefore = a.kind === 'shares' ? a.units : 1;
  const kind = a.kind === 'order' ? 'new' : a.kind === 'shares' ? 'shares' : 'resale';
  s.fills.unshift({ id: `fill-${s.revision}-${s.fills.length}`, market: a.market, h: s.height, d: q.d, yield: yieldForPrice(face, cost, q.d), cost, face, kind, via: 'offer' });
  o.capital = Math.round((o.capital - cost - (o.market === 'ERG' ? o.fee : 0)) * 1e9) / 1e9;
  const bond = a.kind === 'order' ? orderToBond(a, s.height, pick, cost) : a.bond;
  if (a.kind === 'shares' && units < a.units) a.units -= units; else s.asks = s.asks.filter(x => x !== a);
  if (a.owner) {
    s.wallet[a.market] += cost;
    if (a.kind !== 'order' && a.held && realizeFn) { const part = a.held.paid * units / unitsBefore; a.held.paid -= part; realizeFn(s, a.market, a.held.via, cost, part); }
    if (a.kind === 'order') s.positions.unshift({ id: bond.id, side: 'borrow', kind: 'unit', status: 'live', bond });
    notes.push(a.kind === 'order' ? `Your ${a.market} order was filled: ${fmtAmt(cost, a.market)} received.` : `Your ask sold for ${fmtAmt(cost, a.market)}.`);
  }
  if (o.owner) {
    s.positions.unshift({ id: `${bond.id}-${s.revision}-${units}`, side: 'lend', kind: a.kind === 'shares' ? 'shares' : 'unit', units, status: 'live', bond, paid: cost, at: s.height, via: o.id });
    notes.push(`Your lend offer bought a ${a.kind === 'order' ? 'new bond' : a.kind === 'shares' ? 'share lot' : 'bond'} at ${(q.yield / 100).toFixed(2)}%.`);
  }
}

export function orderToBond(a, h, pick, cost) {
  const maturity = a.mode === 'fixed' ? a.maturity : h + (a.mode === 'term' ? a.duration : pick);
  return { id: a.id, market: a.market, principal: cost, repayment: a.repayment, start: h, maturity, collateral: a.collateral, rule: a.rule, ratio: a.ratio, oracleAge: a.oracleAge, reserve: 0.05, vault: null, created: h };
}

export const fmtAmt = (v, market) => `${Number(v).toLocaleString('en-US', { maximumFractionDigits: market === 'ERG' ? 3 : 2, minimumFractionDigits: market === 'ERG' ? 0 : 2 })} ${market}`;
export const isGrid = m => m % GRID === 0;
