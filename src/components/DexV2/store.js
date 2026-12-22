/**
 * Live LithosDex V2 store shared across all `/dex/v2/*` pages.
 *
 * Uses a module-level pub/sub store (same pattern as SigmaFi/Zc/store.js) so moving between
 * Swap, Pools, Pool detail, Positions, Auctions and Create preserves state without flashing.
 * Auto-refresh polls read-only pools, status, wallet balances, orders, positions and auctions,
 * while NEVER refreshing an open swap quote or frozen review modal.
 *
 * Every value is in ERG, read from the pools' own midpoints: the deepest pool on each pair, walked
 * outward from ERG. A token no pool reaches from ERG has no value and shows none.
 */
import { useEffect, useState } from 'react';
import * as api from './api';
import { saveQuote } from './quotes';
import { DEFAULT_PARAMS, SMALL_SWAP_PUBLIC_NANO, big, decimalsOf, poolSpotPrice, toNum } from './math';

const MAINNET_LIT_ID = 'c1980d829988229516430a47a5eca376060b6ce859616db0936e78ab25cb6de7';
// A just-placed order stays listed until the client's own list shows it, at most this long.
const OPTIMISTIC_MS = 10 * 60 * 1000;

const ERG_TOKEN = { tokenId: 'ERG', ticker: 'ERG', name: 'Ergo', decimals: 9, verified: true, erg: 1 };

function buildTokensMap(verifiedList, pools, wallet) {
  const map = { ERG: { ...ERG_TOKEN } };
  const add = (id, meta, verified) => {
    if (!id || id === 'ERG') return;
    if (!map[id]) {
      map[id] = {
        tokenId: id,
        ticker: meta?.ticker || meta?.name || `${id.slice(0, 6)}…`,
        name: meta?.name || meta?.ticker || `${id.slice(0, 8)}…`,
        decimals: Number.isFinite(meta?.decimals) ? meta.decimals : 0,
        verified: !!verified,
        erg: 0,
      };
    } else if (verified) {
      map[id].verified = true;
    }
  };

  for (const t of verifiedList || []) add(t.tokenId, t, true);
  for (const p of pools || []) {
    add(p.tokenX, p.tokenXMeta, p.tokenXMeta?.verified);
    add(p.tokenY, p.tokenYMeta, p.tokenYMeta?.verified);
  }
  for (const wt of wallet?.tokens || []) add(wt.tokenId, wt, wt.verified);

  priceInErg(map, pools);
  return map;
}

/** ERG per display unit of each token, from the deepest pool per pair, breadth first from ERG. */
function priceInErg(map, pools) {
  const deepest = new Map();
  for (const p of pools || []) {
    const rx = big(p.realX);
    const ry = big(p.realY);
    if (rx <= 0n || ry <= 0n) continue;
    const key = [p.tokenX, p.tokenY].sort().join('|');
    const depth = rx * ry;
    const cur = deepest.get(key);
    if (!cur || depth > cur.depth) deepest.set(key, { pool: p, depth });
  }
  const edges = [...deepest.values()].map((d) => d.pool);
  const queue = ['ERG'];
  const seen = new Set(queue);
  while (queue.length) {
    const cur = queue.shift();
    const curErg = map[cur]?.erg || 0;
    if (!(curErg > 0)) continue;
    for (const p of edges) {
      const sp = poolSpotPrice(p, map);
      if (!(sp > 0)) continue;
      if (p.tokenX === cur && !seen.has(p.tokenY) && map[p.tokenY]) {
        map[p.tokenY].erg = curErg / sp;
        seen.add(p.tokenY);
        queue.push(p.tokenY);
      } else if (p.tokenY === cur && !seen.has(p.tokenX) && map[p.tokenX]) {
        map[p.tokenX].erg = curErg * sp;
        seen.add(p.tokenX);
        queue.push(p.tokenX);
      }
    }
  }
}

/** Raw X from the stats collector as raw nanoERG, or null when X has no value or the pool no reading. */
function xToNanoErg(rawX, xTok) {
  if (rawX == null || !(xTok?.erg > 0)) return null;
  const erg = toNum(rawX, decimalsOf(xTok)) * xTok.erg;
  return Number.isFinite(erg) ? String(BigInt(Math.floor(erg * 1e9))) : null;
}

function withErgStats(pools, tokens) {
  return pools.map((p) => {
    const xTok = tokens[p.tokenX];
    return { ...p, volume24hErg: xToNanoErg(p.volume24hX, xTok), fees24hErg: xToNanoErg(p.fees24hX, xTok) };
  });
}

function buildBalancesMap(wallet) {
  const map = { ERG: big(wallet?.nanoErgs ?? 0) };
  for (const t of wallet?.tokens || []) {
    map[t.tokenId] = big(t.amount);
  }
  return map;
}

function parseParams(raw) {
  if (!raw) return DEFAULT_PARAMS;
  return {
    minLithosFeeErg: big(raw.minLithosFeeErg ?? DEFAULT_PARAMS.minLithosFeeErg),
    minLitTierErg: big(raw.minLitTierErg ?? DEFAULT_PARAMS.minLitTierErg),
    minLitFeeValueErg: big(raw.minLitFeeValueErg ?? DEFAULT_PARAMS.minLitFeeValueErg),
    buyLitUnitErg: big(raw.buyLitUnitErg ?? DEFAULT_PARAMS.buyLitUnitErg),
    minLitDepthErg: big(raw.minLitDepthErg ?? DEFAULT_PARAMS.minLitDepthErg),
    litFeeCushionBps: Number(raw.litFeeCushionBps ?? DEFAULT_PARAMS.litFeeCushionBps),
    publicExecFeeErg: big(raw.publicExecFeeErg ?? DEFAULT_PARAMS.publicExecFeeErg),
    defaultExpiryBlocks: Number(raw.defaultExpiryBlocks ?? DEFAULT_PARAMS.defaultExpiryBlocks),
    defaultMaxDropBps: Number(raw.defaultMaxDropBps ?? DEFAULT_PARAMS.defaultMaxDropBps),
    cowFeeBps: Number(raw.cowFeeBps ?? DEFAULT_PARAMS.cowFeeBps),
    cowLpFeeBps: Number(raw.cowLpFeeBps ?? DEFAULT_PARAMS.cowLpFeeBps),
    cowRollupFeeBps: Number(raw.cowRollupFeeBps ?? DEFAULT_PARAMS.cowRollupFeeBps),
    routedTraderBps: Number(raw.routedTraderBps ?? DEFAULT_PARAMS.routedTraderBps),
    routedRollupBps: Number(raw.routedRollupBps ?? DEFAULT_PARAMS.routedRollupBps),
    routedLpBps: Number(raw.routedLpBps ?? DEFAULT_PARAMS.routedLpBps),
    arbRebateBps: Number(raw.arbRebateBps ?? DEFAULT_PARAMS.arbRebateBps),
    chainExitFeeErg: big(raw.chainExitFeeErg ?? DEFAULT_PARAMS.chainExitFeeErg),
    chainLegacyTargetBps: Number(raw.chainLegacyTargetBps ?? DEFAULT_PARAMS.chainLegacyTargetBps),
    chainAllV2TargetBps: Number(raw.chainAllV2TargetBps ?? DEFAULT_PARAMS.chainAllV2TargetBps),
    minRentNanoErg: big(raw.minRentNanoErg ?? DEFAULT_PARAMS.minRentNanoErg),
    maxStreamChunks: Number(raw.maxStreamChunks ?? DEFAULT_PARAMS.maxStreamChunks),
  };
}

let snapshot = {
  connected: false,
  loading: true,
  error: null,
  hasKey: false,
  height: 0,
  network: null,
  status: null,
  singletonOnline: true,
  params: DEFAULT_PARAMS,
  litTokenId: MAINNET_LIT_ID,
  hubPoolId: null,
  v1HubPoolId: null,
  poolsTruncated: false,
  litPerErgMidpoint: 0,
  litTierQuoteLit: 0n,
  avgLithosWaitBlocks: 0,
  lithosBlockShare: 0,
  recommendedFallbackBlocks: 30,
  smallSwapPublicNano: SMALL_SWAP_PUBLIC_NANO,
  presets: { cl: [], fullRange: [] },
  pools: [],
  tokens: { ERG: { ...ERG_TOKEN } },
  wallet: null,
  balances: { ERG: 0n },
  orders: [],
  placed: [],
  hiddenOrders: [],
  walletError: null,
  provisions: [],
  positions: [],
  pendingMints: [],
  auctions: [],
  auctionsError: null,
  settingsOpen: false,
  toast: null,
  lastUpdated: 0,
};

const listeners = new Set();
let activePoll = null;
let started = false;
let refreshing = false;

function emit(patch) {
  snapshot = { ...snapshot, ...patch };
  for (const fn of listeners) fn(snapshot);
}

/** The client's list, then any just-placed order it does not show yet, less those the user cleared. */
function mergeOrders(listed, placed, hidden) {
  const known = new Set(listed.flatMap((o) => [o.orderId, o.rootOrderId].filter(Boolean)));
  const now = Date.now();
  const stillPlaced = placed.filter((o) => !known.has(o.orderId) && now - (o.placedAt || 0) < OPTIMISTIC_MS);
  const hide = new Set(hidden);
  return {
    placed: stillPlaced,
    orders: [...stillPlaced, ...listed].filter((o) => !hide.has(o.rootOrderId || o.orderId)),
  };
}

async function refresh({ quiet = false } = {}) {
  if (refreshing) return snapshot;
  refreshing = true;
  const hasKey = api.hasApiKey();
  if (!quiet && !snapshot.connected) emit({ loading: true, hasKey });

  try {
    const [poolsRes, statusRes, verifiedRes, auctionsRes, infoRes] = await Promise.allSettled([
      api.listPools(),
      api.getStatus(),
      api.getVerifiedTokens(),
      api.listAuctions(),
      api.getInfo(),
    ]);

    if (poolsRes.status === 'rejected') {
      throw poolsRes.reason;
    }

    const poolsData = poolsRes.value;
    const rawPools = poolsData?.pools || [];
    const statusData = statusRes.status === 'fulfilled' ? statusRes.value : snapshot.status;
    const verified = verifiedRes.status === 'fulfilled' ? verifiedRes.value?.tokens || [] : [];
    const network = infoRes.status === 'fulfilled' ? infoRes.value?.network || null : snapshot.network;
    const auctions = auctionsRes.status === 'fulfilled' ? auctionsRes.value?.auctions || [] : snapshot.auctions;
    const auctionsError = auctionsRes.status === 'rejected' ? auctionsRes.reason?.message || 'Could not load auctions.' : null;

    let wallet = null;
    let listed = snapshot.orders.filter((o) => !snapshot.placed.includes(o));
    let provisions = snapshot.provisions;
    let positions = snapshot.positions;
    let pendingMints = snapshot.pendingMints;
    let walletError = null;

    if (hasKey) {
      const [balRes, ordRes, provRes, posRes] = await Promise.allSettled([
        api.getWalletBalances(),
        api.listOrders({ limit: 200 }),
        api.listHubProvisions(),
        api.listPositions(),
      ]);
      if (balRes.status === 'fulfilled') wallet = balRes.value;
      if (ordRes.status === 'fulfilled') listed = ordRes.value?.orders || [];
      if (provRes.status === 'fulfilled') provisions = provRes.value?.provisions || [];
      if (posRes.status === 'fulfilled') {
        positions = posRes.value?.positions || [];
        pendingMints = posRes.value?.pendingMints || [];
      }
      const failed = [balRes, ordRes, provRes, posRes].find((r) => r.status === 'rejected');
      walletError = failed ? failed.reason?.message || 'Could not read this wallet.' : null;
    } else {
      listed = [];
      provisions = [];
      positions = [];
      pendingMints = [];
    }

    const params = parseParams(statusData?.params);
    const tokens = buildTokensMap(verified, rawPools, wallet);
    const pools = withErgStats(rawPools, tokens);
    const balances = buildBalancesMap(wallet);
    const { placed, orders } = mergeOrders(listed, snapshot.placed, snapshot.hiddenOrders);

    const litEntry = Object.values(tokens).find((t) => t.ticker === 'LIT');
    const litTokenId = statusData?.litTokenId || litEntry?.tokenId || MAINNET_LIT_ID;
    const hubPool =
      pools.find((p) => p.poolId === statusData?.hubPoolId) ||
      pools.find((p) => p.isHub) ||
      pools.find((p) => p.kind === 'full-range' && p.tokenX === 'ERG' && p.tokenY === litTokenId);
    const hubPoolId = statusData?.hubPoolId || hubPool?.poolId || null;

    // Raw LIT per nanoERG at the listed midpoint equals display LIT per ERG, both having 9 decimals
    const litPerErgMidpoint = Number(statusData?.litPerErgMidpoint || 0) || (hubPool ? poolSpotPrice(hubPool, tokens) : 0);
    const litTierQuoteLit = statusData?.litTierQuoteLit ? big(statusData.litTierQuoteLit) : 0n;

    emit({
      connected: true,
      loading: false,
      error: null,
      hasKey,
      height: statusData?.executionHeight || poolsData?.executionHeight || snapshot.height,
      network,
      status: statusData,
      singletonOnline: statusData ? !!statusData.params : true,
      params,
      litTokenId,
      hubPoolId,
      v1HubPoolId: statusData?.v1HubPoolId || null,
      poolsTruncated: !!poolsData?.truncated,
      litPerErgMidpoint,
      litTierQuoteLit,
      avgLithosWaitBlocks: Number(statusData?.avgLithosWaitBlocks || 0),
      lithosBlockShare: Number(statusData?.lithosBlockShare || 0),
      recommendedFallbackBlocks:
        Number(statusData?.recommendedFallbackBlocks) > 0
          ? Number(statusData.recommendedFallbackBlocks)
          : snapshot.recommendedFallbackBlocks,
      smallSwapPublicNano: statusData?.smallSwapPublicThresholdErg
        ? big(statusData.smallSwapPublicThresholdErg)
        : snapshot.smallSwapPublicNano,
      presets: {
        cl: Array.isArray(statusData?.presets?.cl) ? statusData.presets.cl : snapshot.presets.cl,
        fullRange: Array.isArray(statusData?.presets?.fullRange)
          ? statusData.presets.fullRange
          : snapshot.presets.fullRange,
      },
      pools,
      tokens,
      wallet,
      balances,
      orders,
      placed,
      walletError,
      provisions,
      positions,
      pendingMints,
      auctions,
      auctionsError,
      lastUpdated: Date.now(),
    });
  } catch (e) {
    emit({
      connected: false,
      loading: false,
      hasKey,
      error: e?.message || 'Cannot reach Lithos Client.',
    });
  } finally {
    refreshing = false;
  }
  return snapshot;
}

function restartPolling() {
  if (typeof window === 'undefined') return;
  if (activePoll) {
    clearInterval(activePoll);
    activePoll = null;
  }
  const secs = api.getAutoRefresh();
  if (secs > 0) {
    activePoll = setInterval(() => refresh({ quiet: true }), secs * 1000);
  }
}

export const dx = {
  refresh,
  restartPolling,
  openSettings: () => emit({ settingsOpen: true }),
  closeSettings: () => emit({ settingsOpen: false }),
  notify: (text, sub = '', tone = 'good') => emit({ toast: { id: `${Date.now()}-${Math.random()}`, text, sub, tone } }),
  clearToast: () => emit({ toast: null }),
  /** Lists a just-placed order at once, and saves its quote; the client's own list replaces it on a later refresh. */
  trackPlacedOrder: (ord) => {
    saveQuote(ord);
    const entry = { ...ord, placedAt: Date.now() };
    const placed = [entry, ...snapshot.placed.filter((x) => x.orderId !== ord.orderId)].slice(0, 30);
    emit({ placed, orders: [entry, ...snapshot.orders.filter((x) => x.orderId !== ord.orderId)] });
  },
  /** Hides finished orders from this page until it is reloaded; the client keeps them. */
  clearFinishedOrders: () => {
    const keep = (o) => o.status === 'pending' || o.status === 'open' || o.status === 'filling';
    const hidden = snapshot.orders.filter((o) => !keep(o)).map((o) => o.rootOrderId || o.orderId);
    emit({ hiddenOrders: [...snapshot.hiddenOrders, ...hidden], orders: snapshot.orders.filter(keep) });
  },
};

export function useDexV2() {
  const [st, setSt] = useState(snapshot);

  useEffect(() => {
    listeners.add(setSt);
    setSt(snapshot);
    if (!started) {
      started = true;
      refresh();
      restartPolling();
    }
    return () => {
      listeners.delete(setSt);
    };
  }, []);

  return st;
}
