import { DAY } from './math';
import { AS_OF, HEIGHT } from './data';

const n = (v, d = 2, min = d) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: min });
export const num = n;
export const pct = (bps, d = 2) => (bps == null || !Number.isFinite(bps) ? '—' : `${n(bps / 100, d)}%`);
export const bp = v => (v == null ? '—' : `${v > 0 ? '+' : ''}${Math.round(v)} bp`);
export const dec = m => (m === 'ERG' ? 3 : 2);
export const amt = (v, m, d) => (v == null ? '—' : n(v, d ?? dec(m), m === 'ERG' ? 0 : 2));
export const amtU = (v, m, d) => `${amt(v, m, d)} ${m}`;
export const compact = v => (Math.abs(v) >= 1e6 ? `${n(v / 1e6, 2, 0)}M` : Math.abs(v) >= 1e4 ? `${n(v / 1e3, 1, 0)}k` : n(v, v < 100 ? 2 : 0, 0));

/* Durations show in days or in blocks. The Shell sets the unit from the bar toggle; every
 * duration below reads it, so one switch changes the whole app. */
let UNIT = 'days';
export const setUnit = u => { UNIT = u === 'blocks' ? 'blocks' : 'days'; };
export const unit = () => UNIT;
/* The demo chain height, for hover cards that say how far away a block is. */
let NOW = HEIGHT;
export const setNow = h => { NOW = h; };
export const nowH = () => NOW;

export const blocksShort = b => {
  const v = Math.round(b);
  return Math.abs(v) >= 1e6 ? `${n(v / 1e6, 2, 0)}M` : Math.abs(v) >= 1e4 ? `${n(v / 1e3, 1, 0)}k` : n(v, 0, 0);
};
export const daysOnly = blocks => {
  const dd = blocks / DAY;
  if (dd >= 365 * 1.5) return `${n(dd / 365, 1, 0)}y`;
  if (dd >= 1) return `${Math.round(dd)}d`;
  return `${Math.max(1, Math.round(blocks / 30))}h`;
};
/* Short duration: "30d" or "21.6k blk". */
export const days = blocks => (UNIT === 'blocks' ? `${blocksShort(blocks)} blk` : daysOnly(blocks));
/* Long duration: "~30 days" or "21,600 blocks". */
/* "~1 day", "~2.5 days": one decimal under ten days. */
const aboutDays = blocks => { const t = n(blocks / DAY, blocks < 10 * DAY ? 1 : 0, 0); return `~${t} day${t === '1' ? '' : 's'}`; };
export const durLong = blocks => (UNIT === 'blocks' ? `${n(Math.round(blocks), 0, 0)} blocks` : aboutDays(blocks));
/* Both units, for hover text. */
export const durBoth = blocks => `${n(Math.round(blocks), 0, 0)} blocks · ~${daysOnly(blocks)} at 2-minute blocks`;
export const tenorLabel = blocks => days(blocks);
/* A chart axis whose values are in days. */
export const axisDays = v => {
  if (UNIT === 'blocks') return v === 0 ? '0' : blocksShort(v * DAY);
  return v === 0 ? '0' : v >= 540 ? `${n(v / 365, 1, 0)}y` : v < 1 ? `${Math.round(v * 24)}h` : `${n(v, v < 10 ? 1 : 0, 0)}d`;
};
/* Same, for "from now" axes. */
export const axisFromNow = v => (v === 0 ? 'now' : axisDays(v));

export const ago = blocks => (UNIT === 'blocks' ? `${blocksShort(blocks)} blk` : blocks < 30 ? `${Math.max(1, blocks * 2)}m` : blocks < 720 ? `${Math.round(blocks / 30)}h` : `${Math.round(blocks / 720)}d`);
/* Heights map to dates from the fixture's anchor (block HEIGHT at AS_OF), 2 minutes a block.
 * `current` is unused; it stays so existing three-argument calls keep their options. */
export const dateAt = (height, current = HEIGHT, opts = { month: 'short', day: 'numeric' }) => {
  const d = new Date(AS_OF + (height - HEIGHT) * 120000);
  const sameYear = d.getUTCFullYear() === new Date(AS_OF).getUTCFullYear();
  return d.toLocaleDateString('en-US', { ...opts, ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
};
/* A height as a date, or as the block number in blocks mode. */
export const when = height => (UNIT === 'blocks' ? `#${n(height, 0, 0)}` : dateAt(height));
export const whenBoth = (height, now) => {
  const gap = now == null ? '' : height === now ? ' · now' : ` · ${height > now ? 'in ' : ''}${n(Math.abs(height - now), 0, 0)} blocks${height < now ? ' ago' : ''}`;
  return `Block #${n(height, 0, 0)} · ~${dateAt(height)}${gap}`;
};
/* The other unit, for the line under a duration box: blocks under days, ~days under blocks. */
export const durAlt = blocks => (UNIT === 'blocks' ? aboutDays(blocks) : `${n(Math.round(blocks), 0, 0)} block${Math.round(blocks) === 1 ? '' : 's'}`);
/* A height with both readings, the chosen unit first: "Dec 8 · #1,728,000" or "#1,728,000 · Dec 8". */
export const whenFull = height => (UNIT === 'blocks' ? `#${n(height, 0, 0)} · ${dateAt(height)}` : `${dateAt(height)} · #${n(height, 0, 0)}`);
export const short = id => `${id.slice(0, 6)}…${id.slice(-4)}`;
export const blocksFmt = b => n(b, 0, 0);
