import React from 'react';
import Link from '@docusaurus/Link';
import { BondMark, Icon } from './ui';
import { ROOT } from './Shell';
import s from './zc.module.css';

const CARDS = [
  ['order', 'A loan is a bond', 'A borrower posts collateral and terms. The lender who fills it gets a bond unit that repays at maturity, and can sell it any time.'],
  ['unit', 'APR, not prices', 'Every rate is a simple APR over a year of blocks. Lenders bid the least they accept at each maturity; borrowers and sellers ask what they pay.'],
  ['shares', 'Curves that roll', 'A lend offer is up to 20 points of APR by time to maturity. A bond with 30 days left always meets its 30-day point, whatever the date.'],
  [null, 'Close early (extinguish)', 'Spot your own loan listed on the market (marked "Your loan"), buy back the bond unit, and extinguish it directly to burn all 3 units and unlock your collateral plus the fee reserve at any height.', 'bolt'],
  [null, 'Protection', 'Oracle bonds liquidate under their ratio, never less than 125% here. Guards pause fills and sales while cover is thin.', 'shield'],
  [null, 'Shares and auctions', 'Split a bond into 100 shares. If it is liquidated, a Selective or Dutch auction turns thin collateral back into the repayment asset.', 'gavel'],
  [null, 'Wrap LithosDex NFTs', 'A raw position NFT lends its authority to whoever spends its box. Wrap it, then pledge or sell the receipt.', 'wrap'],
];

export default function Guide() {
  return <>
    <div className={s.pageHead}><div><h1>How SigmaFi works</h1><p>Seven things to know. Everything else is on the ticket before you sign.</p></div><Link className={`${s.btn} ${s.btn_ghost}`} to="/docs/extensions/sigmafi-bonds">Full docs <Icon name="external" size={14} /></Link></div>
    <div className={s.guide}>{CARDS.map(([mark, title, body, icon]) => <article key={title} className={s.card}><div className={s.cardHead}>{mark ? <BondMark kind={mark} size={30} /> : <span className={s.nftDot} style={{ width: 30, height: 30, borderRadius: 9 }}><Icon name={icon} size={17} /></span>}<h3>{title}</h3></div><p>{body}</p></article>)}</div>
    <div className={s.row} style={{ marginTop: 22 }}><Link className={`${s.btn} ${s.btn_bid}`} to={`${ROOT}/create?type=lend`}>Lend</Link><Link className={`${s.btn} ${s.btn_ask}`} to={`${ROOT}/create?type=borrow`}>Borrow</Link><Link className={`${s.btn} ${s.btn_quiet}`} to={ROOT}>Rate book</Link></div>
  </>;
}
