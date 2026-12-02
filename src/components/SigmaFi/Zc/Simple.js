/* The Simple market: one amount, a maturity and a cover level. Lend takes the best asks now (or
 * leaves an offer), Borrow posts an order at the best bid, Sell lists a bond you hold. */
import React, { useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import * as api from './api';
import { useAsks, useCurves, useFills, useOffers, useOrderbook, useSimulate } from './store';
import { bandFor, bestAskNear, bestWindowAskAt, fixedAskDots, isOracleRefreshingOnly, nearestAskDot, windowAskLine } from './market';
import {
  buildOfferBody,
  buildOrderBody,
  buildWalletLendDraft,
  fromErg,
  fromMarket,
} from './adapter';
import { DAY, YEAR, shareFrac, DEFAULT_COVER, MIN_MATURITY, repaymentFor, collateralFor, liquidationPrice, snapMaturity, lineAt, roundUp, roundDown, priceForYield, yieldForPrice, coverage, offerYieldAt, shareCount } from './math';
import Chart, { niceDomain } from './Chart';
import { BondMark, Button, Coin, Icon, NumIn, Tip, Label, Dur, When } from './ui';
import { pct, amt, amtU, days, dateAt, num, compact, axisDays, durLong, unit, short } from './format';
import { BatchLendModal, Callout, Hero, WriteConfirm } from './modals';
import { KIND, OfferMark, RATE_HELP } from './bits';
import Toolbar from './Toolbar';
import { ROOT, useNav } from './Shell';
import s from './zc.module.css';

/* The maturity dropdown and the APR-by-maturity table share these, so any row can be picked. */
const TERMS = [7, 30, 60, 90, 180, 365];
const COVERS = [125, 150, 175, 200];
const HEAD = {
  lend: [<>Put capital<br />to work.</>, 'Enter what you want to lend. See the APR the book pays now, then lend in one step or leave an offer that waits for your rate.'],
  borrow: [<>See what<br />you repay.</>, 'Enter what you need. The best bid sets your APR; pick a maturity and a cover level and see the repayment before you lock collateral.'],
  sell: [<>Sell your<br />ZC bonds.</>, 'Choose a bond or shares you hold. See what today’s best bid pays for it, then set your own price in the studio.'],
};

const EMPTY_CURVES = {
  domain: [0, 262800],
  bidLine: [],
  askLine: [],
  dots: [],
  quotes: [],
  windows: [],
  totals: { asks: { matchable: 0, count: 0, cost: 0 }, offers: { matchable: 0, count: 0, capital: 0 } },
  searched: { bids: 0, bidTotal: 0, asks: 0, askTotal: 0 },
};

export default function Simple({ st, modeSwitch, onAdvanced }) {
  const go = useNav();
  const market = st.market, h = st.height, oraclePrice = st.oracle.price;
  const [side, setSide] = useState('lend');
  // The typed text is kept as is, so a trailing "." survives while typing "12.5".
  const [amountText, setAmountText] = useState('');
  const amount = amountText === '' ? null : +amountText;
  const [tenor, setTenor] = useState(90);
  const [cover, setCover] = useState(DEFAULT_COVER);
  const [aprIn, setAprIn] = useState(null);
  const [pid, setPid] = useState(null);
  const [modal, setModal] = useState(null);

  const T = tenor * DAY;
  const refreshing = !!st.oracle.refreshPending;
  const filters = useMemo(() => ({ coverage: cover, kind: 'all', matchable: !refreshing, grid: false }), [cover, refreshing]);
  const { curves } = useCurves(st, market, filters);
  const rb = curves || EMPTY_CURVES;
  const lastTotals = useRef({ key: '', totals: null });
  const totalsKey = `${market}|${cover}`;
  if (curves && !refreshing) {
    lastTotals.current = { key: totalsKey, totals: curves.totals };
  } else if (lastTotals.current.key !== totalsKey) {
    lastTotals.current = { key: totalsKey, totals: null };
  }
  const { fills } = useFills(st, market, { windowBlocks: 5040, kind: 'all' });

  // Sell: live bonds and shares you hold in this market.
  const held = useMemo(
    () => (st.positions || []).filter(p => p.side === 'lend' && p.status === 'live' && p.bond.market === market && p.bond.maturity - h > 1),
    [st.positions, market, h],
  );
  const pos = held.find(p => p.id === pid) || held[0];
  const pFrac = pos ? shareFrac(pos) : 1;
  const pFace = pos ? pos.bond.repayment * pFrac : null, pD = pos ? pos.bond.maturity - h : null;
  const pBid = pos && pD != null ? lineAt(rb.bidLine, pD) : null;
  const pGet = pos && pBid != null ? priceForYield(pFace, pBid, pD) : null;

  const maturity = h > 0 ? snapMaturity(h + T, h) : T;
  const D = h > 0 ? maturity - h : T;
  const want = side === 'sell' ? (pos ? pD : null) : D;

  // Orderbook + top lists for "Asks to explore" / "Lenders posting terms"
  const obRange = useMemo(
    () => (side === 'lend' ? { to: T } : { around: Math.max(DAY, want || D) }),
    [side, T, want, D],
  );
  const { book } = useOrderbook(st, market, filters, obRange);
  const { items: askList } = useAsks(st, market, filters, { from: MIN_MATURITY, to: T, sort: 'apr', limit: 20, enabled: side === 'lend' });
  const { items: offerList } = useOffers(st, market, filters, { from: want ?? MIN_MATURITY, to: want ?? T, sort: 'apr', limit: 20, enabled: side !== 'lend' });

  // Lend now simulation via POST /sigmafi/zc/simulate
  const lendDraft = useMemo(
    () => (side === 'lend' && amount > 0 ? buildWalletLendDraft({ market, amount, to: T, coverage: cover }) : null),
    [side, market, amount, T, cover],
  );
  const { sim: lendSim } = useSimulate(st, lendDraft);

  const askById = useMemo(() => new Map(askList.map(a => [a.id, a])), [askList]);
  const obAskById = useMemo(() => new Map((book?.asks || []).map(a => [a.id, a])), [book]);

  const plan = useMemo(() => {
    const matches = lendSim?.matches || [];
    const take = matches.map(m => {
      const a = askById.get(m.counterpartyId);
      const ob = obAskById.get(m.counterpartyId);
      const kind = a?.kind || ob?.kind || 'order';
      const cost = fromMarket(m.cost, market) ?? 0;
      const face = fromMarket(m.face, market) ?? 0;
      const d = Math.max(1, (m.maturity ?? h + DAY) - h);
      return {
        id: m.counterpartyId,
        kind,
        label: KIND[kind] || 'Listing',
        units: a?.units ?? Number(m.units || 1),
        cost,
        face,
        yield: m.yieldBps,
        d,
        a,
      };
    });
    const spent = lendSim?.filled != null ? (fromMarket(lendSim.filled, market) ?? 0) : take.reduce((n, x) => n + x.cost, 0);
    const avg = spent > 0 ? take.reduce((n, x) => n + x.cost * (x.yield ?? 0), 0) / spent : null;
    const best = book?.bestAsk ?? (askList[0]?.q?.yield ?? null);
    return { take, spent, avg, best };
  }, [lendSim, askById, obAskById, market, h, book, askList]);

  const weighted = fills.length
    ? (() => {
        const vol = fills.reduce((n, x) => n + x.cost, 0);
        return vol > 0 ? fills.reduce((n, x) => n + x.cost * (x.yield ?? 0), 0) / vol : null;
      })()
    : null;
  const liveOffers = (!refreshing || rb.totals.offers.matchable > 0 || rb.totals.offers.count === 0)
    ? rb.totals.offers
    : (lastTotals.current.totals?.offers || (() => {
        const list = offerList.filter(o => o.ok || isOracleRefreshingOnly(o));
        return { matchable: list.length, count: rb.totals.offers.count, capital: list.reduce((n, o) => n + o.capital, 0) };
      })());
  const liveAsks = (!refreshing || rb.totals.asks.matchable > 0 || rb.totals.asks.count === 0)
    ? rb.totals.asks
    : (lastTotals.current.totals?.asks || (() => {
        const list = askList.filter(a => a.ok || isOracleRefreshingOnly(a));
        return { matchable: list.length, count: rb.totals.asks.count, cost: list.reduce((n, a) => n + (a.q?.cost || 0), 0) };
      })());
  const liveTotals = { offers: liveOffers, asks: liveAsks };
  const offerCap = liveTotals.offers.capital;
  const askCap = liveTotals.asks.cost;

  // Borrow calculations (draft preview; server /check gives exact quote on review)
  const bid = lineAt(rb.bidLine, D);
  const auto = bid == null ? null : Math.ceil(bid) + 1;
  const rate = aprIn != null ? Math.round(aprIn * 100) : auto;
  const repayment = amount && rate != null ? repaymentFor(amount, rate, D, market) : null;
  const effRate = repayment && amount ? yieldForPrice(repayment, amount, D) : rate;
  const aprShifted = rate != null && effRate != null && Math.abs(effRate - rate) >= 5;
  const collAsset = market === 'ERG' ? 'SigUSD' : 'ERG';
  const coll = repayment && oraclePrice > 0 ? roundUp(collateralFor(repayment, market, cover + 10, oraclePrice), collAsset) : null;
  const collateral = market === 'ERG' ? { erg: 0.001, usd: coll || 0, tokens: [] } : { erg: coll || 0, usd: 0, tokens: [] };
  const lp = repayment && coll ? liquidationPrice(collateral, repayment, market, cover) : null;
  const defaultExpBlocks = st.defaults?.orderExpiryBlocks ?? 5040;
  const defaultExpFee = fromErg(st.defaults?.orderExpiryFeeNanoErg ?? '5000000') ?? 0.005;
  const orderBody = useMemo(() => {
    if (!repayment || !coll || !h) return null;
    return buildOrderBody({
      market,
      pricing: 'fixed',
      principal: amount,
      repayment,
      mode: 'fixed',
      maturity,
      exact: false,
      collateral,
      rule: 'oracle',
      ratio: cover,
      oracleAge: st.defaults?.orderOracleAge ?? 60,
      guard: cover,
      expiry: h + Math.min(defaultExpBlocks, Math.floor(D / 2)),
      expiryFee: defaultExpFee,
    });
  }, [repayment, coll, h, market, amount, maturity, collateral, cover, st.defaults, defaultExpBlocks, defaultExpFee, D]);

  const fillsNow = bid != null && effRate != null && effRate >= bid;
  const collFree = Math.max(0, (st.wallet[collAsset] || 0) - (collAsset === 'ERG' ? 0.05 : 0));
  const maxBorrow = oraclePrice > 0
    ? roundDown(collFree / collateralFor(1, market, cover + 10, oraclePrice) / (1 + ((rate || 0) / 10000) * (D / YEAR)), market === 'ERG' ? 'ERG' : 'SigUSD')
    : 0;
  const chipBase = side === 'lend' ? st.wallet[market] : maxBorrow;
  const offerY = Math.round(lineAt(rb.bidLine, T) ?? 800);
  const offerBody = useMemo(() => {
    if (!amount || !h) return null;
    return buildOfferBody({
      market,
      capital: amount,
      minYield: offerY,
      points: [{ d: MIN_MATURITY, y: offerY }, { d: T, y: offerY }],
      minBlocks: MIN_MATURITY,
      maxBlocks: T,
      floor: cover,
      oracleAge: st.defaults?.offerOracleAge ?? 30,
      fee: fromErg(st.defaults?.batcherFeeNanoErg ?? '5000000') ?? 0.005,
      expiry: h + (st.defaults?.offerExpiryBlocks ?? 5040),
      delivery: 'unit',
      shares: null,
    });
  }, [amount, h, market, offerY, T, cover, st.defaults]);

  const [title, caption] = HEAD[side];
  const termLabel = t => (side === 'lend' ? 'Up to ' : '') + (unit() === 'blocks' ? `${num(t * DAY, 0, 0)} blocks` : `~${t} days`);
  const exploreAsks = useMemo(
    () => askList.filter(a => (a.ok || (refreshing && isOracleRefreshingOnly(a))) && !a.owner && a.pricing !== 'window' && a.q && a.q.d >= MIN_MATURITY && a.q.d <= T).slice(0, 4),
    [askList, T, refreshing],
  );
  const exploreBids = useMemo(
    () => offerList.filter(o => (o.ok || (refreshing && isOracleRefreshingOnly(o))) && !o.owner && (want == null || (o.minBlocks <= want && o.maxBlocks >= want)))
      .sort((a, b) => (offerYieldAt(a, want ?? a.minBlocks) ?? 1e9) - (offerYieldAt(b, want ?? b.minBlocks) ?? 1e9))
      .slice(0, 4),
    [offerList, want, refreshing],
  );

  const walletInsufficientLend = st.portfolioLoaded && amount > (st.wallet[market] || 0);
  const walletInsufficientColl = st.portfolioLoaded && coll != null && coll > (st.wallet[collAsset] || 0);

  return <>
    <Toolbar>
      {modeSwitch}
      <span className={s.toolbarNote}>Lend, borrow or sell in a few fields. Advanced shows the full rate book.</span>
      <span className={s.spacer} />
      <span className={s.basis}><Tip text={RATE_HELP} />Simple APR · before fees</span>
    </Toolbar>
    <section className={s.simpleWrap} aria-label="Simple SigmaFi market">
      <div className={s.simpleLayout}>
        <div className={s.simpleMain}>
          <div className={s.simpleIntro}><span className={s.eyebrow}>Fixed-term capital · your terms</span><h1>{title}</h1><p>{caption}</p></div>
          <div className={s.simpleSnap} aria-label={`${market} market snapshot`}>
            <div><span><Label tip="Fills over the last ~7 days, weighted by the amount paid. Each loan has its own maturity, collateral and risk.">Recent filled APR</Label></span><strong>{pct(weighted)}</strong><small>{fills.length} fills · last {unit() === 'blocks' ? '5,040 blocks' : '~7 days'}</small></div>
            <div><span><Label tip="Capital resting in matchable lend offers at your cover level.">Capital in offers</Label></span><strong>{compact(offerCap)}<small>{market}</small></strong><small>{liveTotals.offers.matchable} lend offers</small></div>
            <div><span><Label tip="What every matchable ask costs to fund or buy now.">Asking amount</Label></span><strong>{compact(askCap)}<small>{market}</small></strong><small>{liveTotals.asks.matchable} asks</small></div>
          </div>
          <p className={s.simpleNote}>Historical APR is weighted by amount paid. Individual loans have different collateral and risks.</p>

          <RatesNow rb={rb} askById={askById} h={h} tenor={tenor} onTenor={setTenor} cover={cover} />

          <section className={s.simpleBlock} aria-label={side === 'lend' ? 'Asks to explore' : 'Lenders posting terms'}>
            <div className={s.simpleBlockHead}><div><span className={s.eyebrow}>{market} market</span><h2>{side === 'lend' ? 'Asks to explore' : side === 'borrow' ? 'Lenders posting terms' : 'Buyers for your bonds'}</h2></div></div>
            <p>{side === 'lend' ? `The best APRs maturing within ${durLong(T)} at cover ≥ ${cover}%. Each keeps its own borrower and collateral.` : side === 'borrow' ? `Lend offers that accept a ${durLong(D)} loan at cover ≥ ${cover}%. Your collateral and APR still have to clear each one.` : 'Lend offers buy resale bonds that clear their curve. Each offer has its own maturities and cover floor.'}</p>
            {side === 'lend' && exploreAsks.map(a => <Link key={a.id} className={s.simpleQuote} to={`${ROOT}/bond?id=${a.id}`}>
              <BondMark kind={a.kind} size={30} bond={a.kind === 'order' ? a : a.bond} order={a.kind === 'order' ? a : null} units={a.units} count={shareCount(a)} oracle={oraclePrice} />
              <span><strong>{market} · {dateAt(h + a.q.d, h, { month: 'long' })}</strong><small>{KIND[a.kind]}{a.borrowedByMe && a.kind !== 'order' ? ' · Your loan' : ''} · {days(a.q.d)} · {a.cov != null ? `${Math.round(a.cov)}% cover` : 'Maturity rule'} · {amtU(a.q.cost, market)}</small></span>
              <span><strong>{pct(a.q.yield)}</strong><small>Asking APR</small></span><Icon name="chevron" size={15} />
            </Link>)}
            {side !== 'lend' && exploreBids.map(o => <Link key={o.id} className={s.simpleQuote} to={`${ROOT}/offer?id=${o.id}`}>
              <OfferMark size={30} market={market} />
              <span><strong>{amtU(o.capital, market)}</strong><small>≥ {o.floor}% floor · {days(o.minBlocks)}–{days(o.maxBlocks)}{o.delivery !== 'unit' ? ` · into ${o.delivery} shares` : ''}{o.legacy ? ' · Legacy' : ''}</small></span>
              <span><strong>{pct(offerYieldAt(o, side === 'borrow' ? D : pos ? pD : o.minBlocks))}</strong><small>Requires at {days(side === 'borrow' ? D : pos ? pD : o.minBlocks)}</small></span><Icon name="chevron" size={15} />
            </Link>)}
            {((side === 'lend' && !exploreAsks.length) || (side !== 'lend' && !exploreBids.length)) && <div className={s.simpleEmpty}><Icon name="search" size={20} /><strong>{side === 'lend' ? 'No asks within these settings.' : 'No single offer within these settings.'}</strong><p>You can still continue and post your own terms.</p></div>}
            <button className={s.simpleLink} onClick={onAdvanced}>Explore the Advanced market <Icon name="arrow" size={14} /></button>
          </section>
        </div>

        <aside className={s.simpleEntry} aria-label="Lend, borrow or sell">
          <div className={s.simpleIntent} role="group" aria-label="What you want to do">{[['lend', 'Lend'], ['borrow', 'Borrow'], ['sell', 'Sell']].map(([v, label]) => <button key={v} type="button" aria-pressed={side === v} onClick={() => setSide(v)}>{label}</button>)}</div>

          {side !== 'sell' ? <>
            <div className={s.simpleNumLabel}><label htmlFor="zc-simple-amount">{side === 'lend' ? 'I want to lend' : 'I want to borrow'}</label><small>{!st.hasKey ? 'Set API key for wallet' : side === 'lend' ? `Wallet ${amtU(st.wallet[market], market)}` : maxBorrow > 0 ? `Up to ${amtU(maxBorrow, market)} on your ${collAsset}` : `No ${collAsset} to pledge`}</small></div>
            <div className={s.simpleNum}><input id="zc-simple-amount" inputMode="decimal" autoComplete="off" placeholder="0" value={amountText} onChange={e => { const v = e.target.value.replace(/[^0-9.]/g, ''); if (v === '' || Number.isFinite(+v)) setAmountText(v); }} aria-label={side === 'lend' ? 'Amount to lend' : 'Amount to borrow'} /><span><Coin market={market} size={20} />{market}</span></div>
            <div className={s.amountChips} role="group" aria-label="Amount presets">{[25, 50, 75, 100].map(p => <button key={p} type="button" disabled={!(chipBase > 0)} onClick={() => setAmountText(String(roundDown((chipBase * p) / 100, market === 'ERG' ? 'ERG' : 'SigUSD')))} title={side === 'lend' ? `${p}% of your ${market}` : `${p}% of what your ${collAsset} can back at ${cover + 10}% cover`}>{p === 100 ? 'Max' : `${p}%`}</button>)}</div>
            <div className={s.simpleSettings}>
              <label><Label tip={side === 'lend' ? 'The longest time to maturity you will buy. Anything from 1 day up to this qualifies.' : 'Your maturity. From 30 days up it snaps to the 30-day grid so the bond can later join a series.'}>{side === 'lend' ? 'Longest maturity' : 'Maturity'}</Label><select value={tenor} onChange={e => setTenor(+e.target.value)} aria-label="Maturity">{TERMS.map(t => <option key={t} value={t}>{termLabel(t)}</option>)}</select></label>
              <label><Label tip={side === 'lend' ? 'Buy only bonds whose oracle cover and liquidation ratio are at least this.' : 'Your bond liquidates if cover falls under this. Collateral starts 10 points above it.'}>{side === 'lend' ? 'Collateral at least' : 'Liquidate under'}</Label><select value={cover} onChange={e => setCover(+e.target.value)} aria-label="Cover">{COVERS.map(c => <option key={c} value={c}>{c}%</option>)}</select></label>
            </div>
          </> : <>
            <label className={s.simpleNumLabel} htmlFor="zc-simple-sell">I want to sell</label>
            <select id="zc-simple-sell" className={s.simpleSelect} value={pos?.id || ''} onChange={e => setPid(e.target.value)} disabled={!held.length}>
              {!held.length && <option value="">{st.hasKey ? `No live ${market} bonds in your wallet` : 'Enter API key in Settings to load wallet'}</option>}
              {held.map(p => <option key={p.id} value={p.id}>{p.kind === 'shares' ? `${num(shareFrac(p) * 100, 2, 0)} shares` : 'Bond unit'} · {short(p.bond.id)} · {days(p.bond.maturity - h)}</option>)}
            </select>
            {pos ? <div className={s.simpleHolding}><BondMark kind={pos.kind} size={30} bond={pos.bond} units={pos.units} count={shareCount(pos)} oracle={oraclePrice} /><div><strong>{pos.kind === 'shares' ? `${num(pFrac * 100, 2, 0)} of 100 shares` : '1 whole bond'}{pos.borrowedByMe ? ' · Your loan' : ''}</strong><small>Repays {amtU(pFace, market)} on <When h={pos.bond.maturity} /> · <Dur b={pD} long /> left</small><small>{pos.borrowedByMe && pos.kind === 'unit' ? 'You borrowed for this bond — extinguish it in Portfolio to unlock collateral directly.' : pos.bond.rule === 'oracle' ? `${Math.round(pos.bond.cov ?? coverage(pos.bond.collateral, pos.bond.repayment, market, oraclePrice))}% cover · liquidates under ${pos.bond.ratio}%` : 'Maturity rule'}</small></div></div>
              : <p className={s.simpleHelp}>Live bonds and shares you hold in {market} appear here. Settled ones are claimed from the portfolio.</p>}
          </>}

          {side === 'lend' && <div className={s.simpleOut} aria-live="polite">
            <span><Label tip={RATE_HELP}>{amount ? 'You earn' : 'Best APR available now'}</Label></span>
            <strong className={s.bid}>{amount ? pct(plan.avg) : pct(plan.best)}</strong>
            <small>{amount ? (plan.take.length ? `${plan.take.length} bond${plan.take.length > 1 ? 's' : ''} · ${amtU(plan.spent, market)} of ${amtU(amount, market)} placed now${plan.avg != null ? ` · ≈ ${amtU(plan.take.reduce((n, x) => n + x.face - x.cost, 0), market)} interest` : ''}` : 'Nothing that size is listed now. Post an offer instead.') : `Maturing within ${durLong(T)} · simple, per year`}</small>
          </div>}
          {side === 'borrow' && <div className={s.simpleOut} aria-live="polite">
            <span>You repay at maturity</span>
            <strong>{repayment ? amt(repayment, market) : '—'}<small>{market}</small></strong>
            <small>{repayment ? `${amtU(amount, market)} + ${amtU(repayment - amount, market)} interest · by ${dateAt(maturity)}` : rate == null ? 'No lenders at this maturity yet. Set your own APR below.' : 'Enter an amount to see your repayment.'}</small>
            <div className={s.simpleAprRow}><Label tip="Starts just over the best bid, so it fills on the next batch. Lower it to wait for a lender; raise it to be safe.">APR</Label><span className={s.row} style={{ gap: 8 }}>{aprIn != null && auto != null && <button type="button" className={s.btn_quiet} style={{ fontSize: 11 }} onClick={() => setAprIn(null)}>Best bid</button>}<NumIn value={rate == null ? null : rate / 100} onChange={v => setAprIn(v)} suffix="%" aria-label="APR" /></span></div>
            <input className={s.simpleRange} type="range" min={0} max={30} step={0.05} value={Math.min(30, (rate ?? 0) / 100)} onChange={e => setAprIn(+e.target.value)} aria-label="Adjust APR" />
            <div className={s.simpleScale}><span className={fillsNow ? s.bid : s.warn}>{effRate == null ? '' : fillsNow ? `≥ best bid ${pct(bid)} · fills next batch` : bid == null ? 'No bid at this maturity' : `Under best bid ${pct(bid)} · rests`}{aprShifted ? ` · effective ${pct(effRate)}` : ''}</span></div>
          </div>}
          {side === 'sell' && pos && <div className={s.simpleOut} aria-live="polite">
            <span><Label tip="What today’s best bid would pay for this bond at the maturity it has left. You set your own price in the studio.">At today’s best bid</Label></span>
            <strong>{pGet != null ? amt(pGet, market) : '—'}<small>{market}</small></strong>
            <small>{pGet != null ? `${pct(pBid)} APR for the buyer · ${num((pGet / pFace) * 100, 2)}% of face` : 'No bid covers this maturity right now. You can still list it.'}</small>
          </div>}

          <div className={s.simpleActions}>
            {side === 'lend' && <Button variant="primary" size="lg" disabled={!plan.take.length || walletInsufficientLend} onClick={() => setModal('lend')}>{plan.take.length ? `Lend ${amtU(plan.spent, market)} now` : 'Lend now'}<Icon name="arrow" size={16} /></Button>}
            {side === 'borrow' && <Button variant="primary" size="lg" disabled={!orderBody || walletInsufficientColl} onClick={() => setModal('borrow')}>{walletInsufficientColl ? `Not enough ${collAsset}` : 'Continue to borrow order'}<Icon name="arrow" size={16} /></Button>}
            {side === 'sell' && <Button variant="primary" size="lg" disabled={!pos} onClick={() => go(`${ROOT}/create?type=sell&id=${pos.id}`)}>Continue to sell<Icon name="arrow" size={16} /></Button>}
            <div className={s.simpleActionsRow}>
              {side === 'lend' && <Button variant="ghost" disabled={!offerBody || walletInsufficientLend} onClick={() => setModal('offer')}>Post an offer</Button>}
              <Link className={`${s.btn} ${s.btn_quiet}`} to={`${ROOT}/create?type=${side === 'lend' ? 'lend' : side === 'borrow' ? 'borrow' : 'sell'}${amount && side !== 'sell' ? `&amount=${amount}` : ''}${side === 'borrow' && rate != null ? `&apr=${rate / 100}&days=${tenor}` : side === 'lend' ? `&max=${tenor}` : ''}`} title="Every option: curves, delivery, guards and expiry">Full studio <Icon name="arrow" size={14} /></Link>
            </div>
          </div>
          <p className={s.simpleRisk}><Icon name="shield" size={14} /><span>{side === 'lend' ? `Buys only oracle-rule bonds with cover and a liquidation ratio of at least ${cover}%. Each repays at maturity if its borrower pays.` : side === 'borrow' ? `Locks ${coll ? amtU(coll, collAsset) : `${collAsset} at ${cover + 10}% cover`}. Liquidates under ${cover}% cover${lp?.price ? ` (ERG ${lp.dir === 'below' ? 'under' : 'over'} $${num(lp.price, 3)}, now $${num(oraclePrice, 2)})` : ''} or at maturity if unpaid.` : 'Listing locks the bond until it sells, you cancel, or it expires.'}</span></p>
        </aside>
      </div>
      <div className={s.simpleRiskFoot}><Icon name="shield" size={17} /><p>Each loan has its own collateral and recovery. Repayment, funding and a resale buyer are not guaranteed. Review the full terms before committing funds.</p></div>
    </section>

    {modal === 'lend' && <BatchLendModal market={market} items={plan.take} spent={plan.spent} avg={plan.avg} onClose={() => setModal(null)} />}
    {modal === 'offer' && offerBody && <WriteConfirm
      title="Post a lend offer"
      eyebrow={market}
      market={market}
      isPost
      buttonLabel={`Post at ${pct(offerY)}`}
      buttonVariant="bid"
      checkFn={() => api.checkCreateOffer(offerBody)}
      sendFn={limits => api.createOffer(limits ? { ...offerBody, limits } : offerBody)}
      rows={[
        ['Capital', amtU(amount, market)],
        ['APR', `${pct(offerY)} flat`],
        ['Maturities', `${days(MIN_MATURITY)} – ${days(T)}`],
        ['Cover', `≥ ${cover}%`],
        ['Expires', durLong(st.defaults?.offerExpiryBlocks ?? 5040)],
      ]}
      onClose={() => setModal(null)}
    >
      <Callout icon="clock">Waits on the book at {lineAt(rb.bidLine, T) == null ? 'a default 8% APR (no bid covers this maturity yet)' : 'the best bid'} for up to {durLong(T)} and buys any bond that clears it. Shape a curve in the studio instead.</Callout>
    </WriteConfirm>}
    {modal === 'borrow' && orderBody && <WriteConfirm
      title="Post a borrow order"
      eyebrow={market}
      market={market}
      isPost
      buttonLabel="Post order"
      buttonVariant="ask"
      checkFn={() => api.checkCreateOrder(orderBody)}
      sendFn={limits => api.createOrder(limits ? { ...orderBody, limits } : orderBody)}
      hero={<Hero label="You receive" value={amt(amount, market)} unit={market} sub={fillsNow ? 'When a lender fills it, usually the next batch' : 'When a lender accepts your APR'} />}
      rows={[
        ['Repay', `${amtU(repayment, market)} by ${dateAt(maturity)}`],
        ['APR', aprShifted ? `${pct(effRate)} (from ${pct(rate)} after rounding)` : pct(effRate)],
        ['Collateral', amtU(coll, collAsset)],
        ['Liquidates', `under ${cover}% cover${lp?.price ? ` · ERG ${lp.dir === 'below' ? '<' : '>'} $${num(lp.price, 3)}` : ''}`],
        ['Fill guard', `${cover}%`],
        ['Expiry fee', `${num(defaultExpFee, 3, 0)} ERG, refunded if filled`],
      ]}
      onClose={() => setModal(null)}
    />}
  </>;
}

function RatesNow({ rb, askById, h, tenor, onTenor, cover }) {
  const dots = useMemo(() => fixedAskDots(rb), [rb]);
  // A row's ask is the best real ask maturing near that maturity (the rate book's "Around" band), never a
  // rate read off a line drawn between two asks.
  const rows = TERMS.map(d => ({ d, bid: lineAt(rb.bidLine, d * DAY), ask: bestAskNear(rb, d * DAY, askById, h, bandFor(d * DAY)) }));
  const layers = useMemo(() => {
    const xs = Array.from({ length: 60 }, (_, i) => (i + 1) * 6);
    return [
      { type: 'band', key: 't', x0: 0, x1: tenor, color: 'var(--zc-ask)', opacity: 0.05 },
      { type: 'line', key: 'b', color: 'var(--zc-bid)', width: 2.2, points: xs.map(x => ({ x, y: (v => (v == null ? null : v / 100))(lineAt(rb.bidLine, x * DAY)) })) },
      // Only window orders, which fill at many maturities, make an ask curve; a fixed-maturity ask is a dot.
      { type: 'line', key: 'a', color: 'var(--zc-ask)', width: 2.2, points: windowAskLine(rb, askById, h).map(p => ({ x: p.d / DAY, y: p.y == null ? null : p.y / 100 })) },
      { type: 'dots', key: 'ad', points: dots.map(q => ({ x: q.d / DAY, y: q.yield / 100, r: 3.2, color: 'var(--zc-ask)', opacity: 0.85, title: `${pct(q.yield)} · ${days(q.d)}` })) },
    ];
  }, [rb, dots, askById, h, tenor]);
  const yd = niceDomain(layers.slice(1).flatMap(L => L.points.map(p => p.y)), 0.15, true);
  const snap = Math.max(DAY / 2, (365 * DAY) / 200);
  const hover = xv => {
    const dot = nearestAskDot(dots, xv * DAY, snap);
    const d = dot ? dot.d : Math.round(xv * DAY);
    const b = lineAt(rb.bidLine, d), w = bestWindowAskAt(rb, d, askById, h);
    const a = dot ? Math.max(dot.yield, w ?? -Infinity) : w;
    return { marks: [{ y: b == null ? null : b / 100, color: 'var(--zc-bid)' }, { y: a == null ? null : a / 100, color: 'var(--zc-ask)' }], body: <><header>{days(d)} to maturity</header><div><span>Lenders earn</span><b className={s.ask}>{pct(a)}</b></div><div><span>Borrowers pay</span><b className={s.bid}>{pct(b)}</b></div></> };
  };
  return <section className={s.simpleBlock} aria-label="Rates by maturity">
    <div className={s.simpleBlockHead}><div><span className={s.eyebrow}>Rates now · cover ≥ {cover}%</span><h2>APR by maturity</h2></div><div className={s.legend}><span><i className={s.dot} style={{ background: 'var(--zc-ask)' }} />Lenders earn</span><span><i style={{ background: 'var(--zc-bid)' }} />Borrowers pay</span></div></div>
    <div className={s.simpleRates}>
      <Chart height={180} zoom={false} label="Best bid and ask by maturity" x={{ domain: [0, 365], format: axisDays, ticks: [0, 90, 180, 270, 365] }} y={{ domain: yd, format: v => `${num(v, 0, 0)}%` }} layers={layers} margin={{ l: 36 }} hover={hover} />
      <div className={s.simpleRateTable}>
        <header><span>Maturity</span><span>Lenders earn</span><span>Borrowers pay</span></header>
        {rows.map(r => { const pick = () => onTenor(r.d); const askNote = r.ask == null ? `no ask near ${days(r.d * DAY)}` : r.ask.d === r.d * DAY ? null : `best ask near here matures at ${days(r.ask.d)}`; return <div key={r.d} className={r.d === tenor ? s.on : ''} aria-pressed={r.d === tenor} role="button" tabIndex={0} onClick={pick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }} title={`${num(r.d * DAY, 0, 0)} blocks${askNote ? ` · ${askNote}` : ''} · click to use`}><span>{days(r.d * DAY)}</span><span className={s.ask}>{pct(r.ask?.y)}</span><span className={s.bid}>{pct(r.bid)}</span></div>; })}
      </div>
    </div>
  </section>;
}
