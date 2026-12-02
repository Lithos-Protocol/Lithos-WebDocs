/* Pure adapters between Lithos Client `/sigmafi/zc/*` JSON and the ZC Standard UI models.
 * Raw amounts cross the wire as integer decimal strings; this module handles BigInt-safe
 * conversion to/from display units and builds exact request bodies for all 19 writes + simulate. */
import { SHARES, DAY } from './math';

export const SIGUSD_ID = '03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04';
export const LIT_ID = 'c1980d829988229516430a47a5eca376060b6ce859616db0936e78ab25cb6de7';
export const NANO_ERG = 1_000_000_000;
export const DEFAULT_DEFAULTS = {
  minerFeeNanoErg: '1000000',
  gridBlocks: 21600,
  blocksPerYear: 262800,
  orderExpiryBlocks: 5040,
  orderExpiryFeeNanoErg: '5000000',
  orderOracleAge: 60,
  offerOracleAge: 30,
  offerMinBlocks: 1,
  offerMaxBlocks: 262800,
  offerExpiryBlocks: 5040,
  askExpiryBlocks: 5040,
  batcherFeeNanoErg: '5000000',
  tokenOfferMinFillBps: 100,
  tokenOfferRewardBudgetNanoErg: '200000000',
  reserveNanoErg: '50000000',
  mintFeeNanoErg: '5000000',
  pullFeeNanoErg: '5000000',
  askRefundFeeNanoErg: '2000000',
  tokenOfferErgFundingNanoErg: '500000000',
  askMinFill: '1',
  offerMinPrice: '1',
  saleGuardOracleAge: 30,
  shareCount: '100000000',
  shareDecimals: 6,
  shareVault: 'selective',
  selectiveThreshold: '100',
  auctionLength: 720,
  auctionExpiry: 2160,
  lotFallBlocks: 720,
  lotHoldBlocks: 2160,
  lotRefundFeeNanoErg: '2000000',
  wrapMintFeeNanoErg: '5000000',
  wrapRefreshReserveNanoErg: '30000000',
  refreshAgeBlocks: 525600,
  refreshBountyNanoErg: '10000000',
  quoteBlocks: 3,
  minBatchingFeeNanoErg: '2000000',
};

export const marketDecimals = market => (market === 'ERG' ? 9 : 2);
export const isHex64 = s => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s.trim());

/** Exact raw integer string from a display number or decimal string, rounded down to `decimals`. */
export function toRaw(value, decimals = 0, round = 'floor') {
  if (value == null || value === '') return null;
  let str;
  if (typeof value === 'bigint') return value >= 0n ? value.toString() : null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    str = value.toFixed(Math.min(18, Math.max(decimals + 4, 12)));
  } else {
    str = String(value).trim();
  }
  if (!/^\d+(\.\d+)?$/.test(str)) return null;
  const [whole, frac = ''] = str.split('.');
  const scale = 10n ** BigInt(decimals);
  const head = frac.slice(0, decimals).padEnd(decimals, '0');
  const tail = frac.slice(decimals);
  let raw = BigInt(whole || '0') * scale + BigInt(head || '0');
  if (round === 'ceil' && /[1-9]/.test(tail)) raw += 1n;
  else if (round === 'round' && tail.length > 0 && Number(tail[0]) >= 5) raw += 1n;
  return raw.toString();
}

/** Display number from a raw integer string or number. */
export function fromRaw(raw, decimals = 0) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return decimals === 0 ? n : n / 10 ** decimals;
}

export const fromMarket = (raw, market) => fromRaw(raw, marketDecimals(market));
export const toMarket = (value, market, round = 'floor') => toRaw(value, marketDecimals(market), round);
export const fromErg = raw => fromRaw(raw, 9);
export const toErg = (value, round = 'floor') => toRaw(value, 9, round);

/** Human-readable status reason matching the mock's labels. */
export function reasonText(reasons, status, guardRatio) {
  if (status === 'expired') return 'Expired';
  if (status === 'spent') return 'Spent';
  const code = Array.isArray(reasons) ? reasons[0] : reasons;
  switch (code) {
    case 'oracleStale': return 'Oracle stale';
    case 'oracleRefreshPending': return 'Oracle refreshing';
    case 'guard': return guardRatio ? `Guard ${guardRatio}%` : 'Guard paused';
    case 'underRatio': return 'Under its ratio';
    case 'settled': return 'Bond settled';
    case 'origin': return 'Origin not verified';
    case 'expression': return 'Unknown expression';
    case 'disclosure': return 'Script not disclosed';
    case 'terms': return 'Invalid terms';
    case 'feeBelowFloor': return 'Fee below floor';
    case 'budget': return 'Budget exhausted';
    default: return code || (status && status !== 'ok' ? status : null);
  }
}

/** Build a UI token display record from a raw `{ tokenId, amount }` and the shared token dictionary. */
export function describeToken(tokenId, rawAmount, tokenMap = {}) {
  const id = String(tokenId || '').toLowerCase();
  const meta = tokenMap[id] || null;
  if (id === SIGUSD_ID) {
    return {
      id,
      ticker: 'SigUSD',
      name: 'SigmaUSD',
      decimals: 2,
      kind: 'token',
      verified: true,
      usd: 1,
      amount: rawAmount != null ? fromRaw(rawAmount, 2) : undefined,
      rawAmount: rawAmount != null ? String(rawAmount) : undefined,
    };
  }
  const decimals = meta?.decimals ?? (id === LIT_ID ? 9 : 0);
  const amount = rawAmount != null ? fromRaw(rawAmount, decimals) : undefined;
  const base = {
    id,
    ticker: meta?.ticker || meta?.name || (id === LIT_ID ? 'LIT' : `${id.slice(0, 6)}…`),
    name: meta?.name || (id === LIT_ID ? 'Lithos' : null),
    decimals,
    verified: meta?.verified ?? false,
    unverified: meta ? !meta.verified : false,
    usd: meta?.displayPrice?.usd ?? null,
    amount,
    rawAmount: rawAmount != null ? String(rawAmount) : undefined,
  };
  if (meta?.kind === 'provision') {
    return {
      ...base,
      ticker: meta.ticker || 'LD-NFT',
      name: meta.name || 'LithosDex Provision',
      decimals: 0,
      kind: 'provision',
      verified: true,
      unverified: false,
      pool: meta.pool || 'LithosDex',
      liquidity: meta.liquidity || '—',
      fees: meta.fees || '—',
      amount: rawAmount != null ? Number(rawAmount) : 1,
    };
  }
  if (meta?.kind === 'wrapReceipt') {
    const innerId = meta.wrap?.token?.toLowerCase();
    const inner = innerId ? describeToken(innerId, meta.wrap?.amount, tokenMap) : null;
    return {
      ...base,
      ticker: meta.name || `ZCS-Wrap-${id.slice(0, 6)}`,
      name: inner ? `Wrapped ${inner.name || inner.ticker}` : meta.name || 'Wrapped position',
      decimals: 0,
      kind: 'receipt',
      verified: true,
      unverified: false,
      wraps: inner,
      wrap: meta.wrap,
      amount: rawAmount != null ? Number(rawAmount) : 1,
    };
  }
  if (meta?.kind === 'bondUnit') {
    return {
      ...base,
      kind: 'bond',
      verified: true,
      unverified: false,
      bond: meta.bond ? adaptBond(meta.bond, tokenMap) : null,
    };
  }
  if (meta?.kind === 'shares') {
    return {
      ...base,
      kind: 'shares',
      decimals: 6,
      verified: true,
      unverified: false,
      bond: meta.bond ? adaptBond(meta.bond, tokenMap) : null,
      shares: meta.shares || null,
    };
  }
  return { ...base, kind: 'token' };
}

/** Convert API `{ nanoErg, tokens: [{ tokenId, amount }] }` into UI `{ erg, usd, tokens }`. */
export function adaptCollateral(col, tokenMap = {}) {
  if (!col) return { erg: 0, usd: 0, tokens: [] };
  const erg = fromErg(col.nanoErg) ?? 0;
  let usd = 0;
  const tokens = [];
  for (const t of col.tokens || []) {
    const id = String(t.tokenId || '').toLowerCase();
    if (id === SIGUSD_ID) {
      usd += fromRaw(t.amount, 2) ?? 0;
    } else {
      tokens.push(describeToken(id, t.amount, tokenMap));
    }
  }
  return { erg, usd, tokens };
}

/** Convert API Bond JSON to UI bond object. Handles both live and settled bonds safely. */
export function adaptBond(raw, tokenMap = {}) {
  if (!raw) return null;
  const inferredMarket = raw.market || (() => {
    const s = raw.settlement;
    if (!s) return 'SigUSD';
    if ((s.tokens || []).some(t => String(t.tokenId || '').toLowerCase() === SIGUSD_ID)) return 'SigUSD';
    if (s.nanoErg && BigInt(s.nanoErg) > 10_000_000n) return 'ERG';
    return 'SigUSD';
  })();
  const market = inferredMarket;
  const ruleKind = raw.rule?.kind || 'maturity';
  const settlement = raw.settlement
    ? (() => {
        const out = {};
        const ergVal = fromErg(raw.settlement.nanoErg);
        if (ergVal > 0) out.ERG = ergVal;
        for (const t of raw.settlement.tokens || []) {
          const id = String(t.tokenId || '').toLowerCase();
          if (id === SIGUSD_ID) out.SigUSD = (out.SigUSD || 0) + (fromRaw(t.amount, 2) || 0);
          else {
            const d = describeToken(id, t.amount, tokenMap);
            out[d.ticker] = (out[d.ticker] || 0) + (d.amount || 0);
          }
        }
        return out;
      })()
    : null;
  return {
    id: raw.assetId,
    stateBoxId: raw.stateBoxId,
    created: raw.stateCreated ?? raw.start ?? 0,
    state: raw.state || 'live',
    market,
    borrowerHash: raw.borrowerHash || null,
    principal: raw.principal != null ? fromMarket(raw.principal, market) : null,
    repayment: raw.repayment != null ? fromMarket(raw.repayment, market) : null,
    start: raw.start ?? 0,
    maturity: raw.maturity ?? 0,
    timing: raw.timing || 'fixed',
    reserve: raw.reserveNanoErg != null ? fromErg(raw.reserveNanoErg) : 0.05,
    collateral: adaptCollateral(raw.collateral, tokenMap),
    rule: ruleKind,
    ruleHash: raw.rule?.hash || null,
    ratio: raw.rule?.ratioBps != null ? raw.rule.ratioBps / 100 : null,
    oracleAge: raw.rule?.oracleAge ?? 60,
    coverBps: raw.coverBps ?? null,
    cov: raw.coverBps != null ? raw.coverBps / 100 : null,
    recollateralizeFrom: raw.recollateralizeFrom ?? null,
    refreshFrom: raw.refreshFrom ?? null,
    origin: raw.origin || null,
    settlement,
    settlementRaw: raw.settlement || null,
    vault: null,
    pending: !!raw.pending,
    mine: !!raw.mine,
    borrowedByMe: !!(raw.borrowedByMe ?? raw.mine),
    checks: raw.checks || [],
    _raw: raw,
  };
}

function adaptQuote(q, market) {
  if (!q) return null;
  const cost = fromMarket(q.cost, market);
  const face = fromMarket(q.face, market);
  return {
    d: q.blocksLeft,
    maturity: q.maturity,
    cost,
    face,
    rawCost: String(q.cost),
    rawFace: String(q.face),
    yield: q.yieldBps,
    quoted: q.quotedYieldBps,
    pct: face > 0 ? (cost / face) * 100 : 0,
    validFrom: q.validFrom,
    validThrough: q.validThrough,
  };
}

function ratioToTotal(rat, unitsRaw, market) {
  if (!rat || rat.num == null || rat.den == null) return null;
  try {
    const den = BigInt(rat.den);
    if (den <= 0n) return null;
    const totalRaw = (BigInt(rat.num) * BigInt(unitsRaw || '1') + den - 1n) / den;
    return fromMarket(totalRaw.toString(), market);
  } catch {
    return null;
  }
}

function adaptChecksFlags(checks = []) {
  const map = { origin: true, expression: true, disclosed: true };
  for (const c of checks) {
    if (c.key === 'origin' && c.ok === false) map.origin = false;
    if (c.key === 'expression' && c.ok === false) map.expression = false;
    if (c.key === 'disclosure' && c.ok === false) map.disclosed = false;
  }
  return map;
}

/** Convert API Ask (order or resale ask) to normalized UI ask record. */
export function adaptAsk(raw, tokenMap = {}) {
  if (!raw) return null;
  const market = raw.market || 'SigUSD';
  const q = adaptQuote(raw.quote, market);
  const cov = raw.coverBps != null ? raw.coverBps / 100 : null;
  const status = raw.status || 'ok';
  const ok = status === 'ok';
  const flags = adaptChecksFlags(raw.checks);

  if (raw.kind === 'order') {
    const timing = raw.timing || {};
    const mode = timing.mode || 'fixed';
    const curve = timing.curve || null;
    const guardRatio = raw.fillGuard?.ratioBps != null ? raw.fillGuard.ratioBps / 100 : null;
    return {
      id: raw.boxId,
      boxId: raw.boxId,
      chainId: raw.chainId || raw.boxId,
      txId: raw.txId,
      created: raw.created,
      pending: !!raw.pending,
      owner: !!raw.mine,
      borrowedByMe: !!(raw.borrowedByMe ?? raw.mine),
      contract: raw.contract,
      market,
      kind: 'order',
      pricing: raw.pricing || 'fixed',
      mode,
      maturity: timing.maturity ?? null,
      duration: timing.duration ?? null,
      window: mode === 'window' ? { min: timing.minDuration, max: timing.maxDuration } : null,
      points: curve ? (curve.points || []).map(p => ({ d: p.blocks, y: p.bps })) : null,
      cap: curve?.capBps ?? null,
      principal: fromMarket(raw.principal, market),
      repayment: fromMarket(raw.repayment, market),
      tp: raw.yield ? { h0: raw.yield.h0, y0: raw.yield.y0, h1: raw.yield.h1, y1: raw.yield.y1 } : null,
      collateral: adaptCollateral(raw.collateral, tokenMap),
      rule: raw.rule?.kind || 'maturity',
      ruleHash: raw.rule?.hash || null,
      ratio: raw.rule?.ratioBps != null ? raw.rule.ratioBps / 100 : null,
      oracleAge: raw.rule?.oracleAge ?? 60,
      guard: guardRatio,
      fillGuard: raw.fillGuard ? { hash: raw.fillGuard.hash, ratio: guardRatio, age: raw.fillGuard.oracleAge ?? raw.rule?.oracleAge ?? 60 } : null,
      expiry: raw.expiry,
      expiryFee: raw.expiryFeeNanoErg != null ? fromErg(raw.expiryFeeNanoErg) : 0.005,
      q,
      cov,
      status,
      reasons: raw.reasons || [],
      reason: reasonText(raw.reasons, status, guardRatio),
      ok,
      flags,
      checks: raw.checks || [],
      _raw: raw,
    };
  }

  // Resale ask (unit or shares)
  const bond = adaptBond(raw.bond, tokenMap);
  if (bond && raw.shares?.type && raw.shares.type !== 'plain') {
    bond.vault = raw.shares.type;
  }
  const units = Number(raw.units || 1);
  const minFill = Number(raw.minFill || 1);
  const guard = raw.saleGuard ? { ratio: raw.saleGuard.ratioBps / 100, age: raw.saleGuard.oracleAge ?? 30 } : null;
  const fixedPrice = raw.pricing === 'fixed'
    ? (ratioToTotal(raw.price || raw.floor, raw.units, market) ?? q?.cost ?? null)
    : null;
  const rawFloor = raw.pricing === 'yield' ? ratioToTotal(raw.floor, raw.units, market) : null;
  const floor = rawFloor != null && rawFloor > 1e-6 ? rawFloor : 0;

  return {
    id: raw.boxId,
    boxId: raw.boxId,
    chainId: raw.chainId || raw.boxId,
    txId: raw.txId,
    created: raw.created,
    pending: !!raw.pending,
    owner: !!raw.mine,
    borrowedByMe: !!(raw.borrowedByMe ?? bond?.borrowedByMe ?? bond?.mine),
    contract: raw.contract,
    market,
    kind: raw.kind === 'shares' ? 'shares' : 'unit',
    pricing: raw.pricing || 'fixed',
    tokenId: raw.tokenId,
    units,
    unitsRaw: String(raw.units || '1'),
    minFill,
    price: fixedPrice,
    floor,
    tp: raw.yield ? { h0: raw.yield.h0, y0: raw.yield.y0, h1: raw.yield.h1, y1: raw.yield.y1 } : null,
    guard,
    expiry: raw.expiry,
    bondId: raw.bondId || bond?.id || null,
    bond,
    shares: raw.shares || null,
    q,
    cov: cov ?? bond?.cov ?? null,
    status,
    reasons: raw.reasons || [],
    reason: reasonText(raw.reasons, status, guard?.ratio),
    ok,
    flags,
    checks: raw.checks || [],
    _raw: raw,
  };
}

/** Convert API Offer JSON to normalized UI offer record. */
export function adaptOffer(raw) {
  if (!raw) return null;
  const market = raw.market || 'SigUSD';
  const status = raw.status || 'ok';
  const capital = fromMarket(raw.capital, market) ?? 0;
  const funded = raw.originalCapital != null ? fromMarket(raw.originalCapital, market) : capital;
  const pts = (raw.curve || []).map(p => ({ d: p.blocks, y: p.bps }));
  return {
    id: raw.boxId,
    boxId: raw.boxId,
    chainId: raw.chainId || raw.boxId,
    predecessorId: raw.predecessorId || null,
    txId: raw.txId,
    created: raw.created,
    pending: !!raw.pending,
    owner: !!raw.mine,
    legacy: !!raw.legacy,
    market,
    capital,
    boxErg: fromErg(raw.boxNanoErg),
    funded,
    minYield: raw.minYieldBps ?? 0,
    points: pts,
    minBlocks: raw.minBlocks ?? 1,
    maxBlocks: raw.maxBlocks ?? 262800,
    floor: raw.policy?.floorBps != null ? raw.policy.floorBps / 100 : 150,
    oracleAge: raw.policy?.oracleAge ?? 30,
    policyHash: raw.policy?.hash || null,
    fee: raw.batcherFeeNanoErg != null ? fromErg(raw.batcherFeeNanoErg) : 0.005,
    reserve: raw.reserveNanoErg != null ? fromErg(raw.reserveNanoErg) : 0.05,
    rewardNow: raw.rewardNowNanoErg != null ? fromErg(raw.rewardNowNanoErg) : null,
    minPrice: raw.minPrice != null ? fromMarket(raw.minPrice, market) : null,
    expiry: raw.expiry,
    shares: raw.shareBounds ? { floor: raw.shareBounds.floorBps, expiry: raw.shareBounds.maxExpiry } : null,
    tokenBudget: raw.tokenBudget
      ? {
          originalCapital: fromMarket(raw.tokenBudget.originalCapital, market),
          totalErgBudget: fromErg(raw.tokenBudget.totalErgBudget),
          minFillBps: raw.tokenBudget.minFillBps,
          rewardBudget: fromErg(raw.tokenBudget.rewardBudget),
        }
      : null,
    delivery: raw.delivery?.kind || 'unit',
    deliveryInfo: raw.delivery || { kind: 'unit' },
    status,
    reasons: raw.reasons || [],
    reason: reasonText(raw.reasons, status),
    ok: status === 'ok',
    flags: raw.flags || [],
    checks: raw.checks || [],
    _raw: raw,
  };
}

/** Convert API Curves response to normalized UI curves object. */
export function adaptCurves(raw, market) {
  if (!raw) return null;
  const bidLine = (raw.bidLine || []).map(p => ({ d: p.blocks, y: p.bps, id: p.offerId || null }));
  const askLine = (raw.askLine || []).map(p => ({ d: p.blocks, y: p.bps, id: p.askId || null }));
  const askDots = (raw.askDots || []).map(p => ({
    id: p.askId,
    kind: p.kind === 'new' ? 'order' : p.kind === 'shares' ? 'shares' : p.kind ? 'unit' : undefined,
    d: p.blocks,
    yield: p.bps,
    ok: p.ok !== false,
    pending: !!p.pending,
    borrowedByMe: !!p.borrowedByMe,
  }));
  const windows = (raw.windows || []).map(w => ({
    id: w.askId,
    window: { min: w.minBlocks, max: w.maxBlocks },
    cap: w.capBps,
    points: (w.points || []).map(p => ({ d: p.blocks, y: p.bps })),
  }));
  const totals = raw.totals || {};
  return {
    domain: raw.domain || [0, 262800],
    bidLine,
    askLine,
    dots: askDots,
    quotes: askDots,
    windows,
    totals: {
      asks: {
        matchable: totals.asks?.matchable ?? 0,
        count: totals.asks?.count ?? 0,
        cost: fromMarket(totals.asks?.cost ?? '0', market) ?? 0,
      },
      offers: {
        matchable: totals.offers?.matchable ?? 0,
        count: totals.offers?.count ?? 0,
        capital: fromMarket(totals.offers?.capital ?? '0', market) ?? 0,
      },
    },
    searched: {
      bids: totals.searched?.offers ?? 0,
      bidTotal: totals.offers?.count ?? 0,
      asks: totals.searched?.asks ?? 0,
      askTotal: totals.asks?.count ?? 0,
    },
  };
}

/** Convert API Orderbook response to normalized UI orderbook. */
export function adaptOrderbook(raw, market, band = null, isRange = true) {
  if (!raw) return null;
  const mapKind = k => (k === 'new' ? 'order' : k === 'shares' ? 'shares' : 'unit');
  const asks = (raw.asks || [])
    .map(r => ({
      id: r.boxId,
      kind: mapKind(r.kind),
      y: r.bps,
      size: fromMarket(r.size, market) ?? 0,
      d: r.blocks,
      window: !!r.window,
      ok: r.ok !== false,
      borrowedByMe: !!r.borrowedByMe,
      reason: reasonText(r.reason, r.ok === false ? 'paused' : 'ok'),
      // Best bid at this ask's own maturity (a window order's tightest one), and bid − ask there: ≤ 0 crosses.
      bidAtD: r.bidAtBps ?? null,
      vsBid: r.spreadBps ?? null,
    }))
    // UI Book reverses `asks` so the highest-APR ask sits right above the spread.
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
  const bids = (raw.bids || [])
    .map(r => ({
      id: r.boxId,
      // The offer's APR at the anchor maturity, and its lowest and highest across the slice.
      y: r.bps,
      yMin: r.minBps ?? r.bps,
      yMax: r.maxBps ?? r.bps,
      size: fromMarket(r.size, market) ?? 0,
      range: r.range || [raw.range?.from ?? DAY, raw.range?.to ?? 262800],
      ok: r.ok !== false,
      reason: reasonText(r.reason, r.ok === false ? 'paused' : 'ok'),
    }))
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
  // `spreadBlocks` marks a client that reads bid and ask at the same maturity. An older client's
  // `spreadBps` subtracts the lowest bid from the highest ask across the slice, which can sit at two
  // different maturities, so it is dropped rather than shown as a spread.
  const sameMaturity = raw.spreadBlocks !== undefined;
  return {
    asks,
    bids,
    bestAsk: raw.bestAskBps ?? null,
    bestBid: raw.bestBidBps ?? null,
    spread: sameMaturity ? (raw.spreadBps ?? null) : null,
    spreadD: raw.spreadBlocks ?? null,
    spreadBid: raw.spreadBidBps ?? null,
    spreadAsk: raw.spreadAskBps ?? null,
    anchorBlocks: raw.anchorBlocks ?? null,
    anchorBid: raw.anchorBidBps ?? null,
    sameMaturity,
    lo: raw.range?.from ?? DAY,
    hi: raw.range?.to ?? 262800,
    band,
    range: isRange,
  };
}

/** Convert API Fill record to UI fill object. */
export function adaptFill(raw) {
  if (!raw) return null;
  const market = raw.market || 'SigUSD';
  return {
    id: raw.id,
    txId: raw.txId,
    h: raw.height,
    timestamp: raw.timestamp,
    market,
    kind: raw.kind || 'new',
    via: raw.via || 'wallet',
    offerId: raw.offerId || null,
    sourceId: raw.sourceId,
    bondId: raw.bondId,
    d: raw.blocksLeft,
    cost: fromMarket(raw.cost, market) ?? 0,
    face: fromMarket(raw.face, market) ?? 0,
    yield: raw.yieldBps,
    maturity: raw.maturity,
    cov: raw.coverBps != null ? raw.coverBps / 100 : null,
  };
}

/** Convert API Lot auction to UI lot object. */
export function adaptLot(raw, tokenMap = {}) {
  if (!raw) return null;
  const market = raw.market || 'SigUSD';
  const refundFee = raw.refundFeeNanoErg != null ? fromErg(raw.refundFeeNanoErg) : 0.002;
  const boxErg = fromErg(raw.nanoErg) ?? 0;
  // An ERG lot sells tokens only; a SigUSD lot carries ERG sold beside the items when above minBox + refundFee.
  const erg = market === 'SigUSD' && boxErg > 0.001 + refundFee + 1e-6 ? boxErg : 0;
  return {
    id: raw.boxId,
    boxId: raw.boxId,
    chainId: raw.chainId || raw.boxId,
    pending: !!raw.pending,
    owner: !!raw.mine,
    borrowedByMe: !!raw.borrowedByMe,
    borrowedBondIds: raw.borrowedBondIds || [],
    market,
    items: (raw.items || []).map(t => describeToken(t.tokenId, t.amount, tokenMap)),
    erg,
    opening: fromMarket(raw.opening, market) ?? 0,
    floor: fromMarket(raw.floor, market) ?? 0,
    start: raw.start,
    end: raw.end,
    expiry: raw.expiry,
    refundFee,
    priceNow: raw.priceNow != null ? fromMarket(raw.priceNow, market) : null,
    priceNowRaw: raw.priceNow ?? null,
    valid: raw.valid !== false,
    phase: raw.phase || 'falling',
    _raw: raw,
  };
}

/** Convert API VaultAuction to UI vault object. */
export function adaptVault(raw, tokenMap = {}) {
  if (!raw) return null;
  const market = raw.market || 'SigUSD';
  const q = raw.quote || {};
  const excess = raw.state === 4;
  return {
    id: raw.boxId,
    boxId: raw.boxId,
    shareTokenId: raw.shareTokenId,
    bondId: raw.bondId,
    market,
    vaultType: raw.type || 'selective',
    state: raw.state,
    repayment: fromMarket(raw.repayment, market) ?? 0,
    openBps: raw.openingBps,
    floorBps: raw.floorBps,
    length: raw.length,
    expiry: raw.expiry,
    start: raw.auctionStart,
    currency: fromMarket(raw.currencyHeld ?? '0', market) ?? 0,
    items: (raw.items || []).map(t => describeToken(t.tokenId, t.amount, tokenMap)),
    quote: {
      target: q.targetRaw != null ? fromMarket(q.targetRaw, market) : null,
      pay: excess ? (q.priceRaw != null ? fromMarket(q.priceRaw, market) : null) : (q.payRaw != null ? fromMarket(q.payRaw, market) : null),
      payRaw: excess ? q.priceRaw : q.payRaw,
      bps: q.bps ?? null,
      done: !!q.done,
    },
    pending: !!raw.pending,
    _raw: raw,
  };
}

/** Convert API Portfolio response into normalized UI portfolio state. */
export function adaptPortfolio(raw, tokenMap = {}, auctionsLots = []) {
  if (!raw) return null;
  const erg = fromErg(raw.wallet?.nanoErg ?? '0') ?? 0;
  let sigUsd = 0;
  const walletTokens = [];
  for (const t of raw.wallet?.tokens || []) {
    const id = String(t.tokenId || '').toLowerCase();
    if (id === SIGUSD_ID) {
      sigUsd += fromRaw(t.amount, 2) ?? 0;
    } else if (t.kind === 'token' || t.kind === 'wrapReceipt') {
      const desc = describeToken(id, t.amount, tokenMap);
      if (t.kind === 'wrapReceipt' && desc.kind !== 'receipt') {
        desc.kind = 'receipt';
        desc.decimals = 0;
        desc.amount = Number(t.amount);
      }
      walletTokens.push(desc);
    }
  }

  const positions = [];
  for (const item of raw.lending || []) {
    const bond = adaptBond(item.bond, tokenMap) || {
      id: item.shares?.bondId || item.tokenId,
      market: 'SigUSD',
      principal: 0,
      repayment: 0,
      start: 0,
      maturity: 0,
      collateral: { erg: 0, usd: 0, tokens: [] },
      rule: 'maturity',
      ratio: null,
      oracleAge: 60,
      state: item.status,
    };
    if (item.shares?.type && item.shares.type !== 'plain') bond.vault = item.shares.type;
    const market = bond.market || 'SigUSD';
    const isShares = item.kind === 'shares';
    const units = Number(item.units || 1);
    const cost = item.cost
      ? {
          paid: fromMarket(item.cost.paid, market),
          height: item.cost.height,
          txId: item.cost.txId,
          viaOffer: item.cost.viaOffer || null,
        }
      : null;
    const mark = item.mark
      ? {
          basis: item.mark.basis,
          bid: item.mark.bidBps ?? null,
          value: item.mark.value != null ? fromMarket(item.mark.value, market) : null,
          pnl: item.mark.pnl != null ? fromMarket(item.mark.pnl, market) : null,
          entry: item.mark.entryBps ?? null,
          atMaturity: item.mark.atMaturity != null ? fromMarket(item.mark.atMaturity, market) : null,
        }
      : null;
    const actionsMap = Object.fromEntries((item.actions || []).map(a => [a.name, a]));
    positions.push({
      id: item.tokenId,
      tokenId: item.tokenId,
      side: 'lend',
      kind: isShares ? 'shares' : 'unit',
      units,
      unitsRaw: String(item.units || '1'),
      borrowedByMe: !!(item.borrowedByMe ?? bond?.borrowedByMe ?? bond?.mine),
      status: item.status,
      bond,
      shares: item.shares || null,
      vaultId: item.shares?.vault?.boxId || null,
      paid: cost?.paid ?? null,
      at: cost?.height ?? null,
      via: cost?.viaOffer ?? null,
      cost,
      mark,
      actions: actionsMap,
      settlement: bond.settlement,
    });
  }

  for (const item of raw.borrowing || []) {
    const bond = adaptBond(item.bond, tokenMap);
    if (!bond) continue;
    const actionsMap = Object.fromEntries((item.actions || []).map(a => [a.name, a]));
    positions.push({
      id: bond.id,
      side: 'borrow',
      kind: 'unit',
      units: 1,
      holdsUnit: !!item.holdsUnit,
      status: item.status === 'liquidatable' ? 'overdue' : item.status,
      bond,
      actions: actionsMap,
    });
  }

  const openOrders = (raw.open?.orders || []).map(o => adaptAsk(o, tokenMap)).filter(Boolean);
  const openAsks = (raw.open?.asks || []).map(a => adaptAsk(a, tokenMap)).filter(Boolean);
  const openOffers = (raw.open?.offers || []).map(o => adaptOffer(o)).filter(Boolean);
  const lotById = new Map((auctionsLots || []).map(l => [l.id, l]));
  const openLots = (raw.open?.lots || []).map(l => {
    const full = lotById.get(l.boxId);
    return full ? { ...full, pending: !!l.pending, owner: true } : { id: l.boxId, boxId: l.boxId, pending: !!l.pending, owner: true, items: [], market: 'SigUSD', opening: 0, floor: 0, start: 0, end: 0, expiry: 0 };
  });
  const mintRequests = (raw.open?.mintRequests || []).map(r => ({
    id: r.boxId,
    boxId: r.boxId,
    bondId: r.bondId,
    pending: !!r.pending,
  }));
  const wrapRequests = (raw.open?.wrapRequests || []).map(r => ({
    id: r.boxId,
    boxId: r.boxId,
    tokenId: r.token,
    pending: !!r.pending,
  }));

  const wraps = [
    ...wrapRequests.map(r => {
      const inner = describeToken(r.tokenId, '1', tokenMap);
      return {
        id: r.boxId,
        boxId: r.boxId,
        receipt: {
          id: r.boxId,
          ticker: `ZCS-Wrap-${String(r.tokenId || '').slice(0, 6)}`,
          name: `Wrapped ${inner.name || inner.ticker}`,
          decimals: 0,
          kind: 'receipt',
          wraps: inner,
        },
        token: inner,
        state: 'requested',
        pending: r.pending,
        inWallet: false,
      };
    }),
    ...(raw.wraps || []).map(w => {
      const inner = describeToken(w.token, w.amount, tokenMap);
      const receipt = describeToken(w.receiptId, '1', {
        ...tokenMap,
        [w.receiptId]: {
          ...(tokenMap[w.receiptId] || {}),
          id: w.receiptId,
          kind: 'wrapReceipt',
          wrap: { token: w.token, amount: w.amount, vaultBoxId: w.vaultBoxId, state: 'wrapped' },
        },
      });
      return {
        id: w.receiptId,
        receiptId: w.receiptId,
        vaultBoxId: w.vaultBoxId,
        receipt,
        token: inner,
        state: w.state || 'wrapped',
        refreshFrom: w.refreshFrom,
        inWallet: !!w.inWallet,
      };
    }),
  ];

  const convertMarketMap = obj => {
    const out = { SigUSD: 0, ERG: 0 };
    if (!obj) return out;
    for (const [m, v] of Object.entries(obj)) {
      out[m] = fromMarket(v, m) ?? 0;
    }
    return out;
  };

  return {
    wallet: { ERG: erg, SigUSD: sigUsd, tokens: walletTokens, rawNanoErg: String(raw.wallet?.nanoErg ?? '0') },
    positions,
    openOrders,
    openAsks,
    openOffers,
    openLots,
    mintRequests,
    wrapRequests,
    wraps,
    unrealized: convertMarketMap(raw.unrealized),
    realized: convertMarketMap(raw.realized),
    attention: raw.attention?.borrowing ?? 0,
    history: raw.history || 'off',
  };
}

/** Format an API activity event into a concise human-readable line. */
export function adaptActivity(ev) {
  if (!ev) return null;
  const m = ev.market;
  const amtRaw = ev.amounts?.amount;
  const amtVal = m && amtRaw && amtRaw !== '0' ? fromMarket(amtRaw, m) : null;
  const amtStr = amtVal != null ? `${Number(amtVal).toLocaleString('en-US', { maximumFractionDigits: m === 'ERG' ? 3 : 2 })} ${m}` : '';
  const ref = ev.refs?.assetId || ev.refs?.bondId || ev.refs?.boxId || ev.refs?.offerId || ev.txId || '';
  const shortRef = ref ? `${ref.slice(0, 6)}…${ref.slice(-4)}` : '';
  const contract = ev.refs?.contract;
  const labels = {
    lent: `Lent ${amtStr || 'on a bond'}${shortRef ? ` · ${shortRef}` : ''}`,
    borrowed: `Borrowed ${amtStr || 'a loan'}${shortRef ? ` · ${shortRef}` : ''}`,
    bought: `Bought bond or shares${amtStr ? ` for ${amtStr}` : ''}${shortRef ? ` · ${shortRef}` : ''}`,
    sold: `Sold bond or shares${amtStr ? ` for ${amtStr}` : ''}${shortRef ? ` · ${shortRef}` : ''}`,
    lotBought: `Bought lot${amtStr ? ` for ${amtStr}` : ''}`,
    lotSold: `Lot sold${amtStr ? ` for ${amtStr}` : ''}`,
    repaid: `Repaid ${amtStr || 'loan'}${shortRef ? ` · ${shortRef}` : ''}`,
    liquidated: `Bond liquidated${shortRef ? ` · ${shortRef}` : ''}`,
    extinguished: `Extinguished bond${amtStr ? ` (${amtStr} face)` : ''}${shortRef ? ` · ${shortRef}` : ''}`,
    recollateralized: `Added collateral${shortRef ? ` · ${shortRef}` : ''}`,
    claimed: ev.refs?.unfractionalized === 'true'
      ? `Un-fractionalized shares into bond unit${shortRef ? ` · ${shortRef}` : ''}`
      : `Claimed settlement${amtStr ? ` (${amtStr})` : ''}`,
    pulled: `Pulled settlement into share vault${shortRef ? ` · ${shortRef}` : ''}`,
    sharesMinted: `Minted bond shares${shortRef ? ` · ${shortRef}` : ''}`,
    wrapped: `Wrapped token${shortRef ? ` · ${shortRef}` : ''}`,
    unwrapped: `Unwrapped custody receipt${shortRef ? ` · ${shortRef}` : ''}`,
    posted: ev.status === 'pending'
      ? `Pending ${contract || 'box'} posted${shortRef ? ` · ${shortRef}` : ''}`
      : `Posted ${contract || 'box'}${shortRef ? ` · ${shortRef}` : ''}`,
    spending: `Pending transaction spending ${contract || 'box'}${shortRef ? ` · ${shortRef}` : ''}`,
    returned: `Box cancelled or refunded${shortRef ? ` · ${shortRef}` : ''}`,
  };
  return {
    id: ev.id,
    h: ev.height,
    txId: ev.txId,
    type: ev.type,
    status: ev.status,
    market: m || null,
    refs: ev.refs || {},
    amounts: ev.amounts || {},
    text: labels[ev.type] || `${ev.type}${amtStr ? ` · ${amtStr}` : ''}`,
  };
}

/** Collect all 64-hex token ids mentioned in an ask/bond/lot/vault/portfolio so `POST /sigmafi/zc/assets` can describe them. */
export function collectTokenIds(obj, out = new Set()) {
  if (!obj) return out;
  if (Array.isArray(obj)) {
    for (const x of obj) collectTokenIds(x, out);
    return out;
  }
  if (typeof obj !== 'object') return out;
  if (isHex64(obj.tokenId) && obj.tokenId.toLowerCase() !== SIGUSD_ID) out.add(obj.tokenId.toLowerCase());
  if (isHex64(obj.token) && obj.token.toLowerCase() !== SIGUSD_ID) out.add(obj.token.toLowerCase());
  if (isHex64(obj.receiptId)) out.add(obj.receiptId.toLowerCase());
  for (const k of ['collateral', 'tokens', 'items', 'wallet', 'wraps', 'wrapRequests', 'open', 'orders', 'asks', 'lending', 'borrowing', 'lots', 'vaults', 'bond', 'record']) {
    if (obj[k]) collectTokenIds(obj[k], out);
  }
  return out;
}

/* ============================================================
   Write request body builders (UI form -> exact Lithos Client JSON)
   ============================================================ */

/** Compute `limits: { maxPay, minReceive }` matching `ZcWriteExecution.limit` from a `/check` quote. */
export function limitsFromQuote(quote, market, { isPost = false } = {}) {
  if (!quote) return undefined;
  if (isPost) {
    return quote.paysNanoErgs ? { maxPay: String(quote.paysNanoErgs) } : undefined;
  }
  if (market === 'SigUSD') {
    const payTok = (quote.paysTokens || []).find(t => String(t.tokenId).toLowerCase() === SIGUSD_ID);
    const recTok = (quote.receivesTokens || []).find(t => String(t.tokenId).toLowerCase() === SIGUSD_ID);
    const out = {};
    if (payTok?.amount) out.maxPay = String(payTok.amount);
    if (recTok?.amount) out.minReceive = String(recTok.amount);
    return Object.keys(out).length ? out : undefined;
  }
  const out = {};
  if (quote.paysNanoErgs && BigInt(quote.paysNanoErgs) > 0n) out.maxPay = String(quote.paysNanoErgs);
  if (quote.receivesNanoErgs && BigInt(quote.receivesNanoErgs) > 0n) out.minReceive = String(quote.receivesNanoErgs);
  return Object.keys(out).length ? out : undefined;
}

export function buildOrderBody({
  market,
  pricing = 'fixed',
  principal,
  repayment,
  mode,
  maturity,
  exact = false,
  duration,
  window: win,
  tp,
  points,
  cap,
  collateral,
  rule = 'oracle',
  ratio,
  oracleAge = 60,
  guard,
  expiry,
  expiryFee,
  allowLiquidatable,
}) {
  const principalRaw = toMarket(principal, market, 'floor');
  const repaymentRaw = toMarket(repayment, market, 'ceil');
  if (!principalRaw || !repaymentRaw || BigInt(principalRaw) <= 0n || BigInt(repaymentRaw) <= 0n) return null;

  let timing;
  if (pricing === 'window' || mode === 'window') {
    if (!win?.min || !win?.max) return null;
    timing = { mode: 'window', minDuration: Math.round(win.min), maxDuration: Math.round(win.max) };
  } else if (mode === 'term') {
    if (!duration) return null;
    timing = { mode: 'term', duration: Math.round(duration) };
  } else {
    if (!maturity) return null;
    timing = { mode: 'fixed', maturity: Math.round(maturity), exact: !!exact };
  }

  const ergCol = Math.max(0.001, collateral?.erg || 0);
  const colTokens = [];
  if (collateral?.usd > 0) {
    const rawUsd = toRaw(collateral.usd, 2, 'floor');
    if (rawUsd && BigInt(rawUsd) > 0n) colTokens.push({ tokenId: SIGUSD_ID, amount: rawUsd });
  }
  for (const t of collateral?.tokens || []) {
    if (t.amount > 0 && isHex64(t.id)) {
      const amtRaw = toRaw(t.amount, t.decimals ?? 0, 'floor');
      if (amtRaw && BigInt(amtRaw) > 0n) colTokens.push({ tokenId: t.id.toLowerCase(), amount: amtRaw });
    }
  }

  const body = {
    market,
    pricing,
    principal: principalRaw,
    repayment: repaymentRaw,
    timing,
    collateral: {
      nanoErg: toErg(ergCol, 'ceil') || '1000000',
      tokens: colTokens,
    },
    rule: rule === 'oracle'
      ? { kind: 'oracle', ratioBps: Math.round((ratio || 150) * 100), oracleAge: Math.round(oracleAge || 60) }
      : { kind: 'maturity' },
  };

  if (rule === 'oracle') {
    body.fillGuard = guard != null ? { ratioBps: Math.round(guard * 100) } : null;
  }
  if (pricing === 'yield' && tp) {
    body.yield = {
      startBps: Math.max(0, Math.round(tp.y0)),
      endBps: Math.max(0, Math.round(tp.y1)),
      endHeight: Math.round(tp.h1),
    };
  }
  if (pricing === 'window') {
    body.curve = {
      capBps: Math.max(0, Math.round(cap || 0)),
      points: (points || []).map(p => ({ blocks: Math.round(p.d), bps: Math.max(0, Math.round(p.y)) })),
    };
  }
  if (expiry != null) body.expiry = Math.round(expiry);
  if (expiryFee != null) body.expiryFeeNanoErg = toErg(expiryFee, 'ceil');
  if (allowLiquidatable) body.allowLiquidatable = true;
  return body;
}

export function buildOfferBody({
  market,
  capital,
  minYield,
  points,
  minBlocks,
  maxBlocks,
  floor,
  oracleAge = 30,
  expiry,
  reserve,
  minPrice,
  fee,
  tokenBudget,
  shares,
  delivery = 'unit',
  deliveryAuction,
}) {
  const capRaw = toMarket(capital, market, 'floor');
  if (!capRaw || BigInt(capRaw) <= 0n) return null;
  const body = {
    market,
    capital: capRaw,
    minYieldBps: Math.max(0, Math.round(minYield || 0)),
    curve: (points || []).map(p => ({ blocks: Math.round(p.d), bps: Math.max(0, Math.round(p.y)) })),
    minBlocks: Math.max(1, Math.round(minBlocks || 1)),
    maxBlocks: Math.max(1, Math.round(maxBlocks || 262800)),
    floorBps: Math.round((floor || 150) * 100),
    oracleAge: Math.round(oracleAge || 30),
    expiry: expiry != null ? Math.round(expiry) : undefined,
    reserveNanoErg: reserve != null ? toErg(reserve, 'ceil') : undefined,
    minPrice: minPrice != null ? toMarket(minPrice, market, 'ceil') : undefined,
    shareBounds: shares ? { floorBps: Math.round(shares.floor), maxExpiry: Math.round(shares.expiry) } : null,
  };
  if (market === 'ERG') {
    body.erg = { batcherFeeNanoErg: toErg(fee ?? 0.005, 'ceil') };
  } else {
    const t = tokenBudget || {};
    body.token = {
      refundFeeNanoErg: toErg(t.refundFee ?? fee ?? 0.005, 'ceil'),
      ergFundingNanoErg: toErg(t.ergFunding ?? 0.5, 'ceil'),
      minFillBps: Math.round(t.minFillBps ?? 100),
      ...(t.rewardBudget != null ? { rewardBudgetNanoErg: toErg(t.rewardBudget, 'ceil') } : {}),
    };
  }
  if (delivery === 'selective' || delivery === 'dutch') {
    const a = deliveryAuction || {};
    body.delivery = {
      kind: delivery,
      openingBps: Math.round((a.opening ?? 100) * 100),
      floorBps: Math.round((a.floor ?? 90) * 100),
      length: Math.round(a.length ?? 720),
      expiry: Math.round(a.expiry ?? 2160),
      mintFeeNanoErg: toErg(a.mintFee ?? 0.005, 'ceil'),
      pullFeeNanoErg: toErg(a.pullFee ?? 0.005, 'ceil'),
    };
  } else {
    body.delivery = { kind: 'unit' };
  }
  return body;
}

export function buildAskBody({ tokenId, market, units, pricing, price, floor, tp, guard, minFill, expiry }) {
  if (!isHex64(tokenId) || !units || units < 1) return null;
  const pricingObj = pricing === 'fixed'
    ? { kind: 'fixed', price: toMarket(price, market, 'ceil') }
    : {
        kind: 'yield',
        startBps: Math.max(0, Math.round(tp?.y0 ?? 0)),
        endBps: Math.max(0, Math.round(tp?.y1 ?? tp?.y0 ?? 0)),
        endHeight: Math.round(tp?.h1 ?? expiry),
        floor: floor > 0 ? toMarket(floor, market, 'ceil') : '0',
      };
  if (pricing === 'fixed' && (!pricingObj.price || BigInt(pricingObj.price) <= 0n)) return null;
  return {
    tokenId: tokenId.toLowerCase(),
    units: String(Math.round(units)),
    pricing: pricingObj,
    saleGuard: guard ? { ratioBps: Math.round(guard.ratio * 100), oracleAge: Math.round(guard.age ?? 30) } : null,
    minFill: minFill != null ? String(Math.max(1, Math.round(minFill))) : undefined,
    expiry: expiry != null ? Math.round(expiry) : undefined,
  };
}

export function buildLotBody({ market, items, erg, opening, floor, start, end, expiry, refundFee }) {
  const openingRaw = toMarket(opening, market, 'ceil');
  const floorRaw = toMarket(floor, market, 'ceil');
  if (!openingRaw || !floorRaw) return null;
  const tokItems = (items || [])
    .filter(t => t.amount > 0 && isHex64(t.id))
    .map(t => ({ tokenId: t.id.toLowerCase(), amount: toRaw(t.amount, t.decimals ?? 0, 'floor') }))
    .filter(t => t.amount && BigInt(t.amount) > 0n);
  return {
    market,
    items: tokItems,
    nanoErg: market === 'SigUSD' && erg > 0 ? toErg(erg, 'floor') : undefined,
    opening: openingRaw,
    floor: floorRaw,
    start: start != null ? Math.round(start) : undefined,
    end: Math.round(end),
    expiry: expiry != null ? Math.round(expiry) : undefined,
    refundFeeNanoErg: refundFee != null ? toErg(refundFee, 'ceil') : undefined,
  };
}

export function buildFractionalizeBody({ vault = 'selective', opening, floor, length, expiry, mintFee, pullFee, shareCount }) {
  const body = { vault };
  if (vault === 'selective' || vault === 'dutch') {
    body.openingBps = Math.round(opening * 100);
    body.floorBps = Math.round(floor * 100);
    if (length != null) body.length = Math.round(length);
    if (expiry != null) body.expiry = Math.round(expiry);
  }
  if (mintFee != null) body.mintFeeNanoErg = toErg(mintFee, 'ceil');
  if (pullFee != null) body.pullFeeNanoErg = toErg(pullFee, 'ceil');
  if (shareCount != null) body.shareCount = String(Math.round(shareCount));
  return body;
}

export function buildWalletLendDraft({ market, amount, to, coverage }) {
  const raw = toMarket(amount, market, 'floor');
  if (!raw || BigInt(raw) <= 0n) return null;
  return {
    type: 'walletLend',
    market,
    amount: raw,
    to: Math.round(to),
    coverage: Math.round(coverage * 100),
  };
}
