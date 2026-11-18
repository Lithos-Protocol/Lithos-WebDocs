/* In-memory demo store. Every action is simulated; nothing is signed or broadcast. */
import { useEffect, useState } from 'react';
import { fixtures, hexId } from './data';
import { runBatcher, fmtAmt, askInfo, setRealize } from './market';
import { SHARES, lotPrice, vaultAuction, roundDown } from './math';
import { setUnit as setFmtUnit } from './format';
import { paidOf, settlementValue } from './pnl';

let state = null;
let market = 'SigUSD';
let unit = 'days';
const listeners = new Set();
const current = () => state || (state = (() => { const s = fixtures(); runBatcher(s, []); return s; })());
const clone = v => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
const snapshot = () => ({ ...current(), market, unit });
const emit = () => listeners.forEach(fn => fn(snapshot()));
const UNIT_KEY = 'sigmafi-zc-units';

export function useZc() {
  const [snap, setSnap] = useState(snapshot);
  useEffect(() => {
    listeners.add(setSnap);
    try { const u = localStorage.getItem(UNIT_KEY); if ((u === 'blocks' || u === 'days') && u !== unit) { unit = u; setFmtUnit(u); } } catch { /* storage is optional */ }
    setSnap(snapshot());
    return () => listeners.delete(setSnap);
  }, []);
  return snap;
}

let seq = 1000;
const nextId = () => hexId(50000 + seq++);
const round = (v, m) => roundDown(v, m === 'ERG' ? 'ERG' : 'SigUSD');

function update(fn, message) {
  const s = clone(current());
  s.revision += 1;
  const notes = [];
  const result = fn(s, notes);
  runBatcher(s, notes);
  s.wallet.ERG = round(s.wallet.ERG, 'ERG'); s.wallet.SigUSD = round(s.wallet.SigUSD, 'SigUSD');
  const text = [typeof result === 'string' ? result : message, ...notes].filter(Boolean);
  if (text.length) s.notice = { id: s.revision, text: text.join(' ') };
  text.forEach(t => s.activity.unshift({ id: `${s.revision}-${t.length}-${s.activity.length}`, h: s.height, text: t }));
  state = s; emit();
  return result;
}

const takeToken = (s, id, amount) => { const t = s.wallet.tokens.find(x => x.id === id); if (t) t.amount -= amount; s.wallet.tokens = s.wallet.tokens.filter(x => x.amount > 0); };
/* Realized P&L: proceeds against what the holding cost, kept per market and on the lend offer that bought it. */
export function realize(s, market, viaId, proceeds, paid) {
  const gain = proceeds - paid;
  s.realized = s.realized || { SigUSD: 0, ERG: 0 };
  s.realized[market] = (s.realized[market] || 0) + gain;
  const o = viaId && s.offers.find(x => x.id === viaId);
  if (o) o.realized = (o.realized || 0) + gain;
  return gain;
}
setRealize(realize);
const giveToken = (s, token, amount) => { const t = s.wallet.tokens.find(x => x.id === token.id); if (t) t.amount += amount; else s.wallet.tokens.push({ ...token, amount }); };

export const zc = {
  setMarket(m) { market = m; emit(); },
  setUnit(u) { unit = u === 'blocks' ? 'blocks' : 'days'; setFmtUnit(unit); try { localStorage.setItem(UNIT_KEY, unit); } catch { /* storage is optional */ } emit(); },
  reset() { state = null; current(); state.notice = { id: 0, text: 'Demo reset.' }; emit(); },
  advance(blocks = 720) {
    update(s => {
      s.height += blocks; s.oracle.age = s.oracle.age > 60 ? s.oracle.age : 2;
      s.wraps.forEach(w => { if (w.state === 'requested') { w.state = 'wrapped'; giveToken(s, w.receipt, 1); } });
      s.positions.forEach(p => { if (p.status === 'live' && p.bond.maturity <= s.height) p.status = p.side === 'borrow' ? 'overdue' : 'matured'; });
      return `Advanced ${blocks} blocks.`;
    });
  },
  setStale(stale) { update(s => { s.oracle.age = stale ? 80 : 2; return stale ? 'Oracle is now 80 blocks old.' : 'Oracle refreshed.'; }); },

  postOrder(order) {
    return update(s => {
      const id = nextId();
      s.wallet.ERG -= order.collateral.erg + order.expiryFee + 0.001;
      if (order.collateral.usd) s.wallet.SigUSD -= order.collateral.usd;
      order.collateral.tokens.forEach(t => takeToken(s, t.id, t.amount));
      s.asks.unshift({ ...order, id, kind: 'order', owner: true, flags: { origin: true, expression: true, disclosed: true }, created: s.height });
      return `Order posted: ${fmtAmt(order.principal, order.market)}${order.pricing === 'fixed' ? '' : ' minimum'}.`;
    });
  },
  postOffer(offer) {
    return update(s => {
      s.wallet[offer.market] -= offer.capital; s.wallet.ERG -= 0.001 + (offer.market === 'SigUSD' ? 0.5 : 0);
      s.offers.unshift({ ...offer, id: nextId(), owner: true, funded: offer.capital, realized: 0, created: s.height });
      return `Lend offer posted: ${fmtAmt(offer.capital, offer.market)}.`;
    });
  },
  postAsk(ask, positionId) {
    return update(s => {
      const p = s.positions.find(x => x.id === positionId);
      // The ask carries the cost basis of what it sells, so a sale or a cancel can account for it.
      let held = null;
      if (p) {
        const part = p.kind === 'shares' ? Math.min(1, ask.units / p.units) : 1, paid = paidOf(p) * part;
        held = { paid, at: p.at ?? p.bond.start, via: p.via || null };
        if (part < 1) { p.units -= ask.units; p.paid = paidOf(p) - paid; } else s.positions = s.positions.filter(x => x !== p);
      }
      s.asks.unshift({ ...ask, held, id: nextId(), owner: true, flags: { origin: true, expression: true, disclosed: true }, created: s.height });
      return `Listed for sale.`;
    });
  },
  postLot(lot) {
    return update(s => {
      lot.items.forEach(t => takeToken(s, t.id, t.amount));
      if (lot.erg) s.wallet.ERG -= lot.erg;
      s.wallet.ERG -= 0.001 + lot.refundFee;
      s.lots.unshift({ ...lot, id: nextId(), owner: true });
      return 'Sale auction posted.';
    });
  },
  split(positionId, vault) {
    return update(s => {
      const p = s.positions.find(x => x.id === positionId);
      if (!p) return null;
      p.kind = 'shares'; p.units = SHARES; p.bond = { ...p.bond, vault: vault.type, auction: vault };
      s.wallet.ERG -= 0.011;
      return `Split into 100 ${vault.type} shares.`;
    });
  },
  fundAsk(id, units, pick) {
    return update(s => {
      const a = s.asks.find(x => x.id === id);
      if (!a) return 'That listing is gone.';
      const info = askInfo(a, s, a.pricing === 'window' ? pick : undefined);
      const share = a.kind === 'shares' ? units / a.units : 1;
      const cost = info.q.cost * share, face = info.q.face * share;
      s.wallet[a.market] -= cost;
      if (a.kind === 'order') s.wallet.ERG -= 0.05; // liquidation fee reserve
      const bond = a.kind === 'order' ? { id: a.id, market: a.market, principal: cost, repayment: a.repayment, start: s.height, maturity: a.mode === 'fixed' ? a.maturity : s.height + (a.mode === 'term' ? a.duration : info.q.d), collateral: a.collateral, rule: a.rule, ratio: a.ratio, oracleAge: a.oracleAge, reserve: 0.05, vault: null } : a.bond;
      s.positions.unshift({ id: `${bond.id}-w${s.revision}`, side: 'lend', kind: a.kind === 'shares' ? 'shares' : 'unit', units: a.kind === 'shares' ? units : 1, status: 'live', bond, paid: cost, at: s.height });
      if (a.kind === 'shares' && units < a.units) a.units -= units; else s.asks = s.asks.filter(x => x !== a);
      s.fills.unshift({ id: `fill-${s.revision}`, market: a.market, h: s.height, d: info.q.d, yield: info.q.yield, cost, face, kind: a.kind === 'order' ? 'new' : a.kind === 'shares' ? 'shares' : 'resale', via: 'wallet' });
      return `Bought for ${fmtAmt(cost, a.market)}.`;
    });
  },
  buyLot(id) {
    return update(s => {
      const lot = s.lots.find(x => x.id === id), price = lotPrice(lot, s.height);
      s.wallet[lot.market] -= price; lot.items.forEach(t => giveToken(s, t, t.amount)); if (lot.erg) s.wallet.ERG += lot.erg;
      s.lots = s.lots.filter(x => x !== lot);
      return `Lot bought for ${fmtAmt(price, lot.market)}.`;
    });
  },
  buyVault(id) {
    return update(s => {
      const v = s.vaults.find(x => x.id === id), a = vaultAuction(v, s.height);
      s.wallet[v.market] -= a.pay; v.items.forEach(t => (t.ticker === 'ERG' ? (s.wallet.ERG += t.amount) : t.ticker === 'SigUSD' ? (s.wallet.SigUSD += t.amount) : giveToken(s, t, t.amount)));
      s.vaults = s.vaults.filter(x => x !== v);
      s.positions.forEach(p => { if (p.vaultId === id) { p.status = 'claimable'; p.settlement = { [v.market]: (a.target ?? (v.currency + a.pay)) * p.units / SHARES }; } });
      return `Collateral bought for ${fmtAmt(a.pay, v.market)}.`;
    });
  },
  cancel(id) {
    return update(s => {
      const a = s.asks.find(x => x.id === id), o = s.offers.find(x => x.id === id), l = s.lots.find(x => x.id === id);
      if (a) { s.asks = s.asks.filter(x => x !== a); if (a.kind === 'order') { s.wallet.ERG += a.collateral.erg + a.expiryFee; s.wallet.SigUSD += a.collateral.usd || 0; a.collateral.tokens.forEach(t => giveToken(s, t, t.amount)); } else s.positions.unshift({ id: `${a.bond.id}-c${s.revision}`, side: 'lend', kind: a.kind, units: a.units, status: 'live', bond: a.bond, paid: a.held?.paid, at: a.held?.at, via: a.held?.via || undefined }); }
      if (o) { s.offers = s.offers.filter(x => x !== o); s.wallet[o.market] += o.capital; }
      if (l) { s.lots = s.lots.filter(x => x !== l); l.items.forEach(t => giveToken(s, t, t.amount)); s.wallet.ERG += l.erg || 0; }
      return 'Cancelled. Funds returned.';
    });
  },
  repay(id, fromCollateral) {
    return update(s => {
      const p = s.positions.find(x => x.id === id), b = p.bond;
      const own = b.market === 'ERG' ? b.collateral.erg - 0.001 : b.collateral.usd || 0;
      const used = fromCollateral ? Math.min(own, b.repayment) : 0;
      s.wallet[b.market] -= b.repayment - used;
      s.wallet.ERG += b.collateral.erg - (b.market === 'ERG' ? used : 0); s.wallet.SigUSD += (b.collateral.usd || 0) - (b.market === 'SigUSD' ? used : 0);
      b.collateral.tokens.forEach(t => giveToken(s, t, t.amount));
      s.positions = s.positions.filter(x => x !== p);
      return `Repaid ${fmtAmt(b.repayment, b.market)}. Collateral returned.`;
    });
  },
  addCollateral(id, erg) {
    return update(s => {
      const p = s.positions.find(x => x.id === id);
      p.bond.collateral = { ...p.bond.collateral, erg: p.bond.collateral.erg + erg }; p.bond.created = s.height; s.wallet.ERG -= erg;
      return `Added ${fmtAmt(erg, 'ERG')} of collateral.`;
    });
  },
  liquidate(id) {
    return update(s => {
      const p = s.positions.find(x => x.id === id), c = p.bond.collateral;
      p.status = 'claimable'; p.settlement = { ERG: c.erg, ...(c.usd ? { SigUSD: c.usd } : {}) };
      s.wallet.ERG += 0.05;
      return 'Liquidated. The collateral is in the vault for you to claim.';
    });
  },
  claim(id) {
    return update(s => {
      const p = s.positions.find(x => x.id === id);
      Object.entries(p.settlement || {}).forEach(([m, v]) => { s.wallet[m] += v; });
      s.positions = s.positions.filter(x => x !== p);
      const gain = realize(s, p.bond.market, p.via, settlementValue(p.settlement, p.bond.market, s.oracle.price), paidOf(p));
      return `Claimed. ${gain >= 0 ? 'Gain' : 'Loss'} of ${fmtAmt(Math.abs(gain), p.bond.market)} against what it cost.`;
    });
  },
  wrap(tokenId) {
    return update(s => {
      const t = s.wallet.tokens.find(x => x.id === tokenId);
      takeToken(s, tokenId, 1); s.wallet.ERG -= 0.005 + 0.03 + 0.001;
      const rid = nextId();
      s.wraps.unshift({ id: rid, receipt: { id: rid, ticker: `ZCS-Wrap-${t.id.slice(0, 6)}`, name: `Wrapped ${t.name}`, decimals: 0, kind: 'receipt', wraps: { ...t, amount: undefined } }, token: t, state: 'requested', reserve: 0.03, mintFee: 0.005, created: s.height });
      return 'Wrap requested. A batcher mints the receipt next block.';
    });
  },
  mintWraps() {
    return update(s => { s.wraps.forEach(w => { if (w.state === 'requested') { w.state = 'wrapped'; giveToken(s, w.receipt, 1); } }); return 'Receipts minted.'; });
  },
  unwrap(id) {
    return update(s => {
      const w = s.wraps.find(x => x.id === id);
      if (w.state === 'requested') { giveToken(s, w.token, 1); s.wallet.ERG += w.reserve + w.mintFee; s.wraps = s.wraps.filter(x => x !== w); return 'Wrap request cancelled.'; }
      takeToken(s, w.receipt.id, 1); giveToken(s, w.token, 1); s.wallet.ERG += w.reserve;
      s.wraps = s.wraps.filter(x => x !== w);
      return 'Unwrapped. The NFT is back in your wallet.';
    });
  },
};
