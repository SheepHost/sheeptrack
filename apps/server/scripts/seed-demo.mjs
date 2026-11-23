// Realistic demo data through the public ingestion API (the same path as the SDK): sessions, page views, clicks,
// business events (a sign-up -> checkout funnel), errors, rage/error clicks, returning visitors for retention.
//   node scripts/seed-demo.mjs --host http://localhost:3000 --key pk_xxx --origin http://localhost:3000 [--days 14] [--users 150]
// The origin must be in the project's allowed origins. Deterministic (seeded PRNG): rerunning adds a second, identical copy.
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const HOST = arg('host', 'http://localhost:3000'), KEY = arg('key'), ORIGIN = arg('origin', HOST);
const DAYS = Number(arg('days', 14)), USERS = Number(arg('users', 150));
if (!KEY) throw new Error('--key pk_… is required');

let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const uuid7 = (ms) => {
  const h = ms.toString(16).padStart(12, '0'), r = () => Math.floor(rnd() * 16).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8)}-7${r()}${r()}${r()}-${'89ab'[Math.floor(rnd() * 4)]}${r()}${r()}${r()}-${Array.from({ length: 12 }, r).join('')}`;
};

const SITE = 'https://boutique.example.com';
const PAGES = ['/', '/', '/produits', '/produits/laine-merinos', '/produits/plaid-basque', '/produits/chaussettes', '/blog/tonte-printemps', '/tarifs', '/contact'];
const UAS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
];
const REFS = ['', '', '', 'https://www.google.com/', 'https://www.qwant.com/', 'https://www.linkedin.com/'];
const UTMS = [{}, {}, {}, { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'automne' }, { utm_source: 'instagram', utm_medium: 'social' }];
const ERRORS = [
  { type: 'TypeError', message: "Cannot read properties of undefined (reading 'price')" },
  { type: 'NetworkError', message: 'Failed to fetch /api/cart' },
  { type: 'RangeError', message: 'Invalid time value' },
];

let sent = 0, batches = 0;
async function send(batch, ua) {
  const r = await fetch(`${HOST}/i/v1/events`, {
    method: 'POST', headers: { 'content-type': 'text/plain', origin: ORIGIN, 'user-agent': ua },
    body: JSON.stringify({ api_key: KEY, sent_at: new Date().toISOString(), batch }),
  });
  if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 1000)); return send(batch, ua); }
  if (r.status !== 202) throw new Error(`ingest ${r.status} ${await r.text()}`);
  sent += batch.length; batches++;
}

const now = Date.now(), DAY = 86_400_000;
for (let u = 0; u < USERS; u++) {
  const did = `anon_demo_${u}`, ua = pick(UAS), firstDay = Math.floor(rnd() * DAYS);
  const loyal = rnd() < 0.35; // returning visitors feed retention
  // A third of the visitors are on a phone: another layout (390 px wide, taller page), so its own heatmap.
  const phone = u % 3 === 0, vw = phone ? 390 : 1280, dh = phone ? 4200 : 2400;
  let converted = false;
  for (let d = firstDay; d < DAYS; d += loyal ? 1 + Math.floor(rnd() * 3) : DAYS) {
    let t = now - (DAYS - d) * DAY + Math.floor(rnd() * DAY * 0.9);
    if (t > now - 60_000) t = now - 60_000 - Math.floor(rnd() * 3_600_000);
    const sid = uuid7(t), batch = [], utm = d === firstDay ? pick(UTMS) : {}, referrer = d === firstDay ? pick(REFS) : '';
    const ev = (event, props = {}) => { t += 2_000 + Math.floor(rnd() * 25_000); batch.push({ id: uuid7(t), event, ts: new Date(t).toISOString(), distinct_id: did, session_id: sid, props: { platform: 'web', ...props } }); };
    const views = 1 + Math.floor(rnd() * 6);
    for (let v = 0; v < views; v++) {
      const path = v === 0 ? pick(['/', '/', '/produits', '/blog/tonte-printemps']) : pick(PAGES);
      ev('$pageview', { url: SITE + path, viewport_w: vw, referrer: v === 0 ? referrer : '', ...(v === 0 ? utm : {}) });
      // Heatmaps need the document size (x / doc_w, y / doc_h); clicks thin out down the page, like real ones.
      if (rnd() < 0.7) ev('$autocapture', { url: SITE + path, tag: pick(['button', 'a', 'a', 'button']), selector: pick(['#add-to-cart', 'nav a.produits', '.card a', '#newsletter button', 'footer a']), x: Math.floor(rnd() * vw), y: Math.floor(rnd() ** 2 * dh), doc_w: vw, doc_h: dh, viewport_w: vw });
      if (rnd() < 0.8) ev('$scroll_depth', { url: SITE + path, max_pct: Math.min(100, 30 + Math.floor(rnd() * 80)), doc_h: dh, viewport_h: phone ? 780 : 800, viewport_w: vw });
      if (rnd() < 0.05) ev('$rageclick', { url: SITE + path, selector: '#add-to-cart', x: 640, y: 420, count: 4 });
      if (rnd() < 0.04) ev('$deadclick', { url: SITE + path, selector: '.badge-promo', x: 120, y: 300 });
      if (rnd() < 0.06) { const e = pick(ERRORS); ev('$error', { url: SITE + path, ...e, stack: `${e.type}: ${e.message}\n    at render (${SITE}/assets/app.js:1:4242)` }); if (rnd() < 0.5) ev('$errorclick', { url: SITE + path, selector: '#add-to-cart', ...e }); }
    }
    // Funnel: product view -> add to cart -> sign-up -> checkout
    if (rnd() < 0.55) {
      ev('product_viewed', { product: pick(['laine-merinos', 'plaid-basque', 'chaussettes']) });
      if (rnd() < 0.5) {
        ev('cart_item_added', { items: 1 + Math.floor(rnd() * 3) });
        if (!converted && rnd() < 0.55) {
          ev('signup_completed', { plan: pick(['free', 'free', 'pro']) });
          if (rnd() < 0.6) { ev('checkout_completed', { amount_eur: pick([19, 29, 49, 89]) }); converted = true; }
        }
      }
    }
    for (let i = 0; i < batch.length; i += 100) await send(batch.slice(i, i + 100), ua);
  }
}
console.log(`sent ${sent} events in ${batches} batches for ${USERS} visitors over ${DAYS} days`);
