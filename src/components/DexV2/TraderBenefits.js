/**
 * The Trader Benefits modal on the swap page: how Lithos-block settlement prevents sandwiches and
 * MEV, how CoW crossing and multi-venue routing improve execution, and how TWAP, limit orders and
 * fee tiers work. Rates come from the settlement's live parameters.
 */
import React from 'react';
import Link from '@docusaurus/Link';
import { Icon, Modal } from './ui';
import { SMALL_SWAP_PUBLIC_NANO, fmtBps, fmtNanoErg, poolFees } from './math';
import s from './dexv2.module.css';

export default function TraderBenefitsModal({ st, onClose }) {
  const p = st.params;
  const hub = (st.pools || []).find((x) => x.isHub);
  const hubFees = hub ? poolFees(hub) : { protectedBps: 45, publicBps: 100 };
  const smallSwapErg = fmtNanoErg(st.smallSwapPublicNano ?? SMALL_SWAP_PUBLIC_NANO, 0);

  const execution = [
    [
      'Coincidence of Wants (CoW)',
      `${fmtBps(p.cowFeeBps)} per side`,
      "When buy and sell orders arrive in the same Lithos block, they cross directly at the previous block's weighted midpoint with zero price impact—saving both pool fees and slippage.",
    ],
    [
      'Lower protected pool fees',
      `${fmtBps(hubFees.protectedBps)} vs ${fmtBps(hubFees.publicBps)} on Hub`,
      `Waiting for a Lithos block unlocks every V2 pool's lower protected fee tier (0.30%–0.50% on most pools), instead of the higher public fee meant to keep bots out.`,
    ],
    [
      'Single-pair split routing',
      `${fmtBps(p.routedTraderBps)} of the saving`,
      `Orders split across V2 full-range pools, CL positions, the V1 hub, ErgoDEX and Mew at equal marginal price. You keep ${fmtBps(p.routedTraderBps)} of the gain over the best single pool.`,
    ],
    [
      'Atomic multi-hop routing',
      '2–4 hops, one block',
      `Swap pairs with no direct pool—or split direct and multi-hop routes—in one atomic settlement with no price risk between hops. Only multi-hop chains pay the ${fmtBps(p.chainLegacyTargetBps)}–${fmtBps(p.chainAllV2TargetBps)} routing fee.`,
    ],
  ];

  const orderTypes = [
    [
      'TWAP streams',
      `Up to ${p.maxStreamChunks} chunks`,
      'Split large trades into equal chunks across Lithos blocks to cut price impact and capture CoW crossing along the way.',
    ],
    [
      'Partial limit orders',
      'Exact rate floor',
      'Rest on chain and fill partially or in full whenever a Lithos block clears at or better than your target price. Unused fill fees refund on completion.',
    ],
    [
      'Flexible execution fees',
      `${fmtNanoErg(p.minLithosFeeErg)} ERG or LIT tier`,
      `Pay the Lithos fee in ERG, or save with the LIT tier (${fmtNanoErg(p.minLitTierErg)} ERG + LIT). Small trades under ${smallSwapErg} ERG default to Public (${fmtNanoErg(p.publicExecFeeErg)} ERG), and protected orders can optionally set a public fallback.`,
    ],
  ];

  return (
    <Modal wide title="Trader benefits" eyebrow="LithosDex V2" icon="shieldCheck" onClose={onClose}>
      <section className={s.benefitSec}>
        <h3>Sandwich resistance &amp; fair batch clearing</h3>
        <p>
          In Lithos blocks, public swaps are disabled and every protected order on a pair clears together in a uniform
          batch at one price per side. A block producer cannot front-run and back-run your trade inside the block: a
          per-pair direction lock prevents reversing the pair within the same block, and every order enforces a maximum
          price drop from the previous block's confirmed state on top of your minimum output.
        </p>
      </section>

      <section className={s.benefitSec}>
        <h3>Better execution on every trade</h3>
        <dl className={s.benefitRows}>
          {execution.map(([label, rate, detail]) => (
            <div key={label}>
              <dt>
                {label}
                <small>{detail}</small>
              </dt>
              <dd>{rate}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={s.benefitSec}>
        <h3>Built-in order types &amp; fee choices</h3>
        <dl className={s.benefitRows}>
          {orderTypes.map(([label, rate, detail]) => (
            <div key={label}>
              <dt>
                {label}
                <small>{detail}</small>
              </dt>
              <dd>{rate}</dd>
            </div>
          ))}
        </dl>
        <p className={s.benefitFoot}>
          Every order enforces its minimum output on chain and can be cancelled any time before it fills.
        </p>
      </section>

      <div className={s.benefitDocRow}>
        <Link to="/docs/lithosdex/orders" className={s.benefitDocLink} onClick={onClose}>
          Read the LithosDex V2 trading guide
          <Icon name="right" size={13} />
        </Link>
      </div>
    </Modal>
  );
}
