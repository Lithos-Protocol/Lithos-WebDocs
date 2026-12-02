import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import FlowField, { cubeBetween } from '@site/src/components/FlowField';
import m from '../Mining/styles.module.css';
import s from './styles.module.css';
import * as api from './api';
import useAutoRefresh from '../Dex/useAutoRefresh';
import { Alert, Spinner, GearIcon, TxResult } from '../Dex/ui';
import { fmtErg, fmtErgAmount, fmtToken, fmtTokenAmount, fmtInt, shortId, big } from '../Dex/format';
import { pairLabel } from '../Dex/pools';
import { Pager, PageSize, usePaged } from '../Extensions/ui';
import SettingsPanel from './SettingsPanel';
import TokenIcon, { PairIcons, TrustBadge, tokenLabel } from './TokenIcon';
import { CopyButton, KeyGate, FilterChips } from './ui';
import TokenHover from './AssetDetails';
import AssetHover from './AssetHover';
import AssetLink from './AssetLink';
import BondIcon from './BondIcon';
import { bondState } from '../SigmaFi/bond';

const BAND_LINES = [46, 89, 130, 169, 206, 243, 280];

/** Above this many distinct tokens, provision NFTs are checked only when asked. */
const AUTO_CHECK_MAX_TOKENS = 100;

/** How old a provision NFT's stats get before the next balance read checks it again. */
const RECHECK_MS = 5 * 60 * 1000;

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
 * `auto`, only those named like ZC tokens without it. A client that cannot answer leaves them unmarked.
 */
function useZcChecks(tokens, auto, apiKey) {
  const [zc, setZc] = useState({});
  const asked = useRef(new Set());
  const lastKey = useRef(apiKey ?? '');
  useEffect(() => {
    let active = true;
    const key = apiKey ?? (api.getApiKey() || '');
    if (lastKey.current !== key) {
      lastKey.current = key;
      asked.current.clear();
      setZc({});
    }
    const due = tokens
      .filter((t) => !t.verified && (auto || zcNamed(t)) && !asked.current.has(t.tokenId))
      .map((t) => t.tokenId);
    if (!due.length) return () => { active = false; };
    due.forEach((id) => asked.current.add(id));
    (async () => {
      for (let i = 0; i < due.length; i += api.ZC_LOOKUP_MAX) {
        let answer;
        try {
          answer = await api.lookupZcAssets(due.slice(i, i + api.ZC_LOOKUP_MAX));
        } catch {
          return;
        }
        if (!active) return;
        setZc((prev) => ({ ...prev, ...answer?.tokens }));
      }
    })();
    return () => { active = false; };
  }, [tokens, auto, apiKey]);
  return zc;
}

const ZC_STATUS = { bondUnit: 'zcBondUnit', shares: 'zcShares', wrapReceipt: 'zcWrap' };
const ZC_SUB = { zcBondUnit: 'Bond unit', zcShares: 'Bond shares', zcWrap: 'Wrap receipt' };

/** A token's standing: the verified list first, then what the provision, ZC and bond checks found. */
function statusOf(t, check, pending, zc) {
  if (t.verified) return 'verified';
  if (check?.provisionNft) return 'provision';
  if (zc?.verified && ZC_STATUS[zc.kind]) return ZC_STATUS[zc.kind];
  if (check?.bond?.bondAsset && check.bond.verified) return 'bond';
  if (check?.bond && (check.bond.bondAsset || t.name === 'SigmaFi ZC-Bond')) return 'fakeBond';
  if (zc && zcNamed(t)) return 'fakeZc';
  if (pending) return 'checking';
  if (check?.redeemed) return 'redeemed';
  if (check && ldNamed(t)) return 'fakeNft';
  return 'unverified';
}

/** A token's balance at its decimals, or in raw units when the node does not know them. */
function Balance({ t }) {
  if (t.decimals == null) {
    return (
      <span className={s.amount} title="Decimals unknown: raw units">
        {fmtInt(t.amount)} <span className={s.unit}>units</span>
      </span>
    );
  }
  return (
    <span className={s.amount} title={fmtToken(t.amount, t.decimals, t.decimals)}>
      {fmtTokenAmount(t.amount, t.decimals, 4)}
    </span>
  );
}

function Kpi({ label, children, sub, icon }) {
  return (
    <div className={s.kpi}>
      <div className={m.label}>{label}</div>
      <div className={s.kpiValue}>
        {icon}
        {children}
      </div>
      {sub && <div className={s.kpiSub}>{sub}</div>}
    </div>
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
    <div className={s.nftBar}>
      <label className={s.checkLabel}>
        <input type="checkbox" checked={auto} onChange={(e) => onAuto(e.target.checked)} />
        Check provision NFTs automatically
      </label>
      {nft.pending.size > 0 ? (
        <span className={s.nftNote}>
          <Spinner /> Checking {fmtInt(nft.pending.size)} token{nft.pending.size === 1 ? '' : 's'}…
        </span>
      ) : nft.error ? (
        <span className={s.nftNote}>
          Check failed: {nft.error}
          <button className={s.ghostBtn} type="button" onClick={nft.retry}>
            Retry
          </button>
        </span>
      ) : (
        !auto &&
        unchecked.length > 0 && (
          <span className={s.nftNote}>
            {fmtInt(unchecked.length)} single-unit token{unchecked.length === 1 ? '' : 's'} not checked
          </span>
        )
      )}
      {!auto && unchecked.length > 0 && (
        <span className={s.nftActions}>
          {named.length > 0 && (
            <button
              className={s.ghostBtn}
              type="button"
              onClick={() => setSelected(new Set([...selected, ...named.map((t) => t.tokenId)]))}
            >
              Select provision candidates ({fmtInt(named.length)})
            </button>
          )}
          {selected.size > 0 && (
            <button className={s.ghostBtn} type="button" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          )}
          <button className={s.primaryBtn} type="button" onClick={checkSelected} disabled={selected.size === 0}>
            Check selected ({fmtInt(selected.size)})
          </button>
        </span>
      )}
    </div>
  );
}

function TokensCard({ tokens, apiKey }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [autoChoice, setAutoChoice] = useState(null);
  const [selected, setSelected] = useState(() => new Set());

  const metadata = useMemo(() => Object.fromEntries(tokens.map((t) => [t.tokenId, t])), [tokens]);
  const candidates = useMemo(() => tokens.filter(isNftCandidate), [tokens]);
  const auto = autoChoice ?? tokens.length <= AUTO_CHECK_MAX_TOKENS;
  const nft = useNftChecks(candidates, auto);
  const zcChecks = useZcChecks(tokens, auto, apiKey);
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
      .filter((t) => !q || [tokenLabel(t, nft.checks[t.tokenId]), t.name, t.ticker, t.tokenId].some((v) => v && v.toLowerCase().includes(q)))
      .sort(
        (a, b) =>
          Number(b.verified) - Number(a.verified) ||
          tokenLabel(a, nft.checks[a.tokenId]).localeCompare(tokenLabel(b, nft.checks[b.tokenId]), undefined, { sensitivity: 'base' }),
      );
  }, [tokens, query, filter, nft.checks]);
  const paged = usePaged(rows);

  return (
    <div className={`${m.card} ${s.tokensCard}`}>
      <div className={s.cardHead}>
        <h3 className={m.cardTitle}>Tokens</h3>
        <div className={s.toolbar}>
          <FilterChips
            value={filter}
            onChange={setFilter}
            options={[
              { id: 'all', label: 'All', count: tokens.length },
              { id: 'verified', label: 'Verified', count: verifiedCount },
              { id: 'unverified', label: 'Unverified', count: tokens.length - verifiedCount },
              ...(candidates.length ? [{ id: 'nft', label: 'NFTs', count: candidates.length }] : []),
            ]}
          />
          <input
            className={s.search}
            value={query}
            placeholder="Search name, ticker or id"
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            aria-label="Search tokens"
          />
        </div>
      </div>

      {candidates.length > 0 && (
        <NftBar
          auto={auto}
          onAuto={setAutoChoice}
          nft={nft}
          unchecked={unchecked}
          selected={selected}
          setSelected={setSelected}
        />
      )}

      {tokens.length === 0 ? (
        <div className={s.empty}>This wallet holds no tokens.</div>
      ) : rows.length === 0 ? (
        <div className={s.empty}>No token matches.</div>
      ) : (
        <div className={s.table} role="table" aria-label="Tokens">
          <div className={`${s.tRow} ${s.tHead} ${s.tokenRow}`} role="row">
            <span role="columnheader">Token</span>
            <span role="columnheader">List</span>
            <span role="columnheader" className={s.right}>
              Balance
            </span>
            <span role="columnheader">Token id</span>
          </div>
          {paged.rows.map((t) => {
            const check = nft.checks[t.tokenId];
            const zc = zcChecks[t.tokenId];
            const status = statusOf(t, check, nft.pending.has(t.tokenId), zc);
            const pool = check?.provisionNft ? check.pool : null;
            const label = tokenLabel(t, check);
            return (
              <div key={t.tokenId} className={`${s.tRow} ${s.tokenRow}`} role="row">
                <span className={s.tokenCol}>
                  {selectable?.has(t.tokenId) && (
                    <input
                      type="checkbox"
                      className={s.rowCheck}
                      checked={selected.has(t.tokenId)}
                      onChange={() => toggle(t.tokenId)}
                      aria-label={`Select ${label} to check as a provision NFT`}
                    />
                  )}
                  <AssetHover className={s.tokenCell} details={<TokenHover t={t} check={check} zc={zc} status={status} candidate={isNftCandidate(t)} metadata={metadata} assetChecks={nft.checks} />}>
                    <AssetLink tokenId={t.tokenId} check={check} zc={zc}>
                    {pool ? (
                      <PairIcons x={pool.tokenX} y={pool.tokenY} size={20} />
                    ) : check?.bond?.verified ? (
                      <BondIcon bond={check.bond.bond} state={bondState(check.bond)} size={30} />
                    ) : (
                      <TokenIcon tokenId={t.tokenId} label={t.ticker ?? t.name} size={26} />
                    )}
                    <span className={s.tokenText}>
                      <span className={t.verified || pool || status === 'bond' || ZC_SUB[status] ? s.tokenName : s.tokenNameUnverified}>{label}</span>
                      {t.verified && t.name && t.name !== t.ticker && <span className={s.tokenSub}>{t.name}</span>}
                      {pool ? (
                        <span className={s.tokenSubLink}>
                          {pairLabel(pool)} provision
                        </span>
                      ) : ZC_SUB[status] ? (
                        <span className={s.tokenSubLink}>{ZC_SUB[status]}</span>
                      ) : status === 'bond' ? (
                        <span className={s.tokenSubLink}>{check.bond.bond ? 'Fixed-term loan' : 'Settled bond'}</span>
                      ) : status === 'fakeNft' ? (
                        <span className={s.tokenSubWarn}>owns no provision</span>
                      ) : status === 'fakeZc' ? (
                        <span className={s.tokenSubWarn}>not minted by a ZC contract</span>
                      ) : (
                        !t.verified &&
                        t.name && (
                          <span className={s.tokenSub} title="Chosen by whoever minted the token">
                            name set by its minter
                          </span>
                        )
                      )}
                    </span>
                    </AssetLink>
                  </AssetHover>
                </span>
                <span>
                  <TrustBadge status={status} bondState={check?.bond ? bondState(check.bond) : undefined} />
                </span>
                <span className={s.right}>
                  <Balance t={t} />
                </span>
                <span className={s.idCell}>
                  <span className={s.mono} title={t.tokenId}>
                    {shortId(t.tokenId, 6, 6)}
                  </span>
                  <CopyButton text={t.tokenId} title="Copy token id" />
                </span>
              </div>
            );
          })}
        </div>
      )}

      {rows.length > 0 && (
        <div className={s.tableFoot}>
          <span className={m.label}>
            {fmtInt(paged.first + 1)}–{fmtInt(paged.first + paged.rows.length)} of {fmtInt(rows.length)}
          </span>
          <Pager page={paged.page} pages={paged.pages} onPage={paged.setPage} />
          <span className={s.pageSize}>
            <PageSize value={paged.size} onChange={paged.setSize} />
          </span>
        </div>
      )}
    </div>
  );
}

function RewardsCard({ rewards, error, onClaimed }) {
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

  return (
    <div className={m.card}>
      <div className={s.cardHead}>
        <h3 className={m.cardTitle}>Lending rewards</h3>
        {rewards && unlocked > 0n && !confirming && (
          <button className={s.primaryBtn} type="button" onClick={() => setConfirming(true)} disabled={claiming}>
            Claim
          </button>
        )}
      </div>
      {error ? (
        <Alert kind="error" title="Could not read rewards">
          {error}
        </Alert>
      ) : !rewards ? (
        <div className={s.empty}>
          <Spinner /> Reading…
        </div>
      ) : rewards.boxes === 0 ? (
        <div className={s.empty}>No coinbase rewards held.</div>
      ) : (
        <div className={s.pairs}>
          <div>
            <div className={m.label}>Claimable now</div>
            <div className={s.pairValue}>
              {fmtErg(rewards.unlockedNanoErgs)} <span className={s.unit}>ERG</span>
            </div>
            <div className={s.kpiSub}>
              {fmtInt(rewards.unlockedBoxes)} box{rewards.unlockedBoxes === 1 ? '' : 'es'}
            </div>
          </div>
          <div>
            <div className={m.label}>Still locked</div>
            <div className={s.pairValue}>
              {fmtErg(big(rewards.totalNanoErgs) - unlocked)} <span className={s.unit}>ERG</span>
            </div>
            <div className={s.kpiSub}>
              {locked > 0
                ? `${fmtInt(locked)} box${locked === 1 ? '' : 'es'}, next in ${fmtInt(rewards.blocksUntilFirstUnlock ?? 0)} blocks`
                : 'none'}
            </div>
          </div>
        </div>
      )}

      {confirming && (
        <div className={s.confirm}>
          <span>
            Sweep {fmtErg(rewards.unlockedNanoErgs)} ERG in {fmtInt(rewards.unlockedBoxes)} reward box
            {rewards.unlockedBoxes === 1 ? '' : 'es'} to your primary address.
          </span>
          <span className={s.confirmBtns}>
            <button className={s.ghostBtn} type="button" onClick={() => setConfirming(false)}>
              Keep
            </button>
            <button className={s.primaryBtn} type="button" onClick={claim} disabled={claiming}>
              {claiming ? 'Claiming…' : 'Claim'}
            </button>
          </span>
        </div>
      )}
      {claimError && (
        <Alert kind="error" title="Claim failed">
          {claimError}
        </Alert>
      )}
      {result && (
        <TxResult
          title="Rewards claimed"
          outcome={result.claims?.some((c) => c.outcome === 'uncertain') ? 'uncertain' : 'accepted'}
          rows={[['Claimed', `${fmtErg(result.claimedNanoErgs)} ERG`]]}
        >
          {(result.claims ?? []).map((c) => (
            <div key={c.txId} className={s.claimLine}>
              <span className={s.mono}>{shortId(c.txId, 10, 8)}</span>
              <span>
                {fmtErg(c.nanoErgs)} ERG · {fmtInt(c.boxes)} box{c.boxes === 1 ? '' : 'es'} · {c.outcome}
              </span>
            </div>
          ))}
        </TxResult>
      )}
    </div>
  );
}

/** Where the arb stake stands, in the order that decides what the card says. */
function arbState(arb) {
  if (arb.paused) return { id: 'paused', label: 'Paused', tone: s.trustUnverified };
  if (!arb.enabled) return { id: 'off', label: 'Arb off', tone: s.trustUnverified };
  if (big(arb.nanoErgs) === 0n) return { id: 'empty', label: 'Not funded', tone: s.trustUnsafe };
  return { id: 'active', label: 'Active', tone: s.trustVerified };
}

const ARB_NOTES = {
  active: 'Cycles in your own blocks start from the largest box here and return it in the same block.',
  empty: 'Auto-reserve sends the stake here once the wallet holds twice its size. ERG you send here is used too.',
  paused: 'Reclaimed. Arbitrage and auto-reserve stay off until you resume them or the client restarts.',
  off: 'Arbitrage is off. Anything still here can be reclaimed.',
};

/** The arb address, the ERG kept there for arbitrage, and the reclaim that sends it back to the wallet. */
function ArbStakeCard({ arb, error, onReclaimed }) {
  const [confirming, setConfirming] = useState(false);
  const [reclaiming, setReclaiming] = useState(false);
  const [result, setResult] = useState(null);
  const [reclaimError, setReclaimError] = useState(null);
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState(null);

  // Arb and auto-reserve run again; the card reads the stake afresh
  const resume = async () => {
    setResuming(true);
    setResumeError(null);
    try {
      await api.resumeArbStake();
      setResult(null);
      onReclaimed();
    } catch (e) {
      setResumeError(e.message);
    } finally {
      setResuming(false);
    }
  };

  const reclaim = async () => {
    setReclaiming(true);
    setReclaimError(null);
    setResult(null);
    try {
      setResult(await api.reclaimArbStake());
      onReclaimed();
    } catch (e) {
      setReclaimError(e.message);
    } finally {
      setReclaiming(false);
      setConfirming(false);
    }
  };

  const state = arb ? arbState(arb) : null;
  const held = arb ? big(arb.nanoErgs) : 0n;

  return (
    <div className={`${m.card} ${s.arbCard}`}>
      <div className={s.cardHead}>
        <h3 className={m.cardTitle}>Arb stake</h3>
        <span className={s.arbHeadSide}>
          {state && <span className={`${s.trust} ${state.tone}`}>{state.label}</span>}
          {arb && arb.paused && arb.enabled && (
            <button className={s.ghostBtn} type="button" onClick={resume} disabled={resuming}>
              {resuming ? 'Resuming…' : 'Resume'}
            </button>
          )}
          {arb && held > 0n && !confirming && (
            <button className={s.ghostBtn} type="button" onClick={() => setConfirming(true)} disabled={reclaiming}>
              Reclaim
            </button>
          )}
        </span>
      </div>
      {error ? (
        <Alert kind="error" title="Could not read the arb address">
          {error}
        </Alert>
      ) : !arb ? (
        <div className={s.empty}>
          <Spinner /> Reading…
        </div>
      ) : (
        <div className={s.arbBody}>
          <div>
            <div className={m.label}>
              Arb address <CopyButton text={arb.address} title="Copy arb address" />
            </div>
            <div className={s.address}>{arb.address}</div>
            <p className={m.cardNote}>{ARB_NOTES[state.id]} Not counted in Spendable.</p>
          </div>
          <div className={s.pairs}>
            <div>
              <div className={m.label}>Held here</div>
              <div className={s.pairValue}>
                {fmtErg(arb.nanoErgs)} <span className={s.unit}>ERG</span>
              </div>
              <div className={s.kpiSub}>
                {fmtInt(arb.boxes)} box{arb.boxes === 1 ? '' : 'es'}
              </div>
            </div>
            <div>
              <div className={m.label}>In use</div>
              <div className={s.pairValue}>
                {fmtErg(arb.stakeNanoErgs)} <span className={s.unit}>ERG</span>
              </div>
              <div className={s.kpiSub}>
                {arb.enabled && !arb.paused ? `up to ${fmtErg(arb.targetNanoErgs)} ERG a cycle` : 'none'}
              </div>
            </div>
          </div>
        </div>
      )}

      {confirming && (
        <div className={s.confirm}>
          <span>
            Send {fmtErg(arb.nanoErgs)} ERG in {fmtInt(arb.boxes)} box{arb.boxes === 1 ? '' : 'es'} back to your
            primary address. Arbitrage stops until you resume it or the client restarts.
          </span>
          <span className={s.confirmBtns}>
            <button className={s.ghostBtn} type="button" onClick={() => setConfirming(false)}>
              Keep
            </button>
            <button className={s.primaryBtn} type="button" onClick={reclaim} disabled={reclaiming}>
              {reclaiming ? 'Reclaiming…' : 'Reclaim'}
            </button>
          </span>
        </div>
      )}
      {reclaimError && (
        <Alert kind="error" title="Reclaim failed">
          {reclaimError}
        </Alert>
      )}
      {resumeError && (
        <Alert kind="error" title="Not resumed">
          {resumeError}
        </Alert>
      )}
      {result && (
        <TxResult
          title="Arb stake reclaimed"
          outcome={result.outcome}
          txId={result.txId}
          rows={[
            ['Returned', `${fmtErg(result.nanoErgs)} ERG, less the 0.001 ERG fee`],
            ...(result.remainingBoxes > 0 ? [['Left at the address', `${fmtInt(result.remainingBoxes)} boxes: reclaim again`]] : []),
          ]}
        />
      )}
    </div>
  );
}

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
  const [showSettings, setShowSettings] = useState(false);
  const [autoSecs, setAutoSecs] = useState(0);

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
    ]).finally(() => setLoading(false));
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
      <div className={m.page}>
        <FlowField
          height={320}
          lines={BAND_LINES}
          cubes={[
            cubeBetween({ cx: 1080, size: 36, lineA: 46, lineB: 89 }),
            cubeBetween({ cx: 560, size: 22, lineA: 130, lineB: 169 }),
          ]}
        />
        <div className={m.pageGlow1} aria-hidden="true" />
        <div className={m.pageGlow2} aria-hidden="true" />

        <div className={m.shell}>
          <div className={m.header}>
            <div className="curScrimHost curScrimHostTight">
              <h1 className={m.title}>
                Lithos<span className="curFlowWord">Wallet</span>
              </h1>
              <p className={m.subtitle}>What this client's wallet holds. Verified tokens are marked; any other
                token's name was chosen by whoever minted it.</p>
            </div>
            <div className={m.headerSide}>
              <div className={m.headerRow}>
                {loading && <Spinner />}
                <button className={m.gearBtn} onClick={() => setShowSettings((v) => !v)} type="button">
                  <GearIcon />
                  {showSettings ? 'Close' : 'Settings'}
                </button>
              </div>
            </div>
          </div>

          {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} onSaved={onSaved} />}

          {!keyed ? (
            <KeyGate what="this wallet's balances, rewards and arb stake" onUnlock={unlock} />
          ) : (
            <>
              {error && (
                <Alert kind="error" title={refused ? 'The client refused this API key' : 'Could not read the wallet'}>
                  {refused ? 'Check the key under Settings.' : error.message}
                </Alert>
              )}

              {balances && (
                <>
                  <div className={s.kpis}>
                    <Kpi label="Spendable" icon={<TokenIcon tokenId="ERG" size={22} />} sub="unreserved plain boxes">
                      {fmtErgAmount(balances.nanoErgs, 4)} <span className={s.unit}>ERG</span>
                    </Kpi>
                    <Kpi
                      label="Held for transactions"
                      sub={`${fmtInt(balances.reservedBoxes)} box${balances.reservedBoxes === 1 ? '' : 'es'} in flight or kept for your blocks`}
                    >
                      {fmtErgAmount(balances.reservedNanoErgs, 4)} <span className={s.unit}>ERG</span>
                    </Kpi>
                    <Kpi label="Tokens" sub={`${fmtInt(verifiedCount)} verified`}>
                      {fmtInt(tokens.length)}
                    </Kpi>
                    <Kpi
                      label="Claimable rewards"
                      sub={rewards ? `${fmtInt(rewards.unlockedBoxes)} of ${fmtInt(rewards.boxes)} boxes unlocked` : '—'}
                    >
                      {rewards ? fmtErgAmount(rewards.unlockedNanoErgs, 4) : '—'} <span className={s.unit}>ERG</span>
                    </Kpi>
                  </div>

                  <div className={s.row2}>
                    <div className={m.card}>
                      <div className={s.cardHead}>
                        <h3 className={m.cardTitle}>Primary address</h3>
                        <CopyButton text={balances.primaryAddress} title="Copy address" />
                      </div>
                      <div className={s.address}>{balances.primaryAddress}</div>
                      <p className={m.cardNote}>Change and swept rewards land here.</p>
                    </div>
                    <RewardsCard rewards={rewards} error={rewardsError} onClaimed={refresh} />
                  </div>

                  <ArbStakeCard arb={arb} error={arbError} onReclaimed={refresh} />

                  <TokensCard tokens={tokens} apiKey={apiKey} />
                </>
              )}

              {!balances && !error && (
                <div className={s.empty}>
                  <Spinner /> Reading the wallet…
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Layout>
  );
}
