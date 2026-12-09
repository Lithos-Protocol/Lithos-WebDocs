import React, { useEffect, useMemo, useState } from 'react';
import * as api from './api';
import { dx } from './store';
import { Callout, Modal } from './ui';
import { big, decimalsOf, fmtPct, fmtRaw, shortId } from './math';
import s from './dexv2.module.css';

const SCALE_PRESETS = [25, 50, 75, 125, 150, 200];

/**
 * Resize a full-range provision up (add liquidity to existing provision) or down (partial remove).
 * Calls `POST /dex/v2/hub/resize/check` for dry-run preview and `POST /dex/v2/hub/resize` on confirm.
 */
export function ResizeProvisionModal({ prov, pool, st, onClose }) {
  const [scalePct, setScalePct] = useState(125);
  const [check, setCheck] = useState(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const tx = st.tokens[prov.tokenX] ?? { tokenId: prov.tokenX, ticker: shortId(prov.tokenX, 4, 2), decimals: 0 };
  const ty = st.tokens[prov.tokenY] ?? { tokenId: prov.tokenY, ticker: shortId(prov.tokenY, 4, 2), decimals: 0 };
  const decX = decimalsOf(tx);
  const decY = decimalsOf(ty);

  const curShares = big(prov.shares);
  const pctNum = Math.max(10, Math.min(500, Math.round(Number(scalePct) || 100)));
  const newShares = useMemo(() => {
    const raw = (curShares * BigInt(pctNum)) / 100n;
    return raw > 0n ? raw : 1n;
  }, [curShares, pctNum]);
  const deltaShares = newShares - curShares;
  const unchanged = deltaShares === 0n;

  // Local instant preview while `/hub/resize/check` runs (or if client lacks `/check`)
  const localEst = useMemo(() => {
    const absDelta = deltaShares < 0n ? -deltaShares : deltaShares;
    const supply = big(pool?.liveSupply || prov.totalSupply || 1n);
    const rx = big(pool?.realX ?? 0);
    const ry = big(pool?.realY ?? 0);
    const amtX = rx > 0n && supply > 0n ? (rx * absDelta) / supply : (big(prov.amountX) * absDelta) / (curShares || 1n);
    const amtY = ry > 0n && supply > 0n ? (ry * absDelta) / supply : (big(prov.amountY) * absDelta) / (curShares || 1n);
    const nextSupply = supply + deltaShares;
    const nextShare = nextSupply > 0n ? Number(newShares) / Number(nextSupply) : 0;
    return {
      amountX: amtX,
      amountY: amtY,
      nextX: deltaShares >= 0n ? big(prov.amountX) + amtX : big(prov.amountX) > amtX ? big(prov.amountX) - amtX : 0n,
      nextY: deltaShares >= 0n ? big(prov.amountY) + amtY : big(prov.amountY) > amtY ? big(prov.amountY) - amtY : 0n,
      nextShare,
    };
  }, [deltaShares, pool, prov, curShares, newShares]);

  useEffect(() => {
    if (unchanged) {
      setCheck(null);
      return undefined;
    }
    const ac = new AbortController();
    const t = setTimeout(() => {
      api
        .checkHubOp(
          'resize',
          { poolId: prov.poolId, provisionBoxId: prov.provisionBoxId, shares: String(newShares) },
          { signal: ac.signal },
        )
        .then((res) => setCheck(res))
        .catch(() => setCheck(null));
    }, 180);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [prov.poolId, prov.provisionBoxId, newShares, unchanged]);

  const deltaX = check ? big(check.amountX) : localEst.amountX;
  const deltaY = check ? big(check.amountY) : localEst.amountY;
  const growing = deltaShares > 0n;
  const hasAccrued = big(prov.accruedX) > 0n || big(prov.accruedY) > 0n;

  const shortX = growing && st.wallet && deltaX > (st.balances[prov.tokenX] ?? 0n);
  const shortY = growing && st.wallet && deltaY > (st.balances[prov.tokenY] ?? 0n);

  const submit = async () => {
    if (unchanged || shortX || shortY) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await api.executeHubOp('resize', {
        poolId: prov.poolId,
        expectedPoolBoxId: pool?.poolBoxId,
        provisionBoxId: prov.provisionBoxId,
        shares: String(newShares),
      });
      dx.notify(
        growing ? 'Liquidity increased' : 'Liquidity reduced',
        `Tx ${shortId(res.txId)}${hasAccrued ? ' · accrued fees claimed to wallet' : ''}`,
      );
      await dx.refresh();
      onClose();
    } catch (e) {
      setErr(e?.message || 'Resize failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Resize full-range liquidity"
      eyebrow={`${tx.ticker} / ${ty.ticker} · ${shortId(prov.provisionBoxId, 6, 4)}`}
      onClose={onClose}
      foot={
        <button
          type="button"
          className={`${s.cta} ${s.ctaModal}`}
          disabled={saving || unchanged || shortX || shortY}
          onClick={submit}
        >
          <span>
            {saving
              ? 'Resizing…'
              : unchanged
                ? 'Choose a new size'
                : shortX
                  ? `Not enough ${tx.ticker}`
                  : shortY
                    ? `Not enough ${ty.ticker}`
                    : growing
                      ? `Increase to ${pctNum}%`
                      : `Reduce to ${pctNum}%`}
          </span>
        </button>
      }
    >
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}

      <div className={s.resizePanel}>
        <div className={s.resizeHead}>
          <strong>Target size</strong>
          <span className={s.resizePctBadge}>
            {pctNum}% {pctNum === 100 ? '(no change)' : pctNum > 100 ? `(+${pctNum - 100}%)` : `(−${100 - pctNum}%)`}
          </span>
        </div>
        <input
          type="range"
          className={s.scaleSlider}
          min={10}
          max={300}
          step={5}
          value={Math.min(300, pctNum)}
          onChange={(e) => setScalePct(Number(e.target.value))}
          aria-label="Target liquidity percentage"
        />
        <div className={s.scalePills}>
          {SCALE_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              className={`${s.scalePill} ${pctNum === p ? s.scalePillOn : ''}`}
              onClick={() => setScalePct(p)}
            >
              {p}%
            </button>
          ))}
        </div>
        <div className={s.formField}>
          <label htmlFor="res-prov-pct" className={s.popLabel}>Custom target % (10–500)</label>
          <input
            id="res-prov-pct"
            className={s.textIn}
            type="number"
            min={10}
            max={500}
            value={scalePct}
            onChange={(e) => setScalePct(e.target.value)}
          />
        </div>
      </div>

      <dl className={s.rows}>
        <div>
          <dt>Current principal</dt>
          <dd>
            {fmtRaw(prov.amountX, decX)} {tx.ticker} · {fmtRaw(prov.amountY, decY)} {ty.ticker}
          </dd>
        </div>
        {!unchanged && (
          <div>
            <dt>{growing ? 'Deposited from wallet' : 'Returned to wallet'}</dt>
            <dd className={growing ? '' : s.good}>
              {growing ? '+' : '−'}
              {fmtRaw(deltaX, decX)} {tx.ticker} · {growing ? '+' : '−'}
              {fmtRaw(deltaY, decY)} {ty.ticker}
            </dd>
          </div>
        )}
        <div>
          <dt>New principal</dt>
          <dd>
            {fmtRaw(localEst.nextX, decX)} {tx.ticker} · {fmtRaw(localEst.nextY, decY)} {ty.ticker}
          </dd>
        </div>
        <div>
          <dt>New pool share</dt>
          <dd>{fmtPct(localEst.nextShare)}</dd>
        </div>
        {hasAccrued && (
          <div>
            <dt>Accrued fees claimed</dt>
            <dd className={s.good}>
              {fmtRaw(prov.accruedX, decX)} {tx.ticker} · {fmtRaw(prov.accruedY, decY)} {ty.ticker}
            </dd>
          </div>
        )}
      </dl>

      {hasAccrued && (
        <p className={s.popNote}>
          Resizing settles your fee checkpoint and sends all accrued fees straight to your wallet in the same transaction.
        </p>
      )}
    </Modal>
  );
}

/**
 * Reconfigure a CL position's swap fees and virtual depth scale.
 */
export function ConfigureCLModal({ pos, onClose }) {
  const [pubPct, setPubPct] = useState(String((10000 - Number(pos.policy?.[0] ?? 9900)) / 100));
  const [protPct, setProtPct] = useState(String((10000 - Number(pos.policy?.[1] ?? 9955)) / 100));
  const [paidPct, setPaidPct] = useState(String(Number(pos.policy?.[2] ?? 15) / 100));
  const [scalePct, setScalePct] = useState('100');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const submit = async () => {
    setSaving(true);
    setErr(null);
    try {
      const pubBps = Math.max(10, Math.min(500, Math.round((parseFloat(pubPct) || 1) * 100)));
      const protBps = Math.max(0, Math.min(pubBps, Math.round((parseFloat(protPct) || 0.45) * 100)));
      const paidBps = Math.max(0, Math.min(protBps, Math.round((parseFloat(paidPct) || 0.15) * 100)));
      const factor = Math.max(10, Math.min(500, Number(scalePct) || 100));
      const newVx = (big(pos.virtualX) * BigInt(factor)) / 100n || 1n;
      const newVy = (big(pos.virtualY) * BigInt(factor)) / 100n || 1n;
      const res = await api.executePositionOp(pos.positionId, 'configure', {
        expectedPoolBoxId: pos.poolBoxId,
        virtualX: String(newVx),
        virtualY: String(newVy),
        fees: [String(10000 - pubBps), String(10000 - protBps), String(paidBps)],
      });
      dx.notify('CL position reconfigured', `Tx ${shortId(res.txId)}`);
      await dx.refresh();
      onClose();
    } catch (e) {
      setErr(e?.message || 'Reconfigure failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Configure CL position"
      eyebrow={shortId(pos.positionId, 8, 6)}
      onClose={onClose}
      foot={
        <button type="button" className={`${s.cta} ${s.ctaModal}`} disabled={saving} onClick={submit}>
          <span>{saving ? 'Updating…' : 'Save configuration'}</span>
        </button>
      }
    >
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}
      <div className={s.threeCols}>
        <div className={s.formField}>
          <label className={s.popLabel}>Protected %</label>
          <input className={s.textIn} value={protPct} onChange={(e) => setProtPct(e.target.value)} />
        </div>
        <div className={s.formField}>
          <label className={s.popLabel}>Public %</label>
          <input className={s.textIn} value={pubPct} onChange={(e) => setPubPct(e.target.value)} />
        </div>
        <div className={s.formField}>
          <label className={s.popLabel}>Paid-out %</label>
          <input className={s.textIn} value={paidPct} onChange={(e) => setPaidPct(e.target.value)} />
        </div>
      </div>
      <div className={s.formField}>
        <label className={s.popLabel}>Virtual depth scale (% of current)</label>
        <input
          className={s.textIn}
          type="number"
          min={10}
          max={500}
          value={scalePct}
          onChange={(e) => setScalePct(e.target.value)}
        />
        <small className={s.fieldHint}>100% keeps the current price range; higher narrows the range, lower widens it.</small>
      </div>
    </Modal>
  );
}

/**
 * Proportionally scale a CL position's liquidity up or down while preserving its price band.
 */
export function ResizeCLModal({ pos, st, onClose }) {
  const [scalePct, setScalePct] = useState(125);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const tx = st?.tokens?.[pos.tokenX] ?? { tokenId: pos.tokenX, ticker: shortId(pos.tokenX, 4, 2), decimals: 0 };
  const ty = st?.tokens?.[pos.tokenY] ?? { tokenId: pos.tokenY, ticker: shortId(pos.tokenY, 4, 2), decimals: 0 };
  const decX = decimalsOf(tx);
  const decY = decimalsOf(ty);

  const pctNum = Math.max(10, Math.min(500, Math.round(Number(scalePct) || 100)));
  const oldVx = big(pos.virtualX);
  const newVx = (oldVx * BigInt(pctNum)) / 100n || 1n;
  const oldRx = big(pos.realX);
  const oldRy = big(pos.realY);
  const newRx = oldVx > 0n ? (oldRx * newVx) / oldVx : oldRx;
  const newRy = oldVx > 0n ? (oldRy * newVx) / oldVx : oldRy;
  const growing = newVx > oldVx;
  const unchanged = newVx === oldVx;
  const deltaX = growing ? newRx - oldRx : oldRx - newRx;
  const deltaY = growing ? newRy - oldRy : oldRy - newRy;

  const shortX = growing && st?.wallet && deltaX > (st.balances[pos.tokenX] ?? 0n);
  const shortY = growing && st?.wallet && deltaY > (st.balances[pos.tokenY] ?? 0n);

  const submit = async () => {
    if (unchanged || shortX || shortY) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await api.executePositionOp(pos.positionId, 'resize', {
        expectedPoolBoxId: pos.poolBoxId,
        virtualX: String(newVx),
      });
      dx.notify('CL position resized', `Tx ${shortId(res.txId)}`);
      await dx.refresh();
      onClose();
    } catch (e) {
      setErr(e?.message || 'Resize failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Resize CL position"
      eyebrow={`${tx.ticker} / ${ty.ticker} · ${shortId(pos.positionId, 8, 6)}`}
      onClose={onClose}
      foot={
        <button
          type="button"
          className={`${s.cta} ${s.ctaModal}`}
          disabled={saving || unchanged || shortX || shortY}
          onClick={submit}
        >
          <span>
            {saving
              ? 'Resizing…'
              : unchanged
                ? 'Choose a new size'
                : shortX
                  ? `Not enough ${tx.ticker}`
                  : shortY
                    ? `Not enough ${ty.ticker}`
                    : `Scale to ${pctNum}%`}
          </span>
        </button>
      }
    >
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}

      <div className={s.resizePanel}>
        <div className={s.resizeHead}>
          <strong>New liquidity size</strong>
          <span className={s.resizePctBadge}>
            {pctNum}% {pctNum === 100 ? '(no change)' : pctNum > 100 ? `(+${pctNum - 100}%)` : `(−${100 - pctNum}%)`}
          </span>
        </div>
        <input
          type="range"
          className={s.scaleSlider}
          min={10}
          max={300}
          step={5}
          value={Math.min(300, pctNum)}
          onChange={(e) => setScalePct(Number(e.target.value))}
          aria-label="CL position liquidity scale"
        />
        <div className={s.scalePills}>
          {SCALE_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              className={`${s.scalePill} ${pctNum === p ? s.scalePillOn : ''}`}
              onClick={() => setScalePct(p)}
            >
              {p}%
            </button>
          ))}
        </div>
        <div className={s.formField}>
          <label htmlFor="res-cl-pct" className={s.popLabel}>Custom scale % (10–500)</label>
          <input
            id="res-cl-pct"
            className={s.textIn}
            type="number"
            min={10}
            max={500}
            value={scalePct}
            onChange={(e) => setScalePct(e.target.value)}
          />
        </div>
      </div>

      <dl className={s.rows}>
        <div>
          <dt>Current reserves</dt>
          <dd>
            {fmtRaw(oldRx, decX)} {tx.ticker} · {fmtRaw(oldRy, decY)} {ty.ticker}
          </dd>
        </div>
        {!unchanged && (
          <div>
            <dt>{growing ? 'Deposited from wallet' : 'Returned to wallet'}</dt>
            <dd className={growing ? '' : s.good}>
              {growing ? '+' : '−'}
              {fmtRaw(deltaX, decX)} {tx.ticker} · {growing ? '+' : '−'}
              {fmtRaw(deltaY, decY)} {ty.ticker}
            </dd>
          </div>
        )}
        <div>
          <dt>New reserves</dt>
          <dd>
            {fmtRaw(newRx, decX)} {tx.ticker} · {fmtRaw(newRy, decY)} {ty.ticker}
          </dd>
        </div>
      </dl>
      <small className={s.fieldHint}>
        Keeps your active price range identical while scaling depth up or down proportionally.
      </small>
    </Modal>
  );
}
