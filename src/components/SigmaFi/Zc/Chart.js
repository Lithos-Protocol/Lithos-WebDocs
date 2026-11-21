/* A small SVG chart: lines, areas, dots, bands, bars, a crosshair readout and draggable points.
 * No dependencies and no animation; paths are rebuilt only when inputs change.
 *
 * Points are never added by clicking the plot: editors add them with an explicit button.
 * While a point is dragged the axes hold still, so the curve under the pointer does not jump.
 * The +/− tools zoom both axes around the centre, within limits; when zoomed, dragging the
 * empty plot pans it and the reset tool returns to the full view. */
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './ui';
import s from './zc.module.css';

export function niceTicks(a, b, count = 5) {
  const span = b - a;
  if (!(span > 0)) return [a];
  const raw = span / count, mag = 10 ** Math.floor(Math.log10(raw)), e = raw / mag;
  const step = (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * mag;
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
export function niceDomain(values, pad = 0.12, floor0 = false) {
  const v = values.filter(Number.isFinite);
  if (!v.length) return [0, 1];
  let lo = Math.min(...v), hi = Math.max(...v);
  if (hi - lo < 1e-9) { lo -= Math.abs(lo) * 0.1 || 1; hi += Math.abs(hi) * 0.1 || 1; }
  const p = (hi - lo) * pad;
  lo -= p; hi += p;
  if (floor0 && lo < 0) lo = 0;
  return [lo, hi];
}

function clipSeg(x1, y1, x2, y2, xmin, xmax, ymin, ymax) {
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  const checks = [[-dx, x1 - xmin], [dx, xmax - x1], [-dy, y1 - ymin], [dy, ymax - y1]];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [x1 + t0 * dx, y1 + t0 * dy, x1 + t1 * dx, y1 + t1 * dy];
}
function linePath(points, sx, sy, step, x0, x1, y0, y1) {
  const clip = x0 != null && x1 != null && y0 != null && y1 != null;
  let d = '', open = false, prev = null, lastX = NaN, lastY = NaN;
  const emitSeg = (ax, ay, bx, by) => {
    const seg = clip ? clipSeg(ax, ay, bx, by, x0, x1, y0, y1) : [ax, ay, bx, by];
    if (!seg) { open = false; return; }
    const X0 = sx(seg[0]), Y0 = sy(seg[1]), X1 = sx(seg[2]), Y1 = sy(seg[3]);
    if (!open || Math.abs(X0 - lastX) > 0.25 || Math.abs(Y0 - lastY) > 0.25) {
      d += `M${X0.toFixed(1)},${Y0.toFixed(1)}`;
    }
    d += `L${X1.toFixed(1)},${Y1.toFixed(1)}`;
    open = true;
    lastX = X1;
    lastY = Y1;
  };
  for (const p of points) {
    if (p.y == null || !Number.isFinite(p.y)) { open = false; prev = null; continue; }
    if (prev) {
      if (step) {
        emitSeg(prev.x, prev.y, p.x, prev.y);
        emitSeg(p.x, prev.y, p.x, p.y);
      } else {
        emitSeg(prev.x, prev.y, p.x, p.y);
      }
    }
    prev = p;
  }
  return d;
}
function areaPath(points, sx, sy, base) {
  const segs = []; let cur = [];
  for (const p of points) { if (p.y == null || !Number.isFinite(p.y)) { if (cur.length) segs.push(cur); cur = []; } else cur.push(p); }
  if (cur.length) segs.push(cur);
  return segs.filter(seg => seg.length > 1).map(seg => `M${sx(seg[0].x).toFixed(1)},${sy(base).toFixed(1)}` + seg.map(p => `L${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('') + `L${sx(seg[seg.length - 1].x).toFixed(1)},${sy(base).toFixed(1)}Z`).join('');
}
/* Shade where `upper` >= `lower` (both sampled on the same xs). */
function crossPath(upper, lower, sx, sy, y0, y1) {
  const clampY = v => (y0 != null && y1 != null ? Math.min(y1, Math.max(y0, v)) : v);
  let d = '';
  let run = [];
  const flush = () => { if (run.length > 1) d += `M${run.map(p => `${sx(p.x).toFixed(1)},${sy(p.hi).toFixed(1)}`).join('L')}L${run.slice().reverse().map(p => `${sx(p.x).toFixed(1)},${sy(p.lo).toFixed(1)}`).join('L')}Z`; run = []; };
  for (let i = 0; i < upper.length; i++) {
    const u = upper[i], l = lower[i];
    if (u?.y != null && l?.y != null && u.y >= l.y) run.push({ x: u.x, hi: clampY(u.y), lo: clampY(l.y) }); else flush();
  }
  flush();
  return d;
}

const ZOOM_STEP = 0.7;
// Layout effects warn during the static build; on the server a plain effect does nothing anyway.
const useIsoLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const span = d => d[1] - d[0];
const clampRange = (d, lim) => {
  const w = Math.min(span(d), span(lim));
  let a = d[0], b = d[0] + w;
  if (a < lim[0]) { a = lim[0]; b = a + w; }
  if (b > lim[1]) { b = lim[1]; a = b - w; }
  return [a, b];
};

export default function Chart({ height = 300, x, y, layers = [], edit, hover, onPick, className = '', label, margin, children, zoom = true, maxZoom = 8, xLimit, yLimit }) {
  const wrap = useRef(null), svg = useRef(null);
  const [w, setW] = useState(640);
  const [hx, setHx] = useState(null);
  const [drag, setDrag] = useState(null);
  const [frozen, setFrozen] = useState(null);
  const [view, setView] = useState(null);
  const pan = useRef(null);
  const readRef = useRef(null);
  const [rw, setRw] = useState(170);
  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  const m = { l: 46, r: 14, t: 12, b: 26, ...margin };
  const W = w - m.l - m.r, H = height - m.t - m.b;

  // Full view, the limits for zoom and pan, and the domain drawn right now.
  const base = { x: x.domain, y: y.domain };
  const xl = xLimit || base.x;
  const yl = yLimit || [base.y[0] - span(base.y), base.y[1] + span(base.y)];
  const baseKey = `${base.x[0]}|${base.x[1]}`;
  useEffect(() => { setView(null); }, [baseKey]);
  const dom = frozen || view || base;
  const [x0, x1] = dom.x, [y0, y1] = dom.y;
  const zoomed = !!view;
  const level = span(base.x) / span(dom.x);

  const sx = v => m.l + (v - x0) / (x1 - x0 || 1) * W;
  const sy = v => m.t + (1 - (v - y0) / (y1 - y0 || 1)) * H;
  const ix = X => x0 + (X - m.l) / W * (x1 - x0);
  const iy = Y => y0 + (1 - (Y - m.t) / H) * (y1 - y0);
  const xt = (x.ticks && !zoomed ? x.ticks.filter(v => v >= x0 && v <= x1) : null) || niceTicks(x0, x1, Math.max(2, Math.round(W / 90)));
  const yt = (y.ticks && !zoomed ? y.ticks : null) || niceTicks(y0, y1, Math.max(3, Math.round(H / 42)));

  const zoomBy = (f, cx, cy) => {
    const cur = view || base;
    const mx = cx ?? (cur.x[0] + cur.x[1]) / 2, my = cy ?? (cur.y[0] + cur.y[1]) / 2;
    const minX = span(base.x) / maxZoom, minY = span(base.y) / maxZoom;
    const maxX = span(xl), maxY = Math.max(span(base.y), span(yl));
    const nx = Math.min(maxX, Math.max(minX, span(cur.x) * f)), ny = Math.min(maxY, Math.max(minY, span(cur.y) * f));
    const fx = (mx - cur.x[0]) / span(cur.x), fy = (my - cur.y[0]) / span(cur.y);
    const next = { x: clampRange([mx - nx * fx, mx + nx * (1 - fx)], xl), y: clampRange([my - ny * fy, my + ny * (1 - fy)], yl) };
    const same = Math.abs(span(next.x) - span(base.x)) < span(base.x) * 1e-6 && Math.abs(next.x[0] - base.x[0]) < span(base.x) * 1e-6 && Math.abs(span(next.y) - span(base.y)) < span(base.y) * 1e-6;
    setView(same ? null : next);
  };
  const canIn = span(dom.x) > span(base.x) / maxZoom * 1.001 || span(dom.y) > span(base.y) / maxZoom * 1.001;
  const canOut = span(dom.x) < span(xl) * 0.999 || span(dom.y) < Math.max(span(base.y), span(yl)) * 0.999;

  // Ctrl/⌘ + wheel (and trackpad pinch) zooms around the pointer; a plain wheel scrolls the page.
  useEffect(() => {
    const el = svg.current;
    if (!el || !zoom) return;
    const onWheel = e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), X = (e.clientX - r.left) * (w / r.width), Y = (e.clientY - r.top) * (height / r.height);
      zoomBy(e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, ix(X), iy(Y));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const drawn = useMemo(() => layers.filter(Boolean).map((L, i) => {
    const key = L.key || i;
    switch (L.type) {
      case 'line': return <path key={key} d={linePath(L.points, sx, sy, L.step, x0, x1, y0, y1)} fill="none" stroke={L.color} strokeWidth={L.width || 2} strokeDasharray={L.dash} opacity={L.opacity ?? 1} strokeLinejoin="round" strokeLinecap="round" />;
      case 'area': return <path key={key} d={areaPath(L.points.map(p => (p.y == null ? p : { ...p, y: Math.min(y1, Math.max(y0, p.y)) })), sx, sy, Math.min(y1, Math.max(y0, L.base ?? y0)))} fill={L.color} opacity={L.opacity ?? 0.12} />;
      case 'cross': return <path key={key} d={crossPath(L.upper, L.lower, sx, sy, y0, y1)} fill={L.color} opacity={L.opacity ?? 0.18} />;
      case 'band': return <rect key={key} x={sx(Math.max(x0, L.x0))} y={m.t} width={Math.max(0, sx(Math.min(x1, L.x1)) - sx(Math.max(x0, L.x0)))} height={H} fill={L.color} opacity={L.opacity ?? 0.08} />;
      case 'vline': return L.x < x0 || L.x > x1 ? null : <g key={key}><line x1={sx(L.x)} x2={sx(L.x)} y1={m.t} y2={m.t + H} stroke={L.color} strokeDasharray={L.dash || '3 4'} opacity={L.opacity ?? 0.7} />{L.label && (() => { const px = sx(L.x), flip = px > m.l + W - 125; return <text x={flip ? px - 5 : px + 5} y={m.t + 11} textAnchor={flip ? 'end' : 'start'} className={s.chartNote} fill={L.color}>{L.label}</text>; })()}</g>;
      case 'hline': return L.y < y0 || L.y > y1 ? null : <g key={key}><line x1={m.l} x2={m.l + W} y1={sy(L.y)} y2={sy(L.y)} stroke={L.color} strokeDasharray={L.dash || '3 4'} opacity={L.opacity ?? 0.7} />{L.label && <text x={m.l + W - 4} y={sy(L.y) - 5} textAnchor="end" className={s.chartNote} fill={L.color}>{L.label}</text>}</g>;
      case 'bars': {
        const frac = L.frac ?? 0.22, max = L.max || Math.max(1e-9, ...L.points.map(p => p.v));
        return <g key={key} opacity={L.opacity ?? 0.5}>{L.points.map((p, j) => { if (p.x + p.w / 2 < x0 || p.x - p.w / 2 > x1) return null; const bh = p.v / max * H * frac; const bx = sx(p.x - p.w / 2), bw = Math.max(1, sx(p.x + p.w / 2) - bx - 1); return <rect key={j} x={bx} y={m.t + H - bh} width={bw} height={bh} fill={p.color || L.color} rx={1} />; })}</g>;
      }
      case 'dots': return <g key={key}>{L.points.map((p, j) => p.y == null || p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1 ? null : <circle key={p.id || j} cx={sx(p.x)} cy={sy(p.y)} r={p.r || L.r || 3} fill={p.hollow ? 'none' : (p.color || L.color)} stroke={p.stroke || (p.hollow ? (p.color || L.color) : 'none')} strokeWidth={p.hollow ? 1.5 : p.stroke ? 2 : 1} opacity={p.opacity ?? L.opacity ?? 1}
        className={L.onPoint ? s.dotHit : undefined} onPointerDown={L.onPoint ? e => e.stopPropagation() : undefined} onClick={L.onPoint ? e => { e.stopPropagation(); L.onPoint(p); } : undefined}>{p.title && <title>{p.title}</title>}</circle>)}</g>;
      default: return null;
    }
  }), [layers, w, height, x0, x1, y0, y1]);

  const pointer = e => {
    const r = svg.current.getBoundingClientRect();
    return { X: (e.clientX - r.left) * (w / r.width), Y: (e.clientY - r.top) * (height / r.height) };
  };
  const inPlot = (X, Y) => X >= m.l && X <= m.l + W && Y >= m.t && Y <= m.t + H;
  const snap = (v, step) => (step ? Math.round(v / step) * step : v);
  const movePoint = (i, X, Y) => {
    const pts = edit.points.map(p => ({ ...p }));
    const lockX = typeof edit.lockX === 'function' ? edit.lockX(i) : edit.lockX;
    const lockY = typeof edit.lockY === 'function' ? edit.lockY(i) : edit.lockY;
    const gap = edit.minGap ?? 0;
    // Stay inside the editor's bounds and the (held) view, so a dragged point never leaves sight.
    const eb = edit.xBounds || [x0, x1], yb = edit.yBounds || [y0, y1];
    const bx0 = Math.max(eb[0], x0), bx1 = Math.min(eb[1], x1), by0 = Math.max(yb[0], y0), by1 = Math.min(yb[1], y1);
    if (!lockX && X != null) {
      const lo = i > 0 ? pts[i - 1].x + gap : bx0, hi = i < pts.length - 1 ? pts[i + 1].x - gap : bx1;
      pts[i].x = Math.min(hi, Math.max(lo, snap(X, edit.snapX)));
    }
    if (!lockY && Y != null) pts[i].y = Math.min(by1, Math.max(by0, snap(Y, edit.snapY)));
    edit.onChange(pts, i);
  };
  const onMove = e => {
    const { X, Y } = pointer(e);
    if (drag != null) { movePoint(drag, ix(X), iy(Y)); return; }
    if (pan.current) {
      const p = pan.current, dx = (X - p.X) / W * span(p.dom.x), dy = (Y - p.Y) / H * span(p.dom.y);
      if (Math.abs(X - p.X) + Math.abs(Y - p.Y) > 4) p.moved = true;
      if (p.moved && view) setView({ x: clampRange([p.dom.x[0] - dx, p.dom.x[1] - dx], xl), y: clampRange([p.dom.y[0] + dy, p.dom.y[1] + dy], yl) });
      if (p.moved) { setHx(null); return; }
    }
    if (X >= m.l && X <= m.l + W) setHx(ix(X)); else setHx(null);
  };
  const onDown = (e, i) => {
    e.stopPropagation();
    svg.current.setPointerCapture?.(e.pointerId);
    setFrozen({ x: [x0, x1], y: [y0, y1] });
    setDrag(i); edit.onSelect?.(i);
  };
  const onBgDown = e => {
    if (drag != null || e.button !== 0) return;
    const { X, Y } = pointer(e);
    if (!inPlot(X, Y)) return;
    pan.current = { X, Y, dom: { x: [x0, x1], y: [y0, y1] }, moved: false };
    if (view) svg.current.setPointerCapture?.(e.pointerId);
  };
  const onUp = e => {
    if (drag != null) { svg.current.releasePointerCapture?.(e.pointerId); setDrag(null); setFrozen(null); return; }
    const p = pan.current; pan.current = null;
    if (!p) return;
    svg.current.releasePointerCapture?.(e.pointerId);
    if (!p.moved && onPick) { const { X, Y } = pointer(e); if (inPlot(X, Y)) onPick(ix(X), iy(Y)); }
  };
  const onKey = (e, i) => {
    const p = edit.points[i], big = e.shiftKey ? 10 : 1;
    const sxStep = (edit.keyX || edit.snapX || (x1 - x0) / 100) * big, syStep = (edit.keyY || edit.snapY || (y1 - y0) / 100) * big;
    const k = { ArrowUp: [0, syStep], ArrowDown: [0, -syStep], ArrowRight: [sxStep, 0], ArrowLeft: [-sxStep, 0] }[e.key];
    if (k) { e.preventDefault(); movePoint(i, p.x + k[0], p.y + k[1]); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && edit.remove && edit.points.length > (edit.min || 1)) { e.preventDefault(); edit.onChange(edit.points.filter((_, j) => j !== i), null); edit.onSelect?.(null); }
  };

  const readout = hx != null && hover && drag == null ? hover(hx) : null;
  const hxPx = hx != null ? sx(hx) : 0;
  // Keep the readout inside the chart: right of the crosshair, else left of it, else pinned to an edge.
  useIsoLayout(() => { const el = readRef.current; if (el && Math.abs(el.offsetWidth - rw) > 1) setRw(el.offsetWidth); });
  const readLeft = hxPx + 14 + rw <= w - 2 ? hxPx + 14 : hxPx - 14 - rw >= 2 ? hxPx - 14 - rw : Math.max(2, w - rw - 2);
  const clipId = `zc-clip-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  // Touch: let a vertical swipe scroll the page unless the chart needs the drag (points or a zoomed pan).
  return <div ref={wrap} className={`${s.chart} ${className}`} style={{ height, touchAction: edit || zoomed ? 'none' : 'pan-y' }}>
    {zoom && <div className={s.chartTools} role="group" aria-label="Chart zoom">
      <button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} disabled={!canOut} aria-label="Zoom out" title="Zoom out (Ctrl + scroll)"><Icon name="zoomOut" size={14} /></button>
      {zoomed && <span title="Zoom level">{level >= 10 ? Math.round(level) : level.toFixed(1)}×</span>}
      <button type="button" onClick={() => zoomBy(ZOOM_STEP)} disabled={!canIn} aria-label="Zoom in" title="Zoom in (Ctrl + scroll)"><Icon name="zoomIn" size={14} /></button>
      {zoomed && <button type="button" onClick={() => setView(null)} aria-label="Reset zoom" title="Show everything"><Icon name="reset" size={13} /></button>}
    </div>}
    <svg ref={svg} width={w} height={height} viewBox={`0 0 ${w} ${height}`} role="img" aria-label={label}
      onPointerDown={onBgDown} onPointerMove={onMove} onPointerLeave={() => { if (drag == null && !pan.current) setHx(null); }} onPointerUp={onUp} onPointerCancel={onUp}
      className={zoomed ? s.chartPan : onPick ? s.chartPick : ''}>
      <defs><clipPath id={clipId}><rect x={m.l} y={m.t - 2} width={Math.max(0, W)} height={Math.max(0, H + 4)} /></clipPath></defs>
      <g className={s.grid}>
        {yt.map(v => <g key={`y${v}`}><line x1={m.l} x2={m.l + W} y1={sy(v)} y2={sy(v)} /><text x={m.l - 8} y={sy(v) + 4} textAnchor="end">{y.format ? y.format(v) : v}</text></g>)}
        {xt.map(v => <g key={`x${v}`}><line className={s.gridX} x1={sx(v)} x2={sx(v)} y1={m.t} y2={m.t + H} /><text x={sx(v)} y={height - 7} textAnchor="middle">{x.format ? x.format(v) : v}</text></g>)}
      </g>
      <g clipPath={`url(#${clipId})`}>{drawn}</g>
      {hx != null && drag == null && <line className={s.crosshair} x1={hxPx} x2={hxPx} y1={m.t} y2={m.t + H} />}
      {readout?.marks?.map((mk, i) => mk.y == null || mk.y < y0 || mk.y > y1 ? null : <circle key={i} cx={hxPx} cy={sy(mk.y)} r={4} fill={mk.color} stroke="var(--zc-bg)" strokeWidth={2} pointerEvents="none" />)}
      {edit && <g>
        {edit.points.length > 1 && edit.guide === true && <path d={linePath(edit.points, sx, sy, false, x0, x1, y0, y1)} fill="none" stroke={edit.color} strokeWidth={2.5} strokeLinejoin="round" clipPath={`url(#${clipId})`} />}
        {edit.points.map((p, i) => {
          if (p.x < x0 - 1e-9 || p.x > x1 + 1e-9 || p.y < y0 || p.y > y1) return null;
          const sel = edit.selected === i, locked = (typeof edit.lockX === 'function' ? edit.lockX(i) : edit.lockX) && (typeof edit.lockY === 'function' ? edit.lockY(i) : edit.lockY);
          return <g key={i} className={`${s.handle} ${sel ? s.handleOn : ''} ${locked ? s.handleLocked : ''}`} tabIndex={locked ? -1 : 0} role="slider" aria-label={edit.ariaLabel ? edit.ariaLabel(p, i) : `Point ${i + 1}`} aria-valuenow={p.y}
            onPointerDown={locked ? e => e.stopPropagation() : e => onDown(e, i)} onKeyDown={e => onKey(e, i)} onFocus={() => edit.onSelect?.(i)}>
            <circle cx={sx(p.x)} cy={sy(p.y)} r={14} fill="transparent" />
            <circle cx={sx(p.x)} cy={sy(p.y)} r={sel ? 6.5 : 5} fill={locked ? 'var(--zc-bg)' : edit.color} stroke={locked ? edit.color : 'var(--zc-bg)'} strokeWidth={2} />
            {edit.tags?.[i] && <text x={sx(p.x)} y={sy(p.y) - 12} textAnchor="middle" className={s.chartNote} fill={edit.color}>{edit.tags[i]}</text>}
          </g>;
        })}
      </g>}
      {children && children({ sx, sy, W, H, m })}
    </svg>
    {readout?.body && <div ref={readRef} className={s.readout} style={{ left: readLeft, top: m.t + 4, maxWidth: w - 4 }}>{readout.body}</div>}
  </div>;
}
