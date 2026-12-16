import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import Shell, { V2_ROOT } from './Shell';
import * as api from './api';
import { dx } from './store';
import { TokenModal } from './Overlays';
import { Callout, Icon, PairIcons, Tag, TokenIcon } from './ui';
import { Guardrails, PresetPicker, defaultPreset, guardrails, presetFeeStrings } from './presets';
import {
  MIN_FEE_NANO,
  MIN_RENT_NANO,
  PRICE_GAP_WARN_BPS,
  big,
  decimalsOf,
  fmtAmt,
  fmtBps,
  fmtErg,
  fmtNanoErg,
  fmtPct,
  fmtPrice,
  fmtRaw,
  marketPrice,
  marketSourceLabel,
  mispriceLoss,
  parseRaw,
  rawToInputStr,
  shortId,
  toNum,
} from './math';
import s from './dexv2.module.css';

/** A display amount as an input string at full precision. */
const inputOf = (v, dec) => (v > 0 && Number.isFinite(v) ? rawToInputStr(BigInt(Math.round(v * 10 ** dec)), dec, dec) : '');

const STEPS = [
  { n: 1, label: 'Choose pair', sub: 'Select the two assets' },
  { n: 2, label: 'Liquidity & fees', sub: 'Initial reserves and fee bounds' },
  { n: 3, label: 'Review & broadcast', sub: 'Confirm and send 5 creation stages' },
];

function CreatePoolView({ st }) {
  const [step, setStep] = useState(1);
  const [tokenX, setTokenX] = useState('ERG');
  const [tokenY, setTokenY] = useState(() => {
    // Prefer a token without an ERG pair (like rsETH) if available, otherwise LIT
    const rsEth = Object.values(st.tokens || {}).find((t) => t.ticker === 'rsETH');
    return rsEth?.tokenId || st.litTokenId;
  });
  const userPickedRef = useRef(false);
  const [picking, setPicking] = useState(null);

  useEffect(() => {
    if (userPickedRef.current || step !== 1) return;
    const rsEth = Object.values(st.tokens || {}).find((t) => t.ticker === 'rsETH');
    if (rsEth && tokenY === st.litTokenId) {
      setTokenY(rsEth.tokenId);
    }
  }, [st.tokens, st.litTokenId, step, tokenY]);

  const [amtXStr, setAmtXStr] = useState('');
  const [amtYStr, setAmtYStr] = useState('');
  const [lastSide, setLastSide] = useState('x');
  const [protPct, setProtPct] = useState('0.45');
  const [pubPct, setPubPct] = useState('1.00');
  const [protPaidPct, setProtPaidPct] = useState('0.15');
  const [pubPaidPct, setPubPaidPct] = useState('0.20');
  const [rentStr, setRentStr] = useState('0.01');
  const frPresets = st.presets?.fullRange || [];
  const [feePreset, setFeePreset] = useState(null);
  const presetsApplied = useRef(false);

  const applyFeePreset = (p) => {
    const f = presetFeeStrings(p);
    setFeePreset(p.id);
    setPubPct(f.pub);
    setProtPct(f.prot);
    setPubPaidPct(f.pubPaid);
    setProtPaidPct(f.protPaid);
  };

  // The default preset once the client's presets arrive
  useEffect(() => {
    if (presetsApplied.current || !frPresets.length) return;
    presetsApplied.current = true;
    const d = defaultPreset(frPresets);
    if (d) applyFeePreset(d);
  }, [frPresets.length]);

  const [checkQuote, setCheckQuote] = useState(null);
  const [checkErr, setCheckErr] = useState(null);
  const [checking, setChecking] = useState(false);
  const [extMarket, setExtMarket] = useState(null);
  const [marketLoading, setMarketLoading] = useState(false);

  const [ackLocked, setAckLocked] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState(null);
  const [created, setCreated] = useState(null);

  const tokX = st.tokens[tokenX] ?? { tokenId: tokenX, ticker: shortId(tokenX, 4, 2), name: '', decimals: 0 };
  const tokY = st.tokens[tokenY] ?? { tokenId: tokenY, ticker: shortId(tokenY, 4, 2), name: '', decimals: 0 };
  const decX = decimalsOf(tokX);
  const decY = decimalsOf(tokY);
  const rawX = useMemo(() => parseRaw(amtXStr, decX) ?? 0n, [amtXStr, decX]);
  const rawY = useMemo(() => parseRaw(amtYStr, decY) ?? 0n, [amtYStr, decY]);
  const rentRaw = useMemo(() => parseRaw(rentStr, 9) ?? 0n, [rentStr]);
  const rentLow = rentRaw < MIN_RENT_NANO;
  const rentBuffer = rentLow ? MIN_RENT_NANO : rentRaw;

  // Wallet coverage: token sides plus the whole creation value (reserves in ERG + vault/box ERG) and the
  // funding transaction's miner fee. Later stages pay their own fees from the stage box.
  const shortX = !!(st.wallet && tokenX !== 'ERG' && rawX > 0n && rawX > (st.balances[tokenX] ?? 0n));
  const shortY = !!(st.wallet && tokenY !== 'ERG' && rawY > 0n && rawY > (st.balances[tokenY] ?? 0n));
  const ergNeeded = checkQuote
    ? big(checkQuote.creationValueNanoErg) + MIN_FEE_NANO
    : (tokenX === 'ERG' ? rawX : 0n) + (tokenY === 'ERG' ? rawY : 0n) + rentBuffer + MIN_FEE_NANO;
  const shortErg = !!(st.wallet && (rawX > 0n || rawY > 0n) && ergNeeded > (st.balances.ERG ?? 0n));
  const shortAny = shortX || shortY || shortErg;

  const policyStrings = useMemo(() => {
    const pubBps = Math.max(10, Math.min(500, Math.round((parseFloat(pubPct) || 1) * 100)));
    const protBps = Math.max(0, Math.min(pubBps, Math.round((parseFloat(protPct) || 0.45) * 100)));
    const pubPaid = Math.max(0, Math.min(pubBps, Math.round((parseFloat(pubPaidPct) || 0.2) * 100)));
    const protPaid = Math.max(0, Math.min(protBps, Math.round((parseFloat(protPaidPct) || 0.15) * 100)));
    return [String(10000 - pubBps), String(10000 - protBps), String(pubPaid), String(protPaid)];
  }, [pubPct, protPct, pubPaidPct, protPaidPct]);

  // Run POST /dex/v2/pools/create/check on step 2 or 3 when amounts are positive
  useEffect(() => {
    if (step < 2 || rawX <= 0n || rawY <= 0n || tokenX === tokenY) {
      setCheckQuote(null);
      setCheckErr(null);
      return undefined;
    }
    const ac = new AbortController();
    setChecking(true);
    const t = setTimeout(() => {
      api
        .checkCreatePool(
          {
            tokenX,
            tokenY,
            amountX: String(rawX),
            amountY: String(rawY),
            rentBuffer: String(rentBuffer),
            policy: policyStrings,
          },
          { signal: ac.signal },
        )
        .then((res) => {
          setCheckQuote(res);
          setCheckErr(null);
        })
        .catch((e) => {
          if (e?.name !== 'AbortError') {
            setCheckQuote(null);
            setCheckErr(e?.message || 'Pool parameters rejected.');
          }
        })
        .finally(() => setChecking(false));
    }, 260);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [step, tokenX, tokenY, rawX, rawY, rentBuffer, policyStrings]);

  const pickToken = (id) => {
    userPickedRef.current = true;
    if (picking === 'x') {
      if (id === tokenY) setTokenY(tokenX);
      setTokenX(id);
    } else {
      if (id === tokenX) setTokenX(tokenY);
      setTokenY(id);
    }
    setPicking(null);
  };

  const handleCreate = async () => {
    if (!ackLocked || !checkQuote || shortAny) return;
    setCreating(true);
    setCreateErr(null);
    try {
      const res = await api.createPool({
        tokenX,
        tokenY,
        amountX: String(rawX),
        amountY: String(rawY),
        rentBuffer: String(rentBuffer),
        policy: policyStrings,
        acknowledgeLocked: true,
      });
      setCreated(res);
      const ok = !res.outcome || res.outcome === 'accepted';
      dx.notify(
        ok ? 'V2 pool created' : 'Pool creation stopped',
        ok
          ? `Pool ${shortId(res.poolNft, 8, 6)} broadcast across 5 stages.`
          : `A stage was ${res.outcome}. Stranded stages can be advanced permissionlessly.`,
        ok ? 'good' : 'warn',
      );
      await dx.refresh();
    } catch (e) {
      setCreateErr(e?.message || 'Pool creation failed.');
    } finally {
      setCreating(false);
    }
  };

  // Fetch ErgoDEX & Mew pools for this pair as a market price source after V2 pools on the same pair
  useEffect(() => {
    setExtMarket(null);
    if (!st.connected || !tokenX || !tokenY || tokenX === tokenY) {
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
  }, [st.connected, tokenX, tokenY]);

  const initialPrice = rawX > 0n && rawY > 0n ? toNum(rawY, decY) / toNum(rawX, decX) : 0;

  // The recommended ratio: V2 pool on the pair, else ErgoDEX & Mew (depth-weighted), else V2 through ERG.
  const mkt = useMemo(
    () => marketPrice(st.pools, st.tokens, tokenX, tokenY, extMarket),
    [st.pools, st.tokens, tokenX, tokenY, extMarket],
  );
  const mktSource = mkt ? marketSourceLabel(mkt, tokX.ticker, tokY.ticker) : null;
  const ratio = mkt && initialPrice > 0 ? initialPrice / mkt.price : null;
  const gapBps = ratio ? Math.round(Math.abs(ratio - 1) * 10000) : 0;
  const priceWarn = (() => {
    if (!ratio || gapBps <= PRICE_GAP_WARN_BPS) return null;
    const loss = mispriceLoss(ratio);
    const depositX = toNum(rawX, decX) + toNum(rawY, decY) / mkt.price;
    return `Your starting price is ${fmtBps(gapBps, 1)} ${ratio > 1 ? 'above' : 'below'} the market. Arbitrage would take about ${fmtPct(
      loss,
    )} of your deposit (${fmtAmt(Number((loss * depositX).toPrecision(3)))} ${tokX.ticker}) as soon as the pool opens.`;
  })();
  const canMatch = !!mkt && (rawX > 0n || rawY > 0n) && (!ratio || gapBps >= 1);
  // Sets the side not typed last from the side typed last, at the market price
  const matchMarket = () => {
    if (!mkt) return;
    if (rawY > 0n && (lastSide === 'y' || rawX <= 0n)) setAmtXStr(inputOf(toNum(rawY, decY) / mkt.price, decX));
    else if (rawX > 0n) setAmtYStr(inputOf(toNum(rawX, decX) * mkt.price, decY));
  };

  const coarse = !!checkQuote?.coarsePrecision;
  const warnings = guardrails({
    cl: false,
    pubBps: Math.round((parseFloat(pubPct) || 0) * 100),
    protBps: Math.round((parseFloat(protPct) || 0) * 100),
    litPair: tokenX === st.litTokenId || tokenY === st.litTokenId,
    rawPerErg: coarse ? Number(checkQuote.rawUnitsPerX) : null,
    tickerY: tokY.ticker,
  });
  // The coarse-precision guardrail replaces the client's own wording of the same warning
  const serverWarnings = (checkQuote?.warnings || []).filter((w) => !(coarse && w.startsWith('tokenY has fewer than')));
  const edit = (set) => (e) => {
    setFeePreset(null);
    set(e.target.value);
  };

  return (
    <div className={s.pageStack}>
      <div className={s.pageHead}>
        <div>
          <div className={s.poolCrumb}>
            <Link to={`${V2_ROOT}/pools`} className={s.quiet}>
              Pools
            </Link>
            <Icon name="right" size={13} />
            <span>Create pool</span>
          </div>
          <h1>Create full-range pool</h1>
        </div>
      </div>

      {/* Three-step lit-steps indicator */}
      <ol className={s.litSteps} aria-label="Creation steps">
        {STEPS.map((stItem) => {
          const isDone = step > stItem.n || !!created;
          const isNow = step === stItem.n && !created;
          return (
            <li
              key={stItem.n}
              className={`${s.litStep} ${isDone ? s.litDone : ''} ${isNow ? s.litNow : ''}`}
              onClick={() => !created && stItem.n < step && setStep(stItem.n)}
            >
              <span className={s.litNum}>{isDone ? <Icon name="check" size={13} stroke={2.4} /> : stItem.n}</span>
              <div>
                <strong>{stItem.label}</strong>
                <small>{stItem.sub}</small>
              </div>
            </li>
          );
        })}
      </ol>

      <div className={s.wizardGrid}>
        <section className={s.card}>
          {created ? (
            <div className={s.liqStack}>
              {!created.outcome || created.outcome === 'accepted' ? (
                <Callout tone="good" icon="check">
                  <strong>Pool created and broadcast!</strong> All five creation stages have been submitted to the node.
                </Callout>
              ) : (
                <Callout tone={created.outcome === 'rejected' ? 'bad' : 'warn'} icon="alert">
                  <strong>Creation stopped at a stage that was {created.outcome}.</strong> Later stages were not sent.
                  Stranded creation boxes pay their own fees and can be advanced permissionlessly by any client.
                </Callout>
              )}

              <dl className={s.rows}>
                <div>
                  <dt>Pool NFT</dt>
                  <dd>{shortId(created.poolNft, 10, 8)}</dd>
                </div>
                <div>
                  <dt>Vault NFT</dt>
                  <dd>{shortId(created.vaultNft, 10, 8)}</dd>
                </div>
                <div>
                  <dt>Your owner NFT</dt>
                  <dd>{shortId(created.ownerNft, 10, 8)}</dd>
                </div>
              </dl>

              <div className={s.stageList}>
                {(created.steps || []).map((stRow, idx) => (
                  <div key={stRow.step} className={s.stageRow} title={stRow.reason || undefined}>
                    <span className={s.stageIdx}>{idx + 1}</span>
                    <span className={s.stageName}>
                      {stRow.step}
                      {stRow.outcome !== 'accepted' && stRow.reason && <small> · {stRow.reason}</small>}
                    </span>
                    <span className={s.stageTx}>{shortId(stRow.txId, 6, 4)}</span>
                    <Tag tone={stRow.outcome === 'accepted' ? 'good' : 'warn'}>{stRow.outcome}</Tag>
                  </div>
                ))}
              </div>

              <Link to={`${V2_ROOT}/pool?id=${encodeURIComponent(created.poolNft)}`} className={s.ctaLink}>
                Open new pool
              </Link>
            </div>
          ) : step === 1 ? (
            <div className={s.liqStack}>
              <div className={s.cardHead}>
                <h2>1. Choose the pair</h2>
              </div>
              <div className={s.twoCols}>
                <button type="button" className={s.pairPickCard} onClick={() => setPicking('x')}>
                  <TokenIcon id={tokenX} ticker={tokX.ticker} size={32} />
                  <div>
                    <strong>{tokX.ticker}</strong>
                    <small>{tokX.name}</small>
                  </div>
                  <Icon name="down" size={16} />
                </button>
                <button type="button" className={s.pairPickCard} onClick={() => setPicking('y')}>
                  <TokenIcon id={tokenY} ticker={tokY.ticker} size={32} />
                  <div>
                    <strong>{tokY.ticker}</strong>
                    <small>{tokY.name}</small>
                  </div>
                  <Icon name="down" size={16} />
                </button>
              </div>
              <p className={s.popNote}>
                The client sorts the pair automatically. ERG comes first, then tokens by signed ID.
              </p>
              <button type="button" className={s.cta} disabled={tokenX === tokenY} onClick={() => setStep(2)}>
                <span>Continue to liquidity & fees</span>
              </button>
            </div>
          ) : step === 2 ? (
            <div className={s.liqStack}>
              <div className={s.cardHead}>
                <h2>2. Liquidity & fees</h2>
                <button type="button" className={s.quiet} onClick={() => setStep(1)}>
                  Change pair
                </button>
              </div>

              <div className={`${s.field} ${s.fieldPay} ${shortX || (tokenX === 'ERG' && shortErg) ? s.fieldBad : ''}`}>
                <div className={s.fieldTop}>
                  <label htmlFor="cr-x">Starting {tokX.ticker}</label>
                  {st.wallet && <span className={s.fieldBal}>Bal {fmtRaw(st.balances[tokenX] ?? 0n, decX)}</span>}
                </div>
                <div className={s.fieldMain}>
                  <input
                    id="cr-x"
                    className={s.amount}
                    inputMode="decimal"
                    placeholder="0"
                    value={amtXStr}
                    onChange={(e) => {
                      setLastSide('x');
                      setAmtXStr(e.target.value.replace(/[^0-9.]/g, ''));
                    }}
                  />
                  <span className={s.tokenChipStatic}>
                    <TokenIcon id={tokenX} ticker={tokX.ticker} size={22} />
                    {tokX.ticker}
                  </span>
                </div>
              </div>

              <div className={`${s.field} ${s.fieldPay} ${shortY ? s.fieldBad : ''}`}>
                <div className={s.fieldTop}>
                  <label htmlFor="cr-y">Starting {tokY.ticker}</label>
                  {st.wallet && <span className={s.fieldBal}>Bal {fmtRaw(st.balances[tokenY] ?? 0n, decY)}</span>}
                </div>
                <div className={s.fieldMain}>
                  <input
                    id="cr-y"
                    className={s.amount}
                    inputMode="decimal"
                    placeholder="0"
                    value={amtYStr}
                    onChange={(e) => {
                      setLastSide('y');
                      setAmtYStr(e.target.value.replace(/[^0-9.]/g, ''));
                    }}
                  />
                  <span className={s.tokenChipStatic}>
                    <TokenIcon id={tokenY} ticker={tokY.ticker} size={22} />
                    {tokY.ticker}
                  </span>
                </div>
              </div>

              {(initialPrice > 0 || mkt) && (
                <dl className={s.rows}>
                  {mkt && (
                    <div>
                      <dt>
                        Market price <small>· {mktSource}</small>
                      </dt>
                      <dd>
                        1 {tokX.ticker} = {fmtPrice(mkt.price)} {tokY.ticker}
                      </dd>
                    </div>
                  )}
                  {initialPrice > 0 && (
                    <div>
                      <dt>Your starting price</dt>
                      <dd className={priceWarn ? s.warn : undefined}>
                        1 {tokX.ticker} = {fmtPrice(initialPrice)} {tokY.ticker}
                      </dd>
                    </div>
                  )}
                </dl>
              )}
              {canMatch && (
                <button type="button" className={`${s.ghostBtn} ${s.fullWidthBtn}`} onClick={matchMarket}>
                  {(lastSide === 'y' && rawY > 0n) || rawX <= 0n
                    ? `Set ${tokX.ticker} at the market price`
                    : `Set ${tokY.ticker} at the market price`}
                </button>
              )}
              {priceWarn && (
                <Callout tone="warn" icon="alert">
                  {priceWarn}
                </Callout>
              )}
              {mkt?.source === 'market' && mkt.depthErg != null && mkt.depthErg < 10 && (
                <Callout tone="warn" icon="alert">
                  The external reference pool holds only {fmtErg(mkt.depthErg)} ERG of depth. Verify the market price
                  before opening the pool.
                </Callout>
              )}
              {!mkt && (
                <Callout icon="info">
                  {marketLoading
                    ? 'Checking ErgoDEX and Mew pools for a market price…'
                    : 'No V2, ErgoDEX or Mew pool prices this pair yet. Check its price on another market first: arbitrage takes any gap from the starting price as soon as the pool opens.'}
                </Callout>
              )}

              <PresetPicker kind="fullRange" presets={frPresets} value={feePreset} onPick={applyFeePreset} />

              <div className={s.twoCols}>
                <div className={s.formField}>
                  <label className={s.popLabel}>Protected fee % (0–pub)</label>
                  <input className={s.textIn} value={protPct} onChange={edit(setProtPct)} />
                </div>
                <div className={s.formField}>
                  <label className={s.popLabel}>Public fee % (0.10–5.00)</label>
                  <input className={s.textIn} value={pubPct} onChange={edit(setPubPct)} />
                </div>
                <div className={s.formField}>
                  <label className={s.popLabel}>Protected paid-out %</label>
                  <input className={s.textIn} value={protPaidPct} onChange={edit(setProtPaidPct)} />
                </div>
                <div className={s.formField}>
                  <label className={s.popLabel}>Public paid-out %</label>
                  <input className={s.textIn} value={pubPaidPct} onChange={edit(setPubPaidPct)} />
                </div>
              </div>

              <Callout icon="lock">
                <strong>These fees are fixed when the pool is created.</strong> A full-range pool can never change them.
              </Callout>
              <Guardrails items={warnings} />

              <div className={s.formField}>
                <label htmlFor="cr-rent" className={s.popLabel}>
                  Rent buffer (ERG, min {fmtNanoErg(MIN_RENT_NANO, 2)}) — funds future storage-rent refreshes
                </label>
                <input
                  id="cr-rent"
                  className={s.textIn}
                  inputMode="decimal"
                  value={rentStr}
                  onChange={(e) => setRentStr(e.target.value.replace(/[^0-9.]/g, ''))}
                />
                {rentLow && (
                  <small className={s.fieldHint}>Below the minimum — {fmtNanoErg(MIN_RENT_NANO, 2)} ERG will be used.</small>
                )}
              </div>

              {shortAny && (
                <Callout tone="bad" icon="alert">
                  {shortX
                    ? `Not enough ${tokX.ticker} in your wallet.`
                    : shortY
                      ? `Not enough ${tokY.ticker} in your wallet.`
                      : `Not enough ERG: creation needs ${fmtNanoErg(ergNeeded, 4)} ERG including reserves, rent and the funding fee.`}
                </Callout>
              )}

              {checkErr && <Callout tone="bad" icon="alert">{checkErr}</Callout>}
              {serverWarnings.map((w, i) => (
                <Callout key={i} tone="warn" icon="alert">
                  {w}
                </Callout>
              ))}

              <button
                type="button"
                className={s.cta}
                disabled={checking || !checkQuote || shortAny}
                onClick={() => setStep(3)}
              >
                <span>{checking ? 'Validating…' : shortAny ? 'Insufficient wallet balance' : 'Review & create'}</span>
              </button>
            </div>
          ) : (
            <div className={s.liqStack}>
              <div className={s.cardHead}>
                <h2>3. Review & broadcast</h2>
                <button type="button" className={s.quiet} onClick={() => setStep(2)}>
                  Back
                </button>
              </div>

              <div className={s.reviewPairBanner}>
                <PairIcons a={tokenX} b={tokenY} tickerA={tokX.ticker} tickerB={tokY.ticker} size={30} />
                <div>
                  <strong>
                    {tokX.ticker} / {tokY.ticker}
                  </strong>
                  <small>Genesis-verified V2 full-range pool</small>
                </div>
              </div>

              <dl className={s.rows}>
                <div>
                  <dt>Starting reserves</dt>
                  <dd>
                    {fmtRaw(rawX, decX)} {tokX.ticker} · {fmtRaw(rawY, decY)} {tokY.ticker}
                  </dd>
                </div>
                <div>
                  <dt>Starting price</dt>
                  <dd className={priceWarn ? s.warn : undefined}>
                    1 {tokX.ticker} = {fmtPrice(initialPrice)} {tokY.ticker}
                  </dd>
                </div>
                <div>
                  <dt>
                    Market price{mktSource && <small> · {mktSource}</small>}
                  </dt>
                  <dd>{mkt ? `1 ${tokX.ticker} = ${fmtPrice(mkt.price)} ${tokY.ticker}` : 'No market price'}</dd>
                </div>
                <div>
                  <dt>Strategy</dt>
                  <dd>{frPresets.find((p) => p.id === feePreset)?.name || 'Custom'}</dd>
                </div>
                <div>
                  <dt>Fees (protected / public)</dt>
                  <dd>
                    {protPct}% ({protPaidPct}% paid out) / {pubPct}% ({pubPaidPct}% paid out)
                  </dd>
                </div>
                <div>
                  <dt>Creation ERG funded</dt>
                  <dd>{checkQuote ? `${fmtNanoErg(checkQuote.creationValueNanoErg, 4)} ERG` : '—'}</dd>
                </div>
                <div>
                  <dt>Rent buffer</dt>
                  <dd>{fmtNanoErg(checkQuote?.rentBuffer ?? rentBuffer, 4)} ERG</dd>
                </div>
                <div>
                  <dt>Network fees (5 stages)</dt>
                  <dd>{checkQuote ? `${fmtNanoErg(checkQuote.networkFeeNanoErg, 4)} ERG` : '0.005 ERG'}</dd>
                </div>
              </dl>

              <Callout icon="lock">
                <strong>Fees cannot change after creation.</strong> Check them before you continue.
              </Callout>
              {priceWarn && (
                <Callout tone="warn" icon="alert">
                  {priceWarn}
                </Callout>
              )}
              {serverWarnings.map((w, i) => (
                <Callout key={i} tone="warn" icon="alert">
                  {w}
                </Callout>
              ))}
              <Guardrails items={warnings} />
              {createErr && <Callout tone="bad" icon="alert">{createErr}</Callout>}

              <label className={s.checkRow}>
                <input type="checkbox" checked={ackLocked} onChange={(e) => setAckLocked(e.target.checked)} />
                <span>
                  <strong>I understand the starting liquidity stays locked</strong> (the minimum locked supply and
                  vault cannot be refunded once stage 0 broadcasts; all 5 transactions are pre-signed before sending).
                </span>
              </label>

              <button
                type="button"
                className={`${s.cta} ${shortAny ? s.ctaBad : ''}`}
                disabled={creating || !ackLocked || !checkQuote || shortAny}
                onClick={() => (!st.hasKey ? dx.openSettings() : handleCreate())}
              >
                <span>
                  {!st.hasKey
                    ? 'Connect your client'
                    : creating
                      ? 'Pre-signing & broadcasting 5 stages…'
                      : shortAny
                        ? 'Insufficient wallet balance'
                        : 'Create pool'}
                </span>
              </button>
            </div>
          )}
        </section>

        <aside className={s.wizardAside}>
          <h3>Full-range pools</h3>
          <p>
            One shared pool that is always in range. Anyone can add liquidity and earn fees without managing a price
            range, which suits passive liquidity.
          </p>
          <ul className={s.asideNotes}>
            <li>Fees are set once, here. They can never change.</li>
            <li>Your client signs and checks all 5 creation transactions before it sends the first.</li>
            <li>You receive the first provision's owner NFT, which holds the starting liquidity.</li>
            <li>Public fees stay between 0.10% and 5.00%; protected fees at or below public.</li>
          </ul>
          <p>
            For a managed range with fees you can change later, open a{' '}
            <Link to={`${V2_ROOT}/positions/new`} className={s.inlineLink}>
              CL position
            </Link>
            .
          </p>
        </aside>
      </div>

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

/** LithosDex V2 Create Pool wizard (`/dex/v2/create`). */
export default function CreatePoolPage() {
  return (
    <Shell view="create" title="Create pool" description="Launch a new genesis-verified LithosDex V2 full-range pool.">
      {(st) => <CreatePoolView st={st} />}
    </Shell>
  );
}
