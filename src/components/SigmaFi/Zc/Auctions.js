import React, { useState } from 'react';
import Link from '@docusaurus/Link';
import { lotPrice, vaultAuction } from './math';
import { Button, Coin, Empty, Icon, Seg, Tag } from './ui';
import { amt, amtU, days, num, short } from './format';
import { BuyLot, BuyVault, Cancel, LotItems } from './modals';
import { ROOT } from './Shell';
import s from './zc.module.css';

/* A falling price, drawn small: opening, the fall, the hold, and where now sits. The SVG stretches
 * to the card's width, so the "now" dot is an HTML element on top: it stays round at any width.
 * `top` keeps that many pixels above the curve clear for the price laid over it. */
function Schedule({ pts, now, color = 'var(--zc-ask)', w = 280, h = 54, top = 8 }) {
  const x0 = pts[0].x, x1 = pts[pts.length - 1].x, hi = Math.max(...pts.map(p => p.y)) || 1;
  const X = x => 4 + ((x - x0) / (x1 - x0 || 1)) * (w - 8), Y = y => h - 8 - (y / hi) * (h - 8 - top);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const nx = Math.min(Math.max(now, x0), x1);
  let ny = pts[0].y; for (let i = 1; i < pts.length; i++) if (nx <= pts[i].x) { const a = pts[i - 1], b = pts[i]; ny = a.y + ((b.y - a.y) * (nx - a.x)) / (b.x - a.x || 1); break; }
  return <div className={s.schedule} style={{ height: h }} aria-hidden="true">
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <path d={`${d}L${X(x1)},${h}L${X(x0)},${h}Z`} fill={color} opacity=".08" />
      <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <line x1={X(nx)} x2={X(nx)} y1={Math.max(2, top - 10)} y2={h} stroke="var(--zc-paper)" strokeWidth="1" strokeDasharray="2 3" opacity=".5" vectorEffect="non-scaling-stroke" />
    </svg>
    <i style={{ left: `${(X(nx) / w) * 100}%`, top: Y(ny), background: color }} />
  </div>;
}

/* The top of an auction card: its falling-price curve edge to edge, with the price now set large in
 * the clear space above the curve, the phase and a note (floor, share of repayment) on the right. */
function Stage({ label, value, unit, tag, note, children }) {
  return <div className={s.lotStage}>
    {children}
    <div className={s.lotStageTop}>
      <div className={s.lotNow}><span>{label}</span><strong>{value}<small>{unit}</small></strong></div>
      <div className={s.lotMeta}>{tag}<small>{note}</small></div>
    </div>
  </div>;
}

export default function Auctions({ st }) {
  const [only, setOnly] = useState('all');
  const [modal, setModal] = useState(null);
  const h = st.height;
  const lots = (st.lots || []).filter(l => only === 'all' || l.market === st.market);
  const vaults = (st.vaults || []).filter(v => only === 'all' || v.market === st.market);
  return <>
    <div className={s.pageHead}>
      <div><h1>Auctions</h1><p>Prices only fall. Buy when one is worth it to you.</p></div>
      <div className={s.row}><Seg label="Markets" value={only} onChange={setOnly} options={[['all', 'All markets'], ['one', st.market]]} /><Link className={`${s.btn} ${s.btn_primary}`} to={`${ROOT}/create?type=auction`}>New sale auction</Link></div>
    </div>

    <div className={s.sectionTitle}><span className={s.sectionIcon}><Icon name="gavel" size={15} /></span><h2>Sale auctions</h2><b className={s.sectionCount}>{lots.length}</b><span>A basket sold whole: opening, falling to a floor, then held</span></div>
    {lots.length ? <div className={s.cards}>{lots.map(l => {
      const price = l.phase === 'expired' ? null : (l.priceNow ?? lotPrice(l, h));
      const phase = l.phase === 'expired' ? 'Expired' : l.phase === 'before' ? `Starts in ${days(Math.max(1, l.start - h))}` : l.phase === 'falling' ? `Floor in ${days(Math.max(1, l.end - h))}` : `At floor · ends ${days(Math.max(1, l.expiry - h))}`;
      const n = l.items.length + (l.erg ? 1 : 0);
      return <article key={l.id} className={`${s.card} ${s.lot}`}>
        <Stage label="Price now" value={price == null ? '—' : amt(price, l.market)} unit={l.market} tag={<Tag tone="line">{l.pending ? 'Pending' : phase}</Tag>} note={`floor ${amt(l.floor, l.market)}`}>
          <Schedule pts={[{ x: Math.min(h, l.start) - 60, y: l.opening }, { x: l.start, y: l.opening }, { x: l.end, y: l.floor }, { x: l.expiry, y: l.floor }]} now={h} h={140} top={78} />
        </Stage>
        <div className={s.lotBody}>
          <div className={s.lotHead}><Coin market={l.market} size={20} /><div><h3>{n} item{n === 1 ? '' : 's'}</h3><small>{short(l.id)}</small></div><span className={s.spacer} />{l.borrowedByMe && !l.owner && <Tag tone="bid">Contains your loan</Tag>}{l.owner && <Tag tone="ask">Yours</Tag>}</div>
          <LotItems items={l.items} erg={l.erg} />
        </div>
        <div className={s.lotFoot}>{l.owner ? <Button variant="ghost" onClick={() => setModal({ type: 'cancel', id: l.id })}>Cancel</Button> : <Button variant="primary" disabled={price == null || !l.valid} onClick={() => setModal({ type: 'lot', l })}>{price == null ? 'Expired' : `Buy for ${amtU(price, l.market)}`}</Button>}</div>
      </article>;
    })}</div> : <Empty icon="gavel" title="No sale auctions"><Link to={`${ROOT}/create?type=auction`} className={`${s.btn} ${s.btn_ghost}`}>Start one</Link></Empty>}

    <div className={s.sectionTitle}><span className={`${s.sectionIcon} ${s.sectionIconWarn}`}><Icon name="shield" size={15} /></span><h2>Liquidation auctions</h2><b className={s.sectionCount}>{vaults.length}</b><span>Collateral from liquidated bonds held as Selective or Dutch shares</span></div>
    {vaults.length ? <div className={s.cards}>{vaults.map(v => {
      const fallback = vaultAuction(v, h);
      const done = v.quote?.done ?? fallback.done;
      const pay = v.quote?.pay ?? (done ? null : fallback.pay);
      const bps = v.quote?.bps ?? fallback.bps;
      const excess = v.state === 4;
      const pts = excess ? [{ x: v.start, y: v.openBps }, { x: v.start + v.length, y: 0 }] : [{ x: v.start, y: v.openBps }, { x: v.start + v.length, y: v.floorBps }, { x: v.start + v.expiry, y: v.floorBps }];
      return <article key={v.id} className={`${s.card} ${s.lot} ${excess ? '' : s.lotWarn}`}>
        <Stage label={excess ? 'Price now' : 'Top-up now'} value={pay == null ? '—' : amt(pay, v.market)} unit={v.market} tag={<Tag tone={excess ? 'ask' : 'warn'}>{v.pending ? 'Pending' : excess ? 'Excess' : 'Floor auction'}</Tag>} note={excess ? `to 0 in ${days(Math.max(1, v.start + v.length - h))}` : `${num((bps || 0) / 100, 1)}% of ${amt(v.repayment, v.market)}`}>
          <Schedule pts={pts} now={h} color={excess ? 'var(--zc-ask)' : 'var(--zc-warn)'} h={140} top={78} />
        </Stage>
        <div className={s.lotBody}>
          <div className={s.lotHead}><Coin market={v.market} size={20} /><div><h3>{excess ? 'Surplus items' : 'Collateral lot'}</h3><small>Bond {short(v.bondId)} · {v.vaultType}</small></div></div>
          <LotItems items={v.items} />
        </div>
        <div className={s.lotFoot}><Button variant="primary" disabled={done || pay == null} onClick={() => setModal({ type: 'vault', v })}>{done ? 'Paid out in kind' : `Buy for ${amtU(pay, v.market)}`}</Button></div>
      </article>;
    })}</div> : <Empty icon="gavel" title="No liquidation auctions" />}
    {modal?.type === 'lot' && <BuyLot lot={modal.l} st={st} onClose={() => setModal(null)} />}
    {modal?.type === 'vault' && <BuyVault v={modal.v} st={st} onClose={() => setModal(null)} />}
    {modal?.type === 'cancel' && <Cancel title="Cancel sale auction" what="The basket returns to your wallet." id={modal.id} onClose={() => setModal(null)} />}
  </>;
}
