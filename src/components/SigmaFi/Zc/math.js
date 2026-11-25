/* ZC Standard pricing, matching and display math (zcs1). Pure functions, CommonJS so
 * scripts/check-zc.js can run them in Node. Yields are simple basis points per
 * 262,800 blocks; amounts are plain numbers in the market's unit. */

const YEAR = 262800;           // one block-year at 2-minute blocks
const GRID = 21600;            // zcs1 maturity grid, about 30 days
const DAY = 720;               // blocks per day
const SHARES = 100000000;      // zcs1 default share count: 100 shares, 6 decimals
const MIN_COVER = 125;         // the lowest liquidation ratio / collateral floor this UI accepts
const DEFAULT_COVER = 150;
const MIN_MATURITY = DAY;      // the default shortest maturity everywhere in the UI; 1 block is still valid
const MAX_TOKENS = 30;         // the most distinct tokens one ZC box may hold as collateral
const MAX_POINTS = 20;         // a lend offer's or window order's curve holds up to 20 points

const DECIMALS = { ERG: 9, SigUSD: 2 };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* Curves: [{ d: blocks left, y: bps }], d strictly increasing. Linear between points,
 * flat beyond the ends, as both LendOffer and CurveOrder_Pricing read them. */
function curveAt(points, d) {
  if (!points || !points.length) return null;
  if (d <= points[0].d) return points[0].y;
  const last = points[points.length - 1];
  if (d >= last.d) return last.y;
  for (let i = 1; i < points.length; i++) {
    const b = points[i];
    if (d <= b.d) {
      const a = points[i - 1];
      return a.y + (b.y - a.y) * (d - a.d) / (b.d - a.d);
    }
  }
  return last.y;
}
function validCurve(points) {
  if (!points || points.length > MAX_POINTS) return false;
  for (let i = 0; i < points.length; i++) {
    if (points[i].y < 0 || points[i].d < 1) return false;
    if (i && points[i].d <= points[i - 1].d) return false;
  }
  return true;
}

/* A lend offer's required yield at d blocks left, or null outside its window.
 * Never below the minimum yield R5(0). */
function offerYieldAt(offer, d) {
  if (d < offer.minBlocks || d > offer.maxBlocks) return null;
  const c = curveAt(offer.points, d);
  return Math.max(offer.minYield, c == null ? offer.minYield : c);
}

/* A window order's offered yield at a duration d inside its window, capped at R9(1). */
function windowYieldAt(order, d) {
  if (d < order.window.min || d > order.window.max) return null;
  const c = curveAt(order.points, d);
  return Math.min(order.cap, c == null ? order.cap : c);
}

/* Two-point yield: y0 until h0, y1 from h1, a straight line between. */
function twoPointAt(tp, h) {
  if (tp.h1 <= tp.h0) return tp.y1;
  const at = clamp(h, tp.h0, tp.h1);
  return tp.y0 + (tp.y1 - tp.y0) * (at - tp.h0) / (tp.h1 - tp.h0);
}

const priceForYield = (face, yBps, d) => face / (1 + yBps / 10000 * d / YEAR);
const yieldForPrice = (face, price, d) => (d > 0 && price > 0 ? (face / price - 1) * YEAR / d * 10000 : null);
const roundUp = (v, market) => { const f = 10 ** DECIMALS[market]; return Math.ceil(v * f - 1e-7) / f; };
const roundDown = (v, market) => { const f = 10 ** DECIMALS[market]; return Math.floor(v * f + 1e-7) / f; };

/* Repayment for a principal at a simple yield over d blocks, rounded up to a raw unit. */
const repaymentFor = (principal, yBps, d, market) => roundUp(principal * (1 + yBps / 10000 * d / YEAR), market);

/* Blocks to maturity for an ask at height h. Window orders take the duration the lender picks. */
function askBlocks(ask, h, pick) {
  if (ask.kind === 'order') {
    if (ask.mode === 'term') return ask.duration;
    if (ask.mode === 'window') return pick == null ? null : pick;
    return ask.maturity - h;
  }
  return ask.bond.maturity - h;
}

/* Quote an ask (a borrow order, or a bond unit / shares for resale) at height h.
 * Returns blocks left, face (repayment owed to the buyer), cost and the yield it gives. */
function askQuote(ask, h, pick) {
  const market = ask.market;
  const d = askBlocks(ask, h, pick);
  if (d == null || d <= 0) return null;
  let face, cost, quoted = null;
  if (ask.kind === 'order') {
    face = ask.repayment;
    if (ask.pricing === 'fixed') cost = ask.principal;
    else {
      quoted = ask.pricing === 'window' ? windowYieldAt(ask, d) : twoPointAt(ask.tp, h);
      if (quoted == null) return null;
      cost = Math.max(ask.principal, roundUp(priceForYield(face, quoted, d), market));
    }
  } else {
    const frac = shareFrac(ask);
    face = ask.bond.repayment * frac;
    if (ask.pricing === 'fixed') cost = ask.price;
    else {
      quoted = twoPointAt(ask.tp, h);
      cost = Math.max(ask.floor || 0, roundUp(priceForYield(face, quoted, d), market));
    }
  }
  return { d, face, cost, quoted, yield: yieldForPrice(face, cost, d), pct: cost / face * 100 };
}

/* An ask's curve, for a sparkline. A window order: the yield by the maturity the lender picks.
 * Everything else: the yield a buyer gets if it fills later, from now to its last fill height.
 * Fixed prices have no stored curve, but the yield still moves as maturity gets closer.
 * Points are { d, y }: d is the maturity (window) or blocks from now (the rest). */
function askPath(ask, h, n = 24) {
  if (ask.pricing === 'window') {
    const { min, max } = ask.window;
    return Array.from({ length: n + 1 }, (_, i) => { const d = Math.round(min + (max - min) * i / n); const q = askQuote(ask, h, d); return q ? { d, y: q.yield } : null; }).filter(Boolean);
  }
  const maturity = ask.kind === 'order' ? (ask.mode === 'term' ? null : ask.maturity) : ask.bond.maturity;
  const last = Math.min(ask.expiry - 1, maturity == null ? Infinity : maturity - 1);
  if (!(last > h)) { const q = askQuote(ask, h); return q ? [{ d: 0, y: q.yield }] : []; }
  return Array.from({ length: n + 1 }, (_, i) => { const at = Math.round(h + (last - h) * i / n); const q = askQuote(ask, at); return q ? { d: at - h, y: q.yield } : null; }).filter(Boolean);
}

/* The highest yield a window order offers anywhere in its window, and where. */
function windowBest(ask, h) {
  let best = null;
  for (const d of windowCandidates(ask, null, h)) {
    const q = askQuote(ask, h, d);
    if (q && (!best || q.yield > best.yield)) best = q;
  }
  return best;
}

/* zcs1 window maturity: candidates are the shared window's ends, both curves' breakpoints
 * and the grid heights between; prefer a grid height, then the widest yield gap, then the shorter. */
function windowCandidates(order, offer, h) {
  let lo = order.window.min, hi = order.window.max;
  if (offer) { lo = Math.max(lo, offer.minBlocks); hi = Math.min(hi, offer.maxBlocks); }
  if (lo > hi) return [];
  const set = new Set([lo, hi]);
  for (const p of order.points || []) if (p.d >= lo && p.d <= hi) set.add(p.d);
  if (offer) for (const p of offer.points || []) if (p.d >= lo && p.d <= hi) set.add(p.d);
  for (let m = Math.ceil((h + lo) / GRID) * GRID; m <= h + hi; m += GRID) set.add(m - h);
  return [...set].sort((a, b) => a - b);
}
function pickWindowMaturity(order, offer, h) {
  const options = [];
  for (const d of windowCandidates(order, offer, h)) {
    const q = askQuote(order, h, d), need = offerYieldAt(offer, d);
    if (!q || need == null || q.yield < need) continue;
    options.push({ d, q, grid: (h + d) % GRID === 0, gap: q.yield - need });
  }
  options.sort((a, b) => (b.grid - a.grid) || (b.gap - a.gap) || (a.d - b.d));
  return options[0] || null;
}

/* Collateral cover as the oracle rule measures it: ERG at the oracle price and SigUSD at $1,
 * against the repayment, net of the lender's fee reserve. Other tokens count for nothing. */
function coverage(collateral, repayment, market, oraclePrice) {
  const value = (collateral.erg || 0) * oraclePrice + (collateral.usd || 0);
  const debt = market === 'ERG' ? repayment * oraclePrice : repayment;
  return debt > 0 ? value / debt * 100 : null;
}
/* ERG/USD price at which cover reaches `ratio`. SigUSD debt triggers on a fall, ERG debt on a rise. */
function liquidationPrice(collateral, repayment, market, ratio) {
  const r = ratio / 100, erg = collateral.erg || 0, usd = collateral.usd || 0;
  if (market === 'SigUSD') {
    if (erg <= 0) return { price: null, dir: usd >= r * repayment ? 'never' : 'now' };
    return { price: (r * repayment - usd) / erg, dir: 'below' };
  }
  const den = r * repayment - erg;
  if (den <= 0) return { price: null, dir: 'never' };
  return { price: usd / den, dir: 'above' };
}
/* ERG needed so a SigUSD/ERG loan starts at `ratio` cover. */
function collateralFor(repayment, market, ratio, oraclePrice) {
  return market === 'ERG' ? repayment * ratio / 100 * oraclePrice : repayment * ratio / 100 / oraclePrice;
}

/* Lot auction: opening until start, a straight line to floor at end, held until expiry. */
function lotPrice(lot, h) {
  if (h >= lot.expiry) return null;
  if (h <= lot.start) return lot.opening;
  if (h >= lot.end) return lot.floor;
  return lot.opening + (lot.floor - lot.opening) * (h - lot.start) / (lot.end - lot.start);
}
/* Dutch vault after a liquidation. State 1: a target for the currency the vault must hold, falling
 * from opening to floor basis points of the repayment, then held until expiry. State 4 (excess):
 * the price falls from opening x repayment to zero over the length. */
function vaultAuction(v, h) {
  const elapsed = clamp(h - v.start, 0, v.length);
  if (v.state === 4) {
    const price = v.repayment * v.openBps / 10000 * (1 - elapsed / v.length);
    // A buy lands at h + 1, so the last block a buy can land in is the one before start + length
    return { price, pay: price, bps: v.openBps * (1 - elapsed / v.length), done: h + 1 >= v.start + v.length };
  }
  const bps = v.openBps - (v.openBps - v.floorBps) * elapsed / v.length;
  const target = v.repayment * bps / 10000;
  return { bps, target, pay: Math.max(0, target - v.currency), done: h >= v.start + v.expiry };
}

/* Best-curve envelopes for the rate book.
 * Bids: the exact lower envelope of the searched offers' curves (the lowest yield any lender asks).
 * Asks: the best (highest) offered yield in each tenor bin, joined in a line through the winners. */
const TENOR_BINS = [0, 7, 14, 30, 45, 60, 90, 120, 180, 270, 365, 545, 730].map(x => x * DAY);
function bidEnvelope(bids, [d0, d1], samples = 140) {
  const xs = new Set();
  for (let i = 0; i <= samples; i++) xs.add(Math.round(d0 + (d1 - d0) * i / samples));
  for (const o of bids) {
    for (const p of o.points) if (p.d > d0 && p.d < d1) xs.add(p.d);
    for (const e of [o.minBlocks, o.maxBlocks]) if (e >= d0 && e <= d1) { xs.add(e); if (e - 1 >= d0) xs.add(e - 1); if (e + 1 <= d1) xs.add(e + 1); }
  }
  return [...xs].sort((a, b) => a - b).map(d => {
    let best = null;
    for (const o of bids) { const y = offerYieldAt(o, d); if (y != null && (!best || y < best.y)) best = { d, y, id: o.id }; }
    return best || { d, y: null };
  });
}
function askEnvelope(quotes) {
  // quotes: [{ d, yield, id }] including window-order samples.
  const winners = [];
  for (let i = 0; i < TENOR_BINS.length - 1; i++) {
    const lo = TENOR_BINS[i], hi = TENOR_BINS[i + 1];
    let best = null;
    for (const q of quotes) if (q.d > lo && q.d <= hi && (!best || q.yield > best.yield)) best = q;
    if (best) winners.push({ d: best.d, y: best.yield, id: best.id });
  }
  return winners;
}
function lineAt(line, d) {
  if (!line.length || d < line[0].d || d > line[line.length - 1].d) return null;
  for (let i = 0; i < line.length; i++) {
    if (line[i].d === d) return line[i].y;
    if (i && d < line[i].d) { const a = line[i - 1], b = line[i]; if (a.y == null || b.y == null) return null; return a.y + (b.y - a.y) * (d - a.d) / (b.d - a.d); }
  }
  return null;
}

/* Yield-curve presets. Shapes are built around a level; movements follow the standard set:
 * parallel shifts, bull/bear steepeners and flatteners, and butterflies. t is tenor in [0, 1]. */
const SHAPES = {
  normal: t => 0.78 + 0.44 * Math.sqrt(t),
  flat: () => 1,
  inverted: t => 1.22 - 0.44 * Math.sqrt(t),
  humped: t => 0.86 + 0.34 * Math.sin(Math.PI * Math.min(1, t * 1.25)),
};
const MOVES = {
  up: () => 1, down: () => -1,
  bullSteep: t => -(1 - t), bearSteep: t => t,
  bullFlat: t => -t, bearFlat: t => 1 - t,
  flyUp: t => Math.sin(Math.PI * t), flyDown: t => -Math.sin(Math.PI * t),
};
function spread(points, n, lo, hi) {
  if (n < 2) return [{ d: lo, y: points.length ? curveAt(points, lo) : 0 }];
  return Array.from({ length: n }, (_, i) => {
    const d = Math.round(lo + (hi - lo) * i / (n - 1));
    return { d, y: Math.round(curveAt(points, d)) };
  });
}
function shapeCurve(shape, level, n, lo, hi) {
  const f = SHAPES[shape];
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0 : i / (n - 1);
    return { d: Math.round(lo + (hi - lo) * t), y: Math.max(0, Math.round(level * f(t))) };
  });
}
function moveCurve(points, move, stepBps) {
  if (!points.length) return points;
  const lo = points[0].d, hi = points[points.length - 1].d;
  return points.map(p => ({ ...p, y: Math.max(0, Math.round(p.y + stepBps * MOVES[move](hi === lo ? 0 : (p.d - lo) / (hi - lo)))) }));
}
function resample(points, n) {
  if (!points.length) return points;
  return spread(points, n, points[0].d, points[points.length - 1].d);
}
/* Fit n evenly spaced points to a reference line (the market's best curve), offset in bps. */
function fitTo(line, n, lo, hi, offsetBps = 0) {
  const defined = line.filter(p => p.y != null);
  if (!defined.length) return null;
  return Array.from({ length: n }, (_, i) => {
    const d = Math.round(lo + (hi - lo) * (n === 1 ? 0 : i / (n - 1)));
    let y = lineAt(defined, d);
    if (y == null) y = d < defined[0].d ? defined[0].y : defined[defined.length - 1].y;
    return { d, y: Math.max(0, Math.round(y + offsetBps)) };
  });
}

/* zcs1 maturity grid: at least one grid step away snaps to the nearest multiple (ties go later). */
function snapMaturity(target, h) {
  if (target - h < GRID) return target;
  const lower = Math.floor(target / GRID) * GRID, upper = lower + GRID;
  return target - lower < upper - target ? lower : upper;
}
/* Default order expiry: 5,040 blocks, or half a fixed maturity's term if less. */
const defaultExpiry = (h, maturity) => h + Math.min(5040, maturity ? Math.floor((maturity - h) / 2) : 5040);

/* A shares record's raw unit count: the vault's `shareCount`, or the zcs1 default only when the record has none. */
const shareCount = x => { const n = Number(x?.shares?.shareCount); return Number.isFinite(n) && n > 0 ? n : SHARES; };
/* The part of a bond a holding or ask carries: 1 for a bond unit, its units over the share count for shares. */
const shareFrac = x => (x?.kind === 'shares' ? x.units / shareCount(x) : 1);

module.exports = {
  YEAR, GRID, DAY, SHARES, shareCount, shareFrac, MIN_COVER, DEFAULT_COVER, MIN_MATURITY, MAX_TOKENS, MAX_POINTS, DECIMALS, TENOR_BINS,
  clamp, curveAt, validCurve, offerYieldAt, windowYieldAt, twoPointAt, priceForYield, yieldForPrice,
  roundUp, roundDown, repaymentFor, askBlocks, askQuote, askPath, windowBest, windowCandidates, pickWindowMaturity,
  coverage, liquidationPrice, collateralFor, lotPrice, vaultAuction, bidEnvelope, askEnvelope, lineAt,
  SHAPES, MOVES, shapeCurve, moveCurve, resample, fitTo, snapMaturity, defaultExpiry,
};
