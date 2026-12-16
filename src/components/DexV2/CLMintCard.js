import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import * as api from './api';
import { dx } from './store';
import { TokenModal } from './Overlays';
import { Callout, Icon, Seg, TokenIcon } from './ui';
import {
  Guardrails,
  PresetPicker,
  VolatilityLine,
  defaultPreset,
  guardrails,
  presetFeeStrings,
  suggestClPreset,
} from './presets';
import {
  MIN_RENT_NANO,
  big,
  computeCLReserves,
  decimalsOf,
  fmtErg,
  fmtPrice,
  fmtRaw,
  marketPrice,
  marketSourceLabel,
  pairVolatility,
  poolSpotPrice,
  presetDepth,
  rangeDepth,
  rangeForDepth,
  rawToInputStr,
  rawUnitsPerErg,
  shortId,
} from './math';
import s from './dexv2.module.css';

const CL_PRESETS = [
  ['narrow', 'Narrow ±5%', 0.95, 1.05],
  ['wide', 'Wide ±20%', 0.8, 1.25],
  ['broad', 'Broad ±50%', 0.65, 1.55],
  ['full', 'Full', 0.1, 10],
];

/** The label every new position gets, from its pair. The client keeps 64 characters. */
const positionName = (tx, ty) => `LithosDexV2 ${tx.ticker}/${ty.ticker} CL position`.slice(0, 64);

const fmtDepth = (d) => (d >= 10 ? Math.round(d) : d.toFixed(1));

/**
 * Reusable 2-step concentrated liquidity (`LD2_PositionMint`) builder shared between
 * `/dex/v2/positions/new` (any pair) and `/dex/v2/pool` (`CL range` / `New CL` tab).
 */
export default function CLMintCard({
  tokenX,
  tokenY,
  onPairChange,
  referencePool,
  st,
  onRangeChange,
  v2Root = '/dex/v2',
  allowPairPick = false,
}) {
  const [picking, setPicking] = useState(null);
  // Presets or manual settings, never both on screen
  const [setup, setSetup] = useState('presets');
  const [clPreset, setClPreset] = useState('wide');
  // A fee preset also sets the range: this many times deeper than full range, around spot
  const [presetDepthSel, setPresetDepthSel] = useState(null);
  const [feePreset, setFeePreset] = useState(null);
  const presetsApplied = useRef(false);
  const [manualSpotStr, setManualSpotStr] = useState('');
  const [overrideSpot, setOverrideSpot] = useState(false);
  const [extMarket, setExtMarket] = useState(null);
  const [marketLoading, setMarketLoading] = useState(false);
  const [clMinStr, setClMinStr] = useState('');
  const [clMaxStr, setClMaxStr] = useState('');
  const [activeSide, setActiveSide] = useState('x'); // 'x' | 'y'
  const [amtXStr, setAmtXStr] = useState('');
  const [amtYStr, setAmtYStr] = useState('');
  const [clProtPct, setClProtPct] = useState('0.3');
  const [clPubPct, setClPubPct] = useState('3');
  const [clPaidPct, setClPaidPct] = useState('0.15');
  const [clCompoundPct, setClCompoundPct] = useState('0');
  const [mintReqId, setMintReqId] = useState(null);
  const [mintedPosId, setMintedPosId] = useState(null);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);

  const tokX = st.tokens[tokenX] ?? { tokenId: tokenX, ticker: shortId(tokenX, 4, 2), name: '', decimals: 0 };
  const tokY = st.tokens[tokenY] ?? { tokenId: tokenY, ticker: shortId(tokenY, 4, 2), name: '', decimals: 0 };
  const decX = decimalsOf(tokX);
  const decY = decimalsOf(tokY);

  // Determine reference spot price in Y per X display units from an existing V2 pool,
  // external ErgoDEX/Mew pools (`GET /dex/v2/market`), V2 cross-rate through ERG, or manual input.
  const poolSpot = useMemo(() => {
    if (!referencePool) return 0;
    const sp = poolSpotPrice(referencePool, st.tokens);
    if (!(sp > 0)) return 0;
    return referencePool.tokenX === tokenX ? sp : 1 / sp;
  }, [referencePool, st.tokens, tokenX]);

  // Reset manual overrides and stale range bounds when the token pair changes
  useEffect(() => {
    setOverrideSpot(false);
    setManualSpotStr('');
    setExtMarket(null);
    setClMinStr('');
    setClMaxStr('');
  }, [tokenX, tokenY]);

  // Fetch ErgoDEX & Mew pools whenever no V2 pool sits directly on this pair
  useEffect(() => {
    if (!st.connected || poolSpot > 0 || !tokenX || !tokenY || tokenX === tokenY) {
      setExtMarket(null);
      setMarketLoading(false);
      return undefined;
    }
    const ac = new AbortController();
    setMarketLoading(true);
    api
      .getMarket(tokenX, tokenY, { signal: ac.signal })
      .then((res) => setExtMarket(res))
      .catch((e) => {
        if (e?.name !== 'AbortError') setExtMarket(null);
      })
      .finally(() => {
        if (!ac.signal.aborted) setMarketLoading(false);
      });
    return () => ac.abort();
  }, [st.connected, poolSpot, tokenX, tokenY]);

  const mkt = useMemo(
    () => (poolSpot > 0 ? null : marketPrice(st.pools, st.tokens, tokenX, tokenY, extMarket)),
    [poolSpot, st.pools, st.tokens, tokenX, tokenY, extMarket],
  );
  const mktSource = mkt ? marketSourceLabel(mkt, tokX.ticker, tokY.ticker) : null;
  const spot =
    poolSpot > 0
      ? poolSpot
      : overrideSpot
        ? parseFloat(manualSpotStr) || 0
        : mkt?.price || parseFloat(manualSpotStr) || 0;

  const clPresets = st.presets?.cl || [];
  const vol = useMemo(() => pairVolatility(st.pools, tokenX, tokenY), [st.pools, tokenX, tokenY]);
  const volBps = vol.bps7d ?? vol.bps24h;
  const suggestedId = suggestClPreset(clPresets, volBps);

  const applyFeePreset = (p) => {
    const f = presetFeeStrings(p);
    setFeePreset(p.id);
    setClPubPct(f.pub);
    setClProtPct(f.prot);
    setClPaidPct(f.paid);
    setClCompoundPct(f.compound);
    const depth = presetDepth(p.offsetRange);
    if (depth) {
      setClPreset(null);
      setPresetDepthSel(depth);
    }
  };

  // The default preset once the client's presets arrive
  useEffect(() => {
    if (presetsApplied.current || !clPresets.length) return;
    presetsApplied.current = true;
    const d = defaultPreset(clPresets);
    if (d) applyFeePreset(d);
  }, [clPresets.length]);

  const presetMode = setup === 'presets' && clPresets.length > 0;

  // Back to presets: the picked preset, else the suggested or default one, sets the fees and recentres the range
  const switchSetup = (v) => {
    setSetup(v);
    if (v !== 'presets') return;
    const p =
      clPresets.find((x) => x.id === feePreset) || clPresets.find((x) => x.id === suggestedId) || defaultPreset(clPresets);
    if (p) applyFeePreset(p);
  };

  // Seed Min / Max inputs whenever spot loads, pair changes, or a range or fee preset is clicked
  useEffect(() => {
    if (!(spot > 0)) return;
    if (clPreset) {
      const pr = CL_PRESETS.find((x) => x[0] === clPreset);
      if (!pr) return;
      setClMinStr(String(Number((spot * pr[2]).toPrecision(5))));
      setClMaxStr(String(Number((spot * pr[3]).toPrecision(5))));
    } else if (presetDepthSel) {
      const r = rangeForDepth(spot, presetDepthSel);
      if (!r) return;
      setClMinStr(String(Number(r.min.toPrecision(5))));
      setClMaxStr(String(Number(r.max.toPrecision(5))));
    }
  }, [spot, clPreset, presetDepthSel, tokenX, tokenY]);

  const clMin = parseFloat(clMinStr) || 0;
  const clMax = parseFloat(clMaxStr) || 0;
  const depth = rangeDepth(clMin, clMax);
  const pubBpsNow = Math.round((parseFloat(clPubPct) || 0) * 100);
  const protBpsNow = Math.round((parseFloat(clProtPct) || 0) * 100);
  const warnings = guardrails({
    cl: true,
    depth,
    volBps,
    pubBps: pubBpsNow,
    protBps: protBpsNow,
    litPair: tokenX === st.litTokenId || tokenY === st.litTokenId,
    rawPerErg: rawUnitsPerErg(tokenX, spot, decY),
    tickerY: tokY.ticker,
  });

  // Report live price band back up so PriceChart renders the range band overlay
  useEffect(() => {
    if (onRangeChange) {
      onRangeChange(clMin > 0 && clMax > clMin ? { min: clMin, max: clMax } : null);
    }
  }, [clMin, clMax, onRangeChange]);

  const needsX = !(spot > 0) || clMax <= clMin || spot < clMax;
  const needsY = !(spot > 0) || clMax <= clMin || spot > clMin;

  const amtXNum = parseFloat(amtXStr) || 0;
  const amtYNum = parseFloat(amtYStr) || 0;

  const clCalc = useMemo(() => {
    if (!(spot > 0) || !(clMin > 0) || !(clMax > clMin) || tokenX === tokenY) return null;
    const useY = !needsX || (activeSide === 'y' && needsY && amtYNum > 0);
    const inX = useY ? 0 : amtXNum;
    const inY = useY ? amtYNum : 0;
    if (!(inX > 0) && !(inY > 0)) {
      return { pMin: clMin, pMax: clMax, inRange: spot >= clMin && spot <= clMax, ready: false };
    }
    const r = computeCLReserves({
      pSpot: spot,
      pMin: clMin,
      pMax: clMax,
      amountX: inX,
      amountY: inY,
      decX,
      decY,
    });
    return r ? { ...r, pMin: clMin, pMax: clMax, ready: r.realX > 0n || r.realY > 0n } : null;
  }, [spot, clMin, clMax, tokenX, tokenY, needsX, needsY, activeSide, amtXNum, amtYNum, decX, decY]);

  const displayX = activeSide === 'x' ? amtXStr : clCalc?.ready ? rawToInputStr(clCalc.realX, decX, 6) : '';
  const displayY = activeSide === 'y' ? amtYStr : clCalc?.ready ? rawToInputStr(clCalc.realY, decY, 6) : '';

  const activePendingMint = useMemo(
    () =>
      (st.pendingMints || []).find((pm) => pm.requestBoxId === mintReqId) ||
      (st.pendingMints || []).find(
        (pm) =>
          (pm.tokenX === tokenX && pm.tokenY === tokenY) ||
          (pm.tokenX === tokenY && pm.tokenY === tokenX),
      ),
    [st.pendingMints, mintReqId, tokenX, tokenY],
  );

  const shortX = clCalc?.ready && st.wallet && clCalc.realX > (st.balances[tokenX] ?? 0n);
  const shortY = clCalc?.ready && st.wallet && clCalc.realY > (st.balances[tokenY] ?? 0n);
  const shortErg =
    clCalc?.ready &&
    st.wallet &&
    (tokenX === 'ERG' ? clCalc.realX : 0n) + MIN_RENT_NANO + 2_000_000n > (st.balances.ERG ?? 0n);

  const pickToken = (id) => {
    if (!onPairChange) return;
    if (picking === 'x') onPairChange(id, id === tokenY ? tokenX : tokenY);
    else onPairChange(id === tokenX ? tokenY : tokenX, id);
    setPicking(null);
    if (!presetDepthSel) setClPreset('wide');
    setAmtXStr('');
    setAmtYStr('');
    setErr(null);
  };

  const handleFund = async () => {
    if (!clCalc?.ready || shortX || shortY || shortErg) return;
    setBusy('fund');
    setErr(null);
    try {
      const pubBps = Math.max(10, Math.min(500, Math.round((parseFloat(clPubPct) || 3) * 100)));
      const protBps = Math.max(0, Math.min(pubBps, Math.round((parseFloat(clProtPct) || 0.3) * 100)));
      const paidRaw = parseFloat(clPaidPct);
      const paidBps = Math.max(0, Math.min(protBps, Math.round((Number.isFinite(paidRaw) ? paidRaw : 0.15) * 100)));
      const compBps = Math.max(0, Math.min(10000, Math.round((parseFloat(clCompoundPct) || 0) * 100)));
      const policy = [
        String(10000 - pubBps),
        String(10000 - protBps),
        String(paidBps),
        String(MIN_RENT_NANO),
        String(compBps),
      ];
      const res = await api.fundPositionMint({
        tokenX,
        tokenY,
        realX: String(clCalc.realX),
        realY: String(clCalc.realY),
        virtualX: String(clCalc.virtualX),
        virtualY: String(clCalc.virtualY),
        rentBuffer: String(MIN_RENT_NANO),
        policy,
        name: positionName(tokX, tokY),
        description: `Range ${fmtPrice(clMin)}–${fmtPrice(clMax)} ${tokY.ticker}/${tokX.ticker}`.slice(0, 256),
      });
      setMintReqId(res.requestBoxId);
      setMintedPosId(null);
      dx.notify('Mint request funded (step 1 of 2)', `Execute step 2 to activate the CL position · Tx ${shortId(res.txId)}`);
      await dx.refresh();
    } catch (e) {
      setErr(e?.message || 'Could not fund CL mint request.');
    } finally {
      setBusy(null);
    }
  };

  const handleFinish = async (requestBoxId, refund = false) => {
    setBusy(refund ? 'refund' : 'exec');
    setErr(null);
    try {
      const res = refund
        ? await api.refundPositionMint(requestBoxId)
        : await api.executePositionMint(requestBoxId);
      setMintReqId(null);
      setAmtXStr('');
      setAmtYStr('');
      if (!refund && res.positionId) setMintedPosId(res.positionId);
      dx.notify(
        refund ? 'Mint request refunded' : 'CL position minted',
        `Tx ${shortId(res.txId)}`,
        refund ? 'plain' : 'good',
      );
      await dx.refresh();
    } catch (e) {
      setErr(e?.message || 'Could not finish mint request.');
    } finally {
      setBusy(null);
    }
  };

  if (mintedPosId) {
    return (
      <div className={s.liqStack}>
        <Callout tone="good" icon="check">
          <strong>Concentrated liquidity position minted!</strong> Position{' '}
          <code>{shortId(mintedPosId, 8, 6)}</code> is now live and earning fees whenever price trades inside your range.
        </Callout>
        <Link to={`${v2Root}/pool?id=${encodeURIComponent(mintedPosId)}`} className={s.ctaLink}>
          Open new CL position
        </Link>
        <div className={s.twoCols}>
          <Link to={`${v2Root}/positions`} className={s.ghostBtn}>
            All positions
          </Link>
          <button type="button" className={s.ghostBtn} onClick={() => setMintedPosId(null)}>
            Mint another
          </button>
        </div>
      </div>
    );
  }

  if (activePendingMint) {
    const pmX = st.tokens[activePendingMint.tokenX] ?? tokX;
    const pmY = st.tokens[activePendingMint.tokenY] ?? tokY;
    return (
      <div className={s.mintStepBox}>
        {err && <Callout tone="bad" icon="alert">{err}</Callout>}
        <Callout tone="good" icon="check">
          <strong>Step 1 funded ({shortId(activePendingMint.requestBoxId, 6, 4)}).</strong> Execute step 2 to mint the
          live CL position NFT, or refund to reclaim your deposit.
        </Callout>
        <dl className={s.rows}>
          <div>
            <dt>Name</dt>
            <dd>{activePendingMint.name || positionName(pmX, pmY)}</dd>
          </div>
          <div>
            <dt>Funded reserves</dt>
            <dd>
              {fmtRaw(activePendingMint.realX, decimalsOf(pmX))} {pmX.ticker} ·{' '}
              {fmtRaw(activePendingMint.realY, decimalsOf(pmY))} {pmY.ticker}
            </dd>
          </div>
        </dl>
        <button
          type="button"
          className={s.cta}
          disabled={busy === 'exec'}
          onClick={() => handleFinish(activePendingMint.requestBoxId, false)}
        >
          <span>{busy === 'exec' ? 'Minting position…' : 'Execute mint (step 2 of 2)'}</span>
        </button>
        <button
          type="button"
          className={`${s.ghostBtn} ${s.fullWidthBtn}`}
          disabled={busy === 'refund'}
          onClick={() => handleFinish(activePendingMint.requestBoxId, true)}
        >
          {busy === 'refund' ? 'Refunding…' : 'Refund mint request'}
        </button>
      </div>
    );
  }

  return (
    <div className={s.liqStack}>
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}

      {allowPairPick && (
        <div className={s.formField}>
          <span className={s.popLabel}>Token pair</span>
          <div className={s.twoCols}>
            <button type="button" className={s.pairPickCard} onClick={() => setPicking('x')}>
              <TokenIcon id={tokenX} ticker={tokX.ticker} size={28} />
              <div>
                <strong>{tokX.ticker}</strong>
                <small>{tokX.name}</small>
              </div>
              <Icon name="down" size={15} />
            </button>
            <button type="button" className={s.pairPickCard} onClick={() => setPicking('y')}>
              <TokenIcon id={tokenY} ticker={tokY.ticker} size={28} />
              <div>
                <strong>{tokY.ticker}</strong>
                <small>{tokY.name}</small>
              </div>
              <Icon name="down" size={15} />
            </button>
          </div>
        </div>
      )}

      {!(poolSpot > 0) &&
        (mkt && !overrideSpot ? (
          <>
            <dl className={s.rows}>
              <div>
                <dt>
                  Spot price <small>· {mktSource}</small>
                </dt>
                <dd>
                  1 {tokX.ticker} = {fmtPrice(mkt.price)} {tokY.ticker}{' '}
                  <button
                    type="button"
                    className={s.inlineLink}
                    style={{ marginLeft: 6, fontSize: 11 }}
                    onClick={() => {
                      setManualSpotStr(String(Number(mkt.price.toPrecision(6))));
                      setOverrideSpot(true);
                    }}
                  >
                    Edit
                  </button>
                </dd>
              </div>
            </dl>
            {mkt.source === 'market' && mkt.depthErg != null && mkt.depthErg < 10 && (
              <Callout tone="warn" icon="alert">
                The external reference pool holds only {fmtErg(mkt.depthErg)} ERG of depth. Verify the spot price before
                minting.
              </Callout>
            )}
          </>
        ) : (
          <div className={s.formField}>
            <div className={s.formLabelRow}>
              <label htmlFor="cl-manual-spot" className={s.popLabel}>
                Starting price ({tokY.ticker} per 1 {tokX.ticker})
              </label>
              {overrideSpot && mkt && (
                <button
                  type="button"
                  className={s.inlineLink}
                  style={{ fontSize: 11.5 }}
                  onClick={() => {
                    setOverrideSpot(false);
                    setManualSpotStr('');
                  }}
                >
                  Use {mktSource}
                </button>
              )}
            </div>
            <input
              id="cl-manual-spot"
              className={s.textIn}
              inputMode="decimal"
              placeholder={
                marketLoading
                  ? 'Checking ErgoDEX & Mew pools…'
                  : 'No live V2, ErgoDEX or Mew pool — enter reference spot price'
              }
              value={manualSpotStr}
              onChange={(e) => setManualSpotStr(e.target.value.replace(/[^0-9.]/g, ''))}
            />
          </div>
        ))}

      {clPresets.length > 0 && (
        <Seg
          label="Position settings"
          className={s.segFull}
          options={[
            ['presets', 'Presets'],
            ['manual', 'Manual'],
          ]}
          value={presetMode ? 'presets' : 'manual'}
          onChange={switchSetup}
        />
      )}

      {presetMode ? (
        <>
          <PresetPicker
            kind="cl"
            presets={clPresets}
            value={feePreset}
            onPick={applyFeePreset}
            suggestedId={suggestedId}
            vol={vol}
          />
          {clMin > 0 && clMax > clMin && (
            <small className={s.fieldHint}>
              Range {fmtPrice(clMin)} to {fmtPrice(clMax)} {tokY.ticker} per {tokX.ticker}, about {fmtDepth(depth)}× the
              depth of a full-range pool with the same funds.
            </small>
          )}
        </>
      ) : (
        <>
          <div className={s.formField}>
            <div className={s.formLabelRow}>
              <span className={s.popLabel}>Price range ({tokY.ticker} per {tokX.ticker})</span>
              <VolatilityLine vol={vol} />
            </div>
            <Seg
              label="CL range preset"
              className={`${s.segFull} ${s.rangePresets}`}
              options={CL_PRESETS.map(([id, label]) => [id, label])}
              value={clPreset}
              onChange={(v) => {
                setPresetDepthSel(null);
                setClPreset(v);
              }}
            />
          </div>

          <div className={s.twoCols}>
            <div className={s.formField}>
              <label htmlFor="cl-min" className={s.popLabel}>Min price</label>
              <input
                id="cl-min"
                className={s.textIn}
                inputMode="decimal"
                value={clMinStr}
                onChange={(e) => {
                  setClPreset(null);
                  setPresetDepthSel(null);
                  setClMinStr(e.target.value.replace(/[^0-9.]/g, ''));
                }}
              />
            </div>
            <div className={s.formField}>
              <label htmlFor="cl-max" className={s.popLabel}>Max price</label>
              <input
                id="cl-max"
                className={s.textIn}
                inputMode="decimal"
                value={clMaxStr}
                onChange={(e) => {
                  setClPreset(null);
                  setPresetDepthSel(null);
                  setClMaxStr(e.target.value.replace(/[^0-9.]/g, ''));
                }}
              />
            </div>
          </div>
          {depth >= 1 && (
            <small className={s.fieldHint}>About {fmtDepth(depth)}× the depth of a full-range pool with the same funds.</small>
          )}

          <div className={s.twoCols}>
            <div className={s.formField}>
              <label htmlFor="cl-prot" className={s.popLabel}>Protected fee %</label>
              <input
                id="cl-prot"
                className={s.textIn}
                value={clProtPct}
                onChange={(e) => {
                  setFeePreset(null);
                  setClProtPct(e.target.value);
                }}
              />
            </div>
            <div className={s.formField}>
              <label htmlFor="cl-pub" className={s.popLabel}>Public fee % (0.10–5.00)</label>
              <input
                id="cl-pub"
                className={s.textIn}
                value={clPubPct}
                onChange={(e) => {
                  setFeePreset(null);
                  setClPubPct(e.target.value);
                }}
              />
            </div>
            <div className={s.formField}>
              <label htmlFor="cl-paid" className={s.popLabel}>Paid-out % (≤ prot)</label>
              <input
                id="cl-paid"
                className={s.textIn}
                value={clPaidPct}
                onChange={(e) => {
                  setFeePreset(null);
                  setClPaidPct(e.target.value);
                }}
              />
            </div>
            <div className={s.formField}>
              <label htmlFor="cl-comp" className={s.popLabel}>Compound share %</label>
              <input
                id="cl-comp"
                className={s.textIn}
                value={clCompoundPct}
                onChange={(e) => {
                  setFeePreset(null);
                  setClCompoundPct(e.target.value);
                }}
              />
            </div>
          </div>
        </>
      )}

      {needsX && (
        <div className={`${s.field} ${s.fieldPay} ${shortX ? s.fieldBad : ''}`}>
          <div className={s.fieldTop}>
            <label htmlFor="cl-amtx">{tokX.ticker} deposit</label>
            {st.wallet && (
              <span className={s.fieldBal}>
                <Icon name="wallet" size={12} /> {fmtRaw(st.balances[tokenX] ?? 0n, decX)}
              </span>
            )}
          </div>
          <div className={s.fieldMain}>
            <input
              id="cl-amtx"
              className={s.amount}
              inputMode="decimal"
              placeholder="0"
              value={displayX}
              onChange={(e) => {
                setActiveSide('x');
                setAmtXStr(e.target.value.replace(/[^0-9.]/g, ''));
              }}
            />
            <span className={s.tokenChipStatic}>
              <TokenIcon id={tokenX} ticker={tokX.ticker} size={22} />
              {tokX.ticker}
            </span>
          </div>
        </div>
      )}

      {needsY && (
        <div className={`${s.field} ${needsX ? s.fieldRecv : s.fieldPay} ${shortY ? s.fieldBad : ''}`}>
          <div className={s.fieldTop}>
            <label htmlFor="cl-amty">{needsX ? `Paired ${tokY.ticker}` : `${tokY.ticker} deposit (single-sided)`}</label>
            {st.wallet && (
              <span className={s.fieldBal}>
                <Icon name="wallet" size={12} /> {fmtRaw(st.balances[tokenY] ?? 0n, decY)}
              </span>
            )}
          </div>
          <div className={s.fieldMain}>
            <input
              id="cl-amty"
              className={s.amount}
              inputMode="decimal"
              placeholder="0"
              value={displayY}
              onChange={(e) => {
                setActiveSide('y');
                setAmtYStr(e.target.value.replace(/[^0-9.]/g, ''));
              }}
            />
            <span className={s.tokenChipStatic}>
              <TokenIcon id={tokenY} ticker={tokY.ticker} size={22} />
              {tokY.ticker}
            </span>
          </div>
        </div>
      )}

      <Guardrails items={warnings} />

      {clCalc?.ready && (
        <dl className={s.rows}>
          <div>
            <dt>Status at current spot</dt>
            <dd className={clCalc.inRange ? s.good : s.warn}>
              {clCalc.inRange ? 'In range · active immediately' : 'Out of range · single-sided'}
            </dd>
          </div>
          <div>
            <dt>Rent buffer</dt>
            <dd>0.01 ERG</dd>
          </div>
        </dl>
      )}

      <button
        type="button"
        className={`${s.cta} ${shortX || shortY || shortErg ? s.ctaBad : ''}`}
        disabled={!st.connected || (st.hasKey && (!clCalc?.ready || shortX || shortY || shortErg || busy === 'fund'))}
        onClick={() => (!st.hasKey ? dx.openSettings() : handleFund())}
      >
        <span>
          {!st.hasKey
            ? 'Connect your client'
            : shortX
              ? `Not enough ${tokX.ticker}`
              : shortY
                ? `Not enough ${tokY.ticker}`
                : shortErg
                  ? 'Not enough ERG for rent & fees'
                  : busy === 'fund'
                    ? 'Funding mint…'
                    : clCalc?.ready
                      ? 'Mint CL position (step 1 of 2)'
                      : 'Enter deposit & range'}
        </span>
      </button>

      {picking && (
        <TokenModal
          side={picking === 'x' ? 'in' : 'out'}
          current={picking === 'x' ? tokenX : tokenY}
          other={null}
          st={st}
          onPick={pickToken}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}
