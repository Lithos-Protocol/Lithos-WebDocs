import React from 'react';
import { TWO_SWAP_WARN_GAP_BPS, decimalsOf, fmtBps, fmtNanoErg, fmtRaw, shortId } from './math';
import s from './dexv2.module.css';

const tickerOf = (st, id) => st.tokens[id]?.ticker ?? (id === 'ERG' ? 'ERG' : shortId(id, 4, 2));

/**
 * The chain check's comparison with each public swap net of the public execution fee it pays. `pubFeeOut` is
 * that fee in raw tokenOut, or null when tokenOut has no ERG value; then the public swaps stay gross.
 */
export function netCompare(plan, pubFeeOut) {
  if (plan?.lithosNetOut == null) return null;
  const less = (raw, fees) => {
    if (raw == null) return null;
    const net = BigInt(raw) - (pubFeeOut ?? 0n) * fees;
    return net > 0n ? net : 0n;
  };
  return {
    lithosNetOut: BigInt(plan.lithosNetOut),
    bestDirectOut: less(plan.bestDirectOut, 1n),
    manualTwoSwapOut: less(plan.manualTwoSwapOut, 2n),
    manualVia: plan.manualTwoSwapVia ?? null,
    publicNet: pubFeeOut != null,
  };
}

/**
 * The chain check's warnings, with the two-swap one shown only when two public swaps, after their execution fees,
 * pay more than 5% over the Lithos route. Nothing protects the price between the two swaps.
 */
export function routeWarnings(warnings, c, st) {
  const out = (warnings || []).filter((w) => !w.startsWith('Two separate swaps'));
  if (c?.manualTwoSwapOut != null && c.lithosNetOut > 0n) {
    const gapBps = Number(((c.manualTwoSwapOut - c.lithosNetOut) * 10000n) / c.lithosNetOut);
    if (gapBps > TWO_SWAP_WARN_GAP_BPS) {
      out.push(
        `Two separate swaps via ${tickerOf(st, c.manualVia)} currently pay ${fmtBps(gapBps, 1)} more after fees, but nothing protects the price between them.`,
      );
    }
  }
  return out;
}

/**
 * A chained route against the two ways to trade without Lithos: one public swap in the best pool, and two separate
 * public swaps through the best middle asset. Every row is after its execution fees.
 */
export function RouteCompare({ quote, st }) {
  const c = quote?.compare;
  if (!c || c.lithosNetOut <= 0n) return null;
  const tokOut = st.tokens[quote.tokenOut] ?? { ticker: shortId(quote.tokenOut, 4, 2), decimals: 0 };
  const dec = decimalsOf(tokOut);
  const rows = [
    { key: 'lithos', label: 'Lithos route', sub: 'All hops fill in one Lithos block', out: c.lithosNetOut },
    c.bestDirectOut != null && { key: 'direct', label: 'One public swap', sub: 'Best single pool', out: c.bestDirectOut },
    c.manualTwoSwapOut != null && {
      key: 'manual',
      label: `Two swaps via ${tickerOf(st, c.manualVia)}`,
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
      <p className={s.compareFoot}>
        {c.publicNet
          ? `After execution fees: the Lithos fee, and ${fmtNanoErg(st.params.publicExecFeeErg)} ERG for each public swap.`
          : `Lithos after its execution fee. Public swaps before theirs: ${tokOut.ticker} has no ERG price.`}
      </p>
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
