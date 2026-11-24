// NFR-19 : l'organisation A dépasse sa limite (attend des 429) ; l'organisation B garde sa latence.
// Mesure de référence : lancer d'abord B seul (-e ONLY_B=1), puis B avec A ; la p95 de B ne doit pas bouger de plus de 10 %.
// Usage : k6 run -e BASE_URL=... -e KEY_A=... -e KEY_B=... deploy/k6/two-orgs.js
import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const KEY_A = __ENV.KEY_A;
const KEY_B = __ENV.KEY_B;
const ONLY_B = __ENV.ONLY_B === '1';
// Without the keys every request is a 401 and the run looks like a red result instead of a configuration mistake.
if (!KEY_B || (!ONLY_B && !KEY_A)) throw new Error('KEY_B (and KEY_A unless ONLY_B=1) are required: k6 run -e KEY_A=... -e KEY_B=... deploy/k6/two-orgs.js');
const limited429 = new Rate('org_a_429_rate');

const scenarios = {
  org_b: {
    executor: 'constant-arrival-rate', rate: 20, timeUnit: '1s', duration: '5m',
    preAllocatedVUs: 10, maxVUs: 50, exec: 'orgB', tags: { org: 'b' },
  },
};
if (!ONLY_B) {
  scenarios.org_a = {
    executor: 'constant-arrival-rate', rate: 500, timeUnit: '1s', duration: '5m',
    preAllocatedVUs: 50, maxVUs: 300, exec: 'orgA', tags: { org: 'a' },
  };
}

export const options = {
  scenarios,
  thresholds: {
    'http_req_duration{org:b}': ['p(95)<200'],
    'checks{org:b}': ['rate>0.99'],
    'org_a_429_rate': ['rate>0'],
  },
};

function payload(key) {
  const now = new Date().toISOString();
  return JSON.stringify({
    api_key: key, sent_at: now,
    batch: [{ id: crypto.randomUUID(), event: '$pageview', ts: now, distinct_id: 'anon_load', props: {} }],
  });
}

const headers = { 'Content-Type': 'application/json' };

export function orgB() {
  const res = http.post(`${BASE}/i/v1/events`, payload(KEY_B), { headers, tags: { org: 'b' } });
  check(res, { 'org B 202': (r) => r.status === 202 }, { org: 'b' });
}

export function orgA() {
  const res = http.post(`${BASE}/i/v1/events`, payload(KEY_A), { headers, tags: { org: 'a' } });
  limited429.add(res.status === 429);
}
