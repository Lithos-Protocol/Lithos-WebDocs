import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import * as api from './api';
import { useZc, zc } from './store';
import {
  SIGUSD_ID,
  fromErg,
  fromMarket,
  fromRaw,
  limitsFromQuote,
  toErg,
  toRaw,
} from './adapter';
import { askInfo, bondOf } from './market';
import { GRID, shareCount, shareFrac, offerYieldAt, liquidationPrice, coverage, lotPrice, vaultAuction, windowCandidates } from './math';
import { Button, Check, Cover, Field, Icon, KV, Modal, NumIn, Seg, Tag, Token, tokenTitle, tokenPool } from './ui';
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

/** Run a `/check` call whenever `deps` change, keeping the latest quote or error. */
export function useCheck(fn, deps, { enabled = true, delay = 150 } = {}) {
  const [quote, setQuote] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const requote = useCallback(() => setTick(n => n + 1), []);

  useEffect(() => {
    if (!enabled) { setQuote(null); setError(null); setChecking(false); return undefined; }
    const my = ++seq.current;
    setChecking(true);
    setError(null);
    const t = setTimeout(() => {
      Promise.resolve()
        .then(() => fnRef.current())
        .then(res => { if (seq.current === my) { setQuote(res); setError(null); } })
        .catch(e => { if (seq.current === my && e?.name !== 'AbortError') { setQuote(null); setError(e?.message || 'Could not quote transaction.'); } })
        .finally(() => { if (seq.current === my) setChecking(false); });
    }, delay);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, tick]);

  return { quote, checking, error, requote };
}

function formatFeeName(name) {
  switch (name) {
    case 'miner': return 'Miner fee';
    case 'liquidationReserve': return 'Liquidation reserve';
    case 'mint': return 'Mint fee';
    case 'pull': return 'Pull fee';
    case 'wrapRefreshReserve': return 'Refresh reserve';
    default: return name;
  }
}

function feeRows(quote) {
  if (!quote?.fees?.length) return [];
  return quote.fees.map(f => [
    formatFeeName(f.name),
    `${num(fromErg(f.nanoErg) ?? 0, 4, 0)} ERG · ${f.kind}`,
    f.kind === 'earned' ? 'bid' : null,
  ]);
}

function useOracleRefreshing() {
  const live = useZc();
  return !!live.oracle?.refreshPending;
}

function QuoteFeedback({ quote, checking, checkErr, sendErr, oracleRefreshing, onOpenSettings }) {
  const noKey = !api.hasApiKey();
  return <>
    {oracleRefreshing && <Callout tone="warn" icon="clock">Oracle pool update in mempool — sending to the blockchain is paused for one block until it confirms.</Callout>}
    {checking && <Callout icon="clock">Quoting from the Lithos Client…</Callout>}
    {checkErr && <Callout tone="bad" icon="alert">{checkErr}</Callout>}
    {(quote?.refusals || []).map((r, i) => <Callout key={`ref-${i}`} tone="bad" icon="alert">{r}</Callout>)}
    {(quote?.warnings || []).map((w, i) => <Callout key={`warn-${i}`} tone="warn" icon="alert">{w}</Callout>)}
    {sendErr && <Callout tone="bad" icon="alert">{sendErr}</Callout>}
    {noKey && <Callout tone="warn" icon="lock">
      API key required to sign and send.{' '}
      <button type="button" className={s.btn_quiet} style={{ padding: 0, height: 'auto', textDecoration: 'underline' }} onClick={onOpenSettings || zc.openSettings}>Open settings</button>
    </Callout>}
  </>;
}

function notifyResult(res, label) {
  const outcome = api.outcomeOf(res);
  const tx = res?.txId ? ` (${short(res.txId)})` : '';
  if (outcome === 'uncertain') {
    zc.notify(`${label}: broadcast status uncertain${tx}. Check your portfolio before retrying.`, 'warn');
  } else if (res?.outcome === 'held') {
    zc.notify(`${label}: held until the oracle refresh it reads confirms, then sent by the client.`, 'warn');
  } else {
    zc.notify(`${label}${tx}.`);
  }
}

/* ---------- Reusable check-then-send confirmation modal ---------- */
export function WriteConfirm({
  title,
  eyebrow,
  hero,
  rows = [],
  checkFn,
  sendFn,
  market,
  isPost = false,
  buttonLabel = 'Confirm & sign',
  buttonVariant = 'primary',
  onClose,
  onSuccess,
  children,
}) {
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);
  const oracleRefreshing = useOracleRefreshing();
  const { quote, checking, error: checkErr, requote } = useCheck(checkFn, [oracleRefreshing], { delay: 40 });
  const refused = (quote?.refusals?.length || 0) > 0;
  const blocked = sending || checking || !!checkErr || refused || !quote || !api.hasApiKey() || oracleRefreshing;

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, market, { isPost });
      const res = await sendFn(limits, quote);
      notifyResult(res, title);
      await zc.refresh();
      onClose();
      onSuccess?.(res);
    } catch (e) {
      setSendErr(e?.message || 'Transaction failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  const allRows = [...rows, ...feeRows(quote)];

  return <Modal title={title} eyebrow={eyebrow} onClose={onClose}
    footer={<><Button variant="quiet" onClick={onClose} disabled={sending}>Cancel</Button><Button variant={buttonVariant} disabled={blocked} onClick={submit}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : buttonLabel}</Button></>}>
    {hero}
    {children}
    {allRows.length > 0 && <KV rows={allRows} />}
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- FundAsk: Lend straight into one ask (order fill or resale buy) ---------- */
export function FundAsk({ ask, st, onClose }) {
  const isWindow = ask.pricing === 'window';
  const picks = useMemo(() => (isWindow ? windowCandidates(ask, null, st.height) : []), [ask.id, st.height]);
  const firstGrid = picks.find(d => (st.height + d) % GRID === 0) ?? picks[0];
  const [pick, setPick] = useState(firstGrid);
  const [share, setShare] = useState(ask.kind === 'shares' ? shareFrac(ask) * 100 : null);
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);

  const info = askInfo(ask, st, isWindow ? pick : undefined);
  const units = ask.kind === 'shares' ? Math.round(Math.min(ask.units, Math.max(ask.minFill || 1, ((share || 0) / 100) * shareCount(ask)))) : 1;
  const frac = ask.kind === 'shares' && ask.units > 0 ? units / ask.units : 1;
  const bond = bondOf(ask), m = ask.market;

  const checkBody = useMemo(() => {
    if (ask.kind === 'order') {
      return isWindow && pick != null ? { maturity: st.height + pick } : {};
    }
    return ask.kind === 'shares' ? { units: String(units) } : {};
  }, [ask.kind, isWindow, pick, st.height, units]);

  const oracleRefreshing = useOracleRefreshing();
  const { quote, checking, error: checkErr, requote } = useCheck(
    () => (ask.kind === 'order' ? api.checkFillOrder(ask.id, checkBody) : api.checkBuyAsk(ask.id, checkBody)),
    [ask.id, ask.kind, JSON.stringify(checkBody), oracleRefreshing],
  );

  const quotedCost = quote?.terms
    ? fromMarket(ask.kind === 'order' ? quote.terms.principal : quote.terms.price, m)
    : (info.q ? info.q.cost * frac : null);
  const quotedYield = quote?.terms?.yieldBps ?? info.q?.yield;
  const quotedMat = quote?.terms?.maturity ?? (info.q?.d != null ? st.height + info.q.d : null);
  const quotedD = quotedMat != null ? quotedMat - st.height : info.q?.d;
  const face = info.q ? info.q.face * frac : null;
  const short_ = st.portfolioLoaded && quotedCost != null && quotedCost > (st.wallet[m] || 0);
  const refused = (quote?.refusals?.length || 0) > 0;

  const go = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, m);
      const body = { ...checkBody, ...(limits ? { limits } : {}) };
      const res = ask.kind === 'order' ? await api.fillOrder(ask.id, body) : await api.buyAsk(ask.id, body);
      notifyResult(res, ask.kind === 'order' ? `Funded ${amtU(quotedCost, m)}` : `Bought for ${amtU(quotedCost, m)}`);
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Transaction failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  const buyback = !!ask.borrowedByMe && ask.kind !== 'order' && !ask.owner;

  return <Modal title={ask.kind === 'order' ? 'Fund a new loan' : buyback ? (ask.kind === 'shares' ? 'Buy back your bond shares' : 'Buy back your bond') : ask.kind === 'shares' ? 'Buy shares' : 'Buy a bond'} eyebrow={`${m} · ${short(ask.id)}`} onClose={onClose}
    footer={<><Link to={`${ROOT}/bond?id=${ask.id}`} className={`${s.btn} ${s.btn_quiet}`} onClick={onClose}>Full terms</Link><Button variant="bid" disabled={sending || checking || !quote || refused || short_ || !api.hasApiKey() || oracleRefreshing} onClick={go}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : info.usable ? `${buyback ? 'Buy back' : 'Lend'} ${amtU(quotedCost, m)}` : info.reason}</Button></>}>
    <Hero label="APR to maturity" value={pct(quotedYield)} tone="bid" sub={quotedCost != null && face ? `${num((quotedCost / face) * 100, 2)}% of face · ${durLong(quotedD || 0)} to maturity · simple, before fees` : null} />
    {buyback && <Callout tone="bid" icon="bolt">
      {ask.kind === 'shares'
        ? 'These shares back a bond you borrowed for. Holding all 100 shares lets you final-claim the bond unit and extinguish your loan.'
        : `This is your own loan's bond unit. Buying it back lets you extinguish the bond from your Portfolio or the bond page to unlock your collateral and the fee reserve without repaying full face value.${ask.pricing === 'yield' ? ' Priced asks settle first; extinguish runs in a second transaction once you hold the unit.' : ''}`}
    </Callout>}
    {isWindow && picks.length > 0 && <div className={s.field}><span className={s.fieldLabel}>You pick the maturity</span>
      <input type="range" min={0} max={picks.length - 1} value={Math.max(0, picks.indexOf(pick))} onChange={e => setPick(picks[+e.target.value])} aria-label="Maturity" />
      <span className={s.fieldHint}>{dateAt(st.height + pick)} · #{num(st.height + pick, 0, 0)} · {durLong(pick)}{(st.height + pick) % GRID === 0 ? ' · grid height' : ''}</span></div>}
    {ask.kind === 'shares' && <div className={s.field}><span className={s.fieldLabel}>Shares <span className={s.dim}>{num(shareFrac(ask) * 100, 2)} available</span></span><NumIn value={share} onChange={setShare} suffix="of 100" min={0.01} max={shareFrac(ask) * 100} /></div>}
    <KV rows={[
      ['You pay', amtU(quotedCost, m)],
      ['You get at maturity', amtU(face, m), 'bid'],
      ['Matures', quotedMat ? `${dateAt(quotedMat)} · #${num(quotedMat, 0, 0)} · ${days(Math.max(0, quotedD || 0))}` : '—'],
      ['Cover', <Cover value={info.cov} ratio={bond?.ratio} guard={info.guard?.ratio} />],
      bond && ['Liquidates', liqText(bond, m)],
      ...feeRows(quote),
    ]} />
    {short_ && <Callout tone="bad" icon="alert">Your wallet holds {amtU(st.wallet[m], m)}.</Callout>}
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- BatchLendModal: Simple's "Lend now" across several bonds in sequence ---------- */
export function BatchLendModal({ market, items, spent, avg, onClose }) {
  const oracleRefreshing = useOracleRefreshing();
  const [quotes, setQuotes] = useState([]);
  const [checking, setChecking] = useState(true);
  const [checkErr, setCheckErr] = useState(null);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState(null);
  const [sendErr, setSendErr] = useState(null);

  useEffect(() => {
    let alive = true;
    setChecking(true);
    setCheckErr(null);
    Promise.all(items.map(async it => {
      const q = it.kind === 'order'
        ? await api.checkFillOrder(it.id, {})
        : await api.checkBuyAsk(it.id, it.units && it.kind === 'shares' ? { units: String(it.units) } : {});
      return { it, q };
    }))
      .then(res => { if (alive) setQuotes(res); })
      .catch(e => { if (alive) setCheckErr(e?.message || 'Could not quote all bonds.'); })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [items, oracleRefreshing]);

  const anyRefused = quotes.some(x => (x.q?.refusals?.length || 0) > 0);
  const blocked = checking || sending || !!checkErr || anyRefused || !quotes.length || !api.hasApiKey() || oracleRefreshing;

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    let okCount = 0;
    try {
      for (let i = 0; i < quotes.length; i++) {
        const { it, q } = quotes[i];
        setProgress(`Sending ${i + 1} of ${quotes.length}…`);
        const limits = limitsFromQuote(q, market);
        if (it.kind === 'order') {
          await api.fillOrder(it.id, limits ? { limits } : {});
        } else {
          await api.buyAsk(it.id, { ...(it.kind === 'shares' && it.units ? { units: String(it.units) } : {}), ...(limits ? { limits } : {}) });
        }
        okCount += 1;
      }
      zc.notify(`Lend sent: ${okCount} bond${okCount > 1 ? 's' : ''} (${amtU(spent, market)}).`);
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(`${okCount > 0 ? `${okCount} of ${quotes.length} sent before error: ` : ''}${e?.message || 'Transaction failed.'}`);
      if (okCount > 0) zc.refresh();
    } finally {
      setSending(false);
      setProgress(null);
    }
  };

  return <Modal title="Lend now" eyebrow={`${market} · ${items.length} bond${items.length > 1 ? 's' : ''}`} onClose={onClose}
    footer={<Button variant="bid" disabled={blocked} onClick={submit}>{progress || (sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : `Lend ${amtU(spent, market)}`)}</Button>}>
    <div className={s.bigOut}><span>Average APR</span><strong className={s.bid}>{pct(avg)}</strong><span>Each bond keeps its own borrower and collateral</span></div>
    <KV rows={items.map(it => [`${it.label} · ${days(it.d)} · ${short(it.id)}`, `${amt(it.cost, market)} at ${pct(it.yield)}`])} />
    {oracleRefreshing && <Callout tone="warn" icon="clock">Oracle pool update in mempool — sending to the blockchain is paused for one block until it confirms.</Callout>}
    {checking && <Callout icon="clock">Quoting {items.length} transaction{items.length > 1 ? 's' : ''}…</Callout>}
    {checkErr && <Callout tone="bad" icon="alert">{checkErr}</Callout>}
    {quotes.flatMap(x => (x.q?.refusals || []).map(r => `${short(x.it.id)}: ${r}`)).map((r, i) => <Callout key={i} tone="bad" icon="alert">{r}</Callout>)}
    {quotes.flatMap(x => (x.q?.warnings || []).map(w => `${short(x.it.id)}: ${w}`)).map((w, i) => <Callout key={i} tone="warn" icon="alert">{w}</Callout>)}
    {sendErr && <Callout tone="bad" icon="alert">{sendErr}</Callout>}
    {!api.hasApiKey() && <Callout tone="warn" icon="lock">API key required to sign and send. <button type="button" className={s.btn_quiet} style={{ padding: 0, height: 'auto', textDecoration: 'underline' }} onClick={zc.openSettings}>Open settings</button></Callout>}
  </Modal>;
}

/* ---------- OfferPeek ---------- */
export function OfferPeek({ offer, st, T, onClose }) {
  const need = offerYieldAt(offer, T);
  return <Modal title={offer.legacy ? <>Lend offer <Tag tone="warn" title="Pre-upgrade LendOffer contract">Legacy</Tag></> : 'Lend offer'} eyebrow={`${offer.market} · ${short(offer.id)}`} onClose={onClose}
    footer={<><Link className={`${s.btn} ${s.btn_ghost}`} to={`${ROOT}/create?type=sell&match=${offer.id}`} onClick={onClose}>Sell a bond into it</Link><Link className={`${s.btn} ${s.btn_ask}`} to={`${ROOT}/create?type=borrow&match=${offer.id}`} onClick={onClose}>Borrow from it</Link></>}>
    <Hero label={`Asks at least, at ${days(T)}`} value={need == null ? 'Outside window' : pct(need)} tone="bid" sub={`Never under ${pct(offer.minYield)}`} />
    {offer.legacy && <Callout tone="warn" icon="alert">Pre-upgrade LendOffer contract. Still viewable and matchable; the owner should cancel and recreate it on the upgraded contract.</Callout>}
    <div style={{ padding: '0 2px' }}><Spark points={offer.points} w={400} h={56} /></div>
    <KV rows={[
      ['Capital', amtU(offer.capital, offer.market)], ['Maturities', `${days(offer.minBlocks)} – ${days(offer.maxBlocks)}`],
      ['Cover floor', `${offer.floor}%`], ['Buys', offer.delivery === 'unit' ? 'Bond units' : `Units, delivered as ${offer.delivery} shares`],
      ['Also buys shares', offer.shares ? `Auction floor ≥ ${offer.shares.floor / 100}% · expiry ≤ ${num(offer.shares.expiry, 0, 0)} blocks` : 'No'],
      ['Expires', `${dateAt(offer.expiry)} · ${days(Math.max(0, offer.expiry - st.height))}`],
    ]} />
  </Modal>;
}

/* ---------- Repay ---------- */
export function Repay({ pos, st, onClose }) {
  const b = pos.bond, m = b.market;
  const own = m === 'ERG' ? Math.max(0, (b.collateral.erg || 0) - 0.001) : (b.collateral.usd || 0);
  const [from, setFrom] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);

  const used = from ? Math.min(own, b.repayment) : 0;
  const due = b.repayment - used;
  const body = useMemo(() => (from ? { fromCollateral: 'max' } : {}), [from]);

  const oracleRefreshing = useOracleRefreshing();
  const { quote, checking, error: checkErr, requote } = useCheck(
    () => api.checkRepay(b.id, body),
    [b.id, from, oracleRefreshing],
  );
  const refused = (quote?.refusals?.length || 0) > 0;
  const short_ = st.portfolioLoaded && due > (st.wallet[m] || 0);

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, m);
      const res = await api.repay(b.id, { ...body, ...(limits ? { limits } : {}) });
      notifyResult(res, `Repaid ${amtU(b.repayment, m)}`);
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Repayment failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  return <Modal title="Repay loan" eyebrow={`${m} · due ${dateAt(b.maturity)}`} onClose={onClose}
    footer={<Button variant="primary" disabled={sending || checking || !quote || refused || short_ || !api.hasApiKey() || oracleRefreshing} onClick={submit}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : `Repay ${amtU(due, m)}`}</Button>}>
    <Hero label="You pay now" value={amt(due, m)} unit={m} sub="Collateral comes back in the same transaction" />
    {own > 0 && <Seg value={from} onChange={setFrom} options={[[false, 'From wallet'], [true, `Use ${m} in the bond`]]} />}
    <KV rows={[
      ['Repayment', amtU(b.repayment, m)],
      from && ['Covered by collateral', amtU(used, m), 'bid'],
      ['Blocks left', num(Math.max(0, b.maturity - st.height), 0, 0)],
      ...feeRows(quote),
    ]} />
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- Extinguish (borrower direct close by burning all 3 bond units) ---------- */
export function Extinguish({ bond, st, onClose }) {
  const m = bond.market || 'SigUSD';
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);

  const { quote, checking, error: checkErr, requote } = useCheck(
    () => api.checkExtinguish(bond.id, {}),
    [bond.id],
    { delay: 40 },
  );
  const refused = (quote?.refusals?.length || 0) > 0;

  const returnEntries = useMemo(() => {
    const r = quote?.terms?.returns;
    if (r) {
      const out = [];
      const ergVal = fromErg(r.nanoErg);
      if (ergVal > 0) out.push({ label: 'ERG', val: ergVal, dec: 3, min: 0 });
      for (const t of r.tokens || []) {
        const id = String(t.tokenId).toLowerCase();
        if (id === SIGUSD_ID) out.push({ label: 'SigUSD', val: fromRaw(t.amount, 2), dec: 2, min: 2 });
        else {
          const meta = st?.tokens?.[id];
          const d = meta?.decimals ?? 0;
          out.push({ label: meta?.ticker || short(id), val: fromRaw(t.amount, d), dec: Math.min(d, 4), min: 0 });
        }
      }
      return out;
    }
    const out = [];
    const totalErg = (bond.collateral?.erg || 0) + (bond.reserve || 0) - 0.001;
    if (totalErg > 0) out.push({ label: 'ERG', val: totalErg, dec: 3, min: 0 });
    if (bond.collateral?.usd > 0) out.push({ label: 'SigUSD', val: bond.collateral.usd, dec: 2, min: 2 });
    for (const t of bond.collateral?.tokens || []) {
      const d = t.decimals ?? 0;
      out.push({ label: t.ticker || short(t.id), val: t.amount, dec: Math.min(d, 4), min: 0 });
    }
    return out;
  }, [quote, bond, st?.tokens]);

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, null);
      const res = await api.extinguish(bond.id, limits ? { limits } : {});
      notifyResult(res, `Extinguished bond ${short(bond.id)}`);
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Extinguish failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  return <Modal title="Extinguish bond" eyebrow={`Close loan · ${m} · ${short(bond.id)}`} onClose={onClose}
    footer={<><Button variant="quiet" onClick={onClose} disabled={sending}>Cancel</Button><Button variant="bid" disabled={sending || checking || !quote || refused || !api.hasApiKey()} onClick={submit}>{sending ? 'Signing…' : 'Extinguish & unlock collateral'}</Button></>}>
    <Hero label="Returned to your wallet" value={returnEntries.map(e => `${num(e.val, e.dec, e.min)} ${e.label}`).join(' + ') || '—'} tone="bid" sub="Collateral plus lender fee reserve, minus miner fee" />
    <Callout tone="bid" icon="bolt">Burns all 3 bond units (the 2 locked in the bond plus your circulating unit) directly on the bond, skipping BondVault. Valid at any height, with no repayment required.</Callout>
    <KV rows={[
      ['Bond', short(bond.id)],
      ['Face value cancelled', amtU(bond.repayment, m)],
      ['Fee reserve returned', `${num(bond.reserve ?? 0.05, 4, 0)} ERG`],
      ['Burns', `3 units of ${short(bond.id)}`],
      ...feeRows(quote),
    ]} />
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={false} />
  </Modal>;
}

/* ---------- AddCollateral: ERG on any bond, SigUSD where the bond is in it or holds it, any token it holds ---------- */
export function AddCollateral({ pos, st, onClose }) {
  const b = pos.bond, m = b.market;
  const held = b.collateral.tokens || [];
  const assets = [
    ['ERG', 'ERG'],
    ...(m === 'SigUSD' || b.collateral.usd > 0 ? [['SigUSD', 'SigUSD']] : []),
    ...held.map(t => [t.id, t.ticker]),
  ];
  const [asset, setAsset] = useState('ERG');
  const token = held.find(t => t.id === asset) || null;
  const label = token ? token.ticker : asset;
  const [amount, setAmount] = useState(null);
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);
  const pick = v => { setAsset(v); setAmount(null); };

  const waitFrom = b.recollateralizeFrom ?? ((b.created ?? b.start) + 60);
  const wait = waitFrom - st.height;
  const nextColl = asset === 'ERG' ? { ...b.collateral, erg: (b.collateral.erg || 0) + (amount || 0) }
    : asset === 'SigUSD' ? { ...b.collateral, usd: (b.collateral.usd || 0) + (amount || 0) }
    : b.collateral;
  const after = st.oracle.price > 0 ? coverage(nextColl, b.repayment, m, st.oracle.price) : null;
  const inWallet = asset === 'ERG' || asset === 'SigUSD' ? st.wallet[asset] || 0
    : (st.wallet.tokens || []).find(t => t.id === asset)?.amount || 0;

  const body = useMemo(() => {
    if (!amount || amount <= 0) return null;
    if (asset === 'ERG') return { nanoErg: toErg(amount, 'floor') };
    if (asset === 'SigUSD') return { tokens: [{ tokenId: SIGUSD_ID, amount: toRaw(amount, 2, 'floor') }] };
    return { tokens: [{ tokenId: asset, amount: toRaw(amount, token?.decimals ?? 0, 'floor') }] };
  }, [amount, asset, token?.decimals]);

  const oracleRefreshing = useOracleRefreshing();
  const { quote, checking, error: checkErr, requote } = useCheck(
    () => api.checkRecollateralize(b.id, body),
    [b.id, JSON.stringify(body), oracleRefreshing],
    { enabled: !!body && wait <= 0 },
  );
  const refused = (quote?.refusals?.length || 0) > 0;
  const short_ = st.portfolioLoaded && amount > inWallet;

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, m);
      const res = await api.recollateralize(b.id, { ...body, ...(limits ? { limits } : {}) });
      notifyResult(res, `Added ${token ? `${num(amount, token.decimals, 0)} ${label}` : amtU(amount, asset)} of collateral`);
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Recollateralize failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  return <Modal title="Add collateral" eyebrow="Recollateralize" onClose={onClose}
    footer={<Button variant="primary" disabled={!body || wait > 0 || short_ || sending || checking || !quote || refused || !api.hasApiKey() || oracleRefreshing} onClick={submit}>{sending ? 'Signing…' : wait > 0 ? `Opens in ${wait} blocks` : oracleRefreshing ? 'Waiting for oracle…' : 'Add collateral'}</Button>}>
    {assets.length > 1 && <Seg options={assets} value={asset} onChange={pick} label="Collateral asset" />}
    <NumIn size="lg" value={amount} onChange={setAmount} suffix={label} placeholder="0" />
    <KV rows={[
      ['Cover now', <Cover value={b.cov ?? coverage(b.collateral, b.repayment, m, st.oracle.price)} ratio={b.ratio} />],
      ['Cover after', <Cover value={quote?.terms?.coverBpsAfter != null ? quote.terms.coverBpsAfter / 100 : after} ratio={b.ratio} />],
      ['Liquidates', liqText({ ...b, collateral: nextColl }, m)],
      ...feeRows(quote),
    ]} />
    {wait > 0 && <Callout tone="warn" icon="clock">A bond moves at most once per 60 blocks. Opens at #{num(waitFrom, 0, 0)}.</Callout>}
    {short_ && <Callout tone="bad" icon="alert">Your wallet holds {token ? `${num(inWallet, token.decimals, 0)} ${label}` : amtU(inWallet, asset)}.</Callout>}
    {body && wait <= 0 && <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />}
  </Modal>;
}

/* ---------- Claim ---------- */
export function Claim({ pos, st, onClose }) {
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);
  const tokenId = pos.tokenId || pos.bond?.id;
  const isUnfrac = pos.kind === 'shares' && (pos.status === 'live' || pos.status === 'maturedUnpaid');
  const body = useMemo(() => (pos.kind === 'shares' && pos.unitsRaw ? { units: pos.unitsRaw } : {}), [pos.kind, pos.unitsRaw]);

  const oracleRefreshing = useOracleRefreshing();
  const { quote, checking, error: checkErr, requote } = useCheck(
    () => api.checkClaim(tokenId, body),
    [tokenId, JSON.stringify(body), oracleRefreshing],
  );
  const refused = (quote?.refusals?.length || 0) > 0;
  const needsPull = (quote?.requires || []).includes('pull') && pos.vaultId;

  const payoutEntries = useMemo(() => {
    const p = quote?.terms?.payout;
    const bondIdLower = pos.bond?.id?.toLowerCase();
    if (p) {
      const out = [];
      const ergVal = fromErg(p.nanoErg);
      if (ergVal > 0) out.push({ label: 'ERG', val: ergVal, dec: 3, min: 0 });
      for (const t of p.tokens || []) {
        const id = String(t.tokenId).toLowerCase();
        if (id === SIGUSD_ID) out.push({ label: 'SigUSD', val: fromRaw(t.amount, 2), dec: 2, min: 2 });
        else if (bondIdLower && id === bondIdLower) out.push({ label: 'bond unit', val: Number(t.amount), dec: 0, min: 0 });
        else {
          const meta = st?.tokens?.[id];
          const d = meta?.decimals ?? 0;
          out.push({ label: meta?.ticker || short(id), val: fromRaw(t.amount, d), dec: Math.min(d, 4), min: 0 });
        }
      }
      return out;
    }
    if (isUnfrac) return [{ label: 'bond unit', val: 1, dec: 0, min: 0 }];
    return Object.entries(pos.settlement || {}).map(([k, v]) => ({ label: k, val: v, dec: k === 'ERG' ? 3 : 2, min: k === 'ERG' ? 0 : 2 }));
  }, [quote, pos.settlement, pos.bond?.id, isUnfrac, st?.tokens]);

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, null);
      const res = await api.claim(tokenId, { ...body, ...(limits ? { limits } : {}) });
      notifyResult(res, isUnfrac ? 'Recovered bond unit from share vault' : 'Claimed settlement');
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || (isUnfrac ? 'Un-fractionalize failed.' : 'Claim failed.'));
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  const runPull = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const res = await api.pullVault(pos.vaultId, {});
      notifyResult(res, 'Pulled settlement into share vault');
      await zc.refresh();
      requote();
    } catch (e) {
      setSendErr(e?.message || 'Pull failed.');
    } finally {
      setSending(false);
    }
  };

  return <Modal title={isUnfrac ? 'Un-fractionalize shares' : 'Claim settlement'} onClose={onClose}
    footer={<>
      {needsPull && <Button variant="ghost" disabled={sending || !api.hasApiKey() || oracleRefreshing} onClick={runPull}>Pull vault first</Button>}
      <Button variant="bid" disabled={sending || checking || !quote || refused || !api.hasApiKey() || oracleRefreshing} onClick={submit}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : isUnfrac ? 'Un-fractionalize' : 'Claim'}</Button>
    </>}>
    <Hero label="You receive" value={payoutEntries.map(e => `${num(e.val, e.dec, e.min)} ${e.label}`).join(' + ') || '—'} tone="bid" sub={isUnfrac ? 'Burns all remaining shares to recover the underlying bond unit' : pos.kind === 'shares' ? 'Pro rata for your shares' : 'Burns the bond unit'} />
    {quote?.fees?.length > 0 && <KV rows={feeRows(quote)} />}
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- Cancel ---------- */
export function Cancel({ title, what, id, onClose }) {
  const oracleRefreshing = useOracleRefreshing();
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);
  const { quote, checking, error: checkErr, requote } = useCheck(() => api.checkCancel(id), [id, oracleRefreshing], { delay: 40 });
  const refused = (quote?.refusals?.length || 0) > 0;

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const res = await api.cancel(id);
      notifyResult(res, 'Cancelled and refunded');
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Cancel failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  return <Modal title={title || 'Cancel'} onClose={onClose}
    footer={<><Button variant="quiet" onClick={onClose} disabled={sending}>Keep it</Button><Button variant="danger" disabled={sending || checking || !quote || refused || !api.hasApiKey() || oracleRefreshing} onClick={submit}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : 'Cancel and refund'}</Button></>}>
    <p className={s.muted}>{what || 'Everything locked in this box returns to your wallet.'}</p>
    {quote?.fees?.length > 0 && <KV rows={feeRows(quote)} />}
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- BuyLot ---------- */
export function BuyLot({ lot, st, onClose }) {
  const oracleRefreshing = useOracleRefreshing();
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);
  const { quote, checking, error: checkErr, requote } = useCheck(() => api.checkBuyLot(lot.id, {}), [lot.id, oracleRefreshing], { delay: 40 });
  const price = quote?.terms?.price != null ? fromMarket(quote.terms.price, lot.market) : (lot.priceNow ?? lotPrice(lot, st.height));
  const refused = (quote?.refusals?.length || 0) > 0;
  const short_ = st.portfolioLoaded && price != null && price > (st.wallet[lot.market] || 0);

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, lot.market);
      const res = await api.buyLot(lot.id, limits ? { limits } : {});
      notifyResult(res, `Lot bought for ${amtU(price, lot.market)}`);
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Purchase failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  return <Modal title="Buy this lot" eyebrow={`Sale auction · ${short(lot.id)}`} onClose={onClose}
    footer={<Button variant="primary" disabled={price == null || short_ || sending || checking || !quote || refused || !api.hasApiKey() || oracleRefreshing} onClick={submit}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : `Buy for ${amtU(price, lot.market)}`}</Button>}>
    <Hero label="Price now" value={amt(price, lot.market)} unit={lot.market} sub={st.height < lot.end ? `Falls to ${amtU(lot.floor, lot.market)} by ${dateAt(lot.end)}` : `Held at the floor until ${dateAt(lot.expiry)}`} />
    {lot.borrowedByMe && <Callout tone="bid" icon="bolt">This lot includes a bond unit or shares from a loan you borrowed for. Buying it lets you extinguish that bond to unlock your collateral.</Callout>}
    <LotItems items={lot.items} erg={lot.erg} />
    {quote?.fees?.length > 0 && <KV rows={feeRows(quote)} />}
    {short_ && <Callout tone="bad" icon="alert">Your wallet holds {amtU(st.wallet[lot.market], lot.market)}.</Callout>}
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- BuyVault ---------- */
export function BuyVault({ v, st, onClose }) {
  const oracleRefreshing = useOracleRefreshing();
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);
  const { quote, checking, error: checkErr, requote } = useCheck(() => api.checkBuyVault(v.id, {}), [v.id, oracleRefreshing], { delay: 40 });
  const fallback = vaultAuction(v, st.height);
  const pay = quote?.terms?.pays != null ? fromMarket(quote.terms.pays, v.market) : (v.quote?.pay ?? fallback.pay);
  const bps = v.quote?.bps ?? fallback.bps;
  const done = v.quote?.done ?? fallback.done;
  const refused = (quote?.refusals?.length || 0) > 0;
  const short_ = st.portfolioLoaded && pay != null && pay > (st.wallet[v.market] || 0);

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, v.market);
      const res = await api.buyVault(v.id, limits ? { limits } : {});
      notifyResult(res, `Collateral bought for ${amtU(pay, v.market)}`);
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Vault purchase failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  return <Modal title={v.state === 4 ? 'Buy surplus collateral' : 'Buy liquidated collateral'} eyebrow={`Vault · ${short(v.id)}`} onClose={onClose}
    footer={<Button variant="primary" disabled={done || short_ || sending || checking || !quote || refused || !api.hasApiKey() || oracleRefreshing} onClick={submit}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : `Pay ${amtU(pay, v.market)}`}</Button>}>
    <Hero label={v.state === 4 ? 'Price now' : 'Top-up now'} value={amt(pay, v.market)} unit={v.market} sub={v.state === 4 ? 'Falls to zero, then pays out in kind' : `Brings the vault to ${num((bps || 0) / 100, 2)}% of the repayment`} />
    <LotItems items={v.items} />
    {quote?.fees?.length > 0 && <KV rows={feeRows(quote)} />}
    {short_ && <Callout tone="bad" icon="alert">Your wallet holds {amtU(st.wallet[v.market], v.market)}.</Callout>}
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- LotItems & TokenDot ---------- */
export function LotItems({ items, erg }) {
  return <div className={s.lotItems}>{erg ? <span><TokenDot t={{ ticker: 'ERG' }} />ERG <b>{num(erg, 3, 0)}</b></span> : null}{(items || []).map((t, i) => {
    const nft = t.kind === 'provision' || t.kind === 'receipt';
    return <span key={i}><TokenDot t={t} />{nft ? <span className={s.lotTitle}>{tokenTitle(t)}<small>{tokenPool(t)}</small></span> : t.ticker}{(!nft || t.amount !== 1) && <b>{num(t.amount, t.decimals === 0 ? 0 : 2, 0)}</b>}</span>;
  })}</div>;
}
export const TokenDot = ({ t, size = 22, plain, state }) => <Token t={t} size={size} plain={plain} state={state} />;

/* ---------- Wrap ---------- */
export function Wrap({ token, st, onClose }) {
  const oracleRefreshing = useOracleRefreshing();
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState(null);
  const body = useMemo(() => ({ tokenId: token.id }), [token.id]);
  const { quote, checking, error: checkErr, requote } = useCheck(() => api.checkCreateWrap(body), [token.id, oracleRefreshing], { delay: 40 });
  const refused = (quote?.refusals?.length || 0) > 0;
  // Two minimum boxes, the 0.03 refresh reserve and the 0.005 mint fee, plus the miner fee
  const totalErg = quote?.paysNanoErgs ? fromErg(quote.paysNanoErgs) : 0.038;
  const short_ = st.portfolioLoaded && st.wallet.ERG < totalErg;

  const submit = async () => {
    setSending(true);
    setSendErr(null);
    try {
      const limits = limitsFromQuote(quote, 'ERG', { isPost: true });
      const res = await api.createWrap({ ...body, ...(limits ? { limits } : {}) });
      notifyResult(res, 'Wrap requested. A batcher mints the receipt next block');
      await zc.refresh();
      onClose();
    } catch (e) {
      setSendErr(e?.message || 'Wrap failed.');
      if (e instanceof api.StateChangedError) requote();
    } finally {
      setSending(false);
    }
  };

  return <Modal title="Wrap NFT" eyebrow="Custody wrap" onClose={onClose}
    footer={<Button variant="primary" disabled={short_ || sending || checking || !quote || refused || !api.hasApiKey() || oracleRefreshing} onClick={submit}>{sending ? 'Signing…' : oracleRefreshing ? 'Waiting for oracle…' : `Wrap for ${num(totalErg, 3, 0)} ERG`}</Button>}>
    <div className={s.pickRow} style={{ cursor: 'default' }}><TokenDot t={token} size={30} /><span><strong>{tokenTitle(token)}</strong><small>{[tokenPool(token), short(token.id)].filter(Boolean).join(' · ')}</small></span><Tag tone="warn">Raw</Tag></div>
    <Callout icon="shield">Whoever spends a box holding this NFT can drain the LithosDex position. Pledge or sell the receipt instead. The NFT stays in a vault until you burn it.</Callout>
    <KV rows={[
      ['Receipt', `${tokenTitle({ kind: 'receipt', wraps: token })} · ZCS-Wrap-${token.id.slice(0, 6)}`],
      ['Mint fee', `${num(fromErg(st.defaults?.wrapMintFeeNanoErg ?? '5000000'), 3, 0)} ERG`],
      ['Refresh reserve', `${num(fromErg(st.defaults?.wrapRefreshReserveNanoErg ?? '30000000'), 3, 0)} ERG · about six years`],
      ['Fees while wrapped', 'Keep accruing; claim after unwrapping'],
      ...feeRows(quote),
    ]} />
    {short_ && <Callout tone="bad" icon="alert">Your wallet holds {amtU(st.wallet.ERG, 'ERG')}.</Callout>}
    <QuoteFeedback quote={quote} checking={checking} checkErr={checkErr} sendErr={sendErr} oracleRefreshing={oracleRefreshing} />
  </Modal>;
}

/* ---------- SettingsModal (Lithos Client URL, API key, auto-refresh) ---------- */
export function SettingsModal({ st, onClose }) {
  const [base, setBase] = useState(() => api.getBaseUrl());
  const [key, setKey] = useState(() => api.getApiKey());
  const [remember, setRemember] = useState(() => api.getRememberApiKey());
  const [reveal, setReveal] = useState(false);
  const [refreshSecs, setRefreshSecs] = useState(() => api.getAutoRefresh());
  const [probe, setProbe] = useState(null);

  const save = async () => {
    api.setBaseUrl(base);
    api.setApiKey(key);
    api.setRememberApiKey(remember);
    api.setAutoRefresh(refreshSecs || 0);
    await zc.refresh();
    zc.notify('Client settings saved.');
    onClose();
  };

  const test = async () => {
    api.setBaseUrl(base);
    setProbe({ state: 'running', msg: 'Checking connection…' });
    try {
      const info = await api.getInfo();
      const h = info?.at?.height;
      const px = info?.oracle?.usdPerErg;
      setProbe({
        state: 'ok',
        msg: `Connected at block #${num(h, 0, 0)}${px ? ` · ERG $${num(Number(px), 2)}` : ''}${info?.deployed ? '' : ' · not yet deployed on-chain'}.`,
      });
    } catch (e) {
      setProbe({ state: 'fail', msg: e?.message || 'Connection failed.' });
    }
  };

  return <Modal title="Lithos Client settings" eyebrow="Connection & signing" onClose={onClose}
    footer={<><Button variant="ghost" onClick={test} disabled={probe?.state === 'running'}>Test connection</Button><Button variant="primary" onClick={save}>Save</Button></>}>
    <Field label="Client API base URL" aside={<button type="button" className={s.dim} style={{ fontSize: 12, textDecoration: 'underline dotted' }} onClick={() => { api.resetBaseUrl(); setBase(api.getBaseUrl()); }}>reset</button>}
      hint="Shared with Wallet, DEX and Extensions. Leave blank for the same origin.">
      <input className={s.numIn} style={{ padding: '0 10px', width: '100%' }} value={base} onChange={e => setBase(e.target.value)} placeholder={api.getDefaultBaseUrl() || '(same origin)'} spellCheck={false} />
    </Field>
    <Field label="API key" aside={<button type="button" className={s.dim} style={{ fontSize: 12 }} onClick={() => setReveal(v => !v)}>{reveal ? 'Hide' : 'Show'}</button>}
      hint="Required for Portfolio, Activity and signing transactions. Public market reads work without it.">
      <input className={s.numIn} style={{ padding: '0 10px', width: '100%' }} type={reveal ? 'text' : 'password'} value={key} onChange={e => setKey(e.target.value)} placeholder="api_key header" autoComplete="off" spellCheck={false} />
    </Field>
    <Check checked={remember} onChange={setRemember}>Remember API key in this browser</Check>
    <Field label="Poll interval" hint="How often /sigmafi/zc/info checks for a new revision (0 turns polling off).">
      <NumIn value={refreshSecs} onChange={v => setRefreshSecs(v == null ? 0 : Math.max(0, Math.round(v)))} suffix="seconds" min={0} max={3600} />
    </Field>
    {probe?.state === 'ok' && <Callout tone="bid" icon="check">{probe.msg}</Callout>}
    {probe?.state === 'fail' && <Callout tone="bad" icon="alert">{probe.msg}</Callout>}
    {probe?.state === 'running' && <Callout icon="clock">{probe.msg}</Callout>}
  </Modal>;
}
