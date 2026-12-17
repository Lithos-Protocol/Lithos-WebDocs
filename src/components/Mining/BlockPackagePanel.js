import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import s from './styles.module.css';
import * as api from './api';
import { useMining } from './MiningLayout';
import BlockCube from './BlockCube';
import TxStackList from './TxStackList';
import CompositionPanel from './CompositionPanel';
import PackageSettings from './PackageSettings';
import { NETWORKS } from './trade';
import { stripes } from './paint';
import { groupUnits } from './packageGroups';
import { Alert, Spinner } from '../Dex/ui';
import { big, fmtAge, fmtErgAmount, fmtErgMin, fmtInt, fmtNum, fmtPct, fullTime, shortId } from './format';

/*
 * One colour per transaction kind.
 *
 * These are `CandidateTx.kind` values, which are a different vocabulary from the accounting keys
 * the statistics endpoints use — a candidate says `nisp-submission` where the totals say
 * `rollup.submission`. Genesis is the Lithos purple because it is the transaction that makes the
 * block a Lithos block at all. An unrecognised kind falls back to slate rather than being dropped.
 */
const KIND_COLORS = {
  genesis: '#a855f7',
  /*
   * Rose. The top-up caps the stack flush against the mempool motes, so it has to sit far from
   * their blue — but the obvious pick there, a yellow-green, is an acid colour at this saturation
   * and glares against a dark card. Rose is the other end of the same contrast without the glare.
   */
  'holding-topup': '#f43f5e',
  'holding-transform': '#22d3ee',
  'eval-transform': '#34d399',
  'nisp-submission': '#60a5fa',
  // Defined but not currently reachable: a fraud proof cannot be built fee-less, so it is
  // broadcast on its own rather than admitted to a package. Kept for when that path lands, and
  // pushed deeper than the default red so it would stay clear of the top-up's rose.
  'fraud-proof': '#dc2626',
  payout: '#fbbf24',
  activate: '#c084fc',
  clear: '#e879f9',
  'lithosdex-batch': '#2dd4bf',
  // The batch's teal, striped: LithosDex token/token pools, batched apart from the ERG pools.
  'lithosdex-t2t-batch': '#2dd4bf',
  // The batch's teal, darker, so a pool flush reads as LithosDex work without passing for a batch.
  'lithosdex-flush': '#0d9488',
  // The flush's teal, striped: a token/token pool flush.
  'lithosdex-t2t-flush': '#0d9488',
  'ergodex-batch': '#f472b6',
  // LithosDex V2: shades of indigo and violet. The settlement chain covers the producer split, the batches and the
  // sweep; its hub flush is darker, as for V1. Rollup fee work is violet, the auction sweep striped.
  'lithosdex-v2-settlement': '#6366f1',
  'lithosdex-v2-flush': '#4338ca',
  'lithosdex-v2-fees': '#a78bfa',
  'lithosdex-v2-auction-resale': '#7c3aed',
  'lithosdex-v2-auction-sweep': '#7c3aed',
  'storage-rent': '#fb923c',
  // The arb stage's kinds.
  arb: '#c43e00', // a pool cycle through ErgoDEX pools; an older client sends every arb leg as this
  'arb-lithosdex': '#ec816e', // a pool cycle with a LithosDex leg
  'arb-machina': '#a0c268', // a Machina order filled through a LithosDex ERG pool
  'arb-grid': '#f4783f', // a Machina token/token grid: its fill and the sale of its gap
  'arb-zc': '#fdba74', // SigmaFi ZC collateral bought and sold through pools
  // The Extensions section's indigo, the one hue free between NISP blue and activate violet.
  'difficulty-forward': '#818cf8',
  // Lime, free in this palette: first-generation SigmaFi liquidations, from older clients.
  'sigmafi-liquidation': '#a3e635',
  // SigmaFi ZC: shades of the same lime, related kinds sharing a shade, one of them striped.
  'sigmafi-zc-pack': '#84cc16', // liquidations, expiry refunds and refreshes packed together
  'sigmafi-zc-refresh': '#84cc16',
  'sigmafi-zc-match-order': '#bef264',
  'sigmafi-zc-match-ask': '#d9f99d',
  'sigmafi-zc-mint-shares': '#65a30d',
  'sigmafi-zc-pull': '#65a30d',
  'sigmafi-zc-mint-wrap': '#4d7c0f',
  'sigmafi-zc-wrap-refresh': '#4d7c0f',
  'mempool-ancestor': '#64748b',
};
const FALLBACK = '#475569';
const colorOf = (kind) => KIND_COLORS[kind] ?? FALLBACK;

/** Kinds drawn striped, told apart from a kind of the same hue by pattern. */
const STRIPED = new Set(['lithosdex-t2t-batch', 'lithosdex-t2t-flush', 'difficulty-forward', 'storage-rent', 'fraud-proof',
  'holding-topup', 'sigmafi-zc-refresh', 'sigmafi-zc-pull', 'sigmafi-zc-wrap-refresh', 'lithosdex-v2-auction-sweep']);
/** A kind's CSS background: its colour, striped for the kinds above. The cube draws its own stripes. */
const paintOf = (kind) => (STRIPED.has(kind) ? stripes(colorOf(kind)) : colorOf(kind));

/** Plainer names than the wire kinds, for a legend someone has to read at a glance. */
const KIND_LABELS = {
  genesis: 'genesis',
  'holding-topup': 'holding top-up',
  'holding-transform': 'holding transform',
  'eval-transform': 'eval transform',
  'nisp-submission': 'NISP submission',
  'fraud-proof': 'fraud proof',
  payout: 'payout',
  activate: 'activate',
  clear: 'clear',
  'lithosdex-batch': 'LithosDex batch',
  'lithosdex-t2t-batch': 'LithosDex token/token batch',
  'lithosdex-flush': 'LithosDex flush',
  'lithosdex-t2t-flush': 'LithosDex token/token flush',
  'ergodex-batch': 'ErgoDEX batch',
  'lithosdex-v2-settlement': 'LithosDex V2 settlement',
  'lithosdex-v2-flush': 'LithosDex V2 flush',
  'lithosdex-v2-fees': 'LithosDex V2 rollup fees',
  'lithosdex-v2-auction-resale': 'LithosDex V2 auction resale',
  'lithosdex-v2-auction-sweep': 'LithosDex V2 auction sweep',
  'storage-rent': 'storage rent',
  arb: 'arb',
  'arb-lithosdex': 'arb · LithosDex',
  'arb-machina': 'arb · Machina',
  'arb-grid': 'arb · grid',
  'arb-zc': 'arb · ZC collateral',
  'difficulty-forward': 'difficulty forward',
  'sigmafi-liquidation': 'SigmaFi liquidation',
  'sigmafi-zc-pack': 'ZC · liquidations and refunds',
  'sigmafi-zc-refresh': 'ZC · bond refresh',
  'sigmafi-zc-match-order': 'ZC · order fill',
  'sigmafi-zc-match-ask': 'ZC · ask fill',
  'sigmafi-zc-mint-shares': 'ZC · share mint',
  'sigmafi-zc-pull': 'ZC · share pull',
  'sigmafi-zc-mint-wrap': 'ZC · wrap',
  'sigmafi-zc-wrap-refresh': 'ZC · wrap refresh',
  'mempool-ancestor': 'mempool ancestor',
};
const labelOf = (kind) => KIND_LABELS[kind] ?? kind;

/** A group's positions in the stack: a range when its members sit together, first and last when spread. */
const positionsOf = (unit) =>
  `${unit.position + 1}${unit.lastPosition - unit.position === unit.count - 1 ? '–' : '…'}${unit.lastPosition + 1}`;

/**
 * `value`, or the one from the last render while it serialises the same. Each refresh hands over a new object, so
 * holding the old one while nothing in it changed lets every memo below it, and the cube, skip the redraw.
 */
function useStable(value) {
  const held = useRef({ key: null, value: null });
  const key = value == null ? null : JSON.stringify(value);
  if (held.current.key !== key) held.current = { key, value };
  return held.current.value;
}

/** The transactions a group stands for, listed only when asked for. */
function GroupMembers({ unit, total, onClose }) {
  return (
    <div className={s.members}>
      <div className={s.membersHead}>
        <span className={s.stackSwatch} style={{ background: paintOf(unit.kind) }} />
        <span className={s.membersTitle}>{labelOf(unit.kind)}</span>
        <span className={s.stackListMeta}>
          {unit.count} tx · positions {positionsOf(unit)} of {total}
        </span>
        <button type="button" className={`${s.pageBtn} ${s.membersClose}`} onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className={s.membersGrid}>
        {unit.members.map((tx) => (
          <div key={tx.id} className={s.memberCell}>
            <span className={s.memberId} title={tx.id}>
              {tx.id}
            </span>
            <span className={s.memberSub}>
              #{tx.position + 1} · {fmtInt(tx.sizeBytes)} B · {fmtInt(tx.cost)}
              {big(tx.revenueNanoErg) > 0n && (
                <>
                  {' · '}
                  <span className={s.txErg}>{fmtErgMin(tx.revenueNanoErg, 4)} ERG</span>
                </>
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const EMPTY = [];
const ANCESTOR = 'mempool-ancestor';
const GENESIS = 'genesis';
const TOPUP = 'holding-topup';

/**
 * Stack order, bottom to top: genesis, everything admitted, then the holding top-up.
 *
 * This is the order the node applies them in, standing up. Genesis founds the block and belongs at
 * the base; the top-up is the last thing this client contributes, so it sits directly beneath the
 * volume the node fills from its own mempool — which is what actually comes next in the block.
 * Reversing it put the top-up at the floor and left the mempool resting on the genesis, which is
 * the opposite of the order the block is built in.
 *
 * `position` carries the original index through, so a member still knows where it really sits.
 */
function stackOrder(txs) {
  const indexed = txs.map((tx, position) => ({ ...tx, position }));
  const genesis = indexed.filter((t) => t.kind === GENESIS);
  const topUp = indexed.filter((t) => t.kind === TOPUP);
  const rest = indexed.filter((t) => t.kind !== TOPUP && t.kind !== GENESIS);
  return [...genesis, ...rest, ...topUp];
}

const AXES = [
  { id: 'bytes', label: 'BYTES' },
  { id: 'cost', label: 'COST' },
];

/*
 * Three containers, because they answer different questions and no single one answers all of them.
 * A Lithos package is typically a few percent of a block, so drawn against the block its slabs are
 * hairlines — true, but useless for comparing them. Drawn against itself they are legible but say
 * nothing about how much of the block is claimed. Both views are needed, so both are offered.
 */
const SCALES = [
  { id: 'self', label: 'PACKAGE' },
  { id: 'package', label: 'ALLOWANCE' },
  { id: 'block', label: 'WHOLE BLOCK' },
];

const SCALE_NAMES = {
  self: 'package itself',
  package: "package's allowance",
  block: 'whole block',
};

/** A labelled fill meter. Both budgets get one, so neither is hidden behind the cube's toggle. */
function Meter({ label, used, limit, share, color, unit }) {
  const pct = limit > 0 ? Math.min(1, used / limit) : null;
  const sharePct = limit > 0 && share > 0 ? Math.min(1, share / limit) : null;
  return (
    <div className={s.meter}>
      <div className={s.meterHead}>
        <span className={s.railName}>{label}</span>
        <span className={s.meterVal}>
          {fmtInt(used)}
          <span className={s.railUnit}>{unit}</span>
          {limit > 0 && <span className={s.meterOf}> / {fmtInt(limit)}</span>}
        </span>
      </div>
      <div className={s.meterTrack}>
        {pct != null && (
          <div
            className={s.meterFill}
            style={{ width: `${Math.max(pct * 100, pct > 0 ? 0.6 : 0)}%`, background: color }}
          />
        )}
        {sharePct != null && sharePct < 1 && (
          <div className={s.meterMark} style={{ left: `${sharePct * 100}%` }} />
        )}
      </div>
      <div className={s.railSub}>
        {pct == null
          ? 'the node did not report this limit'
          : `${fmtPct(pct, pct < 0.01 ? 3 : 2)} of the ${
              share > 0 && share < limit ? 'block' : 'limit'
            }${sharePct != null && sharePct < 1 ? ` · allowance marked at ${fmtPct(sharePct, 0)}` : ''}`}
      </div>
    </div>
  );
}

export default function BlockPackagePanel() {
  const { stats, loading, refresh, tick } = useMining();
  const [axis, setAxis] = useState('bytes');
  const [scale, setScale] = useState('package');
  const [hovered, setHovered] = useState(null);
  const [focused, setFocused] = useState(null);
  const [openGroup, setOpenGroup] = useState(null);
  const [settings, setSettings] = useState(null);
  const [settingsError, setSettingsError] = useState(null);
  const [network, setNetwork] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  // A failed read keeps the last settings shown: they only change when the client restarts.
  const loadSettings = useCallback(
    () =>
      Promise.all([
        api
          .getCandidateSettings()
          .then((c) => {
            setSettings(c);
            setSettingsError(null);
          })
          .catch((e) => setSettingsError(e)),
        api
          .getInfo()
          .then((i) => setNetwork(i?.network ?? null))
          .catch(() => {}),
      ]),
    [],
  );

  // Re-read on the layout's tick too, since saving the settings panel can move the base URL.
  useEffect(() => {
    loadSettings();
  }, [loadSettings, tick]);

  const refreshNow = () => {
    setRefreshing(true);
    Promise.all([refresh(), loadSettings()]).finally(() => setRefreshing(false));
  };

  const blockSeconds = NETWORKS[network]?.blockSeconds ?? null;

  const stratum = stats?.local?.stratum;
  const job = stratum?.activeJob;
  const pkg = useStable(job?.blockPackage);

  // The stack and its grouping depend on the package alone, so switching the measure reuses them.
  const stack = useMemo(() => {
    const txs = stackOrder(pkg?.transactions ?? []);
    return { txs, units: groupUnits(txs) };
  }, [pkg]);

  const model = useMemo(() => {
    if (!pkg) return null;
    const { txs, units } = stack;
    const valueOf = (tx) => Number(big(axis === 'bytes' ? tx.sizeBytes : tx.cost));

    const usedBytes = Number(big(pkg.knownSizeBytes));
    const usedCost = Number(big(pkg.knownCost));
    const blockBytes = pkg.blockMaxSizeBytes == null ? 0 : Number(big(pkg.blockMaxSizeBytes));
    const blockCost = pkg.blockMaxCost == null ? 0 : Number(big(pkg.blockMaxCost));
    const shareBytes = pkg.packageMaxSizeBytes == null ? 0 : Number(big(pkg.packageMaxSizeBytes));
    const shareCost = pkg.packageMaxCost == null ? 0 : Number(big(pkg.packageMaxCost));

    const used = axis === 'bytes' ? usedBytes : usedCost;
    const limitFor = (which) => {
      if (which === 'self') return used;
      if (axis === 'bytes') return which === 'block' ? blockBytes : shareBytes;
      return which === 'block' ? blockCost : shareCost;
    };

    const capacity = limitFor(scale);

    return {
      txs,
      units,
      slabs: units.map((unit, i) => ({
        id: unit.id ?? `tx-${i}`,
        value: valueOf(unit),
        color: colorOf(unit.kind),
        striped: STRIPED.has(unit.kind),
        ghost: unit.proofLeafMatched === false,
        count: unit.group ? unit.count : 1,
      })),
      // Falls back to the package's own total so the cube still draws something when the node's
      // limits are missing — with the caption saying the container is the package, not a limit.
      capacity: capacity > 0 ? capacity : used,
      // Whether the node gave us a denominator at all, which is separate from the container in use:
      // the PACKAGE view scales against the package itself and needs no limit.
      haveLimits: (axis === 'bytes' ? blockBytes : blockCost) > 0,
      markers:
        scale === 'block' && limitFor('package') > 0
          ? [{ id: 'allowance', at: limitFor('package'), color: 'rgba(251,191,36,0.9)' }]
          : [],
      used,
      usedBytes,
      usedCost,
      blockBytes,
      blockCost,
      shareBytes,
      shareCost,
      kinds: [...new Set(txs.map((t) => t.kind))],
      ancestors: txs.filter((t) => t.kind === ANCESTOR),
      // An ancestor's cost is 0 when the node reported none, which is "unmeasured", not "free".
      // Counting those as zero would understate how much of the cost budget the package really
      // needs, so they are called out rather than folded into the totals silently.
      uncostedAncestors: txs.filter((t) => t.kind === ANCESTOR && !(Number(big(t.cost)) > 0)).length,
    };
  }, [pkg, stack, axis, scale]);

  if (loading && !stats) return <div className={s.card}>Loading…</div>;

  const refreshButton = (
    <button className={s.gearBtn} onClick={refreshNow} disabled={refreshing} type="button">
      {refreshing ? <Spinner /> : '↻'} Refresh
    </button>
  );

  if (!job) {
    return (
      <>
        <div className={s.card}>
          <div className={s.cardHead}>
            <h3 className={s.cardTitle}>No job being served</h3>
            <div className={s.controls}>
              <span className={s.label}>{stratum?.status ?? 'unknown'}</span>
              {refreshButton}
            </div>
          </div>
          <p className={s.cardNote} style={{ fontSize: 13 }}>
            {stratum?.status === 'disabled'
              ? 'The Stratum server is not running, so this client is not serving work.'
              : 'The client has not published a job yet. It appears here as soon as one is broadcast.'}
          </p>
        </div>
        <PackageSettings settings={settings} error={settingsError} blockSeconds={blockSeconds} />
      </>
    );
  }

  // The detail box follows the pointer, and falls back to the selection so its button can be reached.
  const shownIndex = hovered ?? focused;
  const hoveredTx = shownIndex != null ? model?.units?.[shownIndex] : null;
  const shownGroup = hoveredTx?.group ? hoveredTx : null;
  const openUnit = openGroup ? model?.units?.find((u) => u.id === openGroup) : null;
  const totalTxs = model?.txs?.length ?? 0;

  return (
    <>
      {/* ---- Job header ---- */}
      <div className={s.hero}>
        <div className={`${s.card} ${s.jobCard}`}>
          <div className={s.cardHead}>
            <h3 className={s.cardTitle}>Block {fmtInt(job.height)}</h3>
            <span className={`${s.chip} ${s.chipMode}`}>{job.mode}</span>
          </div>
          <div className={s.rows}>
            <div className={s.kv}>
              <span className={s.kvKey}>Job</span>
              <span className={s.kvVal} title={job.jobId}>
                {job.jobId}
              </span>
            </div>
            <div className={s.kv}>
              <span className={s.kvKey}>Published</span>
              <span className={`${s.kvVal} ${s.kvValDim}`} title={fullTime(job.publishedAt)}>
                {fmtAge(job.publishedAt) ?? '—'} ago
              </span>
            </div>
            <div className={s.kv}>
              <span className={s.kvKey}>Parent</span>
              <span className={`${s.kvVal} ${s.kvValDim}`} title={job.parentId}>
                {shortId(job.parentId)}
              </span>
            </div>
            <div className={s.kv}>
              <span className={s.kvKey}>Revision</span>
              <span className={s.kvVal}>{fmtInt(pkg?.revision ?? 0)}</span>
            </div>
            <div className={s.kv}>
              <span className={s.kvKey}>Extra txs</span>
              <span
                className={`${s.kvVal} ${settings ? (settings.blockTransactions ? s.srcOn : s.kvValWarn) : s.kvValDim}`}
                title="stratum.candidate.blockTransactions"
              >
                {settings ? (settings.blockTransactions ? 'on' : 'off') : '—'}
              </span>
            </div>
            <div className={s.kv}>
              <span className={s.kvKey}>Connections</span>
              <span className={`${s.kvVal} ${s.kvValDim}`}>
                {fmtInt(stratum?.connectedConnections ?? 0)}
              </span>
            </div>
          </div>
          <div className={s.workMsg} title={job.workMessage}>
            <span className={s.kvKey}>work</span> {shortId(job.workMessage, 16, 16)}
          </div>
          <div className={s.jobActions}>
            <p className={s.cardNote}>The last publication this client broadcast to workers</p>
            {refreshButton}
          </div>
        </div>

        <div className={`${s.card} ${s.meterCard}`}>
          <div className={s.cardHead}>
            <h3 className={s.cardTitle}>Budgets</h3>
            <span className={s.label}>both limits at once</span>
          </div>
          <Meter
            label="Size"
            used={model?.usedBytes ?? 0}
            limit={model?.blockBytes ?? 0}
            share={model?.shareBytes ?? 0}
            color="linear-gradient(90deg, #38bdf8, #38bdf855)"
            unit=" B"
          />
          <Meter
            label="Validation cost"
            used={model?.usedCost ?? 0}
            limit={model?.blockCost ?? 0}
            share={model?.shareCost ?? 0}
            color="linear-gradient(90deg, #a855f7, #a855f755)"
            unit=""
          />
          <p className={s.cardNote} style={{ marginTop: 12 }}>
            A block is capped on both validation cost and transaction size.
            The amber mark is the slice of the block one Lithos package is allowed.
          </p>
        </div>

        <div className={`${s.card} ${s.revenueCard}`}>
          <div className={s.label}>Expected revenue</div>
          <div className={s.bigStat} style={{ marginTop: 8 }}>
            <span className={s.bigStatValue}>
              {fmtErgAmount(pkg?.expectedRevenueNanoErg ?? 0, 4)}
            </span>
            <span className={s.bigStatUnit}>ERG</span>
          </div>
          <p className={s.cardNote} style={{ marginTop: 10 }}>
            What this package proposes to earn if it is mined. Not confirmed income.
          </p>
          <div className={s.rows} style={{ marginTop: 14 }}>
            <div className={s.kv}>
              <span className={s.kvKey}>Transactions</span>
              <span className={s.kvVal}>{fmtInt(model?.txs?.length ?? 0)}</span>
            </div>
            <div className={s.kv}>
              <span className={s.kvKey}>Sources</span>
              <span className={`${s.kvVal} ${s.kvValDim}`}>
                {pkg?.sources?.length ? pkg.sources.join(', ') : 'none'}
              </span>
            </div>
          </div>
          {pkg?.lateSources?.length > 0 && (
            <div className={s.warnNote}>
              <span>
                <strong>{pkg.lateSources.join(', ')}</strong> missed the collection deadline, so
                nothing of theirs is in this package.
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ---- The cube ---- */}
      <div className={s.card}>
        <div className={s.cardHead}>
          <h3 className={s.cardTitle}>The candidate block</h3>
          <div className={s.controls}>
            <span className={s.label}>measure by</span>
            <div className={s.seg}>
              {AXES.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`${s.segBtn} ${axis === a.id ? s.segBtnOn : ''}`}
                  onClick={() => setAxis(a.id)}
                >
                  {a.label}
                </button>
              ))}
            </div>
            <span className={s.label}>against</span>
            <div className={s.seg}>
              {SCALES.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className={`${s.segBtn} ${scale === o.id ? s.segBtnOn : ''}`}
                  onClick={() => setScale(o.id)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={s.cubeLayout}>
          <TxStackList
            units={model?.units ?? EMPTY}
            total={totalTxs}
            paintOf={paintOf}
            labelOf={labelOf}
            hovered={hovered}
            onHover={setHovered}
            focused={focused}
            onFocus={setFocused}
            axis={axis}
          />

          <div className={s.cubeStage}>
            <BlockCube
              slabs={model?.slabs ?? EMPTY}
              capacity={model?.capacity ?? 0}
              markers={model?.markers ?? EMPTY}
              hovered={hovered}
              onHover={setHovered}
              focused={focused}
              onFocus={setFocused}
              limitLabel="The node did not report its block limits, so there is nothing to scale against."
            />
            <div className={s.cubeCaption}>
              {model?.haveLimits ? (
                <>
                  container is the <strong>{SCALE_NAMES[scale]}</strong>, measured in{' '}
                  {axis === 'bytes' ? 'bytes' : 'validation cost'}
                </>
              ) : (
                <>container is the package itself: the node reported no limits</>
              )}
            </div>
          </div>

          <div className={s.cubeSide}>
            {/* Hover detail sits beside the cube rather than floating, so it never covers a slab. */}
            {/*
              Fixed rows whether or not anything is hovered. The panel holding its size means the
              cube beside it never shifts under the pointer, which it did when the box grew.
            */}
            <div className={s.detailBox}>
              <div className={s.detailHead}>
                <span
                  className={s.swatch}
                  style={{ background: hoveredTx ? paintOf(hoveredTx.kind) : 'rgba(125,211,252,0.18)' }}
                />
                <span className={`${s.detailKind} ${hoveredTx ? '' : s.detailKindIdle}`}>
                  {hoveredTx ? labelOf(hoveredTx.kind) : 'no slab selected'}
                </span>
                {shownGroup && <span className={s.countChip}>×{shownGroup.count}</span>}
              </div>
              {shownGroup ? (
                <>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Size</span>
                    <span className={s.kvVal}>{fmtInt(shownGroup.sizeBytes)} B</span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Cost</span>
                    <span className={s.kvVal}>{fmtInt(shownGroup.cost)}</span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Earns</span>
                    <span className={`${s.kvVal} ${big(shownGroup.revenueNanoErg) > 0n ? s.txErg : s.kvValDim}`}>
                      {big(shownGroup.revenueNanoErg) > 0n ? `${fmtErgMin(shownGroup.revenueNanoErg, 4)} ERG` : '—'}
                    </span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Positions</span>
                    <span className={`${s.kvVal} ${s.kvValDim}`}>
                      {positionsOf(shownGroup)} of {totalTxs}
                    </span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Group</span>
                    <span className={`${s.kvVal} ${s.kvValDim}`}>
                      {shownGroup.ordinal} of {shownGroup.of} · {shownGroup.kindCount} tx
                    </span>
                  </div>
                  <button
                    type="button"
                    className={s.detailIds}
                    onClick={() => setOpenGroup(openGroup === shownGroup.id ? null : shownGroup.id)}
                  >
                    {openGroup === shownGroup.id ? 'hide ids' : `show ${shownGroup.count} ids`}
                  </button>
                </>
              ) : (
                <>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Size</span>
                    <span className={s.kvVal}>
                      {!hoveredTx
                        ? '—'
                        : hoveredTx.sizeBytes == null
                          ? 'unknown'
                          : `${fmtInt(hoveredTx.sizeBytes)} B`}
                    </span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Cost</span>
                    <span className={s.kvVal}>
                      {!hoveredTx
                        ? '—'
                        : hoveredTx.cost == null
                          ? 'unknown'
                          : Number(big(hoveredTx.cost)) === 0 && hoveredTx.kind === ANCESTOR
                            ? 'not reported'
                            : fmtInt(hoveredTx.cost)}
                    </span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Cost / byte</span>
                    <span className={`${s.kvVal} ${s.kvValDim}`}>
                      {hoveredTx && Number(big(hoveredTx.cost)) > 0 && hoveredTx.sizeBytes
                        ? fmtNum(Number(big(hoveredTx.cost)) / Number(hoveredTx.sizeBytes), 1)
                        : '—'}
                    </span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Position</span>
                    <span className={`${s.kvVal} ${s.kvValDim}`}>
                      {hoveredTx ? `${hoveredTx.position + 1} of ${totalTxs}` : '—'}
                    </span>
                  </div>
                  <div className={s.kv}>
                    <span className={s.kvKey}>Proof leaf</span>
                    <span
                      className={`${s.kvVal} ${hoveredTx && !hoveredTx.proofLeafMatched ? s.kvValWarn : s.kvValDim}`}
                    >
                      {!hoveredTx ? '—' : hoveredTx.proofLeafMatched ? 'matched' : 'unproven'}
                    </span>
                  </div>
                  <div className={s.detailId} title={hoveredTx?.id}>
                    {hoveredTx ? shortId(hoveredTx.id, 10, 10) : 'hover a slab or a row'}
                  </div>
                </>
              )}
            </div>

            {/* The list doubles as the legend for the slabs; this is the one thing it cannot show. */}
            <span className={s.legendRow}>
              <span className={s.moteSwatch} />
              mempool (not enumerable)
            </span>
          </div>
        </div>

        {openUnit && <GroupMembers unit={openUnit} total={totalTxs} onClose={() => setOpenGroup(null)} />}

        <p className={s.cardNote} style={{ marginTop: 14 }}>
          Every slice is one transaction this client supplied, stacked in the order the node applies
          them. The genesis founds the block at the base, everything admitted sits on above of it, while
          the holding top-up caps the package. Switching the measure re-weighs the same package against
          the cost or by transaction size. Mempool transactions are represented by space filled with dots,
          and can still contribute to block rewards indirectly through fee markets.
          {model?.ancestors?.length > 0 && (
            <>
              {' '}
              Unconfirmed <strong>mempool ancestors</strong> this package had to carry are included.
              {model.uncostedAncestors > 0 && (
                <>
                  {' '}
                  {model.uncostedAncestors === 1 ? 'One carries' : `${model.uncostedAncestors} carry`}{' '}
                  no cost from the node.
                </>
              )}
            </>
          )}
          {model?.slabs?.some((sl) => sl.ghost) && (
            <>
              {' '}
              A dashed outline means the node's proof did not confirm existence of that transaction.
            </>
          )}
          {model?.slabs?.some((sl) => sl.count > 1) && (
            <>
              {' '}
              Past 20 of a kind, every 20 draw as one block where the first of them sits; pick one from the
              list for its ids. Unproven or unmeasured transactions always draw alone.
            </>
          )}
        </p>
      </div>

      {(!pkg?.allSizesKnown || !pkg?.allCostsKnown) && (
        <div className={s.stackGap}>
          <Alert kind="info">
            Some transactions report no {!pkg?.allSizesKnown ? 'size' : ''}
            {!pkg?.allSizesKnown && !pkg?.allCostsKnown ? ' or ' : ''}
            {!pkg?.allCostsKnown ? 'cost' : ''}. Those are drawn at a hairline and left out of the
            totals, so every fill shown is a floor rather than the whole package.
          </Alert>
        </div>
      )}

      <CompositionPanel
        units={model?.units ?? EMPTY}
        paintOf={paintOf}
        labelOf={labelOf}
        hovered={hovered}
        onHover={setHovered}
      />

      <PackageSettings pkg={pkg} settings={settings} error={settingsError} blockSeconds={blockSeconds} />
    </>
  );
}
