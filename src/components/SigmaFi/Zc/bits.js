/* Small shared labels and marks used by the rate book, sidebar, pages and modals. */
import React from 'react';
import { askPath } from './math';
import { pct, days } from './format';
import s from './zc.module.css';

export const KIND = { order: 'New loan', unit: 'Bond', shares: 'Shares' };
const BID = 'var(--zc-bid)', ASK = 'var(--zc-ask)';
export const ASK_CURVE_HELP = 'APR if filled later, from now until the ask expires (or matures). A fixed price stores no curve, but its APR still climbs as maturity gets closer. A window order shows APR by the maturity the lender picks.';

export const RATE_HELP = 'Simple APR is the simple annualized yield to maturity: (repayment ÷ price paid − 1) × 262,800 ÷ blocks to maturity. It assumes repayment, is before fees and is not compounded. Slower blocks lower calendar returns.';
export const MATCH_HELP = 'Bids are lend offers: the least APR a lender accepts at each maturity. Asks are new loans, bonds and shares for sale at the APR they pay now. A match needs one ask’s APR to reach one bid’s curve at that ask’s maturity, plus the bid’s cover floor, maturity window, size and guard conditions.';
export const MATURITY_HELP = 'Up to: every order maturing from 1 day up to the chosen maturity, the range a lend offer with that longest maturity can buy. Around: orders near one maturity, within a band of about ±22%.';

export function pricingName(a) {
  if (a.pricing === 'window') return `Variable maturity · ${a.points?.length || 0}-pt curve`;
  if (a.pricing === 'yield') return !a.tp || a.tp.y0 === a.tp.y1 ? 'APR priced' : a.tp.y1 > a.tp.y0 ? 'APR · rising' : 'APR · falling';
  return a.kind === 'order' ? (a.mode === 'term' ? 'Fixed · term from fill' : 'Fixed') : 'Fixed price';
}

export function Spark({ points, w = 90, h = 22, color = BID }) {
  if (!points?.length) return <span className={s.dim}>flat</span>;
  const ys = points.map(p => p.y), lo = Math.min(...ys), hi = Math.max(...ys), d0 = points[0].d, d1 = points[points.length - 1].d;
  const X = d => (d1 === d0 ? w / 2 : (d - d0) / (d1 - d0) * (w - 4) + 2), Y = y => (hi === lo ? h / 2 : h - 3 - (y - lo) / (hi - lo) * (h - 6));
  return <svg width={w} height={h} aria-hidden="true" style={{ display: 'block' }}><path d={points.map((p, i) => `${i ? 'L' : 'M'}${X(p.d).toFixed(1)},${Y(p.y).toFixed(1)}`).join('')} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />{points.length === 1 && <circle cx={w / 2} cy={h / 2} r={2} fill={color} />}</svg>;
}

/* An ask's curve: APR by maturity for a window order, APR if filled later for everything else. */
export function AskSpark({ ask, h, w = 90, height = 22 }) {
  const pts = askPath(ask, h);
  const a = pts[0], b = pts[pts.length - 1];
  const title = !pts.length ? 'No quote' : ask.pricing === 'window'
    ? `APR by the maturity the lender picks: ${pct(a.y)} at ${days(a.d)}, ${pct(b.y)} at ${days(b.d)}`
    : pts.length === 1 ? `${pct(a.y)} now` : `APR if filled later: ${pct(a.y)} now, ${pct(b.y)} in ${days(b.d)}`;
  return <span title={title} style={{ display: 'inline-block', verticalAlign: 'middle' }}><Spark points={pts} w={w} h={height} color={ASK} /></span>;
}

/* The lend offer mark lives in ui.js (it uses the coin and the SigmaFi mark); re-exported here so
 * existing imports keep working. */
export { OfferMark } from './ui';
