/**
 * Risk readings for a CL position: where the price sits in its range, value against holding the
 * deposit, time in range, and the change in each token since the mint. A LIT amount is never priced
 * into an ERG result: on a LIT pair the vs-hold figure stays a percentage and each token is shown apart.
 */
import React from 'react';
import { Callout, Tag } from './ui';
import { big, decimalsOf, fmtBps, fmtPct, fmtPrice, fmtRaw, shortId } from './math';
import s from './dexv2.module.css';

const EDGE = {
  'in-range': ['good', 'In range'],
  'approaching-lower': ['warn', 'Near lower edge'],
  'approaching-upper': ['warn', 'Near upper edge'],
  'out-of-range-lower': ['warn', 'Below range'],
  'out-of-range-upper': ['warn', 'Above range'],
};

export function edgeOf(pos) {
  const hit = EDGE[pos?.rangeEdgeStatus];
  if (hit) return { tone: hit[0], label: hit[1], status: pos.rangeEdgeStatus };
  return pos?.inRange ? { tone: 'good', label: 'In range', status: 'in-range' } : { tone: 'warn', label: 'Out of range', status: 'out' };
}

export function EdgeTag({ pos }) {
  const e = edgeOf(pos);
  return <Tag tone={e.tone}>{e.label}</Tag>;
}

/** An alert when the price nears or leaves the range, with the two fixes beside it. */
export function EdgeAlert({ pos, onConfigure, onResize }) {
  const e = edgeOf(pos);
  if (e.status === 'in-range') return null;
  const near = e.status.startsWith('approaching');
  const dist = e.status === 'approaching-lower' ? pos.distanceToLowerBps : pos.distanceToUpperBps;
  return (
    <Callout tone="warn" icon="alert">
      {near
        ? `The price is ${fmtBps(dist, 1)} from the ${e.status.endsWith('lower') ? 'lower' : 'upper'} edge. Past it, this position stops earning fees.`
        : 'The price is outside this range, so the position earns no fees until it returns.'}{' '}
      {onConfigure && (
        <button type="button" className={s.inlineLink} onClick={onConfigure}>
          Move the range
        </button>
      )}
      {onConfigure && onResize && ' · '}
      {onResize && (
        <button type="button" className={s.inlineLink} onClick={onResize}>
          Resize
        </button>
      )}
    </Callout>
  );
}

const signed = (raw, dec) => {
  const v = big(raw);
  return v > 0n ? `+${fmtRaw(v, dec)}` : fmtRaw(v, dec);
};

/** `<dl>` rows: vs holding, change since the mint, time in range and entry. */
export function RiskRows({ pos, st }) {
  const tx = st.tokens[pos.tokenX] ?? { tokenId: pos.tokenX, ticker: shortId(pos.tokenX, 4, 2), decimals: 0 };
  const ty = st.tokens[pos.tokenY] ?? { tokenId: pos.tokenY, ticker: shortId(pos.tokenY, 4, 2), decimals: 0 };
  const decX = decimalsOf(tx);
  const decY = decimalsOf(ty);
  const litPair = pos.tokenX === st.litTokenId || pos.tokenY === st.litTokenId;
  const hasEntry = pos.entryRealX != null && pos.entryRealY != null;
  const dX = hasEntry ? big(pos.realX) + big(pos.pendingX) - big(pos.entryRealX) : 0n;
  const dY = hasEntry ? big(pos.realY) + big(pos.pendingY) - big(pos.entryRealY) : 0n;
  const vsBps = pos.valueVsHoldBps;
  const vsTone = vsBps == null ? '' : vsBps >= 0 ? s.good : s.warn;
  const tir = pos.timeInRangePct;

  return (
    <>
      {vsBps != null && (
        <div>
          <dt title="Today's reserves and unswept fees against the deposit held unchanged, both at today's pool price">
            Vs holding
          </dt>
          <dd className={vsTone}>
            {vsBps > 0 ? '+' : ''}
            {fmtBps(vsBps)}
            {!litPair && pos.valueVsHoldX != null && (
              <small>
                {' '}
                · {signed(pos.valueVsHoldX, decX)} {tx.ticker}
              </small>
            )}
            {litPair && <small> · at pool price</small>}
          </dd>
        </div>
      )}
      {hasEntry && (
        <div>
          <dt>Since the mint</dt>
          <dd>
            {signed(dX, decX)} {tx.ticker} · {signed(dY, decY)} {ty.ticker}
          </dd>
        </div>
      )}
      {tir != null && (
        <div>
          <dt>Time in range</dt>
          <dd className={tir >= 90 ? s.good : tir < 50 ? s.warn : ''}>{fmtPct(tir / 100, 1)}</dd>
        </div>
      )}
      {pos.entryPrice > 0 && (
        <div>
          <dt>Entry</dt>
          <dd>
            {fmtPrice(pos.entryPrice)} {ty.ticker}/{tx.ticker}
            {pos.entryHeight ? <small> · #{Number(pos.entryHeight).toLocaleString('en-US')}</small> : null}
          </dd>
        </div>
      )}
    </>
  );
}
