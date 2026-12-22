/**
 * The quote each order was placed at, kept in this browser so a fill can be compared with it. Keyed by
 * root order ID; the newest 200 are kept. An order placed elsewhere has none.
 */
import { big, streamOut } from './math';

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
  const quote = { id, in: String(order.amountIn), out: String(order.expectedOut), at: Date.now() };
  // A stream's first chunk, to tell what its own price impact leaves the later ones
  if (order.quotedChunkOut != null) quote.chunk = String(order.quotedChunkOut);
  quotes.set(id, quote);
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
 * fraction (0.01 = 1% more). Null while nothing has filled, or without a saved quote. A stream is held
 * to what its own price impact left it, so only other trades move it off `same`.
 */
export function againstQuote(o, quote) {
  const received = big(o.filledAmountOut);
  const [done, of] = filledPart(o);
  if (!quote || received <= 0n || done <= 0n || of <= 0n) return null;
  const stream = o.orderKind === 'stream';
  if (stream && quote.chunk == null) return null;
  const quotedRaw = stream
    ? streamOut(quote.chunk, quote.out, Number(of), Number(done))
    : (big(quote.out) * done) / of;
  if (quotedRaw <= 0n) return null;
  const change = Number(received - quotedRaw) / Number(quotedRaw);
  // Each chunk rounds down by up to a raw unit, and the fees it leaves in the pool shift the next one a little
  const slack = stream ? 0.002 + Number(done) / Number(quotedRaw) : 0.00005;
  return { quotedRaw, change, same: Math.abs(change) < slack, whole: done === of };
}
