/* Editors for everything a contract prices along a line: up to 20 curve points, a two-point
 * APR over time, and falling-price schedules. Each shows APR and price views.
 * Points are added with the Add point button (never by clicking the plot), and the shape can be
 * reflected on its central maturity axis or its central APR axis. */
import React, { useMemo, useState } from 'react';
import Chart, { niceDomain } from './Chart';
import { DAY, YEAR, MAX_POINTS, shapeCurve, moveCurve, resample, fitTo, curveAt, lineAt, priceForYield } from './math';
import { Icon, Seg, Tip } from './ui';
import { pct, num, days, when, axisDays, axisFromNow, unit as durUnit } from './format';
import s from './zc.module.css';

const BID = 'var(--zc-bid)', ASK = 'var(--zc-ask)';
const pricePct = (yBps, d) => 100 / (1 + yBps / 10000 * d / YEAR);
const yieldOfPct = (p, d) => (d > 0 && p > 0 ? (100 / p - 1) * YEAR / d * 10000 : 0);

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
export function CurveEditor({ points, onChange, lo, hi, side = 'offer', market, floor, cap, face, startedFrom, h = 0, readOnly }) {
  const [view, setView] = useState('yield');
  const [sel, setSel] = useState(null);
  const [step, setStep] = useState(25);
  const inBlocks = durUnit() === 'blocks';
  const color = side === 'offer' ? BID : ASK;
  const n = points.length;
  const level = points.length ? points.reduce((a, p) => a + p.y, 0) / points.length : 800;
  const set = (pts, i) => { onChange(pts); setSel(i == null ? null : i); };
  const toX = d => d / DAY, toY = p => (view === 'yield' ? p.y / 100 : pricePct(p.y, p.d));
  const editPts = points.map(p => ({ x: toX(p.d), y: toY(p) }));
  const span = (hi - lo) / DAY;
  const snapX = span > 40 ? 1 : span > 8 ? 0.25 : 1 / 24;
  const fromEdit = pts => pts.map(p => { const d = Math.max(1, Math.round(p.x * DAY)); return { d, y: Math.max(0, Math.round(view === 'yield' ? p.y * 100 : yieldOfPct(p.y, d))) }; });

  const overlays = useMemo(() => {
    const out = [];
    const sample = (fn, k = 60) => Array.from({ length: k + 1 }, (_, i) => { const d = lo + (hi - lo) * i / k; const y = fn(d); return { x: d / DAY, y: y == null ? null : view === 'yield' ? y / 100 : pricePct(y, d) }; });
    if (market?.bidLine) out.push({ type: 'line', key: 'mb', color: BID, width: 1.5, dash: '5 4', opacity: side === 'offer' ? 0.55 : 0.8, points: sample(d => lineAt(market.bidLine, d)) });
    if (market?.askLine) out.push({ type: 'line', key: 'ma', color: ASK, width: 1.5, dash: '5 4', opacity: side === 'window' ? 0.55 : 0.8, points: sample(d => lineAt(market.askLine, d)) });
    if (market?.dots) out.push({ type: 'dots', key: 'md', points: market.dots.filter(q => q.d >= lo && q.d <= hi).map(q => ({ x: q.d / DAY, y: view === 'yield' ? q.yield / 100 : pricePct(q.yield, q.d), r: q.hit ? 5 : 3.2, color: q.hit ? 'var(--zc-paper)' : ASK, opacity: q.hit ? 1 : 0.55, stroke: q.hit ? ASK : undefined })) });
    // One curve only: the effective curve the contract reads (points, then the floor or cap).
    const curve = sample(d => { const c = curveAt(points, d); if (c == null) return null; return side === 'offer' ? Math.max(floor ?? 0, c) : Math.min(cap ?? Infinity, c); }, 120);
    if (floor != null && side === 'offer') out.push({ type: 'line', key: 'floor', color: BID, width: 1.25, dash: '2 3', opacity: 0.7, points: sample(() => floor, 30) });
    if (cap != null && side === 'window') out.push({ type: 'line', key: 'cap', color: ASK, width: 1.25, dash: '2 3', opacity: 0.7, points: sample(() => cap, 30) });
    out.push({ type: 'line', key: 'eff', color, width: 2.5, points: curve });
    return out;
  }, [points, lo, hi, view, market, floor, cap, side]);

  const ys = [...overlays.flatMap(L => (L.points || []).map(p => p.y)), ...editPts.map(p => p.y)].filter(Number.isFinite);
  const yd = view === 'yield' ? niceDomain(ys, 0.14, true) : niceDomain(ys, 0.08);
  const hover = xv => {
    const d = Math.round(xv * DAY), mine = curveAt(points, d);
    const eff = mine == null ? null : side === 'offer' ? Math.max(floor ?? 0, mine) : Math.min(cap ?? Infinity, mine);
    const mb = market?.bidLine ? lineAt(market.bidLine, d) : null, ma = market?.askLine ? lineAt(market.askLine, d) : null;
    return { marks: [{ y: eff == null ? null : view === 'yield' ? eff / 100 : pricePct(eff, d), color }],
      body: <><header>{days(d)} to maturity <span className={s.dim}>· {when(d + h)}</span></header>
        <div><span>{side === 'offer' ? 'You require' : 'You pay up to'}</span><b className={side === 'offer' ? s.bid : s.ask}>{pct(eff)}</b></div>
        <div><span>Price</span><b>{eff == null ? '—' : `${num(pricePct(eff, d), 2)}%`}</b></div>
        {face ? <div><span>{side === 'offer' ? 'Pays for 100 face' : 'You receive'}</span><b>{eff == null ? '—' : num(priceForYield(face, eff, d), 2)}</b></div> : null}
        {mb != null && <div><span>Best bid</span><b className={s.bid}>{pct(mb)}</b></div>}
        {ma != null && <div><span>Best ask</span><b className={s.ask}>{pct(ma)}</b></div>}</> };
  };

  const shape = k => set(shapeCurve(k, Math.max(50, Math.round(level)), Math.max(2, n), lo, hi));
  const move = k => set(moveCurve(points, k, step), sel);
  const count = k => set(resample(points.length ? points : shapeCurve('flat', 800, 2, lo, hi), Math.min(MAX_POINTS, Math.max(2, k))));
  const fit = (line, off) => { const f = fitTo(line, Math.max(2, n), lo, hi, off); if (f) set(f); };
  const add = () => { const r = insertPoint(points, sel, lo, hi); if (r) set(r.pts, r.at); };
  const remove = () => { if (sel == null || n <= 2) return; set(points.filter((_, j) => j !== sel), Math.min(sel, n - 2)); };
  const edit = readOnly ? { points: editPts, color, lockX: true, lockY: true, onChange: () => {} } : { points: editPts, color, selected: sel, onSelect: setSel, onChange: (pts, i) => set(fromEdit(pts), i),
    minGap: snapX, snapX, snapY: 0.01, keyX: snapX, keyY: view === 'yield' ? 0.01 : 0.05, xBounds: [lo / DAY, hi / DAY],
    yBounds: view === 'yield' ? [0, 200] : [10, 100], remove: true, min: 2, max: MAX_POINTS,
    ariaLabel: (p, i) => `Point ${i + 1}: ${axisDays(p.x)}, ${view === 'yield' ? `${num(p.y, 2)}% APR` : `price ${num(p.y, 2)}%`}` };
  const yFmt = v => `${num(v, 1, 0)}%`;
  const viewSeg = <Seg size="sm" label="Curve view" value={view} onChange={setView} options={[['yield', 'APR'], ['price', 'Price']]} />;

  if (readOnly) return <div className={s.editor}><div className={s.editorBar}>{viewSeg}<span className={s.dim}>{n} points</span></div><Chart height={280} label="Curve" x={{ domain: [lo / DAY, hi / DAY], format: axisDays }} y={{ domain: yd, format: yFmt }} layers={overlays} edit={edit} hover={hover} /></div>;
  return <div className={s.editor}>
    <div className={s.editorBar}>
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
        {side === 'offer' ? <><button className={s.preset} onClick={() => fit(market.bidLine, 0)} title="Match the best bid: wait in line with other lenders">Join bids</button><button className={s.preset} onClick={() => fit(market.askLine, -1)} title="Require what borrowers already pay: fills the asks on the line now">Hit asks</button></>
          : <><button className={s.preset} onClick={() => fit(market.askLine, 0)} title="Match the best ask">Join asks</button><button className={s.preset} onClick={() => fit(market.bidLine, 1)} title="Pay what lenders already require: fills now">Hit bids</button></>}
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
    <Chart height={300} label="Curve editor" x={{ domain: [lo / DAY, hi / DAY], format: axisDays }} y={{ domain: yd, format: yFmt }} layers={overlays} edit={edit} hover={hover} />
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
export function TimeEditor({ tp, onChange, h, end, dAt, face, floor, bidAt, color = ASK, label = 'yield', readOnly }) {
  const [view, setView] = useState('yield');
  const span = Math.max(1, end - h);
  // Price is shown as a percent of face everywhere, like the curve editor and the bond page.
  const toY = (yBps, at) => (view === 'yield' ? yBps / 100 : priceForYield(face, yBps, dAt(at)) / face * 100);
  const pts = [{ x: 0, y: toY(tp.y0, h) }, { x: (tp.h1 - h) / DAY, y: toY(tp.y1, tp.h1) }];
  const layers = useMemo(() => {
    const k = 60, out = [];
    const xs = Array.from({ length: k + 1 }, (_, i) => h + span * i / k);
    const mine = xs.map(at => { const yv = tp.y0 + (tp.y1 - tp.y0) * (Math.min(Math.max(at, tp.h0), tp.h1) - tp.h0) / Math.max(1, tp.h1 - tp.h0); return { at, yv }; });
    const eff = mine.map(({ at, yv }) => {
      const d = dAt(at); if (!(d > 0)) return { x: (at - h) / DAY, y: null };
      const price = Math.max(floor || 0, priceForYield(face, yv, d));
      return { x: (at - h) / DAY, y: view === 'yield' ? (face / price - 1) * YEAR / d * 100 : price / face * 100 };
    });
    if (bidAt) {
      const bids = xs.map(at => { const b = bidAt(at); const d = dAt(at); return { x: (at - h) / DAY, y: b == null ? null : view === 'yield' ? b / 100 : priceForYield(face, b, d) / face * 100 }; });
      out.push({ type: 'line', key: 'bid', color: BID, width: 1.6, dash: '5 4', points: bids });
      out.push(view === 'yield' ? { type: 'cross', key: 'x', upper: eff, lower: bids, color: BID, opacity: 0.14 } : { type: 'cross', key: 'x', upper: bids, lower: eff, color: BID, opacity: 0.14 });
    }
    // The solid line is what a buyer actually gets: the quoted path, held up by the price floor.
    // Only where the floor binds does the quoted path show, faint and dashed, under the handles.
    const quoted = mine.map(({ at, yv }) => ({ x: (at - h) / DAY, y: toY(yv, at) }));
    if (floor && quoted.some((q, i) => eff[i].y != null && Math.abs(q.y - eff[i].y) > (view === 'yield' ? 0.005 : 0.01))) out.push({ type: 'line', key: 'quoted', color, width: 1.3, dash: '3 4', opacity: 0.5, points: quoted });
    out.push({ type: 'line', key: 'eff', color, width: 2.5, points: eff });
    return out;
  }, [tp, h, end, view, face, floor, bidAt]);
  const ys = layers.flatMap(L => (L.points || L.upper || []).map(p => p.y)).concat(pts.map(p => p.y)).filter(Number.isFinite);
  const yd = niceDomain(ys, 0.15, view === 'yield');
  const edit = {
    points: pts, color, lockX: i => readOnly || i === 0, lockY: () => !!readOnly, minGap: span / DAY / 200, snapX: span > 2 * DAY ? 1 / 24 : 1 / 720, snapY: 0.01, keyY: 0.05, xBounds: [0, span / DAY],
    onChange: next => {
      const conv = (p, at) => (view === 'yield' ? Math.round(p.y * 100) : Math.round(yieldOfPct(p.y, dAt(at))));
      const h1 = Math.max(h + 1, Math.round(h + next[1].x * DAY));
      onChange({ h0: h, y0: Math.max(0, conv(next[0], h)), h1, y1: Math.max(0, conv(next[1], h1)) });
    },
    tags: ['now', tp.h1 >= end ? 'expiry' : days(tp.h1 - h)],
  };
  const hover = xv => {
    const at = h + xv * DAY, d = dAt(at);
    const yv = tp.y0 + (tp.y1 - tp.y0) * (Math.min(Math.max(at, tp.h0), tp.h1) - tp.h0) / Math.max(1, tp.h1 - tp.h0);
    const price = Math.max(floor || 0, priceForYield(face, yv, d)), b = bidAt ? bidAt(at) : null;
    return { body: <><header>Filled in {days(Math.max(1, at - h))} <span className={s.dim}>· {when(Math.round(at))}</span></header><div><span>{label === 'sell' ? 'Buyer earns' : 'You pay'}</span><b className={s.ask}>{pct((face / price - 1) * YEAR / d * 10000)}</b></div><div><span>Price</span><b>{num(price / face * 100, 2)}% of face</b></div><div><span>You receive</span><b>{num(price, 2)}</b></div>{b != null && <div><span>Best bid</span><b className={s.bid}>{pct(b)}</b></div>}</> };
  };
  return <div className={s.editor}>
    <div className={s.editorBar}>
      <Seg size="sm" label="View" value={view} onChange={setView} options={[['yield', 'APR'], ['price', 'Price']]} />
      <span className={s.spacer} />
      {!readOnly && <div className={s.presetGroup}><span>Path</span>
        <button className={s.preset} onClick={() => onChange({ ...tp, y1: tp.y0 })}><Glyph name="flat" />Fixed</button>
        <button className={s.preset} onClick={() => onChange({ ...tp, y1: tp.y0 + 100 })}><Glyph name="bearSteep" />Rising</button>
        <button className={s.preset} onClick={() => onChange({ ...tp, y1: Math.max(0, tp.y0 - 100) })}><Glyph name="bullFlat" />Falling</button>
        <button className={s.preset} onClick={() => onChange({ ...tp, y0: tp.y1, y1: tp.y0 })} title="Reflect on the central APR axis: swap the start and end APR" aria-label="Reflect the path"><Icon name="flipV" size={15} /></button>
      </div>}
    </div>
    <Chart height={260} label="APR over time" x={{ domain: [0, span / DAY], format: axisFromNow }} y={{ domain: yd, format: v => `${num(v, view === 'yield' ? 1 : 2, 0)}%` }} layers={layers} edit={edit} hover={hover} />
    {!readOnly && <div className={s.hintLine}><span>Drag the end point: up or down for the APR, sideways for when it gets there</span>{floor ? <span>Dashed: the quoted path where the price floor overrides it</span> : null}{bidAt && <span><i style={{ display: 'inline-block', width: 10, height: 10, background: 'rgba(137,217,187,.3)', borderRadius: 2, marginRight: 6, verticalAlign: -1 }} />Fills where the best bid is met</span>}</div>}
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
