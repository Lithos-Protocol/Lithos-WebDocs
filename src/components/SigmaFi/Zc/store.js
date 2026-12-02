/* Live store and data hooks for SigmaFi ZC Standard, backed by the Lithos Client `/sigmafi/zc/*` API.
 * Polls `GET /sigmafi/zc/info?ifRevision=` every 20s (configurable in Settings); refetches active
 * views whenever `revision` changes or after any write. */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from './api';
import {
  DEFAULT_DEFAULTS,
  SIGUSD_ID,
  LIT_ID,
  adaptActivity,
  adaptAsk,
  adaptBond,
  adaptCurves,
  adaptFill,
  adaptLot,
  adaptOffer,
  adaptOrderbook,
  adaptPortfolio,
  adaptVault,
  collectTokenIds,
  fromRaw,
  isHex64,
} from './adapter';
import { setNow, setUnit as setFmtUnit } from './format';

const UNIT_KEY = 'sigmafi-zc-units';
const MARKET_KEY = 'sigmafi-zc-market';

const EMPTY_WALLET = { ERG: 0, SigUSD: 0, tokens: [], rawNanoErg: '0' };
const EMPTY_ORACLE = { price: 0, nanoErgPerUsd: null, age: 0, updatedHeight: 0, refreshPending: false, pending: false, missing: true };

const state = {
  connected: false,
  loading: true,
  error: null,
  info: null,
  deployed: false,
  defaults: { ...DEFAULT_DEFAULTS },
  height: 0,
  revision: 0,
  cut: false,
  oracle: { ...EMPTY_ORACLE },
  market: 'SigUSD',
  unit: 'days',
  // Global shared reads
  lots: [],
  vaults: [],
  rawLots: [],
  rawVaults: [],
  // Portfolio (keyed)
  hasKey: false,
  needsApiKey: false,
  portfolioAuthError: null,
  portfolioLoaded: false,
  rawPortfolio: null,
  wallet: { ...EMPTY_WALLET },
  positions: [],
  openOrders: [],
  openAsks: [],
  openOffers: [],
  openLots: [],
  mintRequests: [],
  wrapRequests: [],
  wraps: [],
  unrealized: { SigUSD: 0, ERG: 0 },
  realized: { SigUSD: 0, ERG: 0 },
  attention: 0,
  history: 'off',
  // Activity (keyed)
  activity: [],
  activityStatus: 'off',
  activityNext: null,
  // Shared token dictionary
  tokens: {
    [SIGUSD_ID]: { id: SIGUSD_ID, ticker: 'SigUSD', name: 'SigmaUSD', decimals: 2, verified: true, kind: 'token', displayPrice: { usd: 1 } },
    [LIT_ID]: { id: LIT_ID, ticker: 'LIT', name: 'Lithos', decimals: 9, verified: true, kind: 'token' },
  },
  // UI transient state
  notice: null,
  settingsOpen: false,
  refreshSeq: 0,
};

let noticeSeq = 0;
let lastSeenActivityId = null;
let verifiedLoaded = false;
let lastApiKey = api.getApiKey() || '';
const queriedTokens = new Set([SIGUSD_ID]);
const pendingTokenIds = new Set();
let tokenFlushTimer = null;

const listeners = new Set();
let pollTimer = null;
let pollInFlight = false;
let pollPendingForce = false;
let initialized = false;

function resetQueriedTokens() {
  queriedTokens.clear();
  queriedTokens.add(SIGUSD_ID);
}

function clearPortfolioState() {
  state.portfolioLoaded = false;
  state.rawPortfolio = null;
  state.wallet = { ...EMPTY_WALLET };
  state.positions = [];
  state.openOrders = [];
  state.openAsks = [];
  state.openOffers = [];
  state.openLots = [];
  state.mintRequests = [];
  state.wrapRequests = [];
  state.wraps = [];
  state.unrealized = { SigUSD: 0, ERG: 0 };
  state.realized = { SigUSD: 0, ERG: 0 };
  state.attention = 0;
  state.activity = [];
  state.activityStatus = 'off';
  state.activityNext = null;
  lastSeenActivityId = null;
}

function snapshot() {
  return { ...state };
}

function emit() {
  const snap = snapshot();
  listeners.forEach(fn => fn(snap));
}

function rebuildAdapted() {
  state.lots = state.rawLots.map(l => adaptLot(l, state.tokens)).filter(Boolean);
  state.vaults = state.rawVaults.map(v => adaptVault(v, state.tokens)).filter(Boolean);
  if (state.rawPortfolio) {
    const pf = adaptPortfolio(state.rawPortfolio, state.tokens, state.lots);
    state.wallet = pf.wallet;
    state.positions = pf.positions;
    state.openOrders = pf.openOrders;
    state.openAsks = pf.openAsks;
    state.openOffers = pf.openOffers;
    state.openLots = pf.openLots;
    state.mintRequests = pf.mintRequests;
    state.wrapRequests = pf.wrapRequests;
    state.wraps = pf.wraps;
    state.unrealized = pf.unrealized;
    state.realized = pf.realized;
    state.attention = pf.attention;
    state.history = pf.history;
  }
}

function formatPoolAmt(raw, tok) {
  if (raw == null) return '0';
  const dec = tok?.decimals ?? (tok?.tokenId ? 0 : 9);
  const v = fromRaw(raw, dec) ?? 0;
  const label = tok?.ticker || tok?.name || (tok?.tokenId ? `${tok.tokenId.slice(0, 6)}…` : 'ERG');
  return `${v.toLocaleString('en-US', { maximumFractionDigits: dec > 2 ? 2 : dec })} ${label}`;
}

async function loadVerifiedOnce() {
  if (verifiedLoaded) return;
  verifiedLoaded = true;
  try {
    const res = await api.getVerifiedTokens();
    const list = res?.tokens || (Array.isArray(res) ? res : []);
    let changed = false;
    for (const t of list) {
      const id = String(t.tokenId || t.id || '').toLowerCase();
      if (!isHex64(id)) continue;
      state.tokens[id] = {
        ...(state.tokens[id] || {}),
        id,
        ticker: t.ticker || t.name || state.tokens[id]?.ticker,
        name: t.name || t.ticker || state.tokens[id]?.name,
        decimals: t.decimals ?? state.tokens[id]?.decimals ?? 0,
        verified: true,
        kind: state.tokens[id]?.kind || 'token',
      };
      changed = true;
    }
    if (changed) {
      rebuildAdapted();
      emit();
    }
  } catch {
    verifiedLoaded = false;
  }
}

async function flushTokens() {
  tokenFlushTimer = null;
  const ids = [...pendingTokenIds].filter(id => isHex64(id) && !queriedTokens.has(id));
  pendingTokenIds.clear();
  if (!ids.length) return;
  const reqKey = api.getApiKey() || '';
  ids.forEach(id => queriedTokens.add(id));

  let changed = false;
  // 1. ZC asset proofs (up to 50 per call)
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    try {
      const res = await api.lookupAssets(chunk);
      if ((api.getApiKey() || '') !== reqKey) return;
      const map = res?.tokens || {};
      const nested = [];
      for (const [rawId, info] of Object.entries(map)) {
        const id = rawId.toLowerCase();
        state.tokens[id] = {
          ...(state.tokens[id] || {}),
          ...info,
          id,
          ticker: state.tokens[id]?.ticker || info.name || undefined,
          decimals: info.decimals ?? state.tokens[id]?.decimals ?? 0,
          verified: info.verified || state.tokens[id]?.verified || false,
        };
        if (info.wrap?.token && isHex64(info.wrap.token)) nested.push(info.wrap.token.toLowerCase());
        changed = true;
      }
      if (nested.length) queueTokens(nested);
    } catch {
      /* fail-soft: token hover degrades gracefully */
    }
  }

  // 2. Check plain tokens against LithosDex provision NFTs (detects raw LD-NFTs + pool stats)
  const nftCandidates = ids.filter(id => !state.tokens[id]?.kind || state.tokens[id].kind === 'token');
  for (let i = 0; i < nftCandidates.length; i += 100) {
    const chunk = nftCandidates.slice(i, i + 100);
    try {
      const res = await api.lookupProvisionNfts(chunk);
      for (const n of res?.nfts || []) {
        if (!n?.provisionNft) continue;
        const id = String(n.tokenId || '').toLowerCase();
        const tx = n.pool?.tokenX, ty = n.pool?.tokenY;
        const lx = tx?.ticker || tx?.name || (tx?.tokenId ? tx.tokenId.slice(0, 6) : 'ERG');
        const ly = ty?.ticker || ty?.name || (ty?.tokenId ? ty.tokenId.slice(0, 6) : 'Token');
        const p = n.provision || {};
        state.tokens[id] = {
          ...(state.tokens[id] || {}),
          id,
          kind: 'provision',
          ticker: 'LD-NFT',
          name: 'LithosDex Provision',
          decimals: 0,
          verified: true,
          pool: `${lx} / ${ly}`,
          liquidity: `${formatPoolAmt(n.amountX, tx)} + ${formatPoolAmt(n.amountY, ty)}`,
          fees: (p.claimableX && p.claimableX !== '0') || (p.claimableY && p.claimableY !== '0')
            ? `${formatPoolAmt(p.claimableX, tx)} + ${formatPoolAmt(p.claimableY, ty)}`
            : 'none yet',
        };
        changed = true;
      }
    } catch {
      /* fail-soft when DEX index is unavailable */
    }
  }

  if (changed) {
    rebuildAdapted();
    emit();
  }
}

function queueTokens(ids) {
  let added = false;
  for (const raw of ids) {
    const id = String(raw || '').toLowerCase();
    if (isHex64(id) && !queriedTokens.has(id) && !pendingTokenIds.has(id)) {
      pendingTokenIds.add(id);
      added = true;
    }
  }
  if (added && !tokenFlushTimer) {
    tokenFlushTimer = setTimeout(flushTokens, 60);
  }
}

async function fetchSecondary(forcePortfolio = false) {
  const tasks = [];

  // Auctions (public)
  tasks.push(
    api.listAuctions().then(res => {
      state.rawLots = res?.lots || [];
      state.rawVaults = res?.vaults || [];
      queueTokens(collectTokenIds(res));
    }).catch(() => { /* keep previous auctions on transient error */ }),
  );

  // Portfolio & Activity (keyed)
  state.hasKey = api.hasApiKey();
  if (state.hasKey) {
    state.needsApiKey = false;
    tasks.push(
      api.getPortfolio().then(res => {
        state.rawPortfolio = res;
        state.portfolioLoaded = true;
        state.portfolioAuthError = null;
        queueTokens(collectTokenIds(res));
      }).catch(e => {
        if (e?.status === 403 || e?.status === 401) {
          clearPortfolioState();
          state.portfolioAuthError = e.message;
        }
      }),
    );
    tasks.push(
      api.listActivity({ limit: 50 }).then(res => {
        const items = (res?.items || []).map(adaptActivity).filter(Boolean);
        // Notify on newly arrived confirmed events after initial load
        if (lastSeenActivityId && items.length && items[0].id !== lastSeenActivityId) {
          const fresh = [];
          for (const it of items) {
            if (it.id === lastSeenActivityId) break;
            if (it.status === 'confirmed') fresh.push(it);
          }
          if (fresh.length) {
            zc.notify(fresh.slice(0, 2).map(x => x.text).join(' '));
          }
        }
        if (items.length) lastSeenActivityId = items[0].id;
        state.activity = items;
        state.activityStatus = res?.status || 'ready';
        state.activityNext = res?.next ?? null;
      }).catch(() => { /* activity optional */ }),
    );
  } else if (forcePortfolio || state.portfolioLoaded) {
    state.needsApiKey = true;
    state.portfolioAuthError = null;
    clearPortfolioState();
  } else {
    state.needsApiKey = true;
  }

  await Promise.all(tasks);
  rebuildAdapted();
}

async function poll({ force = false } = {}) {
  if (typeof window === 'undefined') return;
  if (pollInFlight) {
    if (force) pollPendingForce = true;
    return;
  }
  pollInFlight = true;
  try {
    const currentKey = api.getApiKey() || '';
    const keyChanged = currentKey !== lastApiKey;
    const effectiveForce = force || keyChanged;
    if (keyChanged) {
      resetQueriedTokens();
      lastSeenActivityId = null;
    }
    const ifRevision = !effectiveForce && state.connected && state.revision ? state.revision : undefined;
    const res = await api.getInfo({ ifRevision });
    if (res?.notModified) {
      // Even when market revision is unchanged, refresh portfolio if user just entered a key
      if (api.hasApiKey() && !state.portfolioLoaded) {
        await fetchSecondary(true);
        emit();
      }
      return;
    }
    const at = res?.at || {};
    const prevRev = state.revision;
    state.connected = true;
    state.loading = false;
    state.error = null;
    state.info = res;
    state.deployed = !!res?.deployed;
    state.defaults = { ...DEFAULT_DEFAULTS, ...(res?.defaults || {}) };
    state.height = at.height ?? 0;
    state.revision = at.revision ?? 0;
    state.cut = !!at.cut;
    if (res?.oracle) {
      state.oracle = {
        price: Number(res.oracle.usdPerErg) || 0,
        nanoErgPerUsd: res.oracle.nanoErgPerUsd,
        age: res.oracle.age ?? 0,
        updatedHeight: res.oracle.updatedHeight ?? 0,
        refreshPending: !!res.oracle.refreshPending,
        pending: !!res.oracle.pending,
        missing: false,
      };
    } else {
      state.oracle = { ...EMPTY_ORACLE };
    }
    setNow(state.height);
    if (effectiveForce || state.revision !== prevRev || !state.portfolioLoaded) {
      loadVerifiedOnce();
      await fetchSecondary(effectiveForce);
    }
    lastApiKey = currentKey;
    if (effectiveForce) state.refreshSeq += 1;
    emit();
  } catch (e) {
    state.connected = false;
    state.loading = false;
    state.error = e?.message || 'Cannot reach the Lithos client.';
    emit();
  } finally {
    pollInFlight = false;
    if (pollPendingForce) {
      pollPendingForce = false;
      poll({ force: true });
    }
  }
}

function schedulePolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (typeof window === 'undefined' || !listeners.size) return;
  const secs = api.getAutoRefresh();
  if (secs > 0) {
    pollTimer = setInterval(() => poll({ force: false }), secs * 1000);
  }
}

function startStore() {
  if (typeof window === 'undefined') return;
  const keyChanged = (api.getApiKey() || '') !== lastApiKey;
  if (!initialized) {
    initialized = true;
    try {
      const u = window.localStorage.getItem(UNIT_KEY);
      if (u === 'blocks' || u === 'days') { state.unit = u; setFmtUnit(u); }
      const m = window.localStorage.getItem(MARKET_KEY);
      if (m === 'ERG' || m === 'SigUSD') state.market = m;
    } catch { /* storage optional */ }
    state.hasKey = api.hasApiKey();
    state.needsApiKey = !state.hasKey;
  }
  poll({ force: keyChanged });
  schedulePolling();
}

export function useZc() {
  const [snap, setSnap] = useState(snapshot);
  useEffect(() => {
    listeners.add(setSnap);
    if (listeners.size === 1) startStore();
    setSnap(snapshot());
    return () => {
      listeners.delete(setSnap);
      if (!listeners.size && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    };
  }, []);
  return snap;
}

export const zc = {
  setMarket(m) {
    if (m !== 'ERG' && m !== 'SigUSD') return;
    state.market = m;
    try { window.localStorage.setItem(MARKET_KEY, m); } catch { /* optional */ }
    emit();
  },
  setUnit(u) {
    state.unit = u === 'blocks' ? 'blocks' : 'days';
    setFmtUnit(state.unit);
    try { window.localStorage.setItem(UNIT_KEY, state.unit); } catch { /* optional */ }
    emit();
  },
  notify(text, tone = 'ok') {
    noticeSeq += 1;
    state.notice = { id: noticeSeq, text, tone };
    emit();
  },
  clearNotice() {
    state.notice = null;
    emit();
  },
  openSettings() {
    state.settingsOpen = true;
    emit();
  },
  closeSettings() {
    state.settingsOpen = false;
    emit();
  },
  async refresh() {
    resetQueriedTokens();
    schedulePolling();
    await poll({ force: true });
  },
  ensureTokens(ids) {
    queueTokens(ids);
  },
};

/* ============================================================
   Per-screen live API hooks
   ============================================================ */

/** `GET /sigmafi/zc/markets/{market}/curves` */
export function useCurves(st, market, { coverage = 150, kind = 'all', matchable = true, grid = false, enabled = true } = {}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const covBps = Math.round(coverage * 100);
  useEffect(() => {
    if (!st.connected || !enabled) {
      if (!enabled) { setData(null); setError(null); setLoading(false); }
      return undefined;
    }
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    api.getCurves(market, { coverage: covBps, kind, matchable, grid, signal: ac.signal })
      .then(res => { if (alive) { setData(adaptCurves(res, market)); setError(null); } })
      .catch(e => { if (alive && e?.name !== 'AbortError') setError(e?.message || 'Could not load curves.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, market, covBps, kind, matchable, grid, enabled]);
  return { curves: data, loading, error };
}

/** `GET /sigmafi/zc/markets/{market}/orderbook` */
export function useOrderbook(st, market, { coverage = 150, kind = 'all', matchable = true, grid = false } = {}, { to, around, band } = {}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const covBps = Math.round(coverage * 100);
  useEffect(() => {
    if (!st.connected) return undefined;
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    const params = { coverage: covBps, kind, matchable, grid, signal: ac.signal };
    if (to != null) params.to = Math.max(720, Math.round(to));
    else if (around != null) {
      params.around = Math.max(1, Math.round(around));
      if (band != null) params.band = Math.max(1, Math.round(band));
    }
    api.getOrderbook(market, params)
      .then(res => { if (alive) { setData(adaptOrderbook(res, market, band ?? null, to != null)); setError(null); } })
      .catch(e => { if (alive && e?.name !== 'AbortError') setError(e?.message || 'Could not load order book.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, market, covBps, kind, matchable, grid, to, around, band]);
  return { book: data, loading, error };
}

/** `GET /sigmafi/zc/markets/{market}/asks` */
export function useAsks(st, market, { coverage = 150, kind = 'all', matchable = true, grid = false } = {}, { from, to, sort = 'apr', limit = 100, enabled = true } = {}) {
  const [rawItems, setRawItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [next, setNext] = useState(null);
  const [pendingLeftOut, setPendingLeftOut] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const covBps = Math.round(coverage * 100);
  useEffect(() => {
    if (!st.connected || !enabled) return undefined;
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    api.listAsks(market, { coverage: covBps, kind, matchable, grid, from, to, sort, limit, signal: ac.signal })
      .then(res => {
        if (!alive) return;
        const list = res?.items || [];
        queueTokens(collectTokenIds(list));
        setRawItems(list);
        setTotal(res?.total ?? list.length);
        setNext(res?.next ?? null);
        setPendingLeftOut(res?.pendingLeftOut ?? 0);
        setError(null);
      })
      .catch(e => { if (alive && e?.name !== 'AbortError') setError(e?.message || 'Could not load asks.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, market, covBps, kind, matchable, grid, from, to, sort, limit, enabled]);

  const loadMore = useCallback(async () => {
    if (!next || !st.connected) return;
    setLoading(true);
    try {
      const res = await api.listAsks(market, { coverage: covBps, kind, matchable, grid, from, to, sort, limit, cursor: next });
      const list = res?.items || [];
      queueTokens(collectTokenIds(list));
      setRawItems(prev => [...prev, ...list]);
      setNext(res?.next ?? null);
    } catch (e) {
      setError(e?.message || 'Could not load more asks.');
    } finally {
      setLoading(false);
    }
  }, [next, st.connected, market, covBps, kind, matchable, grid, from, to, sort, limit]);

  const items = rawItems.map(a => adaptAsk(a, st.tokens)).filter(Boolean);
  return { items, total, next, pendingLeftOut, loading, error, loadMore };
}

/** `GET /sigmafi/zc/markets/{market}/offers` */
export function useOffers(st, market, { coverage = 150, kind = 'all', matchable = true, grid = false } = {}, { from, to, sort = 'apr', limit = 100, enabled = true } = {}) {
  const [rawItems, setRawItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [next, setNext] = useState(null);
  const [pendingLeftOut, setPendingLeftOut] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const covBps = Math.round(coverage * 100);
  useEffect(() => {
    if (!st.connected || !enabled) return undefined;
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    api.listOffers(market, { coverage: covBps, kind, matchable, grid, from, to, sort, limit, signal: ac.signal })
      .then(res => {
        if (!alive) return;
        const list = res?.items || [];
        setRawItems(list);
        setTotal(res?.total ?? list.length);
        setNext(res?.next ?? null);
        setPendingLeftOut(res?.pendingLeftOut ?? 0);
        setError(null);
      })
      .catch(e => { if (alive && e?.name !== 'AbortError') setError(e?.message || 'Could not load offers.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, market, covBps, kind, matchable, grid, from, to, sort, limit, enabled]);

  const loadMore = useCallback(async () => {
    if (!next || !st.connected) return;
    setLoading(true);
    try {
      const res = await api.listOffers(market, { coverage: covBps, kind, matchable, grid, from, to, sort, limit, cursor: next });
      const list = res?.items || [];
      setRawItems(prev => [...prev, ...list]);
      setNext(res?.next ?? null);
    } catch (e) {
      setError(e?.message || 'Could not load more offers.');
    } finally {
      setLoading(false);
    }
  }, [next, st.connected, market, covBps, kind, matchable, grid, from, to, sort, limit]);

  const items = rawItems.map(adaptOffer).filter(Boolean);
  return { items, total, next, pendingLeftOut, loading, error, loadMore };
}

/** `GET /sigmafi/zc/markets/{market}/fills` */
export function useFills(st, market, { windowBlocks = 7200, kind = 'all', via, limit = 200, enabled = true } = {}) {
  const [fills, setFills] = useState([]);
  const [status, setStatus] = useState('loading');
  const [indexedTo, setIndexedTo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const fromHeight = st.height > 0 ? Math.max(0, st.height - windowBlocks) : 0;
  // API `kind` takes new | resale | shares (or omitted for all); `resale` on UI includes both resale and shares so we filter client-side when needed.
  const apiKind = kind === 'new' || kind === 'shares' ? kind : undefined;
  useEffect(() => {
    if (!st.connected || !enabled) return undefined;
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    api.listFills(market, { fromHeight, kind: apiKind, via, limit, signal: ac.signal })
      .then(res => {
        if (!alive) return;
        let list = (res?.items || []).map(adaptFill).filter(Boolean);
        if (kind === 'resale') list = list.filter(x => x.kind !== 'new');
        setFills(list);
        setStatus(res?.status || 'ready');
        setIndexedTo(res?.indexedTo ?? null);
        setError(null);
      })
      .catch(e => { if (alive && e?.name !== 'AbortError') setError(e?.message || 'Could not load fills.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, market, fromHeight, apiKind, kind, via, limit, enabled]);
  return { fills, status, indexedTo, loading, error };
}

/** `GET /sigmafi/zc/matches/{id}` */
export function useMatches(st, id) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const lastId = useRef(null);
  useEffect(() => {
    if (!st.connected || !isHex64(id)) { lastId.current = null; setData(null); return undefined; }
    // Keep the previous match list while a 1-block oracle refresh tx is in the mempool,
    // instead of flashing empty (it will re-fetch as soon as the refresh confirms).
    if (st.oracle?.refreshPending && lastId.current === id) return undefined;
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    api.getMatches(id, { signal: ac.signal })
      .then(res => { if (alive) { lastId.current = id; setData(res); setError(null); } })
      .catch(e => { if (alive && e?.name !== 'AbortError') { setData(null); setError(e?.status === 404 ? null : e?.message); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, st.oracle?.refreshPending, id]);
  return { matches: data, loading, error };
}

/** Debounced `POST /sigmafi/zc/simulate` (rate-limited on the client: 5 burst, 1/sec). */
export function useSimulate(st, draft, delayMs = 380) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const key = draft ? JSON.stringify(draft) : '';
  const seqRef = useRef(0);
  const lastKey = useRef('');
  useEffect(() => {
    if (!st.connected || !key) { lastKey.current = ''; setData(null); setError(null); setLoading(false); return undefined; }
    // Keep the previous simulation for the same draft during a transient oracle mempool refresh.
    if (st.oracle?.refreshPending && lastKey.current === key) return undefined;
    const mySeq = ++seqRef.current;
    const ac = new AbortController();
    setLoading(true);
    const t = setTimeout(() => {
      api.simulate(JSON.parse(key), { signal: ac.signal })
        .then(res => {
          if (seqRef.current === mySeq) { lastKey.current = key; setData(res); setError(null); }
        })
        .catch(e => {
          if (seqRef.current !== mySeq || e?.name === 'AbortError') return;
          // 429 rate-limit: keep last simulation result without alarming error
          if (e?.status !== 429) setError(e?.message || 'Simulation failed.');
        })
        .finally(() => {
          if (seqRef.current === mySeq) setLoading(false);
        });
    }, delayMs);
    return () => { clearTimeout(t); ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, st.oracle?.refreshPending, key, delayMs]);
  return { sim: data, loading, error };
}

/** `GET /sigmafi/zc/lookup/{id}` */
export function useLookup(st, id) {
  const [raw, setRaw] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [notFound, setNotFound] = useState(false);
  useEffect(() => {
    if (!st.connected || !isHex64(id)) {
      setRaw(null); setNotFound(false); setError(null); setLoading(false);
      return undefined;
    }
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    setNotFound(false);
    api.lookup(id, { signal: ac.signal })
      .then(res => {
        if (!alive) return;
        queueTokens(collectTokenIds(res));
        setRaw(res);
        setError(null);
        setNotFound(false);
      })
      .catch(e => {
        if (!alive || e?.name === 'AbortError') return;
        setRaw(null);
        if (e?.status === 404) { setNotFound(true); setError(null); }
        else setError(e?.message || 'Lookup failed.');
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, id]);

  // Adapt according to returned type (handling continuations stored in `record.current`)
  let adapted = null;
  if (raw) {
    const rec = raw.record?.current || raw.record;
    const t = raw.type;
    if (t === 'order' || t === 'ask') {
      adapted = rec?.market ? { type: t, ask: adaptAsk(rec, st.tokens), spent: !raw.current && !!raw.spentBy } : { type: t, spent: true, raw: rec };
    } else if (t === 'offer') {
      adapted = rec?.market ? { type: 'offer', offer: adaptOffer(rec), spent: !raw.current && !!raw.spentBy } : { type: 'offer', spent: true, raw: rec };
    } else if (t === 'bond') {
      adapted = { type: 'bond', bond: adaptBond(rec, st.tokens) };
    } else if (t === 'shares') {
      adapted = { type: 'shares', shares: rec };
    } else {
      adapted = { type: t, record: rec };
    }
    adapted.current = raw.current;
    adapted.spentBy = raw.spentBy;
    adapted.successorId = raw.successorId;
    adapted.note = raw.note;
  }
  return { lookup: adapted, raw, loading, error, notFound };
}

/** `GET /sigmafi/zc/search?q=` (requires >= 6 hex chars) */
export function useSearch(st, q) {
  const [hits, setHits] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const trimmed = (q || '').trim().toLowerCase();
  const valid = trimmed.length >= 6 && /^[0-9a-f]+$/.test(trimmed);
  useEffect(() => {
    if (!st.connected || !valid) { setHits([]); setError(null); setLoading(false); return undefined; }
    let alive = true;
    const ac = new AbortController();
    setLoading(true);
    api.search(trimmed, { signal: ac.signal })
      .then(res => { if (alive) { setHits(res?.hits || []); setError(null); } })
      .catch(e => { if (alive && e?.name !== 'AbortError') setError(e?.message || 'Search failed.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; ac.abort(); };
  }, [st.connected, st.revision, st.refreshSeq, trimmed, valid]);
  return { hits, valid, loading, error };
}
