import React, { useEffect, useRef, useState } from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import { useHistory } from '@docusaurus/router';
import { useBaseUrlUtils } from '@docusaurus/useBaseUrl';
import { useZc, zc } from './store';
import { BondMark, Icon, Seg, Coin, Tip } from './ui';
import { SettingsModal } from './modals';
import { num, setNow, setUnit } from './format';
import s from './zc.module.css';

export const ROOT = '/extensions/sigmafi';
/* history.push does not add the site base URL; Link does. */
export function useNav() { const history = useHistory(); const { withBaseUrl } = useBaseUrlUtils(); return path => history.push(withBaseUrl(path)); }
export const CREATE = [
  ['borrow', 'Borrow', 'Post an order with collateral', 'wallet'],
  ['lend', 'Lend', 'A yield-curve offer that buys bonds', 'curve'],
  ['sell', 'Sell a bond', 'List a bond or shares', 'swap'],
  ['auction', 'Sale auction', 'Sell a basket at a falling price', 'gavel'],
  ['shares', 'Split into shares', 'Turn a bond into 100 shares', 'layers'],
  ['wrap', 'Wrap an NFT', 'Make a LithosDex position safe to pledge', 'wrap'],
];

export function useOutside(ref, open, close) {
  useEffect(() => {
    if (!open) return;
    const click = e => { if (!ref.current?.contains(e.target)) close(); };
    const key = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', click); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key); };
  }, [open]);
}

export default function Shell({ view, title, children }) {
  const st = useZc();
  const go = useNav();
  const [create, setCreate] = useState(false), [menu, setMenu] = useState(false), [toast, setToast] = useState(null);
  const createRef = useRef(null), menuRef = useRef(null);
  useOutside(createRef, create, () => setCreate(false));
  useOutside(menuRef, menu, () => setMenu(false));
  const root = useRef(null), searchRef = useRef(null);
  // '/' jumps to the lookup box from anywhere that is not already a text field.
  useEffect(() => {
    const key = e => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target, tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      const box = searchRef.current;
      if (!box || !box.offsetParent) return;
      e.preventDefault(); box.focus(); box.select();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    // The site navbar floats with margins, so measure where it really ends.
    const nav = document.querySelector('.navbar');
    if (!nav || !root.current) return;
    const set = () => root.current?.style.setProperty('--zc-top', `${Math.round(nav.getBoundingClientRect().height)}px`);
    const ro = new ResizeObserver(set); ro.observe(nav); set();
    return () => ro.disconnect();
  }, []);
  useEffect(() => { if (st.notice) { setToast(st.notice); const t = setTimeout(() => setToast(null), 5200); return () => clearTimeout(t); } }, [st.notice?.id]);
  // Formatters read the chain height and the duration unit; keep them in step with the store.
  if (st.height > 0) setNow(st.height);
  setUnit(st.unit);

  const stale = !st.connected || st.oracle.missing || st.oracle.refreshPending || st.oracle.age > 30;
  const mine = st.positions.length + st.openOrders.length + st.openAsks.length + st.openOffers.length + st.openLots.length + st.mintRequests.length + st.wrapRequests.length;
  const search = e => { e.preventDefault(); const q = new FormData(e.currentTarget).get('q')?.toString().trim(); if (q) go(`${ROOT}/search?q=${encodeURIComponent(q)}`); };
  const link = (to, names, icon, label, badge) => <Link to={to} aria-current={names.includes(view) ? 'page' : undefined}><Icon name={icon} size={15} /><span>{label}</span>{badge ? <b>{badge}</b> : null}</Link>;

  const chainTip = !st.connected
    ? <><strong>{st.loading ? 'Connecting to Lithos Client…' : 'Lithos Client offline'}</strong><br />{st.error || 'Open the menu to configure the client URL or API key.'}</>
    : st.oracle.missing
      ? <><strong>Block #{num(st.height, 0, 0)}</strong><br />No confirmed ERG/USD oracle box found. Oracle-rule trades are paused.</>
      : <><strong>Block #{num(st.height, 0, 0)}</strong><br />ERG/USD oracle ${num(st.oracle.price, 2)}, {st.oracle.age} blocks old. {st.oracle.refreshPending ? 'Competing oracle pool refreshes in mempool: oracle trades wait a block.' : st.oracle.pending ? 'Oracle pool refreshing: trades price at this new rate, and a send may wait for the refresh to confirm.' : st.oracle.age > 30 ? 'Stale: oracle-rule fills and guarded trades are paused.' : 'Fresh enough for oracle-rule trades (60 blocks for bonds, 30 for offers).'}</>;

  const chainLabel = !st.connected
    ? (st.loading ? 'Connecting…' : 'Client offline')
    : `#${num(st.height, 0, 0)}${st.oracle.missing ? ' · no oracle' : ` · ERG $${num(st.oracle.price, 2)}${st.oracle.pending ? ' (refreshing)' : ''}`}`;

  return <Layout title={title ? `${title} · SigmaFi` : 'SigmaFi'} description="SigmaFi: a peer-to-peer bond market on Ergo (ZC Standard).">
    <div className={s.app} ref={root}>
      <div className={s.bar}>
        <div className={`${s.wrap} ${s.barIn}`}>
          <Link to={ROOT} className={s.brand}><BondMark kind="unit" size={30} title="SigmaFi" /><span className={s.brandText}>SigmaFi</span></Link>
          <nav className={s.nav} aria-label="SigmaFi">
            {link(ROOT, ['market', 'bond', 'offer'], 'chart', 'Market')}
            {link(`${ROOT}/auctions`, ['auctions'], 'gavel', 'Auctions', st.lots.length + st.vaults.length)}
            {link(`${ROOT}/portfolio`, ['portfolio'], 'wallet', 'Portfolio', mine)}
          </nav>
          <form className={s.barSearch} onSubmit={search} role="search"><Icon name="search" size={15} /><input ref={searchRef} name="q" placeholder="Bond, share, offer or box id" aria-label="Look up a bond or offer" aria-keyshortcuts="/" onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.blur(); }} /><kbd className={s.searchKey} aria-hidden="true">/</kbd></form>
          <div className={s.barRight}>
            <Seg size="sm" label="Market" value={st.market} onChange={zc.setMarket} options={[['SigUSD', <><Coin market="SigUSD" size={14} /><span className={s.hideSm}>SigUSD</span></>], ['ERG', <><Coin market="ERG" size={14} /><span className={s.hideSm}>ERG</span></>]]} />
            <Seg size="sm" label="Show durations in" className={s.unitSeg} value={st.unit} onChange={zc.setUnit} options={[['days', 'Days', 'Show durations in days and heights as dates'], ['blocks', 'Blocks', 'Show durations in blocks and heights as block numbers']]} />
            <Tip className={s.chainTip} content={chainTip}><span className={`${s.chain} ${stale ? s.stale : ''}`} onClick={!st.connected ? zc.openSettings : undefined} style={!st.connected ? { cursor: 'pointer' } : undefined}><i /><span>{chainLabel}</span></span></Tip>
            <div className={s.menuWrap} ref={menuRef}>
              <button className={s.iconBtn} onClick={() => setMenu(!menu)} aria-expanded={menu} aria-label="Client controls" title="Client controls"><Icon name="dots" size={18} /></button>
              {menu && <div className={s.menu} role="menu">
                {/* On phones the days / blocks toggle lives here, so the bar fits. */}
                <button className={s.menuUnit} onClick={() => { zc.setUnit(st.unit === 'days' ? 'blocks' : 'days'); setMenu(false); }}><Icon name="swap" /><span><strong>Show {st.unit === 'days' ? 'blocks' : 'days'}</strong><small>{st.unit === 'days' ? 'Durations in blocks, heights as block numbers' : 'Durations in days, heights as dates'}</small></span></button>
                <div className={`${s.menuSep} ${s.menuUnit}`} />
                <button onClick={() => { zc.refresh(); setMenu(false); }}><Icon name="reset" /><span><strong>Refresh now</strong><small>{st.connected ? `Snapshot rev ${st.revision}` : 'Retry connection'}</small></span></button>
                <button onClick={() => { zc.openSettings(); setMenu(false); }}><Icon name="lock" /><span><strong>Client settings</strong><small>{st.hasKey ? 'Connected URL & API key set' : 'Set URL and API key to sign'}</small></span></button>
              </div>}
            </div>
            <div className={s.menuWrap} ref={createRef}>
              <button className={`${s.btn} ${s.btn_primary} ${s.btnSm}`} onClick={() => setCreate(!create)} aria-expanded={create}><Icon name="plus" size={15} /><span className={s.hideSm}>Create</span><Icon name="down" size={13} /></button>
              {create && <div className={s.menu} role="menu">{CREATE.map(([type, label, sub, icon]) => <Link key={type} to={`${ROOT}/create?type=${type}`} onClick={() => setCreate(false)}><Icon name={icon} /><span><strong>{label}</strong><small>{sub}</small></span></Link>)}</div>}
            </div>
          </div>
        </div>
      </div>
      <main className={s.wrap}>{children(st)}
        <footer className={s.footer}>
          <span>SIGMAFI <span className={s.dim}>/</span> {st.deployed ? 'zcs1' : 'zcs1 preview'}</span>
          <Link to={`${ROOT}/guide`}>How the market works <Icon name="external" size={12} /></Link>
          <span>{st.connected ? (st.deployed ? 'Live Lithos Client · non-custodial by design' : 'Live Lithos Client · contracts not yet deployed · non-custodial by design') : 'Lithos Client offline · open menu to configure'}</span>
        </footer>
      </main>
      {st.settingsOpen && <SettingsModal st={st} onClose={zc.closeSettings} />}
      {toast && <div className={s.toast} role="status"><Icon name={toast.tone === 'warn' ? 'alert' : 'check'} size={17} /><span>{toast.text}</span><button className={s.iconBtn} onClick={() => setToast(null)} aria-label="Dismiss"><Icon name="close" size={14} /></button></div>}
    </div>
  </Layout>;
}
