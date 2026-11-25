import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api';
import { useCurves, useLookup, useSimulate } from './store';
import {
  SIGUSD_ID,
  buildAskBody,
  buildFractionalizeBody,
  buildLotBody,
  fromErg,
} from './adapter';
import { DAY, DEFAULT_COVER, MIN_COVER, YEAR, shareCount, shareFrac, coverage, liquidationPrice, priceForYield, yieldForPrice, lineAt, offerYieldAt, roundUp, twoPointAt } from './math';
import Chart, { niceDomain } from './Chart';
import { paidOf, signed, tone } from './pnl';
import { ScheduleEditor, TimeEditor } from './editors';
import { FullYieldCurveView, feeAdjustedBidBps } from './StudioMarketChart';
import { BondMark, Button, Check, Cover, DurIn, Field, HoloMark, Icon, Label, NumIn, Seg, Tag, Empty, tokenTitle, tokenPool } from './ui';
import { pct, amt, amtU, days, dateAt, num, short, when, whenFull, durAlt, axisFromNow } from './format';
import { Callout, Cancel, Hero, LotItems, TokenDot, Wrap, WriteConfirm } from './modals';
import { Checks, FixedChart, Section, Ticket, TokenPicker, useMarketCurves } from './Studio';
import { ROOT, useNav, useOutside } from './Shell';
import { bestAskNear } from './market';
import s from './zc.module.css';

const posLabel = p => `${p.kind === 'shares' ? `${num(shareFrac(p) * 100, 2, 0)} shares` : 'Bond unit'} · ${p.bond.market} · ${short(p.bond.id)}`;

function PositionPicker({ list, value, onChange, st }) {
  if (!list.length) return <Empty icon="layers" title={st.hasKey ? 'Nothing to choose' : 'API key required'}>{st.hasKey ? 'Bonds you hold show up here.' : 'Set your API key in Settings to load bonds in your wallet.'}</Empty>;
  return <div className={s.picker}>{list.map(p => <button key={p.id} className={s.pickRow} aria-pressed={value === p.id} onClick={() => onChange(p.id)}>
    <BondMark kind={p.kind === 'shares' ? 'shares' : 'unit'} size={30} />
    <span><strong>{posLabel(p)}</strong><small>Repays {amtU(p.bond.repayment * shareFrac(p), p.bond.market)} · {when(p.bond.maturity)} ({days(Math.max(0, p.bond.maturity - st.height))})</small></span>
    {p.bond.rule === 'oracle' ? <Cover value={p.bond.cov ?? coverage(p.bond.collateral, p.bond.repayment, p.bond.market, st.oracle.price)} ratio={p.bond.ratio} compact /> : <Tag>Maturity rule</Tag>}
  </button>)}</div>;
}

/* The position being sold, as a menu of rich rows instead of a native select. */
function PositionSelect({ list, value, onChange, st }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useOutside(ref, open, () => setOpen(false));
  const cur = list.find(p => p.id === value);
  const kindOf = p => (p.kind === 'shares' ? 'shares' : 'unit');
  return <div className={s.menuWrap} ref={ref}>
    <button className={s.posSelect} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="listbox" aria-label="Choose the position to sell">
      <BondMark kind={kindOf(cur)} size={18} />
      <span><strong>{cur.kind === 'shares' ? `${num(shareFrac(cur) * 100, 2, 0)} shares` : 'Bond unit'}</strong><small>{short(cur.bond.id)}</small></span>
      <b className={s.posSelectCount} title={`${list.length} positions you can sell`}>{list.length}</b>
      <Icon name="down" size={14} />
    </button>
    {open && <div className={`${s.menu} ${s.posMenu}`} role="listbox" aria-label="Positions">{list.map(p => {
      const cov = p.bond.rule === 'oracle' ? (p.bond.cov ?? coverage(p.bond.collateral, p.bond.repayment, p.bond.market, st.oracle.price)) : null;
      return <button key={p.id} role="option" aria-selected={p.id === value} onClick={() => { onChange(p.id); setOpen(false); }}>
        <BondMark kind={kindOf(p)} size={22} />
        <span className={s.posOptText}><strong>{p.kind === 'shares' ? `${num(shareFrac(p) * 100, 2, 0)} shares` : 'Bond unit'} · {p.bond.market} <em>{short(p.bond.id)}</em></strong><small>{amtU(p.bond.repayment * shareFrac(p), p.bond.market)} · {when(p.bond.maturity)} · {days(Math.max(0, p.bond.maturity - st.height))}</small></span>
        {cov != null ? <b className={`${s.posOptCov} ${cov < p.bond.ratio ? s.bad : cov < p.bond.ratio + 25 ? s.warn : s.bid}`}>{Math.round(cov)}%</b> : <Tag>Maturity</Tag>}
      </button>;
    })}</div>}
  </div>;
}

/* The sale guard, set from the ticket: a switch, a slider for the minimum cover (with a tick at
 * today's cover), and its state: off, passing (with the ERG price that would pause it) or paused. */
function GuardStatus({ b, on, ratio, cov, st, onToggle, onRatio }) {
  if (b.rule !== 'oracle') return <div className={s.guardStatus}><Icon name="shield" size={15} /><span><strong>Sale guard</strong><small>Not needed: a maturity-rule bond cannot be liquidated early.</small></span><span className={s.guardSide}><Tag tone="line">n/a</Tag></span></div>;
  const stale = st.oracle.age > 30;
  const refreshing = !!st.oracle.refreshPending;
  const lp = on ? liquidationPrice(b.collateral, b.repayment, b.market, ratio) : null;
  const state = !on ? 'off' : stale || refreshing || (cov != null && cov < ratio) ? 'paused' : 'passing';
  const sub = state === 'off' ? `Any cover can sell. Turn it on to stop sales near the ${b.ratio}% liquidation ratio.`
    : stale ? `The oracle is ${st.oracle.age} blocks old; the guard needs 30 or fewer.`
    : refreshing ? 'Oracle pool refresh in mempool; sales wait one block to confirm.'
    : cov != null && cov < ratio ? `Cover ${Math.round(cov)}% is under the guard. Sales resume above ${ratio}%.`
    : `Cover ${cov != null ? Math.round(cov) : '—'}% clears it${lp?.price ? `. Pauses if ERG ${lp.dir === 'below' ? 'falls under' : 'rises over'} $${num(lp.price, 3)}` : ''}.`;
  const lo = b.ratio - 25, hi = Math.max(b.ratio + 150, Math.ceil(((cov || 0) + 30) / 25) * 25);
  const at = v => `${Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100))}%`;
  return <div className={`${s.guardStatus} ${s[`guard_${state}`]}`}>
    <Icon name="shield" size={15} />
    <span><strong>Sale guard{on && <em> ≥ {ratio}%</em>}</strong><small>{sub}</small></span>
    <span className={s.guardSide}><Tag tone={state === 'passing' ? 'bid' : state === 'paused' ? 'warn' : 'line'}>{state === 'passing' ? 'Passing' : state === 'paused' ? 'Paused' : 'Off'}</Tag><Check checked={on} onChange={onToggle} title={on ? 'Turn the sale guard off' : 'Turn the sale guard on'} /></span>
    {on && <div className={s.guardSlider}>
      <div className={s.guardRange} style={{ '--fill': at(ratio), '--liq': at(b.ratio) }}>
        <input type="range" min={lo} max={hi} step={5} value={Math.min(hi, ratio)} onChange={e => onRatio(Math.max(b.ratio, +e.target.value))} aria-label="Minimum cover for sales" />
        <i className={s.guardLiq} style={{ left: at(b.ratio) }} title={`Liquidates under ${b.ratio}%`} />
        {cov != null && <i style={{ left: at(cov) }} title={`Cover now ${Math.round(cov)}%`} />}
      </div>
      <div className={s.guardScale}><span className={s.guardLiqLabel} style={{ left: at(b.ratio) }}>{b.ratio}% liquidation</span>{cov != null && (cov - b.ratio) / (hi - lo) > 0.4 && <span className={s.guardNowLabel} style={{ left: at(cov) }}>now {Math.round(cov)}%</span>}</div>
      <small>Sales need this cover at an oracle no older than 30 blocks.</small>
    </div>}
  </div>;
}

/* ---------------- Sell a bond or shares ---------------- */
export function SellStudio({ st, params }) {
  const list = (st.positions || []).filter(p => p.side === 'lend' && p.status === 'live' && p.bond.maturity - st.height > 1);
  const matchId = params.get('match');
  const { lookup: matchLookup } = useLookup(st, matchId);
  const match = matchLookup?.type === 'offer' ? matchLookup.offer : null;
  const [pid, setPid] = useState(params.get('id') || list.find(p => !match || p.bond.market === match.market)?.id);
  const pos = list.find(p => p.id === pid) || (params.get('id') ? null : list.find(p => !match || p.bond.market === match.market) || list[0]);
  if (!pos) return <Section title="Choose what to sell"><PositionPicker list={list} value={pid} onChange={setPid} st={st} /></Section>;
  return <SellForm key={pos.id} st={st} pos={pos} list={list} setPid={setPid} match={match} />;
}

function SellForm({ st, pos, list, setPid, match }) {
  const go = useNav();
  const h = st.height, pid = pos.id;
  const b = pos.bond;
  const market = b.market;
  const cov = b.rule === 'oracle' ? (b.cov ?? coverage(b.collateral, b.repayment, market, st.oracle.price)) : null;
  const compareCover = b.rule === 'oracle'
    ? (cov != null ? Math.max(MIN_COVER, Math.floor(cov)) : Math.max(MIN_COVER, b.ratio || DEFAULT_COVER))
    : MIN_COVER;
  const bidCover = b.rule === 'oracle'
    ? (cov != null && b.ratio != null ? Math.max(MIN_COVER, Math.floor(Math.min(cov, b.ratio))) : compareCover)
    : MIN_COVER;
  const mk = useMarketCurves(st, market, compareCover);
  const { curves: bidCurves } = useCurves(st, market, {
    coverage: bidCover,
    kind: 'all',
    matchable: !st.oracle.refreshPending,
    grid: false,
    enabled: b.rule === 'oracle' && bidCover < compareCover,
  });
  const eligibleBidLine = b.rule === 'oracle' ? (bidCover < compareCover ? (bidCurves?.bidLine || []) : mk.bidLine) : [];
  const D0 = Math.max(1, b.maturity - h);
  // Asks on the same maturity as this bond (a window covering it, or a fixed ask within half a day), not a rate read between asks.
  const askAtD0 = bestAskNear(mk.rb, D0, null, h, DAY / 2)?.y ?? null;
  const [pricing, setPricing] = useState('yield');
  const [share, setShare] = useState(null);
  const [tpState, setTp] = useState(null);
  const [pricePct, setPricePct] = useState(null);
  const [floorP, setFloorP] = useState(null);
  const [guardOn, setGuardOn] = useState(false);
  const [guard, setGuard] = useState(null);
  const [expiryDays, setExpiryDays] = useState(7);
  const [metric, setMetric] = useState('yield');
  const [graphMode, setGraphMode] = useState('order');
  const [confirm, setConfirm] = useState(false);

  const count = shareCount(pos);
  const units = pos.kind === 'shares' ? Math.round(Math.min(pos.units, ((share ?? shareFrac(pos) * 100) / 100) * count)) : 1;
  const face = b.repayment * (pos.kind === 'shares' ? units / count : 1);
  const expiryH = h + Math.max(2, Math.round(expiryDays * DAY));
  const seedBid = match ? offerYieldAt(match, D0) : lineAt(eligibleBidLine, D0);
  const start = Math.round(seedBid ?? 800);
  const tp = tpState || { h0: h, y0: start, h1: Math.max(h + 1, Math.min(expiryH, b.maturity - 4)), y1: start };
  const dAt = at => b.maturity - at;
  const cost = pricing === 'yield' ? Math.max(floorP || 0, roundUp(priceForYield(face, tp.y0, D0), market)) : pricePct ? roundUp((face * pricePct) / 100, market) : null;
  const y = cost ? yieldForPrice(face, cost, D0) : null;
  const guardRatio = guard ?? ((b.ratio || 150) + 25);
  const minFill = pos.kind === 'shares' ? (Number(pos.shares?.minLot) || Math.ceil(count / Math.max(1, b.repayment * (market === 'ERG' ? 1e9 : 100)))) : 1;

  const askBody = useMemo(() => {
    if (!cost || !h) return null;
    return buildAskBody({
      tokenId: pos.tokenId || b.id,
      market,
      units,
      pricing,
      price: pricing === 'fixed' ? cost : null,
      floor: pricing === 'yield' ? floorP || 0 : null,
      tp: pricing === 'yield' ? tp : null,
      guard: guardOn && b.rule === 'oracle' ? { ratio: guardRatio, age: st.defaults?.saleGuardOracleAge ?? 30 } : null,
      minFill,
      expiry: expiryH,
    });
  }, [cost, h, pos.tokenId, b.id, b.rule, market, units, pricing, floorP, tp.y0, tp.y1, tp.h1, guardOn, guardRatio, minFill, expiryH, st.defaults]);

  const simDraft = useMemo(() => (askBody ? { type: 'ask', ...askBody } : null), [askBody]);
  const { sim } = useSimulate(st, simDraft);
  const hitsCount = (sim?.offers?.length || sim?.matches?.length || 0);
  const simBidLine = useMemo(
    () => (sim?.bidLine || []).map(p => ({ d: p.blocks, y: p.bps, id: p.offerId })).sort((a, c) => a.d - c.d),
    [sim?.bidLine],
  );
  const fundBidLine = b.rule === 'oracle' ? (simBidLine.length >= 2 ? simBidLine : eligibleBidLine) : [];
  const bidAtD = d => (match ? offerYieldAt(match, d) : lineAt(fundBidLine, d));
  const sellOfferFee = match?.fee ?? (fromErg(st.defaults?.batcherFeeNanoErg ?? '5000000') ?? 0.005);
  const rawBidD0 = bidAtD(D0);
  const feeBidD0 = market === 'ERG' && b.rule === 'oracle' && face > 0 && rawBidD0 != null
    ? feeAdjustedBidBps(face, rawBidD0, D0, sellOfferFee)
    : null;
  const sellUseFee = feeBidD0 != null && rawBidD0 != null && feeBidD0 - rawBidD0 >= 10;
  const sellBidBtnBps = sellUseFee ? feeBidD0 : rawBidD0;

  // Profit and loss: what this sale pays against what the part sold cost you (null if unpriced).
  const rawBasis = paidOf(pos);
  const basis = rawBasis != null ? rawBasis * (pos.kind === 'shares' && pos.units > 0 ? units / pos.units : 1) : null;
  const at0 = pos.at ?? b.start;
  const entry = basis != null && b.maturity > at0 ? yieldForPrice(face, basis, b.maturity - at0) : null;
  const proceedsAt = at => {
    const d = b.maturity - at; if (!(d > 0)) return null;
    if (pricing === 'fixed') return cost;
    const yv = tp.y0 + ((tp.y1 - tp.y0) * (Math.min(Math.max(at, tp.h0), tp.h1) - tp.h0)) / Math.max(1, tp.h1 - tp.h0);
    return Math.max(floorP || 0, priceForYield(face, yv, d));
  };
  const heldNow = Math.max(0, h - at0);
  const pnlNow = cost != null && basis != null ? cost - basis : null;
  const accruedNow = basis != null && entry != null ? basis * (1 + (entry / 10000) * (heldNow / YEAR)) : null;
  const saleApr = cost != null && basis != null && heldNow >= DAY ? ((cost / basis) - 1) * (YEAR / heldNow) * 10000 : null;
  const endProceeds = pricing === 'yield' && cost != null ? proceedsAt(expiryH) : null;
  const pnlEnd = endProceeds != null && basis != null ? endProceeds - basis : null;
  const [pnlView, setPnlView] = useState('stats');
  const life = Math.max(1, b.maturity - at0), heldPct = Math.min(100, Math.max(0, (heldNow / life) * 100));
  const kindName = pos.kind === 'shares' ? `${num(shareFrac(pos) * 100, 2, 0)} bond shares` : 'Bond unit';

  const sellModeToggle = (
    <Seg
      size="sm"
      label="Chart view"
      value={graphMode}
      onChange={setGraphMode}
      options={[
        ['order', 'Over fill time', 'How your APR or cash price changes while the ask waits until expiry'],
        ['market', 'Full yield curve', 'Compare your maturing bond against the full market yield curve and scrub time until maturity'],
      ]}
    />
  );

  // Sample fixed price at today's best bid if user hasn't typed one yet when previewing the full yield curve
  const previewCost = cost != null ? cost : priceForYield(face, seedBid ?? 800, D0);
  const sellOverlay = useMemo(() => ({
    type: 'point-path',
    role: 'sell',
    h,
    expiryH,
    maturityH: b.maturity,
    face,
    isFixedPrice: pricing === 'fixed',
    hasTimeChange: true,
    evalAt: at => {
      const d = b.maturity - at;
      if (!(d > 0)) return { d: 0, price: face, yieldBps: null };
      if (pricing === 'fixed') {
        return { d, price: previewCost, yieldBps: yieldForPrice(face, previewCost, d) };
      }
      const yv = twoPointAt(tp, at);
      const p = Math.max(floorP || 0, roundUp(priceForYield(face, yv, d), market));
      return { d, price: p, yieldBps: yieldForPrice(face, p, d) };
    },
  }), [h, expiryH, b.maturity, face, pricing, previewCost, tp.h0, tp.y0, tp.h1, tp.y1, floorP, market]);

  const setFixedFromYield = bps => {
    if (bps == null || !(face > 0)) return;
    const p = roundUp(priceForYield(face, bps, D0), market);
    setPricePct(Number(((p / face) * 100).toFixed(2)));
  };

  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Position" aside={list.length > 1 ? <PositionSelect list={list} value={pid} onChange={setPid} st={st} /> : null}>
        <div className={s.sellPos}>
          <div className={s.sellPosId}>
            <HoloMark size={58}><BondMark kind={pos.kind === 'shares' ? 'shares' : 'unit'} size={58} bond={b} units={pos.units} count={shareCount(pos)} oracle={st.oracle.price} /></HoloMark>
            <div>
              <h3>{kindName}<span> · {market}</span></h3>
              <small className={s.mono}>{short(b.id)}</small>
              <div className={s.heroTags}>{b.rule === 'oracle' ? <Tag tone="ask">Oracle rule · {b.ratio}%</Tag> : <Tag>Maturity rule</Tag>}{pos.via && <Tag tone="bid">Bought by your offer</Tag>}</div>
            </div>
          </div>
          <div className={s.sellLife} aria-label={`Held ${days(heldNow)} of ${days(life)}`}>
            <div className={s.sellLifeTrack}><i style={{ width: `${heldPct}%` }} /><em style={{ left: `${heldPct}%` }} /></div>
            <div className={s.sellLifeLabels}><span>Bought <b>{dateAt(at0)}</b></span><span>Now · held <b>{days(Math.max(1, heldNow))}</b></span><span>Matures <b>{when(b.maturity)}</b></span></div>
          </div>
        </div>
        <div className={s.heroStats}>
          <div className={s.heroStat_plain}><span>Repays</span><strong>{amt(face, market)}<small>{market}</small></strong><small>{days(D0)} left · {when(b.maturity)}</small></div>
          <div className={s.heroStat_ask}><span>You paid</span><strong>{basis != null ? amt(basis, market) : '—'}<small>{basis != null ? market : ''}</small></strong><small>{entry != null ? `${pct(entry)} entry APR` : 'no cost basis recorded'}</small></div>
          <div className={s.heroStat_bid}><span>Held to maturity</span><strong>{basis != null ? signed(face - basis, v => amt(v, market)) : amt(face, market)}<small>{market}</small></strong><small>{basis != null ? `${signed(((face / basis) - 1) * 100, v => `${num(v, 2)}%`)} if repaid` : 'face value at maturity'}</small></div>
          <div className={s[`heroStat_${cov == null ? 'plain' : cov < b.ratio ? 'bad' : cov < b.ratio + 25 ? 'warn' : 'plain'}`] || s.heroStat_plain}><span>Cover</span>{cov == null ? <strong>Maturity</strong> : <strong>{Math.round(cov)}%</strong>}<small>{cov == null ? 'no early trigger' : `liquidates under ${b.ratio}%`}</small></div>
        </div>
        {pos.kind === 'shares' && <div className={s.fields}><Field label="Shares to sell" hint={`You hold ${num(shareFrac(pos) * 100, 2, 0)}${basis != null ? ` · cost ${amtU(basis, market)} for these` : ''}`}><NumIn value={share ?? shareFrac(pos) * 100} onChange={setShare} max={shareFrac(pos) * 100} suffix="of 100" /></Field></div>}
      </Section>
      <Section title="Price" sub={match ? `Matching offer ${short(match.id)}` : null} aside={<Seg label="Pricing" value={pricing} onChange={setPricing} options={[['yield', 'Moving APR'], ['fixed', 'Fixed price']]} />}>
        {pricing === 'yield' ? <>
          <div className={s.row}>
            <Button size="sm" variant="ghost" onClick={() => setTp({ ...tp, y0: Math.ceil((sellBidBtnBps ?? tp.y0) + (sellUseFee ? 1 : 0)), y1: Math.ceil((sellBidBtnBps ?? tp.y1) + (sellUseFee ? 1 : 0)) })} title={sellUseFee ? `Raw best bid is ${pct(rawBidD0)}; ${pct(feeBidD0)} accounts for the ~${num(sellOfferFee, 3, 0)} ERG offer batcher fee` : undefined}>Best bid {pct(sellBidBtnBps)}{sellUseFee ? ' (w/ fee)' : ''} · sells now</Button>
            <Button size="sm" variant="ghost" disabled={askAtD0 == null} onClick={() => { if (askAtD0 != null) setTp({ ...tp, y0: Math.round(askAtD0), y1: Math.round(askAtD0) }); }} title={askAtD0 == null ? 'No other ask at this maturity' : 'Match the best ask at this bond’s maturity'}>Best ask {pct(askAtD0)}</Button>
          </div>
          <div className={s.fields}>
            <Field label="Price floor" hint="Never sells under this"><NumIn value={floorP} onChange={setFloorP} suffix={market} placeholder="none" /></Field>
            <Field label="Ask expires" hint={whenFull(expiryH)}><DurIn value={expiryDays} onChange={v => setExpiryDays(Math.max(0.1, v || 7))} aria-label="Ask expires in" /></Field>
          </div>
          {graphMode === 'market' ? (
            <FullYieldCurveView
              st={st}
              market={market}
              metric={metric}
              onMetricChange={setMetric}
              modeToggle={sellModeToggle}
              orderCover={compareCover}
              bidCover={bidCover}
              rule={b.rule}
              sim={sim}
              refFace={face}
              overlay={sellOverlay}
              costBasis={basis}
              editHint="Switch to Over fill time to drag APR handles."
            />
          ) : (
            <TimeEditor tp={tp} onChange={setTp} h={h} end={expiryH} dAt={dAt} face={face} floor={floorP} bidAt={at => bidAtD(dAt(at))} asset={market} feeErg={sellUseFee ? sellOfferFee : 0} costBasis={basis} view={metric} onViewChange={setMetric} modeToggle={sellModeToggle} label="sell" />
          )}
        </> : <>
          <div className={s.row}>
            <Button size="sm" variant="ghost" disabled={sellBidBtnBps == null} onClick={() => setFixedFromYield(sellUseFee ? sellBidBtnBps + 1 : sellBidBtnBps)} title={sellUseFee ? `Raw best bid is ${pct(rawBidD0)}; ${pct(feeBidD0)} accounts for the ~${num(sellOfferFee, 3, 0)} ERG offer batcher fee` : undefined}>Best bid {pct(sellBidBtnBps)}{sellUseFee ? ' (w/ fee)' : ''} · sells now</Button>
            <Button size="sm" variant="ghost" disabled={askAtD0 == null} onClick={() => setFixedFromYield(askAtD0)} title={askAtD0 == null ? 'No other ask at this maturity' : 'Match the best ask at this bond’s maturity'}>Best ask {pct(askAtD0)}</Button>
          </div>
          <div className={s.fields}>
            <Field label="Price" hint={pricePct ? `${amtU((face * pricePct) / 100, market)} for ${amtU(face, market)} face` : 'Percent of face'}><NumIn value={pricePct} onChange={setPricePct} suffix="% of face" placeholder="98.50" /></Field>
            <Field label="Ask expires" hint={whenFull(expiryH)}><DurIn value={expiryDays} onChange={v => setExpiryDays(Math.max(0.1, v || 7))} aria-label="Ask expires in" /></Field>
          </div>
          {graphMode === 'market' ? (
            <FullYieldCurveView
              st={st}
              market={market}
              metric={metric}
              onMetricChange={setMetric}
              modeToggle={sellModeToggle}
              orderCover={compareCover}
              bidCover={bidCover}
              rule={b.rule}
              sim={sim}
              refFace={face}
              overlay={sellOverlay}
              costBasis={basis}
              faceNote={cost == null ? `Previewing at today’s best bid until you set a fixed price above (face ${amtU(face, market)}).` : null}
            />
          ) : cost != null ? (
            <FixedChart
              principal={cost}
              repayment={face}
              h={h}
              expiryH={expiryH}
              dAt={dAt}
              bidAt={at => bidAtD(dAt(at))}
              asset={market}
              feeErg={sellUseFee ? sellOfferFee : 0}
              costBasis={basis}
              role="sell"
              payLabel="Buyer earns"
              view={metric}
              onViewChange={setMetric}
              modeToggle={sellModeToggle}
              note="A fixed price pays the same cash whenever it fills, so as maturity approaches the buyer’s APR climbs."
            />
          ) : (
            <div className={s.callout} style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span className={s.row} style={{ gap: 10 }}><Icon name="curve" size={16} /><span>Set a fixed price above (or click Best bid) to see how buyer APR and proceeds compare over time.</span></span>
              <Button size="sm" variant="ghost" icon="chart" onClick={() => setGraphMode('market')}>Compare on full yield curve</Button>
            </div>
          )}
        </>}
      </Section>
      <Section title="Profit and loss" sub={pricing === 'yield' ? 'What the sale pays against what you paid. A moving APR changes the price while the ask waits, so the result depends on when it fills.' : 'What the sale pays against what you paid. A fixed price pays the same whenever it fills.'}
        aside={basis != null ? <Seg size="sm" label="Profit and loss view" value={pnlView} onChange={setPnlView} options={[['stats', 'Summary'], ['graph', 'P&L graph']]} /> : null}>
        <div className={s.pnlGrid}>
          <div><span>Cost basis</span><strong>{basis != null ? amt(basis, market) : '—'}<small>{basis != null ? market : ''}</small></strong><small>{basis != null ? `${dateAt(at0)} · ${pct(entry)} entry APR` : 'unpriced'}</small></div>
          <div><span>{pricing === 'yield' ? 'Sale if bought now' : 'Sale price'}</span><strong>{cost == null ? '—' : amt(cost, market)}<small>{market}</small></strong><small>{cost == null ? 'set a price' : `${num((cost / face) * 100, 2)}% of face`}</small></div>
          <div><span>P&L {pricing === 'yield' ? 'if it fills now' : 'on the sale'}</span><strong className={s[tone(pnlNow)] || ''}>{signed(pnlNow, v => amt(v, market))}<small>{pnlNow != null ? market : ''}</small></strong><small className={s[tone(pnlNow)] || ''}>{pnlNow == null ? '—' : `${signed((pnlNow / basis) * 100, v => `${num(v, 2)}%`)} on cost`}</small></div>
          <div><span><Label tip="The APR you earn on what you paid if the sale fills now, over the time you held it. Shown after a day held.">APR earned</Label></span><strong className={s[tone(saleApr)] || ''}>{saleApr == null ? '—' : pct(saleApr)}</strong><small>{saleApr == null ? (basis == null ? 'unpriced' : 'held under a day') : `held ${days(heldNow)} · entry ${pct(entry)}`}</small></div>
        </div>
        {basis != null && (pnlView === 'stats' ? <ul className={s.pnlNotes}>
          <li><span>Against your entry APR</span><b className={s[tone(cost != null && accruedNow != null ? cost - accruedNow : null)] || ''}>{cost == null || accruedNow == null ? '—' : `${signed(cost - accruedNow, v => amt(v, market))} ${market}`}</b><small>Your cost grown at {pct(entry)} to now is {amtU(accruedNow, market)}. Above it, selling beats your entry rate.</small></li>
          {pnlEnd != null && <li><span>If it fills at expiry</span><b className={s[tone(pnlEnd)] || ''}>{signed(pnlEnd, v => amt(v, market))} {market}</b><small>The APR moves to {pct(tp.y1)}{floorP ? `, held up by your ${amtU(floorP, market)} floor` : ''}.</small></li>}
          <li><span>If you hold to maturity</span><b className={s.bid}>{signed(face - basis, v => amt(v, market))} {market}</b><small>Paid {amtU(face, market)} on {when(b.maturity)} if the borrower repays.</small></li>
        </ul> : cost != null ? <PnlChart h={h} end={expiryH} at0={at0} basis={basis} entry={entry} proceedsAt={proceedsAt} market={market} face={face} maturity={b.maturity} />
          : <Callout icon="curve">Set a price to draw the P&L.</Callout>)}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market={market} title={pos.kind === 'shares' ? 'Share ask' : 'Bond ask'} hero={cost ? amt(cost, market) : '—'} unit={market} heroSub={pricing === 'yield' ? 'If bought now' : 'Fixed'}
        cells={[['Buyer earns', pct(y), pricing === 'yield' && tp.y1 !== tp.y0 ? `→ ${pct(tp.y1)}` : 'to maturity', 'ask'], ['Price', cost ? `${num((cost / face) * 100, 2)}%` : '—', 'of face'], ['Face', amt(face, market), market], ['Expires', when(expiryH), days(Math.max(0, expiryH - h))]]}
        action={<Button variant="primary" size="lg" disabled={!askBody || (cov != null && cov < b.ratio)} onClick={() => setConfirm(true)} style={{ width: '100%' }}>List for sale</Button>}>
        <GuardStatus b={b} on={guardOn} ratio={guardRatio} cov={cov} st={st} onToggle={setGuardOn} onRatio={setGuard} />
        {pnlNow != null && <div className={`${s.ticketPnl} ${s[tone(pnlNow)] || ''}`}><span>P&L {pricing === 'yield' ? 'if it fills now' : 'on the sale'}</span><b>{signed(pnlNow, v => amt(v, market))} {market}</b><small>{signed((pnlNow / basis) * 100, v => `${num(v, 2)}%`)} on {amtU(basis, market)} cost</small></div>}
        {hitsCount > 0 ? <Callout tone="bid" icon="bolt">Sells now to {hitsCount} offer{hitsCount > 1 ? 's' : ''}.</Callout> : <Callout icon="clock">Rests until a bid meets it.</Callout>}
        <Checks items={[cov != null && cov < b.ratio && ['no', 'This bond is under its ratio. Liquidating it pays you the collateral.'], ['note', 'On a full fill the ERG the ask box holds goes to the buyer or the batcher that fills it.']]} />
      </Ticket>
    </div>
    {confirm && askBody && <WriteConfirm
      title={pos.kind === 'shares' ? 'List shares for sale' : 'List bond for sale'}
      eyebrow={`${market} · ${short(b.id)}`}
      market={market}
      isPost
      buttonLabel="List for sale"
      buttonVariant="primary"
      checkFn={() => api.checkCreateAsk(askBody)}
      sendFn={limits => api.createAsk(limits ? { ...askBody, limits } : askBody)}
      hero={<Hero label={pricing === 'yield' ? 'Price now' : 'Fixed price'} value={amt(cost, market)} unit={market} sub={`Buyer earns ${pct(y)} · expires ${when(expiryH)}`} />}
      rows={[
        ['Listing', pos.kind === 'shares' ? `${num((units / count) * 100, 2, 0)} shares` : '1 bond unit'],
        ['Pricing', pricing === 'yield' ? `${pct(tp.y0)} → ${pct(tp.y1)}` : `${num((cost / face) * 100, 2)}% of face`],
        guardOn && b.rule === 'oracle' && ['Sale guard', `≥ ${guardRatio}% cover`],
      ]}
      onClose={() => setConfirm(false)}
      onSuccess={() => go(`${ROOT}/portfolio`)}
    />}
  </div>;
}

/* P&L if the ask fills at each moment until it expires: the sale price then, less what you paid. */
function PnlChart({ h, end, at0, basis, entry, proceedsAt, market, face, maturity }) {
  const span = Math.max(1, end - h);
  const layers = useMemo(() => {
    const xs = Array.from({ length: 61 }, (_, i) => h + (span * i) / 60);
    const pnl = xs.map(at => { const p = proceedsAt(at); return { x: (at - h) / DAY, y: p == null ? null : p - basis }; });
    const zero = xs.map(at => ({ x: (at - h) / DAY, y: 0 }));
    const accr = xs.map(at => ({ x: (at - h) / DAY, y: ((basis * (entry || 0)) / 10000) * ((at - at0) / YEAR) }));
    return [
      { type: 'cross', key: 'gain', upper: pnl, lower: zero, color: 'var(--zc-bid)', opacity: 0.16 },
      { type: 'cross', key: 'loss', upper: zero, lower: pnl, color: 'var(--zc-bad)', opacity: 0.18 },
      { type: 'hline', key: 'z', y: 0, color: 'var(--zc-muted)', dash: '2 4', opacity: 0.6 },
      { type: 'line', key: 'accr', points: accr, color: 'var(--zc-muted)', width: 1.4, dash: '5 4', opacity: 0.8 },
      { type: 'line', key: 'pnl', points: pnl, color: 'var(--zc-ask)', width: 2.5 },
    ];
  }, [h, end, at0, basis, entry, span, proceedsAt(h), proceedsAt(end), proceedsAt(h + span / 2)]);
  const yd = niceDomain(layers.flatMap(L => (L.points || []).map(p => p.y)).concat(0), 0.18);
  const hover = xv => {
    const at = h + xv * DAY, p = proceedsAt(at);
    if (p == null) return null;
    const pnl = p - basis, held = at - at0, acc = ((basis * (entry || 0)) / 10000) * (held / YEAR);
    return { body: <><header>Fills in {days(Math.max(1, at - h))}</header>
      <div><span>P&L</span><b className={s[tone(pnl)] || ''}>{signed(pnl, v => amt(v, market))} {market}</b></div>
      <div><span>Sale price</span><b>{amt(p, market)} · {num((p / face) * 100, 2)}%</b></div>
      {held >= DAY && <div><span>APR earned</span><b>{pct(((p / basis) - 1) * (YEAR / held) * 10000)}</b></div>}
      <div><span>Vs entry APR</span><b className={s[tone(pnl - acc)] || ''}>{signed(pnl - acc, v => amt(v, market))}</b></div></> };
  };
  return <><Chart height={220} label="P&L if it fills later" x={{ domain: [0, span / DAY], format: axisFromNow }} y={{ domain: yd, format: v => `${v > 0 ? '+' : ''}${num(v, Math.abs(yd[1] - yd[0]) < 5 ? 2 : 0, 0)}` }} layers={layers} hover={hover} />
    <div className={s.hintLine}><span className={s.legendKey} style={{ '--k': 'var(--zc-ask)' }}>P&L if it fills then</span><span className={`${s.legendKey} ${s.legendDash}`} style={{ '--k': 'var(--zc-muted)' }}>Your cost at the entry APR</span><span>Matures {when(maturity)}</span></div></>;
}

/* ---------------- Split a bond into shares ---------------- */
export function SharesStudio({ st, params }) {
  const go = useNav();
  const h = st.height;
  const list = (st.positions || []).filter(p => p.side === 'lend' && p.status === 'live' && p.kind === 'unit');
  const [pid, setPid] = useState(params.get('id') || list[0]?.id);
  const pos = list.find(p => p.id === pid) || (params.get('id') ? null : list[0]);
  const [type, setType] = useState('selective');
  const [sched, setSched] = useState({ start: h, opening: null, end: h + 720, floor: null, expiry: h + 2160 });
  const [schedUnit, setSchedUnit] = useState('pct');
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (h > 0 && sched.start === 0) {
      setSched(prev => prev.start === 0 ? { ...prev, start: h, end: h + prev.end, expiry: h + prev.expiry } : prev);
    }
  }, [h]);

  if (!pos) return <Section title="Choose a bond"><PositionPicker list={list} value={pid} onChange={setPid} st={st} /></Section>;
  const set = (k, v) => setSched({ ...sched, [k]: v });
  const ready = sched.opening > 0 && sched.floor > 0 && sched.floor <= sched.opening;
  const rep = pos.bond.repayment || 0;
  const showAbs = schedUnit === 'abs' && rep > 0;
  const shownSched = showAbs
    ? { ...sched, opening: (sched.opening / 100) * rep, floor: (sched.floor / 100) * rep }
    : sched;
  const onSchedChange = next => {
    if (showAbs) {
      setSched({ ...next, opening: +((next.opening / rep) * 100).toFixed(2), floor: +((next.floor / rep) * 100).toFixed(2) });
    } else {
      setSched(next);
    }
  };
  const fracBody = ready
    ? buildFractionalizeBody({
        vault: type,
        opening: sched.opening,
        floor: sched.floor,
        length: Math.max(1, sched.end - sched.start),
        expiry: Math.max(sched.end - sched.start, sched.expiry - sched.start),
      })
    : null;

  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Bond"><PositionPicker list={list} value={pos.id} onChange={setPid} st={st} /></Section>
      <Section title="If it is liquidated" sub="How the collateral turns back into the repayment asset for holders.">
        <div className={s.choiceRow}>
          <button className={s.choice} aria-pressed={type === 'selective'} onClick={() => setType('selective')}><strong>Selective</strong><small>Auctions only items too thin to split (under 100 raw units). The rest is paid in kind.</small></button>
          <button className={s.choice} aria-pressed={type === 'dutch'} onClick={() => setType('dutch')}><strong>Dutch</strong><small>Always auctions the collateral for the repayment asset.</small></button>
        </div>
        {type === 'dutch' && pos.bond.market === 'SigUSD' && <Callout icon="alert">On a SigUSD bond a Dutch vault always auctions the 0.001 ERG its box holds after a liquidation.</Callout>}
        <div className={s.fields}>
          <Field label="Opening" hint={sched.opening && rep ? `${amtU((sched.opening / 100) * rep, pos.bond.market)} of ${amtU(rep, pos.bond.market)}` : 'Of the repayment'}><NumIn value={sched.opening} onChange={v => set('opening', v)} suffix="%" placeholder="100" /></Field>
          <Field label="Floor" hint={sched.floor && rep ? `${amtU((sched.floor / 100) * rep, pos.bond.market)} · lend offers check this` : 'Lend offers check this'}><NumIn value={sched.floor} onChange={v => set('floor', v)} suffix="%" placeholder="90" /></Field>
          <Field label="Falls over" hint={`From liquidation · ${durAlt(sched.end - sched.start)}`}><DurIn of="blocks" value={sched.end - sched.start} onChange={v => set('end', sched.start + Math.max(1, v || 720))} aria-label="Falls over" /></Field>
          <Field label="Held until" hint={`From liquidation · ${durAlt(sched.expiry - sched.start)}`}><DurIn of="blocks" value={sched.expiry - sched.start} onChange={v => set('expiry', sched.start + Math.max(sched.end - sched.start, v || 2160))} aria-label="Held until" /></Field>
        </div>
        {ready ? (
          <div className={s.editor}>
            {rep > 0 && (
              <div className={s.editorBar}>
                <Seg size="sm" label="Auction chart unit" value={schedUnit} onChange={setSchedUnit} options={[['pct', '% of repayment'], ['abs', pos.bond.market]]} />
              </div>
            )}
            <ScheduleEditor
              sched={shownSched}
              onChange={onSchedChange}
              h={h}
              unit={showAbs ? pos.bond.market : '%'}
              lockStart
              yLabel={v => (showAbs ? amt(v, pos.bond.market) : `${num(v, 0, 0)}%`)}
              color="var(--zc-warn)"
            />
          </div>
        ) : <Callout icon="curve">Set an opening and a floor to draw the auction.</Callout>}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market={pos.bond.market} title="Share split" hero="100" unit="shares" heroSub="1 share = 1% of the bond"
        cells={[['Vault', type === 'selective' ? 'Selective' : 'Dutch'], ['Auction', ready ? `${sched.opening}% → ${sched.floor}%` : '—', ready ? `over ${days(sched.end - sched.start)}` : null], ['Fees', '0.01 ERG', 'mint + pull'], ['Offers buy it', type ? 'Yes' : '—', 'within their bounds']]}
        action={<Button variant="primary" size="lg" disabled={!fracBody} onClick={() => setConfirm(true)} style={{ width: '100%' }}>Split into shares</Button>}>
        <Checks items={[!(sched.opening > 0 && sched.floor > 0) && ['note', 'Opening and floor are yours to set.'], sched.opening > 0 && sched.floor > sched.opening && ['no', 'The floor must be at or under the opening.']]} />
      </Ticket>
    </div>
    {confirm && fracBody && <WriteConfirm
      title="Split bond into 100 shares"
      eyebrow={`${pos.bond.market} · ${short(pos.bond.id)}`}
      market="ERG"
      isPost
      buttonLabel="Create mint request"
      buttonVariant="primary"
      checkFn={() => api.checkFractionalize(pos.bond.id, fracBody)}
      sendFn={limits => api.fractionalize(pos.bond.id, limits ? { ...fracBody, limits } : fracBody)}
      hero={<Hero label="Creates mint request" value="100" unit="shares" sub="A batcher mints the shares on the next block (or run it from Portfolio)" />}
      rows={[
        ['Bond', short(pos.bond.id)],
        ['Vault type', type === 'selective' ? 'Selective' : 'Dutch'],
        ['Auction', `${sched.opening}% → ${sched.floor}% over ${days(sched.end - sched.start)}`],
        ['Held until', days(sched.expiry - sched.start)],
      ]}
      onClose={() => setConfirm(false)}
      onSuccess={() => go(`${ROOT}/portfolio`)}
    />}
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
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (h > 0 && sched.start === 0) {
      setSched(prev => prev.start === 0 ? { ...prev, start: h, end: h + prev.end, expiry: h + prev.expiry } : prev);
    }
  }, [h]);

  const basket = items.filter(t => t.amount > 0);
  const value = basket.reduce((n, t) => n + (t.usd ? t.usd * t.amount : 0), 0) + (market === 'SigUSD' ? (erg || 0) * st.oracle.price : 0);
  const ref = value && st.oracle.price > 0 ? (market === 'ERG' ? value / st.oracle.price : value) : null;
  const ergShort = st.portfolioLoaded && market === 'SigUSD' && (erg || 0) + 0.003 > st.wallet.ERG;
  const hasItems = basket.length > 0 || (market === 'SigUSD' && erg > 0);
  const ready = hasItems && sched.opening > 0 && sched.floor > 0 && sched.floor <= sched.opening && !ergShort;
  const set = (k, v) => setSched({ ...sched, [k]: v });

  const lotBody = useMemo(() => {
    if (!ready || !h) return null;
    return buildLotBody({
      market,
      items: basket,
      erg: market === 'SigUSD' ? erg || 0 : 0,
      opening: sched.opening,
      floor: sched.floor,
      start: Math.max(h, sched.start),
      end: Math.max(h + 1, sched.end),
      expiry: Math.max(sched.end, sched.expiry),
      refundFee: fromErg(st.defaults?.lotRefundFeeNanoErg ?? '2000000') ?? 0.002,
    });
  }, [ready, h, market, basket, erg, sched, st.defaults]);

  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="Basket" sub="Sold whole to the first buyer.">
        <TokenPicker st={st} picked={items} setPicked={setItems} onWrap={setWrapTok} filter={t => market !== 'SigUSD' || t.id !== SIGUSD_ID} />
        {market === 'SigUSD' && <div className={s.fields2}><Field label="ERG in the lot" hint={st.hasKey ? `Wallet ${amtU(st.wallet.ERG, 'ERG')}` : 'Set API key for wallet'}><NumIn value={erg} onChange={setErg} suffix="ERG" placeholder="0" /></Field></div>}
      </Section>
      <Section title="Price" sub={`Paid in ${market}. Falls from the opening to the floor, then holds until expiry.`}>
        <div className={s.fields}>
          <Field label="Opening"><NumIn value={sched.opening} onChange={v => set('opening', v)} suffix={market} placeholder="0" /></Field>
          <Field label="Floor"><NumIn value={sched.floor} onChange={v => set('floor', v)} suffix={market} placeholder="0" /></Field>
          <Field label="Starts in" hint={whenFull(sched.start)}><DurIn of="blocks" value={Math.max(0, sched.start - h)} onChange={v => { const st0 = h + Math.max(0, v || 0), len = Math.max(1, sched.end - sched.start), hold = Math.max(0, sched.expiry - sched.end); setSched({ ...sched, start: st0, end: st0 + len, expiry: st0 + len + hold }); }} aria-label="Starts in" /></Field>
          <Field label="Falls over" hint={`To the floor by ${when(sched.end)}`}><DurIn of="blocks" value={Math.max(1, sched.end - sched.start)} onChange={v => { const end = sched.start + Math.max(1, v || DAY); setSched({ ...sched, end, expiry: Math.max(sched.expiry, end + 1) }); }} aria-label="Falls over" /></Field>
          <Field label="Expires in" tip="When the auction ends and the basket can be refunded to you. The price holds at the floor from the end of the fall until then." hint={`${when(sched.expiry)} · floor held ${days(Math.max(0, sched.expiry - sched.end))}`}><DurIn of="blocks" value={Math.max(1, sched.expiry - h)} onChange={v => v != null && set('expiry', Math.max(sched.end + 1, h + v))} aria-label="Expires in" /></Field>
        </div>
        {ready ? <ScheduleEditor sched={sched} onChange={setSched} h={h} unit={market} reference={ref} refLabel={ref ? `oracle value ≈ ${num(ref, 2)}` : null} /> : <Callout icon="curve">Add items and set an opening and a floor to draw the schedule.</Callout>}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market={market} title="Sale auction" hero={sched.opening ? amt(sched.opening, market) : '—'} unit={market} heroSub={sched.floor ? `Falls to ${amtU(sched.floor, market)} by ${when(sched.end)}` : 'Opening price'}
        cells={[['Items', basket.length + (erg ? 1 : 0) || '—'], ['Floor held', when(sched.expiry), days(Math.max(0, sched.expiry - sched.end))], ['Value', ref ? `≈ ${amt(ref, market)}` : 'unpriced', 'where an oracle prices it'], ['Refund fee', '0.002 ERG', 'after expiry']]}
        action={<Button variant="primary" size="lg" disabled={!lotBody} onClick={() => setConfirm(true)} style={{ width: '100%' }}>Post auction</Button>}>
        {hasItems && <LotItems items={basket} erg={erg} />}
        <Checks items={[!hasItems && ['note', 'Pick what to sell.'], hasItems && !(sched.opening && sched.floor) && ['note', 'Opening and floor are yours to set.'], sched.opening > 0 && sched.floor > sched.opening && ['no', 'The floor must be at or under the opening.'], ergShort && ['no', `Your wallet holds ${amtU(st.wallet.ERG, 'ERG')}.`], ref && sched.floor && sched.floor < ref * 0.7 && ['note', 'The floor is well under the oracle value.']]} />
      </Ticket>
    </div>
    {wrapTok && <Wrap token={wrapTok} st={st} onClose={() => setWrapTok(null)} />}
    {confirm && lotBody && <WriteConfirm
      title="Post sale auction"
      eyebrow={market}
      market="ERG"
      isPost
      buttonLabel="Post auction"
      buttonVariant="primary"
      checkFn={() => api.checkCreateLot(lotBody)}
      sendFn={limits => api.createLot(limits ? { ...lotBody, limits } : lotBody)}
      hero={<Hero label="Opening price" value={amt(sched.opening, market)} unit={market} sub={`Falls to ${amtU(sched.floor, market)} by ${when(sched.end)}`} />}
      rows={[
        ['Items', `${basket.length + (erg ? 1 : 0)} item${basket.length + (erg ? 1 : 0) > 1 ? 's' : ''}`],
        ['Expires', whenFull(sched.expiry)],
      ]}
      onClose={() => setConfirm(false)}
      onSuccess={() => go(`${ROOT}/auctions`)}
    ><LotItems items={basket} erg={erg} /></WriteConfirm>}
  </div>;
}

/* ---------------- Wrap a LithosDex NFT ---------------- */
export function WrapStudio({ st }) {
  const [wrapTok, setWrapTok] = useState(null);
  const [actionModal, setActionModal] = useState(null);
  const raw = (st.wallet?.tokens || []).filter(t => t.kind === 'provision');
  return <div className={s.studio}>
    <div className={s.studioMain}>
      <Section title="LithosDex positions in your wallet" sub="Wrap before you pledge, sell or auction one. The receipt trades; the NFT never leaves its vault until you unwrap.">
        {raw.length ? <div className={s.picker}>{raw.map(t => <div key={t.id} className={s.pickRow}><TokenDot t={t} size={30} /><span><strong>{tokenTitle(t)}</strong><small>{t.pool} · {t.liquidity} · fees {t.fees}</small></span><Button size="sm" variant="primary" icon="wrap" onClick={() => setWrapTok(t)}>Wrap</Button></div>)}</div> : <Empty icon="box" title={st.hasKey ? 'No unwrapped positions' : 'Enter API key in Settings to load wallet'} />}
      </Section>
      <Section title="Your wraps">
        {st.wraps.length ? <div className={s.picker}>{st.wraps.map(w => <div key={w.id} className={s.pickRow}><TokenDot t={w.receipt} state={w.state} size={30} /><span><strong>{tokenTitle(w.receipt)}</strong><small>{w.receipt.ticker} · {tokenPool(w.receipt) || 'LithosDex'}</small></span>
          <span className={s.row}>{w.state === 'requested'
            ? <><Tag tone="warn">Minting</Tag><Button size="sm" variant="ghost" onClick={() => setActionModal({ type: 'mint', w })}>Run batcher</Button><Button size="sm" variant="quiet" onClick={() => setActionModal({ type: 'cancel', w })}>Cancel</Button></>
            : w.inWallet
              ? <><Tag tone="bid">In wallet</Tag><Button size="sm" variant="ghost" onClick={() => setActionModal({ type: 'unwrap', w })}>Unwrap</Button></>
              : <Tag>Pledged</Tag>}</span></div>)}</div> : <Empty icon="wrap" title="No wraps yet" />}
      </Section>
    </div>
    <div className={s.studioSide}>
      <Ticket market="ERG" title="Custody wrap" hero="0.038" unit="ERG" heroSub="Mint fee, refresh reserve, box minimums and miner fee"
        cells={[['Receipt', 'ZCS-Wrap-…', '3 units minted'], ['Reserve', '0.03 ERG', 'about six years'], ['Unwrap', 'Any time', 'burns all 3 units'], ['Pool fees', 'Keep accruing', 'claim after unwrap']]}>
        <Callout icon="shield">A box holding the raw NFT lets whoever spends it drain the position. Orders, bonds, asks and lots take the receipt instead.</Callout>
      </Ticket>
    </div>
    {wrapTok && <Wrap token={wrapTok} st={st} onClose={() => setWrapTok(null)} />}
    {actionModal?.type === 'mint' && <WriteConfirm
      title="Mint wrap receipt"
      eyebrow={`WrapMint · ${short(actionModal.w.boxId)}`}
      market="ERG"
      buttonLabel="Mint receipt"
      buttonVariant="primary"
      checkFn={() => api.checkMint(actionModal.w.boxId, {})}
      sendFn={limits => api.mint(actionModal.w.boxId, limits ? { limits } : {})}
      rows={[['Request box', short(actionModal.w.boxId)], ['Token', tokenTitle(actionModal.w.token)]]}
      onClose={() => setActionModal(null)}
    />}
    {actionModal?.type === 'unwrap' && <WriteConfirm
      title="Unwrap custody receipt"
      eyebrow={`Receipt · ${short(actionModal.w.receiptId)}`}
      market="ERG"
      buttonLabel="Unwrap"
      buttonVariant="primary"
      checkFn={() => api.checkUnwrap(actionModal.w.receiptId, {})}
      sendFn={limits => api.unwrap(actionModal.w.receiptId, limits ? { limits } : {})}
      rows={[['Receipt', short(actionModal.w.receiptId)], ['Releases', tokenTitle(actionModal.w.token)]]}
      onClose={() => setActionModal(null)}
    />}
    {actionModal?.type === 'cancel' && <Cancel title="Cancel wrap request" what="The NFT and ERG locked in the wrap request return to your wallet." id={actionModal.w.boxId} onClose={() => setActionModal(null)} />}
  </div>;
}
