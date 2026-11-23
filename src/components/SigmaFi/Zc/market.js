/* Lightweight client helpers for ZC records. Curves, order books, matching and quotes
 * come from the Lithos Client (`/sigmafi/zc/*`); this module only exposes display helpers
 * and window-slider re-quoting. */
import { DAY, GRID, askQuote, windowBest, coverage, curveAt, lineAt } from './math';

export const bondOf = ask => (ask?.kind === 'order' ? ask : ask?.bond);

/** True when a record is paused solely because an oracle pool refresh tx is in the mempool. */
export const isOracleRefreshingOnly = x =>
  !!x && x.status === 'paused' && Array.isArray(x.reasons) && x.reasons.length > 0 && x.reasons.every(r => r === 'oracleRefreshPending');

/** True when an orderbook row is paused solely for an in-flight oracle refresh. */
export const isBookRowRefreshingOnly = r =>
  !!r && !r.ok && r.reason === 'Oracle refreshing';

/** True when an orderbook row should render as active (not dimmed) in the UI. */
export const isBookRowActive = r => !!r && (r.ok || isBookRowRefreshingOnly(r));

/**
 * Returns the ask's standing and quote. Uses the Lithos Client's server-computed `status`,
 * `reason`, `cov` and `q`; for window orders, evaluates `pick` (if given) or `windowBest`
 * so the headline APR reflects the best maturity in the window rather than the earliest grid
 * height (which can round to 0% on small repayments).
 */
export function askInfo(ask, st, pick) {
  if (!ask) return { a: null, q: null, cov: null, bond: null, guard: null, status: 'flagged', reason: 'Missing', ok: false, refreshing: false, usable: false };
  const bond = bondOf(ask);
  const q = ask.pricing === 'window' && ask.window
    ? ((pick != null ? askQuote(ask, st.height, pick) : windowBest(ask, st.height)) || ask.q)
    : (ask.q || askQuote(ask, st.height));
  const cov = ask.cov != null
    ? ask.cov
    : (bond?.rule === 'oracle' && st.oracle?.price > 0
      ? coverage(bond.collateral, bond.repayment, ask.market, st.oracle.price)
      : null);
  const guard = ask.kind === 'order'
    ? (ask.fillGuard || (ask.guard != null ? { ratio: ask.guard, age: bond?.oracleAge ?? 60 } : null))
    : ask.guard;
  const status = ask.status || 'ok';
  const reason = ask.reason || null;
  const refreshing = isOracleRefreshingOnly(ask);
  const ok = status === 'ok';
  return { a: ask, q, cov, bond, guard, status, reason, ok, refreshing, usable: ok || refreshing };
}

/** Returns the offer's server-computed standing. */
export function offerInfo(o) {
  if (!o) return { o: null, status: 'flagged', reason: 'Missing', ok: false, refreshing: false, usable: false };
  const status = o.status || 'ok';
  const refreshing = isOracleRefreshingOnly(o);
  const ok = status === 'ok';
  return { o, status, reason: o.reason || null, ok, refreshing, usable: ok || refreshing };
}

export const bandFor = T => Math.max(3 * DAY, Math.round(T * 0.22));
export const curveAtTenor = (line, T) => lineAt((line || []).filter(p => p.y != null), T);
export const fmtAmt = (v, market) => `${Number(v).toLocaleString('en-US', { maximumFractionDigits: market === 'ERG' ? 3 : 2, minimumFractionDigits: market === 'ERG' ? 0 : 2 })} ${market}`;
export const isGrid = m => m % GRID === 0;

/** Window curves from `/curves` that passed the active filters (present in `dots`). */
export function visibleWindows(rb) {
  if (!rb?.windows?.length) return [];
  const dotIds = new Set((rb.dots || []).map(q => q.id));
  return rb.windows.filter(w => dotIds.has(w.id));
}

/** Realized APR (bps) of a window order at maturity `d`, accounting for floor & whole-unit rounding when the full ask is available. */
export function windowYieldAtPoint(w, d, askById, h = 0) {
  if (!w || d < w.window.min || d > w.window.max) return null;
  const full = askById?.get?.(w.id);
  if (full) {
    const q = askQuote(full, h, d);
    if (q) return q.yield;
  }
  const c = curveAt(w.points, d);
  return c == null ? w.cap : Math.min(w.cap, c);
}

/* Interpolates between fixed asks: only for fitting a curve through them (`combinedAskLine`), never for display. */
function interpolatedAskAt(rb, d, askById, h = 0) {
  if (!rb) return null;
  const wins = visibleWindows(rb);
  const winIds = new Set(wins.map(w => w.id));
  const plainLine = (rb.askLine || []).filter(p => !winIds.has(p.id));
  let best = lineAt(plainLine, d);
  for (const w of wins) {
    const y = windowYieldAtPoint(w, d, askById, h);
    if (y != null && (best == null || y > best)) best = y;
  }
  return best;
}

/**
 * Best ask APR (bps) at maturity `d` from visible window orders only, or null where no window covers `d`.
 * Fixed-maturity asks are single points, so they are never interpolated into a curve here.
 */
export function bestWindowAskAt(rb, d, askById, h = 0) {
  let best = null;
  for (const w of visibleWindows(rb)) {
    const y = windowYieldAtPoint(w, d, askById, h);
    if (y != null && (best == null || y > best)) best = y;
  }
  return best;
}

/**
 * The solid ask curve [{ d, y }]: visible window orders only, sampled across each window, with a null
 * just outside each one so separate windows never join. Fixed-maturity asks are drawn as dots instead.
 */
export function windowAskLine(rb, askById = null, h = 0) {
  const xs = new Set();
  for (const w of visibleWindows(rb)) {
    xs.add(w.window.min);
    xs.add(w.window.max);
    for (const p of w.points || []) if (p.d >= w.window.min && p.d <= w.window.max) xs.add(p.d);
    for (let i = 1; i < 24; i++) xs.add(Math.round(w.window.min + ((w.window.max - w.window.min) * i) / 24));
    if (w.window.min > 1) xs.add(w.window.min - 1);
    xs.add(w.window.max + 1);
  }
  return [...xs].sort((a, b) => a - b).map(d => ({ d, y: bestWindowAskAt(rb, d, askById, h) }));
}

/** Fixed-maturity ask dots `{ id, d, yield, … }` from `/curves`: every dot that is not a window order. */
export function fixedAskDots(rb) {
  const wins = new Set(visibleWindows(rb).map(w => w.id));
  return (rb?.dots || []).filter(q => !wins.has(q.id) && q.d != null && q.yield != null);
}

/** The fixed ask nearest maturity `d` within `tol` blocks (the higher APR on a tie), or null. */
export function nearestAskDot(dots, d, tol) {
  let best = null;
  for (const q of dots || []) {
    const gap = Math.abs(q.d - d);
    if (gap <= tol && (!best || gap < best.gap || (gap === best.gap && q.yield > best.q.yield))) best = { q, gap };
  }
  return best?.q ?? null;
}

/**
 * Best ask at maturity `d` as `{ y, d }`: a window order covering `d`, or a fixed ask maturing within
 * `tol` blocks of it, whichever pays more. Null when no ask sits there; nothing is interpolated.
 */
export function bestAskNear(rb, d, askById, h = 0, tol = 0) {
  const win = bestWindowAskAt(rb, d, askById, h);
  let best = win == null ? null : { y: win, d };
  for (const q of fixedAskDots(rb)) {
    if (Math.abs(q.d - d) <= tol && (!best || q.yield > best.y || (q.yield === best.y && Math.abs(q.d - d) < Math.abs(best.d - d)))) best = { y: q.yield, d: q.d };
  }
  return best;
}

/**
 * For an orderbook from a Lithos Client that predates same-maturity spreads (no `spreadBlocks`):
 * reads each ask against the bid curve at its own maturity and takes the tightest gap, so bid and ask
 * are never compared across maturities. A window row is read at its quoted maturity, which can miss a
 * tighter gap elsewhere in its window; the client's own answer searches the whole window.
 */
export function withSameMaturitySpread(book, bidLine, anchor) {
  if (!book || book.sameMaturity) return book;
  const line = bidLine || [];
  let tight = null;
  const asks = book.asks.map(r => {
    const bidAtD = r.d == null ? null : lineAt(line, r.d);
    const b = bidAtD == null ? null : Math.round(bidAtD);
    const vsBid = b != null && r.y != null ? b - r.y : null;
    if (vsBid != null && (!tight || vsBid < tight.gap || (vsBid === tight.gap && (r.y > tight.ask || (r.y === tight.ask && r.d < tight.d))))) {
      tight = { gap: vsBid, d: r.d, bid: b, ask: r.y };
    }
    return { ...r, bidAtD: b, vsBid };
  });
  const anchorBid = anchor == null ? null : lineAt(line, anchor);
  return {
    ...book,
    asks,
    spread: tight?.gap ?? null,
    spreadD: tight?.d ?? null,
    spreadBid: tight?.bid ?? null,
    spreadAsk: tight?.ask ?? null,
    anchorBlocks: anchor ?? null,
    anchorBid: anchorBid == null ? null : Math.round(anchorBid),
  };
}

/**
 * Every ask as one line [{ d, y }], fixed asks joined to each other and to window curves. For fitting
 * a curve through the asks (the studio's "Hit asks" and "Join asks"), not for drawing: the joins
 * between fixed asks are not asks anyone posted. Draw `windowAskLine` and the dots instead.
 */
export function combinedAskLine(rb, askById = null, h = 0) {
  if (!rb) return [];
  const wins = visibleWindows(rb);
  if (!wins.length) return rb.askLine || [];
  const winIds = new Set(wins.map(w => w.id));
  const plainLine = (rb.askLine || []).filter(p => !winIds.has(p.id));
  const xs = new Set(plainLine.map(p => p.d));
  for (const w of wins) {
    xs.add(w.window.min);
    xs.add(w.window.max);
    for (const p of w.points || []) {
      if (p.d >= w.window.min && p.d <= w.window.max) xs.add(p.d);
    }
    for (let i = 1; i < 24; i++) {
      xs.add(Math.round(w.window.min + ((w.window.max - w.window.min) * i) / 24));
    }
    if (w.window.min > 1) xs.add(w.window.min - 1);
    xs.add(w.window.max + 1);
  }
  return [...xs]
    .sort((a, b) => a - b)
    .map(d => ({ d, y: interpolatedAskAt(rb, d, askById, h) }));
}
