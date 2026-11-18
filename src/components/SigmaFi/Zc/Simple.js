/* The Simple market: one amount, a maturity and a cover level. Lend takes the best asks now (or
 * leaves an offer), Borrow posts an order at the best bid, Sell lists a bond you hold. */
import React, { useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { zc } from './store';
import { rateBook, fillsFor } from './market';
import { DAY, YEAR, SHARES, DEFAULT_COVER, MIN_MATURITY, repaymentFor, collateralFor, liquidationPrice, snapMaturity, lineAt, roundUp, roundDown, priceForYield, coverage, offerYieldAt } from './math';
import Chart, { niceDomain } from './Chart';
import { BondMark, Button, Coin, Icon, KV, Modal, NumIn, Tip, Label, Dur, When } from './ui';
import { pct, amt, amtU, days, dateAt, num, compact, axisDays, durLong, blocksShort, unit, short } from './format';
import { Callout } from './modals';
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

export default function Simple({ st, modeSwitch, onAdvanced }) {
  const go = useNav();
  const market = st.market, h = st.height;
  const [side, setSide] = useState('lend');
  // The typed text is kept as is, so a trailing "." survives while typing "12.5".
  const [amountText, setAmountText] = useState('');
  const amount = amountText === '' ? null : +amountText;
  const [tenor, setTenor] = useState(90);
  const [cover, setCover] = useState(DEFAULT_COVER);
  const [aprIn, setAprIn] = useState(null);
  const [pid, setPid] = useState(null);
  const [modal, setModal] = useState(null);
  const rb = useMemo(() => rateBook(st, market, { coverage: cover, kind: 'all', matchable: true }), [st.revision, st.height, st.oracle.age, market, cover]);
  const fills = useMemo(() => fillsFor(st, market, { kind: 'all' }, 5040), [st.revision, market]);
  const T = tenor * DAY;
  const weighted = fills.length ? fills.reduce((n, x) => n + x.cost * x.yield, 0) / fills.reduce((n, x) => n + x.cost, 0) : null;
  const offerCap = rb.bids.filter(x => x.ok).reduce((n, x) => n + x.o.capital, 0);
  const askCap = rb.asks.filter(x => x.ok).reduce((n, x) => n + x.q.cost, 0);

  // Lend: take the highest-APR asks maturing within the maturity, up to the amount.
  const plan = useMemo(() => {
    const asks = rb.asks.filter(x => x.ok && !x.a.owner && x.a.pricing !== 'window' && x.q.d >= MIN_MATURITY && x.q.d <= T).sort((a, b) => b.q.yield - a.q.yield);
    let left = amount || 0; const take = [];
    for (const x of asks) if (x.q.cost <= left) { left -= x.q.cost; take.push(x); }
    const spent = (amount || 0) - left;
    return { asks, take, spent, avg: spent ? take.reduce((n, x) => n + x.q.cost * x.q.yield, 0) / spent : null, best: asks[0]?.q.yield ?? null };
  }, [rb, amount, T]);

  // Borrow: a fixed order at (or above) the best bid for this maturity fills on the next batch.
  const maturity = snapMaturity(h + T, h), D = maturity - h;
  const bid = lineAt(rb.bidLine, D);
  const auto = bid == null ? null : Math.ceil(bid) + 1;
  const rate = aprIn != null ? Math.round(aprIn * 100) : auto;
  const repayment = amount && rate != null ? repaymentFor(amount, rate, D, market) : null;
  const collAsset = market === 'ERG' ? 'SigUSD' : 'ERG';
  const coll = repayment ? roundUp(collateralFor(repayment, market, cover + 10, st.oracle.price), collAsset) : null;
  const collateral = market === 'ERG' ? { erg: 0.001, usd: coll || 0, tokens: [] } : { erg: coll || 0, usd: 0, tokens: [] };
  const lp = repayment ? liquidationPrice(collateral, repayment, market, cover) : null;
  const order = repayment ? { market, kind: 'order', pricing: 'fixed', mode: 'fixed', maturity, principal: amount, repayment, collateral, rule: 'oracle', ratio: cover, oracleAge: 60, guard: cover, expiry: h + Math.min(5040, Math.floor(D / 2)), expiryFee: 0.005 } : null;
  const fillsNow = bid != null && rate != null && rate >= bid;
  // The most this collateral can back: what is in the wallet at the starting cover, less the repayment's interest.
  const collFree = Math.max(0, (st.wallet[collAsset] || 0) - (collAsset === 'ERG' ? 0.05 : 0));
  const maxBorrow = roundDown(collFree / collateralFor(1, market, cover + 10, st.oracle.price) / (1 + (rate || 0) / 10000 * D / YEAR), market === 'ERG' ? 'ERG' : 'SigUSD');
  const chipBase = side === 'lend' ? st.wallet[market] : maxBorrow;
  const offerY = Math.round(lineAt(rb.bidLine, T) ?? 800);

  // Sell: live oracle-rule bonds and shares you hold in this market.
  const held = st.positions.filter(p => p.side === 'lend' && p.status === 'live' && p.bond.market === market && p.bond.maturity - h > 1);
  const pos = held.find(p => p.id === pid) || held[0];
  const pFrac = pos ? (pos.kind === 'shares' ? pos.units / SHARES : 1) : 1;
  const pFace = pos ? pos.bond.repayment * pFrac : null, pD = pos ? pos.bond.maturity - h : null;
  const pBid = pos ? lineAt(rb.bidLine, pD) : null;
  const pGet = pos && pBid != null ? priceForYield(pFace, pBid, pD) : null;

  const [title, caption] = HEAD[side];
  const termLabel = t => (side === 'lend' ? 'Up to ' : '') + (unit() === 'blocks' ? `${num(t * DAY, 0, 0)} blocks` : `~${t} days`);
  const want = side === 'sell' ? (pos ? pD : null) : D;
  const lists = side === 'lend' ? plan.asks.slice(0, 4) : rb.bids.filter(x => x.ok && !x.o.owner && (want == null || (x.o.minBlocks <= want && x.o.maxBlocks >= want))).sort((a, b) => (offerYieldAt(a.o, want ?? a.o.minBlocks) ?? 1e9) - (offerYieldAt(b.o, want ?? b.o.minBlocks) ?? 1e9)).slice(0, 4);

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
            <div><span><Label tip="Capital resting in matchable lend offers at your cover level.">Capital in offers</Label></span><strong>{compact(offerCap)}<small>{market}</small></strong><small>{rb.bids.filter(x => x.ok).length} lend offers</small></div>
            <div><span><Label tip="What every matchable ask costs to fund or buy now.">Asking amount</Label></span><strong>{compact(askCap)}<small>{market}</small></strong><small>{rb.asks.filter(x => x.ok).length} asks</small></div>
          </div>
          <p className={s.simpleNote}>Historical APR is weighted by amount paid. Individual loans have different collateral and risks.</p>

          <RatesNow rb={rb} st={st} tenor={tenor} onTenor={setTenor} cover={cover} />

          <section className={s.simpleBlock} aria-label={side === 'lend' ? 'Asks to explore' : 'Lenders posting terms'}>
            <div className={s.simpleBlockHead}><div><span className={s.eyebrow}>{market} market</span><h2>{side === 'lend' ? 'Asks to explore' : side === 'borrow' ? 'Lenders posting terms' : 'Buyers for your bonds'}</h2></div></div>
            <p>{side === 'lend' ? `The best APRs maturing within ${durLong(T)} at cover ≥ ${cover}%. Each keeps its own borrower and collateral.` : side === 'borrow' ? `Lend offers that accept a ${durLong(D)} loan at cover ≥ ${cover}%. Your collateral and APR still have to clear each one.` : 'Lend offers buy resale bonds that clear their curve. Each offer has its own maturities and cover floor.'}</p>
            {side === 'lend' && lists.map(x => <Link key={x.a.id} className={s.simpleQuote} to={`${ROOT}/bond?id=${x.a.id}`}>
              <BondMark kind={x.a.kind} size={30} bond={x.bond} order={x.a.kind === 'order' ? x.a : null} units={x.a.units} oracle={st.oracle.price} />
              <span><strong>{market} · {dateAt(h + x.q.d, h, { month: 'long' })}</strong><small>{KIND[x.a.kind]} · {days(x.q.d)} · {Math.round(x.cov)}% cover · {amtU(x.q.cost, market)}</small></span>
              <span><strong>{pct(x.q.yield)}</strong><small>Asking APR</small></span><Icon name="chevron" size={15} />
            </Link>)}
            {side !== 'lend' && lists.map(x => <Link key={x.o.id} className={s.simpleQuote} to={`${ROOT}/offer?id=${x.o.id}`}>
              <OfferMark size={30} market={market} />
              <span><strong>{amtU(x.o.capital, market)}</strong><small>≥ {x.o.floor}% floor · {days(x.o.minBlocks)}–{days(x.o.maxBlocks)}{x.o.delivery !== 'unit' ? ` · into ${x.o.delivery} shares` : ''}</small></span>
              <span><strong>{pct(offerYieldAt(x.o, side === 'borrow' ? D : pos ? pD : x.o.minBlocks))}</strong><small>Requires at {days(side === 'borrow' ? D : pos ? pD : x.o.minBlocks)}</small></span><Icon name="chevron" size={15} />
            </Link>)}
            {!lists.length && <div className={s.simpleEmpty}><Icon name="search" size={20} /><strong>{side === 'lend' ? 'No asks within these settings.' : 'No single offer within these settings.'}</strong><p>You can still continue and post your own terms.</p></div>}
            <button className={s.simpleLink} onClick={onAdvanced}>Explore the Advanced market <Icon name="arrow" size={14} /></button>
          </section>
        </div>

        <aside className={s.simpleEntry} aria-label="Lend, borrow or sell">
          <div className={s.simpleIntent} role="group" aria-label="What you want to do">{[['lend', 'Lend'], ['borrow', 'Borrow'], ['sell', 'Sell']].map(([v, label]) => <button key={v} type="button" aria-pressed={side === v} onClick={() => setSide(v)}>{label}</button>)}</div>

          {side !== 'sell' ? <>
            <div className={s.simpleNumLabel}><label htmlFor="zc-simple-amount">{side === 'lend' ? 'I want to lend' : 'I want to borrow'}</label><small>{side === 'lend' ? `Wallet ${amtU(st.wallet[market], market)}` : maxBorrow > 0 ? `Up to ${amtU(maxBorrow, market)} on your ${collAsset}` : `No ${collAsset} to pledge`}</small></div>
            <div className={s.simpleNum}><input id="zc-simple-amount" inputMode="decimal" autoComplete="off" placeholder="0" value={amountText} onChange={e => { const v = e.target.value.replace(/[^0-9.]/g, ''); if (v === '' || Number.isFinite(+v)) setAmountText(v); }} aria-label={side === 'lend' ? 'Amount to lend' : 'Amount to borrow'} /><span><Coin market={market} size={20} />{market}</span></div>
            <div className={s.amountChips} role="group" aria-label="Amount presets">{[25, 50, 75, 100].map(p => <button key={p} type="button" disabled={!(chipBase > 0)} onClick={() => setAmountText(String(roundDown(chipBase * p / 100, market === 'ERG' ? 'ERG' : 'SigUSD')))} title={side === 'lend' ? `${p}% of your ${market}` : `${p}% of what your ${collAsset} can back at ${cover + 10}% cover`}>{p === 100 ? 'Max' : `${p}%`}</button>)}</div>
            <div className={s.simpleSettings}>
              <label><Label tip={side === 'lend' ? 'The longest time to maturity you will buy. Anything from 1 day up to this qualifies.' : 'Your maturity. From 30 days up it snaps to the 30-day grid so the bond can later join a series.'}>{side === 'lend' ? 'Longest maturity' : 'Maturity'}</Label><select value={tenor} onChange={e => setTenor(+e.target.value)} aria-label="Maturity">{TERMS.map(t => <option key={t} value={t}>{termLabel(t)}</option>)}</select></label>
              <label><Label tip={side === 'lend' ? 'Buy only bonds whose oracle cover and liquidation ratio are at least this.' : 'Your bond liquidates if cover falls under this. Collateral starts 10 points above it.'}>{side === 'lend' ? 'Collateral at least' : 'Liquidate under'}</Label><select value={cover} onChange={e => setCover(+e.target.value)} aria-label="Cover">{COVERS.map(c => <option key={c} value={c}>{c}%</option>)}</select></label>
            </div>
          </> : <>
            <label className={s.simpleNumLabel} htmlFor="zc-simple-sell">I want to sell</label>
            <select id="zc-simple-sell" className={s.simpleSelect} value={pos?.id || ''} onChange={e => setPid(e.target.value)} disabled={!held.length}>
              {!held.length && <option value="">No live {market} bonds in your wallet</option>}
              {held.map(p => <option key={p.id} value={p.id}>{p.kind === 'shares' ? `${num(p.units / SHARES * 100, 2, 0)} shares` : 'Bond unit'} · {short(p.bond.id)} · {days(p.bond.maturity - h)}</option>)}
            </select>
            {pos ? <div className={s.simpleHolding}><BondMark kind={pos.kind} size={30} bond={pos.bond} units={pos.units} oracle={st.oracle.price} /><div><strong>{pos.kind === 'shares' ? `${num(pFrac * 100, 2, 0)} of 100 shares` : '1 whole bond'}</strong><small>Repays {amtU(pFace, market)} on <When h={pos.bond.maturity} /> · <Dur b={pD} long /> left</small><small>{pos.bond.rule === 'oracle' ? `${Math.round(coverage(pos.bond.collateral, pos.bond.repayment, market, st.oracle.price))}% cover · liquidates under ${pos.bond.ratio}%` : 'Maturity rule'}</small></div></div>
              : <p className={s.simpleHelp}>Live bonds and shares you hold in {market} appear here. Settled ones are claimed from the portfolio.</p>}
          </>}

          {side === 'lend' && <div className={s.simpleOut} aria-live="polite">
            <span><Label tip={RATE_HELP}>{amount ? 'You earn' : 'Best APR available now'}</Label></span>
            <strong className={s.bid}>{amount ? pct(plan.avg) : pct(plan.best)}</strong>
            <small>{amount ? (plan.take.length ? `${plan.take.length} bond${plan.take.length > 1 ? 's' : ''} · ${amtU(plan.spent, market)} of ${amtU(amount, market)} placed now${plan.avg != null ? ` · ≈ ${amtU(plan.take.reduce((n, x) => n + x.q.face - x.q.cost, 0), market)} interest` : ''}` : 'Nothing that size is listed now. Post an offer instead.') : `Maturing within ${durLong(T)} · simple, per year`}</small>
          </div>}
          {side === 'borrow' && <div className={s.simpleOut} aria-live="polite">
            <span>You repay at maturity</span>
            <strong>{repayment ? amt(repayment, market) : '—'}<small>{market}</small></strong>
            <small>{repayment ? `${amtU(amount, market)} + ${amtU(repayment - amount, market)} interest · by ${dateAt(maturity)}` : rate == null ? 'No lenders at this maturity yet. Set your own APR below.' : 'Enter an amount to see your repayment.'}</small>
            <div className={s.simpleAprRow}><Label tip="Starts just over the best bid, so it fills on the next batch. Lower it to wait for a lender; raise it to be safe.">APR</Label><span className={s.row} style={{ gap: 8 }}>{aprIn != null && auto != null && <button type="button" className={s.btn_quiet} style={{ fontSize: 11 }} onClick={() => setAprIn(null)}>Best bid</button>}<NumIn value={rate == null ? null : rate / 100} onChange={v => setAprIn(v)} suffix="%" aria-label="APR" /></span></div>
            <input className={s.simpleRange} type="range" min={0} max={30} step={0.05} value={Math.min(30, (rate ?? 0) / 100)} onChange={e => setAprIn(+e.target.value)} aria-label="Adjust APR" />
            <div className={s.simpleScale}><span className={fillsNow ? s.bid : s.warn}>{rate == null ? '' : fillsNow ? `≥ best bid ${pct(bid)} · fills next batch` : bid == null ? 'No bid at this maturity' : `Under best bid ${pct(bid)} · rests`}</span></div>
          </div>}
          {side === 'sell' && pos && <div className={s.simpleOut} aria-live="polite">
            <span><Label tip="What today’s best bid would pay for this bond at the maturity it has left. You set your own price in the studio.">At today’s best bid</Label></span>
            <strong>{pGet != null ? amt(pGet, market) : '—'}<small>{market}</small></strong>
            <small>{pGet != null ? `${pct(pBid)} APR for the buyer · ${num(pGet / pFace * 100, 2)}% of face` : 'No bid covers this maturity right now. You can still list it.'}</small>
          </div>}

          <div className={s.simpleActions}>
            {side === 'lend' && <Button variant="primary" size="lg" disabled={!plan.take.length || amount > st.wallet[market]} onClick={() => setModal('lend')}>{plan.take.length ? `Lend ${amtU(plan.spent, market)} now` : 'Lend now'}<Icon name="arrow" size={16} /></Button>}
            {side === 'borrow' && <Button variant="primary" size="lg" disabled={!order || coll > st.wallet[collAsset]} onClick={() => setModal('borrow')}>{coll > st.wallet[collAsset] ? `Not enough ${collAsset}` : 'Continue to borrow order'}<Icon name="arrow" size={16} /></Button>}
            {side === 'sell' && <Button variant="primary" size="lg" disabled={!pos} onClick={() => go(`${ROOT}/create?type=sell&id=${pos.id}`)}>Continue to sell<Icon name="arrow" size={16} /></Button>}
            <div className={s.simpleActionsRow}>
              {side === 'lend' && <Button variant="ghost" disabled={!amount || amount > st.wallet[market]} onClick={() => setModal('offer')}>Post an offer</Button>}
              <Link className={`${s.btn} ${s.btn_quiet}`} to={`${ROOT}/create?type=${side === 'lend' ? 'lend' : side === 'borrow' ? 'borrow' : 'sell'}${amount && side !== 'sell' ? `&amount=${amount}` : ''}${side === 'borrow' && rate != null ? `&apr=${rate / 100}&days=${tenor}` : side === 'lend' ? `&max=${tenor}` : ''}`} title="Every option: curves, delivery, guards and expiry">Full studio <Icon name="arrow" size={14} /></Link>
            </div>
          </div>
          <p className={s.simpleRisk}><Icon name="shield" size={14} /><span>{side === 'lend' ? `Buys only oracle-rule bonds with cover and a liquidation ratio of at least ${cover}%. Each repays at maturity if its borrower pays.` : side === 'borrow' ? `Locks ${coll ? amtU(coll, collAsset) : `${collAsset} at ${cover + 10}% cover`}. Liquidates under ${cover}% cover${lp?.price ? ` (ERG ${lp.dir === 'below' ? 'under' : 'over'} $${num(lp.price, 3)}, now $${num(st.oracle.price, 2)})` : ''} or at maturity if unpaid.` : 'Listing locks the bond until it sells, you cancel, or it expires.'}</span></p>
        </aside>
      </div>
      <div className={s.simpleRiskFoot}><Icon name="shield" size={17} /><p>Each loan has its own collateral and recovery. Repayment, funding and a resale buyer are not guaranteed. Review the full terms before committing funds.</p></div>
    </section>

    {modal === 'lend' && <Modal title="Lend now" eyebrow={`${market} · ${plan.take.length} bonds`} onClose={() => setModal(null)} footer={<Button variant="bid" onClick={() => { plan.take.forEach(x => zc.fundAsk(x.a.id, x.a.kind === 'shares' ? x.a.units : 1)); setModal(null); }}>Lend {amtU(plan.spent, market)}</Button>}>
      <div className={s.bigOut}><span>Average APR</span><strong className={s.bid}>{pct(plan.avg)}</strong><span>Each bond keeps its own borrower and collateral</span></div>
      <KV rows={plan.take.map(x => [`${KIND[x.a.kind]} · ${days(x.q.d)} · ${short(x.a.id)}`, `${amt(x.q.cost, market)} at ${pct(x.q.yield)}`])} />
    </Modal>}
    {modal === 'offer' && <Modal title="Post a lend offer" eyebrow={market} onClose={() => setModal(null)} footer={<Button variant="bid" onClick={() => { zc.postOffer({ market, capital: amount, minYield: offerY, points: [{ d: MIN_MATURITY, y: offerY }, { d: T, y: offerY }], minBlocks: MIN_MATURITY, maxBlocks: T, floor: cover, oracleAge: 30, fee: 0.005, expiry: h + 5040, delivery: 'unit', shares: null }); setModal(null); }}>Post at {pct(offerY)}</Button>}>
      <Callout icon="clock">Waits on the book at {lineAt(rb.bidLine, T) == null ? 'a default 8% APR (no bid covers this maturity yet)' : 'the best bid'} for up to {durLong(T)} and buys any bond that clears it. Shape a curve in the studio instead.</Callout>
      <KV rows={[['Capital', amtU(amount, market)], ['APR', `${pct(offerY)} flat`], ['Maturities', `${days(MIN_MATURITY)} – ${days(T)}`], ['Cover', `≥ ${cover}%`], ['Expires', durLong(5040)]]} />
    </Modal>}
    {modal === 'borrow' && <Modal title="Post a borrow order" eyebrow={market} onClose={() => setModal(null)} footer={<Button variant="ask" onClick={() => { zc.postOrder(order); setModal(null); }}>Post order</Button>}>
      <div className={s.bigOut}><span>You receive</span><strong>{amt(amount, market)}<small style={{ fontSize: 16, color: 'var(--zc-muted)', marginLeft: 6 }}>{market}</small></strong><span>{fillsNow ? 'When a lender fills it, usually the next batch' : 'When a lender accepts your APR'}</span></div>
      <KV rows={[['Repay', `${amtU(repayment, market)} by ${dateAt(maturity)}`], ['APR', pct(rate)], ['Collateral', amtU(coll, collAsset)], ['Liquidates', `under ${cover}% cover${lp?.price ? ` · ERG ${lp.dir === 'below' ? '<' : '>'} $${num(lp.price, 3)}` : ''}`], ['Fill guard', `${cover}%`], ['Expiry fee', '0.005 ERG, refunded if filled']]} />
    </Modal>}
  </>;
}

function RatesNow({ rb, st, tenor, onTenor, cover }) {
  const rows = TERMS.map(d => ({ d, bid: lineAt(rb.bidLine, d * DAY), ask: lineAt(rb.askLine, d * DAY) }));
  const layers = useMemo(() => {
    const xs = Array.from({ length: 60 }, (_, i) => (i + 1) * 6);
    return [
      { type: 'band', key: 't', x0: 0, x1: tenor, color: 'var(--zc-ask)', opacity: 0.05 },
      { type: 'line', key: 'b', color: 'var(--zc-bid)', width: 2.2, points: xs.map(x => ({ x, y: (v => (v == null ? null : v / 100))(lineAt(rb.bidLine, x * DAY)) })) },
      { type: 'line', key: 'a', color: 'var(--zc-ask)', width: 2.2, points: xs.map(x => ({ x, y: (v => (v == null ? null : v / 100))(lineAt(rb.askLine, x * DAY)) })) },
    ];
  }, [rb, tenor]);
  const yd = niceDomain(layers.slice(1).flatMap(L => L.points.map(p => p.y)), 0.15, true);
  return <section className={s.simpleBlock} aria-label="Rates by maturity">
    <div className={s.simpleBlockHead}><div><span className={s.eyebrow}>Rates now · cover ≥ {cover}%</span><h2>APR by maturity</h2></div><div className={s.legend}><span><i style={{ background: 'var(--zc-ask)' }} />Lenders earn</span><span><i style={{ background: 'var(--zc-bid)' }} />Borrowers pay</span></div></div>
    <div className={s.simpleRates}>
      <Chart height={180} zoom={false} label="Best bid and ask by maturity" x={{ domain: [0, 365], format: axisDays, ticks: [0, 90, 180, 270, 365] }} y={{ domain: yd, format: v => `${num(v, 0, 0)}%` }} layers={layers} margin={{ l: 36 }}
        hover={xv => { const d = Math.round(xv * DAY), b = lineAt(rb.bidLine, d), a = lineAt(rb.askLine, d); return { marks: [{ y: b == null ? null : b / 100, color: 'var(--zc-bid)' }, { y: a == null ? null : a / 100, color: 'var(--zc-ask)' }], body: <><header>{days(d)} to maturity</header><div><span>Lenders earn</span><b className={s.ask}>{pct(a)}</b></div><div><span>Borrowers pay</span><b className={s.bid}>{pct(b)}</b></div></> }; }} />
      <div className={s.simpleRateTable}>
        <header><span>Maturity</span><span>Lenders earn</span><span>Borrowers pay</span></header>
        {rows.map(r => { const pick = () => onTenor(r.d); return <div key={r.d} className={r.d === tenor ? s.on : ''} aria-pressed={r.d === tenor} role="button" tabIndex={0} onClick={pick} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }} title={`${num(r.d * DAY, 0, 0)} blocks · click to use`}><span>{days(r.d * DAY)}</span><span className={s.ask}>{pct(r.ask)}</span><span className={s.bid}>{pct(r.bid)}</span></div>; })}
      </div>
    </div>
  </section>;
}
