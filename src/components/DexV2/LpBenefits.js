/**
 * The LP Benefits modal on the pools page: how public fees protect liquidity, what LPs earn on top of
 * swap fees, and how CL presets use high public fees. Rates come from the settlement's parameters.
 */
import React from 'react';
import { Modal } from './ui';
import { fmtBps, routingLpMaxBps } from './math';
import s from './dexv2.module.css';

export default function LpBenefitsModal({ st, onClose }) {
  const p = st.params;
  const income = [
    [
      'Arbitrage rebate',
      `${fmtBps(p.arbRebateBps)} of the arb surplus`,
      'When a Lithos block closes a price gap. Split by the ERG value each pool moved.',
    ],
    [
      'Surplus share',
      `${fmtBps(p.routedLpBps)} of the saving`,
      'When a route beats the best single pool. Paid to the V2 pools that filled it.',
    ],
    [
      'Crossing fee',
      `${fmtBps(p.cowLpFeeBps)} per side`,
      'When orders cross each other. Paid to the V2 pools on the pair. The orders fill each other, so pools earn it without their reserves moving: no impermanent loss.',
    ],
    [
      'Routing fee',
      `Up to ${fmtBps(routingLpMaxBps(p))} of output`,
      `Trades routed through several pools pay ${fmtBps(p.chainLegacyTargetBps)} to ${fmtBps(p.chainAllV2TargetBps)}, more as V2 pools fill more of the route.`,
    ],
  ];
  const clPresets = st.presets?.cl || [];

  return (
    <Modal wide title="LP benefits" eyebrow="LithosDex V2" icon="shieldCheck" onClose={onClose}>
      <section className={s.benefitSec}>
        <h3>Public fees keep bots out</h3>
        <p>
          Outside Lithos blocks, anyone can swap at a pool's public fee. A bot profits only once the price has moved past
          that fee, and the fee it pays goes to LPs. Lithos blocks refuse public swaps and settle trades at the protected
          fee.
        </p>
      </section>

      <section className={s.benefitSec}>
        <h3>Paid on top of swap fees</h3>
        <dl className={s.benefitRows}>
          {income.map(([label, rate, when]) => (
            <div key={label}>
              <dt>
                {label}
                <small>{when}</small>
              </dt>
              <dd>{rate}</dd>
            </div>
          ))}
        </dl>
        <p className={s.benefitFoot}>These benefits apply only to LithosDex V2 Pools and CL positions.</p>
      </section>

      <section className={s.benefitSec}>
        <h3>CL positions</h3>
        <p>
          A concentrated position loses more to a stale price than a full-range pool. Its presets set a high public fee,
          which keeps toxic arbitrage away: outside bots can trade only after the price moves past it. Lithos blocks
          close smaller gaps at the protected fee and pay the rebate.
        </p>
        {clPresets.length > 0 && (
          <dl className={s.benefitRows}>
            {clPresets.map((pr) => (
              <div key={pr.id}>
                <dt>{pr.name}</dt>
                <dd>
                  {fmtBps(pr.publicFeeBps)} <small>public</small> · {fmtBps(pr.protectedFeeBps)} <small>protected</small>
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p className={s.benefitFoot}>Configure changes a position's fees at any time without withdrawing.</p>
      </section>
    </Modal>
  );
}
