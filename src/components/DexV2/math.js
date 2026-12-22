/**
 * BigInt raw-unit math, formatting, routing reachability, CL virtual-reserve helpers and
 * Dutch auction curves for LithosDex V2.
 */

export const NANO_PER_ERG = 1_000_000_000n;
export const MIN_FEE_NANO = 1_000_000n;
export const MIN_RENT_NANO = 10_000_000n;
export const FEE_DENOM = 10_000n;
export const DEFAULT_LIMIT_EXPIRY_BLOCKS = 21600;
export const DEFAULT_LIMIT_FILLS = 10;
export const REFRESH_AGE_BLOCKS = 525600;
export const PROVISION_REFRESH_AGE_BLOCKS = 788400;
export const MAX_AUCTION_BATCH = 16;

export const DEFAULT_PARAMS = {
  minLithosFeeErg: 22_000_000n,
  minLitTierErg: 10_000_000n,
  minLitFeeValueErg: 10_000_000n,
  buyLitUnitErg: 10_000_000n,
  minLitDepthErg: 100_000_000_000n,
  litFeeCushionBps: 400,
  publicExecFeeErg: 3_000_000n,
  defaultExpiryBlocks: 720,
  defaultMaxDropBps: 200,
  cowFeeBps: 30,
  cowLpFeeBps: 15,
  cowRollupFeeBps: 15,
  routedTraderBps: 6500,
  routedRollupBps: 2000,
  routedLpBps: 1500,
  arbRebateBps: 5000,
  chainExitFeeErg: 22_000_000n,
  chainLegacyTargetBps: 10,
  chainAllV2TargetBps: 40,
  minRentNanoErg: MIN_RENT_NANO,
  maxStreamChunks: 720,
};

/** Trades worth less than this many nanoERG default to public execution. */
export const SMALL_SWAP_PUBLIC_NANO = 5_000_000_000n;
/** Under this many raw tokens per ERG, small swaps round coarsely. */
export const COARSE_RAW_UNITS_PER_ERG = 1000;
/** Protected fees from this to `CL_PROT_MAX_BPS` clear beside other pools and can cross orders. */
export const CL_PROT_MIN_BPS = 21;
export const CL_PROT_MAX_BPS = 100;
/** Daily volatility bands, in bps: at or under STABLE a pair is quiet, at or over VOLATILE it is volatile. */
export const VOL_STABLE_BPS = 80;
export const VOL_VOLATILE_BPS = 350;
/** A protected swap warns about its wait above this daily move, in bps, or under this share of Lithos blocks. */
export const WAIT_CAUTION_VOL_BPS = 1000;
export const WAIT_CAUTION_LITHOS_SHARE = 0.15;
/** A range deeper than this many times a full-range pool is narrow. */
export const NARROW_DEPTH = 20;
/** Two separate public swaps are worth a warning only when they pay more than this over the Lithos route, in bps. */
export const TWO_SWAP_WARN_GAP_BPS = 500;
/** A new pool's starting price this far from the market, in bps, gets a warning. */
export const PRICE_GAP_WARN_BPS = 500;

/**
 * How many times deeper a range is than a full-range pool holding the same capital, at the middle of
 * the range: 1 / (√r − 1), where r = √(max / min). ±5% gives about 40, ±20% about 8, ±50% about 4.
 */
export function rangeDepth(pMin, pMax) {
  if (!(pMin > 0) || !(pMax > pMin)) return 0;
  const r = Math.sqrt(pMax / pMin);
  const k = 1 / (Math.sqrt(r) - 1);
  return Number.isFinite(k) && k > 0 ? k : 0;
}

/** A range around `spot` `depth` times deeper than full range: spot / r to spot × r, r = (1 + 1/depth)². */
export function rangeForDepth(spot, depth) {
  if (!(spot > 0) || !(depth > 0)) return null;
  const r = (1 + 1 / depth) ** 2;
  return { min: spot / r, max: spot * r };
}

/** Geometric middle of a preset's "4x-8x" depth band, or null. */
export function presetDepth(offsetRange) {
  const nums = String(offsetRange || '').match(/[\d.]+/g)?.map(Number).filter((n) => n > 0) || [];
  if (!nums.length) return null;
  return nums.length === 1 ? nums[0] : Math.sqrt(nums[0] * nums[nums.length - 1]);
}

/** "4x-8x" -> "4×–8×". */
export function fmtDepthBand(offsetRange) {
  return String(offsetRange || '').replace(/x/gi, '×').replace(/-/g, '–');
}

/** The pair's daily realized volatility in bps over 7 days and 24 hours, from the deepest pool with a reading. */
export function pairVolatility(pools, a, b) {
  const onPair = (pools || []).filter(
    (p) => (p.tokenX === a && p.tokenY === b) || (p.tokenX === b && p.tokenY === a),
  );
  onPair.sort((p, q) => Number(big(q.realX) - big(p.realX)));
  const pick = (k) => {
    const hit = onPair.find((p) => Number.isFinite(Number(p[k])) && p[k] != null);
    return hit ? Number(hit[k]) : null;
  };
  return { bps7d: pick('volatility7dBps'), bps24h: pick('volatility24hBps') };
}

/** The highest daily volatility, in bps, across the pools a route names; null with no reading. */
export function routeVolatility(pools, venueIds) {
  const ids = new Set(venueIds || []);
  let worst = null;
  for (const p of pools || []) {
    if (!ids.has(p.poolId)) continue;
    for (const k of ['volatility7dBps', 'volatility24hBps']) {
      const v = p[k];
      if (v != null && Number.isFinite(Number(v)) && (worst == null || Number(v) > worst)) worst = Number(v);
    }
  }
  return worst;
}

/** Most of a routed chain's fee liquidity providers can be paid, in bps of its output. */
export function routingLpMaxBps(params) {
  const lo = Number(params?.chainLegacyTargetBps ?? DEFAULT_PARAMS.chainLegacyTargetBps);
  const hi = Number(params?.chainAllV2TargetBps ?? DEFAULT_PARAMS.chainAllV2TargetBps);
  return Math.max(0, Math.min(hi - lo, hi / 2));
}

/** Raw tokenY per ERG at a display price (Y per ERG), or null when X is not ERG. */
export function rawUnitsPerErg(tokenX, priceYPerX, decY) {
  if (tokenX !== 'ERG' || !(priceYPerX > 0)) return null;
  return priceYPerX * 10 ** Math.max(0, decY);
}

export function big(v) {
  if (typeof v === 'bigint') return v;
  if (v === null || v === undefined || v === '') return 0n;
  try {
    return BigInt(typeof v === 'number' ? Math.trunc(v) : String(v).trim());
  } catch {
    return 0n;
  }
}

export function decimalsOf(token) {
  if (!token) return 0;
  if (token === 'ERG' || token.tokenId === 'ERG') return 9;
  return Number.isFinite(token.decimals) ? token.decimals : 0;
}

/** Decimal string -> BigInt raw units, truncating beyond decimals. Returns null if invalid. */
export function parseRaw(str, decimals = 9) {
  const s = String(str ?? '')
    .replace(/,/g, '')
    .trim();
  if (!s || !/^\d*\.?\d*$/.test(s)) return null;
  const [w = '', f = ''] = s.split('.');
  if (w === '' && f === '') return null;
  const dec = Math.max(0, Math.min(18, decimals));
  const frac = f.slice(0, dec).padEnd(dec, '0');
  try {
    return BigInt(w || '0') * 10n ** BigInt(dec) + BigInt(frac || '0');
  } catch {
    return null;
  }
}

/** Raw BigInt -> JS display Number (for charts, ERG values, prices). */
export function toNum(raw, decimals = 9) {
  const b = big(raw);
  return Number(b) / 10 ** Math.max(0, decimals);
}

/** Floor(raw * (1 - slippage)), safe BigInt. */
export function lessSlippage(raw, slippage) {
  const v = big(raw);
  if (v <= 0n) return 0n;
  const keepBps = BigInt(Math.max(1, Math.round((1 - slippage) * 10000)));
  const out = (v * keepBps) / 10000n;
  return out > 0n ? out : 1n;
}

const nf = (min, max) => new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max });

export function fmtAmt(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a === 0) return '0';
  if (a >= 1e6) return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n);
  if (a >= 1e5) return nf(0, 1).format(n);
  if (a >= 1000) return nf(0, 2).format(n);
  if (a >= 1) return nf(0, 4).format(n);
  if (a >= 0.0001) return nf(0, 6).format(n);
  return n.toExponential(2);
}

/** Exact BigInt raw units -> cleanly formatted display amount (never prints 0 for tiny non-zero). */
export function fmtRaw(raw, decimals = 9, maxDp) {
  const v = big(raw);
  if (v === 0n) return '0';
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const num = Number(abs) / 10 ** Math.max(0, decimals);
  if (maxDp === undefined) {
    if (num > 0 && num < 0.0001) return `${neg ? '> -' : '< '}0.0001`;
    return `${neg ? '-' : ''}${fmtAmt(num)}`;
  }
  const base = 10n ** BigInt(Math.max(0, decimals));
  const whole = abs / base;
  const frac = abs % base;
  let fracStr = '';
  if (maxDp > 0 && decimals > 0) {
    fracStr = frac.toString().padStart(decimals, '0').slice(0, maxDp).replace(/0+$/, '');
  }
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (whole === 0n && !fracStr) {
    const threshold = 10 ** -Math.min(maxDp, decimals);
    return `${neg ? '> -' : '< '}${threshold}`;
  }
  return `${neg ? '-' : ''}${wholeStr}${fracStr ? `.${fracStr}` : ''}`;
}

/** Exact truncated decimal string suitable for numeric input fields (never rounds up, no commas). */
export function rawToInputStr(raw, decimals = 9, maxDp = 6) {
  const v = big(raw);
  if (v <= 0n) return '';
  const dec = Math.max(0, decimals);
  const dp = Math.min(dec, maxDp);
  const base = 10n ** BigInt(dec);
  const whole = v / base;
  const frac = v % base;
  const fracStr = dp > 0 ? frac.toString().padStart(dec, '0').slice(0, dp).replace(/0+$/, '') : '';
  if (whole === 0n && !fracStr) return '';
  return `${whole.toString()}${fracStr ? `.${fracStr}` : ''}`;
}

export function fmtErg(ergNum) {
  if (ergNum == null || !Number.isFinite(ergNum)) return '—';
  return nf(0, Math.abs(ergNum) < 0.01 ? 4 : 3).format(ergNum);
}

export function fmtNanoErg(raw, dp) {
  const n = toNum(raw, 9);
  if (dp != null) return nf(0, dp).format(n);
  return fmtErg(n);
}

export function fmtPrice(n) {
  if (n == null || !Number.isFinite(n) || n <= 0) return '—';
  const a = Math.abs(n);
  if (a >= 1000) return nf(2, 2).format(n);
  if (a >= 1) return nf(2, 4).format(n);
  if (a >= 0.001) return nf(4, 6).format(n);
  return n.toPrecision(4);
}

/** An amount's worth in ERG at the pools' midpoints, for a hint beside it; empty when unknown. */
export function fmtErgValue(n) {
  if (n == null || !Number.isFinite(n) || n <= 0) return '';
  if (n < 0.0001) return '≈ <0.0001 ERG';
  return `≈ ${fmtAmt(n)} ERG`;
}

/** A display amount of `tokenId` in ERG, or 0 when no pool prices it. */
export function ergValueOf(tokensMap, tokenId, displayAmount) {
  const v = tokensMap?.[tokenId]?.erg || 0;
  return v > 0 && Number.isFinite(displayAmount) ? displayAmount * v : 0;
}

/** Raw units of `tok` worth `nano` nanoERG at its ERG value, rounded up; null when no pool prices it. */
export function nanoErgToRaw(nano, tok) {
  if (tok?.tokenId === 'ERG') return big(nano);
  const erg = tok?.erg || 0;
  if (!(erg > 0)) return null;
  const raw = (Number(nano) / 1e9 / erg) * 10 ** decimalsOf(tok);
  return Number.isFinite(raw) ? BigInt(Math.ceil(raw)) : null;
}

export function fmtCompact(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function fmtPct(frac, dp = 2) {
  if (frac == null || !Number.isFinite(frac)) return '—';
  return `${nf(0, dp).format(frac * 100)}%`;
}

export function fmtBps(bps, dp = 2) {
  if (bps == null || !Number.isFinite(Number(bps))) return '—';
  return fmtPct(Number(bps) / 10000, dp);
}

export function fmtApr(frac) {
  if (frac == null || !Number.isFinite(frac) || frac < 0) return '—';
  if (frac === 0) return '0%';
  const pct = frac * 100;
  if (pct < 0.01) return '<0.01%';
  if (pct >= 1000) return `${nf(0, 0).format(pct)}%`;
  if (pct >= 100) return `${nf(0, 1).format(pct)}%`;
  return `${nf(0, 2).format(pct)}%`;
}

export function shortId(id, head = 6, tail = 4) {
  if (!id || typeof id !== 'string') return '—';
  if (id.length <= head + tail + 2) return id;
  return `${id.slice(0, head)}…${id.slice(-tail)}`;
}

/** A CL position's name, from its pair's tickers. Minted on chain with it, where the client keeps 64 characters. */
export const clPositionName = (tickerX, tickerY) => `LithosDex V2 ${tickerX}/${tickerY} CL Position`.slice(0, 64);

/** Canonical LD2 pair ordering: ERG is always X; token/token pairs use signed byte-0 lexicographic order. */
export function canonicalPair(a, b) {
  if (a === 'ERG') return [a, b, false];
  if (b === 'ERG') return [b, a, true];
  const sa = (parseInt(String(a).slice(0, 2), 16) << 24) >> 24;
  const sb = (parseInt(String(b).slice(0, 2), 16) << 24) >> 24;
  const cmp = sa !== sb ? sa - sb : String(a).localeCompare(String(b));
  return cmp <= 0 ? [a, b, false] : [b, a, true];
}

/** Ergo targets two-minute blocks. */
export function blocksToTime(b) {
  const n = Math.max(0, Math.round(Number(b) || 0));
  if (n === 0) return 'now';
  const mins = n * 2;
  if (mins < 90) return `~${mins} min`;
  if (mins < 60 * 24) return `~${Math.round(mins / 60)} h`;
  const d = Math.round(mins / 1440);
  return `~${d} ${d === 1 ? 'day' : 'days'}`;
}

export function fmtAge(ts, now = Date.now()) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '—';
  const secs = Math.max(0, Math.floor((now - t) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

/* ---------- Pool pricing & routing graph helpers ---------- */

export function poolSpotPrice(pool, tokensMap) {
  if (!pool) return 0;
  const sx = Number(big(pool.realX) + big(pool.virtualX));
  const sy = Number(big(pool.realY) + big(pool.virtualY));
  if (sx <= 0 || sy <= 0) return 0;
  const decX = decimalsOf(tokensMap?.[pool.tokenX]);
  const decY = decimalsOf(tokensMap?.[pool.tokenY]);
  return (sy / 10 ** decY) / (sx / 10 ** decX);
}

export function poolFees(pool) {
  const pol = (pool?.policy || []).map((x) => Number(x));
  if (pol.length < 2) return { publicBps: 100, protectedBps: 45, publicPaidBps: 20, protectedPaidBps: 15, compoundBps: 0 };
  const publicBps = Math.max(0, 10000 - pol[0]);
  const protectedBps = Math.max(0, 10000 - pol[1]);
  if (pool?.kind === 'CL') {
    return { publicBps, protectedBps, publicPaidBps: pol[2] ?? 15, protectedPaidBps: pol[2] ?? 15, compoundBps: pol[4] ?? 0 };
  }
  return { publicBps, protectedBps, publicPaidBps: pol[2] ?? 20, protectedPaidBps: pol[3] ?? 15, compoundBps: 0 };
}

/**
 * The real reserves' worth in ERG at the pools' midpoints. With one side unpriced, the pool's own
 * spot prices it: twice the priced side. 0 when neither side is priced.
 */
export function poolLiquidityErg(pool, tokensMap) {
  if (!pool) return 0;
  const xTok = tokensMap?.[pool.tokenX];
  const yTok = tokensMap?.[pool.tokenY];
  const xErg = (xTok?.erg || 0) * toNum(pool.realX, decimalsOf(xTok));
  const yErg = (yTok?.erg || 0) * toNum(pool.realY, decimalsOf(yTok));
  if (xErg > 0 && yErg > 0) return xErg + yErg;
  return 2 * (xErg || yErg);
}

/**
 * Combine external AMM pools (ErgoDEX and Mew from `GET /dex/v2/market`) into one spot price of
 * `tokenX` in `tokenY` display units, weighted by `depthErg` (geometric mean, so the result is
 * invariant to pair direction and resists extreme-priced dust pools). Falls back to
 * `sqrt(reserveA * reserveB)` weighting when no pool carries an ERG depth reading.
 */
export function externalMarketPrice(market, tokenX, tokenY) {
  if (!market || !Array.isArray(market.pools) || !market.pools.length) return null;
  const same = market.tokenA === tokenX && market.tokenB === tokenY;
  const rev = market.tokenA === tokenY && market.tokenB === tokenX;
  if (!same && !rev) return null;

  const valid = [];
  for (const p of market.pools) {
    const rawP = Number(p.price);
    if (!(rawP > 0) || !Number.isFinite(rawP)) continue;
    const price = same ? rawP : 1 / rawP;
    const depthNano = p.depthErg != null ? Number(p.depthErg) : 0;
    const rA = Number(p.reserveA || 0);
    const rB = Number(p.reserveB || 0);
    const fallbackW = rA > 0 && rB > 0 ? Math.sqrt(rA * rB) : 0;
    valid.push({
      pool: p,
      price,
      depthNano: Number.isFinite(depthNano) && depthNano > 0 ? depthNano : 0,
      fallbackW: Number.isFinite(fallbackW) && fallbackW > 0 ? fallbackW : 0,
    });
  }
  if (!valid.length) return null;

  const hasDepth = valid.some((v) => v.depthNano > 0);
  const used = hasDepth ? valid.filter((v) => v.depthNano > 0) : valid.filter((v) => v.fallbackW > 0);
  if (!used.length) return null;

  let wSum = 0;
  let logSum = 0;
  let depthNanoSum = 0;
  const sourceSet = new Set();
  for (const v of used) {
    const w = hasDepth ? v.depthNano : v.fallbackW;
    wSum += w;
    logSum += w * Math.log(v.price);
    depthNanoSum += v.depthNano;
    if (v.pool.source) sourceSet.add(v.pool.source);
  }
  if (!(wSum > 0)) return null;
  const price = Math.exp(logSum / wSum);
  if (!(price > 0) || !Number.isFinite(price)) return null;

  return {
    price,
    source: 'market',
    pool: null,
    sources: [...sourceSet],
    poolCount: used.length,
    depthErg: hasDepth ? depthNanoSum / 1e9 : null,
    complete: market.complete !== false,
  };
}

/**
 * The market price of X in Y, display units, in priority order:
 *   1. The V2 pool on the same pair with the largest `realX × realY`.
 *   2. External ErgoDEX and Mew pools on the pair (`GET /dex/v2/market`), weighted by `depthErg`.
 *   3. Both tokens' ERG values at V2 pool midpoints.
 * Null when no source prices the pair.
 */
export function marketPrice(pools, tokensMap, tokenX, tokenY, market = null) {
  let deepest = null;
  let depth = 0n;
  for (const p of pools || []) {
    const same = p.tokenX === tokenX && p.tokenY === tokenY;
    if (!same && !(p.tokenX === tokenY && p.tokenY === tokenX)) continue;
    const d = big(p.realX) * big(p.realY);
    if (d > depth) {
      deepest = { pool: p, same };
      depth = d;
    }
  }
  if (deepest) {
    const sp = poolSpotPrice(deepest.pool, tokensMap);
    if (sp > 0) return { price: deepest.same ? sp : 1 / sp, source: 'v2-pool', pool: deepest.pool };
  }
  const ext = externalMarketPrice(market, tokenX, tokenY);
  if (ext) return ext;
  const xErg = tokensMap?.[tokenX]?.erg || 0;
  const yErg = tokensMap?.[tokenY]?.erg || 0;
  return xErg > 0 && yErg > 0 ? { price: xErg / yErg, source: 'v2-erg', pool: null } : null;
}

/** Human-readable label for a `marketPrice` result's source. */
export function marketSourceLabel(mkt, tickerX, tickerY) {
  if (!mkt) return null;
  if (mkt.pool) {
    if (mkt.pool.kind === 'CL') return clPositionName(tickerX, tickerY);
    return `${tickerX}/${tickerY} ${mkt.pool.isHub ? 'hub' : 'pool'}`;
  }
  if (mkt.source === 'market') {
    const names = (mkt.sources || []).map((s) => (s === 'ergodex' ? 'ErgoDEX' : s === 'mew' ? 'Mew' : s));
    const who = names.length ? names.join(' & ') : 'ErgoDEX / Mew';
    const depth =
      mkt.depthErg != null
        ? ` · ${mkt.depthErg >= 10 ? fmtCompact(mkt.depthErg) : fmtErg(mkt.depthErg)} ERG depth`
        : '';
    return `${who}${depth}`;
  }
  return 'V2 pools through ERG';
}

/**
 * The share of a new full-range pool's deposit that arbitrage takes when the pool opens at `ratio` times the
 * market price: (√r − 1)² / (1 + r), before fees. 2× or ½× loses about 5.7%.
 */
export function mispriceLoss(ratio) {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return 0;
  return (Math.sqrt(ratio) - 1) ** 2 / (1 + ratio);
}

/**
 * Annualized fee APR as a decimal fraction (0.142 = 14.2%): the last 24 hours' fees the pool kept,
 * paid out and compounded, over its liquidity. Null until the stats collector has read the pool.
 */
export function poolApr(pool, tokensMap) {
  if (!pool || pool.fees24hErg == null) return null;
  const liq = poolLiquidityErg(pool, tokensMap);
  if (!(liq > 0)) return null;
  return (toNum(pool.fees24hErg, 9) * 365) / liq;
}

/**
 * BFS across live V2 pools to test whether any 1..maxHops route connects tokenA -> tokenB.
 * Returns the shortest array of pools or null.
 */
export function findShortestPoolPath(pools, tokenA, tokenB, maxHops = 4) {
  if (!tokenA || !tokenB || tokenA === tokenB || !pools?.length) return null;
  // Direct pool check first
  const direct = pools.filter(
    (p) =>
      ((p.tokenX === tokenA && p.tokenY === tokenB && big(p.realY) > 0n) ||
        (p.tokenY === tokenA && p.tokenX === tokenB && big(p.realX) > 0n)),
  );
  if (direct.length) {
    // Pick deepest full-range/hub pool first
    direct.sort((a, b) => (b.isHub ? 1 : 0) - (a.isHub ? 1 : 0) || Number(big(b.realX) - big(a.realX)));
    return [direct[0]];
  }

  const adj = new Map();
  for (const p of pools) {
    if (big(p.realY) > 0n) {
      if (!adj.has(p.tokenX)) adj.set(p.tokenX, []);
      adj.get(p.tokenX).push({ next: p.tokenY, pool: p });
    }
    if (big(p.realX) > 0n) {
      if (!adj.has(p.tokenY)) adj.set(p.tokenY, []);
      adj.get(p.tokenY).push({ next: p.tokenX, pool: p });
    }
  }

  const queue = [{ asset: tokenA, path: [] }];
  const visited = new Set([tokenA]);
  while (queue.length) {
    const { asset, path } = queue.shift();
    if (path.length >= maxHops) continue;
    for (const edge of adj.get(asset) || []) {
      if (visited.has(edge.next)) continue;
      const nextPath = [...path, edge.pool];
      if (edge.next === tokenB) return nextPath;
      visited.add(edge.next);
      queue.push({ asset: edge.next, path: nextPath });
    }
  }
  return null;
}

/**
 * Given a desired CL range `[pMin, pMax]` (in Y per X display units) around current spot price `pSpot`,
 * plus a deposit amount of X (display) or Y (display), compute exact shifted reserves `(realX, realY, virtualX, virtualY)`
 * in raw units matching LD2SwapMath's shifted constant-product curve.
 */
export function computeCLReserves({ pSpot, pMin, pMax, amountX, amountY, decX, decY }) {
  if (!(pSpot > 0) || !(pMin > 0) || !(pMax > pMin)) return null;
  const sCur = Math.sqrt(Math.max(pMin, Math.min(pMax, pSpot)));
  const sLo = Math.sqrt(pMin);
  const sHi = Math.sqrt(pMax);
  // Standard Uniswap V3 / shifted-curve liquidity L in display units:
  // dx = L * (1/sCur - 1/sHi), dy = L * (sCur - sLo)
  // virtualX = L / sHi, virtualY = L * sLo
  const invSpan = 1 / sCur - 1 / sHi;
  const linSpan = sCur - sLo;

  let L = 0;
  if (amountX > 0 && invSpan > 1e-12) {
    L = amountX / invSpan;
  } else if (amountY > 0 && linSpan > 1e-12) {
    L = amountY / linSpan;
  } else {
    return null;
  }

  const realXDisp = invSpan > 1e-12 ? L * invSpan : 0;
  const realYDisp = linSpan > 1e-12 ? L * linSpan : 0;
  const virtXDisp = L / sHi;
  const virtYDisp = L * sLo;

  const toRawSafe = (v, d) => {
    const raw = BigInt(Math.max(0, Math.round(v * 10 ** d)));
    return raw;
  };

  return {
    realXDisp,
    realYDisp,
    realX: toRawSafe(realXDisp, decX),
    realY: toRawSafe(realYDisp, decY),
    virtualX: toRawSafe(virtXDisp, decX) || 1n,
    virtualY: toRawSafe(virtYDisp, decY) || 1n,
    inRange: pSpot >= pMin && pSpot <= pMax,
  };
}

/**
 * Given fixed real reserves `(realX, realY)` on an existing CL position and a desired new price band
 * `[pMin, pMax]` (in display Y per X), solve the shifted-curve quadratic for the exact `(virtualX, virtualY)`
 * offsets in raw units, plus the resulting implied spot price.
 */
export function computeCLOffsetsForRange({ realX, realY, pMin, pMax, decX, decY }) {
  const rx = Number(big(realX));
  const ry = Number(big(realY));
  if ((rx <= 0 && ry <= 0) || !(pMin > 0) || !(pMax > pMin)) return null;
  const scale = 10 ** (decY - decX); // display Y/X -> raw Y/X
  const rawMin = pMin * scale;
  const rawMax = pMax * scale;
  if (!(rawMin > 0) || !(rawMax > rawMin)) return null;

  const g = Math.sqrt(rawMin * rawMax); // virtualY / virtualX
  const R = Math.sqrt(rawMax / rawMin); // (realX/vx + 1) * (realY/vy + 1) > 1
  if (!(g > 0) || !(R > 1)) return null;

  const a = (rx * ry) / g;
  const b = rx + ry / g;
  let t = 0;
  if (a > 0) {
    const disc = b * b + 4 * a * (R - 1);
    t = (-b + Math.sqrt(disc)) / (2 * a);
  } else if (b > 0) {
    t = (R - 1) / b;
  }
  if (!(t > 0) || !Number.isFinite(t)) return null;

  const vxNum = 1 / t;
  const vyNum = g * vxNum;
  const MAX_LONG = 9_223_372_036_854_775_807n;
  if (!Number.isFinite(vxNum) || !Number.isFinite(vyNum) || vxNum < 1 || vyNum < 1) return null;
  if (vxNum > 9e18 || vyNum > 9e18) return null;

  const virtualX = BigInt(Math.max(1, Math.round(vxNum)));
  const virtualY = BigInt(Math.max(1, Math.round(vyNum)));
  if (virtualX > MAX_LONG || virtualY > MAX_LONG) return null;

  const sx = rx + Number(virtualX);
  const sy = ry + Number(virtualY);
  const k = sx * sy;
  const invScale = 10 ** (decX - decY);
  return {
    virtualX,
    virtualY,
    actualMin: ((Number(virtualY) * Number(virtualY)) / k) * invScale,
    actualMax: (k / (Number(virtualX) * Number(virtualX))) * invScale,
    impliedSpot: (sy / sx) * invScale,
  };
}

/**
 * Compute raw `minOutput` for a limit order given raw `amountIn` and a display price `priceOutPerIn`
 * (`tokenOut` display units per 1 `tokenIn` display unit). Rounds up so the limit rate is at least the target.
 */
export function limitMinOutFromPrice(amountInRaw, priceOutPerIn, decIn, decOut) {
  const amt = big(amountInRaw);
  if (amt <= 0n || !(priceOutPerIn > 0) || !Number.isFinite(priceOutPerIn)) return 0n;
  const dispIn = Number(amt) / 10 ** Math.max(0, decIn);
  const dispOut = dispIn * priceOutPerIn;
  const rawOut = Math.ceil(dispOut * 10 ** Math.max(0, decOut));
  if (!Number.isFinite(rawOut) || rawOut <= 0) return 0n;
  return BigInt(rawOut);
}

/**
 * What each chunk of a TWAP stream must pay. `priceOutPerIn` is the trader's own floor price; 0 puts
 * the floor `below` (0.05 = 5%) under the chunk quote. `least` is the smallest output a chunk may ask for.
 * `gap` is how far the floor sits under the chunk quote, negative when it sits above.
 */
export function twapFloor({ chunkInRaw, chunkOutRaw, totalOutRaw, chunks, priceOutPerIn, below, least, decIn, decOut }) {
  const wanted =
    priceOutPerIn > 0
      ? limitMinOutFromPrice(chunkInRaw, priceOutPerIn, decIn, decOut)
      : ceilDiv(lessSlippage(totalOutRaw, below), chunks);
  const chunkMinOutRaw = wanted > least ? wanted : least;
  return {
    chunkMinOutRaw,
    minOutTotalRaw: chunkMinOutRaw * BigInt(chunks),
    price: toNum(chunkInRaw, decIn) > 0 ? toNum(chunkMinOutRaw, decOut) / toNum(chunkInRaw, decIn) : 0,
    gap: chunkOutRaw > 0n ? 1 - Number(chunkMinOutRaw) / Number(chunkOutRaw) : 0,
  };
}

/**
 * How fast a TWAP stream's own chunks wear its price down while nobody else trades: the b of a pool's
 * output curve, a k / (1 + b k) for k chunks, drawn through one chunk and all of them at once.
 */
function ownImpact(chunkOut, atOnce, chunks) {
  const one = Number(chunkOut);
  const all = Number(atOnce);
  return chunks > 1 && all > one ? Math.max(0, (one * chunks - all) / (chunks * (all - one))) : 0;
}

/**
 * What the first `done` of a stream's `chunks` buy while nobody else trades. `chunkOut` is the first
 * chunk's output and `atOnce` that of the whole amount sold at once.
 */
export function streamOut(chunkOut, atOnce, chunks, done) {
  if (done >= chunks) return big(atOnce);
  const b = ownImpact(chunkOut, atOnce, chunks);
  return BigInt(Math.round((Number(chunkOut) * (1 + b) * done) / (1 + b * done)));
}

/** How many of a stream's chunks fill before its own price impact takes the next one under `chunkMinOut`. */
export function chunksAboveFloor(chunkOut, atOnce, chunks, chunkMinOut) {
  const b = ownImpact(chunkOut, atOnce, chunks);
  const floor = Number(chunkMinOut);
  for (let k = 2; k <= chunks; k++) {
    if ((Number(chunkOut) * (1 + b)) / ((1 + b * k) * (1 + b * (k - 1))) < floor) return k - 1;
  }
  return chunks;
}

/** Ceil(a / b) for positive BigInts. */
export function ceilDiv(a, b) {
  const x = big(a);
  const y = big(b);
  if (x <= 0n || y <= 0n) return 0n;
  return (x + y - 1n) / y;
}

/** Exact LD2Settlement.auctionPrice curve points for SVG plotting. */
export function auctionCurvePoints(a) {
  const start = Number(a.startHeight);
  const half = Math.max(1, Number(a.halvingBlocks));
  const maxH = Math.max(1, Number(a.maxHalvings));
  const openErg = toNum(a.openingNanoErg, 9);
  const pts = [];
  for (let i = 0; i <= maxH; i++) {
    const h = start + i * half;
    const price = i >= maxH ? 0 : openErg / 2 ** i;
    pts.push({ x: h, y: price });
  }
  return pts;
}

export function auctionPriceAt(a, height) {
  const start = Number(a.startHeight);
  if (height <= start) return null;
  const elapsed = height - start;
  const half = Math.max(1, Number(a.halvingBlocks));
  const maxH = Math.max(0, Number(a.maxHalvings));
  const halvings = Math.floor(elapsed / half);
  if (halvings >= maxH) return 0;
  const openErg = toNum(a.openingNanoErg, 9);
  const top = openErg / 2 ** halvings;
  const twoHalf = half * 2;
  return (top * (twoHalf - (elapsed % half))) / twoHalf;
}
