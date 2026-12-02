import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import Chart, { niceDomain } from './Chart';
import { useAsks, useCurves, useFills, useLookup, useOffers, useOrderbook } from './store';
import { askInfo, bandFor, bestWindowAskAt, fixedAskDots, isBookRowActive, isBookRowRefreshingOnly, isOracleRefreshingOnly, nearestAskDot, offerInfo, visibleWindows, windowAskLine, windowYieldAtPoint, withSameMaturitySpread } from './market';
import { DAY, MIN_COVER, DEFAULT_COVER, MIN_MATURITY, offerYieldAt, curveAt, lineAt, shareCount } from './math';
import { BondMark, Button, Check, Coin, Cover, Icon, Seg, Tag, Tip, Empty, Label, When } from './ui';
import { pct, bp, amt, compact, days, ago, dateAt, num, axisDays, blocksShort, unit, durBoth } from './format';
import { FundAsk } from './modals';
import { AskPanel, BidPanel, PlaceOrder } from './Sidebar';
import { ASK_CURVE_HELP, AskSpark, KIND, MATCH_HELP, MATURITY_HELP, OfferMark, Spark, pricingName } from './bits';
import Toolbar from './Toolbar';
import { ROOT } from './Shell';
import s from './zc.module.css';

export { KIND, Spark, pricingName };

const TENORS = [7, 30, 60, 90, 180, 365];
const COVERS = [125, 150, 175, 200, 250];
const BID = 'var(--zc-bid)', ASK = 'var(--zc-ask)';
const chipLabel = (d, upto) => `${upto ? '≤' : ''}${unit() === 'blocks' ? blocksShort(d * DAY) : d === 365 ? '1y' : `${d}d`}`;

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

const EMPTY_BOOK = { asks: [], bids: [], bestAsk: null, bestBid: null, spread: null, spreadD: null, spreadBid: null, spreadAsk: null, anchorBlocks: null, anchorBid: null, sameMaturity: true, band: null, lo: MIN_MATURITY, hi: 262800, range: true };

export default function RateBook({ st, modeSwitch }) {
  const market = st.market;
  const [coverage, setCoverage] = useState(DEFAULT_COVER);
  const [kind, setKind] = useState('all');
  const [matchable, setMatchable] = useState(true);
  const [grid, setGrid] = useState(false);
  const [mode, setMode] = useState('upto');
  const [T, setT] = useState(30 * DAY);
  const [view, setView] = useState('curve');
  const [showFills, setShowFills] = useState(false);
  const [showOffers, setShowOffers] = useState(false);
  const [follow, setFollow] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [ordersTab, setOrdersTab] = useState('asks');
  const [sort, setSort] = useState('apr');
  const [sel, setSel] = useState(null);
  const [fund, setFund] = useState(null);
  const filterRef = useRef(null);

  useEffect(() => {
    if (!filtersOpen) return;
    const click = e => { if (!filterRef.current?.contains(e.target)) setFiltersOpen(false); };
    const key = e => { if (e.key === 'Escape') setFiltersOpen(false); };
    document.addEventListener('mousedown', click); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key); };
  }, [filtersOpen]);
  useEffect(() => { setSel(null); }, [market]);

  const upto = mode === 'upto';
  const W = bandFor(T);
  const refreshing = !!st.oracle.refreshPending;
  const f = useMemo(() => ({ coverage: Math.max(MIN_COVER, coverage), kind, matchable, grid }), [coverage, kind, matchable, grid]);
  // During a transient mempool oracle refresh, every oracle-reading box is marked paused
  // (`oracleRefreshPending`); query with `matchable: false` and keep refresh-only rows visible.
  const qf = useMemo(() => ({ ...f, matchable: f.matchable && !refreshing }), [f, refreshing]);

  const { curves } = useCurves(st, market, qf);
  const rb = curves || EMPTY_CURVES;
  const hasWindows = visibleWindows(rb).length > 0;

  const obRange = useMemo(() => (upto ? { to: T } : { around: T, band: W }), [upto, T, W]);
  const { book: rawBook } = useOrderbook(st, market, qf, obRange);
  const book = useMemo(() => {
    const base = rawBook ? withSameMaturitySpread(rawBook, rb.bidLine, T) : { ...EMPTY_BOOK, band: upto ? null : W };
    if (!(matchable && refreshing)) return base;
    return {
      ...base,
      asks: base.asks.filter(r => r.ok || isBookRowRefreshingOnly(r)),
      bids: base.bids.filter(r => r.ok || isBookRowRefreshingOnly(r)),
    };
  }, [rawBook, rb.bidLine, T, upto, W, matchable, refreshing]);

  const tableFrom = follow ? (upto ? MIN_MATURITY : Math.max(1, T - W)) : undefined;
  const tableTo = follow ? (upto ? T : T + W) : undefined;
  const rawAsksRes = useAsks(st, market, qf, { from: tableFrom, to: tableTo, sort, limit: 100 });
  const rawOffersRes = useOffers(st, market, qf, { from: tableFrom, to: tableTo, sort, limit: 100 });
  const asksRes = useMemo(() => {
    if (!(matchable && refreshing)) return rawAsksRes;
    const items = rawAsksRes.items.filter(a => a.ok || isOracleRefreshingOnly(a));
    return { ...rawAsksRes, items, total: items.length };
  }, [rawAsksRes, matchable, refreshing]);
  const offersRes = useMemo(() => {
    if (!(matchable && refreshing)) return rawOffersRes;
    const items = rawOffersRes.items.filter(o => o.ok || isOracleRefreshingOnly(o));
    return { ...rawOffersRes, items, total: items.length };
  }, [rawOffersRes, matchable, refreshing]);
  const { fills, status: fillsStatus } = useFills(st, market, { windowBlocks: 7200, kind });

  const inSel = d => (upto ? d >= MIN_MATURITY && d <= T : Math.abs(d - T) <= W);
  const where = upto ? `≤ ${days(T)}` : days(T);
  const filterCount = Number(grid) + Number(follow) + Number(showOffers) + Number(showFills);

  // Selected ask or bid: resolve from loaded pages first, else fall back to `GET /sigmafi/zc/lookup/{id}`.
  const pageAsk = sel?.type === 'ask' ? asksRes.items.find(a => a.id === sel.id) : null;
  const pageBid = sel?.type === 'bid' ? offersRes.items.find(o => o.id === sel.id) : null;
  const needLookup = !!(sel && !pageAsk && !pageBid);
  const { lookup: selLookup, notFound: selGone } = useLookup(st, needLookup ? sel.id : null);
  const selAsk = pageAsk || (sel?.type === 'ask' && selLookup?.ask ? selLookup.ask : null);
  const selBid = pageBid || (sel?.type === 'bid' && selLookup?.offer ? selLookup.offer : null);
  useEffect(() => { if (sel && selGone) setSel(null); }, [sel, selGone]);

  const pickAsk = id => setSel(sel?.type === 'ask' && sel.id === id ? null : { type: 'ask', id });
  const pickBid = id => setSel(sel?.type === 'bid' && sel.id === id ? null : { type: 'bid', id });

  return <>
    <Toolbar>
      {modeSwitch}
      <span className={s.toolSep} />
      <div className={s.toolGroup}><Label tip={MATURITY_HELP}>Maturity</Label>
        <Seg size="sm" label="Maturity selection" value={mode} onChange={setMode} options={[['upto', 'Up to', 'Every maturity from 1 day up to this one'], ['near', 'Around', 'Orders near one maturity']]} />
        <div className={s.chips} role="group" aria-label="Maturity">{TENORS.map(d => <button key={d} aria-pressed={T === d * DAY} onClick={() => setT(d * DAY)} title={`${upto ? '1 day to ' : 'Around '}${num(d * DAY, 0, 0)} blocks (~${d} days)`}>{chipLabel(d, upto)}</button>)}</div>
      </div>
      <label className={s.toolGroup}>Cover ≥<select value={f.coverage} onChange={e => setCoverage(+e.target.value)} aria-label="Minimum cover">{COVERS.map(c => <option key={c} value={c}>{c}%</option>)}</select></label>
      <label className={s.toolGroup}>Source<select value={kind} onChange={e => setKind(e.target.value)} aria-label="Source"><option value="all">New loans + resale</option><option value="new">New loans</option><option value="resale">Resale</option><option value="shares">Shares only</option></select></label>
      <Check checked={matchable} onChange={setMatchable}>Matchable only <Tip text="Hide orders that cannot trade right now: a paused guard, a stale oracle, a bond under its own ratio, or an unverified origin. Bids must accept the cover shown." /></Check>
      <div className={s.menuWrap} ref={filterRef}>
        <button className={s.filterBtn} aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}><Icon name="filter" size={14} />Filters{filterCount > 0 && <b>{filterCount}</b>}</button>
        {filtersOpen && <div className={s.filterPop} role="dialog" aria-label="More filters">
          <Check checked={grid} onChange={setGrid}><span>Grid maturities only<small>Fixed maturities on the 30-day grid, and windows that can pick one.</small></span></Check>
          <Check checked={follow} onChange={setFollow}><span>Tables follow the maturity<small>Show only asks and bids inside {upto ? `${days(MIN_MATURITY)} – ${days(T)}` : `${days(T)} ± ${days(W)}`}.</small></span></Check>
          <Check checked={showFills} onChange={setShowFills}><span>Fills on the curve<small>The last ten days of fills, fading with age.</small></span></Check>
          <Check checked={showOffers} onChange={setShowOffers}><span>Every bid curve<small>Draw each lend offer, not just the best.</small></span></Check>
          <div className={s.row}><Button size="sm" variant="quiet" onClick={() => { setGrid(false); setFollow(false); setShowFills(false); setShowOffers(false); setCoverage(DEFAULT_COVER); setKind('all'); setMatchable(true); }}>Reset all</Button><span className={s.spacer} /><Button size="sm" variant="ghost" onClick={() => setFiltersOpen(false)}>Done</Button></div>
        </div>}
      </div>
    </Toolbar>

    <header className={s.marketHead}>
      <div className={s.marketTitle}><Coin market={market} size={34} /><div><h1>{market} rate market</h1><p>A peer-to-peer market for yield</p></div></div>
    </header>

    <div className={s.terminal}>
      <section className={`${s.panel} ${s.tChart}`}>
        <div className={s.panelHead}>
          <Seg size="sm" label="Chart" value={view} onChange={setView} options={[['curve', 'Yield curve'], ['history', 'Fills']]} />
        </div>
        {view === 'curve'
          ? <CurveView rb={rb} asks={asksRes.items} offers={offersRes.items} st={st} T={T} upto={upto} setT={setT} fills={fills} showFills={showFills} showOffers={showOffers} onAsk={pickAsk} selId={sel?.type === 'ask' ? sel.id : null}
              spread={book.spread != null ? { gap: book.spread, d: book.spreadD, bid: book.spreadBid, ask: book.spreadAsk } : null} />
          : <HistoryView fills={fills} fillsStatus={fillsStatus} st={st} inSel={inSel} where={where} />}
        <div className={s.chartFoot}>
          {view === 'curve' ? <div className={s.legend}>
            <span><i style={{ background: BID }} />Best bid</span>{hasWindows && <span><i style={{ background: ASK }} />Window asks</span>}<span><i className={s.dot} style={{ background: ASK }} />Asks · click to open</span>
            <Check checked={showFills} onChange={setShowFills}>Fills · 10d</Check>
            <Check checked={showOffers} onChange={setShowOffers}>Every bid curve</Check>
          </div> : <div className={s.legend}><span><i className={s.dot} style={{ background: BID }} />New loans</span><span><i className={s.dot} style={{ background: ASK }} />Resale</span><span><i style={{ background: 'var(--zc-paper)' }} />{where} average</span></div>}
          <Tip text="The bid curve is the lowest APR any lend offer accepts at each maturity. An ask with a fixed maturity is a dot; only window orders, which a lender can fill at many maturities, draw an ask curve. Spreads compare a bid and an ask at the same maturity. Click the chart to move the maturity; +/− zoom, drag to pan when zoomed."><span>Curves from {rb.searched.bids} of {rb.searched.bidTotal} bids · {rb.searched.asks} of {rb.searched.askTotal} asks</span></Tip>
        </div>
      </section>

      <section className={`${s.panel} ${s.tBook}`}>
        <div className={s.panelHead}><h2>Order book <Tip text={MATCH_HELP} /></h2><span className={s.grow} /><span className={s.dim}>{upto ? `${days(MIN_MATURITY)} – ${days(T)}` : `${days(T)} ± ${days(W)}`}</span></div>
        <Book book={book} market={market} upto={upto} sel={sel} onAsk={r => pickAsk(r.id)} onBid={r => pickBid(r.id)} />
      </section>

      <section className={`${s.panel} ${s.tOrders}`}>
        <Orders
          tab={ordersTab}
          setTab={setOrdersTab}
          sort={sort}
          setSort={setSort}
          asksRes={asksRes}
          offersRes={offersRes}
          st={st}
          sel={sel}
          follow={follow}
          onAsk={pickAsk}
          onBid={pickBid}
          onFund={a => setFund(a)}
        />
      </section>

      <section className={`${s.panel} ${s.tFills}`}>
        <div className={s.panelHead}><h2>Last fills <Tip text="Fills in this market over the last ten days. APR is fixed at the fill. Mint: new loans; lavender: resale and shares." /></h2><span className={s.grow} /><span className={s.dim}>{fills.length}</span></div>
        <Fills fills={fills} fillsStatus={fillsStatus} st={st} inSel={inSel} />
      </section>

      <aside className={`${s.tSide} ${sel ? s.drawer : ''}`} aria-label="Order sidebar">
        {selAsk ? <AskPanel key={selAsk.id} ask={selAsk} st={st} rb={rb} onClose={() => setSel(null)} onFund={() => setFund(selAsk)} />
          : selBid ? <BidPanel key={selBid.id} offer={selBid} st={st} T={T} range={upto} onClose={() => setSel(null)} />
            : <PlaceOrder st={st} rb={rb} filters={qf} />}
      </aside>
    </div>
    {fund && <FundAsk ask={fund} st={st} onClose={() => setFund(null)} />}
  </>;
}

function CurveView({ rb, asks, offers, st, T, upto, setT, fills, showFills, showOffers, onAsk, selId, spread }) {
  const maxD = (rb.domain?.[1] || 262800) / DAY;
  const toPts = line => (line || []).map(p => ({ x: p.d / DAY, y: p.y == null ? null : p.y / 100 }));
  const askById = useMemo(() => new Map((asks || []).map(a => [a.id, a])), [asks]);
  const windows = useMemo(() => visibleWindows(rb), [rb]);
  // Fixed-maturity asks (orders, resale units, shares) are single points: drawn as dots, never joined into a line.
  const fixedDots = useMemo(() => fixedAskDots(rb), [rb]);
  const layers = useMemo(() => {
    const bid = toPts(rb.bidLine);
    // The solid ask curve covers window orders only.
    const ask = toPts(windowAskLine(rb, askById, st.height));
    const askOnBid = (rb.bidLine || []).map(p => {
      const v = bestWindowAskAt(rb, p.d, askById, st.height);
      return { x: p.d / DAY, y: v == null ? null : v / 100 };
    });
    const W = bandFor(T);
    const out = [
      upto ? { type: 'band', x0: 0, x1: T / DAY, color: 'var(--zc-ask)', opacity: 0.045, key: 'band' } : { type: 'band', x0: (T - W) / DAY, x1: (T + W) / DAY, color: 'var(--zc-ask)', opacity: 0.06, key: 'band' },
      { type: 'cross', upper: askOnBid, lower: bid, color: 'var(--zc-warn)', opacity: 0.16, key: 'crossed' },
    ];
    if (showOffers) {
      offers.forEach(o => out.push({
        type: 'line',
        key: `o${o.id}`,
        color: BID,
        width: 1,
        opacity: o.ok ? 0.22 : 0.1,
        points: Array.from({ length: 48 }, (_, i) => {
          const d = (rb.domain?.[1] || 262800) * (i / 47);
          const y = offerYieldAt(o, d);
          return { x: d / DAY, y: y == null ? null : y / 100 };
        }),
      }));
    }
    windows.forEach(w => out.push({
      type: 'line',
      key: `w${w.id}`,
      color: ASK,
      width: 1.25,
      dash: '4 3',
      opacity: 0.45,
      points: Array.from({ length: 24 }, (_, i) => {
        const d = w.window.min + ((w.window.max - w.window.min) * i) / 23;
        const y = windowYieldAtPoint(w, d, askById, st.height);
        return { x: d / DAY, y: y != null ? y / 100 : null };
      }),
    }));
    if (showFills) {
      out.push({
        type: 'dots',
        key: 'fills',
        points: fills.filter(fl => fl.yield != null).map(fl => ({
          x: fl.d / DAY,
          y: fl.yield / 100,
          r: 2.4,
          color: 'var(--zc-fill)',
          opacity: Math.max(0.12, 0.55 - ((st.height - fl.h) / 7200) * 0.45),
        })),
      });
    }
    out.push({ type: 'line', key: 'bidLine', points: bid, color: BID, width: 2.4 });
    out.push({ type: 'line', key: 'askLine', points: ask, color: ASK, width: 2.4 });
    // The order book's spread, drawn where it is read: bid over ask at the one maturity d*.
    if (spread?.gap != null && spread.d != null && spread.bid != null && spread.ask != null) {
      const x = spread.d / DAY, tone = spread.gap <= 0 ? 'var(--zc-warn)' : 'var(--zc-paper)';
      out.push({ type: 'line', key: 'spread', points: [{ x, y: spread.ask / 100 }, { x, y: spread.bid / 100 }], color: tone, width: 1.2, dash: '3 3', opacity: 0.7 });
      out.push({ type: 'dots', key: 'spreadEnds', points: [{ x, y: spread.ask / 100, r: 2.6, color: tone, opacity: 0.85 }, { x, y: spread.bid / 100, r: 2.6, color: tone, opacity: 0.85 }] });
    }
    out.push({
      type: 'dots',
      key: 'asks',
      onPoint: p => onAsk(p.id),
      points: fixedDots.map(q => {
        const active = q.ok !== false || !!st.oracle.refreshPending;
        const buyback = !!q.borrowedByMe && q.kind !== 'order' && askById.get(q.id)?.kind !== 'order';
        return {
          id: q.id,
          x: q.d / DAY,
          y: q.yield / 100,
          r: q.id === selId ? 6 : buyback ? 4.8 : 3.8,
          color: q.id === selId ? 'var(--zc-paper)' : buyback ? BID : ASK,
          stroke: q.id === selId ? ASK : buyback ? 'var(--zc-paper)' : undefined,
          hollow: !active && q.id !== selId,
          opacity: !active ? 0.6 : 0.9,
          title: `${pct(q.yield)} · ${days(q.d)}${buyback ? ' · Your loan (buy back to extinguish)' : ''} · click to open`,
        };
      }),
    });
    out.push({ type: 'vline', key: 'T', x: T / DAY, color: 'var(--zc-ask)', dash: '2 4', opacity: 0.8, label: upto ? `≤ ${days(T)}` : days(T) });
    return out;
  }, [rb, askById, windows, fixedDots, offers, T, upto, showFills, showOffers, fills, selId, spread?.gap, spread?.d, spread?.bid, spread?.ask, st.unit, st.height, st.oracle.refreshPending, onAsk]);

  const winYs = windows.flatMap(w =>
    Array.from({ length: 13 }, (_, i) => windowYieldAtPoint(w, w.window.min + ((w.window.max - w.window.min) * i) / 12, askById, st.height)),
  );
  const ys = [
    ...(rb.bidLine || []).map(p => p.y),
    ...fixedDots.map(q => q.yield),
    ...winYs,
    ...(showFills ? fills.map(x => x.yield) : []),
  ].filter(v => v != null).map(v => v / 100);
  const yd = niceDomain(ys, 0.1, true);
  // Within this many blocks of a fixed ask, the readout snaps to that ask's exact maturity.
  const snap = Math.max(DAY / 2, (maxD * DAY) / 200);
  const hover = xv => {
    const dot = nearestAskDot(fixedDots, xv * DAY, snap);
    const d = dot ? dot.d : Math.round(xv * DAY);
    const bid = lineAt(rb.bidLine, d);
    const win = bestWindowAskAt(rb, d, askById, st.height);
    // Between dots there is no ask to read; on a dot, the best of it and any window covering that maturity.
    const ask = dot ? Math.max(dot.yield, win ?? -Infinity) : win;
    return {
      marks: [{ y: bid == null ? null : bid / 100, color: BID }, { y: ask == null ? null : ask / 100, color: ASK }],
      body: <><header>{days(d)} to maturity <span className={s.dim}>· {dateAt(st.height + d)}</span></header><div><span>Best bid</span><b className={s.bid}>{pct(bid)}</b></div><div><span>{dot ? 'Ask' : 'Best ask'}</span><b className={s.ask}>{pct(ask)}</b></div><div><span>Spread</span><b className={bid != null && ask != null && bid - ask <= 0 ? s.warn : ''}>{bid != null && ask != null ? bp(bid - ask) : '—'}</b></div></>,
    };
  };
  const empty = !rb.dots?.length && !rb.bidLine?.some(p => p.y != null) && !windows.length;
  return <div style={{ padding: '10px 8px 4px 0' }}>
    {empty ? <Empty icon="curve" title={st.connected ? 'Nothing matches these filters' : 'Connect to Lithos Client to load the market'} /> :
      <Chart height={360} label="Best bid and ask APR by maturity" x={{ domain: [0, maxD], format: axisDays, ticks: [0, 30, 60, 90, 120, 180, 270, 365, 540, 730].filter(v => v <= maxD) }}
        y={{ domain: yd, format: v => `${num(v, 1, 0)}%` }} layers={layers} hover={hover} onPick={xv => setT(Math.max(DAY, Math.round(xv) * DAY))} />}
  </div>;
}

function HistoryView({ fills, fillsStatus, st, inSel, where }) {
  const span = 7200, buckets = 30;
  const layers = useMemo(() => {
    const step = span / buckets;
    const bars = [], avg = [];
    for (let i = 0; i < buckets; i++) {
      const lo = st.height - span + i * step, hi = lo + step;
      const inB = fills.filter(x => x.h > lo && x.h <= hi);
      const v = inB.reduce((n, x) => n + x.cost, 0);
      bars.push({ x: (lo + step / 2 - st.height) / 720, w: step / 720, v });
      const t = inB.filter(x => inSel(x.d) && x.yield != null), tv = t.reduce((n, x) => n + x.cost, 0);
      avg.push({ x: (lo + step / 2 - st.height) / 720, y: tv ? t.reduce((n, x) => n + x.cost * x.yield, 0) / tv / 100 : null });
    }
    const max = Math.max(...fills.map(x => x.cost), 1);
    return [
      { type: 'bars', key: 'vol', points: bars, color: 'var(--zc-muted)', opacity: 0.28, frac: 0.2 },
      { type: 'dots', key: 'fills', points: fills.filter(x => x.yield != null).map(x => ({ x: (x.h - st.height) / 720, y: x.yield / 100, r: 2 + Math.sqrt(x.cost / max) * 5, color: x.kind === 'new' ? BID : ASK, opacity: inSel(x.d) ? 0.9 : 0.3 })) },
      { type: 'line', key: 'avg', points: avg, color: 'var(--zc-paper)', width: 2 },
    ];
  }, [fills, st.height, where, inSel]);
  const yd = niceDomain(fills.filter(x => x.yield != null).map(x => x.yield / 100), 0.15, true);
  const hover = xv => {
    const h = st.height + xv * 720, near = fills.filter(x => Math.abs(x.h - h) < 120 && x.yield != null);
    const v = near.reduce((n, x) => n + x.cost, 0);
    return { body: <><header>{ago(Math.max(1, Math.round(st.height - h)))} ago</header><div><span>Fills</span><b>{near.length}</b></div><div><span>Avg APR</span><b>{v > 0 ? pct(near.reduce((n, x) => n + x.cost * x.yield, 0) / v) : '—'}</b></div></> };
  };
  const emptyTitle = fillsStatus === 'not-configured' ? 'Fill history not configured' : fillsStatus === 'disabled' ? 'Fill history disabled' : 'No fills yet';
  return <div style={{ padding: '10px 8px 4px 0' }}>
    {fills.length ? <Chart height={360} label="Fill APRs over the last ten days" x={{ domain: [-span / 720, 0], format: v => (v === 0 ? 'now' : unit() === 'blocks' ? `−${blocksShort(-v * DAY)}` : `−${Math.round(-v)}d`) }} y={{ domain: yd, format: v => `${num(v, 1, 0)}%` }} layers={layers} hover={hover} /> : <Empty icon="chart" title={emptyTitle} />}
  </div>;
}

/* Book cells are narrow: in blocks mode drop the unit (the header carries it) and shorten to k. */
const bookDur = d => { if (unit() !== 'blocks') return days(d); const b = Math.round(d); return b < 1000 ? num(b, 0, 0) : `${num(b / 1000, b < 1e5 ? 1 : 0, 0)}k`; };

/* An ask against the best bid at its own maturity: "+153 bp below bid (9.53%)" or "Crosses bid by 30 bp (bid 8.20%)". */
const vsBidText = r => (r.vsBid == null ? 'No bid at this maturity'
  : r.vsBid > 0 ? `${bp(r.vsBid)} below bid (${pct(r.bidAtD)})`
    : r.vsBid === 0 ? `Meets bid (${pct(r.bidAtD)})`
      : `Crosses bid by ${Math.round(-r.vsBid)} bp (bid ${pct(r.bidAtD)})`);

/* Bid APR in the ladder: the offer at the chosen maturity when Around; across the slice when Up to. */
const bidApr = (r, upto) => {
  if (!upto || r.yMin == null || r.yMax == null || Math.round(r.yMin) === Math.round(r.yMax)) return pct(r.y);
  return `${num(r.yMin / 100, 2)}–${pct(r.yMax)}`;
};

function Book({ book, market, upto, sel, onAsk, onBid }) {
  const max = Math.max(1, ...book.asks.map(r => r.size), ...book.bids.map(r => r.size));
  const row = (r, side, onClick) => {
    const on = sel?.id === r.id, active = isBookRowActive(r);
    const buyback = side === 'ask' && r.borrowedByMe && r.kind !== 'order';
    const crosses = side === 'ask' && r.vsBid != null && r.vsBid <= 0;
    const title = (!active && r.reason) || (side === 'ask'
      ? `${KIND[r.kind] || 'Listing'}${buyback ? ' · Your loan (buy back to extinguish)' : ''} · ${pct(r.y)} · ${days(r.d)} · ${vsBidText(r)} · click to open`
      : `Lend offer · ${days(r.range[0])}–${days(r.range[1])}${upto && r.yMin !== r.yMax ? ` · ${pct(r.yMin)} to ${pct(r.yMax)} across the range, ${pct(r.y)} at ${days(Math.min(r.range[1], Math.max(r.range[0], book.anchorBlocks ?? r.range[1])))}` : ''} · click to open`);
    return <button key={r.id} className={`${s.bookRow} ${side === 'ask' ? s.bookRowAsk : s.bookRowBid} ${active ? '' : s.bookRowPaused} ${on ? s.sel : ''}`} onClick={() => onClick(r)} aria-pressed={on} title={title}>
      <i style={{ width: `${Math.max(3, (r.size / max) * 100)}%` }} />
      <span>{buyback && <b className={s.bid} style={{ marginRight: 4 }} title="Your loan">●</b>}{crosses && <b className={s.bookCross} title={vsBidText(r)} aria-label="Crosses the bid curve">●</b>}{side === 'ask' ? pct(r.y) : bidApr(r, upto)}</span><span>{compact(r.size)}</span><span className={s.dim}>{side === 'ask' ? (r.window ? `≤${bookDur(r.d)}` : bookDur(r.d)) : upto ? `${bookDur(r.range[0])}–${bookDur(r.range[1])}` : `≤${bookDur(r.range[1])}`}</span>
    </button>;
  };
  const crossed = book.spread != null && book.spread <= 0;
  const midTitle = book.spread != null
    ? `Bid ${pct(book.spreadBid)} − ask ${pct(book.spreadAsk)} at ${days(book.spreadD)}: the tightest gap between the bid curve and an ask at the same maturity in this range.${crossed ? ' An ask pays at least what bids require there, so it can fill.' : ''}`
    : book.asks.length && book.bids.length ? 'No ask shares a maturity with a bid in this range, so there is no spread to read.' : undefined;
  return <div className={s.book}>
    <div className={s.bookHead}><span>APR</span><span>Size {market}</span><span>{unit() === 'blocks' ? 'Maturity · blk' : 'Maturity'}</span></div>
    <div className={`${s.bookSide} ${s.bookSideAsks}`}>{book.asks.length ? [...book.asks].reverse().map(r => row(r, 'ask', onAsk)) : <div className={s.bookEmpty}>No asks {upto ? 'in this range' : 'near this maturity'}</div>}</div>
    <div className={s.bookMid} title={midTitle}><span><small>Spread </small><strong className={crossed ? s.warn : ''}>{book.spread == null ? '—' : bp(book.spread)}</strong>{book.spread != null && book.spreadD != null && <small className={s.bookMidAt}>@{bookDur(book.spreadD)}{crossed && <b className={s.warn}> · crossed</b>}</small>}</span><small>{book.asks.filter(isBookRowActive).length} asks · {book.bids.filter(isBookRowActive).length} bids</small></div>
    <div className={s.bookSide}>{book.bids.length ? book.bids.map(r => row(r, 'bid', onBid)) : <div className={s.bookEmpty}>No bids cover {upto ? 'this range' : 'this maturity'}</div>}</div>
    <div className={s.bookFoot}><span>APR ↑ · price ↓</span><Tip text="Bars show each order’s own size against the largest on its side, not cumulative depth. One bid’s capital can compete at many maturities. Click a row to open it in the sidebar." /></div>
  </div>;
}

function Fills({ fills, fillsStatus, st, inSel }) {
  if (!fills.length) return <Empty icon="clock" title={fillsStatus === 'not-configured' ? 'Fill history off' : 'No fills in this view'} />;
  return <div className={s.fillsList}>
    <div className={s.fillsHead}><span>APR</span><span>{unit() === 'blocks' ? 'Maturity · blk' : 'Maturity'}</span><span>Size</span><span>{unit() === 'blocks' ? 'Age · blk' : 'Age'}</span></div>
    {fills.slice(0, 120).map(x => <div key={x.id} className={`${s.fillRow} ${x.kind === 'new' ? s.fillNew : s.fillResale}`} style={{ opacity: inSel(x.d) ? 1 : 0.55 }} title={`${x.kind === 'new' ? 'New loan' : x.kind === 'shares' ? 'Shares' : 'Resale'} · ${x.via === 'offer' ? 'matched a lend offer' : 'wallet lender'} · ${num(x.d, 0, 0)} blocks to maturity at the fill`}>
      <span>{pct(x.yield)}</span><span>{bookDur(x.d)}</span><span>{compact(x.cost)}</span><span className={s.dim}>{unit() === 'blocks' ? bookDur(Math.max(0, st.height - x.h)) : ago(Math.max(1, st.height - x.h))}</span>
    </div>)}
  </div>;
}

function Orders({ tab, setTab, sort, setSort, asksRes, offersRes, st, sel, follow, onAsk, onBid, onFund }) {
  const asks = asksRes.items;
  const bids = offersRes.items;
  const activeRes = tab === 'asks' ? asksRes : offersRes;

  return <>
    <div className={s.panelHead}>
      <Seg size="sm" label="Side" value={tab} onChange={setTab} options={[['asks', `Asks · ${asksRes.total}`], ['bids', `Bids · ${offersRes.total}`]]} />
      {follow && <Tag tone="ask">Following the maturity</Tag>}
      {activeRes.pendingLeftOut > 0 && <Tag tone="warn">+{activeRes.pendingLeftOut} pending hidden</Tag>}
      <span className={s.grow} />
      <Seg size="sm" label="Sort" value={sort} onChange={setSort} options={[['apr', 'APR'], ['maturity', 'Maturity'], ['size', 'Size']]} />
    </div>
    <div className={s.tableWrap} style={{ maxHeight: 440, overflowY: 'auto' }}>
      {tab === 'asks' ? <table className={s.table}><thead><tr><th>Listing</th><th className={s.r}>APR now</th><th><Label tip={ASK_CURVE_HELP}>Curve</Label></th><th className={`${s.r} ${s.colOpt}`}><Label tip="Price per 100 of face: 97 means you pay 97 now for 100 at maturity.">Price</Label></th><th className={s.r}>Size</th><th className={s.r}>{unit() === 'blocks' ? 'Matures · blk' : 'Matures'}</th><th><Label tip="Oracle-counted cover against the full repayment. The tick marks the liquidation ratio; amber marks a guard.">Cover</Label></th><th /></tr></thead><tbody>
        {asks.map(a => {
          const x = askInfo(a, st);
          const buyback = !!a.borrowedByMe && a.kind !== 'order' && !a.owner;
          return <tr key={a.id} className={`${x.usable ? '' : s.rowPaused} ${sel?.id === a.id ? s.sel : ''}`} onClick={() => onAsk(a.id)}>
            <td><div className={s.typeCell}><BondMark kind={a.kind} size={28} bond={x.bond} order={a.kind === 'order' ? a : null} units={a.units} count={shareCount(a)} oracle={st.oracle.price} /><span>{KIND[a.kind]} <span className={`${s.mono} ${s.dim}`}>{a.id.slice(0, 6)}</span>{buyback && <> <Tag tone="bid">Your loan</Tag></>}<small>{pricingName(a)}{a.pending ? ' · pending' : ''}</small></span></div></td>
            <td className={`${s.r} ${s.mono} ${s.bid}`}>{pct(x.q?.yield)}{a.pricing === 'window' && <small className={s.dim}> max</small>}</td>
            <td><AskSpark ask={a} h={st.height} w={56} /></td>
            <td className={`${s.r} ${s.mono} ${s.colOpt}`}>{x.q ? num(x.q.pct, 2) : '—'}</td>
            <td className={`${s.r} ${s.mono}`}>{x.q ? amt(x.q.cost, a.market) : '—'}</td>
            <td className={`${s.r} ${s.mono}`}>{a.pricing === 'window' && a.window ? `${bookDur(a.window.min)}–${bookDur(a.window.max)}` : a.mode === 'term' ? <><span className={s.dur} title={durBoth(x.q?.d || a.duration)}>{bookDur(x.q?.d || a.duration)}</span> from fill</> : x.q ? <><When h={st.height + x.q.d} /> <span className={s.dim}>· {bookDur(x.q.d)}</span></> : '—'}</td>
            <td><Cover value={x.cov} ratio={x.bond?.ratio} guard={x.guard?.ratio} compact /></td>
            <td className={s.r}>{a.owner ? <Tag tone="ask">Yours</Tag> : x.usable ? <Button size="sm" variant={buyback ? 'bid' : 'ghost'} onClick={e => { e.stopPropagation(); onFund(a); }}>{a.kind === 'order' ? 'Fund' : buyback ? 'Buy back' : 'Buy'}</Button> : <Tag tone="warn">{x.reason}</Tag>}</td>
          </tr>;
        })}
      </tbody></table> : <table className={s.table}><thead><tr><th>Offer</th><th className={s.r}><Label tip="The floor under the whole curve. Indexers rank offers by it.">Min APR</Label></th><th>Curve</th><th className={s.r}>Capital</th><th className={s.r}>{unit() === 'blocks' ? 'Maturities · blk' : 'Maturities'}</th><th className={s.r}>Floor</th><th /></tr></thead><tbody>
        {bids.map(o => {
          const x = offerInfo(o);
          return <tr key={o.id} className={`${x.usable ? '' : s.rowPaused} ${sel?.id === o.id ? s.sel : ''}`} onClick={() => onBid(o.id)}>
            <td><div className={s.typeCell}><OfferMark size={26} market={o.market} /><span><span className={s.mono}>{o.id.slice(0, 6)}</span>{o.legacy && <> <Tag tone="warn" title="Pre-upgrade LendOffer contract">Legacy</Tag></>}<small>{o.delivery === 'unit' ? 'Bond units' : 'Into shares'}{o.owner ? ' · yours' : ''}{o.pending ? ' · pending' : ''}</small></span></div></td>
            <td className={`${s.r} ${s.mono} ${s.bid}`}>{pct(o.minYield)}</td>
            <td><Spark points={o.points} w={56} /></td>
            <td className={`${s.r} ${s.mono}`}>{amt(o.capital, o.market)}</td>
            <td className={`${s.r} ${s.mono}`}>{bookDur(o.minBlocks)}–{bookDur(o.maxBlocks)}</td>
            <td className={`${s.r} ${s.mono}`}>{o.floor}%</td>
            <td className={s.r}>{o.owner ? <Tag tone="ask">Yours</Tag> : x.usable ? <Link className={`${s.btn} ${s.btn_ghost} ${s.btnSm}`} to={`${ROOT}/offer?id=${o.id}`} onClick={e => e.stopPropagation()}>Open</Link> : <Tag tone="warn">{x.reason}</Tag>}</td>
          </tr>;
        })}
      </tbody></table>}
      {(tab === 'asks' ? asks : bids).length === 0 && <Empty title="Nothing matches these filters" />}
      {activeRes.next && <div style={{ padding: '10px 16px', textAlign: 'center' }}><Button size="sm" variant="ghost" onClick={activeRes.loadMore} disabled={activeRes.loading}>{activeRes.loading ? 'Loading…' : 'Load more'}</Button></div>}
    </div>
  </>;
}
