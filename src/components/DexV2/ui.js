import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import useBaseUrl from '@docusaurus/useBaseUrl';
import { tokenIconPath, tokenIconPlated } from '../Wallet/tokenIcons';
import s from './dexv2.module.css';

const PATHS = {
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  left: 'M15 6l-6 6 6 6',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  shield: 'M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6l7-3z',
  shieldCheck: 'M12 2 3.5 5.5v5.1c0 5 3.3 9.1 8.5 11.4 5.2-2.3 8.5-6.4 8.5-11.4V5.5L12 2Z',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z',
  chart: 'M3 4v16h18M6.5 14l4.5-5 4 3 6-7',
  swapH: 'M3 7h17l-4-4M21 17H4l4 4',
  swapV: 'M7.5 3v18l-4-4M16.5 21V3l4 4',
  positions: 'M3 20V10h4v10zm7 0V4h4v16zm7 0v-7h4v7z',
  stream: 'M3 5h18M3 12h10m4 0h4M3 19h4m4 0h4m4 0h2',
  tokens: 'M10 17a7 7 0 1 1 7-7 7 7 0 0 1-7 7zM9 20a7.5 7.5 0 0 0 11-10M8 10h4m-2-2v4',
  info: 'M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  alert: 'M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
  clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  dots: 'M5 12h.01M12 12h.01M19 12h.01',
  wallet: 'M18 8V4L5 6a2.5 2.5 0 0 0-2 2.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2H4m17 4h-4a2 2 0 0 0 0 4h4',
  cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zm0 9l8-4.5M12 12v9M12 12L4 7.5',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  route: 'M6 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM8 7h5a3 3 0 0 1 0 6h-2a3 3 0 0 0 0 6h5',
  repeat: 'M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3',
  plus: 'M12 5v14M5 12h14',
  layers: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  gavel: 'm4 10 8-8m-2 14 8-8M5 9l6 6m0-12 6 6m-3 3 7 7M3 21h10',
  copy: 'M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5',
  lock: 'M7 11V7a5 5 0 0 1 10 0v4M5 11h14v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-9z',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  gear:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
};

export function Icon({ name, size = 16, stroke = 1.8, className }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name] || PATHS.info} />
      {name === 'shieldCheck' && (
        <>
          <path d={PATHS.shieldCheck} fill="currentColor" fillOpacity=".13" stroke="none" />
          <path className={s.shieldTick} pathLength="1" d="m8 11.7 2.7 2.7 5.5-5.6" strokeWidth="2.2" />
        </>
      )}
    </svg>
  );
}

function initials(label, tokenId) {
  const letters = String(label ?? '').replace(/[^A-Za-z0-9]/g, '');
  if (letters) return letters.slice(0, 2).toUpperCase();
  return String(tokenId ?? '?').slice(0, 2).toUpperCase();
}

/** Resolves a bundled token icon by exact token ID, or renders a quiet initials disc. */
export function TokenIcon({ id, ticker, size = 22 }) {
  const path = tokenIconPath(id);
  const src = useBaseUrl(path ?? '/');
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [id]);

  if (path && !failed) {
    const plated = tokenIconPlated(id);
    return (
      <img
        className={`${s.tokenIcon} ${plated ? s.tokenIconPlated : ''}`}
        style={plated ? { padding: Math.max(1, Math.round(size * 0.1)) } : undefined}
        src={src}
        width={size}
        height={size}
        alt=""
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span
      className={s.tokenFallback}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.4)) }}
      aria-hidden="true"
    >
      {initials(ticker, id)}
    </span>
  );
}

export function PairIcons({ a, b, tickerA, tickerB, size = 26 }) {
  return (
    <span className={s.pairIcons} style={{ '--pair': `${size}px` }}>
      <TokenIcon id={a} ticker={tickerA} size={size} />
      <TokenIcon id={b} ticker={tickerB} size={size} />
    </span>
  );
}

/* SigmaFi's segmented control: a recessed strip, the chosen option raised and lavender. */
export function Seg({ options, value, onChange, label, className = '' }) {
  return (
    <div className={`${s.seg} ${className}`} role="group" aria-label={label}>
      {options.map(([v, text, title, disabled]) => (
        <button
          type="button"
          key={String(v)}
          title={title}
          disabled={!!disabled}
          aria-pressed={value === v}
          className={value === v ? s.segOn : ''}
          onClick={() => !disabled && onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Tag({ tone = 'plain', children, title }) {
  return (
    <span className={`${s.tag} ${s[`tag_${tone}`] || ''}`} title={title}>
      {children}
    </span>
  );
}

export function Callout({ tone = 'plain', icon = 'info', children }) {
  return (
    <div className={`${s.callout} ${s[`callout_${tone}`] || ''}`} role={tone === 'bad' || tone === 'warn' ? 'alert' : undefined}>
      <Icon name={icon} size={15} />
      <div>{children}</div>
    </div>
  );
}

/* Closes on a click outside `ref` or on Escape. */
export function useDismiss(ref, open, close) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const click = (e) => {
      if (!ref.current?.contains(e.target)) closeRef.current();
    };
    const key = (e) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('mousedown', click);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', click);
      document.removeEventListener('keydown', key);
    };
  }, [open, ref]);
}

/*
 * A centred modal with SigmaFi's lit top edge. Escape and the backdrop close it; focus moves into it on open.
 * It renders at the end of the body, inside its own .app scope, so no panel's stacking context or
 * transformed ancestor can cover or shift it.
 */
export function Modal({ title, eyebrow, icon, protectedOrder, onClose, children, foot, wide }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    dialog.querySelector('[data-autofocus]')?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className={`${s.app} ${s.portalRoot}`}>
      <dialog
        ref={ref}
        className={s.modalBack}
        aria-label={title}
        onCancel={(e) => { e.preventDefault(); onClose(); }}
        onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      >
        <div className={`${s.modal} ${wide ? s.modalWide : ''} ${protectedOrder ? s.protectedModal : ''}`}>
          <div className={s.modalHead}>
            {icon && <span className={s.modalIcon}><Icon name={icon} size={22} /></span>}
            <div>
              {eyebrow && <span className={s.eyebrow}>{eyebrow}</span>}
              <h2>{title}</h2>
            </div>
            <button type="button" className={s.iconBtn} onClick={onClose} aria-label="Close" data-close>
              <Icon name="close" size={16} />
            </button>
          </div>
          <div className={s.modalBody}>{children}</div>
          {foot && <div className={s.modalFoot}>{foot}</div>}
        </div>
      </dialog>
    </div>,
    document.body,
  );
}

/** A fixed-size page of `items`, back on the first page whenever `resetKey` changes. */
export function usePaged(items, size = 10, resetKey = '') {
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [resetKey]);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const at = Math.min(page, pages - 1);
  return { rows: items.slice(at * size, at * size + size), page: at, pages, setPage, offset: at * size };
}

/** First / previous / page / next / last; nothing for a single page. */
export function Pager({ page, pages, onPage }) {
  if (pages <= 1) return null;
  const go = (p) => onPage(Math.max(0, Math.min(pages - 1, p)));
  return (
    <div className={s.pager}>
      <button type="button" className={s.pageBtn} disabled={page === 0} onClick={() => go(0)} aria-label="First page">
        «
      </button>
      <button type="button" className={s.pageBtn} disabled={page === 0} onClick={() => go(page - 1)} aria-label="Previous page">
        ‹
      </button>
      <span className={s.pageLabel}>
        {page + 1} / {pages}
      </span>
      <button type="button" className={s.pageBtn} disabled={page >= pages - 1} onClick={() => go(page + 1)} aria-label="Next page">
        ›
      </button>
      <button type="button" className={s.pageBtn} disabled={page >= pages - 1} onClick={() => go(pages - 1)} aria-label="Last page">
        »
      </button>
    </div>
  );
}
