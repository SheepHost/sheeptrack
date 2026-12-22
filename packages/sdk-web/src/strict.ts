import { CAMPAIGN_PARAM, noCampaign, siteOf, type IngestEvent } from '@sheeptrack/protocol';

/**
 * The strict exempt measurement, applied to an event marked `$strict` just before it is sent (lazy file: the core stays under its
 * size budget). No campaign parameter (utm_*, ad click ids) in the props or in a recorded URL, and a referrer cut to its site.
 */
export function narrow(e: IngestEvent): IngestEvent {
  const p = e.props;
  if (p?.$strict !== true) return e; // unmarked events (full measurement) are left as they are
  for (const k of Object.keys(p)) if (CAMPAIGN_PARAM.test(k)) delete p[k];
  if (typeof p.url === 'string') p.url = noCampaign(p.url);
  if (typeof p.referrer === 'string' && p.referrer) { const s = siteOf(p.referrer); if (s) p.referrer = s; else delete p.referrer; }
  return e;
}
