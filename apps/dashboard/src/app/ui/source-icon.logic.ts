/** Which icon a traffic source gets. Pure, so it is testable without Angular. */
export type SourceKey =
  | 'facebook' | 'instagram' | 'linkedin' | 'youtube' | 'x' | 'reddit' | 'tiktok' | 'twitch' | 'github'
  | 'google' | 'search' | 'mail' | 'news' | 'direct' | 'other';

interface Rule { key: SourceKey; /** registrable domains: the label equals one or is a subdomain of it */ domains: string[]; /** exact utm_source values */ names: string[] }

const RULES: Rule[] = [
  { key: 'facebook', domains: ['facebook.com', 'fb.com', 'fb.me', 'messenger.com'], names: ['facebook', 'fb', 'meta'] },
  { key: 'instagram', domains: ['instagram.com'], names: ['instagram', 'ig'] },
  { key: 'linkedin', domains: ['linkedin.com', 'lnkd.in'], names: ['linkedin'] },
  { key: 'youtube', domains: ['youtube.com', 'youtu.be'], names: ['youtube', 'yt'] },
  { key: 'x', domains: ['x.com', 't.co', 'twitter.com'], names: ['x', 'twitter'] },
  { key: 'reddit', domains: ['reddit.com', 'redd.it'], names: ['reddit'] },
  { key: 'tiktok', domains: ['tiktok.com'], names: ['tiktok'] },
  { key: 'twitch', domains: ['twitch.tv'], names: ['twitch'] },
  { key: 'github', domains: ['github.com'], names: ['github'] },
  { key: 'google', domains: ['google.com', 'google.fr'], names: ['google', 'adwords', 'googleads'] },
  { key: 'search', domains: ['bing.com', 'duckduckgo.com', 'ecosia.org', 'qwant.com', 'yahoo.com', 'brave.com', 'baidu.com', 'yandex.com', 'yandex.ru'], names: ['bing', 'duckduckgo', 'ecosia', 'qwant', 'yahoo', 'brave', 'search'] },
  { key: 'mail', domains: ['mail.google.com', 'outlook.live.com', 'outlook.office.com', 'mail.yahoo.com'], names: ['email', 'e-mail', 'mail', 'newsletter', 'mailing'] },
  { key: 'news', domains: ['news.ycombinator.com', 'producthunt.com', 'medium.com', 'substack.com'], names: ['hackernews', 'hn', 'producthunt', 'medium', 'substack'] },
];

export function normalizeSource(label: string): string {
  return label.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '');
}

export function sourceKey(label: string): SourceKey {
  const s = normalizeSource(label);
  if (!s || s === '(direct)' || s === '(none)' || s === 'direct') return 'direct';
  // most specific domain wins (mail.google.com is mail, not google)
  let best: { key: SourceKey; len: number } | null = null;
  for (const r of RULES) {
    for (const d of r.domains) if ((s === d || s.endsWith('.' + d)) && (!best || d.length > best.len)) best = { key: r.key, len: d.length };
    if (r.names.includes(s) && (!best || s.length > best.len)) best = { key: r.key, len: s.length };
  }
  return best?.key ?? 'other';
}

/**
 * Tint per source (the icon chip), any CSS colour. Networks with a brand colour keep it (third-party brand colours); X, GitHub,
 * direct and unknown sources stay neutral (`--text-2`), and the generic groups (search engines, mail, news) take a chart series colour.
 */
export const SOURCE_TONE: Record<SourceKey, string> = {
  facebook: '#1877f2', instagram: '#e1306c', linkedin: '#0a66c2', youtube: '#ff0000', x: 'var(--text-2)', reddit: '#ff4500', tiktok: '#ee1d52', twitch: '#9146ff', github: 'var(--text-2)',
  google: '#4285f4', search: 'var(--series-2)', mail: 'var(--series-6)', news: 'var(--series-4)', direct: 'var(--text-2)', other: 'var(--text-2)',
};
