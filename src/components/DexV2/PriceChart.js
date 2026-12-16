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
 * Live Price / Volume / Liquidity / Fees chart backed by `GET /dex/v2/pools/{poolId}/price/history`.
 * Supports single pools, composite multi-hop pairs (combining hop histories), invert, hover
 * crosshair, an optional CL price range band overlay (`rangeBand: { min, max }`), and an
 * optional limit-order target line (`limitPrice`).
 */
export default function PriceChart({
  base,
  quote: quoteTok,
  pool: explicitPool,
  st,
  onInvert,
  showMetrics = false,
  rangeBand = null,
  limitPrice = null,
  headerAction = null,
}) {
  const [range, setRange] = useState('1D');
  const [metric, setMetric] = useState('price'); // 'price' | 'volume' | 'liquidity' | 'fees'
  const [hover, setHover] = useState(null);
  const [width, setWidth] = useState(0);
  const [series, setSeries] = useState(null);
  const [partial, setPartial] = useState(false);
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
          let volErg = 0;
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
            volErg += toNum(pt?.volumeX || 0, decimalsOf(xTok)) * xErg;
            feesErg += toNum(pt?.feesX || 0, decimalsOf(xTok)) * xErg;
            ts = pt?.timestamp || ts;
            h = pt?.height || h;
          }
          pts.push({ t: ts, h, price, volume: volErg, liquidity: Number.isFinite(liqErg) ? liqErg : 0, fees: feesErg });
        }
        setSeries(pts);
        setPartial(results.some((r) => !!r?.partial));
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
            { t: now - 3600_000, h: st.height - 30, price: oriented, volume: 0, liquidity: liq, fees: 0 },
            { t: now, h: st.height, price: oriented, volume: 0, liquidity: liq, fees: 0 },
          ]);
          setPartial(false);
          setErr(
            e?.status === 503
              ? 'The client is still reading this pool. Showing the live spot.'
              : 'History is kept for the hub and the deepest pools only. Showing the live spot.',
          );
        } else {
          setSeries(null);
          setPartial(false);
          setErr(e?.message || 'Could not load chart data.');
        }
      })
      .finally(() => alive && setLoading(false));

    return () => {
      alive = false;
    };
  }, [routeKey, base, quoteTok, range, noRoute]);

  const valueOf = (pt) =>
    metric === 'liquidity' ? pt.liquidity : metric === 'volume' ? pt.volume : metric === 'fees' ? pt.fees : pt.price;

  const geo = useMemo(() => {
    if (!series || series.length < 2 || width < 50) return null;
    const vals = series.map(valueOf);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (metric === 'price' && rangeBand && rangeBand.min > 0 && rangeBand.max > rangeBand.min) {
      lo = Math.min(lo, rangeBand.min * 0.96);
      hi = Math.max(hi, rangeBand.max * 1.04);
    }
    const showLimit = metric === 'price' && limitPrice > 0 && Number.isFinite(limitPrice);
    // Keep the chart readable if the user types an extreme limit price far away from spot
    const limitInBounds = showLimit && limitPrice <= hi * 3 && limitPrice >= lo * 0.25;
    if (limitInBounds) {
      lo = Math.min(lo, limitPrice * 0.98);
      hi = Math.max(hi, limitPrice * 1.02);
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
    const fractions = iw < 280 ? [0.14, 0.5, 0.86] : [0.08, 0.36, 0.64, 0.92];
    const xt = [...new Set(fractions.map((f) => Math.round(f * (series.length - 1))))];
    return { x, y, line, area, yt: ticks(lo, hi), xt, iw, lo, hi, limitY: showLimit ? Math.max(PAD.top, Math.min(H - PAD.bottom, y(limitPrice))) : null, limitClamped: showLimit && !limitInBounds };
  }, [series, width, metric, rangeBand?.min, rangeBand?.max, limitPrice]);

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

  useEffect(() => setHover(null), [base, quoteTok, range, metric]);

  const inspectPoint = (e) => {
    const end = series.length - 1;
    const at = hover ?? end;
    const targets = { ArrowLeft: at - 1, ArrowRight: at + 1, ArrowDown: at - 1, ArrowUp: at + 1, Home: 0, End: end };
    if (e.key === 'Escape') setHover(null);
    if (!Object.hasOwn(targets, e.key)) return;
    e.preventDefault();
    setHover(Math.max(0, Math.min(end, targets[e.key])));
  };

  const onMove = (e) => {
    if (!geo || !series) return;
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - r.left - PAD.left) / geo.iw;
    setHover(Math.max(0, Math.min(series.length - 1, Math.round(f * (series.length - 1)))));
  };

  const unitLabel = metric === 'price' ? tokB.ticker : 'ERG';
  const fmtHeadVal = (v) => (metric === 'price' ? fmtPrice(v) : fmtCompact(v));
  const cursorLabel = shown ? fmtHeadVal(shownVal) : '';
  const labelWidth = Math.max(PAD.right, cursorLabel.length * 7 + 12);

  return (
    <section className={s.chartPanel} aria-label="Pool chart">
      <div className={s.chartHead}>
        <div className={s.chartTopRow}>
          <div className={s.pairTitle}>
            <PairIcons a={base} b={quoteTok} tickerA={tokA.ticker} tickerB={tokB.ticker} size={29} />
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
            {headerAction}
            {showMetrics && (
              <Seg
                label="Chart metric"
                options={[
                  ['price', 'Price'],
                  ['volume', 'Volume'],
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
            <span className={s.priceNone}>{st.connected ? 'No route for this pair' : 'Waiting for pool data'}</span>
          </div>
        ) : (
          <div className={s.priceRow}>
            <span className={s.priceBig}>{shownVal != null ? fmtHeadVal(shownVal) : '—'}</span>
            <span className={s.priceUnit}>{unitLabel}</span>
            {shownVal != null && metric !== 'fees' && metric !== 'volume' && (
              <span className={`${s.change} ${up ? s.up : s.down}`}>
                {up ? '+' : ''}
                {fmtPct(change)}
              </span>
            )}
            <span className={s.priceWhen}>
              {hover != null && shown
                ? hoverLabel(shown.t, range)
                : `past ${range === '1D' ? 'day' : range === '1W' ? 'week' : range === '1M' ? 'month' : '3 months'}${partial ? ' (partial)' : ''}`}
            </span>
          </div>
        )}
      </div>

      {err && <div className={s.chartNote}>{err}</div>}

      <div className={s.chartBody} ref={box}>
        {noRoute ? (
          <div className={s.chartEmpty}>
            <Icon name="chart" size={22} />
            <span>{st.connected ? 'Choose another token to see a price.' : 'Connect to Lithos Client to load prices.'}</span>
          </div>
        ) : geo ? (
          <svg
            width={width}
            height={H}
            className={s.chartSvg}
            onPointerDown={onMove}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onPointerCancel={() => setHover(null)}
            onBlur={() => setHover(null)}
            onKeyDown={inspectPoint}
            tabIndex={0}
            role="slider"
            aria-valuemin={0}
            aria-valuemax={series.length - 1}
            aria-valuenow={hover != null && series[hover] ? hover : series.length - 1}
            aria-valuetext={`${hoverLabel(shown.t, range)}, ${fmtHeadVal(shownVal)} ${unitLabel}`}
            aria-label={`${tokA.ticker} / ${tokB.ticker} ${metric} chart`}
          >
            <defs>
              <linearGradient id="dxFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={metric === 'fees' ? '#89d9bb' : '#b7a6fa'} stopOpacity=".31" />
                <stop offset=".58" stopColor={metric === 'fees' ? '#89d9bb' : '#8286f6'} stopOpacity=".10" />
                <stop offset="1" stopColor={metric === 'fees' ? '#89d9bb' : '#b7a6fa'} stopOpacity="0" />
              </linearGradient>
              <linearGradient id="dxLine" x1="0" x2="1" y1="0" y2="0">
                <stop offset="0" stopColor={metric === 'fees' ? '#6cc7a6' : '#aa91fc'} />
                <stop offset=".55" stopColor={metric === 'fees' ? '#89d9bb' : '#c9baff'} />
                <stop offset="1" stopColor={metric === 'fees' ? '#b8f0db' : '#83d6ff'} />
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

            {metric === 'price' && geo.limitY != null && (
              <g>
                <line
                  x1={PAD.left}
                  x2={PAD.left + geo.iw}
                  y1={geo.limitY}
                  y2={geo.limitY}
                  stroke="#5ab8ff"
                  strokeWidth="1.4"
                  strokeDasharray="5 4"
                  opacity=".85"
                />
                <rect
                  x={PAD.left + 4}
                  y={Math.max(PAD.top, geo.limitY - 19)}
                  width={Math.min(geo.iw - 8, 128)}
                  height="16"
                  rx="4"
                  fill="rgba(16, 24, 38, .92)"
                  stroke="rgba(90, 184, 255, .45)"
                />
                <text
                  x={PAD.left + 10}
                  y={Math.max(PAD.top, geo.limitY - 19) + 11.5}
                  fill="#a8d8ff"
                  fontSize="10"
                  fontWeight="600"
                  fontFamily="'Inter', sans-serif"
                >
                  Limit {fmtPrice(limitPrice)}{geo.limitClamped ? ' ↗' : ''}
                </text>
              </g>
            )}

            {geo.yt.map((v) => (
              <g key={v}>
                <line x1={PAD.left} x2={width - PAD.right + 6} y1={geo.y(v)} y2={geo.y(v)} className={s.gridLine} />
                {!(hover != null && series[hover] && Math.abs(geo.y(v) - geo.y(shownVal)) < 19) && (
                  <text x={width - 4} y={geo.y(v) + 3.5} textAnchor="end" className={s.axisText}>
                    {fmtHeadVal(v)}
                  </text>
                )}
              </g>
            ))}
            {geo.xt.map((i) => (
              <text key={i} x={Math.max(26, geo.x(i))} y={H - 8} textAnchor="middle" className={s.axisText}>
                {timeLabel(series[i].t, range)}
              </text>
            ))}
            <g key={`${base}${quoteTok}${range}${metric}`} className={s.plot}>
              <path d={geo.area} fill="url(#dxFill)" />
              <path d={geo.line} fill="none" stroke="url(#dxLine)" strokeWidth="2" strokeLinejoin="round" className={s.priceLine} />
            </g>
            {hover != null && series[hover] ? (
              <g className={s.cross}>
                <line x1={geo.x(hover)} x2={geo.x(hover)} y1={PAD.top - 6} y2={H - PAD.bottom} />
                <line x1={geo.x(hover)} x2={width - PAD.right} y1={geo.y(shownVal)} y2={geo.y(shownVal)} />
                <g transform={`translate(${width - labelWidth}, ${geo.y(shownVal)})`}>
                  <rect width={labelWidth} y="-11" height="22" rx="6" fill="#272d49" stroke="#6e729e" />
                  <text x={labelWidth / 2} y="4" textAnchor="middle" fontSize="11" fill="#eee9ff">{cursorLabel}</text>
                </g>
                <circle cx={geo.x(hover)} cy={geo.y(valueOf(series[hover]))} r="9" className={s.dotHalo} />
                <circle cx={geo.x(hover)} cy={geo.y(valueOf(series[hover]))} r="4" className={s.dot} />
              </g>
            ) : (
              last && (
                <g className={s.latest}>
                  <circle cx={geo.x(series.length - 1)} cy={geo.y(valueOf(last))} r="10" className={s.dotHalo} />
                  <circle cx={geo.x(series.length - 1)} cy={geo.y(valueOf(last))} r="3.6" className={s.dot} />
                </g>
              )
            )}
          </svg>
        ) : (
          <div className={`${s.chartEmpty} ${s.chartSkeleton}`} style={{ height: H }}>
            {!loading && !err && 'Waiting for more price history'}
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
            <small>{explicitPool ? 'Pool fees' : 'Reference pool fees'}</small>
            <span className={s.feePair}>
              <span><Icon name="shieldCheck" size={14} />{fmtPct(stats.protectedBps / 10000)} protected</span>
              <span><Icon name="bolt" size={13} />{fmtPct(stats.publicBps / 10000)} public</span>
            </span>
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
