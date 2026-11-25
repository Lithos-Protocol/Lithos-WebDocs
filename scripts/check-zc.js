/* Checks the ZC Standard mock's pricing math against the formulas in ZC_STANDARD_PRICING.md. */
const assert = require('assert');
const m = require('../src/components/SigmaFi/Zc/math.js');

const near = (a, b, eps = 1e-6) => assert(Math.abs(a - b) <= eps, `${a} != ${b}`);
const offer = { minYield: 500, minBlocks: 720, maxBlocks: 262800, points: [{ d: 21600, y: 600 }, { d: 131400, y: 800 }, { d: 262800, y: 1000 }] };

// Lend offer curve: flat beyond the ends, linear between, never under R5(0), null outside the window.
near(m.offerYieldAt(offer, 720), 600);
near(m.offerYieldAt(offer, 76500), 700);
near(m.offerYieldAt(offer, 262800), 1000);
assert.strictEqual(m.offerYieldAt(offer, 300000), null);
near(m.offerYieldAt({ ...offer, minYield: 650 }, 21600), 650);
near(m.offerYieldAt({ ...offer, points: [] }, 50000), 500);

// Window order: the borrower's curve read as a ceiling.
const win = { window: { min: 21600, max: 131400 }, cap: 1200, points: [{ d: 21600, y: 800 }, { d: 131400, y: 1300 }], principal: 4, repayment: 6, market: 'ERG', kind: 'order', pricing: 'window', mode: 'window' };
near(m.windowYieldAt(win, 21600), 800);
near(m.windowYieldAt(win, 131400), 1200);
assert.strictEqual(m.windowYieldAt(win, 300), null);

// Two-point yield, clamped at both ends.
const tp = { h0: 100, y0: 800, h1: 300, y1: 1200 };
near(m.twoPointAt(tp, 0), 800); near(m.twoPointAt(tp, 200), 1000); near(m.twoPointAt(tp, 900), 1200);

// The pricing guide's example: 110 halfway through a year at 10% prices at 104.7619...
near(m.priceForYield(110, 1000, 131400), 110 / 1.05);
near(m.yieldForPrice(110, 100, 262800), 1000);

// Quotes: a fixed order gives its implied yield; a priced order never pays under its floor.
const fixed = { kind: 'order', market: 'SigUSD', pricing: 'fixed', mode: 'fixed', maturity: 262800 + 1000, principal: 100, repayment: 110 };
near(m.askQuote(fixed, 1000).yield, 1000);
const priced = { ...fixed, pricing: 'yield', principal: 105, tp: { h0: 0, y0: 1000, h1: 10, y1: 1000 } };
near(m.askQuote(priced, 1000).cost, 105);

// Window maturity pick: candidates include grid heights; prefer grid, then gap, then shorter.
const h = 21600 * 80 + 500;
const pick = m.pickWindowMaturity({ ...win, principal: 0.0001 }, { ...offer, points: [{ d: 1, y: 100 }] , minYield: 100 }, h);
assert(pick && (h + pick.d) % m.GRID === 0, 'window pick should land on the grid');

// Cover and liquidation price.
near(m.coverage({ erg: 100, usd: 0 }, 150, 'SigUSD', 2.25), 150);
near(m.liquidationPrice({ erg: 100, usd: 0 }, 150, 'SigUSD', 150).price, 2.25);
near(m.liquidationPrice({ erg: 0, usd: 450 }, 100, 'ERG', 150).price, 3);

// Lot auction: opening, linear fall, held, gone at expiry.
const lot = { opening: 100, floor: 40, start: 10, end: 70, expiry: 100 };
near(m.lotPrice(lot, 0), 100); near(m.lotPrice(lot, 40), 70); near(m.lotPrice(lot, 80), 40); assert.strictEqual(m.lotPrice(lot, 100), null);

// Dutch vault: floor auction target and the excess auction's fall to zero.
const v1 = m.vaultAuction({ state: 1, repayment: 1000, openBps: 10000, floorBps: 9000, length: 720, expiry: 2160, start: 0, currency: 100 }, 360);
near(v1.target, 950); near(v1.pay, 850);
near(m.vaultAuction({ state: 4, repayment: 1000, openBps: 2000, length: 720, start: 0 }, 360).price, 100);
// An excess auction is done once a buy, landing at h + 1, would be past its length.
assert.strictEqual(m.vaultAuction({ state: 4, repayment: 1000, openBps: 2000, length: 720, start: 0 }, 718).done, false);
assert.strictEqual(m.vaultAuction({ state: 4, repayment: 1000, openBps: 2000, length: 720, start: 0 }, 719).done, true);

// Shares: the vault's own count, the zcs1 default only when the record has none.
near(m.shareFrac({ kind: 'shares', units: 125000000, shares: { shareCount: '250000000' } }), 0.5);
near(m.shareFrac({ kind: 'shares', units: 25000000 }), 0.25);
near(m.shareFrac({ kind: 'unit', units: 1 }), 1);

// Grid snapping: ties go later, nearer than one step keeps its height.
assert.strictEqual(m.snapMaturity(1743200, 1700000), 1749600);
assert.strictEqual(m.snapMaturity(1700000 + 7200, 1700000), 1707200);

// Presets keep point count and order; movements bend the right end.
const base = m.shapeCurve('normal', 800, 8, 720, 262800);
assert.strictEqual(base.length, 8); assert(m.validCurve(base));
const steep = m.moveCurve(base, 'bearSteep', 25);
near(steep[0].y, base[0].y); near(steep[7].y, base[7].y + 25);
const fly = m.moveCurve(base, 'flyUp', 25);
assert(fly[3].y - base[3].y > 20 && fly[0].y === base[0].y);

// Bid envelope is the lowest required yield among offers.
const env = m.bidEnvelope([offer, { ...offer, minYield: 0, points: [{ d: 720, y: 300 }] }], [720, 262800], 10);
assert(env.every(p => p.y === 300));

// Ask curves: a fixed price to a fixed date pays more the later it fills; a term order stays flat;
// a window order is read along its window.
const fixedPath = m.askPath({ ...fixed, expiry: 1000 + 5000 }, 1000, 10);
assert.strictEqual(fixedPath.length, 11);
near(fixedPath[0].y, 1000);
assert(fixedPath.every((p, i) => !i || p.y > fixedPath[i - 1].y), 'fixed-date yields should rise over time');
const termPath = m.askPath({ ...fixed, mode: 'term', duration: 262800, maturity: null, expiry: 6000 }, 1000, 10);
assert(termPath.every(p => Math.abs(p.y - 1000) < 1e-6), 'a term order keeps its yield');
const winPath = m.askPath({ ...win, expiry: 9e9 }, 1000, 8);
assert.strictEqual(winPath[0].d, 21600); assert.strictEqual(winPath[winPath.length - 1].d, 131400);

console.log('ZC math checks passed.');
