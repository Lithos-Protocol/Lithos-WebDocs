import React, { useEffect, useMemo, useState } from 'react';
import * as api from './api';
import { dx } from './store';
import { Icon, PairIcons, Pager, usePaged } from './ui';
import { againstQuote, readQuotes } from './quotes';
import { big, blocksToTime, decimalsOf, fmtNanoErg, fmtPct, fmtPrice, fmtRaw, MIN_FEE_NANO, shortId, toNum } from './math';
import s from './dexv2.module.css';

const STEPS = ['Placed', 'Confirmed', 'Filled'];
const STEP_OF = { pending: 1, open: 2, filling: 2, filled: 3, cancelled: 0, expired: 0 };

function limitRateText(o, tokIn, tokOut) {
  const inNum = toNum(o.amountIn, decimalsOf(tokIn));
  const outNum = toNum(o.minOutput, decimalsOf(tokOut));
  if (!(inNum > 0) || !(outNum > 0)) return '';
  return `@ ${fmtPrice(outNum / inNum)} ${tokOut.ticker}/${tokIn.ticker}`;
}

function expiryHint(o, height) {
  if (!o.expiryHeight || !height || o.expiryHeight <= height) return '';
  return ` · exp ${blocksToTime(o.expiryHeight - height)}`;
}

/** What each live stream's next chunk would get now, by order ID, for the 10 newest. Quoted again each block. */
function useChunkQuotes(orders, height) {
  const [quotes, setQuotes] = useState({});
  const streams = orders
    .filter((o) => o.orderKind === 'stream' && (o.status === 'open' || o.status === 'filling') && big(o.chunkIn) > 0n)
    .slice(0, 10);
  const key = streams.map((o) => o.orderId).join();
  useEffect(() => {
    if (!streams.length) return undefined;
    const ac = new AbortController();
    streams.forEach((o) => {
      api
        .checkStream(
          {
            tokenIn: o.tokenIn,
            tokenOut: o.tokenOut,
            amountIn: String(o.chunkIn),
            minOutput: o.tokenOut === 'ERG' ? String(MIN_FEE_NANO) : '1',
            chunks: 1,
            venues: o.venues,
          },
          { signal: ac.signal },
        )
        .then((plan) => setQuotes((q) => ({ ...q, [o.orderId]: plan.estimatedChunkOut })))
        .catch(() => {});
    });
    return () => ac.abort();
  }, [key, height]);
  return quotes;
}

function statusText(o, tokIn, tokOut, height, tokens, chunkQuote) {
  const decIn = decimalsOf(tokIn);
  const decOut = decimalsOf(tokOut);

  if (o.orderKind === 'limit') {
    const rate = limitRateText(o, tokIn, tokOut);
    const totalIn = big(o.amountIn);
    const leftIn = o.amountLeft != null ? big(o.amountLeft) : o.status === 'filled' ? 0n : totalIn;
    const filledIn = totalIn > leftIn ? totalIn - leftIn : 0n;
    const pct = totalIn > 0n ? Math.min(100, Math.round((Number(filledIn) / Number(totalIn)) * 100)) : 0;
    const recv = big(o.filledAmountOut) > 0n ? ` · ${fmtRaw(o.filledAmountOut, decOut)} ${tokOut.ticker} received` : '';

    if (o.status === 'pending') return `Confirming limit ${rate}`;
    if (o.status === 'open' || o.status === 'filling') {
      const wait =
        o.nextFillHeight && height && o.nextFillHeight > height
          ? ` · next at #${o.nextFillHeight.toLocaleString('en-US')}`
          : '';
      if (filledIn > 0n) {
        return `${pct}% filled (${fmtRaw(leftIn, decIn)} ${tokIn.ticker} left)${recv} · ${rate}${wait}`;
      }
      return `Resting ${rate} · min fill ${fmtRaw(o.minFill || o.amountIn, decIn)} ${tokIn.ticker}${wait}${expiryHint(o, height)}`;
    }
    if (o.status === 'filled') {
      const out = big(o.filledAmountOut) > 0n ? o.filledAmountOut : o.minOutput;
      return `Limit filled · Received ${fmtRaw(out, decOut)} ${tokOut.ticker}`;
    }
    if (o.status === 'expired') {
      return `Expired with ${fmtRaw(leftIn, decIn)} ${tokIn.ticker} left · return funds`;
    }
    return filledIn > 0n
      ? `Cancelled at ${pct}% filled${recv} · remaining returned`
      : 'Cancelled · funds returned';
  }

  if (o.orderKind === 'stream') {
    const total = o.chunksTotal || 1;
    const left = o.chunksLeft ?? 0;
    const filled = Math.max(0, total - left);
    const recv = big(o.filledAmountOut) > 0n ? ` · ${fmtRaw(o.filledAmountOut, decOut)} ${tokOut.ticker} received` : '';
    if (o.status === 'pending') return `Confirming TWAP · ${total} chunks`;
    if (o.status === 'open' || o.status === 'filling') {
      const underFloor = chunkQuote != null && big(chunkQuote) < big(o.chunkMinOut);
      const wait = underFloor
        ? ` · waiting on its floor, ${fmtRaw(chunkQuote, decOut)} of ${fmtRaw(o.chunkMinOut, decOut)} ${tokOut.ticker} a chunk`
        : o.nextFillHeight && height && o.nextFillHeight > height
          ? ` · next at #${o.nextFillHeight.toLocaleString('en-US')}`
          : ' · waiting for Lithos block';
      return `${filled}/${total} chunks filled${recv}${wait}`;
    }
    if (o.status === 'filled') return `Completed ${total}/${total} chunks · ${fmtRaw(o.filledAmountOut, decOut)} ${tokOut.ticker}`;
    if (o.status === 'expired') return `Expired with ${left} chunks left · return funds`;
    return `Cancelled after ${filled}/${total} chunks · remaining returned`;
  }

  const chainVia =
    o.orderKind === 'chain' && Array.isArray(o.path) && o.path.length > 2
      ? ` · via ${o.path
          .slice(1, -1)
          .map((id) => tokens?.[id]?.ticker ?? shortId(id, 4, 2))
          .join(' → ')}`
      : '';

  if (o.status === 'pending') return `Confirming order${chainVia}`;
  if (o.status === 'open' || o.status === 'filling') {
    if (o.orderKind === 'chain' && o.currentHop > 0) {
      return `Settling hop ${o.currentHop + 1} of ${o.totalHops}${chainVia}`;
    }
    return (
      (o.mode === 'protected' ? 'Waiting for a Lithos block' : 'Waiting for the next block') +
      chainVia +
      expiryHint(o, height)
    );
  }
  if (o.status === 'filled') {
    const out = big(o.filledAmountOut) > 0n ? o.filledAmountOut : o.expectedOut;
    return `Received ${fmtRaw(out, decOut)} ${tokOut.ticker}${chainVia}`;
  }
  if (o.status === 'expired') return 'Expired · return funds to wallet';
  return 'Cancelled · funds returned';
}

/** The quote an order was placed at, beside how its fill compares. Empty without a saved quote. */
function QuoteLine({ o, quote, tokOut }) {
  const r = againstQuote(o, quote);
  if (!r) return null;
  const same = Math.abs(r.change) < 0.00005;
  return (
    <small className={s.quoteLine}>
      Quoted {fmtRaw(r.quotedRaw, decimalsOf(tokOut))} {tokOut.ticker}
      {r.whole ? '' : ' for the filled part'} ·{' '}
      <b className={same ? '' : r.change > 0 ? s.good : s.bad}>
        {same ? 'as quoted' : `${fmtPct(Math.abs(r.change), 2)} ${r.change > 0 ? 'better' : 'worse'}`}
      </b>
    </small>
  );
}

/**
 * Live wallet orders, limit orders, TWAP streams, and implicit chained orders.
 * Shown only while the wallet has orders (or recent session orders).
 */
export default function Orders({ st }) {
  const [busyId, setBusyId] = useState(null);
  const [filter, setFilter] = useState('all'); // 'all' | 'active' | 'limit' | 'stream' | 'done'
  const orders = st.orders || [];
  const chunkQuotes = useChunkQuotes(orders, st.height);
  const quotes = useMemo(() => readQuotes(), [orders]);

  const isLiveStatus = (o) => o.status === 'pending' || o.status === 'open' || o.status === 'filling';

  const counts = useMemo(() => {
    let active = 0;
    let limit = 0;
    let stream = 0;
    let done = 0;
    for (const o of orders) {
      if (isLiveStatus(o)) active += 1;
      else done += 1;
      if (o.orderKind === 'limit') limit += 1;
      if (o.orderKind === 'stream') stream += 1;
    }
    return { active, limit, stream, done };
  }, [orders]);

  const filtered = useMemo(() => {
    if (filter === 'active') return orders.filter(isLiveStatus);
    if (filter === 'limit') return orders.filter((o) => o.orderKind === 'limit');
    if (filter === 'stream') return orders.filter((o) => o.orderKind === 'stream');
    if (filter === 'done') return orders.filter((o) => !isLiveStatus(o));
    return orders;
  }, [orders, filter]);

  const { rows, page, pages, setPage } = usePaged(filtered, 10, filter);
  if (!orders.length) return null;

  const exitFee = `${fmtNanoErg(st.params.chainExitFeeErg)} ERG`;
  const hasClearable = orders.some((o) => o.status === 'filled' || o.status === 'cancelled');
  const showFilters = orders.length > 2 && (counts.limit > 0 || counts.stream > 0 || (counts.active > 0 && counts.done > 0));

  const runOp = async (o, op) => {
    setBusyId(`${o.orderId}:${op}`);
    try {
      const res = await api.finishOrder(o.orderId, op);
      const label =
        op === 'cancel'
          ? o.orderKind === 'limit'
            ? 'Limit order cancelled'
            : 'Order cancelled'
          : op === 'expire'
            ? 'Funds returned'
            : 'Order filled publicly';
      const sub =
        op === 'cancel' && o.exitFeeApplies
          ? `Tx ${shortId(res.txId)} · ${exitFee} mid-route exit fee applied.`
          : `Tx ${shortId(res.txId)}`;
      dx.notify(label, sub, op === 'fallback' ? 'good' : 'plain');
      await dx.refresh();
    } catch (e) {
      dx.notify(`Could not ${op} order`, e?.message || 'Transaction failed.', 'bad');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className={s.ordersPanel} aria-label="Your orders" id="dx-orders">
      <div className={s.panelHead}>
        <div className={s.ordersHeadLeft}>
          <h3>Your orders</h3>
          {showFilters && (
            <div className={s.orderFilters} role="group" aria-label="Filter orders">
              {[
                ['all', `All (${orders.length})`],
                ...(counts.active > 0 ? [['active', `Active (${counts.active})`]] : []),
                ...(counts.limit > 0 ? [['limit', `Limit (${counts.limit})`]] : []),
                ...(counts.stream > 0 ? [['stream', `TWAP (${counts.stream})`]] : []),
                ...(counts.done > 0 ? [['done', `Done (${counts.done})`]] : []),
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`${s.filterChipSm} ${filter === id ? s.filterChipSmOn : ''}`}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
        {hasClearable && (
          <button type="button" className={s.quiet} onClick={dx.clearFinishedOrders}>
            Clear finished
          </button>
        )}
      </div>
      <ul>
        {rows.map((o, i) => {
          const tokIn = st.tokens?.[o.tokenIn] ?? { tokenId: o.tokenIn, ticker: shortId(o.tokenIn, 4, 2), decimals: 0 };
          const tokOut = st.tokens?.[o.tokenOut] ?? { tokenId: o.tokenOut, ticker: shortId(o.tokenOut, 4, 2), decimals: 0 };
          const isStream = o.orderKind === 'stream';
          const isLimit = o.orderKind === 'limit';
          const isLive = isLiveStatus(o);
          const isExpired = o.status === 'expired' || (isLive && o.expiryHeight && st.height >= o.expiryHeight);
          const canFallback =
            o.orderKind === 'order' &&
            isLive &&
            !isExpired &&
            o.fallbackHeight > 0 &&
            st.height >= o.fallbackHeight;
          const at = STEP_OF[o.status] ?? 0;

          const streamPct =
            isStream && o.chunksTotal > 0 ? Math.round(((o.chunksTotal - (o.chunksLeft ?? 0)) / o.chunksTotal) * 100) : 0;

          const limitTotalIn = big(o.amountIn);
          const limitLeftIn = o.amountLeft != null ? big(o.amountLeft) : o.status === 'filled' ? 0n : limitTotalIn;
          const limitPct =
            isLimit && limitTotalIn > 0n
              ? Math.min(100, Math.max(0, Math.round((Number(limitTotalIn - limitLeftIn) / Number(limitTotalIn)) * 100)))
              : 0;

          return (
            <li
              key={o.orderId}
              className={`${s.orderRow} ${s[`os_${o.status === 'open' ? 'waiting' : o.status}`] || ''}`}
              style={{ '--i': Math.min(i, 10) }}
            >
              <PairIcons a={o.tokenIn} b={o.tokenOut} tickerA={tokIn.ticker} tickerB={tokOut.ticker} size={22} />
              <div className={s.orderMain}>
                <strong>
                  {fmtRaw(o.amountIn, decimalsOf(tokIn))} {tokIn.ticker} <Icon name="arrow" size={12} />{' '}
                  {isLimit ? `${fmtRaw(o.minOutput, decimalsOf(tokOut))} ` : ''}
                  {tokOut.ticker}
                  {isLimit ? (
                    <span className={`${s.modeTag} ${s.modeLimit}`}>
                      <Icon name="target" size={11} />
                      Limit
                    </span>
                  ) : isStream ? (
                    <span className={`${s.modeTag} ${s.modeProt}`}>
                      <Icon name="repeat" size={11} />
                      TWAP
                    </span>
                  ) : (
                    <span className={`${s.modeTag} ${o.mode === 'protected' ? s.modeProt : ''}`}>
                      <Icon name={o.mode === 'protected' ? 'shieldCheck' : 'bolt'} size={11} />
                      {o.mode === 'protected' ? 'Protected' : 'Public'}
                    </span>
                  )}
                </strong>
                <small>{statusText(o, tokIn, tokOut, st.height, st.tokens, chunkQuotes[o.orderId])}</small>
                <QuoteLine o={o} quote={quotes.get(o.rootOrderId || o.orderId)} tokOut={tokOut} />
              </div>

              {isStream ? (
                <div className={s.streamProg} title={`${streamPct}% filled`}>
                  <div className={s.streamBar}>
                    <i style={{ width: `${streamPct}%` }} />
                  </div>
                  <span>
                    {(o.chunksTotal || 0) - (o.chunksLeft ?? 0)}/{o.chunksTotal || 0}
                  </span>
                </div>
              ) : isLimit ? (
                <div className={s.streamProg} title={`${limitPct}% filled`}>
                  <div className={s.streamBar}>
                    <i style={{ width: `${limitPct}%` }} />
                  </div>
                  <span>{limitPct}%</span>
                </div>
              ) : (
                o.status !== 'cancelled' &&
                o.status !== 'expired' && (
                  <ol className={s.track} aria-label={`Step ${at} of 3`}>
                    {STEPS.map((label, k) => (
                      <li key={label} className={k < at ? s.stepDone : k === at ? s.stepNow : ''} title={label}>
                        <i />
                        <span>{label}</span>
                      </li>
                    ))}
                  </ol>
                )
              )}

              <div className={s.orderAct}>
                {isExpired ? (
                  <button
                    type="button"
                    className={s.ghostSm}
                    disabled={busyId === `${o.orderId}:expire`}
                    onClick={() => runOp(o, 'expire')}
                  >
                    {busyId === `${o.orderId}:expire` ? 'Returning…' : 'Return funds'}
                  </button>
                ) : isLive ? (
                  <div className={s.orderActBtns}>
                    {canFallback && (
                      <button
                        type="button"
                        className={s.ghostSm}
                        disabled={busyId === `${o.orderId}:fallback`}
                        onClick={() => runOp(o, 'fallback')}
                      >
                        Fill publicly
                      </button>
                    )}
                    <button
                      type="button"
                      className={s.ghostSm}
                      disabled={busyId === `${o.orderId}:cancel`}
                      title={o.exitFeeApplies ? `Cancelling mid-route pays the ${exitFee} exit fee` : undefined}
                      onClick={() => runOp(o, 'cancel')}
                    >
                      {busyId === `${o.orderId}:cancel` ? 'Cancelling…' : 'Cancel'}
                    </button>
                  </div>
                ) : (
                  <span className={s.txLink} title={`Transaction ${o.fillTxId || o.placementTxId}`}>
                    {shortId(o.fillTxId || o.placementTxId, 6, 4)}
                  </span>
                )}
              </div>
            </li>
          );
        })}
        {!rows.length && <li className={s.empty}>No orders match this filter.</li>}
      </ul>
      <Pager page={page} pages={pages} onPage={setPage} />
    </section>
  );
}
