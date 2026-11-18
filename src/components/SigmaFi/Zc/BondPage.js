/* Terms & verification: the studio layout, read-only, for any order, listing or bond. */
import React, { useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { askInfo, bondOf, bestSourceFor, offerInfo } from './market';
import { DAY, SHARES, YEAR, coverage, liquidationPrice, priceForYield, yieldForPrice, lineAt, twoPointAt } from './math';
import Chart, { niceDomain } from './Chart';
import { CurveEditor, TimeEditor } from './editors';
import { BondMark, Button, Cover, Empty, Hero, HoloMark, Icon, KV, Seg, Tag, Tip, Dur, When, Label, tokenTitle, tokenPool } from './ui';
import { pct, amt, amtU, days, dateAt, num, short, axisFromNow, durBoth, durAlt } from './format';
import { FundAsk, Callout, TokenDot } from './modals';
import { FixedChart, Section, Ticket, useMarketCurves } from './Studio';
import { KIND, RATE_HELP, pricingName } from './bits';
import { useBidLines, positionPnl, signed, tone, PNL_HELP } from './pnl';
import OfferPage from './OfferPage';
import { ROOT } from './Shell';
import s from './zc.module.css';

const fakeHash = (id, salt) => (BigInt('0x' + id.slice(0, 15)) * 2654435761n + BigInt(salt)).toString(16).slice(-8).padStart(8, '0');

function find(st, id) {
  if (!id) return null;
  const ask = st.asks.find(a => a.id === id || a.bond?.id === id);
  if (ask) return { ask, bond: bondOf(ask), kind: ask.kind, mine: !!ask.owner };
  const pos = st.positions.find(p => p.id === id || p.bond.id === id);
  if (pos) return { pos, bond: pos.bond, kind: pos.side === 'borrow' ? 'unit' : pos.kind, mine: true };
  return null;
}

export default function BondPage({ st, id }) {
  if (id && st.offers.some(o => o.id === id)) return <OfferPage st={st} id={id} />;
  const hit = find(st, id);
  if (!hit) return <div style={{ paddingTop: 30 }}><Empty icon="search" title="Nothing found for this id"><Link to={`${ROOT}/search`} className={`${s.btn} ${s.btn_ghost}`}>Search</Link></Empty></div>;
  return <Terms st={st} hit={hit} key={id} />;
}

function Terms({ st, hit }) {
  const [fund, setFund] = useState(false);
  const { ask, pos, bond } = hit;
  const market = bond.market, h = st.height;
  const mk = useMarketCurves(st, market, 125);
  const info = ask ? askInfo(ask, st) : null;
  const isOrder = ask?.kind === 'order';
  const frac = ask?.kind === 'shares' ? ask.units / SHARES : pos?.kind === 'shares' ? pos.units / SHARES : 1;
  const face = bond.repayment * frac;
  const D = isOrder ? (ask.mode === 'fixed' ? ask.maturity - h : ask.mode === 'term' ? ask.duration : null) : bond.maturity - h;
  const cov = bond.rule === 'oracle' ? coverage(bond.collateral, bond.repayment, market, st.oracle.price) : null;
  const lp = bond.rule === 'oracle' ? liquidationPrice(bond.collateral, bond.repayment, market, bond.ratio) : null;
  const flags = ask?.flags || { origin: true, expression: true, disclosed: true };
  const bidAtD = d => lineAt(mk.bidLine, d);
  const lines = useBidLines(st);
  const x = pos && pos.side === 'lend' ? positionPnl(pos, st, lines, cov) : null;
  const fills = useMemo(() => {
    if (!ask || !info?.ok) return [];
    return st.offers.filter(o => o.market === market && offerInfo(o, st).ok && !o.owner).map(o => bestSourceFor(o, { ...st, asks: [ask] })).filter(Boolean);
  }, [st.revision, ask?.id]);
  const title = isOrder ? 'New loan' : (ask?.kind === 'shares' || pos?.kind === 'shares') ? 'Bond shares' : 'Bond';
  const kindMark = isOrder ? 'order' : (ask?.kind === 'shares' || pos?.kind === 'shares') ? 'shares' : 'unit';
  const checks = [
    ['Origin', flags.origin, isOrder ? 'Order script, standard' : `Minted by a standard order · ${short(bond.id)}`],
    ['State', true, isOrder ? 'Open order box' : pos?.status === 'repaid' ? '2 units in the bond vault' : '2 units in the live bond'],
    ['Liquidation rule', flags.expression, bond.rule === 'oracle' ? `ERG/SigUSD oracle · ${fakeHash(bond.id, 7)}` : `Maturity · ${fakeHash(bond.id, 3)}`],
    ['Script disclosure', flags.disclosed, 'Borrower script found in one lookup'],
    !isOrder && ['zcs1 metadata', true, `ZCS-Bond-${kindMark === 'shares' ? 'Shares' : 'Unit'}-${bond.id.slice(0, 6)}`],
    kindMark === 'shares' && ['Share count', true, '100 shares · 6 decimals'],
  ].filter(Boolean);

  // Value path for a live bond: price at the market's best bid over time, pulled to par.
  const valuePath = !isOrder && D > 0 ? <ValueChart h={h} maturity={bond.maturity} face={face} bidAtD={bidAtD} ask={ask} cost={x} /> : null;

  const facts = termFacts({ st, bond, ask, isOrder, market, frac, face, q: info?.q });
  return <>
    <Hero mark={<HoloMark size={72} verified={checks.every(c => c[1])}><BondMark kind={kindMark} size={72} bond={bond} order={isOrder ? ask : null} units={ask?.units ?? pos?.units} oracle={st.oracle.price} /></HoloMark>}
      title={title} sub={market} id={bond.id} stats={facts.stats}
      tags={<>{ask && <Tag tone={info.ok ? 'bid' : 'warn'}>{info.ok ? 'Tradable' : info.reason}</Tag>}{ask && <Tag tone="line">{pricingName(ask)}</Tag>}{hit.mine && <Tag tone="ask">Yours</Tag>}</>}>
      <Lifecycle bond={bond} ask={ask} isOrder={isOrder} done={facts.done} D={D} />
    </Hero>
    <div className={`${s.studio} ${s.asset}`}>
      <div className={s.studioMain}>
        <Section title={isOrder ? 'Pricing' : 'Value to maturity'} sub={isOrder ? null : 'What the bond is worth along the way at today’s best bid, and the ask’s own path.'}>
          {isOrder && ask.pricing === 'window' && <CurveEditor readOnly h={h} points={ask.points} lo={ask.window.min} hi={ask.window.max} side="window" market={mk} cap={ask.cap} face={ask.repayment} />}
          {isOrder && ask.pricing === 'yield' && <TimeEditor readOnly tp={ask.tp} h={h} end={ask.expiry} dAt={at => (ask.mode === 'fixed' ? ask.maturity - at : ask.duration)} face={ask.repayment} floor={ask.principal} bidAt={at => bidAtD(ask.mode === 'fixed' ? ask.maturity - at : ask.duration)} onChange={() => {}} />}
          {isOrder && ask.pricing === 'fixed' && <KV rows={[['Principal', amtU(ask.principal, market)], ['Repayment', amtU(ask.repayment, market)], ['APR now', pct(info.q?.yield), 'bid', RATE_HELP]]} />}
          {isOrder && ask.pricing === 'fixed' && ask.expiry > h && <FixedChart principal={ask.principal} repayment={ask.repayment} h={h} expiryH={ask.expiry} dAt={at => (ask.mode === 'term' ? ask.duration : ask.maturity - at)} bidAt={at => bidAtD(ask.mode === 'term' ? ask.duration : ask.maturity - at)} payLabel="Lender earns"
            note={ask.mode === 'term' ? 'Its maturity counts from the fill, so the APR is the same whenever it fills. Shaded where it clears today’s best bid.' : 'A fixed price to a fixed date: the later it fills, the higher the APR a lender earns. Shaded where it clears today’s best bid.'} />}
          {valuePath}
          {!isOrder && ask?.pricing === 'yield' && <TimeEditor readOnly tp={ask.tp} h={h} end={ask.expiry} dAt={at => bond.maturity - at} face={face} floor={ask.floor} bidAt={at => bidAtD(bond.maturity - at)} label="sell" onChange={() => {}} />}
        </Section>
        <Section title="Collateral" sub={bond.rule === 'oracle' ? 'ERG at the oracle price and SigUSD at $1 count toward cover. Other tokens are locked and recovered, not counted.' : 'Maturity rule: nothing liquidates it before maturity.'}>
          <CollateralView st={st} bond={bond} market={market} cov={cov} lp={lp} guard={isOrder ? ask.guard : ask?.guard?.ratio} />
        </Section>
        {x && <Section title="Profit and loss" sub="Your holding against what it cost. Marked at today’s best bid for the maturity left; it settles at face if the borrower repays." aside={<Tag tone={tone(x.pnl) === 'bad' ? 'bad' : 'bid'}>{x.basis === 'bid' ? 'Marked at best bid' : x.basis === 'accrual' ? 'Marked at accrual' : 'Settled'}</Tag>}>
          <div className={s.pnlGrid}>
            <div><span>Paid</span><strong>{amt(x.paid, market)}<small>{market}</small></strong><small>{dateAt(x.at)} · {pct(x.entry)} entry APR</small></div>
            <div><span><Label tip={PNL_HELP}>Value now</Label></span><strong>{x.value == null ? '—' : amt(x.value, market)}<small>{market}</small></strong><small>{x.bid != null ? `at ${pct(x.bid)} best bid` : x.basis === 'accrual' ? 'no bid prices it' : 'settlement'}</small></div>
            <div><span>Unrealized P&L</span><strong className={s[tone(x.pnl)] || ''}>{signed(x.pnl, v => amt(v, market))}<small>{market}</small></strong><small className={s[tone(x.pnl)] || ''}>{signed(x.pnlPct, v => `${num(v, 2)}%`)} on cost</small></div>
            <div><span><Label tip="The APR this holding has earned so far if it were sold at today’s value. Shown after a day held.">APR earned so far</Label></span><strong className={s[tone(x.heldApr)] || ''}>{x.heldApr == null ? '—' : pct(x.heldApr)}</strong><small>held {days(Math.max(1, x.held))}</small></div>
          </div>
          <KV rows={[
            ['Accrued at entry APR', amtU(x.accrued, market), null, 'What the cost grows to by now at the entry APR, straight-line. The gap to the value now is how far rates have moved since you bought.'],
            x.vsAccrual != null && ['Rate move since entry', `${signed(x.vsAccrual, v => amt(v, market))} ${market} · ${signed(x.bid - x.entry, v => `${Math.round(v)} bp`)}`, tone(x.vsAccrual)],
            ['If repaid at maturity', `${signed(x.atMaturity, v => amt(v, market))} ${market} · ${pct(x.entry)} APR`, 'bid'],
          ]} />
        </Section>}
      </div>
      <div className={s.studioSide}>
        <Ticket market={market} title={ask ? (isOrder ? 'Fund this loan' : 'Buy') : 'Your position'}
          hero={ask ? amt(info.q?.cost, market) : amt(face, market)} unit={market} heroSub={ask ? (isOrder && ask.pricing === 'window' ? 'At its best maturity' : 'Price now') : pos.side === 'borrow' ? 'You owe at maturity' : 'Repays at maturity'}
          cells={[
            x ? ['P&L', signed(x.pnl, v => amt(v, market)), x.pnl == null ? null : signed(x.pnlPct, v => `${num(v, 2)}%`), tone(x.pnl)] : ['APR', ask ? pct(info.q?.yield) : D > 0 ? pct(bidAtD(D)) : '—', ask ? 'to maturity' : 'market bid', 'bid'],
            x ? ['Entry APR', pct(x.entry), `paid ${num(x.paid / x.face * 100, 2)}% of face`] : ['Price', ask && info.q ? `${num(info.q.pct, 2)}%` : '—', 'of face'],
            ['Face', amt(face, market), market],
            ['Left', D > 0 ? days(D) : isOrder ? 'window' : 'matured', D > 0 ? `${num(D, 0, 0)} blocks` : null],
          ]}
          action={ask && !hit.mine ? <Button variant="bid" size="lg" disabled={!info.ok} onClick={() => setFund(true)} style={{ width: '100%' }}>{info.ok ? (isOrder ? 'Fund' : 'Buy') : info.reason}</Button>
            : pos && pos.side === 'lend' && pos.status === 'live' ? <div className={s.row}><Link className={`${s.btn} ${s.btn_primary}`} style={{ flex: 1 }} to={`${ROOT}/create?type=sell&id=${pos.id}`}>Sell</Link>{pos.kind === 'unit' && <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/create?type=shares&id=${pos.id}`}>Split</Link>}</div>
              : <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/portfolio`}>Open portfolio</Link>}>
          {fills.length > 0 && <Callout tone="bid" icon="bolt">{fills.length} offer{fills.length > 1 ? 's' : ''} would take this now.</Callout>}
          <Zcs1Badge checks={checks} />
          <KV rows={[
            ['Liquidation', bond.rule === 'oracle' ? `Oracle · under ${bond.ratio}%` : 'At maturity only'],
            bond.rule === 'oracle' && ['Oracle age', `${st.oracle.age} / ${bond.oracleAge} blocks`, st.oracle.age > bond.oracleAge ? 'warn' : null],
            ['Guard', ask?.guard ? (isOrder ? `Fills ≥ ${ask.guard}%` : `Sales ≥ ${ask.guard.ratio}%`) : 'None', null, 'Enforced by the contract: no trade can start while cover is under the guard. It protects entry only.'],
            ['Recovery', bond.vault ? (bond.vault === 'selective' ? 'Selective shares vault' : 'Dutch auction vault') : 'Collateral in kind'],
            isOrder && ['Order expires', <><When h={ask.expiry} /> · <Dur b={Math.max(0, ask.expiry - h)} /></>],
          ]} />
        </Ticket>
      </div>
    </div>
    {fund && <FundAsk ask={ask} st={st} onClose={() => setFund(false)} />}
  </>;
}

/* One badge for the zcs1 checks; the detail is a hover away. A failure turns it red and names it. */
function Zcs1Badge({ checks }) {
  const failed = checks.filter(c => !c[1]);
  const detail = <div className={s.zcsDetail}><strong>{failed.length ? 'Some zcs1 checks failed' : 'Every zcs1 check passed'}</strong>
    <ul>{checks.map(([k, ok, v]) => <li key={k} className={ok ? '' : s.no}><Icon name={ok ? 'check' : 'close'} size={13} stroke={2.4} /><span>{k}</span><code>{ok ? v : 'Failed'}</code></li>)}</ul>
    <small>Verification checks where a token came from, not whether it will be repaid.</small></div>;
  return <Tip content={detail} wide><span className={`${s.zcsBadge} ${failed.length ? s.zcsBad : ''}`} tabIndex={-1}>
    <span className={s.zcsIcon}><Icon name={failed.length ? 'alert' : 'check'} size={14} stroke={2.6} /></span>
    <span><strong>{failed.length ? `zcs1 · ${failed.map(c => c[0]).join(', ')} failed` : 'zcs1 verified'}</strong><small>{checks.length} checks · hover for detail</small></span>
  </span></Tip>;
}

/* Principal, repayment, interest and the term (or this lot of shares), as the hero's tiles, plus
 * how far through its term the bond is. */
function termFacts({ st, bond, ask, isOrder, market, frac, face, q }) {
  const h = st.height;
  const interest = bond.repayment - bond.principal;
  const term = isOrder ? (ask.mode === 'fixed' ? ask.maturity - h : ask.mode === 'term' ? ask.duration : null) : bond.maturity - bond.start;
  const apr = isOrder ? (term ? yieldForPrice(bond.repayment, bond.principal, term) : q?.yield) : yieldForPrice(bond.repayment, bond.principal, term);
  const done = !isOrder && term > 0 ? Math.min(1, Math.max(0, (h - bond.start) / term)) : null;
  const unit = <small>{market}</small>;
  return { done, stats: [
    ['Principal', <>{amt(bond.principal, market)}{unit}</>, isOrder ? (ask.pricing === 'fixed' ? 'paid to the borrower' : 'the least it takes') : 'lent at the start'],
    ['Repayment', <>{amt(bond.repayment, market)}{unit}</>, 'due at maturity'],
    ['Interest', <>{amt(interest, market)}{unit}</>, `${isOrder && !term ? 'up to ' : ''}${num(interest / bond.principal * 100, 2)}% · ${isOrder && !term ? `best ${pct(apr)} APR` : `${pct(apr)} APR`}${isOrder && term && ask.pricing !== 'fixed' ? ' at its floor' : ''}`, 'bid'],
    frac !== 1 ? ['This lot', <>{num(frac * 100, 2, 0)}<small>of 100 shares</small></>, `repays ${amtU(face, market)}`, 'ask']
      : ['Term', term ? days(term) : `${days(ask.window.min)}–${days(ask.window.max)}`, isOrder ? (ask.mode === 'fixed' ? 'to a fixed date' : ask.mode === 'term' ? 'counted from the fill' : 'variable maturity') : durAlt(term), 'ask'],
  ] };
}

/* The bond's life from start to maturity with where it is now; an open order says when it will
 * mature instead. */
function Lifecycle({ bond, ask, isOrder, done, D }) {
  if (done == null) return <p className={s.heroNote}><Icon name="clock" size={15} /><span>{ask.mode === 'window' ? `The lender picks a maturity ${days(ask.window.min)}–${days(ask.window.max)} after the fill.` : ask.mode === 'term' ? `Matures ${durBoth(ask.duration)} after the block it fills.` : <>Matures <When h={ask.maturity} />, whenever it fills.</>}</span>{isOrder && <span className={s.heroNoteEnd}>Order expires <When h={ask.expiry} /></span>}</p>;
  return <div className={s.timeline}>
    <div className={s.timelineBar}><i style={{ width: `${done * 100}%` }} /><b style={{ left: `${done * 100}%` }} /></div>
    <div className={s.timelineLabels}>
      <span><small>Started</small><When h={bond.start} /></span>
      <span className={s.timelineNow}><small>{done >= 1 ? 'Matured' : `${num(done * 100, 0, 0)}% through`}</small>{D > 0 ? <span><Dur b={D} /> left</span> : 'now'}</span>
      <span><small>Matures</small><When h={bond.maturity} /></span>
    </div>
  </div>;
}

/* What backs the bond, each item's value, and how far the oracle is from liquidating it. */
function CollateralView({ st, bond, market, cov, lp, guard }) {
  const px = st.oracle.price;
  const inMarket = usd => (market === 'ERG' ? usd / px : usd);
  const items = [
    bond.collateral.erg > 0.0011 && { t: { ticker: 'ERG', name: 'Ergo', decimals: 9 }, amount: bond.collateral.erg, usd: bond.collateral.erg * px },
    bond.collateral.usd > 0 && { t: { ticker: 'SigUSD', name: 'SigmaUSD', id: '03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04', decimals: 2 }, amount: bond.collateral.usd, usd: bond.collateral.usd },
    ...bond.collateral.tokens.map(t => ({ t, amount: t.amount, usd: null })),
  ].filter(Boolean);
  const counted = items.reduce((n, x) => n + (x.usd || 0), 0);
  const near = lp?.price ? Math.abs(px / lp.price - 1) : null;
  // A price track from 0 to well past both prices; the shaded side is where it liquidates.
  const top = lp?.price ? Math.max(px, lp.price) * 1.35 : null;
  const at = v => `${Math.min(100, v / top * 100)}%`;
  // Each counted asset gets its own colour, used for its share of the composition bar and its card.
  const tint = x => (x.usd == null ? s.collOther : x.t.ticker === 'ERG' ? s.collErg : s.collUsd);
  const countedItems = items.filter(x => x.usd != null);
  const risk = cov == null ? null : cov < bond.ratio ? 'bad' : cov < bond.ratio * 1.12 ? 'warn' : 'bid';
  // Risk first (cover, its meter and the numbers that move it), then the price track, then what is held.
  return <div className={s.coll}>
    <div className={`${s.collRisk} ${risk ? s[`collRisk_${risk}`] : ''}`}>
      <div className={s.collCoverBox}>
        <span className={s.collRiskLabel}>Cover now</span>
        {cov == null ? <strong className={s.collCover}>Maturity rule</strong> : <><strong className={`${s.collCover} ${s[risk]}`}>{Math.round(cov)}%</strong><Cover value={cov} ratio={bond.ratio} guard={guard} /></>}
      </div>
      <dl className={s.collFacts}>
        <div><dt>Counted toward cover</dt><dd>{amtU(inMarket(counted), market)}</dd></div>
        {lp ? <>
          <div><dt>Liquidates if</dt><dd className={s.bad}>{lp.price == null ? (lp.dir === 'never' ? 'Price cannot trigger it' : 'Now') : `ERG ${lp.dir === 'below' ? '<' : '>'} $${num(lp.price, 3)}`}</dd></div>
          <div><dt>ERG now</dt><dd>${num(px, 2)}</dd></div>
          <div><dt>Distance</dt><dd className={near != null && near < 0.1 ? s.warn : ''}>{near == null ? '—' : `${num(near * 100, 1)}%`}</dd></div>
        </> : <div><dt>Liquidates</dt><dd>At maturity, if unpaid</dd></div>}
      </dl>
    </div>
    {top && <div className={s.liqTrack} role="img" aria-label={`Liquidates at ERG $${num(lp.price, 3)}; ERG is $${num(px, 2)}`}>
      <i className={s.liqZone} style={lp.dir === 'below' ? { left: 0, width: at(lp.price) } : { left: at(lp.price), right: 0 }} />
      <em style={{ left: at(lp.price) }} /><b style={{ left: at(px) }} />
      <span style={{ left: at(lp.price) }}>${num(lp.price, 2)}</span><span className={s.liqNow} style={{ left: at(px) }}>now · ${num(px, 2)}</span>
    </div>}
    <div className={s.collAssets}>
      <div className={s.collAssetsHead}><span>Held as collateral</span><span>{items.length} asset{items.length === 1 ? '' : 's'}{countedItems.length < items.length ? ` · ${items.length - countedItems.length} not counted` : ''}</span></div>
      {countedItems.length > 1 && <div className={s.collBar} role="img" aria-label={countedItems.map(x => `${x.t.ticker} ${num(x.usd / counted * 100, 0, 0)}%`).join(', ')}>
        {countedItems.map((x, i) => <i key={i} className={tint(x)} style={{ flexGrow: x.usd / counted }} />)}
      </div>}
      <div className={s.collCards}>{items.map((x, i) => { const nft = x.t.kind === 'provision' || x.t.kind === 'receipt'; return <div key={i} className={`${s.collCard} ${tint(x)}`}>
        <TokenDot t={x.t} size={30} />
        <span className={s.collCardName}><strong>{nft ? tokenTitle(x.t) : x.t.ticker}</strong><small>{nft ? tokenPool(x.t) || 'LithosDex position' : x.t.name || x.t.ticker}</small></span>
        <span className={s.collCardAmt}><strong>{nft && x.amount === 1 ? '1 NFT' : num(x.amount, x.t.decimals === 0 ? 0 : x.t.ticker === 'ERG' ? 3 : 2, 0)}</strong><small>{x.usd != null ? `≈ ${amtU(inMarket(x.usd), market)}${countedItems.length > 1 ? ` · ${num(x.usd / (counted || 1) * 100, 0, 0)}%` : ''}` : 'locked, not counted'}</small></span>
      </div>; })}</div>
      {bond.collateral.tokens.some(t => t.kind === 'receipt') && <Callout icon="wrap">Holds a wrapped LithosDex position. Whoever ends up with the receipt can unwrap it.</Callout>}
    </div>
  </div>;
}

function ValueChart({ h, maturity, face, bidAtD, ask, cost }) {
  const [view, setView] = useState('price');
  const span = maturity - h;
  const layers = useMemo(() => {
    const xs = Array.from({ length: 81 }, (_, i) => h + span * i / 80);
    const val = xs.map(at => { const d = maturity - at, b = bidAtD(Math.max(1, d)); return { x: (at - h) / DAY, y: b == null ? null : view === 'price' ? priceForYield(face, b, d) / face * 100 : b / 100 }; });
    const out = [{ type: 'area', key: 'a', color: 'var(--zc-bid)', opacity: 0.06, points: val }, { type: 'line', key: 'v', color: 'var(--zc-bid)', width: 2.2, points: val }];
    if (ask?.pricing === 'yield' || ask?.pricing === 'fixed') {
      const end = Math.min(ask.expiry, maturity - 1);
      const path = xs.filter(at => at <= end).map(at => { const d = maturity - at; const y = ask.pricing === 'yield' ? twoPointAt(ask.tp, at) : yieldForPrice(face, ask.price, d); const p = Math.max(ask.floor || 0, ask.pricing === 'yield' ? priceForYield(face, y, d) : ask.price); return { x: (at - h) / DAY, y: view === 'price' ? p / face * 100 : yieldForPrice(face, p, d) / 100 }; });
      out.push({ type: 'line', key: 'ask', color: 'var(--zc-ask)', width: 2.2, points: path });
    }
    if (view === 'price') out.push({ type: 'hline', key: 'par', y: 100, color: 'var(--zc-muted)', label: 'face' });
    if (cost) out.push(view === 'price' ? { type: 'hline', key: 'cost', y: cost.paid / cost.face * 100, color: 'var(--zc-warn)', label: 'your cost' } : { type: 'hline', key: 'cost', y: cost.entry / 100, color: 'var(--zc-warn)', label: 'your entry APR' });
    return out;
  }, [h, maturity, face, view, ask?.id, cost?.paid]);
  const yd = niceDomain(layers.flatMap(L => (L.points || []).map(p => p.y)).concat(view === 'price' ? [100] : []).concat(cost ? [view === 'price' ? cost.paid / cost.face * 100 : cost.entry / 100] : []), 0.12, view !== 'price');
  return <>
    <div className={s.editorBar}><Seg size="sm" label="View" value={view} onChange={setView} options={[['price', 'Price'], ['yield', 'APR']]} /><span className={s.spacer} /><div className={s.legend}><span><i style={{ background: 'var(--zc-bid)' }} />At the best bid</span>{ask && ask.kind !== 'order' && <span><i style={{ background: 'var(--zc-ask)' }} />This ask</span>}{cost && <span><i style={{ background: 'var(--zc-warn)' }} />{view === 'price' ? 'Your cost' : 'Your entry'}</span>}</div></div>
    <Chart height={260} label="Value to maturity" x={{ domain: [0, span / DAY], format: axisFromNow }} y={{ domain: yd, format: v => `${num(v, view === 'price' ? 1 : 1, 0)}%` }} layers={layers}
      hover={xv => { const at = h + xv * DAY, d = maturity - at, b = bidAtD(Math.max(1, d)); return { body: <><header>{dateAt(Math.round(at))} <span className={s.dim}>· {days(Math.max(1, d))} left</span></header><div><span>Best bid</span><b className={s.bid}>{pct(b)}</b></div><div><span>Price</span><b>{b == null ? '—' : `${num(priceForYield(face, b, d) / face * 100, 2)}%`}</b></div><div><span>Worth</span><b>{b == null ? '—' : `${num(priceForYield(face, b, d), 2)}`}</b></div></> }; }} />
  </>;
}
