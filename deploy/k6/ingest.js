// NFR-02/03 : lots d'événements à 10x le volume de référence (100 000 événements/jour), p95 < 200 ms.
// Usage : k6 run -e BASE_URL=https://staging.example -e API_KEY=<clé publique de test> deploy/k6/ingest.js
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const KEY = __ENV.API_KEY;
if (!KEY) throw new Error('API_KEY is required: k6 run -e API_KEY=<public key> deploy/k6/ingest.js');
const BATCH = Number(__ENV.BATCH || 20);
// 10 x 100 000 / 86 400 s ≈ 11,6 événements/s en moyenne ; RATE = lots par seconde.
const EVENTS_PER_SEC = (10 * 100000) / 86400 * Number(__ENV.PEAK || 1);
const RATE = Math.max(1, Math.ceil(EVENTS_PER_SEC / BATCH));

export const options = {
  scenarios: {
    ingest: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: __ENV.DURATION || '10m',
      preAllocatedVUs: 20,
      maxVUs: 200,
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<200'],
    checks: ['rate>0.99'],
  },
};

export default function () {
  const now = new Date().toISOString();
  const batch = Array.from({ length: BATCH }, () => ({
    id: crypto.randomUUID(),
    event: '$pageview',
    ts: now,
    distinct_id: `anon_${Math.floor(Math.random() * 1e6)}`,
    props: { url: 'https://example.test/', viewport_w: 1280, viewport_h: 800 },
  }));
  const res = http.post(
    `${BASE}/i/v1/events`,
    JSON.stringify({ api_key: KEY, sent_at: now, batch }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(res, { '202 Accepted': (r) => r.status === 202 });
}
