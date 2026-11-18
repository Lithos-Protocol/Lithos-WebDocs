import React, { useState } from 'react';
import Link from '@docusaurus/Link';
import { askInfo } from './market';
import { BondMark, Empty, Icon, Tag } from './ui';
import { pct, amtU, dateAt, short, days } from './format';
import { KIND, OfferMark } from './bits';
import { ROOT, useNav } from './Shell';
import s from './zc.module.css';

export default function Search({ st, q }) {
  const go = useNav();
  const [text, setText] = useState(q);
  const needle = q.trim().toLowerCase();
  const results = !needle ? [] : [
    ...st.asks.filter(a => a.id.includes(needle) || a.bond?.id.includes(needle)).map(a => ({ id: a.id, kind: a.kind, title: `${KIND[a.kind]} · ${a.market}`, sub: a.kind === 'order' ? `Order ${short(a.id)}` : `Bond ${short(a.bond.id)}`, info: askInfo(a, st), market: a.market, bond: a.kind === 'order' ? a : a.bond, order: a.kind === 'order' ? a : null })),
    ...st.offers.filter(o => o.id.includes(needle)).map(o => ({ id: o.id, offer: true, title: `Lend offer · ${o.market}`, sub: `${amtU(o.capital, o.market)} · ${days(o.minBlocks)}–${days(o.maxBlocks)} · floor ${o.floor}%`, market: o.market, apr: o.minYield, mine: o.owner })),
    ...st.positions.filter(p => p.id.includes(needle) || p.bond.id.includes(needle)).map(p => ({ id: p.id, kind: p.side === 'borrow' ? 'unit' : p.kind, title: `Your ${p.side === 'borrow' ? 'loan' : p.kind === 'shares' ? 'shares' : 'bond'} · ${p.bond.market}`, sub: `Matures ${dateAt(p.bond.maturity)}`, market: p.bond.market, bond: p.bond, mine: true })),
  ];
  return <>
    <div className={s.pageHead}><div><h1>Look up a bond or offer</h1><p>Paste a bond unit, share token, lend offer or box id. The page checks where it came from.</p></div></div>
    <form className={s.barSearch} style={{ display: 'block', maxWidth: 640, flex: 'none' }} onSubmit={e => { e.preventDefault(); go(`${ROOT}/search?q=${encodeURIComponent(text.trim())}`); }}>
      <Icon name="search" size={15} /><input value={text} onChange={e => setText(e.target.value)} placeholder="64-character id or its first characters" aria-label="Id" autoFocus style={{ padding: '11px 12px 11px 34px' }} />
    </form>
    <div className={s.posList} style={{ marginTop: 18 }}>
      {results.map(r => <Link key={r.id} to={`${ROOT}/${r.offer ? 'offer' : 'bond'}?id=${r.id}`} className={s.pos} style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto' }}>
        <span className={s.posName}>{r.offer ? <OfferMark size={32} market={r.market} /> : <BondMark kind={r.kind} size={32} />}<span><strong>{r.title}</strong><small>{r.sub}</small></span></span>
        {r.info ? <Tag tone={r.info.ok ? 'bid' : 'warn'}>{r.info.ok ? `${pct(r.info.q.yield)} APR` : r.info.reason}</Tag> : r.offer && !r.mine ? <Tag tone="bid">≥ {pct(r.apr)} APR</Tag> : <Tag tone="ask">Yours</Tag>}
        <Icon name="chevron" />
      </Link>)}
      {needle && !results.length && <Empty icon="search" title="No bond or listing with that id" />}
      {!needle && <Empty icon="search" title="Try the first characters of an id">For example <code className={s.mono}>{st.asks[0]?.id.slice(0, 6)}</code></Empty>}
    </div>
  </>;
}
