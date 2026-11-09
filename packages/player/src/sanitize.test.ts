import { expect, it } from 'vitest';
import { absolutize } from './sanitize.js';

it('resolves relative src/srcset (older SDKs) against the recorded page, keeps absolute and data: URLs', () => {
  const a: Record<string, unknown> = {
    src: '/images/a.webp', href: 'https://cdn.example.com/x.css', poster: 'data:image/png;base64,AAA',
    srcset: '/images/a-640.webp%20640w,%20https://www.markapage.fr/images/a-960.webp%20960w',
  };
  absolutize(a, 'https://www.markapage.fr/admin');
  expect(a).toEqual({
    src: 'https://www.markapage.fr/images/a.webp', href: 'https://cdn.example.com/x.css', poster: 'data:image/png;base64,AAA',
    srcset: 'https://www.markapage.fr/images/a-640.webp 640w, https://www.markapage.fr/images/a-960.webp 960w',
  });
});
