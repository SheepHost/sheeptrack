// Strict exempt measurement: what may leave a visitor who has not accepted analytics on a project with exempt measurement on.
// Shared by the web SDK (lazy strict.js) and the server (ingest), which applies it again and never widens what it receives.

/** A campaign parameter name (utm_*, Matomo and Piwik campaigns, ad click ids), at the start of a text or after a separator. */
export const CAMPAIGN_PARAM = /(?:^|[?&#;/])(utm_|mtm_|pk_|gclid|gclsrc|gbraid|wbraid|dclid|fbclid|msclkid|yclid|ttclid|twclid|li_fat_id|igshid|mc_[ce]id|_ga|_gl|_hsenc|_hsmi|mkt_tok|srsltid|epik|rdt_cid|sccid|s_kwcid|ef_id|irclickid)/i;
/** The same names after a query separator only: a path segment such as `/_garden` is not a parameter. */
const IN_PATH = /[?&;](?:utm_|mtm_|pk_|gclid|gclsrc|gbraid|wbraid|dclid|fbclid|msclkid|yclid|ttclid|twclid|li_fat_id|igshid|mc_[ce]id|_ga|_gl|_hsenc|_hsmi|mkt_tok|srsltid|epik|rdt_cid|sccid|s_kwcid|ef_id|irclickid)/i;
/** Decoded twice at most: `utm%255Fsource` is still a campaign parameter. */
const dec = (s: string) => { for (let i = 0; i < 2; i++) try { s = decodeURIComponent(s); } catch { /* keep it */ } return s; };

/** Longest URL noCampaign reads: a longer one gives '' (it is not a page address, and parsing it costs). */
export const MAX_URL = 8192;

/**
 * A URL without campaign parameters (a relative one, `/page?utm_source=x`, stays relative): in the query (names decoded), inside another parameter's value, in the hash or the path.
 * '' when it is not a URL or is over MAX_URL. Linear: the kept parameters are rebuilt in one pass (deleting them one by one is quadratic).
 */
export function noCampaign(u: string): string {
  if (u.length > MAX_URL) return '';
  try {
    const rel = /^[/?#](?!\/)/.test(u), x = new URL(u, rel ? 'https://x.invalid' : undefined);
    if (x.search) {
      const keep = new URLSearchParams();
      for (const [k, v] of x.searchParams) if (!CAMPAIGN_PARAM.test(dec(k)) && !CAMPAIGN_PARAM.test('?' + dec(v))) keep.append(k, v);
      x.search = keep.toString();
    }
    const h = dec(x.hash);
    if (CAMPAIGN_PARAM.test(h) || /[?=&]/.test(h)) x.hash = ''; // a hash is kept only when it is a plain route (#/cart)
    const p = dec(x.pathname), i = p.search(IN_PATH);
    if (i >= 0) x.pathname = p.slice(0, i); // an encoded "?utm_source=" inside the path
    return rel ? (u[0] === '/' ? x.pathname : '') + x.search + x.hash : x.href;
  } catch { return ''; }
}

/** The site of a referrer (`https://news.example/`), or undefined when it is not a URL. */
export function siteOf(u: string): string | undefined {
  try { const o = new URL(u).origin; return o === 'null' ? undefined : o + '/'; } catch { return undefined; }
}
