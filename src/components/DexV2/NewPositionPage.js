import React, { useEffect, useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { useLocation } from '@docusaurus/router';
import Shell, { V2_ROOT } from './Shell';
import PriceChart from './PriceChart';
import CLMintCard from './CLMintCard';
import { Icon } from './ui';
import { big, canonicalPair } from './math';
import s from './dexv2.module.css';

function NewPositionView({ st }) {
  const { search } = useLocation();
  const q = useMemo(() => new URLSearchParams(search), [search]);

  const initialPair = useMemo(() => {
    const a = q.get('x') || 'ERG';
    const b = q.get('y') || st.litTokenId;
    if (a === b) return ['ERG', st.litTokenId];
    const [cx, cy] = canonicalPair(a, b);
    return [cx, cy];
  }, [q, st.litTokenId]);

  const [tokenX, setTokenX] = useState(initialPair[0]);
  const [tokenY, setTokenY] = useState(initialPair[1]);
  const [rangeBand, setRangeBand] = useState(null);

  // Align default Y once deployment status resolves the LIT token ID
  useEffect(() => {
    if (st.litTokenId && !st.tokens[tokenY] && st.tokens[st.litTokenId]) {
      const [cx, cy] = canonicalPair(tokenX, st.litTokenId);
      setTokenX(cx);
      setTokenY(cy);
    }
  }, [st.litTokenId, st.tokens, tokenX, tokenY]);

  const handlePairChange = (a, b) => {
    if (!a || !b || a === b) return;
    const [cx, cy] = canonicalPair(a, b);
    setTokenX(cx);
    setTokenY(cy);
  };

  // Pick the deepest existing V2 pool on this pair for spot price & chart history (preferring hub/full-range)
  const referencePool = useMemo(() => {
    const matches = (st.pools || []).filter(
      (p) =>
        (p.tokenX === tokenX && p.tokenY === tokenY) ||
        (p.tokenY === tokenX && p.tokenX === tokenY),
    );
    if (!matches.length) return null;
    matches.sort(
      (a, b) =>
        (b.isHub ? 1 : 0) - (a.isHub ? 1 : 0) ||
        (a.kind === 'full-range' ? -1 : 1) ||
        Number(big(b.realX) - big(a.realX)),
    );
    return matches[0];
  }, [st.pools, tokenX, tokenY]);

  return (
    <div className={s.pageStack}>
      <div className={s.poolTopBar}>
        <div>
          <div className={s.poolCrumb}>
            <Link to={`${V2_ROOT}/positions`} className={s.quiet}>
              Positions
            </Link>
            <Icon name="right" size={13} />
            <span>New CL position</span>
          </div>
          <h1 style={{ fontSize: 24, marginTop: 4 }}>New concentrated-liquidity position</h1>
        </div>
        <div className={s.poolTopRight}>
          <Link to={`${V2_ROOT}/pools`} className={s.ghostBtn}>
            Or add full-range liquidity
          </Link>
        </div>
      </div>

      <div className={s.grid}>
        <div className={s.leftCol}>
          <PriceChart
            base={tokenX}
            quote={tokenY}
            pool={referencePool}
            st={st}
            showMetrics={!!referencePool}
            rangeBand={rangeBand}
          />

          <aside className={s.wizardAside}>
            <h3>How V2 concentrated-liquidity positions work</h3>
            <p>
              Each CL position is an independent single-owner V2 pool with your chosen price band, fee tier, and
              compounding policy, controlled by a bearer owner NFT in your wallet.
            </p>
            <ul className={s.asideNotes}>
              <li>Minting uses a safe 2-step flow: fund the request box, then execute to activate the position NFT (or refund any time before step 2).</li>
              <li>Swaps route through your position automatically whenever spot price is inside your band — earning higher fee density than full-range liquidity.</li>
              <li>You can resize liquidity, reconfigure fees or range, sweep accrued fees, or exit completely at any time from Positions or the position's pool page.</li>
            </ul>
          </aside>
        </div>

        <div className={s.rightCol}>
          <section className={s.card} aria-label="Mint concentrated liquidity position">
            <div className={s.cardHead}>
              <h2>Configure CL position</h2>
            </div>
            <CLMintCard
              tokenX={tokenX}
              tokenY={tokenY}
              onPairChange={handlePairChange}
              referencePool={referencePool}
              st={st}
              onRangeChange={setRangeBand}
              v2Root={V2_ROOT}
              allowPairPick
            />
          </section>
        </div>
      </div>
    </div>
  );
}

/** LithosDex V2 New Concentrated-Liquidity Position page (`/dex/v2/positions/new`). */
export default function NewPositionPage() {
  return (
    <Shell
      view="new-position"
      title="New CL position"
      description="Create a new LithosDex V2 concentrated-liquidity position with custom price range, fees and compounding."
    >
      {(st) => <NewPositionView st={st} />}
    </Shell>
  );
}
