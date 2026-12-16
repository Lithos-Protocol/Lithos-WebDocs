import React, { useEffect, useMemo, useState } from 'react';
import { useLocation } from '@docusaurus/router';
import Shell from './Shell';
import SwapCard, { DEFAULTS } from './SwapCard';
import PriceChart from './PriceChart';
import ActivityDropdown from './ActivityDropdown';
import Orders from './Orders';
import TraderBenefitsModal from './TraderBenefits';
import { Icon } from './ui';
import { findShortestPoolPath } from './math';
import s from './dexv2.module.css';

const CHART_KEY = 'lithosdex-v2-chart';

function SwapView({ st }) {
  const { search } = useLocation();
  const [tin, setTin] = useState(() => new URLSearchParams(search).get('in') || 'ERG');
  const [tout, setTout] = useState(() => new URLSearchParams(search).get('out') || st.litTokenId);
  const [chartInv, setChartInv] = useState(false);
  const [cfg, setCfg] = useState(DEFAULTS);
  const [chartOn, setChartOn] = useState(true);
  const [limitPrice, setLimitPrice] = useState(null);
  const [benefitsOpen, setBenefitsOpen] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(search);
    const qIn = params.get('in');
    const qOut = params.get('out');
    if (qIn && qOut && qIn !== qOut) {
      setTin(qIn);
      setTout(qOut);
      setChartInv(false);
    }
  }, [search]);

  useEffect(() => {
    try {
      if (localStorage.getItem(CHART_KEY) === 'off') setChartOn(false);
    } catch {
      /* storage optional */
    }
  }, []);

  // Once live status resolves the deployment's LIT token ID, align initial output token if still default
  useEffect(() => {
    if (st.litTokenId && !st.tokens[tout] && st.tokens[st.litTokenId]) {
      setTout(st.litTokenId);
    }
  }, [st.litTokenId, st.tokens, tout]);

  const toggleChart = () =>
    setChartOn((v) => {
      try {
        localStorage.setItem(CHART_KEY, v ? 'off' : 'on');
      } catch {
        /* storage optional */
      }
      return !v;
    });

  const setPair = (a, b) => {
    setTin(a);
    setTout(b);
    setChartInv(false);
  };

  // Pick the primary pool for the active pair to show in the collapsible Recent Activity dropdown
  const primaryPool = useMemo(() => {
    const path = findShortestPoolPath(st.pools, tin, tout);
    return path?.[0] ?? null;
  }, [st.pools, tin, tout]);

  const [ca, cb] = chartInv ? [tout, tin] : [tin, tout];
  const chartLimitPrice = limitPrice && limitPrice > 0 ? (chartInv ? 1 / limitPrice : limitPrice) : null;

  return (
    <div className={`${s.grid} ${chartOn ? '' : s.gridSolo}`}>
      {chartOn && (
        <div className={s.leftCol}>
          <PriceChart
            base={ca}
            quote={cb}
            st={st}
            onInvert={() => setChartInv((v) => !v)}
            limitPrice={chartLimitPrice}
            headerAction={
              <button type="button" className={s.benefitsBtn} onClick={() => setBenefitsOpen(true)}>
                <Icon name="shieldCheck" size={14} />
                Trader Benefits
              </button>
            }
          />
          <ActivityDropdown pool={primaryPool} st={st} />
          <Orders st={st} />
        </div>
      )}
      <div className={s.rightCol}>
        <SwapCard
          tin={tin}
          tout={tout}
          setPair={setPair}
          cfg={cfg}
          setCfg={setCfg}
          chartOn={chartOn}
          toggleChart={toggleChart}
          onLimitPriceChange={setLimitPrice}
          onOpenBenefits={() => setBenefitsOpen(true)}
          st={st}
        />
        {!chartOn && <ActivityDropdown pool={primaryPool} st={st} />}
        {!chartOn && <Orders st={st} />}
      </div>
      {benefitsOpen && <TraderBenefitsModal st={st} onClose={() => setBenefitsOpen(false)} />}
    </div>
  );
}

/** LithosDex V2 Swap page (`/dex/v2`). */
export default function DexV2SwapPage() {
  return (
    <Shell view="swap" title="Swap" description="Trade on LithosDex V2 with protected settlement, public swaps, limit orders, implicit multi-hop routing and TWAP streams.">
      {(st) => <SwapView st={st} />}
    </Shell>
  );
}
