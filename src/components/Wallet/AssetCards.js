import React, { useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import s from './styles.module.css';
import { PairIcons } from './TokenIcon';
import { PROVISION_ASSET_NAME } from './assetNames';
import { nftLookupLink } from './assetLinks';
import { Icon, Tag } from '../DexV2/ui';
import { big, fmtPct, fmtPrice, fmtRaw, shortId, PROVISION_REFRESH_AGE_BLOCKS, REFRESH_AGE_BLOCKS } from '../DexV2/math';
import { adaptBond } from '../SigmaFi/Zc/adapter';
import { amtU, dateAt, durBoth, num } from '../SigmaFi/Zc/format';

/*
 * Provision NFTs, CL positions, ZC bonds and ZC wrap receipts as SigmaFi shows them: the same marks, titles,
 * card layout and wording. The cards sit in the wallet's hover bubble, which is portaled outside the page, so
 * every colour here is written out.
 */

const SIGMAFI = '/extensions/sigmafi';
const V2 = '/dex/v2';
export const V2_PROVISION_NAME = 'LithosDex V2 Provision';
export const CL_POSITION_NAME = 'LithosDex V2 CL position';

const ERG = { tokenId: 'ERG', ticker: 'ERG', decimals: 9 };
const label = (t) => t?.ticker ?? t?.name ?? shortId(t?.tokenId ?? '', 4, 2);
const pairOf = (x, y) => `${label(x)} / ${label(y)}`;
const side = (raw, t) => `${fmtRaw(raw ?? 0, t?.tokenId === 'ERG' ? 9 : t?.decimals ?? 0)} ${label(t)}`;
const both = (ax, ay, x, y) => `${side(ax, x)} + ${side(ay, y)}`;
const any = (...v) => v.some((r) => big(r ?? 0) > 0n);
const idTail = (id) => (id ?? '').slice(0, 6);

/* ---------- Descriptors: what each kind of asset is, built from the client's checks ---------- */

/** A first-generation LithosDex provision NFT, from `POST /dex/provisions/nft`. */
export function v1Provision(id, c) {
  const x = c.pool.tokenX, y = c.pool.tokenY, p = c.provision ?? {};
  return {
    kind: 'provision', id, x, y, pair: pairOf(x, y), title: PROVISION_ASSET_NAME, ticker: 'LD-NFT',
    rowSub: `${pairOf(x, y)} · V1 pool`,
    liquidity: both(c.amountX, c.amountY, x, y),
    fees: any(p.claimableX, p.claimableY) ? both(p.claimableX, p.claimableY, x, y) : 'none yet',
    flush: p.awaitingFlush ? both(p.unflushedX, p.unflushedY, x, y) : null,
    share: p.shareOfSupply != null ? fmtPct(p.shareOfSupply, 4) : null,
    refreshFrom: c.refreshableHeight ?? null,
  };
}

/** A V2 full-range provision whose owner NFT is `id`, from `GET /dex/v2/hub/provisions` or a position lookup. */
export function v2Provision(id, pr, tok) {
  const x = tok(pr.tokenX), y = tok(pr.tokenY);
  return {
    kind: 'v2provision', id, x, y, pair: pairOf(x, y), title: V2_PROVISION_NAME, poolId: pr.poolId,
    rowSub: `${pairOf(x, y)} · full range`,
    liquidity: both(pr.amountX, pr.amountY, x, y),
    fees: any(pr.accruedX, pr.accruedY) ? both(pr.accruedX, pr.accruedY, x, y) : 'none yet',
    flush: any(pr.pendingX, pr.pendingY) ? both(pr.pendingX, pr.pendingY, x, y) : null,
    share: pr.shareBps != null ? fmtPct(pr.shareBps / 10000) : null,
    refreshFrom: pr.creationHeight ? pr.creationHeight + PROVISION_REFRESH_AGE_BLOCKS + 1 : null,
    closesPool: !!pr.closesPool,
  };
}

const EDGE = {
  'in-range': ['In range', 'good'],
  'approaching-lower': ['Near its low', 'warn'],
  'approaching-upper': ['Near its high', 'warn'],
  'out-of-range-lower': ['Out of range', 'warn'],
  'out-of-range-upper': ['Out of range', 'warn'],
};

/** A V2 CL position, whose owner unit carries the position's id, from `GET /dex/v2/positions` or a lookup. */
export function clPosition(id, pos, tok, name) {
  const x = tok(pos.tokenX, pos.tokenXMeta), y = tok(pos.tokenY, pos.tokenYMeta);
  const [edge, tone] = EDGE[pos.rangeEdgeStatus] ?? (pos.inRange ? EDGE['in-range'] : EDGE['out-of-range-lower']);
  const prot = pos.policy?.[1] != null ? 10000 - Number(pos.policy[1]) : null;
  const pub = pos.policy?.[0] != null ? 10000 - Number(pos.policy[0]) : null;
  return {
    kind: 'clPosition', id, x, y, pair: pairOf(x, y), title: pos.name || name || CL_POSITION_NAME, positionId: pos.positionId,
    rowSub: `${pairOf(x, y)} · ${edge.toLowerCase()}`,
    edge, tone,
    range: pos.maxPrice > 0 ? `${fmtPrice(pos.minPrice)} to ${fmtPrice(pos.maxPrice)} ${label(y)} per ${label(x)}` : null,
    price: pos.currentPrice > 0 ? `${fmtPrice(pos.currentPrice)} ${label(y)} per ${label(x)}` : null,
    reserves: both(pos.realX, pos.realY, x, y),
    fees: any(pos.pendingX, pos.pendingY) ? both(pos.pendingX, pos.pendingY, x, y) : 'none yet',
    feeRates: prot != null && pub != null ? `${(prot / 100).toFixed(2)}% protected · ${(pub / 100).toFixed(2)}% public` : null,
    vsHold: pos.valueVsHoldBps != null ? `${pos.valueVsHoldBps > 0 ? '+' : ''}${(pos.valueVsHoldBps / 100).toFixed(2)}%` : null,
    refreshFrom: pos.creationHeight ? pos.creationHeight + REFRESH_AGE_BLOCKS + 1 : null,
  };
}

/** A ZC wrap receipt. `inner` is the position it holds, when the client could describe it. */
export function wrapReceipt(id, t, zc, inner) {
  return {
    kind: 'wrap', id, inner, ticker: t?.name || `ZCS-Wrap-${idTail(id)}`,
    title: inner ? `Wrapped ${inner.title}` : 'Wrapped position',
    rowSub: inner ? `${t?.name || `ZCS-Wrap-${idTail(id)}`} · ${inner.pair}` : t?.name || `ZCS-Wrap-${idTail(id)}`,
    minting: zc.wrap?.state === 'requested',
    refreshFrom: zc.wrap?.refreshFrom ?? null,
  };
}

/** A ZC bond unit or share token. `bond` is the client's bond record; shares carry theirs from a second lookup. */
export function zcBond(id, t, zc, bondRaw, height) {
  const shares = zc.kind === 'shares';
  const bondId = shares ? zc.shares?.bondId : id;
  const bond = adaptBond(bondRaw ? { assetId: bondId, ...bondRaw } : null);
  const count = shares ? Number(zc.shares?.shareCount ?? 0) : 0;
  const frac = shares && count > 0 ? Number(t.amount) / count : 1;
  const repays = bond?.state === 'live' && bond.repayment != null ? `repays ${amtU(bond.repayment * frac, bond.market)}` : bond ? bond.state : null;
  const due = bond?.state === 'live' && height > 0 ? dateAt(bond.maturity, height) : null;
  return {
    kind: shares ? 'shares' : 'bondUnit', id, bondId, bond, frac, height, vault: zc.shares?.type ?? null,
    title: `ZCS-Bond-${shares ? 'Shares' : 'Unit'}-${idTail(bondId)}`,
    rowSub: [shares && `${num(frac * 100, 2, 0)} of 100`, repays, due].filter(Boolean).join(' · ') || (shares ? 'ZC bond shares' : 'ZC bond unit'),
  };
}

/* ---------- Marks ---------- */

/** SigmaFi's bond mark: dark for a bond, light for a new loan; shares add the box badge. */
export function BondMark({ shares, order, size = 28 }) {
  const src = useBaseUrl(`/img/sigmafi/bond-${order ? 'light' : 'dark'}.svg`);
  return (
    <span className={s.zcBondMark} style={{ width: size, height: size }} role="img" aria-label={shares ? 'SigmaFi bond shares' : 'SigmaFi bond'}>
      <img src={src} alt="" width={size} height={size} />
      {shares && (
        <svg className={s.zcShareBadge} viewBox="0 0 16 16" aria-hidden="true">
          <rect x=".75" y=".75" width="14.5" height="14.5" rx="3" fill="#1c1830" stroke="#b7a6fa" strokeWidth="1.2" />
          <path d="M4 4h3v3H4zm5 0h3v3H9zM4 9h3v3H4zm5 0h3v3H9z" fill="#c5b6fa" />
        </svg>
      )}
    </span>
  );
}

/* V2 owner NFTs carry a corner badge in LithosDex sky: arrows end to end for a full-range provision, range
 * brackets for a CL position. */
const KIND_GLYPH = { v2provision: 'M3.5 8h9M5.5 5.8 3.3 8l2.2 2.2M10.5 5.8 12.7 8l-2.2 2.2', clPosition: 'M6 4.5H4.5v7H6M10 4.5h1.5v7H10M7 8h2' };

/** A position NFT: its pool pair. SigmaFi's "raw" warning dot is left out: wrapping matters only there. */
export function NftMark({ a, size = 28 }) {
  const glyph = KIND_GLYPH[a.kind];
  return (
    <span className={s.zcNftMark} style={{ width: size, height: size }} role="img" aria-label={`${a.pair} ${a.title}`}>
      <PairIcons x={a.x} y={a.y} size={Math.round(size * 0.66)} />
      {glyph && (
        <svg className={s.zcCornerBadge} viewBox="0 0 16 16" aria-hidden="true">
          <rect x=".75" y=".75" width="14.5" height="14.5" rx="4" fill="#14202c" stroke="#74caff" strokeWidth="1.2" />
          <path d={glyph} fill="none" stroke="#bfe5ff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

/** SigmaFi's wrap receipt mark: the position inside a vault frame, with a lock badge. */
export function WrapMark({ a, size = 28 }) {
  const inner = a.inner;
  return (
    <span className={s.zcWrapMark} style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }} role="img" aria-label={`ZC wrap: ${inner?.pair ?? 'LithosDex'} position`}>
      {inner ? <PairIcons x={inner.x} y={inner.y} size={Math.max(9, Math.round(size * 0.42))} /> : <Icon name="layers" size={Math.round(size * 0.5)} />}
      <svg className={s.zcCornerBadge} viewBox="0 0 16 16" aria-hidden="true">
        <rect x=".75" y=".75" width="14.5" height="14.5" rx="4" fill="#1c1830" stroke="#b7a6fa" strokeWidth="1.2" />
        <path d="M5 8h6v4.5H5zM6.4 8V6.6a1.6 1.6 0 0 1 3.2 0V8" fill="none" stroke="#d6cbff" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/** Where a described asset's row leads: its pool or position page, its bond, or its lookup. */
export function assetHref(a) {
  if (a.kind === 'provision') return nftLookupLink(a.id);
  if (a.kind === 'v2provision') return a.poolId ? `${V2}/pool?id=${encodeURIComponent(a.poolId)}` : `${V2}/positions`;
  if (a.kind === 'clPosition') return a.positionId ? `${V2}/pool?id=${encodeURIComponent(a.positionId)}` : `${V2}/positions`;
  if (a.kind === 'wrap') return `${SIGMAFI}/search?q=${encodeURIComponent(a.id)}`;
  return `${SIGMAFI}/bond?id=${encodeURIComponent(a.bondId)}`;
}

/** The mark for any described asset. */
export function AssetMark({ a, size = 28 }) {
  if (a.kind === 'bondUnit' || a.kind === 'shares') return <BondMark shares={a.kind === 'shares'} size={size} />;
  if (a.kind === 'wrap') return <WrapMark a={a} size={size} />;
  return <NftMark a={a} size={Math.round(size * 1.08)} />;
}

/* ---------- Cards ---------- */

function Head({ mark, title, sub, tag }) {
  return <span className={s.tipHead}>{mark}<span><strong>{title}</strong><small>{sub}</small></span>{tag}</span>;
}
function Rows({ rows }) {
  return <span className={s.tipRows}>{rows.filter(Boolean).map(([k, v]) => <span key={k} className={s.hoverRow}><span>{k}</span><span>{v}</span></span>)}</span>;
}
const Out = ({ to, children }) => <Link className={s.tipLink} to={to}>{children} <Icon name="external" size={12} /></Link>;
const block = (h) => (h ? `block ${num(h, 0, 0)}` : null);

function ProvisionCard({ a, onBack }) {
  const held = !!onBack;
  return <>
    <Head mark={<NftMark a={a} size={26} />} title={a.title} sub={`${a.ticker} · ${a.pair} · ${shortId(a.id, 6, 4)}`}
      tag={held ? <Tag tone="ask">In custody</Tag> : null} />
    <Rows rows={[['Pool', a.pair], ['Liquidity', a.liquidity], ['Claimable fees', a.fees], a.flush && ['Awaiting a flush', a.flush],
      a.share && ['Share of pool', a.share], a.refreshFrom && ['Refreshable from', block(a.refreshFrom)], ['Token id', shortId(a.id, 6, 4)]]} />
    <span className={s.tipNote}>{held
      ? 'Locked in a ZC custody vault. Whoever holds the wrap receipt can unwrap it and take this NFT back.'
      : 'Whoever holds this NFT owns the provision: it can claim its fees and redeem it.'}</span>
    <span className={s.tipLinks}>
      {held ? <button type="button" className={`${s.tipLink} ${s.tipBtn}`} onClick={onBack}><Icon name="left" size={12} /> Back to the wrap receipt</button>
        : <Out to={`${SIGMAFI}/create?type=wrap`}>Wrap this position</Out>}
      <Out to={nftLookupLink(a.id)}>Provision details</Out>
    </span>
  </>;
}

function V2ProvisionCard({ a, onBack }) {
  return <>
    <Head mark={<NftMark a={a} size={26} />} title={a.title} sub={`Owner NFT · ${a.pair} · ${shortId(a.id, 6, 4)}`}
      tag={onBack ? <Tag tone="ask">In custody</Tag> : a.closesPool ? <Tag tone="warn">Sole LP</Tag> : <Tag tone="prot">Full range</Tag>} />
    <Rows rows={[['Pool', `${a.pair} · full range`], ['Liquidity', a.liquidity], ['Claimable fees', a.fees], a.flush && ['Awaiting a flush', a.flush],
      a.share && ['Share of pool', a.share], a.refreshFrom && ['Refreshable from', block(a.refreshFrom)], ['Token id', shortId(a.id, 6, 4)]]} />
    <span className={s.tipNote}>{onBack
      ? 'Locked in a ZC custody vault. Whoever holds the wrap receipt can unwrap it and take this NFT back.'
      : 'Whoever holds this NFT owns the provision: it can resize it, claim its fees and redeem it.'}</span>
    <span className={s.tipLinks}>
      {onBack && <button type="button" className={`${s.tipLink} ${s.tipBtn}`} onClick={onBack}><Icon name="left" size={12} /> Back to the wrap receipt</button>}
      {a.poolId && <Out to={`${V2}/pool?id=${encodeURIComponent(a.poolId)}`}>Open the pool</Out>}
      {!onBack && <Out to={`${V2}/positions`}>Manage in Positions</Out>}
    </span>
  </>;
}

function ClPositionCard({ a, onBack }) {
  return <>
    <Head mark={<NftMark a={a} size={26} />} title={a.title} sub={`CL position · ${a.pair} · ${shortId(a.id, 6, 4)}`}
      tag={onBack ? <Tag tone="ask">In custody</Tag> : <Tag tone={a.tone}>{a.edge}</Tag>} />
    <Rows rows={[a.range && ['Range', a.range], a.price && ['Price now', a.price], ['Reserves', a.reserves], ['Uncollected fees', a.fees],
      a.feeRates && ['Fees', a.feeRates], a.vsHold && ['Against holding', a.vsHold], a.refreshFrom && ['Refreshable from', block(a.refreshFrom)],
      ['Token id', shortId(a.id, 6, 4)]]} />
    <span className={s.tipNote}>{onBack
      ? 'Locked in a ZC custody vault. Whoever holds the wrap receipt can unwrap it and take this NFT back.'
      : 'Whoever holds this NFT owns the position: it can resize it, change its fees and range, sweep its fees and exit.'}</span>
    <span className={s.tipLinks}>
      {onBack && <button type="button" className={`${s.tipLink} ${s.tipBtn}`} onClick={onBack}><Icon name="left" size={12} /> Back to the wrap receipt</button>}
      {a.positionId && <Out to={`${V2}/pool?id=${encodeURIComponent(a.positionId)}`}>Open the position</Out>}
      {!onBack && <Out to={`${V2}/positions`}>Manage in Positions</Out>}
    </span>
  </>;
}

const POSITION_CARD = { provision: ProvisionCard, v2provision: V2ProvisionCard, clPosition: ClPositionCard };

/* A wrap receipt's card. "Holds" opens the position inside in the same card, which keeps its height so the
 * pointer stays on it and the hover card does not close. */
function WrapCard({ a }) {
  const [inner, setInner] = useState(null);
  const box = useRef(null);
  const p = a.inner;
  const Inner = p && POSITION_CARD[p.kind];
  const show = () => setInner(box.current?.offsetHeight || 0);
  if (inner != null && Inner) {
    return <span ref={box} className={s.tipStack} style={{ minHeight: inner }}><Inner a={p} onBack={() => setInner(null)} /></span>;
  }
  const holds = p ? `${p.title} · ${p.pair}` : 'LithosDex position';
  return <span ref={box} className={s.tipStack}>
    <Head mark={<WrapMark a={a} size={26} />} title={a.title} sub={`${a.ticker} · ZC custody wrap receipt`}
      tag={<Tag tone={a.minting ? 'warn' : 'ask'}>{a.minting ? 'Minting' : 'Wrapped'}</Tag>} />
    <Rows rows={[
      ['Holds', Inner ? <button type="button" className={`${s.tipLink} ${s.tipBtn}`} onClick={show} title="Show the NFT inside">{holds} <Icon name="right" size={11} /></button> : holds],
      p?.liquidity && ['Liquidity', p.liquidity],
      p?.reserves && ['Reserves', p.reserves],
      p?.fees && ['Pool fees', `${p.fees} · keep accruing`],
      ['Receipt', '3 units minted; unwrap burns all 3'],
      a.refreshFrom ? ['Refreshable from', block(a.refreshFrom)] : ['Refresh reserve', '0.03 ERG · about six years'],
    ]} />
    <span className={s.tipNote}>The NFT stays in a custody vault. Whoever holds the receipt can unwrap it, so orders, bonds and lots pledge the receipt, never the raw NFT.</span>
    <span className={s.tipLinks}>
      {Inner && <button type="button" className={`${s.tipLink} ${s.tipBtn}`} onClick={show}>Underlying {p.title} <Icon name="right" size={12} /></button>}
      <Out to={`${SIGMAFI}/create?type=wrap`}>Manage wraps</Out>
    </span>
  </span>;
}

const SETTLED = { repaid: ['Repaid', 'good'], liquidated: ['Liquidated', 'bad'] };
const VAULT = { selective: 'Selective · thin items auctioned', dutch: 'Dutch · always auctioned', plain: 'Plain · no auction' };

function BondCard({ a, tokenName }) {
  const b = a.bond, h = a.height || 0;
  const shares = a.kind === 'shares';
  const live = b && b.state === 'live';
  const [state, tone] = !b ? ['Unread', 'plain'] : SETTLED[b.state] ?? (h && b.maturity <= h ? ['Matured', 'ask'] : ['Live', 'good']);
  const c = b?.collateral ?? { erg: 0, usd: 0, tokens: [] };
  const coll = b && [c.erg > 0.0011 && `${num(c.erg, 3, 0)} ERG`, c.usd > 0 && `${num(c.usd, 2, 0)} SigUSD`,
    ...(c.tokens ?? []).map((t) => tokenName(t.id) ?? t.ticker)].filter(Boolean).join(' + ');
  return <>
    <Head mark={<BondMark shares={shares} size={26} />} title={a.title}
      sub={shares ? `ZC bond shares · ${num(a.frac * 100, 2, 0)} of 100` : 'ZC bond unit · the lender’s claim'} tag={<Tag tone={tone}>{state}</Tag>} />
    {live ? <Rows rows={[
      ['Principal', amtU(b.principal * a.frac, b.market)],
      ['Repays', amtU(b.repayment * a.frac, b.market)],
      ['Matures', h > 0 ? `${dateAt(b.maturity, h)} · #${num(b.maturity, 0, 0)}` : `#${num(b.maturity, 0, 0)}`],
      h > 0 && b.maturity > h && ['Left', durBoth(b.maturity - h)],
      ['Rule', b.rule === 'oracle' ? `Oracle · liquidates under ${b.ratio}%` : 'Maturity only'],
      b.rule === 'oracle' && b.cov != null && ['Cover now', `${Math.round(b.cov)}%`],
      ['Collateral', coll || '—'],
      shares && a.vault && ['Shares vault', VAULT[a.vault] ?? a.vault],
    ]} /> : <Rows rows={[
      ['Bond', shortId(a.bondId, 6, 4)],
      b?.settlement && ['Proceeds', Object.entries(b.settlement).map(([k, v]) => `${num(v, k === 'ERG' ? 3 : 2, 0)} ${k}`).join(' + ') || '—'],
      shares && a.vault && ['Shares vault', VAULT[a.vault] ?? a.vault],
    ]} />}
    <span className={s.tipNote}>{!b ? 'The client proved this token’s origin but could not read its bond.'
      : live ? 'Repays its holder at maturity if the borrower pays. Collateral backs it; repayment is not guaranteed.'
        : 'Settled. Whoever holds it can claim its share of the settlement vault.'}</span>
    <span className={s.tipLinks}><Out to={`${SIGMAFI}/bond?id=${encodeURIComponent(a.bondId)}`}>View bond and collateral</Out></span>
  </>;
}

/** The hover card for a described asset. */
export function AssetCard({ a, tooltipId, tokenName = () => null }) {
  const Card = POSITION_CARD[a.kind];
  return <span className={s.hoverCard} role="tooltip" id={tooltipId}>
    {a.kind === 'wrap' ? <WrapCard a={a} /> : a.kind === 'bondUnit' || a.kind === 'shares' ? <BondCard a={a} tokenName={tokenName} /> : <Card a={a} />}
  </span>;
}
