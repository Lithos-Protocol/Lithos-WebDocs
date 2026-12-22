/**
 * The quote each order was placed at, kept in this browser so a fill can be compared with it. Keyed by
 * root order ID; the newest 200 are kept. An order placed elsewhere has none.
 */
import { big } from './math';

const KEY = 'lithos.dexv2.quotes';
const KEEP = 200;

export function readQuotes() {
  try {
    const list = JSON.parse(window.localStorage.getItem(KEY) || '[]');
    return new Map((Array.isArray(list) ? list : []).map((q) => [q.id, q]));
  } catch {
    return new Map();
  }
}

/** Saves what `order` was quoted. Reads the list again first, so a second tab's quotes are kept. */
export function saveQuote(order) {
  const id = order.rootOrderId || order.orderId;
  if (!id || big(order.expectedOut) <= 0n || big(order.amountIn) <= 0n) return;
  const quotes = readQuotes();
  quotes.delete(id);
  quotes.set(id, { id, in: String(order.amountIn), out: String(order.expectedOut), at: Date.now() });
  try {
    window.localStorage.setItem(KEY, JSON.stringify([...quotes.values()].slice(-KEEP)));
  } catch {
    /* no storage: the order still places, without a quote to compare */
  }
}

/** The part of an order that has filled, as `[done, of]`. */
function filledPart(o) {
  if (o.orderKind === 'stream') {
    const total = big(o.chunksTotal);
    return [total - big(o.chunksLeft), total];
  }
  if (o.status === 'filled') return [1n, 1n];
  if (o.orderKind === 'limit' && o.amountLeft != null) return [big(o.amountIn) - big(o.amountLeft), big(o.amountIn)];
  return [0n, 1n];
}

/**
 * What `quote` promised for the part of `o` that has filled, and how the output received compares as a
 * fraction (0.01 = 1% more). Null while nothing has filled, or without a saved quote.
 */
export function againstQuote(o, quote) {
  const received = big(o.filledAmountOut);
  const [done, of] = filledPart(o);
  if (!quote || received <= 0n || done <= 0n || of <= 0n) return null;
  const quotedRaw = (big(quote.out) * done) / of;
  if (quotedRaw <= 0n) return null;
  return { quotedRaw, change: Number(received - quotedRaw) / Number(quotedRaw), whole: done === of };
}
