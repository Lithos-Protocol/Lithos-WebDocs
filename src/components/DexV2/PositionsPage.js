import React, { useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import { useHistory } from '@docusaurus/router';
import { useBaseUrlUtils } from '@docusaurus/useBaseUrl';
import Shell, { V2_ROOT } from './Shell';
import {
  ConfigureCLModal,
  ExitCLModal,
  RedeemProvisionModal,
  ResizeCLModal,
  ResizeProvisionModal,
} from './PositionModals';
import * as api from './api';
import { dx } from './store';
import { Callout, Icon, PairIcons, Pager, Tag, useDismiss, usePaged } from './ui';
import { EdgeAlert, EdgeTag, RiskRows } from './risk';
import {
  PROVISION_REFRESH_AGE_BLOCKS,
  REFRESH_AGE_BLOCKS,
  big,
  decimalsOf,
  fmtApr,
  fmtBps,
  fmtNanoErg,
  fmtPct,
  fmtPrice,
  fmtRaw,
  poolApr,
  shortId,
} from './math';
import s from './dexv2.module.css';

function RangeBar({ min, max, current, inRange }) {
  if (!(max > min)) return null;
  const span = max - min;
  const padLo = min - span * 0.25;
  const padHi = max + span * 0.25;
  const pct = (v) => Math.max(0, Math.min(100, ((v - padLo) / (padHi - padLo || 1)) * 100));
  const loP = pct(min);
  const hiP = pct(max);
  const curP = pct(current);
  return (
    <div className={s.rangeBarWrap}>
      <div className={s.rangeBarTrack}>
        <div
          className={`${s.rangeBarFill} ${inRange ? s.rangeBarGood : s.rangeBarWarn}`}
          style={{ left: `${loP}%`, width: `${Math.max(4, hiP - loP)}%` }}
        />
        <i className={s.rangeBarSpot} style={{ left: `${curP}%` }} title={`Current price ${fmtPrice(current)}`} />
      </div>
      <div className={s.rangeBarLabels}>
        <span>{fmtPrice(min)}</span>
        <span>spot {fmtPrice(current)}</span>
        <span>{fmtPrice(max)}</span>
      </div>
    </div>
  );
}

function CardMenu({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(ref, open, () => setOpen(false));
  return (
    <div className={s.menuWrap} ref={ref}>
      <button type="button" className={s.iconBtn} aria-label="Position actions" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="dots" size={16} stroke={2.4} />
      </button>
      {open && (
        <div className={s.menu} role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              <Icon name={it.icon} size={15} />
              <span>
                <strong>{it.label}</strong>
                {it.sub && <small>{it.sub}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PositionsView({ st }) {
  const history = useHistory();
  const { withBaseUrl } = useBaseUrlUtils();
  const [lookupId, setLookupId] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupErr, setLookupErr] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const provPaged = usePaged(st.provisions || [], 10);
  const posPaged = usePaged(st.positions || [], 10);
  const [cfgPos, setCfgPos] = useState(null);
  const [resizePos, setResizePos] = useState(null);
  const [exitPos, setExitPos] = useState(null);
  const [resizeProv, setResizeProv] = useState(null);
  const [redeemProv, setRedeemProv] = useState(null);

  const runLookup = async (e) => {
    e.preventDefault();
    const id = lookupId.trim();
    if (!id) return;
    setLookupBusy(true);
    setLookupErr(null);
    setLookupResult(null);
    try {
      const res = await api.lookupPosition(id);
      setLookupResult(res);
    } catch (err) {
      if (err?.status === 404 || err?.status === 400) {
        try {
          const prov = await api.getHubProvision(id);
          setLookupResult({ kind: 'provision', provision: prov });
        } catch (err2) {
          setLookupErr(err2?.message || err?.message || 'No live V2 position matched that ID.');
        }
      } else {
        setLookupErr(err?.message || 'Lookup failed.');
      }
    } finally {
      setLookupBusy(false);
    }
  };

  const runHub = async (pr, op, okMsg) => {
    setBusyId(`${pr.provisionBoxId}:${op}`);
    try {
      const pool = st.pools.find((p) => p.poolId === pr.poolId);
      const res = await api.executeHubOp(op, {
        poolId: pr.poolId,
        expectedPoolBoxId: pool?.poolBoxId,
        provisionBoxId: pr.provisionBoxId,
      });
      dx.notify(okMsg, `Tx ${shortId(res.txId)}`);
      await dx.refresh();
    } catch (e) {
      dx.notify(`Could not ${op}`, e?.message || 'Transaction failed.', 'bad');
    } finally {
      setBusyId(null);
    }
  };

  const runPos = async (pos, op, okMsg) => {
    setBusyId(`${pos.positionId}:${op}`);
    try {
      const res = await api.executePositionOp(pos.positionId, op, { expectedPoolBoxId: pos.poolBoxId });
      dx.notify(okMsg, `Tx ${shortId(res.txId)}`);
      await dx.refresh();
    } catch (e) {
      dx.notify(`Could not ${op}`, e?.message || 'Transaction failed.', 'bad');
    } finally {
      setBusyId(null);
    }
  };

  const runMint = async (pm, refund) => {
    setBusyId(`${pm.requestBoxId}:${refund ? 'refund' : 'exec'}`);
    try {
      const res = refund
        ? await api.refundPositionMint(pm.requestBoxId)
        : await api.executePositionMint(pm.requestBoxId);
      dx.notify(refund ? 'Mint refunded' : 'CL position minted', `Tx ${shortId(res.txId)}`, refund ? 'plain' : 'good');
      await dx.refresh();
    } catch (e) {
      dx.notify('Mint action failed', e?.message || 'Transaction failed.', 'bad');
    } finally {
      setBusyId(null);
    }
  };

  const totalCount = (st.provisions?.length || 0) + (st.positions?.length || 0);

  return (
    <div className={s.pageStack}>
      <div className={s.pageHead}>
        <div>
          <h1>Your positions</h1>
          <p>Manage liquidity, adjust price ranges and claim fees.</p>
        </div>
        <div className={s.pageActions}>
          <Link to={`${V2_ROOT}/pools`} className={s.ghostBtn}>
            Full-range pools
          </Link>
          <Link to={`${V2_ROOT}/positions/new`} className={s.primaryLinkBtn}>
            <Icon name="plus" size={15} />
            New CL position
          </Link>
        </div>
      </div>

      {/* Public NFT / Box ID lookup */}
      <form className={s.lookupBar} onSubmit={runLookup}>
        <label className={`${s.search} ${s.lookupInput}`}>
          <Icon name="search" size={15} />
          <input
            placeholder="Box ID, owner NFT or position ID"
            aria-label="Provision box ID, owner NFT or CL position ID"
            value={lookupId}
            onChange={(e) => setLookupId(e.target.value)}
            spellCheck={false}
          />
        </label>
        <button type="submit" className={s.ghostBtn} disabled={lookupBusy || !lookupId.trim()}>
          {lookupBusy ? 'Checking…' : 'Look up'}
        </button>
      </form>

      {lookupErr && <Callout tone="bad" icon="alert">{lookupErr}</Callout>}

      {lookupResult && (
        <section className={s.lookupResult}>
          <div className={s.panelHead}>
            <h3>
              Lookup result ·{' '}
              {lookupResult.kind === 'provision'
                ? 'Full-range provision'
                : lookupResult.kind === 'cl-position'
                  ? 'CL position'
                  : 'Pending CL mint'}
            </h3>
            <button type="button" className={s.quiet} onClick={() => setLookupResult(null)}>
              Dismiss
            </button>
          </div>
          {lookupResult.provision && (() => {
            const pr = lookupResult.provision;
            const lx = st.tokens[pr.tokenX] ?? { tokenId: pr.tokenX, ticker: shortId(pr.tokenX, 4, 2), decimals: 0 };
            const ly = st.tokens[pr.tokenY] ?? { tokenId: pr.tokenY, ticker: shortId(pr.tokenY, 4, 2), decimals: 0 };
            return (
              <dl className={s.rows} style={{ padding: '8px 16px' }}>
                <div>
                  <dt>Pool</dt>
                  <dd>
                    <Link to={`${V2_ROOT}/pool?id=${encodeURIComponent(pr.poolId)}`} className={s.inlineLink}>
                      {lx.ticker} / {ly.ticker} ({shortId(pr.poolId, 6, 4)})
                    </Link>
                    {pr.closesPool && <> · <Tag tone="warn">Last provision</Tag></>}
                  </dd>
                </div>
                <div>
                  <dt>Provision box</dt>
                  <dd>{shortId(pr.provisionBoxId, 10, 8)}</dd>
                </div>
                <div>
                  <dt>Owner NFT</dt>
                  <dd>{shortId(pr.ownerId, 10, 8)}</dd>
                </div>
                <div>
                  <dt>Shares</dt>
                  <dd>
                    {Number(pr.shares).toLocaleString('en-US')}{' '}
                    {pr.shareBps != null && <small>({fmtPct(pr.shareBps / 10000)})</small>}
                  </dd>
                </div>
                <div>
                  <dt>Principal</dt>
                  <dd>
                    {fmtRaw(pr.amountX, decimalsOf(lx))} {lx.ticker} · {fmtRaw(pr.amountY, decimalsOf(ly))} {ly.ticker}
                  </dd>
                </div>
                <div>
                  <dt>Accrued vault fees</dt>
                  <dd className={big(pr.accruedX) > 0n || big(pr.accruedY) > 0n ? s.good : ''}>
                    {fmtRaw(pr.accruedX, decimalsOf(lx))} {lx.ticker} · {fmtRaw(pr.accruedY, decimalsOf(ly))} {ly.ticker}
                  </dd>
                </div>
                {(big(pr.pendingX) > 0n || big(pr.pendingY) > 0n) && (
                  <div>
                    <dt>Unflushed pool share</dt>
                    <dd>
                      {fmtRaw(pr.pendingX, decimalsOf(lx))} {lx.ticker} · {fmtRaw(pr.pendingY, decimalsOf(ly))} {ly.ticker}
                    </dd>
                  </div>
                )}
              </dl>
            );
          })()}
          {lookupResult.position && (() => {
            const lp = lookupResult.position;
            const lx = st.tokens[lp.tokenX] ?? { tokenId: lp.tokenX, ticker: shortId(lp.tokenX, 4, 2), decimals: 0 };
            const ly = st.tokens[lp.tokenY] ?? { tokenId: lp.tokenY, ticker: shortId(lp.tokenY, 4, 2), decimals: 0 };
            return (
              <dl className={s.rows} style={{ padding: '8px 16px' }}>
                <div>
                  <dt>Position ID</dt>
                  <dd>
                    <Link to={`${V2_ROOT}/pool?id=${encodeURIComponent(lp.positionId)}`} className={s.inlineLink}>
                      {lx.ticker} / {ly.ticker} ({shortId(lp.positionId, 8, 6)})
                    </Link>
                  </dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd className={lp.inRange ? s.good : s.warn}>
                    {lp.inRange ? 'In range' : 'Out of range'}
                  </dd>
                </div>
                <div>
                  <dt>Price band</dt>
                  <dd>
                    {fmtPrice(lp.minPrice)} – {fmtPrice(lp.maxPrice)} {ly.ticker}/{lx.ticker}
                  </dd>
                </div>
                <div>
                  <dt>Reserves</dt>
                  <dd>
                    {fmtRaw(lp.realX, decimalsOf(lx))} {lx.ticker} · {fmtRaw(lp.realY, decimalsOf(ly))} {ly.ticker}
                  </dd>
                </div>
                {(big(lp.pendingX) > 0n || big(lp.pendingY) > 0n) && (
                  <div>
                    <dt>Pending fees</dt>
                    <dd className={s.good}>
                      {fmtRaw(lp.pendingX, decimalsOf(lx))} {lx.ticker} · {fmtRaw(lp.pendingY, decimalsOf(ly))} {ly.ticker}
                    </dd>
                  </div>
                )}
              </dl>
            );
          })()}
          {lookupResult.pendingMint && (() => {
            const pm = lookupResult.pendingMint;
            const lx = st.tokens[pm.tokenX] ?? { tokenId: pm.tokenX, ticker: shortId(pm.tokenX, 4, 2), decimals: 0 };
            const ly = st.tokens[pm.tokenY] ?? { tokenId: pm.tokenY, ticker: shortId(pm.tokenY, 4, 2), decimals: 0 };
            return (
              <dl className={s.rows} style={{ padding: '8px 16px' }}>
                <div>
                  <dt>Request box</dt>
                  <dd>{shortId(pm.requestBoxId, 10, 8)}</dd>
                </div>
                <div>
                  <dt>Position label</dt>
                  <dd>{pm.name || `${lx.ticker} / ${ly.ticker} CL`}</dd>
                </div>
                <div>
                  <dt>Funded reserves</dt>
                  <dd>
                    {fmtRaw(pm.realX, decimalsOf(lx))} {lx.ticker} · {fmtRaw(pm.realY, decimalsOf(ly))} {ly.ticker}
                  </dd>
                </div>
                <div>
                  <dt>Rent buffer</dt>
                  <dd>{fmtNanoErg(pm.rentBuffer, 4)} ERG</dd>
                </div>
              </dl>
            );
          })()}
        </section>
      )}

      {!st.hasKey && (
        <Callout icon="lock">
          <strong>Connect your client API key</strong> to see positions owned by your wallet, claim accrued fees, or
          manage CL ranges.{' '}
          <button type="button" className={s.inlineLink} onClick={dx.openSettings}>
            Open settings
          </button>
        </Callout>
      )}

      {/* Pending CL mint requests */}
      {st.pendingMints?.length > 0 && (
        <div className={s.secBlock}>
          <div className={s.secHead}>
            <h2>Pending CL mints</h2>
            <Tag tone="warn">{st.pendingMints.length} awaiting step 2</Tag>
          </div>
          <div className={s.posGrid}>
            {st.pendingMints.map((pm) => {
              const tx = st.tokens[pm.tokenX] ?? { tokenId: pm.tokenX, ticker: shortId(pm.tokenX, 4, 2), decimals: 0 };
              const ty = st.tokens[pm.tokenY] ?? { tokenId: pm.tokenY, ticker: shortId(pm.tokenY, 4, 2), decimals: 0 };
              return (
                <article key={pm.requestBoxId} className={s.posCard}>
                  <div className={s.posHead}>
                    <PairIcons a={pm.tokenX} b={pm.tokenY} tickerA={tx.ticker} tickerB={ty.ticker} size={24} />
                    <div>
                      <h3>{pm.name || `${tx.ticker} / ${ty.ticker} CL`}</h3>
                      <small>Request {shortId(pm.requestBoxId, 6, 4)}</small>
                    </div>
                    <Tag tone="warn">Pending mint</Tag>
                  </div>
                  <dl className={s.rows}>
                    <div>
                      <dt>Funded reserves</dt>
                      <dd>
                        {fmtRaw(pm.realX, decimalsOf(tx))} {tx.ticker} · {fmtRaw(pm.realY, decimalsOf(ty))} {ty.ticker}
                      </dd>
                    </div>
                  </dl>
                  <div className={s.posFoot}>
                    <button
                      type="button"
                      className={`${s.cta} ${s.ctaCompact}`}
                      disabled={busyId === `${pm.requestBoxId}:exec`}
                      onClick={() => runMint(pm, false)}
                    >
                      <span>{busyId === `${pm.requestBoxId}:exec` ? 'Minting…' : 'Execute mint'}</span>
                    </button>
                    <button
                      type="button"
                      className={s.ghostSm}
                      disabled={busyId === `${pm.requestBoxId}:refund`}
                      onClick={() => runMint(pm, true)}
                    >
                      Refund
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* Full-range provisions */}
      {st.provisions?.length > 0 && (
        <div className={s.secBlock}>
          <div className={s.secHead}>
            <h2>Full-range provisions</h2>
            <small>{st.provisions.length}</small>
          </div>
          <div className={s.posGrid}>
            {provPaged.rows.map((pr, i) => {
              const tx = st.tokens[pr.tokenX] ?? { tokenId: pr.tokenX, ticker: shortId(pr.tokenX, 4, 2), decimals: 0 };
              const ty = st.tokens[pr.tokenY] ?? { tokenId: pr.tokenY, ticker: shortId(pr.tokenY, 4, 2), decimals: 0 };
              const pool = (st.pools || []).find((p) => p.poolId === pr.poolId);
              const aprVal = pool ? poolApr(pool, st.tokens) : null;
              const hasFees = big(pr.accruedX) > 0n || big(pr.accruedY) > 0n;
              const hasPending = big(pr.pendingX) > 0n || big(pr.pendingY) > 0n;
              const canRefresh = !!pr.refreshEligible;
              const refreshAt = pr.creationHeight ? pr.creationHeight + PROVISION_REFRESH_AGE_BLOCKS : null;
              return (
                <article key={pr.provisionBoxId} className={s.posCard} style={{ '--i': i }}>
                  <div className={s.posHead}>
                    <PairIcons a={pr.tokenX} b={pr.tokenY} tickerA={tx.ticker} tickerB={ty.ticker} size={24} />
                    <div>
                      <h3>
                        <Link to={`${V2_ROOT}/pool?id=${encodeURIComponent(pr.poolId)}`}>
                          {tx.ticker} / {ty.ticker}
                        </Link>
                      </h3>
                      <small>Share {fmtPct((pr.shareBps || 0) / 10000)} · {shortId(pr.provisionBoxId, 6, 4)}</small>
                    </div>
                    {pr.closesPool ? <Tag tone="warn" title="Last provision on this pool: redeeming closes the pool">Sole LP</Tag> : <Tag tone="prot">Full range</Tag>}
                    <CardMenu
                      items={[
                        {
                          icon: 'layers',
                          label: 'Resize liquidity',
                          sub: 'Add or withdraw proportional reserves',
                          onClick: () => setResizeProv({ prov: pr, pool }),
                        },
                        {
                          icon: 'external',
                          label: 'Open pool page',
                          sub: 'Inspect chart, APR & history',
                          onClick: () => history.push(withBaseUrl(`${V2_ROOT}/pool?id=${encodeURIComponent(pr.poolId)}`)),
                        },
                        {
                          icon: 'refresh',
                          label: 'Refresh provision',
                          sub: canRefresh
                            ? 'Eligible now · renew storage rent'
                            : refreshAt
                              ? `Eligible at block #${refreshAt.toLocaleString('en-US')}`
                              : 'Eligible after ~3 years',
                          disabled: !canRefresh,
                          onClick: () => runHub(pr, 'refresh-provision', 'Provision refreshed'),
                        },
                        {
                          icon: 'close',
                          label: pr.closesPool ? 'Redeem & close pool' : 'Redeem full position',
                          sub: pr.closesPool
                            ? 'Deletes pool & vault, returns all assets'
                            : hasFees || pr.checkpointCurrent === false
                              ? 'Requires current fee checkpoint'
                              : 'Withdraw all liquidity',
                          onClick: () => setRedeemProv({ prov: pr, pool }),
                        },
                      ]}
                    />
                  </div>

                  <dl className={s.rows}>
                    {aprVal != null && (
                      <div>
                        <dt>Est. APR (24h)</dt>
                        <dd className={s.good}>{fmtApr(aprVal)}</dd>
                      </div>
                    )}
                    <div>
                      <dt>Principal</dt>
                      <dd>
                        {fmtRaw(pr.amountX, decimalsOf(tx))} {tx.ticker} · {fmtRaw(pr.amountY, decimalsOf(ty))} {ty.ticker}
                      </dd>
                    </div>
                    <div>
                      <dt>Accrued fees</dt>
                      <dd className={hasFees ? s.good : ''}>
                        {fmtRaw(pr.accruedX, decimalsOf(tx))} {tx.ticker} · {fmtRaw(pr.accruedY, decimalsOf(ty))} {ty.ticker}
                      </dd>
                    </div>
                    {hasPending && (
                      <div>
                        <dt>Unflushed pool share</dt>
                        <dd>
                          {fmtRaw(pr.pendingX, decimalsOf(tx))} {tx.ticker} · {fmtRaw(pr.pendingY, decimalsOf(ty))} {ty.ticker}
                        </dd>
                      </div>
                    )}
                  </dl>

                  <div className={s.posFoot}>
                    <button
                      type="button"
                      className={`${s.cta} ${s.ctaCompact}`}
                      disabled={!hasFees || busyId === `${pr.provisionBoxId}:claim`}
                      onClick={() => runHub(pr, 'claim', 'Accrued fees claimed')}
                    >
                      <span>{busyId === `${pr.provisionBoxId}:claim` ? 'Claiming…' : hasFees ? 'Claim fees' : 'No fees to claim'}</span>
                    </button>
                    <div className={s.posFootBtns}>
                      <button
                        type="button"
                        className={s.ghostSm}
                        onClick={() => setResizeProv({ prov: pr, pool })}
                      >
                        Resize
                      </button>
                      <Link to={`${V2_ROOT}/pool?id=${encodeURIComponent(pr.poolId)}`} className={s.ghostSm}>
                        Pool
                      </Link>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          <Pager page={provPaged.page} pages={provPaged.pages} onPage={provPaged.setPage} />
        </div>
      )}

      {/* Concentrated liquidity positions */}
      {st.positions?.length > 0 && (
        <div className={s.secBlock}>
          <div className={s.secHead}>
            <h2>Concentrated liquidity</h2>
            <small>{st.positions.length}</small>
          </div>
          <div className={s.posGrid}>
            {posPaged.rows.map((pos, i) => {
              const tx = st.tokens[pos.tokenX] ?? { tokenId: pos.tokenX, ticker: shortId(pos.tokenX, 4, 2), decimals: 0 };
              const ty = st.tokens[pos.tokenY] ?? { tokenId: pos.tokenY, ticker: shortId(pos.tokenY, 4, 2), decimals: 0 };
              const pool = (st.pools || []).find((p) => p.poolId === pos.positionId);
              const aprVal = pool ? poolApr(pool, st.tokens) : null;
              const hasFees = big(pos.pendingX) > 0n || big(pos.pendingY) > 0n;
              const protBps = 10000 - Number(pos.policy?.[1] ?? 9955);
              const pubBps = 10000 - Number(pos.policy?.[0] ?? 9900);
              return (
                <article key={pos.positionId} className={s.posCard} style={{ '--i': i }}>
                  <div className={s.posHead}>
                    <PairIcons a={pos.tokenX} b={pos.tokenY} tickerA={tx.ticker} tickerB={ty.ticker} size={24} />
                    <div>
                      <h3>
                        <Link to={`${V2_ROOT}/pool?id=${encodeURIComponent(pos.positionId)}`}>
                          {pos.name || `${tx.ticker} / ${ty.ticker} CL`}
                        </Link>
                      </h3>
                      <small>
                        {fmtBps(protBps)} / {fmtBps(pubBps, 0)} · {shortId(pos.positionId, 6, 4)}
                      </small>
                    </div>
                    <EdgeTag pos={pos} />
                    <CardMenu
                      items={[
                        {
                          icon: 'sliders',
                          label: 'Configure fees & range',
                          sub: 'Adjust virtual offsets and swap fees',
                          onClick: () => setCfgPos(pos),
                        },
                        {
                          icon: 'layers',
                          label: 'Resize liquidity',
                          sub: 'Scale reserves up or down',
                          onClick: () => setResizePos(pos),
                        },
                        {
                          icon: 'refresh',
                          label: 'Refresh position',
                          sub: pos.refreshEligible
                            ? 'Eligible now · renew storage rent'
                            : pos.creationHeight
                              ? `Eligible at block #${(pos.creationHeight + REFRESH_AGE_BLOCKS).toLocaleString('en-US')}`
                              : 'Eligible after ~2 years',
                          disabled: !pos.refreshEligible,
                          onClick: () => runPos(pos, 'refresh', 'CL position refreshed'),
                        },
                        {
                          icon: 'close',
                          label: 'Exit position',
                          sub: 'Burn NFT and return all reserves + fees',
                          onClick: () => setExitPos(pos),
                        },
                      ]}
                    />
                  </div>

                  <RangeBar min={pos.minPrice} max={pos.maxPrice} current={pos.currentPrice} inRange={pos.inRange} />
                  <EdgeAlert pos={pos} onConfigure={() => setCfgPos(pos)} onResize={() => setResizePos(pos)} />

                  <dl className={s.rows}>
                    {aprVal != null && (
                      <div>
                        <dt>Est. APR (24h)</dt>
                        <dd className={s.good}>{fmtApr(aprVal)}</dd>
                      </div>
                    )}
                    <div>
                      <dt>Active reserves</dt>
                      <dd>
                        {fmtRaw(pos.realX, decimalsOf(tx))} {tx.ticker} · {fmtRaw(pos.realY, decimalsOf(ty))} {ty.ticker}
                      </dd>
                    </div>
                    <div>
                      <dt>Pending fees</dt>
                      <dd className={hasFees ? s.good : ''}>
                        {fmtRaw(pos.pendingX, decimalsOf(tx))} {tx.ticker} · {fmtRaw(pos.pendingY, decimalsOf(ty))} {ty.ticker}
                      </dd>
                    </div>
                    <RiskRows pos={pos} st={st} />
                  </dl>

                  <div className={s.posFoot}>
                    <button
                      type="button"
                      className={`${s.cta} ${s.ctaCompact}`}
                      disabled={!hasFees || busyId === `${pos.positionId}:sweep`}
                      onClick={() => runPos(pos, 'sweep', 'CL fees swept to wallet')}
                    >
                      <span>{busyId === `${pos.positionId}:sweep` ? 'Sweeping…' : hasFees ? 'Sweep fees' : 'No fees yet'}</span>
                    </button>
                    <div className={s.posFootBtns}>
                      <button type="button" className={s.ghostSm} onClick={() => setResizePos(pos)}>
                        Resize
                      </button>
                      <button type="button" className={s.ghostSm} onClick={() => setCfgPos(pos)}>
                        Configure
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          <Pager page={posPaged.page} pages={posPaged.pages} onPage={posPaged.setPage} />
        </div>
      )}

      {st.hasKey && totalCount === 0 && !st.loading && (
        <div className={s.emptyBox}>
          <Icon name="layers" size={24} />
          <strong>No active V2 positions yet</strong>
          <p>Mint a concentrated-liquidity range or deposit into a full-range pool to start earning fees.</p>
          <div className={s.posFootBtns}>
            <Link to={`${V2_ROOT}/positions/new`} className={s.primaryLinkBtn}>
              <Icon name="plus" size={14} />
              New CL position
            </Link>
            <Link to={`${V2_ROOT}/pools`} className={s.ghostBtn}>
              Explore pools
            </Link>
          </div>
        </div>
      )}

      {cfgPos && <ConfigureCLModal pos={cfgPos} st={st} onClose={() => setCfgPos(null)} />}
      {resizePos && <ResizeCLModal pos={resizePos} st={st} onClose={() => setResizePos(null)} />}
      {exitPos && <ExitCLModal pos={exitPos} st={st} onClose={() => setExitPos(null)} />}
      {resizeProv && (
        <ResizeProvisionModal
          prov={resizeProv.prov}
          pool={resizeProv.pool}
          st={st}
          onClose={() => setResizeProv(null)}
        />
      )}
      {redeemProv && (
        <RedeemProvisionModal
          prov={redeemProv.prov}
          pool={redeemProv.pool}
          st={st}
          onClose={() => setRedeemProv(null)}
        />
      )}
    </div>
  );
}

/** LithosDex V2 Positions page (`/dex/v2/positions`). */
export default function PositionsPage() {
  return (
    <Shell view="positions" title="Positions" description="Manage your LithosDex V2 full-range provisions, CL positions, APR, resizing and NFT lookups.">
      {(st) => <PositionsView st={st} />}
    </Shell>
  );
}
