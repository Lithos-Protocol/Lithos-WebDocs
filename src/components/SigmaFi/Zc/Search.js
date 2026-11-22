import React, { useEffect, useState } from 'react';
import Link from '@docusaurus/Link';
import { useSearch } from './store';
import { BondMark, Empty, Icon, Tag } from './ui';
import { pct, dateAt, short } from './format';
import { OfferMark } from './bits';
import { ROOT, useNav } from './Shell';
import s from './zc.module.css';

const HIT_DEST = h => {
  if (h.type === 'offer') return `${ROOT}/offer?id=${h.id}`;
  if (h.type === 'lot') return `${ROOT}/auctions`;
  if (h.type === 'wrap') return `${ROOT}/create?type=wrap`;
  return `${ROOT}/bond?id=${h.id}`;
};

export default function Search({ st, q }) {
  const go = useNav();
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const needle = q.trim().toLowerCase();
  const { hits, valid, loading, error } = useSearch(st, needle);

  // Merge API prefix hits with any matching wallet positions not already listed
  const seen = new Set(hits.map(h => h.id));
  const ownHits = !needle ? [] : (st.positions || [])
    .filter(p => (p.id?.toLowerCase().startsWith(needle) || p.bond?.id?.toLowerCase().startsWith(needle)) && !seen.has(p.id) && !seen.has(p.bond?.id))
    .map(p => ({
      id: p.id,
      type: p.side === 'borrow' ? 'bond' : p.kind === 'shares' ? 'shares' : 'bond',
      market: p.bond.market,
      title: `Your ${p.side === 'borrow' ? 'loan' : p.kind === 'shares' ? 'shares' : 'bond'}`,
      sub: `Matures ${dateAt(p.bond.maturity)}`,
      mine: true,
    }));

  const results = [
    ...hits.map(h => ({
      id: h.id,
      type: h.type,
      market: h.market,
      title: `${h.title}${h.market ? ` · ${h.market}` : ''}`,
      sub: short(h.id),
      status: h.status,
      yieldBps: h.yieldBps,
      borrowedByMe: !!h.borrowedByMe,
    })),
    ...ownHits,
  ];

  return <>
    <div className={s.pageHead}><div><h1>Look up a bond or offer</h1><p>Paste a bond unit, share token, lend offer or box id. The page checks where it came from.</p></div></div>
    <form className={s.barSearch} style={{ display: 'block', maxWidth: 640, flex: 'none' }} onSubmit={e => { e.preventDefault(); go(`${ROOT}/search?q=${encodeURIComponent(text.trim())}`); }}>
      <Icon name="search" size={15} /><input value={text} onChange={e => setText(e.target.value)} placeholder="64-character id or at least its first 6 hex characters" aria-label="Id" autoFocus style={{ padding: '11px 12px 11px 34px' }} />
    </form>
    <div className={s.posList} style={{ marginTop: 18 }}>
      {results.map(r => <Link key={`${r.type}-${r.id}`} to={HIT_DEST(r)} className={s.pos} style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto' }}>
        <span className={s.posName}>
          {r.type === 'offer' ? <OfferMark size={32} market={r.market || 'SigUSD'} /> : <BondMark kind={r.type === 'order' ? 'order' : r.type === 'shares' ? 'shares' : 'unit'} size={32} />}
          <span><strong>{r.title}{r.borrowedByMe && !r.mine && <> <Tag tone="bid">Your loan</Tag></>}</strong><small>{r.sub}</small></span>
        </span>
        {r.mine ? <Tag tone="ask">Yours</Tag>
          : r.yieldBps != null ? <Tag tone={r.status && r.status !== 'ok' ? 'warn' : 'bid'}>{r.type === 'offer' ? `≥ ${pct(r.yieldBps)} APR` : `${pct(r.yieldBps)} APR`}</Tag>
          : r.status ? <Tag tone={r.status === 'ok' || r.status === 'live' || r.status === 'repaid' ? 'bid' : 'warn'}>{r.status}</Tag>
          : <Tag tone="line">{r.type}</Tag>}
        <Icon name="chevron" />
      </Link>)}
      {error && <Empty icon="alert" title="Search error">{error}</Empty>}
      {needle && !valid && !results.length && <Empty icon="search" title="Enter at least 6 hex characters">Prefix search matches ids starting with your input.</Empty>}
      {needle && valid && loading && !results.length && <Empty icon="clock" title="Searching…" />}
      {needle && valid && !loading && !error && !results.length && <Empty icon="search" title="No bond or listing with that id" />}
      {!needle && <Empty icon="search" title="Paste a bond, share, offer or box id">Prefix search requires at least 6 hexadecimal characters.</Empty>}
    </div>
  </>;
}
