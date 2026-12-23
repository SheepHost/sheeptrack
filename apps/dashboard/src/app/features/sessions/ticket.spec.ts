import { describe, expect, it } from 'vitest';
import en from '../../i18n/en.json';
import fr from '../../i18n/fr.json';
import { JUMP_LEAD_MS, jumpTarget } from './player.logic';
import { shareUrl, ticketText } from './story.text';

const tr = (dict: Record<string, string>) => (key: string, params: Record<string, string | number> = {}) => (dict[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''));
const t = tr(en as Record<string, string>);

describe('ticket text of a share link', () => {
  it('lists page, date, first problem with its time, and the link; never a password', () => {
    const text = ticketText(t, { url: 'https://st.example/share/abc?at=83000', date: '22 Dec 2026, 14:03', page: 'https://shop.example/cart', problem: { text: 'An error happened', t: 83_456 }, hasPassword: false });
    expect(text.split('\n')).toEqual([
      'Session to look at', 'Page: https://shop.example/cart', 'Date: 22 Dec 2026, 14:03', 'First problem found: An error happened (at 1:23)', 'Link: https://st.example/share/abc?at=83000',
    ]);
  });

  it('says the password is sent separately when the link has one, and reads well with no problem and no page', () => {
    const text = ticketText(t, { url: 'u', date: 'd', page: null, problem: null, hasPassword: true });
    expect(text).toContain('Page: unknown');
    expect(text).toContain('none detected');
    expect(text.split('\n').at(-1)).toBe('The link asks for a password. It is sent to you separately.');
  });

  it('keeps recorded text as it is (no HTML, no line breaks added) in French too', () => {
    const text = ticketText(tr(fr as Record<string, string>), { url: 'u', date: 'd', page: '/a<b>', problem: { text: 'x', t: 0 }, hasPassword: false });
    expect(text).toContain('Page : /a<b>');
    expect(text).toContain('(à 0:00)');
  });
});

describe('share URL with a start time', () => {
  it('adds whole seconds from 0:01 on, keeps an existing query', () => {
    expect(shareUrl('https://x/share/t', null)).toBe('https://x/share/t');
    expect(shareUrl('https://x/share/t', 999)).toBe('https://x/share/t');
    // The player starts a ?at= jump 2 s early: the link names the moment 2 s later, so it opens on the second shown.
    expect(shareUrl('https://x/share/t', 1000)).toBe('https://x/share/t?at=3000');
    expect(shareUrl('https://x/share/t', 61_999)).toBe('https://x/share/t?at=63000');
    expect(shareUrl('https://x/share/t?a=1', 5000)).toBe('https://x/share/t?a=1&at=7000');
    expect(jumpTarget('63000', 0)! - JUMP_LEAD_MS).toBe(61_000);
  });
});
