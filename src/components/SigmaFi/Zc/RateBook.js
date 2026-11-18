import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import Chart, { niceDomain } from './Chart';
import { rateBook, bookAt, bookIn, fillsFor, bandFor, askInfo } from './market';
import { DAY, MIN_COVER, DEFAULT_COVER, MIN_MATURITY, offerYieldAt, askQuote, lineAt } from './math';
import { BondMark, Button, Check, Coin, Cover, Icon, Seg, Tag, Tip, Empty, Label, When, Dur } from './ui';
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

export default function RateBook({ st, modeSwitch }) {
  const market = st.market;
  const [coverage, setCoverage] = useState(DEFAULT_COVER);
  const [kind, setKind] = useState('all');
  const [matchable, setMatchable] = useState(true);
  const [grid, setGrid] = useState(false);
  const [mode, setMode] = useState('upto');
  const [T, setT] = useState(30 * DAY);
  const [view, setView] = useState('curve');
  const [showFills, setShowFills] = useState(true);
  const [showOffers, setShowOffers] = useState(false);
  const [follow, setFollow] = useState(false);
  const [filters, setFilters] = useState(false);
  const [sel, setSel] = useState(null);
  const [fund, setFund] = useState(null);
  const filterRef = useRef(null);
  useEffect(() => {
    if (!filters) return;
    const click = e => { if (!filterRef.current?.contains(e.target)) setFilters(false); };
    const key = e => { if (e.key === 'Escape') setFilters(false); };
    document.addEventListener('mousedown', click); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key); };
  }, [filters]);
  useEffect(() => { setSel(null); }, [market]);

  const upto = mode === 'upto';
  const f = { coverage: Math.max(MIN_COVER, coverage), kind, matchable, grid };
  const rb = useMemo(() => rateBook(st, market, f), [st.revision, st.height, st.oracle.age, market, f.coverage, kind, matchable, grid]);
  const book = useMemo(() => (upto ? bookIn(rb, st, MIN_MATURITY, T) : bookAt(rb, st, T)), [rb, T, upto]);
  const fills = useMemo(() => fillsFor(st, market, f, 7200), [st.revision, market, kind]);
  const W = bandFor(T);
  const inSel = d => (upto ? d >= MIN_MATURITY && d <= T : Math.abs(d - T) <= W);
  const where = upto ? `≤ ${days(T)}` : days(T);
  const filterCount = Number(grid) + Number(follow) + Number(showOffers) + Number(!showFills);

  // The selection lives by id, so a fill or a market switch quietly closes it.
  const selAsk = sel?.type === 'ask' ? st.asks.find(a => a.id === sel.id) : null;
  const selBid = sel?.type === 'bid' ? st.offers.find(o => o.id === sel.id) : null;
  useEffect(() => { if (sel && !selAsk && !selBid) setSel(null); }, [st.revision]);
  const pickAsk = id => setSel(sel?.type === 'ask' && sel.id === id ? null : { type: 'ask', id });
  const pickBid = id => setSel(sel?.type === 'bid' && sel.id === id ? null : { type: 'bid', id });
  const chooseMode = v => { setMode(v); };

  return <>
    <Toolbar>
      {modeSwitch}
      <span className={s.toolSep} />
      <div className={s.toolGroup}><Label tip={MATURITY_HELP}>Maturity</Label>
        <Seg size="sm" label="Maturity selection" value={mode} onChange={chooseMode} options={[['upto', 'Up to', 'Every maturity from 1 day up to this one'], ['near', 'Around', 'Orders near one maturity']]} />
        <div className={s.chips} role="group" aria-label="Maturity">{TENORS.map(d => <button key={d} aria-pressed={T === d * DAY} onClick={() => setT(d * DAY)} title={`${upto ? '1 day to ' : 'Around '}${num(d * DAY, 0, 0)} blocks (~${d} days)`}>{chipLabel(d, upto)}</button>)}</div>
      </div>
      <label className={s.toolGroup}>Cover ≥<select value={f.coverage} onChange={e => setCoverage(+e.target.value)} aria-label="Minimum cover">{COVERS.map(c => <option key={c} value={c}>{c}%</option>)}</select></label>
      <label className={s.toolGroup}>Source<select value={kind} onChange={e => setKind(e.target.value)} aria-label="Source"><option value="all">New loans + resale</option><option value="new">New loans</option><option value="resale">Resale</option><option value="shares">Shares only</option></select></label>
      <Check checked={matchable} onChange={setMatchable}>Matchable only <Tip text="Hide orders that cannot trade right now: a paused guard, a stale oracle, a bond under its own ratio, or an unverified origin. Bids must accept the cover shown." /></Check>
      <div className={s.menuWrap} ref={filterRef}>
        <button className={s.filterBtn} aria-expanded={filters} onClick={() => setFilters(!filters)}><Icon name="filter" size={14} />Filters{filterCount > 0 && <b>{filterCount}</b>}</button>
        {filters && <div className={s.filterPop} role="dialog" aria-label="More filters">
          <Check checked={grid} onChange={setGrid}><span>Grid maturities only<small>Fixed maturities on the 30-day grid, and windows that can pick one.</small></span></Check>
          <Check checked={follow} onChange={setFollow}><span>Tables follow the maturity<small>Show only asks and bids inside {upto ? `${days(MIN_MATURITY)} – ${days(T)}` : `${days(T)} ± ${days(W)}`}.</small></span></Check>
          <Check checked={showFills} onChange={setShowFills}><span>Fills on the curve<small>The last ten days of fills, fading with age.</small></span></Check>
          <Check checked={showOffers} onChange={setShowOffers}><span>Every bid curve<small>Draw each lend offer, not just the best.</small></span></Check>
          <div className={s.row}><Button size="sm" variant="quiet" onClick={() => { setGrid(false); setFollow(false); setShowFills(true); setShowOffers(false); setCoverage(DEFAULT_COVER); setKind('all'); setMatchable(true); }}>Reset all</Button><span className={s.spacer} /><Button size="sm" variant="ghost" onClick={() => setFilters(false)}>Done</Button></div>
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
        {view === 'curve' ? <CurveView rb={rb} st={st} T={T} upto={upto} setT={setT} fills={fills} showFills={showFills} showOffers={showOffers} onAsk={pickAsk} selId={sel?.type === 'ask' ? sel.id : null} /> : <HistoryView fills={fills} st={st} inSel={inSel} where={where} />}
        <div className={s.chartFoot}>
          {view === 'curve' ? <div className={s.legend}>
            <span><i style={{ background: BID }} />Best bid</span><span><i style={{ background: ASK }} />Best ask</span><span><i className={s.dot} style={{ background: ASK }} />Asks · click to open</span>
            <Check checked={showFills} onChange={setShowFills}>Fills · 10d</Check>
            <Check checked={showOffers} onChange={setShowOffers}>Every bid curve</Check>
          </div> : <div className={s.legend}><span><i className={s.dot} style={{ background: BID }} />New loans</span><span><i className={s.dot} style={{ background: ASK }} />Resale</span><span><i style={{ background: 'var(--zc-paper)' }} />{where} average</span></div>}
          <Tip text="The curves read the best bids by minimum APR and the best asks by APR now. Click the chart to move the maturity; +/− zoom, drag to pan when zoomed."><span>Curves from {rb.searched.bids} of {rb.searched.bidTotal} bids · {rb.searched.asks} of {rb.searched.askTotal} asks</span></Tip>
        </div>
      </section>

      <section className={`${s.panel} ${s.tBook}`}>
        <div className={s.panelHead}><h2>Order book <Tip text={MATCH_HELP} /></h2><span className={s.grow} /><span className={s.dim}>{upto ? `${days(MIN_MATURITY)} – ${days(T)}` : `${days(T)} ± ${days(book.band)}`}</span></div>
        <Book book={book} market={market} upto={upto} sel={sel} onAsk={r => pickAsk(r.a.id)} onBid={r => pickBid(r.o.id)} />
      </section>

      <section className={`${s.panel} ${s.tOrders}`}>
        <Orders rb={rb} st={st} sel={sel} filter={follow ? { inSel, upto, T } : null} onAsk={pickAsk} onBid={pickBid} onFund={a => setFund(a)} />
      </section>

      <section className={`${s.panel} ${s.tFills}`}>
        <div className={s.panelHead}><h2>Last fills <Tip text="Fills in this market over the last ten days. APR is fixed at the fill. Mint: new loans; lavender: resale and shares." /></h2><span className={s.grow} /><span className={s.dim}>{fills.length}</span></div>
        <Fills fills={fills} st={st} inSel={inSel} />
      </section>

      <aside className={`${s.tSide} ${sel ? s.drawer : ''}`} aria-label="Order sidebar">
        {selAsk ? <AskPanel key={selAsk.id} ask={selAsk} st={st} rb={rb} onClose={() => setSel(null)} onFund={() => setFund(selAsk)} />
          : selBid ? <BidPanel key={selBid.id} offer={selBid} st={st} T={T} range={upto} onClose={() => setSel(null)} />
            : <PlaceOrder st={st} rb={rb} />}
      </aside>
    </div>
    {fund && <FundAsk ask={fund} st={st} onClose={() => setFund(null)} />}
  </>;
}

function CurveView({ rb, st, T, upto, setT, fills, showFills, showOffers, onAsk, selId }) {
  const maxD = rb.domain[1] / DAY;
  const toPts = line => line.map(p => ({ x: p.d / DAY, y: p.y == null ? null : p.y / 100 }));
  const layers = useMemo(() => {
    const bid = toPts(rb.bidLine), ask = toPts(rb.askLine);
    const askOnBid = rb.bidLine.map(p => ({ x: p.d / DAY, y: (() => { const v = lineAt(rb.askLine, p.d); return v == null ? null : v / 100; })() }));
    const W = bandFor(T);
    const out = [
      upto ? { type: 'band', x0: 0, x1: T / DAY, color: 'var(--zc-ask)', opacity: 0.045, key: 'band' } : { type: 'band', x0: (T - W) / DAY, x1: (T + W) / DAY, color: 'var(--zc-ask)', opacity: 0.06, key: 'band' },
      { type: 'cross', upper: askOnBid, lower: bid, color: 'var(--zc-warn)', opacity: 0.16, key: 'crossed' },
    ];
    if (showOffers) rb.bids.forEach(x => out.push({ type: 'line', key: `o${x.o.id}`, color: BID, width: 1, opacity: x.ok ? 0.22 : 0.1, points: Array.from({ length: 48 }, (_, i) => { const d = rb.domain[1] * i / 47; const y = offerYieldAt(x.o, d); return { x: d / DAY, y: y == null ? null : y / 100 }; }) }));
    rb.asks.filter(x => x.a.pricing === 'window').forEach(x => out.push({ type: 'line', key: `w${x.a.id}`, color: ASK, width: 1.25, dash: '4 3', opacity: 0.45, points: Array.from({ length: 24 }, (_, i) => { const d = x.a.window.min + (x.a.window.max - x.a.window.min) * i / 23; const q = askQuote(x.a, st.height, d); return { x: d / DAY, y: q ? q.yield / 100 : null }; }) }));
    if (showFills) out.push({ type: 'dots', key: 'fills', points: fills.map(fl => ({ x: fl.d / DAY, y: fl.yield / 100, r: 2.4, color: 'var(--zc-fill)', opacity: Math.max(0.12, 0.55 - (st.height - fl.h) / 7200 * 0.45) })) });
    out.push({ type: 'line', key: 'bidLine', points: bid, color: BID, width: 2.4 });
    out.push({ type: 'line', key: 'askLine', points: ask, color: ASK, width: 2.4 });
    out.push({ type: 'dots', key: 'asks', onPoint: p => onAsk(p.id), points: rb.quotes.filter(q => !q.window).map(q => ({ id: q.id, x: q.d / DAY, y: q.yield / 100, r: q.id === selId ? 6 : 3.8, color: q.id === selId ? 'var(--zc-paper)' : ASK, stroke: q.id === selId ? ASK : undefined, hollow: q.ok === false && q.id !== selId, opacity: q.ok === false ? 0.6 : 0.85, title: `${pct(q.yield)} · ${days(q.d)} · click to open` })) });
    out.push({ type: 'vline', key: 'T', x: T / DAY, color: 'var(--zc-ask)', dash: '2 4', opacity: 0.8, label: upto ? `≤ ${days(T)}` : days(T) });
    return out;
  }, [rb, T, upto, showFills, showOffers, fills, selId, st.unit]);
  const ys = [...rb.bidLine.map(p => p.y), ...rb.quotes.map(q => q.yield), ...(showFills ? fills.map(x => x.yield) : [])].filter(v => v != null).map(v => v / 100);
  const yd = niceDomain(ys, 0.1, true);
  const hover = xv => {
    const d = Math.round(xv * DAY);
    const bid = lineAt(rb.bidLine, d), ask = lineAt(rb.askLine, d);
    return { marks: [{ y: bid == null ? null : bid / 100, color: BID }, { y: ask == null ? null : ask / 100, color: ASK }],
      body: <><header>{days(d)} to maturity <span className={s.dim}>· {dateAt(st.height + d)}</span></header><div><span>Best bid</span><b className={s.bid}>{pct(bid)}</b></div><div><span>Best ask</span><b className={s.ask}>{pct(ask)}</b></div><div><span>Spread</span><b>{bid != null && ask != null ? bp(bid - ask) : '—'}</b></div></> };
  };
  return <div style={{ padding: '10px 8px 4px 0' }}>
    {rb.asks.length + rb.bids.length === 0 ? <Empty icon="curve" title="Nothing matches these filters" /> :
      <Chart height={360} label="Best bid and ask APR by maturity" x={{ domain: [0, maxD], format: axisDays, ticks: [0, 30, 60, 90, 120, 180, 270, 365, 540, 730].filter(v => v <= maxD) }}
        y={{ domain: yd, format: v => `${num(v, 1, 0)}%` }} layers={layers} hover={hover} onPick={xv => setT(Math.max(DAY, Math.round(xv) * DAY))} />}
  </div>;
}

function HistoryView({ fills, st, inSel, where }) {
  const span = 7200, buckets = 30;
  const layers = useMemo(() => {
    const step = span / buckets;
    const bars = [], avg = [];
    for (let i = 0; i < buckets; i++) {
      const lo = st.height - span + i * step, hi = lo + step;
      const inB = fills.filter(x => x.h > lo && x.h <= hi);
      const v = inB.reduce((n, x) => n + x.cost, 0);
      bars.push({ x: (lo + step / 2 - st.height) / 720, w: step / 720, v });
      const t = inB.filter(x => inSel(x.d)), tv = t.reduce((n, x) => n + x.cost, 0);
      avg.push({ x: (lo + step / 2 - st.height) / 720, y: tv ? t.reduce((n, x) => n + x.cost * x.yield, 0) / tv / 100 : null });
    }
    const max = Math.max(...fills.map(x => x.cost), 1);
    return [
      { type: 'bars', key: 'vol', points: bars, color: 'var(--zc-muted)', opacity: 0.28, frac: 0.2 },
      { type: 'dots', key: 'fills', points: fills.map(x => ({ x: (x.h - st.height) / 720, y: x.yield / 100, r: 2 + Math.sqrt(x.cost / max) * 5, color: x.kind === 'new' ? BID : ASK, opacity: inSel(x.d) ? 0.9 : 0.3 })) },
      { type: 'line', key: 'avg', points: avg, color: 'var(--zc-paper)', width: 2 },
    ];
  }, [fills, st.height, where]);
  const yd = niceDomain(fills.map(x => x.yield / 100), 0.15, true);
  const hover = xv => {
    const h = st.height + xv * 720, near = fills.filter(x => Math.abs(x.h - h) < 120);
    const v = near.reduce((n, x) => n + x.cost, 0);
    return { body: <><header>{ago(Math.max(1, Math.round(st.height - h)))} ago</header><div><span>Fills</span><b>{near.length}</b></div><div><span>Avg APR</span><b>{near.length ? pct(near.reduce((n, x) => n + x.cost * x.yield, 0) / v) : '—'}</b></div></> };
  };
  return <div style={{ padding: '10px 8px 4px 0' }}>
    {fills.length ? <Chart height={360} label="Fill APRs over the last ten days" x={{ domain: [-span / 720, 0], format: v => (v === 0 ? 'now' : unit() === 'blocks' ? `−${blocksShort(-v * DAY)}` : `−${Math.round(-v)}d`) }} y={{ domain: yd, format: v => `${num(v, 1, 0)}%` }} layers={layers} hover={hover} /> : <Empty icon="chart" title="No fills yet" />}
  </div>;
}

/* Book cells are narrow: in blocks mode drop the unit (the header carries it) and shorten to k. */
const bookDur = d => { if (unit() !== 'blocks') return days(d); const b = Math.round(d); return b < 1000 ? num(b, 0, 0) : `${num(b / 1000, b < 1e5 ? 1 : 0, 0)}k`; };

function Book({ book, market, upto, sel, onAsk, onBid }) {
  const max = Math.max(1, ...book.asks.map(r => r.size), ...book.bids.map(r => r.size));
  const row = (r, side, onClick) => {
    const id = r.a?.id || r.o.id, on = sel?.id === id;
    return <button key={id} className={`${s.bookRow} ${side === 'ask' ? s.bookRowAsk : s.bookRowBid} ${r.ok ? '' : s.bookRowPaused} ${on ? s.sel : ''}`} onClick={() => onClick(r)} aria-pressed={on}
      title={r.reason || (side === 'ask' ? `${KIND[r.a.kind]} · ${pct(r.y)} · ${days(r.q.d)} · cover ${Math.round(r.cov)}% · click to open` : `Lend offer · floor ${r.o.floor}% · ${days(r.o.minBlocks)}–${days(r.o.maxBlocks)} · click to open`)}>
      <i style={{ width: `${Math.max(3, r.size / max * 100)}%` }} />
      <span>{pct(r.y)}</span><span>{compact(r.size)}</span><span className={s.dim}>{side === 'ask' ? (r.a.pricing === 'window' ? `≤${bookDur(r.q.d)}` : bookDur(r.q.d)) : upto ? `${bookDur(r.range[0])}–${bookDur(r.range[1])}` : `≤${bookDur(r.o.maxBlocks)}`}</span>
    </button>;
  };
  return <div className={s.book}>
    <div className={s.bookHead}><span>APR</span><span>Size {market}</span><span>{unit() === 'blocks' ? 'Maturity · blk' : 'Maturity'}</span></div>
    <div className={`${s.bookSide} ${s.bookSideAsks}`}>{book.asks.length ? [...book.asks].reverse().map(r => row(r, 'ask', onAsk)) : <div className={s.bookEmpty}>No asks {upto ? 'in this range' : 'near this maturity'}</div>}</div>
    <div className={s.bookMid}><span><small>Spread </small><strong className={book.spread != null && book.spread <= 0 ? s.warn : ''}>{book.spread == null ? '—' : bp(book.spread)}</strong></span><small>{book.asks.filter(r => r.ok).length} asks · {book.bids.filter(r => r.ok).length} bids</small></div>
    <div className={s.bookSide}>{book.bids.length ? book.bids.map(r => row(r, 'bid', onBid)) : <div className={s.bookEmpty}>No bids cover {upto ? 'this range' : 'this maturity'}</div>}</div>
    <div className={s.bookFoot}><span>APR ↑ · price ↓</span><Tip text="Bars show each order’s own size against the largest on its side, not cumulative depth. One bid’s capital can compete at many maturities. Click a row to open it in the sidebar." /></div>
  </div>;
}

function Fills({ fills, st, inSel }) {
  if (!fills.length) return <Empty icon="clock" title="No fills in this view" />;
  return <div className={s.fillsList}>
    <div className={s.fillsHead}><span>APR</span><span>{unit() === 'blocks' ? 'Maturity · blk' : 'Maturity'}</span><span>Size</span><span>{unit() === 'blocks' ? 'Age · blk' : 'Age'}</span></div>
    {fills.slice(0, 120).map(x => <div key={x.id} className={`${s.fillRow} ${x.kind === 'new' ? s.fillNew : s.fillResale}`} style={{ opacity: inSel(x.d) ? 1 : 0.55 }} title={`${x.kind === 'new' ? 'New loan' : x.kind === 'shares' ? 'Shares' : 'Resale'} · ${x.via === 'offer' ? 'matched a lend offer' : 'wallet lender'} · ${num(x.d, 0, 0)} blocks to maturity at the fill`}>
      <span>{pct(x.yield)}</span><span>{bookDur(x.d)}</span><span>{compact(x.cost)}</span><span className={s.dim}>{unit() === 'blocks' ? bookDur(st.height - x.h) : ago(st.height - x.h)}</span>
    </div>)}
  </div>;
}

function Orders({ rb, st, sel, filter, onAsk, onBid, onFund }) {
  const [tab, setTab] = useState('asks');
  const [sort, setSort] = useState('yield');
  const keepAsk = x => !filter || (x.a.pricing === 'window' ? (filter.upto ? x.a.window.min <= filter.T : filter.inSel(x.a.window.min) || filter.inSel(x.a.window.max) || (x.a.window.min <= filter.T && x.a.window.max >= filter.T)) : filter.inSel(x.q.d));
  const keepBid = x => !filter || (filter.upto ? x.o.minBlocks <= filter.T : x.o.minBlocks <= filter.T && x.o.maxBlocks >= filter.T);
  const asks = rb.asks.filter(keepAsk).sort((a, b) => sort === 'tenor' ? a.q.d - b.q.d : sort === 'size' ? b.q.cost - a.q.cost : b.q.yield - a.q.yield);
  const bids = rb.bids.filter(keepBid).sort((a, b) => sort === 'size' ? b.o.capital - a.o.capital : sort === 'tenor' ? a.o.maxBlocks - b.o.maxBlocks : a.o.minYield - b.o.minYield);
  return <>
    <div className={s.panelHead}>
      <Seg size="sm" label="Side" value={tab} onChange={setTab} options={[['asks', `Asks · ${asks.length}`], ['bids', `Bids · ${bids.length}`]]} />
      {filter && <Tag tone="ask">Following the maturity</Tag>}
      <span className={s.grow} />
      <Seg size="sm" label="Sort" value={sort} onChange={setSort} options={[['yield', 'APR'], ['tenor', 'Maturity'], ['size', 'Size']]} />
    </div>
    <div className={s.tableWrap} style={{ maxHeight: 440, overflowY: 'auto' }}>
      {tab === 'asks' ? <table className={s.table}><thead><tr><th>Listing</th><th className={s.r}>APR now</th><th><Label tip={ASK_CURVE_HELP}>Curve</Label></th><th className={`${s.r} ${s.colOpt}`}><Label tip="Price per 100 of face: 97 means you pay 97 now for 100 at maturity.">Price</Label></th><th className={s.r}>Size</th><th className={s.r}>{unit() === 'blocks' ? 'Matures · blk' : 'Matures'}</th><th><Label tip="Oracle-counted cover against the full repayment. The tick marks the liquidation ratio; amber marks a guard.">Cover</Label></th><th /></tr></thead><tbody>
        {asks.map(x => <tr key={x.a.id} className={`${x.ok ? '' : s.rowPaused} ${sel?.id === x.a.id ? s.sel : ''}`} onClick={() => onAsk(x.a.id)}>
          <td><div className={s.typeCell}><BondMark kind={x.a.kind} size={28} bond={x.bond} order={x.a.kind === 'order' ? x.a : null} units={x.a.units} oracle={st.oracle.price} /><span>{KIND[x.a.kind]} <span className={`${s.mono} ${s.dim}`}>{x.a.id.slice(0, 6)}</span><small>{pricingName(x.a)}</small></span></div></td>
          <td className={`${s.r} ${s.mono} ${s.bid}`}>{pct(x.q.yield)}{x.a.pricing === 'window' && <small className={s.dim}> max</small>}</td>
          <td><AskSpark ask={x.a} h={st.height} w={56} /></td>
          <td className={`${s.r} ${s.mono} ${s.colOpt}`}>{num(x.q.pct, 2)}</td>
          <td className={`${s.r} ${s.mono}`}>{amt(x.q.cost, x.a.market)}</td>
          <td className={`${s.r} ${s.mono}`}>{x.a.pricing === 'window' ? `${bookDur(x.a.window.min)}–${bookDur(x.a.window.max)}` : x.a.mode === 'term' ? <><span className={s.dur} title={durBoth(x.q.d)}>{bookDur(x.q.d)}</span> from fill</> : <><When h={st.height + x.q.d} /> <span className={s.dim}>· {bookDur(x.q.d)}</span></>}</td>
          <td><Cover value={x.cov} ratio={x.bond.ratio} guard={x.guard?.ratio} compact /></td>
          <td className={s.r}>{x.a.owner ? <Tag tone="ask">Yours</Tag> : x.ok ? <Button size="sm" variant="ghost" onClick={e => { e.stopPropagation(); onFund(x.a); }}>{x.a.kind === 'order' ? 'Fund' : 'Buy'}</Button> : <Tag tone="warn">{x.reason}</Tag>}</td>
        </tr>)}
      </tbody></table> : <table className={s.table}><thead><tr><th>Offer</th><th className={s.r}><Label tip="The floor under the whole curve. Indexers rank offers by it.">Min APR</Label></th><th>Curve</th><th className={s.r}>Capital</th><th className={s.r}>{unit() === 'blocks' ? 'Maturities · blk' : 'Maturities'}</th><th className={s.r}>Floor</th><th /></tr></thead><tbody>
        {bids.map(x => <tr key={x.o.id} className={`${x.ok ? '' : s.rowPaused} ${sel?.id === x.o.id ? s.sel : ''}`} onClick={() => onBid(x.o.id)}>
          <td><div className={s.typeCell}><OfferMark size={26} market={x.o.market} /><span><span className={s.mono}>{x.o.id.slice(0, 6)}</span><small>{x.o.delivery === 'unit' ? 'Bond units' : 'Into shares'}{x.o.owner ? ' · yours' : ''}</small></span></div></td>
          <td className={`${s.r} ${s.mono} ${s.bid}`}>{pct(x.o.minYield)}</td>
          <td><Spark points={x.o.points} w={56} /></td>
          <td className={`${s.r} ${s.mono}`}>{amt(x.o.capital, x.o.market)}</td>
          <td className={`${s.r} ${s.mono}`}>{bookDur(x.o.minBlocks)}–{bookDur(x.o.maxBlocks)}</td>
          <td className={`${s.r} ${s.mono}`}>{x.o.floor}%</td>
          <td className={s.r}>{x.o.owner ? <Tag tone="ask">Yours</Tag> : x.ok ? <Link className={`${s.btn} ${s.btn_ghost} ${s.btnSm}`} to={`${ROOT}/offer?id=${x.o.id}`} onClick={e => e.stopPropagation()}>Open</Link> : <Tag tone="warn">{x.reason}</Tag>}</td>
        </tr>)}
      </tbody></table>}
      {(tab === 'asks' ? asks : bids).length === 0 && <Empty title="Nothing matches these filters" />}
    </div>
  </>;
}
