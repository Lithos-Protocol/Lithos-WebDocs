import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import s from './styles.module.css';

/** Position on opening only; portaling keeps details clear of cards and scrolling token menus. `align` "center" centres the card on its trigger. */
export default function AssetHover({ children, details, className = '', enabled = true, focusable = true, align = 'start' }) {
  const host = useRef(null);
  const panel = useRef(null);
  const timer = useRef(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 12, top: 12 });
  const show = () => { clearTimeout(timer.current); if (enabled) setOpen(true); };
  const hide = () => { timer.current = setTimeout(() => setOpen(false), 100); };

  useLayoutEffect(() => {
    if (!open || !host.current || !panel.current) return;
    const anchor = host.current.getBoundingClientRect();
    // Offset sizes ignore the fade-in transform, which would shrink a bounding box.
    const box = { width: panel.current.offsetWidth, height: panel.current.offsetHeight };
    const naturalHeight = Math.max(box.height, panel.current.firstElementChild?.scrollHeight ?? 0) + 2;
    const start = align === 'center' ? anchor.left + anchor.width / 2 - box.width / 2 : anchor.left;
    const left = Math.max(12, Math.min(start, window.innerWidth - box.width - 12));
    const below = Math.max(0, window.innerHeight - anchor.bottom - 20);
    const above = Math.max(0, anchor.top - 20);
    const down = below >= naturalHeight || below >= above;
    const height = Math.min(naturalHeight, down ? below : above);
    const top = down ? anchor.bottom + 8 : anchor.top - height - 8;
    // A tall card scrolls on its roomier side instead of covering the asset's links.
    setPosition({ left, top, '--asset-hover-height': `${height}px` });
  }, [open, details]);

  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      // Resize events target Window, which cannot be passed to Node.contains.
      if (!(e.target instanceof Node) || (!panel.current?.contains(e.target) && !host.current?.contains(e.target))) setOpen(false);
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('pointerdown', close);
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); document.removeEventListener('pointerdown', close); };
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);

  return <span ref={host} className={className} tabIndex={enabled && focusable ? 0 : undefined} aria-describedby={open ? id : undefined}
    onMouseEnter={show} onMouseLeave={hide} onFocus={show}
    onBlur={(e) => { if (!(e.relatedTarget instanceof Node) || (!e.currentTarget.contains(e.relatedTarget) && !panel.current?.contains(e.relatedTarget))) hide(); }}
    onKeyDown={(e) => { if (e.key === 'Escape' && open) { setOpen(false); e.stopPropagation(); } }}>
    {children}
    {/* Tooltip links must not select or dismiss the control that owns this portal. */}
    {open && createPortal(<span ref={panel} className={s.floatingAsset} style={position} onMouseEnter={show} onMouseLeave={hide}
      onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      {React.cloneElement(details, { tooltipId: id })}
    </span>, document.body)}
  </span>;
}

const HintText = ({ text, mono, tooltipId }) => <span className={`${s.hintText} ${mono ? s.hintMono : ''}`} role="tooltip" id={tooltipId}>{text}</span>;

/** A short explanation in the hover cards' bubble, centred on what it explains. `mono` sets it as an id. */
export function Hint({ text, mono, children, className = '' }) {
  return <AssetHover details={<HintText text={text} mono={mono} />} align="center" className={`${s.hintHost} ${className}`}>{children}</AssetHover>;
}
