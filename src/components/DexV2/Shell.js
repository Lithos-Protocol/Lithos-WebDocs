import React, { useEffect, useRef, useState } from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import { dx, useDexV2 } from './store';
import { Icon, useDismiss } from './ui';
import { ClientSettingsModal } from './Overlays';
import { fmtNanoErg } from './math';
import s from './dexv2.module.css';

export const V2_ROOT = '/dex/v2';

const NAV = [
  ['swap', 'Swap', V2_ROOT],
  ['pools', 'Pools', `${V2_ROOT}/pools`],
  ['positions', 'Positions', `${V2_ROOT}/positions`],
  ['auctions', 'Auctions', `${V2_ROOT}/auctions`],
];

/**
 * Shared LithosDex V2 shell: slim sticky frosted app bar matching SigmaFi's finish,
 * block height & connection status, open Orders pill, ERG balance, client settings menu,
 * and toast host.
 */
export default function Shell({ view = 'swap', title, description, children }) {
  const st = useDexV2();
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef(null);
  const menuRef = useRef(null);
  const mark = useBaseUrl('/img/lithos-mark.png');
  useDismiss(menuRef, menuOpen, () => setMenuOpen(false));

  // Measure the floating site navbar so the sticky app bar lands flush under it.
  useEffect(() => {
    const nav = document.querySelector('.navbar');
    if (!nav || !root.current) return undefined;
    const set = () => root.current?.style.setProperty('--dx-top', `${Math.round(nav.getBoundingClientRect().height)}px`);
    const ro = new ResizeObserver(set);
    ro.observe(nav);
    set();
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!st.toast) return undefined;
    const t = setTimeout(() => dx.clearToast(), 5200);
    return () => clearTimeout(t);
  }, [st.toast?.id]);

  const openOrders = (st.orders || []).filter(
    (o) => o.status === 'pending' || o.status === 'open' || o.status === 'filling',
  ).length;
  const auctionCount = (st.auctions || []).length;

  return (
    <Layout
      title={title ? `${title} · LithosDex V2` : 'LithosDex V2'}
      description={description || 'LithosDex V2: protected and public swaps, TWAP streams, pools, CL positions and rollup fee auctions.'}
    >
      <div className={s.app} ref={root}>
        <header className={s.bar}>
          <div className={`${s.wrap} ${s.barIn}`}>
            <Link to={V2_ROOT} className={s.brand}>
              <img src={mark} alt="" width={26} height={26} />
              <span className={s.brandText}>
                Lithos<b>Dex</b>
              </span>
              <small>V2</small>
            </Link>

            <nav className={s.nav} aria-label="LithosDex V2">
              {NAV.map(([id, label, to]) => {
                const active =
                  view === id ||
                  (id === 'pools' && (view === 'pool' || view === 'create')) ||
                  (id === 'positions' && view === 'new-position');
                const badge = id === 'auctions' && auctionCount > 0 ? auctionCount : null;
                return (
                  <Link key={id} to={to} aria-current={active ? 'page' : undefined}>
                    {label}
                    {badge != null && <b>{badge}</b>}
                  </Link>
                );
              })}
            </nav>

            <div className={s.barRight}>
              <button
                type="button"
                className={`${s.chip} ${!st.connected ? s.chipWarn : ''}`}
                title={
                  st.connected
                    ? `Connected to Lithos Client${st.network ? ` (${st.network})` : ''} · Block #${st.height.toLocaleString('en-US')}`
                    : st.error || 'Client offline — click to configure'
                }
                onClick={() => (!st.connected ? dx.openSettings() : dx.refresh())}
              >
                <i className={`${s.statusDot} ${st.connected ? s.dotLive : s.dotOff}`} />
                {st.connected ? `#${st.height.toLocaleString('en-US')}` : st.loading ? 'Connecting…' : 'Offline'}
              </button>

              {openOrders > 0 && (
                <Link className={`${s.chip} ${s.ordersPill}`} to={`${V2_ROOT}#dx-orders`}>
                  <i />
                  {openOrders} {openOrders === 1 ? 'order' : 'orders'}
                </Link>
              )}

              {st.hasKey && st.wallet ? (
                <span className={`${s.chip} ${s.walletChip}`} title={`Wallet ${st.wallet.primaryAddress || ''}`}>
                  <Icon name="wallet" size={13} />
                  {fmtNanoErg(st.balances.ERG, 2)} ERG
                </span>
              ) : (
                <button type="button" className={`${s.chip} ${s.connectChip}`} onClick={dx.openSettings}>
                  <Icon name="lock" size={12} />
                  {st.hasKey ? 'Unlock' : 'Connect client'}
                </button>
              )}

              <div className={s.menuWrap} ref={menuRef}>
                <button
                  type="button"
                  className={`${s.iconBtn} ${menuOpen ? s.iconOn : ''}`}
                  aria-label="Client menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <Icon name="dots" size={18} stroke={2.6} />
                </button>
                {menuOpen && (
                  <div className={s.menu} role="menu">
                    <button
                      type="button"
                      onClick={() => {
                        dx.refresh();
                        setMenuOpen(false);
                      }}
                    >
                      <Icon name="refresh" size={15} />
                      <span>
                        <strong>Refresh now</strong>
                        <small>{st.connected ? `Synced at #${st.height.toLocaleString('en-US')}` : 'Retry connection'}</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        dx.openSettings();
                        setMenuOpen(false);
                      }}
                    >
                      <Icon name="lock" size={15} />
                      <span>
                        <strong>Client settings</strong>
                        <small>{st.hasKey ? 'API key configured · edit URL or poll' : 'Set client URL & API key to sign'}</small>
                      </span>
                    </button>
                    <div className={s.menuSep} />
                    <Link to="/dex" onClick={() => setMenuOpen(false)}>
                      <Icon name="external" size={15} />
                      <span>
                        <strong>Open LithosDex V1</strong>
                        <small>Legacy single-pool UI during migration</small>
                      </span>
                    </Link>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        <main className={`${s.wrap} ${s.main}`}>
          {!st.connected && !st.loading && (
            <div className={s.offlineBanner}>
              <Icon name="alert" size={16} />
              <span>
                <strong>Lithos Client unreachable.</strong> {st.error || 'Start Lithos Client or update its URL in client settings.'}
              </span>
              <button type="button" className={s.ghostSm} onClick={dx.openSettings}>
                Settings
              </button>
              <button type="button" className={s.ghostSm} onClick={() => dx.refresh()}>
                Retry
              </button>
            </div>
          )}
          {typeof children === 'function' ? children(st) : children}
        </main>

        {st.settingsOpen && <ClientSettingsModal st={st} onClose={dx.closeSettings} />}

        {st.toast && (
          <div
            className={`${s.toast} ${
              st.toast.tone === 'plain' ? s.toastPlain : st.toast.tone === 'warn' ? s.toastWarn : st.toast.tone === 'bad' ? s.toastBad : ''
            }`}
            key={st.toast.id}
            role="status"
          >
            <Icon
              name={st.toast.tone === 'plain' ? 'info' : st.toast.tone === 'warn' || st.toast.tone === 'bad' ? 'alert' : 'check'}
              size={16}
              stroke={2.4}
            />
            <span>
              <strong>{st.toast.text}</strong>
              {st.toast.sub && <small>{st.toast.sub}</small>}
            </span>
            <button type="button" onClick={dx.clearToast} aria-label="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
      </div>
    </Layout>
  );
}
