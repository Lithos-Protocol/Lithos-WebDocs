import React, { useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { zc } from './store';
import { askInfo, bondOf } from './market';
import { DAY, GRID, SHARES, offerYieldAt, liquidationPrice, coverage, lotPrice, vaultAuction, windowCandidates, askQuote } from './math';
import { Button, Cover, Icon, KV, Modal, NumIn, Seg, Tag, Token, tokenTitle, tokenPool } from './ui';
import { pct, amt, amtU, days, dateAt, num, short, durLong } from './format';
import { Spark } from './bits';
import { ROOT } from './Shell';
import s from './zc.module.css';

export function Callout({ tone, icon = 'info', children }) {
  return <div className={`${s.callout} ${tone === 'bid' ? s.calloutBid : tone === 'warn' ? s.calloutWarn : tone === 'bad' ? s.calloutBad : ''}`}><Icon name={icon} size={16} /><div>{children}</div></div>;
}

export function Hero({ label, value, unit, sub, tone }) {
  return <div className={s.bigOut}><span>{label}</span><strong className={tone ? s[tone] : ''}>{value}{unit && <small style={{ fontSize: 16, color: 'var(--zc-muted)', marginLeft: 6 }}>{unit}</small>}</strong>{sub && <span>{sub}</span>}</div>;
}

function liqText(bond, market) {
  if (bond.rule !== 'oracle') return 'At maturity if unpaid';
  const lp = liquidationPrice(bond.collateral, bond.repayment, market, bond.ratio);
  return lp.price == null ? (lp.dir === 'never' ? 'Not on price' : 'Now') : `ERG ${lp.dir === 'below' ? '<' : '>'} $${num(lp.price, 3)}`;
}

/* Lend straight into one ask: a new loan, a bond or a share lot. */
export function FundAsk({ ask, st, onClose }) {
  const isWindow = ask.pricing === 'window';
  const picks = useMemo(() => (isWindow ? windowCandidates(ask, null, st.height) : []), [ask.id, st.height]);
  const firstGrid = picks.find(d => (st.height + d) % GRID === 0) ?? picks[0];
  const [pick, setPick] = useState(firstGrid);
  const [share, setShare] = useState(ask.kind === 'shares' ? ask.units / SHARES * 100 : null);
  const info = askInfo(ask, st, isWindow ? pick : undefined);
  const units = ask.kind === 'shares' ? Math.round(Math.min(ask.units, Math.max(ask.minFill, (share || 0) / 100 * SHARES))) : 1;
  const frac = ask.kind === 'shares' ? units / ask.units : 1;
  const cost = info.q ? info.q.cost * frac : null, face = info.q ? info.q.face * frac : null;
  const bond = bondOf(ask), m = ask.market;
  const short_ = cost != null && cost > (st.wallet[m] || 0);
  const go = () => { zc.fundAsk(ask.id, units, pick); onClose(); };
  return <Modal title={ask.kind === 'order' ? 'Fund a new loan' : ask.kind === 'shares' ? 'Buy shares' : 'Buy a bond'} eyebrow={`${m} · ${short(ask.id)}`} onClose={onClose}
    footer={<><Link to={`${ROOT}/bond?id=${ask.id}`} className={`${s.btn} ${s.btn_quiet}`} onClick={onClose}>Full terms</Link><Button variant="bid" disabled={!info.ok || short_ || !cost} onClick={go}>{info.ok ? `Lend ${amtU(cost, m)}` : info.reason}</Button></>}>
    <Hero label="APR to maturity" value={pct(info.q?.yield)} tone="bid" sub={info.q ? `${num(info.q.pct, 2)}% of face · ${durLong(info.q.d)} to maturity · simple, before fees` : null} />
    {isWindow && <div className={s.field}><span className={s.fieldLabel}>You pick the maturity</span>
      <input type="range" min={0} max={picks.length - 1} value={Math.max(0, picks.indexOf(pick))} onChange={e => setPick(picks[+e.target.value])} aria-label="Maturity" />
      <span className={s.fieldHint}>{dateAt(st.height + pick)} · #{num(st.height + pick, 0, 0)} · {durLong(pick)}{(st.height + pick) % GRID === 0 ? ' · grid height' : ''}</span></div>}
    {ask.kind === 'shares' && <div className={s.field}><span className={s.fieldLabel}>Shares <span className={s.dim}>{num(ask.units / SHARES * 100, 2)} available</span></span><NumIn value={share} onChange={setShare} suffix="of 100" min={0.01} max={ask.units / SHARES * 100} /></div>}
    <KV rows={[
      ['You pay', amtU(cost, m)], ['You get at maturity', amtU(face, m), 'bid'],
      ['Matures', `${dateAt(st.height + (info.q?.d || 0))} · #${num(st.height + (info.q?.d || 0), 0, 0)} · ${days(info.q?.d || 0)}`],
      ['Cover', <Cover value={info.cov} ratio={bond.ratio} guard={info.guard?.ratio} />],
      ['Liquidates', liqText(bond, m)],
      ask.kind === 'order' && ['Fee reserve', '0.05 ERG, returned to you'],
    ]} />
    {short_ && <Callout tone="bad" icon="alert">Your wallet holds {amtU(st.wallet[m], m)}.</Callout>}
  </Modal>;
}

/* A lend offer, seen from a borrower or seller. */
export function OfferPeek({ offer, st, T, onClose }) {
  const need = offerYieldAt(offer, T);
  return <Modal title="Lend offer" eyebrow={`${offer.market} · ${short(offer.id)}`} onClose={onClose}
    footer={<><Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/create?type=sell&match=${offer.id}`} onClick={onClose}>Sell a bond into it</Link><Link className={`${s.btn} ${s.btn_ask}`} to={`${ROOT}/create?type=borrow&match=${offer.id}`} onClick={onClose}>Borrow from it</Link></>}>
    <Hero label={`Asks at least, at ${days(T)}`} value={need == null ? 'Outside window' : pct(need)} tone="bid" sub={`Never under ${pct(offer.minYield)}`} />
    <div style={{ padding: '0 2px' }}><Spark points={offer.points} w={400} h={56} /></div>
    <KV rows={[
      ['Capital', amtU(offer.capital, offer.market)], ['Maturities', `${days(offer.minBlocks)} – ${days(offer.maxBlocks)}`],
      ['Cover floor', `${offer.floor}%`], ['Buys', offer.delivery === 'unit' ? 'Bond units' : `Units, delivered as ${offer.delivery} shares`],
      ['Also buys shares', offer.shares ? `Auction floor ≥ ${offer.shares.floor / 100}% · expiry ≤ ${num(offer.shares.expiry, 0, 0)} blocks` : 'No'],
      ['Expires', `${dateAt(offer.expiry)} · ${days(offer.expiry - st.height)}`],
    ]} />
  </Modal>;
}

export function Repay({ pos, st, onClose }) {
  const b = pos.bond, m = b.market;
  const own = m === 'ERG' ? Math.max(0, b.collateral.erg - 0.001) : b.collateral.usd || 0;
  const [from, setFrom] = useState(false);
  const used = from ? Math.min(own, b.repayment) : 0;
  const due = b.repayment - used;
  return <Modal title="Repay loan" eyebrow={`${m} · due ${dateAt(b.maturity)}`} onClose={onClose}
    footer={<Button variant="primary" disabled={due > st.wallet[m]} onClick={() => { zc.repay(pos.id, from); onClose(); }}>Repay {amtU(due, m)}</Button>}>
    <Hero label="You pay now" value={amt(due, m)} unit={m} sub={`Collateral comes back in the same transaction`} />
    {own > 0 && <Seg value={from} onChange={setFrom} options={[[false, 'From wallet'], [true, `Use ${m} in the bond`]]} />}
    <KV rows={[['Repayment', amtU(b.repayment, m)], from && ['Covered by collateral', amtU(used, m), 'bid'], ['Blocks left', num(b.maturity - st.height, 0, 0)]]} />
  </Modal>;
}

export function AddCollateral({ pos, st, onClose }) {
  const b = pos.bond, m = b.market;
  const [erg, setErg] = useState(null);
  const wait = (b.created ?? b.start) + 60 - st.height;
  const after = coverage({ ...b.collateral, erg: b.collateral.erg + (erg || 0) }, b.repayment, m, st.oracle.price);
  return <Modal title="Add collateral" eyebrow="Recollateralize" onClose={onClose}
    footer={<Button variant="primary" disabled={!erg || wait > 0 || erg > st.wallet.ERG} onClick={() => { zc.addCollateral(pos.id, erg); onClose(); }}>{wait > 0 ? `Opens in ${wait} blocks` : 'Add collateral'}</Button>}>
    <NumIn size="lg" value={erg} onChange={setErg} suffix="ERG" placeholder="0" />
    <KV rows={[['Cover now', <Cover value={coverage(b.collateral, b.repayment, m, st.oracle.price)} ratio={b.ratio} />], ['Cover after', <Cover value={after} ratio={b.ratio} />], ['Liquidates', liqText({ ...b, collateral: { ...b.collateral, erg: b.collateral.erg + (erg || 0) } }, m)]]} />
    {wait > 0 && <Callout tone="warn" icon="clock">A bond moves at most once per 60 blocks.</Callout>}
  </Modal>;
}

export function Claim({ pos, onClose }) {
  const entries = Object.entries(pos.settlement || {});
  return <Modal title="Claim settlement" onClose={onClose} footer={<Button variant="bid" onClick={() => { zc.claim(pos.id); onClose(); }}>Claim</Button>}>
    <Hero label="You receive" value={entries.map(([m, v]) => `${amt(v, m)} ${m}`).join(' + ') || '—'} tone="bid" sub={pos.kind === 'shares' ? 'Pro rata for your shares; all three bond units burn' : 'Burns the bond unit'} />
  </Modal>;
}

export function Cancel({ title, what, id, onClose }) {
  return <Modal title={title || 'Cancel'} onClose={onClose} footer={<><Button variant="quiet" onClick={onClose}>Keep it</Button><Button variant="danger" onClick={() => { zc.cancel(id); onClose(); }}>Cancel and refund</Button></>}>
    <p className={s.muted}>{what || 'Everything locked in this box returns to your wallet.'}</p>
  </Modal>;
}

export function BuyLot({ lot, st, onClose }) {
  const price = lotPrice(lot, st.height);
  return <Modal title="Buy this lot" eyebrow={`Sale auction · ${short(lot.id)}`} onClose={onClose}
    footer={<Button variant="primary" disabled={price == null || price > st.wallet[lot.market]} onClick={() => { zc.buyLot(lot.id); onClose(); }}>Buy for {amtU(price, lot.market)}</Button>}>
    <Hero label="Price now" value={amt(price, lot.market)} unit={lot.market} sub={st.height < lot.end ? `Falls to ${amtU(lot.floor, lot.market)} by ${dateAt(lot.end)}` : `Held at the floor until ${dateAt(lot.expiry)}`} />
    <LotItems items={lot.items} erg={lot.erg} />
  </Modal>;
}

export function BuyVault({ v, st, onClose }) {
  const a = vaultAuction(v, st.height);
  return <Modal title={v.state === 4 ? 'Buy surplus collateral' : 'Buy liquidated collateral'} eyebrow={`Vault · ${short(v.id)}`} onClose={onClose}
    footer={<Button variant="primary" disabled={a.done || a.pay > st.wallet[v.market]} onClick={() => { zc.buyVault(v.id); onClose(); }}>Pay {amtU(a.pay, v.market)}</Button>}>
    <Hero label={v.state === 4 ? 'Price now' : 'Top-up now'} value={amt(a.pay, v.market)} unit={v.market} sub={v.state === 4 ? 'Falls to zero, then pays out in kind' : `Brings the vault to ${num(a.bps / 100, 2)}% of the repayment`} />
    <LotItems items={v.items} />
  </Modal>;
}

/* A basket's items. Position NFTs and wrap receipts show their title and pool instead of a ticker
 * and an amount of 1. */
export function LotItems({ items, erg }) {
  return <div className={s.lotItems}>{erg ? <span><TokenDot t={{ ticker: 'ERG' }} />ERG <b>{num(erg, 3, 0)}</b></span> : null}{items.map((t, i) => {
    const nft = t.kind === 'provision' || t.kind === 'receipt';
    return <span key={i}><TokenDot t={t} />{nft ? <span className={s.lotTitle}>{tokenTitle(t)}<small>{tokenPool(t)}</small></span> : t.ticker}{(!nft || t.amount !== 1) && <b>{num(t.amount, t.decimals === 0 ? 0 : 2, 0)}</b>}</span>;
  })}</div>;
}
export const TokenDot = ({ t, size = 22, plain, state }) => <Token t={t} size={size} plain={plain} state={state} />;

export function Wrap({ token, st, onClose }) {
  return <Modal title="Wrap NFT" eyebrow="Custody wrap" onClose={onClose}
    footer={<Button variant="primary" disabled={st.wallet.ERG < 0.036} onClick={() => { zc.wrap(token.id); onClose(); }}>Wrap for 0.036 ERG</Button>}>
    <div className={s.pickRow} style={{ cursor: 'default' }}><TokenDot t={token} size={30} /><span><strong>{tokenTitle(token)}</strong><small>{[tokenPool(token), short(token.id)].filter(Boolean).join(' · ')}</small></span><Tag tone="warn">Raw</Tag></div>
    <Callout icon="shield">Whoever spends a box holding this NFT can drain the LithosDex position. Pledge or sell the receipt instead. The NFT stays in a vault until you burn it.</Callout>
    <KV rows={[['Receipt', `${tokenTitle({ kind: 'receipt', wraps: token })} · ZCS-Wrap-${token.id.slice(0, 6)}`], ['Mint fee', '0.005 ERG'], ['Refresh reserve', '0.03 ERG · about six years'], ['Fees while wrapped', 'Keep accruing; claim after unwrapping']]} />
  </Modal>;
}
