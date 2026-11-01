import { expect, it } from 'vitest';
import { domMarkers } from './markers.js';

it('$errorclick custom events become errorclick markers', () => {
  const ev = { type: 5, timestamp: 1500, data: { tag: '$errorclick', payload: { selector: 'button#go' } } };
  expect(domMarkers([ev], 1000)).toEqual([{ t: 500, kind: 'errorclick', label: '$errorclick' }]);
});
