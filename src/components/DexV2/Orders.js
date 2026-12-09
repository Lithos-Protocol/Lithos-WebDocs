import React, { useState } from 'react';
import * as api from './api';
import { dx } from './store';
import { Icon, PairIcons, Pager, usePaged } from './ui';
import { big, decimalsOf, fmtNanoErg, fmtRaw, shortId } from './math';
import s from './dexv2.module.css';

const STEPS = ['Placed', 'Confirmed', 'Filled'];
const STEP_OF = { pending: 1, open: 2, filling: 2, filled: 3, cancelled: 0, expired: 0 };

function statusText(o, tokOut, height) {
  if (o.orderKind === 'stream') {
    const total = o.chunksTotal || 1;
    const left = o.chunksLeft ?? 0;
    const filled = Math.max(0, total - left);
    const recv = big(o.filledAmountOut) > 0n ? ` · ${fmtRaw(o.filledAmountOut, decimalsOf(tokOut))} ${tokOut.ticker} received` : '';
    if (o.status === 'pending') return `Confirming TWAP · ${total} chunks`;
    if (o.status === 'open' || o.status === 'filling') {
      const wait = o.nextFillHeight && height && o.nextFillHeight > height ? ` · next at #${o.nextFillHeight.toLocaleString('en-US')}` : ' · waiting for Lithos block';
      return `${filled}/${total} chunks filled${recv}${wait}`;
    }
    if (o.status === 'filled') return `Completed ${total}/${total} chunks · ${fmtRaw(o.filledAmountOut, decimalsOf(tokOut))} ${tokOut.ticker}`;
    if (o.status === 'expired') return `Expired with ${left} chunks left · return funds`;
    return `Cancelled after ${filled}/${total} chunks · remaining returned`;
  }

  if (o.status === 'pending') return 'Confirming order';
  if (o.status === 'open' || o.status === 'filling') {
    if (o.orderKind === 'chain' && o.currentHop > 0) {
      return `Settling hop ${o.currentHop + 1} of ${o.totalHops}`;
    }
    return o.mode === 'protected' ? 'Waiting for a Lithos block' : 'Waiting for the next block';
  }
  if (o.status === 'filled') {
    const out = big(o.filledAmountOut) > 0n ? o.filledAmountOut : o.expectedOut;
    return `Received ${fmtRaw(out, decimalsOf(tokOut))} ${tokOut.ticker}`;
  }
  if (o.status === 'expired') return 'Expired · return funds to wallet';
  return 'Cancelled · funds returned';
}

/**
 * Live wallet orders, TWAP streams, and implicit chained orders.
 * Shown only while the wallet has orders (or recent session orders).
 */
export default function Orders({ st }) {
  const [busyId, setBusyId] = useState(null);
  const orders = st.orders || [];
  const { rows, page, pages, setPage } = usePaged(orders, 10);
  if (!orders.length) return null;
  const exitFee = `${fmtNanoErg(st.params.chainExitFeeErg)} ERG`;

  const done = orders.some((o) => o.status === 'filled' || o.status === 'cancelled');

  const runOp = async (o, op) => {
    setBusyId(`${o.orderId}:${op}`);
    try {
      const res = await api.finishOrder(o.orderId, op);
      const label =
        op === 'cancel'
          ? 'Order cancelled'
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
        <h3>Your orders</h3>
        {done && (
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
          const isLive = o.status === 'pending' || o.status === 'open' || o.status === 'filling';
          const isExpired = o.status === 'expired' || (isLive && o.expiryHeight && st.height >= o.expiryHeight);
          const canFallback =
            !isStream &&
            o.orderKind === 'order' &&
            isLive &&
            !isExpired &&
            o.fallbackHeight > 0 &&
            st.height >= o.fallbackHeight;
          const at = STEP_OF[o.status] ?? 0;
          const streamPct = isStream && o.chunksTotal > 0 ? Math.round(((o.chunksTotal - (o.chunksLeft ?? 0)) / o.chunksTotal) * 100) : 0;

          return (
            <li
              key={o.orderId}
              className={`${s.orderRow} ${s[`os_${o.status === 'open' ? 'waiting' : o.status}`] || ''}`}
              style={{ '--i': Math.min(i, 10) }}
            >
              <PairIcons a={o.tokenIn} b={o.tokenOut} tickerA={tokIn.ticker} tickerB={tokOut.ticker} size={22} />
              <div className={s.orderMain}>
                <strong>
                  {fmtRaw(o.amountIn, decimalsOf(tokIn))} {tokIn.ticker} <Icon name="arrow" size={12} /> {tokOut.ticker}
                  {isStream ? (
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
                <small>{statusText(o, tokOut, st.height)}</small>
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
      </ul>
      <Pager page={page} pages={pages} onPage={setPage} />
    </section>
  );
}
