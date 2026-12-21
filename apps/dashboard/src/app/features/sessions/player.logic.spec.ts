import { describe, expect, it } from 'vitest';
import { parsePlayerMessage } from './player-protocol';
import { buildConsole, commentMarkers, playerEmbed, buildNetwork, jumpTarget, loadMeta, reachedEnd, saveSkipInactivePref, skipInactivePref } from './player.logic';

const ev = (name: string, ts: string, props: Record<string, unknown> = {}) => ({ id: name + ts, ts, name, distinctId: 'u', props });
const origin = Date.parse('2026-10-25T10:00:00.000Z');

describe('player messages (iframe -> dashboard)', () => {
  it('accepts well-formed messages', () => {
    expect(parsePlayerMessage({ type: 'ready', version: 1 })).toEqual({ type: 'ready', version: 1 });
    expect(parsePlayerMessage({ type: 'time', current: 1, total: 9, playing: true })).toMatchObject({ type: 'time' });
    expect(parsePlayerMessage({ type: 'needChunk', seq: 3 })).toEqual({ type: 'needChunk', seq: 3 });
  });
  it('labels: plain trimmed text, at most 80 characters, invalid items dropped, never HTML markup interpreted', () => {
    const m = parsePlayerMessage({ type: 'labels', items: [
      { t: 1, text: '  Pay\n now ' }, { t: -1, text: 'negative' }, { t: 'x', text: 'bad time' }, { t: 2, text: '' }, { t: 3, text: 42 },
      { t: 4, text: 'a'.repeat(200) }, { t: 5, text: '<img src=x onerror=alert(1)>' }, { t: 6, text: 'x\u202eevil\u0000' }, null,
    ] });
    expect(m).toEqual({ type: 'labels', items: [
      { t: 1, text: 'Pay now' }, { t: 2, text: '' }, { t: 4, text: 'a'.repeat(79) + '…' }, { t: 5, text: '<img src=x onerror=alert(1)>' }, { t: 6, text: 'x evil' },
    ] });
    // an emoji is never cut in half
    const e = parsePlayerMessage({ type: 'labels', items: [{ t: 1, text: '😀'.repeat(100) }] });
    expect(e?.type === 'labels' && Array.from(e.items[0].text)).toHaveLength(80);
    expect(parsePlayerMessage({ type: 'labels', items: 'nope' })).toBeNull();
    const many = parsePlayerMessage({ type: 'labels', items: Array.from({ length: 6000 }, (_, i) => ({ t: i, text: 'x' })) });
    expect(many?.type === 'labels' && many.items.length).toBe(5000);
  });
  it('error: only the version mismatch, with a bounded message', () => {
    expect(parsePlayerMessage({ type: 'error', code: 'unsupported_version', message: 'x'.repeat(900) })).toEqual({ type: 'error', code: 'unsupported_version', message: 'x'.repeat(500) });
    expect(parsePlayerMessage({ type: 'error', code: 'other', message: 'x' })).toBeNull();
  });
  it('rejects junk from the untrusted frame', () => {
    for (const m of [null, 'x', [], { type: 'ready', version: 2 }, { type: 'needChunk', seq: -1 }, { type: 'needChunk', seq: 1.5 }, { type: 'time', current: 'a' }, { type: 'markerClick', marker: { t: 1, kind: 'nope' } }, { type: 'evil' }])
      expect(parsePlayerMessage(m)).toBeNull();
  });
});

describe('replay data mapping', () => {
  const events = [
    ev('$pageview', '2026-10-25T10:00:01.000Z', { url: 'https://x/' }),
    ev('$autocapture', '2026-10-25T10:00:02.000Z', { selector: '#buy' }),
    ev('$network', '2026-10-25T10:00:03.000Z', { method: 'GET', url: '/ok', status: 200, duration_ms: 12 }),
    ev('$network', '2026-10-25T10:00:04.000Z', { method: 'POST', url: '/api', status: 500 }),
    ev('$console', '2026-10-25T10:00:05.000Z', { level: 'warn', message: 'careful' }),
    ev('add_to_cart', '2026-10-25T10:00:06.000Z'),
    ev('$web_vitals', '2026-10-25T10:00:07.000Z'),
    ev('$errorclick', '2026-10-25T10:00:08.000Z', { type: 'TypeError' }),
  ];
  it('feeds the network and console panels', () => {
    expect(buildNetwork(events, origin)).toEqual([
      { t: 3000, method: 'GET', url: '/ok', status: 200, durationMs: 12 }, { t: 4000, method: 'POST', url: '/api', status: 500, durationMs: undefined },
    ]);
    expect(buildConsole(events, origin)).toEqual([{ t: 5000, level: 'warn', text: 'careful' }]);
  });
  it('passes the response size to the waterfall when the SDK recorded it', () => {
    const n = buildNetwork([ev('$network', '2026-10-25T10:00:01.000Z', { url: '/a', status: 200, size: 2048 }), ev('$network', '2026-10-25T10:00:02.000Z', { url: '/b', status: 200, size: -1 })], origin);
    expect(n.map((x) => x.size)).toEqual([2048, undefined]);
  });
  it('remembers the skip-inactivity preference, on by default', () => {
    const mem = new Map<string, string>();
    expect(skipInactivePref((k) => mem.get(k) ?? null)).toBe(true);
    saveSkipInactivePref((k, v) => mem.set(k, v), false);
    expect(skipInactivePref((k) => mem.get(k) ?? null)).toBe(false);
    saveSkipInactivePref((k, v) => mem.set(k, v), true);
    expect(skipInactivePref((k) => mem.get(k) ?? null)).toBe(true);
    expect(parsePlayerMessage({ type: 'skipInactive', value: false })).toEqual({ type: 'skipInactive', value: false });
    expect(parsePlayerMessage({ type: 'skipInactive', value: 'no' })).toBeNull();
  });
  it('derives the load metadata from the chunk index', () => {
    const m = loadMeta([{ seq: 0, kind: 'dom', bytes: 1, firstTs: '2026-10-25T10:00:00.000Z', lastTs: '2026-10-25T10:00:30.000Z' }, { seq: 1, kind: 'dom', bytes: 1, firstTs: '2026-10-25T10:00:30.000Z', lastTs: '2026-10-25T10:01:00.000Z' }], 0);
    expect(m).toMatchObject({ totalChunks: 2, durationMs: 60000 });
    expect(m.chunks?.[1]).toEqual({ seq: 1, first_ts: origin + 30000, last_ts: origin + 60000 });
  });
  it('indexes chunks by position when stored seqs have gaps', () => {
    const c = (seq: number) => ({ seq, kind: 'dom' as const, bytes: 1, firstTs: '2026-10-25T10:00:00.000Z', lastTs: '2026-10-25T10:00:30.000Z' });
    const m = loadMeta([c(1), c(2), c(4)], 0);
    expect(m.totalChunks).toBe(3);
    expect(m.chunks?.map((x) => x.seq)).toEqual([0, 1, 2]);
  });
  it('passes checkpoint chunks on to the player', () => {
    const c = (seq: number, hasFullSnapshot?: boolean) => ({ seq, kind: 'dom' as const, bytes: 1, firstTs: '2026-10-25T10:00:00.000Z', lastTs: '2026-10-25T10:00:30.000Z', hasFullSnapshot });
    expect(loadMeta([c(0, true), c(1, false), c(2, true), c(3)], 0).chunks?.map((x) => x.checkpoint)).toEqual([true, undefined, true, undefined]);
  });
  it('resolves jump targets from offsets and timestamps', () => {
    expect(jumpTarget('1500', origin)).toBe(1500);
    expect(jumpTarget('2026-10-25T10:00:09.000Z', origin)).toBe(9000);
    expect(jumpTarget('2020-01-01T00:00:00Z', origin)).toBe(0);
    expect(jumpTarget('garbage', origin)).toBeNull();
    expect(jumpTarget(null, origin)).toBeNull();
  });
});

describe('playerEmbed (SEC-07)', () => {
  it('only allows allow-same-origin on another origin than the dashboard', () => {
    expect(playerEmbed(null, 'https://t.example')).toEqual({ src: '/player/index.html', external: false });
    expect(playerEmbed('https://t.example', 'https://t.example').external).toBe(false);
    expect(playerEmbed('nope', 'https://t.example').external).toBe(false);
    expect(playerEmbed('https://p.t.example', 'https://t.example')).toEqual({ src: 'https://p.t.example/player/index.html', external: true });
  });
});

describe('replay workflow helpers', () => {
  it('turns comments into comment markers', () => {
    const m = commentMarkers([
      { id: '1', sessionId: 's', offsetMs: 1500, text: 'Broken button', createdAt: '', author: { id: 'u', name: 'Ana' } },
      { id: '2', sessionId: 's', offsetMs: 0, text: 'x'.repeat(300), createdAt: '', author: null },
    ]);
    expect(m[0]).toEqual({ t: 1500, kind: 'comment', label: 'Ana: Broken button' });
    expect(m[1].label?.length).toBe(200);
  });
  it('accepts comment markers clicked in the player', () => {
    expect(parsePlayerMessage({ type: 'markerClick', marker: { t: 3, kind: 'comment' } })).toMatchObject({ marker: { t: 3, kind: 'comment' } });
  });
  it('detects the end of playback only after playing', () => {
    expect(reachedEnd(true, { current: 9800, total: 10000, playing: false })).toBe(true);
    expect(reachedEnd(false, { current: 10000, total: 10000, playing: false })).toBe(false);
    expect(reachedEnd(true, { current: 4000, total: 10000, playing: false })).toBe(false);
    expect(reachedEnd(true, { current: 10000, total: 10000, playing: true })).toBe(false);
  });
});

describe('events without props', () => {
  const ev = (name: string, props: unknown) => ({ id: name, ts: '2026-10-01T10:00:01.000Z', name, distinctId: 'u', props }) as never;
  const origin = Date.parse('2026-10-01T10:00:00.000Z');
  it('network and console entries survive a null or missing props (they used to throw)', () => {
    expect(buildNetwork([ev('$network', null)], origin)).toEqual([{ t: 1000, method: 'GET', url: '', status: 0, durationMs: undefined, size: undefined }]);
    expect(buildNetwork([ev('$network', undefined)], origin)).toHaveLength(1);
    expect(buildConsole([ev('$console', null)], origin)).toEqual([{ t: 1000, level: 'log', text: '' }]);
    expect(buildConsole([ev('$console', undefined)], origin)).toHaveLength(1);
  });
});
