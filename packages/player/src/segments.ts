import type { Segment } from './messages.js';

/**
 * Coloured phases of the session (AI summary) under the track: one absolutely positioned div per segment, in a layer
 * created on first use so index.html stays untouched. Labels go through title/aria-label only (text, never HTML).
 * Labelled bars take the pointer (tooltip) and expose their label as an accessible name; unlabelled ones stay hidden.
 */
export function drawSegments(track: HTMLElement, items: Segment[], totalMs: number): void {
  let layer = track.querySelector<HTMLElement>(':scope > .segments');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'segments';
    Object.assign(layer.style, { position: 'absolute', left: '0', right: '0', top: '22px', height: '4px', pointerEvents: 'none' });
    track.insertBefore(layer, track.firstChild);
  }
  const total = totalMs > 0 ? totalMs : Math.max(1, ...items.map((s) => s.endMs));
  layer.replaceChildren(...items.map((s) => {
    const d = document.createElement('div');
    const left = Math.min(100, (s.startMs / total) * 100), width = Math.max(0, Math.min(100 - left, ((s.endMs - s.startMs) / total) * 100));
    d.className = `segment ${s.tone}`;
    d.dataset.tone = s.tone;
    if (s.label) {
      d.title = s.label;
      d.setAttribute('role', 'img');
      d.setAttribute('aria-label', s.label);
      d.style.pointerEvents = 'auto';
    } else d.setAttribute('aria-hidden', 'true');
    Object.assign(d.style, {
      position: 'absolute', top: '0', bottom: '0', left: `${left}%`, width: `${width}%`, borderRadius: '2px',
      background: s.tone === 'good' ? 'var(--primary)' : s.tone === 'bad' ? 'var(--accent)' : 'var(--line)', opacity: s.tone === 'neutral' ? '0.9' : '0.75',
    });
    return d;
  }));
}
