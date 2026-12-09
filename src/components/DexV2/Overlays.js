import React, { useMemo, useState } from 'react';
import * as api from './api';
import { dx } from './store';
import { Callout, Icon, Modal, Tag, TokenIcon } from './ui';
import {
  blocksToTime,
  decimalsOf,
  findShortestPoolPath,
  fmtAmt,
  fmtBps,
  fmtErg,
  fmtNanoErg,
  fmtPct,
  fmtPrice,
  fmtErgValue,
  fmtRaw,
  shortId,
  toNum,
} from './math';
import s from './dexv2.module.css';

function execText(execErgNano, execLitRaw, litDecimals = 9) {
  const erg = fmtNanoErg(execErgNano);
  if (BigInt(execLitRaw || 0) > 0n) {
    return `${erg} ERG + ${fmtRaw(execLitRaw, litDecimals, 2)} LIT`;
  }
  return `${erg} ERG`;
}

/**
 * Pick a token from live V2 pools, verified tokens and wallet balances.
 * Unverified tokens carry an amber tag and require one explicit confirmation click before selecting.
 */
export function TokenModal({ side, current, other, st, onPick, onClose }) {
  const [q, setQ] = useState('');
  const [confirmUnverified, setConfirmUnverified] = useState(null);

  const tokensList = useMemo(() => Object.values(st.tokens || {}), [st.tokens]);

  const common = useMemo(() => {
    const wanted = ['ERG', 'LIT', 'SigUSD', 'rsBTC'];
    return wanted
      .map((tick) => tokensList.find((t) => t.ticker === tick))
      .filter(Boolean);
  }, [tokensList]);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return tokensList
      .filter((t) => {
        if (!needle) return true;
        return (
          t.ticker.toLowerCase().includes(needle) ||
          t.name.toLowerCase().includes(needle) ||
          t.tokenId.toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => {
        const aVal = toNum(st.balances[a.tokenId] ?? 0n, a.decimals) * (a.erg || 0);
        const bVal = toNum(st.balances[b.tokenId] ?? 0n, b.decimals) * (b.erg || 0);
        if (bVal !== aVal) return bVal - aVal;
        if (a.tokenId === 'ERG') return -1;
        if (b.tokenId === 'ERG') return 1;
        if (a.verified !== b.verified) return a.verified ? -1 : 1;
        return a.ticker.localeCompare(b.ticker);
      });
  }, [q, tokensList, st.balances]);

  const handleChoose = (t) => {
    if (!t.verified && confirmUnverified?.tokenId !== t.tokenId) {
      setConfirmUnverified(t);
      return;
    }
    setConfirmUnverified(null);
    onPick(t.tokenId);
  };

  return (
    <Modal title={side === 'in' ? 'You pay with' : 'You receive'} eyebrow="Select a token" onClose={onClose}>
      <label className={s.search}>
        <Icon name="search" size={15} />
        <input
          placeholder="Search name, ticker or paste a token id"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setConfirmUnverified(null);
          }}
          data-autofocus
        />
      </label>

      {common.length > 0 && (
        <div className={s.common}>
          {common.map((t) => (
            <button
              key={t.tokenId}
              type="button"
              className={t.tokenId === current ? s.commonOn : ''}
              onClick={() => handleChoose(t)}
            >
              <TokenIcon id={t.tokenId} ticker={t.ticker} size={18} />
              {t.ticker}
            </button>
          ))}
        </div>
      )}

      {confirmUnverified && (
        <div className={s.unverifiedGate}>
          <Callout tone="warn" icon="alert">
            <strong>{confirmUnverified.ticker} is unverified.</strong> Anyone can mint a token with any name on Ergo.
            Verify its token ID ({shortId(confirmUnverified.tokenId, 10, 8)}) before trading.
          </Callout>
          <div className={s.gateActions}>
            <button type="button" className={s.ghostSm} onClick={() => setConfirmUnverified(null)}>
              Cancel
            </button>
            <button type="button" className={s.warnBtn} onClick={() => onPick(confirmUnverified.tokenId)}>
              I checked the ID · Select {confirmUnverified.ticker}
            </button>
          </div>
        </div>
      )}

      <ul className={s.tokenList}>
        {list.map((t, i) => {
          const routed =
            !other ||
            t.tokenId === other ||
            !!findShortestPoolPath(st.pools, side === 'in' ? t.tokenId : other, side === 'in' ? other : t.tokenId);
          const balRaw = st.balances[t.tokenId] ?? 0n;
          const balNum = toNum(balRaw, t.decimals);
          return (
            <li key={t.tokenId} style={{ '--i': Math.min(i, 12) }}>
              <button
                type="button"
                className={`${s.tokenRow} ${t.tokenId === current ? s.tokenRowOn : ''} ${routed ? '' : s.tokenRowDim}`}
                onClick={() => handleChoose(t)}
              >
                <TokenIcon id={t.tokenId} ticker={t.ticker} size={32} />
                <span>
                  <strong className={s.tokenTitleLine}>
                    {t.ticker}
                    {!t.verified && <Tag tone="warn">Unverified</Tag>}
                  </strong>
                  <small>
                    {t.name}
                    {t.tokenId !== 'ERG' && !t.verified ? ` · ${shortId(t.tokenId, 6, 4)}` : ''}
                  </small>
                </span>
                {routed ? (
                  <span className={s.tokenBal}>
                    <strong>{balRaw > 0n ? fmtRaw(balRaw, t.decimals) : ''}</strong>
                    <small>{balNum > 0 && t.tokenId !== 'ERG' ? fmtErgValue(balNum * (t.erg || 0)) : ''}</small>
                  </span>
                ) : (
                  <span className={s.noRoute}>No route</span>
                )}
                {t.tokenId === current && <Icon name="check" size={16} className={s.tokenCheck} />}
              </button>
            </li>
          );
        })}
        {!list.length && <li className={s.empty}>No token matches “{q}”.</li>}
      </ul>
    </Modal>
  );
}

/**
 * Frozen confirmation sheet for Swap (Protected, Public order, Direct public swap,
 * implicit multi-hop / split) and TWAP streams. Auto-refresh never moves a quote you are confirming.
 */
export function ReviewModal({
  tradeKind,
  quote,
  tin,
  tout,
  amountRaw,
  minOutRaw,
  mode,
  settings,
  twap,
  st,
  placing,
  error,
  onConfirm,
  onClose,
}) {
  const tokIn = st.tokens[tin] ?? { tokenId: tin, ticker: shortId(tin), decimals: 0, erg: 0 };
  const tokOut = st.tokens[tout] ?? { tokenId: tout, ticker: shortId(tout), decimals: 0, erg: 0 };
  const litDec = decimalsOf(st.tokens[st.litTokenId]) || 9;
  const isTwap = tradeKind === 'twap';
  const prot = isTwap || mode === 'protected';
  const isDirect = !isTwap && mode === 'public' && settings.direct;

  const amtInNum = toNum(amountRaw, decimalsOf(tokIn));
  const amtOutNum = toNum(quote.amountOutRaw, decimalsOf(tokOut));
  const rate = amtInNum > 0 ? amtOutNum / amtInNum : 0;

  const eyebrow = isTwap
    ? `TWAP stream · ${twap.chunks} chunks`
    : prot
      ? 'Protected order'
      : isDirect
        ? 'Direct public swap'
        : 'Public order';

  const ctaLabel = placing
    ? 'Signing & sending…'
    : isTwap
      ? `Place TWAP (${twap.chunks} chunks)`
      : prot
        ? 'Place protected order'
        : isDirect
          ? 'Execute direct swap'
          : 'Place public order';

  return (
    <Modal
      title={isTwap ? 'Review TWAP stream' : 'Review swap'}
      eyebrow={eyebrow}
      onClose={onClose}
      foot={
        <button type="button" className={`${s.cta} ${s.ctaModal}`} onClick={onConfirm} disabled={placing} data-autofocus>
          <span>{ctaLabel}</span>
        </button>
      }
    >
      <div className={s.reviewAmounts}>
        <div>
          <small>{isTwap ? 'Total you sell' : 'You pay'}</small>
          <strong>
            {fmtRaw(amountRaw, decimalsOf(tokIn))} <span>{tokIn.ticker}</span>
          </strong>
          <em>{(tin !== 'ERG' && fmtErgValue(amtInNum * (tokIn.erg || 0))) || '\u00A0'}</em>
          <TokenIcon id={tin} ticker={tokIn.ticker} size={36} />
        </div>
        <div className={s.reviewArrow}>
          <Icon name="arrowDown" size={15} stroke={2} />
        </div>
        <div className={s.reviewOut}>
          <small>{isTwap ? 'Estimated total received' : 'You receive'}</small>
          <strong>
            {fmtRaw(quote.amountOutRaw, decimalsOf(tokOut))} <span>{tokOut.ticker}</span>
          </strong>
          <em>{(tout !== 'ERG' && fmtErgValue(amtOutNum * (tokOut.erg || 0))) || '\u00A0'}</em>
          <TokenIcon id={tout} ticker={tokOut.ticker} size={36} />
        </div>
      </div>

      {isDirect ? (
        <Callout tone="warn" icon="alert">
          <strong>Direct swap contention risk.</strong> This transaction spends the pool box directly right now. If
          another trade or a Lithos block moves the pool first, it will fail to fill (no-fill) and need retrying.
        </Callout>
      ) : (
        <div className={`${s.reviewMode} ${prot ? s.reviewProt : ''}`}>
          <Icon name={isTwap ? 'repeat' : prot ? 'shieldCheck' : 'bolt'} size={18} />
          <span>
            <strong>
              {isTwap
                ? `TWAP · ${twap.chunks} protected chunks`
                : prot
                  ? 'Protected · next Lithos block'
                  : 'Public · next normal block'}
            </strong>
            <small>
              {isTwap
                ? `Sells ${fmtRaw(quote.chunkInRaw, decimalsOf(tokIn))} ${tokIn.ticker} per chunk across Lithos blocks (at least ${twap.minInterval} block${twap.minInterval === 1 ? '' : 's'} apart). Cancel any time to reclaim unfilled funds.`
                : prot
                  ? 'Fills at one shared price with every other order on the pair. Cancel any time before it fills.'
                  : 'An executor fills it in the next normal block. Cancel any time before it fills.'}
            </small>
          </span>
        </div>
      )}

      {error && (
        <Callout tone="bad" icon="alert">
          {error}
        </Callout>
      )}

      <dl className={s.rows}>
        <div>
          <dt>Rate</dt>
          <dd>
            1 {tokIn.ticker} = {fmtPrice(rate)} {tokOut.ticker}
          </dd>
        </div>
        <div>
          <dt>{isTwap ? 'Minimum per chunk' : 'Minimum received'}</dt>
          <dd>
            {isTwap
              ? `${fmtRaw(quote.chunkMinOutRaw, decimalsOf(tokOut))} ${tokOut.ticker}`
              : `${fmtRaw(minOutRaw, decimalsOf(tokOut))} ${tokOut.ticker}`}{' '}
            <small>({fmtPct(settings.slippage, 1)} slippage)</small>
          </dd>
        </div>
        {isTwap && (
          <div>
            <dt>Schedule</dt>
            <dd>
              {twap.chunks} × {fmtRaw(quote.chunkInRaw, decimalsOf(tokIn))} {tokIn.ticker} · every {twap.minInterval}{' '}
              {twap.minInterval === 1 ? 'block' : 'blocks'}
            </dd>
          </div>
        )}
        <div>
          <dt>Route</dt>
          <dd>{quote.routeSummary}</dd>
        </div>
        {quote.effectiveFeeBps != null && (
          <div>
            <dt>Pool fee</dt>
            <dd>{fmtBps(quote.effectiveFeeBps)}</dd>
          </div>
        )}
        <div>
          <dt>{isTwap ? 'Lithos fee (per chunk)' : prot ? 'Lithos fee' : isDirect ? 'Network fee' : 'Executor fee'}</dt>
          <dd>
            {isDirect
              ? '~0.001 ERG'
              : execText(quote.execErgNano, quote.execLitRaw, litDec)}
            {isTwap && <small> · × {twap.chunks}</small>}
          </dd>
        </div>
        {isTwap && quote.streamValueNano != null && (
          <div>
            <dt>Total ERG locked</dt>
            <dd>{fmtNanoErg(quote.streamValueNano, 4)} ERG</dd>
          </div>
        )}
        {!isDirect && (
          <div>
            <dt>Expires</dt>
            <dd>
              {isTwap && quote.expiryHeight
                ? `Block #${quote.expiryHeight.toLocaleString('en-US')}`
                : blocksToTime(settings.expiry)}
            </dd>
          </div>
        )}
      </dl>

      <p className={s.reviewNote}>
        <Icon name="info" size={13} />
        {isDirect
          ? 'Your client signs and broadcasts immediately against the quoted pool box.'
          : 'Your client signs and broadcasts locally. Unused ERG margin returns with the fill.'}
      </p>
    </Modal>
  );
}

/**
 * Shared Lithos Client settings modal: Base URL, API key, Remember in browser, Poll interval, Test connection.
 */
export function ClientSettingsModal({ st, onClose }) {
  const [base, setBase] = useState(() => api.getBaseUrl());
  const [key, setKey] = useState(() => api.getApiKey());
  const [remember, setRemember] = useState(() => api.getRememberApiKey());
  const [reveal, setReveal] = useState(false);
  const [refreshSecs, setRefreshSecs] = useState(() => api.getAutoRefresh());
  const [probe, setProbe] = useState(null);

  const test = async () => {
    api.setBaseUrl(base);
    setProbe({ state: 'running', msg: 'Checking connection…' });
    try {
      const pools = await api.listPools();
      const h = pools?.executionHeight;
      const n = pools?.pools?.length ?? 0;
      setProbe({
        state: 'ok',
        msg: `Connected at block #${h ? h.toLocaleString('en-US') : '?'} · ${n} V2 ${n === 1 ? 'pool' : 'pools'} discovered.`,
      });
    } catch (e) {
      setProbe({ state: 'fail', msg: e?.message || 'Connection failed.' });
    }
  };

  const save = async () => {
    api.setBaseUrl(base);
    api.setApiKey(key);
    api.setRememberApiKey(remember);
    api.setAutoRefresh(refreshSecs || 0);
    dx.restartPolling();
    await dx.refresh();
    dx.notify('Client settings saved', api.hasApiKey() ? 'Wallet unlocked for signing.' : 'Read-only mode.', 'good');
    onClose();
  };

  return (
    <Modal
      title="Lithos Client settings"
      eyebrow="Connection & signing"
      onClose={onClose}
      foot={
        <div className={s.modalFootRow}>
          <button type="button" className={s.ghostBtn} onClick={test} disabled={probe?.state === 'running'}>
            {probe?.state === 'running' ? 'Testing…' : 'Test connection'}
          </button>
          <button type="button" className={`${s.cta} ${s.ctaCompact}`} onClick={save}>
            <span>Save</span>
          </button>
        </div>
      }
    >
      <div className={s.formField}>
        <div className={s.formLabelRow}>
          <label htmlFor="dx-base-url">Client API base URL</label>
          <button
            type="button"
            className={s.quiet}
            onClick={() => {
              api.resetBaseUrl();
              setBase(api.getBaseUrl());
            }}
          >
            Reset
          </button>
        </div>
        <input
          id="dx-base-url"
          className={s.textIn}
          value={base}
          onChange={(e) => setBase(e.target.value)}
          placeholder={api.getDefaultBaseUrl() || '(same origin)'}
          spellCheck={false}
        />
        <small className={s.fieldHint}>
          Shared with Wallet, V1 DEX and SigmaFi. Leave blank for the origin serving this page.
        </small>
      </div>

      <div className={s.formField}>
        <div className={s.formLabelRow}>
          <label htmlFor="dx-api-key">API key</label>
          <button type="button" className={s.quiet} onClick={() => setReveal((v) => !v)}>
            {reveal ? 'Hide' : 'Show'}
          </button>
        </div>
        <input
          id="dx-api-key"
          className={s.textIn}
          type={reveal ? 'text' : 'password'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="Your client's api_key"
          autoComplete="off"
          spellCheck={false}
          data-autofocus
        />
        <small className={s.fieldHint}>Required for balances, orders, positions and signing. Public quotes work without it.</small>
      </div>

      <label className={s.switchRow}>
        <span>
          Remember API key in this browser
          <small>Off keeps the key in memory for this tab only.</small>
        </span>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        <i aria-hidden="true" />
      </label>

      <div className={s.formField}>
        <div className={s.formLabelRow}>
          <label htmlFor="dx-refresh-secs">Auto-refresh interval</label>
          <span className={s.dimText}>seconds (0 = off)</span>
        </div>
        <input
          id="dx-refresh-secs"
          className={s.textIn}
          type="number"
          min={0}
          max={3600}
          value={refreshSecs}
          onChange={(e) => setRefreshSecs(Math.max(0, Math.min(3600, Number(e.target.value) || 0)))}
        />
        <small className={s.fieldHint}>Refreshes pools, balances, orders and auctions. Open quotes never auto-refresh.</small>
      </div>

      {probe?.state === 'ok' && (
        <Callout tone="good" icon="check">
          {probe.msg}
        </Callout>
      )}
      {probe?.state === 'fail' && (
        <Callout tone="bad" icon="alert">
          {probe.msg}
        </Callout>
      )}
    </Modal>
  );
}
