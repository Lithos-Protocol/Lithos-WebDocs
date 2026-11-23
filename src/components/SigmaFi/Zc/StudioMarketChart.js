/* Full-market yield curve comparison, absolute-price Y-axis helpers, and the time-until-maturity
 * scrubber for the ZC Creation Studio. Reuses the same market data and visual language as the
 * Advanced rate book so new and experienced users can compare drafts directly against the live book. */
import React, { useEffect, useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import Chart, { niceDomain } from './Chart';
import { useAsks, useCurves, useFills, useOffers } from './store';
import { askInfo, bestAskNear, bestWindowAskAt, fixedAskDots, nearestAskDot, visibleWindows, windowAskLine, windowYieldAtPoint } from './market';
import { DAY, MIN_COVER, YEAR, curveAt, lineAt, offerYieldAt, priceForYield, yieldForPrice } from './math';
import { Check, Icon, Seg, Tag, Tip } from './ui';
import { amt, amtU, axisDays, bp, compact, dateAt, days, durBoth, num, pct, short, when, whenFull } from './format';
import { KIND, pricingName } from './bits';
import { ROOT } from './Shell';
import s from './zc.module.css';

const BID = 'var(--zc-bid)';
const ASK = 'var(--zc-ask)';
const USER = 'var(--zc-user)';
const WARN = 'var(--zc-warn)';
const PAPER = 'var(--zc-paper)';

const EMPTY_CURVES = {
  domain: [0, 262800],
  bidLine: [],
  askLine: [],
  dots: [],
  quotes: [],
  windows: [],
  totals: { asks: { matchable: 0, count: 0, cost: 0 }, offers: { matchable: 0, count: 0, capital: 0 } },
  searched: { bids: 0, bidTotal: 0, asks: 0, askTotal: 0 },
};

/* ============================================================
   Metric conversion & formatting (APR | % of face | SigUSD/ERG)
   ============================================================ */

export const pricePct = (yBps, d) => (d > 0 ? 100 / (1 + (yBps / 10000) * (d / YEAR)) : 100);
export const yieldOfPct = (p, d) => (d > 0 && p > 0 ? ((100 / p - 1) * YEAR) / d * 10000 : 0);
export const yieldOfAbs = (price, face, d) => (d > 0 && price > 0 && face > 0 ? ((face / price - 1) * YEAR) / d * 10000 : 0);

/** Gross upfront ERG a borrower/seller receives from an ERG offer after subtracting its batcher fee. */
export function feeAdjustedBidPrice(face, rawBidBps, d, fee) {
  if (rawBidBps == null || !(face > 0) || !(d > 0)) return null;
  const net = priceForYield(face, rawBidBps, d) - (fee || 0);
  return net > 0 ? net : null;
}

/** Gross APR a borrower/seller must offer to clear `rawBidBps` on a bond of `face` ERG after `fee` ERG batcher fee. */
export function feeAdjustedBidBps(face, rawBidBps, d, fee) {
  const net = feeAdjustedBidPrice(face, rawBidBps, d, fee);
  return net == null ? null : yieldForPrice(face, net, d);
}

/** Gross APR on `principal` ERG so a lender spending `principal + fee` earns `rawBidBps` over `d` blocks. */
export function feeAdjustedBorrowBps(principal, rawBidBps, d, fee) {
  if (rawBidBps == null || !(principal > 0) || !(d > 0)) return null;
  const reqFace = (principal + (fee || 0)) * (1 + (rawBidBps / 10000) * (d / YEAR));
  return yieldForPrice(reqFace, principal, d);
}

/**
 * Build a fee-adjusted bid line `[{ d, y, fee }]` for an ERG order of `face` ERG.
 * Uses each live offer's actual `batcherFee` when available, falling back to `defaultFee`.
 */
export function buildFeeAdjustedBidLine(bidLine, offers, face, defaultFee = 0.005, { refreshing = false } = {}) {
  if (!bidLine?.length || !(face > 0) || !(defaultFee > 0)) return [];
  const feeById = new Map((offers || []).map(o => [o.id, o.fee]));
  const activeOffers = (offers || []).filter(o => o.ok || refreshing);
  return bidLine.map(p => {
    if (p.y == null || !(p.d > 0)) return { d: p.d, y: null, fee: null };
    let bestY = null;
    let bestFee = feeById.get(p.id) ?? defaultFee;
    if (activeOffers.length) {
      for (const o of activeOffers) {
        const yRaw = offerYieldAt(o, p.d);
        if (yRaw == null) continue;
        const costMax = priceForYield(face, yRaw, p.d);
        if (o.capital > 0 && o.capital < costMax) continue;
        const yEff = feeAdjustedBidBps(face, yRaw, p.d, o.fee);
        if (yEff != null && (bestY == null || yEff < bestY)) {
          bestY = yEff;
          bestFee = o.fee;
        }
      }
    }
    if (bestY == null) {
      bestY = feeAdjustedBidBps(face, p.y, p.d, bestFee);
    }
    return { d: p.d, y: bestY, fee: bestFee };
  });
}

/** Convert a yield (bps) at maturity `d` blocks into the active Y-axis metric. */
export function toMetric(yBps, d, metric, refFace = 100) {
  if (yBps == null || !Number.isFinite(yBps)) return null;
  if (metric === 'yield') return yBps / 100;
  if (!(d > 0)) return metric === 'pct' ? 100 : refFace;
  if (metric === 'pct') return pricePct(yBps, d);
  return priceForYield(refFace, yBps, d);
}

/** Convert an explicit upfront price (in asset units) and face value into the active Y-axis metric. */
export function priceToMetric(price, face, d, metric) {
  if (price == null || !Number.isFinite(price) || !(face > 0)) return null;
  if (metric === 'abs') return price;
  if (metric === 'pct') return (price / face) * 100;
  if (!(d > 0)) return null;
  const y = yieldForPrice(face, price, d);
  return y == null ? null : y / 100;
}

/** Segmented-control options for switching Y-axis metric. */
export function metricOptions(asset, face, sampleFace = false) {
  const opts = [
    ['yield', 'APR', 'Simple annualized yield (% per year). Higher APR means a lower upfront price.'],
    ['pct', '% of face', 'Upfront price per 100 of repayment at maturity (for example, 96% means 96 now for 100 at maturity).'],
  ];
  if (asset) {
    const faceText = face > 0
      ? (sampleFace ? `per ${amtU(face, asset)} face` : `for ${amtU(face, asset)} repaid at maturity`)
      : `per 100 ${asset} face`;
    opts.push(['abs', asset, `Absolute upfront price in ${asset} (${faceText}).`]);
  }
  return opts;
}

/** Crisp Y-axis tick formatter that adapts precision to the visible span. */
export function formatMetricTick(v, metric, span, asset) {
  if (!Number.isFinite(v)) return '';
  if (metric === 'yield') return `${num(v, span < 1.5 ? 2 : 1, 0)}%`;
  if (metric === 'pct') return `${num(v, span < 2 ? 2 : span < 10 ? 1 : 0, 0)}%`;
  if (Math.abs(v) >= 1e5) return compact(v);
  const maxDec = asset === 'ERG' ? 4 : 2;
  const d = span < 0.05 ? maxDec : span < 0.5 ? Math.min(3, maxDec) : span < 5 ? 2 : span < 50 ? 1 : 0;
  return num(v, d, 0);
}

/** Human-readable formatted value for readouts and summaries. */
export function formatMetricValue(v, metric, asset) {
  if (v == null || !Number.isFinite(v)) return '—';
  if (metric === 'yield') return `${num(v, 2)}%`;
  if (metric === 'pct') return `${num(v, 2)}%`;
  return asset ? amtU(v, asset) : num(v, 2);
}

/** Left margin wide enough so absolute SigUSD/ERG ticks never clip. */
export function metricMargin(yd, metric, asset) {
  if (metric !== 'abs') return { l: 48 };
  const span = Math.abs((yd?.[1] ?? 1) - (yd?.[0] ?? 0));
  const a = formatMetricTick(yd?.[0] ?? 0, metric, span, asset);
  const b = formatMetricTick(yd?.[1] ?? 0, metric, span, asset);
  const chars = Math.max(a.length, b.length);
  return { l: Math.max(50, Math.min(76, chars * 7 + 16)) };
}

/** Short direction cue so first-time users immediately know which way is better/fillable. */
export function metricDirectionNote(metric, role, asset) {
  if (role === 'offer') {
    if (metric === 'yield') return 'Asks sitting at or above your offer can be filled.';
    return `Asks sitting at or below your offer price can be filled (lower ${metric === 'abs' ? asset : '% of face'} = higher APR).`;
  }
  const kind = role === 'sell' ? 'sale' : 'order';
  if (metric === 'yield') return `Your ${kind} can be filled once it sits at or above the best bid line.`;
  return `Your ${kind} can be filled once its price sits at or below the best bid line (lower ${metric === 'abs' ? asset : '% of face'} = higher APR).`;
}

/* ============================================================
   Debounced full-market data hook (same feeds as RateBook)
   ============================================================ */

export function useDebounced(value, delay = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

/**
 * Loads the Advanced page's market curves (and optionally asks, offers, fills) filtered to
 * `cover` (asks with cover >= cover) and `bidCover` (offers with floor <= bidCover).
 */
export function useMarketComparison(st, market, { cover = 150, bidCover = null, enabled = false, showOffers = false, showFills = false } = {}) {
  const clampedCover = Math.max(MIN_COVER, Math.round(cover || MIN_COVER));
  const clampedBidCover = bidCover == null ? clampedCover : Math.max(MIN_COVER, Math.round(Math.min(clampedCover, bidCover)));
  const effCover = useDebounced(clampedCover, 240);
  const effBidCover = useDebounced(clampedBidCover, 240);
  const refreshing = !!st.oracle.refreshPending;
  const matchable = !refreshing;

  const { curves: mainCurves } = useCurves(st, market, { coverage: effCover, kind: 'all', matchable, grid: false });
  const needSeparateBid = effBidCover < effCover;
  const { curves: bidCurves } = useCurves(st, market, { coverage: effBidCover, kind: 'all', matchable, grid: false, enabled: needSeparateBid });

  const asksRes = useAsks(st, market, { coverage: effCover, kind: 'all', matchable, grid: false }, { limit: 100, enabled });
  const offersRes = useOffers(st, market, { coverage: effBidCover, kind: 'all', matchable, grid: false }, { limit: 100, enabled: enabled && showOffers });
  const fillsRes = useFills(st, market, { windowBlocks: 7200, kind: 'all', enabled: enabled && showFills });

  const rb = mainCurves || EMPTY_CURVES;
  const bidLine = needSeparateBid ? (bidCurves?.bidLine?.length ? bidCurves.bidLine : rb.bidLine) : rb.bidLine;

  return {
    rb,
    bidLine,
    asks: asksRes.items,
    offers: offersRes.items,
    fills: fillsRes.fills,
    fillsStatus: fillsRes.status,
    effCover,
    effBidCover,
  };
}

/* ============================================================
   Time-until-maturity slider with expiration marker
   ============================================================ */

export function MaturityTimeSlider({
  h,
  expiryH,
  maturityH,
  offset,
  onChange,
  role = 'sell',
  statusTag,
  summaryCells = [],
}) {
  const maturing = maturityH != null && maturityH > h;
  const maxOffset = maturing ? Math.max(1, maturityH - h) : Math.max(1, (expiryH || h + 1) - h);
  const expOffset = expiryH != null ? Math.min(maxOffset, Math.max(1, expiryH - h)) : maxOffset;
  const curOffset = Math.min(maxOffset, Math.max(0, offset));
  const expPct = (expOffset / maxOffset) * 100;
  const curPct = (curOffset / maxOffset) * 100;
  const pastExpiry = maturing && curOffset > expOffset;
  const atMaturity = maturing && curOffset >= maxOffset;

  const step = maxOffset <= DAY ? 1 : maxOffset <= 14 * DAY ? 30 : maxOffset <= 120 * DAY ? 180 : 360;
  const atH = h + curOffset;

  // Keep the middle "Expiry" scale label inside the bar so it never collides with "Now" or "Maturity".
  const expLabelAlign = expPct < 14 ? 'left' : expPct > 86 ? 'right' : 'center';
  const expLabelStyle = expLabelAlign === 'left'
    ? { left: `${expPct}%`, transform: 'translateX(-4px)' }
    : expLabelAlign === 'right'
      ? { left: `${expPct}%`, transform: 'translateX(calc(-100% + 4px))' }
      : { left: `${expPct}%`, transform: 'translateX(-50%)' };

  const showExpOnScale = maturing && expPct > 6 && expPct < 94;

  return (
    <div className={`${s.timeSliderCard} ${pastExpiry ? s.timeSliderPast : ''}`}>
      <div className={s.timeSliderHead}>
        <div className={s.timeSliderTitle}>
          <Icon name="clock" size={14} />
          <strong>{maturing ? 'Time until maturity' : 'Fill time until expiry'}</strong>
          <Tip text={maturing
            ? 'Drag forward in time to watch this maturing bond move leftward along the yield curve as maturity gets closer. The amber mark shows when your listing expires.'
            : 'Drag forward in time to see how your moving APR shifts against today’s market curve while the order waits to fill.'} />
          <span className={s.timeSliderAt}>
            {curOffset === 0
              ? 'Now'
              : atMaturity
                ? `At maturity · ${when(maturityH)}`
                : `In ${days(curOffset)} · ${when(atH)}`}
          </span>
          {statusTag && <Tag tone={statusTag.tone}>{statusTag.text}</Tag>}
        </div>
        <div className={s.timeMilestones} role="group" aria-label="Jump to time">
          <button type="button" className={curOffset === 0 ? s.timeMilestoneOn : ''} onClick={() => onChange(0)}>Now</button>
          <button
            type="button"
            className={`${s.timeMilestoneExp} ${curOffset === expOffset ? s.timeMilestoneOn : ''}`}
            onClick={() => onChange(expOffset)}
            title={`Jump to expiration: ${whenFull(h + expOffset)} (${durBoth(expOffset)} from now)`}
          >
            <i />{showExpOnScale ? 'Expiry' : `Expiry · ${days(expOffset)}`}
          </button>
          {maturing && (
            <button
              type="button"
              className={atMaturity ? s.timeMilestoneOn : ''}
              onClick={() => onChange(maxOffset)}
              title={`Jump to maturity: ${whenFull(maturityH)}`}
            >
              Maturity
            </button>
          )}
        </div>
      </div>

      <div
        className={s.timeRange}
        style={{
          '--cur': `${curPct}%`,
          '--exp': `${expPct}%`,
        }}
      >
        <input
          type="range"
          min={0}
          max={maxOffset}
          step={step}
          value={curOffset}
          onChange={e => onChange(+e.target.value)}
          aria-label={maturing ? 'Preview time from now until maturity' : 'Preview fill time from now until expiry'}
        />
        {maturing && (
          <i
            className={s.timeExpTick}
            style={{ left: `${expPct}%` }}
            title={`Listing expires in ${days(expOffset)} (${whenFull(h + expOffset)})`}
          />
        )}
      </div>

      <div className={s.timeScale}>
        <button type="button" onClick={() => onChange(0)}>Now</button>
        {showExpOnScale && (
          <button
            type="button"
            className={s.timeExpLabel}
            style={expLabelStyle}
            onClick={() => onChange(expOffset)}
            title={`Listing expires on ${whenFull(h + expOffset)}`}
          >
            Expiry · {days(expOffset)}
          </button>
        )}
        <button type="button" className={s.timeEndLabel} onClick={() => onChange(maxOffset)}>
          {maturing ? `Maturity · ${days(maxOffset)}` : `Expiry · ${days(maxOffset)}`}
        </button>
      </div>

      {summaryCells.length > 0 && (
        <div className={s.timeStats}>
          {summaryCells.filter(Boolean).map(([label, val, sub, tone]) => (
            <div key={label}>
              <span>{label}</span>
              <strong className={tone ? s[tone] : ''}>{val}</strong>
              {sub && <small>{sub}</small>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============================================================
   Full Yield Curve Comparison View (Advanced-page graph + draft)
   ============================================================ */

export function FullYieldCurveView({
  st,
  market,
  metric,
  onMetricChange,
  modeToggle,
  orderCover = 150,
  bidCover = null,
  rule = 'oracle',
  sim = null,
  refFace = 100,
  faceIsSample = false,
  faceNote = null,
  overlay,
  costBasis = null,
  allowAllCoversToggle = true,
  editHint = null,
}) {
  const [matchCover, setMatchCover] = useState(true);
  const [showFills, setShowFills] = useState(true);
  const [showOffers, setShowOffers] = useState(false);
  const [pickedAskId, setPickedAskId] = useState(null);
  const [timeOffset, setTimeOffset] = useState(0);

  const h = st.height;
  const isOracle = rule === 'oracle';
  const normalizedOrderCover = Math.max(MIN_COVER, Math.round(orderCover || MIN_COVER));
  const queryCover = isOracle && matchCover ? normalizedOrderCover : MIN_COVER;
  const queryBidCover = isOracle
    ? (matchCover ? Math.min(queryCover, Math.max(MIN_COVER, Math.round(bidCover ?? queryCover))) : MIN_COVER)
    : MIN_COVER;

  const needOfferFees = market === 'ERG' && isOracle && overlay?.side !== 'offer' && !faceIsSample && refFace > 0;
  const cmp = useMarketComparison(st, market, {
    cover: queryCover,
    bidCover: queryBidCover,
    enabled: true,
    showOffers: showOffers || needOfferFees,
    showFills,
  });

  const rb = cmp.rb;
  // Always plot the full-maturity market bid curve from /curves (never a single-maturity simulate point).
  const effectiveBidLine = useMemo(() => {
    if (!isOracle && overlay?.type === 'point-path') return [];
    if (!isOracle && overlay?.type === 'curve' && overlay.side === 'window') return [];
    return cmp.bidLine;
  }, [isOracle, overlay?.type, overlay?.side, cmp.bidLine]);

  const defaultFeeErg = Number(st.defaults?.batcherFeeNanoErg || 5000000) / 1e9;
  const refF = refFace > 0 ? refFace : 100;
  const feeBidLine = useMemo(() => {
    if (!needOfferFees || !effectiveBidLine.length) return [];
    return buildFeeAdjustedBidLine(effectiveBidLine, cmp.offers, refF, defaultFeeErg, { refreshing: !!st.oracle.refreshPending });
  }, [needOfferFees, effectiveBidLine, cmp.offers, refF, defaultFeeErg, st.oracle.refreshPending]);

  const refTenorD = useMemo(() => {
    if (overlay?.type === 'point-path' && h > 0) return overlay.evalAt(h)?.d || 30 * DAY;
    if (overlay?.type === 'curve') return Math.round(((overlay.lo || DAY) + (overlay.hi || 90 * DAY)) / 2);
    return 30 * DAY;
  }, [overlay, h]);

  const feeMeta = useMemo(() => {
    if (!needOfferFees || !feeBidLine.length) return { show: false, dragBps: 0, feeErg: defaultFeeErg };
    const rawAtRef = lineAt(effectiveBidLine, refTenorD);
    const effAtRef = lineAt(feeBidLine, refTenorD);
    const dragBps = rawAtRef != null && effAtRef != null
      ? effAtRef - rawAtRef
      : (refTenorD > 0 ? (defaultFeeErg / refF) * (YEAR / refTenorD) * 10000 : 0);
    const matchedOffer = (cmp.offers || []).find(o => o.ok || st.oracle.refreshPending);
    const feeErg = matchedOffer?.fee ?? defaultFeeErg;
    return { show: dragBps >= 10, dragBps, feeErg };
  }, [needOfferFees, feeBidLine, effectiveBidLine, refTenorD, defaultFeeErg, refF, cmp.offers, st.oracle.refreshPending]);
  const showFeeBid = feeMeta.show;
  const matchBidLine = showFeeBid ? feeBidLine : effectiveBidLine;

  const askById = useMemo(() => new Map((cmp.asks || []).map(a => [a.id, a])), [cmp.asks]);
  const windows = useMemo(() => visibleWindows(rb), [rb]);
  const windowIds = useMemo(() => new Set(windows.map(w => w.id)), [windows]);

  // Clear picked ask when market changes
  useEffect(() => { setPickedAskId(null); }, [market]);

  // Time slider bounds for point-path overlays
  const isPointPath = overlay?.type === 'point-path';
  const maturing = isPointPath && overlay.maturityH != null && overlay.maturityH > h;
  const maxOffset = isPointPath
    ? (maturing ? Math.max(1, overlay.maturityH - h) : Math.max(1, (overlay.expiryH || h + 1) - h))
    : 0;
  const expOffset = isPointPath
    ? Math.min(maxOffset, Math.max(1, (overlay.expiryH || h + 1) - h))
    : 0;
  const curOffset = Math.min(maxOffset, Math.max(0, timeOffset));
  const showSlider = isPointPath && (maturing || overlay.hasTimeChange);

  // Full maturity X-axis domain (matching Advanced page, expanded if user's order extends further)
  const overlayMaxD = overlay?.type === 'curve'
    ? (overlay.hi || 0) / DAY
    : isPointPath
      ? Math.max(0, (overlay.evalAt(h)?.d || 0) / DAY)
      : 0;
  const maxD = Math.max((rb.domain?.[1] || 262800) / DAY, Math.ceil(overlayMaxD * 1.05));
  const priceMode = metric !== 'yield';

  // Evaluate point-path at the slider time + build active (Now -> Expiry) and post-expiry (Expiry -> Maturity) trajectories
  const pathData = useMemo(() => {
    if (!isPointPath || !h) return null;
    const activeEnd = maturing ? Math.min(overlay.expiryH, overlay.maturityH - 1) : overlay.expiryH;
    const span = Math.max(0, activeEnd - h);
    const steps = span > 0 ? 48 : 0;
    const activePts = [];
    for (let i = 0; i <= steps; i++) {
      const at = h + (span * i) / Math.max(1, steps);
      const q = overlay.evalAt(at);
      if (!q || !(q.d > 0) || q.price == null) continue;
      const yVal = priceToMetric(q.price, overlay.face, q.d, metric);
      if (yVal != null && Number.isFinite(yVal)) activePts.push({ x: q.d / DAY, y: yVal, at, q });
    }

    const curAt = h + curOffset;
    const pastExpiry = maturing && curOffset > expOffset;
    const atMaturity = maturing && curOffset >= maxOffset;
    const endSampleQ = maturing ? overlay.evalAt(Math.max(h, overlay.maturityH - 1)) : null;
    const fixedEndPrice = overlay.isFixedPrice ? (overlay.evalAt(activeEnd)?.price ?? overlay.evalAt(h)?.price ?? overlay.face) : overlay.face;
    const curQ = !atMaturity
      ? overlay.evalAt(curAt)
      : { d: 0, price: overlay.isFixedPrice ? fixedEndPrice : overlay.face, yieldBps: overlay.isFixedPrice ? null : (endSampleQ?.yieldBps ?? null) };
    const curD = Math.max(0, curQ?.d ?? 0);
    const curBidBps = curD > 0 ? lineAt(effectiveBidLine, curD) : null;
    const curFeeBidBps = showFeeBid && curD > 0 ? lineAt(feeBidLine, curD) : null;
    const curReqBidBps = curFeeBidBps ?? curBidBps;
    // A competing ask at this maturity: a window covering it, or a fixed ask maturing within half a day.
    const curAskBps = curD > 0 ? (bestAskNear(rb, curD, askById, h, DAY / 2)?.y ?? null) : null;

    // Evaluate the order/sale's own pricing path both before AND after expiry so the slider dot follows it seamlessly.
    const curOrderY = !atMaturity && curQ?.price != null && curD > 0
      ? priceToMetric(curQ.price, overlay.face, curD, metric)
      : atMaturity
        ? (priceMode
            ? (overlay.isFixedPrice
                ? priceToMetric(fixedEndPrice, overlay.face, 1, metric)
                : (metric === 'pct' ? 100 : overlay.face))
            : (!overlay.isFixedPrice && endSampleQ?.yieldBps != null ? endSampleQ.yieldBps / 100 : null))
        : null;

    const curBidY = curD > 0 && curBidBps != null
      ? toMetric(curBidBps, curD, metric, refF)
      : atMaturity && priceMode
        ? (metric === 'pct' ? 100 : overlay.face)
        : null;
    const curFeeBidY = showFeeBid && curD > 0 && curFeeBidBps != null
      ? toMetric(curFeeBidBps, curD, metric, refF)
      : null;
    const simCheckedNow = curOffset === 0 && sim != null && !faceIsSample;
    const simHitsNow = simCheckedNow ? ((sim.matches?.length || sim.offers?.length || 0) > 0) : null;
    const clearsNow = !pastExpiry && !atMaturity && (
      simCheckedNow
        ? !!simHitsNow
        : (curQ?.yieldBps != null && curReqBidBps != null && curQ.yieldBps >= curReqBidBps)
    );

    // Post-expiry continuation path (Expiry -> Maturity): dashed yellow preview of what the order or sale would look like after expiry.
    const postExpiryPts = [];
    if (maturing && activeEnd < overlay.maturityH) {
      const pSpan = overlay.maturityH - activeEnd;
      const pSteps = 64;
      for (let i = 0; i <= pSteps; i++) {
        if (i === pSteps) {
          if (priceMode) {
            const endY = overlay.isFixedPrice
              ? priceToMetric(fixedEndPrice, overlay.face, 1, metric)
              : (metric === 'pct' ? 100 : overlay.face);
            if (endY != null && Number.isFinite(endY)) postExpiryPts.push({ x: 0, y: endY });
          } else if (!overlay.isFixedPrice && endSampleQ?.yieldBps != null) {
            postExpiryPts.push({ x: 0, y: endSampleQ.yieldBps / 100 });
          } else if (overlay.isFixedPrice && pSpan > 1) {
            const nearQ = overlay.evalAt(overlay.maturityH - Math.max(1, Math.round(pSpan * 0.005)));
            const nearY = nearQ && nearQ.d > 0 ? priceToMetric(nearQ.price, overlay.face, nearQ.d, metric) : null;
            if (nearY != null && Number.isFinite(nearY)) postExpiryPts.push({ x: nearQ.d / DAY, y: nearY });
          }
          continue;
        }
        const at = activeEnd + (pSpan * i) / pSteps;
        const q = overlay.evalAt(at);
        if (!q || !(q.d > 0) || q.price == null) continue;
        const yv = priceToMetric(q.price, overlay.face, q.d, metric);
        if (yv != null && Number.isFinite(yv)) postExpiryPts.push({ x: q.d / DAY, y: yv });
      }
    }

    const expPoint = activePts.length ? activePts[activePts.length - 1] : null;
    return {
      activePts,
      postExpiryPts,
      expPoint,
      curAt,
      curD,
      curQ,
      curBidBps,
      curFeeBidBps,
      curReqBidBps,
      curAskBps,
      curOrderY,
      curBidY,
      curFeeBidY,
      pastExpiry,
      atMaturity,
      clearsNow,
      simCheckedNow,
      simHitsNow,
    };
  }, [isPointPath, h, maturing, overlay, metric, refF, priceMode, curOffset, expOffset, maxOffset, effectiveBidLine, showFeeBid, feeBidLine, rb, askById, sim, faceIsSample]);

  // Build all SVG layers (Advanced page layers + user's order/offer overlay)
  const { layers, domainYs } = useMemo(() => {
    const out = [];
    const collectY = [];
    const pushY = v => { if (v != null && Number.isFinite(v)) collectY.push(v); };

    // 1. Optional maturity window band for Lend / Variable Maturity curves
    if (overlay?.type === 'curve') {
      out.push({
        type: 'band',
        key: 'winBand',
        x0: overlay.lo / DAY,
        x1: overlay.hi / DAY,
        color: overlay.side === 'offer' ? USER : ASK,
        opacity: 0.065,
      });
    }

    // 2. Market bid & ask lines (identical semantics to RateBook.js CurveView): the solid ask line is window
    //    orders only; fixed-maturity asks are the dots in step 8, never joined into a line.
    const bidPts = (effectiveBidLine || []).map(p => {
      const y = toMetric(p.y, p.d, metric, refF);
      pushY(y);
      return { x: p.d / DAY, y };
    });

    const askPts = windowAskLine(rb, askById, h).map(p => {
      const y = toMetric(p.y, p.d, metric, refF);
      pushY(y);
      return { x: p.d / DAY, y };
    });

    const askOnBid = (effectiveBidLine || []).map(p => {
      const v = bestWindowAskAt(rb, p.d, askById, h);
      return { x: p.d / DAY, y: toMetric(v, p.d, metric, refF) };
    });

    // Crossed-market zone (amber): APR mode crosses when ask >= bid; Price mode crosses when bid >= ask.
    out.push(priceMode
      ? { type: 'cross', key: 'crossed', upper: bidPts, lower: askOnBid, color: WARN, opacity: 0.14 }
      : { type: 'cross', key: 'crossed', upper: askOnBid, lower: bidPts, color: WARN, opacity: 0.14 });

    // 3. Every individual bid curve (toggleable, just like Advanced page)
    if (showOffers) {
      (cmp.offers || []).forEach(o => {
        const pts = Array.from({ length: 48 }, (_, i) => {
          const d = Math.max(1, (maxD * DAY) * (i / 47));
          const yBps = offerYieldAt(o, d);
          return { x: d / DAY, y: toMetric(yBps, d, metric, refF) };
        });
        out.push({ type: 'line', key: `o${o.id}`, color: BID, width: 1, opacity: o.ok ? 0.24 : 0.1, points: pts });
      });
    }

    // 4. Other window orders' dashed curves
    windows.forEach(w => {
      const pts = Array.from({ length: 24 }, (_, i) => {
        const d = w.window.min + ((w.window.max - w.window.min) * i) / 23;
        const yBps = windowYieldAtPoint(w, d, askById, h);
        const y = toMetric(yBps, d, metric, refF);
        pushY(y);
        return { x: d / DAY, y };
      });
      out.push({ type: 'line', key: `w${w.id}`, color: ASK, width: 1.25, dash: '4 3', opacity: 0.45, points: pts });
    });

    // 5. Recent fills (last 10 days)
    if (showFills && cmp.fills.length) {
      out.push({
        type: 'dots',
        key: 'fills',
        points: cmp.fills.filter(fl => fl.yield != null).map(fl => {
          const y = toMetric(fl.yield, fl.d, metric, refF);
          pushY(y);
          return {
            x: fl.d / DAY,
            y,
            r: 2.3,
            color: 'var(--zc-fill)',
            opacity: Math.max(0.12, 0.52 - ((h - fl.h) / 7200) * 0.42),
          };
        }),
      });
    }

    // 6. Face value line (par) & optional seller cost basis line in Price modes
    if (priceMode) {
      const parY = metric === 'pct' ? 100 : refF;
      out.push({
        type: 'hline',
        key: 'par',
        y: parY,
        color: 'var(--zc-muted)',
        dash: '2 4',
        opacity: 0.45,
        label: metric === 'pct' ? 'face · 100%' : `face · ${amtU(refF, market)}`,
      });
      if (costBasis != null && overlay?.face > 0) {
        const cY = metric === 'pct' ? (costBasis / overlay.face) * 100 : costBasis;
        pushY(cY);
        out.push({
          type: 'hline',
          key: 'basis',
          y: cY,
          color: WARN,
          dash: '3 4',
          opacity: 0.65,
          label: 'your cost',
        });
      }
    }

    // 7. Market Best Bid (always bright solid mint), optional dashed fee-adjusted bid for small ERG loans, & Best Ask
    const isAskRole = overlay?.type === 'point-path' || overlay?.side === 'window';
    out.push({
      type: 'line',
      key: 'bidLine',
      points: bidPts,
      color: BID,
      width: 2.3,
      opacity: 0.96,
    });
    if (showFeeBid && feeBidLine.length) {
      const marketMaxNow = collectY.length ? Math.max(...collectY) : 15;
      const feeAprCap = Math.max(marketMaxNow * 2.1, 38);
      const feeBidPts = feeBidLine.map(p => {
        const y = toMetric(p.y, p.d, metric, refF);
        if (y != null && Number.isFinite(y) && (metric !== 'yield' || y <= feeAprCap)) pushY(y);
        return { x: p.d / DAY, y };
      });
      out.push({
        type: 'line',
        key: 'feeBidLine',
        points: feeBidPts,
        color: BID,
        width: 1.9,
        dash: '5 4',
        opacity: 0.9,
      });
    }
    out.push({
      type: 'line',
      key: 'askLine',
      points: askPts,
      color: ASK,
      width: isAskRole ? 1.8 : 2.3,
      dash: isAskRole ? '5 4' : undefined,
      opacity: isAskRole ? 0.68 : 0.92,
    });

    // 8. Competing ask dots (clickable to inspect without leaving Studio!)
    const hitIds = overlay?.hitIds || null;
    const dotPts = (rb.dots || []).filter(q => !windowIds.has(q.id)).map(q => {
      const y = toMetric(q.yield, q.d, metric, refF);
      pushY(y);
      const active = q.ok !== false || !!st.oracle.refreshPending;
      const isHit = !!hitIds?.has?.(q.id);
      const isPicked = q.id === pickedAskId;
      const eqPrice = priceForYield(refF, q.yield, q.d);
      return {
        id: q.id,
        x: q.d / DAY,
        y,
        r: isPicked ? 6 : isHit ? 5 : 3.6,
        color: isPicked || isHit ? PAPER : ASK,
        stroke: isPicked || isHit ? ASK : undefined,
        hollow: !active && !isPicked && !isHit,
        opacity: isPicked || isHit ? 1 : !active ? 0.55 : 0.82,
        title: `${pct(q.yield)} · ${days(q.d)} · ${amtU(eqPrice, market)} equiv. · click to inspect`,
      };
    });
    out.push({
      type: 'dots',
      key: 'asks',
      onPoint: p => setPickedAskId(prev => (prev === p.id ? null : p.id)),
      points: dotPts,
    });

    // 9. User's own order / offer overlay
    if (overlay?.type === 'curve') {
      const isOffer = overlay.side === 'offer';
      const myColor = isOffer ? USER : ASK;
      const sampleMine = (k = 90) => Array.from({ length: k + 1 }, (_, i) => {
        const d = overlay.lo + ((overlay.hi - overlay.lo) * i) / k;
        const c = curveAt(overlay.points, d);
        if (c == null) return { x: d / DAY, y: null, d };
        const eff = isOffer ? Math.max(overlay.floor ?? 0, c) : Math.min(overlay.cap ?? Infinity, c);
        const y = toMetric(eff, d, metric, refF);
        pushY(y);
        return { x: d / DAY, y, d };
      });
      const myPts = sampleMine(90);

      // Fill overlap highlight between user's curve and the opposing market curve inside [lo, hi]
      const oppPts = myPts.map(p => {
        // Against window asks only: fixed asks this offer would buy are the highlighted dots.
        const oppBps = isOffer ? bestWindowAskAt(rb, p.d, askById, h) : lineAt(matchBidLine, p.d);
        return { x: p.x, y: toMetric(oppBps, p.d, metric, refF) };
      });
      const myCross = isOffer
        ? (priceMode
            ? { type: 'cross', key: 'myFill', upper: myPts, lower: oppPts, color: USER, opacity: 0.18 }
            : { type: 'cross', key: 'myFill', upper: oppPts, lower: myPts, color: USER, opacity: 0.18 })
        : (priceMode
            ? { type: 'cross', key: 'myFill', upper: oppPts, lower: myPts, color: BID, opacity: 0.2 }
            : { type: 'cross', key: 'myFill', upper: myPts, lower: oppPts, color: BID, opacity: 0.2 });
      out.push(myCross);

      // Floor / cap dashed line inside window
      if (isOffer && overlay.floor != null) {
        const fPts = myPts.map(p => ({ x: p.x, y: toMetric(overlay.floor, p.d, metric, refF) }));
        out.push({ type: 'line', key: 'myFloor', points: fPts, color: USER, width: 1.2, dash: '2 3', opacity: 0.7 });
      }
      if (!isOffer && overlay.cap != null) {
        const cPts = myPts.map(p => ({ x: p.x, y: toMetric(overlay.cap, p.d, metric, refF) }));
        out.push({ type: 'line', key: 'myCap', points: cPts, color: ASK, width: 1.2, dash: '2 3', opacity: 0.65 });
      }

      // Soft halo + bold foreground curve so YOUR curve stands out unmistakably
      out.push({ type: 'line', key: 'myGlow', points: myPts, color: isOffer ? USER : PAPER, width: 5.5, opacity: 0.22 });
      out.push({ type: 'line', key: 'myCurve', points: myPts, color: myColor, width: 2.8 });
    }

    if (isPointPath && pathData) {
      const marketMax = collectY.length ? Math.max(...collectY) : 15;
      const activeMax = pathData.activePts.length ? Math.max(...pathData.activePts.map(p => p.y)) : 0;
      // Avoid a fixed-price order near maturity from flattening the whole market chart in APR mode
      const aprCap = Math.max(marketMax * 2.1, activeMax * 1.4, 38);
      for (const p of pathData.activePts) {
        if (metric !== 'yield' || p.y <= aprCap) pushY(p.y);
      }
      for (const p of pathData.postExpiryPts) {
        if (metric !== 'yield' || p.y <= aprCap) pushY(p.y);
      }
      if (pathData.curOrderY != null && (metric !== 'yield' || pathData.curOrderY <= aprCap)) pushY(pathData.curOrderY);
      if (pathData.curBidY != null) pushY(pathData.curBidY);
      if (pathData.curFeeBidY != null && (metric !== 'yield' || pathData.curFeeBidY <= Math.max(aprCap, 50))) pushY(pathData.curFeeBidY);

      // Post-expiry continuation preview (dashed yellow): what this order or sale would look like after expiry
      if (pathData.postExpiryPts.length > 1) {
        out.push({
          type: 'line',
          key: 'postExpiry',
          points: pathData.postExpiryPts,
          color: WARN,
          width: 2.1,
          dash: '5 4',
          opacity: 0.88,
        });
      }

      // Active listing trajectory (Now -> Expiry)
      if (pathData.activePts.length > 1 && (maturing || overlay.hasTimeChange)) {
        out.push({ type: 'line', key: 'myTrailGlow', points: pathData.activePts, color: PAPER, width: 5, opacity: 0.22 });
        out.push({ type: 'line', key: 'myTrail', points: pathData.activePts, color: ASK, width: 2.6 });
      }

      // Vertical cursor at the selected time's remaining maturity
      const xCur = pathData.curD / DAY;
      out.push({
        type: 'vline',
        key: 'myCursor',
        x: xCur,
        color: pathData.pastExpiry ? WARN : pathData.clearsNow ? BID : PAPER,
        dash: '2 4',
        opacity: 0.72,
        label: pathData.atMaturity
          ? 'maturity'
          : curOffset === 0
            ? `your order · ${days(pathData.curD)}`
            : pathData.pastExpiry
              ? `past expiry · ${days(pathData.curD)} left`
              : `in ${days(curOffset)} · ${days(pathData.curD)} left`,
      });

      // Expiry endpoint dot + start dot + highlighted current slider marker (follows dashed yellow line after expiry)
      const markers = [];
      if (pathData.activePts.length > 1 && (maturing || overlay.hasTimeChange)) {
        const startPt = pathData.activePts[0];
        markers.push({
          id: 'my-start',
          x: startPt.x,
          y: startPt.y,
          r: 3.8,
          color: ASK,
          stroke: PAPER,
          opacity: 0.85,
          title: `Now · ${formatMetricValue(startPt.y, metric, market)}`,
        });
      }
      if (pathData.expPoint && (maturing || overlay.hasTimeChange)) {
        markers.push({
          id: 'my-expiry',
          x: pathData.expPoint.x,
          y: pathData.expPoint.y,
          r: 4.5,
          color: WARN,
          stroke: 'var(--zc-bg)',
          opacity: 0.95,
          title: `At expiry (${when(overlay.expiryH)}) · ${formatMetricValue(pathData.expPoint.y, metric, market)}`,
        });
      }
      const activeY = pathData.curOrderY;
      if (activeY != null && Number.isFinite(activeY)) {
        markers.push({
          id: 'my-current',
          x: xCur,
          y: activeY,
          r: 6.5,
          color: pathData.pastExpiry ? WARN : PAPER,
          stroke: pathData.pastExpiry ? PAPER : pathData.clearsNow ? BID : ASK,
          hollow: false,
          opacity: 1,
          title: pathData.pastExpiry
            ? `After expiry preview · ${formatMetricValue(activeY, metric, market)}`
            : `Your ${overlay.role === 'sell' ? 'sale' : 'order'} · ${formatMetricValue(activeY, metric, market)}`,
        });
      }
      if (markers.length) out.push({ type: 'dots', key: 'myMarkers', points: markers });
    }

    return { layers: out, domainYs: collectY };
  }, [
    overlay, effectiveBidLine, showFeeBid, feeBidLine, matchBidLine, windows, windowIds, rb, askById, h, metric, refF, priceMode,
    showOffers, cmp.offers, showFills, cmp.fills, maxD, costBasis, market, st.oracle.refreshPending,
    pickedAskId, isPointPath, pathData, maturing, curOffset,
  ]);

  const yd = niceDomain(domainYs, metric === 'yield' ? 0.14 : 0.1, metric === 'yield');
  const ySpan = yd[1] - yd[0];
  const margin = metricMargin(yd, metric, market);

  // Interactive hover across the full yield curve
  const hover = xv => {
    // Near a fixed ask, read everything at that ask's own maturity; between asks there is no ask to read.
    const dot = nearestAskDot(fixedAskDots(rb), xv * DAY, Math.max(DAY / 2, (maxD * DAY) / 200));
    const d = dot ? dot.d : Math.max(1, Math.round(xv * DAY));
    const bid = lineAt(effectiveBidLine, d);
    const feeBid = showFeeBid ? lineAt(feeBidLine, d) : null;
    const win = bestWindowAskAt(rb, d, askById, h);
    const ask = dot ? Math.max(dot.yield, win ?? -Infinity) : win;
    const marks = [
      { y: toMetric(bid, d, metric, refF), color: BID },
      ...(feeBid != null ? [{ y: toMetric(feeBid, d, metric, refF), color: BID }] : []),
      { y: toMetric(ask, d, metric, refF), color: ASK },
    ];

    let mineRow = null;
    let lendRepayRow = null;
    if (overlay?.type === 'curve' && d >= overlay.lo && d <= overlay.hi) {
      const c = curveAt(overlay.points, d);
      const eff = c == null ? null : overlay.side === 'offer' ? Math.max(overlay.floor ?? 0, c) : Math.min(overlay.cap ?? Infinity, c);
      if (eff != null) {
        const myM = toMetric(eff, d, metric, refF);
        marks.push({ y: myM, color: overlay.side === 'offer' ? USER : PAPER });
        mineRow = (
          <div>
            <span>{overlay.side === 'offer' ? 'Your offer' : 'Your order'}</span>
            <b className={overlay.side === 'offer' ? s.user : s.ask}>
              {pct(eff)} · {amtU(priceForYield(refF, eff, d), market)}
            </b>
          </div>
        );
        if (overlay.side === 'offer' && overlay.capital > 0) {
          lendRepayRow = (
            <div>
              <span>Your {amtU(overlay.capital, market)} repays</span>
              <b>{amtU(overlay.capital * (1 + (eff / 10000) * (d / YEAR)), market)}</b>
            </div>
          );
        }
      }
    }

    const fmtPair = bps => (bps == null ? '—' : `${pct(bps)} · ${amtU(priceForYield(refF, bps, d), market)}`);
    const spreadText = bid != null && ask != null ? bp(bid - ask) : '—';
    return {
      marks,
      body: (
        <>
          <header>{days(d)} to maturity <span className={s.dim}>· {dateAt(h + d)}</span></header>
          {mineRow}
          {lendRepayRow}
          <div><span>Best bid</span><b className={s.bid}>{fmtPair(bid)}</b></div>
          {showFeeBid && <div><span>Bid after fee</span><b className={s.bid}>{fmtPair(feeBid)}</b></div>}
          <div><span>Best ask</span><b className={s.ask}>{fmtPair(ask)}</b></div>
          <div><span>Spread</span><b>{spreadText}</b></div>
        </>
      ),
    };
  };

  // Plain-English comparison verdict banner
  const verdict = useMemo(() => {
    const hasMarket = (effectiveBidLine || []).some(p => p.y != null) || (rb.dots?.length || 0) > 0 || windows.length > 0;
    if (isPointPath && pathData) {
      const roleWord = overlay.role === 'sell' ? 'sale' : 'order';
      if (pathData.atMaturity) {
        return {
          tone: 'bid',
          text: overlay.role === 'sell'
            ? `At maturity (${when(overlay.maturityH)}), the bond settles for ${amtU(overlay.face, market)} face value if repaid.`
            : `Target maturity date (${when(overlay.maturityH)}). Your order expired earlier on ${when(overlay.expiryH)}.`,
        };
      }
      if (pathData.pastExpiry) {
        const postStr = pathData.curQ?.price != null
          ? `${pathData.curQ.yieldBps != null ? `${pct(pathData.curQ.yieldBps)} · ` : ''}${amtU(pathData.curQ.price, market)}`
          : '—';
        return {
          tone: 'warn',
          text: overlay.role === 'sell'
            ? `Past ask expiry (${when(overlay.expiryH)}). Dashed yellow previews where this sale would sit if still open (${postStr}). Unfilled asks expire and are refundable.`
            : `Past order expiry (${when(overlay.expiryH)}). Dashed yellow previews where this order would sit if still open (${postStr}). Unfilled orders expire and return collateral.`,
        };
      }
      const myApr = pathData.curQ?.yieldBps;
      const myPrice = pathData.curQ?.price;
      const bid = pathData.curBidBps;
      const ask = pathData.curAskBps;
      const whenLabel = curOffset === 0 ? `At ${days(pathData.curD)}` : `In ${days(curOffset)} (${days(pathData.curD)} left)`;
      if (myApr == null || myPrice == null) return null;
      if (bid != null) {
        const reqBid = pathData.curReqBidBps ?? bid;
        const gap = myApr - reqBid;
        const rawGap = myApr - bid;
        const bidPrice = priceForYield(overlay.face, reqBid, pathData.curD);
        if (gap >= 0) {
          if (pathData.simCheckedNow && !pathData.simHitsNow) {
            if (sim?.refusal) {
              return { tone: 'warn', text: `${whenLabel}: ${sim.refusal}` };
            }
            return {
              tone: 'warn',
              text: `${whenLabel}: your ${roleWord} pays ${pct(myApr)} (${amtU(myPrice, market)}), ${bp(gap)} above ${showFeeBid ? 'fee-adjusted best bid' : 'best bid'} (${pct(reqBid)}), but no open offer can fill it right now (check available offer capital, collateral, or fees).`,
            };
          }
          return {
            tone: 'bid',
            text: `${whenLabel}: your ${roleWord} pays ${pct(myApr)} (${amtU(myPrice, market)}), ${bp(gap)} above ${showFeeBid ? 'fee-adjusted best bid' : 'best bid'} (${pct(reqBid)} · ${amtU(bidPrice, market)}). ${pathData.simCheckedNow ? 'Fills on the next batch.' : 'Clears the bid curve.'}`,
          };
        }
        if (showFeeBid && rawGap >= 0 && pathData.curFeeBidBps != null) {
          const netApr = myPrice > 0 ? yieldForPrice(overlay.face, myPrice + feeMeta.feeErg, pathData.curD) : null;
          return {
            tone: 'warn',
            text: `${whenLabel}: your ${roleWord} pays ${pct(myApr)} gross (${amtU(myPrice, market)}), above raw best bid (${pct(bid)}), but ${bp(gap)} below the dashed fee-adjusted bid (${pct(reqBid)}). The lender's ~${num(feeMeta.feeErg, 3, 0)} ERG batcher fee lowers net APR to ~${pct(netApr)}.`,
          };
        }
        return {
          tone: 'plain',
          text: `${whenLabel}: your ${roleWord} pays ${pct(myApr)} (${amtU(myPrice, market)}), ${bp(gap)} below ${showFeeBid ? 'fee-adjusted best bid' : 'best bid'} (${pct(reqBid)} · ${amtU(bidPrice, market)}). Rests on the book.${ask != null ? ` Best competing ask: ${pct(ask)}.` : ''}`,
        };
      }
      if (!hasMarket) {
        return {
          tone: 'plain',
          text: `No open ${market} bids or asks at ≥ ${cmp.effCover}% cover yet. Your ${roleWord} (${pct(myApr)} · ${amtU(myPrice, market)}) is shown on the full maturity scale.`,
        };
      }
      return {
        tone: 'plain',
        text: `${whenLabel}: your ${roleWord} pays ${pct(myApr)} (${amtU(myPrice, market)}). No bid covers ${days(pathData.curD)} yet.${ask != null ? ` Best competing ask nearby: ${pct(ask)}.` : ''}`,
      };
    }

    if (overlay?.type === 'curve') {
      if (!hasMarket) {
        return {
          tone: 'plain',
          text: `No open ${market} bids or asks at ≥ ${cmp.effCover}% cover yet. Your curve (${days(overlay.lo)}–${days(overlay.hi)}) is shown on the full market maturity scale.`,
        };
      }
      if (overlay.side === 'offer') {
        const hits = overlay.hitIds?.size || 0;
        return {
          tone: hits > 0 ? 'bid' : 'plain',
          text: hits > 0
            ? `Your lend curve (${days(overlay.lo)}–${days(overlay.hi)}, cover ≥ ${normalizedOrderCover}%) clears ${hits} competing ask${hits === 1 ? '' : 's'} right now (highlighted in white).`
            : `Comparing your lend curve (${days(overlay.lo)}–${days(overlay.hi)}) against ${rb.searched.bids} competing bid${rb.searched.bids === 1 ? '' : 's'} and ${rb.searched.asks} eligible ask${rb.searched.asks === 1 ? '' : 's'} (cover ≥ ${normalizedOrderCover}%).`,
        };
      }
      return {
        tone: 'plain',
        text: `Comparing your variable-maturity curve (${days(overlay.lo)}–${days(overlay.hi)}) against all ${market} bids and competing asks with cover ≥ ${cmp.effCover}%.`,
      };
    }
    return null;
  }, [effectiveBidLine, rb, windows.length, isPointPath, pathData, overlay, curOffset, market, cmp.effCover, normalizedOrderCover, sim, showFeeBid, feeMeta.feeErg]);

  // Build slider readout cells for maturing / moving orders
  const sliderProps = useMemo(() => {
    if (!showSlider || !pathData) return null;
    const { curD, curQ, curBidBps, curFeeBidBps, curReqBidBps, curAskBps, pastExpiry, atMaturity, clearsNow } = pathData;
    const statusTag = atMaturity
      ? { tone: 'bid', text: 'Matures · 100% face' }
      : pastExpiry
        ? { tone: 'warn', text: 'Past expiry · unlisted' }
        : clearsNow
          ? { tone: 'bid', text: 'Clears best bid' }
          : curOffset === expOffset
            ? { tone: 'warn', text: 'Expires here' }
            : { tone: 'ask', text: 'Listing active' };

    const shownBidBps = showFeeBid ? (curFeeBidBps ?? curBidBps) : curBidBps;
    const bidPrice = curD > 0 && shownBidBps != null ? priceForYield(overlay.face, shownBidBps, curD) : null;
    const askPrice = curD > 0 && curAskBps != null ? priceForYield(overlay.face, curAskBps, curD) : null;

    const myCell = atMaturity
      ? [
          overlay.role === 'sell' ? 'At maturity' : 'If open at maturity',
          amtU(curQ?.price ?? overlay.face, market),
          overlay.isFixedPrice ? `${num(((curQ?.price ?? overlay.face) / overlay.face) * 100, 2)}% of face (fixed)` : '100% of face',
          overlay.role === 'sell' && !overlay.isFixedPrice ? 'bid' : 'warn',
        ]
      : pastExpiry
        ? [
            overlay.role === 'sell' ? 'Sale if still open' : 'Order if still open',
            curQ?.price != null ? amtU(curQ.price, market) : '—',
            curQ?.yieldBps != null ? `${pct(curQ.yieldBps)} · ${num((curQ.price / overlay.face) * 100, 2)}% of face` : 'expired · refundable',
            'warn',
          ]
        : [
            overlay.role === 'sell' ? 'Your sale price' : 'Your order',
            curQ?.price != null ? amtU(curQ.price, market) : '—',
            curQ?.yieldBps != null ? `${pct(curQ.yieldBps)} · ${num((curQ.price / overlay.face) * 100, 2)}% of face` : null,
            clearsNow ? 'bid' : 'ask',
          ];

    const cells = [
      ['Time to maturity', curD > 0 ? days(curD) : '0d (matured)', curD > 0 ? `${num(curD, 0, 0)} blocks` : when(overlay.maturityH)],
      myCell,
      [
        showFeeBid ? 'Best bid (w/ fee)' : 'Best bid then',
        bidPrice != null ? amtU(bidPrice, market) : '—',
        shownBidBps != null
          ? `${pct(shownBidBps)}${showFeeBid && curBidBps != null ? ` (${pct(curBidBps)} raw)` : !pastExpiry && !atMaturity && curQ?.yieldBps != null ? ` · ${bp(curQ.yieldBps - curReqBidBps)}` : ''}`
          : 'no bid covers this',
        shownBidBps != null ? 'bid' : null,
      ],
      [
        `Best ask (≥${cmp.effCover}%)`,
        askPrice != null ? amtU(askPrice, market) : '—',
        curAskBps != null ? `${pct(curAskBps)} competing` : 'no competing ask',
      ],
    ];
    return { statusTag, cells };
  }, [showSlider, pathData, curOffset, expOffset, overlay, market, cmp.effCover, showFeeBid]);

  // Inspected competing ask (clicked dot), kept inline so the user never loses their Studio draft.
  const pickedAsk = pickedAskId ? askById.get(pickedAskId) : null;
  const pickedDot = pickedAskId ? (rb.dots || []).find(q => q.id === pickedAskId) : null;
  const pickedInfo = pickedAsk ? askInfo(pickedAsk, st) : null;

  const showCoverToggle = allowAllCoversToggle && isOracle && normalizedOrderCover > MIN_COVER;
  const coverMismatchNote = isOracle && matchCover && cmp.effBidCover < cmp.effCover;
  const roleKey = overlay?.type === 'curve' ? overlay.side : overlay?.role || 'borrow';

  return (
    <div className={s.editor}>
      <div className={s.editorBar}>
        {modeToggle}
        <Seg
          size="sm"
          label="Y-axis unit"
          value={metric}
          onChange={onMetricChange}
          options={metricOptions(market, refF, faceIsSample)}
        />
        <span className={s.spacer} />
        {showCoverToggle ? (
          <Check checked={matchCover} onChange={setMatchCover}>
            Cover ≥ {normalizedOrderCover}%{' '}
            <Tip text={`Comparing against competing orders with at least your collateralization (${normalizedOrderCover}%). Uncheck to view the whole ≥ 125% market.`} />
          </Check>
        ) : (
          <Tag tone={isOracle ? 'line' : 'warn'} title={isOracle ? `Comparing against orders with cover ≥ ${cmp.effCover}%` : 'Maturity-rule orders have no oracle cover ratio; showing ≥ 125% market for reference'}>
            {isOracle ? `Cover ≥ ${cmp.effCover}%` : 'Ref: ≥ 125% cover'}
          </Tag>
        )}
      </div>

      {verdict && (
        <div className={`${s.compareBanner} ${verdict.tone === 'bid' ? s.compareBannerBid : verdict.tone === 'warn' ? s.compareBannerWarn : ''}`}>
          <Icon name={verdict.tone === 'bid' ? 'bolt' : verdict.tone === 'warn' ? 'alert' : 'curve'} size={14} />
          <div>
            <strong>{verdict.text}</strong>
            <small>
              {metricDirectionNote(metric, roleKey, market)}
              {metric === 'abs' && (faceNote || (faceIsSample ? ` Prices shown per ${amtU(refF, market)} face (enter an amount for your exact figures).` : ` Prices shown for ${amtU(refF, market)} repaid at maturity.`))}
              {coverMismatchNote && ` (Bids shown accept your ${cmp.effBidCover}% liquidation ratio.)`}
            </small>
          </div>
        </div>
      )}

      <Chart
        height={320}
        label={`Your order compared against the ${market} yield curve`}
        margin={margin}
        x={{
          domain: [0, maxD],
          format: axisDays,
          ticks: [0, 30, 60, 90, 120, 180, 270, 365, 540, 730].filter(v => v <= maxD),
        }}
        y={{
          domain: yd,
          format: v => formatMetricTick(v, metric, ySpan, market),
        }}
        layers={layers}
        hover={hover}
      />

      {showSlider && sliderProps && (
        <MaturityTimeSlider
          h={h}
          expiryH={overlay.expiryH}
          maturityH={maturing ? overlay.maturityH : null}
          offset={curOffset}
          onChange={setTimeOffset}
          role={overlay.role}
          statusTag={sliderProps.statusTag}
          summaryCells={sliderProps.cells}
        />
      )}

      {(pickedAsk || pickedDot) && (
        <div className={s.pickedAskBar}>
          <div>
            <strong>
              {pickedAsk ? `${KIND[pickedAsk.kind] || 'Listing'} · ${short(pickedAsk.id)}` : `Listing ${short(pickedDot.id)}`}
            </strong>
            <small>
              {pickedAsk && pickedInfo?.q
                ? `${pricingName(pickedAsk)} · ${pct(pickedInfo.q.yield)} APR · ${days(pickedInfo.q.d)} · Size ${amtU(pickedInfo.q.cost, market)}${pickedInfo.cov != null ? ` · ${Math.round(pickedInfo.cov)}% cover` : ''}`
                : `${pct(pickedDot.yield)} APR · ${days(pickedDot.d)} · ${amtU(priceForYield(refF, pickedDot.yield, pickedDot.d), market)} equiv.`}
            </small>
          </div>
          <Link
            className={`${s.btn} ${s.btn_ghost} ${s.btnSm}`}
            to={`${ROOT}/bond?id=${pickedAskId}`}
            target="_blank"
            rel="noopener noreferrer"
            title="Opens in a new tab so you keep your draft here"
          >
            Open terms <Icon name="external" size={12} />
          </Link>
          <button type="button" className={s.iconBtn} onClick={() => setPickedAskId(null)} aria-label="Dismiss inspected listing">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      <div className={s.studioChartFoot}>
        <div className={s.legend}>
          <span>
            <i style={overlay?.side === 'offer' ? { background: USER } : { background: PAPER, boxShadow: `0 0 0 1px ${ASK}` }} />
            {overlay?.side === 'offer' ? 'Your offer' : overlay?.role === 'sell' ? 'Your sale' : 'Your order'}
          </span>
          <span><i style={{ background: BID }} />Best bid</span>
          {showFeeBid && <span><i style={{ background: 'none', borderTop: `2px dashed ${BID}`, height: 0, borderRadius: 0 }} />Bid after ~{num(feeMeta.feeErg, 3, 0)} ERG fee</span>}
          {windows.length > 0 && <span><i style={{ background: ASK }} />Window asks</span>}
          <span><i className={s.dot} style={{ background: ASK }} />Asks · click to inspect</span>
          {showSlider && maturing && <span><i style={{ background: 'none', borderTop: `2px dashed ${WARN}`, height: 0, borderRadius: 0 }} />After expiry</span>}
          {showSlider && maturing && <span><i className={s.dot} style={{ background: WARN }} />Expiry</span>}
          <Check checked={showFills} onChange={setShowFills}>Fills · 10d</Check>
          <Check checked={showOffers} onChange={setShowOffers}>Every bid curve</Check>
        </div>
        <div className={s.studioChartMeta}>
          {editHint && <span>{editHint}</span>}
          <Tip text="Same market curve as the Advanced rate book. Competing asks have cover ≥ the filter shown; bids accept that cover (and your liquidation ratio). Ctrl + scroll or +/− zooms.">
            <span>Curves from {rb.searched.bids} of {rb.searched.bidTotal} bids · {rb.searched.asks} of {rb.searched.askTotal} asks</span>
          </Tip>
        </div>
      </div>
    </div>
  );
}
