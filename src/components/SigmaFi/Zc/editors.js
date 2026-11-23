/* Editors for everything a contract prices along a line: up to 20 curve points, a two-point
 * APR over time, and falling-price schedules. Each shows APR and price views.
 * Points are added with the Add point button (never by clicking the plot), and the shape can be
 * reflected on its central maturity axis or its central APR axis. */
import React, { useMemo, useState } from 'react';
import Chart, { niceDomain } from './Chart';
import { DAY, YEAR, MAX_POINTS, shapeCurve, moveCurve, resample, fitTo, curveAt, lineAt, priceForYield } from './math';
import { Icon, Seg, Tip } from './ui';
import { nearestAskDot } from './market';
import { amtU, pct, num, days, when, axisDays, axisFromNow, unit as durUnit } from './format';
import {
  pricePct,
  yieldOfPct,
  yieldOfAbs,
  toMetric,
  feeAdjustedBidBps,
  metricOptions,
  formatMetricTick,
  metricMargin,
  metricDirectionNote,
} from './StudioMarketChart';
import s from './zc.module.css';

const BID = 'var(--zc-bid)', ASK = 'var(--zc-ask)', USER = 'var(--zc-user)';

const GLYPHS = {
  normal: 'M2 13C6 8 10 5 20 3', flat: 'M2 8H20', inverted: 'M2 3C6 8 10 11 20 13', humped: 'M2 12C7 2 13 2 20 9',
  up: 'M2 11H20M2 6H20', down: 'M2 5H20M2 10H20', bullSteep: 'M2 12L20 4M2 8L20 4', bearSteep: 'M2 10L20 2M2 10L20 7',
  bullFlat: 'M2 9L20 11M2 9L20 5', bearFlat: 'M2 5L20 8M2 10L20 8', flyUp: 'M2 9Q11 0 20 9', flyDown: 'M2 6Q11 15 20 6',
};
const MOVE_LABELS = {
  up: 'Shift up', down: 'Shift down', bullSteep: 'Bull steepener: short end falls', bearSteep: 'Bear steepener: long end rises',
  bullFlat: 'Bull flattener: long end falls', bearFlat: 'Bear flattener: short end rises', flyUp: 'Butterfly up: the belly rises', flyDown: 'Butterfly down: the belly falls',
};
function Glyph({ name }) {
  return <svg width="22" height="14" viewBox="0 0 22 14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d={GLYPHS[name]} /></svg>;
}

/* Reflect a curve on the vertical line through the middle of its maturity window. */
export const reflectMaturity = (points, lo, hi) => points.map(p => ({ ...p, d: Math.round(lo + hi - p.d) })).sort((a, b) => a.d - b.d);
/* Reflect a curve on the horizontal line through the middle of its APR range. */
export const reflectApr = points => {
  if (!points.length) return points;
  const ys = points.map(p => p.y), mid = (Math.min(...ys) + Math.max(...ys)) / 2;
  return points.map(p => ({ ...p, y: Math.max(0, Math.round(2 * mid - p.y)) }));
};
/* A new point between the selected point and the next, or in the widest gap. */
export function insertPoint(points, sel, lo, hi) {
  if (points.length >= MAX_POINTS) return null;
  if (!points.length) return { pts: [{ d: lo, y: 800 }], at: 0 };
  if (points.length === 1) { const p = points[0], d = p.d < (lo + hi) / 2 ? hi : lo; if (d === p.d) return null; const pts = [...points, { d, y: p.y }].sort((a, b) => a.d - b.d); return { pts, at: pts.findIndex(q => q.d === d) }; }
  let i = sel != null && sel < points.length - 1 ? sel : -1;
  if (i < 0) { let best = 0; for (let k = 0; k < points.length - 1; k++) if (points[k + 1].d - points[k].d > points[best + 1].d - points[best].d) best = k; i = best; }
  const a = points[i], b = points[i + 1];
  if (b.d - a.d < 2) return null;
  const d = Math.round((a.d + b.d) / 2);
  const pts = [...points.slice(0, i + 1), { d, y: Math.round(curveAt(points, d)) }, ...points.slice(i + 1)];
  return { pts, at: i + 1 };
}

/* A point-table cell. It keeps the typed text while focused, so "12." or "8.0" can be typed on
 * the way to "12.5"; the parsed value goes up on every valid keystroke. */
function CellInput({ value, onValue, label, title }) {
  const [text, setText] = useState(null);
  return <input aria-label={label} title={title} inputMode="decimal" value={text ?? String(value)}
    onFocus={() => setText(String(value))} onBlur={() => setText(null)}
    onChange={e => { const t = e.target.value.replace(/[^0-9.]/g, ''); setText(t); const v = +t; if (t !== '' && Number.isFinite(v)) onValue(v); }} />;
}

/* side: 'offer' (a floor the lender requires) or 'window' (a ceiling the borrower pays). */
export function CurveEditor({
  points,
  onChange,
  lo,
  hi,
  side = 'offer',
  market,
  floor,
  cap,
  face,
  asset,
  faceIsSample = false,
  faceNote = null,
  capital = null,
  view: viewProp,
  onViewChange,
  modeToggle = null,
  onFit = null,
  feeBidLine = null,
  feeErg = 0,
  startedFrom,
  h = 0,
  readOnly,
}) {
  const [innerView, setInnerView] = useState('yield');
  const rawView = viewProp ?? innerView;
  const view = rawView === 'price' ? 'pct' : (rawView === 'abs' && !asset ? 'pct' : rawView);
  const setView = next => { if (onViewChange) onViewChange(next); else setInnerView(next); };
  const [sel, setSel] = useState(null);
  const [step, setStep] = useState(25);
  const inBlocks = durUnit() === 'blocks';
  const color = side === 'offer' ? USER : ASK;
  const n = points.length;
  const refF = face > 0 ? face : 100;
  const level = points.length ? points.reduce((a, p) => a + p.y, 0) / points.length : 800;
  const set = (pts, i) => { onChange(pts); setSel(i == null ? null : i); };
  const toX = d => d / DAY;
  const toY = p => toMetric(p.y, p.d, view, refF);
  const editPts = points.map(p => ({ x: toX(p.d), y: toY(p) }));
  const span = (hi - lo) / DAY;
  const snapX = span > 40 ? 1 : span > 8 ? 0.25 : 1 / 24;
  const fromEdit = pts => pts.map(p => {
    const d = Math.max(1, Math.round(p.x * DAY));
    const y = view === 'yield'
      ? Math.round(p.y * 100)
      : view === 'pct'
        ? Math.round(yieldOfPct(p.y, d))
        : Math.round(yieldOfAbs(p.y, refF, d));
    return { d, y: Math.max(0, y) };
  });

  const overlays = useMemo(() => {
    const out = [];
    const sample = (fn, k = 60) => Array.from({ length: k + 1 }, (_, i) => {
      const d = lo + ((hi - lo) * i) / k;
      const y = fn(d);
      return { x: d / DAY, y: y == null ? null : toMetric(y, d, view, refF) };
    });
    if (market?.bidLine) out.push({ type: 'line', key: 'mb', color: BID, width: side === 'offer' ? 2.1 : feeBidLine ? 1.6 : 1.7, dash: side === 'offer' || feeBidLine ? undefined : '5 4', opacity: side === 'offer' ? 0.94 : feeBidLine ? 0.65 : 0.82, points: sample(d => lineAt(market.bidLine, d)) });
    if (feeBidLine?.length && side === 'window') out.push({ type: 'line', key: 'mbf', color: BID, width: 1.9, dash: '5 4', opacity: 0.92, points: sample(d => lineAt(feeBidLine, d)) });
    if (market?.askLine) out.push({ type: 'line', key: 'ma', color: ASK, width: 1.5, dash: '5 4', opacity: side === 'window' ? 0.55 : 0.8, points: sample(d => lineAt(market.askLine, d)) });
    if (market?.dots) out.push({ type: 'dots', key: 'md', points: market.dots.filter(q => q.d >= lo && q.d <= hi).map(q => ({ x: q.d / DAY, y: toMetric(q.yield, q.d, view, refF), r: q.hit ? 5 : 3.2, color: q.hit ? 'var(--zc-paper)' : ASK, opacity: q.hit ? 1 : 0.55, stroke: q.hit ? ASK : undefined })) });
    // One curve only: the effective curve the contract reads (points, then the floor or cap).
    const curve = sample(d => { const c = curveAt(points, d); if (c == null) return null; return side === 'offer' ? Math.max(floor ?? 0, c) : Math.min(cap ?? Infinity, c); }, 120);
    if (floor != null && side === 'offer') out.push({ type: 'line', key: 'floor', color: USER, width: 1.25, dash: '2 3', opacity: 0.72, points: sample(() => floor, 30) });
    if (cap != null && side === 'window') out.push({ type: 'line', key: 'cap', color: ASK, width: 1.25, dash: '2 3', opacity: 0.7, points: sample(() => cap, 30) });
    out.push({ type: 'line', key: 'eff', color, width: 2.5, points: curve });
    return out;
  }, [points, lo, hi, view, refF, market, feeBidLine, floor, cap, side, color]);

  const baseYs = [...overlays.filter(L => L.key !== 'mbf').flatMap(L => (L.points || []).map(p => p.y)), ...editPts.map(p => p.y)].filter(Number.isFinite);
  const feeAprCap = Math.max((baseYs.length ? Math.max(...baseYs) : 15) * 2.1, 38);
  const feeYs = overlays.filter(L => L.key === 'mbf').flatMap(L => (L.points || []).map(p => p.y)).filter(v => Number.isFinite(v) && (view !== 'yield' || v <= feeAprCap));
  const ys = [...baseYs, ...feeYs];
  const yd = view === 'yield' ? niceDomain(ys, 0.14, true) : niceDomain(ys, 0.08);
  const ySpan = yd[1] - yd[0];
  const margin = metricMargin(yd, view, asset);
  const hover = xv => {
    const d = Math.round(xv * DAY), mine = curveAt(points, d);
    const eff = mine == null ? null : side === 'offer' ? Math.max(floor ?? 0, mine) : Math.min(cap ?? Infinity, mine);
    const mb = market?.bidLine ? lineAt(market.bidLine, d) : null, mbf = feeBidLine?.length ? lineAt(feeBidLine, d) : null;
    // A window order covering this maturity, or a fixed ask within half a day of it: never a rate between asks.
    const near = nearestAskDot(market?.dots, d, DAY / 2), mw = market?.askLine ? lineAt(market.askLine, d) : null;
    const ma = near ? Math.max(near.yield, mw ?? -Infinity) : mw;
    const fmtSide = bps => {
      if (bps == null) return '—';
      if (view === 'abs' && asset) return `${amtU(priceForYield(refF, bps, d), asset)} · ${pct(bps)}`;
      return pct(bps);
    };
    return {
      marks: [{ y: eff == null ? null : toMetric(eff, d, view, refF), color }],
      body: (
        <>
          <header>{days(d)} to maturity <span className={s.dim}>· {when(d + h)}</span></header>
          <div><span>{side === 'offer' ? 'You require' : 'You pay up to'}</span><b className={side === 'offer' ? s.user : s.ask}>{pct(eff)}</b></div>
          <div><span>% of face</span><b>{eff == null ? '—' : `${num(pricePct(eff, d), 2)}%`}</b></div>
          {refF > 0 && (
            <div>
              <span>{side === 'offer' ? `Pays for ${asset ? amtU(refF, asset) : `${num(refF, 0)}`} face` : faceIsSample ? `Per ${asset ? amtU(refF, asset) : refF} repaid` : 'You receive'}</span>
              <b>{eff == null ? '—' : (asset ? amtU(priceForYield(refF, eff, d), asset) : num(priceForYield(refF, eff, d), 2))}</b>
            </div>
          )}
          {side === 'offer' && capital > 0 && asset && eff != null && (
            <div><span>Your {amtU(capital, asset)} repays</span><b>{amtU(capital * (1 + (eff / 10000) * (d / YEAR)), asset)}</b></div>
          )}
          {mb != null && <div><span>Best bid</span><b className={s.bid}>{fmtSide(mb)}</b></div>}
          {mbf != null && <div><span>Bid after fee</span><b className={s.bid}>{fmtSide(mbf)}</b></div>}
          {ma != null && <div><span>{near && near.d !== d ? `Ask at ${days(near.d)}` : 'Best ask'}</span><b className={s.ask}>{fmtSide(ma)}</b></div>}
        </>
      ),
    };
  };

  const shape = k => set(shapeCurve(k, Math.max(50, Math.round(level)), Math.max(2, n), lo, hi));
  const move = k => set(moveCurve(points, k, step), sel);
  const count = k => set(resample(points.length ? points : shapeCurve('flat', 800, 2, lo, hi), Math.min(MAX_POINTS, Math.max(2, k))));
  const hasBids = !!market?.bidLine?.some(p => p.y != null);
  const askFit = market?.askFit || market?.askLine;
  const hasAsks = !!askFit?.some(p => p.y != null);
  const fit = (line, off) => {
    const f = fitTo(line || [], Math.max(2, n), lo, hi, off);
    if (!f) return;
    set(f);
    onFit?.(f);
  };
  const add = () => { const r = insertPoint(points, sel, lo, hi); if (r) set(r.pts, r.at); };
  const remove = () => { if (sel == null || n <= 2) return; set(points.filter((_, j) => j !== sel), Math.min(sel, n - 2)); };
  const absSnapY = Math.max(asset === 'ERG' ? 0.001 : 0.01, +(refF / 2000).toPrecision(1));
  const edit = readOnly
    ? { points: editPts, color, lockX: true, lockY: true, onChange: () => {} }
    : {
        points: editPts, color, selected: sel, onSelect: setSel, onChange: (pts, i) => set(fromEdit(pts), i),
        minGap: snapX, snapX, snapY: view === 'abs' ? absSnapY : 0.01, keyX: snapX, keyY: view === 'yield' ? 0.01 : view === 'pct' ? 0.05 : absSnapY * 5,
        xBounds: [lo / DAY, hi / DAY],
        yBounds: view === 'yield' ? [0, 200] : view === 'pct' ? [10, 100] : [refF * 0.1, refF],
        remove: true, min: 2, max: MAX_POINTS,
        ariaLabel: (p, i) => `Point ${i + 1}: ${axisDays(p.x)}, ${view === 'yield' ? `${num(p.y, 2)}% APR` : view === 'pct' ? `price ${num(p.y, 2)}%` : `${amtU(p.y, asset)}`}`,
      };
  const yFmt = v => formatMetricTick(v, view, ySpan, asset);
  const viewSeg = <Seg size="sm" label="Curve view" value={view} onChange={setView} options={metricOptions(asset, refF, faceIsSample)} />;

  if (readOnly) {
    return (
      <div className={s.editor}>
        <div className={s.editorBar}>{modeToggle}{viewSeg}<span className={s.dim}>{n} points{view === 'abs' && asset ? ` · ${faceNote || `for ${amtU(refF, asset)} face`}` : ''}</span></div>
        <Chart height={280} label="Curve" margin={margin} x={{ domain: [lo / DAY, hi / DAY], format: axisDays }} y={{ domain: yd, format: yFmt }} layers={overlays} edit={edit} hover={hover} />
      </div>
    );
  }
  return <div className={s.editor}>
    <div className={s.editorBar}>
      {modeToggle}
      {viewSeg}
      <span className={s.pointCount} title="Points on the curve (the contract holds up to 20). − and + respace them evenly."><button onClick={() => count(n - 1)} aria-label="Fewer points, evenly spaced" disabled={n <= 2}>−</button><span>{n} / {MAX_POINTS}</span><button onClick={() => count(n + 1)} aria-label="More points, evenly spaced" disabled={n >= MAX_POINTS}>+</button></span>
      <button className={s.preset} onClick={add} disabled={n >= MAX_POINTS} title={sel != null && sel < n - 1 ? `Add a point between points ${sel + 1} and ${sel + 2}` : 'Add a point in the widest gap'}><Icon name="plus" size={14} />Add point</button>
      <button className={s.preset} onClick={remove} disabled={sel == null || n <= 2} title={sel == null ? 'Select a point to remove it' : `Remove point ${sel + 1}`}><Icon name="minus" size={14} />Remove</button>
      <span className={s.spacer} />
      <div className={s.presetGroup} role="group" aria-label="Reflect">
        <span>Reflect <Tip text="Mirror the curve on its central maturity axis (short end swaps with long end) or on its central APR axis (a rising curve becomes a falling one)." /></span>
        <button className={s.preset} onClick={() => set(reflectMaturity(points, lo, hi))} aria-label="Reflect on the central maturity axis" title="Reflect on the central maturity axis"><Icon name="flipH" size={15} /></button>
        <button className={s.preset} onClick={() => set(reflectApr(points), sel)} aria-label="Reflect on the central APR axis" title="Reflect on the central APR axis"><Icon name="flipV" size={15} /></button>
      </div>
      {market && <div className={s.presetGroup}><span>Market</span>
        {side === 'offer' ? <>
          <button className={s.preset} disabled={!hasBids} onClick={() => fit(market.bidLine, 0)} title={hasBids ? 'Match the best bid: wait in line with other lenders' : 'No open bids to match'}>Join bids</button>
          <button className={s.preset} disabled={!hasAsks} onClick={() => fit(askFit, -1)} title={hasAsks ? 'Require what borrowers already pay: fills the asks on the line now' : 'No open asks at this cover floor'}>Hit asks</button>
        </> : <>
          <button className={s.preset} disabled={!hasAsks} onClick={() => fit(askFit, 0)} title={hasAsks ? 'Match the best ask' : 'No open asks at this cover'}>Join asks</button>
          <button className={s.preset} disabled={!hasBids} onClick={() => fit(feeBidLine?.length ? feeBidLine : market.bidLine, 1)} title={hasBids ? (feeBidLine?.length ? `Pay what lenders require after the ~${num(feeErg, 3, 0)} ERG batcher fee: fills now` : 'Pay what lenders already require: fills now') : 'No open bids eligible for this order'}>Hit bids{feeBidLine?.length ? ' (w/ fee)' : ''}</button>
        </>}
      </div>}
    </div>
    <div className={s.editorBar}>
      <div className={s.presets} role="group" aria-label="Shapes">{['normal', 'flat', 'inverted', 'humped'].map(k => <button key={k} className={s.preset} onClick={() => shape(k)} title={`${k[0].toUpperCase() + k.slice(1)} curve`}><Glyph name={k} />{k[0].toUpperCase() + k.slice(1)}</button>)}</div>
      <span className={s.spacer} />
      <div className={s.presetGroup} role="group" aria-label="Movements">
        {Object.keys(MOVE_LABELS).map(k => <button key={k} className={s.preset} onClick={() => move(k)} title={`${MOVE_LABELS[k]} (${step} bp)`} aria-label={MOVE_LABELS[k]}><Glyph name={k} /></button>)}
        <select value={step} onChange={e => setStep(+e.target.value)} aria-label="Move size" style={{ height: 30, padding: '0 26px 0 8px', fontSize: 12 }}>{[5, 10, 25, 50, 100].map(v => <option key={v} value={v}>{v} bp</option>)}</select>
      </div>
    </div>
    {view === 'abs' && asset && (
      <div className={s.axisNote}>
        <Icon name="info" size={13} />
        <span>
          <strong>{asset} upfront price</strong> {faceNote || (faceIsSample ? `per ${amtU(refF, asset)} face value (enter repayment above for your exact amounts).` : `for ${amtU(refF, asset)} repaid at maturity.`)} {metricDirectionNote('abs', side, asset)}
        </span>
      </div>
    )}
    <Chart height={300} label="Curve editor" margin={margin} x={{ domain: [lo / DAY, hi / DAY], format: axisDays }} y={{ domain: yd, format: yFmt }} layers={overlays} edit={edit} hover={hover} />
    <div className={s.legend}>
      <span><i style={{ background: color }} />{side === 'offer' ? 'Your offer' : 'Your curve'}</span>
      {market?.bidLine && <span><i style={{ background: BID }} />Best bid</span>}
      {feeBidLine?.length > 0 && side === 'window' && <span><i style={{ background: 'none', borderTop: `2px dashed ${BID}`, height: 0, borderRadius: 0 }} />Bid after ~{num(feeErg, 3, 0)} ERG fee</span>}
      {market?.askLine?.some(p => p.y != null) && <span><i style={{ background: ASK }} />Window asks</span>}
      {market?.dots?.length > 0 && <span><i className={s.dot} style={{ background: ASK }} />Asks</span>}
    </div>
    <div className={s.pointTable}>{points.map((p, i) => <div key={i} className={`${s.pointCell} ${sel === i ? s.on : ''}`} onClick={() => setSel(i)}>
      <b>{i + 1}</b>
      <CellInput label={`Point ${i + 1} ${inBlocks ? 'blocks' : 'days'} to maturity`} title={`${inBlocks ? 'Blocks' : 'Days'} to maturity`} value={inBlocks ? p.d : +(p.d / DAY).toFixed(2)} onValue={v => { if (v <= 0) return; const d = Math.round(inBlocks ? v : v * DAY); const pts = points.map((q, j) => (j === i ? { ...q, d } : q)).sort((a, b) => a.d - b.d); if (new Set(pts.map(q => q.d)).size === pts.length) onChange(pts); }} /><i>{inBlocks ? 'blk' : 'd'}</i>
      <CellInput label={`Point ${i + 1} APR`} title="APR %" value={+(p.y / 100).toFixed(2)} onValue={v => onChange(points.map((q, j) => (j === i ? { ...q, y: Math.round(v * 100) } : q)))} /><i>%</i>
    </div>)}</div>
    <div className={s.hintLine}><span>Drag points · select one to add after it or remove it · <kbd>Del</kbd> removes · <kbd>Shift</kbd>+arrows ×10 · <kbd>Ctrl</kbd>+scroll zooms</span>{startedFrom && <span>Started from {startedFrom}</span>}<span>{inBlocks ? 'Blocks' : 'Days'} to maturity and APR % per point</span></div>
  </div>;
}

/* A two-point APR over time: y0 now, y1 at h1, held after. bidAt(h) gives the market's best bid
 * for this order at each future height, so the crossing shows when it would fill. */
export function TimeEditor({
  tp,
  onChange,
  h,
  end,
  dAt,
  face,
  floor,
  bidAt,
  asset,
  feeErg = 0,
  costBasis = null,
  view: viewProp,
  onViewChange,
  modeToggle = null,
  color = ASK,
  label = 'yield',
  readOnly,
}) {
  const [innerView, setInnerView] = useState('yield');
  const rawView = viewProp ?? innerView;
  const view = rawView === 'price' ? 'pct' : (rawView === 'abs' && !asset ? 'pct' : rawView);
  const setView = next => { if (onViewChange) onViewChange(next); else setInnerView(next); };
  const span = Math.max(1, end - h);
  const toY = (yBps, at) => toMetric(yBps, dAt(at), view, face);
  const pts = [{ x: 0, y: toY(tp.y0, h) }, { x: (tp.h1 - h) / DAY, y: toY(tp.y1, tp.h1) }];
  const layers = useMemo(() => {
    const k = 60, out = [];
    const xs = Array.from({ length: k + 1 }, (_, i) => h + (span * i) / k);
    const mine = xs.map(at => { const yv = tp.y0 + ((tp.y1 - tp.y0) * (Math.min(Math.max(at, tp.h0), tp.h1) - tp.h0)) / Math.max(1, tp.h1 - tp.h0); return { at, yv }; });
    const eff = mine.map(({ at, yv }) => {
      const d = dAt(at); if (!(d > 0)) return { x: (at - h) / DAY, y: null };
      const price = Math.max(floor || 0, priceForYield(face, yv, d));
      return {
        x: (at - h) / DAY,
        y: view === 'yield' ? ((face / price - 1) * YEAR / d) * 100 : view === 'pct' ? (price / face) * 100 : price,
      };
    });
    if (bidAt) {
      const rawBids = xs.map(at => {
        const b = bidAt(at); const d = dAt(at);
        return { x: (at - h) / DAY, y: b == null ? null : toMetric(b, d, view, face) };
      });
      if (feeErg > 0) {
        const effBids = xs.map(at => {
          const b = bidAt(at); const d = dAt(at);
          const eb = b != null && d > 0 ? feeAdjustedBidBps(face, b, d, feeErg) : null;
          return { x: (at - h) / DAY, y: eb == null ? null : toMetric(eb, d, view, face) };
        });
        out.push({ type: 'line', key: 'bidRaw', color: BID, width: 1.2, dash: '2 4', opacity: 0.45, points: rawBids });
        out.push({ type: 'line', key: 'bid', color: BID, width: 1.8, dash: '5 4', opacity: 0.92, points: effBids });
        out.push(view === 'yield' ? { type: 'cross', key: 'x', upper: eff, lower: effBids, color: BID, opacity: 0.14 } : { type: 'cross', key: 'x', upper: effBids, lower: eff, color: BID, opacity: 0.14 });
      } else {
        out.push({ type: 'line', key: 'bid', color: BID, width: 1.6, dash: '5 4', points: rawBids });
        out.push(view === 'yield' ? { type: 'cross', key: 'x', upper: eff, lower: rawBids, color: BID, opacity: 0.14 } : { type: 'cross', key: 'x', upper: rawBids, lower: eff, color: BID, opacity: 0.14 });
      }
    }
    if (view !== 'yield' && floor > 0) {
      out.push({ type: 'hline', key: 'floor', y: view === 'pct' ? (floor / face) * 100 : floor, color: 'var(--zc-muted)', dash: '2 4', opacity: 0.55, label: 'price floor' });
    }
    if (view !== 'yield' && costBasis != null && face > 0) {
      out.push({ type: 'hline', key: 'basis', y: view === 'pct' ? (costBasis / face) * 100 : costBasis, color: 'var(--zc-warn)', dash: '3 4', opacity: 0.65, label: 'your cost' });
    }
    // The solid line is what a buyer actually gets: the quoted path, held up by the price floor.
    // Only where the floor binds does the quoted path show, faint and dashed, under the handles.
    const quoted = mine.map(({ at, yv }) => ({ x: (at - h) / DAY, y: toY(yv, at) }));
    const eps = view === 'yield' ? 0.005 : view === 'pct' ? 0.01 : Math.max(0.0005, face * 0.0001);
    if (floor && quoted.some((q, i) => eff[i].y != null && Math.abs(q.y - eff[i].y) > eps)) out.push({ type: 'line', key: 'quoted', color, width: 1.3, dash: '3 4', opacity: 0.5, points: quoted });
    out.push({ type: 'line', key: 'eff', color, width: 2.5, points: eff });
    return out;
  }, [tp, h, end, span, view, face, floor, bidAt, feeErg, costBasis, color]);
  const ys = layers
    .flatMap(L => (L.points || L.upper || []).map(p => p.y))
    .concat(pts.map(p => p.y))
    .concat(view !== 'yield' && costBasis != null && face > 0 ? [view === 'pct' ? (costBasis / face) * 100 : costBasis] : [])
    .filter(Number.isFinite);
  const yd = niceDomain(ys, 0.15, view === 'yield');
  const ySpan = yd[1] - yd[0];
  const margin = metricMargin(yd, view, asset);
  const absSnapY = Math.max(asset === 'ERG' ? 0.001 : 0.01, +(face / 2000).toPrecision(1));
  const edit = {
    points: pts, color, lockX: i => readOnly || i === 0, lockY: () => !!readOnly, minGap: span / DAY / 200,
    snapX: span > 2 * DAY ? 1 / 24 : 1 / 720,
    snapY: view === 'abs' ? absSnapY : 0.01,
    keyY: view === 'abs' ? absSnapY * 5 : 0.05,
    xBounds: [0, span / DAY],
    yBounds: view === 'yield' ? [0, 200] : view === 'pct' ? [10, 100] : [face * 0.1, face],
    onChange: next => {
      const conv = (p, at) => (
        view === 'yield'
          ? Math.round(p.y * 100)
          : view === 'pct'
            ? Math.round(yieldOfPct(p.y, dAt(at)))
            : Math.round(yieldOfAbs(p.y, face, dAt(at)))
      );
      const h1 = Math.max(h + 1, Math.round(h + next[1].x * DAY));
      onChange({ h0: h, y0: Math.max(0, conv(next[0], h)), h1, y1: Math.max(0, conv(next[1], h1)) });
    },
    tags: ['now', tp.h1 >= end ? 'expiry' : days(tp.h1 - h)],
  };
  const hover = xv => {
    const at = h + xv * DAY, d = dAt(at);
    const yv = tp.y0 + ((tp.y1 - tp.y0) * (Math.min(Math.max(at, tp.h0), tp.h1) - tp.h0)) / Math.max(1, tp.h1 - tp.h0);
    const price = Math.max(floor || 0, priceForYield(face, yv, d)), b = bidAt ? bidAt(at) : null;
    const eb = feeErg > 0 && b != null && d > 0 ? feeAdjustedBidBps(face, b, d, feeErg) : null;
    const bidPrice = b != null && d > 0 ? priceForYield(face, b, d) : null;
    const effBidPrice = eb != null && d > 0 ? priceForYield(face, eb, d) : null;
    return {
      body: (
        <>
          <header>Filled in {days(Math.max(1, at - h))} <span className={s.dim}>· {when(Math.round(at))}</span></header>
          <div><span>{label === 'sell' ? 'Buyer earns' : 'You pay'}</span><b className={s.ask}>{pct(((face / price - 1) * YEAR / d) * 10000)}</b></div>
          <div><span>% of face</span><b>{num((price / face) * 100, 2)}%</b></div>
          <div><span>{label === 'sell' ? 'Sale proceeds' : 'You receive'}</span><b>{asset ? amtU(price, asset) : num(price, 2)}</b></div>
          {b != null && <div><span>{eb != null ? 'Best bid (raw)' : 'Best bid'}</span><b className={s.bid}>{pct(b)}{asset && bidPrice != null ? ` · ${amtU(bidPrice, asset)}` : ''}</b></div>}
          {eb != null && <div><span>Bid after fee</span><b className={s.bid}>{pct(eb)}{asset && effBidPrice != null ? ` · ${amtU(effBidPrice, asset)}` : ''}</b></div>}
        </>
      ),
    };
  };
  return <div className={s.editor}>
    <div className={s.editorBar}>
      {modeToggle}
      <Seg size="sm" label="View" value={view} onChange={setView} options={metricOptions(asset, face, false)} />
      <span className={s.spacer} />
      {!readOnly && <div className={s.presetGroup}><span>Path</span>
        <button className={s.preset} onClick={() => onChange({ ...tp, y1: tp.y0 })}><Glyph name="flat" />Fixed</button>
        <button className={s.preset} onClick={() => onChange({ ...tp, y1: tp.y0 + 100 })}><Glyph name="bearSteep" />Rising</button>
        <button className={s.preset} onClick={() => onChange({ ...tp, y1: Math.max(0, tp.y0 - 100) })}><Glyph name="bullFlat" />Falling</button>
        <button className={s.preset} onClick={() => onChange({ ...tp, y0: tp.y1, y1: tp.y0 })} title="Reflect on the central APR axis: swap the start and end APR" aria-label="Reflect the path"><Icon name="flipV" size={15} /></button>
      </div>}
    </div>
    {view === 'abs' && asset && (
      <div className={s.axisNote}>
        <Icon name="info" size={13} />
        <span>
          <strong>{asset} upfront price</strong> for {amtU(face, asset)} repaid at maturity. {metricDirectionNote('abs', label === 'sell' ? 'sell' : 'borrow', asset)}
        </span>
      </div>
    )}
    <Chart height={260} label="APR and price over time" margin={margin} x={{ domain: [0, span / DAY], format: axisFromNow }} y={{ domain: yd, format: v => formatMetricTick(v, view, ySpan, asset) }} layers={layers} edit={edit} hover={hover} />
    {!readOnly && <div className={s.hintLine}><span>Drag the end point: up or down for {view === 'yield' ? 'APR' : 'price'}, sideways for when it gets there</span>{floor ? <span>Dashed: quoted path where the price floor overrides it</span> : null}{bidAt && <span><i style={{ display: 'inline-block', width: 10, height: 10, background: 'rgba(137,217,187,.3)', borderRadius: 2, marginRight: 6, verticalAlign: -1 }} />{feeErg > 0 ? `Fills where the fee-adjusted bid (incl. ~${num(feeErg, 3, 0)} ERG fee) is met` : 'Fills where the best bid is met'}</span>}</div>}
  </div>;
}

/* A falling price: opening until start, a line to the floor at end, held until expiry. */
export function ScheduleEditor({ sched, onChange, h, unit, reference, refLabel, color = ASK, yLabel = v => num(v, 2, 0), lockStart }) {
  const X = at => (at - h) / DAY;
  const pts = [{ x: X(sched.start), y: sched.opening }, { x: X(sched.end), y: sched.floor }, { x: X(sched.expiry), y: sched.floor }];
  const layers = useMemo(() => {
    const out = [];
    if (reference != null) out.push({ type: 'hline', key: 'ref', y: reference, color: 'var(--zc-muted)', label: refLabel });
    out.push({ type: 'area', key: 'a', color, opacity: 0.07, points: [{ x: 0, y: sched.opening }, ...pts], base: 0 });
    out.push({ type: 'line', key: 'path', color, width: 2.5, points: [{ x: 0, y: sched.opening }, ...pts] });
    out.push({ type: 'vline', key: 'now', x: 0, color: 'var(--zc-muted)', label: 'now' });
    return out;
  }, [sched, reference]);
  const yd = niceDomain([0, sched.opening, sched.floor, reference || 0], 0.12, true);
  const xMax = Math.max(X(sched.expiry) * 1.12, 2);
  const edit = {
    points: pts, color, minGap: 1 / 24, snapX: 1 / 24, snapY: unit === 'ERG' ? 0.01 : 1, keyY: unit === 'ERG' ? 0.1 : 5, xBounds: [0, Math.max(X(sched.expiry) * 3, 6)], yBounds: [0, yd[1] * 3],
    lockX: i => (i === 0 && lockStart), lockY: i => i === 2,
    tags: ['open', 'floor', 'expiry'],
    onChange: next => {
      const at = p => Math.round(h + p.x * DAY);
      const opening = Math.max(next[0].y, 0), floor = Math.min(Math.max(next[1].y, 0), opening);
      onChange({ ...sched, start: at(next[0]), opening, end: Math.max(at(next[1]), at(next[0]) + 1), floor, expiry: Math.max(at(next[2]), at(next[1]) + 1) });
    },
  };
  const hover = xv => {
    const at = h + xv * DAY;
    const price = at <= sched.start ? sched.opening : at >= sched.expiry ? null : at >= sched.end ? sched.floor : sched.opening + (sched.floor - sched.opening) * (at - sched.start) / (sched.end - sched.start);
    return { body: <><header>{xv <= 0 ? 'Now' : `In ${days(at - h)}`} <span className={s.dim}>· {when(Math.round(at))}</span></header><div><span>Price</span><b>{price == null ? 'Refundable' : `${yLabel(price)} ${unit}`}</b></div></> };
  };
  return <Chart height={260} label="Price schedule" x={{ domain: [0, xMax], format: axisFromNow }} y={{ domain: yd, format: yLabel }} xLimit={[0, Math.max(xMax * 3, 6)]} yLimit={[0, yd[1] * 3]} layers={layers} edit={edit} hover={hover} />;
}
