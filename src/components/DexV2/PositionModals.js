import React, { useEffect, useMemo, useState } from 'react';
import * as api from './api';
import { dx } from './store';
import { Callout, Modal, Seg } from './ui';
import { Guardrails, PresetPicker, guardrails, presetFeeStrings, suggestClPreset } from './presets';
import {
  big,
  computeCLOffsetsForRange,
  decimalsOf,
  fmtNanoErg,
  fmtPct,
  fmtPrice,
  fmtRaw,
  pairVolatility,
  presetDepth,
  rangeDepth,
  rangeForDepth,
  rawUnitsPerErg,
  shortId,
} from './math';
import s from './dexv2.module.css';

const SCALE_PRESETS = [25, 50, 75, 125, 150, 200];

const CL_RECONFIG_PRESETS = [
  ['current', 'Keep current', null, null],
  ['narrow', '±5%', 0.95, 1.05],
  ['wide', '±20%', 0.8, 1.25],
  ['broad', '±50%', 0.65, 1.55],
];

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
      icon="layers"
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
 * Redeem a full-range provision, backed by `POST /dex/v2/hub/redeem/check` and `POST /dex/v2/hub/redeem`.
 * Handles both normal redemptions (requiring a current fee checkpoint) and last-provision pool closure
 * (`closesPool: true`), which deletes the pool and its vault and returns everything they hold.
 */
export function RedeemProvisionModal({ prov, pool, st, onClose, onClosedPool }) {
  const [check, setCheck] = useState(null);
  const [loading, setLoading] = useState(true);
  const [ackClose, setAckClose] = useState(false);
  const [busy, setBusy] = useState(null); // 'claim' | 'redeem'
  const [err, setErr] = useState(null);
  const [liveProvId, setLiveProvId] = useState(prov.provisionBoxId);

  const liveProv =
    (st.provisions || []).find((p) => p.provisionBoxId === liveProvId) || prov;
  const livePool = (st.pools || []).find((p) => p.poolId === liveProv.poolId) || pool;

  const tx = st.tokens[liveProv.tokenX] ?? { tokenId: liveProv.tokenX, ticker: shortId(liveProv.tokenX, 4, 2), decimals: 0 };
  const ty = st.tokens[liveProv.tokenY] ?? { tokenId: liveProv.tokenY, ticker: shortId(liveProv.tokenY, 4, 2), decimals: 0 };
  const decX = decimalsOf(tx);
  const decY = decimalsOf(ty);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .checkHubOp('redeem', { poolId: liveProv.poolId, provisionBoxId: liveProv.provisionBoxId })
      .then((res) => {
        if (alive) {
          setCheck(res);
          setErr(null);
        }
      })
      .catch((e) => alive && setErr(e?.message || 'Could not preview redemption.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [liveProv.poolId, liveProv.provisionBoxId, livePool?.poolBoxId]);

  const closesPool = check?.closesPool ?? !!liveProv.closesPool;
  const hasAccrued = big(liveProv.accruedX) > 0n || big(liveProv.accruedY) > 0n;
  const hasPending = big(liveProv.pendingX) > 0n || big(liveProv.pendingY) > 0n;
  const needsCheckpoint =
    !closesPool &&
    (liveProv.checkpointCurrent === false ||
      hasAccrued ||
      (check?.warnings || []).some((w) => /checkpoint|claim/i.test(w)));

  const handleClaimFirst = async () => {
    setBusy('claim');
    setErr(null);
    try {
      const res = await api.executeHubOp('claim', {
        poolId: liveProv.poolId,
        expectedPoolBoxId: livePool?.poolBoxId,
        provisionBoxId: liveProv.provisionBoxId,
      });
      if (res.provisionBoxId) setLiveProvId(res.provisionBoxId);
      dx.notify('Accrued fees claimed', `Tx ${shortId(res.txId)} · ready to redeem.`);
      await dx.refresh();
    } catch (e) {
      setErr(e?.message || 'Could not claim accrued fees.');
    } finally {
      setBusy(null);
    }
  };

  const handleRedeem = async () => {
    if (needsCheckpoint || (closesPool && !ackClose)) return;
    setBusy('redeem');
    setErr(null);
    try {
      const res = await api.executeHubOp('redeem', {
        poolId: liveProv.poolId,
        expectedPoolBoxId: check?.poolBoxId || livePool?.poolBoxId,
        provisionBoxId: liveProv.provisionBoxId,
      });
      const closed = res.closesPool ?? closesPool;
      dx.notify(
        closed ? 'Pool closed & redeemed' : 'Provision redeemed',
        closed
          ? `Tx ${shortId(res.txId)} · pool and vault deleted, all assets returned.`
          : `Tx ${shortId(res.txId)}`,
      );
      await dx.refresh();
      onClose();
      if (closed) onClosedPool?.();
    } catch (e) {
      setErr(e?.message || 'Redemption failed.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      title={closesPool ? 'Redeem & close pool' : 'Redeem full-range provision'}
      icon={closesPool ? 'alert' : 'wallet'}
      eyebrow={`${tx.ticker} / ${ty.ticker} · ${shortId(liveProv.provisionBoxId, 6, 4)}`}
      onClose={onClose}
      foot={
        <button
          type="button"
          className={`${s.cta} ${s.ctaModal}`}
          disabled={loading || !!busy || needsCheckpoint || (closesPool && !ackClose)}
          onClick={handleRedeem}
        >
          <span>
            {busy === 'redeem'
              ? closesPool
                ? 'Closing pool…'
                : 'Redeeming…'
              : needsCheckpoint
                ? 'Claim fees first'
                : closesPool
                  ? 'Redeem & delete pool'
                  : 'Redeem full position'}
          </span>
        </button>
      }
    >
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}

      {closesPool ? (
        <Callout tone="warn" icon="alert">
          <strong>This is the pool&apos;s last provision.</strong> Redeeming it deletes the pool and its vault
          permanently, returning everything they hold — reserves, unflushed and unclaimed fees, and the rent buffer —
          without needing a fee claim first.
        </Callout>
      ) : needsCheckpoint ? (
        <Callout tone="warn" icon="alert">
          <strong>Fee checkpoint behind.</strong> V2 requires a current checkpoint before redeeming a shared pool
          provision. Claim your accrued vault fees first so nothing is lost.
        </Callout>
      ) : null}

      {!closesPool && hasPending && (
        <Callout tone="plain" icon="info">
          This pool still holds{' '}
          <strong>
            {fmtRaw(liveProv.pendingX, decX)} {tx.ticker} · {fmtRaw(liveProv.pendingY, decY)} {ty.ticker}
          </strong>{' '}
          in unflushed fees for your share. Flush the pool and claim before redeeming if you want to collect them.
        </Callout>
      )}

      <dl className={s.rows}>
        <div>
          <dt>{closesPool ? 'Pool reserves returned' : 'Principal returned'}</dt>
          <dd className={s.good}>
            {fmtRaw(check?.amountX ?? liveProv.amountX, decX)} {tx.ticker} ·{' '}
            {fmtRaw(check?.amountY ?? liveProv.amountY, decY)} {ty.ticker}
          </dd>
        </div>
        {(closesPool || hasAccrued) && (
          <div>
            <dt>{closesPool ? 'Vault fees returned' : 'Accrued vault fees'}</dt>
            <dd className={s.good}>
              {fmtRaw(check?.accruedX ?? liveProv.accruedX, decX)} {tx.ticker} ·{' '}
              {fmtRaw(check?.accruedY ?? liveProv.accruedY, decY)} {ty.ticker}
            </dd>
          </div>
        )}
        {closesPool && check?.payoutNanoErg && (
          <div>
            <dt>Total ERG payout (incl. rent &amp; vault)</dt>
            <dd className={s.good}>{fmtNanoErg(check.payoutNanoErg, 4)} ERG</dd>
          </div>
        )}
        <div>
          <dt>Network fee</dt>
          <dd>{fmtNanoErg(check?.minerFeeNanoErg ?? 1_000_000n, 4)} ERG</dd>
        </div>
      </dl>

      {needsCheckpoint && (
        <button
          type="button"
          className={`${s.ghostBtn} ${s.fullWidthBtn}`}
          disabled={busy === 'claim'}
          onClick={handleClaimFirst}
        >
          {busy === 'claim' ? 'Claiming vault fees…' : 'Claim accrued fees now'}
        </button>
      )}

      {closesPool && (
        <label className={s.checkRow}>
          <input type="checkbox" checked={ackClose} onChange={(e) => setAckClose(e.target.checked)} />
          <span>
            <strong>I understand redeeming deletes this pool and its vault</strong> and burns the pool NFT, vault NFT,
            provision tokens and owner NFT.
          </span>
        </label>
      )}
    </Modal>
  );
}

/**
 * Confirmation modal before exiting a CL position (burning the owner NFT and withdrawing all reserves,
 * pending fees and rent buffer).
 */
export function ExitCLModal({ pos, st, onClose, onExited }) {
  const [exiting, setExiting] = useState(false);
  const [err, setErr] = useState(null);

  const tx = st?.tokens?.[pos.tokenX] ?? { tokenId: pos.tokenX, ticker: shortId(pos.tokenX, 4, 2), decimals: 0 };
  const ty = st?.tokens?.[pos.tokenY] ?? { tokenId: pos.tokenY, ticker: shortId(pos.tokenY, 4, 2), decimals: 0 };
  const decX = decimalsOf(tx);
  const decY = decimalsOf(ty);
  const hasFees = big(pos.pendingX) > 0n || big(pos.pendingY) > 0n;

  const submit = async () => {
    setExiting(true);
    setErr(null);
    try {
      const res = await api.executePositionOp(pos.positionId, 'exit', { expectedPoolBoxId: pos.poolBoxId });
      dx.notify('CL position exited', `Tx ${shortId(res.txId)} · reserves, fees & rent returned.`);
      await dx.refresh();
      onClose();
      onExited?.();
    } catch (e) {
      setErr(e?.message || 'Exit failed.');
    } finally {
      setExiting(false);
    }
  };

  return (
    <Modal
      title="Exit CL position"
      icon="wallet"
      eyebrow={`${tx.ticker} / ${ty.ticker} · ${shortId(pos.positionId, 8, 6)}`}
      onClose={onClose}
      foot={
        <button type="button" className={`${s.cta} ${s.ctaModal}`} disabled={exiting} onClick={submit}>
          <span>{exiting ? 'Exiting position…' : 'Exit & return all funds'}</span>
        </button>
      }
    >
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}

      <Callout tone="warn" icon="alert">
        Exiting permanently closes this CL position, burns its owner NFT, and returns all active reserves, pending fees
        and the rent buffer to your wallet in one transaction.
      </Callout>

      <dl className={s.rows}>
        <div>
          <dt>Active reserves returned</dt>
          <dd className={s.good}>
            {fmtRaw(pos.realX, decX)} {tx.ticker} · {fmtRaw(pos.realY, decY)} {ty.ticker}
          </dd>
        </div>
        {hasFees && (
          <div>
            <dt>Pending fees returned</dt>
            <dd className={s.good}>
              {fmtRaw(pos.pendingX, decX)} {tx.ticker} · {fmtRaw(pos.pendingY, decY)} {ty.ticker}
            </dd>
          </div>
        )}
        <div>
          <dt>Rent buffer returned</dt>
          <dd>{fmtNanoErg(pos.rentBuffer, 4)} ERG</dd>
        </div>
      </dl>
    </Modal>
  );
}

/**
 * Reconfigure a CL position's swap fees and price range (solved to exact virtualX / virtualY offsets).
 */
export function ConfigureCLModal({ pos, st, onClose }) {
  const tx = st?.tokens?.[pos.tokenX] ?? { tokenId: pos.tokenX, ticker: shortId(pos.tokenX, 4, 2), decimals: 0 };
  const ty = st?.tokens?.[pos.tokenY] ?? { tokenId: pos.tokenY, ticker: shortId(pos.tokenY, 4, 2), decimals: 0 };
  const decX = decimalsOf(tx);
  const decY = decimalsOf(ty);

  const [pubPct, setPubPct] = useState(String((10000 - Number(pos.policy?.[0] ?? 9900)) / 100));
  const [protPct, setProtPct] = useState(String((10000 - Number(pos.policy?.[1] ?? 9955)) / 100));
  const [paidPct, setPaidPct] = useState(String(Number(pos.policy?.[2] ?? 15) / 100));
  const [preset, setPreset] = useState('current');
  const clPresets = st?.presets?.cl || [];
  // The preset whose fees the position already charges, if any
  const [feePreset, setFeePreset] = useState(() => {
    const pub = 10000 - Number(pos.policy?.[0] ?? 0);
    const prot = 10000 - Number(pos.policy?.[1] ?? 0);
    const paid = Number(pos.policy?.[2] ?? -1);
    return (
      clPresets.find((p) => p.publicFeeBps === pub && p.protectedFeeBps === prot && p.paidOutBps === paid)?.id ?? null
    );
  });
  const vol = useMemo(() => pairVolatility(st?.pools, pos.tokenX, pos.tokenY), [st?.pools, pos.tokenX, pos.tokenY]);
  const volBps = vol.bps7d ?? vol.bps24h;
  const [minStr, setMinStr] = useState(() => (pos.minPrice > 0 ? String(Number(pos.minPrice.toPrecision(5))) : ''));
  const [maxStr, setMaxStr] = useState(() => (pos.maxPrice > 0 ? String(Number(pos.maxPrice.toPrecision(5))) : ''));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const spotRef = pos.currentPrice > 0 ? pos.currentPrice : 0;

  const applyPreset = (id) => {
    setPreset(id);
    if (id === 'current') {
      setMinStr(pos.minPrice > 0 ? String(Number(pos.minPrice.toPrecision(5))) : '');
      setMaxStr(pos.maxPrice > 0 ? String(Number(pos.maxPrice.toPrecision(5))) : '');
      return;
    }
    const found = CL_RECONFIG_PRESETS.find((x) => x[0] === id);
    if (!found || !(spotRef > 0)) return;
    setMinStr(String(Number((spotRef * found[2]).toPrecision(5))));
    setMaxStr(String(Number((spotRef * found[3]).toPrecision(5))));
  };

  const parsedMin = parseFloat(minStr) || 0;
  const parsedMax = parseFloat(maxStr) || 0;

  // One click: the preset's fees, and its range around the current price
  const applyFeePreset = (p) => {
    const f = presetFeeStrings(p);
    setFeePreset(p.id);
    setPubPct(f.pub);
    setProtPct(f.prot);
    setPaidPct(f.paid);
    const r = rangeForDepth(spotRef, presetDepth(p.offsetRange));
    if (r) {
      setPreset(null);
      setMinStr(String(Number(r.min.toPrecision(5))));
      setMaxStr(String(Number(r.max.toPrecision(5))));
    }
  };

  const solved = useMemo(() => {
    if (preset === 'current') {
      return {
        virtualX: big(pos.virtualX),
        virtualY: big(pos.virtualY),
        actualMin: pos.minPrice,
        actualMax: pos.maxPrice,
        impliedSpot: pos.currentPrice,
      };
    }
    return computeCLOffsetsForRange({
      realX: pos.realX,
      realY: pos.realY,
      pMin: parsedMin,
      pMax: parsedMax,
      decX,
      decY,
    });
  }, [preset, pos, parsedMin, parsedMax, decX, decY]);

  const warnings = guardrails({
    cl: true,
    depth: solved ? rangeDepth(solved.actualMin, solved.actualMax) : 0,
    volBps,
    pubBps: Math.round((parseFloat(pubPct) || 0) * 100),
    protBps: Math.round((parseFloat(protPct) || 0) * 100),
    litPair: pos.tokenX === st?.litTokenId || pos.tokenY === st?.litTokenId,
    rawPerErg: rawUnitsPerErg(pos.tokenX, spotRef, decY),
    tickerY: ty.ticker,
  });

  const submit = async () => {
    if (!solved) return;
    setSaving(true);
    setErr(null);
    try {
      const pubBps = Math.max(10, Math.min(500, Math.round((parseFloat(pubPct) || 1) * 100)));
      const protBps = Math.max(0, Math.min(pubBps, Math.round((parseFloat(protPct) || 0.45) * 100)));
      const paidBps = Math.max(0, Math.min(protBps, Math.round((parseFloat(paidPct) || 0.15) * 100)));
      const res = await api.executePositionOp(pos.positionId, 'configure', {
        expectedPoolBoxId: pos.poolBoxId,
        virtualX: String(solved.virtualX),
        virtualY: String(solved.virtualY),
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
      icon="sliders"
      eyebrow={`${tx.ticker} / ${ty.ticker} · ${shortId(pos.positionId, 8, 6)}`}
      onClose={onClose}
      foot={
        <button type="button" className={`${s.cta} ${s.ctaModal}`} disabled={saving || !solved} onClick={submit}>
          <span>{saving ? 'Updating…' : solved ? 'Save configuration' : 'Enter a valid price band'}</span>
        </button>
      }
    >
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}
      <PresetPicker
        kind="cl"
        presets={clPresets}
        value={feePreset}
        onPick={applyFeePreset}
        suggestedId={suggestClPreset(clPresets, volBps)}
        vol={vol}
      />
      <div className={s.threeCols}>
        <div className={s.formField}>
          <label htmlFor="cfg-prot" className={s.popLabel}>Protected %</label>
          <input
            id="cfg-prot"
            className={s.textIn}
            value={protPct}
            onChange={(e) => {
              setFeePreset(null);
              setProtPct(e.target.value);
            }}
          />
        </div>
        <div className={s.formField}>
          <label htmlFor="cfg-pub" className={s.popLabel}>Public %</label>
          <input
            id="cfg-pub"
            className={s.textIn}
            value={pubPct}
            onChange={(e) => {
              setFeePreset(null);
              setPubPct(e.target.value);
            }}
          />
        </div>
        <div className={s.formField}>
          <label htmlFor="cfg-paid" className={s.popLabel}>Paid-out %</label>
          <input
            id="cfg-paid"
            className={s.textIn}
            value={paidPct}
            onChange={(e) => {
              setFeePreset(null);
              setPaidPct(e.target.value);
            }}
          />
        </div>
      </div>

      <div className={s.formField}>
        <span className={s.popLabel}>Price band ({ty.ticker} per {tx.ticker})</span>
        <Seg
          label="CL range preset"
          className={s.segFull}
          options={CL_RECONFIG_PRESETS.map(([id, label]) => [id, label])}
          value={preset}
          onChange={applyPreset}
        />
      </div>

      <div className={s.twoCols}>
        <div className={s.formField}>
          <label htmlFor="cfg-min" className={s.popLabel}>Min price</label>
          <input
            id="cfg-min"
            className={s.textIn}
            inputMode="decimal"
            value={minStr}
            onChange={(e) => {
              setPreset(null);
              setMinStr(e.target.value.replace(/[^0-9.]/g, ''));
            }}
          />
        </div>
        <div className={s.formField}>
          <label htmlFor="cfg-max" className={s.popLabel}>Max price</label>
          <input
            id="cfg-max"
            className={s.textIn}
            inputMode="decimal"
            value={maxStr}
            onChange={(e) => {
              setPreset(null);
              setMaxStr(e.target.value.replace(/[^0-9.]/g, ''));
            }}
          />
        </div>
      </div>

      {solved && (
        <dl className={s.rows}>
          <div>
            <dt>Resulting band</dt>
            <dd>
              {fmtPrice(solved.actualMin)} – {fmtPrice(solved.actualMax)} {ty.ticker}
            </dd>
          </div>
          <div>
            <dt>Implied position spot</dt>
            <dd>
              {fmtPrice(solved.impliedSpot)} {ty.ticker}/{tx.ticker}
            </dd>
          </div>
        </dl>
      )}
      <Guardrails items={warnings} />
      <small className={s.fieldHint}>
        Updates virtual offsets and fees without moving your real reserves. Align the implied spot with the market so
        arbitrageurs don&apos;t immediately re-price it.
      </small>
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
      icon="positions"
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
