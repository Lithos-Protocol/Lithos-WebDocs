/**
 * Fee and range presets for CL positions and full-range pools, read from `GET /dex/v2/status`, and
 * the guardrails shown beside them: narrow ranges on moving pairs, drawdown on volatile pairs, a 5%
 * public fee on a LIT pair, protected fees outside 0.21% to 1%, and coarse token precision.
 */
import React from 'react';
import { Callout, Tag } from './ui';
import {
  CL_PROT_MAX_BPS,
  CL_PROT_MIN_BPS,
  COARSE_RAW_UNITS_PER_ERG,
  NARROW_DEPTH,
  VOL_STABLE_BPS,
  VOL_VOLATILE_BPS,
  fmtAmt,
  fmtBps,
  fmtDepthBand,
} from './math';
import s from './dexv2.module.css';

/** The CL preset a pair's 7-day volatility points to; null without a reading. */
export function suggestClPreset(presets, volBps) {
  if (volBps == null || !presets?.length) return null;
  const want = volBps <= VOL_STABLE_BPS ? 'stable' : volBps >= VOL_VOLATILE_BPS ? 'volatile' : 'balanced';
  return presets.some((p) => p.id === want) ? want : null;
}

export function defaultPreset(presets) {
  return presets?.find((p) => p.default) || presets?.[0] || null;
}

/** Fee percentages a form holds, from a preset's bps. */
export function presetFeeStrings(p) {
  const pct = (bps) => String(+(Number(bps) / 100).toFixed(2));
  return {
    pub: pct(p.publicFeeBps),
    prot: pct(p.protectedFeeBps),
    paid: pct(p.paidOutBps ?? p.protectedPaidOutBps ?? 0),
    pubPaid: pct(p.publicPaidOutBps ?? 0),
    protPaid: pct(p.protectedPaidOutBps ?? 0),
    compound: pct(p.compoundShareBps ?? 0),
  };
}

/** "This pair moves 2.41% a day" from the 7-day reading, or the 24-hour one. */
export function VolatilityLine({ vol }) {
  const bps = vol?.bps7d ?? vol?.bps24h;
  if (bps == null) return <span className={s.volLine}>No volatility reading yet</span>;
  const tone = bps >= VOL_VOLATILE_BPS ? s.warn : bps <= VOL_STABLE_BPS ? s.good : '';
  return (
    <span className={s.volLine}>
      Moves <b className={tone}>{fmtBps(bps)}</b> a day{vol?.bps7d != null ? ' over 7 days' : ' today'}
    </span>
  );
}

/**
 * Preset cards. `value` is the picked preset's id, or null once the form is edited by hand.
 * `kind` is 'cl' or 'fullRange'.
 */
export function PresetPicker({ presets, value, onPick, suggestedId, kind, vol }) {
  if (!presets?.length) return null;
  return (
    <div className={s.formField}>
      <div className={s.formLabelRow}>
        <span className={s.popLabel}>Strategy</span>
        {kind === 'cl' && <VolatilityLine vol={vol} />}
      </div>
      <div className={s.presetGrid} role="radiogroup" aria-label="Fee and range preset">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={value === p.id}
            className={`${s.presetCard} ${value === p.id ? s.presetOn : ''}`}
            onClick={() => onPick(p)}
            title={p.guidance}
          >
            <span className={s.presetTop}>
              <strong>{p.name}</strong>
              {suggestedId === p.id ? <Tag tone="good">Suggested</Tag> : p.default ? <Tag tone="plain">Default</Tag> : null}
            </span>
            <span className={s.presetFees}>
              {fmtBps(p.protectedFeeBps)} <small>protected</small> · {fmtBps(p.publicFeeBps)} <small>public</small>
            </span>
            {kind === 'cl' && p.offsetRange && (
              <span className={s.presetSub}>{fmtDepthBand(p.offsetRange)} full-range depth</span>
            )}
          </button>
        ))}
      </div>
      {value == null ? (
        <small className={s.fieldHint}>Custom settings.</small>
      ) : (
        <small className={s.fieldHint}>{presets.find((p) => p.id === value)?.guidance}</small>
      )}
    </div>
  );
}

/**
 * The guardrail warnings for a fee and range choice. `depth` is the range's full-range multiple (0 for
 * a full-range pool), `volBps` the pair's daily volatility, `rawPerErg` raw tokenY per ERG.
 */
export function guardrails({ depth = 0, volBps = null, pubBps, protBps, litPair, rawPerErg = null, tickerY, cl }) {
  const out = [];
  const quiet = volBps != null && volBps <= VOL_STABLE_BPS;
  if (cl && depth >= NARROW_DEPTH && !quiet) {
    out.push({
      key: 'narrow',
      tone: 'warn',
      text: `This range is about ${Math.round(depth)}× deeper than full range, so a ${
        volBps != null ? `${fmtBps(volBps)} daily` : 'normal'
      } move takes it out of range fast. Ranges this narrow suit pegged or stable pairs.`,
    });
  }
  if (cl && volBps != null && volBps >= VOL_VOLATILE_BPS) {
    out.push({
      key: 'drawdown',
      tone: 'warn',
      text: `This pair moves about ${fmtBps(volBps)} a day. A concentrated position can lose more against holding than it earns in fees${
        depth > 4 ? '. Use the Volatile preset with a wide range, or a full-range pool' : ''
      }.`,
    });
  }
  if (litPair && pubBps >= 500) {
    out.push({
      key: 'lit500',
      tone: 'warn',
      text: 'A 5% public fee on a LIT pair sends public trades to other pools and lets this price drift. 1% to 3% suits pairs priced only in these pools.',
    });
  }
  if (protBps < CL_PROT_MIN_BPS) {
    out.push({
      key: 'protLow',
      tone: 'warn',
      text: `Under ${fmtBps(CL_PROT_MIN_BPS)}, Lithos blocks may not clear this pool beside other pools on the pair.`,
    });
  } else if (protBps > CL_PROT_MAX_BPS) {
    out.push({
      key: 'protHigh',
      tone: 'warn',
      text: `Over ${fmtBps(CL_PROT_MAX_BPS)}, orders on this pool cannot cross each other at the lower crossing fee.`,
    });
  }
  if (rawPerErg != null && rawPerErg > 0 && rawPerErg < COARSE_RAW_UNITS_PER_ERG) {
    out.push({
      key: 'coarse',
      tone: 'warn',
      text: `${tickerY} has about ${fmtAmt(rawPerErg)} raw units per ERG at this price, under ${COARSE_RAW_UNITS_PER_ERG.toLocaleString(
        'en-US',
      )}. Small swaps round coarsely.`,
    });
  }
  return out;
}

export function Guardrails({ items }) {
  if (!items?.length) return null;
  return items.map((g) => (
    <Callout key={g.key} tone={g.tone} icon="alert">
      {g.text}
    </Callout>
  ));
}
