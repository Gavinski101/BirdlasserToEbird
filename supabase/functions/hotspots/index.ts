// Bird List Bridge: names of the eBird hotspots near each stop of a bird list.
// POST { "points": [[lat, lon], ...] } -> { "stops": [[{ name, km, state }, ...], ...] }, nearest first.
// POST { "names": [[lat, lon], ...] } -> { "names": [{ place: "Mistkraal", road: "R328" }, null, ...] }, for groups without a hotspot.
//
// The eBird key is the secret EBIRD_API_KEY: it stays on the server and is never sent back or logged.
// eBird's terms forbid publishing its data, so only a few names near each point are returned, never the
// list, and lookups per day are limited. Positions are not saved or logged.
// Road and place names come from Geoapify, with the secret GEOAPIFY_API_KEY. Its free plan: 3000 lookups a day and
// 5 a second, with "Powered by Geoapify" and OpenStreetMap credited in the app. Over the limit it may charge or
// stop, so NAMES_ALL stays well below. (OpenStreetMap's own Nominatim answers 403 to Supabase's servers.)
// Needs supabase/1-hotspot-tables.sql. "Verify JWT" must be off: users don't sign in.

const ORIGINS = ['https://gavinski101.github.io', 'null']; // 'null' = index.html opened from a folder
const REGION = 'ZA';
const REFRESH_DAYS = 7;
const NEAR_KM = 4;
const PER_POINT = 4;
const MAX_POINTS = 60;     // stops in one request
const MAX_PER_USER = 600;  // stops a day
const MAX_ALL = 20000;     // stops a day, everyone together
const DAY = 864e5;
const AGENT = 'BirdListBridge/0.1';
const NAMES_AT_ONCE = 10;
const NAMES_PER_USER = 100; // a day
const NAMES_ALL = 2000;     // a day, everyone together
const NAME_GAP_MS = 250;    // between two lookups of one user
const NAME_NEAR_M = 150;    // a road or place further away than this is not where the birds were

let memory = null; // { at, list: [[name, lat, lon, state]] }, kept while this instance runs

const env = (k) => Deno.env.get(k) || '';

function serverKey() {
  try { return JSON.parse(env('SUPABASE_SECRET_KEYS')).default || env('SUPABASE_SERVICE_ROLE_KEY'); } catch { return env('SUPABASE_SERVICE_ROLE_KEY'); }
}

async function db(path, body, extra = {}) {
  const key = serverKey();
  const headers = { apikey: key, 'content-type': 'application/json', ...extra };
  if (!key.startsWith('sb_')) headers.authorization = `Bearer ${key}`; // the older kind of key needs both
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`database ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const fresh = (x) => x && Date.now() - x.at < REFRESH_DAYS * DAY;

async function hotspots() {
  if (fresh(memory)) return memory.list;
  const [row] = await db(`hotspot_cache?region=eq.${REGION}&select=fetched_at,list`);
  if (row) memory = { at: Date.parse(row.fetched_at), list: row.list };
  if (fresh(memory)) return memory.list;
  try {
    // Without a name of our own, eBird answers 418 to the server's standard one ("Deno/...").
    const headers = { 'x-ebirdapitoken': env('EBIRD_API_KEY').trim(), 'user-agent': AGENT };
    const res = await fetch(`https://api.ebird.org/v2/ref/hotspot/${REGION}?fmt=json`, { headers });
    if (!res.ok) throw new Error(`eBird ${res.status}`);
    const list = (await res.json()).map((h) => [h.locName, h.lat, h.lng, String(h.subnational1Code || '').split('-')[1] || '']);
    if (!list.length) throw new Error('eBird sent an empty list');
    memory = { at: Date.now(), list };
    await db('hotspot_cache', { region: REGION, fetched_at: new Date().toISOString(), list }, { prefer: 'resolution=merge-duplicates,return=minimal' });
  } catch (e) {
    if (!memory) throw e;
    console.warn('refresh failed, using the older list:', e.message);
    memory = { ...memory, at: Date.now() - (REFRESH_DAYS - 1 / 24) * DAY }; // try again in an hour
  }
  return memory.list;
}

function km(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const h = Math.sin((lat2 - lat1) * rad / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

function nearest(list, [lat, lon]) {
  return list.filter((h) => Math.abs(h[1] - lat) < 0.05 && Math.abs(h[2] - lon) < 0.06)
    .map((h) => ({ name: h[0], km: Math.round(km(lat, lon, h[1], h[2]) * 100) / 100, state: h[3] }))
    .filter((h) => h.km <= NEAR_KM).sort((a, b) => a.km - b.km).slice(0, PER_POINT);
}

const allow = (key, n, max) => db('rpc/hotspot_allow', { p_who: key, p_points: n, p_max_who: max, p_max_all: MAX_ALL });

// The hamlet or village and the road at each point; '' when the map has none (wards and municipalities don't count).
async function placeNames(points) {
  const key = env('GEOAPIFY_API_KEY').trim();
  const names = points.map(() => null); // null = not looked up
  if (!key) { console.warn('place names: no GEOAPIFY_API_KEY'); return names; }
  for (let i = 0; i < points.length; i++) {
    const [lat, lon] = points[i];
    if (lat < -35 || lat > -22 || lon < 16 || lon > 33) continue; // South Africa only
    if (await allow('names', 1, NAMES_ALL) !== true) { console.warn('place names: our daily limit reached'); break; }
    if (i) await new Promise((done) => setTimeout(done, NAME_GAP_MS));
    try {
      // type=street: without it the nearest shop or house is returned, sometimes hundreds of metres away
      const url = `https://api.geoapify.com/v1/geocode/reverse?type=street&format=json&lang=en&lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&apiKey=${key}`;
      const res = await fetch(url, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`answer ${res.status}`);
      const [a] = (await res.json()).results || [];
      const near = a && (a.distance || 0) <= NAME_NEAR_M ? a : {};
      const place = [near.hamlet, near.village, near.suburb].find((x) => x && !/\bward \d+|municipality/i.test(x));
      // On a shared road, street is only the first number ("N9") and name has them all ("N9;N12").
      const road = near.street && String(near.name || '').startsWith(near.street) ? near.name : near.street;
      const tidy = (x) => String(x || '').replace(/;/g, '/').slice(0, 80);
      names[i] = { place: tidy(place), road: tidy(road) };
    } catch (e) {
      console.warn('place names:', String(e.message).replaceAll(key, '***'));
      break; // refused or slow: leave the service alone
    }
  }
  return names;
}

// The caller's address is only used scrambled together with the date and a secret.
async function who(req) {
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const text = `${ip}|${new Date().toISOString().slice(0, 10)}|${serverKey()}`;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin') || '';
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'Origin' };
  if (ORIGINS.includes(origin)) headers['access-control-allow-origin'] = origin;
  const answer = (status, body) => new Response(JSON.stringify(body), { status, headers });

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...headers, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
  }
  if (!ORIGINS.includes(origin)) return answer(403, { error: 'not allowed' });
  if (req.method !== 'POST') return answer(405, { error: 'POST only' });
  let points, wantNames;
  try {
    const body = JSON.parse((await req.text()).slice(0, 5000));
    wantNames = Array.isArray(body.names);
    points = wantNames ? body.names : body.points;
  } catch { return answer(400, { error: 'bad request' }); }
  const ok = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180;
  if (!Array.isArray(points) || !points.length || points.length > (wantNames ? NAMES_AT_ONCE : MAX_POINTS) || !points.every(ok)) return answer(400, { error: 'bad request' });

  try {
    const user = await who(req);
    const allowed = wantNames ? await allow(`${user} names`, points.length, NAMES_PER_USER) : await allow(user, points.length, MAX_PER_USER);
    if (allowed !== true) return answer(429, { error: 'too many lookups today' });
    if (wantNames) return answer(200, { names: await placeNames(points) });
    const list = await hotspots();
    return answer(200, { stops: points.map((p) => nearest(list, p)) });
  } catch (e) {
    console.error(e.message);
    return answer(503, { error: 'lookup not available' });
  }
});
