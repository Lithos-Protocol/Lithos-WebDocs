import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import TokenIcon, { PairIcons } from '../../Wallet/TokenIcon';
import { PROVISION_ASSET_NAME } from '../../Wallet/assetNames';
import { LIT_ID, SIGUSD_ID as ADAPTER_SIGUSD_ID } from './adapter';
import { coverage, DAY, SHARES } from './math';
import { amtU, num, pct, short, days, durBoth, durLong, when, whenBoth, dateAt, nowH, unit } from './format';
import s from './zc.module.css';

const PATHS = {
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', close: 'M6 6l12 12M18 6L6 18', check: 'M5 12.5l4.5 4.5L19 7',
  chevron: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', arrow: 'M5 12h14M13 6l6 6-6 6', back: 'M19 12H5M11 18l-6-6 6-6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4', info: 'M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  shield: 'M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6l7-3z', alert: 'M12 9v4M12 17h.01M10.3 3.9L2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', wallet: 'M3 7h15a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7zm0 0l12-3v3M16 13.5h.01',
  chart: 'M4 19V5M4 19h16M8 15l3-4 3 2 5-6', book: 'M4 6h16M4 12h16M4 18h10', gavel: 'M14 4l6 6M11 7l6 6M8 10l-5 5 3 3 5-5M12.5 8.5l3 3M4 21h9',
  layers: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5', lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3', box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zm0 9l8-4.5M12 12v9M12 12L4 7.5',
  swap: 'M7 7h13l-4-4M17 17H4l4 4', external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  dots: 'M5 12h.01M12 12h.01M19 12h.01', bolt: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z', curve: 'M3 19c4 0 5-12 9-12s5 8 9 8', reset: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4',
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3', wrap: 'M4 8l8-4 8 4-8 4-8-4zM4 8v8l8 4 8-4V8M9 6.5l8 4',
  zoomIn: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8 11h6M11 8v6', zoomOut: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8 11h6',
  flipH: 'M12 3v18M8 7L3 12l5 5M16 7l5 5-5 5', flipV: 'M3 12h18M7 8l5-5 5 5M7 16l5 5 5-5', filter: 'M4 6h16M7 12h10M10 18h4',
  sidebar: 'M4 5h16v14H4zM15 5v14', copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
};
export function Icon({ name = 'arrow', size = 16, stroke = 1.8, className }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}

export function Button({ variant = 'ghost', size, icon, children, className = '', ...rest }) {
  return <button type="button" className={`${s.btn} ${s['btn_' + variant]} ${size === 'sm' ? s.btnSm : size === 'lg' ? s.btnLg : ''} ${className}`} {...rest}>{icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}{children}</button>;
}

export function Seg({ options, value, onChange, size, label, className = '' }) {
  return <div className={`${s.seg} ${size === 'sm' ? s.segSm : ''} ${className}`} role="group" aria-label={label}>
    {options.map(o => { const [v, text, title] = Array.isArray(o) ? o : [o, o]; return <button type="button" key={String(v)} title={title} aria-pressed={value === v} className={value === v ? s.segOn : ''} onClick={() => onChange(v)}>{text}</button>; })}
  </div>;
}

/* Underlined tabs, as in the site's section navigation. */
export function Tabs({ options, value, onChange, label, className = '' }) {
  return <div className={`${s.utabs} ${className}`} role="group" aria-label={label}>
    {options.map(([v, text]) => <button type="button" key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>)}
  </div>;
}

export function Check({ checked, onChange, children, title }) {
  return <label className={s.check} title={title}><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} /><span className={s.checkBox}><Icon name="check" size={11} stroke={3} /></span>{children}</label>;
}

export function Tag({ tone = 'plain', children, title }) {
  return <span className={`${s.tag} ${s['tag_' + tone]}`} title={title}>{children}</span>;
}

/* Hover, focus or tap shows the tip. It is portaled to the page body so tables and
 * scrolling panels never clip it. Escape, scrolling or a tap elsewhere closes it. */
export function Tip({ text, content, children, label, wide, className = '' }) {
  const id = useId(), ref = useRef(null), timer = useRef(null);
  const [pos, setPos] = useState(null);
  const body = content ?? text;
  const close = () => { clearTimeout(timer.current); setPos(null); };
  const open = () => {
    clearTimeout(timer.current);
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(wide ? 340 : 280, window.innerWidth - 24);
    setPos({ left: Math.max(12, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - 12)), width, ...(r.top > window.innerHeight * 0.55 ? { bottom: window.innerHeight - r.top + 8 } : { top: r.bottom + 8 }) });
  };
  const later = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setPos(null), 140); };
  useEffect(() => {
    if (!pos) return;
    const key = e => { if (e.key === 'Escape') close(); };
    const outside = e => { if (!ref.current?.contains(e.target) && !e.target.closest?.('[data-zc-tip]')) close(); };
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close);
    document.addEventListener('keydown', key); document.addEventListener('pointerdown', outside);
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', outside); };
  }, [!!pos]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <>
    <span ref={ref} className={`${children ? s.tipTrigger : s.tipDot} ${className}`} tabIndex={0} role={children ? undefined : 'button'} aria-label={children ? undefined : (label || (typeof body === 'string' ? body : 'More information'))} aria-describedby={pos ? id : undefined}
      onMouseEnter={open} onMouseLeave={later} onFocus={open} onBlur={later} onClick={e => { if (!children) { e.stopPropagation(); e.preventDefault(); } open(); }}>
      {children || <i>i</i>}
    </span>
    {pos && typeof document !== 'undefined' && createPortal(<div id={id} role="tooltip" data-zc-tip className={`${s.tooltip} ${typeof body === 'string' ? '' : s.tooltipCard}`} style={pos} onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={later}
      // React events bubble through portals: keep clicks in the card from reaching a row or link behind it.
      onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>{body}</div>, document.body)}
  </>;
}

/* A label with an info tip after it. */
export const Label = ({ children, tip }) => <span className={s.labelTip}>{children}{tip && <Tip text={tip} />}</span>;

export function Field({ label, hint, error, children, aside, className = '', tip }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className={`${s.field} ${className}`}><span className={s.fieldLabel}><span id={id}>{tip ? <Label tip={tip}>{label}</Label> : label}</span>{aside}</span>{children}{error ? <span className={s.fieldError}>{error}</span> : hint ? <span className={s.fieldHint}>{hint}</span> : null}</div>;
}

/* A number input that keeps the user's text while typing and reports a parsed value. */
export function NumIn({ value, onChange, suffix, prefix, min, max, step = 'any', size, placeholder, invalid, ...rest }) {
  const [text, setText] = useState(value == null || Number.isNaN(value) ? '' : String(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(value == null || Number.isNaN(value) ? '' : String(+Number(value).toFixed(9))); }, [value]);
  return <span className={`${s.numIn} ${size === 'lg' ? s.numInLg : ''} ${invalid ? s.invalid : ''}`}>
    {prefix && <span className={s.affix}>{prefix}</span>}
    <input inputMode="decimal" value={text} placeholder={placeholder} {...rest}
      onFocus={() => { focused.current = true; }}
      onBlur={() => { focused.current = false; if (text !== '' && Number.isFinite(+text)) { let v = +text; if (min != null && v < min) v = min; if (max != null && v > max) v = max; setText(String(v)); onChange(v); } }}
      onChange={e => { const t = e.target.value.replace(/[^0-9.]/g, ''); setText(t); if (t === '') onChange(null); else if (Number.isFinite(+t)) onChange(+t); }} />
    {suffix && <span className={s.affix}>{suffix}</span>}
  </span>;
}

/* A duration box that follows the Days / Blocks toggle. `of` says what the value and onChange are
 * kept in ('days' or 'blocks'); the box shows and takes whichever unit is chosen, so state never
 * drifts when the toggle flips. */
export function DurIn({ value, onChange, of = 'days', ...rest }) {
  const inBlocks = unit() === 'blocks';
  const blocks = value == null ? null : of === 'days' ? value * DAY : value;
  const shown = blocks == null ? null : inBlocks ? Math.round(blocks) : +(blocks / DAY).toFixed(2);
  const back = v => { if (v == null) return onChange(null); const b = inBlocks ? v : v * DAY; onChange(of === 'days' ? b / DAY : Math.round(b)); };
  return <NumIn value={shown} onChange={back} suffix={inBlocks ? 'blocks' : 'days'} {...rest} />;
}

export function Modal({ title, eyebrow, onClose, children, footer, wide }) {
  const ref = useRef(null), id = useId();
  useEffect(() => {
    const prev = document.activeElement;
    const key = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key);
    ref.current?.querySelector('input, button:not([data-close])')?.focus();
    const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', key); document.body.style.overflow = overflow; prev?.focus?.(); };
  }, []);
  return <div className={s.scrim} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className={`${s.modal} ${wide ? s.modalWide : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} ref={ref}>
      <header className={s.modalHead}><div><span className={s.eyebrow}>{eyebrow || 'SigmaFi · ZC Standard'}</span><h2 id={id}>{title}</h2></div><button data-close className={s.iconBtn} onClick={onClose} aria-label="Close"><Icon name="close" /></button></header>
      <div className={s.modalBody}>{children}</div>
      {footer && <footer className={s.modalFoot}>{footer}</footer>}
    </div>
  </div>;
}

export const SIGUSD_ID = '03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04';
export function Coin({ market, size = 18 }) {
  return <span className={s.coin} style={{ width: size, height: size }}><TokenIcon tokenId={market === 'ERG' ? 'ERG' : SIGUSD_ID} label={market} size={size} /></span>;
}

/* A lend offer's mark: the SigmaFi mark on green to teal. Same glyph as the new loan (light) and
 * bond (dark) marks; the colour says which it is. The currency is named beside it, not on it. */
export function OfferMark({ size = 28, market = 'SigUSD' }) {
  const src = useBaseUrl('/img/sigmafi/offer.svg');
  return <span className={s.offerMark} role="img" aria-label={`${market} lend offer`} style={{ width: size, height: size }}>
    <img src={src} alt="" width={size} height={size} />
  </span>;
}

/* A page's token mark held like a trading card. It leans toward the pointer wherever it is on the
 * page (up to about 14°). `holo` adds a pastel holographic foil and rim when `verified`; `shine`
 * is the plain version: a white light that slides across it and a silver rim. The pointer is read
 * once per frame and handed to the stylesheet as --tx / --ty (each -1 to 1); reduced motion leaves
 * it flat. */
export function HoloMark({ size, verified = true, variant = 'holo', children }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    let frame = 0, at = null;
    const reach = 420;
    const apply = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const tx = at ? Math.max(-1, Math.min(1, (at.x - (r.left + r.width / 2)) / reach)) : 0;
      const ty = at ? Math.max(-1, Math.min(1, (at.y - (r.top + r.height / 2)) / reach)) : 0;
      el.style.setProperty('--tx', tx.toFixed(3)); el.style.setProperty('--ty', ty.toFixed(3));
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(apply); };
    const move = e => { at = { x: e.clientX, y: e.clientY }; queue(); };
    const leave = () => { at = null; queue(); };
    window.addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => { window.removeEventListener('pointermove', move); document.documentElement.removeEventListener('pointerleave', leave); cancelAnimationFrame(frame); };
  }, []);
  return <span ref={ref} className={`${s.holo} ${variant === 'shine' ? s.holoShine : verified ? s.holoOn : ''}`} style={{ width: size, height: size }}>
    {children}
    <i className={s.holoFoil} aria-hidden="true" />
    <i className={s.holoGlare} aria-hidden="true" />
  </span>;
}

/* The top of a bond, share, order or offer page: the token held like a card with its name, id and
 * status, the key terms as coloured tiles ([label, value, note, tone]), and below them (children)
 * its lifecycle or window. */
export function Hero({ mark, title, sub, id, tags, stats, children }) {
  return <section className={s.hero} aria-label={title}>
    <div className={s.heroTop}>
      <div className={s.heroId}>{mark}<div><h1>{title}{sub && <span> · {sub}</span>}</h1><CopyId id={id} />{tags && <div className={s.heroTags}>{tags}</div>}</div></div>
      <div className={s.heroStats}>{stats.filter(Boolean).map(([label, value, note, tone]) => <div key={label} className={s[`heroStat_${tone || 'plain'}`]}><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>)}</div>
    </div>
    {children && <div className={s.heroFoot}>{children}</div>}
  </section>;
}

/* Durations and heights that honour the days / blocks toggle, with both in the hover title. */
export const Dur = ({ b, long }) => <span className={s.dur} title={durBoth(b)}>{long ? durLong(b) : days(b)}</span>;
export const When = ({ h }) => <span className={s.dur} title={whenBoth(h, nowH())}>{when(h)}</span>;

/* ---------- Marks ---------- */
const ROOT = '/extensions/sigmafi';
const POOL_IDS = { ERG: 'ERG', LIT: LIT_ID, SigUSD: ADAPTER_SIGUSD_ID };
export const poolPair = pool => (pool || 'ERG / LIT').split('/').map(x => x.trim()).map(t => ({ tokenId: POOL_IDS[t] || t, ticker: t }));
const bondTicker = (bond, kind) => `ZCS-Bond-${kind === 'shares' ? 'Shares' : 'Unit'}-${(bond.id || '').slice(0, 6)}`;

/* Display titles, as the wallet shows them: an LD-NFT is a "LithosDex Provision" and its ZC custody
 * receipt a "Wrapped LithosDex Provision". The raw ticker stays in the second line. Names never
 * prove an asset is genuine; the mark and the verification checks do that. */
export function tokenTitle(t) {
  if (!t) return '—';
  if (t.kind === 'provision') return PROVISION_ASSET_NAME;
  if (t.kind === 'receipt') return t.wraps ? `Wrapped ${tokenTitle(t.wraps)}` : 'Wrapped position';
  return t.ticker || t.name || '—';
}
/* The pool a provision or its wrap receipt holds, for the line under the title. */
export const tokenPool = t => t?.pool || t?.wraps?.pool || null;

/* SigmaFi marks: a new loan is the light mark; a bond is the dark mark; shares add the box badge. */
function BondImg({ kind, size, title }) {
  const src = useBaseUrl(`/img/sigmafi/bond-${kind === 'order' ? 'light' : 'dark'}.svg`);
  return <span className={s.bondMark} style={{ width: size, height: size }} role="img" aria-label={title || (kind === 'order' ? 'New SigmaFi loan' : kind === 'shares' ? 'SigmaFi bond shares' : 'SigmaFi bond')}>
    <img src={src} alt="" width={size} height={size} />
    {kind === 'shares' && <svg className={s.shareBadge} viewBox="0 0 16 16" aria-hidden="true"><rect x=".75" y=".75" width="14.5" height="14.5" rx="3" fill="#1c1830" stroke="#b7a6fa" strokeWidth="1.2" /><path d="M4 4h3v3H4zm5 0h3v3H9zM4 9h3v3H4zm5 0h3v3H9z" fill="#c5b6fa" /></svg>}
  </span>;
}

/* A bond or order mark. Pass `bond` (and `order` for an open order) for a hover card with its terms. */
export function BondMark({ kind = 'unit', size = 28, title, bond, order, units, count, oracle }) {
  const img = <BondImg kind={kind} size={size} title={title} />;
  if (!bond) return img;
  return <Tip wide content={<BondCard kind={kind} bond={bond} order={order} units={units} count={count} oracle={oracle} />}>{img}</Tip>;
}

function CardHead({ mark, title, sub, tag }) {
  return <div className={s.cardTipHead}>{mark}<span><strong>{title}</strong><small>{sub}</small></span>{tag}</div>;
}
function Rows({ rows }) {
  return <dl className={s.cardTipRows}>{rows.filter(Boolean).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

export function BondCard({ kind, bond, order, units, count = SHARES, oracle = 2.15 }) {
  const h = nowH(), isOrder = kind === 'order';
  const frac = kind === 'shares' && units ? units / count : 1;
  const cov = bond.rule === 'oracle' ? (bond.cov ?? (oracle > 0 && bond.collateral ? coverage(bond.collateral, bond.repayment, bond.market, oracle) : null)) : null;
  const c = bond.collateral || { erg: 0, usd: 0, tokens: [] };
  const coll = [c.erg > 0.0011 && `${num(c.erg, 3, 0)} ERG`, c.usd > 0 && `${num(c.usd, 2, 0)} SigUSD`, ...(c.tokens || []).map(tokenTitle)].filter(Boolean).join(' + ') || '—';
  const matures = isOrder ? (order?.mode === 'window' && order?.window ? `${days(order.window.min)}–${days(order.window.max)} after the fill` : order?.mode === 'term' ? `${days(order.duration)} after the fill` : `${dateAt(order?.maturity)} · #${num(order?.maturity, 0, 0)}`) : `${dateAt(bond.maturity)} · #${num(bond.maturity, 0, 0)}`;
  return <>
    <CardHead mark={<BondImg kind={kind} size={26} />} title={isOrder ? 'New loan · borrow order' : bondTicker(bond, kind)} sub={isOrder ? `Order box ${short(bond.id)}` : kind === 'shares' ? `ZC bond shares · ${num(frac * 100, 2, 0)} of 100` : 'ZC bond unit · the lender’s claim'}
      tag={<Tag tone={isOrder ? 'ask' : 'bid'}>{isOrder ? 'Open' : bond.maturity > h ? 'Live' : 'Matured'}</Tag>} />
    <Rows rows={[
      [isOrder ? 'Borrower receives' : 'Principal', amtU(isOrder ? order.principal : bond.principal, bond.market)],
      ['Repays', amtU(bond.repayment * frac, bond.market)],
      ['Matures', matures],
      !isOrder && bond.maturity > h && ['Left', durBoth(bond.maturity - h)],
      ['Rule', bond.rule === 'oracle' ? `Oracle · liquidates under ${bond.ratio}%` : 'Maturity only'],
      cov != null && ['Cover now', `${Math.round(cov)}%`],
      ['Collateral', coll],
      bond.vault && ['Shares vault', bond.vault === 'selective' ? 'Selective · thin items auctioned' : 'Dutch · always auctioned'],
    ]} />
    <p className={s.cardTipNote}>{isOrder ? 'Funding it mints a bond whose unit goes to the lender.' : 'Repays its holder at maturity if the borrower pays. Collateral backs it; repayment is not guaranteed.'}</p>
    <Link className={s.cardTipLink} to={`${ROOT}/bond?id=${bond.id}`}>{isOrder ? 'View order terms' : 'View bond and collateral'} <Icon name="external" size={12} /></Link>
  </>;
}

/* A LithosDex position NFT: its pool pair. Raw NFTs carry a small warning dot; one held in a
 * custody vault (`raw={false}`) does not. */
export function NftMark({ t, size = 24, raw = true }) {
  const [x, y] = poolPair(t.pool || t.wraps?.pool);
  return <span className={s.nftMark} style={{ width: size, height: size }} role="img" aria-label={`${t.pool || 'LithosDex'} LD-NFT`}><PairIcons x={x} y={y} size={Math.round(size * 0.66)} />{raw && <i className={s.nftRaw} />}</span>;
}

/* A ZC custody wrap receipt: the position inside a vault frame with a lock badge. */
export function WrapMark({ t, size = 24 }) {
  const [x, y] = poolPair(t.wraps?.pool);
  return <span className={s.wrapMark} style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }} role="img" aria-label={`ZC wrap: ${t.wraps?.pool || 'LithosDex'} position`}>
    <PairIcons x={x} y={y} size={Math.max(9, Math.round(size * 0.42))} />
    <svg className={s.wrapBadge} viewBox="0 0 16 16" aria-hidden="true"><rect x=".75" y=".75" width="14.5" height="14.5" rx="4" fill="#1c1830" stroke="#b7a6fa" strokeWidth="1.2" /><path d="M5 8h6v4.5H5zM6.4 8V6.6a1.6 1.6 0 0 1 3.2 0V8" fill="none" stroke="#d6cbff" strokeWidth="1.3" strokeLinecap="round" /></svg>
  </span>;
}

/* A provision NFT's card. `onBack` means it is shown from its wrap receipt's card: the NFT is in
 * custody, so it carries no "wrap this" prompt and offers a way back to the receipt. */
function NftCard({ t, onBack }) {
  const held = !!onBack;
  return <>
    <CardHead mark={<NftMark t={t} size={26} raw={!held} />} title={tokenTitle(t)} sub={`${t.ticker} · ${t.pool} · ${short(t.id)}`} tag={<Tag tone={held ? 'ask' : 'warn'}>{held ? 'In custody' : 'Raw'}</Tag>} />
    <Rows rows={[['Pool', t.pool], ['Liquidity', t.liquidity], ['Claimable fees', t.fees], ['Token id', short(t.id)], ['Valued by the oracle rule', 'No']]} />
    <p className={s.cardTipNote}>{held ? 'Locked in a ZC custody vault. Whoever holds the wrap receipt can unwrap it and take this NFT back.' : 'Whoever spends a box holding this NFT controls the position. Wrap it before pledging, selling or auctioning it.'}</p>
    {held ? <button type="button" className={`${s.cardTipLink} ${s.cardTipBtn}`} onClick={onBack}><Icon name="back" size={12} /> Back to the wrap receipt</button>
      : <Link className={s.cardTipLink} to={`${ROOT}/create?type=wrap`}>Wrap this position <Icon name="external" size={12} /></Link>}
  </>;
}

/* A wrap receipt's card. "Holds" links to the NFT inside, shown in the same card. The card keeps
 * its height while the NFT shows, so the pointer stays on it and the hover card does not close. */
function WrapCard({ t, state }) {
  const [inner, setInner] = useState(null);
  const box = useRef(null);
  const p = t.wraps || {};
  const show = () => setInner(box.current?.offsetHeight || 0);
  return <div ref={box} className={s.cardTipStack} style={inner != null ? { minHeight: inner } : undefined}>
    {inner != null && p.kind ? <NftCard t={p} onBack={() => setInner(null)} /> : <WrapCardBody t={t} state={state} onInner={show} />}
  </div>;
}
function WrapCardBody({ t, state, onInner }) {
  const p = t.wraps || {};
  const holds = [p.kind ? tokenTitle(p) : 'LithosDex position', p.pool].filter(Boolean).join(' · ');
  return <>
    <CardHead mark={<WrapMark t={t} size={26} />} title={tokenTitle(t)} sub={`${t.ticker} · ZC custody wrap receipt`} tag={<Tag tone={state === 'requested' ? 'warn' : 'ask'}>{state === 'requested' ? 'Minting' : 'Wrapped'}</Tag>} />
    <Rows rows={[['Holds', p.kind ? <button type="button" className={`${s.cardTipLink} ${s.cardTipBtn}`} onClick={onInner} title="Show the NFT inside">{holds} <Icon name="chevron" size={11} /></button> : holds], p.liquidity && ['Liquidity', p.liquidity], p.fees && ['Pool fees', `${p.fees} · keep accruing`], ['Receipt', '3 units minted; unwrap burns all 3'], ['Refresh reserve', '0.03 ERG · about six years'], ['Valued by the oracle rule', 'No']]} />
    <p className={s.cardTipNote}>The NFT stays in a custody vault. Whoever holds the receipt can unwrap it, so orders, bonds and lots pledge the receipt, never the raw NFT.</p>
    <div className={s.cardTipLinks}>
      {p.kind && <button type="button" className={`${s.cardTipLink} ${s.cardTipBtn}`} onClick={onInner}>Underlying {tokenTitle(p)} <Icon name="chevron" size={12} /></button>}
      <Link className={s.cardTipLink} to={`${ROOT}/create?type=wrap`}>Manage wraps <Icon name="external" size={12} /></Link>
    </div>
  </>;
}

function TokenCard({ t }) {
  return <>
    <CardHead mark={<TokenIcon tokenId={t.ticker === 'ERG' ? 'ERG' : t.id} label={t.ticker} size={26} />} title={t.name || t.ticker} sub={t.id ? short(t.id) : 'Native coin'} tag={t.unverified ? <Tag tone="warn">Unverified</Tag> : null} />
    <Rows rows={[['Ticker', t.ticker], t.decimals != null && ['Decimals', t.decimals], ['Counted for cover', t.ticker === 'ERG' || t.ticker === 'SigUSD' ? 'Yes, by the oracle rule' : 'No · locked and recovered only'], t.usd != null && ['Display price', `$${num(t.usd, 4, 0)}`]]} />
  </>;
}

/* Any token. Bonds and shares get the SigmaFi marks, LD-NFTs their pool pair, wrap receipts the
 * vault mark, everything else its icon. Each has a hover card unless `plain`. */
export function Token({ t, size = 24, plain, state }) {
  if (!t) return null;
  let mark, card;
  if (t.kind === 'bond' || t.kind === 'shares') return <BondMark kind={t.kind === 'shares' ? 'shares' : 'unit'} size={size} bond={plain ? null : t.bond} />;
  if (t.kind === 'provision') { mark = <NftMark t={t} size={size} />; card = <NftCard t={t} />; }
  else if (t.kind === 'receipt') { mark = <WrapMark t={t} size={size} />; card = <WrapCard t={t} state={state} />; }
  // ERG has no token id, and SigUSD written by ticker alone (vault items, collateral rows) gets its known id.
  else { mark = <TokenIcon tokenId={t.ticker === 'ERG' ? 'ERG' : t.id || (t.ticker === 'SigUSD' ? SIGUSD_ID : undefined)} label={t.ticker} size={size} />; card = <TokenCard t={t.id || t.ticker !== 'SigUSD' ? t : { ...t, id: SIGUSD_ID, name: t.name || 'SigmaUSD', decimals: t.decimals ?? 2 }} />; }
  return plain ? mark : <Tip wide content={card}>{mark}</Tip>;
}

/* Coverage against the liquidation ratio, on a 100–300% track. */
export function Cover({ value, ratio, guard, compact }) {
  if (value == null) return <span className={s.dim}>Maturity rule</span>;
  const pos = v => `${Math.min(100, Math.max(0, (v - 100) / 200 * 100))}%`;
  const tone = value < (ratio || 0) ? s.bad : value < (ratio || 0) * 1.12 ? s.warn : s.good;
  return <span className={`${s.cover} ${compact ? s.coverCompact : ''}`} title={`Cover ${Math.round(value)}% · liquidates under ${ratio}%${guard ? ` · trades pause under ${guard}%` : ''}`}>
    <b className={tone}>{Math.round(value)}%</b>
    <span className={s.coverTrack}><i className={tone} style={{ width: pos(value) }} />{ratio && <em style={{ left: pos(ratio) }} />}{guard && guard !== ratio && <em className={s.coverGuard} style={{ left: pos(guard) }} />}</span>
  </span>;
}

export function Empty({ icon = 'layers', title, children }) {
  return <div className={s.empty}><Icon name={icon} size={22} /><strong>{title}</strong>{children}</div>;
}

export function Stat({ label, value, sub, tone, big, tip }) {
  return <div className={`${s.stat} ${big ? s.statBig : ''}`}><span>{tip ? <Label tip={tip}>{label}</Label> : label}</span><strong className={tone ? s[tone] : ''}>{value}</strong>{sub && <small>{sub}</small>}</div>;
}

export function KV({ rows }) {
  return <dl className={s.kv}>{rows.filter(Boolean).map(([k, v, tone, tip]) => <div key={k}><dt>{tip ? <Label tip={tip}>{k}</Label> : k}</dt><dd className={tone ? s[tone] : ''}>{v}</dd></div>)}</dl>;
}

export { pct };

/* A long id with a copy button. The button says "Copied" for a moment after a click. */
export function CopyId({ id, className = '' }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return undefined; const t = setTimeout(() => setDone(false), 1400); return () => clearTimeout(t); }, [done]);
  const copy = () => { try { navigator.clipboard?.writeText(id).then(() => setDone(true), () => {}); } catch { /* clipboard is optional */ } };
  return <p className={`${s.idLine} ${className}`}><span>{id}</span><button type="button" className={s.copyBtn} onClick={copy} aria-label={done ? 'Copied' : 'Copy id'} title={done ? 'Copied' : 'Copy id'}><Icon name={done ? 'check' : 'copy'} size={13} />{done && <span role="status">Copied</span>}</button></p>;
}
