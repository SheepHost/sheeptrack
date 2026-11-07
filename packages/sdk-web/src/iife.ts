import * as api from './index.js';

const s = document.currentScript as HTMLScriptElement | null;
(globalThis as any).SheepTrack = api;
// <script src=".../sheeptrack.js" data-key="pk_..." data-host="https://..."> initialises itself.
if (s?.dataset.key) api.init(s.dataset.key, { host: s.dataset.host || new URL(s.src).origin, environment: s.dataset.env === 'dev' || s.dataset.env === 'prod' ? s.dataset.env : undefined });
