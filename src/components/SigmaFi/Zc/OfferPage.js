/* A lend offer's own page, like a bond's: its curve against the market, its terms, what it would
 * buy right now, and the actions a borrower, a seller or its owner can take. */
import React, { useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { useLookup, useMatches } from './store';
import { fromMarket } from './adapter';
import { offerInfo } from './market';
import { DAY, offerYieldAt, validCurve, shareCount } from './math';
import { offerPnl, signed, tone, PNL_HELP } from './pnl';
import { CurveEditor } from './editors';
import { BondMark, Button, Cover, Empty, Hero, HoloMark, Icon, Tag, Dur, When, Label } from './ui';
import { pct, amt, amtU, days, num, short, durBoth } from './format';
import { Callout, Cancel } from './modals';
import { Section, Ticket, useMarketCurves } from './Studio';
import { OfferMark, RATE_HELP } from './bits';
import { ROOT, useNav } from './Shell';
import s from './zc.module.css';

const CHECK_LABELS = {
  origin: 'Script',
  expression: 'Policy',
  curve: 'Curve',
  disclosure: 'Disclosure',
};

export default function OfferPage({ st, id }) {
  const { lookup, loading, error } = useLookup(st, id);
  const offer = lookup?.type === 'offer' ? lookup.offer : null;

  if (!id) {
    return <div style={{ paddingTop: 30 }}><Empty icon="search" title="No lend offer id provided"><Link to={`${ROOT}/search`} className={`${s.btn} ${s.btn_ghost}`}>Search</Link></Empty></div>;
  }
  if (loading && !offer) {
    return <div style={{ paddingTop: 30 }}><Empty icon="clock" title="Loading lend offer…" /></div>;
  }
  if (error && !offer) {
    return <div style={{ paddingTop: 30 }}><Empty icon="alert" title="Could not load lend offer">{error}</Empty></div>;
  }
  if (!offer) {
    return <div style={{ paddingTop: 30 }}><Empty icon="search" title="No lend offer with this id">{lookup?.note || 'It may have been spent, cancelled or expired.'} <Link to={`${ROOT}/search`} className={`${s.btn} ${s.btn_ghost}`}>Search</Link></Empty></div>;
  }
  return <OfferTerms st={st} offer={offer} lookup={lookup} key={offer.id} />;
}

/* Where the offer's maturities sit on a scale from now to a year (or past its longest): the range
 * it buys is lit mint, with its ends labelled. */
function MaturityWindow({ offer }) {
  const max = Math.max(offer.maxBlocks * 1.12, 365 * DAY);
  const pct_ = b => Math.min(100, (b / max) * 100);
  const lab = p => ({ left: `${p}%`, transform: p < 8 ? 'none' : p > 92 ? 'translateX(-100%)' : 'translateX(-50%)' });
  const ticks = [30, 90, 180, 365, 730].filter(d => d * DAY < max);
  return <div className={s.window}>
    <div className={s.windowHead}><span>Buys bonds with this much time left</span><span><Dur b={offer.minBlocks} /> – <Dur b={offer.maxBlocks} /></span></div>
    <div className={s.windowBar} title={`${durBoth(offer.minBlocks)} to ${durBoth(offer.maxBlocks)}`}>
      {ticks.map(d => <em key={d} style={{ left: `${pct_(d * DAY)}%` }} />)}
      <i style={{ left: `${pct_(offer.minBlocks)}%`, width: `${Math.max(1, pct_(offer.maxBlocks) - pct_(offer.minBlocks))}%` }} />
    </div>
    <div className={s.windowTicks}><span style={lab(0)}>now</span>{ticks.map(d => <span key={d} style={lab(pct_(d * DAY))}>{days(d * DAY)}</span>)}</div>
  </div>;
}

function OfferTerms({ st, offer, lookup }) {
  const go = useNav();
  const [cancel, setCancel] = useState(false);
  const m = offer.market, h = st.height;
  const info = offerInfo(offer);
  const mk = useMarketCurves(st, m, offer.floor);
  const perf = offer.owner ? offerPnl(offer, st) : null;
  const { matches } = useMatches(st, offer.id);

  const buys = useMemo(() => (matches?.buys || []).map(b => ({
    id: b.askId,
    units: b.units,
    cost: fromMarket(b.cost, m) ?? 0,
    face: fromMarket(b.face, m) ?? 0,
    yield: b.yieldBps,
    required: b.requiredBps,
    maturity: b.maturity,
    d: Math.max(1, (b.maturity || h) - h),
    cov: b.coverBps != null ? b.coverBps / 100 : null,
  })), [matches, m, h]);

  const takenCount = matches?.next?.taken?.length ?? 0;
  const spent = matches?.next?.spent != null ? (fromMarket(matches.next.spent, m) ?? 0) : 0;
  const avg = matches?.next?.avgYieldBps ?? null;
  const buyIds = useMemo(() => new Set(buys.map(b => b.id)), [buys]);
  const market2 = useMemo(() => ({
    ...mk,
    dots: (mk.dots || []).map(q => ({ ...q, hit: buyIds.has(q.id) })),
  }), [mk, buyIds]);

  const T = Math.min(Math.max(30 * DAY, offer.minBlocks), offer.maxBlocks);
  const checks = offer.checks?.length
    ? offer.checks.map(c => [CHECK_LABELS[c.key] || c.key, c.ok !== false, c.detail || 'Not looked up yet'])
    : [
        ['Script', true, offer.legacy ? 'LendOffer · legacy' : 'LendOffer · standard'],
        ['Curve', validCurve(offer.points), `${offer.points.length} points · maturities strictly increasing`],
        ['Floor', offer.floor >= 125, `Cover ≥ ${offer.floor}% · oracle ≤ ${offer.oracleAge} blocks`],
        ['Fee', offer.fee >= 0.002, `${offer.fee} ERG`],
        ['Expiry', h + 1 < offer.expiry, `#${num(offer.expiry, 0, 0)}`],
      ];

  return <>
    <Hero mark={<HoloMark size={72} variant="shine"><OfferMark size={72} market={m} /></HoloMark>} title="Lend offer" sub={m} id={offer.id}
      tags={<><Tag tone={info.ok ? 'bid' : 'warn'}>{offer.pending ? 'Pending' : info.ok ? 'Bidding' : info.reason}</Tag><Tag tone="line">{offer.delivery === 'unit' ? 'Bond units' : `${offer.delivery} shares`}</Tag>{offer.legacy && <Tag tone="warn" title="Pre-upgrade LendOffer contract">Legacy</Tag>}{offer.owner && <Tag tone="ask">Yours</Tag>}</>}
      stats={[
        ['Capital left', <>{amt(offer.capital, m)}<small>{m}</small></>, 'ready to lend', 'bid'],
        ['Minimum APR', pct(offer.minYield), 'a floor under the whole curve', 'ask'],
        ['Maturities', `${days(offer.minBlocks)}–${days(offer.maxBlocks)}`, 'time left on bonds it buys'],
        ['Cover floor', `≥ ${offer.floor}%`, `oracle rule · ≤ ${offer.oracleAge} blocks old`],
      ]}>
      <MaturityWindow offer={offer} />
      <div className={s.heroChips}>
        <span><Icon name="layers" size={13} />Delivery <b>{offer.delivery === 'unit' ? 'Bond units' : `Split into 100 ${offer.delivery} shares`}</b></span>
        <span><Icon name="swap" size={13} />Also buys shares <b>{offer.shares ? `floor ≥ ${offer.shares.floor / 100}% · ≤ ${num(offer.shares.expiry, 0, 0)} blocks` : 'No'}</b></span>
        <span><Icon name="bolt" size={13} />{m === 'ERG' ? 'Batcher fee' : 'Refund fee'} <b>{offer.fee} ERG{m === 'ERG' ? ' per fill' : ''}</b></span>
        <span><Icon name="clock" size={13} />Expires <b><When h={offer.expiry} /> · <Dur b={Math.max(0, offer.expiry - h)} /></b></span>
      </div>
    </Hero>
    {offer.legacy && <div style={{ marginBottom: 12 }}><Callout tone="warn" icon="alert">
      {offer.owner
        ? 'This offer uses the pre-upgrade LendOffer contract. It remains viewable, matchable and cancellable — cancel and recreate it to move onto the upgraded LendOffer contract.'
        : 'This offer uses the pre-upgrade LendOffer contract. It remains viewable and matchable; the owner should cancel and recreate it on the upgraded LendOffer contract.'}
    </Callout></div>}
    {lookup?.current && lookup.current !== offer.id && <Callout icon="info">Showing the current continuation box for this offer chain.</Callout>}
    <div className={`${s.studio} ${s.asset}`}>
      <div className={s.studioMain}>
        <Section title="Yield curve" sub="The least APR it accepts at each time to maturity. It rolls with time: a bond with 30 days left always meets the 30-day point. Highlighted asks clear it now.">
          <CurveEditor readOnly h={h} points={offer.points.length ? offer.points : [{ d: offer.minBlocks, y: offer.minYield }, { d: offer.maxBlocks, y: offer.minYield }]} lo={offer.minBlocks} hi={offer.maxBlocks} side="offer" market={market2} floor={offer.minYield} face={offer.capital > 0 ? offer.capital : 100} capital={offer.capital} asset={m} />
        </Section>
        {perf && <Section title="Performance" sub="What this offer has done with your capital: the bonds it bought that you still hold, marked at today’s best bids, plus anything sold or claimed.">
          <div className={s.pnlGrid}>
            <div><span>Funded</span><strong>{amt(perf.funded, m)}<small>{m}</small></strong><small>{num(perf.used, 1)}% deployed</small></div>
            <div><span>Deployed</span><strong>{amt(perf.deployed, m)}<small>{m}</small></strong><small>{perf.rows.length} bond{perf.rows.length === 1 ? '' : 's'} · {pct(perf.avgEntry)} avg entry</small></div>
            <div><span><Label tip={PNL_HELP}>P&L</Label></span><strong className={s[tone(perf.pnl)] || ''}>{signed(perf.pnl, v => amt(v, m))}<small>{m}</small></strong><small className={s[tone(perf.pnl)] || ''}>{signed(perf.pnlPct, v => `${num(v, 2)}%`)} of funded{perf.realized ? ` · ${signed(perf.realized, v => amt(v, m))} realized` : ''}</small></div>
            <div><span>If all repay</span><strong className={s.bid}>{signed(perf.atMaturity, v => amt(v, m))}<small>{m}</small></strong><small>at each bond’s maturity</small></div>
          </div>
          <div className={s.useBar} title={`${num(perf.used, 1)}% of the funded capital is in bonds`}><i style={{ width: `${Math.min(100, perf.used)}%` }} /></div>
          {perf.rows.length ? <div className={s.tableWrap}><table className={s.table}><thead><tr><th>Bought</th><th className={s.r}>Paid</th><th className={s.r}>Entry APR</th><th className={s.r}>Value now</th><th className={s.r}>P&L</th><th className={s.r}>Matures</th></tr></thead><tbody>
            {perf.rows.map(({ p, x }) => <tr key={p.id} onClick={() => go(`${ROOT}/bond?id=${p.id}`)}>
              <td><div className={s.typeCell}><BondMark kind={p.kind} size={24} bond={p.bond} units={p.units} count={shareCount(p)} oracle={st.oracle.price} /><span>{p.kind === 'shares' ? 'Shares' : 'Bond'} <span className={`${s.mono} ${s.dim}`}>{p.bond.id.slice(0, 6)}</span><small><When h={x.at} /></small></span></div></td>
              <td className={`${s.r} ${s.mono}`}>{x.paid != null ? amt(x.paid, m) : '—'}</td>
              <td className={`${s.r} ${s.mono}`}>{pct(x.entry)}</td>
              <td className={`${s.r} ${s.mono}`}>{x.value == null ? '—' : amt(x.value, m)}</td>
              <td className={`${s.r} ${s.mono} ${s[tone(x.pnl)] || ''}`}>{signed(x.pnl, v => amt(v, m))} <small className={s.dim}>{signed(x.pnlPct, v => `${num(v, 1)}%`)}</small></td>
              <td className={`${s.r} ${s.mono}`}><When h={p.bond.maturity} /> <span className={s.dim}>· {days(Math.max(0, p.bond.maturity - st.height))}</span></td>
            </tr>)}
          </tbody></table></div> : <p className={s.dim}>Nothing bought yet. Bonds it buys show here with their P&L.</p>}
        </Section>}
        <Section title="What it would buy now" sub={buys.length ? `${buys.length} ask${buys.length === 1 ? '' : 's'} clear the curve. With ${amtU(offer.capital, m)} the batcher would take ${takenCount}, ${amtU(spent, m)} at ${pct(avg)}.` : 'Nothing on the book clears the curve right now. It rests and buys when something does.'}>
          {buys.length ? <div className={s.tableWrap}><table className={s.table}><thead><tr><th>Listing</th><th className={s.r}><Label tip={RATE_HELP}>APR</Label></th><th className={s.r}>Cost</th><th className={s.r}>Matures</th><th>Cover</th><th className={s.r}>Requires</th></tr></thead><tbody>
            {buys.map(b => <tr key={b.id} onClick={() => go(`${ROOT}/bond?id=${b.id}`)}>
              <td><div className={s.typeCell}><BondMark kind="order" size={26} /><span>Listing <span className={`${s.mono} ${s.dim}`}>{b.id.slice(0, 6)}</span></span></div></td>
              <td className={`${s.r} ${s.mono} ${s.bid}`}>{pct(b.yield)}</td>
              <td className={`${s.r} ${s.mono}`}>{amt(b.cost, m)}</td>
              <td className={`${s.r} ${s.mono}`}><When h={b.maturity} /> <span className={s.dim}>· {days(b.d)}</span></td>
              <td><Cover value={b.cov} ratio={offer.floor} compact /></td>
              <td className={`${s.r} ${s.mono} ${s.dim}`}>{pct(b.required)}</td>
            </tr>)}
          </tbody></table></div> : <Empty icon="curve" title="No matching asks" />}
        </Section>
      </div>
      <div className={s.studioSide}>
        <Ticket market={m} title="Lend offer" hero={amt(offer.capital, m)} unit={m} heroSub="Capital left to lend"
          cells={[
            perf ? ['P&L', signed(perf.pnl, v => amt(v, m)), perf.rows.length ? signed(perf.pnlPct, v => `${num(v, 2)}%`) : 'nothing bought', tone(perf.pnl)] : [`Accepts at ${days(T)}`, pct(offerYieldAt(offer, T)), 'least APR', 'bid'],
            ['Minimum', pct(offer.minYield), 'whole curve'],
            ['Maturities', `${days(offer.minBlocks)}–${days(offer.maxBlocks)}`, 'time left'],
            ['Cover', `≥ ${offer.floor}%`, 'oracle rule'],
          ]}
          action={offer.owner ? <Button variant="danger" size="lg" onClick={() => setCancel(true)} style={{ width: '100%' }}>Cancel and refund</Button>
            : <div className={s.row}><Button variant="ask" size="lg" style={{ flex: 1 }} disabled={!info.usable} onClick={() => go(`${ROOT}/create?type=borrow&match=${offer.id}`)}>Borrow from it</Button><Link className={`${s.btn} ${s.btn_ghost} ${s.btnLg}`} to={`${ROOT}/create?type=sell&match=${offer.id}`}>Sell into it</Link></div>}>
          {buys.length ? <Callout tone="bid" icon="bolt">{buys.length} ask{buys.length === 1 ? '' : 's'} clear it now; the next batch fills the best it can afford.</Callout> : <Callout icon="clock">Resting. A borrow order at or above its curve fills on the next batch.</Callout>}
          <ul className={s.verify}>{checks.map(([k, ok, v]) => <li key={k} className={ok ? '' : s.no}><Icon name={ok ? 'check' : 'close'} size={15} stroke={2.4} /><span>{k}</span><code>{ok ? v : (v || 'Failed')}</code></li>)}</ul>
          <span className={s.dim} style={{ fontSize: 11.5 }}>Verification checks the offer box and its terms, not whether a bond it buys will be repaid.</span>
        </Ticket>
      </div>
    </div>
    {cancel && <Cancel title="Cancel lend offer" what={`The ${amtU(offer.capital, m)} left in the offer returns to your wallet.`} id={offer.id} onClose={() => setCancel(false)} />}
  </>;
}
