import React, { useEffect, useMemo, useState } from 'react';
import Shell from './Shell';
import * as api from './api';
import { dx } from './store';
import { Callout, Icon, Modal, Pager, Tag, TokenIcon, usePaged } from './ui';
import {
  auctionCurvePoints,
  auctionPriceAt,
  blocksToTime,
  decimalsOf,
  fmtNanoErg,
  fmtPct,
  fmtRaw,
  shortId,
  toNum,
} from './math';
import s from './dexv2.module.css';

/** Small falling Dutch-halving schedule curve matching SigmaFi's auction cards. */
function AuctionCurve({ auction, height, color = 'var(--ask)' }) {
  const pts = useMemo(() => auctionCurvePoints(auction), [auction]);
  const w = 280;
  const h = 112;
  const top = 60;
  const x0 = pts[0].x;
  const x1 = pts[pts.length - 1].x;
  const hi = Math.max(...pts.map((p) => p.y)) || 1;
  const X = (x) => 4 + ((x - x0) / (x1 - x0 || 1)) * (w - 8);
  const Y = (y) => h - 8 - (y / hi) * (h - 8 - top);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const nx = Math.min(Math.max(height, x0), x1);
  const curY = auctionPriceAt(auction, nx) ?? pts[0].y;

  return (
    <div className={s.aucCurve} style={{ height: h }} aria-hidden="true">
      <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <path d={`${d}L${X(x1)},${h}L${X(x0)},${h}Z`} fill={color} opacity=".09" />
        <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <line
          x1={X(nx)}
          x2={X(nx)}
          y1={Math.max(2, top - 10)}
          y2={h}
          stroke="#ececf4"
          strokeWidth="1"
          strokeDasharray="2 3"
          opacity=".45"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <i style={{ left: `${(X(nx) / w) * 100}%`, top: Y(curY), background: color }} />
    </div>
  );
}

function BuyAuctionModal({ boxIds, st, onClose, onBought }) {
  const [quote, setQuote] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const [buying, setBuying] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .checkBuyAuctions(boxIds)
      .then((res) => {
        if (alive) {
          setQuote(res);
          setErr(null);
        }
      })
      .catch((e) => alive && setErr(e?.message || 'Could not quote auction buy.'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [boxIds.join(',')]);

  const confirm = async () => {
    if (!quote) return;
    setBuying(true);
    setErr(null);
    try {
      const res = await api.buyAuctions({ boxIds, maxCostNanoErg: quote.totalCostNanoErg });
      dx.notify(
        `Bought ${boxIds.length} fee ${boxIds.length === 1 ? 'auction' : 'auctions'}`,
        `Tx ${shortId(res.txId)} · ERG paid into rollup fee box.`,
      );
      await dx.refresh();
      onBought();
      onClose();
    } catch (e) {
      setErr(e?.message || 'Auction buy failed.');
    } finally {
      setBuying(false);
    }
  };

  return (
    <Modal
      title={boxIds.length === 1 ? 'Buy rollup fee auction' : `Buy ${boxIds.length} fee auctions`}
      eyebrow="Batch buy"
      onClose={onClose}
      foot={
        <button
          type="button"
          className={`${s.cta} ${s.ctaModal}`}
          disabled={st.hasKey && (loading || buying || !quote)}
          onClick={() => (!st.hasKey ? dx.openSettings() : confirm())}
          data-autofocus
        >
          <span>
            {!st.hasKey
              ? 'Connect client API key'
              : buying
                ? 'Signing & buying…'
                : quote
                  ? `Pay ${fmtNanoErg(quote.totalPayNanoErg, 4)} ERG`
                  : 'Quoting…'}
          </span>
        </button>
      }
    >
      {err && <Callout tone="bad" icon="alert">{err}</Callout>}
      {(quote?.warnings || []).map((w, i) => (
        <Callout key={i} tone="warn" icon="alert">
          {w}
        </Callout>
      ))}
      {quote && (
        <>
          <dl className={s.rows}>
            <div>
              <dt>Tokens received</dt>
              <dd className={s.good}>
                {(quote.tokensReceived || []).map((t) => {
                  const tok = st.tokens[t.tokenId] ?? { tokenId: t.tokenId, ticker: shortId(t.tokenId, 4, 2), decimals: 0 };
                  return (
                    <div key={t.tokenId}>
                      {fmtRaw(t.amount, decimalsOf(tok))} {tok.ticker}
                    </div>
                  );
                })}
              </dd>
            </div>
            <div>
              <dt>Auction price</dt>
              <dd>{fmtNanoErg(quote.totalPriceNanoErg, 4)} ERG</dd>
            </div>
            <div>
              <dt>Rollup payout (incl. box ERG)</dt>
              <dd>{fmtNanoErg(quote.totalCostNanoErg, 4)} ERG</dd>
            </div>
            <div>
              <dt>Network fee</dt>
              <dd>{fmtNanoErg(quote.minerFeeNanoErg, 4)} ERG</dd>
            </div>
            <div>
              <dt>Net wallet spend</dt>
              <dd>
                <strong>{fmtNanoErg(quote.totalPayNanoErg, 4)} ERG</strong>
              </dd>
            </div>
          </dl>
          <p className={s.reviewNote}>
            <Icon name="info" size={13} /> Buying pays the ERG straight into an ERG-only rollup fee box for Lithos miners.
          </p>
        </>
      )}
    </Modal>
  );
}

function AuctionsView({ st }) {
  const [selected, setSelected] = useState([]);
  const [buyingIds, setBuyingIds] = useState(null);

  const auctions = st.auctions || [];
  const paged = usePaged(auctions, 10);
  const toggleSelect = (id) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <div className={s.pageStack}>
      <div className={s.pageHead}>
        <div>
          <h1>Rollup fee auctions</h1>
          <p>
            Tokens earned by the Lithos rollup sell in falling-price Dutch auctions. Buying pays ERG directly into the
            rollup's fee box.
          </p>
        </div>
        {selected.length > 0 && (
          <div className={s.pageActions}>
            <button type="button" className={s.ghostBtn} onClick={() => setSelected([])}>
              Clear ({selected.length})
            </button>
            <button type="button" className={`${s.cta} ${s.ctaCompact}`} onClick={() => setBuyingIds(selected)}>
              <span>Buy {selected.length} selected</span>
            </button>
          </div>
        )}
      </div>

      {st.auctionsError && st.connected && (
        <Callout tone="warn" icon="info">
          Could not read the auctions: {st.auctionsError}
        </Callout>
      )}

      {auctions.length > 0 ? (
        <>
        <div className={s.aucGrid}>
          {paged.rows.map((a, i) => {
            const tok = st.tokens[a.tokenId] ?? { tokenId: a.tokenId, ticker: shortId(a.tokenId, 4, 2), name: '', decimals: 0 };
            const isSel = selected.includes(a.boxId);
            const blocksToHalf = Math.max(0, (a.nextHalvingHeight || 0) - st.height);
            const blocksToFloor = Math.max(0, (a.floorHeight || 0) - st.height);
            const disc = Number(a.discountBps || 0) / 10000;
            const profitable = disc > 0.005;
            const color = a.atFloor ? 'var(--bid)' : profitable ? 'var(--bid)' : 'var(--ask)';

            return (
              <article key={a.boxId} className={`${s.aucCard} ${isSel ? s.aucCardSel : ''}`} style={{ '--i': i }}>
                <div className={s.aucStage}>
                  <AuctionCurve auction={a} height={st.height} color={color} />
                  <div className={s.aucStageTop}>
                    <div className={s.aucNow}>
                      <span>{a.atFloor ? 'At floor (0 ERG)' : 'Price now'}</span>
                      <strong>
                        {fmtNanoErg(a.currentPriceNanoErg, 4)}
                        <small>ERG</small>
                      </strong>
                    </div>
                    <div className={s.aucMeta}>
                      {a.atFloor ? (
                        <Tag tone="good">At floor</Tag>
                      ) : !a.buyableNow ? (
                        <Tag tone="warn">Opens next block</Tag>
                      ) : profitable ? (
                        <Tag tone="good">{fmtPct(disc, 1)} below mkt</Tag>
                      ) : (
                        <Tag tone="plain">Halving in {blocksToHalf} blks</Tag>
                      )}
                      <small>{a.atFloor ? 'Pay miner fee only' : `Floor in ${blocksToTime(blocksToFloor)}`}</small>
                    </div>
                  </div>
                </div>

                <div className={s.aucBody}>
                  <div className={s.aucHead}>
                    <TokenIcon id={a.tokenId} ticker={tok.ticker} size={28} />
                    <div>
                      <h3>
                        {fmtRaw(a.tokenAmount, decimalsOf(tok))} {tok.ticker}
                      </h3>
                      <small>{shortId(a.boxId, 6, 4)}</small>
                    </div>
                    <label className={s.aucCheck} title="Select for batch buy">
                      <input type="checkbox" checked={isSel} onChange={() => toggleSelect(a.boxId)} />
                    </label>
                  </div>

                  <dl className={s.rows}>
                    <div>
                      <dt>Est. market value</dt>
                      <dd>{a.marketValueNanoErg ? `${fmtNanoErg(a.marketValueNanoErg, 4)} ERG` : '—'}</dd>
                    </div>
                    <div>
                      <dt>Halving cadence</dt>
                      <dd>
                        Every {a.halvingBlocks} blocks × {a.maxHalvings}
                      </dd>
                    </div>
                    <div>
                      <dt>Box ERG included</dt>
                      <dd>{fmtNanoErg(a.boxNanoErg, 4)} ERG</dd>
                    </div>
                  </dl>
                </div>

                <div className={s.aucFoot}>
                  <button
                    type="button"
                    className={`${s.cta} ${s.ctaCompact}`}
                    disabled={!a.buyableNow}
                    onClick={() => setBuyingIds([a.boxId])}
                  >
                    <span>
                      {!a.buyableNow
                        ? 'Starts next block'
                        : a.atFloor
                          ? 'Sweep at floor'
                          : `Buy for ${fmtNanoErg(a.currentPriceNanoErg, 4)} ERG`}
                    </span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
        <Pager page={paged.page} pages={paged.pages} onPage={paged.setPage} />
        </>
      ) : (
        !st.auctionsError && (
          <div className={s.emptyBox}>
            <Icon name="gavel" size={24} />
            <strong>No live fee auctions right now</strong>
            <p>Settlements create Dutch auctions whenever the rollup earns non-ERG tokens.</p>
          </div>
        )
      )}

      {buyingIds && (
        <BuyAuctionModal
          boxIds={buyingIds}
          st={st}
          onClose={() => setBuyingIds(null)}
          onBought={() => setSelected([])}
        />
      )}
    </div>
  );
}

/** LithosDex V2 Rollup Fee Auctions page (`/dex/v2/auctions`). */
export default function AuctionsPage() {
  return (
    <Shell view="auctions" title="Auctions" description="Buy LithosDex V2 rollup fee Dutch auctions and pay ERG into the rollup fee box.">
      {(st) => <AuctionsView st={st} />}
    </Shell>
  );
}
