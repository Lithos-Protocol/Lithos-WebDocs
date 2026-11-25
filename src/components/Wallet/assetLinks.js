/** Lookup destinations use chain classifications, never a token's display name. */
export const nftLookupLink = (id) => `/dex/search?tokenId=${encodeURIComponent(id)}`;

const zcBondLink = (id) => `/extensions/sigmafi/bond?id=${encodeURIComponent(id)}`;
const zcSearchLink = (id) => `/extensions/sigmafi/search?q=${encodeURIComponent(id)}`;

/** A ZC token proven by its origin: a bond unit opens its bond, shares open the bond they split, a receipt its search. */
export function zcLookupLink(tokenId, zc) {
  if (!zc?.verified || zc.kind === 'token') return null;
  if (zc.kind === 'bondUnit') return zcBondLink(tokenId);
  if (zc.kind === 'shares' && zc.shares?.bondId) return zcBondLink(zc.shares.bondId);
  return zcSearchLink(tokenId);
}

/** First-generation bonds have no page of their own: their details stay in the hover. */
export function assetLookupLink(tokenId, check, zc) {
  if (!/^[0-9a-f]{64}$/i.test(tokenId ?? '')) return null;
  const id = tokenId.toLowerCase();
  const zcLink = zcLookupLink(id, zc);
  if (zcLink) return zcLink;
  const nft = check?.nft ?? check;
  return nft?.provisionNft || nft?.redeemed ? nftLookupLink(id) : null;
}
