/**
 * LithosDex V2 API client (`/dex/v2/*`).
 *
 * Shares the Lithos Client base URL, API key, remember-key preference and error classes with
 * V1 DEX, SigmaFi, Collateral and Wallet (`../Dex/api`). All raw token and nanoERG amounts
 * cross the wire as decimal strings.
 */
import {
  getBaseUrl,
  setBaseUrl,
  resetBaseUrl,
  getDefaultBaseUrl,
  getApiKey,
  setApiKey,
  hasApiKey,
  getRememberApiKey,
  setRememberApiKey,
  ApiError,
  StateChangedError,
  TxRejectedError,
  outcomeOf,
} from '../Dex/api';

export {
  getBaseUrl,
  setBaseUrl,
  resetBaseUrl,
  getDefaultBaseUrl,
  getApiKey,
  setApiKey,
  hasApiKey,
  getRememberApiKey,
  setRememberApiKey,
  ApiError,
  StateChangedError,
  TxRejectedError,
  outcomeOf,
};

const REFRESH_KEY = 'lithos.dexv2.autoRefresh';
export const DEFAULT_REFRESH_SECONDS = 12;
export const MIN_REFRESH_SECONDS = 3;
export const MAX_REFRESH_SECONDS = 3600;

export function getAutoRefresh() {
  if (typeof window === 'undefined') return DEFAULT_REFRESH_SECONDS;
  try {
    const raw = window.localStorage.getItem(REFRESH_KEY);
    if (raw === null) return DEFAULT_REFRESH_SECONDS;
    if (raw === '0') return 0;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MAX_REFRESH_SECONDS, Math.max(MIN_REFRESH_SECONDS, n));
  } catch {
    return DEFAULT_REFRESH_SECONDS;
  }
}

export function setAutoRefresh(seconds) {
  if (typeof window === 'undefined') return;
  const n = Math.trunc(Number(seconds));
  try {
    if (Number.isFinite(n) && n > 0) {
      window.localStorage.setItem(
        REFRESH_KEY,
        String(Math.min(MAX_REFRESH_SECONDS, Math.max(MIN_REFRESH_SECONDS, n))),
      );
    } else {
      window.localStorage.setItem(REFRESH_KEY, '0');
    }
  } catch {
    /* storage unavailable */
  }
}

function qs(params) {
  if (!params) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

function omitEmpty(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

const enc = (v) => encodeURIComponent(String(v));

const submitted = (promise) =>
  promise.then((r) => {
    if (r?.outcome === 'rejected') throw new TxRejectedError(r);
    return r;
  });

async function req(path, { method = 'GET', query, body, auth = false, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth) {
    const key = getApiKey();
    if (auth && !key) {
      throw new ApiError('API key required for this action. Open client settings to connect.', 401);
    }
    if (key) headers.api_key = key;
  }

  const url = `${getBaseUrl()}${path}${qs(query)}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    const target = getBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
    throw new ApiError(`Cannot reach the Lithos client at ${target}. Is it running?`, 0, String(e));
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }

  if (!res.ok) {
    const msg =
      data?.detail ||
      data?.reason ||
      data?.message ||
      (res.status === 403 ? 'Missing or wrong API key. Check client settings.' : null) ||
      `Request failed (${res.status} ${res.statusText})`;
    if (res.status === 409) throw new StateChangedError(msg, data);
    throw new ApiError(msg, res.status, data);
  }

  if (data === null && text) {
    throw new ApiError('Server returned a non-JSON response.', res.status, text.slice(0, 200));
  }
  return data;
}

/* ============================================================
   Status, pools, history & activity
   ============================================================ */

/** GET /dex/v2/status */
export const getStatus = ({ signal } = {}) => req('/dex/v2/status', { signal });

/** GET /dex/v2/pools */
export const listPools = ({ signal } = {}) => req('/dex/v2/pools', { signal });

/** GET /dex/v2/pools/{poolId} */
export const getPool = (poolId, { signal } = {}) => req(`/dex/v2/pools/${enc(poolId)}`, { signal });

/** GET /dex/v2/pools/{poolId}/price/history */
export const getPoolPriceHistory = (poolId, { range = '1D', bucket, signal } = {}) =>
  req(`/dex/v2/pools/${enc(poolId)}/price/history`, { query: { range, bucket }, signal });

/** GET /dex/v2/pools/{poolId}/activity/recent */
export const getPoolRecentActivity = (poolId, { limit = 25, signal } = {}) =>
  req(`/dex/v2/pools/${enc(poolId)}/activity/recent`, { query: { limit }, signal });

/** GET /dex/v2/market — ErgoDEX AMM and Mew token/token pools on one pair, deepest first. */
export const getMarket = (tokenA, tokenB, { signal } = {}) =>
  req('/dex/v2/market', { query: { tokenA, tokenB }, signal });

/* ============================================================
   Swaps, orders, limit orders, TWAP streams & implicit chained routing
   ============================================================ */

/** POST /dex/v2/swap/check — public swap quote */
export const checkSwap = (body, { signal } = {}) =>
  req('/dex/v2/swap/check', { method: 'POST', body: omitEmpty(body), signal });

/** POST /dex/v2/swap — execute public swap (order-backed by default, or direct: true) */
export const executeSwap = (body) =>
  submitted(req('/dex/v2/swap', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** POST /dex/v2/orders/check — protected single-pair quote */
export const checkOrder = (body, { signal } = {}) =>
  req('/dex/v2/orders/check', { method: 'POST', body: omitEmpty(body), signal });

/** POST /dex/v2/orders — place a protected or public single-pair order */
export const placeOrder = (body) =>
  submitted(req('/dex/v2/orders', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** GET /dex/v2/orders — wallet's orders, limit orders, TWAP streams and chained orders */
export const listOrders = ({ status = 'all', limit = 50, signal } = {}) =>
  req('/dex/v2/orders', { query: { status, limit }, auth: true, signal });

/** POST /dex/v2/orders/{orderId}/{cancel|expire|fallback} */
export const finishOrder = (orderId, operation) =>
  submitted(req(`/dex/v2/orders/${enc(orderId)}/${enc(operation)}`, { method: 'POST', auth: true }));

/** POST /dex/v2/limits/check — plan a protected limit order */
export const checkLimit = (body, { signal } = {}) =>
  req('/dex/v2/limits/check', { method: 'POST', body: omitEmpty(body), signal });

/** POST /dex/v2/limits — place a protected limit order */
export const placeLimit = (body) =>
  submitted(req('/dex/v2/limits', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** POST /dex/v2/streams/check — TWAP stream quote */
export const checkStream = (body, { signal } = {}) =>
  req('/dex/v2/streams/check', { method: 'POST', body: omitEmpty(body), signal });

/** POST /dex/v2/streams — place a TWAP stream order */
export const placeStream = (body) =>
  submitted(req('/dex/v2/streams', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** POST /dex/v2/chains/check — implicit multi-hop / split route quote */
export const checkChain = (body, { signal } = {}) =>
  req('/dex/v2/chains/check', { method: 'POST', body: omitEmpty(body), signal });

/** POST /dex/v2/chains — place an implicit chained order (and companion direct order on split) */
export const placeChain = (body) =>
  submitted(req('/dex/v2/chains', { method: 'POST', auth: true, body: omitEmpty(body) }));

/* ============================================================
   Hub & full-range pool liquidity
   ============================================================ */

/** GET /dex/v2/hub/provisions */
export const listHubProvisions = ({ poolId, signal } = {}) =>
  req('/dex/v2/hub/provisions', { query: { poolId }, auth: true, signal });

/** GET /dex/v2/hub/provisions/{boxId} */
export const getHubProvision = (boxId, { signal } = {}) =>
  req(`/dex/v2/hub/provisions/${enc(boxId)}`, { signal });

/** POST /dex/v2/hub/{operation}/check */
export const checkHubOp = (operation, body, { signal } = {}) =>
  req(`/dex/v2/hub/${enc(operation)}/check`, { method: 'POST', body: omitEmpty(body), signal });

/** POST /dex/v2/hub/{deposit|resize|claim|redeem|flush|refresh|refresh-vault|refresh-provision} */
export const executeHubOp = (operation, body) =>
  submitted(req(`/dex/v2/hub/${enc(operation)}`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/* ============================================================
   CL positions & mints
   ============================================================ */

/** GET /dex/v2/positions */
export const listPositions = ({ poolId, signal } = {}) =>
  req('/dex/v2/positions', { query: { poolId }, auth: true, signal });

/** GET /dex/v2/positions/lookup/{id} */
export const lookupPosition = (id, { signal } = {}) =>
  req(`/dex/v2/positions/lookup/${enc(id)}`, { signal });

/** POST /dex/v2/positions/mint */
export const fundPositionMint = (body) =>
  submitted(req('/dex/v2/positions/mint', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** POST /dex/v2/positions/mint/{requestId}/execute */
export const executePositionMint = (requestId) =>
  submitted(req(`/dex/v2/positions/mint/${enc(requestId)}/execute`, { method: 'POST', auth: true }));

/** POST /dex/v2/positions/mint/{requestId}/refund */
export const refundPositionMint = (requestId) =>
  submitted(req(`/dex/v2/positions/mint/${enc(requestId)}/refund`, { method: 'POST', auth: true }));

/** POST /dex/v2/positions/{positionId}/{resize|configure|sweep|exit|refresh} */
export const executePositionOp = (positionId, operation, body = {}) =>
  submitted(req(`/dex/v2/positions/${enc(positionId)}/${enc(operation)}`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/* ============================================================
   Pool creation
   ============================================================ */

/** POST /dex/v2/pools/create/check */
export const checkCreatePool = (body, { signal } = {}) =>
  req('/dex/v2/pools/create/check', { method: 'POST', body: omitEmpty(body), signal });

/** POST /dex/v2/pools/create */
export const createPool = (body) =>
  submitted(req('/dex/v2/pools/create', { method: 'POST', auth: true, body: omitEmpty(body) }));

/* ============================================================
   Rollup fee auctions
   ============================================================ */

/** GET /dex/v2/auctions */
export const listAuctions = ({ signal } = {}) => req('/dex/v2/auctions', { signal });

/** POST /dex/v2/auctions/buy/check */
export const checkBuyAuctions = (boxIds, { signal } = {}) =>
  req('/dex/v2/auctions/buy/check', { method: 'POST', body: { boxIds }, signal });

/** POST /dex/v2/auctions/buy */
export const buyAuctions = ({ boxIds, maxCostNanoErg }) =>
  submitted(req('/dex/v2/auctions/buy', { method: 'POST', auth: true, body: omitEmpty({ boxIds, maxCostNanoErg }) }));

/* ============================================================
   Wallet & tokens
   ============================================================ */

export const getWalletBalances = ({ signal } = {}) => req('/wallet/balances', { auth: true, signal });
export const getVerifiedTokens = ({ signal } = {}) => req('/wallet/tokens/verified', { signal });
export const getInfo = ({ signal } = {}) => req('/info', { signal });
