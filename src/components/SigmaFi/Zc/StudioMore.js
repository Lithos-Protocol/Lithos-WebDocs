import React, { useMemo, useState } from 'react';
import { zc } from './store';
import { bestSourceFor, offerInfo } from './market';
import { DAY, SHARES, YEAR, coverage, priceForYield, yieldForPrice, lineAt, offerYieldAt, roundUp } from './math';
import { ScheduleEditor, TimeEditor } from './editors';
import { BondMark, Button, Check, Cover, DurIn, Field, Icon, NumIn, Seg, Tag, Empty, tokenTitle, tokenPool } from './ui';
import { pct, amt, amtU, days, num, short, when, whenFull, durAlt } from './format';
import { Callout, LotItems, TokenDot, Wrap } from './modals';
import { Checks, Section, Ticket, TokenPicker, useMarketCurves } from './Studio';
import { ROOT, useNav } from './Shell';
import s from './zc.module.css';

const posLabel = p => `${p.kind === 'shares' ? `${num(p.units / SHARES * 100, 2, 0)} shares` : 'Bond unit'} · ${p.bond.market} · ${short(p.bond.id)}`;

function PositionPicker({ list, value, onChange, st }) {
  if (!list.length) return <Empty icon="layers" title="Nothing to choose">Bonds you hold show up here.</Empty>;
  return <div className={s.picker}>{list.map(p => <button key={p.id} className={s.pickRow} aria-pressed={value === p.id} onClick={() => onChange(p.id)}>
    <BondMark kind={p.kind === 'shares' ? 'shares' : 'unit'} size={30} />
    <span><strong>{posLabel(p)}</strong><small>Repays {amtU(p.bond.repayment * (p.kind === 'shares' ? p.units / SHARES : 1), p.bond.market)} · {when(p.bond.maturity)} ({days(p.bond.maturity - st.height)})</small></span>
    {p.bond.rule === 'oracle' ? <Cover value={coverage(p.bond.collateral, p.bond.repayment, p.bond.market, st.oracle.price)} ratio={p.bond.ratio} compact /> : <Tag>Maturity rule</Tag>}
  </button>)}</div>;
}

/* ---------------- Sell a bond or shares ---------------- */
export function SellStudio({ st, params }) {
  const list = st.positions.filter(p => p.side === 'lend' && p.status === 'live' && p.bond.maturity - st.height > 1);
  const match = st.offers.find(o => o.id === params.get('match'));
  const [pid, setPid] = useState(params.get('id') || list.find(p => !match || p.bond.market === match.market)?.id);
  const pos = list.find(p => p.id === pid);
  if (!pos) return <Section title="Choose what to sell"><PositionPicker list={list} value={pid} onChange={setPid} st={st} /></Section>;
  return <SellForm key={pid} st={st} pos={pos} list={list} setPid={setPid} match={match} />;
}

function SellForm({ st, pos, list, setPid, match }) {
  const go = useNav();
  const h = st.height, pid = pos.id;
  const market = pos.bond.market;
  const mk = useMarketCurves(st, market, 125);
  const D0 = pos.bond.maturity - h;
  const bidAtD = d => (match ? offerYieldAt(match, d) : lineAt(mk.bidLine, d));
  const [pricing, setPricing] = useState('yield');
  const [share, setShare] = useState(null);
  const [tpState, setTp] = useState(null);
  const [pricePct, setPricePct] = useState(null);
  const [floorP, setFloorP] = useState(null);
  const [guardOn, setGuardOn] = useState(false);
  const [guard, setGuard] = useState(null);
  const [expiryDays, setExpiryDays] = useState(7);
  const b = pos.bond;
  const units = pos.kind === 'shares' ? Math.round(Math.min(pos.units, (share ?? pos.units / SHARES * 100) / 100 * SHARES)) : 1;
  const face = b.repayment * (pos.kind === 'shares' ? units / SHARES : 1);
  const expiryH = h + Math.round(expiryDays * DAY);
  const start = Math.round(bidAtD(D0) ?? 800);
  const tp = tpState || { h0: h, y0: start, h1: Math.min(expiryH, b.maturity - 4), y1: start };
  const dAt = at => b.maturity - at;
  const cost = pricing === 'yield' ? Math.max(floorP || 0, roundUp(priceForYield(face, tp.y0, D0), market)) : pricePct ? roundUp(face * pricePct / 100, market) : null;
  const y = cost ? yieldForPrice(face, cost, D0) : null;
  const ask = cost ? { market, kind: pos.kind === 'shares' ? 'shares' : 'unit', pricing, units, minFill: pos.kind === 'shares' ? Math.ceil(SHARES / (b.repayment * 100)) : 1, price: pricing === 'fixed' ? cost : null, floor: pricing === 'yield' ? floorP || 0 : null,
    tp: pricing === 'yield' ? tp : null, guard: guardOn ? { ratio: guard ?? b.ratio + 25, age: 30 } : null, expiry: expiryH, bond: b } : null;
  const cov = b.rule === 'oracle' ? coverage(b.collateral, b.repayment, market, st.oracle.price) : null;
  const hits = useMemo(() => {
    if (!ask) return [];
    const probe = { ...ask, id: 'probe', flags: { origin: true, expression: true, disclosed: true } };
    return st.offers.filter(o => o.market === market && offerInfo(o, st).ok && !o.owner).map(o => bestSourceFor(o, { ...st, asks: [probe] })).filter(Boolean);
  }, [JSON.stringify(ask), st.revision]);
  const post = () => { zc.postAsk(ask, pos.id); go(`${ROOT}/portfolio`); };
  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Position" aside={list.length > 1 ? <select value={pid} onChange={e => setPid(e.target.value)} aria-label="Position">{list.map(p => <option key={p.id} value={p.id}>{posLabel(p)}</option>)}</select> : null}>
        <div className={s.fields}>
          <Field label="Repays" hint={`${when(b.maturity)} · ${days(D0)} left`}><strong className={`${s.num} ${s.fieldValue}`}>{amtU(b.repayment, market)}</strong></Field>
          <Field label="Cover" hint={b.rule === 'oracle' ? `Liquidates under ${b.ratio}%` : 'Maturity rule'}><span className={s.fieldValue}><Cover value={cov} ratio={b.ratio} /></span></Field>
          {pos.kind === 'shares' && <Field label="Shares to sell" hint={`You hold ${num(pos.units / SHARES * 100, 2, 0)}`}><NumIn value={share ?? pos.units / SHARES * 100} onChange={setShare} max={pos.units / SHARES * 100} suffix="of 100" /></Field>}
        </div>
      </Section>
      <Section title="Price" sub={match ? `Matching offer ${short(match.id)}` : null} aside={<Seg label="Pricing" value={pricing} onChange={setPricing} options={[['yield', 'Moving APR'], ['fixed', 'Fixed price']]} />}>
        {pricing === 'yield' ? <>
          <div className={s.row}>
            <Button size="sm" variant="ghost" onClick={() => setTp({ ...tp, y0: Math.round(bidAtD(D0) ?? tp.y0), y1: Math.round(bidAtD(D0) ?? tp.y1) })}>Best bid {pct(bidAtD(D0))} · sells now</Button>
            <Button size="sm" variant="ghost" onClick={() => { const a = lineAt(mk.askLine, D0); if (a != null) setTp({ ...tp, y0: Math.round(a), y1: Math.round(a) }); }}>Best ask {pct(lineAt(mk.askLine, D0))}</Button>
          </div>
          <TimeEditor tp={tp} onChange={setTp} h={h} end={expiryH} dAt={dAt} face={face} floor={floorP} bidAt={at => bidAtD(dAt(at))} label="sell" />
          <div className={s.fields}><Field label="Price floor" hint="Never sells under this"><NumIn value={floorP} onChange={setFloorP} suffix={market} placeholder="none" /></Field><Field label="Ask expires" hint={whenFull(expiryH)}><DurIn value={expiryDays} onChange={v => setExpiryDays(Math.max(0.1, v || 7))} aria-label="Ask expires in" /></Field></div>
        </> : <div className={s.fields}>
          <Field label="Price" hint={pricePct ? `${amtU(face * pricePct / 100, market)} for ${amtU(face, market)} face` : 'Percent of face'}><NumIn value={pricePct} onChange={setPricePct} suffix="% of face" placeholder="98.50" /></Field>
          <Field label="Ask expires" hint={whenFull(expiryH)}><DurIn value={expiryDays} onChange={v => setExpiryDays(Math.max(0.1, v || 7))} aria-label="Ask expires in" /></Field>
        </div>}
      </Section>
      {b.rule === 'oracle' && <Section title="Sale guard" sub="Stops sales while cover is thin, so a buyer cannot pay face and liquidate for the collateral." aside={<Check checked={guardOn} onChange={setGuardOn}>On</Check>}>
        {guardOn && <div className={s.fields}><Field label="Minimum cover" hint="At an oracle no older than 30 blocks"><NumIn value={guard ?? b.ratio + 25} onChange={setGuard} suffix="%" /></Field></div>}
      </Section>}
    </div>
    <div className={s.studioSide}>
      <Ticket market={market} title={pos.kind === 'shares' ? 'Share ask' : 'Bond ask'} hero={cost ? amt(cost, market) : '—'} unit={market} heroSub={pricing === 'yield' ? 'If bought now' : 'Fixed'}
        cells={[['Buyer earns', pct(y), pricing === 'yield' && tp.y1 !== tp.y0 ? `→ ${pct(tp.y1)}` : 'to maturity', 'ask'], ['Price', cost ? `${num(cost / face * 100, 2)}%` : '—', 'of face'], ['Face', amt(face, market), market], ['Expires', when(expiryH), days(expiryH - h)]]}
        action={<Button variant="primary" size="lg" disabled={!ask} onClick={post} style={{ width: '100%' }}>List for sale</Button>}>
        {hits.length ? <Callout tone="bid" icon="bolt">Sells now to {hits.length} offer{hits.length > 1 ? 's' : ''}.</Callout> : <Callout icon="clock">Rests until a bid meets it.</Callout>}
        <Checks items={[cov != null && cov < b.ratio && ['no', 'This bond is under its ratio. Liquidating it pays you the collateral.'], guardOn && cov < (guard ?? b.ratio + 25) && ['note', 'The guard pauses sales at today’s cover.']]} />
      </Ticket>
    </div>
  </div>;
}

/* ---------------- Split a bond into shares ---------------- */
export function SharesStudio({ st, params }) {
  const go = useNav();
  const h = st.height;
  const list = st.positions.filter(p => p.side === 'lend' && p.status === 'live' && p.kind === 'unit');
  const [pid, setPid] = useState(params.get('id') || list[0]?.id);
  const pos = list.find(p => p.id === pid);
  const [type, setType] = useState('selective');
  const [sched, setSched] = useState({ start: h, opening: null, end: h + 720, floor: null, expiry: h + 2160 });
  if (!pos) return <Section title="Choose a bond"><PositionPicker list={list} value={pid} onChange={setPid} st={st} /></Section>;
  const set = (k, v) => setSched({ ...sched, [k]: v });
  const ready = sched.opening > 0 && sched.floor > 0 && sched.floor <= sched.opening;
  const submit = () => { zc.split(pos.id, { type, openBps: sched.opening * 100, floorBps: sched.floor * 100, length: sched.end - sched.start, expiry: sched.expiry - sched.start, threshold: type === 'selective' ? 100 : null }); go(`${ROOT}/portfolio`); };
  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Bond"><PositionPicker list={list} value={pid} onChange={setPid} st={st} /></Section>
      <Section title="If it is liquidated" sub="How the collateral turns back into the repayment asset for holders.">
        <div className={s.choiceRow}>
          <button className={s.choice} aria-pressed={type === 'selective'} onClick={() => setType('selective')}><strong>Selective</strong><small>Auctions only items too thin to split (under 100 raw units). The rest is paid in kind.</small></button>
          <button className={s.choice} aria-pressed={type === 'dutch'} onClick={() => setType('dutch')}><strong>Dutch</strong><small>Always auctions the collateral for the repayment asset.</small></button>
        </div>
        <div className={s.fields}>
          <Field label="Opening" hint="Of the repayment"><NumIn value={sched.opening} onChange={v => set('opening', v)} suffix="%" placeholder="100" /></Field>
          <Field label="Floor" hint="Lend offers check this"><NumIn value={sched.floor} onChange={v => set('floor', v)} suffix="%" placeholder="90" /></Field>
          <Field label="Falls over" hint={`From liquidation · ${durAlt(sched.end - sched.start)}`}><DurIn of="blocks" value={sched.end - sched.start} onChange={v => set('end', sched.start + Math.max(1, v || 720))} aria-label="Falls over" /></Field>
          <Field label="Held until" hint={`From liquidation · ${durAlt(sched.expiry - sched.start)}`}><DurIn of="blocks" value={sched.expiry - sched.start} onChange={v => set('expiry', sched.start + Math.max(sched.end - sched.start, v || 2160))} aria-label="Held until" /></Field>
        </div>
        {ready ? <ScheduleEditor sched={sched} onChange={setSched} h={h} unit="%" lockStart yLabel={v => `${num(v, 0, 0)}%`} color="var(--zc-warn)" /> : <Callout icon="curve">Set an opening and a floor to draw the auction.</Callout>}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market={pos.bond.market} title="Share split" hero="100" unit="shares" heroSub="1 share = 1% of the bond"
        cells={[['Vault', type === 'selective' ? 'Selective' : 'Dutch'], ['Auction', ready ? `${sched.opening}% → ${sched.floor}%` : '—', ready ? `over ${days(sched.end - sched.start)}` : null], ['Fees', '0.01 ERG', 'mint + pull'], ['Offers buy it', type ? 'Yes' : '—', 'within their bounds']]}
        action={<Button variant="primary" size="lg" disabled={!ready} onClick={submit} style={{ width: '100%' }}>Split into shares</Button>}>
        <Checks items={[!(sched.opening > 0 && sched.floor > 0) && ['note', 'Opening and floor are yours to set.'], sched.opening > 0 && sched.floor > sched.opening && ['no', 'The floor must be at or under the opening.']]} />
      </Ticket>
    </div>
  </div>;
}

/* ---------------- Sale auction (lot) ---------------- */
export function LotStudio({ st }) {
  const go = useNav();
  const h = st.height, market = st.market;
  const [items, setItems] = useState([]);
  const [erg, setErg] = useState(null);
  const [sched, setSched] = useState({ start: h, opening: null, end: h + 720, floor: null, expiry: h + 2880 });
  const [wrapTok, setWrapTok] = useState(null);
  const basket = items.filter(t => t.amount > 0);
  const value = basket.reduce((n, t) => n + (t.usd ? t.usd * t.amount : 0), 0) + (market === 'SigUSD' ? (erg || 0) * st.oracle.price : 0);
  const ref = value ? (market === 'ERG' ? value / st.oracle.price : value) : null;
  const ergShort = market === 'SigUSD' && (erg || 0) + 0.003 > st.wallet.ERG;
  const ready = basket.length > 0 && sched.opening > 0 && sched.floor > 0 && sched.floor <= sched.opening && !ergShort;
  const set = (k, v) => setSched({ ...sched, [k]: v });
  const submit = () => { zc.postLot({ market, items: basket, erg: market === 'SigUSD' ? erg || 0 : 0, ...sched, refundFee: 0.002 }); go(`${ROOT}/auctions`); };
  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Basket" sub="Sold whole to the first buyer.">
        <TokenPicker st={st} picked={items} setPicked={setItems} onWrap={setWrapTok} filter={t => t.id !== st.wallet.tokens.find(x => x.ticker === market)?.id} />
        {market === 'SigUSD' && <div className={s.fields2}><Field label="ERG in the lot" hint={`Wallet ${amtU(st.wallet.ERG, 'ERG')}`}><NumIn value={erg} onChange={setErg} suffix="ERG" placeholder="0" /></Field></div>}
      </Section>
      <Section title="Price" sub={`Paid in ${market}. Falls from the opening to the floor, then holds until expiry.`}>
        <div className={s.fields}>
          <Field label="Opening"><NumIn value={sched.opening} onChange={v => set('opening', v)} suffix={market} placeholder="0" /></Field>
          <Field label="Floor"><NumIn value={sched.floor} onChange={v => set('floor', v)} suffix={market} placeholder="0" /></Field>
          <Field label="Starts in" hint={whenFull(sched.start)}><DurIn of="blocks" value={sched.start - h} onChange={v => { const st0 = h + Math.max(0, v || 0), len = sched.end - sched.start, hold = sched.expiry - sched.end; setSched({ ...sched, start: st0, end: st0 + len, expiry: st0 + len + hold }); }} aria-label="Starts in" /></Field>
          <Field label="Falls over" hint={`To the floor by ${when(sched.end)}`}><DurIn of="blocks" value={sched.end - sched.start} onChange={v => { const end = sched.start + Math.max(1, v || DAY); setSched({ ...sched, end, expiry: Math.max(sched.expiry, end + 1) }); }} aria-label="Falls over" /></Field>
        </div>
        {ready ? <ScheduleEditor sched={sched} onChange={setSched} h={h} unit={market} reference={ref} refLabel={ref ? `oracle value ≈ ${num(ref, 2)}` : null} /> : <Callout icon="curve">Add items and set an opening and a floor to draw the schedule.</Callout>}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market={market} title="Sale auction" hero={sched.opening ? amt(sched.opening, market) : '—'} unit={market} heroSub={sched.floor ? `Falls to ${amtU(sched.floor, market)} by ${when(sched.end)}` : 'Opening price'}
        cells={[['Items', basket.length + (erg ? 1 : 0) || '—'], ['Floor held', when(sched.expiry), days(sched.expiry - sched.end)], ['Value', ref ? `≈ ${amt(ref, market)}` : 'unpriced', 'where an oracle prices it'], ['Refund fee', '0.002 ERG', 'after expiry']]}
        action={<Button variant="primary" size="lg" disabled={!ready} onClick={submit} style={{ width: '100%' }}>Post auction</Button>}>
        {basket.length > 0 && <LotItems items={basket} erg={erg} />}
        <Checks items={[!basket.length && ['note', 'Pick what to sell.'], basket.length > 0 && !(sched.opening && sched.floor) && ['note', 'Opening and floor are yours to set.'], sched.opening > 0 && sched.floor > sched.opening && ['no', 'The floor must be at or under the opening.'], ergShort && ['no', `Your wallet holds ${amtU(st.wallet.ERG, 'ERG')}.`], ref && sched.floor && sched.floor < ref * 0.7 && ['note', 'The floor is well under the oracle value.']]} />
      </Ticket>
    </div>
    {wrapTok && <Wrap token={wrapTok} st={st} onClose={() => setWrapTok(null)} />}
  </div>;
}

/* ---------------- Wrap a LithosDex NFT ---------------- */
export function WrapStudio({ st }) {
  const [wrapTok, setWrapTok] = useState(null);
  const raw = st.wallet.tokens.filter(t => t.kind === 'provision');
  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="LithosDex positions in your wallet" sub="Wrap before you pledge, sell or auction one. The receipt trades; the NFT never leaves its vault until you unwrap.">
        {raw.length ? <div className={s.picker}>{raw.map(t => <div key={t.id} className={s.pickRow}><TokenDot t={t} size={30} /><span><strong>{tokenTitle(t)}</strong><small>{t.pool} · {t.liquidity} · fees {t.fees}</small></span><Button size="sm" variant="primary" icon="wrap" onClick={() => setWrapTok(t)}>Wrap</Button></div>)}</div> : <Empty icon="box" title="No unwrapped positions" />}
      </Section>
      <Section title="Your wraps">
        {st.wraps.length ? <div className={s.picker}>{st.wraps.map(w => <div key={w.id} className={s.pickRow}><TokenDot t={w.receipt} state={w.state} size={30} /><span><strong>{tokenTitle(w.receipt)}</strong><small>{w.receipt.ticker} · {tokenPool(w.receipt) || 'LithosDex'}</small></span>
          <span className={s.row}>{w.state === 'requested' ? <><Tag tone="warn">Minting</Tag><Button size="sm" variant="ghost" onClick={() => zc.mintWraps()}>Run batcher</Button><Button size="sm" variant="quiet" onClick={() => zc.unwrap(w.id)}>Cancel</Button></> : st.wallet.tokens.some(t => t.id === w.receipt.id) ? <><Tag tone="bid">In wallet</Tag><Button size="sm" variant="ghost" onClick={() => zc.unwrap(w.id)}>Unwrap</Button></> : <Tag>Pledged</Tag>}</span></div>)}</div> : <Empty icon="wrap" title="No wraps yet" />}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market="ERG" title="Custody wrap" hero="0.036" unit="ERG" heroSub="Mint fee, refresh reserve and miner fee"
        cells={[['Receipt', 'ZCS-Wrap-…', '3 units minted'], ['Reserve', '0.03 ERG', 'about six years'], ['Unwrap', 'Any time', 'burns all 3 units'], ['Pool fees', 'Keep accruing', 'claim after unwrap']]}>
        <Callout icon="shield">A box holding the raw NFT lets whoever spends it drain the position. Orders, bonds, asks and lots take the receipt instead.</Callout>
      </Ticket>
    </div>
    {wrapTok && <Wrap token={wrapTok} st={st} onClose={() => setWrapTok(null)} />}
  </div>;
}
