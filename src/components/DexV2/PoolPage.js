import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import { useHistory, useLocation } from '@docusaurus/router';
import { useBaseUrlUtils } from '@docusaurus/useBaseUrl';
import Shell, { V2_ROOT } from './Shell';
import PriceChart from './PriceChart';
import ActivityDropdown from './ActivityDropdown';
import CLMintCard from './CLMintCard';
import { EdgeAlert, RiskRows, edgeOf } from './risk';
import { ConfigureCLModal, ExitCLModal, RedeemProvisionModal } from './PositionModals';
import * as api from './api';
import { dx } from './store';
import { Callout, Icon, PairIcons, Seg, Tag, TokenIcon, useDismiss } from './ui';
import {
  REFRESH_AGE_BLOCKS,
  big,
  decimalsOf,
  fmtApr,
  fmtBps,
  fmtCompact,
  fmtNanoErg,
  fmtPct,
  fmtPrice,
  fmtErgValue,
  fmtRaw,
  parseRaw,
  poolApr,
  rawToInputStr,
  poolFees,
  routingLpMaxBps,
  shortId,
  toNum,
} from './math';
import { VolatilityLine } from './presets';
import { RoundTripRows, depositBudget, refusesShares } from './RoundTrip';
import s from './dexv2.module.css';

const SCALE_PRESETS = [25, 50, 75, 125, 150, 200];

/** Inline full-range provision resizer (`POST /dex/v2/hub/resize[/check]`). */
function FullRangeResizePanel({ pool, provisions, tokX, tokY, decX, decY, st, onSwitchAdd }) {
  const [selectedId, setSelectedId] = useState(() => provisions[0]?.provisionBoxId || '');
  const [scalePct, setScalePct] = useState(125);
  // A share count taken from the check's suggestion, until the size is changed again
  const [sharesOverride, setSharesOverride] = useState(null);
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    if (!provisions.some((p) => p.provisionBoxId === selectedId)) {
      setSelectedId(provisions[0]?.provisionBoxId || '');
    }
  }, [provisions, selectedId]);

  const prov = provisions.find((p) => p.provisionBoxId === selectedId) || provisions[0] || null;
  const curShares = big(prov?.shares ?? 0);
  const pctNum = Math.max(10, Math.min(500, Math.round(Number(scalePct) || 100)));
  const newShares = useMemo(() => {
    if (curShares <= 0n) return 0n;
    if (sharesOverride != null) return sharesOverride;
    const raw = (curShares * BigInt(pctNum)) / 100n;
    return raw > 0n ? raw : 1n;
  }, [curShares, pctNum, sharesOverride]);
  const pickPct = (v) => {
    setSharesOverride(null);
    setScalePct(v);
  };
  const deltaShares = newShares - curShares;
  // The target as a percentage of the current size, to two places once a suggested count replaces the slider's
  const shownPct = sharesOverride != null && curShares > 0n ? Number((newShares * 10000n) / curShares) / 100 : pctNum;
  const unchanged = !prov || deltaShares === 0n;

  const localEst = useMemo(() => {
    if (!prov) return null;
    const absDelta = deltaShares < 0n ? -deltaShares : deltaShares;
    const supply = big(pool.liveSupply || prov.totalSupply || 1n);
    const rx = big(pool.realX);
    const ry = big(pool.realY);
    const amtX = rx > 0n && supply > 0n ? (rx * absDelta) / supply : 0n;
    const amtY = ry > 0n && supply > 0n ? (ry * absDelta) / supply : 0n;
    const nextSupply = supply + deltaShares;
    const nextShare = nextSupply > 0n ? Number(newShares) / Number(nextSupply) : 0;
    const nextX = deltaShares >= 0n ? big(prov.amountX) + amtX : big(prov.amountX) > amtX ? big(prov.amountX) - amtX : 0n;
    const nextY = deltaShares >= 0n ? big(prov.amountY) + amtY : big(prov.amountY) > amtY ? big(prov.amountY) - amtY : 0n;
    return { amountX: amtX, amountY: amtY, nextX, nextY, nextShare };
  }, [prov, deltaShares, pool, newShares]);

  useEffect(() => {
    if (!prov || unchanged) {
      setCheck(null);
      return undefined;
    }
    const ac = new AbortController();
    const t = setTimeout(() => {
      api
        .checkHubOp(
          'resize',
          { poolId: pool.poolId, provisionBoxId: prov.provisionBoxId, shares: String(newShares), ...depositBudget(st, pool) },
          { signal: ac.signal },
        )
        .then((res) => setCheck(res))
        .catch(() => setCheck(null));
    }, 180);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [pool.poolId, prov?.provisionBoxId, newShares, unchanged]);

  if (!st.hasKey) {
    return (
      <Callout icon="lock">
        Connect your API key to resize your provisions on this pool.{' '}
        <button type="button" className={s.inlineLink} onClick={dx.openSettings}>
          Open settings
        </button>
      </Callout>
    );
  }

  if (!prov) {
    return (
      <div className={s.liqStack}>
        <p className={s.emptyNote}>You hold no full-range provision on this pool yet.</p>
        <button type="button" className={`${s.ghostBtn} ${s.fullWidthBtn}`} onClick={onSwitchAdd}>
          Add liquidity first
        </button>
      </div>
    );
  }

  const deltaX = check ? big(check.amountX) : localEst.amountX;
  const deltaY = check ? big(check.amountY) : localEst.amountY;
  const growing = deltaShares > 0n;
  const hasAccrued = big(prov.accruedX) > 0n || big(prov.accruedY) > 0n;
  const shortX = growing && st.wallet && deltaX > (st.balances[pool.tokenX] ?? 0n);
  const shortY = growing && st.wallet && deltaY > (st.balances[pool.tokenY] ?? 0n);

  const refused = growing && refusesShares(check);
  const handleResize = async () => {
    if (unchanged || shortX || shortY || refused) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.executeHubOp('resize', {
        poolId: pool.poolId,
        expectedPoolBoxId: pool.poolBoxId,
        provisionBoxId: prov.provisionBoxId,
        shares: String(newShares),
      });
      dx.notify(
        growing ? 'Liquidity increased' : 'Liquidity reduced',
        `Tx ${shortId(res.txId)}${hasAccrued ? ' · accrued fees claimed' : ''}`,
      );
      pickPct(100);
      await dx.refresh();
    } catch (e) {
      setErr(e?.message || 'Resize failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={s.liqStack}>
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}

      {provisions.length > 1 && (
        <div className={s.formField}>
          <label htmlFor="pool-prov-sel" className={s.popLabel}>Provision</label>
          <select
            id="pool-prov-sel"
            className={s.provSelect}
            value={prov.provisionBoxId}
            onChange={(e) => {
              setSharesOverride(null);
              setSelectedId(e.target.value);
            }}
          >
            {provisions.map((p) => (
              <option key={p.provisionBoxId} value={p.provisionBoxId}>
                {shortId(p.provisionBoxId, 6, 4)} · {fmtPct((p.shareBps || 0) / 10000)}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className={s.resizePanel}>
        <div className={s.resizeHead}>
          <strong>Target position size</strong>
          <span className={s.resizePctBadge}>
            {shownPct}% {shownPct === 100 ? '(no change)' : shownPct > 100 ? `(+${Math.round((shownPct - 100) * 100) / 100}%)` : `(−${Math.round((100 - shownPct) * 100) / 100}%)`}
          </span>
        </div>
        <input
          type="range"
          className={s.scaleSlider}
          min={10}
          max={300}
          step={5}
          value={Math.min(300, pctNum)}
          onChange={(e) => pickPct(Number(e.target.value))}
          aria-label="Target provision percentage"
        />
        <div className={s.scalePills}>
          {SCALE_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              className={`${s.scalePill} ${pctNum === p ? s.scalePillOn : ''}`}
              onClick={() => pickPct(p)}
            >
              {p}%
            </button>
          ))}
        </div>
        <div className={s.formField}>
          <label htmlFor="pool-resize-pct" className={s.popLabel}>Custom target % (10–500)</label>
          <input
            id="pool-resize-pct"
            className={s.textIn}
            type="number"
            min={10}
            max={500}
            value={scalePct}
            onChange={(e) => pickPct(e.target.value)}
          />
        </div>
      </div>

      <dl className={s.rows}>
        <div>
          <dt>Current principal</dt>
          <dd>
            {fmtRaw(prov.amountX, decX)} {tokX.ticker} · {fmtRaw(prov.amountY, decY)} {tokY.ticker}
          </dd>
        </div>
        {!unchanged && (
          <div>
            <dt>{growing ? 'Deposited from wallet' : 'Returned to wallet'}</dt>
            <dd className={growing ? '' : s.good}>
              {growing ? '+' : '−'}
              {fmtRaw(deltaX, decX)} {tokX.ticker} · {growing ? '+' : '−'}
              {fmtRaw(deltaY, decY)} {tokY.ticker}
            </dd>
          </div>
        )}
        <div>
          <dt>New principal</dt>
          <dd>
            {fmtRaw(localEst.nextX, decX)} {tokX.ticker} · {fmtRaw(localEst.nextY, decY)} {tokY.ticker}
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
              {fmtRaw(prov.accruedX, decX)} {tokX.ticker} · {fmtRaw(prov.accruedY, decY)} {tokY.ticker}
            </dd>
          </div>
        )}
      </dl>

      {growing && (
        <RoundTripRows check={check} tokX={tokX} tokY={tokY} decX={decX} decY={decY} onUseShares={setSharesOverride} />
      )}

      <button
        type="button"
        className={`${s.cta} ${shortX || shortY || refused ? s.ctaBad : ''}`}
        disabled={busy || unchanged || shortX || shortY || refused}
        onClick={handleResize}
      >
        <span>
          {busy
            ? 'Resizing…'
            : unchanged
              ? 'Choose a new size'
              : shortX
                ? `Not enough ${tokX.ticker}`
                : shortY
                  ? `Not enough ${tokY.ticker}`
                  : refused
                    ? 'Returns nothing at once'
                    : growing
                    ? `Increase to ${shownPct}%`
                    : `Reduce to ${pctNum}%`}
        </span>
      </button>
    </div>
  );
}

/** Dedicated Flush panel for full-range pools: shows pending pool fees, LP accrued fees, fee splits, and flushes to vault. */
function FullRangeFlushPanel({ pool, provisions, fees, aprVal, fees24Erg, tokX, tokY, decX, decY, st, busy, onFlush, onClaim }) {
  const [check, setCheck] = useState(null);

  useEffect(() => {
    const ac = new AbortController();
    api
      .checkHubOp('flush', { poolId: pool.poolId }, { signal: ac.signal })
      .then((res) => setCheck(res))
      .catch(() => setCheck(null));
    return () => ac.abort();
  }, [pool.poolId, pool.poolBoxId]);

  const pendingX = big(check?.amountX ?? pool.pendingX);
  const pendingY = big(check?.amountY ?? pool.pendingY);
  const hasPending = pendingX > 0n || pendingY > 0n;

  const pendingErg = toNum(pendingX, decX) * (tokX.erg || 0) + toNum(pendingY, decY) * (tokY.erg || 0);

  const liveSupply = big(pool.liveSupply || 1_000_000_000_000n);
  const myTotalShares = useMemo(
    () => (provisions || []).reduce((acc, pr) => acc + big(pr.shares), 0n),
    [provisions],
  );
  const myShareFrac = liveSupply > 0n ? Number(myTotalShares) / Number(liveSupply) : 0;
  const myFlushX = liveSupply > 0n && myTotalShares > 0n ? (pendingX * myTotalShares) / liveSupply : 0n;
  const myFlushY = liveSupply > 0n && myTotalShares > 0n ? (pendingY * myTotalShares) / liveSupply : 0n;

  const myAccruedX = useMemo(
    () => (provisions || []).reduce((acc, pr) => acc + big(pr.accruedX), 0n),
    [provisions],
  );
  const myAccruedY = useMemo(
    () => (provisions || []).reduce((acc, pr) => acc + big(pr.accruedY), 0n),
    [provisions],
  );
  const hasAccrued = myAccruedX > 0n || myAccruedY > 0n;
  const firstClaimable = (provisions || []).find((pr) => big(pr.accruedX) > 0n || big(pr.accruedY) > 0n);

  const compProtBps = Math.max(0, fees.protectedBps - fees.protectedPaidBps);
  const compPubBps = Math.max(0, fees.publicBps - fees.publicPaidBps);
  const minerFee = big(check?.minerFeeNanoErg ?? 1_000_000n);

  return (
    <div className={s.liqStack}>
      <div className={s.flushBox}>
        <div className={s.flushBoxHead}>
          <span>Pending fees ready to flush</span>
          {pendingErg > 0 && <small>{fmtErgValue(pendingErg)}</small>}
        </div>
        <div className={s.flushTokenGrid}>
          <div className={s.flushToken}>
            <TokenIcon id={pool.tokenX} ticker={tokX.ticker} size={24} />
            <div>
              <strong>{fmtRaw(pendingX, decX)}</strong>
              <small>{tokX.ticker}</small>
            </div>
          </div>
          <div className={s.flushToken}>
            <TokenIcon id={pool.tokenY} ticker={tokY.ticker} size={24} />
            <div>
              <strong>{fmtRaw(pendingY, decY)}</strong>
              <small>{tokY.ticker}</small>
            </div>
          </div>
        </div>
      </div>

      <dl className={s.rows}>
        {myTotalShares > 0n && (
          <div>
            <dt>Your share of this flush ({fmtPct(myShareFrac)})</dt>
            <dd className={hasPending ? s.good : ''}>
              {fmtRaw(myFlushX, decX)} {tokX.ticker} · {fmtRaw(myFlushY, decY)} {tokY.ticker}
            </dd>
          </div>
        )}
        {st.hasKey && provisions.length > 0 && (
          <div>
            <dt>Your accrued fees in vault</dt>
            <dd className={hasAccrued ? s.good : ''}>
              {fmtRaw(myAccruedX, decX)} {tokX.ticker} · {fmtRaw(myAccruedY, decY)} {tokY.ticker}
            </dd>
          </div>
        )}
        <div>
          <dt>Paid-out fee rate</dt>
          <dd>
            {fmtBps(fees.protectedPaidBps)} prot · {fmtBps(fees.publicPaidBps)} pub
          </dd>
        </div>
        <div>
          <dt>Auto-compounded fee</dt>
          <dd>
            {fmtBps(compProtBps)} prot · {fmtBps(compPubBps)} pub
          </dd>
        </div>
        {(aprVal != null || fees24Erg > 0) && (
          <div>
            <dt>24h fees · Est. APR</dt>
            <dd className={aprVal ? s.good : ''}>
              {fees24Erg > 0 ? `${fmtCompact(fees24Erg)} ERG` : '—'}
              {aprVal != null ? ` · ${fmtApr(aprVal)}` : ''}
            </dd>
          </div>
        )}
        <div>
          <dt>Network fee</dt>
          <dd>{fmtNanoErg(minerFee, 4)} ERG</dd>
        </div>
      </dl>

      <p className={s.popNote}>
        Flushing is permissionless: it moves accrued paid-out fees from the pool box into the fee vault so every
        liquidity provider can claim their share.
      </p>

      <button
        type="button"
        className={s.cta}
        disabled={!st.connected || (st.hasKey && (!hasPending || busy === 'flush'))}
        onClick={() => {
          if (!st.hasKey) return dx.openSettings();
          onFlush();
        }}
      >
        <span>
          {!st.hasKey
            ? 'Connect your client'
            : busy === 'flush'
              ? 'Flushing to vault…'
              : hasPending
                ? 'Flush fees to vault'
                : 'No pending fees to flush'}
        </span>
      </button>

      {st.hasKey && firstClaimable && (
        <button
          type="button"
          className={`${s.ghostBtn} ${s.fullWidthBtn}`}
          disabled={busy === 'claim'}
          onClick={() => onClaim(firstClaimable.provisionBoxId)}
        >
          {busy === 'claim' ? 'Claiming…' : 'Claim your vault fees now'}
        </button>
      )}
    </div>
  );
}

/** Inline CL position manage & resize panel on owned CL pool pages. */
function ManageCLPanel({ pos, poolAprVal, tokX, tokY, decX, decY, st, busy, onOp, onConfigure, onExit }) {
  const [scalePct, setScalePct] = useState(125);
  const [resizing, setResizing] = useState(false);
  const [err, setErr] = useState(null);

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
  const shortX = growing && st.wallet && deltaX > (st.balances[pos.tokenX] ?? 0n);
  const shortY = growing && st.wallet && deltaY > (st.balances[pos.tokenY] ?? 0n);
  const hasFees = big(pos.pendingX) > 0n || big(pos.pendingY) > 0n;

  const handleResizeCL = async () => {
    if (unchanged || shortX || shortY) return;
    setResizing(true);
    setErr(null);
    try {
      const res = await api.executePositionOp(pos.positionId, 'resize', {
        expectedPoolBoxId: pos.poolBoxId,
        virtualX: String(newVx),
      });
      dx.notify('CL position resized', `Tx ${shortId(res.txId)}`);
      setScalePct(100);
      await dx.refresh();
    } catch (e) {
      setErr(e?.message || 'Resize failed.');
    } finally {
      setResizing(false);
    }
  };

  return (
    <div className={s.liqStack}>
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}

      <EdgeAlert pos={pos} onConfigure={onConfigure} />
      <dl className={s.rows}>
        <div>
          <dt>Status</dt>
          <dd className={edgeOf(pos).tone === 'good' ? s.good : s.warn}>{edgeOf(pos).label}</dd>
        </div>
        {poolAprVal != null && (
          <div>
            <dt>Est. APR (24h)</dt>
            <dd className={s.good}>{fmtApr(poolAprVal)}</dd>
          </div>
        )}
        <div>
          <dt>Active band</dt>
          <dd>
            {fmtPrice(pos.minPrice)} – {fmtPrice(pos.maxPrice)} {tokY.ticker}
          </dd>
        </div>
        <div>
          <dt>Reserves</dt>
          <dd>
            {fmtRaw(pos.realX, decX)} {tokX.ticker} · {fmtRaw(pos.realY, decY)} {tokY.ticker}
          </dd>
        </div>
        <div>
          <dt>Unclaimed fees</dt>
          <dd className={hasFees ? s.good : ''}>
            {fmtRaw(pos.pendingX, decX)} {tokX.ticker} · {fmtRaw(pos.pendingY, decY)} {tokY.ticker}
          </dd>
        </div>
        <RiskRows pos={pos} st={st} />
      </dl>

      <div className={s.resizePanel}>
        <div className={s.resizeHead}>
          <strong>Resize liquidity</strong>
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
          aria-label="CL liquidity scale"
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
        {!unchanged && (
          <dl className={s.rows} style={{ padding: 0 }}>
            <div>
              <dt>{growing ? 'Deposited' : 'Returned'}</dt>
              <dd className={growing ? '' : s.good}>
                {growing ? '+' : '−'}
                {fmtRaw(deltaX, decX)} {tokX.ticker} · {growing ? '+' : '−'}
                {fmtRaw(deltaY, decY)} {tokY.ticker}
              </dd>
            </div>
          </dl>
        )}
        <button
          type="button"
          className={`${s.ghostBtn} ${s.fullWidthBtn}`}
          disabled={resizing || unchanged || shortX || shortY}
          onClick={handleResizeCL}
        >
          {resizing
            ? 'Resizing…'
            : unchanged
              ? 'Select a new scale'
              : shortX
                ? `Not enough ${tokX.ticker}`
                : shortY
                  ? `Not enough ${tokY.ticker}`
                  : `Scale liquidity to ${pctNum}%`}
        </button>
      </div>

      <button
        type="button"
        className={s.cta}
        disabled={busy === 'sweep' || !hasFees}
        onClick={() => onOp('sweep')}
      >
        <span>{busy === 'sweep' ? 'Sweeping…' : hasFees ? 'Sweep accrued fees' : 'No fees to sweep'}</span>
      </button>

      <div className={s.twoCols}>
        <button type="button" className={s.ghostBtn} onClick={onConfigure}>
          Configure range
        </button>
        <button type="button" className={s.ghostBtn} onClick={onExit}>
          Exit position
        </button>
      </div>
    </div>
  );
}

function PoolDetailView({ st }) {
  const { search } = useLocation();
  const history = useHistory();
  const { withBaseUrl } = useBaseUrlUtils();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const poolId = useMemo(
    () => params.get('id') || st.hubPoolId || st.pools[0]?.poolId,
    [params, st.hubPoolId, st.pools],
  );
  const pool = useMemo(() => (st.pools || []).find((p) => p.poolId === poolId) || st.pools[0] || null, [st.pools, poolId]);

  const isCLPool = pool?.kind === 'CL';
  const [tab, setTab] = useState('add'); // 'add' | 'resize' | 'remove' | 'flush' | 'cl' | 'manage'
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const [clDraftBand, setClDraftBand] = useState(null);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [exitOpen, setExitOpen] = useState(false);
  const [redeemProv, setRedeemProv] = useState(null);

  // Full-range deposit state
  const [depXStr, setDepXStr] = useState('');
  // A share count taken from the check's suggestion, until the amount is typed again
  const [depShares, setDepShares] = useState(null);
  const [depCheck, setDepCheck] = useState(null);

  const moreRef = useRef(null);
  useDismiss(moreRef, moreOpen, () => setMoreOpen(false));

  const tokX = pool ? st.tokens[pool.tokenX] ?? { tokenId: pool.tokenX, ticker: shortId(pool.tokenX, 4, 2), decimals: 0 } : null;
  const tokY = pool ? st.tokens[pool.tokenY] ?? { tokenId: pool.tokenY, ticker: shortId(pool.tokenY, 4, 2), decimals: 0 } : null;
  const decX = decimalsOf(tokX);
  const decY = decimalsOf(tokY);

  const myProvisions = useMemo(
    () => (st.provisions || []).filter((pr) => pr.poolId === pool?.poolId),
    [st.provisions, pool?.poolId],
  );
  const myPosition = useMemo(
    () => (st.positions || []).find((pos) => pos.positionId === pool?.poolId),
    [st.positions, pool?.poolId],
  );

  // Sync default tab when switching pools or honouring `?tab=`
  useEffect(() => {
    const qTab = params.get('tab');
    if (isCLPool) {
      setTab(qTab === 'cl' ? 'cl' : myPosition ? 'manage' : 'cl');
    } else if (qTab && ['add', 'resize', 'remove', 'flush', 'cl'].includes(qTab)) {
      setTab(qTab);
    } else {
      setTab('add');
    }
  }, [pool?.poolId, isCLPool, !!myPosition, params]);

  // Paired Y & share preview for full-range deposit
  const depXRaw = useMemo(() => parseRaw(depXStr, decX) ?? 0n, [depXStr, decX]);
  const depEst = useMemo(() => {
    if (!pool || pool.kind !== 'full-range' || depXRaw <= 0n) return null;
    const rx = big(pool.realX);
    const ry = big(pool.realY);
    const supply = big(pool.liveSupply || 1_000_000_000_000n);
    if (rx <= 0n || ry <= 0n) return null;
    const shares = depShares ?? (depXRaw * supply) / rx;
    if (shares <= 0n) return null;
    const amountX = (rx * shares + supply - 1n) / supply;
    const amountY = (ry * shares + supply - 1n) / supply;
    const sharePct = Number(shares) / Number(supply + shares);
    return { shares, amountX, amountY, sharePct };
  }, [pool, depXRaw, depShares]);
  const depRefused = refusesShares(depCheck);
  const applyDepShares = (shares) => {
    const rx = big(pool.realX);
    const supply = big(pool.liveSupply || 1_000_000_000_000n);
    setDepShares(shares);
    setDepXStr(rawToInputStr((rx * shares + supply - 1n) / supply, decX, decX));
  };

  useEffect(() => {
    if (tab !== 'add' || !pool || pool.kind !== 'full-range' || !depEst) {
      setDepCheck(null);
      return undefined;
    }
    const ac = new AbortController();
    const t = setTimeout(() => {
      api
        .checkHubOp('deposit', { poolId: pool.poolId, shares: String(depEst.shares), ...depositBudget(st, pool) }, { signal: ac.signal })
        .then((r) => setDepCheck(r))
        .catch(() => setDepCheck(null));
    }, 220);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [tab, pool?.poolId, depEst?.shares]);

  const rangeBand =
    tab === 'cl' && clDraftBand
      ? clDraftBand
      : myPosition
        ? { min: myPosition.minPrice, max: myPosition.maxPrice }
        : null;

  if (!pool || !tokX || !tokY) {
    return (
      <div className={s.emptyPage}>
        <h2>{st.loading ? 'Loading pool…' : 'Pool not found'}</h2>
        <Link to={`${V2_ROOT}/pools`} className={s.ghostBtn}>
          Back to pools
        </Link>
      </div>
    );
  }

  const fees = poolFees(pool);
  const aprVal = poolApr(pool, st.tokens);
  const fees24Erg = toNum(pool.fees24hErg || 0, 9);
  const refreshAt = pool.creationHeight ? Number(pool.creationHeight) + REFRESH_AGE_BLOCKS : null;
  const poolRefreshable = isCLPool
    ? !!myPosition?.refreshEligible || (refreshAt != null && st.height > refreshAt)
    : refreshAt != null && st.height > refreshAt;

  const copyText = (val, label) => {
    navigator.clipboard?.writeText(val);
    dx.notify(`Copied ${label}`, shortId(val, 10, 8), 'plain');
    setMoreOpen(false);
  };

  const runHubAction = async (op, body, okTitle) => {
    setBusy(op);
    setErr(null);
    try {
      const res = await api.executeHubOp(op, { poolId: pool.poolId, expectedPoolBoxId: pool.poolBoxId, ...body });
      dx.notify(okTitle, `Tx ${shortId(res.txId)}`, 'good');
      setDepXStr('');
      await dx.refresh();
    } catch (e) {
      setErr(e?.message || `Failed to ${op}.`);
    } finally {
      setBusy(null);
    }
  };

  const handlePositionOp = async (op) => {
    setBusy(op);
    setErr(null);
    try {
      const res = await api.executePositionOp(pool.poolId, op, { expectedPoolBoxId: pool.poolBoxId });
      dx.notify(`CL position ${op} complete`, `Tx ${shortId(res.txId)}`);
      await dx.refresh();
    } catch (e) {
      setErr(e?.message || `Failed to ${op} position.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={s.pageStack}>
      <div className={s.poolTopBar}>
        <div className={s.poolCrumb}>
          <Link to={`${V2_ROOT}/pools`} className={s.quiet}>
            Pools
          </Link>
          <Icon name="right" size={13} />
          <PairIcons a={pool.tokenX} b={pool.tokenY} tickerA={tokX.ticker} tickerB={tokY.ticker} size={24} />
          <h1>
            {tokX.ticker} / {tokY.ticker}
          </h1>
          {pool.isHub ? (
            <Tag tone="prot">Hub</Tag>
          ) : isCLPool ? (
            <Tag tone="ask">CL position</Tag>
          ) : (
            <Tag tone="plain">Full range</Tag>
          )}
          {aprVal != null && aprVal > 0 && <Tag tone="good">{fmtApr(aprVal)} APR</Tag>}
        </div>

        <div className={s.poolTopRight}>
          <Link
            to={`${V2_ROOT}?in=${encodeURIComponent(pool.tokenX)}&out=${encodeURIComponent(pool.tokenY)}`}
            className={s.ghostBtn}
          >
            Swap pair
          </Link>
          <div className={s.menuWrap} ref={moreRef}>
            <button
              type="button"
              className={s.ghostBtn}
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
            >
              More <Icon name="down" size={14} />
            </button>
            {moreOpen && (
              <div className={s.menu} role="menu">
                <button
                  type="button"
                  disabled={!poolRefreshable || !!busy}
                  title={poolRefreshable ? 'Renew the pool box before storage rent is charged' : 'Not yet eligible for storage-rent refresh'}
                  onClick={() => {
                    setMoreOpen(false);
                    if (!st.hasKey) return dx.openSettings();
                    if (isCLPool) handlePositionOp('refresh');
                    else runHubAction('refresh', {}, 'Pool box refreshed');
                  }}
                >
                  <Icon name="refresh" size={15} />
                  <span>
                    <strong>Refresh pool box</strong>
                    <small>
                      {poolRefreshable
                        ? 'Storage rent renewal · eligible now'
                        : refreshAt
                          ? `Storage rent renewal · eligible at #${refreshAt.toLocaleString('en-US')}`
                          : 'Storage rent renewal · not yet eligible'}
                    </small>
                  </span>
                </button>
                {!isCLPool && (
                  <button
                    type="button"
                    disabled={!poolRefreshable || !!busy}
                    title={poolRefreshable ? 'Renew the fee vault box' : 'Not yet eligible for storage-rent refresh'}
                    onClick={() => {
                      setMoreOpen(false);
                      if (!st.hasKey) return dx.openSettings();
                      runHubAction('refresh-vault', {}, 'Vault box refreshed');
                    }}
                  >
                    <Icon name="refresh" size={15} />
                    <span>
                      <strong>Refresh vault</strong>
                      <small>
                        {poolRefreshable
                          ? 'Vault rent renewal · eligible now'
                          : refreshAt
                            ? `Vault rent renewal · eligible at #${refreshAt.toLocaleString('en-US')}`
                            : 'Vault rent renewal · not yet eligible'}
                      </small>
                    </span>
                  </button>
                )}
                <div className={s.menuSep} />
                <button type="button" onClick={() => copyText(pool.poolId, 'pool ID')}>
                  <Icon name="copy" size={15} />
                  <span>
                    <strong>Copy pool ID</strong>
                    <small>{shortId(pool.poolId, 10, 8)}</small>
                  </span>
                </button>
                <button type="button" onClick={() => copyText(pool.poolBoxId, 'box ID')}>
                  <Icon name="copy" size={15} />
                  <span>
                    <strong>Copy current box ID</strong>
                    <small>{shortId(pool.poolBoxId, 10, 8)}</small>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className={s.grid}>
        <div className={s.leftCol}>
          <PriceChart
            base={pool.tokenX}
            quote={pool.tokenY}
            pool={pool}
            st={st}
            showMetrics
            rangeBand={rangeBand}
          />
          <ActivityDropdown pool={pool} st={st} />
        </div>

        <div className={s.rightCol}>
          <section className={s.card} aria-label="Liquidity actions">
            <div className={s.cardHead}>
              <Seg
                label="Pool action"
                className={`${s.segFull} ${!isCLPool ? s.segFive : ''}`}
                options={
                  isCLPool
                    ? [
                        ...(myPosition ? [['manage', 'Manage']] : []),
                        ['cl', 'New CL'],
                      ]
                    : [
                        ['add', 'Add'],
                        ['resize', 'Resize'],
                        ['remove', 'Remove'],
                        ['flush', 'Flush'],
                        ['cl', 'CL'],
                      ]
                }
                value={tab}
                onChange={(v) => {
                  setTab(v);
                  setErr(null);
                }}
              />
            </div>

            {err && (
              <div className={s.directWarnWrap}>
                <Callout tone="bad" icon="alert">
                  {err}
                </Callout>
              </div>
            )}

            {/* ADD FULL-RANGE LIQUIDITY */}
            {tab === 'add' && !isCLPool && (
              <div className={s.liqStack}>
                <div className={`${s.field} ${s.fieldPay}`}>
                  <div className={s.fieldTop}>
                    <label htmlFor="dx-add-x">{tokX.ticker} deposit</label>
                    {st.wallet && (
                      <span className={s.fieldBal}>
                        <Icon name="wallet" size={12} /> {fmtRaw(st.balances[pool.tokenX] ?? 0n, decX)}
                      </span>
                    )}
                  </div>
                  <div className={s.fieldMain}>
                    <input
                      id="dx-add-x"
                      className={s.amount}
                      inputMode="decimal"
                      placeholder="0"
                      value={depXStr}
                      onChange={(e) => {
                        setDepShares(null);
                        setDepXStr(e.target.value.replace(/[^0-9.]/g, ''));
                      }}
                    />
                    <span className={s.tokenChipStatic}>
                      <TokenIcon id={pool.tokenX} ticker={tokX.ticker} size={22} />
                      {tokX.ticker}
                    </span>
                  </div>
                </div>

                <div className={`${s.field} ${s.fieldRecv}`}>
                  <div className={s.fieldTop}>
                    <span>Paired {tokY.ticker}</span>
                    {st.wallet && (
                      <span className={s.fieldBal}>
                        <Icon name="wallet" size={12} /> {fmtRaw(st.balances[pool.tokenY] ?? 0n, decY)}
                      </span>
                    )}
                  </div>
                  <div className={s.fieldMain}>
                    <input
                      className={s.amount}
                      readOnly
                      placeholder="0"
                      value={
                        depCheck
                          ? fmtRaw(depCheck.amountY, decY)
                          : depEst
                            ? fmtRaw(depEst.amountY, decY)
                            : ''
                      }
                    />
                    <span className={s.tokenChipStatic}>
                      <TokenIcon id={pool.tokenY} ticker={tokY.ticker} size={22} />
                      {tokY.ticker}
                    </span>
                  </div>
                </div>

                <dl className={s.rows}>
                  {aprVal != null && (
                    <div>
                      <dt>Est. APR (24h)</dt>
                      <dd className={s.good}>
                        {fmtApr(aprVal)}
                        {fees24Erg > 0 && <small> · {fmtCompact(fees24Erg)} ERG/24h</small>}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Pool reserves</dt>
                    <dd>
                      {fmtRaw(pool.realX, decX)} {tokX.ticker} · {fmtRaw(pool.realY, decY)} {tokY.ticker}
                    </dd>
                  </div>
                  <div>
                    <dt>Fees earned</dt>
                    <dd>
                      {fmtBps(fees.protectedBps)} protected · {fmtBps(fees.publicBps)} public
                    </dd>
                  </div>
                  <div>
                    <dt title="Trades routed through several pools pay a routing fee on their output; V2 pools on the route share it">
                      Routed trades
                    </dt>
                    <dd>up to {fmtBps(routingLpMaxBps(st.params))} of their output</dd>
                  </div>
                  <div>
                    <dt>Price</dt>
                    <dd>
                      <VolatilityLine vol={{ bps7d: pool.volatility7dBps ?? null, bps24h: pool.volatility24hBps ?? null }} />
                    </dd>
                  </div>
                  {depEst && (
                    <div>
                      <dt>Estimated pool share</dt>
                      <dd className={s.good}>{fmtPct(depEst.sharePct)}</dd>
                    </div>
                  )}
                </dl>

                <RoundTripRows check={depCheck} tokX={tokX} tokY={tokY} decX={decX} decY={decY} onUseShares={applyDepShares} />

                <button
                  type="button"
                  className={`${s.cta} ${depRefused ? s.ctaBad : ''}`}
                  disabled={!st.connected || (st.hasKey && (!depEst || depRefused || busy === 'deposit'))}
                  onClick={() => {
                    if (!st.hasKey) return dx.openSettings();
                    runHubAction('deposit', { shares: String(depEst.shares) }, 'Liquidity added');
                  }}
                >
                  <span>
                    {!st.hasKey
                      ? 'Connect your client'
                      : busy === 'deposit'
                        ? 'Depositing…'
                        : depRefused
                          ? 'Returns nothing at once'
                          : depEst
                          ? 'Add liquidity'
                          : 'Enter an amount'}
                  </span>
                </button>
              </div>
            )}

            {/* RESIZE FULL-RANGE LIQUIDITY */}
            {tab === 'resize' && !isCLPool && (
              <FullRangeResizePanel
                pool={pool}
                provisions={myProvisions}
                tokX={tokX}
                tokY={tokY}
                decX={decX}
                decY={decY}
                st={st}
                onSwitchAdd={() => setTab('add')}
              />
            )}

            {/* REMOVE / CLAIM FULL-RANGE PROVISIONS */}
            {tab === 'remove' && !isCLPool && (
              <div className={s.liqStack}>
                {!st.hasKey ? (
                  <Callout icon="lock">
                    Connect your API key to load your provisions on this pool.{' '}
                    <button type="button" className={s.inlineLink} onClick={dx.openSettings}>
                      Open settings
                    </button>
                  </Callout>
                ) : !myProvisions.length ? (
                  <p className={s.emptyNote}>You hold no provisions on this pool yet. Switch to Add to deposit.</p>
                ) : (
                  myProvisions.map((pr) => {
                    const hasFees = big(pr.accruedX) > 0n || big(pr.accruedY) > 0n;
                    const hasPending = big(pr.pendingX ?? 0) > 0n || big(pr.pendingY ?? 0) > 0n;
                    const behind = !pr.closesPool && (hasFees || pr.checkpointCurrent === false);
                    return (
                      <div key={pr.provisionBoxId} className={s.provSummary}>
                        <div className={s.provHead}>
                          <strong>Your position · {fmtPct((pr.shareBps || 0) / 10000)}</strong>
                          {pr.closesPool && <Tag tone="warn">Sole LP · closes pool</Tag>}
                          <small>{shortId(pr.provisionBoxId, 6, 4)}</small>
                        </div>
                        <dl className={s.rows}>
                          <div>
                            <dt>Principal</dt>
                            <dd>
                              {fmtRaw(pr.amountX, decX)} {tokX.ticker} · {fmtRaw(pr.amountY, decY)} {tokY.ticker}
                            </dd>
                          </div>
                          <div>
                            <dt>Accrued fees</dt>
                            <dd className={hasFees ? s.good : ''}>
                              {fmtRaw(pr.accruedX, decX)} {tokX.ticker} · {fmtRaw(pr.accruedY, decY)} {tokY.ticker}
                            </dd>
                          </div>
                          {hasPending && (
                            <div>
                              <dt>Unflushed pool share</dt>
                              <dd>
                                {fmtRaw(pr.pendingX, decX)} {tokX.ticker} · {fmtRaw(pr.pendingY, decY)} {tokY.ticker}{' '}
                                {!pr.closesPool && (
                                  <button type="button" className={s.inlineLink} onClick={() => setTab('flush')}>
                                    Flush
                                  </button>
                                )}
                              </dd>
                            </div>
                          )}
                        </dl>

                        {behind && (
                          <button
                            type="button"
                            className={s.cta}
                            disabled={busy === 'claim'}
                            onClick={() =>
                              runHubAction('claim', { provisionBoxId: pr.provisionBoxId }, 'Fees claimed to wallet')
                            }
                          >
                            <span>{busy === 'claim' ? 'Claiming…' : 'Claim accrued fees'}</span>
                          </button>
                        )}

                        {behind && (
                          <p className={s.popNote}>
                            V2 only redeems a shared-pool provision once its fee checkpoint is current. Claim first,
                            then redeem.
                          </p>
                        )}

                        <button
                          type="button"
                          className={`${s.ghostBtn} ${s.fullWidthBtn}`}
                          disabled={!!busy}
                          onClick={() => setRedeemProv(pr)}
                        >
                          {pr.closesPool ? 'Redeem & close pool' : 'Redeem full position'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* FLUSH PENDING POOL FEES */}
            {tab === 'flush' && !isCLPool && (
              <FullRangeFlushPanel
                pool={pool}
                provisions={myProvisions}
                fees={fees}
                aprVal={aprVal}
                fees24Erg={fees24Erg}
                tokX={tokX}
                tokY={tokY}
                decX={decX}
                decY={decY}
                st={st}
                busy={busy}
                onFlush={() => runHubAction('flush', {}, 'Pending fees flushed to vault')}
                onClaim={(provisionBoxId) =>
                  runHubAction('claim', { provisionBoxId }, 'Fees claimed to wallet')
                }
              />
            )}

            {/* CL POSITION MINT */}
            {tab === 'cl' && (
              <CLMintCard
                tokenX={pool.tokenX}
                tokenY={pool.tokenY}
                referencePool={pool}
                st={st}
                onRangeChange={setClDraftBand}
                v2Root={V2_ROOT}
              />
            )}

            {/* MANAGE & RESIZE OWNED CL POSITION */}
            {tab === 'manage' && myPosition && (
              <ManageCLPanel
                pos={myPosition}
                poolAprVal={aprVal}
                tokX={tokX}
                tokY={tokY}
                decX={decX}
                decY={decY}
                st={st}
                busy={busy}
                onOp={handlePositionOp}
                onConfigure={() => setCfgOpen(true)}
                onExit={() => setExitOpen(true)}
              />
            )}
          </section>
        </div>
      </div>

      {cfgOpen && myPosition && <ConfigureCLModal pos={myPosition} st={st} onClose={() => setCfgOpen(false)} />}
      {exitOpen && myPosition && (
        <ExitCLModal
          pos={myPosition}
          st={st}
          onClose={() => setExitOpen(false)}
          onExited={() => history.push(withBaseUrl(`${V2_ROOT}/positions`))}
        />
      )}
      {redeemProv && (
        <RedeemProvisionModal
          prov={redeemProv}
          pool={pool}
          st={st}
          onClose={() => setRedeemProv(null)}
          onClosedPool={() => history.push(withBaseUrl(`${V2_ROOT}/pools`))}
        />
      )}
    </div>
  );
}

/** LithosDex V2 single-pool detail page (`/dex/v2/pool?id=...`). */
export default function PoolPage() {
  return (
    <Shell view="pool" title="Pool" description="Inspect a LithosDex V2 pool, its APR, recent activity, liquidity resizing, redemptions, storage-rent refreshes and CL ranges.">
      {(st) => <PoolDetailView st={st} />}
    </Shell>
  );
}
