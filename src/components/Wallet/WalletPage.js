import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Layout from '@theme/Layout';
import d from '../DexV2/dexv2.module.css';
import { Callout, Icon, Pager, Seg, Tag } from '../DexV2/ui';
import w from './wallet.module.css';
import * as api from './api';
import useAutoRefresh from '../Dex/useAutoRefresh';
import { fmtErg, fmtErgAmount, fmtToken, fmtTokenAmount, fmtInt, shortId, big } from '../Dex/format';
import WalletSettingsModal from './SettingsModal';
import TokenIcon, { TRUST, tokenLabel } from './TokenIcon';
import TokenHover from './AssetDetails';
import AssetHover, { Hint } from './AssetHover';
import { AssetCard, AssetMark, assetHref, clPosition, v1Provision, v2Provision, wrapReceipt, zcBond } from './AssetCards';
import * as v2api from '../DexV2/api';
import AssetLink from './AssetLink';
import BondIcon from './BondIcon';
import { bondState } from '../SigmaFi/bond';

/** Above this many distinct tokens, provision NFTs are checked only when asked. */
const AUTO_CHECK_MAX_TOKENS = 100;

/** How old a provision NFT's stats get before the next balance read checks it again. */
const RECHECK_MS = 5 * 60 * 1000;

const PAGE_SIZES = [10, 25, 50, 100, 200, 300];

/** A single, indivisible token off the verified list: the only kind that can be a provision NFT. */
const isNftCandidate = (t) => !t.verified && big(t.amount) === 1n && (t.decimals == null || t.decimals === 0);

/** Named the way LithosDex names a provision NFT. Anyone can mint a token with that name. */
const ldNamed = (t) => typeof t.name === 'string' && t.name.startsWith('LD-NFT');

/**
 * Provision NFT checks, cached by token id while the page is open. With `auto`, every candidate is checked once
 * and one that owns a provision is checked again at the first balance read after five minutes. Without it, only
 * what `check` is handed. A request carries at most 100 ids.
 */
function useNftChecks(candidates, auto) {
  const [checks, setChecks] = useState({});
  const [pending, setPending] = useState(() => new Set());
  const [error, setError] = useState(null);
  const [failed, setFailed] = useState([]);
  const checksRef = useRef(checks);
  checksRef.current = checks;
  const inFlight = useRef(new Set());

  const check = useCallback(async (ids, depth = 0) => {
    const todo = ids.filter((id) => !inFlight.current.has(id));
    if (!todo.length) return;
    todo.forEach((id) => inFlight.current.add(id));
    setPending(new Set(inFlight.current));
    setError(null);
    setFailed([]);
    let i = 0;
    try {
      for (; i < todo.length; i += api.NFT_LOOKUP_MAX) {
        const chunk = todo.slice(i, i + api.NFT_LOOKUP_MAX);
        const { nfts } = await api.lookupNfts(chunk);
        // The same single-unit tokens, asked as SigmaFi bond assets. A client that cannot answer leaves them unmarked.
        const bonds = {};
        for (let j = 0; j < chunk.length; j += api.BOND_LOOKUP_MAX) {
          try {
            for (const b of await api.lookupBonds(chunk.slice(j, j + api.BOND_LOOKUP_MAX))) bonds[b.tokenId] = b;
          } catch {
            break;
          }
        }
        const at = Date.now();
        setChecks((prev) => {
          const next = { ...prev };
          for (const n of nfts) next[n.tokenId] = { ...n, bond: bonds[n.tokenId], at };
          return next;
        });
        if (depth < 2) {
          const nested = Object.values(bonds).flatMap(b => [
            ...(b.bond?.terms?.collateralTokens ?? []),
            ...(b.settlement?.returnedCollateral?.tokens ?? []),
            ...(b.settlement?.vault?.tokens ?? []),
            ...(b.vault ?? []).flatMap(v => v.tokens ?? []),
          ]).filter(a => big(a.amount) === 1n && !checksRef.current[a.tokenId]).map(a => a.tokenId);
          if (nested.length) check(nested, depth + 1);
        }
      }
    } catch (e) {
      setError(e.message);
      setFailed(todo.slice(i));
    } finally {
      todo.forEach((id) => inFlight.current.delete(id));
      setPending(new Set(inFlight.current));
    }
  }, []);

  useEffect(() => {
    if (!auto) return;
    const now = Date.now();
    const due = candidates
      .filter((t) => {
        const c = checksRef.current[t.tokenId];
        return !c || ((c.provisionNft || c.bond?.bondAsset) && now - c.at > RECHECK_MS);
      })
      .map((t) => t.tokenId);
    if (due.length) check(due);
  }, [auto, candidates, check]);

  return { checks, pending, error, retry: () => check(failed), check };
}

/** Named the way ZC names the tokens it mints. Anyone can mint a token with that name. */
const zcNamed = (t) => typeof t.name === 'string' && t.name.startsWith('ZCS-');

/**
 * SigmaFi ZC checks, once per token id per API key while the page is open: every token off the verified list with
 * `auto`, only those named like ZC tokens without it. A share token's bond is asked for too, so its card can show
 * the bond's terms. `height` is the chain height of the latest answer. A client that cannot answer leaves them
 * unmarked.
 */
function useZcChecks(tokens, auto, apiKey) {
  const [zc, setZc] = useState({ tokens: {}, height: 0 });
  const asked = useRef(new Set());
  const lastKey = useRef(apiKey ?? '');
  useEffect(() => {
    let active = true;
    const key = apiKey ?? (api.getApiKey() || '');
    if (lastKey.current !== key) {
      lastKey.current = key;
      asked.current.clear();
      setZc({ tokens: {}, height: 0 });
    }
    const due = tokens
      .filter((t) => !t.verified && (auto || zcNamed(t)) && !asked.current.has(t.tokenId))
      .map((t) => t.tokenId);
    if (!due.length) return () => { active = false; };
    due.forEach((id) => asked.current.add(id));
    (async () => {
      while (due.length) {
        let answer;
        try {
          answer = await api.lookupZcAssets(due.splice(0, api.ZC_LOOKUP_MAX));
        } catch {
          return;
        }
        if (!active) return;
        const found = answer?.tokens ?? {};
        for (const info of Object.values(found)) {
          const bondId = info?.kind === 'shares' && info.verified ? info.shares?.bondId : null;
          if (bondId && !asked.current.has(bondId)) {
            asked.current.add(bondId);
            due.push(bondId);
          }
        }
        setZc((prev) => ({ tokens: { ...prev.tokens, ...found }, height: answer?.at?.height ?? prev.height }));
      }
    })();
    return () => { active = false; };
  }, [tokens, auto, apiKey]);
  return zc;
}

/**
 * This wallet's LithosDex V2 full-range provisions and CL positions, keyed by the token id of the NFT that owns
 * each: a provision's `ownerId`, a CL position's id (its owner unit). Read again with each balance read. A list
 * the client cannot give keeps what it gave last.
 */
function useV2Holdings(tokens, apiKey) {
  const [held, setHeld] = useState({ provisions: {}, positions: {} });
  useEffect(() => {
    if (!tokens.length) return undefined;
    let active = true;
    Promise.allSettled([v2api.listHubProvisions(), v2api.listPositions()]).then(([p, c]) => {
      if (!active) return;
      setHeld((prev) => ({
        provisions: p.status === 'fulfilled' ? Object.fromEntries((p.value?.provisions ?? []).map((pr) => [pr.ownerId, pr])) : prev.provisions,
        positions: c.status === 'fulfilled' ? Object.fromEntries((c.value?.positions ?? []).map((pos) => [pos.positionId, pos])) : prev.positions,
      }));
    });
    return () => { active = false; };
  }, [tokens, apiKey]);
  return held;
}

/**
 * What the NFT inside each ZC wrap receipt is. A first-generation provision NFT goes through `checkNft`; anything
 * else is asked of `GET /dex/v2/positions/lookup/{id}`, which knows V2 owner NFTs and CL positions. Once per id.
 */
function useWrappedLookups(ids, checkNft) {
  const [found, setFound] = useState({});
  const asked = useRef(new Set());
  useEffect(() => {
    const due = ids.filter((id) => !asked.current.has(id));
    if (!due.length) return;
    due.forEach((id) => asked.current.add(id));
    checkNft(due);
    due.forEach((id) => {
      v2api.lookupPosition(id).then((answer) => setFound((prev) => ({ ...prev, [id]: answer })), () => {});
    });
  }, [ids, checkNft]);
  return found;
}

/** Tickers and decimals for pool tokens: the client's verified list, then what this wallet holds. */
function useTokenMeta(tokens) {
  const [verified, setVerified] = useState({});
  useEffect(() => {
    let active = true;
    api.getVerifiedTokens().then(
      (r) => active && setVerified(Object.fromEntries((r?.tokens ?? []).map((t) => [t.tokenId, t]))),
      () => {},
    );
    return () => { active = false; };
  }, []);
  return useMemo(() => ({ ...verified, ...Object.fromEntries(tokens.map((t) => [t.tokenId, t])) }), [verified, tokens]);
}

const ZC_STATUS = { bondUnit: 'zcBondUnit', shares: 'zcShares', wrapReceipt: 'zcWrap' };
const V2_STATUS = { v2provision: 'v2provision', clPosition: 'clPosition' };

/** A token's standing: the verified list first, then what the provision, V2, ZC and bond checks found. */
function statusOf(t, check, pending, zc, asset) {
  if (t.verified) return 'verified';
  if (check?.provisionNft) return 'provision';
  if (V2_STATUS[asset?.kind]) return V2_STATUS[asset.kind];
  if (zc?.verified && ZC_STATUS[zc.kind]) return ZC_STATUS[zc.kind];
  if (check?.bond?.bondAsset && check.bond.verified) return 'bond';
  if (check?.bond && (check.bond.bondAsset || t.name === 'SigmaFi ZC-Bond')) return 'fakeBond';
  if (zc && zcNamed(t)) return 'fakeZc';
  if (pending) return 'checking';
  if (check?.redeemed) return 'redeemed';
  if (check && ldNamed(t)) return 'fakeNft';
  return 'unverified';
}

const TRUST_TONE = { trustVerified: 'good', trustUnverified: 'plain', trustUnsafe: 'bad', trustProvision: 'prot', trustBond: 'ask' };

/** The token's standing as a tag in the app's palette: mint verified, sky LithosDex, lavender SigmaFi, rose fake.
 * Hovering it explains the standing, unless `hint` is off (the token's own card already says it). */
function TrustTag({ status, hint = true }) {
  const meta = TRUST[status] ?? TRUST.unverified;
  const tag = (
    <Tag tone={TRUST_TONE[meta.cls] ?? 'plain'}>
      {meta.glyph === '✓' && <Icon name="check" size={11} stroke={2.6} />}
      {meta.glyph === '!' && <Icon name="alert" size={11} stroke={2.2} />}
      {meta.label}
    </Tag>
  );
  return hint ? <Hint text={meta.hint}>{tag}</Hint> : tag;
}

/** Copies `text`, then shows a tick for a moment. Does nothing visible where the clipboard is blocked. */
function CopyButton({ text, title }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: the text is still selectable */
    }
  };
  return (
    <button type="button" className={`${w.copy} ${copied ? w.copied : ''}`} onClick={copy} title={copied ? 'Copied' : title} aria-label={title}>
      <Icon name={copied ? 'check' : 'copy'} size={14} stroke={copied ? 2.4 : 1.8} />
    </button>
  );
}

const plural = (n, one, many = `${one}s`) => `${fmtInt(n)} ${n === 1 ? one : many}`;

/** A token's balance at its decimals, or in raw units when the node does not know them. */
function Balance({ t }) {
  if (t.decimals == null) {
    return (
      <Hint text="The node does not know this token's decimals, so this is its raw amount.">
        {fmtInt(t.amount)}&nbsp;<span className={w.unit}>units</span>
      </Hint>
    );
  }
  const shown = fmtTokenAmount(t.amount, t.decimals, 4);
  const exact = fmtToken(t.amount, t.decimals, t.decimals);
  return exact === shown ? <span>{shown}</span> : <Hint text={`Exactly ${exact}`}>{shown}</Hint>;
}

/** The spendable balance with what else the wallet holds, UTXO consolidation, and the primary address. */
function BalanceCard({ balances, arb, verifiedCount, onConsolidated }) {
  const tokens = balances.tokens ?? [];
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState(null); // null = client default (`wallet.seed.target-utxos`), or 1
  const [defaultTarget, setDefaultTarget] = useState(null);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const seqRef = useRef(0);

  const runCheck = useCallback(async (nextTarget) => {
    const seq = ++seqRef.current;
    setOpen(true);
    setTarget(nextTarget);
    setChecking(true);
    setFailure(null);
    setResult(null);
    try {
      const res = await api.checkConsolidation(nextTarget);
      if (seqRef.current !== seq) return;
      setCheck(res);
      if (nextTarget == null && res?.targetUtxos) setDefaultTarget(res.targetUtxos);
    } catch (e) {
      if (seqRef.current !== seq) return;
      setCheck(null);
      setFailure({ kind: 'check', msg: e.message });
    } finally {
      if (seqRef.current === seq) setChecking(false);
    }
  }, []);

  const runConsolidate = async () => {
    setSending(true);
    setFailure(null);
    setResult(null);
    try {
      const res = await api.consolidateWallet(target);
      setResult(res);
      setOpen(false);
      setCheck(null);
      onConsolidated();
    } catch (e) {
      setFailure({ kind: 'send', msg: e.message });
    } finally {
      setSending(false);
    }
  };

  const closeConsolidate = () => {
    seqRef.current += 1;
    setOpen(false);
    setChecking(false);
    setFailure(null);
  };

  const reemission = check ? big(check.reemissionNanoErgs) : 0n;
  const defaultLabel = defaultTarget ? `Default (${fmtInt(defaultTarget)})` : 'Default';

  return (
    <section className={`${d.card} ${w.balance}`} aria-label="Balance">
      <div className={w.balanceHead}>
        <span className={d.eyebrow}>Spendable</span>
        <button
          type="button"
          className={d.ghostSm}
          disabled={checking || sending}
          onClick={() => (open ? closeConsolidate() : runCheck(null))}
        >
          {checking ? 'Checking…' : open ? 'Close' : 'Consolidate'}
        </button>
      </div>
      <div className={w.bigNum}>
        <TokenIcon tokenId="ERG" size={30} />
        {fmtErgAmount(balances.nanoErgs, 4)} <small>ERG</small>
      </div>
      <div className={w.stats}>
        <div>
          <span className={w.statLabel}>Held for transactions</span>
          <span className={w.statValue}>
            {fmtErgAmount(balances.reservedNanoErgs, 4)} <small>ERG</small>
          </span>
          <span className={w.statSub}>{plural(balances.reservedBoxes ?? 0, 'box', 'boxes')} in flight or kept for your blocks</span>
        </div>
        <div>
          <span className={w.statLabel}>Tokens</span>
          <span className={w.statValue}>{fmtInt(tokens.length)}</span>
          <span className={w.statSub}>{fmtInt(verifiedCount)} verified</span>
        </div>
        <div>
          <span className={w.statLabel}>Arb stake</span>
          <span className={w.statValue}>
            {arb ? fmtErg(arb.nanoErgs) : '—'} <small>ERG</small>
          </span>
          <span className={w.statSub}>At the arb address, not in Spendable</span>
        </div>
      </div>

      {open && (
        <div className={w.confirm}>
          <div className={w.confirmHead}>
            <strong>Consolidate UTXOs</strong>
            <Seg
              label="Consolidation target"
              value={target}
              onChange={(v) => runCheck(v)}
              options={[
                [null, defaultLabel, 'Keep the client seed target for parallel transactions', sending],
                [1, 'Merge to 1', 'Merge as many boxes as one transaction allows', sending],
              ]}
            />
          </div>

          {checking ? (
            <span className={w.nftNote}>
              <i className={w.spin} /> Checking wallet boxes…
            </span>
          ) : check?.outcome === 'eligible' ? (
            <>
              <span>
                Merge <strong>{plural(check.boxesMerged, 'box', 'boxes')}</strong> of {fmtInt(check.boxesNow)} into{' '}
                {plural(check.boxesCreated, 'box', 'boxes')} (<strong>{plural(check.boxesAfter, 'box', 'boxes')}</strong>{' '}
                after).
              </span>
              <span className={w.consolidateMeta}>
                Moves {fmtErg(check.nanoErgs)} ERG
                {check.tokens?.length > 0 ? ` and ${plural(check.tokens.length, 'token')}` : ''} to your primary
                address · Fee {fmtErg(check.minerFeeNanoErgs)} ERG
                {reemission > 0n ? ` + ${fmtErg(reemission)} ERG re-emission` : ''}.
                {check.boxesAfter > check.targetUtxos
                  ? ' Another pass can merge the rest once this confirms.'
                  : ''}
                {check.blocksUntilRent != null && check.blocksUntilRent < 50000
                  ? ` Oldest eligible box owes rent in ${fmtInt(check.blocksUntilRent)} blocks.`
                  : ''}
              </span>
              <span className={w.confirmBtns}>
                <button type="button" className={d.ghostBtn} onClick={closeConsolidate} disabled={sending}>
                  Cancel
                </button>
                <button
                  type="button"
                  className={`${d.cta} ${d.ctaCompact}`}
                  onClick={runConsolidate}
                  disabled={sending}
                >
                  <span>{sending ? 'Consolidating…' : 'Consolidate'}</span>
                </button>
              </span>
            </>
          ) : check?.outcome === 'awaiting-reconciliation' ? (
            <>
              <span>An earlier consolidation has not confirmed yet. Wait for the next block, then check again.</span>
              <span className={w.confirmBtns}>
                <button type="button" className={d.ghostBtn} onClick={closeConsolidate}>
                  Close
                </button>
                <button type="button" className={d.ghostSm} onClick={() => runCheck(target)}>
                  Check again
                </button>
              </span>
            </>
          ) : check?.outcome === 'no-work' ? (
            <>
              <span>
                {check.eligibleBoxes < 2
                  ? `Nothing to merge: ${plural(check.boxesNow, 'box', 'boxes')} in the wallet, ${plural(check.eligibleBoxes, 'eligible box', 'eligible boxes')} available to spend now.`
                  : `Wallet holds ${plural(check.boxesNow, 'box', 'boxes')} (${fmtInt(check.eligibleBoxes)} eligible), already at or under the ${fmtInt(check.targetUtxos)}-box target kept for parallel transactions.`}
              </span>
              <span className={w.confirmBtns}>
                <button type="button" className={d.ghostBtn} onClick={closeConsolidate}>
                  Close
                </button>
                {target == null && check.eligibleBoxes >= 2 && (
                  <button type="button" className={d.ghostSm} onClick={() => runCheck(1)}>
                    Check merging to 1
                  </button>
                )}
              </span>
            </>
          ) : null}
        </div>
      )}

      {failure && (
        <Callout tone="bad" icon="alert">
          <strong>{failure.kind === 'check' ? 'Could not check consolidation.' : 'Consolidation failed.'}</strong>{' '}
          {failure.msg}
        </Callout>
      )}
      {result && (
        <Callout
          tone={result.outcome === 'accepted' ? 'good' : 'warn'}
          icon={result.outcome === 'accepted' ? 'check' : 'alert'}
        >
          <strong>
            {result.outcome === 'accepted' ? 'Wallet consolidated.' : 'Consolidation sent, not yet confirmed.'}
          </strong>{' '}
          Merged {plural(result.check?.boxesMerged ?? 0, 'box', 'boxes')} into{' '}
          {plural(result.check?.boxesCreated ?? 1, 'box', 'boxes')} ({plural(result.check?.boxesAfter ?? 0, 'box', 'boxes')}{' '}
          after), fee {fmtErg(result.check?.minerFeeNanoErgs ?? 1_000_000)} ERG.
          {result.txId && (
            <span className={w.txLine}>
              <code>{shortId(result.txId, 10, 8)}</code>
              <span>{result.outcome}</span>
            </span>
          )}
        </Callout>
      )}

      <div className={w.addr}>
        <div className={w.addrHead}>
          <span>Primary address</span>
          <CopyButton text={balances.primaryAddress} title="Copy address" />
        </div>
        <span className={w.addrText}>{balances.primaryAddress}</span>
        <span className={w.addrNote}>Change and swept rewards land here.</span>
      </div>
    </section>
  );
}

function RewardsPanel({ rewards, error, onClaimed }) {
  const [confirming, setConfirming] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [result, setResult] = useState(null);
  const [claimError, setClaimError] = useState(null);

  const claim = async () => {
    setClaiming(true);
    setClaimError(null);
    setResult(null);
    try {
      setResult(await api.claimRewards());
      onClaimed();
    } catch (e) {
      setClaimError(e.message);
    } finally {
      setClaiming(false);
      setConfirming(false);
    }
  };

  const unlocked = rewards ? big(rewards.unlockedNanoErgs) : 0n;
  const locked = rewards ? rewards.boxes - rewards.unlockedBoxes : 0;
  const uncertain = result?.claims?.some((c) => c.outcome === 'uncertain');

  return (
    <section className={w.panel} aria-label="Lending rewards">
      <div className={w.panelHead}>
        <h3>Lending rewards</h3>
        {rewards && rewards.boxes > 0 && (
          <Tag tone={unlocked > 0n ? 'good' : 'plain'}>
            {fmtInt(rewards.unlockedBoxes)} of {fmtInt(rewards.boxes)} unlocked
          </Tag>
        )}
      </div>
      <div className={w.panelBody}>
        {error ? (
          <Callout tone="bad" icon="alert">
            <strong>Could not read rewards.</strong> {error}
          </Callout>
        ) : !rewards ? (
          <span className={w.nftNote}>
            <i className={w.spin} /> Reading…
          </span>
        ) : rewards.boxes === 0 ? (
          <p className={w.arbNote}>No coinbase rewards held. Rewards from blocks your lent collateral finds land here.</p>
        ) : (
          <div className={w.pairs}>
            <div>
              <span className={w.statLabel}>Claimable now</span>
              <span className={`${w.pairValue} ${unlocked > 0n ? w.pairGood : ''}`}>
                {fmtErg(rewards.unlockedNanoErgs)} <small>ERG</small>
              </span>
              <span className={w.statSub}>{plural(rewards.unlockedBoxes, 'box', 'boxes')}</span>
            </div>
            <div>
              <span className={w.statLabel}>Still locked</span>
              <span className={w.pairValue}>
                {fmtErg(big(rewards.totalNanoErgs) - unlocked)} <small>ERG</small>
              </span>
              <span className={w.statSub}>
                {locked > 0
                  ? `${plural(locked, 'box', 'boxes')}, next in ${fmtInt(rewards.blocksUntilFirstUnlock ?? 0)} blocks`
                  : 'None'}
              </span>
            </div>
          </div>
        )}

        {claimError && (
          <Callout tone="bad" icon="alert">
            <strong>Claim failed.</strong> {claimError}
          </Callout>
        )}
        {result && (
          <Callout tone={uncertain ? 'warn' : 'good'} icon={uncertain ? 'alert' : 'check'}>
            <strong>{uncertain ? 'Claim sent, not yet confirmed.' : 'Rewards claimed.'}</strong>{' '}
            {fmtErg(result.claimedNanoErgs)} ERG to your primary address.
            {(result.claims ?? []).map((c) => (
              <span key={c.txId} className={w.txLine}>
                <code>{shortId(c.txId, 10, 8)}</code>
                <span>
                  {fmtErg(c.nanoErgs)} ERG · {plural(c.boxes, 'box', 'boxes')} · {c.outcome}
                </span>
              </span>
            ))}
          </Callout>
        )}

        {rewards && confirming ? (
          <div className={w.confirm}>
            <span>
              Sweep {fmtErg(rewards.unlockedNanoErgs)} ERG in {plural(rewards.unlockedBoxes, 'reward box', 'reward boxes')} to
              your primary address.
            </span>
            <span className={w.confirmBtns}>
              <button type="button" className={d.ghostBtn} onClick={() => setConfirming(false)}>
                Keep
              </button>
              <button type="button" className={`${d.cta} ${d.ctaCompact}`} onClick={claim} disabled={claiming}>
                <span>{claiming ? 'Claiming…' : 'Claim'}</span>
              </button>
            </span>
          </div>
        ) : (
          rewards &&
          rewards.boxes > 0 && (
            <button
              type="button"
              className={`${d.cta} ${w.claimBtn}`}
              disabled={unlocked <= 0n || claiming}
              onClick={() => setConfirming(true)}
            >
              <span>{unlocked > 0n ? `Claim ${fmtErg(rewards.unlockedNanoErgs)} ERG` : 'Nothing to claim yet'}</span>
            </button>
          )
        )}
      </div>
    </section>
  );
}

/** Where the arb stake stands, in the order that decides what the panel says. */
function arbState(arb) {
  if (arb.paused) return { id: 'paused', label: 'Paused', tone: 'warn' };
  if (!arb.enabled) return { id: 'off', label: 'Arb off', tone: 'plain' };
  if (big(arb.nanoErgs) === 0n) return { id: 'empty', label: 'Not funded', tone: 'bad' };
  return { id: 'active', label: 'Active', tone: 'good' };
}

const ARB_NOTES = {
  active: 'Cycles in your own blocks start from the largest box here and return it in the same block.',
  empty: 'Auto-reserve sends the stake here once the wallet holds twice its size. ERG you send here is used too.',
  paused: 'Reclaimed. Arbitrage and auto-reserve stay off until you resume them or the client restarts.',
  off: 'Arbitrage is off. Anything still here can be reclaimed.',
};

/** The arb address, the ERG kept there for arbitrage, and the reclaim that sends it back to the wallet. */
function ArbPanel({ arb, error, onChanged }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);

  const run = async (kind) => {
    setBusy(kind);
    setFailure(null);
    setResult(null);
    try {
      if (kind === 'reclaim') setResult(await api.reclaimArbStake());
      else await api.resumeArbStake();
      onChanged();
    } catch (e) {
      setFailure({ kind, msg: e.message });
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  };

  const state = arb ? arbState(arb) : null;
  const held = arb ? big(arb.nanoErgs) : 0n;

  return (
    <section className={w.panel} aria-label="Arb stake">
      <div className={w.panelHead}>
        <h3>Arb stake</h3>
        <span className={w.headSide}>
          {state && <Tag tone={state.tone}>{state.label}</Tag>}
          {arb && arb.paused && arb.enabled && (
            <button type="button" className={d.ghostSm} onClick={() => run('resume')} disabled={!!busy}>
              {busy === 'resume' ? 'Resuming…' : 'Resume'}
            </button>
          )}
          {arb && held > 0n && !confirming && (
            <button type="button" className={d.ghostSm} onClick={() => setConfirming(true)} disabled={!!busy}>
              Reclaim
            </button>
          )}
        </span>
      </div>
      <div className={w.panelBody}>
        {error ? (
          <Callout tone="bad" icon="alert">
            <strong>Could not read the arb address.</strong> {error}
          </Callout>
        ) : !arb ? (
          <span className={w.nftNote}>
            <i className={w.spin} /> Reading…
          </span>
        ) : (
          <div className={w.arbBody}>
            <div className={w.addr} style={{ paddingTop: 0, borderTop: 0 }}>
              <div className={w.addrHead}>
                <span>Arb address</span>
                <CopyButton text={arb.address} title="Copy arb address" />
              </div>
              <span className={w.addrText}>{arb.address}</span>
              <span className={w.arbNote}>{ARB_NOTES[state.id]}</span>
            </div>
            <div className={w.pairs}>
              <div>
                <span className={w.statLabel}>Held here</span>
                <span className={w.pairValue}>
                  {fmtErg(arb.nanoErgs)} <small>ERG</small>
                </span>
                <span className={w.statSub}>{plural(arb.boxes, 'box', 'boxes')}</span>
              </div>
              <div>
                <span className={w.statLabel}>In use</span>
                <span className={w.pairValue}>
                  {fmtErg(arb.stakeNanoErgs)} <small>ERG</small>
                </span>
                <span className={w.statSub}>
                  {arb.enabled && !arb.paused ? `Up to ${fmtErg(arb.targetNanoErgs)} ERG a cycle` : 'None'}
                </span>
              </div>
            </div>
          </div>
        )}

        {confirming && arb && (
          <div className={w.confirm}>
            <span>
              Send {fmtErg(arb.nanoErgs)} ERG in {plural(arb.boxes, 'box', 'boxes')} back to your primary address.
              Arbitrage stops until you resume it or the client restarts.
            </span>
            <span className={w.confirmBtns}>
              <button type="button" className={d.ghostBtn} onClick={() => setConfirming(false)}>
                Keep
              </button>
              <button type="button" className={`${d.cta} ${d.ctaCompact}`} onClick={() => run('reclaim')} disabled={!!busy}>
                <span>{busy === 'reclaim' ? 'Reclaiming…' : 'Reclaim'}</span>
              </button>
            </span>
          </div>
        )}
        {failure && (
          <Callout tone="bad" icon="alert">
            <strong>{failure.kind === 'reclaim' ? 'Reclaim failed.' : 'Not resumed.'}</strong> {failure.msg}
          </Callout>
        )}
        {result && (
          <Callout tone={result.outcome === 'accepted' ? 'good' : 'warn'} icon={result.outcome === 'accepted' ? 'check' : 'alert'}>
            <strong>{result.outcome === 'accepted' ? 'Arb stake reclaimed.' : `Reclaim ${result.outcome}.`}</strong>{' '}
            {fmtErg(result.nanoErgs)} ERG returned, less the 0.001 ERG fee.
            {result.remainingBoxes > 0 && ` ${plural(result.remainingBoxes, 'box', 'boxes')} left at the address: reclaim again.`}
            {result.txId && (
              <span className={w.txLine}>
                <code>{shortId(result.txId, 10, 8)}</code>
              </span>
            )}
          </Callout>
        )}
      </div>
    </section>
  );
}

const FILTERS = {
  all: () => true,
  verified: (t) => t.verified,
  unverified: (t) => !t.verified,
  nft: isNftCandidate,
};

/**
 * The provision NFT controls: the automatic check, what is in flight or failed, and with the automatic check off,
 * selecting single-unit tokens and checking them in one request per 100.
 */
function NftBar({ auto, onAuto, nft, unchecked, selected, setSelected }) {
  const named = unchecked.filter(ldNamed);
  const checkSelected = () => {
    nft.check([...selected]);
    setSelected(new Set());
  };
  return (
    <div className={w.nftBar}>
      <label className={w.nftSwitch}>
        <input type="checkbox" checked={auto} onChange={(e) => onAuto(e.target.checked)} />
        <i aria-hidden="true" />
        Check provision NFTs automatically
      </label>
      {nft.pending.size > 0 ? (
        <span className={w.nftNote}>
          <i className={w.spin} /> Checking {plural(nft.pending.size, 'token')}…
        </span>
      ) : nft.error ? (
        <span className={w.nftNote}>
          <span className={d.bad}>Check failed: {nft.error}</span>
          <button type="button" className={d.ghostSm} onClick={nft.retry}>
            Retry
          </button>
        </span>
      ) : (
        !auto &&
        unchecked.length > 0 && <span className={w.nftNote}>{plural(unchecked.length, 'single-unit token')} not checked</span>
      )}
      {!auto && unchecked.length > 0 && (
        <span className={w.nftActions}>
          {named.length > 0 && (
            <button
              type="button"
              className={d.ghostSm}
              onClick={() => setSelected(new Set([...selected, ...named.map((t) => t.tokenId)]))}
            >
              Select provision candidates ({fmtInt(named.length)})
            </button>
          )}
          {selected.size > 0 && (
            <button type="button" className={d.ghostSm} onClick={() => setSelected(new Set())}>
              Clear
            </button>
          )}
          <button type="button" className={d.ghostSm} onClick={checkSelected} disabled={selected.size === 0}>
            Check selected ({fmtInt(selected.size)})
          </button>
        </span>
      )}
    </div>
  );
}

function TokensSection({ tokens, apiKey }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [autoChoice, setAutoChoice] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(PAGE_SIZES[0]);

  const metadata = useMemo(() => Object.fromEntries(tokens.map((t) => [t.tokenId, t])), [tokens]);
  const candidates = useMemo(() => tokens.filter(isNftCandidate), [tokens]);
  const auto = autoChoice ?? tokens.length <= AUTO_CHECK_MAX_TOKENS;
  const nft = useNftChecks(candidates, auto);
  const zc = useZcChecks(tokens, auto, apiKey);
  const zcChecks = zc.tokens;
  const v2 = useV2Holdings(tokens, apiKey);
  const meta = useTokenMeta(tokens);
  const wrappedIds = useMemo(
    () => [...new Set(tokens.map((t) => zcChecks[t.tokenId]).filter((z) => z?.verified && z.kind === 'wrapReceipt' && z.wrap?.token).map((z) => z.wrap.token))],
    [tokens, zcChecks],
  );
  const wrapped = useWrappedLookups(wrappedIds, nft.check);

  /* What each special asset is, in SigmaFi's terms: provision NFTs (first generation and V2), CL positions, ZC
   * bonds, shares and wrap receipts. Plain tokens get none. */
  const assets = useMemo(() => {
    const tok = (id, m) => (!id || id === 'ERG' ? { tokenId: 'ERG', ticker: 'ERG', decimals: 9 }
      : { tokenId: id, ticker: m?.ticker ?? meta[id]?.ticker ?? meta[id]?.name ?? shortId(id, 4, 2), decimals: m?.decimals ?? meta[id]?.decimals ?? 0 });
    const position = (id, name) => {
      const c = nft.checks[id];
      if (c?.provisionNft) return v1Provision(id, c);
      if (v2.provisions[id]) return v2Provision(id, v2.provisions[id], tok);
      if (v2.positions[id]) return clPosition(id, v2.positions[id], tok, name);
      const found = wrapped[id];
      if (found?.kind === 'provision' && found.provision) return v2Provision(id, found.provision, tok);
      if (found?.kind === 'cl-position' && found.position) return clPosition(id, found.position, tok);
      return null;
    };
    const out = {};
    for (const t of tokens) {
      if (t.verified) continue;
      const z = zcChecks[t.tokenId];
      const a = position(t.tokenId, t.name) ??
        (z?.verified && z.kind === 'wrapReceipt' ? wrapReceipt(t.tokenId, t, z, z.wrap?.token ? position(z.wrap.token) : null)
          : z?.verified && (z.kind === 'bondUnit' || z.kind === 'shares')
            ? zcBond(t.tokenId, t, z, z.kind === 'shares' ? zcChecks[z.shares?.bondId]?.bond : z.bond, zc.height)
            : null);
      if (a) out[t.tokenId] = a;
    }
    return out;
  }, [tokens, nft.checks, v2, wrapped, zcChecks, zc.height, meta]);
  const titleOf = (t) => assets[t.tokenId]?.title ?? tokenLabel(t, nft.checks[t.tokenId]);
  const unchecked = candidates.filter((t) => !nft.checks[t.tokenId] && !nft.pending.has(t.tokenId));
  const selectable = auto ? null : new Set(unchecked.map((t) => t.tokenId));

  const toggle = (id) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const verifiedCount = tokens.filter((t) => t.verified).length;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tokens
      .filter(FILTERS[filter] ?? FILTERS.all)
      .filter((t) => !q || [titleOf(t), assets[t.tokenId]?.pair, t.name, t.ticker, t.tokenId].some((v) => v && v.toLowerCase().includes(q)))
      .sort(
        (a, b) =>
          Number(b.verified) - Number(a.verified) ||
          titleOf(a).localeCompare(titleOf(b), undefined, { sensitivity: 'base' }),
      );
  }, [tokens, query, filter, nft.checks, assets]);

  useEffect(() => setPage(0), [query, filter]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages - 1);
  const shown = rows.slice(at * size, (at + 1) * size);

  const count = (label, n) => (
    <>
      {label}
      <span className={w.chipCount}>{fmtInt(n)}</span>
    </>
  );

  return (
    <>
      <div className={w.secHead}>
        <h2>Tokens</h2>
        <div className={w.secTools}>
          <Seg
            label="Filter tokens"
            value={filter}
            onChange={setFilter}
            options={[
              ['all', count('All', tokens.length)],
              ['verified', count('Verified', verifiedCount)],
              ['unverified', count('Unverified', tokens.length - verifiedCount)],
              ...(candidates.length ? [['nft', count('NFTs', candidates.length)]] : []),
            ]}
          />
          <label className={`${d.search} ${d.searchSm}`}>
            <Icon name="search" size={14} />
            <input
              value={query}
              placeholder="Search name, ticker or id"
              onChange={(e) => setQuery(e.target.value)}
              spellCheck={false}
              aria-label="Search tokens"
            />
          </label>
        </div>
      </div>

      <section className={d.tablePanel} aria-label="Tokens">
        {candidates.length > 0 && (
          <NftBar auto={auto} onAuto={setAutoChoice} nft={nft} unchecked={unchecked} selected={selected} setSelected={setSelected} />
        )}
        <div className={d.tableWrap}>
          <table className={`${d.table} ${w.tokenTable}`}>
            <thead>
              <tr>
                <th>Token</th>
                <th>Status</th>
                <th className={d.numCol}>Balance</th>
                <th className={d.numCol}>Token ID</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((t, i) => {
                const check = nft.checks[t.tokenId];
                const zc = zcChecks[t.tokenId];
                const asset = assets[t.tokenId];
                const status = statusOf(t, check, nft.pending.has(t.tokenId), zc, asset);
                const label = asset?.title ?? tokenLabel(t, check);
                const named = t.verified || asset || status === 'bond';
                return (
                  <tr key={t.tokenId} style={{ '--i': Math.min(i, 12) }}>
                    <td>
                      <span className={w.tokenCol}>
                        {selectable?.has(t.tokenId) && (
                          <input
                            type="checkbox"
                            className={w.rowCheck}
                            checked={selected.has(t.tokenId)}
                            onChange={() => toggle(t.tokenId)}
                            aria-label={`Select ${label} to check as a provision NFT`}
                          />
                        )}
                        <AssetHover
                          className={w.tokenCell}
                          details={
                            asset ? (
                              <AssetCard a={asset} tokenName={(id) => meta[id]?.ticker ?? meta[id]?.name} />
                            ) : (
                              <TokenHover t={t} check={check} zc={zc} status={status} candidate={isNftCandidate(t)} metadata={metadata} assetChecks={nft.checks} tag={<TrustTag status={status} hint={false} />} />
                            )
                          }
                        >
                          <AssetLink tokenId={t.tokenId} check={check} zc={zc} to={asset ? assetHref(asset) : undefined}>
                            {asset ? (
                              <AssetMark a={asset} size={28} />
                            ) : check?.bond?.verified ? (
                              <BondIcon bond={check.bond.bond} state={bondState(check.bond)} size={30} />
                            ) : (
                              <TokenIcon tokenId={t.tokenId} label={t.ticker ?? t.name} size={28} />
                            )}
                            <span className={w.tokenText}>
                              <span className={named ? w.tokenName : w.tokenNameUnverified}>{label}</span>
                              {asset ? (
                                <span className={w.tokenSubLink}>{asset.rowSub}</span>
                              ) : status === 'bond' ? (
                                <span className={w.tokenSubLink}>{check.bond.bond ? 'Fixed-term loan' : 'Settled bond'}</span>
                              ) : status === 'fakeNft' ? (
                                <span className={w.tokenSubWarn}>Owns no provision</span>
                              ) : status === 'fakeZc' ? (
                                <span className={w.tokenSubWarn}>Not minted by a ZC contract</span>
                              ) : t.verified ? (
                                t.name && t.name !== t.ticker && <span className={w.tokenSub}>{t.name}</span>
                              ) : (
                                t.name && (
                                  <span className={w.tokenSub}>
                                    Name set by its minter
                                  </span>
                                )
                              )}
                            </span>
                          </AssetLink>
                        </AssetHover>
                      </span>
                    </td>
                    <td>
                      <TrustTag status={status} />
                    </td>
                    <td className={`${d.numCol} ${w.balanceCell}`}>
                      <Balance t={t} />
                    </td>
                    <td className={d.numCol}>
                      <span className={w.idCell}>
                        <Hint text={t.tokenId} mono>
                          <span className={w.idTag}>{t.tokenId.slice(0, 6)}</span>
                        </Hint>
                        <CopyButton text={t.tokenId} title="Copy token ID" />
                      </span>
                    </td>
                  </tr>
                );
              })}
              {!shown.length && (
                <tr>
                  <td colSpan={4} className={d.tableEmpty}>
                    {tokens.length ? 'No token matches.' : 'This wallet holds no tokens.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {rows.length > 0 && (
          <div className={w.tableFoot}>
            <span>
              {fmtInt(at * size + 1)}–{fmtInt(at * size + shown.length)} of {fmtInt(rows.length)}
            </span>
            <Pager page={at} pages={pages} onPage={setPage} />
            <label className={w.pageSize}>
              Rows
              <select
                className={w.select}
                value={size}
                onChange={(e) => {
                  setSize(Number(e.target.value));
                  setPage(0);
                }}
                aria-label="Rows per page"
              >
                {PAGE_SIZES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </section>
    </>
  );
}

/** Asks for the API key in place: the page shows nothing without it. */
function KeyGate({ onUnlock }) {
  const [key, setKey] = useState('');
  return (
    <form
      className={`${d.card} ${w.gate}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) onUnlock(key.trim());
      }}
    >
      <span className={d.modalIcon}>
        <Icon name="lock" size={22} />
      </span>
      <h2>Unlock this wallet</h2>
      <p>
        Your API key unlocks this wallet's balances, rewards and arb stake. It stays in this page's memory and is asked
        for again after a refresh, unless you save it under Settings.
      </p>
      <div className={w.gateRow}>
        <input
          className={d.textIn}
          type="password"
          value={key}
          placeholder="api_key"
          onChange={(e) => setKey(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          aria-label="API key"
        />
        <button type="submit" className={`${d.cta} ${d.ctaCompact}`} disabled={!key.trim()}>
          <span>Unlock</span>
        </button>
      </div>
    </form>
  );
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The wallet page: what this client's wallet holds, with verified tokens marked and icons where they ship. */
export default function WalletPage() {
  const [keyed, setKeyed] = useState(false);
  const [apiKey, setApiKeyValue] = useState('');
  const [balances, setBalances] = useState(null);
  const [rewards, setRewards] = useState(null);
  const [error, setError] = useState(null);
  const [rewardsError, setRewardsError] = useState(null);
  const [arb, setArb] = useState(null);
  const [arbError, setArbError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [readAt, setReadAt] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [autoSecs, setAutoSecs] = useState(0);
  const root = useRef(null);

  // The sticky bar lands flush under the floating site navbar
  useEffect(() => {
    const nav = document.querySelector('.navbar');
    if (!nav || !root.current) return undefined;
    const set = () => root.current?.style.setProperty('--dx-top', `${Math.round(nav.getBoundingClientRect().height)}px`);
    const ro = new ResizeObserver(set);
    ro.observe(nav);
    set();
    return () => ro.disconnect();
  }, []);

  const refresh = useCallback(() => {
    if (!api.hasApiKey()) return;
    setLoading(true);
    Promise.all([
      api.getBalances().then(
        (b) => {
          setBalances(b);
          setError(null);
        },
        (e) => setError(e),
      ),
      api.getRewards().then(
        (r) => {
          setRewards(r);
          setRewardsError(null);
        },
        (e) => setRewardsError(e.message),
      ),
      api.getArbStake().then(
        (a) => {
          setArb(a);
          setArbError(null);
        },
        (e) => setArbError(e.message),
      ),
    ]).finally(() => {
      setLoading(false);
      setReadAt(Date.now());
    });
  }, []);

  useEffect(() => {
    setKeyed(api.hasApiKey());
    setApiKeyValue(api.getApiKey());
    setAutoSecs(api.getAutoRefresh());
    refresh();
  }, [refresh]);

  useAutoRefresh(autoSecs, refresh);

  const unlock = (key) => {
    api.setApiKey(key);
    setKeyed(api.hasApiKey());
    setApiKeyValue(api.getApiKey());
    refresh();
  };

  const onSaved = () => {
    setKeyed(api.hasApiKey());
    setApiKeyValue(api.getApiKey());
    setAutoSecs(api.getAutoRefresh());
    refresh();
  };

  const tokens = balances?.tokens ?? [];
  const verifiedCount = tokens.filter((t) => t.verified).length;
  const refused = error?.status === 403;

  return (
    <Layout title="Wallet" description="What this Lithos client's wallet holds.">
      <div className={`${d.app} ${w.page}`} ref={root}>
        <header className={d.bar}>
          <div className={`${d.wrap} ${d.barIn}`}>
            <span className={d.brand}>
              <span className={w.barMark}>
                <Icon name="wallet" size={18} />
              </span>
              <h1 className={w.barTitle}>Wallet</h1>
            </span>
            <div className={d.barRight}>
              {keyed && (
                <span className={`${d.chip} ${w.readChip} ${error ? d.chipWarn : ''}`}>
                  {loading ? (
                    <>
                      <i className={w.spin} /> Reading…
                    </>
                  ) : error ? (
                    'Not read'
                  ) : readAt ? (
                    <>
                      <i className={`${d.statusDot} ${d.dotLive}`} /> Read at {timeOf(readAt)}
                    </>
                  ) : (
                    'Not read yet'
                  )}
                </span>
              )}
              {keyed && (
                <button type="button" className={d.iconBtn} onClick={refresh} disabled={loading} aria-label="Refresh" title="Refresh">
                  <Icon name="refresh" size={17} />
                </button>
              )}
              <button
                type="button"
                className={`${d.iconBtn} ${showSettings ? d.iconOn : ''}`}
                onClick={() => setShowSettings(true)}
                aria-label="Wallet settings"
                title="Settings"
              >
                <Icon name="gear" size={17} />
                {autoSecs > 0 && <i className={d.gearDot} />}
              </button>
            </div>
          </div>
        </header>

        <main className={`${d.wrap} ${d.main}`}>
          {!keyed ? (
            <KeyGate onUnlock={unlock} />
          ) : (
            <div className={d.pageStack}>
              {error && (
                <Callout tone="bad" icon="alert">
                  <strong>{refused ? 'The client refused this API key.' : 'Could not read the wallet.'}</strong>{' '}
                  {refused ? 'Check the key under Settings.' : error.message}
                </Callout>
              )}

              {balances ? (
                <>
                  <div className={w.hero}>
                    <BalanceCard balances={balances} arb={arb} verifiedCount={verifiedCount} onConsolidated={refresh} />
                    <RewardsPanel rewards={rewards} error={rewardsError} onClaimed={refresh} />
                  </div>
                  <ArbPanel arb={arb} error={arbError} onChanged={refresh} />
                  <TokensSection tokens={tokens} apiKey={apiKey} />
                </>
              ) : (
                !error && (
                  <div className={w.loading}>
                    <i className={w.spin} /> Reading the wallet…
                  </div>
                )
              )}
            </div>
          )}
        </main>

        {showSettings && <WalletSettingsModal onClose={() => setShowSettings(false)} onSaved={onSaved} />}
      </div>
    </Layout>
  );
}
