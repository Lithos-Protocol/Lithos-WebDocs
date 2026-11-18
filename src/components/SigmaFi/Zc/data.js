/* Fictional, deterministic fixtures for the ZC Standard mock. Nothing here reads a chain. */
import { DAY, GRID, SHARES, repaymentFor, roundUp, coverage } from './math';

export const HEIGHT = 1712000;
export const AS_OF = Date.parse('2026-11-16T12:00:00Z');

// Deterministic 64-hex ids.
export function hexId(n) {
  let x = BigInt(n) * 0x9E3779B97F4A7C15n + 0x632BE59BD9B4E019n, out = '';
  for (let i = 0; i < 4; i++) {
    x ^= x >> 31n; x = (x * 0xBF58476D1CE4E5B9n) & 0xFFFFFFFFFFFFFFFFn; x ^= x >> 27n;
    out += x.toString(16).padStart(16, '0');
  }
  return out.slice(0, 64);
}
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const TOKENS = {
  SigUSD: { id: '03faf2cb329f2e90d6d23b58d91bbb6c046aa143261cc21f52fbe2824bfcbf04', ticker: 'SigUSD', name: 'SigmaUSD', decimals: 2, kind: 'token', usd: 1 },
  LIT: { id: 'c1980d829988229516430a47a5eca376060b6ce859616db0936e78ab25cb6de7', ticker: 'LIT', name: 'Lithos', decimals: 9, kind: 'token', usd: 0.015 },
  COMM: { id: hexId(9002), ticker: 'COMM', name: 'Community token', decimals: 0, kind: 'token', usd: null, unverified: true },
};
export const provision = (n, pool = 'ERG / LIT') => ({ id: hexId(8000 + n), ticker: 'LD-NFT', name: 'LithosDex Provision', decimals: 0, kind: 'provision', pool, liquidity: pool === 'ERG / LIT' ? '48.2 ERG + 6,400 LIT' : '120 ERG + 258 SigUSD', fees: '0.12 ERG + 18 LIT' });
export const receipt = (p, n) => ({ id: hexId(8500 + n), ticker: `ZCS-Wrap-${p.id.slice(0, 6)}`, name: `Wrapped ${p.name}`, decimals: 0, kind: 'receipt', wraps: p });

const mid = { SigUSD: d => 620 + 430 * Math.sqrt(d / (365 * DAY)), ERG: d => 310 + 330 * Math.sqrt(d / (365 * DAY)) };
export const midYield = (market, d) => mid[market](d);
const ok = { origin: true, expression: true, disclosed: true };

function makeBond(n, market, r, h, opts = {}) {
  const days = opts.days ?? [14, 30, 45, 60, 90, 120, 180, 270, 365][Math.floor(r() * 9)];
  const target = h + days * DAY;
  const maturity = opts.offGrid ? target : Math.round(target / GRID) * GRID || target;
  const principal = opts.principal ?? (market === 'ERG' ? Math.round(20 + r() * 380) : Math.round(150 + r() * 4600));
  const start = h - Math.round(r() * 20000) - 400;
  const y = Math.round(mid[market](maturity - start) - 40 + r() * 80);
  const repayment = repaymentFor(principal, y, maturity - start, market);
  const ratio = opts.ratio ?? [150, 150, 150, 160, 175, 200, 125][Math.floor(r() * 7)];
  const cover = (opts.cover ?? ratio + 15 + r() * 90) / 100;
  const collateral = market === 'ERG'
    ? { erg: 0.001, usd: roundUp(repayment * 2.15 * cover, 'SigUSD'), tokens: [] }
    : { erg: roundUp(repayment * cover / 2.15, 'ERG'), usd: 0, tokens: [] };
  return { id: hexId(n), market, principal, repayment, start, maturity, collateral, rule: opts.rule || 'oracle', ratio, oracleAge: 60, reserve: 0.05, vault: opts.vault || null, ...opts.extra };
}

function genOffers(market, r, h, base) {
  const out = [];
  for (let i = 0; i < 26; i++) {
    const minDays = [1, 1, 7, 14, 30, 30, 60][Math.floor(r() * 7)];
    const maxDays = Math.min(730, minDays + [45, 90, 180, 365, 365, 540][Math.floor(r() * 6)]);
    const premium = 18 + r() * 70 + i * 3;
    const n = 2 + Math.floor(r() * 6);
    const points = Array.from({ length: n }, (_, k) => {
      const d = Math.round((minDays + (maxDays - minDays) * k / (n - 1)) * DAY);
      return { d, y: Math.round(mid[market](d) + premium + (r() - 0.5) * 50) };
    });
    const minYield = Math.round(points[0].y - 60 - r() * 120);
    const floor = [125, 150, 150, 150, 175, 200][Math.floor(r() * 6)];
    out.push({ id: hexId(base + i), market, capital: market === 'ERG' ? Math.round(40 + r() * 900) : Math.round(800 + r() * 18000), minYield, points,
      minBlocks: minDays * DAY, maxBlocks: maxDays * DAY, floor, oracleAge: 30, fee: 0.005, expiry: h + 1200 + Math.round(r() * 8000),
      delivery: r() < 0.25 ? 'selective' : 'unit', shares: r() < 0.4 ? { floor: 9000, expiry: 2160 } : null, owner: false, created: h - Math.round(r() * 3000) });
  }
  return out;
}

function genAsks(market, r, h, base) {
  const out = [];
  for (let i = 0; i < 34; i++) {
    const roll = r();
    const discount = 12 + r() * 75;
    if (roll < 0.42) {
      // New loan: fixed, moving-yield or term-from-fill.
      const days = [7, 14, 30, 30, 45, 60, 90, 120, 180, 270, 365][Math.floor(r() * 11)];
      const term = r() < 0.25;
      const maturity = term ? null : Math.round((h + days * DAY) / GRID) * GRID;
      const d = term ? days * DAY : maturity - h;
      const principal = market === 'ERG' ? Math.round(15 + r() * 320) : Math.round(120 + r() * 5200);
      const y = Math.round(mid[market](d) - discount);
      const moving = r() < 0.5;
      const repayment = repaymentFor(principal, y, d, market);
      const ratio = [125, 150, 150, 150, 160, 175, 200][Math.floor(r() * 7)];
      const cover = (ratio + 10 + r() * 120) / 100;
      const collateral = market === 'ERG' ? { erg: 0.001, usd: roundUp(repayment * 2.15 * cover, 'SigUSD'), tokens: [] } : { erg: roundUp(repayment * cover / 2.15, 'ERG'), usd: 0, tokens: [] };
      const expiry = h + 400 + Math.round(r() * 4600);
      const tp = moving ? { h0: h - 300, y0: y - 60, h1: expiry, y1: y + Math.round(40 + r() * 120) } : null;
      out.push({ id: hexId(base + i), market, kind: 'order', pricing: moving ? 'yield' : 'fixed', mode: term ? 'term' : 'fixed', duration: term ? d : null, maturity,
        principal: moving ? roundUp(principal * 0.97, market) : principal, repayment, tp, collateral, rule: 'oracle', ratio, oracleAge: 60,
        guard: r() < 0.8 ? ratio + (r() < 0.2 ? 25 : 0) : null, expiry, expiryFee: 0.005, owner: false, flags: ok, created: h - Math.round(r() * 2000) });
    } else if (roll < 0.52) {
      // Window order: the lender picks the maturity, priced from the borrower's curve.
      const minD = [7, 14, 30][Math.floor(r() * 3)] * DAY, maxD = minD + [60, 120, 240][Math.floor(r() * 3)] * DAY;
      const k = 3 + Math.floor(r() * 4);
      const points = Array.from({ length: k }, (_, j) => { const d = Math.round(minD + (maxD - minD) * j / (k - 1)); return { d, y: Math.round(mid[market](d) - discount) }; });
      const principal = market === 'ERG' ? Math.round(30 + r() * 300) : Math.round(400 + r() * 4000);
      const repayment = repaymentFor(principal, points[points.length - 1].y + 40, maxD, market);
      const ratio = [150, 150, 175][Math.floor(r() * 3)], cover = (ratio + 30 + r() * 80) / 100;
      const collateral = market === 'ERG' ? { erg: 0.001, usd: roundUp(repayment * 2.15 * cover, 'SigUSD'), tokens: [] } : { erg: roundUp(repayment * cover / 2.15, 'ERG'), usd: 0, tokens: [] };
      out.push({ id: hexId(base + i), market, kind: 'order', pricing: 'window', mode: 'window', window: { min: minD, max: maxD }, cap: points[points.length - 1].y + 60, points,
        principal: roundUp(repayment / (1 + (points[points.length - 1].y + 200) / 10000 * maxD / 262800), market), repayment, collateral, rule: 'oracle', ratio, oracleAge: 60, guard: ratio,
        expiry: h + 1500 + Math.round(r() * 3500), expiryFee: 0.005, owner: false, flags: ok, created: h - Math.round(r() * 2000) });
    } else {
      const bond = makeBond(base + 4000 + i, market, r, h, { vault: r() < 0.4 ? 'selective' : null });
      const shares = !!bond.vault;
      const units = shares ? [10, 20, 25, 40, 50][Math.floor(r() * 5)] * SHARES / 100 : 1;
      const frac = shares ? units / SHARES : 1;
      const d = bond.maturity - h;
      const y = Math.round(mid[market](d) - discount);
      const face = bond.repayment * frac;
      const yieldPriced = r() < 0.55;
      out.push({ id: hexId(base + i), market, kind: shares ? 'shares' : 'unit', pricing: yieldPriced ? 'yield' : 'fixed', units, minFill: shares ? Math.ceil(SHARES / (bond.repayment * 100)) : 1,
        price: yieldPriced ? null : roundUp(face / (1 + y / 10000 * d / 262800), market), floor: yieldPriced ? roundUp(face * 0.5, market) : null,
        tp: yieldPriced ? { h0: h - 200, y0: y + Math.round(r() * 60), h1: h + 3000, y1: y - Math.round(r() * 50) } : null,
        guard: r() < 0.3 ? { ratio: bond.ratio + 20, age: 30 } : null, expiry: h + 800 + Math.round(r() * 4200), owner: false, bond, flags: ok, created: h - Math.round(r() * 1500) });
    }
  }
  return out;
}

function genFills(market, r, h, base) {
  return Array.from({ length: 90 }, (_, i) => {
    const at = h - 6 - Math.round(i * 75 + r() * 60);
    const d = [7, 14, 30, 30, 45, 60, 90, 90, 120, 180, 270, 365][Math.floor(r() * 12)] * DAY + Math.round((r() - 0.5) * 6000);
    const y = Math.round(mid[market](d) + (r() - 0.45) * 90 + Math.sin(i / 9) * 25);
    const cost = market === 'ERG' ? Math.round((5 + r() * 220) * 100) / 100 : Math.round((80 + r() * 4200) * 100) / 100;
    const kind = r() < 0.5 ? 'new' : r() < 0.6 ? 'resale' : 'shares';
    return { id: `fill-${market}-${i}`, market, h: at, d, yield: y, cost, face: cost * (1 + y / 10000 * d / 262800), kind, via: r() < 0.7 ? 'offer' : 'wallet' };
  });
}

export function fixtures() {
  const h = HEIGHT, r = rng(20261116);
  const nftA = provision(1), nftB = provision(2, 'ERG / SigUSD'), nftC = provision(3), nftD = provision(4, 'ERG / SigUSD');
  const wrappedC = receipt(nftC, 3);
  const asks = [...genAsks('SigUSD', r, h, 100), ...genAsks('ERG', r, h, 200)];
  // A few deliberately paused or unverified rows, so "Matchable only" has something to hide.
  const paused = asks.filter(a => a.market === 'SigUSD' && a.kind === 'order' && a.mode !== 'window').slice(0, 3);
  paused.forEach((a, i) => { a.guard = Math.ceil((coverage(a.collateral, a.repayment, a.market, 2.15) + 12) / 5) * 5; if (a.tp) { a.tp.y0 += 260; a.tp.y1 += 260; } else a.repayment = repaymentFor(a.principal, Math.round(mid.SigUSD(a.mode === 'term' ? a.duration : a.maturity - h) + 140 + i * 30), a.mode === 'term' ? a.duration : a.maturity - h, 'SigUSD'); });
  asks.filter(a => a.market === 'ERG' && a.kind !== 'order').slice(0, 1).forEach(a => { a.flags = { origin: false, expression: true, disclosed: true }; });

  const offers = [...genOffers('SigUSD', r, h, 300), ...genOffers('ERG', r, h, 330)];
  offers[3].owner = true; offers[3].capital = 2400;
  offers[29].owner = true;

  // An NFT-collateralised order through its wrap receipt, and one maturity-rule order.
  asks.push({ id: hexId(190), market: 'SigUSD', kind: 'order', pricing: 'fixed', mode: 'fixed', maturity: Math.round((h + 60 * DAY) / GRID) * GRID, principal: 180, repayment: 186.4,
    collateral: { erg: 0.001, usd: 0, tokens: [{ ...receipt(provision(9), 9), amount: 1 }] }, rule: 'maturity', ratio: null, oracleAge: 60, guard: null, expiry: h + 4000, expiryFee: 0.005, owner: false, flags: ok, created: h - 300 });

  const myBond = (n, patch) => ({ ...makeBond(n, patch.market || 'SigUSD', r, h, patch), ...patch.over });
  const positions = [
    { id: hexId(601), side: 'lend', kind: 'unit', units: 1, status: 'live', bond: myBond(601, { days: 45, over: {} }) },
    { id: hexId(602), side: 'lend', kind: 'shares', units: 40 * SHARES / 100, status: 'live', bond: myBond(602, { days: 120, vault: 'selective', over: {} }) },
    { id: hexId(603), side: 'lend', kind: 'unit', units: 1, status: 'repaid', bond: myBond(603, { days: 0, over: { start: h - 30000, maturity: h - 900 } }), settlement: null },
    { id: hexId(604), side: 'lend', kind: 'unit', units: 1, status: 'live', bond: myBond(604, { market: 'ERG', days: 90, over: {} }) },
    { id: hexId(605), side: 'lend', kind: 'shares', units: 25 * SHARES / 100, status: 'auction', bond: myBond(605, { days: 0, vault: 'dutch', over: { start: h - 40000, maturity: h - 400 } }), vaultId: hexId(701) },
    { id: hexId(611), side: 'borrow', kind: 'unit', status: 'live', bond: myBond(611, { days: 60, ratio: 150, cover: 168, over: { created: h - 300 } }) },
    { id: hexId(612), side: 'borrow', kind: 'unit', status: 'live', bond: myBond(612, { market: 'ERG', days: 20, ratio: 150, cover: 230, over: { created: h - 30 } }) },
    { id: hexId(613), side: 'borrow', kind: 'unit', status: 'live', bond: { ...myBond(613, { days: 90, rule: 'maturity', over: {} }), rule: 'maturity', ratio: null, collateral: { erg: 0.001, usd: 0, tokens: [{ ...wrappedC, amount: 1 }] } } },
  ];
  positions[2].settlement = { [positions[2].bond.market]: positions[2].bond.repayment };
  // Cost basis: each lend position was bought when its bond started, at the bond's principal.
  // The two oldest SigUSD and ERG holdings came through your own lend offers.
  // Bonds whose dates were moved after they were made are priced at the mid curve over their real term.
  positions.forEach(p => { if (p.side !== 'lend') return; const b = p.bond, frac = p.kind === 'shares' ? p.units / SHARES : 1, term = b.maturity - b.start; p.paid = (b.maturity <= h ? b.repayment / (1 + (midYield(b.market, term) - 30) / 10000 * term / 262800) : b.principal) * frac; p.at = b.start; });
  positions[0].via = positions[1].via = offers[3].id;
  positions[3].via = offers[29].id;
  offers[3].funded = offers[3].capital + positions[0].paid + positions[1].paid;
  offers[29].funded = offers[29].capital + positions[3].paid;

  const lots = [
    { id: hexId(801), market: 'SigUSD', items: [{ ...TOKENS.LIT, amount: 42000 }], erg: 0, opening: 900, floor: 520, start: h - 300, end: h + 420, expiry: h + 2580, refundFee: 0.002, owner: false, note: 'Collateral paid in kind' },
    { id: hexId(802), market: 'ERG', items: [{ ...receipt(provision(11), 11), amount: 1 }], erg: 0, opening: 240, floor: 140, start: h - 900, end: h - 180, expiry: h + 1980, refundFee: 0.002, owner: false },
    { id: hexId(803), market: 'SigUSD', items: [{ ...TOKENS.LIT, amount: 8000 }, { ...TOKENS.COMM, amount: 150 }], erg: 3.5, opening: 260, floor: 95, start: h + 200, end: h + 920, expiry: h + 3080, refundFee: 0.002, owner: false },
    { id: hexId(804), market: 'SigUSD', items: [{ ...TOKENS.LIT, amount: 15000 }], erg: 0, opening: 400, floor: 190, start: h - 100, end: h + 620, expiry: h + 2780, refundFee: 0.002, owner: true },
  ];
  const vaults = [
    { id: hexId(701), market: 'SigUSD', bondId: positions[4].bond.id, state: 1, vaultType: 'dutch', repayment: positions[4].bond.repayment, openBps: 10000, floorBps: 9000, length: 720, expiry: 2160, start: h - 280, currency: 0, items: [{ ticker: 'ERG', amount: roundUp(positions[4].bond.repayment * 1.32 / 2.15, 'ERG') }] },
    { id: hexId(702), market: 'SigUSD', bondId: hexId(4702), state: 4, vaultType: 'selective', repayment: 1250, openBps: 2000, floorBps: 9000, length: 720, expiry: 2160, start: h - 150, currency: 1180, items: [{ ...receipt(provision(12), 12), amount: 1 }] },
    { id: hexId(703), market: 'ERG', bondId: hexId(4703), state: 1, vaultType: 'selective', repayment: 140, openBps: 10500, floorBps: 9200, length: 720, expiry: 2160, start: h - 700, currency: 12, items: [{ ticker: 'SigUSD', amount: 341.5 }, { ...TOKENS.LIT, amount: 5000 }] },
  ];

  return {
    height: h, oracle: { price: 2.15, age: 2 },
    asks, offers, lots, vaults, positions,
    fills: [...genFills('SigUSD', r, h, 0), ...genFills('ERG', r, h, 0)].sort((a, b) => b.h - a.h),
    wallet: { ERG: 850, SigUSD: 12500, tokens: [
      { ...TOKENS.LIT, amount: 10000 }, { ...TOKENS.COMM, amount: 500 },
      { ...nftA, amount: 1 }, { ...nftB, amount: 1 },
    ] },
    wraps: [
      { id: wrappedC.id, receipt: wrappedC, token: nftC, state: 'wrapped', reserve: 0.03, created: h - 22000 },
      { id: hexId(8600), receipt: receipt(nftD, 20), token: nftD, state: 'requested', reserve: 0.03, mintFee: 0.005, created: h - 2 },
    ],
    activity: [],
    realized: { SigUSD: 0, ERG: 0 },
    revision: 1,
  };
}
