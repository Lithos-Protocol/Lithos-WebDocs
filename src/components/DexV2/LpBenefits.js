/**
 * The LP Benefits modal on the pools page: how dual-tier fees shield liquidity from toxic arbitrage,
 * what LPs earn on top of swap fees, and how CL presets combine capital efficiency with high public
 * protection. Rates come from the settlement's live parameters.
 */
import React from 'react';
import Link from '@docusaurus/Link';
import { Icon, Modal } from './ui';
import { fmtBps, routingLpMaxBps } from './math';
import s from './dexv2.module.css';

export default function LpBenefitsModal({ st, onClose }) {
  const p = st.params;
  const income = [
    [
      'Arbitrage rebate',
      `${fmtBps(p.arbRebateBps)} of the arb surplus`,
      'When a Lithos block closes a price gap between venues. Split by the ERG value each pool moved.',
    ],
    [
      'Surplus share',
      `${fmtBps(p.routedLpBps)} of the saving`,
      'When a single-pair order is split across multiple venues for a better price than the best single pool. Paid to the V2 pools that filled it.',
    ],
    [
      'Crossing fee',
      `${fmtBps(p.cowLpFeeBps)} per side`,
      'When orders cross each other. Paid to the V2 pools on the pair. The orders fill each other, so pools earn it without their reserves moving: no impermanent loss.',
    ],
    [
      'Multi-hop routing fee',
      `Up to ${fmtBps(routingLpMaxBps(p))} of output`,
      `Applies only to multi-hop chained trades across 2–4 pairs (single-pair swaps pay no routing fee). Traders pay ${fmtBps(p.chainLegacyTargetBps)} to ${fmtBps(p.chainAllV2TargetBps)} as V2 pools fill more of the route, and LPs on the route earn up to half of it.`,
    ],
  ];
  const clPresets = st.presets?.cl || [];

  return (
    <Modal wide title="LP benefits" eyebrow="LithosDex V2" icon="shieldCheck" onClose={onClose}>
      <section className={s.benefitSec}>
        <h3>Two fee tiers shield LPs from toxic arbitrage</h3>
        <p>
          On standard AMMs, arbitrage bots pick off stale pool prices and extract value from LPs for minimal fees.
          LithosDex V2 pools separate trading into a higher public fee for normal blocks and a lower protected fee for
          Lithos blocks. Outside Lithos blocks, bots must overcome that higher public fee—blocking smaller toxic trades
          and paying LPs substantially more when prices move sharply. Inside Lithos blocks, public swaps are disabled,
          orders settle at the protected fee, and arbitrage profits are shared back with LPs instead of going to outside
          bots.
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
          Concentrated liquidity focuses your capital into a chosen price range for much higher fee efficiency, but
          tight ranges suffer heavy arbitrage losses on ordinary DEXs. On LithosDex V2, CL presets pair a high public
          fee (up to 5%) with a low protected fee (0.30%–0.50%). Outside bots cannot profitably pick off small price
          moves in normal blocks, while Lithos blocks close smaller gaps at the protected fee and rebate half the
          arbitrage surplus directly to LPs.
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
        <p className={s.benefitFoot}>Configure changes a position's fees and range at any time without withdrawing.</p>
      </section>

      <div className={s.benefitDocRow}>
        <Link to="/docs/lithosdex/liquidity" className={s.benefitDocLink} onClick={onClose}>
          Read the LithosDex V2 liquidity guide
          <Icon name="right" size={13} />
        </Link>
      </div>
    </Modal>
  );
}
