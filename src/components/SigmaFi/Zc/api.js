/**
 * SigmaFi ZC Standard API client (`/sigmafi/zc/*`).
 *
 * Shares the Lithos Client base URL and API key with LithosDex, Collateral, Wallet and Extensions
 * (`../../Dex/api`). Reads and open `/check` quotes work without a key and opportunistically attach
 * the `api_key` header when configured (so public reads populate `mine`/`borrowedByMe` and open
 * `/check` quotes use the authenticated preview pool and identify wallet outputs). Wallet-reading
 * `/check` quotes, portfolio, activity and every write that signs require the `api_key` header.
 *
 * All raw amounts cross the wire as decimal strings (nanoERG for ERG, raw cents for SigUSD, raw
 * token units). Yields and ratios cross as integer basis points.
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
} from '../../Dex/api';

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

const REFRESH_KEY = 'lithos.sigmafi.zc.autoRefresh';
export const DEFAULT_REFRESH_SECONDS = 20;
export const MIN_REFRESH_SECONDS = 5;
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
      window.localStorage.setItem(REFRESH_KEY, String(Math.min(MAX_REFRESH_SECONDS, Math.max(MIN_REFRESH_SECONDS, n))));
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
    if (v !== undefined) out[k] = v;
  }
  return out;
}

const submitted = promise =>
  promise.then(r => {
    if (r?.outcome === 'rejected') throw new TxRejectedError(r);
    return r;
  });

async function req(path, { method = 'GET', query, body, auth = false, optionalAuth = false, allowNotModified = false, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth || optionalAuth) {
    const key = getApiKey();
    if (auth && !key) throw new ApiError('API key required. Add one under Settings.', 401);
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

  if (res.status === 304 && allowNotModified) {
    return { notModified: true };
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
      (res.status === 403 ? 'Missing or wrong API key. Check Settings.' : null) ||
      (res.status === 429 ? 'Too many quotes, simulations, or heavy reads at once. Wait a moment and try again.' : null) ||
      `Request failed (${res.status} ${res.statusText})`;
    if (res.status === 409) throw new StateChangedError(msg, data);
    throw new ApiError(msg, res.status, data);
  }

  if (data === null && text) {
    throw new ApiError('Server returned a non-JSON response.', res.status, text.slice(0, 200));
  }
  return data;
}

const enc = v => encodeURIComponent(String(v));

/* ============================================================
   Reads (14 endpoints)
   ============================================================ */

/** 1. GET /sigmafi/zc/info */
export const getInfo = ({ ifRevision, signal } = {}) =>
  req('/sigmafi/zc/info', { query: { ifRevision }, allowNotModified: ifRevision != null, signal });

/** 2. GET /sigmafi/zc/markets/{market}/asks */
export const listAsks = (market, { coverage, kind, matchable, grid, from, to, sort, cursor, limit, ifRevision, signal } = {}) =>
  req(`/sigmafi/zc/markets/${enc(market)}/asks`, {
    query: { coverage, kind, matchable, grid, from, to, sort, cursor, limit, ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 3. GET /sigmafi/zc/markets/{market}/offers */
export const listOffers = (market, { coverage, kind, matchable, grid, from, to, sort, cursor, limit, ifRevision, signal } = {}) =>
  req(`/sigmafi/zc/markets/${enc(market)}/offers`, {
    query: { coverage, kind, matchable, grid, from, to, sort, cursor, limit, ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 4. GET /sigmafi/zc/markets/{market}/curves */
export const getCurves = (market, { coverage, kind, matchable, grid, ifRevision, signal } = {}) =>
  req(`/sigmafi/zc/markets/${enc(market)}/curves`, {
    query: { coverage, kind, matchable, grid, ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 5. GET /sigmafi/zc/markets/{market}/orderbook */
export const getOrderbook = (market, { coverage, kind, matchable, grid, to, around, band, ifRevision, signal } = {}) =>
  req(`/sigmafi/zc/markets/${enc(market)}/orderbook`, {
    query: { coverage, kind, matchable, grid, to, around, band, ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 6. GET /sigmafi/zc/matches/{id} */
export const getMatches = (id, { ifRevision, signal } = {}) =>
  req(`/sigmafi/zc/matches/${enc(id)}`, {
    query: { ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 7. POST /sigmafi/zc/simulate */
export const simulate = (draft, { ifRevision, signal } = {}) =>
  req('/sigmafi/zc/simulate', {
    method: 'POST',
    query: { ifRevision },
    body: { draft },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 8. GET /sigmafi/zc/markets/{market}/fills */
export const listFills = (market, { fromHeight, kind, via, cursor, limit, signal } = {}) =>
  req(`/sigmafi/zc/markets/${enc(market)}/fills`, {
    query: { fromHeight, kind, via, cursor, limit },
    signal,
  });

/** 9. GET /sigmafi/zc/auctions */
export const listAuctions = ({ market, ifRevision, signal } = {}) =>
  req('/sigmafi/zc/auctions', {
    query: { market, ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 10. GET /sigmafi/zc/lookup/{id} */
export const lookup = (id, { ifRevision, signal } = {}) =>
  req(`/sigmafi/zc/lookup/${enc(id)}`, {
    query: { ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 11. GET /sigmafi/zc/search */
export const search = (q, { ifRevision, signal } = {}) =>
  req('/sigmafi/zc/search', {
    query: { q, ifRevision },
    optionalAuth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 12. POST /sigmafi/zc/assets */
export const lookupAssets = (tokenIds, { signal } = {}) =>
  req('/sigmafi/zc/assets', { method: 'POST', body: { tokenIds }, optionalAuth: true, signal });

/** 13. GET /sigmafi/zc/portfolio (API key) */
export const getPortfolio = ({ ifRevision, signal } = {}) =>
  req('/sigmafi/zc/portfolio', {
    query: { ifRevision },
    auth: true,
    allowNotModified: ifRevision != null,
    signal,
  });

/** 14. GET /sigmafi/zc/activity (API key) */
export const listActivity = ({ cursor, limit, signal } = {}) =>
  req('/sigmafi/zc/activity', { query: { cursor, limit }, auth: true, signal });

/* ============================================================
   Token metadata helpers (existing Lithos Client endpoints)
   ============================================================ */

/** POST /dex/provisions/nft — identifies LithosDex provision NFTs and their pool/liquidity/fees. */
export const lookupProvisionNfts = (tokenIds, { signal } = {}) =>
  req('/dex/provisions/nft', { method: 'POST', body: { tokenIds }, signal });

/** GET /wallet/tokens/verified — verified token tickers and decimals. */
export const getVerifiedTokens = ({ signal } = {}) =>
  req('/wallet/tokens/verified', { signal });

/* ============================================================
   Writes (19 endpoints + 19 /check twins)
   ============================================================ */

/** 1. Orders */
export const checkCreateOrder = body =>
  req('/sigmafi/zc/orders/check', { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const createOrder = body =>
  submitted(req('/sigmafi/zc/orders', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 2. Offers */
export const checkCreateOffer = body =>
  req('/sigmafi/zc/offers/check', { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const createOffer = body =>
  submitted(req('/sigmafi/zc/offers', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 3. Asks */
export const checkCreateAsk = body =>
  req('/sigmafi/zc/asks/check', { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const createAsk = body =>
  submitted(req('/sigmafi/zc/asks', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 4. Lots */
export const checkCreateLot = body =>
  req('/sigmafi/zc/lots/check', { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const createLot = body =>
  submitted(req('/sigmafi/zc/lots', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 5. Fractionalize */
export const checkFractionalize = (assetId, body = {}) =>
  req(`/sigmafi/zc/bonds/${enc(assetId)}/fractionalize/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const fractionalize = (assetId, body = {}) =>
  submitted(req(`/sigmafi/zc/bonds/${enc(assetId)}/fractionalize`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 6. Fill order */
export const checkFillOrder = (boxId, body = {}) =>
  req(`/sigmafi/zc/orders/${enc(boxId)}/fill/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const fillOrder = (boxId, body = {}) =>
  submitted(req(`/sigmafi/zc/orders/${enc(boxId)}/fill`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 7. Buy ask */
export const checkBuyAsk = (boxId, body = {}) =>
  req(`/sigmafi/zc/asks/${enc(boxId)}/buy/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const buyAsk = (boxId, body = {}) =>
  submitted(req(`/sigmafi/zc/asks/${enc(boxId)}/buy`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 8. Buy lot */
export const checkBuyLot = (boxId, body = {}) =>
  req(`/sigmafi/zc/lots/${enc(boxId)}/buy/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const buyLot = (boxId, body = {}) =>
  submitted(req(`/sigmafi/zc/lots/${enc(boxId)}/buy`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 9. Buy vault */
export const checkBuyVault = (boxId, body = {}) =>
  req(`/sigmafi/zc/vaults/${enc(boxId)}/buy/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const buyVault = (boxId, body = {}) =>
  submitted(req(`/sigmafi/zc/vaults/${enc(boxId)}/buy`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 10. Pull vault */
export const checkPullVault = (boxId, body = {}) =>
  req(`/sigmafi/zc/vaults/${enc(boxId)}/pull/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const pullVault = (boxId, body = {}) =>
  submitted(req(`/sigmafi/zc/vaults/${enc(boxId)}/pull`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 11. Repay bond */
export const checkRepay = (assetId, body = {}) =>
  req(`/sigmafi/zc/bonds/${enc(assetId)}/repay/check`, { method: 'POST', auth: true, body: omitEmpty(body) });
export const repay = (assetId, body = {}) =>
  submitted(req(`/sigmafi/zc/bonds/${enc(assetId)}/repay`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 12. Recollateralize bond */
export const checkRecollateralize = (assetId, body = {}) =>
  req(`/sigmafi/zc/bonds/${enc(assetId)}/recollateralize/check`, { method: 'POST', auth: true, body: omitEmpty(body) });
export const recollateralize = (assetId, body = {}) =>
  submitted(req(`/sigmafi/zc/bonds/${enc(assetId)}/recollateralize`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 13. Liquidate bond */
export const checkLiquidate = (assetId, body = {}) =>
  req(`/sigmafi/zc/bonds/${enc(assetId)}/liquidate/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const liquidate = (assetId, body = {}) =>
  submitted(req(`/sigmafi/zc/bonds/${enc(assetId)}/liquidate`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 14. Extinguish bond (borrower direct close) */
export const checkExtinguish = (assetId, body = {}) =>
  req(`/sigmafi/zc/bonds/${enc(assetId)}/extinguish/check`, { method: 'POST', auth: true, body: omitEmpty(body) });
export const extinguish = (assetId, body = {}) =>
  submitted(req(`/sigmafi/zc/bonds/${enc(assetId)}/extinguish`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 15. Claim */
export const checkClaim = (tokenId, body = {}) =>
  req(`/sigmafi/zc/claims/${enc(tokenId)}/check`, { method: 'POST', auth: true, body: omitEmpty(body) });
export const claim = (tokenId, body = {}) =>
  submitted(req(`/sigmafi/zc/claims/${enc(tokenId)}`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 16. Create wrap */
export const checkCreateWrap = body =>
  req('/sigmafi/zc/wraps/check', { method: 'POST', auth: true, body: omitEmpty(body) });
export const createWrap = body =>
  submitted(req('/sigmafi/zc/wraps', { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 17. Run mint (share mint or wrap mint) */
export const checkMint = (boxId, body = {}) =>
  req(`/sigmafi/zc/mints/${enc(boxId)}/check`, { method: 'POST', optionalAuth: true, body: omitEmpty(body) });
export const mint = (boxId, body = {}) =>
  submitted(req(`/sigmafi/zc/mints/${enc(boxId)}`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 18. Unwrap */
export const checkUnwrap = (receiptId, body = {}) =>
  req(`/sigmafi/zc/wraps/${enc(receiptId)}/unwrap/check`, { method: 'POST', auth: true, body: omitEmpty(body) });
export const unwrap = (receiptId, body = {}) =>
  submitted(req(`/sigmafi/zc/wraps/${enc(receiptId)}/unwrap`, { method: 'POST', auth: true, body: omitEmpty(body) }));

/** 19. Cancel box */
export const checkCancel = boxId =>
  req(`/sigmafi/zc/boxes/${enc(boxId)}/cancel/check`, { method: 'POST', auth: true });
export const cancel = boxId =>
  submitted(req(`/sigmafi/zc/boxes/${enc(boxId)}/cancel`, { method: 'POST', auth: true }));
