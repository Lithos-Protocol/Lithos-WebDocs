import React from 'react';
import Link from '@docusaurus/Link';
import { assetLookupLink } from './assetLinks';
import s from './styles.module.css';

/** `to` overrides the lookup destination, for an asset the caller has already described. */
export default function AssetLink({ tokenId, check, zc, to: given, children }) {
  const to = given ?? assetLookupLink(tokenId, check, zc);
  return to ? <Link className={s.assetLink} to={to}>{children}</Link> : <>{children}</>;
}
