import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api';
import { dx } from './store';
import { Callout, Icon, Modal, Seg, TokenIcon } from './ui';
import { ReviewModal, TokenModal, ownFloorNote, recoveredOutText } from './Overlays';
import { RouteCompare, RoutingFeeNote, netCompare, routeWarnings } from './RouteCompare';
import {
  DEFAULT_LIMIT_EXPIRY_BLOCKS,
  DEFAULT_LIMIT_FILLS,
  MIN_FEE_NANO,
  big,
  blocksToTime,
  ceilDiv,
  chunksAboveFloor,
  clPositionName,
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
  limitMinOutFromPrice,
  nanoErgToRaw,
  parseRaw,
  poolSpotPrice,
  rawToInputStr,
  shortId,
  toNum,
  twapFloor,
  routeVolatility,
  WAIT_CAUTION_LITHOS_SHARE,
  WAIT_CAUTION_VOL_BPS,
} from './math';
import s from './dexv2.module.css';

export const DEFAULTS = {
  slippage: 0.005,
  twapFloor: 0.05,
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

export const LIMIT_DEFAULTS = {
  expiryBlocks: DEFAULT_LIMIT_EXPIRY_BLOCKS,
  maxFills: DEFAULT_LIMIT_FILLS,
  minInterval: 1,
};

const maxRaw = (a, b) => (a > b ? a : b);

const LIMIT_OFFSETS = [
  ['market', 'Market', 0],
  ['p1', '+1%', 0.01],
  ['p2', '+2%', 0.02],
  ['p5', '+5%', 0.05],
  ['p10', '+10%', 0.1],
];

const isDefault = (cfg) => Object.keys(DEFAULTS).every((k) => cfg[k] === DEFAULTS[k]);

// A direct-only plan is a regular protected order. Its venues are price references, not swap legs.
function directOnlyQuote(plan, tokenIn, tokenOut, amountIn) {
  const direct = plan?.direct;
  if (plan?.mode !== 'direct-only' || !direct || plan.tokenIn !== tokenIn || plan.tokenOut !== tokenOut ||
      plan.amountIn !== String(amountIn) || direct.amountIn !== plan.amountIn ||
      direct.expectedOut !== plan.totalExpectedOut || big(direct.expectedOut) <= 0n ||
      !Array.isArray(direct.venues) || !direct.venues.length) return null;
  return {
    amountOut: direct.expectedOut,
    venues: direct.venues,
    lithosExecFeeErg: plan.lithosExecFeeErg,
    lithosExecFeeLit: plan.lithosExecFeeLit,
  };
}

function poolLabel(poolId, pools, tokens, legKind, v1HubPoolId) {
  if (legKind === 'v1-hub' || (v1HubPoolId && poolId === v1HubPoolId)) return 'V1 ERG/LIT hub';
  if (legKind === 'mew') return `Mew · ${shortId(poolId, 5, 4)}`;
  if (legKind === 'legacy') return `ErgoDEX · ${shortId(poolId, 5, 4)}`;
  const p = (pools || []).find((x) => x.poolId === poolId);
  if (!p) return shortId(poolId, 6, 4);
  if (p.isHub) return 'ERG/LIT hub';
  const tx = tokens?.[p.tokenX]?.ticker ?? shortId(p.tokenX, 4, 2);
  const ty = tokens?.[p.tokenY]?.ticker ?? shortId(p.tokenY, 4, 2);
  return p.kind === 'CL' ? clPositionName(tx, ty) : `${tx}/${ty}`;
}

function poolKindTag(poolId, pools, legKind, v1HubPoolId, hopLegacy) {
  if (legKind === 'v1-hub' || (v1HubPoolId && poolId === v1HubPoolId)) return 'V1 hub';
  if (legKind === 'mew') return 'Mew';
  if (legKind === 'legacy') return 'ErgoDEX';
  const p = (pools || []).find((x) => x.poolId === poolId);
  if (p?.isHub || legKind === 'hub') return 'Hub';
  if (p?.kind === 'CL' || legKind === 'CL') return 'CL';
  if (p) return 'Full range';
  // Unlisted in GET /dex/v2/pools: ErgoDEX sets `legacy: true` (one-per-tx), Mew sets `legacy: false`
  if (hopLegacy === true) return 'ErgoDEX';
  if (hopLegacy === false) return 'Mew';
  return 'External';
}

function execText(ergNano, litRaw, litDec = 9) {
  const e = fmtNanoErg(ergNano);
  if (big(litRaw) > 0n) return `${e} ERG + ${fmtRaw(litRaw, litDec, 2)} LIT`;
  return `${e} ERG`;
}

function fmtPriceInput(n) {
  if (!(n > 0) || !Number.isFinite(n)) return '';
  if (n >= 1000) return String(Number(n.toFixed(2)));
  if (n >= 1) return String(Number(n.toPrecision(6)));
  return String(Number(n.toPrecision(5)));
}

function SwapSettings({ cfg, onChange, onClose, st }) {
  const [adv, setAdv] = useState(cfg.direct || cfg.fallback > 0 || cfg.maxDrop !== DEFAULTS.maxDrop);
  const [custom, setCustom] = useState(() =>
    [0.001, 0.005, 0.01].includes(cfg.slippage) ? '' : String(+(cfg.slippage * 100).toFixed(2)),
  );
  const [customFloor, setCustomFloor] = useState(() =>
    [0.02, 0.05, 0.1].includes(cfg.twapFloor) ? '' : String(+(cfg.twapFloor * 100).toFixed(2)),
  );
  const set = (k, v) => onChange({ ...cfg, [k]: v });
  const recFallback = Math.max(1, Math.round(st.recommendedFallbackBlocks || 30));
  const fallbackOptions = [
    [0, 'Never'],
    [recFallback, `Suggested ${blocksToTime(recFallback)}`],
    ...[
      [30, '1 hour'],
      [180, '6 hours'],
    ].filter(([b]) => b !== recFallback),
  ];

  return (
    <Modal
      title="Swap settings"
      icon="sliders"
      onClose={onClose}
      foot={
        <div className={s.modalFootRow}>
          {!isDefault(cfg) && (
            <button
              type="button"
              className={s.quiet}
              onClick={() => {
                setCustom('');
                setCustomFloor('');
                onChange(DEFAULTS);
              }}
            >
              Reset defaults
            </button>
          )}
          <button type="button" className={`${s.cta} ${s.ctaCompact}`} onClick={onClose}>Done</button>
        </div>
      }
    >
      <div className={s.popSec}>
        <span className={s.popLabel}>Slippage tolerance</span>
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
              aria-label="Custom slippage percentage"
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
        <span className={s.popLabel}>TWAP floor, below a chunk&apos;s quote</span>
        <div className={s.popRow}>
          <Seg
            label="TWAP floor"
            options={[
              [0.02, '2%'],
              [0.05, '5%'],
              [0.1, '10%'],
            ]}
            value={customFloor ? null : cfg.twapFloor}
            onChange={(v) => {
              setCustomFloor('');
              set('twapFloor', v);
            }}
          />
          <label className={`${s.customIn} ${customFloor ? s.customOn : ''}`}>
            <input
              inputMode="decimal"
              placeholder="Custom"
              aria-label="Custom TWAP floor percentage"
              value={customFloor}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9.]/g, '');
                setCustomFloor(v);
                const f = parseFloat(v);
                if (f > 0 && f < 50) set('twapFloor', f / 100);
              }}
            />
            <span>%</span>
          </label>
        </div>
        <p className={s.popNote}>Chunks wait while the price is below the floor.</p>
      </div>

      <div className={s.popSec}>
        <span className={s.popLabel}>Lithos fee</span>
        <Seg
          label="Lithos fee tier"
          className={s.segFull}
          options={[
            [
              'erg',
              <span key="e">
                <TokenIcon id="ERG" ticker="ERG" size={16} /> {fmtNanoErg(st.params.minLithosFeeErg)} ERG
              </span>,
            ],
            [
              'lit',
              <span key="l">
                <TokenIcon id={st.litTokenId} ticker="LIT" size={16} />
                {big(st.litTierQuoteLit) > 0n
                  ? `${fmtNanoErg(st.params.minLitTierErg)} ERG + ${fmtRaw(st.litTierQuoteLit, decimalsOf(st.tokens[st.litTokenId]) || 9, 1)} LIT`
                  : 'LIT unavailable'}
              </span>,
            ],
          ]}
          value={cfg.tier}
          onChange={(v) => set('tier', v)}
        />
        <p className={s.popNote}>Applies to protected swaps, limit orders and TWAP.</p>
      </div>

      <div className={s.popSec}>
        <span className={s.popLabel}>Swap expiry</span>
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
      <div className={`${s.collapse} ${adv ? s.open : ''}`} inert={!adv}>
        <div>
          <div className={s.popSec}>
            <span className={s.popLabel}>Maximum price drop since the last block</span>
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
            <span className={s.popLabel}>Allow public fills after</span>
            <Seg
              label="Public fallback"
              className={s.segFull}
              options={fallbackOptions}
              value={cfg.fallback}
              onChange={(v) => set('fallback', v)}
            />
            <p className={s.popNote}>
              {cfg.fallback > 0
                ? `Adds the ${fmtNanoErg(st.params.publicExecFeeErg)} ERG public fee to single-pair protected orders. ` +
                  'A public fill only has to pay the minimum received: it skips the price drop check. '
                : ''}
              Suggested is about three times the recent wait for a Lithos block.
            </p>
          </div>
          <label className={s.switchRow}>
            <span>
              Execute public swaps directly
              <small>Disables protected swaps, limit orders and TWAP. Direct swaps can fail if the pool changes.</small>
            </span>
            <input type="checkbox" checked={cfg.direct} onChange={(e) => set('direct', e.target.checked)} />
            <i aria-hidden="true" />
          </label>
        </div>
      </div>

    </Modal>
  );
}

function TokenField({ label, side, token, amount, onAmount, hint, balanceStr, onPick, onPct, quoting, bad, readOnly }) {
  const editable = !readOnly;
  return (
    <div className={`${s.field} ${editable ? s.fieldPay : s.fieldRecv} ${bad ? s.fieldBad : ''}`}>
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
        <Icon name="shieldCheck" size={24} />
        <span>
          <strong>Protected</strong>
          <small>{protDisabled ? 'Direct mode on' : `${fmtBps(protFeeBps)} · Lithos block`}</small>
        </span>
        {!protDisabled && best === 'protected' && <em className={s.best}>Best</em>}
      </button>

      <button
        type="button"
        disabled={pubDisabled}
        aria-pressed={mode === 'public'}
        className={`${s.execBtn} ${s.exec_public} ${pubDisabled ? s.execDisabled : ''}`}
        title={pubDisabled ? 'Direct V2 pool required for public swaps' : undefined}
        onClick={() => !pubDisabled && onPick('public')}
      >
        <Icon name="bolt" size={21} />
        <span>
          <strong>Public</strong>
          <small>{pubDisabled ? 'Direct V2 only' : `${fmtBps(pubFeeBps)} · next block`}</small>
        </span>
        {!pubDisabled && best === 'public' && <em className={s.best}>Best</em>}
      </button>
    </div>
  );
}

/**
 * Dedicated collapsible Route Information panel inside the swap card.
 * Renders single-pool, multi-pool split, multi-hop, Mew/V1/legacy venues, and implicit direct+multi-hop splits.
 */
function RouteDropdown({ quote, open, onToggle, st }) {
  if (!quote) return null;
  const tokIn = st.tokens[quote.tokenIn] ?? { tokenId: quote.tokenIn, ticker: shortId(quote.tokenIn, 4, 2), decimals: 0 };
  const tokOut = st.tokens[quote.tokenOut] ?? { tokenId: quote.tokenOut, ticker: shortId(quote.tokenOut, 4, 2), decimals: 0 };
  const v1Id = st.v1HubPoolId;

  return (
    <div className={s.routeBox}>
      <button type="button" className={s.routeHead} aria-expanded={open} onClick={onToggle}>
        <span className={s.routeHeadLeft}>
          <Icon name="route" size={13} />
          <span>Route</span>
          <strong>{quote.routeSummary}</strong>
          {quote.routingFeeBps != null && (
            <em className={s.routeFeeChip} title="Routing fee">
              {fmtBps(quote.routingFeeBps)}
            </em>
          )}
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
                        {poolLabel(vid, st.pools, st.tokens, null, v1Id)}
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
                              {poolKindTag(vid, st.pools, null, v1Id, h.legacy)}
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
                            {poolKindTag(vid, st.pools, null, v1Id, h.legacy)}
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
            ) : (quote.legs || []).length > 0 ? (
              <div className={s.routeBranch}>
                {quote.legs.map((l, idx) => (
                  <div key={`${l.poolId}-${idx}`} className={s.hopRow}>
                    <span className={s.hopPath}>
                      <TokenIcon id={quote.tokenIn} ticker={tokIn.ticker} size={16} />
                      <Icon name="arrow" size={11} />
                      <TokenIcon id={quote.tokenOut} ticker={tokOut.ticker} size={16} />
                      <em className={s.venueChip}>
                        {poolLabel(l.poolId, st.pools, st.tokens, l.kind, v1Id)}
                        {l.shareBps != null && l.shareBps < 10000 ? ` · ${Math.round(l.shareBps / 100)}%` : ''}
                      </em>
                    </span>
                    <small>
                      {fmtRaw(l.amountIn, decimalsOf(tokIn))} → {fmtRaw(l.amountOut, decimalsOf(tokOut))}
                    </small>
                  </div>
                ))}
              </div>
            ) : (quote.venues || []).length > 0 ? (
              <div className={s.routeBranch}>
                <div className={s.hopPath}>
                  <TokenIcon id={quote.tokenIn} ticker={tokIn.ticker} size={16} />
                  <Icon name="arrow" size={11} />
                  {quote.venues.map((vid) => (
                    <em key={vid} className={s.venueChip}>
                      {poolLabel(vid, st.pools, st.tokens, null, v1Id)}
                    </em>
                  ))}
                  <Icon name="arrow" size={11} />
                  <TokenIcon id={quote.tokenOut} ticker={tokOut.ticker} size={16} />
                </div>
              </div>
            ) : null}

            <RoutingFeeNote quote={quote} st={st} />
            <RouteCompare quote={quote} st={st} />

            {Array.isArray(quote.expectedExcess) && quote.expectedExcess.length > 0 && (
              <p className={s.popNote}>
                Intermediate holdback returned:{' '}
                {quote.expectedExcess
                  .map((ex) => {
                    const t = st.tokens[ex.asset] ?? { tokenId: ex.asset, ticker: shortId(ex.asset, 4, 2), decimals: 0 };
                    return `${fmtRaw(ex.amount, decimalsOf(t))} ${t.ticker}`;
                  })
                  .join(', ')}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Live V2 Swap, Limit Order & TWAP card wired to `/dex/v2/swap`, `/dex/v2/orders`, `/dex/v2/limits`,
 * `/dex/v2/chains` (implicit multi-hop/split routing) and `/dex/v2/streams` (TWAP).
 */
export default function SwapCard({
  tin,
  tout,
  setPair,
  cfg,
  setCfg,
  chartOn,
  toggleChart,
  onLimitPriceChange,
  onOpenBenefits,
  st,
}) {
  const [tradeKind, setTradeKind] = useState('swap'); // 'swap' | 'limit' | 'twap'
  const [amountStr, setAmountStr] = useState('');
  const [debStr, setDebStr] = useState('');
  const [pickedMode, setPickedMode] = useState(null);
  const [twap, setTwap] = useState(TWAP_DEFAULTS);
  const [customChunks, setCustomChunks] = useState('');
  const [customInterval, setCustomInterval] = useState('');
  // The trader's own floor price for this stream; null while it follows the quote at the settings' distance
  const [floorStr, setFloorStr] = useState(null);
  const [floorInv, setFloorInv] = useState(false);

  // Limit order controls & two-way synced price / minOutput inputs
  const [limitCfg, setLimitCfg] = useState(LIMIT_DEFAULTS);
  const [limitPriceStr, setLimitPriceStr] = useState('');
  const [limitOutStr, setLimitOutStr] = useState('');
  const [limitEditSide, setLimitEditSide] = useState('price'); // 'price' | 'out'
  const [limitInv, setLimitInv] = useState(false);
  const [limitOffset, setLimitOffset] = useState(null);
  const [customLimitDays, setCustomLimitDays] = useState('');
  const [customLimitFills, setCustomLimitFills] = useState('');
  const [customLimitInterval, setCustomLimitInterval] = useState('');
  const [debLimitMinOut, setDebLimitMinOut] = useState('0');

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
    limitPlan: null,
  });

  const seqRef = useRef(0);
  const askedRef = useRef('');

  // If direct public swaps are enabled, force Swap mode (disable Limit & TWAP) and clear protected choice.
  useEffect(() => {
    if (cfg.direct) {
      if (tradeKind !== 'swap') setTradeKind('swap');
      if (pickedMode === 'protected') setPickedMode(null);
    }
  }, [cfg.direct, tradeKind, pickedMode]);

  useEffect(() => {
    const t = setTimeout(() => setDebStr(amountStr), 300);
    return () => clearTimeout(t);
  }, [amountStr]);

  useEffect(() => {
    setPickedMode(null);
    setPlaceError(null);
    setLimitPriceStr('');
    setLimitOutStr('');
    setLimitEditSide('price');
    setLimitOffset(null);
    setFloorStr(null);
  }, [tin, tout]);

  const tokIn = st.tokens[tin] ?? { tokenId: tin, ticker: shortId(tin, 4, 2), decimals: 0, erg: 0, verified: false };
  const tokOut = st.tokens[tout] ?? { tokenId: tout, ticker: shortId(tout, 4, 2), decimals: 0, erg: 0, verified: false };
  const decIn = decimalsOf(tokIn);
  const decOut = decimalsOf(tokOut);
  const litDec = decimalsOf(st.tokens[st.litTokenId]) || 9;
  const litErg = st.tokens[st.litTokenId]?.erg || 0;

  const typedRaw = useMemo(() => parseRaw(amountStr, decIn) ?? 0n, [amountStr, decIn]);
  const debRaw = useMemo(() => parseRaw(debStr, decIn) ?? 0n, [debStr, decIn]);

  const directPools = useMemo(
    () =>
      (st.pools || []).filter(
        (p) =>
          (p.tokenX === tin && p.tokenY === tout && big(p.realY) > 0n) ||
          (p.tokenY === tin && p.tokenX === tout && big(p.realX) > 0n),
      ),
    [st.pools, tin, tout],
  );
  const hasDirectPool = directPools.length > 0;
  const isErgLitPair =
    (tin === 'ERG' && tout === st.litTokenId) || (tin === st.litTokenId && tout === 'ERG');
  const hasFullRangeOrV1 =
    directPools.some((p) => p.kind === 'full-range') || (isErgLitPair && !!st.v1HubPoolId);
  const anyV2Route = useMemo(() => !!findShortestPoolPath(st.pools, tin, tout), [st.pools, tin, tout]);

  // Reference spot price (tokOut display per 1 tokIn display) for Limit order defaults & delta vs market
  const marketSpotOutPerIn = useMemo(() => {
    if (directPools.length) {
      const sorted = [...directPools].sort(
        (a, b) => (b.isHub ? 1 : 0) - (a.isHub ? 1 : 0) || (a.kind === 'full-range' ? -1 : 1) || Number(big(b.realX) - big(a.realX)),
      );
      const p = sorted[0];
      const sp = poolSpotPrice(p, st.tokens);
      if (sp > 0) return p.tokenX === tin ? sp : 1 / sp;
    }
    if (tokIn.erg > 0 && tokOut.erg > 0) return tokIn.erg / tokOut.erg;
    if (quoteState.limitPlan?.estimatedOutRaw > 0n && debRaw > 0n) {
      const dIn = toNum(debRaw, decIn);
      const dOut = toNum(quoteState.limitPlan.estimatedOutRaw, decOut);
      if (dIn > 0 && dOut > 0) return dOut / dIn;
    }
    return 0;
  }, [directPools, st.tokens, tin, tokIn.erg, tokOut.erg, quoteState.limitPlan?.estimatedOutRaw, debRaw, decIn, decOut]);

  // Seed limit price at market when entering Limit mode or switching pairs
  useEffect(() => {
    if (tradeKind !== 'limit' || limitPriceStr !== '' || !(marketSpotOutPerIn > 0)) return;
    const shown = limitInv ? 1 / marketSpotOutPerIn : marketSpotOutPerIn;
    setLimitPriceStr(fmtPriceInput(shown));
    setLimitOffset('market');
    setLimitEditSide('price');
  }, [tradeKind, limitPriceStr, marketSpotOutPerIn, limitInv]);

  // Target limit price always normalized to `tokOut` display per 1 `tokIn` display
  const limitRateOutPerIn = useMemo(() => {
    if (limitEditSide === 'out') {
      const outRaw = parseRaw(limitOutStr, decOut) ?? 0n;
      if (typedRaw > 0n && outRaw > 0n) {
        const dIn = toNum(typedRaw, decIn);
        const dOut = toNum(outRaw, decOut);
        if (dIn > 0 && dOut > 0) return dOut / dIn;
      }
    }
    const v = parseFloat(limitPriceStr);
    if (!(v > 0) || !Number.isFinite(v)) return 0;
    return limitInv ? 1 / v : v;
  }, [limitEditSide, limitOutStr, decOut, typedRaw, decIn, limitPriceStr, limitInv]);

  // Compute raw minimum output for Limit mode
  const limitMinOutRaw = useMemo(() => {
    if (tradeKind !== 'limit' || typedRaw <= 0n) return 0n;
    if (limitEditSide === 'out') return parseRaw(limitOutStr, decOut) ?? 0n;
    return limitMinOutFromPrice(typedRaw, limitRateOutPerIn, decIn, decOut);
  }, [tradeKind, typedRaw, limitEditSide, limitOutStr, decOut, limitRateOutPerIn, decIn]);

  // Debounce limitMinOutRaw so typing price/output doesn't spam `/dex/v2/limits/check`
  useEffect(() => {
    const t = setTimeout(() => setDebLimitMinOut(String(limitMinOutRaw)), 280);
    return () => clearTimeout(t);
  }, [limitMinOutRaw]);

  const debLimitMinOutRaw = useMemo(() => big(debLimitMinOut), [debLimitMinOut]);

  // Report target limit price up to SwapView -> PriceChart overlay
  useEffect(() => {
    if (!onLimitPriceChange) return undefined;
    if (tradeKind === 'limit' && limitRateOutPerIn > 0) {
      onLimitPriceChange(limitRateOutPerIn);
    } else {
      onLimitPriceChange(null);
    }
    return () => onLimitPriceChange(null);
  }, [tradeKind, limitRateOutPerIn, onLimitPriceChange]);

  // Reference pool fees for ExecToggle subtitle
  const refFees = useMemo(() => {
    const p = directPools[0];
    if (!p || !p.policy || p.policy.length < 2) return { prot: 45, pub: 100 };
    return {
      pub: Math.max(0, 10000 - Number(p.policy[0])),
      prot: Math.max(0, 10000 - Number(p.policy[1])),
    };
  }, [directPools]);

  // Sequence-guarded, debounced live quote fetcher. Never runs while ReviewModal is open (quote stays frozen!).
  useEffect(() => {
    if (reviewOpen) return undefined;
    if (!st.connected || tin === tout || debRaw <= 0n) {
      askedRef.current = '';
      setQuoteState({ loading: false, error: null, pub: null, prot: null, twapPlan: null, limitPlan: null });
      return undefined;
    }

    if (tradeKind === 'limit' && debLimitMinOutRaw <= 0n) {
      askedRef.current = '';
      setQuoteState({ loading: false, error: null, pub: null, prot: null, twapPlan: null, limitPlan: null });
      return undefined;
    }

    const mySeq = ++seqRef.current;
    const ac = new AbortController();
    // A pool refresh quotes the same trade again: the quote on screen stays usable until the new one lands
    const asked = JSON.stringify([
      String(debRaw), String(debLimitMinOutRaw), tin, tout, tradeKind, { ...cfg, twapFloor: undefined }, twap.chunks,
      twap.minInterval, limitCfg,
    ]);
    const requote = askedRef.current === asked;
    askedRef.current = asked;
    if (!requote) setQuoteState((prev) => ({ ...prev, loading: true, error: null }));

    // Resolve explicit venues when no full-range pool (nor V1 hub on ERG/LIT) exists on the pair,
    // so Limit orders & TWAP also work on CL-only and Mew/external pairs!
    const resolveExplicitVenues = async () => {
      if (hasFullRangeOrV1) return undefined;
      if (directPools.length > 0) return directPools.map((p) => p.poolId);
      try {
        const probe = await api.checkOrder(
          { tokenIn: tin, tokenOut: tout, amountIn: String(debRaw), protected: true, feeTier: cfg.tier },
          { signal: ac.signal },
        );
        if (Array.isArray(probe?.venues) && probe.venues.length) return probe.venues;
      } catch {
        /* let checkLimit / checkStream return its own error */
      }
      return undefined;
    };

    const run = async () => {
      try {
        if (tradeKind === 'limit') {
          const minFill = ceilDiv(debRaw, BigInt(limitCfg.maxFills)) || 1n;
          const explicitVenues = await resolveExplicitVenues();
          if (seqRef.current !== mySeq) return;
          const plan = await api.checkLimit(
            {
              tokenIn: tin,
              tokenOut: tout,
              amountIn: String(debRaw),
              minOutput: String(debLimitMinOutRaw),
              minFill: String(minFill > debRaw ? debRaw : minFill),
              minInterval: limitCfg.minInterval,
              expiryHeight: (st.height || 1) + limitCfg.expiryBlocks,
              maxDropBps: Math.round(cfg.maxDrop * 10000),
              feeTier: cfg.tier,
              venues: explicitVenues,
            },
            { signal: ac.signal },
          );
          if (seqRef.current !== mySeq) return;
          const legList = plan.legs || [];
          const venues = plan.venues || [];
          const summary =
            legList.length === 1
              ? poolLabel(legList[0].poolId, st.pools, st.tokens, legList[0].kind, st.v1HubPoolId)
              : legList.length > 1
                ? `${legList.length} venues`
                : venues.length === 1
                  ? poolLabel(venues[0], st.pools, st.tokens, null, st.v1HubPoolId)
                  : `${venues.length} venues`;

          setQuoteState({
            loading: false,
            error: null,
            pub: null,
            prot: null,
            twapPlan: null,
            limitPlan: {
              rawPlan: plan,
              tokenIn: tin,
              tokenOut: tout,
              amountInRaw: big(plan.amountIn),
              minOutRaw: big(plan.minOutput),
              amountOutRaw: big(plan.minOutput),
              estimatedOutRaw: plan.estimatedOut != null ? big(plan.estimatedOut) : null,
              fillsNow: plan.fillsNow,
              minFillRaw: big(plan.minFill),
              maxFills: Number(plan.maxFills || 1),
              minInterval: Number(plan.minInterval || 1),
              startHeight: Number(plan.startHeight || st.height),
              expiryHeight: Number(plan.expiryHeight || (st.height + limitCfg.expiryBlocks)),
              maxDropBps: Number(plan.maxDropBps ?? Math.round(cfg.maxDrop * 10000)),
              execErgNano: big(plan.lithosExecFeeErg),
              execLitRaw: big(plan.lithosExecFeeLit),
              limitValueNano: big(plan.limitValue),
              priceImpactBps: plan.priceImpactBps,
              effectiveFeeBps: plan.effectiveFeeBps,
              poolFeeAmountIn:
                plan.effectiveFeeBps != null ? (big(plan.amountIn) * BigInt(plan.effectiveFeeBps)) / 10000n : 0n,
              routeKind: 'direct',
              routeSummary: summary,
              legs: legList,
              venues,
            },
          });
          return;
        }

        if (tradeKind === 'twap') {
          const chunks = BigInt(twap.chunks);
          const floorOut = tout === 'ERG' ? MIN_FEE_NANO * chunks : chunks;
          if (debRaw / chunks <= 0n) {
            setQuoteState({
              loading: false,
              error: 'Amount is too small to split into this many chunks.',
              pub: null,
              prot: null,
              twapPlan: null,
              limitPlan: null,
            });
            return;
          }
          const explicitVenues = await resolveExplicitVenues();
          if (seqRef.current !== mySeq) return;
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
              venues: explicitVenues,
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
              limitPlan: null,
            });
            return;
          }
          const effFeeBps = plan.effectiveFeeBps ?? refFees.prot;
          const legList = plan.legs || [];
          const summary =
            legList.length === 1
              ? `${poolLabel(legList[0].poolId, st.pools, st.tokens, legList[0].kind, st.v1HubPoolId)} · ${plan.chunks} chunks`
              : `${legList.length} pools · ${plan.chunks} chunks`;

          setQuoteState({
            loading: false,
            error: null,
            pub: null,
            prot: null,
            limitPlan: null,
            twapPlan: {
              rawPlan: plan,
              tokenIn: tin,
              tokenOut: tout,
              amountInRaw: big(plan.amountIn),
              // Counts the stream's own price impact. A client before 1.1.1 has no such figure
              amountOutRaw: big(plan.estimatedOutAtOnce ?? plan.estimatedTotalOut),
              recoveredOutRaw: big(plan.estimatedTotalOut),
              ownImpactKnown: plan.estimatedOutAtOnce != null,
              tooLargeAtOnce: plan.estimatedOutAtOnce === null,
              chunks: Number(plan.chunks),
              chunkInRaw: big(plan.chunkIn),
              chunkOutRaw: big(plan.estimatedChunkOut),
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

        // Standard Swap mode: fetch Public quote (if direct V2 pool), Direct Protected quote (covers V2, V1 hub, Mew, legacy),
        // and implicit Chained quote (covers V2 + V1 hub + Mew + legacy multi-hop / splits)!
        const [pubRes, dirProtRes, chainRes] = await Promise.allSettled([
          hasDirectPool
            ? api.checkSwap({ tokenIn: tin, tokenOut: tout, amountIn: String(debRaw) }, { signal: ac.signal })
            : Promise.reject(new Error('no-direct')),
          !cfg.direct
            ? api.checkOrder(
                {
                  tokenIn: tin,
                  tokenOut: tout,
                  amountIn: String(debRaw),
                  protected: true,
                  feeTier: cfg.tier,
                  publicFallbackHeight: cfg.fallback > 0 ? st.height + cfg.fallback : 0,
                  slippageBps: Math.round(cfg.slippage * 10000),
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
              ? poolLabel(legs[0].poolId, st.pools, st.tokens, legs[0].kind, st.v1HubPoolId)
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
          };
        }

        // Normalize Protected quote: seamlessly pick direct order vs implicit chained / split route!
        const chainPlan = chainRes.status === 'fulfilled' ? chainRes.value : null;
        const dirProt = (dirProtRes.status === 'fulfilled' ? dirProtRes.value : null)
          ?? directOnlyQuote(chainPlan, tin, tout, debRaw);

        let prot = null;
        const chainOut = big(chainPlan?.totalExpectedOut ?? 0);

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

          // Effective execution fee paid at settlement vs upfront funded tiers
          const estTiers = BigInt(
            chainPlan.feeTiers ?? Number(chainPlan.chain?.estimatedFeeTiers || 1) + (isSplit ? 1 : 0),
          );
          const fundedTiers = Number(chainPlan.chain?.fundedFeeTiers || hops.length || 2) + (isSplit ? 1 : 0);
          const execErgPerTier = big(chainPlan.lithosExecFeeErg ?? st.params.minLithosFeeErg);
          const execLitPerTier = big(chainPlan.lithosExecFeeLit ?? 0);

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

          // The public fee in tokenOut, at the rate the client valued the Lithos fee, else at pool midpoints
          const tierOut = big(chainPlan.tierValueOut ?? 0);
          const pubFeeOut =
            execLitPerTier === 0n && execErgPerTier > 0n && tierOut > 0n
              ? ceilDiv(tierOut * st.params.publicExecFeeErg, execErgPerTier)
              : nanoErgToRaw(st.params.publicExecFeeErg, tokOut);
          const compare = netCompare(chainPlan, pubFeeOut);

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
            execLitPerTierRaw: execLitPerTier,
            fundedFeeTiers: fundedTiers,
            requiredErgNano:
              big(chainPlan.chain?.requiredErg ?? 0) + big(chainPlan.direct?.orderValue ?? 0),
            routeKind: isSplit ? 'split' : 'chain-only',
            routeSummary,
            directSharePct,
            directBranch: chainPlan.direct,
            chainAmountIn: big(chainPlan.chain?.amountIn ?? 0),
            chainExpectedOut: big(chainPlan.chain?.expectedFinalNet ?? 0),
            chainHops: hops,
            expectedExcess: chainPlan.chain?.expectedExcess || [],
            routingFeeBps:
              chainPlan.chain?.effectiveTargetBps != null ? Number(chainPlan.chain.effectiveTargetBps) : null,
            v2ShareBps: chainPlan.chain?.v2ShareBps != null ? Number(chainPlan.chain.v2ShareBps) : null,
            routingCostRaw: big(chainPlan.chain?.routingCost ?? 0),
            compare,
            warnings: routeWarnings(chainPlan.warnings, compare, st),
            rawChainPlan: chainPlan,
            venues: chainPlan.chain?.venues || [],
          };
        } else if (dirProt) {
          const legs = dirProt.legs || [];
          const routeSummary =
            !legs.length ? 'Direct' : legs.length === 1
              ? poolLabel(legs[0].poolId, st.pools, st.tokens, legs[0].kind, st.v1HubPoolId)
              : `Direct (${legs.length} pools)`;
          prot = {
            tokenIn: tin,
            tokenOut: tout,
            amountInRaw: debRaw,
            amountOutRaw: big(dirProt.amountOut),
            priceImpactBps: dirProt.priceImpactBps ?? null,
            effectiveFeeBps: dirProt.effectiveFeeBps ?? refFees.prot,
            poolFeeAmountIn: big(dirProt.poolFeeAmountIn ?? (debRaw * BigInt(refFees.prot)) / 10000n),
            execErgNano: big(dirProt.lithosExecFeeErg ?? st.params.minLithosFeeErg),
            execLitRaw: big(dirProt.lithosExecFeeLit ?? 0),
            execLitPerTierRaw: big(dirProt.lithosExecFeeLit ?? 0),
            fundedFeeTiers: 1,
            publicFallbackFeeNano: cfg.fallback > 0 ? st.params.publicExecFeeErg : 0n,
            legs,
            venues: dirProt.venues || legs.map((l) => l.poolId),
            routeKind: 'direct',
            routeSummary,
            // Best full-size fill over the pair's output-0 pools, each quoted alone, less the slippage
            suggestedMinRaw: dirProt.suggestedMinOutput != null ? big(dirProt.suggestedMinOutput) : null,
            bestExecutableOutRaw: dirProt.bestExecutableOut != null ? big(dirProt.bestExecutableOut) : null,
          };
        }

        const errMsg = !pub && !prot ? 'No executable route found for this pair and amount.' : null;
        setQuoteState({ loading: false, error: errMsg, pub, prot, twapPlan: null, limitPlan: null });
      } catch (e) {
        if (ac.signal.aborted || seqRef.current !== mySeq) return;
        setQuoteState({
          loading: false,
          error: e?.message || 'Could not fetch quote.',
          pub: null,
          prot: null,
          twapPlan: null,
          limitPlan: null,
        });
      }
    };

    run();
    return () => ac.abort();
  }, [
    debRaw,
    debLimitMinOutRaw,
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
    limitCfg.expiryBlocks,
    limitCfg.maxFills,
    limitCfg.minInterval,
    st.connected,
    st.v1HubPoolId,
    hasDirectPool,
    hasFullRangeOrV1,
    directPools,
    reviewOpen,
  ]);

  // The trade's worth in ERG at the pools' midpoints; 0 when no pool prices the input.
  const tradeErg = debRaw > 0n ? (tin === 'ERG' ? toNum(debRaw, 9) : toNum(debRaw, decIn) * (tokIn.erg || 0)) : 0;
  const smallSwapErg = toNum(st.smallSwapPublicNano, 9);

  // Best mode: the most output left after execution fees, valued in ERG at the pools' midpoints.
  // A single-pair swap under the small-swap threshold defaults to public, so it need not wait.
  const bestCalc = useMemo(() => {
    const { pub, prot } = quoteState;
    const only = (m) => ({ mode: m, savingErg: 0, defaultMode: m, small: false });
    if (cfg.direct) return only('public');
    if (prot && !pub) return only('protected');
    if (pub && !prot) return only('public');
    if (!pub || !prot) return only('protected');

    const outErg = tokOut.erg || 0;
    const netOf = (q) => {
      const out = toNum(q.amountOutRaw, decOut);
      const fees = toNum(q.execErgNano, 9) + toNum(q.execLitRaw, litDec) * litErg;
      return outErg > 0 ? out * outErg - fees : out;
    };
    const diff = netOf(prot) - netOf(pub);
    const mode = diff >= 0 ? 'protected' : 'public';
    const small = prot.routeKind === 'direct' && tradeErg > 0 && tradeErg < smallSwapErg;
    return { mode, savingErg: outErg > 0 ? Math.abs(diff) : 0, defaultMode: small ? 'public' : mode, small };
  }, [quoteState.pub, quoteState.prot, cfg.direct, tokOut.erg, decOut, litDec, litErg, tradeErg, smallSwapErg]);

  const protDisabled = cfg.direct;
  const pubDisabled = !hasDirectPool;
  const mode = protDisabled ? 'public' : pubDisabled ? 'protected' : pickedMode ?? bestCalc.defaultMode;

  // The floor is applied to the quote here, so a typed price outlives every new quote
  const twapQuote = useMemo(() => {
    const plan = quoteState.twapPlan;
    if (!plan) return null;
    const typed = parseFloat(floorStr);
    const floor = twapFloor({
      ...plan,
      totalOutRaw: plan.recoveredOutRaw,
      priceOutPerIn: typed > 0 ? (floorInv ? 1 / typed : typed) : 0,
      below: cfg.twapFloor,
      least: plan.tokenOut === 'ERG' ? MIN_FEE_NANO : 1n,
      decIn,
      decOut,
    });
    return {
      ...plan,
      chunkMinOutRaw: floor.chunkMinOutRaw,
      minOutTotalRaw: floor.minOutTotalRaw,
      floorPrice: floor.price,
      floorGap: floor.gap,
      chunksToFloor: plan.ownImpactKnown
        ? chunksAboveFloor(plan.chunkOutRaw, plan.amountOutRaw, plan.chunks, floor.chunkMinOutRaw)
        : plan.chunks,
    };
  }, [quoteState.twapPlan, floorStr, floorInv, cfg.twapFloor, decIn, decOut]);

  const activeQuote =
    tradeKind === 'limit'
      ? quoteState.limitPlan
      : tradeKind === 'twap'
        ? twapQuote
        : mode === 'protected'
          ? quoteState.prot
          : quoteState.pub;

  const limitInputStale =
    tradeKind === 'limit' && (amountStr !== debStr || String(limitMinOutRaw) !== debLimitMinOut);
  const quoting =
    (tradeKind === 'limit' ? limitInputStale && typedRaw > 0n && limitMinOutRaw > 0n : amountStr !== debStr && typedRaw > 0n) ||
    quoteState.loading;
  const live = !!activeQuote && debRaw > 0n && !quoteState.error && (tradeKind !== 'limit' || debLimitMinOutRaw > 0n);

  const minOutRaw = live
    ? tradeKind === 'limit'
      ? activeQuote.minOutRaw
      : tradeKind === 'twap'
        ? activeQuote.minOutTotalRaw
        : maxRaw(lessSlippage(activeQuote.amountOutRaw, cfg.slippage), activeQuote.suggestedMinRaw ?? 0n)
    : 0n;

  // Balance & fee sufficiency check
  const balIn = st.balances[tin] ?? 0n;
  const balErg = st.balances.ERG ?? 0n;
  const balLit = st.balances[st.litTokenId] ?? 0n;

  const requiredErg = useMemo(() => {
    if (typedRaw <= 0n) return 0n;
    const baseIn = tin === 'ERG' ? typedRaw : 0n;
    const synced = debRaw === typedRaw;
    if (tradeKind === 'limit') {
      if (synced && activeQuote?.limitValueNano) return activeQuote.limitValueNano + MIN_FEE_NANO;
      const perFill = cfg.tier === 'lit' ? st.params.minLitTierErg : st.params.minLithosFeeErg;
      const payoutPad = tout === 'ERG' ? 0n : MIN_FEE_NANO;
      return baseIn + (perFill + payoutPad) * BigInt(limitCfg.maxFills) + 2n * MIN_FEE_NANO;
    }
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
  }, [
    typedRaw,
    debRaw,
    tin,
    tout,
    tradeKind,
    activeQuote,
    cfg.tier,
    cfg.fallback,
    cfg.direct,
    mode,
    st.params,
    twap.chunks,
    limitCfg.maxFills,
  ]);

  const requiredLit = useMemo(() => {
    if (typedRaw <= 0n) return 0n;
    const baseIn = tin === st.litTokenId ? typedRaw : 0n;
    if (cfg.tier !== 'lit') return baseIn;
    if (tradeKind === 'limit') {
      const fills = BigInt(activeQuote?.maxFills ?? limitCfg.maxFills);
      return baseIn + (activeQuote?.execLitRaw ?? st.litTierQuoteLit) * fills;
    }
    if (tradeKind === 'twap') {
      return baseIn + (activeQuote?.execLitRaw ?? st.litTierQuoteLit) * BigInt(twap.chunks);
    }
    if (mode === 'protected') {
      const funded = BigInt(activeQuote?.fundedFeeTiers ?? 1);
      const perTier = activeQuote?.execLitPerTierRaw ?? activeQuote?.execLitRaw ?? st.litTierQuoteLit;
      return baseIn + perTier * funded;
    }
    return baseIn;
  }, [typedRaw, tin, st.litTokenId, cfg.tier, tradeKind, activeQuote, st.litTierQuoteLit, twap.chunks, limitCfg.maxFills, mode]);

  const shortToken = st.hasKey && st.wallet && typedRaw > 0n && typedRaw > balIn;
  const shortErg = st.hasKey && st.wallet && typedRaw > 0n && balErg < requiredErg;
  const shortLit = st.hasKey && st.wallet && typedRaw > 0n && requiredLit > 0n && balLit < requiredLit;
  const short = shortToken || shortErg || shortLit;
  const shortWhat = shortToken ? tokIn.ticker : shortErg ? 'ERG for fees' : 'LIT for the fee';

  const setAmount = (v) => {
    const clean = v.replace(/,/g, '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
    setAmountStr(clean);
  };

  const setLimitPriceInput = (v) => {
    const clean = v.replace(/,/g, '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
    setLimitPriceStr(clean);
    setLimitEditSide('price');
    setLimitOffset(null);
  };

  const setLimitOutInput = (v) => {
    const clean = v.replace(/,/g, '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
    setLimitOutStr(clean);
    setLimitEditSide('out');
    setLimitOffset(null);
    const outRaw = parseRaw(clean, decOut) ?? 0n;
    if (typedRaw > 0n && outRaw > 0n) {
      const rateOutPerIn = toNum(outRaw, decOut) / toNum(typedRaw, decIn);
      if (rateOutPerIn > 0) {
        setLimitPriceStr(fmtPriceInput(limitInv ? 1 / rateOutPerIn : rateOutPerIn));
      }
    }
  };

  const applyLimitOffset = (id, pct) => {
    if (!(marketSpotOutPerIn > 0)) return;
    const targetOutPerIn = marketSpotOutPerIn * (1 + pct);
    const shown = limitInv ? 1 / targetOutPerIn : targetOutPerIn;
    setLimitPriceStr(fmtPriceInput(shown));
    setLimitEditSide('price');
    setLimitOffset(id);
  };

  const toggleLimitInv = () => {
    const curRate = limitRateOutPerIn;
    const nextInv = !limitInv;
    setLimitInv(nextInv);
    if (curRate > 0) {
      setLimitPriceStr(fmtPriceInput(nextInv ? 1 / curRate : curRate));
    }
  };

  const setFloorInput = (v) => {
    setFloorStr(v.replace(/,/g, '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'));
  };

  const toggleFloorInv = () => {
    const typed = parseFloat(floorStr);
    if (typed > 0) setFloorStr(fmtPriceInput(1 / typed));
    setFloorInv(!floorInv);
  };

  const applyPct = (p) => {
    if (!st.wallet) return;
    let raw = (balIn * BigInt(Math.round(p * 10000))) / 10000n;
    if (p === 1 && tin === 'ERG') {
      const perFill =
        (cfg.tier === 'lit' ? st.params.minLitTierErg : st.params.minLithosFeeErg) +
        (tout === 'ERG' ? 0n : MIN_FEE_NANO);
      const reserve =
        tradeKind === 'limit'
          ? perFill * BigInt(limitCfg.maxFills) + 3n * MIN_FEE_NANO
          : tradeKind === 'twap'
            ? perFill * BigInt(twap.chunks) + 3n * MIN_FEE_NANO
            : st.params.minLithosFeeErg * 2n + 3n * MIN_FEE_NANO;
      raw = balIn > reserve ? balIn - reserve : 0n;
    }
    const str = rawToInputStr(raw, decIn, 6);
    setAmountStr(str);
    setDebStr(str);
  };

  const flip = () => {
    setSpin((n) => n + 1);
    if (tradeKind !== 'limit' && live && activeQuote.amountOutRaw > 0n) {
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
    const routingErg = toNum(activeQuote.routingCostRaw ?? 0n, decOut) * (tokOut.erg || 0);
    return poolFeeErg + execErg + routingErg;
  }, [live, activeQuote, tokIn.erg, decIn, tokOut.erg, decOut, litDec, litErg, tradeKind, twap.chunks]);

  // Execute trade against real LithosDex V2 API!
  const handleConfirm = async () => {
    if (!activeQuote) return;
    setPlacing(true);
    setPlaceError(null);
    const expiryHeight = (st.height || 1) + cfg.expiry;
    const maxDropBps = Math.round(cfg.maxDrop * 10000);

    try {
      if (tradeKind === 'limit') {
        const res = await api.placeLimit({
          tokenIn: tin,
          tokenOut: tout,
          amountIn: String(activeQuote.amountInRaw),
          minOutput: String(activeQuote.minOutRaw),
          minFill: String(activeQuote.minFillRaw),
          minInterval: activeQuote.minInterval,
          expiryHeight: activeQuote.expiryHeight,
          maxDropBps: activeQuote.maxDropBps,
          feeTier: cfg.tier,
          venues: activeQuote.venues?.length ? activeQuote.venues : undefined,
        });
        dx.trackPlacedOrder({
          orderId: res.limitBoxId,
          rootOrderId: res.limitBoxId,
          orderKind: 'limit',
          mode: 'protected',
          status: 'pending',
          tokenIn: tin,
          tokenOut: tout,
          amountIn: res.amountIn,
          minOutput: res.minOutput,
          amountLeft: res.amountIn,
          minFill: res.minFill,
          minInterval: res.minInterval,
          nextFillHeight: res.startHeight,
          expectedOut: res.estimatedOut || '0',
          filledAmountOut: '0',
          placementTxId: res.txId,
          creationHeight: st.height,
          expiryHeight: res.expiryHeight,
          fallbackHeight: 0,
        });
        dx.notify(
          'Limit order placed',
          res.fillsNow
            ? `Tx ${shortId(res.txId)} · crosses market and may fill in the next Lithos block.`
            : `Tx ${shortId(res.txId)} · rests until target price (up to ${res.maxFills} fills).`,
          api.outcomeOf(res) === 'uncertain' ? 'warn' : 'good',
        );
      } else if (tradeKind === 'twap') {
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
          quotedChunkOut: activeQuote.ownImpactKnown ? activeQuote.chunkOutRaw : null,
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
          expectedOut: String(activeQuote.amountOutRaw),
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
      setLimitOutStr('');
      setFloorStr(null);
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

  let cta = tradeKind === 'limit' ? 'Review limit order' : tradeKind === 'twap' ? 'Review TWAP' : 'Review swap';
  if (!st.connected) cta = 'Client offline';
  else if (!st.hasKey) cta = 'Connect your client';
  else if (tin === tout) cta = 'Pick two different tokens';
  else if (!(typedRaw > 0n)) cta = 'Enter an amount';
  else if (tradeKind === 'limit' && !(limitMinOutRaw > 0n)) cta = 'Set a limit price';
  else if (short) cta = `Not enough ${shortWhat}`;
  else if (quoting) cta = tradeKind === 'limit' ? 'Checking limit…' : 'Fetching quote…';
  else if (quoteState.error) cta = tradeKind === 'limit' ? 'Limit invalid' : 'Quote unavailable';
  else if (!live) cta = 'Quote unavailable';

  const ready = cta === 'Review swap' || cta === 'Review TWAP' || cta === 'Review limit order';
  const connectCta = cta === 'Connect your client';

  const floorAbove = tradeKind === 'twap' && live && activeQuote.chunkMinOutRaw > activeQuote.chunkOutRaw;
  const recoveredOut = tradeKind === 'twap' && live ? recoveredOutText(activeQuote, decOut) : '';
  const floorDefault =
    twapQuote?.floorPrice > 0 ? fmtPriceInput(floorInv ? 1 / twapQuote.floorPrice : twapQuote.floorPrice) : '';

  const amtInNum = toNum(typedRaw, decIn);
  const shownOutRaw = tradeKind === 'limit' ? limitMinOutRaw : live ? activeQuote.amountOutRaw : 0n;
  const amtOutNum = toNum(shownOutRaw, decOut);
  const rate = live && amtInNum > 0 && amtOutNum > 0 ? (invRate ? amtInNum / amtOutNum : amtOutNum / amtInNum) : null;
  const [rTokA, rTokB] = invRate ? [tokOut, tokIn] : [tokIn, tokOut];

  const limitVsMarket =
    marketSpotOutPerIn > 0 && limitRateOutPerIn > 0 ? limitRateOutPerIn / marketSpotOutPerIn - 1 : null;

  const limitOutDisplay =
    tradeKind === 'limit'
      ? limitEditSide === 'out'
        ? limitOutStr
        : limitMinOutRaw > 0n
          ? rawToInputStr(limitMinOutRaw, decOut, 6)
          : ''
      : live
        ? fmtRaw(activeQuote.amountOutRaw, decOut)
        : '';

  // [what happens, the cost against the other mode, its tone]
  const execSentence = (() => {
    if (cfg.direct) return null;
    const waitHint = st.avgLithosWaitBlocks > 0 ? ` · ${blocksToTime(st.avgLithosWaitBlocks)} wait` : '';
    const what =
      mode === 'protected'
        ? `One price per pair${waitHint}.`
        : 'Public fill from the next block.';
    if (!live || pubDisabled) return [what, null];
    if (bestCalc.small && mode === 'public' && bestCalc.mode === 'protected') {
      return [
        what,
        `Public by default under ${fmtErg(smallSwapErg)} ERG${
          bestCalc.savingErg >= 0.0005 ? `; Protected pays ≈${fmtErg(bestCalc.savingErg)} ERG more after a wait` : ''
        }.`,
        'plain',
      ];
    }
    if (bestCalc.savingErg < 0.0005) return [what, null];
    if (mode === bestCalc.mode) {
      return [
        what,
        `≈${fmtErg(bestCalc.savingErg)} ERG less than ${mode === 'protected' ? 'Public' : 'Protected'}.`,
        'good',
      ];
    }
    return [
      what,
      `≈${fmtErg(bestCalc.savingErg)} ERG more than ${bestCalc.mode === 'protected' ? 'Protected' : 'Public'}.`,
      'warn',
    ];
  })();

  // A protected order waits for a Lithos block; on a volatile pair or with few Lithos blocks, say so.
  const routeVenues = live && activeQuote.venues?.length ? activeQuote.venues : directPools.map((p) => p.poolId);
  const volBps = routeVolatility(st.pools, routeVenues);
  const lowShare = st.lithosBlockShare > 0 && st.lithosBlockShare < WAIT_CAUTION_LITHOS_SHARE;
  const highVol = volBps != null && volBps > WAIT_CAUTION_VOL_BPS;
  const waitCaution =
    tradeKind === 'swap' && mode === 'protected' && live && !cfg.direct && (highVol || lowShare)
      ? [
          st.lithosBlockShare > 0
            ? `Lithos blocks are ${Math.round(st.lithosBlockShare * 100)}% of blocks now${
                st.avgLithosWaitBlocks > 0 ? `, about one every ${blocksToTime(st.avgLithosWaitBlocks).replace('~', '')}` : ''
              }.`
            : '',
          highVol ? `This pair moves about ${fmtBps(volBps, 1)} a day.` : '',
          'The price can move more than the fee you save while the order waits.',
        ]
          .filter(Boolean)
          .join(' ')
      : null;

  // Large or high-impact single-pair swaps can be split across Lithos blocks instead.
  const impactBpsNow = live ? activeQuote.priceImpactBps : null;
  const suggestTwap =
    tradeKind === 'swap' && live && hasDirectPool && !cfg.direct &&
    (tradeErg >= 100 || (impactBpsNow != null && impactBpsNow > 300));
  // A shallow pool with the better starting rate can stand in front of a deeper one: the minimum follows the deeper
  const listedShort =
    tradeKind === 'swap' && mode === 'protected' && live && activeQuote.bestExecutableOutRaw != null &&
    activeQuote.amountOutRaw < minOutRaw
      ? `The listed pools fill this at ${fmtRaw(activeQuote.amountOutRaw, decOut)} ${tokOut.ticker}, but another pool ` +
        `on this pair returns ${fmtRaw(activeQuote.bestExecutableOutRaw, decOut)} ${tokOut.ticker} for the full amount. ` +
        `The minimum follows that quote, so the order waits for a Lithos block that can pay it.`
      : null;
  const chainWarnings = [
    ...(tradeKind === 'swap' && mode === 'protected' && live ? activeQuote.warnings || [] : []),
    ...(listedShort ? [listedShort] : []),
  ];

  const impactFrac = live && activeQuote.priceImpactBps != null ? activeQuote.priceImpactBps / 10000 : null;
  const singletonOffline = st.connected && !st.singletonOnline;
  const estLimitMinFill = typedRaw > 0n ? ceilDiv(typedRaw, BigInt(limitCfg.maxFills)) || 1n : 0n;

  return (
    <section className={`${s.card} ${tradeKind !== 'swap' || (mode === 'protected' && (anyV2Route || live)) ? s.protectedCard : ''}`} aria-label="Swap">
      <div className={s.cardHead}>
        <Seg
          label="Order type"
          className={s.tradeTabs}
          options={[
            ['swap', <><Icon name="swapH" size={15} />Swap</>],
            ['limit', <><Icon name="target" size={15} />Limit</>, cfg.direct ? 'Disabled while direct public swaps are enabled' : 'Rest until your target price', cfg.direct],
            ['twap', <><Icon name="stream" size={15} />TWAP</>, cfg.direct ? 'Disabled while direct public swaps are enabled' : 'Split across Lithos blocks', cfg.direct],
          ]}
          value={tradeKind}
          onChange={setTradeKind}
        />
        <div className={s.cardTools}>
          {!chartOn && onOpenBenefits && (
            <button
              type="button"
              className={`${s.iconBtn} ${s.iconBenefit}`}
              onClick={onOpenBenefits}
              title="Trader Benefits"
              aria-label="Trader Benefits"
            >
              <Icon name="shieldCheck" size={17} />
            </button>
          )}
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
            <Icon name="sliders" size={18} />
            {!isDefault(cfg) && <i className={s.gearDot} aria-label="Settings changed" />}
          </button>
          {gearOpen && <SwapSettings cfg={cfg} onChange={setCfg} onClose={() => setGearOpen(false)} st={st} />}
        </div>
      </div>

      {singletonOffline && (tradeKind !== 'swap' || mode === 'protected') && (
        <div className={s.directWarnWrap} style={{ marginTop: 0, marginBottom: 10 }}>
          <Callout tone="warn" icon="alert">
            <strong>Settlement unavailable.</strong> Protected swaps, limit orders and TWAP cannot fill right now.
          </Callout>
        </div>
      )}

      <div className={s.fields}>
        <TokenField
          label={tradeKind === 'twap' ? 'Total you sell' : tradeKind === 'limit' ? 'You sell' : 'You pay'}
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

        {/* Limit price strip directly between sell & minimum-receive fields */}
        {tradeKind === 'limit' && (
          <div className={s.limitPriceBox}>
            <div className={s.limitPriceHead}>
              <span className={s.limitPriceLabel}>
                Sell 1 <strong>{limitInv ? tokOut.ticker : tokIn.ticker}</strong> at
                <button
                  type="button"
                  className={s.invertSm}
                  onClick={toggleLimitInv}
                  title="Invert limit price"
                  aria-label="Invert limit price"
                >
                  <Icon name="swapH" size={12} />
                </button>
              </span>
              {limitVsMarket != null && (
                <span
                  className={
                    limitVsMarket > 0.0005 ? s.good : limitVsMarket < -0.0005 ? s.warn : s.dimText
                  }
                >
                  {limitVsMarket > 0.0005
                    ? `+${fmtPct(limitVsMarket, 2)} above mkt`
                    : limitVsMarket < -0.0005
                      ? `${fmtPct(Math.abs(limitVsMarket), 2)} below mkt`
                      : 'At market'}
                </span>
              )}
            </div>
            <div className={s.limitPriceMain}>
              <input
                id="dx-limit-price"
                className={s.limitPriceIn}
                inputMode="decimal"
                autoComplete="off"
                placeholder={
                  marketSpotOutPerIn > 0
                    ? fmtPriceInput(limitInv ? 1 / marketSpotOutPerIn : marketSpotOutPerIn)
                    : '0'
                }
                value={limitPriceStr}
                onChange={(e) => setLimitPriceInput(e.target.value)}
              />
              <span className={s.limitPriceUnit}>{limitInv ? tokIn.ticker : tokOut.ticker}</span>
            </div>
            {marketSpotOutPerIn > 0 && (
              <div className={s.limitOffsets}>
                {LIMIT_OFFSETS.map(([id, label, pct]) => (
                  <button
                    key={id}
                    type="button"
                    className={`${s.scalePill} ${limitOffset === id ? s.scalePillOn : ''}`}
                    onClick={() => applyLimitOffset(id, pct)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {tradeKind !== 'limit' && (
          <div className={s.flipWrap}>
            <button
              type="button"
              className={s.flip}
              onClick={flip}
              aria-label="Swap the two tokens"
              style={{ '--spin': `${spin * 180}deg` }}
            >
              <Icon name="swapV" size={19} stroke={2} />
            </button>
          </div>
        )}

        <TokenField
          label={
            tradeKind === 'limit'
              ? 'Minimum you receive'
              : tradeKind === 'twap'
                ? 'Estimated total received'
                : 'You receive'
          }
          side="out"
          token={tokOut}
          amount={limitOutDisplay}
          onAmount={tradeKind === 'limit' ? setLimitOutInput : undefined}
          hint={
            recoveredOut
              ? `Up to ${recoveredOut} if the price recovers between chunks`
              : amtOutNum > 0 && tout !== 'ERG'
                ? fmtErgValue(amtOutNum * (tokOut.erg || 0))
                : tradeKind === 'limit' && live && activeQuote.estimatedOutRaw != null
                  ? `Market now: ~${fmtRaw(activeQuote.estimatedOutRaw, decOut)} ${tokOut.ticker}`
                  : ''
          }
          balanceStr={st.wallet ? fmtRaw(st.balances[tout] ?? 0n, decOut) : null}
          onPick={() => setPickingSide('out')}
          quoting={tradeKind !== 'limit' && quoting}
          readOnly={tradeKind !== 'limit'}
        />
      </div>

      {/* Limit order parameters panel */}
      {tradeKind === 'limit' && (
        <>
          <div className={s.twapBox}>
            <div className={s.twapRow}>
              <span className={s.popLabel}>Expires in</span>
              <div className={s.popRow}>
                <Seg
                  label="Limit expiry"
                  options={[
                    [720, '1d'],
                    [5040, '1w'],
                    [21600, '30d'],
                    [64800, '90d'],
                  ]}
                  value={customLimitDays ? null : limitCfg.expiryBlocks}
                  onChange={(v) => {
                    setCustomLimitDays('');
                    setLimitCfg((c) => ({ ...c, expiryBlocks: v }));
                  }}
                />
                <label className={`${s.customIn} ${s.twapCustom} ${customLimitDays ? s.customOn : ''}`}>
                  <input
                    inputMode="numeric"
                    placeholder="Days"
                    value={customLimitDays}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9]/g, '');
                      setCustomLimitDays(v);
                      const d = parseInt(v, 10);
                      if (d >= 1 && d <= 365) setLimitCfg((c) => ({ ...c, expiryBlocks: d * 720 }));
                    }}
                  />
                </label>
              </div>
            </div>

            <div className={s.twapRow}>
              <span className={s.popLabel} title="Fewer max fills locks less upfront ERG/LIT fee deposit; unused fill fees refund on completion">
                Max fills
              </span>
              <div className={s.popRow}>
                <Seg
                  label="Max partial fills"
                  options={[
                    [1, '1'],
                    [4, '4'],
                    [10, '10'],
                    [20, '20'],
                  ]}
                  value={customLimitFills ? null : limitCfg.maxFills}
                  onChange={(v) => {
                    setCustomLimitFills('');
                    setLimitCfg((c) => ({ ...c, maxFills: v }));
                  }}
                />
                <label className={`${s.customIn} ${s.twapCustom} ${customLimitFills ? s.customOn : ''}`}>
                  <input
                    inputMode="numeric"
                    placeholder="1–100"
                    value={customLimitFills}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9]/g, '');
                      setCustomLimitFills(v);
                      const n = parseInt(v, 10);
                      if (n >= 1 && n <= 100) setLimitCfg((c) => ({ ...c, maxFills: n }));
                    }}
                  />
                </label>
              </div>
            </div>

            <div className={s.twapRow}>
              <span className={s.popLabel}>Min interval (blocks)</span>
              <div className={s.popRow}>
                <Seg
                  label="Limit fill interval"
                  options={[
                    [1, '1'],
                    [5, '5'],
                    [15, '15'],
                    [30, '30'],
                  ]}
                  value={customLimitInterval ? null : limitCfg.minInterval}
                  onChange={(v) => {
                    setCustomLimitInterval('');
                    setLimitCfg((c) => ({ ...c, minInterval: v }));
                  }}
                />
                <label className={`${s.customIn} ${s.twapCustom} ${customLimitInterval ? s.customOn : ''}`}>
                  <input
                    inputMode="numeric"
                    placeholder="Blks"
                    value={customLimitInterval}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9]/g, '');
                      setCustomLimitInterval(v);
                      const n = parseInt(v, 10);
                      if (n >= 1 && n <= 720) setLimitCfg((c) => ({ ...c, minInterval: n }));
                    }}
                  />
                </label>
              </div>
            </div>

            <div className={s.twapMeta}>
              <span>
                <small>Min fill size</small>
                {live
                  ? `${fmtRaw(activeQuote.minFillRaw, decIn)} ${tokIn.ticker}`
                  : estLimitMinFill > 0n
                    ? `${fmtRaw(estLimitMinFill, decIn)} ${tokIn.ticker}`
                    : limitCfg.maxFills === 1
                      ? 'All-or-nothing'
                      : `1/${limitCfg.maxFills} of sell`}
              </span>
              <span>
                <small>Status</small>
                {live && activeQuote.fillsNow === true ? (
                  <b className={s.warn}>Crosses market now</b>
                ) : live && activeQuote.fillsNow === false ? (
                  <b className={s.good}>Rests until target</b>
                ) : (
                  <span className={s.protectedLabel}><Icon name="shieldCheck" size={14} /> Lithos blocks</span>
                )}
              </span>
            </div>
          </div>

          {live && activeQuote.fillsNow === true && (
            <div className={s.directWarnWrap}>
              <Callout tone="warn" icon="alert">
                <strong>Your limit is met.</strong> The current quote is{' '}
                <strong>
                  ~{fmtRaw(activeQuote.estimatedOutRaw, decOut)} {tokOut.ticker}
                </strong>
                . This order could fill in the next Lithos block.
              </Callout>
            </div>
          )}
        </>
      )}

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

          <div className={s.twapRow}>
            <span className={s.floorLabel}>
              <span className={s.popLabel}>Floor price</span>
              <button
                type="button"
                className={s.invertSm}
                onClick={toggleFloorInv}
                title="Invert floor price"
                aria-label="Invert floor price"
              >
                <Icon name="swapH" size={12} />
              </button>
            </span>
            <div className={`${s.popRow} ${s.floorRow}`}>
              <label className={`${s.customIn} ${floorStr != null ? s.customOn : ''}`}>
                <input
                  id="dx-twap-floor"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={`Floor price in ${floorInv ? tokIn.ticker : tokOut.ticker} per ${floorInv ? tokOut.ticker : tokIn.ticker}`}
                  placeholder="0"
                  value={floorStr ?? floorDefault}
                  onChange={(e) => setFloorInput(e.target.value)}
                  onBlur={() => !(parseFloat(floorStr) > 0) && setFloorStr(null)}
                />
                <span>
                  {floorInv ? tokIn.ticker : tokOut.ticker}/{floorInv ? tokOut.ticker : tokIn.ticker}
                </span>
              </label>
            </div>
            <span className={s.floorNote}>
              {live && (
                <span className={floorAbove ? s.warn : ''}>
                  {floorAbove
                    ? `${fmtPct(-activeQuote.floorGap, 1)} above a chunk's quote`
                    : `${fmtPct(activeQuote.floorGap, 1)} below a chunk's quote`}
                </span>
              )}
              {floorStr != null && (
                <button type="button" className={s.quiet} onClick={() => setFloorStr(null)}>
                  Reset to {fmtPct(cfg.twapFloor, 1)} below
                </button>
              )}
            </span>
          </div>

          <div className={s.twapMeta}>
            <span>
              <small>Per chunk</small>
              {live
                ? `${fmtRaw(activeQuote.chunkInRaw, decIn)} ${tokIn.ticker} → ~${fmtRaw(activeQuote.chunkOutRaw, decOut)} ${tokOut.ticker}`
                : `1/${twap.chunks} of input`}
            </span>
            <span>
              <small>Est. duration</small>
              {blocksToTime(twap.chunks * Math.max(twap.minInterval, st.avgLithosWaitBlocks || 3))}
            </span>
          </div>
        </div>
      )}
      {floorAbove && (
        <p className={s.cautionNote}>
          <Icon name="clock" size={14} />
          <span>The stream waits until the price reaches your floor.</span>
        </p>
      )}
      {!floorAbove && tradeKind === 'twap' && live && activeQuote.chunksToFloor < activeQuote.chunks && (
        <p className={s.cautionNote}>
          <Icon name="alert" size={14} />
          <span>{ownFloorNote(activeQuote)} Lower the floor or sell less to avoid that.</span>
        </p>
      )}
      {tradeKind === 'twap' && live && activeQuote.tooLargeAtOnce && (
        <p className={s.cautionNote}>
          <Icon name="alert" size={14} />
          <span>
            The pools cannot take this whole amount today. The estimate only holds if the price recovers after every chunk.
          </span>
        </p>
      )}

      {/* Execution mode selector (Swap mode) */}
      {tradeKind === 'swap' && (anyV2Route || live) && (
        <>
          <ExecToggle
            mode={mode}
            best={live && !protDisabled && !pubDisabled ? bestCalc.mode : null}
            onPick={setPickedMode}
            protDisabled={protDisabled}
            pubDisabled={pubDisabled}
            protFeeBps={live ? quoteState.prot?.effectiveFeeBps ?? refFees.prot : refFees.prot}
            pubFeeBps={live ? quoteState.pub?.effectiveFeeBps ?? refFees.pub : refFees.pub}
          />

          {cfg.direct ? (
            <div className={s.directWarnWrap}>
              <Callout tone="warn" icon="alert">
                <strong>Direct mode.</strong> Protection is off. Your swap can fail if the pool changes first.{' '}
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
                <Icon name={mode === 'protected' ? 'cube' : 'clock'} size={14} />
                <span>
                  {execSentence[0]}{' '}
                  {execSentence[1] && (
                    <b className={execSentence[2] === 'good' ? s.good : execSentence[2] === 'warn' ? s.warn : ''}>
                      {execSentence[1]}
                    </b>
                  )}
                </span>
              </p>
            )
          )}
          {waitCaution && (
            <p className={s.cautionNote}>
              <Icon name="clock" size={14} />
              <span>{waitCaution}</span>
            </p>
          )}
          {chainWarnings.map((w) => (
            <p key={w} className={s.cautionNote}>
              <Icon name="alert" size={14} />
              <span>{w}</span>
            </p>
          ))}
          {suggestTwap && (
            <p className={s.hintNote}>
              <Icon name="stream" size={14} />
              <span>
                {tradeErg >= 100 ? 'A large order.' : 'High price impact.'} TWAP splits it across Lithos blocks.{' '}
                <button type="button" className={s.inlineLink} onClick={() => setTradeKind('twap')}>
                  Use TWAP
                </button>
              </span>
            </p>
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
              {tradeKind === 'limit'
                ? `Lock ${fmtNanoErg(activeQuote.limitValueNano, 3)} ERG`
                : `Fees ≈ ${fmtErg(totalFeeErg)} ERG`}
              <Icon name="down" size={14} />
            </button>
          </div>

          <div className={`${s.collapse} ${feesOpen ? s.open : ''}`}>
            <div>
              <dl className={s.rows}>
                {tradeKind === 'limit' ? (
                  <>
                    <div>
                      <dt>Minimum total received</dt>
                      <dd>
                        {fmtRaw(activeQuote.minOutRaw, decOut)} {tokOut.ticker}
                      </dd>
                    </div>
                    {activeQuote.estimatedOutRaw != null && (
                      <div>
                        <dt>Current market quote</dt>
                        <dd>
                          ~{fmtRaw(activeQuote.estimatedOutRaw, decOut)} {tokOut.ticker}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>Minimum fill</dt>
                      <dd>
                        {fmtRaw(activeQuote.minFillRaw, decIn)} {tokIn.ticker}{' '}
                        <small>(up to {activeQuote.maxFills} fills)</small>
                      </dd>
                    </div>
                  </>
                ) : (
                  <div>
                    <dt>{tradeKind === 'twap' ? 'Minimum per chunk' : 'Minimum received'}</dt>
                    <dd>
                      {tradeKind === 'twap'
                        ? `${fmtRaw(activeQuote.chunkMinOutRaw, decOut)} ${tokOut.ticker}`
                        : `${fmtRaw(minOutRaw, decOut)} ${tokOut.ticker}`}
                    </dd>
                  </div>
                )}
                {impactFrac != null && (
                  <div>
                    <dt>{tradeKind === 'twap' ? 'Price impact per chunk' : 'Price impact'}</dt>
                    <dd className={impactFrac > 0.03 ? s.bad : impactFrac > 0.01 ? s.warn : ''}>
                      {impactFrac < 0.0001 ? '<0.01%' : fmtPct(impactFrac)}
                    </dd>
                  </div>
                )}
                {activeQuote.effectiveFeeBps != null && (
                  <div>
                    <dt>{activeQuote.routingFeeBps != null ? 'Pool fees' : 'Pool fee'}</dt>
                    <dd>{fmtBps(activeQuote.effectiveFeeBps)}</dd>
                  </div>
                )}
                {activeQuote.routingFeeBps != null && (
                  <div>
                    <dt>Routing fee</dt>
                    <dd>
                      {fmtBps(activeQuote.routingFeeBps)}
                      {activeQuote.routingCostRaw > 0n && (
                        <small>
                          {' '}
                          · {fmtRaw(activeQuote.routingCostRaw, decOut)} {tokOut.ticker}
                        </small>
                      )}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>
                    {tradeKind === 'limit'
                      ? 'Lithos fee (per fill)'
                      : tradeKind === 'twap'
                        ? 'Lithos fee (per chunk)'
                        : mode === 'protected'
                          ? 'Lithos fee'
                          : cfg.direct
                            ? 'Network fee'
                            : 'Executor fee'}
                  </dt>
                  <dd>
                    {cfg.direct ? '~0.001 ERG' : execText(activeQuote.execErgNano, activeQuote.execLitRaw, litDec)}
                    {tradeKind === 'twap' && <small> × {twap.chunks}</small>}
                    {tradeKind === 'limit' && <small> × {activeQuote.maxFills} max</small>}
                  </dd>
                </div>
                {tradeKind === 'limit' && (
                  <div>
                    <dt>Total ERG locked</dt>
                    <dd>{fmtNanoErg(activeQuote.limitValueNano, 4)} ERG</dd>
                  </div>
                )}
                {!cfg.direct && (
                  <div>
                    <dt>Expires</dt>
                    <dd>
                      {(tradeKind === 'twap' || tradeKind === 'limit') && activeQuote.expiryHeight
                        ? `#${activeQuote.expiryHeight.toLocaleString('en-US')} · ${blocksToTime(
                            Math.max(0, activeQuote.expiryHeight - (st.height || 0)),
                          )}`
                        : `${cfg.expiry.toLocaleString('en-US')} blocks · ${blocksToTime(cfg.expiry)}`}
                    </dd>
                  </div>
                )}
              </dl>
              {(mode === 'protected' || tradeKind === 'twap' || tradeKind === 'limit') && (
                <p className={s.maybe}>
                  {tradeKind === 'limit'
                    ? 'Fills in parts or all at once whenever a Lithos block clears at or better than your limit. Unused fill fees refund on completion.'
                    : 'May fill better if it crosses another order in the same Lithos block. Never worse than the minimum.'}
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
        {ready && <Icon name="arrow" size={18} />}
        {connectCta && <Icon name="wallet" size={17} />}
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
          limitCfg={limitCfg}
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
