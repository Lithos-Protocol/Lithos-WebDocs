import React, { useEffect, useState } from 'react';
import * as zc from '../SigmaFi/Zc/api';
import { describeToken, limitsFromQuote, marketDecimals } from '../SigmaFi/Zc/adapter';
import { dx } from './store';
import { big, fmtRaw, shortId } from './math';
import { Callout, Modal, TokenIcon } from './ui';
import s from './dexv2.module.css';

const units = (raw, decimals = 9) => fmtRaw(raw, decimals, decimals);

export function Basket({ items, nanoErg, compact }) {
  const assets = big(nanoErg) > 0n
    ? [{ id: 'ERG', ticker: 'ERG', verified: true, decimals: 9, rawAmount: nanoErg }, ...items] : items;
  return (
    <ul className={s.basket}>
      {(compact ? assets.slice(0, 3) : assets).map((item) => (
        <li key={item.id}>
          <TokenIcon id={item.id} ticker={item.ticker} size={20} />
          <span title={item.id}>
            {item.kind === 'receipt' ? 'Wrapped position' : item.ticker}
            {item.kind === 'bond' ? ' · Bond' : item.kind === 'shares' ? ' · Shares' : ''}
            {!compact && item.id !== 'ERG' && (
              <small className={item.verified ? s.dimText : s.warn}>
                {item.verified ? shortId(item.id) : `Unverified · ${item.id}`}
              </small>
            )}
          </span>
          <b>{units(item.rawAmount, item.decimals)}</b>
        </li>
      ))}
      {compact && assets.length > 3 && <li>+{assets.length - 3} more</li>}
      {!assets.length && <li>See quote for proceeds</li>}
    </ul>
  );
}

function check({ type, auction, body }) {
  if (type === 'create') return zc.checkCreateLot(body);
  if (type === 'cancel') return zc.checkCancel(auction.id);
  return type === 'lot' ? zc.checkBuyLot(auction.id) : zc.checkBuyVault(auction.id);
}

function send({ type, auction, body }, quote, market) {
  if (type === 'cancel') return zc.cancel(auction.id);
  const limits = limitsFromQuote(quote, market, { isPost: type === 'create' });
  if (type === 'create') return zc.createLot({ ...body, limits });
  return type === 'lot' ? zc.buyLot(auction.id, { limits }) : zc.buyVault(auction.id, { limits });
}

// The draft/box and its quote stay together while the surrounding lists refresh.
export default function AuctionReview({ action, st, sigma, onClose, onSuccess }) {
  const { type, auction, body } = action;
  const { data, error } = sigma;
  const [quote, setQuote] = useState(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const create = type === 'create';
  const cancel = type === 'cancel';
  const market = body?.market ?? auction.market;
  const amount = (raw) => `${units(raw, marketDecimals(market))} ${market}`;
  const available = data && !error && !data.refreshing;
  const address = st.wallet?.primaryAddress;
  useEffect(() => {
    let active = true;
    setQuote(null);
    setFailure('');
    if (available) {
      check(action).then((q) => {
        if (!q) throw new Error('Empty quote from SigmaFi.');
        if (active) setQuote(q);
      }).catch((e) => { if (active) setFailure(e.message); });
    }
    return () => { active = false; };
  }, [action, attempt, available, st.hasKey, address]);

  const price = type === 'vault' ? quote?.terms?.pays : quote?.terms?.price;
  const expired = (quote?.validThrough != null && data?.height > quote.validThrough)
    || (create && body.expiry <= data?.height + 1);
  const current = !create && data?.[type === 'vault' ? 'vaults' : 'lots'].find((a) => a.id === auction.id);
  const unavailable = !create && available && (!current || (!cancel && (current.owner || current.phase === 'expired' || current.quote?.done)));
  const refused = !!quote?.refusals?.length;
  const missing = quote && !refused && (quote.paysNanoErgs == null || (!create && !cancel && price == null));
  const short = st.wallet && quote && (big(quote.paysNanoErgs) > st.balances.ERG ||
    quote.paysTokens?.some((t) => big(t.amount) > (st.balances[t.tokenId] ?? 0n)));
  const blocked = !available || !quote || sending || expired || unavailable || refused || missing || short || !!failure;
  const title = create ? 'Review lot auction' : cancel ? 'Cancel lot auction' : type === 'lot' ? 'Buy sale lot'
    : auction.state === 4 ? 'Buy surplus collateral' : 'Buy liquidated collateral';
  const label = create ? 'Post auction' : cancel ? 'Cancel and refund' : price != null ? `Buy for ${amount(price)}` : 'Buy';
  const tokens = data?.tokens || st.tokens;
  const items = create ? body.items : cancel ? quote?.receivesTokens : quote?.terms?.items ?? quote?.receivesTokens;
  const basket = items?.map((t) => describeToken(t.tokenId, t.amount, tokens)) ?? auction?.items ?? [];
  const erg = create ? body.nanoErg : cancel ? quote?.receivesNanoErgs
    : quote?.terms?.nanoErg ?? quote?.receivesNanoErgs ?? (market === 'SigUSD' ? auction._raw.nanoErg : null);

  const confirm = async () => {
    if (blocked || !zc.hasApiKey()) return;
    setSending(true);
    try {
      const res = await send(action, quote, market);
      const outcome = zc.outcomeOf(res);
      const tx = res?.txId ? `Tx ${shortId(res.txId)}` : '';
      if (outcome === 'uncertain') dx.notify('Broadcast uncertain', `${tx} Check your wallet before retrying.`, 'warn');
      else if (outcome === 'held') dx.notify('Waiting for oracle confirmation', 'The client will submit automatically.', 'warn');
      else dx.notify(create ? 'Lot auction submitted' : cancel ? 'Cancellation submitted' : 'Purchase submitted', tx);
      onSuccess();
      sigma.reload();
      dx.refresh();
    } catch (e) {
      setFailure(e.message || 'Could not submit the transaction.');
      setSending(false);
    }
  };

  return (
    <Modal title={title} eyebrow={create ? 'SigmaFi' : `SigmaFi · ${shortId(auction.id)}`} icon={type === 'vault' ? 'shield' : 'layers'}
      onClose={() => !sending && onClose()}
      foot={<div className={s.modalFootRow}>
        <button type="button" className={s.ghostBtn} onClick={onClose} disabled={sending}>{create ? 'Edit' : 'Back'}</button>
        {!st.hasKey ? <button className={`${s.cta} ${s.ctaCompact}`} onClick={dx.openSettings}>Connect client</button>
          : <button type="button" className={`${s.cta} ${s.ctaCompact}`} disabled={blocked} onClick={confirm}>
            {sending ? 'Signing…' : label}
          </button>}
      </div>}>
      <div>
        <span className={s.eyebrow}>{create ? 'Sold together' : cancel ? 'Wallet refund' : 'You receive'}</span>
        <Basket items={basket} nanoErg={erg} />
      </div>
      {auction?.borrowedByMe && <Callout>This lot contains a bond or shares from your loan.</Callout>}
      <dl className={s.rows}>
        {create && <>
          <div><dt>Opening → floor</dt><dd>{amount(body.opening)} → {amount(body.floor)}</dd></div>
          <div><dt>Price starts falling</dt><dd>Block #{body.start}</dd></div>
          <div><dt>Floor reached</dt><dd>Block #{body.end}</dd></div>
          <div><dt>Expires</dt><dd>Block #{body.expiry}</dd></div>
          <div><dt>Refund fee</dt><dd>{units(body.refundFeeNanoErg)} ERG</dd></div>
          {market === 'SigUSD' && quote?.creates?.[0]?.nanoErg && (
            <div><dt>Total ERG to buyer</dt><dd>{units(quote.creates[0].nanoErg)} ERG</dd></div>
          )}
        </>}
        {price != null && <div><dt>{type === 'vault' && auction.state !== 4 ? 'Vault top-up' : 'Price'}</dt><dd>{amount(price)}</dd></div>}
        {quote?.fees?.map((f, i) => <div key={i}><dt>{f.name === 'miner' ? 'Network fee' : f.name}</dt><dd>{units(f.nanoErg)} ERG</dd></div>)}
        {!cancel && quote?.paysNanoErgs != null && <div><dt>Net ERG spend</dt><dd>{units(quote.paysNanoErgs)} ERG</dd></div>}
      </dl>
      {!quote && !failure && available && <span role="status">Checking with SigmaFi…</span>}
      {data?.refreshing && <Callout tone="warn" icon="clock">Waiting for the oracle update to confirm.</Callout>}
      {quote?.warnings?.map((w, i) => <Callout key={i} tone="warn" icon="alert">{w}</Callout>)}
      {quote?.refusals?.map((r, i) => <Callout key={i} tone="bad" icon="alert">{r}</Callout>)}
      {short && <Callout tone="bad" icon="wallet">Insufficient wallet balance.</Callout>}
      {unavailable && <Callout tone="warn" icon="alert">This auction is no longer available for this action.</Callout>}
      {(error || failure || expired || missing) && <Callout tone="bad" icon="alert">
        {error || failure || (expired ? 'Quote expired.' : 'Incomplete SigmaFi quote.')}{' '}
        <button type="button" className={s.inlineLink} onClick={() => error ? sigma.reload() : setAttempt((n) => n + 1)}>Refresh quote</button>
      </Callout>}
    </Modal>
  );
}
