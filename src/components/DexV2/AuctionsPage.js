import React, { useEffect, useState } from 'react';
import Shell from './Shell';
import * as api from './api';
import { dx } from './store';
import { Callout, Icon, Modal, Pager, Seg, Tag, TokenIcon, usePaged } from './ui';
import {
  MAX_AUCTION_BATCH,
  auctionCurvePoints,
  auctionPriceAt,
  big,
  blocksToTime,
  decimalsOf,
  fmtNanoErg,
  fmtPct,
  fmtRaw,
  shortId,
} from './math';
import AuctionStage from './AuctionStage';
import SigmaAuctions, { useSigmaAuctions } from './SigmaAuctions';
import LotEditor from './LotEditor';
import s from './dexv2.module.css';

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

  const shortErg = !!(st.hasKey && st.wallet && quote && (st.balances.ERG ?? 0n) < big(quote.totalPayNanoErg));

  const confirm = async () => {
    if (!quote || shortErg) return;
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
      title={boxIds.length === 1 ? 'Review purchase' : `Review ${boxIds.length} auctions`}
      eyebrow="Rollup fees"
      icon="gavel"
      onClose={onClose}
      foot={
        <button
          type="button"
          className={`${s.cta} ${s.ctaModal} ${shortErg ? s.ctaBad : ''}`}
          disabled={st.hasKey && (loading || buying || !quote || shortErg)}
          onClick={() => (!st.hasKey ? dx.openSettings() : confirm())}
          data-autofocus
        >
          <span>
            {!st.hasKey
              ? 'Connect client API key'
              : buying
                ? 'Signing & buying…'
                : shortErg
                  ? 'Not enough ERG'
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
            <Icon name="info" size={13} /> Your ERG goes to the rollup fee box for Lithos miners.
          </p>
        </>
      )}
    </Modal>
  );
}

function AuctionsView({ st }) {
  const [tab, setTab] = useState('rollup');
  const [market, setMarket] = useState('all');
  const [creating, setCreating] = useState(false);
  const sigma = useSigmaAuctions(st);
  const description = {
    rollup: 'Buy tokens from the Lithos rollup with ERG. Prices fall over time.',
    lots: 'Buy or sell a basket of assets through SigmaFi.',
    vaults: 'Buy collateral from liquidated SigmaFi bonds.',
  };
  return (
    <div className={s.pageStack}>
      <div className={s.pageHead}>
        <div>
          <h1>Auctions</h1>
          <p>{description[tab]}</p>
        </div>
        <button type="button" className={s.primaryLinkBtn} onClick={() => setCreating(true)}>
          <Icon name="plus" /> Create lot auction
        </button>
      </div>
      <div className={s.filterBar}>
        <Seg label="Auction type" className={s.auctionTabs} value={tab} onChange={setTab} options={[
          ['rollup', <><Icon name="cube" />Rollup fees<b>{st.auctions.length}</b></>],
          ['lots', <><Icon name="layers" />Lots{sigma.data && <b>{sigma.data.lots.length}</b>}</>],
          ['vaults', <><Icon name="shield" />Liquidations{sigma.data && <b>{sigma.data.vaults.length}</b>}</>],
        ]} />
        {tab !== 'rollup' && (
          <Seg label="Payment currency" value={market} onChange={setMarket}
            options={[['all', 'All markets'], ['ERG', 'ERG'], ['SigUSD', 'SigUSD']]} />
        )}
      </div>
      {tab === 'rollup'
        ? <RollupAuctions st={st} />
        : <SigmaAuctions key={tab} tab={tab} market={market} st={st} sigma={sigma} />}
      {creating && (
        <LotEditor st={st} sigma={sigma} onClose={() => setCreating(false)}
          onCreated={() => { setCreating(false); setMarket('all'); setTab('lots'); }} />
      )}
    </div>
  );
}

function RollupAuctions({ st }) {
  const [selected, setSelected] = useState([]);
  const [buyingIds, setBuyingIds] = useState(null);

  const auctions = st.auctions || [];
  const paged = usePaged(auctions, 10);
  const atCap = selected.length >= MAX_AUCTION_BATCH;
  const toggleSelect = (id) =>
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length >= MAX_AUCTION_BATCH ? prev : [...prev, id],
    );

  // Drop selections that are no longer live (bought, expired or not yet buyable).
  useEffect(() => {
    const live = new Set(auctions.filter((a) => a.buyableNow).map((a) => a.boxId));
    setSelected((prev) => {
      const next = prev.filter((id) => live.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [auctions]);

  return (
    <div className={s.pageStack}>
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

      {st.auctionsError && st.connected && (
        <Callout tone="warn" icon="info">
          Could not read the auctions: {st.auctionsError}
        </Callout>
      )}

      {atCap && (
        <Callout tone="plain" icon="info">
          You&apos;ve selected the maximum of {MAX_AUCTION_BATCH} auctions one transaction can buy.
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
                <AuctionStage
                  pts={auctionCurvePoints(a)} height={st.height} current={auctionPriceAt(a, st.height)}
                  color={color} label={a.atFloor ? 'At floor (0 ERG)' : 'Price now'}
                  value={fmtNanoErg(a.currentPriceNanoErg, 4)} unit="ERG"
                  tag={a.atFloor ? <Tag tone="good">At floor</Tag>
                    : !a.buyableNow ? <Tag tone="warn">Opens next block</Tag>
                    : profitable ? <Tag tone="good">{fmtPct(disc, 1)} below market</Tag>
                    : <Tag>Halving in {blocksToHalf} {blocksToHalf === 1 ? 'block' : 'blocks'}</Tag>}
                  note={a.atFloor ? 'Pay miner fee only' : `Floor in ${blocksToTime(blocksToFloor)}`}
                />

                <div className={s.aucBody}>
                  <div className={s.aucHead}>
                    <TokenIcon id={a.tokenId} ticker={tok.ticker} size={28} />
                    <div>
                      <h3>
                        {fmtRaw(a.tokenAmount, decimalsOf(tok))} {tok.ticker}
                      </h3>
                      <small>{shortId(a.boxId, 6, 4)}</small>
                    </div>
                    <label
                      className={s.aucCheck}
                      title={
                        !a.buyableNow
                          ? 'Opens next block'
                          : !isSel && atCap
                            ? `Batch limit is ${MAX_AUCTION_BATCH} auctions per transaction`
                            : 'Select for batch buy'
                      }
                    >
                      <input
                        type="checkbox"
                        checked={isSel}
                        disabled={!a.buyableNow || (!isSel && atCap)}
                        onChange={() => toggleSelect(a.boxId)}
                      />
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

/** LithosDex V2 Auctions page (`/dex/v2/auctions`). */
export default function AuctionsPage() {
  return (
    <Shell view="auctions" title="Auctions" description="Browse rollup fees, SigmaFi lots and collateral liquidations, or create a lot auction.">
      {(st) => <AuctionsView st={st} />}
    </Shell>
  );
}
