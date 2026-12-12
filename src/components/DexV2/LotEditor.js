import React, { useEffect, useState } from 'react';
import Link from '@docusaurus/Link';
import { buildLotBody, describeToken, marketDecimals, SIGUSD_ID, toRaw } from '../SigmaFi/Zc/adapter';
import { MAX_TOKENS } from '../SigmaFi/Zc/math';
import { lookupProvisionNfts } from '../SigmaFi/Zc/api';
import { dx } from './store';
import { big, blocksToTime, fmtRaw, rawToInputStr, shortId } from './math';
import AuctionReview from './AuctionReview';
import AuctionStage from './AuctionStage';
import { lotPoints } from './SigmaAuctions';
import { Callout, Icon, Modal, Seg, Tag, TokenIcon } from './ui';
import s from './dexv2.module.css';

function positive(value, decimals) {
  const raw = toRaw(value, decimals);
  return big(raw) > 0n && big(raw) <= 9223372036854775807n && raw === toRaw(value, decimals, 'ceil');
}

function Amount({ label, value, set, unit, blocks }) {
  return (
    <label className={s.formField}>
      <span className={s.popLabel}>{label}</span>
      <span className={s.lotInput}>
        <input className={s.textIn} aria-label={label} placeholder="0" inputMode={blocks ? 'numeric' : 'decimal'}
          value={value} onChange={(e) => set(e.target.value.trim())} />
        {!blocks && <small>{unit}</small>}
      </span>
      {blocks && <small className={s.dimText}>{/^\d+$/.test(value) ? blocksToTime(value) : '—'}</small>}
    </label>
  );
}

function LotForm({ st, sigma, onClose, onCreated }) {
  const { data } = sigma;
  const [market, setMarket] = useState('ERG');
  const [picked, setPicked] = useState({});
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState('');
  const [floor, setFloor] = useState('');
  const [delay, setDelay] = useState('0');
  const [fall, setFall] = useState(String(data.defaults.lotFallBlocks));
  const [hold, setHold] = useState(String(data.defaults.lotHoldBlocks));
  const [review, setReview] = useState(null);
  const [provisions, setProvisions] = useState([]);
  const decimals = marketDecimals(market);
  const h = data.height;
  const start = h + Number(delay);
  const end = start + Number(fall);
  const expiry = end + Number(hold);
  const wallet = Object.keys(st.balances).filter((id) => id !== 'ERG' && st.balances[id] > 0n);
  const singletonIds = wallet.filter((id) => st.balances[id] === 1n).sort().join(',');

  // Raw provision NFTs must be wrapped. The client's create check is authoritative.
  useEffect(() => {
    if (!singletonIds) return undefined;
    const control = new AbortController();
    const ids = singletonIds.split(',');
    async function identify() {
      const found = [];
      for (let i = 0; i < ids.length && !control.signal.aborted; i += 100) {
        const res = await lookupProvisionNfts(ids.slice(i, i + 100), { signal: control.signal });
        found.push(...(res.nfts || []).filter((n) => n.provisionNft).map((n) => n.tokenId));
      }
      if (!control.signal.aborted) setProvisions(found);
    }
    identify().catch(() => {});
    return () => control.abort();
  }, [singletonIds]);

  const ids = Object.keys(picked);
  const itemIds = ids.filter((id) => id !== 'ERG');
  const token = (id) => id === 'ERG' ? { id, ticker: id, decimals: 9, verified: true }
    : describeToken(id, st.balances[id], data.tokens);
  const available = market === 'ERG' ? wallet : ['ERG', ...wallet.filter((id) => id !== SIGUSD_ID)];
  const needle = query.trim().toLowerCase();
  const matches = available.filter((id) => !ids.includes(id) &&
    (!needle || [id, token(id).ticker, token(id).name].some((name) => name?.toLowerCase().includes(needle))));
  const items = itemIds.map((id) => ({ ...token(id), amount: picked[id] }));
  const change = (id, value) => setPicked((curr) => ({ ...curr, [id]: value }));
  const drop = (id) => setPicked((curr) => {
    const next = { ...curr };
    delete next[id];
    return next;
  });

  const validPrices = positive(opening, decimals) && positive(floor, decimals);
  const ordered = validPrices && big(toRaw(floor, decimals)) <= big(toRaw(opening, decimals));
  const schedule = [delay, fall, hold].every((x) => /^\d+$/.test(x)) && Number(fall) >= 1 &&
    Number.isSafeInteger(expiry) && expiry > h + 1;
  const over = ids.find((id) => big(toRaw(picked[id], token(id).decimals)) > (st.balances[id] ?? 0n));
  const invalid = ids.find((id) => !positive(picked[id], token(id).decimals));
  const warning = ids.some((id) => provisions.includes(id)) ? 'Wrap the provision NFT before listing it.'
    : over ? `Not enough ${token(over).ticker} in your wallet.`
    : invalid && picked[invalid] ? `Enter a positive amount with at most ${token(invalid).decimals} decimal places.`
    : !schedule ? 'Use whole blocks. Allow at least one block for the fall and two before expiry.'
    : opening && floor && !validPrices ? `Use positive prices within the market range and up to ${decimals} decimal places.`
    : validPrices && !ordered ? 'The floor cannot exceed the opening price.' : null;
  const ready = !sigma.error && !warning && !invalid && ids.length > 0 && ordered && schedule && h > 0;
  const build = () => {
    if (!ready) return;
    const body = buildLotBody({
      market, items, erg: picked.ERG, opening, floor, start, end, expiry,
      refundFee: rawToInputStr(data.defaults.lotRefundFeeNanoErg, 9, 9) || '0',
    });
    if (body) setReview({ type: 'create', body });
  };

  return (
    <>
      <Modal wide eyebrow="SigmaFi · Sale lot" title="Create lot auction" icon="layers" onClose={onClose}
        foot={<button className={`${s.cta} ${s.ctaModal}`} disabled={!ready} onClick={build}>
          Review auction <Icon name="arrow" />
        </button>}>
        <div className={s.filterBar}>
          <strong>Receive payment in</strong>
          <Seg label="Receive payment in" value={market} options={[['ERG', 'ERG'], ['SigUSD', 'SigUSD']]}
            onChange={(next) => {
              if (next === market) return;
              drop(next === 'ERG' ? 'ERG' : SIGUSD_ID);
              setMarket(next);
              setOpening('');
              setFloor('');
            }} />
        </div>
        <div className={s.filterBar}><strong>Sell together</strong><span className={s.dimText}>{itemIds.length} / {MAX_TOKENS} tokens</span></div>
        {ids.map((id) => {
          const t = token(id);
          return (
            <div key={id} className={s.pickedAsset}>
              <TokenIcon id={id} ticker={t.ticker} size={24} />
              <span title={id}>{t.ticker}<small>{id !== 'ERG' && shortId(id)}</small></span>
              <input className={s.textIn} aria-label={`${t.ticker} amount`} inputMode="decimal" placeholder="Amount"
                value={picked[id]} onChange={(e) => change(id, e.target.value.trim())} />
              {id !== 'ERG' && <button className={s.quiet} onClick={() => change(id, rawToInputStr(st.balances[id], t.decimals, t.decimals))}>Max</button>}
              <button className={s.iconBtn} aria-label={`Remove ${t.ticker}`} onClick={() => drop(id)}><Icon name="close" /></button>
            </div>
          );
        })}
        <label className={s.search}>
          <Icon name="search" />
          <input aria-label="Search wallet" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search wallet by name or token ID" />
        </label>
        <div className={s.walletAssets}>
          {matches.map((id) => {
            const t = token(id);
            if (provisions.includes(id)) return <Link key={id} to="/extensions/sigmafi/create?type=wrap">Wrap provision {shortId(id)} in SigmaFi ↗</Link>;
            return (
              <button key={id} disabled={id !== 'ERG' && items.length >= MAX_TOKENS} title={id}
                onClick={() => { change(id, t.decimals === 0 && st.balances[id] === 1n ? '1' : ''); setQuery(''); }}>
                <TokenIcon id={id} ticker={t.ticker} size={21} />
                {t.ticker} {!t.verified && <Tag tone="warn">{shortId(id)}</Tag>}
                <span>{fmtRaw(st.balances[id], t.decimals)}</span><Icon name="plus" size={15} />
              </button>
            );
          })}
          {!matches.length && <small className={s.dimText}>No other matching wallet assets</small>}
        </div>
        <div className={s.twoCols}>
          <Amount label="Opening price" value={opening} set={setOpening} unit={market} />
          <Amount label="Floor price" value={floor} set={setFloor} unit={market} />
        </div>
        <div className={s.scheduleInputs}>
          <Amount blocks label="Start in blocks" value={delay} set={setDelay} />
          <Amount blocks label="Fall blocks" value={fall} set={setFall} />
          <Amount blocks label="Hold blocks" value={hold} set={setHold} />
        </div>
        {schedule && ordered && (
          <AuctionStage pts={lotPoints({ start, end, expiry, opening: Number(opening), floor: Number(floor) }, h)}
            height={h} label="Opening price" value={opening} unit={market} tag={<Tag tone="ask">Floor {floor}</Tag>}
            note={`Expires in ${blocksToTime(expiry - h)}`} />
        )}
        {warning && <Callout tone="warn" icon="alert">{warning}</Callout>}
        {sigma.error && <Callout tone="warn">{sigma.error} <button className={s.inlineLink} onClick={sigma.reload}>Retry</button></Callout>}
      </Modal>
      {review && <AuctionReview action={review} st={st} sigma={sigma} onClose={() => setReview(null)} onSuccess={onCreated} />}
    </>
  );
}

export default function LotEditor({ st, sigma, onClose, onCreated }) {
  if (st.hasKey && st.wallet && sigma.data) {
    return <LotForm st={st} sigma={sigma} onClose={onClose} onCreated={onCreated} />;
  }
  return (
    <Modal title="Create lot auction" icon="layers" onClose={onClose}>
      {sigma.error ? <Callout tone="warn">{sigma.error} <button className={s.inlineLink} onClick={sigma.reload}>Retry</button></Callout>
        : !st.hasKey || !st.wallet ? <>
          <p>{st.walletError || 'Connect your Lithos wallet to select assets for sale.'}</p>
          <button className={s.cta} onClick={dx.openSettings}>Connect client</button>
        </> : <span>Loading SigmaFi…</span>}
    </Modal>
  );
}
