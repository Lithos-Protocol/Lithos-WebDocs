import React, { useEffect, useMemo, useState } from 'react';
import * as zc from '../SigmaFi/Zc/api';
import { adaptLot, adaptVault, collectTokenIds, DEFAULT_DEFAULTS, marketDecimals } from '../SigmaFi/Zc/adapter';
import { lotPrice, vaultAuction } from '../SigmaFi/Zc/math';
import AuctionStage from './AuctionStage';
import AuctionReview, { Basket } from './AuctionReview';
import { blocksToTime, fmtRaw, shortId } from './math';
import { Callout, Icon, Pager, Tag, usePaged } from './ui';
import s from './dexv2.module.css';

// Only poll SigmaFi on the auctions page. A missing ZC deployment must not interrupt rollup buys.
export function useSigmaAuctions(st) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const client = zc.getBaseUrl();
  const address = st.wallet?.primaryAddress;
  const metadata = useMemo(() => new Map(), [client, address, st.hasKey]);
  useEffect(() => {
    setData(null);
    setError(null);
  }, [client, address, st.hasKey]);

  useEffect(() => {
    const control = new AbortController();
    const { signal } = control;
    async function load() {
      const [info, list] = await Promise.all([zc.getInfo({ signal }), zc.listAuctions({ signal })]);
      // "deployed" only reports whether the ZC book has boxes. An empty book can accept its first lot.
      if (!Array.isArray(list?.lots) || !Array.isArray(list?.vaults)) throw new Error('SigmaFi auction data unavailable.');
      const tokens = { ...st.tokens };
      const unknown = [...collectTokenIds([list, st.wallet])].filter((id) => !tokens[id]?.verified);
      const ids = unknown.filter((id) => !metadata.has(id));
      // Plain token IDs remain visible when optional metadata is unavailable.
      for (let i = 0; i < ids.length && !signal.aborted; i += 50) {
        const assets = await zc.lookupAssets(ids.slice(i, i + 50), { signal }).catch(() => null);
        for (const [id, meta] of Object.entries(assets?.tokens || {})) metadata.set(id, meta);
      }
      if (signal.aborted) return;
      for (const id of unknown) {
        const meta = metadata.get(id);
        if (!meta) continue;
        tokens[id] = { ...tokens[id], ...meta, ticker: meta.name || tokens[id]?.ticker, decimals: meta.decimals ?? tokens[id]?.decimals };
      }
      setData({
        height: list.at?.height ?? info?.at?.height ?? st.height,
        defaults: { ...DEFAULT_DEFAULTS, ...info?.defaults },
        refreshing: !!info?.oracle?.refreshPending,
        tokens,
        lots: list.lots.map((l) => adaptLot(l, tokens)).filter(Boolean),
        vaults: list.vaults.map((v) => adaptVault(v, tokens)).filter(Boolean),
      });
      setError(null);
    }
    load().catch((e) => {
      if (!signal.aborted) setError(e.message || 'Could not load SigmaFi auctions.');
    });
    return () => control.abort();
  }, [st.lastUpdated, metadata, retry]);
  return { data, error, reload };
}

export function lotPoints(lot, h) {
  return [
    { x: Math.min(h, lot.start) - 60, y: lot.opening },
    { x: lot.start, y: lot.opening },
    { x: lot.end, y: lot.floor },
    { x: lot.expiry, y: lot.floor },
  ];
}

function saleView(l, h) {
  const expired = l.phase === 'expired' || h + 1 >= l.expiry;
  const until = (block) => blocksToTime(block - h);
  const phase = !l.valid ? 'Invalid terms' : expired ? 'Expired'
    : h < l.start ? `Falls in ${until(l.start)}`
    : h < l.end ? `Floor in ${until(l.end)}` : `Ends in ${until(l.expiry)}`;
  return {
    title: 'Sale lot', sub: shortId(l.id), phase, disabled: expired || !l.valid,
    price: l.priceNowRaw, fallback: lotPrice(l, h), points: lotPoints(l, h),
    note: `Floor ${fmtRaw(l._raw.floor, marketDecimals(l.market))} ${l.market}`,
    tag: l.owner ? 'Yours' : l.borrowedByMe ? 'Your loan' : null,
  };
}

function liquidationView(v, h) {
  const excess = v.state === 4;
  const q = vaultAuction(v, h);
  const done = v.quote.done || q.done || v.length < 1;
  const points = [{ x: v.start, y: v.openBps }, { x: v.start + v.length, y: excess ? 0 : v.floorBps }];
  if (!excess) points.push({ x: v.start + v.expiry, y: v.floorBps });
  return {
    points, disabled: done, price: v.quote.payRaw, fallback: q.pay,
    label: excess ? 'Price now' : 'Top-up now',
    title: excess ? 'Surplus collateral' : 'Collateral lot',
    sub: `Bond ${shortId(v.bondId)} · ${v.vaultType}`,
    phase: done ? 'Payout in kind' : excess ? 'Surplus' : 'Floor auction',
    color: excess ? 'var(--user)' : 'var(--warn)',
    note: done ? 'Closed' : excess ? `Zero in ${blocksToTime(v.start + v.length - h)}`
      : `${+((v.quote.bps ?? q.bps) / 100).toFixed(2)}% of repayment`,
  };
}

export default function SigmaAuctions({ tab, market, st, sigma }) {
  const [action, setAction] = useState(null);
  const { data, error, reload } = sigma;
  const lots = tab === 'lots';
  const rows = useMemo(() => (data?.[tab] || []).filter((a) => market === 'all' || a.market === market), [data, tab, market]);
  const page = usePaged(rows, 12, market);

  return (
    <>
      {error && <Callout tone="warn" icon="alert">{error} <button className={s.inlineLink} onClick={reload}>Retry</button></Callout>}
      {!data && !error && <div className={s.emptyBox}>Loading auctions…</div>}
      {data && !error && !rows.length && (
        <div className={s.emptyBox}><Icon name="gavel" size={24} /><strong>No {lots ? 'sale lots' : 'liquidations'} in this market</strong></div>
      )}
      <div className={s.aucGrid}>
        {page.rows.map((a, i) => {
          const view = lots ? saleView(a, data.height) : liquidationView(a, data.height);
          const price = view.disabled ? null : view.price != null
            ? fmtRaw(view.price, marketDecimals(a.market))
            : view.fallback != null ? '≈' + Number(view.fallback.toFixed(marketDecimals(a.market))) : null;
          const cancel = lots && a.owner;
          return (
            <article key={a.id} className={s.aucCard} style={{ '--i': i }}>
              <AuctionStage pts={view.points} height={data.height} color={view.color}
                label={view.label || 'Price now'} value={price ?? '—'} unit={a.market}
                tag={<Tag tone={a.pending || view.disabled ? 'plain' : lots ? 'ask' : a.state === 4 ? 'prot' : 'warn'}>
                  {a.pending ? 'Pending' : view.phase}
                </Tag>} note={view.note} />
              <div className={s.aucBody}>
                <div className={s.aucHead}>
                  <Icon name={lots ? 'layers' : 'shield'} size={21} />
                  <div><h3>{view.title}</h3><small title={a.id}>{view.sub}</small></div>
                  {view.tag && <Tag tone={a.owner ? 'ask' : 'good'}>{view.tag}</Tag>}
                </div>
                <Basket items={a.items} nanoErg={lots && a.market === 'SigUSD' ? a._raw.nanoErg : null} compact />
              </div>
              <div className={s.aucFoot}>
                <button type="button" className={cancel ? `${s.ghostBtn} ${s.fullWidthBtn}` : `${s.cta} ${s.ctaCompact}`}
                  disabled={!!error || (!cancel && price == null)}
                  onClick={() => setAction({ type: cancel ? 'cancel' : lots ? 'lot' : 'vault', auction: a })}>
                  {cancel ? 'Cancel auction' : price == null ? view.phase : `Buy for ${price} ${a.market}`}
                </button>
              </div>
            </article>
          );
        })}
      </div>
      <Pager page={page.page} pages={page.pages} onPage={page.setPage} />
      {action && <AuctionReview st={st} sigma={sigma} action={action} onClose={() => setAction(null)}
        onSuccess={() => setAction(null)} />}
    </>
  );
}
