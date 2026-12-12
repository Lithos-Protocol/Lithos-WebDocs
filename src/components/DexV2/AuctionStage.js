import React from 'react';
import s from './dexv2.module.css';

/** Shared schedule for rollup halvings, linear sales and liquidation targets. */
export default function AuctionStage({ pts, height, color = 'var(--ask)', label, value, unit, tag, note, current }) {
  const w = 280;
  const h = 112;
  const top = 60;
  const x0 = pts[0].x;
  const x1 = pts[pts.length - 1].x;
  const hi = Math.max(...pts.map((p) => p.y)) || 1;
  const X = (x) => 4 + ((x - x0) / (x1 - x0 || 1)) * (w - 8);
  const Y = (y) => h - 8 - (y / hi) * (h - 8 - top);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const nx = Math.min(Math.max(height, x0), x1);
  const i = Math.max(0, pts.findIndex((p) => p.x >= nx));
  const a = pts[Math.max(0, i - 1)];
  const b = pts[i];
  const curY = current ?? a.y + (b.y - a.y) * (nx - a.x) / (b.x - a.x || 1);

  return (
    <div className={s.aucStage} style={{ '--curve-color': color }}>
      <div className={s.aucCurve} style={{ height: h }} aria-hidden="true">
        <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
          <path d={`${d}L${X(x1)},${h}L${X(x0)},${h}Z`} fill={color} opacity=".09" />
          <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
          <line
            x1={X(nx)}
            x2={X(nx)}
            y1={Math.max(2, top - 10)}
            y2={h}
            stroke="#ececf4"
            strokeWidth="1"
            strokeDasharray="2 3"
            opacity=".45"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <i style={{ left: `${(X(nx) / w) * 100}%`, top: Y(curY), background: color }} />
      </div>
      <div className={s.aucStageTop}>
        <div className={s.aucNow}>
          <span>{label}</span>
          <strong>{value}<small>{unit}</small></strong>
        </div>
        <div className={s.aucMeta}>{tag}<small>{note}</small></div>
      </div>
    </div>
  );
}
