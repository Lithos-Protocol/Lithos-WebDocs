import React from 'react';
import { decimalsOf, fmtBps, fmtRaw, shortId } from './math';
import s from './dexv2.module.css';

/**
 * A chained route against the two ways to trade without Lithos: one public swap in the best pool,
 * and two separate public swaps through the best middle asset. Lithos is after its execution fees;
 * the public swaps are before network fees, as the client quotes them.
 */
export function RouteCompare({ quote, st }) {
  const c = quote?.compare;
  if (!c || c.lithosNetOut <= 0n) return null;
  const tokOut = st.tokens[quote.tokenOut] ?? { ticker: shortId(quote.tokenOut, 4, 2), decimals: 0 };
  const dec = decimalsOf(tokOut);
  const viaTicker = c.manualVia
    ? st.tokens[c.manualVia]?.ticker ?? (c.manualVia === 'ERG' ? 'ERG' : shortId(c.manualVia, 4, 2))
    : null;
  const rows = [
    { key: 'lithos', label: 'Lithos route', sub: 'All hops fill in one Lithos block', out: c.lithosNetOut },
    c.bestDirectOut != null && { key: 'direct', label: 'One public swap', sub: 'Best single pool', out: c.bestDirectOut },
    c.manualTwoSwapOut != null && {
      key: 'manual',
      label: `Two swaps via ${viaTicker}`,
      sub: 'Price can move between them',
      out: c.manualTwoSwapOut,
    },
  ].filter(Boolean);
  if (rows.length < 2) return null;
  const best = rows.reduce((m, r) => (r.out > m ? r.out : m), 0n);

  return (
    <div className={s.compare}>
      <span className={s.compareHead}>You would receive</span>
      {rows.map((r) => (
        <div key={r.key} className={`${s.compareRow} ${r.out === best ? s.compareBest : ''}`}>
          <span>
            <strong>{r.label}</strong>
            <small>{r.sub}</small>
          </span>
          <b>
            {fmtRaw(r.out, dec)} {tokOut.ticker}
          </b>
        </div>
      ))}
      <p className={s.compareFoot}>Lithos after execution fees. Public swaps before network fees.</p>
    </div>
  );
}

/** One line on the chained route's routing fee, already taken from the quote. */
export function RoutingFeeNote({ quote, st }) {
  if (quote?.routingFeeBps == null) return null;
  const tokOut = st.tokens[quote.tokenOut] ?? { ticker: shortId(quote.tokenOut, 4, 2), decimals: 0 };
  const lo = st.params.chainLegacyTargetBps;
  const hi = st.params.chainAllV2TargetBps;
  return (
    <p className={s.routeFeeNote}>
      Routing fee {fmtBps(quote.routingFeeBps)}
      {quote.routingCostRaw > 0n && ` (${fmtRaw(quote.routingCostRaw, decimalsOf(tokOut))} ${tokOut.ticker})`}, already
      taken from the quote. It runs from {fmtBps(lo)} to {fmtBps(hi)} with the share V2 pools fill
      {quote.v2ShareBps != null ? `: ${fmtBps(quote.v2ShareBps, 0)} here` : ''}.
    </p>
  );
}
