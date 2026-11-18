import { describe, expect, it } from 'vitest';
import { fit, fitWidth } from './engine.js';

const stage = (w: number, h: number) => { const s = document.createElement('div'); Object.defineProperties(s, { clientWidth: { value: w }, clientHeight: { value: h } }); return s; };

describe('engine layout', () => {
  it('player view fits the viewport inside the stage, letterboxed', () => {
    const el = document.createElement('div');
    fit(stage(1000, 600), el, 1280, 720);
    expect(el.style.transform).toBe('translate(0px, 18.75px) scale(0.78125)');
  });
  it('page view scales the whole document to the stage width, top-left aligned, whatever its height', () => {
    const el = document.createElement('div');
    expect(fitWidth(stage(1000, 600), el, 1280, 2786)).toBe(0.78125);
    expect([el.style.width, el.style.height, el.style.transform]).toEqual(['1280px', '2786px', 'scale(0.78125)']);
  });
});
