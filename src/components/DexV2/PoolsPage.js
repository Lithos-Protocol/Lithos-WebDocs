import React, { useMemo, useState } from 'react';
import Link from '@docusaurus/Link';
import { useHistory } from '@docusaurus/router';
import { useBaseUrlUtils } from '@docusaurus/useBaseUrl';
import Shell, { V2_ROOT } from './Shell';
import { Callout, Icon, PairIcons, Pager, Seg, Tag, usePaged } from './ui';
import {
  VOL_STABLE_BPS,
  VOL_VOLATILE_BPS,
  fmtApr,
  fmtBps,
  fmtCompact,
  fmtPct,
  poolApr,
  poolFees,
  poolLiquidityErg,
  shortId,
  toNum,
} from './math';
import LpBenefitsModal from './LpBenefits';
import s from './dexv2.module.css';

function PoolsView({ st }) {
  const [filter, setFilter] = useState('all'); // 'all' | 'erg' | 'lit' | 'mine'
  const [search, setSearch] = useState('');
  const [benefitsOpen, setBenefitsOpen] = useState(false);
  const history = useHistory();
  const { withBaseUrl } = useBaseUrlUtils();

  const shareByPool = useMemo(() => {
    const map = new Map();
    for (const pr of st.provisions || []) {
      map.set(pr.poolId, (map.get(pr.poolId) || 0) + Number(pr.shareBps || 0));
    }
    for (const pos of st.positions || []) {
      map.set(pos.positionId, 10000);
    }
    return map;
  }, [st.provisions, st.positions]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (st.pools || [])
      .map((p) => {
        const tx = st.tokens[p.tokenX] ?? { tokenId: p.tokenX, ticker: shortId(p.tokenX, 4, 2), name: '' };
        const ty = st.tokens[p.tokenY] ?? { tokenId: p.tokenY, ticker: shortId(p.tokenY, 4, 2), name: '' };
        const liq = poolLiquidityErg(p, st.tokens);
        const vol = toNum(p.volume24hErg || 0, 9);
        const apr = poolApr(p, st.tokens);
        const fees = poolFees(p);
        const myBps = shareByPool.get(p.poolId) || 0;
        return { p, tx, ty, liq, vol, apr, fees, myBps };
      })
      .filter(({ p, tx, ty, myBps }) => {
        if (filter === 'erg' && p.tokenX !== 'ERG' && p.tokenY !== 'ERG') return false;
        if (filter === 'lit' && p.tokenX !== st.litTokenId && p.tokenY !== st.litTokenId) return false;
        if (filter === 'mine' && myBps <= 0) return false;
        if (q) {
          const hay = `${tx.ticker} ${tx.name} ${ty.ticker} ${ty.name} ${p.poolId}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.p.isHub ? 1 : 0) - (a.p.isHub ? 1 : 0) || b.liq - a.liq);
  }, [st.pools, st.tokens, st.litTokenId, shareByPool, filter, search]);
  const paged = usePaged(rows, 10, `${filter}|${search}`);

  return (
    <div className={s.pageStack}>
      <div className={s.pageHead}>
        <div>
          <h1>Liquidity pools</h1>
          <p>Compare trading volume, fees and returns across V2 pools.</p>
        </div>
        <div className={s.pageActions}>
          <Link to={`${V2_ROOT}/create`} className={s.primaryLinkBtn}>
            <Icon name="plus" size={15} />
            Create pool
          </Link>
        </div>
      </div>

      <div className={s.filterBar}>
        <div className={s.filterGroup}>
          <Seg
            label="Filter pools"
            options={[
              ['all', 'All'],
              ['erg', 'ERG pairs'],
              ['lit', 'LIT pairs'],
              ['mine', 'Mine'],
            ]}
            value={filter}
            onChange={setFilter}
          />
          <button type="button" className={s.benefitsBtn} onClick={() => setBenefitsOpen(true)}>
            <Icon name="shieldCheck" size={14} />
            LP Benefits
          </button>
        </div>
        <label className={`${s.search} ${s.searchSm}`}>
          <Icon name="search" size={14} />
          <input
            placeholder="Filter by token or pool ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>

      {st.poolsTruncated && (
        <Callout tone="warn" icon="info">
          The client returned a truncated pool list. Only the deepest pools are shown — search by token or open a pool by
          ID to reach the rest.
        </Callout>
      )}

      <section className={s.tablePanel} aria-label="V2 pools">
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Pair</th>
                <th>Type</th>
                <th className={s.numCol}>Liquidity</th>
                <th className={s.numCol}>24h volume</th>
                <th className={s.numCol} title="Annualized 24h pool fees divided by active liquidity">Est. APR</th>
                <th className={s.numCol} title="Daily realized price volatility over the last 7 days">Daily move</th>
                <th className={s.numCol}>Protected / Public</th>
                <th className={s.numCol}>Your share</th>
                <th aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {paged.rows.map(({ p, tx, ty, liq, vol, apr, fees, myBps }, i) => {
                const href = `${V2_ROOT}/pool?id=${encodeURIComponent(p.poolId)}`;
                return (
                  <tr
                    key={p.poolId}
                    className={s.tableRow}
                    style={{ '--i': Math.min(i, 12) }}
                    onClick={() => history.push(withBaseUrl(href))}
                  >
                    <td>
                      <div className={s.pairCell}>
                        <PairIcons a={p.tokenX} b={p.tokenY} tickerA={tx.ticker} tickerB={ty.ticker} size={24} />
                        <span>
                          <strong>
                            {tx.ticker} / {ty.ticker}
                          </strong>
                          <small>{shortId(p.poolId, 6, 4)}</small>
                        </span>
                      </div>
                    </td>
                    <td>
                      {p.isHub ? (
                        <Tag tone="prot"><Icon name="cube" size={12} /> Hub</Tag>
                      ) : p.kind === 'CL' ? (
                        <Tag tone="ask">CL</Tag>
                      ) : (
                        <Tag tone="plain">Full range</Tag>
                      )}
                    </td>
                    <td className={s.numCol}>{fmtCompact(liq)} ERG</td>
                    <td className={s.numCol}>{vol > 0 ? `${fmtCompact(vol)} ERG` : '—'}</td>
                    <td className={s.numCol}>
                      {apr != null && apr > 0 ? (
                        <span className={s.good}>{fmtApr(apr)}</span>
                      ) : (
                        <span className={s.dimText}>—</span>
                      )}
                    </td>
                    <td className={s.numCol}>
                      {p.volatility7dBps != null || p.volatility24hBps != null ? (
                        (() => {
                          const v = Number(p.volatility7dBps ?? p.volatility24hBps);
                          const tone = v >= VOL_VOLATILE_BPS ? s.warn : v <= VOL_STABLE_BPS ? s.good : '';
                          return (
                            <span className={s.cellStack}>
                              <span className={tone}>{fmtBps(v)}</span>
                              {p.kind === 'CL' && p.timeInRangePct != null && (
                                <small>{fmtPct(Number(p.timeInRangePct) / 100, 0)} in range</small>
                              )}
                            </span>
                          );
                        })()
                      ) : (
                        <span className={s.dimText}>—</span>
                      )}
                    </td>
                    <td className={s.numCol}>
                      <span className={s.feeProt} title="Protected fee"><Icon name="shieldCheck" size={13} /> {fmtBps(fees.protectedBps)}</span>
                      <span className={s.dimSlash}> / </span>
                      <span>{fmtBps(fees.publicBps)}</span>
                    </td>
                    <td className={s.numCol}>
                      {myBps > 0 ? (
                        <span className={s.good}>{p.kind === 'CL' ? 'Owner' : fmtPct(myBps / 10000)}</span>
                      ) : (
                        <span className={s.dimText}>—</span>
                      )}
                    </td>
                    <td className={s.numCol}>
                      <Link
                        to={href}
                        className={s.rowArrow}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Open ${tx.ticker}/${ty.ticker} pool`}
                      >
                        <Icon name="right" size={15} />
                      </Link>
                    </td>
                  </tr>
                );
              })}
              {!rows.length && (
                <tr>
                  <td colSpan={9} className={s.tableEmpty}>
                    {st.loading ? 'Loading V2 pools…' : 'No pools match this filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pager page={paged.page} pages={paged.pages} onPage={paged.setPage} />
      </section>

      {benefitsOpen && <LpBenefitsModal st={st} onClose={() => setBenefitsOpen(false)} />}
    </div>
  );
}

/** LithosDex V2 Pools directory (`/dex/v2/pools`). */
export default function PoolsPage() {
  return (
    <Shell view="pools" title="Pools" description="Browse LithosDex V2 hubs, full-range pools and concentrated-liquidity positions.">
      {(st) => <PoolsView st={st} />}
    </Shell>
  );
}
