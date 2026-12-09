import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api';
import { dx } from './store';
import { Callout, Icon, Seg, TokenIcon, useDismiss } from './ui';
import { ReviewModal, TokenModal } from './Overlays';
import {
  MIN_FEE_NANO,
  big,
  blocksToTime,
  decimalsOf,
  findShortestPoolPath,
  fmtBps,
  fmtErg,
  fmtNanoErg,
  fmtPct,
  fmtPrice,
  fmtErgValue,
  fmtRaw,
  lessSlippage,
  parseRaw,
  rawToInputStr,
  shortId,
  toNum,
} from './math';
import s from './dexv2.module.css';

export const DEFAULTS = {
  slippage: 0.005,
  tier: 'erg',
  expiry: 720,
  maxDrop: 0.02,
  fallback: 0,
  direct: false,
};

export const TWAP_DEFAULTS = {
  chunks: 24,
  minInterval: 1,
};

const isDefault = (cfg) => Object.keys(DEFAULTS).every((k) => cfg[k] === DEFAULTS[k]);

function poolLabel(poolId, pools, tokens) {
  const p = (pools || []).find((x) => x.poolId === poolId);
  if (!p) return shortId(poolId, 6, 4);
  if (p.isHub) return 'ERG/LIT hub';
  const tx = tokens?.[p.tokenX]?.ticker ?? shortId(p.tokenX, 4, 2);
  const ty = tokens?.[p.tokenY]?.ticker ?? shortId(p.tokenY, 4, 2);
  return p.kind === 'CL' ? `${tx}/${ty} CL` : `${tx}/${ty}`;
}

function poolKindTag(poolId, pools, legKind) {
  const p = (pools || []).find((x) => x.poolId === poolId);
  if (p?.isHub || legKind === 'hub') return 'Hub';
  if (p?.kind === 'CL' || legKind === 'CL') return 'CL';
  return 'Full range';
}

function execText(ergNano, litRaw, litDec = 9) {
  const e = fmtNanoErg(ergNano);
  if (big(litRaw) > 0n) return `${e} ERG + ${fmtRaw(litRaw, litDec, 2)} LIT`;
  return `${e} ERG`;
}

function SettingsPopover({ cfg, onChange, onClose, st }) {
  const [adv, setAdv] = useState(cfg.direct || cfg.fallback > 0 || cfg.maxDrop !== DEFAULTS.maxDrop);
  const [custom, setCustom] = useState(() =>
    [0.001, 0.005, 0.01].includes(cfg.slippage) ? '' : String(+(cfg.slippage * 100).toFixed(2)),
  );
  const set = (k, v) => onChange({ ...cfg, [k]: v });

  return (
    <div className={s.pop} role="dialog" aria-label="Swap settings">
      <div className={s.popHead}>
        <strong>Settings</strong>
        {!isDefault(cfg) && (
          <button
            type="button"
            className={s.quiet}
            onClick={() => {
              setCustom('');
              onChange(DEFAULTS);
            }}
          >
            Reset
          </button>
        )}
      </div>

      <div className={s.popSec}>
        <span className={s.popLabel}>Slippage</span>
        <div className={s.popRow}>
          <Seg
            label="Slippage"
            options={[
              [0.001, '0.1%'],
              [0.005, '0.5%'],
              [0.01, '1%'],
            ]}
            value={custom ? null : cfg.slippage}
            onChange={(v) => {
              setCustom('');
              set('slippage', v);
            }}
          />
          <label className={`${s.customIn} ${custom ? s.customOn : ''}`}>
            <input
              inputMode="decimal"
              placeholder="Custom"
              value={custom}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9.]/g, '');
                setCustom(v);
                const f = parseFloat(v);
                if (f > 0 && f < 50) set('slippage', f / 100);
              }}
            />
            <span>%</span>
          </label>
        </div>
      </div>

      <div className={s.popSec}>
        <span className={s.popLabel}>Pay the Lithos fee in</span>
        <Seg
          label="Lithos fee tier"
          className={s.segFull}
          options={[
            [
              'erg',
              <span key="e">
                ERG <small>{fmtNanoErg(st.params.minLithosFeeErg)}</small>
              </span>,
            ],
            [
              'lit',
              <span key="l">
                LIT{' '}
                <small>
                  {big(st.litTierQuoteLit) > 0n
                    ? `${fmtNanoErg(st.params.minLitTierErg)} + ${fmtRaw(st.litTierQuoteLit, decimalsOf(st.tokens[st.litTokenId]) || 9, 1)}`
                    : 'unavailable'}
                </small>
              </span>,
            ],
          ]}
          value={cfg.tier}
          onChange={(v) => set('tier', v)}
        />
        <p className={s.popNote}>Protected orders and TWAP streams. Paying part in LIT costs less.</p>
      </div>

      <div className={s.popSec}>
        <span className={s.popLabel}>Order expires after</span>
        <Seg
          label="Expiry"
          className={s.segFull}
          options={[
            [30, '1 hour'],
            [720, '1 day'],
            [5040, '1 week'],
          ]}
          value={cfg.expiry}
          onChange={(v) => set('expiry', v)}
        />
      </div>

      <button type="button" className={s.advToggle} aria-expanded={adv} onClick={() => setAdv((v) => !v)}>
        Advanced <Icon name="down" size={14} />
      </button>
      <div className={`${s.collapse} ${adv ? s.open : ''}`}>
        <div>
          <div className={s.popSec}>
            <span className={s.popLabel}>Largest drop from the last block's price</span>
            <Seg
              label="Max price drop"
              className={s.segFull}
              options={[
                [0.01, '1%'],
                [0.02, '2%'],
                [0.05, '5%'],
              ]}
              value={cfg.maxDrop}
              onChange={(v) => set('maxDrop', v)}
            />
          </div>
          <div className={s.popSec}>
            <span className={s.popLabel}>If no Lithos block fills it, fill publicly after</span>
            <Seg
              label="Public fallback"
              className={s.segFull}
              options={[
                [0, 'Never'],
                [30, '1 hour'],
                [180, '6 hours'],
              ]}
              value={cfg.fallback}
              onChange={(v) => set('fallback', v)}
            />
            {cfg.fallback > 0 && (
              <p className={s.popNote}>
                Adds the {fmtNanoErg(st.params.publicExecFeeErg)} ERG public fee to single-pair protected orders.
              </p>
            )}
          </div>
          <label className={s.switchRow}>
            <span>
              Execute public swaps directly
              <small>Disables Protected swaps and TWAP. Can fail (no-fill) if the pool moves first.</small>
            </span>
            <input type="checkbox" checked={cfg.direct} onChange={(e) => set('direct', e.target.checked)} />
            <i aria-hidden="true" />
          </label>
        </div>
      </div>

      <button type="button" className={s.popDone} onClick={onClose}>
        Done
      </button>
    </div>
  );
}

function TokenField({ label, side, token, amount, onAmount, hint, balanceStr, onPick, onPct, quoting, bad, readOnly }) {
  return (
    <div className={`${s.field} ${side === 'in' ? s.fieldPay : s.fieldRecv} ${bad ? s.fieldBad : ''}`}>
      <div className={s.fieldTop}>
        <label htmlFor={`dx-${side}`}>{label}</label>
        {balanceStr != null && (
          <span className={s.fieldBal}>
            <Icon name="wallet" size={12} /> {balanceStr}
          </span>
        )}
      </div>
      <div className={s.fieldMain}>
        <input
          id={`dx-${side}`}
          className={`${s.amount} ${quoting ? s.quoting : ''}`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={amount}
          readOnly={readOnly}
          tabIndex={readOnly ? -1 : undefined}
          onChange={(e) => onAmount?.(e.target.value)}
        />
        <button
          type="button"
          className={s.tokenBtn}
          onClick={onPick}
          aria-label={`Change token, now ${token.ticker}`}
        >
          <TokenIcon id={token.tokenId} ticker={token.ticker} size={24} />
          <span>{token.ticker}</span>
          <Icon name="down" size={14} />
        </button>
      </div>
      <div className={s.fieldBottom}>
        <span className={`${s.usd} ${quoting ? s.quoting : ''}`}>{hint || '\u00A0'}</span>
        {onPct && (
          <span className={s.pcts}>
            {[
              [0.25, '25%'],
              [0.5, '50%'],
              [1, 'Max'],
            ].map(([p, t]) => (
              <button
                key={t}
                type="button"
                onClick={() => onPct(p)}
                title={p === 1 && token.tokenId === 'ERG' ? 'Keeps ERG back for order fees and margin' : undefined}
              >
                {t}
              </button>
            ))}
          </span>
        )}
      </div>
    </div>
  );
}

function ExecToggle({ mode, best, onPick, protDisabled, pubDisabled, protFeeBps, pubFeeBps }) {
  return (
    <div className={s.exec} role="group" aria-label="Execution mode">
      <button
        type="button"
        disabled={protDisabled}
        aria-pressed={mode === 'protected'}
        className={`${s.execBtn} ${s.exec_protected} ${protDisabled ? s.execDisabled : ''}`}
        title={protDisabled ? 'Disabled while direct public swaps are enabled in Settings' : undefined}
        onClick={() => !protDisabled && onPick('protected')}
      >
        <Icon name="shieldCheck" size={17} />
        <span>
          <strong>Protected</strong>
          <small>{protDisabled ? 'Disabled (direct on)' : `${fmtBps(protFeeBps)} · Lithos block`}</small>
        </span>
        {!protDisabled && best === 'protected' && <em className={s.best}>Best</em>}
      </button>

      <button
        type="button"
        disabled={pubDisabled}
        aria-pressed={mode === 'public'}
        className={`${s.execBtn} ${s.exec_public} ${pubDisabled ? s.execDisabled : ''}`}
        title={pubDisabled ? 'Multi-hop routes settle in Lithos blocks only' : undefined}
        onClick={() => !pubDisabled && onPick('public')}
      >
        <Icon name="bolt" size={17} />
        <span>
          <strong>Public</strong>
          <small>{pubDisabled ? 'Direct pair only' : `${fmtBps(pubFeeBps, 0)} · next block`}</small>
        </span>
        {!pubDisabled && best === 'public' && <em className={s.best}>Best</em>}
      </button>
    </div>
  );
}

/**
 * Dedicated collapsible Route Information panel inside the swap card.
 * Renders single-pool, multi-pool split, multi-hop, and implicit direct+multi-hop split routes
 * cleanly without exposing chain vs standard order contract internals.
 */
function RouteDropdown({ quote, open, onToggle, st }) {
  if (!quote) return null;
  const tokIn = st.tokens[quote.tokenIn] ?? { tokenId: quote.tokenIn, ticker: shortId(quote.tokenIn, 4, 2), decimals: 0 };
  const tokOut = st.tokens[quote.tokenOut] ?? { tokenId: quote.tokenOut, ticker: shortId(quote.tokenOut, 4, 2), decimals: 0 };

  return (
    <div className={s.routeBox}>
      <button type="button" className={s.routeHead} aria-expanded={open} onClick={onToggle}>
        <span className={s.routeHeadLeft}>
          <Icon name="route" size={13} />
          <span>Route</span>
          <strong>{quote.routeSummary}</strong>
        </span>
        <Icon name="down" size={14} className={s.routeChev} />
      </button>

      <div className={`${s.collapse} ${open ? s.open : ''}`}>
        <div>
          <div className={s.routeBody}>
            {quote.routeKind === 'split' && quote.directBranch && quote.chainHops ? (
              <>
                <div className={s.routeBranch}>
                  <div className={s.branchHead}>
                    <span className={s.branchTag}>Direct · {quote.directSharePct}%</span>
                    <small>
                      {fmtRaw(quote.directBranch.amountIn, decimalsOf(tokIn))} {tokIn.ticker} →{' '}
                      {fmtRaw(quote.directBranch.expectedOut, decimalsOf(tokOut))} {tokOut.ticker}
                    </small>
                  </div>
                  <div className={s.hopPath}>
                    <TokenIcon id={quote.tokenIn} ticker={tokIn.ticker} size={16} />
                    <Icon name="arrow" size={11} />
                    {(quote.directBranch.venues || []).map((vid) => (
                      <em key={vid} className={s.venueChip}>
                        {poolLabel(vid, st.pools, st.tokens)}
                      </em>
                    ))}
                    <Icon name="arrow" size={11} />
                    <TokenIcon id={quote.tokenOut} ticker={tokOut.ticker} size={16} />
                  </div>
                </div>

                <div className={s.routeBranch}>
                  <div className={s.branchHead}>
                    <span className={`${s.branchTag} ${s.branchTagProt}`}>
                      Multi-hop · {100 - quote.directSharePct}%
                    </span>
                    <small>
                      {fmtRaw(quote.chainAmountIn, decimalsOf(tokIn))} {tokIn.ticker} →{' '}
                      {fmtRaw(quote.chainExpectedOut, decimalsOf(tokOut))} {tokOut.ticker}
                    </small>
                  </div>
                  {quote.chainHops.map((h, idx) => {
                    const aTok = st.tokens[h.tokenIn] ?? { tokenId: h.tokenIn, ticker: shortId(h.tokenIn, 4, 2), decimals: 0 };
                    const bTok = st.tokens[h.tokenOut] ?? { tokenId: h.tokenOut, ticker: shortId(h.tokenOut, 4, 2), decimals: 0 };
                    return (
                      <div key={idx} className={s.hopRow}>
                        <span className={s.hopPath}>
                          <TokenIcon id={h.tokenIn} ticker={aTok.ticker} size={16} />
                          <span>{aTok.ticker}</span>
                          <Icon name="arrow" size={11} />
                          <TokenIcon id={h.tokenOut} ticker={bTok.ticker} size={16} />
                          <span>{bTok.ticker}</span>
                          {(h.venuesUsed || []).slice(0, 2).map((vid) => (
                            <em key={vid} className={s.venueChip}>
                              {poolKindTag(vid, st.pools)}
                            </em>
                          ))}
                        </span>
                        <small>
                          {fmtRaw(h.amountIn, decimalsOf(aTok))} → {fmtRaw(h.amountOut, decimalsOf(bTok))}
                        </small>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : quote.routeKind === 'chain-only' && quote.chainHops ? (
              <div className={s.routeBranch}>
                {quote.chainHops.map((h, idx) => {
                  const aTok = st.tokens[h.tokenIn] ?? { tokenId: h.tokenIn, ticker: shortId(h.tokenIn, 4, 2), decimals: 0 };
                  const bTok = st.tokens[h.tokenOut] ?? { tokenId: h.tokenOut, ticker: shortId(h.tokenOut, 4, 2), decimals: 0 };
                  return (
                    <div key={idx} className={s.hopRow}>
                      <span className={s.hopPath}>
                        <TokenIcon id={h.tokenIn} ticker={aTok.ticker} size={16} />
                        <span>{aTok.ticker}</span>
                        <Icon name="arrow" size={11} />
                        <TokenIcon id={h.tokenOut} ticker={bTok.ticker} size={16} />
                        <span>{bTok.ticker}</span>
                        {(h.venuesUsed || []).slice(0, 2).map((vid) => (
                          <em key={vid} className={s.venueChip}>
                            {poolKindTag(vid, st.pools)}
                          </em>
                        ))}
                      </span>
                      <small>
                        {fmtRaw(h.amountIn, decimalsOf(aTok))} → {fmtRaw(h.amountOut, decimalsOf(bTok))}
                      </small>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className={s.routeBranch}>
                {(quote.legs || []).map((l, idx) => (
                  <div key={`${l.poolId}-${idx}`} className={s.hopRow}>
                    <span className={s.hopPath}>
                      <TokenIcon id={quote.tokenIn} ticker={tokIn.ticker} size={16} />
                      <Icon name="arrow" size={11} />
                      <TokenIcon id={quote.tokenOut} ticker={tokOut.ticker} size={16} />
                      <em className={s.venueChip}>
                        {poolLabel(l.poolId, st.pools, st.tokens)}
                        {l.shareBps != null && l.shareBps < 10000 ? ` · ${Math.round(l.shareBps / 100)}%` : ''}
                      </em>
                    </span>
                    <small>
                      {fmtRaw(l.amountIn, decimalsOf(tokIn))} → {fmtRaw(l.amountOut, decimalsOf(tokOut))}
                    </small>
                  </div>
                ))}
              </div>
            )}

            {quote.routeSavingRaw > 0n && (
              <p className={s.routeSaving}>
                Routing saves ~{fmtRaw(quote.routeSavingRaw, decimalsOf(tokOut))} {tokOut.ticker} over a single pool (
                {Math.round(st.params.routedTraderBps / 100)}% passed to you).
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Live V2 Swap & TWAP card wired to `/dex/v2/swap`, `/dex/v2/orders`, `/dex/v2/chains`
 * (implicit multi-hop/split routing) and `/dex/v2/streams` (TWAP).
 */
export default function SwapCard({ tin, tout, setPair, cfg, setCfg, chartOn, toggleChart, st }) {
  const [tradeKind, setTradeKind] = useState('swap'); // 'swap' | 'twap'
  const [amountStr, setAmountStr] = useState('');
  const [debStr, setDebStr] = useState('');
  const [pickedMode, setPickedMode] = useState(null);
  const [twap, setTwap] = useState(TWAP_DEFAULTS);
  const [customChunks, setCustomChunks] = useState('');
  const [customInterval, setCustomInterval] = useState('');

  const [routeOpen, setRouteOpen] = useState(false);
  const [feesOpen, setFeesOpen] = useState(false);
  const [gearOpen, setGearOpen] = useState(false);
  const [pickingSide, setPickingSide] = useState(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState(null);
  const [invRate, setInvRate] = useState(false);
  const [spin, setSpin] = useState(0);

  const [quoteState, setQuoteState] = useState({
    loading: false,
    error: null,
    pub: null,
    prot: null,
    twapPlan: null,
  });

  const gearRef = useRef(null);
  const seqRef = useRef(0);
  useDismiss(gearRef, gearOpen, () => setGearOpen(false));

  // If direct public swaps are enabled, force Swap mode (disable TWAP) and clear protected choice.
  useEffect(() => {
    if (cfg.direct) {
      if (tradeKind === 'twap') setTradeKind('swap');
      if (pickedMode === 'protected') setPickedMode(null);
    }
  }, [cfg.direct, tradeKind, pickedMode]);

  useEffect(() => {
    const t = setTimeout(() => setDebStr(amountStr), 320);
    return () => clearTimeout(t);
  }, [amountStr]);

  useEffect(() => {
    setPickedMode(null);
    setPlaceError(null);
  }, [tin, tout]);

  const tokIn = st.tokens[tin] ?? { tokenId: tin, ticker: shortId(tin, 4, 2), decimals: 0, erg: 0, verified: false };
  const tokOut = st.tokens[tout] ?? { tokenId: tout, ticker: shortId(tout, 4, 2), decimals: 0, erg: 0, verified: false };
  const decIn = decimalsOf(tokIn);
  const decOut = decimalsOf(tokOut);
  const litDec = decimalsOf(st.tokens[st.litTokenId]) || 9;
  const litErg = st.tokens[st.litTokenId]?.erg || 0;

  const typedRaw = useMemo(() => parseRaw(amountStr, decIn) ?? 0n, [amountStr, decIn]);
  const debRaw = useMemo(() => parseRaw(debStr, decIn) ?? 0n, [debStr, decIn]);

  const hasDirectPool = useMemo(
    () =>
      (st.pools || []).some(
        (p) =>
          (p.tokenX === tin && p.tokenY === tout && big(p.realY) > 0n) ||
          (p.tokenY === tin && p.tokenX === tout && big(p.realX) > 0n),
      ),
    [st.pools, tin, tout],
  );

  const anyRoute = useMemo(() => !!findShortestPoolPath(st.pools, tin, tout), [st.pools, tin, tout]);

  // Reference pool fees for ExecToggle subtitle
  const refFees = useMemo(() => {
    const p = (st.pools || []).find(
      (x) => (x.tokenX === tin && x.tokenY === tout) || (x.tokenY === tin && x.tokenX === tout),
    );
    if (!p || !p.policy || p.policy.length < 2) return { prot: 45, pub: 100 };
    return {
      pub: Math.max(0, 10000 - Number(p.policy[0])),
      prot: Math.max(0, 10000 - Number(p.policy[1])),
    };
  }, [st.pools, tin, tout]);

  // Sequence-guarded, debounced live quote fetcher. Never runs while ReviewModal is open (quote stays frozen!).
  useEffect(() => {
    if (reviewOpen) return undefined;
    if (!st.connected || !anyRoute || debRaw <= 0n) {
      setQuoteState({ loading: false, error: null, pub: null, prot: null, twapPlan: null });
      return undefined;
    }

    const mySeq = ++seqRef.current;
    const ac = new AbortController();
    setQuoteState((prev) => ({ ...prev, loading: true, error: null }));

    const run = async () => {
      try {
        if (tradeKind === 'twap') {
          if (!hasDirectPool) {
            if (seqRef.current === mySeq) {
              setQuoteState({
                loading: false,
                error: 'TWAP streams require a direct V2 pool on this pair.',
                pub: null,
                prot: null,
                twapPlan: null,
              });
            }
            return;
          }
          // One stream check prices a chunk at today's reserves and plans the stream. The minimum it is
          // sent only has to be valid; the placement sends the one slippage sets.
          const chunks = BigInt(twap.chunks);
          const floorOut = tout === 'ERG' ? MIN_FEE_NANO * chunks : chunks;
          if (debRaw / chunks <= 0n) {
            setQuoteState({
              loading: false,
              error: 'Amount is too small to split into this many chunks.',
              pub: null,
              prot: null,
              twapPlan: null,
            });
            return;
          }
          const plan = await api.checkStream(
            {
              tokenIn: tin,
              tokenOut: tout,
              amountIn: String(debRaw),
              minOutput: String(floorOut),
              chunks: twap.chunks,
              minInterval: twap.minInterval,
              maxDropBps: Math.round(cfg.maxDrop * 10000),
              feeTier: cfg.tier,
            },
            { signal: ac.signal },
          );

          if (seqRef.current !== mySeq) return;
          if (plan.estimatedChunkOut == null) {
            setQuoteState({
              loading: false,
              error: 'No pool this stream names can fill a chunk of this size.',
              pub: null,
              prot: null,
              twapPlan: null,
            });
            return;
          }
          const chunkOutRaw = big(plan.estimatedChunkOut);
          const totalOutRaw = big(plan.estimatedTotalOut);
          const wantedMin = lessSlippage(totalOutRaw, cfg.slippage);
          const chunkMinOutRaw = ((wantedMin < floorOut ? floorOut : wantedMin) + chunks - 1n) / chunks;
          const effFeeBps = plan.effectiveFeeBps ?? refFees.prot;
          const legList = plan.legs || [];
          const summary =
            legList.length === 1
              ? `${poolLabel(legList[0].poolId, st.pools, st.tokens)} · ${plan.chunks} chunks`
              : `${legList.length} pools · ${plan.chunks} chunks`;

          setQuoteState({
            loading: false,
            error: null,
            pub: null,
            prot: null,
            twapPlan: {
              rawPlan: plan,
              tokenIn: tin,
              tokenOut: tout,
              amountInRaw: big(plan.amountIn),
              amountOutRaw: totalOutRaw,
              chunkInRaw: big(plan.chunkIn),
              chunkOutRaw,
              chunkMinOutRaw,
              minOutTotalRaw: chunkMinOutRaw * chunks,
              execErgNano: big(plan.lithosExecFeeErg),
              execLitRaw: big(plan.lithosExecFeeLit),
              streamValueNano: big(plan.streamValue),
              expiryHeight: plan.expiryHeight,
              priceImpactBps: plan.priceImpactBps ?? 0,
              effectiveFeeBps: effFeeBps,
              poolFeeAmountIn: (big(plan.amountIn) * BigInt(effFeeBps)) / 10000n,
              routeKind: 'direct',
              routeSummary: summary,
              legs: legList,
              venues: plan.venues || [],
            },
          });
          return;
        }

        // Standard Swap mode: fetch Public quote (if direct), Direct Protected quote (if direct), and implicit Chained quote!
        const [pubRes, dirProtRes, chainRes] = await Promise.allSettled([
          hasDirectPool
            ? api.checkSwap({ tokenIn: tin, tokenOut: tout, amountIn: String(debRaw) }, { signal: ac.signal })
            : Promise.reject(new Error('no-direct')),
          hasDirectPool && !cfg.direct
            ? api
                .checkOrder(
                  {
                    tokenIn: tin,
                    tokenOut: tout,
                    amountIn: String(debRaw),
                    protected: true,
                    feeTier: cfg.tier,
                    publicFallbackHeight: cfg.fallback > 0 ? st.height + cfg.fallback : 0,
                  },
                  { signal: ac.signal },
                )
            : Promise.reject(new Error('skip-dir-prot')),
          !cfg.direct
            ? api.checkChain(
                {
                  tokenIn: tin,
                  tokenOut: tout,
                  amountIn: String(debRaw),
                  minOutput: '1',
                  splitDirect: true,
                  feeTier: cfg.tier,
                  maxDropBps: Math.round(cfg.maxDrop * 10000),
                  expiryHeight: (st.height || 1) + cfg.expiry,
                },
                { signal: ac.signal },
              )
            : Promise.reject(new Error('skip-chain')),
        ]);

        if (seqRef.current !== mySeq) return;

        // Normalize Public quote
        let pub = null;
        if (pubRes.status === 'fulfilled' && pubRes.value) {
          const r = pubRes.value;
          const legs = r.legs || [];
          const outRaw = big(r.amountOut);
          const execErg = cfg.direct ? MIN_FEE_NANO : big(r.publicExecFeeErg ?? st.params.publicExecFeeErg);
          const routeSummary =
            legs.length === 1
              ? poolLabel(legs[0].poolId, st.pools, st.tokens)
              : `Direct (${legs.length} pools)`;
          pub = {
            tokenIn: tin,
            tokenOut: tout,
            amountInRaw: debRaw,
            amountOutRaw: outRaw,
            priceImpactBps: r.priceImpactBps ?? 0,
            effectiveFeeBps: r.effectiveFeeBps ?? refFees.pub,
            poolFeeAmountIn: big(r.poolFeeAmountIn ?? (debRaw * BigInt(refFees.pub)) / 10000n),
            execErgNano: execErg,
            execLitRaw: 0n,
            legs,
            expectedPoolBoxIds: legs.map((l) => l.poolBoxId),
            venues: legs.map((l) => l.poolId),
            routeKind: 'direct',
            routeSummary,
            routeSavingRaw: 0n,
          };
        }

        // Normalize Protected quote: seamlessly pick direct order vs implicit chained / split route!
        const dirProt = dirProtRes.status === 'fulfilled' ? dirProtRes.value : null;
        const chainPlan = chainRes.status === 'fulfilled' ? chainRes.value : null;

        let prot = null;
        const chainOut = big(chainPlan?.totalExpectedOut ?? 0);

        // The planner compares routes by what the trader keeps, each Lithos fee tier priced in, so its
        // mode is the choice: a chain or split when it says so, the direct order otherwise.
        const useChain =
          chainPlan && (chainPlan.mode === 'split' || chainPlan.mode === 'chain-only') && chainOut > 0n;

        if (useChain) {
          const isSplit = chainPlan.mode === 'split' && chainPlan.direct && chainPlan.chain;
          const hops = chainPlan.chain?.hops || [];
          const hopIntermediates = hops
            .slice(0, -1)
            .map((h) => st.tokens[h.tokenOut]?.ticker ?? shortId(h.tokenOut, 4, 2));
          const viaStr = hopIntermediates.length ? `via ${hopIntermediates.join(' → ')}` : `${hops.length} hops`;
          const directSharePct = isSplit
            ? Math.round((Number(big(chainPlan.direct.amountIn)) / Number(debRaw || 1n)) * 100)
            : 0;
          const routeSummary = isSplit
            ? `Split · ${directSharePct}% direct + ${100 - directSharePct}% ${viaStr}`
            : `${hops.length} hops ${viaStr}`;

          // Effective execution fee paid at settlement (1 tier for V2-only chain, +1 if split adds companion direct order)
          const estTiers = BigInt(chainPlan.chain?.estimatedFeeTiers || 1) + (isSplit ? 1n : 0n);
          const execErgPerTier = big(chainPlan.lithosExecFeeErg ?? st.params.minLithosFeeErg);
          const execLitPerTier = big(chainPlan.lithosExecFeeLit ?? 0);

          // Pool fees compound across hops. Impact is the shortfall left against the pools' midpoints.
          const hopFee = (h) => {
            const p = (st.pools || []).find((x) => (h.venuesUsed || []).includes(x.poolId));
            return p?.policy?.length > 1 ? Math.max(0, 10000 - Number(p.policy[1])) / 10000 : 0.003;
          };
          const chainFeeFrac = 1 - hops.reduce((keep, h) => keep * (1 - hopFee(h)), 1);
          const directFeeFrac = (dirProt?.effectiveFeeBps ?? refFees.prot) / 10000;
          const directShare = isSplit ? directSharePct / 100 : 0;
          const approxFeeFrac = directShare * directFeeFrac + (1 - directShare) * chainFeeFrac;
          const inErg = toNum(debRaw, decIn) * (tokIn.erg || 0);
          const outErg = toNum(chainOut, decOut) * (tokOut.erg || 0);
          const impactEst =
            inErg > 0 && outErg > 0 ? Math.max(0, Math.round((1 - outErg / (inErg * (1 - approxFeeFrac))) * 10000)) : 0;

          prot = {
            tokenIn: tin,
            tokenOut: tout,
            amountInRaw: debRaw,
            amountOutRaw: chainOut,
            priceImpactBps: impactEst,
            effectiveFeeBps: Math.round(approxFeeFrac * 10000),
            poolFeeAmountIn: (debRaw * BigInt(Math.round(approxFeeFrac * 10000))) / 10000n,
            execErgNano: execErgPerTier * estTiers,
            execLitRaw: execLitPerTier * estTiers,
            requiredErgNano:
              big(chainPlan.chain?.requiredErg ?? 0) + big(chainPlan.direct?.orderValue ?? 0),
            routeKind: isSplit ? 'split' : 'chain-only',
            routeSummary,
            directSharePct,
            directBranch: chainPlan.direct,
            chainAmountIn: big(chainPlan.chain?.amountIn ?? 0),
            chainExpectedOut: big(chainPlan.chain?.expectedFinalNet ?? 0),
            chainHops: hops,
            routeSavingRaw: big(chainPlan.chain?.routeSaving ?? 0),
            rawChainPlan: chainPlan,
            venues: chainPlan.chain?.venues || [],
          };
        } else if (dirProt) {
          const legs = dirProt.legs || [];
          const routeSummary =
            legs.length === 1
              ? poolLabel(legs[0].poolId, st.pools, st.tokens)
              : `Direct (${legs.length} pools)`;
          prot = {
            tokenIn: tin,
            tokenOut: tout,
            amountInRaw: debRaw,
            amountOutRaw: big(dirProt.amountOut),
            priceImpactBps: dirProt.priceImpactBps ?? 0,
            effectiveFeeBps: dirProt.effectiveFeeBps ?? refFees.prot,
            poolFeeAmountIn: big(dirProt.poolFeeAmountIn ?? (debRaw * BigInt(refFees.prot)) / 10000n),
            execErgNano: big(dirProt.lithosExecFeeErg ?? st.params.minLithosFeeErg),
            execLitRaw: big(dirProt.lithosExecFeeLit ?? 0),
            publicFallbackFeeNano: cfg.fallback > 0 ? st.params.publicExecFeeErg : 0n,
            legs,
            venues: dirProt.venues || legs.map((l) => l.poolId),
            routeKind: 'direct',
            routeSummary,
            routeSavingRaw: 0n,
          };
        }

        const errMsg = !pub && !prot ? 'No executable V2 route for this amount.' : null;
        setQuoteState({ loading: false, error: errMsg, pub, prot, twapPlan: null });
      } catch (e) {
        if (ac.signal.aborted || seqRef.current !== mySeq) return;
        setQuoteState({
          loading: false,
          error: e?.message || 'Could not fetch quote.',
          pub: null,
          prot: null,
          twapPlan: null,
        });
      }
    };

    run();
    return () => ac.abort();
  }, [
    debRaw,
    tin,
    tout,
    tradeKind,
    cfg.tier,
    cfg.direct,
    cfg.fallback,
    cfg.maxDrop,
    cfg.expiry,
    cfg.slippage,
    twap.chunks,
    twap.minInterval,
    st.connected,
    hasDirectPool,
    anyRoute,
    reviewOpen,
  ]);

  // Best mode: the most output left after execution fees, valued in ERG at the pools' midpoints. An
  // output no pool prices from ERG is compared on output alone.
  const bestCalc = useMemo(() => {
    const { pub, prot } = quoteState;
    if (cfg.direct) return { mode: 'public', savingErg: 0 };
    if (prot && !pub) return { mode: 'protected', savingErg: 0 };
    if (pub && !prot) return { mode: 'public', savingErg: 0 };
    if (!pub || !prot) return { mode: 'protected', savingErg: 0 };

    const outErg = tokOut.erg || 0;
    const netOf = (q) => {
      const out = toNum(q.amountOutRaw, decOut);
      const fees = toNum(q.execErgNano, 9) + toNum(q.execLitRaw, litDec) * litErg;
      return outErg > 0 ? out * outErg - fees : out;
    };
    const diff = netOf(prot) - netOf(pub);
    return { mode: diff >= 0 ? 'protected' : 'public', savingErg: outErg > 0 ? Math.abs(diff) : 0 };
  }, [quoteState.pub, quoteState.prot, cfg.direct, tokOut.erg, decOut, litDec, litErg]);

  const protDisabled = cfg.direct;
  const pubDisabled = !hasDirectPool && anyRoute;
  const mode = protDisabled ? 'public' : pubDisabled ? 'protected' : pickedMode ?? bestCalc.mode;

  const activeQuote = tradeKind === 'twap' ? quoteState.twapPlan : mode === 'protected' ? quoteState.prot : quoteState.pub;
  const quoting = (amountStr !== debStr && typedRaw > 0n) || quoteState.loading;
  const live = !!activeQuote && debRaw > 0n && !quoteState.error;

  const minOutRaw = live
    ? tradeKind === 'twap'
      ? activeQuote.minOutTotalRaw
      : lessSlippage(activeQuote.amountOutRaw, cfg.slippage)
    : 0n;

  // Balance & fee sufficiency check
  const balIn = st.balances[tin] ?? 0n;
  const balErg = st.balances.ERG ?? 0n;
  const balLit = st.balances[st.litTokenId] ?? 0n;

  const requiredErg = useMemo(() => {
    if (typedRaw <= 0n) return 0n;
    const baseIn = tin === 'ERG' ? typedRaw : 0n;
    const synced = debRaw === typedRaw;
    if (tradeKind === 'twap') {
      if (synced && activeQuote?.streamValueNano) return activeQuote.streamValueNano + MIN_FEE_NANO;
      const perChunk = cfg.tier === 'lit' ? st.params.minLitTierErg : st.params.minLithosFeeErg;
      const payoutPad = tout === 'ERG' ? 0n : MIN_FEE_NANO;
      return baseIn + (perChunk + payoutPad) * BigInt(twap.chunks) + 2n * MIN_FEE_NANO;
    }
    if (mode === 'protected') {
      if (synced && activeQuote?.requiredErgNano) return activeQuote.requiredErgNano + 2n * MIN_FEE_NANO;
      const ex = cfg.tier === 'lit' ? st.params.minLitTierErg : st.params.minLithosFeeErg;
      const fb = cfg.fallback > 0 ? st.params.publicExecFeeErg : 0n;
      const maxEx = ex > fb ? ex : fb;
      return baseIn + maxEx + 2n * MIN_FEE_NANO;
    }
    if (cfg.direct) return baseIn + 2n * MIN_FEE_NANO;
    return baseIn + st.params.publicExecFeeErg + 2n * MIN_FEE_NANO;
  }, [typedRaw, debRaw, tin, tout, tradeKind, activeQuote, cfg.tier, cfg.fallback, cfg.direct, mode, st.params, twap.chunks]);

  const requiredLit = useMemo(() => {
    if (typedRaw <= 0n) return 0n;
    const baseIn = tin === st.litTokenId ? typedRaw : 0n;
    if (cfg.tier !== 'lit') return baseIn;
    if (tradeKind === 'twap') {
      return baseIn + (activeQuote?.execLitRaw ?? st.litTierQuoteLit) * BigInt(twap.chunks);
    }
    if (mode === 'protected') {
      return baseIn + (activeQuote?.execLitRaw ?? st.litTierQuoteLit);
    }
    return baseIn;
  }, [typedRaw, tin, st.litTokenId, cfg.tier, tradeKind, activeQuote, st.litTierQuoteLit, twap.chunks, mode]);

  const shortToken = st.hasKey && st.wallet && typedRaw > 0n && typedRaw > balIn;
  const shortErg = st.hasKey && st.wallet && typedRaw > 0n && balErg < requiredErg;
  const shortLit = st.hasKey && st.wallet && typedRaw > 0n && requiredLit > 0n && balLit < requiredLit;
  const short = shortToken || shortErg || shortLit;
  const shortWhat = shortToken ? tokIn.ticker : shortErg ? 'ERG for fees' : 'LIT for the fee';

  const setAmount = (v) => {
    const clean = v.replace(/,/g, '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
    setAmountStr(clean);
  };

  const applyPct = (p) => {
    if (!st.wallet) return;
    let raw = (balIn * BigInt(Math.round(p * 10000))) / 10000n;
    if (p === 1 && tin === 'ERG') {
      const perChunk =
        (cfg.tier === 'lit' ? st.params.minLitTierErg : st.params.minLithosFeeErg) +
        (tout === 'ERG' ? 0n : MIN_FEE_NANO);
      const reserve =
        tradeKind === 'twap'
          ? perChunk * BigInt(twap.chunks) + 3n * MIN_FEE_NANO
          : st.params.minLithosFeeErg * 2n + 3n * MIN_FEE_NANO;
      raw = balIn > reserve ? balIn - reserve : 0n;
    }
    const str = rawToInputStr(raw, decIn, 6);
    setAmountStr(str);
    setDebStr(str);
  };

  const flip = () => {
    setSpin((n) => n + 1);
    if (live && activeQuote.amountOutRaw > 0n) {
      const str = rawToInputStr(activeQuote.amountOutRaw, decOut, 6);
      setAmountStr(str);
      setDebStr(str);
    }
    setPair(tout, tin);
  };

  const pickToken = (id) => {
    if (pickingSide === 'in') setPair(id, id === tout ? tin : tout);
    else setPair(id === tin ? tout : tin, id);
    setPickingSide(null);
  };

  // Total fee summary in ERG for the collapsed summary bar
  const totalFeeErg = useMemo(() => {
    if (!live) return 0;
    const poolFeeErg = toNum(activeQuote.poolFeeAmountIn ?? 0n, decIn) * (tokIn.erg || 0);
    const mult = tradeKind === 'twap' ? twap.chunks : 1;
    const execErg =
      (toNum(activeQuote.execErgNano ?? 0n, 9) + toNum(activeQuote.execLitRaw ?? 0n, litDec) * litErg) * mult;
    return poolFeeErg + execErg;
  }, [live, activeQuote, tokIn.erg, decIn, litDec, litErg, tradeKind, twap.chunks]);

  // Execute trade against real LithosDex V2 API!
  const handleConfirm = async () => {
    if (!activeQuote) return;
    setPlacing(true);
    setPlaceError(null);
    const expiryHeight = (st.height || 1) + cfg.expiry;
    const maxDropBps = Math.round(cfg.maxDrop * 10000);

    try {
      if (tradeKind === 'twap') {
        const res = await api.placeStream({
          tokenIn: tin,
          tokenOut: tout,
          amountIn: String(debRaw),
          minOutput: String(activeQuote.minOutTotalRaw),
          chunks: twap.chunks,
          minInterval: twap.minInterval,
          maxDropBps,
          feeTier: cfg.tier,
          venues: activeQuote.venues?.length ? activeQuote.venues : undefined,
        });
        dx.trackPlacedOrder({
          orderId: res.streamBoxId,
          rootOrderId: res.streamBoxId,
          orderKind: 'stream',
          mode: 'protected',
          status: 'pending',
          tokenIn: tin,
          tokenOut: tout,
          amountIn: res.amountIn,
          minOutput: String(big(res.chunkMinOut) * BigInt(res.chunks)),
          expectedOut: String(activeQuote.amountOutRaw),
          filledAmountOut: '0',
          placementTxId: res.txId,
          creationHeight: st.height,
          expiryHeight: res.expiryHeight,
          chunksTotal: res.chunks,
          chunksLeft: res.chunks,
          chunkIn: res.chunkIn,
          chunkMinOut: res.chunkMinOut,
          minInterval: res.minInterval,
          nextFillHeight: res.startHeight,
        });
        dx.notify(
          `TWAP stream placed · ${res.chunks} chunks`,
          `Tx ${shortId(res.txId)} · fills across Lithos blocks.`,
          api.outcomeOf(res) === 'uncertain' ? 'warn' : 'good',
        );
      } else if (mode === 'protected' && activeQuote.routeKind !== 'direct') {
        // Implicit chained order (chain-only or direct+chain split)
        const res = await api.placeChain({
          tokenIn: tin,
          tokenOut: tout,
          amountIn: String(debRaw),
          minOutput: String(minOutRaw),
          splitDirect: true,
          feeTier: cfg.tier,
          maxDropBps,
          expiryHeight,
        });
        // A split signs its direct order in a transaction of its own, sent only once the chain's is accepted
        const directBoxId = res.directOrder?.orderBoxId;
        const directSent =
          !!directBoxId && res.directOrder?.outcome !== 'unsent' && res.directOrder?.outcome !== 'rejected';
        dx.trackPlacedOrder({
          orderId: res.chainBoxId,
          rootOrderId: res.chainBoxId,
          orderKind: 'chain',
          mode: 'protected',
          status: 'pending',
          tokenIn: tin,
          tokenOut: tout,
          amountIn: res.chain?.amountIn || String(debRaw),
          minOutput: res.chain?.minOutput || String(minOutRaw),
          expectedOut: res.chain?.expectedFinalNet || String(activeQuote.amountOutRaw),
          filledAmountOut: '0',
          placementTxId: res.txId,
          creationHeight: st.height,
          expiryHeight,
          currentHop: 0,
          totalHops: res.chain?.hops?.length || 2,
          path: (res.chain?.path || []).map((x) => x.asset),
          exitFeeApplies: false,
          companionOrderId: directSent ? directBoxId : null,
        });
        if (directSent && res.direct) {
          dx.trackPlacedOrder({
            orderId: directBoxId,
            rootOrderId: directBoxId,
            orderKind: 'order',
            mode: 'protected',
            status: 'pending',
            tokenIn: tin,
            tokenOut: tout,
            amountIn: res.direct.amountIn,
            minOutput: res.direct.minOutput,
            expectedOut: res.direct.expectedOut,
            filledAmountOut: '0',
            placementTxId: res.directOrder.txId,
            companionOrderId: res.chainBoxId,
            creationHeight: st.height,
            expiryHeight,
          });
        }
        dx.notify(
          'Protected order placed',
          `Tx ${shortId(res.txId)} · settles atomically in the next Lithos block.`,
          api.outcomeOf(res) === 'uncertain' ? 'warn' : 'good',
        );
      } else if (mode === 'protected') {
        const res = await api.placeOrder({
          tokenIn: tin,
          tokenOut: tout,
          amountIn: String(debRaw),
          minOutput: String(minOutRaw),
          protected: true,
          feeTier: cfg.tier,
          maxDropBps,
          expiryHeight,
          publicFallbackHeight: cfg.fallback > 0 ? st.height + cfg.fallback : 0,
          venues: activeQuote.venues?.length ? activeQuote.venues : undefined,
        });
        dx.trackPlacedOrder({
          orderId: res.orderBoxId,
          rootOrderId: res.orderBoxId,
          orderKind: 'order',
          mode: 'protected',
          status: 'pending',
          tokenIn: tin,
          tokenOut: tout,
          amountIn: String(debRaw),
          minOutput: String(minOutRaw),
          expectedOut: String(activeQuote.amountOutRaw),
          filledAmountOut: '0',
          placementTxId: res.txId,
          creationHeight: st.height,
          expiryHeight,
          fallbackHeight: cfg.fallback > 0 ? st.height + cfg.fallback : 0,
        });
        dx.notify(
          'Protected order placed',
          `Tx ${shortId(res.txId)} · fills in the next Lithos block.`,
          api.outcomeOf(res) === 'uncertain' ? 'warn' : 'good',
        );
      } else {
        // Public swap (order-backed by default, or direct: true)
        const res = await api.executeSwap({
          tokenIn: tin,
          tokenOut: tout,
          amountIn: String(debRaw),
          minOutput: String(minOutRaw),
          direct: cfg.direct,
          expectedPoolBoxIds: cfg.direct ? activeQuote.expectedPoolBoxIds : undefined,
          expiryHeight: cfg.direct ? undefined : expiryHeight,
          maxDropBps,
        });
        if (!cfg.direct && res.orderBoxId) {
          dx.trackPlacedOrder({
            orderId: res.orderBoxId,
            rootOrderId: res.orderBoxId,
            orderKind: 'order',
            mode: 'public',
            status: 'pending',
            tokenIn: tin,
            tokenOut: tout,
            amountIn: String(debRaw),
            minOutput: String(minOutRaw),
            expectedOut: String(activeQuote.amountOutRaw),
            filledAmountOut: '0',
            placementTxId: res.txId,
            creationHeight: st.height,
            expiryHeight: res.expiryHeight || expiryHeight,
            fallbackHeight: st.height,
          });
        }
        dx.notify(
          cfg.direct ? 'Direct swap broadcast' : 'Public order placed',
          cfg.direct
            ? `Tx ${shortId(res.txId)} · spent the pool directly.`
            : `Tx ${shortId(res.txId)} · fills in the next normal block.`,
          api.outcomeOf(res) === 'uncertain' ? 'warn' : 'good',
        );
      }

      setReviewOpen(false);
      setAmountStr('');
      setDebStr('');
      await dx.refresh();
    } catch (e) {
      if (e instanceof api.StateChangedError) {
        setPlaceError('The pool moved before your direct swap landed (contention). Close review to refresh the quote and retry.');
      } else {
        setPlaceError(e?.message || 'Transaction failed.');
      }
    } finally {
      setPlacing(false);
    }
  };

  let cta = tradeKind === 'twap' ? 'Review TWAP' : 'Review swap';
  if (!st.connected) cta = 'Client offline';
  else if (!st.hasKey) cta = 'Connect your client';
  else if (!anyRoute) cta = 'No V2 route for this pair';
  else if (tradeKind === 'twap' && !hasDirectPool) cta = 'TWAP needs a direct pool';
  else if (!(typedRaw > 0n)) cta = 'Enter an amount';
  else if (short) cta = `Not enough ${shortWhat}`;
  else if (quoting) cta = 'Fetching quote…';
  else if (quoteState.error) cta = 'Quote unavailable';

  const ready = cta === 'Review swap' || cta === 'Review TWAP';
  const connectCta = cta === 'Connect your client';

  const amtInNum = toNum(typedRaw, decIn);
  const amtOutNum = live ? toNum(activeQuote.amountOutRaw, decOut) : 0;
  const rate = live && amtInNum > 0 && amtOutNum > 0 ? (invRate ? amtInNum / amtOutNum : amtOutNum / amtInNum) : null;
  const [rTokA, rTokB] = invRate ? [tokOut, tokIn] : [tokIn, tokOut];

  const execSentence = (() => {
    if (cfg.direct) return null;
    const waitHint =
      st.avgLithosWaitBlocks > 0 ? ` (${blocksToTime(st.avgLithosWaitBlocks)})` : '';
    const what =
      mode === 'protected'
        ? `Fills in the next Lithos block${waitHint} at one shared price, so no one can sandwich it.`
        : 'Fills in the next normal block at the public fee.';
    if (!live || pubDisabled || bestCalc.savingErg < 0.0005) return [what, null];
    if (mode === bestCalc.mode) {
      return [
        what,
        mode === 'protected'
          ? `Saves ${fmtErg(bestCalc.savingErg)} ERG against Public.`
          : 'Cheaper than Protected at this size.',
      ];
    }
    return [
      what,
      `Costs ${fmtErg(bestCalc.savingErg)} ERG more than ${bestCalc.mode === 'protected' ? 'Protected' : 'Public'}.`,
    ];
  })();

  const impactFrac = live ? (activeQuote.priceImpactBps || 0) / 10000 : 0;

  return (
    <section className={s.card} aria-label="Swap">
      <div className={s.cardHead}>
        <Seg
          label="Order type"
          options={[
            ['swap', 'Swap'],
            ['twap', 'TWAP', cfg.direct ? 'Disabled while direct public swaps are enabled' : 'Split across Lithos blocks', cfg.direct],
          ]}
          value={tradeKind}
          onChange={setTradeKind}
        />
        <div className={s.cardTools} ref={gearRef}>
          <button
            type="button"
            className={`${s.iconBtn} ${chartOn ? s.iconOn : ''}`}
            onClick={toggleChart}
            aria-pressed={chartOn}
            title={chartOn ? 'Hide the chart' : 'Show the chart'}
          >
            <Icon name="chart" size={17} />
          </button>
          <button
            type="button"
            className={`${s.iconBtn} ${gearOpen ? s.iconOn : ''}`}
            onClick={() => setGearOpen((v) => !v)}
            aria-expanded={gearOpen}
            title="Settings"
          >
            <Icon name="gear" size={17} />
            {!isDefault(cfg) && <i className={s.gearDot} aria-label="Settings changed" />}
          </button>
          {gearOpen && <SettingsPopover cfg={cfg} onChange={setCfg} onClose={() => setGearOpen(false)} st={st} />}
        </div>
      </div>

      <div className={s.fields}>
        <TokenField
          label={tradeKind === 'twap' ? 'Total you sell' : 'You pay'}
          side="in"
          token={tokIn}
          amount={amountStr}
          onAmount={setAmount}
          hint={tin !== 'ERG' ? fmtErgValue(amtInNum * (tokIn.erg || 0)) : ''}
          balanceStr={st.wallet ? fmtRaw(balIn, decIn) : null}
          onPick={() => setPickingSide('in')}
          onPct={st.wallet && balIn > 0n ? applyPct : null}
          bad={shortToken}
        />
        <div className={s.flipWrap}>
          <button
            type="button"
            className={s.flip}
            onClick={flip}
            aria-label="Swap the two tokens"
            style={{ '--spin': `${spin * 180}deg` }}
          >
            <Icon name="arrowDown" size={17} stroke={2} />
          </button>
        </div>
        <TokenField
          label={tradeKind === 'twap' ? 'Estimated total received' : 'You receive'}
          side="out"
          token={tokOut}
          amount={live ? fmtRaw(activeQuote.amountOutRaw, decOut) : ''}
          hint={live && tout !== 'ERG' ? fmtErgValue(amtOutNum * (tokOut.erg || 0)) : ''}
          balanceStr={st.wallet ? fmtRaw(st.balances[tout] ?? 0n, decOut) : null}
          onPick={() => setPickingSide('out')}
          quoting={quoting}
          readOnly
        />
      </div>

      {/* TWAP schedule controls */}
      {tradeKind === 'twap' && (
        <div className={s.twapBox}>
          <div className={s.twapRow}>
            <span className={s.popLabel}>Chunks</span>
            <div className={s.popRow}>
              <Seg
                label="TWAP chunks"
                options={[
                  [6, '6'],
                  [12, '12'],
                  [24, '24'],
                  [48, '48'],
                ]}
                value={customChunks ? null : twap.chunks}
                onChange={(v) => {
                  setCustomChunks('');
                  setTwap((t) => ({ ...t, chunks: v }));
                }}
              />
              <label className={`${s.customIn} ${s.twapCustom} ${customChunks ? s.customOn : ''}`}>
                <input
                  inputMode="numeric"
                  placeholder="1–720"
                  value={customChunks}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9]/g, '');
                    setCustomChunks(v);
                    const n = parseInt(v, 10);
                    if (n >= 1 && n <= 720) setTwap((t) => ({ ...t, chunks: n }));
                  }}
                />
              </label>
            </div>
          </div>

          <div className={s.twapRow}>
            <span className={s.popLabel}>Min interval (blocks)</span>
            <div className={s.popRow}>
              <Seg
                label="Min interval"
                options={[
                  [1, '1'],
                  [5, '5'],
                  [15, '15'],
                  [30, '30'],
                ]}
                value={customInterval ? null : twap.minInterval}
                onChange={(v) => {
                  setCustomInterval('');
                  setTwap((t) => ({ ...t, minInterval: v }));
                }}
              />
              <label className={`${s.customIn} ${s.twapCustom} ${customInterval ? s.customOn : ''}`}>
                <input
                  inputMode="numeric"
                  placeholder="Blks"
                  value={customInterval}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9]/g, '');
                    setCustomInterval(v);
                    const n = parseInt(v, 10);
                    if (n >= 1 && n <= 720) setTwap((t) => ({ ...t, minInterval: n }));
                  }}
                />
              </label>
            </div>
          </div>

          <div className={s.twapMeta}>
            <span>
              <small>Per chunk</small>
              {live
                ? `${fmtRaw(activeQuote.chunkInRaw, decIn)} ${tokIn.ticker} → ~${fmtRaw(activeQuote.chunkOutRaw, decOut)} ${tokOut.ticker}`
                : `1/${twap.chunks} of input`}
            </span>
            <span>
              <small>Est. span</small>
              {blocksToTime(twap.chunks * Math.max(twap.minInterval, st.avgLithosWaitBlocks || 3))}
            </span>
          </div>
        </div>
      )}

      {/* Execution mode selector (Swap mode) */}
      {tradeKind === 'swap' && anyRoute && (
        <>
          <ExecToggle
            mode={mode}
            best={live && !protDisabled && !pubDisabled ? bestCalc.mode : null}
            onPick={setPickedMode}
            protDisabled={protDisabled}
            pubDisabled={pubDisabled}
            protFeeBps={refFees.prot}
            pubFeeBps={refFees.pub}
          />

          {cfg.direct ? (
            <div className={s.directWarnWrap}>
              <Callout tone="warn" icon="alert">
                <strong>Direct swaps enabled — Protected swaps disabled.</strong> Direct transactions spend the pool
                box immediately and can fail (no-fill) due to contention if another trade or Lithos block moves the pool
                first.{' '}
                <button
                  type="button"
                  className={s.inlineLink}
                  onClick={() => setCfg({ ...cfg, direct: false })}
                >
                  Turn off direct mode
                </button>
              </Callout>
            </div>
          ) : (
            execSentence && (
              <p className={`${s.execNote} ${s[`note_${mode}`]}`} key={mode}>
                <Icon name={mode === 'protected' ? 'shield' : 'clock'} size={13} />
                <span>
                  {execSentence[0]}{' '}
                  {execSentence[1] && <b className={mode === bestCalc.mode ? s.good : s.warn}>{execSentence[1]}</b>}
                </span>
              </p>
            )
          )}
        </>
      )}

      {quoteState.error && typedRaw > 0n && (
        <div className={s.directWarnWrap}>
          <Callout tone="bad" icon="alert">
            {quoteState.error}
          </Callout>
        </div>
      )}

      {/* Dedicated Route dropdown & Fees dropdown */}
      {live && (
        <div className={s.summary}>
          <RouteDropdown
            quote={activeQuote}
            open={routeOpen}
            onToggle={() => setRouteOpen((v) => !v)}
            st={st}
          />

          <div className={s.summaryLine}>
            <button type="button" className={s.rate} onClick={() => setInvRate((v) => !v)} title="Invert rate">
              1 {rTokA.ticker} = {fmtPrice(rate)} {rTokB.ticker}
              {rTokA.tokenId !== 'ERG' && rTokA.erg > 0 && <small>{fmtErgValue(rTokA.erg)}</small>}
            </button>
            <button
              type="button"
              className={s.feeSum}
              onClick={() => setFeesOpen((v) => !v)}
              aria-expanded={feesOpen}
            >
              Fees ≈ {fmtErg(totalFeeErg)} ERG
              <Icon name="down" size={14} />
            </button>
          </div>

          <div className={`${s.collapse} ${feesOpen ? s.open : ''}`}>
            <div>
              <dl className={s.rows}>
                <div>
                  <dt>{tradeKind === 'twap' ? 'Minimum per chunk' : 'Minimum received'}</dt>
                  <dd>
                    {tradeKind === 'twap'
                      ? `${fmtRaw(activeQuote.chunkMinOutRaw, decOut)} ${tokOut.ticker}`
                      : `${fmtRaw(minOutRaw, decOut)} ${tokOut.ticker}`}
                  </dd>
                </div>
                <div>
                  <dt>Price impact</dt>
                  <dd className={impactFrac > 0.03 ? s.bad : impactFrac > 0.01 ? s.warn : ''}>
                    {impactFrac < 0.0001 ? '<0.01%' : fmtPct(impactFrac)}
                  </dd>
                </div>
                <div>
                  <dt>Pool fee</dt>
                  <dd>{fmtBps(activeQuote.effectiveFeeBps)}</dd>
                </div>
                <div>
                  <dt>
                    {tradeKind === 'twap'
                      ? 'Lithos fee (per chunk)'
                      : mode === 'protected'
                        ? 'Lithos fee'
                        : cfg.direct
                          ? 'Network fee'
                          : 'Executor fee'}
                  </dt>
                  <dd>
                    {cfg.direct
                      ? '~0.001 ERG'
                      : execText(activeQuote.execErgNano, activeQuote.execLitRaw, litDec)}
                    {tradeKind === 'twap' && <small> × {twap.chunks}</small>}
                  </dd>
                </div>
                {!cfg.direct && (
                  <div>
                    <dt>Expires</dt>
                    <dd>
                      {tradeKind === 'twap' && activeQuote.expiryHeight
                        ? `#${activeQuote.expiryHeight.toLocaleString('en-US')}`
                        : `${cfg.expiry.toLocaleString('en-US')} blocks · ${blocksToTime(cfg.expiry)}`}
                    </dd>
                  </div>
                )}
              </dl>
              {(mode === 'protected' || tradeKind === 'twap') && (
                <p className={s.maybe}>
                  May fill better if it crosses another order in the same Lithos block. Never worse than the minimum.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        className={`${s.cta} ${short ? s.ctaBad : ''}`}
        disabled={!ready && !connectCta}
        onClick={() => {
          if (connectCta) {
            dx.openSettings();
          } else {
            setPlaceError(null);
            setReviewOpen(true);
          }
        }}
      >
        <span>{cta}</span>
      </button>

      {pickingSide && (
        <TokenModal
          side={pickingSide}
          current={pickingSide === 'in' ? tin : tout}
          other={pickingSide === 'in' ? tout : tin}
          st={st}
          onPick={pickToken}
          onClose={() => setPickingSide(null)}
        />
      )}

      {reviewOpen && live && (
        <ReviewModal
          tradeKind={tradeKind}
          quote={activeQuote}
          tin={tin}
          tout={tout}
          amountRaw={debRaw}
          minOutRaw={minOutRaw}
          mode={mode}
          settings={cfg}
          twap={twap}
          st={st}
          placing={placing}
          error={placeError}
          onConfirm={handleConfirm}
          onClose={() => !placing && setReviewOpen(false)}
        />
      )}
    </section>
  );
}
