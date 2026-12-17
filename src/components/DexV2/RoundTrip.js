import React from 'react';
import { Callout } from './ui';
import { big, fmtPct, fmtRaw } from './math';
import s from './dexv2.module.css';

/** ERG a deposit needs beside what it pays into the pool: the provision box, two miner fees and a margin. */
const DEPOSIT_ERG_OVERHEAD = 610_000_000n;

/**
 * The most of each side a suggested share count may pay in, as the hub check's `budgetX` and `budgetY`: the
 * wallet's balances, less the deposit's own ERG on an ERG side. Empty without a wallet.
 */
export function depositBudget(st, pool) {
  if (!st.wallet || !pool) return {};
  const side = (id) => {
    const held = big(st.balances[id] ?? 0n);
    const free = id === 'ERG' ? held - DEPOSIT_ERG_OVERHEAD : held;
    return String(free > 0n ? free : 0n);
  };
  return { budgetX: side(pool.tokenX), budgetY: side(pool.tokenY) };
}

/** Whether the hub check says the client refuses these shares: a side would return nothing at once. */
export const refusesShares = (check) => !!check?.roundTrip?.zeroReturn;

/**
 * Each side the added shares pay in, what redeeming them at once would return, and the rounding loss, from
 * the hub check's `roundTrip`. Deposits round up and redemptions round down, so a side loses at most one raw
 * unit. A side returning nothing is refused; `onUseShares` takes the check's suggested share count.
 */
export function RoundTripRows({ check, tokX, tokY, decX, decY, onUseShares }) {
  const rt = check?.roundTrip;
  if (!rt) return null;
  // The share of what a side paid that rounding keeps, from raw units: the check's bps round up
  const share = (loss, paid) => (big(paid) > 0n ? Number(big(loss)) / Number(big(paid)) : 0);
  const pct = (f) => (f > 0 && f < 0.0001 ? '<0.01%' : fmtPct(f));
  const sides = [
    { tok: tokX, dec: decX, paid: rt.paidX, back: rt.returnX, loss: rt.lossX },
    { tok: tokY, dec: decY, paid: rt.paidY, back: rt.returnY, loss: rt.lossY },
  ].map((x) => ({ ...x, frac: share(x.loss, x.paid) }));
  const empty = sides.find((x) => big(x.paid) > 0n && big(x.back) === 0n);
  const worst = sides.reduce((a, b) => (b.frac > a.frac ? b : a));
  const next = check.suggestedRoundTrip;
  const nextWorst = next ? Math.max(share(next.lossX, next.paidX), share(next.lossY, next.paidY)) : 0;
  return (
    <>
      <dl className={s.rows}>
        {sides.map((x) => (
          <div key={x.tok.tokenId}>
            <dt title="Redeemed at once, with no trade or fee between">{x.tok.ticker} paid · back at once</dt>
            <dd className={big(x.loss) > 0n && rt.material ? s.warn : ''}>
              {fmtRaw(x.paid, x.dec)} · {fmtRaw(x.back, x.dec)}
              <small>
                {' '}
                · rounding {fmtRaw(x.loss, x.dec)} ({pct(x.frac)})
              </small>
            </dd>
          </div>
        ))}
      </dl>
      {empty && (
        <Callout tone="bad" icon="alert">
          Redeemed at once, these shares would return no {empty.tok.ticker}: rounding keeps all{' '}
          {fmtRaw(empty.paid, empty.dec)} {empty.tok.ticker} in the pool. The client will not send them.
        </Callout>
      )}
      {!empty && rt.material && (
        <Callout tone="warn" icon="alert">
          Rounding keeps {fmtRaw(worst.loss, worst.dec)} {worst.tok.ticker} ({pct(worst.frac)}) of this deposit in the
          pool.
        </Callout>
      )}
      {check.suggestedShares && next && onUseShares && (
        <Callout icon="info">
          {fmtRaw(next.paidX, decX)} {tokX.ticker} and {fmtRaw(next.paidY, decY)} {tokY.ticker} lose{' '}
          {pct(nextWorst)} at most.{' '}
          <button type="button" className={s.inlineLink} onClick={() => onUseShares(big(check.suggestedShares))}>
            Use this amount
          </button>
        </Callout>
      )}
    </>
  );
}
