/* Terms & verification: the studio layout, read-only, for any order, listing or bond. */
import React, { useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { useLookup, useMatches } from './store';
import { askInfo, bondOf } from './market';
import { DAY, shareFrac, coverage, liquidationPrice, priceForYield, yieldForPrice, lineAt, twoPointAt, shareCount } from './math';
import Chart, { niceDomain } from './Chart';
import { CurveEditor, TimeEditor } from './editors';
import { formatMetricTick, metricMargin, metricOptions } from './StudioMarketChart';
import { BondMark, Button, Cover, Empty, Hero, HoloMark, Icon, KV, Seg, Tag, Tip, Dur, When, Label, tokenTitle, tokenPool } from './ui';
import { pct, amt, amtU, days, dateAt, num, short, axisFromNow, durBoth, durAlt } from './format';
import { AddCollateral, Callout, Claim, Extinguish, FundAsk, Repay, TokenDot } from './modals';
import { FixedChart, Section, Ticket, useMarketCurves } from './Studio';
import { RATE_HELP, pricingName } from './bits';
import { positionPnl, signed, tone, PNL_HELP } from './pnl';
import OfferPage from './OfferPage';
import { ROOT } from './Shell';
import s from './zc.module.css';

const CHECK_LABELS = {
  origin: 'Origin',
  state: 'State',
  expression: 'Expressions',
  disclosure: 'Script disclosure',
  terms: 'Terms',
  shareCount: 'Share count',
};

export default function BondPage({ st, id }) {
  const { lookup, loading, error, notFound } = useLookup(st, id);

  // If the id resolves to an offer, render the Offer page directly.
  if (lookup?.type === 'offer') return <OfferPage st={st} id={id} />;

  // Match against this wallet's portfolio positions (both lend & borrow sides) for cost basis, P&L & extinguish.
  const { matchedBorrow, matchedLend } = useMemo(() => {
    if (!id) return { matchedBorrow: null, matchedLend: null };
    const needle = id.trim().toLowerCase();
    const list = st.positions || [];
    return {
      matchedBorrow: list.find(p => p.side === 'borrow' && p.bond?.id?.toLowerCase() === needle) || null,
      matchedLend: list.find(p => p.side === 'lend' && (p.id?.toLowerCase() === needle || p.bond?.id?.toLowerCase() === needle)) || null,
    };
  }, [st.positions, id]);
  const matchedPos = matchedLend || matchedBorrow;

  if (!id) {
    return <div style={{ paddingTop: 30 }}><Empty icon="search" title="No id provided"><Link to={`${ROOT}/search`} className={`${s.btn} ${s.btn_ghost}`}>Search</Link></Empty></div>;
  }
  if (loading && !lookup && !matchedPos) {
    return <div style={{ paddingTop: 30 }}><Empty icon="clock" title="Loading terms and verification…" /></div>;
  }
  if (error && !lookup && !matchedPos) {
    return <div style={{ paddingTop: 30 }}><Empty icon="alert" title="Could not look up this id">{error}</Empty></div>;
  }

  let hit = null;
  if (lookup?.ask) {
    const ask = lookup.ask;
    const bond = bondOf(ask);
    const borrowPos = matchedBorrow || (bond?.id ? (st.positions || []).find(p => p.side === 'borrow' && p.bond?.id === bond.id) : null);
    const isMyLoan = !!(ask.borrowedByMe || bond?.borrowedByMe || bond?.mine || borrowPos);
    hit = { ask, pos: matchedPos, borrowPos, lendPos: matchedLend, bond, kind: ask.kind, mine: !!ask.owner, borrowedByMe: isMyLoan, note: lookup.note };
  } else if (lookup?.bond) {
    const bond = lookup.bond;
    const borrowPos = matchedBorrow || (bond?.id ? (st.positions || []).find(p => p.side === 'borrow' && p.bond?.id === bond.id) : null);
    const lendPos = matchedLend || (bond?.id ? (st.positions || []).find(p => p.side === 'lend' && p.bond?.id === bond.id) : null);
    const isMyLoan = !!(bond.borrowedByMe || bond.mine || borrowPos);
    hit = { pos: lendPos || borrowPos, borrowPos, lendPos, bond, kind: lendPos?.kind === 'shares' ? 'shares' : 'unit', mine: isMyLoan || !!lendPos, borrowedByMe: isMyLoan, note: lookup.note };
  } else if (matchedPos) {
    hit = { pos: matchedPos, borrowPos: matchedBorrow, lendPos: matchedLend, bond: matchedPos.bond, kind: matchedPos.side === 'borrow' ? 'unit' : matchedPos.kind, mine: true, borrowedByMe: !!matchedBorrow || !!matchedPos.borrowedByMe };
  }

  if (!hit || !hit.bond) {
    const msg = lookup?.note || (notFound ? 'Nothing found for this id' : 'This box has been spent or is not a bond');
    return <div style={{ paddingTop: 30 }}><Empty icon="search" title={msg}><Link to={`${ROOT}/search`} className={`${s.btn} ${s.btn_ghost}`}>Search</Link></Empty></div>;
  }

  return <Terms st={st} hit={hit} key={id} />;
}

function Terms({ st, hit }) {
  const [modal, setModal] = useState(null);
  const { ask, pos, borrowPos, lendPos, bond } = hit;
  const market = bond.market || 'SigUSD', h = st.height, oraclePrice = st.oracle.price;
  const mk = useMarketCurves(st, market, 125);
  const info = ask ? askInfo(ask, st) : null;
  const isOrder = ask?.kind === 'order';
  const isMyAsk = !!ask?.owner;
  const isMyLoan = !!(hit.borrowedByMe || bond?.borrowedByMe || bond?.mine || borrowPos);
  const buyback = !!ask && !isOrder && !isMyAsk && isMyLoan;
  const holdsUnit = !!(borrowPos?.holdsUnit || borrowPos?.actions?.extinguish?.enabled || (lendPos && lendPos.kind === 'unit'));
  const canUnfrac = !ask && !!(lendPos && lendPos.kind === 'shares' && (lendPos.status === 'live' || lendPos.status === 'maturedUnpaid') && lendPos.actions?.claim?.enabled);
  const canExtinguish = !ask && isMyLoan && bond.state === 'live' && holdsUnit;
  const canRepay = !ask && isMyLoan && bond.state === 'live' && (borrowPos?.actions?.repay ? !!borrowPos.actions.repay.enabled : bond.maturity > h + 1);
  const frac = ask?.kind === 'shares' ? shareFrac(ask) : pos?.kind === 'shares' ? shareFrac(pos) : 1;
  const face = (bond.repayment || 0) * frac;
  const D = isOrder
    ? (ask.mode === 'fixed' ? ask.maturity - h : ask.mode === 'term' ? ask.duration : null)
    : (bond.maturity ? bond.maturity - h : 0);
  const cov = bond.rule === 'oracle'
    ? (info?.cov ?? bond.cov ?? (oraclePrice > 0 ? coverage(bond.collateral, bond.repayment, market, oraclePrice) : null))
    : null;
  const lp = bond.rule === 'oracle' && bond.repayment ? liquidationPrice(bond.collateral, bond.repayment, market, bond.ratio) : null;
  const bidAtD = d => lineAt(mk.bidLine, d);
  const x = lendPos ? positionPnl(lendPos, st) : (pos && pos.side === 'lend' ? positionPnl(pos, st) : null);

  const { matches } = useMatches(st, ask && info?.usable ? ask.id : null);
  const fillsCount = matches?.offers?.length || 0;

  const title = isOrder ? 'New loan' : (ask?.kind === 'shares' || pos?.kind === 'shares') ? 'Bond shares' : 'Bond';
  const kindMark = isOrder ? 'order' : (ask?.kind === 'shares' || pos?.kind === 'shares') ? 'shares' : 'unit';

  const rawChecks = ask?.checks?.length ? ask.checks : (bond?.checks || []);
  const checks = rawChecks.length
    ? rawChecks.map(c => [CHECK_LABELS[c.key] || c.key, c.ok !== false, c.detail || (c.ok == null ? 'Not looked up yet' : 'Passed')])
    : [
        ['Origin', true, isOrder ? 'Order script, standard' : `Bond asset · ${short(bond.id)}`],
        ['State', true, isOrder ? 'Open order box' : bond.state === 'repaid' ? 'Repaid' : bond.state === 'liquidated' ? 'Liquidated' : '2 units in the live bond'],
      ];

  const valuePath = !isOrder && D > 0 && bond.maturity > h ? <ValueChart h={h} maturity={bond.maturity} face={face} asset={market} bidAtD={bidAtD} ask={ask} cost={x?.paid != null ? x : null} /> : null;
  const facts = termFacts({ st, bond, ask, isOrder, market, frac, face, q: info?.q });

  return <>
    <Hero mark={<HoloMark size={72} verified={checks.every(c => c[1])}><BondMark kind={kindMark} size={72} bond={bond} order={isOrder ? ask : null} units={ask?.units ?? pos?.units} count={shareCount(ask ?? pos)} oracle={oraclePrice} /></HoloMark>}
      title={title} sub={market} id={bond.id} stats={facts.stats}
      tags={<>{ask && <Tag tone={info.ok ? 'bid' : 'warn'}>{ask.pending ? 'Pending' : info.ok ? 'Tradable' : info.reason}</Tag>}{ask && <Tag tone="line">{pricingName(ask)}</Tag>}{!ask && bond.state && bond.state !== 'live' && <Tag tone={bond.state === 'repaid' ? 'bid' : 'warn'}>{bond.state}</Tag>}{isMyLoan && !isOrder && <Tag tone={ask ? 'bid' : 'ask'}>Your loan</Tag>}{(isMyAsk || (!ask && !isMyLoan && hit.mine)) && <Tag tone="ask">Yours</Tag>}</>}>
      <Lifecycle bond={bond} ask={ask} isOrder={isOrder} done={facts.done} D={D} />
    </Hero>
    <div className={`${s.studio} ${s.asset}`}>
      <div className={s.studioMain}>
        <Section title={isOrder ? 'Pricing' : 'Value to maturity'} sub={isOrder ? null : 'What the bond is worth along the way at today’s best bid, and the ask’s own path.'}>
          {isOrder && ask.pricing === 'window' && <CurveEditor readOnly h={h} points={ask.points || []} lo={ask.window.min} hi={ask.window.max} side="window" market={mk} cap={ask.cap} face={ask.repayment} asset={market} />}
          {isOrder && ask.pricing === 'window' && ask.principal >= ask.repayment && <Callout tone="warn" icon="alert">Minimum cash floor ({amtU(ask.principal, market)}) equals repayment ({amtU(ask.repayment, market)}), so realized APR is 0.00% across the entire window.</Callout>}
          {isOrder && ask.pricing === 'yield' && ask.tp && <TimeEditor readOnly tp={ask.tp} h={h} end={ask.expiry} dAt={at => (ask.mode === 'fixed' ? ask.maturity - at : ask.duration)} face={ask.repayment} floor={ask.principal} bidAt={at => bidAtD(ask.mode === 'fixed' ? ask.maturity - at : ask.duration)} asset={market} onChange={() => {}} />}
          {isOrder && ask.pricing === 'fixed' && <KV rows={[['Principal', amtU(ask.principal, market)], ['Repayment', amtU(ask.repayment, market)], ['APR now', pct(info.q?.yield), 'bid', RATE_HELP]]} />}
          {isOrder && ask.pricing === 'fixed' && ask.expiry > h && <FixedChart principal={ask.principal} repayment={ask.repayment} h={h} expiryH={ask.expiry} dAt={at => (ask.mode === 'term' ? ask.duration : ask.maturity - at)} bidAt={at => bidAtD(ask.mode === 'term' ? ask.duration : ask.maturity - at)} asset={market} payLabel="Lender earns"
            note={ask.mode === 'term' ? 'Its maturity counts from the fill, so the APR is the same whenever it fills. Shaded where it clears today’s best bid.' : 'A fixed price to a fixed date: the later it fills, the higher the APR a lender earns. Shaded where it clears today’s best bid.'} />}
          {valuePath}
          {!isOrder && ask?.pricing === 'yield' && ask.tp && <TimeEditor readOnly tp={ask.tp} h={h} end={ask.expiry} dAt={at => bond.maturity - at} face={face} floor={ask.floor} bidAt={at => bidAtD(bond.maturity - at)} asset={market} label="sell" onChange={() => {}} />}
          {!isOrder && !valuePath && !ask && <Callout icon="info">This bond is {bond.state || 'settled'}.</Callout>}
        </Section>
        {bond.collateral && <Section title="Collateral" sub={bond.rule === 'oracle' ? 'ERG at the oracle price and SigUSD at $1 count toward cover. Other tokens are locked and recovered, not counted.' : 'Maturity rule: nothing liquidates it before maturity.'}>
          <CollateralView st={st} bond={bond} market={market} cov={cov} lp={lp} guard={isOrder ? ask.guard : ask?.guard?.ratio} />
        </Section>}
        {x && <Section title="Profit and loss" sub="Your holding against what it cost. Marked at today’s best bid for the maturity left; it settles at face if the borrower repays." aside={<Tag tone={tone(x.pnl) === 'bad' ? 'bad' : 'bid'}>{x.basis === 'bid' ? 'Marked at best bid' : x.basis === 'accrual' ? 'Marked at accrual' : 'Settled'}</Tag>}>
          <div className={s.pnlGrid}>
            <div><span>Paid</span><strong>{x.paid != null ? amt(x.paid, market) : '—'}<small>{x.paid != null ? market : ''}</small></strong><small>{x.paid != null ? `${dateAt(x.at)} · ${pct(x.entry)} entry APR` : 'no cost basis recorded'}</small></div>
            <div><span><Label tip={PNL_HELP}>Value now</Label></span><strong>{x.value == null ? '—' : amt(x.value, market)}<small>{x.value != null ? market : ''}</small></strong><small>{x.bid != null ? `at ${pct(x.bid)} best bid` : x.basis === 'accrual' ? 'no bid prices it' : 'settlement'}</small></div>
            <div><span>Unrealized P&L</span><strong className={s[tone(x.pnl)] || ''}>{signed(x.pnl, v => amt(v, market))}<small>{x.pnl != null ? market : ''}</small></strong><small className={s[tone(x.pnl)] || ''}>{x.pnlPct != null ? `${signed(x.pnlPct, v => `${num(v, 2)}%`)} on cost` : 'unpriced'}</small></div>
            <div><span><Label tip="The APR this holding has earned so far if it were sold at today’s value. Shown after a day held.">APR earned so far</Label></span><strong className={s[tone(x.heldApr)] || ''}>{x.heldApr == null ? '—' : pct(x.heldApr)}</strong><small>held {days(Math.max(1, x.held))}</small></div>
          </div>
          {x.paid != null && <KV rows={[
            x.accrued != null && ['Accrued at entry APR', amtU(x.accrued, market), null, 'What the cost grows to by now at the entry APR, straight-line. The gap to the value now is how far rates have moved since you bought.'],
            x.vsAccrual != null && x.bid != null && x.entry != null && ['Rate move since entry', `${signed(x.vsAccrual, v => amt(v, market))} ${market} · ${signed(x.bid - x.entry, v => `${Math.round(v)} bp`)}`, tone(x.vsAccrual)],
            x.atMaturity != null && ['If repaid at maturity', `${signed(x.atMaturity, v => amt(v, market))} ${market} · ${pct(x.entry)} APR`, 'bid'],
          ]} />}
        </Section>}
      </div>
      <div className={s.studioSide}>
        <Ticket market={market} title={ask ? (isOrder ? 'Fund this loan' : buyback ? 'Buy back your bond' : 'Buy') : isMyLoan ? 'Your loan' : pos ? 'Your position' : 'Bond terms'}
          hero={ask ? amt(info.q?.cost, market) : face > 0 ? amt(face, market) : '—'} unit={market} heroSub={ask ? (isOrder && ask.pricing === 'window' ? 'At its best maturity' : 'Price now') : isMyLoan ? 'You owe at maturity' : 'Repays at maturity'}
          cells={[
            x ? ['P&L', signed(x.pnl, v => amt(v, market)), x.pnl == null ? 'unpriced' : signed(x.pnlPct, v => `${num(x.pnlPct, 2)}%`), tone(x.pnl)] : ['APR', ask ? pct(info.q?.yield) : D > 0 ? pct(bidAtD(D)) : '—', ask ? 'to maturity' : 'market bid', 'bid'],
            x ? ['Entry APR', pct(x.entry), x.paid != null && x.face > 0 ? `paid ${num((x.paid / x.face) * 100, 2)}% of face` : null] : ['Price', ask && info.q ? `${num(info.q.pct, 2)}%` : '—', 'of face'],
            ['Face', face > 0 ? amt(face, market) : '—', market],
            ['Left', D > 0 ? days(D) : isOrder ? 'window' : 'matured', D > 0 ? `${num(D, 0, 0)} blocks` : null],
          ]}
          action={ask && !isMyAsk ? <Button variant="bid" size="lg" disabled={!info.usable} onClick={() => setModal('fund')} style={{ width: '100%' }}>{info.usable ? (isOrder ? 'Fund' : buyback ? 'Buy back' : 'Buy') : info.reason}</Button>
            : canExtinguish ? <div className={s.row}><Button variant="bid" size="lg" style={{ flex: 1 }} onClick={() => setModal('extinguish')}>Extinguish</Button>{canRepay && <Button variant="ghost" size="lg" onClick={() => setModal('repay')}>Repay</Button>}</div>
              : canUnfrac ? <div className={s.row}><Button variant="bid" size="lg" style={{ flex: 1 }} onClick={() => setModal('unfrac')}>Un-fractionalize</Button>{canRepay && <Button variant="ghost" size="lg" onClick={() => setModal('repay')}>Repay</Button>}</div>
                : !ask && isMyLoan && bond.state === 'live' ? <div className={s.row}><Button variant="primary" size="lg" style={{ flex: 1 }} disabled={!canRepay} onClick={() => setModal('repay')}>Repay</Button>{bond.rule === 'oracle' && <Button variant="ghost" size="lg" disabled={bond.maturity <= h + 1} onClick={() => setModal('add')}>Add collateral</Button>}</div>
                  : lendPos && lendPos.status === 'live' ? <div className={s.row}><Link className={`${s.btn} ${s.btn_primary}`} style={{ flex: 1 }} to={`${ROOT}/create?type=sell&id=${lendPos.id}`}>Sell</Link>{lendPos.kind === 'unit' && <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/create?type=shares&id=${lendPos.id}`}>Split</Link>}</div>
                    : <Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/portfolio`}>Open portfolio</Link>}>
          {buyback && <Callout tone="bid" icon="bolt">{ask.kind === 'shares' ? 'Shares of a bond you borrowed for. Holding all 100 shares lets you recover the bond unit and extinguish.' : 'This listing sells your own loan. Buy it back to extinguish the bond and unlock your collateral without repaying full face value.'}</Callout>}
          {canExtinguish && <Callout tone="bid" icon="bolt">You hold the circulating bond unit for this loan. Extinguish it directly to burn all 3 units and unlock your collateral plus the fee reserve.</Callout>}
          {canUnfrac && <Callout tone="bid" icon="bolt">You hold all remaining shares of this vault. Un-fractionalize to recover the underlying bond unit{isMyLoan ? ', then extinguish the bond to unlock your collateral' : ''}.</Callout>}
          {fillsCount > 0 && <Callout tone="bid" icon="bolt">{fillsCount} offer{fillsCount > 1 ? 's' : ''} would take this now.</Callout>}
          <Zcs1Badge checks={checks} />
          <KV rows={[
            ['Liquidation', bond.rule === 'oracle' ? `Oracle · under ${bond.ratio}%` : 'At maturity only'],
            bond.rule === 'oracle' && ['Oracle age', `${st.oracle.age} / ${bond.oracleAge} blocks`, st.oracle.age > bond.oracleAge ? 'warn' : null],
            ['Guard', ask?.guard ? (isOrder ? `Fills ≥ ${ask.guard}%` : `Sales ≥ ${ask.guard.ratio}%`) : 'None', null, 'Enforced by the contract: no trade can start while cover is under the guard. It protects entry only.'],
            ['Recovery', bond.vault ? (bond.vault === 'selective' ? 'Selective shares vault' : 'Dutch auction vault') : 'Collateral in kind'],
            isOrder && ['Order expires', <><When h={ask.expiry} /> · <Dur b={Math.max(0, ask.expiry - h)} /></>],
            bond.refreshFrom && !isOrder && ['Refresh opens', <When h={bond.refreshFrom} />],
          ]} />
        </Ticket>
      </div>
    </div>
    {modal === 'fund' && <FundAsk ask={ask} st={st} onClose={() => setModal(null)} />}
    {modal === 'extinguish' && <Extinguish bond={bond} st={st} onClose={() => setModal(null)} />}
    {modal === 'unfrac' && lendPos && <Claim pos={lendPos} st={st} onClose={() => setModal(null)} />}
    {modal === 'repay' && <Repay pos={borrowPos || { bond }} st={st} onClose={() => setModal(null)} />}
    {modal === 'add' && <AddCollateral pos={borrowPos || { bond }} st={st} onClose={() => setModal(null)} />}
  </>;
}

/* One badge for the zcs1 checks; the detail is a hover away. A failure turns it red and names it. */
function Zcs1Badge({ checks }) {
  const failed = checks.filter(c => !c[1]);
  const detail = <div className={s.zcsDetail}><strong>{failed.length ? 'Some zcs1 checks failed' : 'Every zcs1 check passed'}</strong>
    <ul>{checks.map(([k, ok, v]) => <li key={k} className={ok ? '' : s.no}><Icon name={ok ? 'check' : 'close'} size={13} stroke={2.4} /><span>{k}</span><code>{ok ? v : (v || 'Failed')}</code></li>)}</ul>
    <small>Verification checks where a token came from, not whether it will be repaid.</small></div>;
  return <Tip content={detail} wide><span className={`${s.zcsBadge} ${failed.length ? s.zcsBad : ''}`} tabIndex={-1}>
    <span className={s.zcsIcon}><Icon name={failed.length ? 'alert' : 'check'} size={14} stroke={2.6} /></span>
    <span><strong>{failed.length ? `zcs1 · ${failed.map(c => c[0]).join(', ')} failed` : 'zcs1 verified'}</strong><small>{checks.length} checks · hover for detail</small></span>
  </span></Tip>;
}

function termFacts({ st, bond, ask, isOrder, market, frac, face, q }) {
  const h = st.height;
  const principal = bond.principal ?? 0;
  const repayment = bond.repayment ?? 0;
  const interest = repayment - principal;
  const term = isOrder ? (ask.mode === 'fixed' ? ask.maturity - h : ask.mode === 'term' ? ask.duration : null) : (bond.maturity && bond.start ? bond.maturity - bond.start : null);
  const apr = isOrder ? (term && principal > 0 ? yieldForPrice(repayment, principal, term) : q?.yield) : (term && principal > 0 ? yieldForPrice(repayment, principal, term) : null);
  const done = !isOrder && term > 0 ? Math.min(1, Math.max(0, (h - bond.start) / term)) : null;
  const unit = <small>{market}</small>;
  return { done, stats: [
    ['Principal', <>{principal > 0 ? amt(principal, market) : '—'}{principal > 0 && unit}</>, isOrder ? (ask.pricing === 'fixed' ? 'paid to the borrower' : 'the least it takes') : 'lent at the start'],
    ['Repayment', <>{repayment > 0 ? amt(repayment, market) : '—'}{repayment > 0 && unit}</>, 'due at maturity'],
    ['Interest', <>{repayment > 0 && principal > 0 ? amt(interest, market) : '—'}{repayment > 0 && principal > 0 && unit}</>, principal > 0 ? `${isOrder && !term ? 'up to ' : ''}${num((interest / principal) * 100, 2)}% · ${isOrder && !term ? `best ${pct(apr)} APR` : `${pct(apr)} APR`}${isOrder && term && ask.pricing !== 'fixed' ? ' at its floor' : ''}` : null, 'bid'],
    frac !== 1 ? ['This lot', <>{num(frac * 100, 2, 0)}<small>of 100 shares</small></>, `repays ${amtU(face, market)}`, 'ask']
      : ['Term', term ? days(term) : ask?.window ? `${days(ask.window.min)}–${days(ask.window.max)}` : '—', isOrder ? (ask.mode === 'fixed' ? 'to a fixed date' : ask.mode === 'term' ? 'counted from the fill' : 'variable maturity') : term ? durAlt(term) : null, 'ask'],
  ] };
}

function Lifecycle({ bond, ask, isOrder, done, D }) {
  if (done == null) {
    if (!ask) return <p className={s.heroNote}><Icon name="clock" size={15} /><span>Status: {bond.state || 'settled'}.</span></p>;
    return <p className={s.heroNote}><Icon name="clock" size={15} /><span>{ask.mode === 'window' ? `The lender picks a maturity ${days(ask.window.min)}–${days(ask.window.max)} after the fill.` : ask.mode === 'term' ? `Matures ${durBoth(ask.duration)} after the block it fills.` : <>Matures <When h={ask.maturity} />, whenever it fills.</>}</span>{isOrder && <span className={s.heroNoteEnd}>Order expires <When h={ask.expiry} /></span>}</p>;
  }
  return <div className={s.timeline}>
    <div className={s.timelineBar}><i style={{ width: `${done * 100}%` }} /><b style={{ left: `${done * 100}%` }} /></div>
    <div className={s.timelineLabels}>
      <span><small>Started</small><When h={bond.start} /></span>
      <span className={s.timelineNow}><small>{done >= 1 ? 'Matured' : `${num(done * 100, 0, 0)}% through`}</small>{D > 0 ? <span><Dur b={D} /> left</span> : 'now'}</span>
      <span><small>Matures</small><When h={bond.maturity} /></span>
    </div>
  </div>;
}

function CollateralView({ st, bond, market, cov, lp, guard }) {
  const px = st.oracle.price;
  const inMarket = usd => (market === 'ERG' ? (px > 0 ? usd / px : 0) : usd);
  const items = [
    bond.collateral.erg > 0.0011 && { t: { ticker: 'ERG', name: 'Ergo', decimals: 9 }, amount: bond.collateral.erg, usd: px > 0 ? bond.collateral.erg * px : null },
    bond.collateral.usd > 0 && { t: { ticker: 'SigUSD', name: 'SigmaUSD', id: '03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04', decimals: 2 }, amount: bond.collateral.usd, usd: bond.collateral.usd },
    ...(bond.collateral.tokens || []).map(t => ({ t, amount: t.amount, usd: null })),
  ].filter(Boolean);
  const counted = items.reduce((n, x) => n + (x.usd || 0), 0);
  const near = lp?.price && px > 0 ? Math.abs(px / lp.price - 1) : null;
  const top = lp?.price && px > 0 ? Math.max(px, lp.price) * 1.35 : null;
  const at = v => `${Math.min(100, (v / top) * 100)}%`;
  const tint = x => (x.usd == null ? s.collOther : x.t.ticker === 'ERG' ? s.collErg : s.collUsd);
  const countedItems = items.filter(x => x.usd != null);
  const risk = cov == null ? null : cov < bond.ratio ? 'bad' : cov < bond.ratio * 1.12 ? 'warn' : 'bid';
  return <div className={s.coll}>
    <div className={`${s.collRisk} ${risk ? s[`collRisk_${risk}`] : ''}`}>
      <div className={s.collCoverBox}>
        <span className={s.collRiskLabel}>Cover now</span>
        {cov == null ? <strong className={s.collCover}>{bond.rule === 'oracle' ? '—' : 'Maturity rule'}</strong> : <><strong className={`${s.collCover} ${s[risk]}`}>{Math.round(cov)}%</strong><Cover value={cov} ratio={bond.ratio} guard={guard} /></>}
      </div>
      <dl className={s.collFacts}>
        <div><dt>Counted toward cover</dt><dd>{amtU(inMarket(counted), market)}</dd></div>
        {lp ? <>
          <div><dt>Liquidates if</dt><dd className={s.bad}>{lp.price == null ? (lp.dir === 'never' ? 'Price cannot trigger it' : 'Now') : `ERG ${lp.dir === 'below' ? '<' : '>'} $${num(lp.price, 3)}`}</dd></div>
          <div><dt>ERG now</dt><dd>{px > 0 ? `$${num(px, 2)}` : '—'}</dd></div>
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
      {countedItems.length > 1 && <div className={s.collBar} role="img" aria-label={countedItems.map(x => `${x.t.ticker} ${num((x.usd / counted) * 100, 0, 0)}%`).join(', ')}>
        {countedItems.map((x, i) => <i key={i} className={tint(x)} style={{ flexGrow: x.usd / counted }} />)}
      </div>}
      <div className={s.collCards}>{items.map((x, i) => { const nft = x.t.kind === 'provision' || x.t.kind === 'receipt'; return <div key={i} className={`${s.collCard} ${tint(x)}`}>
        <TokenDot t={x.t} size={30} />
        <span className={s.collCardName}><strong>{nft ? tokenTitle(x.t) : x.t.ticker}</strong><small>{nft ? tokenPool(x.t) || 'LithosDex position' : x.t.name || x.t.ticker}</small></span>
        <span className={s.collCardAmt}><strong>{nft && x.amount === 1 ? '1 NFT' : num(x.amount, x.t.decimals === 0 ? 0 : x.t.ticker === 'ERG' ? 3 : 2, 0)}</strong><small>{x.usd != null ? `≈ ${amtU(inMarket(x.usd), market)}${countedItems.length > 1 ? ` · ${num((x.usd / (counted || 1)) * 100, 0, 0)}%` : ''}` : 'locked, not counted'}</small></span>
      </div>; })}</div>
      {(bond.collateral.tokens || []).some(t => t.kind === 'receipt') && <Callout icon="wrap">Holds a wrapped LithosDex position. Whoever ends up with the receipt can unwrap it.</Callout>}
    </div>
  </div>;
}

function ValueChart({ h, maturity, face, asset, bidAtD, ask, cost }) {
  const [view, setView] = useState('pct');
  const span = Math.max(1, maturity - h);
  const priceVal = (p, d) => (view === 'abs' ? p : view === 'pct' ? (p / face) * 100 : yieldForPrice(face, p, d) / 100);
  const layers = useMemo(() => {
    const xs = Array.from({ length: 81 }, (_, i) => h + (span * i) / 80);
    const val = xs.map(at => {
      const d = maturity - at, b = bidAtD(Math.max(1, d));
      if (b == null) return { x: (at - h) / DAY, y: null };
      const p = priceForYield(face, b, d);
      return { x: (at - h) / DAY, y: view === 'abs' ? p : view === 'pct' ? (p / face) * 100 : b / 100 };
    });
    const out = [{ type: 'area', key: 'a', color: 'var(--zc-bid)', opacity: 0.06, points: val }, { type: 'line', key: 'v', color: 'var(--zc-bid)', width: 2.2, points: val }];
    if (ask && (ask.pricing === 'yield' || ask.pricing === 'fixed')) {
      const end = Math.min(ask.expiry, maturity - 1);
      const path = xs.filter(at => at <= end).map(at => {
        const d = maturity - at;
        const y = ask.pricing === 'yield' && ask.tp ? twoPointAt(ask.tp, at) : yieldForPrice(face, ask.price, d);
        const p = Math.max(ask.floor || 0, ask.pricing === 'yield' ? priceForYield(face, y, d) : ask.price);
        return { x: (at - h) / DAY, y: priceVal(p, d) };
      });
      out.push({ type: 'line', key: 'ask', color: 'var(--zc-ask)', width: 2.2, points: path });
    }
    if (view !== 'yield') out.push({ type: 'hline', key: 'par', y: view === 'abs' ? face : 100, color: 'var(--zc-muted)', label: view === 'abs' ? `face · ${amtU(face, asset)}` : 'face' });
    if (cost && cost.paid != null && cost.face > 0) {
      out.push(view === 'abs'
        ? { type: 'hline', key: 'cost', y: cost.paid, color: 'var(--zc-warn)', label: 'your cost' }
        : view === 'pct'
          ? { type: 'hline', key: 'cost', y: (cost.paid / cost.face) * 100, color: 'var(--zc-warn)', label: 'your cost' }
          : { type: 'hline', key: 'cost', y: (cost.entry || 0) / 100, color: 'var(--zc-warn)', label: 'your entry APR' });
    }
    return out;
  }, [h, maturity, face, asset, view, span, ask?.id, cost?.paid]);
  const yd = niceDomain(
    layers.flatMap(L => (L.points || []).map(p => p.y))
      .concat(view === 'abs' ? [face] : view === 'pct' ? [100] : [])
      .concat(cost?.paid != null ? [view === 'abs' ? cost.paid : view === 'pct' ? (cost.paid / cost.face) * 100 : (cost.entry || 0) / 100] : []),
    0.12,
    view === 'yield',
  );
  const ySpan = yd[1] - yd[0];
  const margin = metricMargin(yd, view, asset);
  return <>
    <div className={s.editorBar}><Seg size="sm" label="View" value={view} onChange={setView} options={metricOptions(asset, face, false)} /><span className={s.spacer} /><div className={s.legend}><span><i style={{ background: 'var(--zc-bid)' }} />At the best bid</span>{ask && ask.kind !== 'order' && <span><i style={{ background: 'var(--zc-ask)' }} />This ask</span>}{cost && <span><i style={{ background: 'var(--zc-warn)' }} />{view === 'yield' ? 'Your entry' : 'Your cost'}</span>}</div></div>
    <Chart height={260} label="Value to maturity" margin={margin} x={{ domain: [0, span / DAY], format: axisFromNow }} y={{ domain: yd, format: v => formatMetricTick(v, view, ySpan, asset) }} layers={layers}
      hover={xv => { const at = h + xv * DAY, d = maturity - at, b = bidAtD(Math.max(1, d)); return { body: <><header>{dateAt(Math.round(at))} <span className={s.dim}>· {days(Math.max(1, d))} left</span></header><div><span>Best bid</span><b className={s.bid}>{pct(b)}</b></div><div><span>Price</span><b>{b == null ? '—' : `${num((priceForYield(face, b, d) / face) * 100, 2)}%`}</b></div><div><span>Worth</span><b>{b == null ? '—' : amtU(priceForYield(face, b, d), asset)}</b></div></> }; }} />
  </>;
}
