/* The rate book's sidebar. With nothing selected it is an order ticket; selecting an ask or a bid
 * anywhere in the book opens it here first, with the quote, its APR path and its risk, before
 * the full terms page or the funding review. */
import React, { useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { useMatches, useOrderbook } from './store';
import { askInfo, bondOf, isBookRowRefreshingOnly, offerInfo } from './market';
import { DAY, MIN_MATURITY, coverage, liquidationPrice, offerYieldAt, askQuote, lineAt, shareCount, shareFrac } from './math';
import Chart, { niceDomain } from './Chart';
import { BondMark, Button, Coin, Cover, Icon, NumIn, Seg, Tabs, Tag, Tip, Dur, When, Label } from './ui';
import { pct, amt, amtU, days, num, short, compact, axisFromNow, axisDays, durLong, blocksShort, unit } from './format';
import { Callout, LotItems } from './modals';
import { KIND, OfferMark, pricingName, RATE_HELP } from './bits';
import { ROOT, useNav } from './Shell';
import s from './zc.module.css';

const BID = 'var(--zc-bid)', ASK = 'var(--zc-ask)';

function Row({ k, v, tip, tone }) {
  return <div><span>{tip ? <Label tip={tip}>{k}</Label> : k}</span><b className={tone ? s[tone] : ''}>{v}</b></div>;
}

/* ---------- Ask ---------- */
export function AskPanel({ ask, st, rb, onClose, onFund }) {
  const [tab, setTab] = useState('quote');
  const [shock, setShock] = useState(0);
  const info = askInfo(ask, st);
  const bond = bondOf(ask), m = ask.market, h = st.height, q = info.q;
  const kind = ask.kind === 'order' ? 'order' : ask.kind;
  const cov = info.cov;
  const oraclePrice = st.oracle.price;
  const lp = bond?.rule === 'oracle' ? liquidationPrice(bond.collateral, bond.repayment, m, bond.ratio) : null;
  const shocked = bond?.rule === 'oracle' && oraclePrice > 0 ? coverage(bond.collateral, bond.repayment, m, oraclePrice * (1 + shock / 100)) : null;
  const guard = info.guard;
  const mine = !!ask.owner;
  const buyback = !!ask.borrowedByMe && ask.kind !== 'order' && !mine;
  return <div className={s.sideCard} aria-label="Selected ask">
    <div className={s.sideHead}>
      <BondMark kind={kind} size={32} bond={bond} order={ask.kind === 'order' ? ask : null} units={ask.units} count={shareCount(ask)} oracle={oraclePrice} />
      <span><strong>{KIND[ask.kind]} · {m}</strong><small>{pricingName(ask)} · {short(ask.id)}</small></span>
      {buyback && <Tag tone="bid">Your loan</Tag>}
      <Tag tone={mine ? 'ask' : info.ok ? 'bid' : 'warn'}>{ask.pending ? 'Pending' : mine ? 'Yours' : info.ok ? 'Tradable' : info.reason}</Tag>
      <button className={s.iconBtn} onClick={onClose} aria-label="Close and show the order ticket" title="Back to the order ticket"><Icon name="close" size={15} /></button>
    </div>
    <Tabs label="Ask detail" value={tab} onChange={setTab} options={[['quote', 'Quote'], ['path', 'APR path'], ['risk', <>Risk{!info.ok && <span style={{ display: 'inline-block', width: 5, height: 5, borderRadius: '50%', background: 'var(--zc-warn)', marginLeft: 5, verticalAlign: 2 }} />}</>]]} />
    {tab === 'quote' && <>
      <div className={s.sideNumbers}>
        <div><span><Label tip={RATE_HELP}>{ask.pricing === 'window' ? 'Best APR' : 'APR now'}</Label></span><strong className={s.bid}>{pct(q?.yield)}</strong><small>{q && q.cost > 0 ? `${num(((q.face / q.cost) - 1) * 100, 2)}% over the term` : '—'}</small></div>
        <div><span>{ask.kind === 'order' ? 'Fund now' : 'Pay now'}</span><strong>{q ? compact(q.cost) : '—'}<small>{m}</small></strong><small>{q ? `${num(q.pct, 2)}% of face` : ''}</small></div>
      </div>
      <div className={s.sideRows}>
        <Row k="Claim if repaid" v={q ? amtU(q.face, m) : '—'} />
        <Row k="Gain before fees" v={q ? amtU(q.face - q.cost, m) : '—'} tone="bid" />
        <Row k="Matures" v={ask.pricing === 'window' ? <>{days(ask.window.min)}–{days(ask.window.max)} · variable</> : ask.kind === 'order' && ask.mode === 'term' ? <><Dur b={ask.duration} /> after the fill</> : <><When h={h + (q?.d || 0)} /> · <Dur b={q?.d || 0} /></>} tip="When the borrower repays. A window order lets the lender pick inside its window; a term order counts from the block it fills." />
        {ask.kind === 'shares' && <Row k="Lot" v={`${num(shareFrac(ask) * 100, 2, 0)} shares`} />}
        {ask.kind === 'order' && <Row k="Fee reserve" v="0.05 ERG, returned" tip="A lender locks 0.05 ERG with the bond to pay for a liquidation if needed. It comes back at settlement." />}
      </div>
      <button className={s.sideSafety} onClick={() => setTab('risk')}><Icon name="shield" size={14} /><span>{bond?.rule === 'oracle' ? `${cov != null ? Math.round(cov) : '—'}% cover · liquidates under ${bond.ratio}%` : 'Maturity rule · no early trigger'}</span><strong className={info.ok ? s.bid : s.warn}>{!info.ok ? 'Paused' : guard ? 'Guard passing' : 'Unguarded'}</strong></button>
    </>}
    {tab === 'path' && <AskPath ask={ask} st={st} rb={rb} />}
    {tab === 'risk' && <>
      <div className={s.sideRows}>
        <Row k="Cover now" v={bond?.rule === 'oracle' ? <Cover value={cov} ratio={bond.ratio} guard={guard?.ratio} /> : 'Maturity rule'} tip="ERG at the oracle price plus SigUSD at $1, against the full repayment. Other collateral is locked and recovered but not counted." />
        <Row k="Liquidates if" v={!lp ? 'Unpaid at maturity' : lp.price == null ? (lp.dir === 'never' ? 'Price cannot trigger it' : 'Now') : `ERG ${lp.dir === 'below' ? '<' : '>'} $${num(lp.price, 3)}`} />
        {lp?.price && oraclePrice > 0 ? <Row k="Distance" v={`${num(Math.abs(oraclePrice / lp.price - 1) * 100, 1)}%`} tone={Math.abs(oraclePrice / lp.price - 1) < 0.1 ? 'warn' : null} /> : null}
        <Row k={ask.kind === 'order' ? 'Fill guard' : 'Sale guard'} v={guard ? `≥ ${guard.ratio}% · oracle ≤ ${guard.age} blocks` : 'None'} tip="Enforced by the contract: no trade can start while cover is under the guard or the oracle is older than its limit. It protects entry only; later price moves can still liquidate the bond." />
        <Row k="Oracle age" v={`${st.oracle.age} / ${bond?.oracleAge ?? 60} blocks`} tone={st.oracle.age > (bond?.oracleAge ?? 60) ? 'warn' : null} />
        <Row k="Recovery" v={bond?.vault ? (bond.vault === 'selective' ? 'Selective shares vault' : 'Dutch auction vault') : 'Collateral in kind'} />
      </div>
      {bond?.rule === 'oracle' && oraclePrice > 0 && <label className={s.sideShock}><div><span>ERG price shock</span><b className={s.mono}>{shock > 0 ? '+' : ''}{shock}% · ${num(oraclePrice * (1 + shock / 100), 2)}</b></div><input type="range" min={-50} max={50} step={5} value={shock} onChange={e => setShock(+e.target.value)} aria-label="ERG price shock" /><div><span>Scenario cover</span><b className={shocked < bond.ratio ? s.bad : shocked < bond.ratio * 1.12 ? s.warn : s.bid}>{Math.round(shocked)}%{shocked < bond.ratio ? ' · liquidatable' : ''}</b></div></label>}
      {bond?.collateral && <LotItems items={[...(bond.collateral.erg > 0.0011 ? [{ ticker: 'ERG', name: 'Ergo', amount: bond.collateral.erg, decimals: 9 }] : []), ...(bond.collateral.usd ? [{ ticker: 'SigUSD', name: 'SigmaUSD', id: '03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04', amount: bond.collateral.usd, decimals: 2 }] : []), ...(bond.collateral.tokens || [])]} />}
    </>}
    <div className={s.sideActions}>
      {mine ? <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/portfolio`}>Manage in portfolio</Link>
        : <Button variant="bid" disabled={!info.usable} onClick={onFund}>{info.usable ? `${ask.kind === 'order' ? 'Fund' : buyback ? 'Buy back' : 'Buy'} ${q ? amtU(q.cost, m) : ''}` : info.reason}<Icon name="arrow" size={14} /></Button>}
      <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/bond?id=${ask.id}`} title="Full terms and verification" aria-label="Full terms and verification"><Icon name="external" size={15} /></Link>
    </div>
    <p className={s.sideNote}>{mine ? 'Your own listing. Cancel or reprice it from the portfolio.' : buyback ? 'This listing sells your own loan. Buy it back to extinguish the bond and unlock your collateral without repaying full face value.' : 'The next step shows the exact quote to review. Full terms adds verification and the collateral.'}</p>
  </div>;
}

/* APR if the ask is filled later, against today's best bid for the maturity left at each moment. */
function AskPath({ ask, st, rb }) {
  const h = st.height;
  const isWindow = ask.pricing === 'window';
  const bidLine = rb?.bidLine || [];
  const data = useMemo(() => {
    if (isWindow) {
      const xs = Array.from({ length: 41 }, (_, i) => ask.window.min + ((ask.window.max - ask.window.min) * i) / 40);
      return { xs, mine: xs.map(d => { const q = askQuote(ask, h, d); return { x: d / DAY, y: q ? q.yield / 100 : null }; }), bid: xs.map(d => { const b = lineAt(bidLine, d); return { x: d / DAY, y: b == null ? null : b / 100 }; }) };
    }
    const maturityAt = at => (ask.kind === 'order' ? (ask.mode === 'term' ? at + ask.duration : ask.maturity) : ask.bond?.maturity);
    const end = Math.max(h + 30, Math.min(ask.expiry - 1, (maturityAt(h) || ask.expiry) - 4));
    const xs = Array.from({ length: 49 }, (_, i) => h + ((end - h) * i) / 48);
    const mine = xs.map(at => { const q = askQuote(ask, at); return { x: (at - h) / DAY, y: q ? q.yield / 100 : null, at }; });
    const bid = xs.map(at => { const b = lineAt(bidLine, (maturityAt(at) || at) - at); return { x: (at - h) / DAY, y: b == null ? null : b / 100 }; });
    const cross = mine.findIndex((p, i) => p.y != null && bid[i].y != null && p.y >= bid[i].y);
    return { xs, mine, bid, cross: cross < 0 ? null : mine[cross], end };
  }, [ask.id, h, bidLine, isWindow]);
  const yd = niceDomain([...data.mine, ...data.bid].map(p => p.y), 0.18, true);
  const layers = [
    { type: 'cross', key: 'x', upper: data.mine, lower: data.bid, color: BID, opacity: 0.14 },
    { type: 'line', key: 'b', points: data.bid, color: BID, width: 1.5, dash: '5 4' },
    { type: 'line', key: 'm', points: data.mine, color: ASK, width: 2.3 },
    !isWindow && data.cross && { type: 'vline', key: 'c', x: data.cross.x, color: BID, label: data.cross.x === 0 ? 'now' : days(data.cross.at - h) },
  ];
  return <>
    <Chart height={168} zoom={false} margin={{ l: 38, r: 8 }} label={isWindow ? 'APR by the maturity the lender picks' : 'APR if filled later'} x={{ domain: [data.mine[0].x, data.mine[data.mine.length - 1].x], format: isWindow ? axisDays : axisFromNow }} y={{ domain: yd, format: v => `${num(v, 1, 0)}%` }} layers={layers}
      hover={xv => { const i = Math.round(((xv - data.mine[0].x) / ((data.mine[data.mine.length - 1].x - data.mine[0].x) || 1)) * (data.mine.length - 1)); const p = data.mine[Math.max(0, Math.min(data.mine.length - 1, i))], b = data.bid[Math.max(0, Math.min(data.bid.length - 1, i))]; return { body: <><header>{isWindow ? `${axisDays(p.x)} maturity` : p.x === 0 ? 'Filled now' : `Filled in ${axisDays(p.x)}`}</header><div><span>Buyer earns</span><b className={s.ask}>{p.y == null ? '—' : `${num(p.y, 2)}%`}</b></div><div><span>Best bid</span><b className={s.bid}>{b.y == null ? '—' : `${num(b.y, 2)}%`}</b></div></> }; }} />
    <div className={s.legend}><span><i style={{ background: ASK }} />{isWindow ? 'APR by maturity' : 'This ask'}</span><span><i style={{ background: BID }} />Best bid today</span></div>
    <p className={s.sideNote}>{isWindow ? 'A variable-maturity order pays the APR on its curve at the maturity the lender picks, capped at its ceiling.'
      : data.cross ? (data.cross.x === 0 ? 'Clears today’s best bid now: a lend offer can take it in the next batch.' : `Would clear today’s best bid in ${durLong(data.cross.at - h)} if bids stay as they are.`)
        : 'Does not reach today’s best bid before it expires. A wallet lender can still fund it at its quote.'} Your entry APR is set at the fill.</p>
  </>;
}

/* ---------- Bid ---------- */
export function BidPanel({ offer, st, T, range, onClose }) {
  const go = useNav();
  const info = offerInfo(offer);
  const m = offer.market, h = st.height;
  const { matches } = useMatches(st, offer.id);
  const buys = matches?.buys || [];
  const need = range
    ? (() => {
        const a0 = Math.max(MIN_MATURITY, offer.minBlocks), a1 = Math.min(T, offer.maxBlocks);
        if (a0 > a1) return null;
        let y = null;
        for (const d of [a0, a1, ...(offer.points || []).map(p => p.d).filter(d => d > a0 && d < a1)]) {
          const v = offerYieldAt(offer, d);
          if (v != null && (y == null || v < y)) y = v;
        }
        return y;
      })()
    : offerYieldAt(offer, T);

  const layers = useMemo(() => {
    const xs = Array.from({ length: 49 }, (_, i) => offer.minBlocks + ((offer.maxBlocks - offer.minBlocks) * i) / 48);
    return [
      { type: 'line', key: 'o', color: BID, width: 2.3, points: xs.map(d => ({ x: d / DAY, y: offerYieldAt(offer, d) / 100 })) },
      { type: 'dots', key: 't', points: buys.map(b => ({ d: Math.max(1, (b.maturity || h) - h), y: b.yieldBps })).filter(t => t.d >= offer.minBlocks && t.d <= offer.maxBlocks).map(t => ({ x: t.d / DAY, y: t.y / 100, r: 3.4, color: ASK, opacity: 0.85 })) },
    ];
  }, [offer.id, offer.minBlocks, offer.maxBlocks, offer.points, offer.minYield, buys, h]);
  const yd = niceDomain(layers.flatMap(L => L.points.map(p => p.y)), 0.2, true);
  return <div className={s.sideCard} aria-label="Selected bid">
    <div className={s.sideHead}>
      <OfferMark size={32} market={m} />
      <span><strong>Lend offer · {m}</strong><small>{offer.delivery === 'unit' ? 'Buys bond units' : `Delivers ${offer.delivery} shares`} · {short(offer.id)}</small></span>
      {offer.legacy && <Tag tone="warn" title="Pre-upgrade LendOffer contract">Legacy</Tag>}
      <Tag tone={offer.owner ? 'ask' : info.ok ? 'bid' : 'warn'}>{offer.pending ? 'Pending' : offer.owner ? 'Yours' : info.ok ? 'Bidding' : info.reason}</Tag>
      <button className={s.iconBtn} onClick={onClose} aria-label="Close and show the order ticket" title="Back to the order ticket"><Icon name="close" size={15} /></button>
    </div>
    {offer.legacy && <Callout tone="warn" icon="alert">
      {offer.owner
        ? 'Pre-upgrade LendOffer contract. Still matchable and cancellable; cancel and recreate it on the upgraded contract.'
        : 'Pre-upgrade LendOffer contract. Still viewable and matchable; the owner should cancel and recreate it on the upgraded contract.'}
    </Callout>}
    <div className={s.sideNumbers}>
      <div><span><Label tip="The least APR this offer accepts. Its curve rolls with time: a bond with 30 days left always meets the 30-day point.">{range ? `Accepts from, ≤ ${days(T)}` : `Accepts at ${days(T)}`}</Label></span><strong className={s.bid}>{need == null ? '—' : pct(need)}</strong><small>{need == null ? 'Outside its maturities' : `never under ${pct(offer.minYield)}`}</small></div>
      <div><span>Capital</span><strong>{compact(offer.capital)}<small>{m}</small></strong><small>{buys.length} ask{buys.length === 1 ? '' : 's'} clear it now</small></div>
    </div>
    <Chart height={150} zoom={false} margin={{ l: 38, r: 8 }} label="Offer curve" x={{ domain: [offer.minBlocks / DAY, offer.maxBlocks / DAY], format: axisDays }} y={{ domain: yd, format: v => `${num(v, 1, 0)}%` }} layers={layers}
      hover={xv => { const d = Math.round(xv * DAY), y = offerYieldAt(offer, d); return { marks: [{ y: y == null ? null : y / 100, color: BID }], body: <><header>{days(d)} to maturity</header><div><span>Requires</span><b className={s.bid}>{pct(y)}</b></div></> }; }} />
    <div className={s.sideRows}>
      <Row k="Maturities" v={<><Dur b={offer.minBlocks} /> – <Dur b={offer.maxBlocks} /></>} tip="Buys bonds with this much time left to maturity, from the shortest to the longest." />
      <Row k="Cover floor" v={`≥ ${offer.floor}% · oracle rule`} tip="Buys only oracle-rule bonds whose liquidation ratio and current cover are both at or above this." />
      <Row k="Also buys shares" v={offer.shares ? `floor ≥ ${offer.shares.floor / 100}% · ≤ ${num(offer.shares.expiry, 0, 0)} blk` : 'No'} />
      <Row k={m === 'ERG' ? 'Batcher fee' : 'Refund fee'} v={m === 'ERG' ? `${offer.fee} ERG per fill` : `${offer.fee} ERG · budget ${num(offer.tokenBudget?.rewardBudget ?? 0, 3, 0)} ERG`} />
      <Row k="Expires" v={<><When h={offer.expiry} /> · <Dur b={Math.max(0, offer.expiry - h)} /></>} />
    </div>
    <div className={s.sideActions}>
      {offer.owner ? <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/portfolio`}>Manage in portfolio</Link>
        : <Button variant="ask" disabled={!info.usable} onClick={() => go(`${ROOT}/create?type=borrow&match=${offer.id}`)}>Borrow from it<Icon name="arrow" size={14} /></Button>}
      <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/offer?id=${offer.id}`} title="Offer page" aria-label="Open the offer page"><Icon name="external" size={15} /></Link>
    </div>
    {!offer.owner && <div className={s.sideLinks}><Link to={`${ROOT}/create?type=sell&match=${offer.id}`}>Sell a bond into it <Icon name="chevron" size={13} /></Link></div>}
  </div>;
}

/* ---------- Order ticket ---------- */
const TERMS = [7, 30, 60, 90, 180, 365];
export function PlaceOrder({ st, rb, filters }) {
  const go = useNav();
  const market = st.market;
  const [intent, setIntent] = useState('lend');
  const [drafts, setDrafts] = useState({ lend: { apr: null, size: null, term: 30 }, borrow: { apr: null, size: null, term: 30 } });
  const d = drafts[intent], lend = intent === 'lend';
  const set = (k, v) => setDrafts(p => ({ ...p, [intent]: { ...p[intent], [k]: v } }));
  const T = d.term * DAY;
  const bestBid = lineAt(rb?.bidLine || [], T);
  const aprBps = d.apr != null ? Math.round(d.apr * 100) : null;

  const { book: ticketBook } = useOrderbook(
    st,
    market,
    filters || { coverage: 150, kind: 'all', matchable: true, grid: false },
    lend ? { to: T } : { around: T, band: 720 },
  );

  const refreshing = !!st.oracle.refreshPending;
  const rowReady = r => r.ok || (refreshing && isBookRowRefreshingOnly(r));
  const read = lend
    ? (() => {
        const n = (ticketBook?.asks || []).filter(r => rowReady(r) && !r.window && (aprBps == null || r.y >= aprBps)).length;
        return `${n} ask${n === 1 ? '' : 's'} maturing ≤ ${days(T)}${aprBps != null ? ` pay ≥ ${pct(aprBps)}` : ''} now`;
      })()
    : (() => {
        const n = (ticketBook?.bids || []).filter(r => rowReady(r) && (aprBps == null || r.y <= aprBps)).length;
        return `${n} bid${n === 1 ? '' : 's'} accept${n === 1 ? 's' : ''} ${aprBps != null ? pct(aprBps) : 'a loan'} at ${days(T)}`;
      })();

  const configure = () => {
    const p = new URLSearchParams({ type: intent });
    if (d.size) p.set('amount', d.size); if (d.apr != null) p.set('apr', d.apr); p.set(lend ? 'max' : 'term', d.term);
    go(`${ROOT}/create?${p.toString()}`);
  };
  const termLabel = t => (unit() === 'blocks' ? `${lend ? '≤ ' : ''}${num(t * DAY, 0, 0)} blocks · ~${t} days` : `${lend ? 'Up to ' : ''}~${t} days · ${blocksShort(t * DAY)} blocks`);
  return <div className={s.sideCard} aria-label="Place an order">
    <div className={s.sideHead}><Coin market={market} size={22} /><h2>Place an order</h2></div>
    <Seg label="Order side" value={intent} onChange={setIntent} options={[['lend', 'Lend · bid', 'Buy claims on future repayment at the least APR you accept'], ['borrow', 'Borrow · ask', 'Offer an APR to raise capital against collateral']]} className={s.fullSeg} />
    <div className={s.field}><span className={s.fieldLabel}><Label tip={lend ? 'Your offer buys any ask paying at least this APR, inside your maturities and cover floor.' : 'The APR you pay. At or above the best bid fills on the next batch.'}>{lend ? 'Minimum APR' : 'Offered APR'}</Label><button type="button" className={s.btn_quiet} style={{ fontSize: 11 }} title={lend ? 'Join the best bid' : 'Pay just over the best bid'} onClick={() => { if (bestBid != null) set('apr', Math.round(bestBid + (lend ? 0 : 1)) / 100); }}>Best bid {pct(bestBid)}</button></span><NumIn value={d.apr} onChange={v => set('apr', v)} suffix="% APR" placeholder="0.00" aria-label={lend ? 'Minimum APR' : 'Offered APR'} /></div>
    <label className={s.field}><span className={s.fieldLabel}>{lend ? 'Lending budget' : 'Principal to borrow'}<span className={s.dim}>{st.hasKey ? `Wallet ${compact(st.wallet[market])}` : 'No key'}</span></span><NumIn value={d.size} onChange={v => set('size', v)} suffix={market} placeholder="0.00" /></label>
    <label className={s.field}><span className={s.fieldLabel}><Label tip={lend ? 'The longest time to maturity you will buy. Bonds from 1 day up to this maturity qualify.' : 'Counts from the block a lender fills it. The studio also offers a fixed date or a window the lender picks.'}>{lend ? 'Longest maturity' : 'Term from fill'}</Label></span>
      <select value={d.term} onChange={e => set('term', +e.target.value)} aria-label="Maturity">{TERMS.map(t => <option key={t} value={t}>{termLabel(t)}</option>)}</select></label>
    <div className={s.sideSafety} style={{ cursor: 'default' }}><Icon name="bolt" size={14} /><span>{read}</span></div>
    <Button variant={lend ? 'bid' : 'ask'} onClick={configure}>{lend ? 'Configure lend offer' : 'Configure borrow order'}<Icon name="arrow" size={14} /></Button>
    <div className={s.sideOr} aria-hidden="true"><span>or</span></div>
    <Link className={`${s.btn} ${s.btn_ghost} ${s.sideSell}`} to={`${ROOT}/create?type=sell`}>Sell a bond<Icon name="arrow" size={14} /></Link>
    <div className={`${s.sideLinks} ${s.sideLinksRow}`}>
      <Link to={`${ROOT}/auctions`}>Auctions <Icon name="chevron" size={13} /></Link>
    </div>
  </div>;
}
