import React, { useEffect, useState } from 'react';
import { useLocation } from '@docusaurus/router';
import Shell from './Shell';
import RateBook from './RateBook';
import Simple from './Simple';
import Studio from './Studio';
import BondPage from './BondPage';
import OfferPage from './OfferPage';
import Auctions from './Auctions';
import Portfolio from './Portfolio';
import Search from './Search';
import Guide from './Guide';
import { ModeSwitch } from './Toolbar';

export const MODE_KEY = 'sigmafi-zc-market-mode';
const TITLES = { market: 'Market', create: 'Create', bond: 'Terms & verification', offer: 'Lend offer', auctions: 'Auctions', portfolio: 'Portfolio', search: 'Search', guide: 'Guide' };

/* Simple first, Advanced (the rate book) second. The choice is remembered per browser. */
function Market({ st }) {
  const [mode, setMode] = useState('simple');
  useEffect(() => { try { const v = localStorage.getItem(MODE_KEY); if (v === 'simple' || v === 'advanced') setMode(v); else if (v === 'book') setMode('advanced'); } catch { /* storage is optional */ } }, []);
  const choose = v => { setMode(v); try { localStorage.setItem(MODE_KEY, v); } catch { /* storage is optional */ } window.scrollTo?.({ top: 0 }); };
  const modeSwitch = <ModeSwitch mode={mode} onMode={choose} />;
  return mode === 'advanced' ? <RateBook st={st} modeSwitch={modeSwitch} /> : <Simple st={st} modeSwitch={modeSwitch} onAdvanced={() => choose('advanced')} />;
}

export default function Zc({ view = 'market' }) {
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  return <Shell view={view} title={TITLES[view]}>{st => {
    switch (view) {
      case 'create': return <Studio st={st} type={q.get('type') || 'borrow'} params={q} key={search} />;
      case 'bond': return <BondPage st={st} id={q.get('id')} />;
      case 'offer': return <OfferPage st={st} id={q.get('id')} />;
      case 'auctions': return <Auctions st={st} />;
      case 'portfolio': return <Portfolio st={st} />;
      case 'search': return <Search st={st} q={q.get('q') || ''} />;
      case 'guide': return <Guide st={st} />;
      default: return <Market st={st} />;
    }
  }}</Shell>;
}
