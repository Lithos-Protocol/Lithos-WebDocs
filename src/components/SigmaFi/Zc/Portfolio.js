import React, { useState } from 'react';
import Link from '@docusaurus/Link';
import * as api from './api';
import { zc } from './store';
import { askInfo, offerInfo } from './market';
import { DAY, coverage, liquidationPrice, lotPrice, shareCount } from './math';
import { BondMark, Button, Coin, Cover, Empty, Label, Seg, Tag, Tip, Token, tokenTitle, tokenPool } from './ui';
import { pct, amt, amtU, days, dateAt, num, short, compact, blocksShort } from './format';
import { AddCollateral, Callout, Cancel, Claim, Extinguish, Repay, Wrap, WriteConfirm } from './modals';
import { AskSpark, OfferMark, pricingName, Spark } from './bits';
import { positionPnl, offerPnl, signed, tone, fracOf, PNL_HELP } from './pnl';
import { ROOT } from './Shell';
import s from './zc.module.css';

const STATUS = {
  live: ['Live', 'bid'],
  repaid: ['Repaid', 'bid'],
  claimable: ['Ready to claim', 'bid'],
  liquidated: ['Liquidated', 'warn'],
  pullNeeded: ['Pull needed', 'warn'],
  auction: ['Auction open', 'warn'],
  maturedUnpaid: ['Matured unpaid', 'bad'],
  matured: ['Matured unpaid', 'bad'],
  overdue: ['Liquidatable', 'bad'],
};

function Row({ mark, title, sub, href, stats, actions }) {
  return <div className={s.pos} style={{ '--cols': stats.length }}>
    <Link to={href} className={s.posName}>{mark}<span><strong>{title}</strong><small>{sub}</small></span></Link>
    {stats.map(([k, v, t, subline], i) => <div key={i} className={s.stat}><span>{k}</span><strong className={t ? s[t] : ''}>{v}</strong>{subline ? <small>{subline}</small> : null}</div>)}
    <div className={s.posActions}>{actions}</div>
  </div>;
}

/* Each market's amount with its coin. SigUSD and ERG sit side by side, never summed. */
function Amounts({ values, signedVals }) {
  const ms = ['SigUSD', 'ERG'].filter(m => Math.abs(values[m] || 0) > 1e-9);
  if (!ms.length) return <span className={s.dim}>—</span>;
  return ms.map(m => <span key={m} className={s.pfAmt}><Coin market={m} size={13} /><b className={signedVals ? s[tone(values[m])] || '' : ''}>{signedVals ? signed(values[m], x => amt(x, m)) : amt(values[m], m)}</b></span>);
}

/* The weakest loan's health on a half-dial: rose under 1.05, amber to 1.25, a tick at 1.00 where it
 * can be liquidated, and the arc filled to the current value in its tone. */
function HealthGauge({ value }) {
  const t = value == null ? null : value < 1.05 ? 'bad' : value < 1.25 ? 'warn' : 'bid';
  const at = v => Math.min(100, Math.max(0, ((v - 0.8) / 1.2) * 100));
  const R = 48, CX = 60, CY = 62, arc = `M${CX - R} ${CY} A${R} ${R} 0 0 1 ${CX + R} ${CY}`;
  const pt = (f, r) => { const a = Math.PI * (1 - f / 100); return [CX + r * Math.cos(a), CY - r * Math.sin(a)]; };
  const f = value == null ? 0 : at(value), [kx, ky] = pt(f, R), [t1x, t1y] = pt(at(1), R - 9), [t2x, t2y] = pt(at(1), R + 8);
  return <div className={s.gauge}>
    <svg viewBox="0 0 120 70" aria-hidden="true">
      <path d={arc} pathLength="100" className={s.gaugeTrack} />
      <path d={arc} pathLength="100" className={s.gaugeZoneBad} strokeDasharray={`${at(1.05)} 100`} />
      <path d={arc} pathLength="100" className={s.gaugeZoneWarn} strokeDasharray={`${at(1.25) - at(1.05)} 100`} strokeDashoffset={-at(1.05)} />
      {value != null && <path d={arc} pathLength="100" className={`${s.gaugeValue} ${s[t]}`} strokeDasharray={`${f} 100`} />}
      <line x1={t1x} y1={t1y} x2={t2x} y2={t2y} className={s.gaugeTick} />
      {value != null && <circle cx={kx} cy={ky} r="4.5" className={`${s.gaugeKnob} ${s[t]}`} />}
    </svg>
    <div className={s.gaugeRead}><b className={t ? s[t] : s.dim}>{value == null ? '—' : value >= 10 ? '9.99+' : num(value, 2)}</b></div>
  </div>;
}

/* The portfolio's numbers as one overview: what you are worth net (ERG at the oracle price), your
 * P&L, a bar of what you hold against what you owe, and the weakest loan's health. */
function Overview({ st, lent, owed, unreal, realized, minHf, attention, holdings, loans }) {
  const oracle = st.oracle.price;
  const wallet = { SigUSD: st.wallet.SigUSD, ERG: st.wallet.ERG };
  const usd = v => (v.SigUSD || 0) + (v.ERG || 0) * oracle;
  const W = usd(wallet), L = usd(lent), O = usd(owed), net = W + L - O, total = W + L + O || 1;
  const parts = [
    ['wallet', 'Wallet', wallet, W, 'Free to lend or pledge'],
    ['lent', 'Repays to you', lent, L, `${holdings} live holding${holdings === 1 ? '' : 's'}`],
    ['owed', 'You owe', owed, O, `${loans} loan${loans === 1 ? '' : 's'}`],
  ];
  return <section className={`${s.panel} ${s.pfHero}`} aria-label="Portfolio overview">
    <div className={s.pfNet}>
      <span className={s.eyebrow}>Net position</span>
      <strong className={net < 0 ? s.bad : ''}>{net < 0 ? '−' : ''}${num(Math.abs(net), 2)}</strong>
      <small>Wallet + repays to you − you owe, with ERG at the oracle’s {oracle > 0 ? `$${num(oracle, 2)}` : '—'}</small>
      <dl className={s.pfPnl}>
        <div><dt><Label tip={PNL_HELP}>Unrealized P&L</Label></dt><dd><Amounts values={unreal} signedVals /></dd></div>
        <div><dt><Label tip="Proceeds from sales and claims against what each holding cost.">Realized P&L</Label></dt><dd><Amounts values={realized} signedVals /></dd></div>
      </dl>
    </div>
    <div className={s.pfBalance}>
      <div className={s.pfBalanceHead}><span>Holdings against what you owe</span>{W + L > 0 && <span>Owed is {num((O / (W + L)) * 100, 1)}% of holdings</span>}</div>
      <div className={s.pfBar} role="img" aria-label={parts.map(([, label, , v]) => `${label} $${num(v, 2)}`).join(', ')}>
        {parts.map(([k, , , v]) => (v > 0 ? <i key={k} className={s[`pfBar_${k}`]} style={{ flexGrow: v / total }} /> : null))}
      </div>
      <ul className={s.pfLegend}>{parts.map(([k, label, v, u, sub]) => <li key={k}>
        <i className={s[`pfBar_${k}`]} /><span><strong>{label}</strong><small>{sub}</small></span>
        <span className={s.pfLegendAmts}><Amounts values={v} /></span><span className={s.pfLegendUsd}>${num(u, 2)}</span>
      </li>)}</ul>
    </div>
    <div className={s.pfGauge}>
      <span className={s.eyebrow}><Label tip="Health is a loan’s cover over its liquidation ratio. At 1.00 it can be liquidated; adding collateral raises it.">Lowest health</Label></span>
      <HealthGauge value={minHf} />
      <small className={attention ? s.warn : ''}>{!loans ? 'No loans' : attention ? `${attention} loan${attention === 1 ? '' : 's'} need${attention === 1 ? 's' : ''} attention` : 'All loans comfortable'}</small>
    </div>
  </section>;
}

export function health(b, oracle) {
  if (b.rule !== 'oracle' || !b.ratio) return null;
  const cov = b.cov ?? (oracle > 0 ? coverage(b.collateral, b.repayment, b.market, oracle) : null);
  return cov != null ? cov / b.ratio : null;
}
export function Health({ value }) {
  if (value == null) return <span className={s.dim}>Maturity rule</span>;
  const t = value < 1.05 ? 'bad' : value < 1.25 ? 'warn' : 'bid';
  return <span className={s.health}><b className={s[t]}>{value >= 10 ? '9.99+' : num(value, 2)}</b><i><em className={s[t]} style={{ width: `${Math.min(100, Math.max(4, ((value - 0.8) / 1.2) * 100))}%` }} /></i></span>;
}

function Ladder({ st }) {
  const m = st.market, h = st.height, months = 12, step = 30 * DAY;
  const buckets = Array.from({ length: months }, (_, i) => ({ i, inflow: 0, outflow: 0 }));
  for (const p of st.positions || []) {
    if (p.status !== 'live' || p.bond.market !== m) continue;
    const i = Math.floor((p.bond.maturity - h) / step);
    if (i < 0 || i >= months) continue;
    if (p.side === 'lend') buckets[i].inflow += p.bond.repayment * fracOf(p); else buckets[i].outflow += p.bond.repayment;
  }
  const max = Math.max(1, ...buckets.map(b => Math.max(b.inflow, b.outflow)));
  const totalIn = buckets.reduce((n, b) => n + b.inflow, 0), totalOut = buckets.reduce((n, b) => n + b.outflow, 0);
  return <section className={`${s.panel} ${s.ladder}`} aria-label={`${m} repayments by month`}>
    <div className={s.panelHead}><h2>Upcoming repayments <Tip text="Live bonds by the month they mature, in the market on the bar. Mint repays to you if the borrower pays; lavender is what you owe." /></h2><span className={s.grow} />
      <span className={s.legend}><span><i style={{ background: 'var(--zc-bid)' }} />In {amtU(totalIn, m)}</span><span><i style={{ background: 'var(--zc-ask)' }} />Out {amtU(totalOut, m)}</span></span></div>
    <div className={s.ladderBars}>{buckets.map(b => {
      const lab = st.unit === 'blocks' ? `+${blocksShort((b.i + 1) * step)}` : dateAt(h + b.i * step, h, { month: 'short' }).replace(/ \d{2}(\d{2})$/, ' ’$1');
      const hgt = v => (v > 0 ? `max(3px, ${(v / max) * 100}%)` : 0);
      return <div key={b.i} className={`${s.ladderCol} ${b.inflow || b.outflow ? '' : s.ladderEmpty}`} tabIndex={0}
        title={`${dateAt(h + b.i * step)} – ${dateAt(h + (b.i + 1) * step)}: in ${amtU(b.inflow, m)}, out ${amtU(b.outflow, m)}`} aria-label={`${lab}: ${amtU(b.inflow, m)} in, ${amtU(b.outflow, m)} out`}>
      <span className={s.ladderVal}>{b.inflow ? compact(b.inflow) : ''}</span>
      <span className={s.ladderUp}><i style={{ height: hgt(b.inflow) }} /></span>
      <span className={s.ladderDown}><i style={{ height: hgt(b.outflow) }} /></span>
      <span className={s.ladderVal}>{b.outflow ? compact(b.outflow) : ''}</span>
      <small>{lab}</small>
    </div>; })}</div>
  </section>;
}

export default function Portfolio({ st }) {
  const [tab, setTab] = useState('lend');
  const [modal, setModal] = useState(null);
  const h = st.height, oracle = st.oracle.price;
  const coverOf = p => (p.bond.rule === 'oracle' ? (p.bond.cov ?? (oracle > 0 ? coverage(p.bond.collateral, p.bond.repayment, p.bond.market, oracle) : null)) : null);
  const lend = (st.positions || []).filter(p => p.side === 'lend');
  const borrow = (st.positions || []).filter(p => p.side === 'borrow');
  const pnls = new Map(lend.map(p => [p.id, positionPnl(p, st)]));
  const open = [
    ...(st.openOrders || []).map(a => ({ type: 'ask', a })),
    ...(st.openAsks || []).map(a => ({ type: 'ask', a })),
    ...(st.openOffers || []).map(o => ({ type: 'offer', o })),
    ...(st.openLots || []).map(l => ({ type: 'lot', l })),
    ...(st.mintRequests || []).map(r => ({ type: 'mint', r })),
  ];
  const rawNfts = (st.wallet?.tokens || []).filter(t => t.kind === 'provision');
  const sum = (list, fn) => list.reduce((acc, p) => { const [m, v] = fn(p); if (v != null) acc[m] = (acc[m] || 0) + v; return acc; }, {});
  const lent = sum(lend.filter(p => p.status === 'live'), p => [p.bond.market, (p.bond.repayment || 0) * fracOf(p)]);
  const owed = sum(borrow, p => [p.bond.market, p.bond.repayment || 0]);
  const unreal = st.unrealized || { SigUSD: 0, ERG: 0 };
  const realized = st.realized || { SigUSD: 0, ERG: 0 };
  const close = () => setModal(null);
  const hfs = borrow.map(p => health(p.bond, oracle)).filter(v => v != null);
  const minHf = hfs.length ? Math.min(...hfs) : null;
  const attention = st.attention ?? borrow.filter(p => { const f = health(p.bond, oracle); return (f != null && f < 1.25) || p.bond.maturity - h < 2160; }).length;

  return <>
    <div className={s.pageHead}>
      <div><h1>Portfolio</h1><p>This node wallet’s positions, open boxes and activity on SigmaFi ZC.</p></div>
    </div>
    {(!st.hasKey || st.portfolioAuthError) && <div style={{ marginBottom: 14 }}>
      <Callout tone="warn" icon="lock">
        {st.portfolioAuthError || 'Enter your Lithos Client API key to load your wallet, positions and activity.'}{' '}
        <button type="button" className={s.btn_quiet} style={{ padding: 0, height: 'auto', textDecoration: 'underline' }} onClick={zc.openSettings}>Open settings</button>
      </Callout>
    </div>}
    <Overview st={st} lent={lent} owed={owed} unreal={unreal} realized={realized} minHf={minHf} attention={attention} holdings={lend.filter(p => p.status === 'live').length} loans={borrow.length} />
    <Ladder st={st} />
    <div className={s.row} style={{ margin: '14px 0' }}>
      <Seg label="Section" value={tab} onChange={setTab} options={[['lend', `Lending · ${lend.length}`], ['borrow', <>Borrowing · {borrow.length}{attention ? <Tag tone="warn">{attention}</Tag> : null}</>], ['open', `Open orders · ${open.length}`], ['wraps', `Wraps · ${st.wraps.length}`], ['activity', 'Activity']]} />
    </div>

    {tab === 'lend' && (lend.length ? <div className={s.posList}>{lend.map(p => {
      const b = p.bond, frac = fracOf(p), [label, t] = STATUS[p.status] || [p.status, null];
      const cov = coverOf(p), x = pnls.get(p.id);
      const canUnfrac = p.kind === 'shares' && (p.status === 'live' || p.status === 'maturedUnpaid') && !!p.actions?.claim?.enabled;
      const canClaim = !canUnfrac && (p.actions?.claim?.enabled || p.status === 'repaid' || p.status === 'claimable' || p.status === 'liquidated');
      const canPull = p.actions?.pull?.enabled || p.status === 'pullNeeded';
      const canLiquidate = p.actions?.liquidate?.enabled || p.status === 'maturedUnpaid' || p.status === 'matured';
      const canExtinguish = p.actions?.extinguish?.enabled || (p.borrowedByMe && p.kind === 'unit' && (p.status === 'live' || p.status === 'maturedUnpaid'));
      return <Row key={p.id} href={`${ROOT}/bond?id=${p.id}`} mark={<BondMark kind={p.kind} size={34} bond={b} units={p.units} count={shareCount(p)} oracle={oracle} />} title={<>{p.kind === 'shares' ? `${num(frac * 100, 2, 0)} shares · ${b.market}` : `${b.market} bond`}{p.borrowedByMe && <> <Tag tone="ask">Your loan</Tag></>}</>} sub={`${short(b.id)}${b.vault ? ` · ${b.vault}` : ''}`}
        stats={[
          ['Repays', x.face > 0 ? `${amt(x.face, b.market)} ${b.market}` : '—', null, x.paid != null ? `paid ${amt(x.paid, b.market)} · ${pct(x.entry)} entry` : 'cost unpriced'],
          ['Matures', b.maturity ? dateAt(b.maturity) : '—', null, b.maturity > h ? `${days(b.maturity - h)} left` : 'matured'],
          ['P&L', signed(x.pnl, v => amt(v, b.market)), tone(x.pnl), x.pnl == null ? 'unpriced' : `${signed(x.pnlPct, v => `${num(v, 2)}%`)}${x.heldApr != null ? ` · ${pct(x.heldApr)} APR held` : ''}`],
          ['Cover', cov == null ? (b.rule === 'oracle' ? '—' : 'Maturity rule') : <Cover value={cov} ratio={b.ratio} compact />],
          ['Status', label, t],
        ]}
        actions={<>
          {canExtinguish && <Button size="sm" variant="bid" onClick={() => setModal({ type: 'extinguish', b })}>Extinguish</Button>}
          {canUnfrac && <Button size="sm" variant="ghost" onClick={() => setModal({ type: 'claim', p })} title="Burn all 100 shares to recover the underlying bond unit">Un-fractionalize</Button>}
          {p.status === 'live' && <><Link className={`${s.btn} ${s.btn_ghost} ${s.btnSm}`} to={`${ROOT}/create?type=sell&id=${p.id}`}>Sell</Link>{p.kind === 'unit' && <Link className={`${s.btn} ${s.btn_quiet} ${s.btnSm}`} to={`${ROOT}/create?type=shares&id=${p.id}`}>Split</Link>}</>}
          {canPull && p.vaultId && <Button size="sm" variant="primary" onClick={() => setModal({ type: 'pull', p })}>Pull</Button>}
          {canClaim && <Button size="sm" variant="bid" onClick={() => setModal({ type: 'claim', p })}>Claim</Button>}
          {canLiquidate && <Button size="sm" variant="danger" onClick={() => setModal({ type: 'liquidate', p })}>Liquidate</Button>}
          {p.status === 'auction' && <Link className={`${s.btn} ${s.btn_ghost} ${s.btnSm}`} to={`${ROOT}/auctions`}>View auction</Link>}
        </>} />;
    })}</div> : <Empty icon="wallet" title="No lending positions"><Link to={ROOT} className={`${s.btn} ${s.btn_ghost}`}>Find a bond</Link></Empty>)}

    {tab === 'borrow' && (borrow.length ? <div className={s.posList}>{borrow.map(p => {
      const b = p.bond, cov = coverOf(p);
      const lp = b.rule === 'oracle' ? liquidationPrice(b.collateral, b.repayment, b.market, b.ratio) : null;
      const canExtinguish = !!(p.actions?.extinguish?.enabled || p.holdsUnit);
      const canRepay = p.actions?.repay ? !!p.actions.repay.enabled : b.maturity > h + 1;
      return <Row key={p.id} href={`${ROOT}/bond?id=${p.id}`} mark={<BondMark kind="unit" size={34} bond={b} oracle={oracle} />} title={<>{b.market} loan{canExtinguish && <> <Tag tone="bid">Unit in wallet</Tag></>}</>} sub={`${short(b.id)}${(b.collateral.tokens || []).length ? ` · ${b.collateral.tokens.map(tokenTitle).join(', ')}` : ''}`}
        stats={[
          ['You owe', `${amt(b.repayment, b.market)} ${b.market}`, 'ask', `borrowed ${amt(b.principal, b.market)}`],
          ['Due', b.maturity > h ? dateAt(b.maturity) : 'Now', b.maturity - h < 2160 ? 'warn' : null, b.maturity > h ? `${days(b.maturity - h)} left` : null],
          ['Health', <Health value={health(b, oracle)} />, null, cov == null ? null : `${Math.round(cov)}% cover · ${b.ratio}% ratio`],
          ['Liquidates', lp?.price ? `ERG ${lp.dir === 'below' ? '<' : '>'} $${num(lp.price, 3)}` : b.rule === 'oracle' ? 'Not on price' : 'At maturity', null, lp?.price && oracle > 0 ? `${num(Math.abs(oracle / lp.price - 1) * 100, 1)}% away` : null],
        ]}
        actions={<>
          {canExtinguish && <Button size="sm" variant="bid" onClick={() => setModal({ type: 'extinguish', b })}>Extinguish</Button>}
          <Button size="sm" variant="primary" disabled={!canRepay} title={!canRepay ? (p.actions?.repay?.reason || 'The bond has reached maturity') : undefined} onClick={() => setModal({ type: 'repay', p })}>Repay</Button>
          {b.rule === 'oracle' && <Button size="sm" variant="ghost" disabled={b.maturity <= h + 1} onClick={() => setModal({ type: 'add', p })}>Add collateral</Button>}
        </>} />;
    })}</div> : <Empty icon="wallet" title="No loans"><Link to={`${ROOT}/create?type=borrow`} className={`${s.btn} ${s.btn_ghost}`}>Borrow</Link></Empty>)}

    {tab === 'open' && (open.length ? <>
      {(st.openOffers || []).some(o => o.legacy) && <div style={{ marginBottom: 12 }}>
        <Callout tone="warn" icon="alert">
          Legacy lend offer detected: offers marked <b>Legacy</b> use the pre-upgrade <code>LendOffer</code> contract. They remain active, matchable and cancellable — cancel and recreate them to move onto the upgraded contract.
        </Callout>
      </div>}
      <div className={s.posList}>{open.map(x => {
      if (x.type === 'ask') {
        const i = askInfo(x.a, st);
        return <Row key={x.a.id} href={`${ROOT}/bond?id=${x.a.id}`} mark={<BondMark kind={x.a.kind} size={34} bond={x.a.kind === 'order' ? x.a : x.a.bond} order={x.a.kind === 'order' ? x.a : null} units={x.a.units} count={shareCount(x.a)} oracle={oracle} />} title={x.a.kind === 'order' ? 'Borrow order' : x.a.kind === 'shares' ? 'Share ask' : 'Bond ask'} sub={`${x.a.market} · ${pricingName(x.a)} · expires ${dateAt(x.a.expiry)}${x.a.pending ? ' · pending' : ''}`}
          stats={[[x.a.pricing === 'window' ? 'Best APR' : 'APR now', pct(i.q?.yield), 'ask'], ['Curve', <AskSpark ask={x.a} h={h} w={80} height={18} />], [x.a.kind === 'order' ? 'You receive' : 'Price', i.q ? `${amt(i.q.cost, x.a.market)} ${x.a.market}` : '—'], ['Status', x.a.pending ? 'Pending' : i.usable ? 'Resting' : i.reason, x.a.pending ? 'warn' : i.usable ? 'bid' : 'warn']]}
          actions={<Button size="sm" variant="ghost" onClick={() => setModal({ type: 'cancel', id: x.a.id })}>Cancel</Button>} />;
      }
      if (x.type === 'offer') {
        const i = offerInfo(x.o), r = offerPnl(x.o, st), m = x.o.market;
        return <Row key={x.o.id} href={`${ROOT}/offer?id=${x.o.id}`} mark={<OfferMark size={34} market={m} />} title={<>Lend offer{x.o.legacy && <> <Tag tone="warn" title="Pre-upgrade LendOffer contract — cancel and recreate on the upgraded contract">Legacy</Tag></>}</>} sub={`${m} · ${days(x.o.minBlocks)}–${days(x.o.maxBlocks)} · floor ${x.o.floor}%${x.o.legacy ? ' · cancel & recreate on upgraded contract' : ''}${x.o.pending ? ' · pending' : ''}`}
          stats={[['Capital left', `${amt(x.o.capital, m)} ${m}`, 'bid', `of ${compact(r.funded)} funded`], ['Deployed', `${amt(r.deployed, m)} ${m}`, null, r.rows.length ? `${r.rows.length} bond${r.rows.length === 1 ? '' : 's'} · ${pct(r.avgEntry)} avg` : 'nothing bought yet'], ['P&L', signed(r.pnl, v => amt(v, m)), tone(r.pnl), r.rows.length ? `${signed(r.pnlPct, v => `${num(v, 2)}%`)} of funded` : null], ['Curve', <Spark points={x.o.points} w={80} h={18} />, null, `min ${pct(x.o.minYield)}`], ['Status', x.o.pending ? 'Pending' : i.ok ? 'Bidding' : i.reason, x.o.pending ? 'warn' : i.ok ? 'bid' : 'warn']]}
          actions={<Button size="sm" variant="ghost" onClick={() => setModal({ type: 'cancel', id: x.o.id })}>Cancel</Button>} />;
      }
      if (x.type === 'mint') {
        return <Row key={x.r.id} href={`${ROOT}/bond?id=${x.r.bondId}`} mark={<BondMark kind="shares" size={34} />} title="Share mint request" sub={`Bond ${short(x.r.bondId)}${x.r.pending ? ' · pending' : ''}`}
          stats={[['Request', short(x.r.boxId)], ['Status', x.r.pending ? 'Pending' : 'Waiting for batcher', 'warn']]}
          actions={<><Button size="sm" variant="ghost" onClick={() => setModal({ type: 'mint', id: x.r.boxId, label: 'Mint bond shares' })}>Run batcher</Button><Button size="sm" variant="quiet" onClick={() => setModal({ type: 'cancel', id: x.r.boxId })}>Cancel</Button></>} />;
      }
      const price = x.l.priceNow ?? lotPrice(x.l, h);
      return <Row key={x.l.id} href={`${ROOT}/auctions`} mark={<Token t={x.l.items[0] || { ticker: 'ERG' }} size={34} />} title="Sale auction" sub={`${x.l.items.map(tokenTitle).join(', ') || short(x.l.id)}${x.l.erg ? ' + ERG' : ''}${x.l.pending ? ' · pending' : ''}`}
        stats={[['Price now', price == null ? 'Expired' : `${amt(price, x.l.market)} ${x.l.market}`], ['Floor', `${amt(x.l.floor, x.l.market)}`], ['Ends', dateAt(x.l.expiry)], ['Status', x.l.pending ? 'Pending' : price == null ? 'Refundable' : 'Selling', x.l.pending ? 'warn' : 'bid']]}
        actions={<Button size="sm" variant="ghost" onClick={() => setModal({ type: 'cancel', id: x.l.id })}>Cancel</Button>} />;
    })}</div></> : <Empty icon="book" title="No open orders" />)}

    {tab === 'wraps' && <div className={s.posList}>
      {rawNfts.map(t => <Row key={t.id} href={`${ROOT}/create?type=wrap`} mark={<Token t={t} size={34} />} title={tokenTitle(t)} sub={`${t.pool} · ${short(t.id)} · not wrapped`} stats={[['Liquidity', t.liquidity], ['Fees', t.fees], ['', ''], ['Status', 'Raw NFT', 'warn']]} actions={<Button size="sm" variant="primary" onClick={() => setModal({ type: 'wrap', t })}>Wrap</Button>} />)}
      {st.wraps.map(w => <Row key={w.id} href={`${ROOT}/create?type=wrap`} mark={<Token t={w.receipt} size={34} state={w.state} />} title={tokenTitle(w.receipt)} sub={`${w.receipt.ticker} · ${tokenPool(w.receipt) || 'LithosDex'}`} stats={[['Reserve', '0.03 ERG'], ['Refresh', w.refreshFrom ? dateAt(w.refreshFrom) : '—'], ['', ''], ['Status', w.state === 'requested' ? 'Minting' : w.inWallet ? 'In wallet' : 'Pledged', w.state === 'requested' ? 'warn' : 'bid']]}
        actions={w.state === 'requested'
          ? <><Button size="sm" variant="ghost" onClick={() => setModal({ type: 'mint', id: w.boxId, label: 'Mint wrap receipt' })}>Run batcher</Button><Button size="sm" variant="quiet" onClick={() => setModal({ type: 'cancel', id: w.boxId })}>Cancel</Button></>
          : w.inWallet ? <Button size="sm" variant="ghost" onClick={() => setModal({ type: 'unwrap', w })}>Unwrap</Button> : null} />)}
      {!rawNfts.length && !st.wraps.length && <Empty icon="wrap" title="No LithosDex positions" />}
    </div>}

    {tab === 'activity' && (st.activity.length
      ? <div className={`${s.panel} ${s.activity}`}>{st.activity.slice(0, 50).map(a => <div key={a.id}><span className={`${s.mono} ${s.dim}`}>{a.status === 'pending' ? 'pending' : `#${num(a.h, 0, 0)}`}</span><span>{a.text}</span></div>)}</div>
      : <Empty icon="clock" title="Nothing yet">{st.activityStatus === 'not-configured' ? 'Wallet history is off until sigmafi.zc.fillsFromHeight is configured on the Lithos Client.' : 'Actions you take appear in this list.'}</Empty>)}

    {modal?.type === 'repay' && <Repay pos={modal.p} st={st} onClose={close} />}
    {modal?.type === 'extinguish' && <Extinguish bond={modal.b} st={st} onClose={close} />}
    {modal?.type === 'add' && <AddCollateral pos={modal.p} st={st} onClose={close} />}
    {modal?.type === 'claim' && <Claim pos={modal.p} st={st} onClose={close} />}
    {modal?.type === 'cancel' && <Cancel id={modal.id} onClose={close} />}
    {modal?.type === 'wrap' && <Wrap token={modal.t} st={st} onClose={close} />}
    {modal?.type === 'liquidate' && <WriteConfirm
      title="Liquidate bond"
      eyebrow={`${modal.p.bond.market} · ${short(modal.p.bond.id)}`}
      market={modal.p.bond.market}
      buttonLabel="Liquidate"
      buttonVariant="danger"
      checkFn={() => api.checkLiquidate(modal.p.bond.id, {})}
      sendFn={limits => api.liquidate(modal.p.bond.id, limits ? { limits } : {})}
      rows={[['Bond', short(modal.p.bond.id)], ['Repayment', amtU(modal.p.bond.repayment, modal.p.bond.market)]]}
      onClose={close}
    />}
    {modal?.type === 'pull' && <WriteConfirm
      title="Pull settlement into share vault"
      eyebrow={`Vault · ${short(modal.p.vaultId)}`}
      market="ERG"
      buttonLabel="Pull settlement"
      buttonVariant="primary"
      checkFn={() => api.checkPullVault(modal.p.vaultId, {})}
      sendFn={limits => api.pullVault(modal.p.vaultId, limits ? { limits } : {})}
      rows={[['Vault', short(modal.p.vaultId)], ['Bond', short(modal.p.bond.id)]]}
      onClose={close}
    />}
    {modal?.type === 'mint' && <WriteConfirm
      title={modal.label || 'Run mint'}
      eyebrow={`Mint · ${short(modal.id)}`}
      market="ERG"
      buttonLabel="Run mint"
      buttonVariant="primary"
      checkFn={() => api.checkMint(modal.id, {})}
      sendFn={limits => api.mint(modal.id, limits ? { limits } : {})}
      rows={[['Request box', short(modal.id)]]}
      onClose={close}
    />}
    {modal?.type === 'unwrap' && <WriteConfirm
      title="Unwrap custody receipt"
      eyebrow={`Receipt · ${short(modal.w.receiptId)}`}
      market="ERG"
      buttonLabel="Unwrap"
      buttonVariant="primary"
      checkFn={() => api.checkUnwrap(modal.w.receiptId, {})}
      sendFn={limits => api.unwrap(modal.w.receiptId, limits ? { limits } : {})}
      rows={[['Receipt', short(modal.w.receiptId)], ['Releases', tokenTitle(modal.w.token)]]}
      onClose={close}
    />}
  </>;
}
