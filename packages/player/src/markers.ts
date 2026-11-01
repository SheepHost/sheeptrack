import type { Marker } from './messages.js';

// rrweb: EventType.IncrementalSnapshot=3 / Custom=5, IncrementalSource.MouseInteraction=2, MouseInteractions.Click=2.
const failed = (status: unknown) => typeof status === 'number' && (status >= 400 || status === 0);

function customMarker(tag: string, p: Record<string, unknown>, t: number): Marker {
  const label = typeof p.message === 'string' ? p.message.slice(0, 200) : tag;
  if (tag === '$rageclick') return { t, kind: 'rage', label };
  if (tag === '$deadclick') return { t, kind: 'dead', label };
  if (tag === '$errorclick') return { t, kind: 'errorclick', label };
  if (tag === '$error') return { t, kind: 'error', label };
  if (tag === '$network') return failed(p.status) ? { t, kind: 'network', label: `${p.method ?? ''} ${p.url ?? ''} ${p.status}`.trim().slice(0, 200) } : { t, kind: 'custom', label: tag };
  return { t, kind: 'custom', label };
}

export function domMarkers(events: unknown[], origin: number): Marker[] {
  const out: Marker[] = [];
  for (const e of events as { type?: number; timestamp?: number; data?: any }[]) {
    if (typeof e?.timestamp !== 'number') continue;
    const t = e.timestamp - origin;
    if (e.type === 3 && e.data?.source === 2 && e.data.type === 2) out.push({ t, kind: 'click' });
    else if (e.type === 5 && typeof e.data?.tag === 'string') out.push(customMarker(e.data.tag, e.data.payload ?? {}, t));
  }
  return out;
}

export function framesMarkers(events: { ts: number; type: string; data: Record<string, unknown> }[], origin: number): Marker[] {
  const out: Marker[] = [];
  for (const e of events) {
    const t = e.ts - origin;
    if (e.type === 'touch' && (e.data.action === undefined || e.data.action === 'down' || e.data.action === 'tap')) out.push({ t, kind: 'click' });
    else if (e.type === 'error') out.push({ t, kind: 'error', label: typeof e.data.message === 'string' ? e.data.message.slice(0, 200) : undefined });
    else if (e.type === 'network' && failed(e.data.status)) out.push({ t, kind: 'network', label: `${e.data.method ?? ''} ${e.data.url ?? ''} ${e.data.status}`.trim().slice(0, 200) });
  }
  return out;
}
