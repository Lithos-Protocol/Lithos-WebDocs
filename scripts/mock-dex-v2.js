#!/usr/bin/env node
/**
 * Stateful mock LithosDex V2 API server for local UI development and end-to-end testing.
 *
 * Serves the `/dex/v2/*` endpoints Lithos-Client serves (`conf/routes`, `conf/openapi.yaml`),
 * in the client's response shapes, along with `/wallet/balances`, `/wallet/tokens/verified`
 * and `/info`. Pool stats and charts are in raw X, as the client's stats collector reports them.
 *
 * Usage:
 *   yarn mock:dex-v2                   # port 9000 (set it as the client URL in the UI settings)
 *   PORT=9001 yarn mock:dex-v2         # custom port (point Client settings at it)
 *   BLOCK_MS=0 yarn mock:dex-v2        # disable background block ticking (mine via POST /__mock/mine)
 *   POST /__mock/move {tokenIn, tokenOut, pct}   # what tokenIn buys on that pair rises by pct percent
 *
 * Auth:
 *   Protected write & wallet endpoints require any non-empty `api_key` header (or match
 *   `MOCK_API_KEY` if set), returning 403 when missing/wrong just like Lithos-Client.
 */
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 9000);
const BLOCK_MS = process.env.BLOCK_MS !== undefined ? Number(process.env.BLOCK_MS) : 9000;
const REQUIRED_KEY = process.env.MOCK_API_KEY || null;
// Basis points by which a pair's best output-0 pool, quoted alone, beats the listed fill (0 = none does)
const DEEPER_POOL_BPS = BigInt(process.env.MOCK_DEEPER_POOL_BPS || 0);

const MIN_FEE = 1_000_000n;
const MIN_RENT = 10_000_000n;
const FEE_DENOM = 10_000n;
const GENESIS_SUPPLY = 1_000_000_000_000n;

/* Real mainnet token IDs matching src/components/Wallet/tokenIcons.js so icons render cleanly. */
const IDS = {
  ERG: 'ERG',
  LIT: 'c1980d829988229516430a47a5eca376060b6ce859616db0936e78ab25cb6de7',
  SIGUSD: '03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04',
  RSBTC: '7a51950e5f548549ec1aa63ffdc38279505b11e7e803d01bcf8347e0123c88b0',
  PAI: '1fd6e032e8476c4aa54c18c1a308dce83940e8f4a28f576440513ed7326ad489',
  SPF: '9a06d9e545a41fd51eeffc5e20d818073bf820c635e2a9d922269913e0de369d',
  RSN: '8b08cdd5449a9592a9e79711d7d79249d7a03c535d17efaee83e216e80a44c4b',
  RSETH: '203ef3066a912f35c488487cc2cb94bdb0d30680dab22551c7e6fdbc70dfcc8e',
  MEME: 'f4e3d2c1b0a9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f',
};

const ERG_USD = 1.24;
const LIT_PER_ERG = 412.38;
const LIT_USD = ERG_USD / LIT_PER_ERG;

const TOKEN_META = {
  [IDS.ERG]: { tokenId: 'ERG', ticker: 'ERG', name: 'Ergo', decimals: 9, verified: true, usd: ERG_USD },
  [IDS.LIT]: { tokenId: IDS.LIT, ticker: 'LIT', name: 'Lithos', decimals: 9, verified: true, usd: LIT_USD },
  [IDS.SIGUSD]: { tokenId: IDS.SIGUSD, ticker: 'SigUSD', name: 'SigmaUSD', decimals: 2, verified: true, usd: 1.0 },
  [IDS.RSBTC]: { tokenId: IDS.RSBTC, ticker: 'rsBTC', name: 'Rosen Bitcoin', decimals: 8, verified: true, usd: 97500 },
  [IDS.PAI]: { tokenId: IDS.PAI, ticker: 'PAI', name: 'Paideia', decimals: 4, verified: true, usd: 0.0094 },
  [IDS.SPF]: { tokenId: IDS.SPF, ticker: 'SPF', name: 'Spectrum Finance', decimals: 6, verified: true, usd: 0.00062 },
  [IDS.RSN]: { tokenId: IDS.RSN, ticker: 'RSN', name: 'Rosen Bridge', decimals: 3, verified: true, usd: 0.042 },
  [IDS.RSETH]: { tokenId: IDS.RSETH, ticker: 'rsETH', name: 'Rosen Ether', decimals: 8, verified: true, usd: 3650 },
  [IDS.MEME]: { tokenId: IDS.MEME, ticker: 'MEME', name: 'Unverified Meme Token', decimals: 4, verified: false, usd: 0.0015 },
};

const PARAMS = {
  minLithosFeeErg: 22_000_000n,
  minLitTierErg: 10_000_000n,
  minLitFeeValueErg: 10_000_000n,
  buyLitUnitErg: 10_000_000n,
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
  minRentNanoErg: MIN_RENT,
};

/* The client's presets (LD2Genesis.ClPresets / FullRangePresets) as GET /dex/v2/status serves them. */
const PRESETS = {
  cl: [
    ['stable', 'Stable / Pegged', 100, 50, 15, '6x-10x', false, 'Low-volatility or correlated pairs'],
    ['balanced', 'Balanced', 300, 30, 15, '4x-8x', true, 'Default CL preset: resilient across moderate volatility and slot-zero routing'],
    ['volatile', 'Volatile', 500, 50, 20, '2x-4x', false, 'Higher-volatility token pairs needing wider range and stronger public protection'],
    ['trending', 'Wide / Trending', 300, 50, 20, '1x-2x', false, 'Directional pairs; prefer a full-range pool when sustained trend dominates'],
  ].map(([id, name, pub, prot, paid, offsetRange, def, guidance]) => ({
    id, name, publicFeeBps: pub, protectedFeeBps: prot, paidOutBps: paid, compoundShareBps: 0, offsetRange,
    default: def, guidance, policy: [String(10000 - pub), String(10000 - prot), String(paid), String(MIN_RENT), '0'],
  })),
  fullRange: [
    ['hub', 'Hub / Standard', 100, 45, 20, 15, true, 'Default launch hub and general full-range pool policy'],
    ['stable', 'Stable', 60, 25, 15, 10, false, 'Tight-spread stable or correlated pairs'],
    ['volatile', 'Volatile', 150, 45, 30, 15, false, 'Higher-volatility pairs needing a wider public spread'],
  ].map(([id, name, pub, prot, pubPaid, protPaid, def, guidance]) => ({
    id, name, publicFeeBps: pub, protectedFeeBps: prot, publicPaidOutBps: pubPaid, protectedPaidOutBps: protPaid,
    default: def, guidance, policy: [String(10000 - pub), String(10000 - prot), String(pubPaid), String(protPaid)],
  })),
};

/* Daily realized volatility in bps by the pair's non-ERG token: quiet, moderate and volatile pairs. */
const VOL_BPS = {
  [IDS.SIGUSD]: [55, 70], [IDS.LIT]: [240, 310], [IDS.RSBTC]: [180, 160], [IDS.RSETH]: [210, 190],
  [IDS.RSN]: [380, 420], [IDS.PAI]: [460, 520], [IDS.SPF]: [1050, 1150], [IDS.MEME]: [900, 1100],
};
const LITHOS_SHARE = 0.18;
const AVG_LITHOS_WAIT = 5.5;
const recommendedFallbackBlocks = () => Math.min(120, Math.max(10, Math.ceil(AVG_LITHOS_WAIT * 3)));

let seqCounter = 1;
function detHex(tag) {
  return crypto.createHash('sha256').update(`ld2-mock:${tag}`).digest('hex');
}
function nextHex(prefix = 'tx') {
  return detHex(`${prefix}:${Date.now()}:${seqCounter++}`);
}

function toRaw(amount, tokenId) {
  const dec = TOKEN_META[tokenId]?.decimals ?? 0;
  return BigInt(Math.round(amount * 10 ** dec));
}

function fromRaw(raw, tokenId) {
  const dec = TOKEN_META[tokenId]?.decimals ?? 0;
  return Number(BigInt(raw)) / 10 ** dec;
}

/* NFTs the Wallet page describes: a first-generation LD-NFT, V2 owner NFTs and CL position units, and ZC bond,
 * share and wrap receipt tokens. NFT_META names them as the node would. */
const NFT = {
  v1: detHex('ld-nft:v1:1'), // in the wallet, raw
  v1Wrapped: detHex('ld-nft:v1:wrapped'), // inside wrap 1
  v2Wrapped: detHex('owner-nft:hub:wrapped'), // inside wrap 2
  bondUnit: detHex('zc:bond-unit:1'),
  sharedBond: detHex('zc:bond-unit:2'), // the bond the shares split; not in the wallet
  shares: detHex('zc:shares:1'),
  wrap1: detHex('zc:wrap:1'),
  wrap2: detHex('zc:wrap:2'),
};
const NFT_META = {
  [NFT.v1]: { name: `LD-NFT-${NFT.v1.slice(0, 6)}`, decimals: 0 },
  [NFT.bondUnit]: { name: `ZCS-Bond-${NFT.bondUnit.slice(0, 6)}`, decimals: 0 },
  [NFT.sharedBond]: { name: `ZCS-Bond-${NFT.sharedBond.slice(0, 6)}`, decimals: 0 },
  [NFT.shares]: { name: `ZCS-Shares-${NFT.sharedBond.slice(0, 6)}`, decimals: 6 },
  [NFT.wrap1]: { name: `ZCS-Wrap-${NFT.v1Wrapped.slice(0, 6)}`, decimals: 0 },
  [NFT.wrap2]: { name: `ZCS-Wrap-${NFT.v2Wrapped.slice(0, 6)}`, decimals: 0 },
  [detHex('owner-nft:hub:1')]: { name: 'LithosDex V2 provision', decimals: 0 },
  [detHex('owner-nft:lit-sigusd:1')]: { name: 'LithosDex V2 provision', decimals: 0 },
  [detHex('pool:cl:erg-lit-1')]: { name: 'ERG/LIT ±20% band', decimals: 0 },
  [detHex('pool:cl:erg-lit-2')]: { name: 'ERG/LIT range 500–610', decimals: 0 },
};

/** `POST /dex/provisions/nft` for the first-generation LD-NFTs: an ERG/LIT provision each. */
function v1ProvisionAnswer(tokenId) {
  const h = state.height;
  const lit = TOKEN_META[IDS.LIT];
  const shares = tokenId === NFT.v1 ? 8_400_000n : 3_100_000n;
  const supply = 1_000_000_000n;
  const rx = toRaw(5200, 'ERG'), ry = toRaw(2_144_000, IDS.LIT);
  return {
    tokenId,
    provisionNft: true,
    pool: {
      poolNFT: detHex('v1-pool:erg-lit'), kind: 'n2t', utxoId: detHex('v1-pool-box:erg-lit'), inclusionHeight: h - 3,
      tokenX: { tokenId: 'ERG', name: 'Ergo', ticker: 'ERG', decimals: 9, verified: true },
      tokenY: { tokenId: IDS.LIT, name: lit.name, ticker: lit.ticker, decimals: lit.decimals, verified: true },
      reservesX: String(rx), reservesY: String(ry), pendingX: '0', pendingY: '0',
    },
    provision: {
      boxId: detHex(`v1-prov:${tokenId}`), ownerNFT: tokenId, shares: String(shares), entryX: '0', entryY: '0',
      value: '2000000', shareOfSupply: Number(shares) / Number(supply),
      claimableX: String(toRaw(tokenId === NFT.v1 ? 0.62 : 0.21, 'ERG')), claimableY: String(toRaw(tokenId === NFT.v1 ? 255.4 : 88.1, IDS.LIT)),
      awaitingFlush: false,
    },
    amountX: String((rx * shares) / supply),
    amountY: String((ry * shares) / supply),
    minted: { height: h - 30500, shares: String(shares), amountX: String(toRaw(40, 'ERG')), amountY: String(toRaw(16_000, IDS.LIT)), genesis: false },
    lastClaimedHeight: h - 4200,
    refreshableHeight: h + 758000,
  };
}

/** `POST /sigmafi/zc/assets` answers for the ZC tokens: two live bonds, shares of one, and two wrap receipts. */
function zcAssetAnswer(id, h) {
  const bond = (assetId, market, principal, repayment, days, collateral, coverBps) => ({
    assetId, stateBoxId: detHex(`zc-state:${assetId}`), stateCreated: h - 9000, state: 'live', market,
    borrowerHash: detHex('zc-borrower'), principal, repayment, start: h - 9000, maturity: h + days * 720, timing: 'fixed',
    reserveNanoErg: '50000000', collateral,
    rule: { kind: 'oracle', hash: detHex('zc-rule'), ratioBps: 15000, oracleAge: 60 }, coverBps,
    recollateralizeFrom: h - 8280, refreshFrom: h + 780000, origin: { orderBoxId: detHex(`zc-order:${assetId}`), contract: 'Order', fillTxId: detHex(`zc-fill:${assetId}`), height: h - 9000 },
    settlement: null, pending: false, mine: false, borrowedByMe: false, checks: [],
  });
  const info = (kind, extra) => ({ id, name: NFT_META[id].name, decimals: NFT_META[id].decimals, verified: true, kind,
    bond: null, shares: null, wrap: null, provision: null, displayPrice: null, ...extra });
  const wrap = (token) => ({ receiptId: id, token, amount: '1', vaultBoxId: detHex(`zc-wrap-vault:${id}`), state: 'wrapped', refreshFrom: h + 690000 });
  switch (id) {
    case NFT.bondUnit:
      return info('bondUnit', { bond: bond(id, 'SigUSD', '12000', '12450', 74,
        { nanoErg: String(toRaw(185, 'ERG')), tokens: [] }, 19100) });
    case NFT.sharedBond:
      return info('bondUnit', { bond: bond(id, 'ERG', String(toRaw(400, 'ERG')), String(toRaw(418, 'ERG')), 151,
        { nanoErg: '1000000', tokens: [{ tokenId: IDS.SIGUSD, amount: '78000' }, { tokenId: IDS.RSBTC, amount: '420000' }] }, 23400) });
    case NFT.shares:
      return info('shares', { shares: { tokenId: id, bondId: NFT.sharedBond, mint: 'FractionalMint', type: 'selective',
        shareCount: '100000000', decimals: 6, auction: null, checks: [] } });
    case NFT.wrap1:
      return info('wrapReceipt', { wrap: wrap(NFT.v1Wrapped) });
    case NFT.wrap2:
      return info('wrapReceipt', { wrap: wrap(NFT.v2Wrapped) });
    default:
      return null;
  }
}

function canonicalOrder(a, b) {
  if (a === 'ERG') return [a, b, false];
  if (b === 'ERG') return [b, a, true];
  // Match signed 256-bit comparison: byte 0 signed, then lexicographic.
  const sa = (parseInt(a.slice(0, 2), 16) << 24) >> 24;
  const sb = (parseInt(b.slice(0, 2), 16) << 24) >> 24;
  const cmp = sa !== sb ? sa - sb : a.localeCompare(b);
  return cmp <= 0 ? [a, b, false] : [b, a, true];
}

function normAsset(raw) {
  if (!raw) return null;
  if (String(raw).toUpperCase() === 'ERG') return 'ERG';
  const s = String(raw).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(s)) return null;
  return s;
}

function parseRaw(v, key) {
  if (v === undefined || v === null || !/^\d+$/.test(String(v))) {
    throw httpErr(400, `${key} must be a non-negative integer decimal string`);
  }
  return BigInt(String(v));
}

function httpErr(status, detail, extra) {
  const e = new Error(detail);
  e.status = status;
  e.extra = extra;
  return e;
}

/* ---------- Exact V2 curve math (mirrors LD2SwapMath.scala) ---------- */

function swapOnPool(pool, amountIn, xIn, settle = false) {
  const realIn = xIn ? pool.realX : pool.realY;
  const realOut = xIn ? pool.realY : pool.realX;
  const virtIn = xIn ? pool.virtualX : pool.virtualY;
  const virtOut = xIn ? pool.virtualY : pool.virtualX;
  const feeNum = BigInt(settle ? pool.policy[1] : pool.policy[0]);
  const extFeeBps = BigInt(pool.kind === 'CL' ? pool.policy[2] : settle ? pool.policy[3] : pool.policy[2]);

  if (amountIn <= 0n || realOut <= 0n || virtIn + realIn <= 0n || virtOut + realOut <= 0n) return null;
  const weightedIn = amountIn * feeNum;
  const shiftedIn = virtIn + realIn;
  const shiftedOut = virtOut + realOut;
  let curveOut = (shiftedOut * weightedIn) / (shiftedIn * FEE_DENOM + weightedIn);
  if (curveOut > realOut) curveOut = realOut;
  if (curveOut <= 0n) return null;

  const postRealIn = realIn + amountIn;
  const postRealOut = realOut - curveOut;
  const extFeeIn = (amountIn * extFeeBps) / (2n * FEE_DENOM);
  let extFeeOut = (extFeeIn * (virtOut + postRealOut)) / (virtIn + postRealIn);
  if (extFeeOut > postRealOut) extFeeOut = postRealOut;

  return {
    amountIn,
    amountOut: curveOut,
    feeNum,
    nextRealX: xIn ? postRealIn - extFeeIn : postRealOut - extFeeOut,
    nextRealY: xIn ? postRealOut - extFeeOut : postRealIn - extFeeIn,
    feeX: xIn ? extFeeIn : extFeeOut,
    feeY: xIn ? extFeeOut : extFeeIn,
  };
}

function spotPriceYPerX(pool) {
  const sx = Number(pool.realX + pool.virtualX);
  const sy = Number(pool.realY + pool.virtualY);
  if (sx <= 0 || sy <= 0) return 0;
  const decX = TOKEN_META[pool.tokenX]?.decimals ?? 0;
  const decY = TOKEN_META[pool.tokenY]?.decimals ?? 0;
  return (sy / 10 ** decY) / (sx / 10 ** decX);
}

/** CL position price bounds (Y per X in display units) derived from virtual offsets and real reserves. */
function clBounds(pool) {
  if (pool.kind !== 'CL') return null;
  const decX = TOKEN_META[pool.tokenX]?.decimals ?? 0;
  const decY = TOKEN_META[pool.tokenY]?.decimals ?? 0;
  const scale = 10 ** (decX - decY);
  const rx = Number(pool.realX);
  const ry = Number(pool.realY);
  const vx = Number(pool.virtualX);
  const vy = Number(pool.virtualY);
  const k = (rx + vx) * (ry + vy);
  if (k <= 0 || vx <= 0 || vy <= 0) return null;
  // Minimum Y/X price occurs when all realY is sold out (realY -> 0, shiftedY = vy, shiftedX = k / vy)
  const pMin = ((vy * vy) / k) * scale;
  // Maximum Y/X price occurs when all realX is sold out (realX -> 0, shiftedX = vx, shiftedY = k / vx)
  const pMax = (k / (vx * vx)) * scale;
  const cur = spotPriceYPerX(pool);
  return { minPrice: pMin, maxPrice: pMax, currentPrice: cur, inRange: pool.realX > 0n && pool.realY > 0n };
}

/** Exact LD2Settlement.auctionPrice formula. */
function auctionPrice(opening, startHeight, halvingBlocks, maxHalvings, height) {
  if (height <= startHeight) return null;
  const elapsed = BigInt(height - startHeight);
  const half = BigInt(halvingBlocks);
  const halvings = elapsed / half;
  if (halvings >= BigInt(maxHalvings)) return 0n;
  const top = BigInt(opening) >> halvings;
  const twoHalf = half * 2n;
  return (top * (twoHalf - (elapsed % half))) / twoHalf;
}

/* ---------- State initialization ---------- */

let state = null;

function createInitialState() {
  const height = 1438214;
  const now = Date.now();
  const hubId = detHex('pool:hub:erg-lit');
  const clInRangeId = detHex('pool:cl:erg-lit-1');
  const clOutRangeId = detHex('pool:cl:erg-lit-2');
  const ergSigUsdId = detHex('pool:fr:erg-sigusd');
  const litSigUsdId = detHex('pool:fr:lit-sigusd');
  const litRsBtcId = detHex('pool:fr:lit-rsbtc');
  const litPaiId = detHex('pool:fr:lit-pai');
  const litSpfId = detHex('pool:fr:lit-spf');
  const litRsnId = detHex('pool:fr:lit-rsn');

  function makeFullRange(id, rawA, rawB, amtA, amtB, volErg, opts = {}) {
    const [tx, ty, flipped] = canonicalOrder(rawA, rawB);
    const rx = toRaw(flipped ? amtB : amtA, tx);
    const ry = toRaw(flipped ? amtA : amtB, ty);
    return {
      poolId: id,
      poolBoxId: detHex(`box:${id}:0`),
      kind: 'full-range',
      isHub: !!opts.isHub,
      tokenX: tx,
      tokenY: ty,
      realX: rx,
      realY: ry,
      virtualX: 0n,
      virtualY: 0n,
      pendingX: opts.pendingX ?? toRaw(flipped ? 0.02 : 0.05, tx),
      pendingY: opts.pendingY ?? toRaw(flipped ? 0.05 : 0.02, ty),
      rentBuffer: MIN_RENT,
      policy: opts.policy ?? [9900n, 9955n, 20n, 15n],
      liveSupply: GENESIS_SUPPLY,
      creationHeight: height - (opts.age ?? 42000),
      volume24hErg: toRaw(volErg, 'ERG'),
      fees24hErg: toRaw(volErg * 0.0052, 'ERG'),
      swaps24h: Math.max(1, Math.round(volErg / 15)),
      ownedByWallet: false,
      ownerBoxId: null,
    };
  }

  // Construct CL positions around ERG/LIT spot ~412.38 LIT/ERG.
  // For symmetric ±20% band around spot p with real reserves (rx, ry = rx*p):
  // Using shifted curve: vx = rx * factor, vy = ry * factor gives pMin = p * (f/(f+1))^2, pMax = p * ((f+1)/f)^2.
  // With f = 4, (4/5)^2 = 0.64 (-36%) and (5/4)^2 = 1.56 (+56%); with f = 9, (9/10)^2 = 0.81 (-19%), (10/9)^2 = 1.23 (+23%).
  const cl1Rx = toRaw(450, 'ERG');
  const cl1Ry = toRaw(450 * LIT_PER_ERG, IDS.LIT);
  const cl1 = {
    poolId: clInRangeId,
    poolBoxId: detHex(`box:${clInRangeId}:0`),
    kind: 'CL',
    isHub: false,
    tokenX: 'ERG',
    tokenY: IDS.LIT,
    realX: cl1Rx,
    realY: cl1Ry,
    virtualX: cl1Rx * 9n,
    virtualY: cl1Ry * 9n,
    pendingX: toRaw(0.384, 'ERG'),
    pendingY: toRaw(158.4, IDS.LIT),
    rentBuffer: MIN_RENT,
    policy: [9900n, 9955n, 15n, MIN_RENT, 0n],
    liveSupply: 0n,
    creationHeight: height - 13100,
    volume24hErg: toRaw(284, 'ERG'),
    fees24hErg: toRaw(1.38, 'ERG'),
    swaps24h: 23,
    ownedByWallet: true,
    ownerBoxId: detHex(`owner:${clInRangeId}`),
    name: 'ERG/LIT ±20% band',
    description: 'Concentrated liquidity around hub midpoint',
  };

  // Second CL position: out of range above current price (holds only LIT, waiting for LIT/ERG to move).
  const cl2Ry = toRaw(95000, IDS.LIT);
  const cl2Vx = toRaw(1800, 'ERG');
  const cl2Vy = toRaw(1800 * 500, IDS.LIT); // active above ~500 LIT/ERG
  const cl2 = {
    poolId: clOutRangeId,
    poolBoxId: detHex(`box:${clOutRangeId}:0`),
    kind: 'CL',
    isHub: false,
    tokenX: 'ERG',
    tokenY: IDS.LIT,
    realX: 0n,
    realY: cl2Ry,
    virtualX: cl2Vx,
    virtualY: cl2Vy,
    pendingX: toRaw(0.112, 'ERG'),
    pendingY: toRaw(49.2, IDS.LIT),
    rentBuffer: MIN_RENT,
    policy: [9880n, 9960n, 20n, MIN_RENT, 0n],
    liveSupply: 0n,
    creationHeight: height - 8400,
    volume24hErg: toRaw(42, 'ERG'),
    fees24hErg: toRaw(0.24, 'ERG'),
    swaps24h: 6,
    ownedByWallet: true,
    ownerBoxId: detHex(`owner:${clOutRangeId}`),
    name: 'ERG/LIT range 500–610',
    description: 'Single-sided LIT limit range above spot',
  };

  const pools = [
    makeFullRange(hubId, 'ERG', IDS.LIT, 48200, 48200 * LIT_PER_ERG, 1312, {
      isHub: true,
      pendingX: toRaw(4.82, 'ERG'),
      pendingY: toRaw(1987.6, IDS.LIT),
    }),
    cl1,
    cl2,
    // Thin direct ERG/SigUSD pool so medium-large trades naturally split direct + via LIT!
    makeFullRange(ergSigUsdId, 'ERG', IDS.SIGUSD, 2800, 2800 * ERG_USD, 165),
    makeFullRange(litSigUsdId, IDS.LIT, IDS.SIGUSD, 6_650_000, 6_650_000 * LIT_USD, 214),
    makeFullRange(litRsBtcId, IDS.LIT, IDS.RSBTC, 4_200_000, (4_200_000 * LIT_USD) / 97500, 96),
    makeFullRange(litPaiId, IDS.LIT, IDS.PAI, 2_500_000, (2_500_000 * LIT_USD) / 0.0094, 41),
    makeFullRange(litSpfId, IDS.LIT, IDS.SPF, 1_600_000, (1_600_000 * LIT_USD) / 0.00062, 12),
    makeFullRange(litRsnId, IDS.LIT, IDS.RSN, 1_850_000, (1_850_000 * LIT_USD) / 0.042, 68),
  ];

  const wallet = {
    primaryAddress: '9fMockLithosDexV2WalletAddress7q8k3p5r9t2w4x6y',
    nanoErgs: toRaw(1204.52, 'ERG'),
    utxoCount: 46,
    consolidationPending: false,
    reservedBoxes: 2,
    reservedNanoErgs: toRaw(0.52, 'ERG'),
    tokens: {
      [IDS.LIT]: toRaw(18250.4, IDS.LIT),
      [IDS.SIGUSD]: toRaw(312.5, IDS.SIGUSD),
      [IDS.RSBTC]: toRaw(0.015, IDS.RSBTC),
      [IDS.PAI]: toRaw(52000, IDS.PAI),
      [IDS.RSN]: toRaw(4200, IDS.RSN),
      [IDS.RSETH]: toRaw(0.15, IDS.RSETH),
      [IDS.MEME]: toRaw(25000, IDS.MEME),
      // V2 owner NFTs and CL position units: single, indivisible and off the verified list
      [detHex('owner-nft:hub:1')]: 1n,
      [detHex('owner-nft:lit-sigusd:1')]: 1n,
      [clInRangeId]: 1n,
      [clOutRangeId]: 1n,
      // A raw first-generation LD-NFT, a ZC bond unit, a quarter of a bond's shares and two wrap receipts
      [NFT.v1]: 1n,
      [NFT.bondUnit]: 1n,
      [NFT.shares]: 25_000_000n,
      [NFT.wrap1]: 3n,
      [NFT.wrap2]: 3n,
    },
  };

  // Wallet full-range provisions (hub + LIT/SigUSD)
  const provisions = [
    {
      provisionBoxId: detHex('prov:hub:1'),
      poolId: hubId,
      ownerId: detHex('owner-nft:hub:1'),
      shares: 12_500_000_000n, // 1.25%
      accruedX: toRaw(1.428, 'ERG'),
      accruedY: toRaw(588.88, IDS.LIT),
      creationHeight: height - 26200,
      ownedByWallet: true,
    },
    {
      // Inside ZC wrap 2, so the wallet holds its receipt, not its owner NFT
      provisionBoxId: detHex('prov:hub:wrapped'),
      poolId: hubId,
      ownerId: NFT.v2Wrapped,
      shares: 4_000_000_000n,
      accruedX: toRaw(0.311, 'ERG'),
      accruedY: toRaw(126.4, IDS.LIT),
      creationHeight: height - 61000,
      ownedByWallet: false,
    },
    {
      provisionBoxId: detHex('prov:lit-sigusd:1'),
      poolId: litSigUsdId,
      ownerId: detHex('owner-nft:lit-sigusd:1'),
      shares: 34_000_000_000n, // 3.40%
      accruedX: toRaw(12.4, IDS.SIGUSD),
      accruedY: toRaw(4120.5, IDS.LIT),
      creationHeight: height - 11400,
      ownedByWallet: true,
    },
  ];
  // Align accruedX/Y to canonical tokenX/tokenY of litSigUsd pool
  const lsPool = pools.find((p) => p.poolId === litSigUsdId);
  if (lsPool.tokenX === IDS.LIT) {
    const ls = provisions.find((pr) => pr.poolId === litSigUsdId);
    ls.accruedX = toRaw(4120.5, IDS.LIT);
    ls.accruedY = toRaw(12.4, IDS.SIGUSD);
  }

  // Live rollup fee auctions
  const auctions = [
    {
      boxId: detHex('auction:lit:1'),
      tokenId: IDS.LIT,
      tokenAmount: toRaw(64.2, IDS.LIT), // ~0.1557 ERG value
      boxNanoErg: MIN_FEE,
      openingNanoErg: toRaw(0.172, 'ERG'),
      startHeight: height - 8,
      halvingBlocks: 15,
      maxHalvings: 4,
    },
    {
      boxId: detHex('auction:sigusd:1'),
      tokenId: IDS.SIGUSD,
      tokenAmount: toRaw(4.85, IDS.SIGUSD), // ~3.91 ERG value
      boxNanoErg: MIN_FEE,
      openingNanoErg: toRaw(4.3, 'ERG'),
      startHeight: height - 4,
      halvingBlocks: 15,
      maxHalvings: 4,
    },
    {
      boxId: detHex('auction:rsn:1'),
      tokenId: IDS.RSN,
      tokenAmount: toRaw(420, IDS.RSN), // ~14.2 ERG value
      boxNanoErg: MIN_FEE,
      openingNanoErg: toRaw(15.65, 'ERG'),
      startHeight: height - 2,
      halvingBlocks: 15,
      maxHalvings: 4,
    },
    {
      boxId: detHex('auction:pai:floor'),
      tokenId: IDS.PAI,
      tokenAmount: toRaw(1450, IDS.PAI), // ~11 ERG value, already reached floor
      boxNanoErg: MIN_FEE,
      openingNanoErg: toRaw(12.5, 'ERG'),
      startHeight: height - 66,
      halvingBlocks: 15,
      maxHalvings: 4,
    },
  ];

  // Seed realistic recent activity per pool
  const activityByPool = {};
  for (const p of pools) {
    const events = [];
    const curPrice = spotPriceYPerX(p);
    const seedKinds = [
      { type: 'SWAP', via: 'PROTECTED', dir: true, sizeFrac: 0.0008 },
      { type: 'SWAP', via: 'COW', dir: false, sizeFrac: 0.0011 },
      { type: 'FLUSH', via: 'DIRECT', dir: true, sizeFrac: 0.0001 },
      { type: 'SWAP', via: 'PUBLIC_ORDER', dir: true, sizeFrac: 0.0003 },
      { type: 'SWAP', via: 'STREAM', dir: false, sizeFrac: 0.0005 },
      { type: 'DEPOSIT', via: 'DIRECT', dir: true, sizeFrac: 0.002 },
      { type: 'SWAP', via: 'CHAIN', dir: true, sizeFrac: 0.0007 },
      { type: 'SWAP', via: 'ARB', dir: false, sizeFrac: 0.0004 },
      { type: 'FLUSH', via: 'DIRECT', dir: true, sizeFrac: 0.0001 },
      { type: 'SWAP', via: 'DIRECT', dir: true, sizeFrac: 0.0002 },
    ];
    seedKinds.forEach((sk, idx) => {
      const h = height - idx * 2 - (idx === 0 ? 0 : 1);
      const ts = now - (height - h) * 120_000;
      const baseRx = p.realX > 0n ? p.realX : toRaw(100, p.tokenX);
      const baseRy = p.realY > 0n ? p.realY : toRaw(100 * (curPrice || 1), p.tokenY);
      const ax = (baseRx * BigInt(Math.max(1, Math.round(sk.sizeFrac * 10000)))) / 10000n || 1n;
      const ay = (baseRy * BigInt(Math.max(1, Math.round(sk.sizeFrac * 10000)))) / 10000n || 1n;
      if (sk.type === 'SWAP') {
        events.push({
          txId: detHex(`act:${p.poolId}:${idx}`),
          type: 'SWAP',
          via: sk.via,
          status: idx === 0 && p.isHub ? 'MEMPOOL' : 'CONFIRMED',
          height: idx === 0 && p.isHub ? null : h,
          timestamp: idx === 0 && p.isHub ? null : ts,
          tokenIn: sk.dir ? p.tokenX : p.tokenY,
          tokenOut: sk.dir ? p.tokenY : p.tokenX,
          amountIn: String(sk.dir ? ax : ay),
          amountOut: String(sk.dir ? ay : ax),
          amountX: null,
          amountY: null,
          shares: null,
          orderBoxId: null,
        });
      } else if (sk.type === 'FLUSH') {
        events.push({
          txId: detHex(`act:${p.poolId}:${idx}`),
          type: 'FLUSH',
          via: 'DIRECT',
          status: 'CONFIRMED',
          height: h,
          timestamp: ts,
          tokenIn: null,
          tokenOut: null,
          amountIn: null,
          amountOut: null,
          amountX: String(ax / 4n || 1n),
          amountY: String(ay / 4n || 1n),
          shares: null,
          orderBoxId: null,
        });
      } else {
        events.push({
          txId: detHex(`act:${p.poolId}:${idx}`),
          type: sk.type,
          via: 'DIRECT',
          status: 'CONFIRMED',
          height: h,
          timestamp: ts,
          tokenIn: null,
          tokenOut: null,
          amountIn: null,
          amountOut: null,
          amountX: String(ax),
          amountY: String(ay),
          shares: String(GENESIS_SUPPLY / 500n),
          orderBoxId: null,
        });
      }
    });
    activityByPool[p.poolId] = events;
  }

  return {
    height,
    lastBlockTs: now,
    hubId,
    singletonBoxId: detHex('singleton:ld2'),
    pools,
    wallet,
    provisions,
    pendingMints: [],
    orders: [], // orders, streams, chains
    auctions,
    sigma: sigmaFixtures(height),
    activityByPool,
    priceAdjustByPool: {},
  };
}

state = createInitialState();

/* ---------- Wallet & balance helpers ---------- */

function walletBalance(tokenId) {
  if (tokenId === 'ERG') return state.wallet.nanoErgs;
  return state.wallet.tokens[tokenId] ?? 0n;
}

function debitWallet(tokenId, amount) {
  const amt = BigInt(amount);
  if (amt <= 0n) return;
  const cur = walletBalance(tokenId);
  if (cur < amt) {
    const label = TOKEN_META[tokenId]?.ticker ?? tokenId.slice(0, 8);
    throw httpErr(422, `Not enough ${label} in wallet`);
  }
  if (tokenId === 'ERG') state.wallet.nanoErgs = cur - amt;
  else state.wallet.tokens[tokenId] = cur - amt;
}

function creditWallet(tokenId, amount) {
  const amt = BigInt(amount);
  if (amt <= 0n) return;
  if (tokenId === 'ERG') state.wallet.nanoErgs += amt;
  else state.wallet.tokens[tokenId] = (state.wallet.tokens[tokenId] ?? 0n) + amt;
}

function ergLitMidpoint() {
  const hub = state.pools.find((p) => p.isHub) || state.pools.find((p) => p.tokenX === 'ERG' && p.tokenY === IDS.LIT);
  return hub ? spotPriceYPerX(hub) : LIT_PER_ERG;
}

function litTierQuoteRaw() {
  const mid = ergLitMidpoint();
  // minLitFeeValueErg (0.010 ERG) * LIT/ERG * (1 + 4% cushion)
  const ergAmt = Number(PARAMS.minLitFeeValueErg) / 1e9;
  const litAmt = ergAmt * mid * (1 + PARAMS.litFeeCushionBps / 10000);
  return BigInt(Math.ceil(litAmt * 1e9));
}

function tokenErgValue(tokenId, rawAmount) {
  const amt = fromRaw(rawAmount, tokenId);
  const usd = TOKEN_META[tokenId]?.usd;
  if (usd != null) return (amt * usd) / ERG_USD;
  if (tokenId === 'ERG') return amt;
  if (tokenId === IDS.LIT) return amt / ergLitMidpoint();
  return 0;
}

/* ---------- Routing & quoting helpers ---------- */

function poolsForPair(tokenIn, tokenOut, requestedPoolIds = []) {
  let list = state.pools.filter(
    (p) =>
      (p.tokenX === tokenIn && p.tokenY === tokenOut) ||
      (p.tokenY === tokenIn && p.tokenX === tokenOut),
  );
  if (requestedPoolIds && requestedPoolIds.length > 0) {
    const set = new Set(requestedPoolIds.map((id) => id.toLowerCase()));
    list = list.filter((p) => set.has(p.poolId.toLowerCase()));
  }
  return list;
}

/**
 * Route `amountIn` across all candidate pools on a single pair, splitting across the top 2–3
 * pools when multiple pools are active (e.g. Hub + in-range CL position on ERG/LIT).
 */
function routeSinglePair(candidates, tokenIn, amountIn, settle = false) {
  const active = candidates.filter((p) => {
    const xIn = p.tokenX === tokenIn;
    return (xIn ? p.realY : p.realX) > 0n;
  });
  if (!active.length) return null;

  // Score each pool alone first, and try a simple 2-pool optimal split if ≥2 pools exist.
  const evalLeg = (p, amt) => {
    if (amt <= 0n) return null;
    const xIn = p.tokenX === tokenIn;
    const res = swapOnPool(p, amt, xIn, settle);
    if (!res) return null;
    return { pool: p, xIn, ...res };
  };

  let bestLegs = null;
  let bestOut = 0n;

  for (const p of active) {
    const l = evalLeg(p, amountIn);
    if (l && l.amountOut > bestOut) {
      bestOut = l.amountOut;
      bestLegs = [l];
    }
  }

  if (active.length >= 2) {
    // Sort by marginal spot rate (best output per unit input at small probe)
    const probe = amountIn > 1000n ? amountIn / 100n : amountIn;
    const ranked = [...active]
      .map((p) => ({ p, q: evalLeg(p, probe)?.amountOut ?? 0n }))
      .sort((a, b) => (b.q > a.q ? 1 : b.q < a.q ? -1 : 0))
      .slice(0, 2)
      .map((x) => x.p);

    // Grid search split between top 2 venues (fast, deterministic, matches equal marginal price closely)
    for (let pct = 5; pct <= 95; pct += 5) {
      const a1 = (amountIn * BigInt(pct)) / 100n;
      const a2 = amountIn - a1;
      const l1 = evalLeg(ranked[0], a1);
      const l2 = evalLeg(ranked[1], a2);
      if (l1 && l2 && l1.amountOut + l2.amountOut > bestOut) {
        bestOut = l1.amountOut + l2.amountOut;
        bestLegs = [l1, l2];
      }
    }
  }

  if (!bestLegs || bestOut <= 0n) return null;
  return { legs: bestLegs, totalOut: bestOut };
}

function summarizeLegs(legs, tokenIn, tokenOut, amountIn, totalOut, settle) {
  // Reference mid price weighted across used legs
  let idealOut = 0;
  let weightedFeeBps = 0;
  const serialized = legs.map((l) => {
    const sp = spotPriceYPerX(l.pool);
    const rate = l.xIn ? sp : sp > 0 ? 1 / sp : 0;
    idealOut += fromRaw(l.amountIn, tokenIn) * rate;
    const feeBps = Number(FEE_DENOM - BigInt(settle ? l.pool.policy[1] : l.pool.policy[0]));
    const shareBps = Number((l.amountIn * 10000n) / amountIn);
    weightedFeeBps += (feeBps * shareBps) / 10000;
    return {
      poolId: l.pool.poolId,
      poolBoxId: l.pool.poolBoxId,
      kind: l.pool.isHub ? 'hub' : l.pool.kind === 'CL' ? 'CL' : 'full-range',
      amountIn: String(l.amountIn),
      amountOut: String(l.amountOut),
      shareBps,
      protectedFeeBps: Number(FEE_DENOM - l.pool.policy[1]),
      publicFeeBps: Number(FEE_DENOM - l.pool.policy[0]),
    };
  });

  const inDisp = fromRaw(amountIn, tokenIn);
  const outDisp = fromRaw(totalOut, tokenOut);
  const midPrice = inDisp > 0 ? idealOut / inDisp : 0;
  const execPrice = inDisp > 0 ? outDisp / inDisp : 0;
  const noFeeFactor = 1 - weightedFeeBps / 10000;
  const rawImpact = idealOut > 0 && noFeeFactor > 0 ? Math.max(0, 1 - outDisp / (idealOut * noFeeFactor)) : 0;
  const poolFeeAmountIn = (amountIn * BigInt(Math.round(weightedFeeBps))) / 10000n;

  return {
    midPrice: midPrice.toFixed(8),
    executionPrice: execPrice.toFixed(8),
    priceImpactBps: Math.round(rawImpact * 10000),
    effectiveFeeBps: Math.round(weightedFeeBps),
    poolFeeAmountIn: String(poolFeeAmountIn),
    legs: serialized,
  };
}

/** Find all simple multi-hop asset paths (2..4 hops) between tokenIn and tokenOut. */
function findMultiHopPaths(tokenIn, tokenOut, maxHops = 3) {
  const adj = new Map();
  for (const p of state.pools) {
    if (p.realX <= 0n && p.realY <= 0n) continue;
    if (!adj.has(p.tokenX)) adj.set(p.tokenX, new Set());
    if (!adj.has(p.tokenY)) adj.set(p.tokenY, new Set());
    if (p.realY > 0n) adj.get(p.tokenX).add(p.tokenY);
    if (p.realX > 0n) adj.get(p.tokenY).add(p.tokenX);
  }
  const results = [];
  const dfs = (cur, path) => {
    const hops = path.length - 1;
    if (hops >= 2 && cur === tokenOut) {
      results.push([...path]);
      return;
    }
    if (hops >= maxHops) return;
    for (const nxt of adj.get(cur) || []) {
      if (path.includes(nxt)) continue;
      if (hops === 0 && nxt === tokenOut) continue; // direct is handled separately
      path.push(nxt);
      dfs(nxt, path);
      path.pop();
    }
  };
  dfs(tokenIn, [tokenIn]);
  return results;
}

function simulateChainPath(path, amountIn) {
  let curAmt = amountIn;
  const hops = [];
  const venuesSet = new Set();
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const routed = routeSinglePair(poolsForPair(a, b), a, curAmt, true);
    if (!routed) return null;
    routed.legs.forEach((l) => venuesSet.add(l.pool.poolId));
    hops.push({
      tokenIn: a,
      tokenOut: b,
      amountIn: curAmt,
      amountOut: routed.totalOut,
      holdback: 0n,
      forwardAmount: routed.totalOut,
      legacy: false,
      venuesUsed: routed.legs.map((l) => l.pool.poolId),
      legs: routed.legs,
    });
    curAmt = routed.totalOut;
  }
  return { path, hops, finalOut: curAmt, namedVenues: [...venuesSet] };
}

function planChainSwap(tokenIn, tokenOut, amountIn, minOutput, splitDirect, explicitPath, feeTier, lithosExecFeeErg, lithosExecFeeLit) {
  const directPools = poolsForPair(tokenIn, tokenOut);
  const directOnly = routeSinglePair(directPools, tokenIn, amountIn, true);
  const directOnlyOut = directOnly ? directOnly.totalOut : 0n;

  const candidatePaths = explicitPath ? [explicitPath] : findMultiHopPaths(tokenIn, tokenOut, 3);
  let bestChain = null;
  for (const path of candidatePaths) {
    const sim = simulateChainPath(path, amountIn);
    if (sim && (!bestChain || sim.finalOut > bestChain.finalOut)) {
      bestChain = sim;
    }
  }
  const chainOnlyOut = bestChain ? bestChain.finalOut : 0n;

  if (directOnlyOut <= 0n && chainOnlyOut <= 0n) return null;

  // Every mock pool is V2, so a chain pays the all-V2 routing fee on its final output
  const routingBps = PARAMS.chainLegacyTargetBps + (PARAMS.chainAllV2TargetBps - PARAMS.chainLegacyTargetBps);
  const netChainOut = (chainSim) => {
    if (!chainSim) return { net: 0n, saving: 0n };
    const fee = (chainSim.finalOut * BigInt(routingBps)) / 10000n;
    return { net: chainSim.finalOut - fee, saving: fee };
  };

  let mode = 'direct-only';
  let bestTotal = directOnlyOut;
  let chosenDirect = directOnly ? { amountIn, routed: directOnly } : null;
  let chosenChain = null;
  let chosenSaving = 0n;

  if (bestChain) {
    const cNet = netChainOut(bestChain);
    if (directOnlyOut <= 0n || explicitPath || cNet.net > bestTotal) {
      mode = 'chain-only';
      bestTotal = cNet.net;
      chosenDirect = null;
      chosenChain = bestChain;
      chosenSaving = cNet.saving;
    }

    // Check equal-marginal-price direct + chain split when both exist and splitDirect is enabled
    if (splitDirect && !explicitPath && directOnlyOut > 0n) {
      for (let pct = 10; pct <= 90; pct += 10) {
        const dIn = (amountIn * BigInt(pct)) / 100n;
        const cIn = amountIn - dIn;
        const dRoute = routeSinglePair(directPools, tokenIn, dIn, true);
        const cSim = simulateChainPath(bestChain.path, cIn);
        if (!dRoute || !cSim) continue;
        // Compare chain leg against putting cIn directly after dIn
        const dFullRef = directOnlyOut > dRoute.totalOut ? directOnlyOut - dRoute.totalOut : 0n;
        void dFullRef;
        const cRes = netChainOut(cSim);
        const combined = dRoute.totalOut + cRes.net;
        if (combined > bestTotal) {
          mode = 'split';
          bestTotal = combined;
          chosenDirect = { amountIn: dIn, routed: dRoute };
          chosenChain = cSim;
          chosenSaving = cRes.saving;
        }
      }
    }
  }

  // Build response matching LD2ChainPlan
  const ratioMin = (partOut) => {
    if (bestTotal <= 0n) return 1n;
    const m = (minOutput * partOut) / bestTotal;
    return m > 0n ? m : 1n;
  };

  const directObj =
    chosenDirect && mode !== 'chain-only'
      ? {
          amountIn: String(chosenDirect.amountIn),
          expectedOut: String(chosenDirect.routed.totalOut),
          minOutput: String(ratioMin(chosenDirect.routed.totalOut)),
          orderValue: String(
            (tokenIn === 'ERG' ? chosenDirect.amountIn : 0n) + lithosExecFeeErg + MIN_FEE,
          ),
          venues: chosenDirect.routed.legs.map((l) => l.pool.poolId),
        }
      : null;

  const chainObj = chosenChain
    ? (() => {
        const chainNetOut = mode === 'split' ? bestTotal - chosenDirect.routed.totalOut : bestTotal;
        const chainMinOut = mode === 'split' ? ratioMin(chainNetOut) : minOutput;
        const stepMins = chosenChain.path.map((asset, i) => {
          if (i === 0) return { asset, minAmount: String(chosenChain.hops[0].amountIn) };
          if (i === chosenChain.path.length - 1) return { asset, minAmount: String(chainMinOut) };
          const hopOut = chosenChain.hops[i - 1].amountOut;
          const scaled = (hopOut * chainMinOut) / (chainNetOut > 0n ? chainNetOut : 1n);
          return { asset, minAmount: String(scaled > 0n ? scaled : 1n) };
        });
        const fundedFeeTiers = chosenChain.hops.length;
        const reqErg =
          (tokenIn === 'ERG' ? chosenChain.hops[0].amountIn : 0n) +
          lithosExecFeeErg * BigInt(fundedFeeTiers) +
          MIN_FEE * 2n;
        return {
          amountIn: String(chosenChain.hops[0].amountIn),
          expectedFinalNet: String(chainNetOut),
          minOutput: String(chainMinOut),
          v2ShareBps: 10000,
          effectiveTargetBps: routingBps,
          routingCost: String(chosenSaving),
          estimatedFeeTiers: 1,
          fundedFeeTiers,
          requiredErg: String(reqErg),
          path: stepMins,
          hops: chosenChain.hops.map((h) => ({
            tokenIn: h.tokenIn,
            tokenOut: h.tokenOut,
            amountIn: String(h.amountIn),
            amountOut: String(h.amountOut),
            holdback: String(h.holdback),
            forwardAmount: String(h.forwardAmount),
            legacy: h.legacy,
            venuesUsed: h.venuesUsed,
          })),
          expectedExcess: [],
          venues: chosenChain.namedVenues,
        };
      })()
    : null;

  return {
    mode,
    totalExpectedOut: bestTotal,
    directOnlyOut,
    chainOnlyOut,
    directObj,
    chainObj,
    chosenDirect,
    chosenChain,
  };
}

/** One public swap in the best single pool, at its public fee. */
function bestPublicSwap(tokenIn, tokenOut, amountIn) {
  let best = 0n;
  for (const p of poolsForPair(tokenIn, tokenOut)) {
    const r = routeSinglePair([p], tokenIn, amountIn, false);
    if (r && r.totalOut > best) best = r.totalOut;
  }
  return best > 0n ? best : null;
}

/** Two separate public swaps through the best middle asset. */
function manualTwoSwap(tokenIn, tokenOut, amountIn) {
  const mids = new Set();
  for (const p of state.pools) {
    if (p.tokenX === tokenIn) mids.add(p.tokenY);
    if (p.tokenY === tokenIn) mids.add(p.tokenX);
  }
  let best = null;
  for (const mid of mids) {
    if (mid === tokenOut) continue;
    const first = bestPublicSwap(tokenIn, mid, amountIn);
    const second = first ? bestPublicSwap(mid, tokenOut, first) : null;
    if (second && (!best || second > best.out)) best = { out: second, via: mid };
  }
  return best;
}

/** The chain check's comparison: Lithos after execution fees, a direct swap and two manual swaps. */
function chainCompare(tokenIn, tokenOut, amountIn, planned, lithosExecFeeErg, lithosExecFeeLit) {
  const tierValueOut =
    ergNanoToRaw(tokenOut, lithosExecFeeErg + BigInt(Math.round(tokenErgValue(IDS.LIT, lithosExecFeeLit) * 1e9))) ?? 0n;
  const feeTiers = (planned.chainObj ? 1 : 0) + (planned.directObj ? 1 : 0);
  const execOut = BigInt(feeTiers) * tierValueOut;
  const lithosNetOut = planned.totalExpectedOut - execOut;
  const feeDragBps = planned.totalExpectedOut > 0n ? Number((execOut * 10000n) / planned.totalExpectedOut) : 0;
  const direct = bestPublicSwap(tokenIn, tokenOut, amountIn);
  const manual = manualTwoSwap(tokenIn, tokenOut, amountIn);
  const warnings = [];
  if (planned.chainObj) {
    if (tokenErgValue(tokenIn, amountIn) < 20) {
      warnings.push(
        `Execution fees take about ${feeDragBps} bps of a trade this small. Under 20 ERG, swapping directly or in two steps often pays more.`,
      );
    }
    if (manual && manual.out >= lithosNetOut) {
      warnings.push('Two separate swaps currently pay at least as much after fees, but nothing protects the price between them.');
    }
  }
  return {
    lithosNetOut: String(lithosNetOut),
    bestDirectOut: direct == null ? null : String(direct),
    manualTwoSwapOut: manual ? String(manual.out) : null,
    manualTwoSwapVia: manual ? manual.via : null,
    feeTiers,
    feeDragBps,
    warnings,
  };
}

/* ---------- Serialization helpers ---------- */

/** Raw `tokenId` worth `ergNano` at the mock's prices; null for a token it cannot price. */
function ergNanoToRaw(tokenId, ergNano) {
  const dec = TOKEN_META[tokenId]?.decimals ?? 0;
  const unit = 10 ** dec;
  const ergPerUnit = tokenErgValue(tokenId, BigInt(unit));
  if (!(ergPerUnit > 0)) return null;
  return BigInt(Math.round((Number(ergNano) / 1e9 / ergPerUnit) * unit));
}

/** The client reads stats for pools it can value; others come back not collected. */
function poolStats(p) {
  const vol = ergNanoToRaw(p.tokenX, p.volume24hErg);
  if (vol == null) return { volume24hX: null, fees24hX: null, swaps24h: null, stats: { status: 'not-collected' } };
  return {
    volume24hX: String(vol),
    fees24hX: String(ergNanoToRaw(p.tokenX, p.fees24hErg)),
    swaps24h: p.swaps24h || 0,
    stats: { status: 'ready', sourceHeight: state.height, partial: false },
  };
}

/** Volatility, CL time in range and the token's precision per ERG, as the client adds them. */
function poolRisk(p) {
  const other = p.tokenX === 'ERG' ? p.tokenY : p.tokenX;
  const [v7, v24] = VOL_BPS[other] || [300, 300];
  const sx = p.realX + p.virtualX;
  const sy = p.realY + p.virtualY;
  const perErg = p.tokenX === 'ERG' && sx > 0n ? (sy * 1_000_000_000n) / sx : null;
  return {
    volatility24h: v24 / 10000,
    volatility24hBps: v24,
    volatility7d: v7 / 10000,
    volatility7dBps: v7,
    timeInRangePct: p.kind === 'CL' ? (p.realX > 0n && p.realY > 0n ? 92.4 : 61.8) : null,
    rawUnitsPerX: perErg == null ? null : String(perErg),
    coarsePrecision: perErg != null && perErg < 1000n,
  };
}

function serializePool(p) {
  const xm = TOKEN_META[p.tokenX] ?? { tokenId: p.tokenX, ticker: p.tokenX.slice(0, 6), name: p.tokenX.slice(0, 8), decimals: 0, verified: false };
  const ym = TOKEN_META[p.tokenY] ?? { tokenId: p.tokenY, ticker: p.tokenY.slice(0, 6), name: p.tokenY.slice(0, 8), decimals: 0, verified: false };
  return {
    poolId: p.poolId,
    poolBoxId: p.poolBoxId,
    kind: p.kind,
    isHub: p.isHub,
    realX: String(p.realX),
    realY: String(p.realY),
    virtualX: String(p.virtualX),
    virtualY: String(p.virtualY),
    pendingX: String(p.pendingX),
    pendingY: String(p.pendingY),
    rentBuffer: String(p.rentBuffer),
    tokenX: p.tokenX,
    tokenY: p.tokenY,
    policy: p.policy.map(String),
    creationHeight: p.creationHeight,
    liveSupply: p.kind === 'full-range' ? String(p.liveSupply) : undefined,
    ...poolStats(p),
    ...poolRisk(p),
    tokenXMeta: { tokenId: xm.tokenId, ticker: xm.ticker, name: xm.name, decimals: xm.decimals, verified: xm.verified },
    tokenYMeta: { tokenId: ym.tokenId, ticker: ym.ticker, name: ym.name, decimals: ym.decimals, verified: ym.verified },
  };
}

function serializeProvision(pr) {
  const p = state.pools.find((x) => x.poolId === pr.poolId);
  if (!p) return null;
  const supply = p.liveSupply > 0n ? p.liveSupply : 1n;
  const amountX = (p.realX * pr.shares) / supply;
  const amountY = (p.realY * pr.shares) / supply;
  return {
    provisionBoxId: pr.provisionBoxId,
    poolId: pr.poolId,
    ownerId: pr.ownerId,
    tokenX: p.tokenX,
    tokenY: p.tokenY,
    shares: String(pr.shares),
    totalSupply: String(supply),
    shareBps: Number((pr.shares * 10000n) / supply),
    amountX: String(amountX),
    amountY: String(amountY),
    accruedX: String(pr.accruedX),
    accruedY: String(pr.accruedY),
    checkpointCurrent: pr.accruedX === 0n && pr.accruedY === 0n,
    creationHeight: pr.creationHeight,
    refreshEligible: state.height - pr.creationHeight > 788400,
  };
}

function serializeCLPosition(p) {
  const bounds = clBounds(p);
  return {
    positionId: p.poolId,
    poolBoxId: p.poolBoxId,
    ownerBoxId: p.ownerBoxId,
    tokenX: p.tokenX,
    tokenY: p.tokenY,
    realX: String(p.realX),
    realY: String(p.realY),
    virtualX: String(p.virtualX),
    virtualY: String(p.virtualY),
    pendingX: String(p.pendingX),
    pendingY: String(p.pendingY),
    rentBuffer: String(p.rentBuffer),
    policy: p.policy.map(String),
    creationHeight: p.creationHeight,
    refreshEligible: state.height - p.creationHeight > 525600,
    inRange: bounds ? bounds.inRange : false,
    minPrice: bounds ? bounds.minPrice : 0,
    maxPrice: bounds ? bounds.maxPrice : 0,
    currentPrice: bounds ? bounds.currentPrice : spotPriceYPerX(p),
    name: p.name ?? null,
    description: p.description ?? null,
    ...clRisk(p, bounds),
  };
}

/** The client's CL risk fields. The mock's positions start from a mint 3% richer in X than today. */
function clRisk(p, bounds) {
  if (!p.entry) {
    p.entry = {
      realX: (p.realX * 103n) / 100n,
      realY: (p.realY * 97n) / 100n,
      height: Math.max(1, (p.creationHeight || state.height) + 3),
    };
  }
  const cur = bounds ? bounds.currentPrice : 0;
  const lo = bounds ? bounds.minPrice : 0;
  const hi = bounds ? bounds.maxPrice : 0;
  const distLowerBps = cur > 0 && p.realY > 0n ? Math.max(0, Math.round(((cur - lo) / cur) * 10000)) : 0;
  const distUpperBps = cur > 0 && p.realX > 0n ? Math.max(0, Math.round(((hi - cur) / cur) * 10000)) : 0;
  const edge =
    p.realY <= 0n ? 'out-of-range-lower'
      : p.realX <= 0n ? 'out-of-range-upper'
        : distLowerBps <= 500 ? 'approaching-lower'
          : distUpperBps <= 500 ? 'approaching-upper'
            : 'in-range';
  const sx = Number(p.realX + p.virtualX);
  const sy = Number(p.realY + p.virtualY);
  const xPerY = sy > 0 ? sx / sy : 0;
  const curValX = Number(p.realX + p.pendingX) + Number(p.realY + p.pendingY) * xPerY;
  const holdValX = Number(p.entry.realX) + Number(p.entry.realY) * xPerY;
  const decX = TOKEN_META[p.tokenX]?.decimals ?? 0;
  const decY = TOKEN_META[p.tokenY]?.decimals ?? 0;
  const entrySx = Number(p.entry.realX + p.virtualX);
  const entrySy = Number(p.entry.realY + p.virtualY);
  return {
    rangePositionPct: hi > lo ? Math.max(0, Math.min(100, ((cur - lo) / (hi - lo)) * 100)) : 50,
    distanceToLowerBps: distLowerBps,
    distanceToUpperBps: distUpperBps,
    rangeEdgeStatus: edge,
    entryRealX: String(p.entry.realX),
    entryRealY: String(p.entry.realY),
    entryPrice: entrySx > 0 ? (entrySy / 10 ** decY) / (entrySx / 10 ** decX) : null,
    entryHeight: p.entry.height,
    valueVsHoldX: String(Math.round(curValX - holdValX)),
    valueVsHoldBps: holdValX > 0 ? Math.round(((curValX - holdValX) / holdValX) * 10000) : null,
    timeInRangePct: p.realX > 0n && p.realY > 0n ? 92.4 : 61.8,
  };
}

function serializeAuction(a) {
  const price = auctionPrice(a.openingNanoErg, a.startHeight, a.halvingBlocks, a.maxHalvings, state.height);
  const buyableNow = price !== null;
  const curPrice = price ?? a.openingNanoErg;
  const totalCost = curPrice + a.boxNanoErg;
  const mktErg = tokenErgValue(a.tokenId, a.tokenAmount);
  const mktNano = BigInt(Math.max(1, Math.round(mktErg * 1e9)));
  const discountBps = mktNano > 0n ? Number(((mktNano - curPrice) * 10000n) / mktNano) : 0;
  const elapsed = Math.max(0, state.height - a.startHeight);
  const nextHalvingHeight =
    elapsed >= a.halvingBlocks * a.maxHalvings
      ? a.startHeight + a.halvingBlocks * a.maxHalvings
      : a.startHeight + (Math.floor(elapsed / a.halvingBlocks) + 1) * a.halvingBlocks;
  const floorHeight = a.startHeight + a.halvingBlocks * a.maxHalvings;

  return {
    boxId: a.boxId,
    tokenId: a.tokenId,
    tokenAmount: String(a.tokenAmount),
    boxNanoErg: String(a.boxNanoErg),
    openingNanoErg: String(a.openingNanoErg),
    startHeight: a.startHeight,
    halvingBlocks: a.halvingBlocks,
    maxHalvings: a.maxHalvings,
    currentPriceNanoErg: String(curPrice),
    totalCostNanoErg: String(totalCost),
    marketValueNanoErg: String(mktNano),
    discountBps,
    atFloor: price === 0n,
    buyableNow,
    nextHalvingHeight,
    floorHeight,
  };
}

function pushActivity(poolId, event) {
  if (!state.activityByPool[poolId]) state.activityByPool[poolId] = [];
  state.activityByPool[poolId].unshift(event);
  if (state.activityByPool[poolId].length > 80) state.activityByPool[poolId].length = 80;
}

function applyLegsToPools(legs, via, orderBoxId = null) {
  const txId = nextHex('fill');
  for (const leg of legs) {
    const p = state.pools.find((x) => x.poolId === leg.pool.poolId);
    if (!p) continue;
    const xIn = leg.xIn;
    const res = swapOnPool(p, leg.amountIn, xIn, via !== 'DIRECT' && via !== 'PUBLIC_ORDER');
    if (!res) continue;
    p.realX = res.nextRealX;
    p.realY = res.nextRealY;
    p.pendingX += res.feeX;
    p.pendingY += res.feeY;
    p.poolBoxId = nextHex('pbox');
    const ergVol = BigInt(Math.round(tokenErgValue(xIn ? p.tokenX : p.tokenY, leg.amountIn) * 1e9));
    p.volume24hErg += ergVol;
    p.fees24hErg += (ergVol * (FEE_DENOM - res.feeNum)) / FEE_DENOM;
    p.swaps24h = (p.swaps24h || 0) + 1;

    pushActivity(p.poolId, {
      txId,
      type: 'SWAP',
      via,
      status: 'CONFIRMED',
      height: state.height,
      timestamp: Date.now(),
      tokenIn: xIn ? p.tokenX : p.tokenY,
      tokenOut: xIn ? p.tokenY : p.tokenX,
      amountIn: String(leg.amountIn),
      amountOut: String(res.amountOut),
      amountX: null,
      amountY: null,
      shares: null,
      orderBoxId,
    });
  }
  return txId;
}

/* ---------- Block mining simulation ---------- */

function mineBlock(forceLithos = null) {
  state.height += 1;
  state.lastBlockTs = Date.now();
  const isLithos = forceLithos !== null ? !!forceLithos : state.height % 3 === 0;
  if (state.wallet.consolidationPending) state.wallet.consolidationPending = false;

  // Confirm any MEMPOOL activity entries
  for (const list of Object.values(state.activityByPool)) {
    for (const ev of list) {
      if (ev.status === 'MEMPOOL') {
        ev.status = 'CONFIRMED';
        ev.height = state.height;
        ev.timestamp = state.lastBlockTs;
      }
    }
  }

  for (const ord of state.orders) {
    if (ord.status === 'filled' || ord.status === 'cancelled' || ord.status === 'expired') continue;

    // First block after submission confirms placement (pending -> open)
    if (ord.status === 'pending') {
      ord.status = 'open';
      continue;
    }

    // Check expiry
    if (state.height >= ord.expiryHeight) {
      ord.status = 'expired';
      continue;
    }

    // Public order fills on normal blocks
    if (ord.orderKind === 'order' && ord.mode === 'public' && !isLithos) {
      const routed = routeSinglePair(poolsForPair(ord.tokenIn, ord.tokenOut), ord.tokenIn, BigInt(ord.amountIn), false);
      if (routed && routed.totalOut >= BigInt(ord.minOutput)) {
        const fillTx = applyLegsToPools(routed.legs, 'PUBLIC_ORDER', ord.orderId);
        creditWallet(ord.tokenOut, routed.totalOut);
        creditWallet('ERG', MIN_FEE); // 0.001 ERG margin returned
        ord.status = 'filled';
        ord.filledAmountOut = String(routed.totalOut);
        ord.fillTxId = fillTx;
      }
      continue;
    }

    // Protected single-pair order settles on Lithos blocks
    if (ord.orderKind === 'order' && ord.mode === 'protected' && isLithos) {
      const routed = routeSinglePair(poolsForPair(ord.tokenIn, ord.tokenOut), ord.tokenIn, BigInt(ord.amountIn), true);
      if (routed && routed.totalOut >= BigInt(ord.minOutput)) {
        const fillTx = applyLegsToPools(routed.legs, 'PROTECTED', ord.orderId);
        creditWallet(ord.tokenOut, routed.totalOut);
        creditWallet('ERG', MIN_FEE);
        ord.status = 'filled';
        ord.filledAmountOut = String(routed.totalOut);
        ord.fillTxId = fillTx;
      }
      continue;
    }

    // TWAP stream fills 1 chunk per eligible Lithos block
    if (ord.orderKind === 'stream' && isLithos && state.height >= ord.nextFillHeight) {
      const cIn = BigInt(ord.chunkIn);
      const cMin = BigInt(ord.chunkMinOut);
      const routed = routeSinglePair(poolsForPair(ord.tokenIn, ord.tokenOut), ord.tokenIn, cIn, true);
      if (routed && routed.totalOut >= cMin) {
        const fillTx = applyLegsToPools(routed.legs, 'STREAM', ord.orderId);
        creditWallet(ord.tokenOut, routed.totalOut);
        ord.filledAmountOut = String(BigInt(ord.filledAmountOut || '0') + routed.totalOut);
        ord.chunksLeft -= 1;
        ord.fillTxId = fillTx;
        ord.nextFillHeight = state.height + ord.minInterval;
        if (ord.chunksLeft <= 0) {
          creditWallet('ERG', MIN_FEE); // final stream refund box
          ord.status = 'filled';
        }
      }
      continue;
    }

    // A limit order fills all that is left, or the largest halving of it that meets its rate
    if (ord.orderKind === 'limit' && isLithos && state.height >= ord.nextFillHeight) {
      const left = BigInt(ord.amountLeft);
      const total = BigInt(ord.amountIn);
      for (let fill = left; fill > 0n && (fill === left || fill >= BigInt(ord.minFill)); fill /= 2n) {
        const routed = routeSinglePair(poolsForPair(ord.tokenIn, ord.tokenOut), ord.tokenIn, fill, true);
        if (!routed || routed.totalOut * total < fill * BigInt(ord.minOutput)) continue;
        ord.fillTxId = applyLegsToPools(routed.legs, 'LIMIT', ord.orderId);
        creditWallet(ord.tokenOut, routed.totalOut);
        ord.filledAmountOut = String(BigInt(ord.filledAmountOut || '0') + routed.totalOut);
        ord.amountLeft = String(left - fill);
        ord.nextFillHeight = state.height + (ord.minInterval || 1);
        ord.status = fill === left ? 'filled' : 'filling';
        break;
      }
      continue;
    }

    // Chained order settles all hops in a Lithos block
    if (ord.orderKind === 'chain' && isLithos) {
      const sim = simulateChainPath(ord.path, BigInt(ord.amountIn));
      if (sim && sim.finalOut >= BigInt(ord.minOutput)) {
        let lastTx = null;
        for (const h of sim.hops) {
          lastTx = applyLegsToPools(h.legs, 'CHAIN', ord.orderId);
        }
        creditWallet(ord.tokenOut, sim.finalOut);
        // Refund unused funded tiers + margin
        const refundTiers = Math.max(0, (ord.totalHops || 2) - 1);
        creditWallet('ERG', BigInt(ord.lithosExecFeeErg) * BigInt(refundTiers) + MIN_FEE);
        if (BigInt(ord.lithosExecFeeLit || '0') > 0n && refundTiers > 0) {
          creditWallet(IDS.LIT, BigInt(ord.lithosExecFeeLit) * BigInt(refundTiers));
        }
        ord.currentHop = ord.totalHops;
        ord.status = 'filled';
        ord.filledAmountOut = String(sim.finalOut);
        ord.fillTxId = lastTx;
      }
    }
  }

  return { height: state.height, lithos: isLithos };
}

/* ---------- Deterministic price/liquidity/fee history generator ---------- */

function seededRand(seedStr) {
  const h = crypto.createHash('sha256').update(seedStr).digest();
  let a = h.readUInt32BE(0);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The client's ranges: 720, 5,040, 21,600 and 64,800 blocks, in buckets of 8, 42, 180 and 540
const HISTORY_RANGES = {
  '1D': { points: 90, stepBlocks: 8, vol: 0.0038 },
  '1W': { points: 120, stepBlocks: 42, vol: 0.0072 },
  '1M': { points: 120, stepBlocks: 180, vol: 0.012 },
  '3M': { points: 120, stepBlocks: 540, vol: 0.02 },
};
const RANGE_ALIASES = { '24H': '1D', '7D': '1W', '30D': '1M' };
const BLOCK_SPACING_MS = 120_000;

function poolHistory(pool, rangeId = '1D') {
  const cfg = HISTORY_RANGES[rangeId];
  const curPrice = spotPriceYPerX(pool);
  const liqErgNow = Math.max(1, tokenErgValue(pool.tokenX, pool.realX) + tokenErgValue(pool.tokenY, pool.realY));
  const rnd = seededRand(`${pool.poolId}:${rangeId}`);
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-9, 1 - rnd()))) * Math.cos(2 * Math.PI * rnd());
  const drift = (rnd() - 0.46) * cfg.vol * 0.3;
  const logs = new Array(cfg.points);
  logs[cfg.points - 1] = 0;
  for (let i = cfg.points - 2; i >= 0; i--) {
    logs[i] = logs[i + 1] - (drift + cfg.vol * gauss());
  }
  const now = state.lastBlockTs;
  const lastBucket = Math.floor(state.height / cfg.stepBlocks) * cfg.stepBlocks;
  const history = logs.map((l, i) => {
    const back = cfg.points - 1 - i;
    // Bucket multiples, then the tip
    const height = back === 0 ? state.height : Math.max(1, lastBucket - (back - 1) * cfg.stepBlocks);
    const p = curPrice * Math.exp(l);
    const liqFactor = 0.92 + 0.08 * (i / (cfg.points - 1)) + (rnd() - 0.5) * 0.015;
    const volBucket = Math.max(0.1, (Number(pool.volume24hErg) / 1e9) * (cfg.stepBlocks / 720) * (0.4 + rnd() * 1.4));
    const feeBucket = volBucket * 0.0052;
    const toX = (erg) => String(ergNanoToRaw(pool.tokenX, BigInt(Math.round(erg * 1e9))) ?? 0n);
    return {
      height,
      timestamp: now - (state.height - height) * BLOCK_SPACING_MS,
      price: Number(p.toPrecision(8)),
      reservesX: String(BigInt(Math.round(Number(pool.realX) * liqFactor))),
      reservesY: String(BigInt(Math.round(Number(pool.realY) * liqFactor))),
      liquidityX: toX(liqErgNow * liqFactor),
      volumeX: toX(volBucket),
      feesX: toX(feeBucket),
    };
  });
  const first = history[0]?.price || curPrice;
  const changePct = first > 0 ? curPrice / first - 1 : 0;
  return { poolId: pool.poolId, range: rangeId, partial: false, changePct, history };
}

/* ---------- HTTP helpers ---------- */

function checkAuth(req) {
  const key = req.headers['api_key'];
  if (!key || (REQUIRED_KEY && key !== REQUIRED_KEY)) {
    throw httpErr(403, 'Could not authenticate request with given api key');
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 2_000_000) reject(httpErr(400, 'Request body too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(httpErr(400, 'Request body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function resolveFeeTier(body, isProtected) {
  const tier = body.feeTier || 'erg';
  if (tier !== 'erg' && tier !== 'lit') throw httpErr(400, `Unknown fee tier ${tier}: use erg or lit`);
  if (tier === 'lit' && !isProtected) throw httpErr(400, 'Only a protected order pays a Lithos fee in LIT');
  const lithosExecFeeErg = !isProtected
    ? 0n
    : body.lithosExecFeeErg
      ? parseRaw(body.lithosExecFeeErg, 'lithosExecFeeErg')
      : tier === 'lit'
        ? PARAMS.minLitTierErg
        : PARAMS.minLithosFeeErg;
  const lithosExecFeeLit =
    tier !== 'lit'
      ? 0n
      : body.lithosExecFeeLit
        ? parseRaw(body.lithosExecFeeLit, 'lithosExecFeeLit')
        : litTierQuoteRaw();
  return { tier, lithosExecFeeErg, lithosExecFeeLit };
}

/* ---------- Route dispatcher ---------- */

// SigmaFi's auction subset for the V2 preview. No lending book or oracle simulation.
function sigmaFixtures(h) {
  const item = (tokenId, amount) => ({ tokenId, amount: String(toRaw(amount, tokenId)) });
  const lot = (market, items, opening, floor, age) => ({
    market, items, opening, floor, nanoErg: market === 'ERG' ? '3000000' : '2002000000',
    boxId: detHex('sale-' + market), start: h - age, end: h - age + 720, expiry: h - age + 2880,
    refundFeeNanoErg: '2000000', valid: true,
  });
  const vault = (market, items, repayment, excess) => ({
    market, items, repayment, boxId: detHex('vault-' + market), bondId: detHex('bond-' + market),
    type: excess ? 'selective' : 'dutch', state: excess ? 4 : 1, auctionStart: h - (excess ? 225 : 456),
    openingBps: 11000, floorBps: 7500, currencyHeld: '0', length: 1440, expiry: 2160,
  });
  return {
    lots: [
      lot('ERG', [item(IDS.LIT, 4500), item(IDS.SIGUSD, 7)], '24000000000', '12000000000', 290),
      lot('SigUSD', [item(IDS.RSBTC, 0.0002)], '2800', '1800', 510),
      { ...lot('ERG', [item(IDS.PAI, 1200)], '12500000000', '8000000000', 780), boxId: detHex('my-sale'), mine: true },
    ],
    vaults: [
      vault('ERG', [item(IDS.SIGUSD, 60)], '50000000000', false),
      vault('SigUSD', [item(IDS.RSN, 120), item(IDS.LIT, 640)], '700', true),
    ],
  };
}

async function sigmaAuctionRoute(req, path) {
  const h = state.height;
  const at = { height: h };
  const { lots, vaults } = state.sigma;
  const lerp = (a, b, start, length) => BigInt(a) - (BigInt(a) - BigInt(b)) * BigInt(Math.min(length, Math.max(0, h - start))) / BigInt(length);
  const sale = (l) => ({
    ...l, mine: !!l.mine && !!req.headers.api_key,
    priceNow: String(lerp(l.opening, l.floor, l.start, l.end - l.start)),
    phase: h + 1 >= l.expiry ? 'expired' : h < l.start ? 'before' : h < l.end ? 'falling' : 'floor',
  });
  const liquidation = (v) => {
    const excess = v.state === 4;
    const bps = Number(lerp(v.openingBps, excess ? 0 : v.floorBps, v.auctionStart, v.length));
    const price = String(BigInt(v.repayment) * BigInt(bps) / 10000n);
    const done = excess ? h + 1 >= v.auctionStart + v.length : h >= v.auctionStart + v.expiry;
    return { ...v, quote: excess ? { priceRaw: price, done } : { payRaw: price, bps, done } };
  };
  if (path === '/sigmafi/zc/info') return [200, { at, deployed: true, defaults: {}, oracle: { refreshPending: false } }];
  if (path === '/sigmafi/zc/auctions') return [200, { at, lots: lots.map(sale), vaults: vaults.map(liquidation) }];
  const body = await readJsonBody(req);
  if (path === '/sigmafi/zc/assets') return [200, { at, tokens: Object.fromEntries(body.tokenIds.map(id => [id, zcAssetAnswer(id, h) ?? TOKEN_META[id] ?? {}])) }];
  const match = /^\/sigmafi\/zc\/(lots|vaults|boxes)(?:\/([a-f0-9]{64})\/(buy|cancel))?(\/check)?$/.exec(path);
  if (!match || req.method !== 'POST') throw httpErr(404, 'Unknown mock SigmaFi route');
  const [, kind, id, op, check] = match;
  if (!check || op === 'cancel') checkAuth(req);
  const rows = kind === 'vaults' ? vaults : lots;
  const index = rows.findIndex((a) => a.boxId === id);
  const a = rows[index];
  const quote = { at, fees: [{ name: 'miner', nanoErg: String(MIN_FEE), kind: 'spent' }], warnings: [], refusals: [],
    paysTokens: [], receivesTokens: [], terms: {} };
  let erg = MIN_FEE;
  let post;
  if (!id) {
    if (!(body.end > body.start && body.expiry >= body.end && body.expiry > h + 1)) throw httpErr(400, 'Invalid schedule');
    const amount = BigInt(body.nanoErg || 0);
    const box = (amount > MIN_FEE ? amount : MIN_FEE) + BigInt(body.refundFeeNanoErg);
    post = { ...body, boxId: nextHex('sale'), mine: true, valid: true, nanoErg: String(box) };
    quote.creates = [{ nanoErg: post.nanoErg }];
    quote.paysTokens = body.items;
    erg += box;
    if (body.market === 'SigUSD') quote.warnings.push('The buyer receives the refund fee with the ERG in this lot.');
  } else if (!a) throw httpErr(409, 'This auction is no longer available');
  else if (op === 'cancel') {
    if (!a.mine) throw httpErr(403, 'Only the seller can cancel');
    quote.receivesTokens = a.items;
    erg -= BigInt(a.nanoErg);
  } else {
    const v = kind === 'vaults' ? liquidation(a).quote : null;
    if (v ? v.done : sale(a).phase === 'expired') throw httpErr(409, 'Auction closed');
    const price = v ? v.payRaw ?? v.priceRaw : sale(a).priceNow;
    quote.terms = v ? { pays: price } : { price, items: a.items, nanoErg: a.market === 'ERG' ? '0' : a.nanoErg };
    quote.receivesTokens = a.items;
    if (a.market === 'ERG') erg += BigInt(price);
    else {
      quote.paysTokens = [{ tokenId: IDS.SIGUSD, amount: price }];
      if (!v) erg -= BigInt(a.nanoErg);
    }
  }
  quote.paysNanoErgs = String(erg > 0n ? erg : 0n);
  quote.receivesNanoErgs = String(erg < 0n ? -erg : 0n);
  if (check) return [200, quote];
  const cost = id && a.market === 'SigUSD' ? quote.paysTokens[0]?.amount || '0' : quote.paysNanoErgs;
  if (body.limits?.maxPay != null && BigInt(cost) > BigInt(body.limits.maxPay)) throw httpErr(409, 'Quote changed');
  if (erg > state.wallet.nanoErgs || quote.paysTokens.some(t => walletBalance(t.tokenId) < BigInt(t.amount))) throw httpErr(422, 'Insufficient balance');
  if (erg > 0n) debitWallet('ERG', erg);
  else creditWallet('ERG', -erg);
  quote.paysTokens.forEach(t => debitWallet(t.tokenId, t.amount));
  quote.receivesTokens.forEach(t => creditWallet(t.tokenId, t.amount));
  if (post) lots.unshift(post);
  else rows.splice(index, 1);
  return [200, { txId: nextHex('sigma'), outcome: 'accepted' }];
}


/**
 * The client's deposit round trip (LD2Custody.roundTrip): what added shares pay per side, what redeeming
 * them at once returns, and a share count within the budget that loses under 10 bps (betterDepositShares).
 */
const MATERIAL_LOSS_BPS = 10n;
function roundTripOf(realX, realY, supply, shares) {
  const prop = (r, d, sup) => { const v = r * d; return v > 0n ? (v + sup - 1n) / sup : v / sup; };
  const paidX = prop(realX, shares, supply);
  const paidY = prop(realY, shares, supply);
  const after = supply + shares;
  const returnX = -prop(realX + paidX, -shares, after);
  const returnY = -prop(realY + paidY, -shares, after);
  const bps = (l, pd) => (pd <= 0n || l <= 0n ? 0n : (l * 10000n + pd - 1n) / pd);
  const rt = { shares, paidX, paidY, returnX, returnY, lossX: paidX - returnX, lossY: paidY - returnY };
  rt.lossBpsX = bps(rt.lossX, paidX);
  rt.lossBpsY = bps(rt.lossY, paidY);
  rt.zeroReturn = (paidX > 0n && returnX === 0n) || (paidY > 0n && returnY === 0n);
  rt.material = (rt.lossBpsX > rt.lossBpsY ? rt.lossBpsX : rt.lossBpsY) >= MATERIAL_LOSS_BPS;
  return rt;
}
function betterShares(realX, realY, supply, shares, budgetX, budgetY) {
  const ok = (rt) => !rt.zeroReturn && !rt.material;
  const fits = (rt) => (budgetX == null || rt.paidX <= budgetX) && (budgetY == null || rt.paidY <= budgetY);
  if (ok(roundTripOf(realX, realY, supply, shares))) return null;
  const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
  const sides = [realX, realY].filter((r) => r > 0n);
  const step = sides.map((r) => supply / gcd(supply, r)).reduce((a, b) => (a / gcd(a, b)) * b, 1n);
  const minPaid = (10000n + MATERIAL_LOSS_BPS - 2n) / (MATERIAL_LOSS_BPS - 1n);
  const cands = [];
  if ((shares / step) * step > 0n) cands.push((shares / step) * step);
  cands.push(sides.map((r) => ((minPaid - 1n) * supply) / r + 1n).reduce((a, b) => (a > b ? a : b), shares + 1n));
  const dist = (c) => (c > shares ? c - shares : shares - c);
  const best = cands.map((c) => roundTripOf(realX, realY, supply, c)).filter((rt) => ok(rt) && fits(rt))
    .sort((a, b) => (dist(a.shares) < dist(b.shares) ? -1 : 1))[0];
  return best ? best.shares : null;
}
function roundTripJson(rt) {
  const out = {};
  for (const [k, v] of Object.entries(rt)) out[k] = typeof v === 'bigint' ? String(v) : v;
  return out;
}
function protectionOf(pool, extra, held, body) {
  const rt = roundTripOf(pool.realX, pool.realY, pool.liveSupply, extra);
  const budget = (k) => (body[k] != null && body[k] !== '' ? BigInt(body[k]) : null);
  const n = betterShares(pool.realX, pool.realY, pool.liveSupply, extra, budget('budgetX'), budget('budgetY'));
  const warnings = [];
  for (const [side, paid, back, bps] of [['X', rt.paidX, rt.returnX, rt.lossBpsX], ['Y', rt.paidY, rt.returnY, rt.lossBpsY]]) {
    if (paid > 0n && back === 0n) warnings.push(`Redeemed at once, these shares would return none of the ${paid} raw ${side} they pay in: the client refuses them`);
    else if (bps >= MATERIAL_LOSS_BPS) warnings.push(`Redeemed at once, these shares would return ${paid - back} raw ${side} less than they pay in (${(Number(bps) / 100).toFixed(2)}%)`);
  }
  return {
    roundTrip: roundTripJson(rt),
    materialLossBps: String(MATERIAL_LOSS_BPS),
    warnings,
    ...(n != null ? { suggestedShares: String(held + n), suggestedRoundTrip: roundTripJson(roundTripOf(pool.realX, pool.realY, pool.liveSupply, n)) } : {}),
  };
}

async function handle(req, url) {
  const method = req.method;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const q = url.searchParams;
  if (path.startsWith('/sigmafi/zc/')) return sigmaAuctionRoute(req, path);

  // Test helpers
  if (method === 'POST' && path === '/__mock/mine') {
    const body = await readJsonBody(req);
    const blocks = Math.max(1, Math.min(200, Number(body.blocks || 1)));
    let last = null;
    for (let i = 0; i < blocks; i++) {
      last = mineBlock(body.lithos === undefined ? null : !!body.lithos);
    }
    return [200, { ...last, mined: blocks }];
  }
  if (method === 'POST' && path === '/__mock/move') {
    const body = await readJsonBody(req);
    const by = BigInt(Math.round(10000 * (1 + Number(body.pct) / 100)));
    const moved = poolsForPair(body.tokenIn, body.tokenOut);
    for (const p of moved) {
      const [real, virtual] = p.tokenX === body.tokenOut ? ['realX', 'virtualX'] : ['realY', 'virtualY'];
      p[real] = (p[real] * by) / 10000n;
      p[virtual] = (p[virtual] * by) / 10000n;
    }
    return [200, { moved: moved.length }];
  }
  if (method === 'POST' && path === '/__mock/reset') {
    state = createInitialState();
    return [200, { reset: true, height: state.height }];
  }

  // Common client routes
  if (method === 'GET' && path === '/info') {
    return [200, { network: 'TESTNET', version: '5.7.0-ld2-mock', height: state.height }];
  }

  if (method === 'GET' && path === '/wallet/tokens/verified') {
    return [
      200,
      {
        tokens: Object.values(TOKEN_META)
          .filter((t) => t.tokenId !== 'ERG' && t.verified)
          .map(({ tokenId, name, ticker, decimals }) => ({ tokenId, name, ticker, decimals })),
      },
    ];
  }

  if (method === 'GET' && path === '/wallet/balances') {
    checkAuth(req);
    return [
      200,
      {
        primaryAddress: state.wallet.primaryAddress,
        nanoErgs: String(state.wallet.nanoErgs),
        reservedBoxes: state.wallet.reservedBoxes,
        reservedNanoErgs: String(state.wallet.reservedNanoErgs),
        tokens: Object.entries(state.wallet.tokens)
          .filter(([, amt]) => amt > 0n)
          .map(([tokenId, amt]) => {
            const m = TOKEN_META[tokenId] ?? NFT_META[tokenId] ?? { name: tokenId.slice(0, 8), ticker: tokenId.slice(0, 6), decimals: 0, verified: false };
            return {
              tokenId,
              amount: String(amt),
              name: m.name,
              ticker: m.ticker,
              decimals: m.decimals,
              verified: !!m.verified,
            };
          }),
      },
    ];
  }

  // Wallet page: coinbase rewards, the arb stake and the asset checks, so /wallet runs against this mock
  if (path.startsWith('/wallet/rewards') || path.startsWith('/wallet/arb')) {
    checkAuth(req);
    const w = state.wallet;
    w.rewards ??= { boxes: 3, unlockedBoxes: 2, unlockedNanoErgs: 1_284_000_000n, totalNanoErgs: 1_926_000_000n };
    w.arb ??= { nanoErgs: 2_000_000_000n, boxes: 1, enabled: true, paused: false };
    const r = w.rewards;
    const arb = () => ({
      address: '9hMockLithosArbStakeAddress4m2n8p6q1r3s5t7v9w',
      nanoErgs: String(w.arb.nanoErgs),
      boxes: w.arb.nanoErgs > 0n ? w.arb.boxes : 0,
      stakeNanoErgs: String(w.arb.enabled && !w.arb.paused && w.arb.nanoErgs > 0n ? 1_000_000_000n : 0n),
      targetNanoErgs: '1000000000',
      enabled: w.arb.enabled,
      paused: w.arb.paused,
    });
    if (method === 'GET' && path === '/wallet/rewards') {
      return [200, { boxes: r.boxes, unlockedBoxes: r.unlockedBoxes, unlockedNanoErgs: String(r.unlockedNanoErgs),
        totalNanoErgs: String(r.totalNanoErgs), blocksUntilFirstUnlock: r.boxes > r.unlockedBoxes ? 214 : null }];
    }
    if (method === 'POST' && path === '/wallet/rewards/claim') {
      const claimed = r.unlockedNanoErgs - MIN_FEE;
      creditWallet('ERG', claimed);
      const out = { claimedNanoErgs: String(claimed), claims: [{ txId: nextHex('claim'), nanoErgs: String(claimed), boxes: r.unlockedBoxes, outcome: 'accepted' }] };
      r.totalNanoErgs -= r.unlockedNanoErgs;
      r.boxes -= r.unlockedBoxes;
      r.unlockedNanoErgs = 0n;
      r.unlockedBoxes = 0;
      return [200, out];
    }
    if (method === 'GET' && path === '/wallet/arb') return [200, arb()];
    if (method === 'POST' && path === '/wallet/arb/reclaim') {
      const sent = w.arb.nanoErgs;
      creditWallet('ERG', sent - MIN_FEE);
      w.arb.nanoErgs = 0n;
      w.arb.paused = true;
      return [200, { outcome: 'accepted', txId: nextHex('reclaim'), nanoErgs: String(sent), remainingBoxes: 0 }];
    }
    if (method === 'POST' && path === '/wallet/arb/resume') {
      w.arb.paused = false;
      return [200, arb()];
    }
  }
  if (method === 'POST' && (path === '/wallet/consolidate/check' || path === '/wallet/consolidate')) {
    checkAuth(req);
    const body = await readJsonBody(req);
    const send = path === '/wallet/consolidate';
    const rawTarget = body?.targetUtxos;
    if (rawTarget !== undefined && rawTarget !== null && (!Number.isInteger(rawTarget) || rawTarget < 1)) {
      throw httpErr(400, 'targetUtxos must be a positive integer');
    }
    const targetUtxos = rawTarget ?? 32;
    const w = state.wallet;
    const maxInputs = 75;
    const heldTokens = Object.entries(w.tokens)
      .filter(([, amt]) => amt > 0n)
      .map(([tokenId, amt]) => {
        const m = TOKEN_META[tokenId] ?? NFT_META[tokenId] ?? { name: tokenId.slice(0, 8), ticker: tokenId.slice(0, 6), decimals: 0, verified: false };
        return { tokenId, amount: String(amt), name: m.name, ticker: m.ticker, decimals: m.decimals, verified: !!m.verified };
      });
    const buildCheck = () => {
      if (w.consolidationPending) {
        return {
          outcome: 'awaiting-reconciliation',
          targetUtxos,
          boxesNow: 0,
          eligibleBoxes: 0,
          boxesMerged: 0,
          boxesCreated: 0,
          boxesAfter: 0,
          nanoErgs: '0',
          tokens: [],
          minerFeeNanoErgs: '0',
          reemissionNanoErgs: '0',
          blocksUntilRent: null,
        };
      }
      const boxesNow = Math.max(1, w.utxoCount ?? 46);
      const eligibleBoxes = Math.max(0, boxesNow - (w.reservedBoxes || 0));
      const boxesCreated = Math.max(1, Math.ceil(heldTokens.length / 50));
      const excess = boxesNow - targetUtxos;
      if (excess <= 0 || eligibleBoxes < 2) {
        return {
          outcome: 'no-work',
          targetUtxos,
          boxesNow,
          eligibleBoxes,
          boxesMerged: 0,
          boxesCreated: 0,
          boxesAfter: boxesNow,
          nanoErgs: '0',
          tokens: [],
          minerFeeNanoErgs: '0',
          reemissionNanoErgs: '0',
          blocksUntilRent: eligibleBoxes > 0 ? 184_200 : null,
        };
      }
      const needed = excess + boxesCreated;
      const boxesMerged = Math.min(maxInputs, eligibleBoxes, Math.max(2, needed));
      if (boxesMerged <= boxesCreated) {
        return {
          outcome: 'no-work',
          targetUtxos,
          boxesNow,
          eligibleBoxes,
          boxesMerged: 0,
          boxesCreated: 0,
          boxesAfter: boxesNow,
          nanoErgs: '0',
          tokens: [],
          minerFeeNanoErgs: '0',
          reemissionNanoErgs: '0',
          blocksUntilRent: 184_200,
        };
      }
      const boxesAfter = boxesNow - boxesMerged + boxesCreated;
      const mergedErg = (w.nanoErgs * BigInt(boxesMerged)) / BigInt(Math.max(1, eligibleBoxes));
      return {
        outcome: 'eligible',
        targetUtxos,
        boxesNow,
        eligibleBoxes,
        boxesMerged,
        boxesCreated,
        boxesAfter,
        nanoErgs: String(mergedErg > MIN_FEE ? mergedErg : MIN_FEE * 2n),
        tokens: heldTokens.slice(0, Math.min(heldTokens.length, boxesMerged)),
        minerFeeNanoErgs: String(MIN_FEE),
        reemissionNanoErgs: '0',
        blocksUntilRent: 184_200,
      };
    };
    const check = buildCheck();
    if (!send) return [200, check];
    if (check.outcome === 'awaiting-reconciliation') {
      throw httpErr(503, 'An earlier consolidation is not confirmed yet');
    }
    if (check.outcome !== 'eligible') {
      throw httpErr(422, 'Nothing to merge at this target');
    }
    w.utxoCount = check.boxesAfter;
    w.nanoErgs = w.nanoErgs > MIN_FEE ? w.nanoErgs - MIN_FEE : w.nanoErgs;
    w.consolidationPending = true;
    return [200, { txId: nextHex('consolidate'), outcome: 'accepted', check }];
  }
  if (method === 'POST' && path === '/dex/provisions/nft') {
    const body = await readJsonBody(req);
    return [200, { nfts: (body.tokenIds || []).map((tokenId) =>
      tokenId === NFT.v1 || tokenId === NFT.v1Wrapped ? v1ProvisionAnswer(tokenId) : { tokenId, provisionNft: false }) }];
  }
  if (method === 'POST' && path === '/sigmafi/old/assets') return [200, []];

  // ── GET /dex/v2/status ──────────────────────────────────────────────
  if (method === 'GET' && path === '/dex/v2/status') {
    return [
      200,
      {
        enabled: true,
        executionHeight: state.height,
        singletonBoxId: state.singletonBoxId,
        hubPoolId: state.hubId,
        litTokenId: IDS.LIT,
        v1HubPoolId: null,
        params: Object.fromEntries(
          Object.entries(PARAMS).map(([k, v]) => [k, typeof v === 'bigint' ? String(v) : v]),
        ),
        litPerErgMidpoint: ergLitMidpoint().toFixed(6),
        litTierQuoteLit: String(litTierQuoteRaw()),
        presets: PRESETS,
        lithosBlockShare: LITHOS_SHARE,
        avgLithosWaitBlocks: AVG_LITHOS_WAIT,
        lithosBlockWindow: 720,
        recommendedFallbackBlocks: recommendedFallbackBlocks(),
        smallSwapPublicThresholdErg: '5000000000',
      },
    ];
  }

  // ── GET /dex/v2/pools ───────────────────────────────────────────────
  if (method === 'GET' && path === '/dex/v2/pools') {
    return [
      200,
      {
        executionHeight: state.height,
        truncated: false,
        pools: state.pools.map(serializePool),
      },
    ];
  }

  // ── GET /dex/v2/market ──────────────────────────────────────────────
  if (method === 'GET' && path === '/dex/v2/market') {
    const a = normAsset(q.get('tokenA'));
    const b = normAsset(q.get('tokenB'));
    if (!a || !b) throw httpErr(400, 'tokenA and tokenB are required');
    if (a === b) throw httpErr(400, 'tokenA and tokenB must differ');

    const mkExt = (source, kind, tag, tokX, tokY, amtX, amtY, feeBps) => {
      const mX = TOKEN_META[tokX];
      const mY = TOKEN_META[tokY];
      const ergSide = tokX === 'ERG' ? amtX : tokY === 'ERG' ? amtY : mX?.usd ? (amtX * mX.usd) / ERG_USD : 0;
      return {
        source,
        kind,
        poolId: detHex(`ext-pool:${tag}`),
        boxId: detHex(`ext-box:${tag}:${state.height}`),
        tokX,
        tokY,
        resX: toRaw(amtX, tokX),
        resY: toRaw(amtY, tokY),
        feeBps,
        depthNano: ergSide > 0 ? toRaw(ergSide * 2, 'ERG') : null,
      };
    };
    const EXT_POOLS = [
      mkExt('ergodex', 'ergodex-n2t', 'ed:erg-rsn-100', 'ERG', IDS.RSN, 234_985, (234_985 * ERG_USD) / 0.042, 100),
      mkExt('ergodex', 'ergodex-n2t', 'ed:erg-rsn-30', 'ERG', IDS.RSN, 4_341, (4_341 * ERG_USD) / 0.0425, 30),
      // Deliberate dust outlier at 100x price to exercise depthErg weighting
      mkExt('ergodex', 'ergodex-n2t', 'ed:erg-rsn-dust', 'ERG', IDS.RSN, 0.001, ((0.001 * ERG_USD) / 0.042) * 100, 30),
      mkExt('ergodex', 'ergodex-n2t', 'ed:erg-sigusd', 'ERG', IDS.SIGUSD, 163_030, 163_030 * ERG_USD, 50),
      mkExt('ergodex', 'ergodex-n2t', 'ed:erg-rsbtc', 'ERG', IDS.RSBTC, 46_470, (46_470 * ERG_USD) / 97500, 100),
      mkExt('ergodex', 'ergodex-n2t', 'ed:erg-pai', 'ERG', IDS.PAI, 14_504, (14_504 * ERG_USD) / 0.0094, 30),
      mkExt('ergodex', 'ergodex-n2t', 'ed:erg-spf', 'ERG', IDS.SPF, 7_238, (7_238 * ERG_USD) / 0.00062, 30),
      mkExt('mew', 'mew-t2t', 'mew:rsn-spf', IDS.RSN, IDS.SPF, 12_500, (12_500 * 0.042) / 0.00062, 30),
      mkExt('ergodex', 'ergodex-t2t', 'ed:rsn-spf', IDS.RSN, IDS.SPF, 6_000, (6_000 * 0.042) / 0.000625, 30),
    ];

    const decA = TOKEN_META[a]?.decimals ?? 0;
    const decB = TOKEN_META[b]?.decimals ?? 0;
    const matches = EXT_POOLS.filter((p) => (p.tokX === a && p.tokY === b) || (p.tokX === b && p.tokY === a))
      .map((p) => {
        const aIsX = p.tokX === a;
        const reserveA = aIsX ? p.resX : p.resY;
        const reserveB = aIsX ? p.resY : p.resX;
        const priceNum =
          reserveA > 0n ? (Number(reserveB) / Number(reserveA)) * 10 ** (decA - decB) : null;
        return {
          source: p.source,
          kind: p.kind,
          poolId: p.poolId,
          boxId: p.boxId,
          reserveA: String(reserveA),
          reserveB: String(reserveB),
          feeBps: p.feeBps,
          price: priceNum != null ? String(Number(priceNum.toPrecision(12))) : null,
          depthErg: p.depthNano != null ? String(p.depthNano) : null,
          _depth: p.depthNano ?? -1n,
          _resA: reserveA,
        };
      })
      .sort((x, y) => (y._depth > x._depth ? 1 : y._depth < x._depth ? -1 : y._resA > x._resA ? 1 : -1))
      .slice(0, 16)
      .map(({ _depth, _resA, ...rest }) => rest);

    const metaOf = (id) => {
      const m = TOKEN_META[id];
      return m
        ? { tokenId: id, ticker: m.ticker, name: m.name, decimals: m.decimals, verified: !!m.verified }
        : { tokenId: id, ticker: id.slice(0, 6), name: id.slice(0, 8), decimals: 0, verified: false };
    };
    return [
      200,
      {
        tokenA: a,
        tokenB: b,
        tokenAMeta: metaOf(a),
        tokenBMeta: metaOf(b),
        ergoDexHeight: state.height,
        complete: true,
        pools: matches,
      },
    ];
  }

  // ── GET /dex/v2/pools/:poolId/price/history ─────────────────────────
  let m;
  if (method === 'GET' && (m = path.match(/^\/dex\/v2\/pools\/([0-9a-fA-F]{64})\/price\/history$/))) {
    const p = state.pools.find((x) => x.poolId.toLowerCase() === m[1].toLowerCase());
    if (!p || poolStats(p).stats.status !== 'ready') throw httpErr(404, `No stats collected for V2 pool ${m[1]}`);
    const raw = String(q.get('range') || '1D').toUpperCase();
    const range = RANGE_ALIASES[raw] || raw;
    if (!HISTORY_RANGES[range]) throw httpErr(400, 'range must be one of 1D, 1M, 1W, 3M');
    return [200, poolHistory(p, range)];
  }

  // ── GET /dex/v2/pools/:poolId/activity/recent ───────────────────────
  if (method === 'GET' && (m = path.match(/^\/dex\/v2\/pools\/([0-9a-fA-F]{64})\/activity\/recent$/))) {
    const p = state.pools.find((x) => x.poolId.toLowerCase() === m[1].toLowerCase());
    if (!p) throw httpErr(404, `No authenticated V2 pool ${m[1]}`);
    const limit = Math.min(100, Math.max(1, Number(q.get('limit') || 25)));
    return [
      200,
      {
        poolId: p.poolId,
        executionHeight: state.height,
        activity: (state.activityByPool[p.poolId] || []).slice(0, limit),
      },
    ];
  }

  // ── GET /dex/v2/pools/:poolId ───────────────────────────────────────
  if (method === 'GET' && (m = path.match(/^\/dex\/v2\/pools\/([0-9a-fA-F]{64})$/))) {
    const p = state.pools.find((x) => x.poolId.toLowerCase() === m[1].toLowerCase());
    if (!p) throw httpErr(404, `No authenticated V2 pool ${m[1]}`);
    return [200, serializePool(p)];
  }

  // ── POST /dex/v2/pools/create[/check] ───────────────────────────────
  if (method === 'POST' && (path === '/dex/v2/pools/create/check' || path === '/dex/v2/pools/create')) {
    const send = path === '/dex/v2/pools/create';
    if (send) checkAuth(req);
    const body = await readJsonBody(req);
    const rawX = normAsset(body.tokenX);
    const rawY = normAsset(body.tokenY);
    if (!rawX || !rawY || rawX === rawY) throw httpErr(400, 'tokenX and tokenY must be distinct valid assets');
    const rawAmtX = parseRaw(body.amountX, 'amountX');
    const rawAmtY = parseRaw(body.amountY, 'amountY');
    if (rawAmtX <= 0n || rawAmtY <= 0n) throw httpErr(400, 'amountX and amountY must be positive');

    const [tx, ty, flipped] = canonicalOrder(rawX, rawY);
    const amtX = flipped ? rawAmtY : rawAmtX;
    const amtY = flipped ? rawAmtX : rawAmtY;
    const rentBuffer = body.rentBuffer ? parseRaw(body.rentBuffer, 'rentBuffer') : MIN_RENT;
    if (rentBuffer < MIN_RENT) throw httpErr(400, `rentBuffer must be at least ${MIN_RENT}`);

    let policy;
    if (Array.isArray(body.policy) && body.policy.length === 4) {
      policy = body.policy.map((x) => parseRaw(x, 'policy'));
    } else {
      const prot = BigInt(body.protectedFeeNum ?? 9955);
      const pub = prot - 55n;
      const pubPaid = BigInt(body.publicPaidOutBps ?? 20);
      const protPaid = BigInt(body.protectedPaidOutBps ?? 15);
      policy = [pub, prot, pubPaid, protPaid];
    }
    if (policy[0] < 9500n || policy[0] > 9990n) throw httpErr(400, 'Public fee must be between 0.10% and 5.00%');
    if (policy[1] < policy[0] || policy[1] > 10000n) throw httpErr(400, 'Protected fee must be at most the public fee');
    if (policy[2] > 10000n - policy[0] || policy[3] > 10000n - policy[1]) {
      throw httpErr(400, 'Paid-out fee cannot exceed the total fee');
    }

    const warnings = state.pools
      .filter((p) => p.kind === 'full-range' && p.tokenX === tx && p.tokenY === ty)
      .map((p) => `V2 full-range pool ${p.poolId.slice(0, 10)}… already trades this pair`);
    const perErg = tx === 'ERG' && amtX > 0n ? (amtY * 1_000_000_000n) / amtX : null;
    if (perErg != null && perErg < 1000n) {
      warnings.push('tokenY has fewer than 1000 raw units per ERG at the starting price; small swaps will suffer coarse rounding');
    }

    const creationValue = (tx === 'ERG' ? amtX : 0n) + rentBuffer + 7n * MIN_FEE;
    const networkFee = 5n * MIN_FEE;
    const quoteJson = {
      tokenX: tx,
      tokenY: ty,
      amountX: String(amtX),
      amountY: String(amtY),
      rawUnitsPerX: perErg == null ? null : String(perErg),
      coarsePrecision: perErg != null && perErg < 1000n,
      rentBuffer: String(rentBuffer),
      policy: policy.map(String),
      creationValueNanoErg: String(creationValue),
      networkFeeNanoErg: String(networkFee),
      warnings,
    };

    if (!send) return [200, quoteJson];

    if (body.acknowledgeLocked !== true) {
      throw httpErr(400, "A new pool's vault and locked supply cannot be taken back: set 'acknowledgeLocked' to true");
    }

    debitWallet('ERG', creationValue + MIN_FEE);
    if (tx !== 'ERG') debitWallet(tx, amtX);
    debitWallet(ty, amtY);

    const poolNft = nextHex('newpool');
    const vaultNft = nextHex('newvault');
    const provToken = nextHex('newprovtok');
    const ownerNft = nextHex('newowner');
    const provBoxId = nextHex('newprovbox');

    const createdPool = {
      poolId: poolNft,
      poolBoxId: nextHex('pbox'),
      kind: 'full-range',
      isHub: false,
      tokenX: tx,
      tokenY: ty,
      realX: amtX,
      realY: amtY,
      virtualX: 0n,
      virtualY: 0n,
      pendingX: 0n,
      pendingY: 0n,
      rentBuffer,
      policy,
      liveSupply: GENESIS_SUPPLY,
      creationHeight: state.height,
      volume24hErg: 0n,
      fees24hErg: 0n,
      swaps24h: 0,
      ownedByWallet: false,
      ownerBoxId: null,
    };
    state.pools.push(createdPool);
    state.provisions.push({
      provisionBoxId: provBoxId,
      poolId: poolNft,
      ownerId: ownerNft,
      shares: GENESIS_SUPPLY,
      accruedX: 0n,
      accruedY: 0n,
      creationHeight: state.height,
      ownedByWallet: true,
    });
    state.activityByPool[poolNft] = [
      {
        txId: nextHex('genesis'),
        type: 'DEPOSIT',
        via: 'DIRECT',
        status: 'CONFIRMED',
        height: state.height,
        timestamp: Date.now(),
        tokenIn: null,
        tokenOut: null,
        amountIn: null,
        amountOut: null,
        amountX: String(amtX),
        amountY: String(amtY),
        shares: String(GENESIS_SUPPLY),
        orderBoxId: null,
      },
    ];

    const stepNames = ['request', 'stage-0-pool-nft', 'stage-1-vault-nft', 'stage-2-provision-token', 'stage-3-create'];
    return [
      200,
      {
        ...quoteJson,
        outcome: 'accepted',
        poolNft,
        vaultNft,
        provisionToken: provToken,
        ownerNft,
        provisionBoxId: provBoxId,
        steps: stepNames.map((step) => ({ step, txId: nextHex(step), outcome: 'accepted', reason: null })),
      },
    ];
  }

  // ── POST /dex/v2/swap/check & POST /dex/v2/swap ─────────────────────
  if (method === 'POST' && (path === '/dex/v2/swap/check' || path === '/dex/v2/swap')) {
    const send = path === '/dex/v2/swap';
    if (send) checkAuth(req);
    const body = await readJsonBody(req);
    const tokenIn = normAsset(body.tokenIn);
    const tokenOut = body.tokenOut ? normAsset(body.tokenOut) : tokenIn === 'ERG' ? IDS.LIT : 'ERG';
    if (!tokenIn || !tokenOut || tokenIn === tokenOut) throw httpErr(400, 'tokenIn and tokenOut must differ');
    const amountIn = parseRaw(body.amountIn, 'amountIn');
    if (amountIn <= 0n) throw httpErr(400, 'amountIn must be positive');

    const candidates = poolsForPair(tokenIn, tokenOut, body.poolIds);
    if (!candidates.length) throw httpErr(400, 'No authenticated V2 pools match the requested pair');
    const routed = routeSinglePair(candidates, tokenIn, amountIn, false);
    if (!routed) throw httpErr(422, 'The selected positions have no executable public quote');

    const publicExecFeeErg = body.publicExecFeeErg
      ? parseRaw(body.publicExecFeeErg, 'publicExecFeeErg')
      : PARAMS.publicExecFeeErg;
    const defaultExpiryHeight = state.height + PARAMS.defaultExpiryBlocks;
    const detail = summarizeLegs(routed.legs, tokenIn, tokenOut, amountIn, routed.totalOut, false);

    const quoteJson = {
      amountIn: String(amountIn),
      amountOut: String(routed.totalOut),
      tokenIn,
      tokenOut,
      publicExecFeeErg: String(publicExecFeeErg),
      defaultExpiryHeight,
      ...detail,
    };

    if (!send) return [200, quoteJson];

    const minOutput = parseRaw(body.minOutput, 'minOutput');
    if (routed.totalOut < minOutput) throw httpErr(422, 'The V2 quote is below minOutput');

    const directSwap = body.direct === true || (body.asOrder !== true && Array.isArray(body.expectedPoolBoxIds));
    if (directSwap) {
      if (!Array.isArray(body.expectedPoolBoxIds)) {
        throw httpErr(400, 'Direct swaps require expectedPoolBoxIds');
      }
      const actualIds = routed.legs.map((l) => l.pool.poolBoxId);
      if (
        body.expectedPoolBoxIds.length !== actualIds.length ||
        body.expectedPoolBoxIds.some((id, i) => id !== actualIds[i])
      ) {
        throw httpErr(409, 'The V2 route changed due to contention. Refresh the quote and retry', {
          poolBoxId: actualIds[0],
        });
      }
      debitWallet('ERG', (tokenIn === 'ERG' ? amountIn : 0n) + MIN_FEE);
      if (tokenIn !== 'ERG') debitWallet(tokenIn, amountIn);
      const txId = applyLegsToPools(routed.legs, 'DIRECT', null);
      creditWallet(tokenOut, routed.totalOut);
      return [200, { ...quoteJson, mode: 'direct', outcome: 'accepted', txId, reason: null }];
    }

    // Order-backed public swap
    const expiryHeight = Number(body.expiryHeight || defaultExpiryHeight);
    if (expiryHeight <= state.height) throw httpErr(400, 'Order expiry must be after the execution height');
    debitWallet('ERG', (tokenIn === 'ERG' ? amountIn : 0n) + publicExecFeeErg + 2n * MIN_FEE);
    if (tokenIn !== 'ERG') debitWallet(tokenIn, amountIn);

    const txId = nextHex('puborder');
    const orderBoxId = nextHex('obox');
    state.orders.unshift({
      orderId: orderBoxId,
      rootOrderId: orderBoxId,
      orderKind: 'order',
      mode: 'public',
      status: 'pending',
      tokenIn,
      tokenOut,
      amountIn: String(amountIn),
      minOutput: String(minOutput),
      expectedOut: String(routed.totalOut),
      filledAmountOut: '0',
      placementTxId: txId,
      fillTxId: null,
      creationHeight: state.height,
      expiryHeight,
      fallbackHeight: state.height,
      feeTier: 'erg',
      lithosExecFeeErg: '0',
      lithosExecFeeLit: '0',
      publicExecFeeErg: String(publicExecFeeErg),
      venues: routed.legs.map((l) => l.pool.poolId),
    });

    return [
      200,
      {
        ...quoteJson,
        mode: 'order',
        fallbackHeight: state.height,
        expiryHeight,
        outcome: 'accepted',
        txId,
        reason: null,
        orderBoxId,
      },
    ];
  }

  // ── POST /dex/v2/orders/check ───────────────────────────────────────
  if (method === 'POST' && path === '/dex/v2/orders/check') {
    const body = await readJsonBody(req);
    const tokenIn = normAsset(body.tokenIn);
    const tokenOut = body.tokenOut ? normAsset(body.tokenOut) : tokenIn === 'ERG' ? IDS.LIT : 'ERG';
    if (!tokenIn || !tokenOut || tokenIn === tokenOut) throw httpErr(400, 'tokenIn and tokenOut must differ');
    const amountIn = parseRaw(body.amountIn, 'amountIn');
    if (amountIn <= 0n) throw httpErr(400, 'amountIn must be positive');

    const isProtected = body.protected !== false;
    const { lithosExecFeeErg, lithosExecFeeLit } = resolveFeeTier(body, isProtected);
    const fallbackHeight = Number(body.publicFallbackHeight ?? (isProtected ? 0 : state.height));
    const publicExecFeeErg = fallbackHeight > 0 ? PARAMS.publicExecFeeErg : 0n;

    const candidates = poolsForPair(tokenIn, tokenOut, body.poolIds);
    if (!candidates.length) throw httpErr(422, 'No direct V2 pools match the requested pair');
    const routed = routeSinglePair(candidates, tokenIn, amountIn, isProtected);
    if (!routed) throw httpErr(422, 'No executable quote on this pair');

    const detail = summarizeLegs(routed.legs, tokenIn, tokenOut, amountIn, routed.totalOut, isProtected);
    const slippageBps = BigInt(body.slippageBps ?? 50);
    if (slippageBps < 0n || slippageBps > 10000n) throw httpErr(400, 'slippageBps must be between 0 and 10000');
    const bestOut = isProtected ? (routed.totalOut * (10000n + DEEPER_POOL_BPS)) / 10000n : routed.totalOut;
    const entered = body.minOutput != null ? parseRaw(body.minOutput, 'minOutput') : 0n;
    const fromBest = (bestOut * (10000n - slippageBps)) / 10000n;
    const suggestedMin = [1n, fromBest, entered].reduce((a, b) => (a > b ? a : b));
    const protection = isProtected
      ? {
          alternatives: [],
          bestExecutableOut: String(bestOut),
          slippageBps: Number(slippageBps),
          suggestedMinOutput: String(suggestedMin),
          warnings: [
            ...(routed.totalOut < suggestedMin
              ? [`Through the listed venues this order fills ${routed.totalOut}, under the suggested minimum ${suggestedMin}`]
              : []),
            ...(fallbackHeight > 0 ? ['From its fallback height any executor may fill this order at minOutput'] : []),
          ],
        }
      : {};
    return [
      200,
      {
        executionHeight: state.height,
        tokenIn,
        tokenOut,
        amountIn: String(amountIn),
        amountOut: String(routed.totalOut),
        ...detail,
        ...protection,
        lithosExecFeeErg: String(lithosExecFeeErg),
        lithosExecFeeLit: String(lithosExecFeeLit),
        publicExecFeeErg: String(publicExecFeeErg),
        defaultExpiryHeight: state.height + PARAMS.defaultExpiryBlocks,
        venues: routed.legs.map((l) => l.pool.poolId),
        recommendedFallbackBlocks: recommendedFallbackBlocks(),
        recommendedPublicFallbackHeight: state.height + recommendedFallbackBlocks(),
        avgLithosWaitBlocks: AVG_LITHOS_WAIT,
      },
    ];
  }

  // ── GET /dex/v2/orders ──────────────────────────────────────────────
  if (method === 'GET' && path === '/dex/v2/orders') {
    checkAuth(req);
    const statusFilter = q.get('status') || 'all';
    const limit = Math.min(200, Math.max(1, Number(q.get('limit') || 50)));
    const list = state.orders
      .filter((o) => (statusFilter === 'open' ? o.status === 'pending' || o.status === 'open' || o.status === 'filling' : true))
      .slice(0, limit);
    return [200, { executionHeight: state.height, orders: list }];
  }

  // ── POST /dex/v2/orders ─────────────────────────────────────────────
  if (method === 'POST' && path === '/dex/v2/orders') {
    checkAuth(req);
    const body = await readJsonBody(req);
    const tokenIn = normAsset(body.tokenIn);
    const tokenOut = body.tokenOut ? normAsset(body.tokenOut) : tokenIn === 'ERG' ? IDS.LIT : 'ERG';
    if (!tokenIn || !tokenOut || tokenIn === tokenOut) throw httpErr(400, 'tokenIn and tokenOut must differ');
    const amountIn = parseRaw(body.amountIn, 'amountIn');
    const minOutput = parseRaw(body.minOutput, 'minOutput');
    if (amountIn <= 0n || minOutput <= 0n) throw httpErr(400, 'amountIn and minOutput must be positive');
    const expiryHeight = Number(body.expiryHeight || 0);
    if (expiryHeight <= state.height) throw httpErr(400, 'Order expiry must be after the execution height');

    const isProtected = body.protected === true;
    const fallbackHeight = Number(body.publicFallbackHeight ?? (isProtected ? 0 : state.height));
    const { tier, lithosExecFeeErg, lithosExecFeeLit } = resolveFeeTier(body, isProtected);
    const publicExecFeeErg = body.publicExecFeeErg
      ? parseRaw(body.publicExecFeeErg, 'publicExecFeeErg')
      : fallbackHeight > 0
        ? PARAMS.publicExecFeeErg
        : 0n;

    const pairPools = poolsForPair(tokenIn, tokenOut);
    const venues = Array.isArray(body.venues) && body.venues.length
      ? body.venues
      : body.poolId
        ? [body.poolId]
        : pairPools.filter((p) => p.kind === 'full-range').map((p) => p.poolId);
    if (!venues.length) throw httpErr(400, 'No full-range pool on this pair. Name the order venues');

    const maxExecErg = lithosExecFeeErg > publicExecFeeErg ? lithosExecFeeErg : publicExecFeeErg;
    debitWallet('ERG', (tokenIn === 'ERG' ? amountIn : 0n) + maxExecErg + 2n * MIN_FEE);
    if (tokenIn !== 'ERG') debitWallet(tokenIn, amountIn);
    if (lithosExecFeeLit > 0n) debitWallet(IDS.LIT, lithosExecFeeLit);

    const routed = routeSinglePair(pairPools, tokenIn, amountIn, isProtected);
    const txId = nextHex('ord');
    const orderBoxId = nextHex('obox');
    state.orders.unshift({
      orderId: orderBoxId,
      rootOrderId: orderBoxId,
      orderKind: 'order',
      mode: isProtected ? 'protected' : 'public',
      status: 'pending',
      tokenIn,
      tokenOut,
      amountIn: String(amountIn),
      minOutput: String(minOutput),
      expectedOut: String(routed?.totalOut ?? minOutput),
      filledAmountOut: '0',
      placementTxId: txId,
      fillTxId: null,
      creationHeight: state.height,
      expiryHeight,
      fallbackHeight,
      feeTier: tier,
      lithosExecFeeErg: String(lithosExecFeeErg),
      lithosExecFeeLit: String(lithosExecFeeLit),
      publicExecFeeErg: String(publicExecFeeErg),
      venues,
    });

    return [
      200,
      {
        outcome: 'accepted',
        txId,
        reason: null,
        orderBoxId,
        lithosExecFeeErg: String(lithosExecFeeErg),
        lithosExecFeeLit: String(lithosExecFeeLit),
        venues,
      },
    ];
  }

  // ── POST /dex/v2/streams/check & POST /dex/v2/streams ───────────────
  if (method === 'POST' && (path === '/dex/v2/streams/check' || path === '/dex/v2/streams')) {
    const send = path === '/dex/v2/streams';
    if (send) checkAuth(req);
    const body = await readJsonBody(req);
    const tokenIn = normAsset(body.tokenIn);
    const tokenOut = body.tokenOut ? normAsset(body.tokenOut) : tokenIn === 'ERG' ? IDS.LIT : 'ERG';
    if (!tokenIn || !tokenOut || tokenIn === tokenOut) throw httpErr(400, 'tokenIn and tokenOut must differ');

    const chunks = Number(body.chunks ?? 24);
    const minInterval = Number(body.minInterval ?? 1);
    if (!Number.isInteger(chunks) || chunks < 1 || chunks > 720) throw httpErr(400, 'chunks must be between 1 and 720');
    if (!Number.isInteger(minInterval) || minInterval < 1) throw httpErr(400, 'minInterval must be at least 1');

    const amountIn = parseRaw(body.amountIn, 'amountIn');
    const chunkIn = amountIn / BigInt(chunks);
    if (chunkIn <= 0n) throw httpErr(400, 'amountIn is smaller than one raw unit per chunk');
    const minOutput = parseRaw(body.minOutput, 'minOutput');
    const chunkMinOut = (minOutput + BigInt(chunks) - 1n) / BigInt(chunks) || 1n;
    if (tokenOut === 'ERG' && chunkMinOut < MIN_FEE) {
      throw httpErr(400, `Buying ERG, each chunk minimum output must be at least ${MIN_FEE} nanoERG`);
    }

    const startHeight = Number(body.startHeight ?? state.height);
    if (startHeight < state.height) throw httpErr(400, 'startHeight is in the past');
    const expiryHeight = Number(
      body.expiryHeight ?? startHeight + Math.max(PARAMS.defaultExpiryBlocks, chunks * Math.max(minInterval, 6) * 5),
    );
    if (expiryHeight <= startHeight) throw httpErr(400, 'Stream expiry must be after its start height');

    const { tier, lithosExecFeeErg, lithosExecFeeLit } = resolveFeeTier(body, true);
    const pairPools = poolsForPair(tokenIn, tokenOut);
    const routedChunk = routeSinglePair(pairPools, tokenIn, chunkIn, true);
    if (!routedChunk) throw httpErr(422, 'No direct V2 pool on this pair for a TWAP stream');
    const recoveredOut = routedChunk.totalOut * BigInt(chunks);
    const atOnce = routeSinglePair(pairPools, tokenIn, chunkIn * BigInt(chunks), true)?.totalOut;
    const atOnceOut = atOnce == null ? null : atOnce < recoveredOut ? atOnce : recoveredOut;

    const venues = Array.isArray(body.venues) && body.venues.length
      ? body.venues
      : pairPools.filter((p) => p.kind === 'full-range').map((p) => p.poolId);
    const totalAmountIn = chunkIn * BigInt(chunks);
    const payoutPerChunkErg = tokenOut === 'ERG' ? 0n : MIN_FEE;
    const streamValue =
      (tokenIn === 'ERG' ? totalAmountIn : 0n) +
      (lithosExecFeeErg + payoutPerChunkErg) * BigInt(chunks) +
      MIN_FEE;

    const detail = summarizeLegs(routedChunk.legs, tokenIn, tokenOut, chunkIn, routedChunk.totalOut, true);
    const summary = {
      executionHeight: state.height,
      chunks,
      chunkIn: String(chunkIn),
      chunkMinOut: String(chunkMinOut),
      amountIn: String(totalAmountIn),
      minInterval,
      startHeight,
      expiryHeight,
      maxDropBps: Number(body.maxDropBps ?? PARAMS.defaultMaxDropBps),
      lithosExecFeeErg: String(lithosExecFeeErg),
      lithosExecFeeLit: String(lithosExecFeeLit),
      streamValue: String(streamValue),
      venues,
      estimatedChunkOut: String(routedChunk.totalOut),
      estimatedTotalOut: String(recoveredOut),
      estimatedOutAtOnce: atOnceOut == null ? null : String(atOnceOut),
      priceImpactBps: detail.priceImpactBps,
      effectiveFeeBps: detail.effectiveFeeBps,
      legs: detail.legs,
    };

    if (!send) return [200, summary];

    debitWallet('ERG', streamValue + MIN_FEE);
    if (tokenIn !== 'ERG') debitWallet(tokenIn, totalAmountIn);
    if (lithosExecFeeLit > 0n) debitWallet(IDS.LIT, lithosExecFeeLit * BigInt(chunks));

    const txId = nextHex('stream');
    const streamBoxId = nextHex('sbox');
    state.orders.unshift({
      orderId: streamBoxId,
      rootOrderId: streamBoxId,
      orderKind: 'stream',
      mode: 'protected',
      status: 'pending',
      tokenIn,
      tokenOut,
      amountIn: String(totalAmountIn),
      minOutput: String(chunkMinOut * BigInt(chunks)),
      expectedOut: String(atOnceOut ?? recoveredOut),
      filledAmountOut: '0',
      placementTxId: txId,
      fillTxId: null,
      creationHeight: state.height,
      expiryHeight,
      fallbackHeight: 0,
      feeTier: tier,
      lithosExecFeeErg: String(lithosExecFeeErg),
      lithosExecFeeLit: String(lithosExecFeeLit),
      publicExecFeeErg: '0',
      venues,
      chunksTotal: chunks,
      chunksLeft: chunks,
      chunkIn: String(chunkIn),
      chunkMinOut: String(chunkMinOut),
      minInterval,
      nextFillHeight: startHeight,
    });

    return [200, { ...summary, outcome: 'accepted', txId, reason: null, streamBoxId }];
  }

  // ── POST /dex/v2/limits/check & POST /dex/v2/limits ─────────────────
  if (method === 'POST' && (path === '/dex/v2/limits/check' || path === '/dex/v2/limits')) {
    const send = path === '/dex/v2/limits';
    if (send) checkAuth(req);
    const body = await readJsonBody(req);
    const tokenIn = normAsset(body.tokenIn);
    const tokenOut = body.tokenOut ? normAsset(body.tokenOut) : tokenIn === 'ERG' ? IDS.LIT : 'ERG';
    if (!tokenIn || !tokenOut || tokenIn === tokenOut) throw httpErr(400, 'tokenIn and tokenOut must differ');

    const amountIn = parseRaw(body.amountIn, 'amountIn');
    const minOutput = parseRaw(body.minOutput, 'minOutput');
    const minFill = body.minFill ? parseRaw(body.minFill, 'minFill') : (amountIn + 9n) / 10n;
    if (minFill <= 0n || minFill > amountIn) throw httpErr(400, 'minFill must be between 1 and amountIn');
    const minInterval = Number(body.minInterval ?? 1);
    const startHeight = Number(body.startHeight ?? state.height);
    const expiryHeight = Number(body.expiryHeight ?? startHeight + 21600);
    if (expiryHeight <= startHeight) throw httpErr(400, 'Limit order expiry must be after its start height');

    const { tier, lithosExecFeeErg, lithosExecFeeLit } = resolveFeeTier(body, true);
    const pairPools = poolsForPair(tokenIn, tokenOut);
    const routed = routeSinglePair(pairPools, tokenIn, amountIn, true);
    const venues = Array.isArray(body.venues) && body.venues.length
      ? body.venues
      : pairPools.filter((p) => p.kind === 'full-range').map((p) => p.poolId);
    const maxFills = amountIn / minFill;
    const limitValue =
      (tokenIn === 'ERG' ? amountIn : 0n) + (lithosExecFeeErg + (tokenOut === 'ERG' ? 0n : MIN_FEE)) * maxFills + MIN_FEE;
    const detail = routed ? summarizeLegs(routed.legs, tokenIn, tokenOut, amountIn, routed.totalOut, true) : null;
    const summary = {
      executionHeight: state.height,
      amountIn: String(amountIn),
      minOutput: String(minOutput),
      minFill: String(minFill),
      maxFills: Number(maxFills),
      minInterval,
      startHeight,
      expiryHeight,
      maxDropBps: Number(body.maxDropBps ?? PARAMS.defaultMaxDropBps),
      lithosExecFeeErg: String(lithosExecFeeErg),
      lithosExecFeeLit: String(lithosExecFeeLit),
      limitValue: String(limitValue),
      venues,
      estimatedOut: routed ? String(routed.totalOut) : null,
      fillsNow: routed ? routed.totalOut >= minOutput : null,
      priceImpactBps: detail?.priceImpactBps ?? null,
      effectiveFeeBps: detail?.effectiveFeeBps ?? null,
      legs: detail?.legs ?? [],
    };
    if (!send) return [200, summary];

    debitWallet('ERG', limitValue + MIN_FEE);
    if (tokenIn !== 'ERG') debitWallet(tokenIn, amountIn);
    if (lithosExecFeeLit > 0n) debitWallet(IDS.LIT, lithosExecFeeLit * maxFills);

    const txId = nextHex('limit');
    const limitBoxId = nextHex('lbox');
    state.orders.unshift({
      orderId: limitBoxId,
      rootOrderId: limitBoxId,
      orderKind: 'limit',
      mode: 'protected',
      status: 'pending',
      tokenIn,
      tokenOut,
      amountIn: String(amountIn),
      minOutput: String(minOutput),
      expectedOut: String(routed?.totalOut ?? 0n),
      filledAmountOut: '0',
      placementTxId: txId,
      fillTxId: null,
      creationHeight: state.height,
      expiryHeight,
      fallbackHeight: 0,
      feeTier: tier,
      lithosExecFeeErg: String(lithosExecFeeErg),
      lithosExecFeeLit: String(lithosExecFeeLit),
      publicExecFeeErg: '0',
      venues,
      amountLeft: String(amountIn),
      minFill: String(minFill),
      minInterval,
      nextFillHeight: startHeight,
    });
    return [200, { ...summary, outcome: 'accepted', txId, reason: null, limitBoxId }];
  }

  // ── POST /dex/v2/chains/check & POST /dex/v2/chains ─────────────────
  if (method === 'POST' && (path === '/dex/v2/chains/check' || path === '/dex/v2/chains')) {
    const send = path === '/dex/v2/chains';
    if (send) checkAuth(req);
    const body = await readJsonBody(req);
    const tokenIn = normAsset(body.tokenIn);
    const tokenOut = body.tokenOut ? normAsset(body.tokenOut) : tokenIn === 'ERG' ? IDS.LIT : 'ERG';
    if (!tokenIn || !tokenOut || tokenIn === tokenOut) throw httpErr(400, 'tokenIn and tokenOut must differ');
    const amountIn = parseRaw(body.amountIn, 'amountIn');
    const minOutput = parseRaw(body.minOutput ?? '1', 'minOutput');
    if (amountIn <= 0n || minOutput <= 0n) throw httpErr(400, 'amountIn and minOutput must be positive');

    const maxDropBps = Number(body.maxDropBps ?? PARAMS.defaultMaxDropBps);
    const expiryHeight = Number(body.expiryHeight ?? state.height + PARAMS.defaultExpiryBlocks);
    if (expiryHeight <= state.height) throw httpErr(400, 'Chain expiry must be after the execution height');

    const explicitPath = Array.isArray(body.path) ? body.path.map(normAsset) : null;
    const splitDirect = body.splitDirect !== false && !explicitPath;
    const { tier, lithosExecFeeErg, lithosExecFeeLit } = resolveFeeTier(body, true);

    const planned = planChainSwap(
      tokenIn,
      tokenOut,
      amountIn,
      minOutput,
      splitDirect,
      explicitPath,
      tier,
      lithosExecFeeErg,
      lithosExecFeeLit,
    );
    if (!planned) throw httpErr(422, 'No executable route found between tokenIn and tokenOut');

    const summary = {
      executionHeight: state.height,
      mode: planned.mode,
      tokenIn,
      tokenOut,
      amountIn: String(amountIn),
      minOutput: String(minOutput),
      totalExpectedOut: String(planned.totalExpectedOut),
      directOnlyOut: String(planned.directOnlyOut),
      chainOnlyOut: String(planned.chainOnlyOut),
      maxDropBps,
      expiryHeight,
      lithosExecFeeErg: String(lithosExecFeeErg),
      lithosExecFeeLit: String(lithosExecFeeLit),
      tierValueOut: String(
        ergNanoToRaw(
          tokenOut,
          lithosExecFeeErg + BigInt(Math.round(tokenErgValue(IDS.LIT, lithosExecFeeLit) * 1e9)),
        ) ?? 0n,
      ),
      direct: planned.directObj,
      chain: planned.chainObj,
      ...chainCompare(tokenIn, tokenOut, amountIn, planned, lithosExecFeeErg, lithosExecFeeLit),
    };

    if (!send) return [200, summary];

    if (planned.mode === 'direct-only') {
      throw httpErr(422, 'The direct pair beats all multi-hop routes; place a direct order via /dex/v2/orders');
    }
    if (planned.totalExpectedOut < minOutput) {
      throw httpErr(422, 'The planned route quote is below minOutput');
    }

    const cObj = planned.chainObj;
    const cReqErg = BigInt(cObj.requiredErg);
    const dObj = planned.directObj;
    const dReqErg = dObj ? BigInt(dObj.orderValue) : 0n;
    const txCount = dObj ? 2n : 1n;

    debitWallet('ERG', cReqErg + dReqErg + txCount * MIN_FEE);
    if (tokenIn !== 'ERG') debitWallet(tokenIn, amountIn);
    if (lithosExecFeeLit > 0n) {
      const litTiers = BigInt(cObj.fundedFeeTiers) + (dObj ? 1n : 0n);
      debitWallet(IDS.LIT, lithosExecFeeLit * litTiers);
    }

    const chainTxId = nextHex('chain');
    const chainBoxId = nextHex('cbox');
    let directOrderResult = null;
    let companionOrderId = null;

    if (dObj) {
      const dTxId = nextHex('splitdir');
      companionOrderId = nextHex('dbox');
      directOrderResult = { txId: dTxId, outcome: 'accepted', reason: null, orderBoxId: companionOrderId };
      state.orders.unshift({
        orderId: companionOrderId,
        rootOrderId: companionOrderId,
        orderKind: 'order',
        mode: 'protected',
        status: 'pending',
        tokenIn,
        tokenOut,
        amountIn: dObj.amountIn,
        minOutput: dObj.minOutput,
        expectedOut: dObj.expectedOut,
        filledAmountOut: '0',
        placementTxId: dTxId,
        fillTxId: null,
        creationHeight: state.height,
        expiryHeight,
        fallbackHeight: 0,
        feeTier: tier,
        lithosExecFeeErg: String(lithosExecFeeErg),
        lithosExecFeeLit: String(lithosExecFeeLit),
        publicExecFeeErg: '0',
        venues: dObj.venues,
      });
    }

    state.orders.unshift({
      orderId: chainBoxId,
      rootOrderId: chainBoxId,
      orderKind: 'chain',
      mode: 'protected',
      status: 'pending',
      tokenIn,
      tokenOut,
      amountIn: cObj.amountIn,
      minOutput: cObj.minOutput,
      expectedOut: cObj.expectedFinalNet,
      filledAmountOut: '0',
      placementTxId: chainTxId,
      fillTxId: null,
      creationHeight: state.height,
      expiryHeight,
      fallbackHeight: 0,
      feeTier: tier,
      lithosExecFeeErg: String(lithosExecFeeErg),
      lithosExecFeeLit: String(lithosExecFeeLit),
      publicExecFeeErg: '0',
      venues: cObj.venues,
      currentHop: 0,
      totalHops: cObj.hops.length,
      path: cObj.path.map((x) => x.asset),
      companionOrderId,
      exitFeeApplies: false,
    });

    return [
      200,
      {
        ...summary,
        outcome: 'accepted',
        txId: chainTxId,
        reason: null,
        chainBoxId,
        directOrder: directOrderResult,
      },
    ];
  }

  // ── POST /dex/v2/orders/:orderId/:operation ─────────────────────────
  if (method === 'POST' && (m = path.match(/^\/dex\/v2\/orders\/([0-9a-fA-F]{64})\/(cancel|expire|fallback)$/))) {
    checkAuth(req);
    const [, orderId, op] = m;
    const ord = state.orders.find((o) => o.orderId.toLowerCase() === orderId.toLowerCase());
    if (!ord) throw httpErr(404, `No live V2 order ${orderId}`);
    if (ord.status === 'filled' || ord.status === 'cancelled') {
      throw httpErr(404, `Order ${orderId} is already ${ord.status}`);
    }

    if (op === 'fallback') {
      if (ord.orderKind !== 'order') throw httpErr(400, `A ${ord.orderKind} has no public fallback`);
      if (!ord.fallbackHeight || state.height < ord.fallbackHeight) {
        throw httpErr(400, 'Order has not reached its public fallback height');
      }
      const routed = routeSinglePair(poolsForPair(ord.tokenIn, ord.tokenOut), ord.tokenIn, BigInt(ord.amountIn), false);
      if (!routed || routed.totalOut < BigInt(ord.minOutput)) {
        throw httpErr(422, 'No authenticated V2 route clears the order minOut');
      }
      const txId = applyLegsToPools(routed.legs, 'PUBLIC_ORDER', ord.orderId);
      creditWallet(ord.tokenOut, routed.totalOut);
      if (BigInt(ord.lithosExecFeeLit || '0') > 0n) creditWallet(IDS.LIT, BigInt(ord.lithosExecFeeLit));
      creditWallet('ERG', MIN_FEE);
      ord.status = 'filled';
      ord.filledAmountOut = String(routed.totalOut);
      ord.fillTxId = txId;
      return [
        200,
        {
          outcome: 'accepted',
          txId,
          reason: null,
          poolBoxId: routed.legs[0].pool.poolBoxId,
          payoutBoxId: nextHex('payout'),
        },
      ];
    }

    if (op === 'expire' && state.height < ord.expiryHeight) {
      throw httpErr(400, 'Order has not reached its expiry height yet');
    }

    // Refund remaining principal & fees
    if (ord.orderKind === 'stream') {
      const remIn = BigInt(ord.chunkIn) * BigInt(ord.chunksLeft);
      creditWallet(ord.tokenIn, remIn);
      creditWallet('ERG', BigInt(ord.lithosExecFeeErg) * BigInt(ord.chunksLeft) + MIN_FEE);
      if (BigInt(ord.lithosExecFeeLit || '0') > 0n) {
        creditWallet(IDS.LIT, BigInt(ord.lithosExecFeeLit) * BigInt(ord.chunksLeft));
      }
    } else if (ord.orderKind === 'limit') {
      const fillsLeft = BigInt(ord.amountLeft) / BigInt(ord.minFill);
      creditWallet(ord.tokenIn, BigInt(ord.amountLeft));
      creditWallet('ERG', BigInt(ord.lithosExecFeeErg) * fillsLeft + MIN_FEE);
      if (BigInt(ord.lithosExecFeeLit || '0') > 0n) creditWallet(IDS.LIT, BigInt(ord.lithosExecFeeLit) * fillsLeft);
    } else if (ord.orderKind === 'chain') {
      const exitFee = ord.exitFeeApplies ? PARAMS.chainExitFeeErg : 0n;
      creditWallet(ord.tokenIn, BigInt(ord.amountIn));
      const refundErg = BigInt(ord.lithosExecFeeErg) * BigInt(ord.totalHops || 2) + MIN_FEE - exitFee;
      if (refundErg > 0n) creditWallet('ERG', refundErg);
      if (BigInt(ord.lithosExecFeeLit || '0') > 0n) {
        creditWallet(IDS.LIT, BigInt(ord.lithosExecFeeLit) * BigInt(ord.totalHops || 2));
      }
    } else {
      creditWallet(ord.tokenIn, BigInt(ord.amountIn));
      const maxExec = BigInt(ord.lithosExecFeeErg) > BigInt(ord.publicExecFeeErg)
        ? BigInt(ord.lithosExecFeeErg)
        : BigInt(ord.publicExecFeeErg);
      creditWallet('ERG', maxExec + MIN_FEE);
      if (BigInt(ord.lithosExecFeeLit || '0') > 0n) creditWallet(IDS.LIT, BigInt(ord.lithosExecFeeLit));
    }

    ord.status = op === 'expire' ? 'expired' : 'cancelled';
    const txId = nextHex(op);
    return [200, { outcome: 'accepted', txId, reason: null, payoutBoxId: nextHex('payout') }];
  }

  // ── GET /dex/v2/hub/provisions & GET /dex/v2/hub/provisions/:boxId ──
  if (method === 'GET' && path === '/dex/v2/hub/provisions') {
    checkAuth(req);
    const poolFilter = q.get('poolId')?.toLowerCase();
    const list = state.provisions
      .filter((pr) => pr.ownedByWallet && (!poolFilter || pr.poolId.toLowerCase() === poolFilter))
      .map(serializeProvision)
      .filter(Boolean);
    return [200, { executionHeight: state.height, provisions: list }];
  }

  if (method === 'GET' && (m = path.match(/^\/dex\/v2\/hub\/provisions\/([0-9a-fA-F]{64})$/))) {
    const pr = state.provisions.find((x) => x.provisionBoxId.toLowerCase() === m[1].toLowerCase());
    if (!pr) throw httpErr(404, `No live V2 provision ${m[1]}`);
    return [200, serializeProvision(pr)];
  }

  // ── POST /dex/v2/hub/:op/check & POST /dex/v2/hub/:op ───────────────
  if (
    method === 'POST' &&
    (m = path.match(/^\/dex\/v2\/hub\/(deposit|resize|claim|redeem|flush|refresh|refresh-vault|refresh-provision)(\/check)?$/))
  ) {
    const [, op, checkSuffix] = m;
    const isCheck = !!checkSuffix;
    if (!isCheck) checkAuth(req);
    const body = await readJsonBody(req);
    const targetPoolId = body.poolId || state.hubId;
    const pool = state.pools.find((p) => p.poolId.toLowerCase() === targetPoolId.toLowerCase() && p.kind === 'full-range');
    if (!pool) throw httpErr(404, `No V2 full-range pool ${targetPoolId}`);

    if (!isCheck && body.expectedPoolBoxId && body.expectedPoolBoxId !== pool.poolBoxId && ['deposit', 'resize', 'redeem', 'flush', 'refresh'].includes(op)) {
      throw httpErr(409, 'The V2 pool changed. Refresh its state and retry', { poolBoxId: pool.poolBoxId });
    }

    if (op === 'deposit') {
      let shares = body.shares ? parseRaw(body.shares, 'shares') : 0n;
      if (shares <= 0n && body.amountX) {
        const ax = parseRaw(body.amountX, 'amountX');
        shares = pool.realX > 0n ? (ax * pool.liveSupply) / pool.realX : 0n;
      }
      if (shares <= 0n) throw httpErr(400, 'shares must be positive');
      const amountX = (pool.realX * shares + pool.liveSupply - 1n) / pool.liveSupply;
      const amountY = (pool.realY * shares + pool.liveSupply - 1n) / pool.liveSupply;
      const guard = protectionOf(pool, shares, 0n, body);
      if (isCheck) {
        return [
          200,
          {
            poolId: pool.poolId,
            poolBoxId: pool.poolBoxId,
            shares: String(shares),
            amountX: String(amountX),
            amountY: String(amountY),
            accruedX: '0',
            accruedY: '0',
            minerFeeNanoErg: String(MIN_FEE),
            ...guard,
          },
        ];
      }
      if (guard.roundTrip.zeroReturn) throw httpErr(422, 'Redeemed at once, these shares would return none of an asset they pay in: add more shares');
      debitWallet('ERG', (pool.tokenX === 'ERG' ? amountX : 0n) + 2n * MIN_FEE);
      if (pool.tokenX !== 'ERG') debitWallet(pool.tokenX, amountX);
      debitWallet(pool.tokenY, amountY);
      pool.realX += amountX;
      pool.realY += amountY;
      pool.liveSupply += shares;
      pool.poolBoxId = nextHex('pbox');

      const provBoxId = nextHex('prov');
      const ownerId = nextHex('ownnft');
      state.provisions.push({
        provisionBoxId: provBoxId,
        poolId: pool.poolId,
        ownerId,
        shares,
        accruedX: 0n,
        accruedY: 0n,
        creationHeight: state.height,
        ownedByWallet: true,
      });
      const txId = nextHex('dep');
      pushActivity(pool.poolId, {
        txId,
        type: 'DEPOSIT',
        via: 'DIRECT',
        status: 'CONFIRMED',
        height: state.height,
        timestamp: Date.now(),
        amountX: String(amountX),
        amountY: String(amountY),
        shares: String(shares),
      });
      return [
        200,
        { outcome: 'accepted', txId, reason: null, poolBoxId: pool.poolBoxId, provisionBoxId: provBoxId, ownerBoxId: ownerId },
      ];
    }

    if (op === 'claim' || op === 'redeem' || op === 'resize' || op === 'refresh-provision') {
      const pr = state.provisions.find((x) => x.provisionBoxId.toLowerCase() === String(body.provisionBoxId || '').toLowerCase());
      if (!pr) throw httpErr(404, `No live V2 provision ${body.provisionBoxId}`);
      const prPool = state.pools.find((p) => p.poolId === pr.poolId) || pool;

      if (op === 'claim') {
        if (isCheck) {
          return [
            200,
            {
              poolId: prPool.poolId,
              poolBoxId: prPool.poolBoxId,
              shares: String(pr.shares),
              amountX: '0',
              amountY: '0',
              accruedX: String(pr.accruedX),
              accruedY: String(pr.accruedY),
              minerFeeNanoErg: String(MIN_FEE),
              warnings: pr.accruedX === 0n && pr.accruedY === 0n ? ['No accrued fees to claim right now'] : [],
            },
          ];
        }
        debitWallet('ERG', MIN_FEE);
        creditWallet(prPool.tokenX, pr.accruedX);
        creditWallet(prPool.tokenY, pr.accruedY);
        pr.accruedX = 0n;
        pr.accruedY = 0n;
        pr.provisionBoxId = nextHex('prov');
        const txId = nextHex('claim');
        return [
          200,
          { outcome: 'accepted', txId, reason: null, ownerBoxId: pr.ownerId, vaultBoxId: nextHex('vault'), provisionBoxId: pr.provisionBoxId },
        ];
      }

      if (op === 'redeem') {
        const amountX = (prPool.realX * pr.shares) / prPool.liveSupply;
        const amountY = (prPool.realY * pr.shares) / prPool.liveSupply;
        const warnings =
          pr.accruedX > 0n || pr.accruedY > 0n
            ? ['Unclaimed fees exist on this provision — claim first so they are not forfeited on redeem']
            : [];
        if (isCheck) {
          return [
            200,
            {
              poolId: prPool.poolId,
              poolBoxId: prPool.poolBoxId,
              shares: String(pr.shares),
              amountX: String(amountX),
              amountY: String(amountY),
              accruedX: String(pr.accruedX),
              accruedY: String(pr.accruedY),
              minerFeeNanoErg: String(MIN_FEE),
              warnings,
            },
          ];
        }
        if (prPool.liveSupply - pr.shares < 1_000_000n) {
          throw httpErr(422, 'Redeeming would drop live share supply below minimum locked supply');
        }
        debitWallet('ERG', MIN_FEE);
        prPool.realX -= amountX;
        prPool.realY -= amountY;
        prPool.liveSupply -= pr.shares;
        prPool.poolBoxId = nextHex('pbox');
        creditWallet(prPool.tokenX, amountX);
        creditWallet(prPool.tokenY, amountY);
        state.provisions = state.provisions.filter((x) => x !== pr);
        const txId = nextHex('redeem');
        pushActivity(prPool.poolId, {
          txId,
          type: 'REDEEM',
          via: 'DIRECT',
          status: 'CONFIRMED',
          height: state.height,
          timestamp: Date.now(),
          amountX: String(amountX),
          amountY: String(amountY),
          shares: String(-pr.shares),
        });
        return [
          200,
          { outcome: 'accepted', txId, reason: null, poolBoxId: prPool.poolBoxId, payoutBoxId: nextHex('payout'), ownerBoxId: pr.ownerId },
        ];
      }

      if (op === 'resize') {
        const newShares = parseRaw(body.shares, 'shares');
        if (newShares <= 0n) throw httpErr(400, 'shares must be positive');
        if (newShares === pr.shares) throw httpErr(400, 'New shares must differ from current shares');
        const delta = newShares - pr.shares;
        const absDelta = delta < 0n ? -delta : delta;
        if (delta < 0n && prPool.liveSupply - absDelta < 1_000_000n) {
          throw httpErr(422, 'Resizing down would drop live share supply below minimum locked supply');
        }
        const amountX = (prPool.realX * absDelta) / prPool.liveSupply;
        const amountY = (prPool.realY * absDelta) / prPool.liveSupply;
        const guard = delta > 0n ? protectionOf(prPool, delta, pr.shares, body) : { warnings: [] };
        if (!isCheck && guard.roundTrip?.zeroReturn) throw httpErr(422, 'Redeemed at once, these shares would return none of an asset they pay in: add more shares');
        if (isCheck) {
          return [
            200,
            {
              ...guard,
              poolId: prPool.poolId,
              poolBoxId: prPool.poolBoxId,
              shares: String(newShares),
              deltaShares: String(delta),
              amountX: String(amountX),
              amountY: String(amountY),
              accruedX: String(pr.accruedX),
              accruedY: String(pr.accruedY),
              minerFeeNanoErg: String(MIN_FEE),
              warnings: guard.warnings,
            },
          ];
        }
        debitWallet('ERG', MIN_FEE);
        if (delta > 0n) {
          debitWallet(prPool.tokenX, amountX);
          debitWallet(prPool.tokenY, amountY);
          prPool.realX += amountX;
          prPool.realY += amountY;
          prPool.liveSupply += delta;
        } else if (delta < 0n) {
          prPool.realX -= amountX;
          prPool.realY -= amountY;
          prPool.liveSupply -= absDelta;
          creditWallet(prPool.tokenX, amountX);
          creditWallet(prPool.tokenY, amountY);
        }
        creditWallet(prPool.tokenX, pr.accruedX);
        creditWallet(prPool.tokenY, pr.accruedY);
        pr.accruedX = 0n;
        pr.accruedY = 0n;
        pr.shares = newShares;
        pr.provisionBoxId = nextHex('prov');
        prPool.poolBoxId = nextHex('pbox');
        const txId = nextHex('resize');
        pushActivity(prPool.poolId, {
          txId,
          type: 'RESIZE',
          via: 'DIRECT',
          status: 'CONFIRMED',
          height: state.height,
          timestamp: Date.now(),
          amountX: String(amountX),
          amountY: String(amountY),
          shares: String(delta),
        });
        return [
          200,
          { outcome: 'accepted', txId, reason: null, poolBoxId: prPool.poolBoxId, ownerBoxId: pr.ownerId, provisionBoxId: pr.provisionBoxId, vaultBoxId: nextHex('vault') },
        ];
      }

      // refresh-provision
      pr.creationHeight = state.height;
      pr.provisionBoxId = nextHex('prov');
      return [200, { outcome: 'accepted', txId: nextHex('refprov'), reason: null, provisionBoxId: pr.provisionBoxId }];
    }

    if (op === 'flush') {
      if (isCheck) {
        return [
          200,
          {
            poolId: pool.poolId,
            poolBoxId: pool.poolBoxId,
            amountX: String(pool.pendingX),
            amountY: String(pool.pendingY),
            minerFeeNanoErg: String(MIN_FEE),
            warnings: pool.pendingX === 0n && pool.pendingY === 0n ? ['No pending fees to flush'] : [],
          },
        ];
      }
      debitWallet('ERG', MIN_FEE);
      const fx = pool.pendingX;
      const fy = pool.pendingY;
      pool.pendingX = 0n;
      pool.pendingY = 0n;
      if (pool.liveSupply > 0n) {
        for (const pr of state.provisions) {
          if (pr.poolId === pool.poolId) {
            pr.accruedX += (fx * pr.shares) / pool.liveSupply;
            pr.accruedY += (fy * pr.shares) / pool.liveSupply;
          }
        }
      }
      pool.poolBoxId = nextHex('pbox');
      const txId = nextHex('flush');
      pushActivity(pool.poolId, {
        txId,
        type: 'FLUSH',
        via: 'DIRECT',
        status: 'CONFIRMED',
        height: state.height,
        timestamp: Date.now(),
        amountX: String(fx),
        amountY: String(fy),
      });
      return [200, { outcome: 'accepted', txId, reason: null, poolBoxId: pool.poolBoxId, vaultBoxId: nextHex('vault') }];
    }

    // refresh / refresh-vault
    pool.creationHeight = state.height;
    pool.poolBoxId = nextHex('pbox');
    return [200, { outcome: 'accepted', txId: nextHex(op), reason: null, poolBoxId: pool.poolBoxId, vaultBoxId: nextHex('vault') }];
  }

  // ── GET /dex/v2/positions & lookup ──────────────────────────────────
  if (method === 'GET' && path === '/dex/v2/positions') {
    checkAuth(req);
    const positions = state.pools.filter((p) => p.kind === 'CL' && p.ownedByWallet).map(serializeCLPosition);
    return [200, { executionHeight: state.height, positions, pendingMints: state.pendingMints }];
  }

  if (method === 'GET' && (m = path.match(/^\/dex\/v2\/positions\/lookup\/([0-9a-fA-F]{64})$/))) {
    const id = m[1].toLowerCase();
    const pr = state.provisions.find(
      (x) => x.provisionBoxId.toLowerCase() === id || x.ownerId.toLowerCase() === id,
    );
    if (pr) return [200, { kind: 'provision', provision: serializeProvision(pr), position: null, pendingMint: null }];
    const cl = state.pools.find(
      (p) =>
        p.kind === 'CL' &&
        (p.poolId.toLowerCase() === id || p.poolBoxId.toLowerCase() === id || (p.ownerBoxId && p.ownerBoxId.toLowerCase() === id)),
    );
    if (cl) return [200, { kind: 'cl-position', provision: null, position: serializeCLPosition(cl), pendingMint: null }];
    const pm = state.pendingMints.find((x) => x.requestBoxId.toLowerCase() === id);
    if (pm) return [200, { kind: 'pending-mint', provision: null, position: null, pendingMint: pm }];
    throw httpErr(404, `No live V2 provision or CL position found for ${m[1]}`);
  }

  // ── POST /dex/v2/positions/mint, execute, refund ────────────────────
  if (method === 'POST' && path === '/dex/v2/positions/mint') {
    checkAuth(req);
    const body = await readJsonBody(req);
    const rawX = body.tokenX ? normAsset(body.tokenX) : 'ERG';
    const rawY = body.tokenY ? normAsset(body.tokenY) : IDS.LIT;
    if (!rawX || !rawY || rawX === rawY) throw httpErr(400, 'Invalid tokenX / tokenY');
    const [tokenX, tokenY, flipped] = canonicalOrder(rawX, rawY);
    const inRealX = parseRaw(body.realX, 'realX');
    const inRealY = parseRaw(body.realY, 'realY');
    const inVirtX = parseRaw(body.virtualX, 'virtualX');
    const inVirtY = parseRaw(body.virtualY, 'virtualY');
    const realX = flipped ? inRealY : inRealX;
    const realY = flipped ? inRealX : inRealY;
    const virtualX = flipped ? inVirtY : inVirtX;
    const virtualY = flipped ? inVirtX : inVirtY;
    const rentBuffer = parseRaw(body.rentBuffer ?? String(MIN_RENT), 'rentBuffer');
    if (virtualX <= 0n || virtualY <= 0n) throw httpErr(400, 'CL virtual offsets must be positive');
    if (realX === 0n && realY === 0n) throw httpErr(400, 'Provide at least one positive reserve side');
    if (!Array.isArray(body.policy) || body.policy.length !== 5) throw httpErr(400, 'policy must contain 5 fields');
    const policy = body.policy.map((x) => parseRaw(x, 'policy'));

    debitWallet('ERG', (tokenX === 'ERG' ? realX : 0n) + rentBuffer + 2n * MIN_FEE);
    if (tokenX !== 'ERG' && realX > 0n) debitWallet(tokenX, realX);
    if (realY > 0n) debitWallet(tokenY, realY);

    const requestBoxId = nextHex('clreq');
    const txId = nextHex('fundmint');
    state.pendingMints.unshift({
      requestBoxId,
      tokenX,
      tokenY,
      realX: String(realX),
      realY: String(realY),
      virtualX: String(virtualX),
      virtualY: String(virtualY),
      rentBuffer: String(rentBuffer),
      policy: policy.map(String),
      name: String(body.name || 'CL position'),
      description: String(body.description || 'LithosDex V2 concentrated liquidity'),
      creationHeight: state.height,
    });
    return [200, { outcome: 'accepted', txId, reason: null, requestBoxId }];
  }

  if (method === 'POST' && (m = path.match(/^\/dex\/v2\/positions\/mint\/([0-9a-fA-F]{64})\/(execute|refund)$/))) {
    checkAuth(req);
    const [, reqId, action] = m;
    const idx = state.pendingMints.findIndex((x) => x.requestBoxId.toLowerCase() === reqId.toLowerCase());
    if (idx < 0) throw httpErr(404, `No live V2 mint request ${reqId}`);
    const pm = state.pendingMints[idx];
    state.pendingMints.splice(idx, 1);

    if (action === 'refund') {
      debitWallet('ERG', MIN_FEE);
      creditWallet('ERG', (pm.tokenX === 'ERG' ? BigInt(pm.realX) : 0n) + BigInt(pm.rentBuffer));
      if (pm.tokenX !== 'ERG') creditWallet(pm.tokenX, BigInt(pm.realX));
      creditWallet(pm.tokenY, BigInt(pm.realY));
      return [200, { outcome: 'accepted', txId: nextHex('refundmint'), reason: null }];
    }

    debitWallet('ERG', 2n * MIN_FEE);
    const positionId = pm.requestBoxId;
    const poolBoxId = nextHex('clbox');
    const ownerBoxId = nextHex('clown');
    const newCL = {
      poolId: positionId,
      poolBoxId,
      kind: 'CL',
      isHub: false,
      tokenX: pm.tokenX,
      tokenY: pm.tokenY,
      realX: BigInt(pm.realX),
      realY: BigInt(pm.realY),
      virtualX: BigInt(pm.virtualX),
      virtualY: BigInt(pm.virtualY),
      pendingX: 0n,
      pendingY: 0n,
      rentBuffer: BigInt(pm.rentBuffer),
      policy: pm.policy.map(BigInt),
      liveSupply: 0n,
      creationHeight: state.height,
      volume24hErg: 0n,
      fees24hErg: 0n,
      swaps24h: 0,
      ownedByWallet: true,
      ownerBoxId,
      name: pm.name,
      description: pm.description,
    };
    state.pools.push(newCL);
    state.activityByPool[positionId] = [
      {
        txId: nextHex('mint'),
        type: 'MINT',
        via: 'DIRECT',
        status: 'CONFIRMED',
        height: state.height,
        timestamp: Date.now(),
        amountX: pm.realX,
        amountY: pm.realY,
      },
    ];
    return [200, { outcome: 'accepted', txId: nextHex('execmint'), reason: null, ownerBoxId, poolBoxId, positionId }];
  }

  // ── POST /dex/v2/positions/:positionId/:operation ───────────────────
  if (method === 'POST' && (m = path.match(/^\/dex\/v2\/positions\/([0-9a-fA-F]{64})\/(resize|configure|sweep|exit|refresh)$/))) {
    checkAuth(req);
    const [, posId, op] = m;
    const p = state.pools.find((x) => x.kind === 'CL' && x.poolId.toLowerCase() === posId.toLowerCase());
    if (!p) throw httpErr(404, `No authenticated V2 position ${posId}`);
    const body = await readJsonBody(req);
    if (body.expectedPoolBoxId && body.expectedPoolBoxId !== p.poolBoxId) {
      throw httpErr(409, 'The V2 position changed. Refresh its state and retry', { poolBoxId: p.poolBoxId });
    }

    debitWallet('ERG', MIN_FEE);
    const txId = nextHex(`cl-${op}`);

    if (op === 'sweep') {
      const fx = p.pendingX;
      const fy = p.pendingY;
      creditWallet(p.tokenX, fx);
      creditWallet(p.tokenY, fy);
      p.pendingX = 0n;
      p.pendingY = 0n;
      p.poolBoxId = nextHex('clbox');
      pushActivity(p.poolId, {
        txId,
        type: 'SWEEP',
        via: 'DIRECT',
        status: 'CONFIRMED',
        height: state.height,
        timestamp: Date.now(),
        amountX: String(fx),
        amountY: String(fy),
      });
      return [200, { outcome: 'accepted', txId, reason: null, ownerBoxId: p.ownerBoxId, poolBoxId: p.poolBoxId, payoutBoxId: nextHex('payout') }];
    }

    if (op === 'exit') {
      creditWallet(p.tokenX, p.realX + p.pendingX);
      creditWallet(p.tokenY, p.realY + p.pendingY);
      creditWallet('ERG', p.rentBuffer);
      state.pools = state.pools.filter((x) => x !== p);
      return [200, { outcome: 'accepted', txId, reason: null, ownerBoxId: p.ownerBoxId, payoutBoxId: nextHex('payout') }];
    }

    if (op === 'resize') {
      const newVx = parseRaw(body.virtualX, 'virtualX');
      if (newVx <= 0n) throw httpErr(400, 'virtualX must be positive');
      // Proportional scale of virtualY, realX, realY
      const oldVx = p.virtualX;
      const oldRx = p.realX;
      const oldRy = p.realY;
      const newVy = (p.virtualY * newVx) / oldVx;
      const newRx = (p.realX * newVx) / oldVx;
      const newRy = (p.realY * newVx) / oldVx;
      if (newRx > p.realX) debitWallet(p.tokenX, newRx - p.realX);
      else if (newRx < p.realX) creditWallet(p.tokenX, p.realX - newRx);
      if (newRy > p.realY) debitWallet(p.tokenY, newRy - p.realY);
      else if (newRy < p.realY) creditWallet(p.tokenY, p.realY - newRy);
      p.virtualX = newVx;
      p.virtualY = newVy;
      p.realX = newRx;
      p.realY = newRy;
      p.poolBoxId = nextHex('clbox');
      pushActivity(p.poolId, {
        txId,
        type: 'RESIZE',
        via: 'DIRECT',
        status: 'CONFIRMED',
        height: state.height,
        timestamp: Date.now(),
        amountX: String(newRx >= oldRx ? newRx - oldRx : oldRx - newRx),
        amountY: String(newRy >= oldRy ? newRy - oldRy : oldRy - newRy),
        shares: String(newVx - oldVx),
      });
      return [200, { outcome: 'accepted', txId, reason: null, ownerBoxId: p.ownerBoxId, poolBoxId: p.poolBoxId }];
    }

    if (op === 'configure') {
      const newVx = parseRaw(body.virtualX, 'virtualX');
      const newVy = parseRaw(body.virtualY, 'virtualY');
      if (!Array.isArray(body.fees) || body.fees.length !== 3) throw httpErr(400, 'fees must contain 3 fields');
      const fees = body.fees.map((x) => parseRaw(x, 'fees'));
      p.virtualX = newVx;
      p.virtualY = newVy;
      p.policy = [fees[0], fees[1], fees[2], p.policy[3], p.policy[4]];
      p.poolBoxId = nextHex('clbox');
      pushActivity(p.poolId, {
        txId,
        type: 'CONFIGURE',
        via: 'DIRECT',
        status: 'CONFIRMED',
        height: state.height,
        timestamp: Date.now(),
        amountX: '0',
        amountY: '0',
      });
      return [200, { outcome: 'accepted', txId, reason: null, ownerBoxId: p.ownerBoxId, poolBoxId: p.poolBoxId }];
    }

    // refresh
    p.creationHeight = state.height;
    p.poolBoxId = nextHex('clbox');
    return [200, { outcome: 'accepted', txId, reason: null, poolBoxId: p.poolBoxId }];
  }

  // ── GET /dex/v2/auctions & POST /dex/v2/auctions/buy[/check] ────────
  if (method === 'GET' && path === '/dex/v2/auctions') {
    return [200, { executionHeight: state.height, auctions: state.auctions.map(serializeAuction) }];
  }

  if (method === 'POST' && (path === '/dex/v2/auctions/buy/check' || path === '/dex/v2/auctions/buy')) {
    const send = path === '/dex/v2/auctions/buy';
    if (send) checkAuth(req);
    const body = await readJsonBody(req);
    const boxIds = Array.isArray(body.boxIds) ? body.boxIds : [];
    if (!boxIds.length) throw httpErr(400, 'boxIds must contain at least one auction box ID');

    const chosen = boxIds.map((id) => {
      const a = state.auctions.find((x) => x.boxId.toLowerCase() === String(id).toLowerCase());
      if (!a) throw httpErr(404, `No live fee auction ${id}`);
      const ser = serializeAuction(a);
      if (!ser.buyableNow) throw httpErr(422, `Auction ${id} cannot be bought until height ${a.startHeight + 1}`);
      return { raw: a, ser };
    });

    let totalPrice = 0n;
    let totalBoxErg = 0n;
    const tokenTotals = new Map();
    for (const { raw, ser } of chosen) {
      totalPrice += BigInt(ser.currentPriceNanoErg);
      totalBoxErg += raw.boxNanoErg;
      tokenTotals.set(raw.tokenId, (tokenTotals.get(raw.tokenId) ?? 0n) + raw.tokenAmount);
    }
    const totalCost = totalPrice + totalBoxErg;
    // Auction boxes supply their own `totalBoxErg` to the rollup fee payout; buyer pays `totalPrice + minerFee` net.
    const totalPay = totalPrice + MIN_FEE;
    const tokensReceived = [...tokenTotals.entries()].map(([tokenId, amt]) => ({ tokenId, amount: String(amt) }));

    if (!send) {
      const mktSum = chosen.reduce((s, c) => s + BigInt(c.ser.marketValueNanoErg), 0n);
      const warnings = totalPay > mktSum ? ['Current auction price is above estimated market value. Waiting lowers the price.'] : [];
      return [
        200,
        {
          executionHeight: state.height,
          boxIds: chosen.map((c) => c.raw.boxId),
          totalPriceNanoErg: String(totalPrice),
          totalBoxErg: String(totalBoxErg),
          totalCostNanoErg: String(totalCost),
          minerFeeNanoErg: String(MIN_FEE),
          totalPayNanoErg: String(totalPay),
          tokensReceived,
          warnings,
        },
      ];
    }

    if (body.maxCostNanoErg && totalCost > parseRaw(body.maxCostNanoErg, 'maxCostNanoErg')) {
      throw httpErr(422, 'Auction cost exceeds maxCostNanoErg');
    }
    debitWallet('ERG', totalPay);
    for (const t of tokensReceived) creditWallet(t.tokenId, BigInt(t.amount));
    const boughtSet = new Set(chosen.map((c) => c.raw.boxId));
    state.auctions = state.auctions.filter((a) => !boughtSet.has(a.boxId));

    return [
      200,
      {
        outcome: 'accepted',
        txId: nextHex('buyauc'),
        reason: null,
        payoutBoxId: nextHex('rollupfee'),
        totalCostNanoErg: String(totalCost),
        tokensReceived,
      },
    ];
  }

  return [404, { error: 404, reason: 'Not found', detail: `${method} ${path} is not implemented on mock-dex-v2` }];
}

/* ---------- Server startup ---------- */

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, api_key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }

  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  let status = 200;
  let payload = null;
  try {
    [status, payload] = await handle(req, url);
  } catch (e) {
    status = e.status || 500;
    payload = {
      error: status,
      reason: status === 409 ? 'State changed' : status === 403 ? 'Forbidden request' : 'Request failed',
      detail: e.message || String(e),
      ...(e.extra || {}),
    };
  }
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
  console.log(`${req.method} ${url.pathname}${url.search} -> ${status}`);
});

if (BLOCK_MS > 0) {
  setInterval(() => {
    const { height, lithos } = mineBlock();
    console.log(`[block #${height}] ${lithos ? 'Lithos block (settlement)' : 'Normal block'}`);
  }, BLOCK_MS).unref();
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Mock LithosDex V2 client listening on http://127.0.0.1:${PORT}`);
  console.log(`  Auto-mining: ${BLOCK_MS > 0 ? `every ${BLOCK_MS / 1000}s (Lithos every 3rd block)` : 'off (use POST /__mock/mine)'}`);
  console.log(`  Auth: ${REQUIRED_KEY ? `api_key=${REQUIRED_KEY}` : 'any non-empty api_key header accepted'}`);
});
