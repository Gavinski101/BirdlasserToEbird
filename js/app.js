const $ = (id) => document.getElementById(id);
const PREFS = 'bird-list-bridge-v1'; // number of people, remembered on this device
const PLACES = 'bird-list-bridge-places'; // names typed before: [[name, lat, lon]]
const found = new Map(); // hotspots near a position: 'lat,lon' -> [{ name, km, state }]
const NAMES = 'bird-list-bridge-names'; // map names already looked up: { 'lat,lon': { place, road } }, '' = the map has none
const STATE_KM = 50; // a group without a hotspot of its own takes the province of the closest one within this distance
let looking = false; // the hotspot lookup is running
const asking = new Set(); // positions whose map name is being looked up now
let tidied = false; // groups at the same hotspot are joined once per file, not again after the user splits them
let groups = []; // [{ kind, records, place, guess, typed, edit, checked, open, splitting, hint, joined }], each becomes one eBird checklist

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function stored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or full */ }
}

function showError(msg) {
  $('error').textContent = msg;
  $('error').hidden = !msg;
}

async function load(buffer) {
  showError('');
  $('after').hidden = true;
  $('work').hidden = true;
  groups = [];
  $('state').value = ''; // only asked when the hotspots don't tell; the last trip's province may be wrong
  $('fileInfo').textContent = 'File uploaded';
  try {
    const { records, unidentified, bad } = Convert.readBirdLasser(new TextDecoder('utf-8').decode(buffer));
    if (!records.length) throw new Error('No birds found in this file.');
    groups = Convert.group(records);
    tidied = false;
    for (const g of groups) g.open = groups.length <= 2;
    suggestPlaces();
    getHotspots();
    const species = new Set(records.map((r) => r.ebird)).size;
    $('fileInfo').append(el('div', { className: 'big', textContent: `${species} species, ${records.length} records` }));
    if (unidentified) $('fileInfo').append(el('div', { textContent: `${unidentified} "Unidentified" left out.` }));
    if (bad) $('fileInfo').append(el('div', { className: 'warn', textContent: `${bad} records left out: no date, time or position.` }));
    $('work').hidden = false;
    drawGroups();
  } catch (e) {
    showError(e.message);
  }
}

const birdCount = (g) => {
  const n = g.records.filter((r) => r.include).length;
  return `${n} ${n === 1 ? 'bird' : 'birds'}`;
};

// The position eBird gets for this group, rounded.
function pin(g) {
  const l = Convert.checklist(g.records, false, g.kind) || Convert.centre(g.records);
  return `${l.lat.toFixed(3)},${l.lon.toFixed(3)}`;
}

// For groups without a hotspot or a name of their own. The position is part of the name because eBird puts
// places with the same name on one pin, and one road can be used in many places.
function mapName(g) {
  const at = ` (${pin(g).replace(',', ' ')})`;
  const { place, road } = stored(NAMES, {})[pin(g)] || {};
  if (g.kind === 'drive') return (road || 'Roadside') + at;
  if (place || road) return (place ? `Near ${place}` : road) + at;
  return `Stop ${shortDay(g.records[0].date)} ${g.records[0].time.slice(0, 5)}`;
}
const shortDay = (date) => new Date(`${date.replace(/\//g, '-')}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const dayName = (date) => new Date(`${date.replace(/\//g, '-')}T12:00`).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

function button(text, onClick) {
  const b = el('button', { type: 'button', className: 'btn ghost small-btn', textContent: text });
  b.addEventListener('click', onClick);
  return b;
}

// Rounded to about 100 m: enough to find a hotspot.
const spot = (g) => { const c = Convert.centre(g.records); return `${c.lat.toFixed(3)},${c.lon.toFixed(3)}`; };

// The province of the closest hotspot we know, or else the one the user chose.
function stateOf(g) {
  const c = Convert.centre(g.records);
  let best = { km: STATE_KM, state: '' };
  for (const [k, list] of found) {
    const state = list[0] && list[0].state;
    if (!state) continue;
    const [lat, lon] = k.split(',').map(Number);
    const km = Convert.km(c, { lat, lon });
    if (km < best.km) best = { km, state };
  }
  return best.state;
}

// Fills in names, but never over one the user typed or picked.
function suggestPlaces() {
  const places = stored(PLACES, []);
  for (const g of groups) {
    const s = Convert.suggest(g, places, found.get(spot(g)) || []);
    g.nearby = s.nearby;
    if (g.typed) continue;
    g.guess = !s.sure && g.kind === 'stop';
    g.fromMap = !s.name;
    g.place = s.name || mapName(g);
  }
}

// A joined group counts as one stop; the first name that was typed is kept.
function joinAbove(n) {
  const [a, b] = [groups[n - 1], groups[n]];
  const typed = [a, b].find((g) => g.typed && g.place.trim());
  groups.splice(n - 1, 2, { kind: 'stop', records: [...a.records, ...b.records], place: typed ? typed.place : '', typed: !!typed, open: a.open || b.open, hint: a.hint || b.hint, edit: true });
  tidied = true;
  suggestPlaces();
  drawGroups();
  getHotspots();
}

function splitAt(n, i) {
  const g = groups[n];
  const rest = { kind: g.kind, records: g.records.slice(i), open: true, edit: true };
  groups.splice(n, 1, { ...g, records: g.records.slice(0, i), open: true, splitting: false, joined: '' }, rest);
  tidied = true;
  suggestPlaces();
  drawGroups();
  getHotspots();
}

function drawGroups() {
  $('groups').replaceChildren(...groups.flatMap((g, n) => {
    const date = g.records[0].date;
    const newDay = !n || groups[n - 1].records[0].date !== date;
    g.info = el('div', { className: 'small' });
    const place = el('input', { type: 'text', id: `place${n}`, value: g.place, autocomplete: 'off', placeholder: 'Hotspot name or your own name' });
    place.addEventListener('input', () => { g.place = place.value; g.typed = true; refresh(); });
    const joined = el('p', { className: 'small', hidden: !g.joined, textContent: `The birds from ${g.joined} are at the same hotspot, so they were joined to this group. Use Split to undo.` });
    const picks = el('div', { className: 'tools' }, ...(g.nearby || []).map((x) => button(`${x.name} (${x.km.toFixed(1)} km)`, () => {
      g.place = place.value = x.name; g.typed = true; refresh();
    })));
    const birds = g.records.map((r, i) => {
      const box = el('input', { type: 'checkbox', checked: r.include });
      box.addEventListener('change', () => { r.include = box.checked; refresh(); });
      const row = el('label', { className: 'row bird' }, box, el('span', { className: 'name', textContent: r.name + (r.count ? ` (${r.count})` : '') }));
      if (r.heard) row.append(el('span', { className: 'tag', textContent: 'Heard' }));
      if (r.dontCount) row.append(el('span', { className: 'tag off', textContent: "Don't count" }));
      row.append(el('span', { className: 'time', textContent: r.time.slice(0, 5) }));
      return g.splitting && i ? [button(`Split here: new group from ${r.time.slice(0, 5)}`, () => splitAt(n, i)), row] : [row];
    }).flat();
    const list = el('details', { open: !!g.open }, el('summary', { textContent: 'Birds' }), ...birds);
    list.addEventListener('toggle', () => { g.open = list.open; });
    const mid = g.records[Math.floor(g.records.length / 2)];
    const tools = el('div', { className: 'tools' });
    if (!newDay) tools.append(button('Join with group above', () => joinAbove(n)));
    if (g.records.length > 1) tools.append(button(g.splitting ? 'Stop splitting' : 'Split', () => { g.splitting = !g.splitting; g.open = true; drawGroups(); }));
    // Closed, a card only shows the place and the number of birds. Closing it again counts as having checked it.
    const more = el('div', { hidden: !g.edit },
      el('label', { className: 'field', htmlFor: `place${n}`, textContent: 'Place' }), place, joined, picks,
      el('a', { className: 'small', href: `https://www.google.com/maps?q=${mid.lat},${mid.lon}`, target: '_blank', rel: 'noopener', textContent: 'Where was this? (opens Google Maps)' }),
      g.info, list, tools);
    const edit = button(g.edit ? 'Done' : 'Edit', () => {
      g.edit = !g.edit;
      if (!g.edit) g.checked = true;
      more.hidden = !g.edit;
      edit.textContent = g.edit ? 'Done' : 'Edit';
      edit.setAttribute('aria-expanded', g.edit);
      refresh();
    });
    edit.setAttribute('aria-expanded', !!g.edit);
    g.title = el('div', { className: 'place-name' });
    g.sum = el('div', { className: 'small muted' });
    g.tag = el('span', { className: 'tag check', textContent: 'Please check' });
    const panel = el('section', { className: 'panel group' },
      el('div', { className: 'card-head' },
        el('div', {}, el('h2', { className: 'when' }, `${g.kind === 'drive' ? 'On the way' : 'Stop'} ${g.records[0].time.slice(0, 5)} `, g.tag), g.title, g.sum), edit),
      more);
    return newDay ? [el('h2', { className: 'day', textContent: dayName(date) }), panel] : [panel];
  }));
  refresh();
}

function refresh() {
  const todo = [];
  if (!(Number.isInteger(+$('observers').value) && +$('observers').value >= 1)) todo.push('fill in how many people were birding');
  const unnamed = [];
  const guesses = [];
  for (const g of groups) {
    const l = g.list = Convert.checklist(g.records, $('complete').checked, g.kind);
    g.info.replaceChildren();
    const guess = g.guess && !g.typed && !g.checked;
    g.title.textContent = g.place.trim() || 'No name yet';
    g.sum.textContent = l ? birdCount(g) : 'Left out: nothing ticked';
    g.tag.hidden = !l || g.checked || !(guess || l.warnings.length);
    if (!l) { g.info.append('Nothing ticked: this group is left out.'); continue; }
    const km = l.miles ? `, ${(l.miles * 1.609).toFixed(1)} km` : '';
    const n = l.species.size;
    g.info.append(el('p', { textContent: `${l.start === l.end ? l.start : `${l.start}–${l.end}`}, ${n} species, ${l.protocol}${l.duration ? `, ${l.duration} min` : ''}${km}, ${l.complete ? 'complete' : 'not complete'}` }));
    if (g.place.includes(',')) g.info.append(el('div', { className: 'warn', textContent: "eBird files can't hold a comma in the place name, so it becomes a semicolon. If this is a hotspot, move the checklist to it in eBird afterwards." }));
    g.info.append(...l.warnings.map((w) => el('div', { className: 'warn', textContent: w })));
    if (!g.place.trim()) unnamed.push(l.start);
    if (guess) guesses.push(l.start);
  }
  const used = groups.filter((g) => g.list).length;
  const states = new Set(groups.filter((g) => g.list).map(stateOf));
  const unknown = states.has('');
  $('stateField').hidden = !unknown || looking;
  if (unknown && looking) todo.push('wait for the hotspots');
  else if (unknown && !$('state').value) todo.push('choose the province');
  $('hotspots').href = `https://ebird.org/region/ZA${states.size === 1 && !unknown ? `-${[...states][0]}` : ''}/hotspots`;
  $('groupInfo').textContent = `Your list is split into ${groups.length} ${groups.length === 1 ? 'group' : 'groups'}. Each becomes one eBird checklist.`;
  $('credit').hidden = !found.size;
  if (unnamed.length) todo.push(`name the ${unnamed.length === 1 ? 'stop' : 'stops'} at ${unnamed.join(', ')}`);
  if (!used) todo.push('tick at least one bird');
  $('todo').textContent = todo.length ? `Still to do: ${todo.join('; ')}.` : `Ready: ${used} ${used === 1 ? 'checklist' : 'checklists'}.`;
  if (guesses.length) $('todo').append(` ${guesses.length === 1 ? 'This name is a guess' : 'These names are guesses'}, please check: ${guesses.join(', ')}.`);
  $('download').disabled = todo.length > 0;
  $('after').hidden = true; // a change makes the last download out of date
}

function download() {
  const opts = { country: 'ZA', observers: +$('observers').value };
  const used = groups.filter((g) => g.list);
  const text = used.map((g) => Convert.toEbird(g.list, { ...opts, state: stateOf(g) || $('state').value, place: g.place.trim() })).join('');
  const what = used.length === 1 ? used[0].place.trim().replace(/[\\/:*?"<>|,]+/g, ' ').trim() : `${used.length} checklists`;
  const name = `${used[0].list.date.replace(/\//g, '')} ${what} ebird import.csv`;
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  rememberPlaces(used);
  $('saved').textContent = `Saved as "${name}" in your downloads. Now:`;
  $('after').hidden = false;
}

// Names that are not hotspots become the user's own eBird locations; the same name again lands there.
function rememberPlaces(used) {
  const hot = new Set([...found.values()].flat().map((h) => h.name));
  const places = new Map(stored(PLACES, []).map((p) => [p[0], p]));
  for (const g of used) {
    const name = g.place.trim();
    if (!g.typed || hot.has(name) || places.has(name)) continue;
    const c = Convert.centre(g.records);
    places.set(name, [name, c.lat, c.lon]);
  }
  store(PLACES, [...places.values()]);
}

// Asks the lookup server for hotspots near the groups. Only rounded positions are sent, no birds or dates.
async function getHotspots() {
  const need = [...new Set(groups.map(spot))].filter((k) => !found.has(k));
  const say = (t) => { $('hotspotInfo').textContent = t; $('hotspotRetry').hidden = true; };
  if (!need.length) { tidy(); redraw(); getNames(); return; }
  say('Looking up eBird hotspots…');
  looking = true;
  try {
    for (let i = 0; i < need.length; i += 60) {
      const part = need.slice(i, i + 60);
      const res = await fetch(HOTSPOT_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ points: part.map((k) => k.split(',').map(Number)) }) });
      if (!res.ok) throw new Error(res.status);
      const { stops } = await res.json();
      part.forEach((k, n) => found.set(k, stops[n] || []));
    }
    say('');
    tidy();
  } catch (e) {
    say(e.message === '429' ? 'Too many hotspot lookups today. Type the names yourself, or try again tomorrow.'
      : "Couldn't look up the hotspots. Type the names yourself, or try again when you're online.");
    $('hotspotRetry').hidden = false;
  }
  looking = false;
  redraw();
  getNames();
}

function tidy() {
  if (!tidied) groups = Convert.joinSame(groups, (g) => found.get(spot(g)) || []);
  tidied = true;
}

function redraw() {
  const editing = document.activeElement?.id; // don't throw the user out of a name being typed
  suggestPlaces();
  drawGroups();
  if (editing?.startsWith('place')) $(editing)?.focus();
}

// Map names for groups that have no hotspot or name of their own. Kept on this device, so each is asked once.
async function getNames() {
  const known = stored(NAMES, {});
  const need = [...new Set(groups.filter((g) => g.fromMap && !g.typed && found.has(spot(g))).map(pin))].filter((k) => typeof known[k] !== 'object' && !asking.has(k));
  if (!need.length) return;
  need.forEach((k) => asking.add(k));
  $('hotspotInfo').textContent = 'Looking up road and place names…';
  try {
    for (let i = 0; i < need.length; i += 5) { // a few at a time, so they show as they come
      const part = need.slice(i, i + 5);
      const res = await fetch(HOTSPOT_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ names: part.map((k) => k.split(',').map(Number)) }) });
      if (!res.ok) break;
      const { names } = await res.json();
      const got = part.map((k, n) => [k, names[n]]).filter((x) => x[1] && typeof x[1] === 'object');
      store(NAMES, { ...stored(NAMES, {}), ...Object.fromEntries(got) });
      redraw();
      if (got.length < part.length) break; // the map service is busy or refuses
    }
  } catch { /* offline: the plain names stay */ }
  need.forEach((k) => asking.delete(k));
  if (!asking.size) $('hotspotInfo').textContent = '';
}

function savePrefs() {
  try { localStorage.setItem(PREFS, JSON.stringify({ observers: $('observers').value })); } catch { /* private mode */ }
}

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) await load(await f.arrayBuffer());
  e.target.value = ''; // so the same file can be chosen again after a change
});
for (const id of ['state', 'observers', 'complete']) $(id).addEventListener('input', () => { savePrefs(); refresh(); });
$('download').addEventListener('click', download);
$('hotspotRetry').addEventListener('click', getHotspots);

try {
  const p = JSON.parse(localStorage.getItem(PREFS)) || {};
  $('observers').value = p.observers || '';
} catch { /* first visit */ }

// Versions 0.0.4 to 0.0.7 kept the user's eBird key and the hotspot list here.
try { localStorage.removeItem('bird-list-bridge-key'); localStorage.removeItem('bird-list-bridge-hotspots'); } catch { /* private mode */ }

// ---------- install button ----------
// Top right, hidden once installed.
// Android / desktop Chrome and Edge: the browser's own install popup (beforeinstallprompt).
// iPhone / iPad (no install API) and Firefox: a sheet with the steps.
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const UA = navigator.userAgent;
const isIOS = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isFirefoxAndroid = /Android/.test(UA) && /Firefox/.test(UA);
let installEvt = null;   // the saved install popup
let installSeen = false; // the browser offered an install this session (stays offered after "Cancel")
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; installSeen = true; updateInstall(); });
addEventListener('appinstalled', () => { installEvt = null; installSeen = false; updateInstall(); });
function updateInstall() {
  $('installBtn').hidden = isStandalone() || !(installEvt || installSeen || isIOS || isFirefoxAndroid);
  // Only an installed app is in Android's share menu. iPhones and iPads never offer web apps there.
  $('shareTip').hidden = !(isStandalone() && /Android/.test(UA) && !isFirefoxAndroid);
  $('iosTip').hidden = !isIOS;
  $('howTo').hidden = !$('shareTip').hidden || !$('iosTip').hidden;
}
function installSteps() {
  if (isIOS) {
    const m = UA.match(/OS (\d+)_(\d+)/);
    const ver = m ? +m[1] + +m[2] / 100 : 99;
    if (/CriOS|FxiOS|EdgiOS/.test(UA) && ver < 16.04) return ['Open this page in <b>Safari</b> (on this iOS version only Safari can add apps to the home screen).', 'Then tap Install there.'];
    const share = /CriOS/.test(UA) ? 'Tap the <b>Share</b> button in the address bar (top right).'
      : /FxiOS/.test(UA) ? 'Tap the menu <b>☰</b>, then <b>Share</b>.'
      : /EdgiOS/.test(UA) ? 'Tap the menu <b>…</b>, then <b>Share</b>.'
      : 'Tap the <b>Share</b> button (a square with an arrow). On newer iPhones it is inside the <b>•••</b> menu at the bottom; on an iPad it is at the top.';
    return [share, 'Scroll down and tap <b>Add to Home Screen</b>.', 'Tap <b>Add</b> (leave “Open as Web App” on if you see it).'];
  }
  return ['Tap the browser menu <b>⋮</b> (top right).', 'Tap <b>Install app</b> or <b>Add to Home screen</b>.', 'Tap <b>Install</b> to confirm.'];
}
async function doInstall() {
  if (installEvt) {
    const e = installEvt; installEvt = null;
    e.prompt();
    await e.userChoice.catch(() => null);
    updateInstall();
    return;
  }
  $('installSteps').innerHTML = installSteps().map((s) => `<li>${s}</li>`).join('');
  $('installSheet').hidden = false;
}
$('installBtn').addEventListener('click', doInstall);
$('installOk').addEventListener('click', () => { $('installSheet').hidden = true; });
$('installSheet').addEventListener('click', (e) => { if (e.target === $('installSheet')) $('installSheet').hidden = true; });
matchMedia('(display-mode: standalone)').addEventListener?.('change', updateInstall);
updateInstall();

async function takeShared() {
  if (!new URLSearchParams(location.search).has('shared')) return;
  history.replaceState(null, '', './');
  const c = await caches.open('bird-list-bridge-share');
  const res = await c.match('shared-file');
  if (!res) return;
  await c.delete('shared-file');
  const get = (h) => decodeURIComponent(res.headers.get(h) || '');
  if (get('x-files') === '0') {
    showError(`BirdLasser shared no file, only this text: "${get('x-text')}". Save the export and use "Choose BirdLasser file".`);
    return;
  }
  await load(await res.arrayBuffer());
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js');
  takeShared();
}
