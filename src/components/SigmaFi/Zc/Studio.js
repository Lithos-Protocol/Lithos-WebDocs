/* Creation studio: one layout for every order, offer, ask, auction and share split.
 * Left: the curves that price it, editable. Right: a ticket with what matters. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import * as api from './api';
import { useCurves, useLookup, useSimulate } from './store';
import {
  buildOfferBody,
  buildOrderBody,
  fromErg,
  fromMarket,
} from './adapter';
import { DAY, GRID, MAX_TOKENS, MIN_COVER, DEFAULT_COVER, MIN_MATURITY, repaymentFor, priceForYield, yieldForPrice, windowBest, coverage, liquidationPrice, collateralFor, snapMaturity, curveAt, lineAt, fitTo, shapeCurve, offerYieldAt, roundDown, roundUp, twoPointAt } from './math';
import { combinedAskLine, windowAskLine } from './market';
import Chart, { niceDomain } from './Chart';
import { CurveEditor, TimeEditor } from './editors';
import {
  FullYieldCurveView,
  buildFeeAdjustedBidLine,
  feeAdjustedBidBps,
  feeAdjustedBorrowBps,
  formatMetricTick,
  metricDirectionNote,
  metricMargin,
  metricOptions,
  priceToMetric,
  toMetric,
  useDebounced,
} from './StudioMarketChart';
import { Button, Check, Coin, Cover, DurIn, Field, Icon, NumIn, Seg, Tag, Tip, tokenTitle, tokenPool } from './ui';
import { pct, amt, amtU, days, num, short, compact, axisFromNow, when, whenFull, durAlt } from './format';
import { Callout, Hero, TokenDot, Wrap, WriteConfirm } from './modals';
import { SellStudio, SharesStudio, LotStudio, WrapStudio } from './StudioMore';
import { CREATE, ROOT, useNav } from './Shell';
import s from './zc.module.css';

const EMPTY_CURVES = { bidLine: [], askLine: [], askFit: [], dots: [], rb: null };

export function useMarketCurves(st, market, cover = DEFAULT_COVER) {
  const { curves } = useCurves(st, market, { coverage: Math.max(MIN_COVER, cover), kind: 'all', matchable: !st.oracle.refreshPending, grid: false });
  return useMemo(() => {
    if (!curves) return EMPTY_CURVES;
    return {
      bidLine: curves.bidLine,
      // `askLine` is drawn and read: window orders only, since fixed asks are dots. `askFit` joins every
      // ask into one line for fitting a curve through them ("Hit asks", "Join asks"), never for display.
      askLine: windowAskLine(curves, null, st.height),
      askFit: combinedAskLine(curves, null, st.height),
      dots: curves.dots,
      rb: curves,
    };
  }, [curves, st.height]);
}

export function Ticket({ market, title, hero, unit, heroSub, cells, children, action }) {
  return <aside className={s.ticket}>
    <div className={s.ticketHead}><Coin market={market} size={20} /><h3>{title}</h3></div>
    <div className={s.ticketHero}><strong>{hero}{unit && <small>{unit}</small>}</strong>{heroSub && <span>{heroSub}</span>}</div>
    {cells && <div className={s.ticketGrid}>{cells.filter(Boolean).map(([label, value, sub, tone]) => <div key={label}><span>{label}</span><strong className={tone ? s[tone] : ''}>{value}</strong>{sub && <small>{sub}</small>}</div>)}</div>}
    <div className={s.ticketBody}>{children}{action}</div>
  </aside>;
}

export function Checks({ items }) {
  const list = items.filter(Boolean);
  if (!list.length) return null;
  return <ul className={s.checks}>{list.map(([tone, text]) => <li key={text} className={s[tone]}><Icon name={tone === 'ok' ? 'check' : tone === 'no' ? 'close' : 'alert'} size={14} stroke={2.4} />{text}</li>)}</ul>;
}

export function Section({ title, sub, aside, children }) {
  return <section className={s.section}>{(title || aside) && <div className={s.sectionHead}><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div><span className={s.spacer} />{aside}</div>}{children}</section>;
}

/* Tokens from the wallet. A raw LithosDex NFT has to be wrapped before it can be pledged. */
export function TokenPicker({ st, picked, setPicked, onWrap, filter = () => true }) {
  const tokens = (st.wallet?.tokens || []).filter(t => t.amount > 0 && filter(t));
  if (!tokens.length) return <p className={s.dim}>{st.hasKey ? 'No other tokens in your wallet.' : 'Enter your API key in Settings to load wallet tokens.'}</p>;
  const has = id => picked.find(p => p.id === id);
  const full = picked.length >= MAX_TOKENS;
  return <div className={s.picker}>{tokens.map(t => {
    const p = has(t.id), raw = t.kind === 'provision', locked = raw || (!p && full);
    return <div key={t.id} className={s.pickRow} aria-pressed={!!p} aria-disabled={locked && !raw} role="group" style={{ cursor: locked ? 'default' : 'pointer', opacity: !p && full && !raw ? 0.5 : undefined }} onClick={() => { if (locked) return; setPicked(p ? picked.filter(x => x.id !== t.id) : [...picked, { ...t, amount: t.decimals === 0 && t.amount === 1 ? 1 : null }]); }}>
      <TokenDot t={t} size={28} />
      <span><strong>{tokenTitle(t)}</strong><small>{raw ? `${t.pool} · must be wrapped` : t.kind === 'receipt' ? `${t.ticker} · ${tokenPool(t) || 'LithosDex'}` : `${num(t.amount, t.decimals ? 2 : 0, 0)} in wallet${t.unverified ? ' · unverified' : ''}`}</small></span>
      {raw ? <Button size="sm" variant="ghost" icon="wrap" onClick={e => { e.stopPropagation(); onWrap(t); }}>Wrap</Button>
        : p ? (t.decimals === 0 && t.amount === 1 ? <Tag tone="bid">Added</Tag> : <span onClick={e => e.stopPropagation()} style={{ width: 120 }}><NumIn value={p.amount} onChange={v => setPicked(picked.map(x => (x.id === t.id ? { ...x, amount: v } : x)))} max={t.amount} placeholder="Amount" /></span>)
          : <Icon name="plus" size={16} />}
    </div>;
  })}{full && <p className={s.dim}>{MAX_TOKENS} tokens at most: remove one to add another.</p>}</div>;
}

export default function Studio({ st, type, params }) {
  const tab = CREATE.find(c => c[0] === type) || CREATE[0];
  const Body = { borrow: BorrowStudio, lend: LendStudio, sell: SellStudio, shares: SharesStudio, auction: LotStudio, wrap: WrapStudio }[tab[0]];
  return <>
    <div className={s.pageHead} style={{ paddingBottom: 12 }}>
      <nav className={s.studioTabs} aria-label="Create">{CREATE.map(([t, label, , icon]) => <Link key={t} to={`${ROOT}/create?type=${t}`} aria-current={t === tab[0] ? 'page' : undefined}><Icon name={icon} size={16} />{label}</Link>)}</nav>
    </div>
    <Body st={st} params={params} />
  </>;
}

/* ---------------- Borrow ---------------- */
function BorrowStudio({ st, params }) {
  const go = useNav();
  const market = st.market, h = st.height, oraclePrice = st.oracle.price;
  const matchId = params.get('match');
  const { lookup: matchLookup } = useLookup(st, matchId);
  const matchOffer = matchLookup?.type === 'offer' ? matchLookup.offer : null;
  const startDays = matchOffer ? Math.min(Math.max(30, Math.ceil(matchOffer.minBlocks / DAY)), Math.floor(matchOffer.maxBlocks / DAY)) : 30;
  const num0 = k => { const v = parseFloat(params.get(k)); return Number.isFinite(v) && v > 0 ? v : null; };
  const [pricing, setPricing] = useState('fixed');
  const [timing, setTiming] = useState(params.get('days') && !params.get('term') ? 'date' : 'term');
  const [term, setTerm] = useState(num0('term') ?? num0('days') ?? startDays);
  const [exact, setExact] = useState(false);
  const [principal, setPrincipal] = useState(num0('amount'));
  const maturity = timing === 'date' ? (exact ? h + term * DAY : snapMaturity(h + term * DAY, h)) : null;
  const D = timing === 'date' ? Math.max(1, maturity - h) : Math.max(1, Math.round(term * DAY));
  const [rate, setRate] = useState(num0('apr') ?? 8);
  const [tpEnd, setTpEnd] = useState(null);
  const [win, setWin] = useState({ min: MIN_MATURITY / DAY, max: 120 });
  const [points, setPoints] = useState(() => shapeCurve('normal', 800, 6, MIN_MATURITY, 120 * DAY));
  const [repayIn, setRepayIn] = useState(null);
  const [winFloor, setWinFloor] = useState(null);
  const [coll, setColl] = useState(null);
  const [tokens, setTokens] = useState([]);
  const [rule, setRule] = useState('oracle');
  const [ratio, setRatio] = useState(Math.max(DEFAULT_COVER, matchOffer?.floor || 0));
  const [guardOn, setGuardOn] = useState(true);
  const [guard, setGuard] = useState(null);
  const [expiryDays, setExpiryDays] = useState(null);
  const [metric, setMetric] = useState('yield');
  const [graphMode, setGraphMode] = useState('order');
  const [wrapTok, setWrapTok] = useState(null);
  const [confirm, setConfirm] = useState(false);

  // Hydrate initial rate / window curve / match terms once live data arrives (before user edits).
  const rateTouched = useRef(num0('apr') != null);
  const ptsTouched = useRef(false);
  const termTouched = useRef(num0('term') != null || num0('days') != null);
  const ratioTouched = useRef(false);
  const seededCurves = useRef(false);
  const seededMatch = useRef(null);

  const setRateUser = v => { rateTouched.current = true; setRate(v); };
  const setPointsUser = v => { ptsTouched.current = true; setPoints(v); };
  const setTermUser = v => { termTouched.current = true; setTerm(v); };
  const setRatioUser = v => { ratioTouched.current = true; setRatio(v); };

  const rBps = Math.round((rate || 0) * 100);
  const defaultExp = st.defaults?.orderExpiryBlocks ?? 5040;
  const defaultExpFee = fromErg(st.defaults?.orderExpiryFeeNanoErg ?? '5000000') ?? 0.005;
  const expiryBlocks = expiryDays != null ? Math.round(expiryDays * DAY) : Math.min(defaultExp, timing === 'date' ? Math.floor(D / 2) : defaultExp);
  const expiryH = h + Math.max(2, expiryBlocks);
  const tp = { h0: h, y0: rBps, h1: tpEnd?.h1 ?? expiryH, y1: tpEnd?.y1 ?? rBps + 100 };
  const winLo = win.min * DAY, winHi = win.max * DAY;
  const cap = points.length ? Math.max(...points.map(p => p.y)) : 0;
  let repayment = null, floor = null, autoFloor = null, receiveLo = null, receiveHi = null;
  if (pricing === 'fixed' && principal) { repayment = repaymentFor(principal, rBps, D, market); receiveLo = receiveHi = principal; floor = principal; }
  if (pricing === 'yield' && principal) {
    repayment = repaymentFor(principal, rBps, D, market);
    let lo = Infinity;
    for (let i = 0; i <= 40; i++) { const at = h + (expiryBlocks * i) / 40, d = timing === 'date' ? maturity - at : D; const y = tp.y0 + ((tp.y1 - tp.y0) * (Math.min(at, tp.h1) - h)) / Math.max(1, tp.h1 - h); lo = Math.min(lo, priceForYield(repayment, y, d)); }
    floor = roundDown(Math.min(principal, lo), market); receiveLo = floor; receiveHi = principal;
  }
  if (pricing === 'window' && repayIn) {
    repayment = repayIn;
    const at = d => roundUp(priceForYield(repayment, Math.min(cap, curveAt(points, d)), d), market);
    const xs = Array.from({ length: 41 }, (_, i) => winLo + ((winHi - winLo) * i) / 40);
    const prices = xs.map(at);
    autoFloor = Math.max(market === 'SigUSD' ? 0.01 : 0.001, roundDown(Math.min(...prices) * 0.98, market));
    floor = winFloor ?? autoFloor;
    receiveLo = Math.max(floor, Math.min(...prices));
    receiveHi = Math.max(floor, Math.max(...prices));
  }
  const floorTooHigh = pricing === 'window' && winFloor != null && repayment != null && winFloor >= repayment;
  const winBest = useMemo(() => {
    if (pricing !== 'window' || !repayment || !floor || floorTooHigh) return null;
    return windowBest({
      kind: 'order', market, pricing: 'window', mode: 'window',
      repayment, principal: floor, window: { min: winLo, max: winHi }, points, cap,
    }, h);
  }, [pricing, repayment, floor, floorTooHigh, market, winLo, winHi, points, cap, h]);
  const effBps = pricing === 'window'
    ? (winBest ? winBest.yield : cap)
    : (repayment && principal ? yieldForPrice(repayment, principal, D) : rBps);
  const aprShifted = pricing !== 'window' && repayment != null && principal != null && effBps != null && Math.abs(effBps - rBps) >= 5;
  const winRoundedZero = pricing === 'window' && repayment != null && !floorTooHigh && winBest != null && winBest.yield === 0 && cap > 0;
  const ergMarket = market === 'ERG';
  const collateral = { erg: ergMarket ? 0.001 : (coll || 0), usd: ergMarket ? (coll || 0) : 0, tokens: tokens.filter(t => t.amount > 0).map(t => ({ ...t })) };
  const cov = rule === 'oracle' && repayment && oraclePrice > 0 ? coverage(collateral, repayment, market, oraclePrice) : null;
  const guardRatio = guardOn && rule === 'oracle' ? Math.max(ratio, guard ?? ratio) : null;
  const lp = rule === 'oracle' && repayment ? liquidationPrice(collateral, repayment, market, ratio) : null;
  const collAsset = ergMarket ? 'SigUSD' : 'ERG';
  const need = r => (repayment && oraclePrice > 0 ? Math.ceil(collateralFor(repayment, market, r, oraclePrice) * (collAsset === 'ERG' ? 1000 : 100) - 1e-7) / (collAsset === 'ERG' ? 1000 : 100) : null);

  // Compare against market orders with the same or greater collateralization as this draft.
  const compareCover = rule === 'oracle'
    ? (coll > 0 && cov != null ? Math.max(MIN_COVER, Math.round(cov)) : Math.max(MIN_COVER, ratio || matchOffer?.floor || DEFAULT_COVER))
    : MIN_COVER;
  const debouncedCover = useDebounced(compareCover, 240);
  const bidCoverTarget = rule === 'oracle' ? Math.max(MIN_COVER, Math.min(debouncedCover, Math.round(ratio || DEFAULT_COVER))) : MIN_COVER;
  const mk = useMarketCurves(st, market, debouncedCover);
  const { curves: bidCurves } = useCurves(st, market, {
    coverage: bidCoverTarget,
    kind: 'all',
    matchable: !st.oracle.refreshPending,
    grid: false,
    enabled: rule === 'oracle' && bidCoverTarget < debouncedCover,
  });
  const eligibleBidLine = rule === 'oracle'
    ? (bidCoverTarget < debouncedCover && bidCurves?.bidLine?.length ? bidCurves.bidLine : mk.bidLine)
    : [];

  useEffect(() => {
    if (!mk.bidLine.length || seededCurves.current) return;
    seededCurves.current = true;
    if (!rateTouched.current && !matchOffer) {
      const b = lineAt(mk.bidLine, D);
      if (b != null) setRate(Math.round(b) / 100);
    }
    if (!ptsTouched.current) {
      const fitted = fitTo(mk.bidLine, 6, win.min * DAY, win.max * DAY, 2);
      if (fitted) setPoints(fitted);
    }
  }, [mk.bidLine]);

  useEffect(() => {
    if (!matchOffer || seededMatch.current === matchOffer.id) return;
    seededMatch.current = matchOffer.id;
    const dDays = Math.min(Math.max(30, Math.ceil(matchOffer.minBlocks / DAY)), Math.floor(matchOffer.maxBlocks / DAY));
    if (!termTouched.current) setTerm(dDays);
    if (!ratioTouched.current && matchOffer.floor) setRatio(Math.max(DEFAULT_COVER, matchOffer.floor));
    if (!rateTouched.current) {
      const y = offerYieldAt(matchOffer, dDays * DAY);
      if (y != null) setRate(Math.round(y + 2) / 100);
    }
  }, [matchOffer]);

  const probeColl = rule === 'oracle' && !coll && repayment ? need(Math.max(ratio, guardRatio || 0) + 5) : null;
  const orderBody = useMemo(() => {
    if (!repayment || !h) return null;
    return buildOrderBody({
      market,
      pricing,
      principal: floor ?? principal,
      repayment,
      mode: pricing === 'window' ? 'window' : timing === 'date' ? 'fixed' : 'term',
      maturity,
      exact,
      duration: timing === 'term' ? D : null,
      window: pricing === 'window' ? { min: winLo, max: winHi } : null,
      points: pricing === 'window' ? points : null,
      cap,
      tp: pricing === 'yield' ? tp : null,
      collateral,
      rule,
      ratio,
      oracleAge: st.defaults?.orderOracleAge ?? 60,
      guard: guardRatio,
      expiry: expiryH,
      expiryFee: defaultExpFee,
    });
  }, [repayment, h, market, pricing, floor, principal, timing, maturity, exact, D, winLo, winHi, points, cap, tp.y0, tp.y1, tp.h1, collateral.erg, collateral.usd, JSON.stringify(collateral.tokens), rule, ratio, guardRatio, expiryH, defaultExpFee, st.defaults]);

  // Simulate draft on Lithos Client (`POST /sigmafi/zc/simulate`), using probe collateral when none entered yet
  const simDraft = useMemo(() => {
    if (!repayment || !h) return null;
    if (rule === 'oracle' && coll && cov != null && cov < ratio) return null;
    const simColl = probeColl
      ? { ...collateral, [ergMarket ? 'usd' : 'erg']: probeColl }
      : collateral;
    const b = buildOrderBody({
      market,
      pricing,
      principal: floor ?? principal,
      repayment,
      mode: pricing === 'window' ? 'window' : timing === 'date' ? 'fixed' : 'term',
      maturity,
      exact,
      duration: timing === 'term' ? D : null,
      window: pricing === 'window' ? { min: winLo, max: winHi } : null,
      points: pricing === 'window' ? points : null,
      cap,
      tp: pricing === 'yield' ? tp : null,
      collateral: simColl,
      rule,
      ratio,
      oracleAge: st.defaults?.orderOracleAge ?? 60,
      guard: guardRatio,
      expiry: expiryH,
      expiryFee: defaultExpFee,
    });
    return b ? { type: 'order', ...b } : null;
  }, [repayment, h, rule, coll, cov, ratio, probeColl, collateral.erg, collateral.usd, JSON.stringify(collateral.tokens), ergMarket, market, pricing, floor, principal, timing, maturity, exact, D, winLo, winHi, points, cap, tp.y0, tp.y1, tp.h1, guardRatio, expiryH, defaultExpFee, st.defaults]);

  const { sim } = useSimulate(st, simDraft);
  const hitsCount = sim?.matches?.length || 0;
  const serverCollNeeded = sim?.collateralNeeded && !ergMarket ? fromErg(sim.collateralNeeded) : probeColl;

  const fundLine = useMemo(() => {
    if (rule !== 'oracle') return [];
    const pts = (sim?.bidLine || []).map(p => ({ d: p.blocks, y: p.bps, id: p.offerId })).sort((a, b) => a.d - b.d);
    return pts.length >= 2 ? pts : eligibleBidLine;
  }, [rule, sim?.bidLine, eligibleBidLine]);

  const bidAtTenor = d => (matchOffer ? offerYieldAt(matchOffer, d) : lineAt(fundLine, d));
  const fundMarket = useMemo(() => ({ ...mk, bidLine: fundLine }), [mk, fundLine]);

  const tooHigh = st.portfolioLoaded && (rule === 'oracle' ? collateral[ergMarket ? 'usd' : 'erg'] > (st.wallet[collAsset] || 0) : false);
  const checks = [
    !principal && pricing !== 'window' && ['note', 'Enter how much you want to borrow.'],
    pricing === 'window' && !repayIn && ['note', 'Enter what you will repay at maturity.'],
    floorTooHigh && ['no', 'Minimum cash must be less than what you repay, or the order pays 0.00% APR.'],
    winRoundedZero && ['note', `At ${amtU(repayment, market)}, whole-unit rounding pins realized APR to 0.00%. Raise the amount or longest maturity so the price drops at least ${market === 'SigUSD' ? '0.01 SigUSD' : '0.001 ERG'}.`],
    aprShifted && ['note', `Rounded to whole ${market === 'SigUSD' ? 'SigUSD cents' : 'ERG units'}: effective APR is ${pct(effBps)} (${pct(rBps)} entered).`],
    D < 1 && ['no', 'Maturity must be at least 1 block away.'],
    D >= 1 && D < MIN_MATURITY && ['note', 'Under a day to maturity. Few lend offers buy maturities this short.'],
    rule === 'oracle' && repayment && !coll && ['note', `Add ${collAsset} collateral.`],
    rule === 'oracle' && cov != null && coll > 0 && cov < ratio && ['no', `Cover ${Math.round(cov)}% is under your ${ratio}% ratio. It would start liquidatable.`],
    rule === 'oracle' && lp?.price && oraclePrice > 0 && cov >= ratio && Math.abs(oraclePrice / lp.price - 1) < 0.1 && ['note', Math.abs(oraclePrice / lp.price - 1) < 0.005 ? 'Starts at its liquidation ratio: any move in ERG against it can liquidate it.' : `Starts close to liquidation: a ${num(Math.abs(oraclePrice / lp.price - 1) * 100, 1)}% ERG move triggers it.`],
    guardRatio && cov != null && coll > 0 && cov >= ratio && cov < guardRatio && ['note', `Fills pause until cover reaches ${guardRatio}%.`],
    tooHigh && ['no', `Your wallet holds ${amtU(st.wallet[collAsset], collAsset)}.`],
    rule === 'maturity' && ['note', 'Lend offers only buy oracle-rule bonds. Wallet lenders can still fill this.'],
    timing === 'date' && expiryBlocks > D / 2 && ['note', 'Expiry leaves a lender less than half the term.'],
    sim?.refusal && ['no', sim.refusal],
  ];
  const blocked = !orderBody || floorTooHigh || D < 1 || tooHigh || (rule === 'oracle' && (!coll || (cov != null && cov < ratio)));
  const timeChartBidAt = at => bidAtTenor(timing === 'date' ? maturity - at : D);

  // Sample face lets new users inspect the full market yield curve even before entering a borrow amount.
  const chartFace = repayment > 0 ? repayment : 100;
  const chartPrincipal = principal > 0 ? principal : priceForYield(chartFace, rBps, D);
  const chartFloor = principal > 0 ? floor : null;
  const faceIsSample = pricing === 'window' ? !(repayIn > 0) : !(principal > 0);
  const offerFeeErg = matchOffer?.fee ?? (fromErg(st.defaults?.batcherFeeNanoErg ?? '5000000') ?? 0.005);
  const rawBidD = bidAtTenor(D);
  const feeBidD = market === 'ERG' && rule === 'oracle' && principal > 0 && rawBidD != null
    ? feeAdjustedBorrowBps(principal, rawBidD, D, offerFeeErg)
    : null;
  const borrowFeeDrag = feeBidD != null && rawBidD != null ? feeBidD - rawBidD : 0;
  const useFeeBid = market === 'ERG' && rule === 'oracle' && principal > 0 && borrowFeeDrag >= 10;
  const winFeeBidLine = useMemo(() => {
    if (pricing !== 'window' || market !== 'ERG' || rule !== 'oracle' || !(repayment > 0)) return null;
    const line = buildFeeAdjustedBidLine(fundLine, null, repayment, offerFeeErg);
    const midD = Math.round((winLo + winHi) / 2);
    const rawM = lineAt(fundLine, midD);
    const effM = lineAt(line, midD);
    if (rawM == null || effM == null || effM - rawM < 10) return null;
    return line;
  }, [pricing, market, rule, repayment, fundLine, offerFeeErg, winLo, winHi]);
  const borrowModeToggle = (
    <Seg
      size="sm"
      label="Chart view"
      value={graphMode}
      onChange={setGraphMode}
      options={pricing === 'window'
        ? [['order', 'Edit curve', 'Drag points inside your variable maturity window'], ['market', 'Full yield curve', 'Compare your curve against the full market yield curve (same view as Advanced)']]
        : [['order', 'Over fill time', 'How your APR or upfront cash changes while waiting until expiry'], ['market', 'Full yield curve', 'Compare your order against every bid and ask across all maturities (same view as Advanced)']]}
    />
  );

  const borrowOverlay = useMemo(() => {
    if (pricing === 'window') {
      return { type: 'curve', side: 'window', points, lo: winLo, hi: winHi, cap };
    }
    return {
      type: 'point-path',
      role: 'borrow',
      h,
      expiryH,
      maturityH: timing === 'date' ? maturity : null,
      termBlocks: D,
      face: chartFace,
      isFixedPrice: pricing === 'fixed',
      hasTimeChange: timing === 'date' || (pricing === 'yield' && tp.y0 !== tp.y1),
      evalAt: at => {
        const d = timing === 'date' ? maturity - at : D;
        if (!(d > 0)) return { d: 0, price: chartFace, yieldBps: null };
        if (pricing === 'fixed') {
          return { d, price: chartPrincipal, yieldBps: yieldForPrice(chartFace, chartPrincipal, d) };
        }
        const yv = twoPointAt(tp, at);
        const rawP = priceForYield(chartFace, yv, d);
        const p = Math.max(chartFloor || 0, principal > 0 ? roundUp(rawP, market) : rawP);
        return { d, price: p, yieldBps: yieldForPrice(chartFace, p, d) };
      },
    };
  }, [pricing, points, winLo, winHi, cap, h, expiryH, timing, maturity, D, chartFace, chartPrincipal, chartFloor, principal, market, tp.h0, tp.y0, tp.h1, tp.y1]);

  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Pricing & collateral" sub={matchOffer ? `Matching offer ${short(matchOffer.id)}` : null} aside={<Seg label="Pricing" value={pricing} onChange={setPricing} options={[['fixed', 'Fixed'], ['yield', 'Moving APR'], ['window', 'Variable Maturity']]} />}>
        {pricing !== 'window' && <div className={s.fields}>
          <Field label="Borrow" hint={pricing === 'yield' ? 'What you receive if filled now' : null}><NumIn value={principal} onChange={setPrincipal} suffix={market} placeholder="0" /></Field>
          <Field label={pricing === 'yield' ? 'APR now' : 'APR'} tip="Simple APR: the repayment over the principal, annualized over the blocks to maturity. Before fees, not compounded." aside={<button className={s.dim} onClick={() => setRateUser(useFeeBid && feeBidD != null ? Math.ceil(feeBidD + 1) / 100 : Math.round(rawBidD ?? rBps) / 100)} title={useFeeBid && feeBidD != null ? `Raw best bid is ${pct(rawBidD)}; ${pct(feeBidD)} accounts for the ~${num(offerFeeErg, 3, 0)} ERG offer batcher fee so your ${amtU(principal, market)} order fills now` : 'Use the best bid at this maturity'}>Best bid {pct(useFeeBid ? feeBidD : rawBidD)}{useFeeBid ? ' (w/ fee)' : ''}</button>}><NumIn value={rate} onChange={setRateUser} suffix="% APR" /></Field>
          <Field label="Maturity" aside={<Seg size="sm" label="Timing" value={timing} onChange={setTiming} options={[['date', 'Date'], ['term', 'From fill']]} />} hint={timing === 'date' ? <span className={s.row} style={{ gap: 8 }}>{whenFull(maturity)} · {durAlt(D)}{D >= GRID && <button className={s.dim} style={{ textDecoration: 'underline dotted' }} onClick={() => setExact(!exact)} title="New maturities snap to a 30-day grid so bonds can later join a series">{exact ? 'exact · snap to grid' : 'grid · keep exact'}</button>}</span> : `Counts from the block it fills · ${durAlt(D)}`}><DurIn value={term} onChange={v => setTermUser(Math.max(1 / DAY, v || 1))} aria-label="Maturity" /></Field>
          <Field label="Order expires" hint={rule === 'oracle' ? `${when(expiryH)} · ${num(defaultExpFee, 3, 0)} ERG fee` : whenFull(expiryH)}><DurIn value={expiryDays ?? expiryBlocks / DAY} onChange={setExpiryDays} aria-label="Order expires in" /></Field>
        </div>}
        {pricing === 'window' && <div className={s.fields}>
          <Field label="Repay at maturity"><NumIn value={repayIn} onChange={setRepayIn} suffix={market} placeholder="0" /></Field>
          <Field label="Shortest" hint="After the fill"><DurIn value={win.min} onChange={v => v && setWin({ ...win, min: Math.min(v, win.max - 1) })} aria-label="Shortest maturity" /></Field>
          <Field label="Longest" hint="After the fill"><DurIn value={win.max} onChange={v => v && setWin({ ...win, max: Math.max(v, win.min + 1) })} aria-label="Longest maturity" /></Field>
          <Field label="Minimum cash" hint="Never paid less than this" error={floorTooHigh ? 'Must be under repayment' : null}><NumIn value={winFloor} onChange={setWinFloor} invalid={floorTooHigh} suffix={market} placeholder={autoFloor ? num(autoFloor, market === 'ERG' ? 3 : 2) : 'auto'} /></Field>
          <Field label="Order expires" hint={rule === 'oracle' ? `${when(expiryH)} · ${num(defaultExpFee, 3, 0)} ERG fee` : whenFull(expiryH)}><DurIn value={expiryDays ?? expiryBlocks / DAY} onChange={setExpiryDays} aria-label="Order expires in" /></Field>
        </div>}

        <div className={s.curveDeck}>
          <div className={s.curveDeckHead}>
            <span className={s.curveDeckLabel}><Icon name="shield" size={13} />Collateral &amp; cover</span>
            <div className={s.curveDeckActions}>
              {rule === 'oracle' && repayment && oraclePrice > 0 && (
                <div className={s.row} style={{ gap: 4 }} role="group" aria-label="Collateral presets">
                  {[125, 150, 175, 200].map(r => (
                    <Button
                      key={r}
                      size="sm"
                      variant="ghost"
                      onClick={() => { setColl(need(r)); if (r < ratio) { setRatio(Math.max(MIN_COVER, r)); setGuard(null); } }}
                      title={r < ratio ? `Lock enough ${collAsset} for ${r}% cover and lower the liquidation ratio to ${r}%` : `Lock enough ${collAsset} for ${r}% cover`}
                    >
                      {r}%
                    </Button>
                  ))}
                </div>
              )}
              <Seg size="sm" label="Liquidation rule" value={rule} onChange={setRule} options={[['oracle', 'Oracle ratio'], ['maturity', 'Maturity only']]} />
            </div>
          </div>
          <div className={s.curveDeckFields}>
            <Field label={`${collAsset} locked`} hint={st.hasKey ? `Wallet: ${amtU(st.wallet[collAsset], collAsset)}` : 'Set API key for wallet'}><NumIn value={coll} onChange={setColl} suffix={collAsset} placeholder="0" /></Field>
            <Field label="Cover" hint={lp?.price ? `Liquidates if ERG ${lp.dir === 'below' ? 'falls under' : 'rises over'} $${num(lp.price, 3)}` : rule === 'maturity' ? 'Only maturity can liquidate' : ' '}><div style={{ minHeight: 38, display: 'flex', alignItems: 'center' }}>{rule === 'oracle' && cov == null ? <span className={s.dim}>—</span> : <Cover value={cov} ratio={rule === 'oracle' ? ratio : null} guard={guardRatio} />}</div></Field>
            {rule === 'oracle' && <Field label="Liquidation ratio" hint="Borrow down to 125%"><NumIn value={ratio} onChange={v => setRatioUser(Math.max(MIN_COVER, v || MIN_COVER))} min={MIN_COVER} suffix="%" /></Field>}
            {rule === 'oracle' && <Field label={<span>Fill guard <Tip text="No fill can start your bond under this cover. Enforced by the contract." /></span>} aside={<Check checked={guardOn} onChange={setGuardOn} />}><NumIn value={guardOn ? guard ?? ratio : null} onChange={v => setGuard(Math.max(ratio, v || ratio))} suffix="%" disabled={!guardOn} placeholder="off" /></Field>}
          </div>
        </div>

        {graphMode === 'market' ? (
          <FullYieldCurveView
            st={st}
            market={market}
            metric={metric}
            onMetricChange={setMetric}
            modeToggle={borrowModeToggle}
            orderCover={compareCover}
            bidCover={rule === 'oracle' ? Math.min(compareCover, ratio) : MIN_COVER}
            rule={rule}
            sim={sim}
            refFace={chartFace}
            faceIsSample={faceIsSample}
            overlay={borrowOverlay}
            editHint={pricing !== 'fixed' ? `Switch to ${pricing === 'window' ? 'Edit curve' : 'Over fill time'} to drag points.` : null}
          />
        ) : (
          <>
            {pricing === 'fixed' && principal > 0 && <FixedChart principal={principal} repayment={repayment} h={h} expiryH={expiryH} dAt={at => (timing === 'date' ? maturity - at : D)} bidAt={timeChartBidAt} asset={market} feeErg={useFeeBid ? offerFeeErg : 0} view={metric} onViewChange={setMetric} modeToggle={borrowModeToggle} role="borrow" />}
            {pricing === 'yield' && principal > 0 && <TimeEditor tp={tp} onChange={v => { setRateUser(v.y0 / 100); setTpEnd({ h1: v.h1, y1: v.y1 }); }} h={h} end={expiryH} dAt={at => (timing === 'date' ? maturity - at : D)} face={repayment} floor={floor} bidAt={timeChartBidAt} asset={market} feeErg={useFeeBid ? offerFeeErg : 0} view={metric} onViewChange={setMetric} modeToggle={borrowModeToggle} />}
            {pricing === 'window' && <CurveEditor h={h} points={points} onChange={setPointsUser} lo={winLo} hi={winHi} side="window" market={fundMarket} feeBidLine={winFeeBidLine} feeErg={winFeeBidLine ? offerFeeErg : 0} cap={cap} face={chartFace} faceIsSample={faceIsSample} asset={market} view={metric} onViewChange={setMetric} modeToggle={borrowModeToggle} startedFrom={matchOffer ? 'the offer' : 'the best bid'} />}
            {pricing !== 'window' && !principal && (
              <div className={s.callout} style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span className={s.row} style={{ gap: 10 }}><Icon name="curve" size={16} /><span>Enter an amount to see how the {pricing === 'yield' ? 'APR or price moves while the order waits' : 'APR or price changes if it fills later'}.</span></span>
                <Button size="sm" variant="ghost" icon="chart" onClick={() => setGraphMode('market')}>Compare on full yield curve</Button>
              </div>
            )}
          </>
        )}
      </Section>

      <Section title="Extra collateral tokens" sub="Optional. The oracle rule values only ERG and SigUSD; other tokens are locked and recovered, not counted toward cover.">
        <details open={tokens.length > 0}><summary className={s.muted} style={{ cursor: 'pointer' }}>Other tokens {tokens.length ? `· ${tokens.length}` : ''}</summary><div style={{ marginTop: 10 }}><TokenPicker st={st} picked={tokens} setPicked={setTokens} onWrap={setWrapTok} /></div></details>
      </Section>
    </div>

    <div className={s.studioSide}>
      <Ticket market={market} title="Borrow order" hero={receiveLo == null ? '—' : receiveLo === receiveHi ? amt(receiveLo, market) : `${compact(receiveLo)}–${compact(receiveHi)}`} unit={market}
        heroSub={pricing === 'window' ? 'Depends on the maturity the lender picks' : pricing === 'yield' ? `If filled now · never under ${amtU(floor, market)}` : 'You receive when filled'}
        cells={[
          ['You repay', repayment ? amt(repayment, market) : '—', market],
          ['APR', pricing === 'window' ? `≤ ${pct(effBps)}` : pct(effBps), pricing === 'yield' ? `→ ${pct(tp.y1)} by expiry` : aprShifted ? `from ${pct(rBps)} · rounded` : pricing === 'window' && winBest && winBest.yield < cap - 5 ? `curve cap ${pct(cap)} · rounded` : 'simple, per year', 'ask'],
          ['Matures', pricing === 'window' ? `${days(winLo)}–${days(winHi)}` : timing === 'date' ? when(maturity) : days(D), pricing === 'window' ? 'variable maturity' : timing === 'date' ? days(D) : 'after the fill'],
          ['Cover', cov ? `${Math.round(cov)}%` : rule === 'maturity' ? 'n/a' : '—', rule === 'oracle' ? `liquidates < ${ratio}%` : 'maturity rule', cov && cov < ratio ? 'bad' : null],
        ]}
        action={<Button variant="primary" size="lg" disabled={blocked} onClick={() => setConfirm(true)} style={{ width: '100%' }}>Post order</Button>}>
        {hitsCount > 0 && probeColl ? <Callout tone="bid" icon="bolt">{hitsCount} offer{hitsCount > 1 ? 's' : ''} accept{hitsCount > 1 ? '' : 's'} this APR. Lock about {amtU(serverCollNeeded, collAsset)} of collateral and it fills on the next batch.</Callout>
          : hitsCount > 0 ? <Callout tone="bid" icon="bolt">Fills now: {hitsCount} offer{hitsCount > 1 ? 's' : ''} accept{hitsCount > 1 ? '' : 's'} these terms.</Callout>
          : orderBody && (() => {
            const b = bidAtTenor(D);
            const feeErg = fromErg(st.defaults?.batcherFeeNanoErg ?? '5000000') ?? 0.005;
            const netApr = market === 'ERG' && principal > 0 && repayment > 0 && D > 0 ? yieldForPrice(repayment, principal + feeErg, D) : null;
            if (rule === 'oracle' && b != null && effBps != null && effBps >= b) {
              if (netApr != null && netApr < b) {
                return <Callout tone="warn" icon="alert">Rests on the book. On the ERG market the lender's ~{num(feeErg, 3, 0)} ERG batcher fee lowers their net APR to ~{pct(netApr)}, below the {pct(b)} best bid.</Callout>;
              }
              return <Callout icon="clock">Rests on the book. Gross APR clears {pct(b)}, but no open offer can fill this size and collateral right now.</Callout>;
            }
            return <Callout icon="clock">Rests on the book. Best bid that could fund it at {days(D)}: {b == null ? 'none' : pct(b)}.</Callout>;
          })()}
        <Checks items={checks} />
        <div className={s.dim} style={{ fontSize: 12 }}>Locks {coll ? amtU(coll, collAsset) : 'collateral'} + {num(defaultExpFee, 3, 0)} ERG expiry fee. Cancel any time.</div>
      </Ticket>
    </div>
    {wrapTok && <Wrap token={wrapTok} st={st} onClose={() => setWrapTok(null)} />}
    {confirm && orderBody && <WriteConfirm
      title="Post borrow order"
      eyebrow={`${market} · ${pricing}`}
      market={market}
      isPost
      buttonLabel="Post order"
      buttonVariant="ask"
      checkFn={() => api.checkCreateOrder(orderBody)}
      sendFn={limits => api.createOrder(limits ? { ...orderBody, limits } : orderBody)}
      hero={<Hero label="You receive" value={receiveLo === receiveHi ? amt(receiveLo, market) : `${compact(receiveLo)}–${compact(receiveHi)}`} unit={market} sub={hitsCount > 0 ? 'Matches an open offer now' : 'Rests on the book until filled'} />}
      rows={[
        ['Repay', amtU(repayment, market)],
        ['APR', pricing === 'window' ? `≤ ${pct(effBps)}` : pricing === 'yield' ? `${pct(effBps)} → ${pct(tp.y1)}` : pct(effBps)],
        ['Matures', pricing === 'window' ? `${days(winLo)}–${days(winHi)}` : timing === 'date' ? whenFull(maturity) : `${days(D)} from fill`],
        ['Collateral', coll ? amtU(coll, collAsset) : 'Tokens only'],
        ['Rule', rule === 'oracle' ? `Oracle · liquidates < ${ratio}%` : 'Maturity only'],
        guardRatio && ['Fill guard', `${guardRatio}%`],
      ]}
      onClose={() => setConfirm(false)}
      onSuccess={() => go(`${ROOT}/portfolio`)}
    />}
  </div>;
}

export function FixedChart({
  principal,
  repayment,
  h,
  expiryH,
  dAt,
  bidAt,
  asset = null,
  feeErg = 0,
  view: viewProp,
  onViewChange,
  modeToggle = null,
  costBasis = null,
  role = 'borrow',
  payLabel = 'You pay',
  note = 'A fixed order keeps its price, so a later fill to a fixed date pays a higher APR.',
}) {
  const [innerView, setInnerView] = useState('yield');
  const rawView = viewProp ?? innerView;
  const view = rawView === 'price' ? 'pct' : (rawView === 'abs' && !asset ? 'pct' : rawView);
  const setView = next => { if (onViewChange) onViewChange(next); else setInnerView(next); };
  const span = Math.max(1, expiryH - h);
  const layers = useMemo(() => {
    const xs = Array.from({ length: 61 }, (_, i) => h + (span * i) / 60);
    const mine = xs.map(at => {
      const d = dAt(at);
      return { x: (at - h) / DAY, y: d > 0 ? priceToMetric(principal, repayment, d, view) : null };
    });
    const rawBid = xs.map(at => {
      const d = dAt(at);
      const b = bidAt(at);
      return { x: (at - h) / DAY, y: b == null || !(d > 0) ? null : toMetric(b, d, view, repayment) };
    });
    const effBid = feeErg > 0
      ? xs.map(at => {
          const d = dAt(at);
          const b = bidAt(at);
          const eb = b != null && d > 0 ? feeAdjustedBidBps(repayment, b, d, feeErg) : null;
          return { x: (at - h) / DAY, y: eb == null ? null : toMetric(eb, d, view, repayment) };
        })
      : rawBid;
    const out = [
      view === 'yield'
        ? { type: 'cross', key: 'x', upper: mine, lower: effBid, color: 'var(--zc-bid)', opacity: 0.16 }
        : { type: 'cross', key: 'x', upper: effBid, lower: mine, color: 'var(--zc-bid)', opacity: 0.16 },
      ...(feeErg > 0 ? [{ type: 'line', key: 'bRaw', points: rawBid, color: 'var(--zc-bid)', width: 1.2, dash: '2 4', opacity: 0.45 }] : []),
      { type: 'line', key: 'b', points: effBid, color: 'var(--zc-bid)', width: feeErg > 0 ? 1.8 : 1.6, dash: '5 4', opacity: feeErg > 0 ? 0.92 : 1 },
      { type: 'line', key: 'm', points: mine, color: 'var(--zc-ask)', width: 2.5 },
    ];
    if (view !== 'yield' && costBasis != null && repayment > 0) {
      out.push({ type: 'hline', key: 'basis', y: view === 'pct' ? (costBasis / repayment) * 100 : costBasis, color: 'var(--zc-warn)', dash: '3 4', opacity: 0.65, label: 'your cost' });
    }
    return out;
  }, [principal, repayment, h, expiryH, span, view, feeErg, costBasis, dAt(h), dAt(expiryH), bidAt(h), bidAt(expiryH)]);
  const yd = niceDomain(
    layers.flatMap(L => (L.points || []).map(p => p.y)).concat(view !== 'yield' && costBasis != null && repayment > 0 ? [view === 'pct' ? (costBasis / repayment) * 100 : costBasis] : []),
    view === 'yield' ? 0.2 : 0.14,
    view === 'yield',
  );
  const ySpan = yd[1] - yd[0];
  const margin = metricMargin(yd, view, asset);
  const feeSuffix = feeErg > 0 ? ` Dashed mint includes the ~${num(feeErg, 3, 0)} ERG offer batcher fee.` : '';
  const hintNote = view === 'yield'
    ? `${note}${feeSuffix}`
    : view === 'abs' && asset
      ? `Your upfront cash stays fixed at ${amtU(principal, asset)} for ${amtU(repayment, asset)} repaid. As maturity approaches, the mint Best Bid price rises toward face. Your order fills where Best Bid sits at or above yours.${feeSuffix}`
      : `Your price stays fixed at ${num((principal / repayment) * 100, 2)}% of face. Your order fills wherever the mint Best Bid price sits at or above yours.${feeSuffix}`;

  return (
    <div className={s.editor}>
      {(modeToggle || asset) && (
        <div className={s.editorBar}>
          {modeToggle}
          <Seg size="sm" label="View" value={view} onChange={setView} options={metricOptions(asset, repayment, false)} />
        </div>
      )}
      {view === 'abs' && asset && (
        <div className={s.axisNote}>
          <Icon name="info" size={13} />
          <span><strong>{asset} upfront price</strong> for {amtU(repayment, asset)} repaid at maturity. {metricDirectionNote('abs', role, asset)}</span>
        </div>
      )}
      <Chart
        height={230}
        label={view === 'yield' ? 'APR if filled later' : 'Price if filled later'}
        margin={margin}
        x={{ domain: [0, span / DAY], format: axisFromNow }}
        y={{ domain: yd, format: v => formatMetricTick(v, view, ySpan, asset) }}
        layers={layers}
        hover={xv => {
          const at = h + xv * DAY;
          const d = dAt(at);
          const b = bidAt(at);
          const eb = feeErg > 0 && b != null && d > 0 ? feeAdjustedBidBps(repayment, b, d, feeErg) : null;
          const bidPrice = b != null && d > 0 ? priceForYield(repayment, b, d) : null;
          const effBidPrice = eb != null && d > 0 ? priceForYield(repayment, eb, d) : null;
          return {
            body: (
              <>
                <header>Filled in {days(Math.max(1, at - h))} <span className={s.dim}>· {when(Math.round(at))}</span></header>
                <div><span>{payLabel}</span><b className={s.ask}>{pct(yieldForPrice(repayment, principal, d))}</b></div>
                <div><span>% of face</span><b>{num((principal / repayment) * 100, 2)}%</b></div>
                <div><span>{role === 'sell' ? 'Sale price' : 'You receive'}</span><b>{asset ? amtU(principal, asset) : num(principal, 2)}</b></div>
                {b != null && <div><span>{eb != null ? 'Best bid (raw)' : 'Best bid'}</span><b className={s.bid}>{pct(b)}{asset && bidPrice != null ? ` · ${amtU(bidPrice, asset)}` : ''}</b></div>}
                {eb != null && <div><span>Bid after fee</span><b className={s.bid}>{pct(eb)}{asset && effBidPrice != null ? ` · ${amtU(effBidPrice, asset)}` : ''}</b></div>}
              </>
            ),
          };
        }}
      />
      <div className={s.hintLine}><span>{hintNote}</span></div>
    </div>
  );
}

/* ---------------- Lend ---------------- */
function LendStudio({ st, params }) {
  const go = useNav();
  const market = st.market;
  const num0 = k => { const v = parseFloat(params.get(k)); return Number.isFinite(v) && v > 0 ? v : null; };
  const preApr = num0('apr'), preMax = num0('max');
  const [floorPct, setFloorPct] = useState(DEFAULT_COVER);
  const mk = useMarketCurves(st, market, floorPct);
  const [win, setWin] = useState({ min: MIN_MATURITY / DAY, max: preMax ? Math.max(2, Math.round(preMax)) : 365 });
  const lo = win.min * DAY, hi = win.max * DAY;
  const [points, setPoints] = useState(() => (preApr ? shapeCurve('flat', Math.round(preApr * 100), 6, lo, hi) : fitTo(mk.bidLine, 8, lo, hi, 0) || shapeCurve('normal', 800, 8, lo, hi)));
  const [minYield, setMinYield] = useState(() => preApr ?? Math.max(0, Math.round((Math.min(...(fitTo(mk.bidLine, 8, lo, hi, 0) || [{ y: 800 }]).map(p => p.y)) - 50) / 25) * 25) / 100);
  const [capital, setCapital] = useState(num0('amount'));
  const [metric, setMetric] = useState('yield');
  const [graphMode, setGraphMode] = useState('edit');
  const [delivery, setDelivery] = useState('unit');
  const [delivOpen, setDelivOpen] = useState(100);
  const [delivFloor, setDelivFloor] = useState(90);
  const [delivLen, setDelivLen] = useState(st.defaults?.auctionLength ?? 720);
  const [delivExp, setDelivExp] = useState(st.defaults?.auctionExpiry ?? 2160);
  const [buyShares, setBuyShares] = useState(true);
  const [shareFloor, setShareFloor] = useState(90);
  const [shareExpiry, setShareExpiry] = useState(2160);
  const [expiryDays, setExpiryDays] = useState(7);
  const [fee, setFee] = useState(fromErg(st.defaults?.batcherFeeNanoErg ?? '5000000') ?? 0.005);
  const [ergFunding, setErgFunding] = useState(fromErg(st.defaults?.tokenOfferErgFundingNanoErg ?? '500000000') ?? 0.5);
  const [rewardBudget, setRewardBudget] = useState(fromErg(st.defaults?.tokenOfferRewardBudgetNanoErg ?? '200000000') ?? 0.2);
  const [minFillBps, setMinFillBps] = useState(st.defaults?.tokenOfferMinFillBps ?? 100);
  const [confirm, setConfirm] = useState(false);

  // Hydrate initial lend curve & minYield once live curves arrive (before user edits).
  const curveTouched = useRef(preApr != null);
  const minTouched = useRef(preApr != null);
  const seededOfferCurve = useRef(false);
  useEffect(() => {
    if (!mk.bidLine.length || seededOfferCurve.current) return;
    seededOfferCurve.current = true;
    const fitted = fitTo(mk.bidLine, 8, lo, hi, 0);
    if (!fitted) return;
    if (!curveTouched.current) setPoints(fitted);
    if (!minTouched.current) {
      const m = Math.max(0, Math.round((Math.min(...fitted.map(p => p.y)) - 50) / 25) * 25) / 100;
      setMinYield(m);
    }
  }, [mk.bidLine]);

  const setPointsUser = v => { curveTouched.current = true; setPoints(v); };
  const setMinYieldUser = v => { minTouched.current = true; setMinYield(v); };

  const setWindow = next => {
    const nlo = next.min * DAY, nhi = next.max * DAY;
    curveTouched.current = true;
    setPoints(points.map(p => ({ ...p, d: Math.round(nlo + ((p.d - lo) / (hi - lo || 1)) * (nhi - nlo)) })).filter((p, i, a) => !i || p.d > a[i - 1].d));
    setWin(next);
  };
  const expiryH = st.height + Math.max(2, Math.round(expiryDays * DAY));
  const deliveryBad = delivery !== 'unit' && (!(delivOpen > 0 && delivFloor > 0) || delivFloor > delivOpen);

  const offerBody = useMemo(() => {
    if (!capital || !st.height || deliveryBad) return null;
    return buildOfferBody({
      market,
      capital,
      minYield: Math.round((minYield || 0) * 100),
      points,
      minBlocks: lo,
      maxBlocks: hi,
      floor: floorPct,
      oracleAge: st.defaults?.offerOracleAge ?? 30,
      expiry: expiryH,
      reserve: fromErg(st.defaults?.reserveNanoErg ?? '50000000') ?? 0.05,
      fee,
      tokenBudget: market === 'SigUSD' ? { refundFee: fee, ergFunding, minFillBps, rewardBudget } : undefined,
      shares: buyShares ? { floor: shareFloor * 100, expiry: shareExpiry } : null,
      delivery,
      deliveryAuction: delivery !== 'unit' ? { opening: delivOpen, floor: delivFloor, length: delivLen, expiry: delivExp } : undefined,
    });
  }, [capital, st.height, deliveryBad, market, minYield, points, lo, hi, floorPct, expiryH, fee, ergFunding, minFillBps, rewardBudget, buyShares, shareFloor, shareExpiry, delivery, delivOpen, delivFloor, delivLen, delivExp, st.defaults]);

  // Simulate offer via `POST /sigmafi/zc/simulate` (even without capital, use a probe capital to show reachable asks!)
  const simDraft = useMemo(() => {
    if (!st.height || deliveryBad) return null;
    const body = offerBody || buildOfferBody({
      market,
      capital: market === 'ERG' ? 1000 : 100000,
      minYield: Math.round((minYield || 0) * 100),
      points,
      minBlocks: lo,
      maxBlocks: hi,
      floor: floorPct,
      oracleAge: st.defaults?.offerOracleAge ?? 30,
      expiry: expiryH,
      fee: Math.max(0.002, fee || 0.005),
      tokenBudget: market === 'SigUSD' ? { refundFee: Math.max(0.002, fee || 0.005), ergFunding, minFillBps, rewardBudget } : undefined,
      shares: buyShares ? { floor: shareFloor * 100, expiry: shareExpiry } : null,
      delivery,
      deliveryAuction: delivery !== 'unit' ? { opening: delivOpen, floor: delivFloor, length: delivLen, expiry: delivExp } : undefined,
    });
    return body ? { type: 'offer', ...body } : null;
  }, [st.height, deliveryBad, offerBody, market, minYield, points, lo, hi, floorPct, expiryH, fee, ergFunding, minFillBps, rewardBudget, buyShares, shareFloor, shareExpiry, delivery, delivOpen, delivFloor, delivLen, delivExp, st.defaults]);

  const { sim } = useSimulate(st, simDraft);
  const taken = sim?.matches || [];
  const takenIds = useMemo(() => new Set(taken.map(m => m.counterpartyId)), [taken]);
  const spent = sim?.filled != null ? (fromMarket(sim.filled, market) ?? 0) : 0;
  const avg = spent > 0 && taken.length ? taken.reduce((n, m) => n + (fromMarket(m.cost, market) || 0) * (m.yieldBps || 0), 0) / spent : null;
  const simAskLine = useMemo(() => (sim?.askLine || []).map(p => ({ d: p.blocks, y: p.bps, id: p.askId })), [sim?.askLine]);
  const simDots = useMemo(() => (sim?.askDots || []).map(p => ({ id: p.askId, d: p.blocks, yield: p.bps, hit: takenIds.has(p.askId) })), [sim?.askDots, takenIds]);

  const market2 = useMemo(() => ({
    bidLine: mk.bidLine,
    askLine: mk.rb ? mk.askLine : [],
    askFit: mk.rb ? mk.askFit : simAskLine,
    dots: mk.dots.length
      ? mk.dots.map(q => ({ ...q, hit: takenIds.has(q.id) }))
      : simDots,
  }), [mk, simAskLine, simDots, takenIds]);

  const minBps = Math.round((minYield || 0) * 100), ys = points.map(p => Math.max(minBps, p.y));
  const lendFace = capital > 0 ? capital : 100;
  const lendFaceNote = capital > 0
    ? `for a ${amtU(capital, market)} face bond (scaled to your budget).`
    : `per ${amtU(100, market)} face bond (enter capital on the right to scale to your budget).`;
  const lendModeToggle = (
    <Seg
      size="sm"
      label="Chart view"
      value={graphMode}
      onChange={setGraphMode}
      options={[
        ['edit', 'Edit curve', 'Drag points inside your offer’s maturity window'],
        ['market', 'Full yield curve', 'Compare your offer against every competing bid and eligible ask across the full market (same view as Advanced)'],
      ]}
    />
  );
  const lendOverlay = useMemo(
    () => ({ type: 'curve', side: 'offer', points, lo, hi, floor: minBps, hitIds: takenIds, capital }),
    [points, lo, hi, minBps, takenIds, capital],
  );
  const shortCap = st.portfolioLoaded && capital > (st.wallet[market] || 0);
  const checks = [
    !capital && ['note', 'Enter the capital to lend.'],
    shortCap && ['no', `Your wallet holds ${amtU(st.wallet[market], market)}.`],
    fee < 0.002 && ['no', 'The batcher fee must be at least 0.002 ERG or the offer never fills.'],
    deliveryBad && ['no', 'Share delivery requires an opening and floor (floor ≤ opening).'],
    delivery !== 'unit' && !deliveryBad && ['note', `Bonds bought are split into 100 ${delivery} shares for you.`],
  ];

  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Yield curve" sub="The least APR you accept at each time to maturity. It rolls with time: a bond with 30 days left always meets your 30-day point.">
        <div className={s.fields}>
          <Field label="Shortest maturity" tip="Buys bonds with at least this much time left to maturity." hint={durAlt(lo)}><DurIn value={win.min} onChange={v => v && setWindow({ ...win, min: Math.min(v, win.max - 1) })} aria-label="Shortest maturity" /></Field>
          <Field label="Longest maturity" tip="Buys bonds with at most this much time left to maturity." hint={durAlt(hi)}><DurIn value={win.max} onChange={v => v && setWindow({ ...win, max: Math.max(v, win.min + 1) })} aria-label="Longest maturity" /></Field>
          <Field label="Minimum APR" tip="A hard floor under the whole curve. Indexers rank offers by it." hint="Under every point"><NumIn value={minYield} onChange={setMinYieldUser} suffix="% APR" /></Field>
        </div>
        <div className={s.curveDeck}>
          <div className={s.curveDeckHead}>
            <span className={s.curveDeckLabel}><Icon name="shield" size={13} />Collateral &amp; eligibility</span>
            <Check checked={buyShares} onChange={setBuyShares} title="Include Selective and Dutch bond share asks on the curve">Also buy share lots</Check>
          </div>
          <div className={s.curveDeckLend}>
            <Field label="Cover floor" tip="Buys only oracle-rule bonds whose liquidation ratio and cover are at least this. The lowest allowed is 125%." hint="Oracle-rule bonds only">
              <Seg size="sm" label="Cover floor" value={floorPct} onChange={setFloorPct} options={[125, 150, 175, 200, 250].map(v => [v, `${v}%`])} />
            </Field>
            {buyShares && (
              <>
                <Field label="Share auction floor" hint="Only Selective or Dutch shares"><NumIn value={shareFloor} onChange={setShareFloor} prefix="floor ≥" suffix="%" placeholder="90" /></Field>
                <Field label="Longest share auction" hint={durAlt(shareExpiry)}><DurIn of="blocks" value={shareExpiry} onChange={v => setShareExpiry(Math.max(1, v || 2160))} aria-label="Longest auction it accepts" /></Field>
              </>
            )}
          </div>
        </div>
        {graphMode === 'market' ? (
          <FullYieldCurveView
            st={st}
            market={market}
            metric={metric}
            onMetricChange={setMetric}
            modeToggle={lendModeToggle}
            orderCover={floorPct}
            bidCover={floorPct}
            rule="oracle"
            refFace={lendFace}
            faceIsSample={!(capital > 0)}
            faceNote={lendFaceNote}
            overlay={lendOverlay}
            allowAllCoversToggle={false}
            editHint="Switch to Edit curve to drag points."
          />
        ) : (
          <CurveEditor
            h={st.height}
            points={points}
            onChange={setPointsUser}
            lo={lo}
            hi={hi}
            side="offer"
            market={market2}
            floor={minBps}
            face={lendFace}
            faceIsSample={!(capital > 0)}
            faceNote={lendFaceNote}
            capital={capital}
            asset={market}
            view={metric}
            onViewChange={setMetric}
            modeToggle={lendModeToggle}
            onFit={fitted => {
              const lowest = Math.min(...fitted.map(p => p.y));
              if (Number.isFinite(lowest) && lowest < minBps) {
                setMinYieldUser(Math.max(0, Math.floor(lowest) / 100));
              }
            }}
            startedFrom="the best bid"
          />
        )}
      </Section>
      <Section title="Delivery & expiry" aside={<Seg label="Delivery" value={delivery} onChange={setDelivery} options={[['unit', 'Bond units'], ['selective', 'Selective shares'], ['dutch', 'Dutch shares']]} />}>
        <div className={s.fields2}>
          <Field label="Offer expires" hint={whenFull(expiryH)}><DurIn value={expiryDays} onChange={v => setExpiryDays(Math.max(0.1, v || 7))} aria-label="Offer expires in" /></Field>
          <Field label={market === 'ERG' ? 'Batcher fee' : 'Refund fee'} hint={market === 'ERG' ? 'Per fill, from the offer' : 'After expiry'}><NumIn value={fee} onChange={v => setFee(v ?? 0.005)} suffix="ERG" /></Field>
        </div>
        {delivery !== 'unit' && <div className={s.fields} style={{ marginTop: 12 }}>
          <Field label="Auction opening" hint="Of repayment"><NumIn value={delivOpen} onChange={setDelivOpen} suffix="%" placeholder="100" /></Field>
          <Field label="Auction floor" hint="At or under opening"><NumIn value={delivFloor} onChange={setDelivFloor} suffix="%" placeholder="90" /></Field>
          <Field label="Falls over" hint={durAlt(delivLen)}><DurIn of="blocks" value={delivLen} onChange={v => setDelivLen(Math.max(1, v || 720))} aria-label="Falls over" /></Field>
          <Field label="Held until" hint={durAlt(delivExp)}><DurIn of="blocks" value={delivExp} onChange={v => setDelivExp(Math.max(delivLen, v || 2160))} aria-label="Held until" /></Field>
        </div>}
        {delivery === 'dutch' && market === 'SigUSD' && <Callout icon="alert">On a SigUSD bond a Dutch vault always auctions the 0.001 ERG its box holds after a liquidation.</Callout>}
        {market === 'SigUSD' && <details style={{ marginTop: 10 }}><summary className={s.muted} style={{ cursor: 'pointer' }}>ERG budget · {num(ergFunding, 3, 0)} ERG funded ({num(rewardBudget, 3, 0)} ERG rewards)</summary><div className={s.fields} style={{ marginTop: 10 }}>
          <Field label="ERG funding" hint="Covers reserves + rewards + refund"><NumIn value={ergFunding} onChange={v => setErgFunding(v ?? 0.5)} suffix="ERG" /></Field>
          <Field label="Reward budget" hint="Paid proportionally to batchers"><NumIn value={rewardBudget} onChange={v => setRewardBudget(v ?? 0.2)} suffix="ERG" /></Field>
          <Field label="Smallest fill" hint="1% – 100% of original capital"><NumIn value={minFillBps / 100} onChange={v => setMinFillBps(Math.min(10000, Math.max(100, Math.round((v ?? 1) * 100))))} suffix="%" /></Field>
        </div></details>}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market={market} title="Lend offer" hero={<NumIn size="lg" value={capital} onChange={setCapital} placeholder="0" suffix={market} />} heroSub={st.hasKey ? `Wallet ${amtU(st.wallet[market], market)}` : 'Set API key for wallet'}
        cells={[
          ['Curve', `${pct(Math.min(...ys))}–${pct(Math.max(...ys))}`, `${points.length} points`, 'bid'],
          ['Floor', pct(Math.round((minYield || 0) * 100)), 'minimum APR'],
          ['Maturities', `${days(lo)}–${days(hi)}`, 'time left'],
          ['Cover', `≥ ${floorPct}%`, 'oracle rule'],
        ]}
        action={<Button variant="bid" size="lg" disabled={!offerBody || shortCap || fee < 0.002} onClick={() => setConfirm(true)} style={{ width: '100%' }}>Post offer</Button>}>
        {taken.length ? <Callout tone="bid" icon="bolt">{capital ? <>Fills now: {taken.length} matching ask{taken.length > 1 ? 's' : ''}, {amtU(spent, market)} at {pct(avg)}.</> : <>{taken.length} asks clear your curve now. Add capital to take them.</>}</Callout>
          : <Callout icon="clock">Nothing clears your curve yet. It rests and buys when it does.</Callout>}
        <Checks items={checks} />
      </Ticket>
    </div>
    {confirm && offerBody && <WriteConfirm
      title="Post lend offer"
      eyebrow={market}
      market={market}
      isPost
      buttonLabel="Post offer"
      buttonVariant="bid"
      checkFn={() => api.checkCreateOffer(offerBody)}
      sendFn={limits => api.createOffer(limits ? { ...offerBody, limits } : offerBody)}
      hero={<Hero label="Capital locked" value={amt(capital, market)} unit={market} tone="bid" sub={taken.length ? `${taken.length} ask${taken.length > 1 ? 's' : ''} clear your curve now` : 'Rests on the book until asks clear it'} />}
      rows={[
        ['Curve', `${pct(Math.min(...ys))} – ${pct(Math.max(...ys))} (${points.length} pts)`],
        ['Minimum APR', pct(minBps)],
        ['Maturities', `${days(lo)} – ${days(hi)}`],
        ['Cover floor', `≥ ${floorPct}%`],
        ['Delivery', delivery === 'unit' ? 'Bond units' : `100 ${delivery} shares`],
        ['Reserve per bond', `${num(fromErg(st.defaults?.reserveNanoErg ?? '50000000'), 3, 0)} ERG`],
      ]}
      onClose={() => setConfirm(false)}
      onSuccess={() => go(`${ROOT}/portfolio`)}
    />}
  </div>;
}
