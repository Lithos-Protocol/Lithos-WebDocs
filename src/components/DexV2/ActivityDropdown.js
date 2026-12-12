import React, { useEffect, useMemo, useState } from 'react';
import * as api from './api';
import { Icon } from './ui';
import { big, decimalsOf, fmtAge, fmtRaw, shortId } from './math';
import s from './dexv2.module.css';

const KIND_LABEL = {
  SWAP: 'Swap',
  DEPOSIT: 'Deposit',
  REDEEM: 'Redeem',
  RESIZE: 'Resize',
  FLUSH: 'Flush',
  MINT: 'Mint',
  SWEEP: 'Sweep',
  CONFIGURE: 'Config',
  EXIT: 'Exit',
};

const VIA_LABEL = {
  PROTECTED: 'Protected',
  PUBLIC_ORDER: 'Public',
  DIRECT: 'Direct',
  STREAM: 'TWAP / Limit',
  LIMIT: 'Limit',
  CHAIN: 'Routed',
  COW: 'CoW',
  ARB: 'Arb',
};

function describeRow(ev, pool, tokens) {
  const tx = tokens?.[pool?.tokenX] ?? { tokenId: pool?.tokenX, ticker: shortId(pool?.tokenX, 4, 2), decimals: 0 };
  const ty = tokens?.[pool?.tokenY] ?? { tokenId: pool?.tokenY, ticker: shortId(pool?.tokenY, 4, 2), decimals: 0 };

  if (ev.type === 'SWAP') {
    const tIn = tokens?.[ev.tokenIn] ?? (ev.tokenIn === pool?.tokenX ? tx : ty);
    const tOut = tokens?.[ev.tokenOut] ?? (ev.tokenOut === pool?.tokenX ? tx : ty);
    const inStr = fmtRaw(ev.amountIn, decimalsOf(tIn));
    const outStr = fmtRaw(ev.amountOut, decimalsOf(tOut));
    const tone = ev.tokenIn === pool?.tokenX ? 'xIn' : 'yIn';
    return {
      line: `${inStr} ${tIn.ticker} → ${outStr} ${tOut.ticker}`,
      tone,
    };
  }
  const ax = fmtRaw(ev.amountX ?? 0, decimalsOf(tx));
  const ay = fmtRaw(ev.amountY ?? 0, decimalsOf(ty));
  if (ev.type === 'FLUSH') {
    return { line: `${ax} ${tx.ticker} · ${ay} ${ty.ticker} → vault`, tone: 'neutral' };
  }
  if (ev.type === 'SWEEP') {
    return { line: `Swept ${ax} ${tx.ticker} · ${ay} ${ty.ticker}`, tone: 'neutral' };
  }
  if (ev.type === 'CONFIGURE') {
    return { line: 'Updated range & fees', tone: 'neutral' };
  }
  const shrinking = ev.type === 'REDEEM' || ev.type === 'EXIT' || (ev.type === 'RESIZE' && big(ev.shares) < 0n);
  const sign = shrinking ? '−' : '+';
  return { line: `${sign}${ax} ${tx.ticker} · ${sign}${ay} ${ty.ticker}`, tone: 'neutral' };
}

/**
 * Collapsible recent activity feed for a pool (Swap page & Pool detail page).
 * Collapsed by default so it stays out of the way until opened, with V1's flush filter,
 * mempool/confirmed status, and own-fill highlighting.
 */
export default function ActivityDropdown({ pool, st, defaultOpen = false, label }) {
  const [open, setOpen] = useState(defaultOpen);
  const [activity, setActivity] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [showFlushes, setShowFlushes] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const poolId = pool?.poolId;

  useEffect(() => {
    if (!poolId) {
      setActivity(null);
      return undefined;
    }
    let alive = true;
    const load = () => {
      setLoading(true);
      api
        .getPoolRecentActivity(poolId, { limit: 25 })
        .then((res) => {
          if (!alive) return;
          setActivity(res?.activity || []);
          setError(null);
        })
        .catch((e) => {
          if (!alive) return;
          if (e?.status === 404) {
            setError('Activity is kept for the hub and the deepest pools only, and this pool is not one.');
          } else if (e?.status === 503) {
            setError('The client is still reading this pool. Activity appears within a minute.');
          } else {
            setError(e?.message || 'Could not load activity.');
          }
          setActivity([]);
        })
        .finally(() => {
          if (alive) {
            setLoading(false);
            setNow(Date.now());
          }
        });
    };
    load();
    if (!open) return () => { alive = false; };
    const id = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [poolId, pool?.poolBoxId, st.height, open]);

  const ownTxIds = useMemo(() => {
    const set = new Set();
    for (const o of st.orders || []) {
      if (o.fillTxId) set.add(o.fillTxId);
      if (o.placementTxId) set.add(o.placementTxId);
    }
    return set;
  }, [st.orders]);

  const ownOrderIds = useMemo(() => new Set((st.orders || []).map((o) => o.orderId)), [st.orders]);

  if (!pool) return null;

  const list = activity || [];
  const flushCount = list.filter((a) => a.type === 'FLUSH').length;
  const rows = list.filter((a) => showFlushes || a.type !== 'FLUSH');
  const txTok = st.tokens?.[pool.tokenX]?.ticker ?? shortId(pool.tokenX, 4, 2);
  const tyTok = st.tokens?.[pool.tokenY]?.ticker ?? shortId(pool.tokenY, 4, 2);

  return (
    <section className={s.actPanel} aria-label="Recent pool activity">
      <div className={s.actBar}>
        <button
          type="button"
          className={s.actToggle}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className={s.actTitle}>
            <Icon name="activity" size={14} />
            <strong>{label || 'Recent activity'}</strong>
            <small>{txTok}/{tyTok}</small>
            {activity !== null && <em className={s.actCount}>{rows.length}</em>}
          </span>
          <Icon name="down" size={15} className={s.actChev} />
        </button>

        {open && flushCount > 0 && (
          <button
            type="button"
            className={`${s.filterChipSm} ${showFlushes ? s.filterChipSmOn : ''}`}
            onClick={() => setShowFlushes((v) => !v)}
          >
            {showFlushes ? 'Hide flushes' : `Show ${flushCount} flush${flushCount === 1 ? '' : 'es'}`}
          </button>
        )}
      </div>

      <div className={`${s.collapse} ${open ? s.open : ''}`}>
        <div>
          <div className={s.actBody}>
            {loading && activity === null ? (
              <div className={s.actEmpty}>Loading recent activity…</div>
            ) : error ? (
              <div className={s.actEmpty}>{error}</div>
            ) : rows.length === 0 ? (
              <div className={s.actEmpty}>
                {list.length > 0 ? 'Only fee flushes in this window.' : 'No recent pool activity yet.'}
              </div>
            ) : (
              <ul className={s.actList}>
                {rows.map((ev, i) => {
                  const d = describeRow(ev, pool, st.tokens);
                  const isOwn = ownTxIds.has(ev.txId) || (ev.orderBoxId && ownOrderIds.has(ev.orderBoxId));
                  const isMempool = ev.status === 'MEMPOOL';
                  const isProtVia =
                    ev.via === 'PROTECTED' || ev.via === 'STREAM' || ev.via === 'LIMIT' || ev.via === 'CHAIN' || ev.via === 'COW';
                  return (
                    <li
                      key={`${ev.txId || 'ev'}-${i}`}
                      className={`${s.actRow} ${isOwn ? s.actRowOwn : ''}`}
                      style={{ '--i': Math.min(i, 10) }}
                      title={isOwn ? 'Your transaction' : ev.txId}
                    >
                      <span className={s.actTx}>{ev.txId ? ev.txId.slice(0, 7) : '—'}</span>
                      <span className={s.actBadges}>
                        <span className={`${s.actKind} ${s[`ak_${ev.type}`] || ''}`}>
                          {KIND_LABEL[ev.type] ?? ev.type}
                        </span>
                        {ev.via && ev.via !== 'UNKNOWN' && (
                          <span className={`${s.actVia} ${isProtVia ? s.actViaProt : ''}`}>
                            {VIA_LABEL[ev.via] ?? ev.via}
                          </span>
                        )}
                      </span>
                      <span className={`${s.actAmt} ${d.tone === 'xIn' ? s.actAmtX : d.tone === 'yIn' ? s.actAmtY : ''}`}>
                        {d.line}
                      </span>
                      {isMempool ? (
                        <span className={s.actMempool}>Unconfirmed</span>
                      ) : (
                        <span className={s.actHeight}>#{ev.height?.toLocaleString('en-US') ?? '—'}</span>
                      )}
                      <span className={s.actAge}>{isMempool ? '—' : fmtAge(ev.timestamp, now)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
