import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api';
import { Icon, PairIcons, Seg } from './ui';
import {
  decimalsOf,
  findShortestPoolPath,
  fmtApr,
  fmtCompact,
  fmtPct,
  fmtPrice,
  poolApr,
  poolFees,
  poolLiquidityErg,
  poolSpotPrice,
  shortId,
  toNum,
} from './math';
import s from './dexv2.module.css';

const H = 292;
const PAD = { top: 18, right: 66, bottom: 28, left: 4 };
const RANGES = ['1D', '1W', '1M', '3M'];

function timeLabel(t, range) {
  const d = new Date(t);
  if (range === '1D') return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function hoverLabel(t, range) {
  const d = new Date(t);
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (range === '3M') return day;
  return `${day}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

function ticks(lo, hi) {
  const span = hi - lo || hi || 1;
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => m >= raw) ?? raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
  return out;
}

/**
 * Live Price / Liquidity / Fees chart backed by `GET /dex/v2/pools/{poolId}/price/history`.
 * Supports single pools, composite multi-hop pairs (combining hop histories), invert, hover
 * crosshair, and an optional CL price range band overlay (`rangeBand: { min, max }`).
 */
export default function PriceChart({
  base,
  quote: quoteTok,
  pool: explicitPool,
  st,
  onInvert,
  showMetrics = false,
  rangeBand = null,
}) {
  const [range, setRange] = useState('1D');
  const [metric, setMetric] = useState('price'); // 'price' | 'liquidity' | 'fees'
  const [hover, setHover] = useState(null);
  const [width, setWidth] = useState(0);
  const [series, setSeries] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const box = useRef(null);

  useEffect(() => {
    if (!box.current) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const routePools = useMemo(() => {
    if (explicitPool) return [explicitPool];
    return findShortestPoolPath(st.pools, base, quoteTok);
  }, [explicitPool, st.pools, base, quoteTok]);

  const noRoute = !routePools || routePools.length === 0;
  const routeKey = routePools ? routePools.map((p) => `${p.poolId}:${p.poolBoxId}`).join('|') : '';

  useEffect(() => {
    if (noRoute) {
      setSeries(null);
      setErr(null);
      return undefined;
    }
    let alive = true;
    setLoading(true);

    Promise.all(routePools.map((p) => api.getPoolPriceHistory(p.poolId, { range })))
      .then((results) => {
        if (!alive) return;
        const firstHist = results[0]?.history || [];
        if (!firstHist.length) {
          setSeries([]);
          setErr(null);
          return;
        }
        // Build composite price series walking from `base` -> `quoteTok` across routePools
        const len = Math.min(...results.map((r) => (r?.history || []).length));
        const pts = [];
        for (let i = 0; i < len; i++) {
          let curAsset = base;
          let price = 1;
          let liqErg = Infinity;
          let feesErg = 0;
          let ts = results[0].history[i].timestamp;
          let h = results[0].history[i].height;
          for (let k = 0; k < routePools.length; k++) {
            const p = routePools[k];
            const pt = results[k].history[results[k].history.length - len + i];
            const rawP = Number(pt?.price || 0);
            if (p.tokenX === curAsset) {
              price *= rawP;
              curAsset = p.tokenY;
            } else {
              price *= rawP > 0 ? 1 / rawP : 0;
              curAsset = p.tokenX;
            }
            // The client reports raw X; the pools' midpoints value X in ERG
            const xTok = st.tokens[p.tokenX];
            const xErg = xTok?.erg || 0;
            const l = toNum(pt?.liquidityX || 0, decimalsOf(xTok)) * xErg;
            if (l < liqErg) liqErg = l;
            feesErg += toNum(pt?.feesX || 0, decimalsOf(xTok)) * xErg;
            ts = pt?.timestamp || ts;
            h = pt?.height || h;
          }
          pts.push({ t: ts, h, price, liquidity: Number.isFinite(liqErg) ? liqErg : 0, fees: feesErg });
        }
        setSeries(pts);
        setErr(null);
      })
      .catch((e) => {
        if (!alive) return;
        // A pool the collector does not read, or has not read yet, shows its live spot alone
        if ((e?.status === 404 || e?.status === 503) && routePools.length === 1) {
          const p = routePools[0];
          const sp = poolSpotPrice(p, st.tokens);
          const oriented = p.tokenX === base ? sp : sp > 0 ? 1 / sp : 0;
          const liq = poolLiquidityErg(p, st.tokens);
          const now = Date.now();
          setSeries([
            { t: now - 3600_000, h: st.height - 30, price: oriented, liquidity: liq, fees: 0 },
            { t: now, h: st.height, price: oriented, liquidity: liq, fees: 0 },
          ]);
          setErr(
            e?.status === 503
              ? 'The client is still reading this pool. Showing the live spot.'
              : 'History is kept for the hub and the deepest pools only. Showing the live spot.',
          );
        } else {
          setSeries(null);
          setErr(e?.message || 'Could not load chart data.');
        }
      })
      .finally(() => alive && setLoading(false));

    return () => {
      alive = false;
    };
  }, [routeKey, base, quoteTok, range, noRoute]);

  const valueOf = (pt) => (metric === 'liquidity' ? pt.liquidity : metric === 'fees' ? pt.fees : pt.price);

  const geo = useMemo(() => {
    if (!series || series.length < 2 || width < 50) return null;
    const vals = series.map(valueOf);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (metric === 'price' && rangeBand && rangeBand.min > 0 && rangeBand.max > rangeBand.min) {
      lo = Math.min(lo, rangeBand.min * 0.96);
      hi = Math.max(hi, rangeBand.max * 1.04);
    }
    const padY = (hi - lo) * 0.14 || hi * 0.02 || 1;
    lo = Math.max(0, lo - padY);
    hi += padY;
    const iw = width - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const x = (i) => PAD.left + (i / (series.length - 1)) * iw;
    const y = (v) => PAD.top + (1 - (v - lo) / (hi - lo || 1)) * ih;
    const line = series.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(valueOf(d)).toFixed(1)}`).join('');
    const area = `${line}L${x(series.length - 1).toFixed(1)},${H - PAD.bottom}L${x(0).toFixed(1)},${H - PAD.bottom}Z`;
    const xt = [0.08, 0.36, 0.64, 0.92].map((f) => Math.round(f * (series.length - 1)));
    return { x, y, line, area, yt: ticks(lo, hi), xt, iw, lo, hi };
  }, [series, width, metric, rangeBand?.min, rangeBand?.max]);

  const stats = useMemo(() => {
    if (noRoute) return null;
    const liqs = routePools.map((p) => poolLiquidityErg(p, st.tokens));
    const vols = routePools.map((p) => toNum(p.volume24hErg || 0, 9));
    const fees24 = routePools.map((p) => toNum(p.fees24hErg || 0, 9));
    const f = poolFees(routePools[0]);
    const apr = routePools.length === 1 ? poolApr(routePools[0], st.tokens) : null;
    return {
      hops: routePools.length,
      liquidityErg: Math.min(...liqs),
      volumeErg: Math.min(...vols),
      fees24Erg: fees24[0] || 0,
      apr,
      protectedBps: f.protectedBps,
      publicBps: f.publicBps,
    };
  }, [noRoute, routePools, st.tokens]);

  const tokA = st.tokens?.[base] ?? { tokenId: base, ticker: shortId(base, 4, 2) };
  const tokB = st.tokens?.[quoteTok] ?? { tokenId: quoteTok, ticker: shortId(quoteTok, 4, 2) };

  const last = series?.[series.length - 1];
  const first = series?.[0];
  const shown = hover != null && series?.[hover] ? series[hover] : last;
  const shownVal = shown ? valueOf(shown) : null;
  const firstVal = first ? valueOf(first) : null;
  const change = shownVal != null && firstVal > 0 ? shownVal / firstVal - 1 : 0;
  const up = change >= 0;

  const onMove = (e) => {
    if (!geo || !series) return;
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - r.left - PAD.left) / geo.iw;
    setHover(Math.max(0, Math.min(series.length - 1, Math.round(f * (series.length - 1)))));
  };

  const unitLabel = metric === 'price' ? tokB.ticker : 'ERG';
  const fmtHeadVal = (v) => (metric === 'price' ? fmtPrice(v) : fmtCompact(v));

  return (
    <section className={s.chartPanel} aria-label="Pool chart">
      <div className={s.chartHead}>
        <div className={s.chartTopRow}>
          <div className={s.pairTitle}>
            <PairIcons a={base} b={quoteTok} tickerA={tokA.ticker} tickerB={tokB.ticker} size={24} />
            <strong>
              {tokA.ticker} <span>/</span> {tokB.ticker}
            </strong>
            {onInvert && (
              <button
                type="button"
                className={s.invert}
                onClick={onInvert}
                title="Invert the price"
                aria-label="Invert the price"
              >
                <Icon name="swapH" size={14} />
              </button>
            )}
          </div>

          <div className={s.chartControls}>
            {showMetrics && (
              <Seg
                label="Chart metric"
                options={[
                  ['price', 'Price'],
                  ['liquidity', 'Liquidity'],
                  ['fees', 'Fees'],
                ]}
                value={metric}
                onChange={setMetric}
              />
            )}
            <Seg
              label="Range"
              options={RANGES.map((r) => [r, r])}
              value={range}
              onChange={setRange}
              className={s.rangeSeg}
            />
          </div>
        </div>

        {noRoute ? (
          <div className={s.priceRow}>
            <span className={s.priceNone}>No V2 pool prices this pair</span>
          </div>
        ) : (
          <div className={s.priceRow}>
            <span className={s.priceBig}>{shownVal != null ? fmtHeadVal(shownVal) : '—'}</span>
            <span className={s.priceUnit}>{unitLabel}</span>
            {shownVal != null && metric !== 'fees' && (
              <span className={`${s.change} ${up ? s.up : s.down}`}>
                {up ? '+' : ''}
                {fmtPct(change)}
              </span>
            )}
            <span className={s.priceWhen}>
              {hover != null && shown
                ? hoverLabel(shown.t, range)
                : `past ${range === '1D' ? 'day' : range === '1W' ? 'week' : range === '1M' ? 'month' : '3 months'}`}
            </span>
          </div>
        )}
      </div>

      {err && <div className={s.chartNote}>{err}</div>}

      <div className={s.chartBody} ref={box}>
        {noRoute ? (
          <div className={s.chartEmpty}>
            <Icon name="chart" size={22} />
            <span>Pick a pair with a V2 route to see its price.</span>
          </div>
        ) : geo ? (
          <svg
            width={width}
            height={H}
            className={s.chartSvg}
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
            role="img"
            aria-label={`${tokA.ticker} / ${tokB.ticker} ${metric} chart`}
          >
            <defs>
              <linearGradient id="dxFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={metric === 'fees' ? '#89d9bb' : '#b7a6fa'} stopOpacity=".26" />
                <stop offset=".55" stopColor={metric === 'fees' ? '#89d9bb' : '#b7a6fa'} stopOpacity=".07" />
                <stop offset="1" stopColor={metric === 'fees' ? '#89d9bb' : '#b7a6fa'} stopOpacity="0" />
              </linearGradient>
              <linearGradient id="dxLine" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor={metric === 'fees' ? '#6cc7a6' : '#9d8ae6'} />
                <stop offset=".7" stopColor={metric === 'fees' ? '#89d9bb' : '#c3b5ff'} />
                <stop offset="1" stopColor={metric === 'fees' ? '#b8f0db' : '#d8ceff'} />
              </linearGradient>
            </defs>

            {metric === 'price' && rangeBand && rangeBand.min > 0 && rangeBand.max > rangeBand.min && (
              <g>
                <rect
                  x={PAD.left}
                  width={geo.iw}
                  y={Math.max(PAD.top, geo.y(rangeBand.max))}
                  height={Math.max(2, Math.min(H - PAD.bottom, geo.y(rangeBand.min)) - Math.max(PAD.top, geo.y(rangeBand.max)))}
                  fill="rgba(137, 217, 187, .09)"
                />
                <line
                  x1={PAD.left}
                  x2={PAD.left + geo.iw}
                  y1={geo.y(rangeBand.max)}
                  y2={geo.y(rangeBand.max)}
                  stroke="rgba(137, 217, 187, .65)"
                  strokeDasharray="4 4"
                />
                <line
                  x1={PAD.left}
                  x2={PAD.left + geo.iw}
                  y1={geo.y(rangeBand.min)}
                  y2={geo.y(rangeBand.min)}
                  stroke="rgba(137, 217, 187, .65)"
                  strokeDasharray="4 4"
                />
              </g>
            )}

            {geo.yt.map((v) => (
              <g key={v}>
                <line x1={PAD.left} x2={width - PAD.right + 6} y1={geo.y(v)} y2={geo.y(v)} className={s.gridLine} />
                <text x={width - 4} y={geo.y(v) + 3.5} textAnchor="end" className={s.axisText}>
                  {metric === 'price' ? fmtPrice(v) : fmtCompact(v)}
                </text>
              </g>
            ))}
            {geo.xt.map((i) => (
              <text key={i} x={geo.x(i)} y={H - 8} textAnchor="middle" className={s.axisText}>
                {timeLabel(series[i].t, range)}
              </text>
            ))}
            <g key={`${base}${quoteTok}${range}${metric}`} className={s.plot}>
              <path d={geo.area} fill="url(#dxFill)" />
              <path d={geo.line} fill="none" stroke="url(#dxLine)" strokeWidth="1.7" strokeLinejoin="round" className={s.priceLine} />
            </g>
            {hover != null && series[hover] ? (
              <g className={s.cross}>
                <line x1={geo.x(hover)} x2={geo.x(hover)} y1={PAD.top - 6} y2={H - PAD.bottom} />
                <circle cx={geo.x(hover)} cy={geo.y(valueOf(series[hover]))} r="9" className={s.dotHalo} />
                <circle cx={geo.x(hover)} cy={geo.y(valueOf(series[hover]))} r="4" className={s.dot} />
              </g>
            ) : (
              last && (
                <g>
                  <circle cx={geo.x(series.length - 1)} cy={geo.y(valueOf(last))} r="10" className={s.dotHalo} />
                  <circle cx={geo.x(series.length - 1)} cy={geo.y(valueOf(last))} r="3.6" className={s.dot} />
                </g>
              )
            )}
          </svg>
        ) : (
          <div className={s.chartSkeleton} style={{ height: H }}>
            {loading ? '' : ''}
          </div>
        )}
      </div>

      {stats && (
        <div className={s.chartFoot}>
          <span>
            <small>{stats.hops > 1 ? 'Thinnest hop' : 'Liquidity'}</small>
            {fmtCompact(stats.liquidityErg)} ERG
          </span>
          <span>
            <small>24h volume</small>
            {fmtCompact(stats.volumeErg)} ERG
          </span>
          {showMetrics && stats.fees24Erg > 0 && (
            <span>
              <small>24h fees</small>
              {fmtCompact(stats.fees24Erg)} ERG
            </span>
          )}
          {stats.apr != null && (
            <span title="Annualized 24h pool fees divided by active liquidity">
              <small>Est. APR</small>
              <b className={s.good}>{fmtApr(stats.apr)}</b>
            </span>
          )}
          <span>
            <small>Pool fee</small>
            {fmtPct(stats.protectedBps / 10000)} protected · {fmtPct(stats.publicBps / 10000, 0)} public
          </span>
          {stats.hops > 1 && (
            <span>
              <small>Route</small>
              {stats.hops} hops · settled atomically
            </span>
          )}
        </div>
      )}
    </section>
  );
}
