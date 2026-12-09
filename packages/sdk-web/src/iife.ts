import * as api from './index.js';

const s = document.currentScript as HTMLScriptElement | null;
(globalThis as any).SheepTrack = api;
// <script src=".../sheeptrack.js" data-key="pk_..." data-host="https://..."> initialises itself.
// A tag with neither data-host nor a usable src has no server to talk to: it stays inert (init would refuse it anyway).
try { if (s?.dataset.key) api.init(s.dataset.key, { host: s.dataset.host || (s.src ? new URL(s.src).origin : ''), environment: s.dataset.env === 'dev' || s.dataset.env === 'prod' ? s.dataset.env : undefined, debug: s.dataset.debug !== undefined }); } catch { /* never break the host page */ }
