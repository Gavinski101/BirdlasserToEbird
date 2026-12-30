const $ = (id) => document.getElementById(id);
const PREFS = 'bird-list-bridge-v1'; // province and number of people, remembered on this device
const KEY = 'bird-list-bridge-key'; // the user's own eBird key: kept on this device, sent only to eBird
const PLACES = 'bird-list-bridge-places'; // names typed before: [[name, lat, lon]]
const HOTSPOTS = 'bird-list-bridge-hotspots'; // { 'ZA-WC': { at, list: [[name, lat, lon]] } }
const HOTSPOT_DAYS = 30; // fetched again after this, since new hotspots get added
let groups = []; // [{ kind, records, place, typed, open, splitting }], each becomes one eBird checklist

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

// how = 'chosen' or 'shared'. The file type is shown because phones label BirdLasser files differently.
async function load(buffer, name, type, how) {
  showError('');
  $('after').hidden = true;
  $('work').hidden = true;
  groups = [];
  $('fileInfo').textContent = `File ${how}: ${name || '(no name)'}, type "${type || 'none'}", ${buffer.byteLength} bytes`;
  try {
    const { records, unidentified, bad } = Convert.readBirdLasser(new TextDecoder('utf-8').decode(buffer));
    if (!records.length) throw new Error('No birds found in this file.');
    groups = Convert.group(records);
    for (const g of groups) g.open = groups.length <= 2;
    suggestPlaces();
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
  const heard = g.records.filter((r) => r.heard).length;
  return `${g.records.length} ${g.records.length === 1 ? 'bird' : 'birds'}${heard ? `, ${heard} heard` : ''}`;
};
const enRoute = (g) => (g.kind === 'drive' ? `En route ${g.records[0].time.slice(0, 5)}` : '');
const dayName = (date) => new Date(`${date.replace(/\//g, '-')}T12:00`).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

function button(text, onClick) {
  const b = el('button', { type: 'button', className: 'btn ghost small-btn', textContent: text });
  b.addEventListener('click', onClick);
  return b;
}

// Fills in names, but never over one the user typed or picked.
function suggestPlaces() {
  const hot = stored(HOTSPOTS, {})[`ZA-${$('state').value}`];
  const places = stored(PLACES, []);
  for (const g of groups) {
    const s = Convert.suggest(g, places, hot ? hot.list : []);
    g.nearby = s.nearby;
    if (!g.typed) g.place = s.name || enRoute(g);
  }
}

// A joined group counts as one stop; the first name that was typed is kept.
function joinAbove(n) {
  const [a, b] = [groups[n - 1], groups[n]];
  const typed = [a, b].find((g) => g.typed && g.place.trim());
  groups.splice(n - 1, 2, { kind: 'stop', records: [...a.records, ...b.records], place: typed ? typed.place : '', typed: !!typed, open: a.open || b.open });
  suggestPlaces();
  drawGroups();
}

function splitAt(n, i) {
  const g = groups[n];
  const rest = { kind: g.kind, records: g.records.slice(i), open: true };
  groups.splice(n, 1, { ...g, records: g.records.slice(0, i), open: true, splitting: false }, rest);
  suggestPlaces();
  drawGroups();
}

function drawGroups() {
  $('groups').replaceChildren(...groups.flatMap((g, n) => {
    const date = g.records[0].date;
    const newDay = !n || groups[n - 1].records[0].date !== date;
    g.info = el('div', { className: 'small' });
    const place = el('input', { type: 'text', id: `place${n}`, value: g.place, autocomplete: 'off', placeholder: 'Hotspot name or your own name' });
    place.addEventListener('input', () => { g.place = place.value; g.typed = true; refresh(); });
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
    const list = el('details', { open: !!g.open }, el('summary', { textContent: birdCount(g) }), ...birds);
    list.addEventListener('toggle', () => { g.open = list.open; });
    const mid = g.records[Math.floor(g.records.length / 2)];
    const tools = el('div', { className: 'tools' });
    if (!newDay) tools.append(button('Join with group above', () => joinAbove(n)));
    if (g.records.length > 1) tools.append(button(g.splitting ? 'Stop splitting' : 'Split', () => { g.splitting = !g.splitting; g.open = true; drawGroups(); }));
    const fromEbird = (g.nearby || []).some((x) => x.hotspot);
    const credit = el('p', { className: 'small muted credit', hidden: !fromEbird }, 'Hotspots from ', el('a', { href: 'https://ebird.org', target: '_blank', rel: 'noopener', textContent: 'eBird.org' }));
    const setup = button('Find hotspots automatically', () => { $('hotspotSetup').open = true; $('hotspotSetup').scrollIntoView({ behavior: 'smooth' }); $('key').focus({ preventScroll: true }); });
    setup.hidden = g.kind !== 'stop' || !!g.place || !!stored(KEY, '');
    const panel = el('section', { className: 'panel group' },
      el('h2', { textContent: `${g.kind === 'drive' ? 'On the way' : 'Stop'} ${g.records[0].time.slice(0, 5)}` }),
      el('label', { className: 'field', htmlFor: `place${n}`, textContent: 'Place' }), place, setup, picks, credit,
      el('a', { className: 'small', href: `https://www.google.com/maps?q=${mid.lat},${mid.lon}`, target: '_blank', rel: 'noopener', textContent: 'Where was this? (opens Google Maps)' }),
      g.info, list, tools);
    return newDay ? [el('h2', { className: 'day', textContent: dayName(date) }), panel] : [panel];
  }));
  refresh();
}

function refresh() {
  const state = $('state').value;
  $('hotspotHelp').hidden = !state;
  if (state) $('hotspots').href = `https://ebird.org/region/ZA-${state}/hotspots`;
  const todo = [];
  if (!state) todo.push('choose the province');
  if (!(Number.isInteger(+$('observers').value) && +$('observers').value >= 1)) todo.push('fill in how many people were birding');
  const unnamed = [];
  for (const g of groups) {
    const l = g.list = Convert.checklist(g.records, $('complete').checked, g.kind);
    g.info.replaceChildren();
    if (!l) { g.info.append('Nothing ticked: this group is left out.'); continue; }
    const km = l.miles ? `, ${(l.miles * 1.609).toFixed(1)} km` : '';
    const n = l.species.size;
    g.info.append(el('p', { textContent: `${l.start === l.end ? l.start : `${l.start}–${l.end}`}, ${n} species, ${l.protocol}${l.duration ? `, ${l.duration} min` : ''}${km}, ${l.complete ? 'complete' : 'not complete'}` }));
    if (g.place.includes(',')) g.info.append(el('div', { className: 'warn', textContent: "eBird files can't hold a comma in the place name, so it becomes a semicolon. If this is a hotspot, move the checklist to it in eBird afterwards." }));
    g.info.append(...l.warnings.map((w) => el('div', { className: 'warn', textContent: w })));
    if (!g.place.trim()) unnamed.push(l.start);
  }
  const used = groups.filter((g) => g.list).length;
  $('groupInfo').textContent = `Your list is split into ${groups.length} ${groups.length === 1 ? 'group' : 'groups'}. Each becomes one eBird checklist.`;
  if (unnamed.length) todo.push(`name the ${unnamed.length === 1 ? 'stop' : 'stops'} at ${unnamed.join(', ')}`);
  if (!used) todo.push('tick at least one bird');
  $('todo').textContent = todo.length ? `Still to do: ${todo.join('; ')}.` : `Ready: ${used} ${used === 1 ? 'checklist' : 'checklists'}.`;
  $('download').disabled = todo.length > 0;
  $('after').hidden = true; // a change makes the last download out of date
}

function download() {
  const opts = { state: $('state').value, country: 'ZA', observers: +$('observers').value };
  const used = groups.filter((g) => g.list);
  const text = used.map((g) => Convert.toEbird(g.list, { ...opts, place: g.place.trim() })).join('');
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
  const hot = new Set(Object.values(stored(HOTSPOTS, {})).flatMap((x) => x.list.map((h) => h[0])));
  const places = new Map(stored(PLACES, []).map((p) => [p[0], p]));
  for (const g of used) {
    const name = g.place.trim();
    if (!g.typed || hot.has(name) || places.has(name) || /^En route/i.test(name)) continue;
    const c = Convert.centre(g.records);
    places.set(name, [name, c.lat, c.lon]);
  }
  store(PLACES, [...places.values()]);
}

// Asks eBird for the whole province, so eBird is never told where the user was birding.
async function getHotspots(force) {
  const key = stored(KEY, ''), region = `ZA-${$('state').value}`;
  $('keyForget').hidden = !key;
  const have = stored(HOTSPOTS, {})[region];
  const say = (t) => { $('keyInfo').textContent = t; };
  $('credit').hidden = !have;
  if (!key) $('hotspotSetup').open = true; // stays out of the way once a key is saved
  if (!key || !$('state').value) { say(key ? 'Choose the province to load its hotspots.' : 'Hotspot names are off until you save your eBird key above.'); return; }
  if (have && !force && Date.now() - have.at < HOTSPOT_DAYS * 864e5) { say(`${have.list.length} hotspots ready.`); return; }
  say('Getting the hotspots from eBird…');
  try {
    const res = await fetch(`https://api.ebird.org/v2/ref/hotspot/${region}?fmt=json`, { headers: { 'x-ebirdapitoken': key } });
    if (res.status === 401 || res.status === 403) { say("eBird didn't accept this key. Check that you copied all of it."); return; }
    if (!res.ok) throw new Error(res.status);
    const list = (await res.json()).map((h) => [h.locName, h.lat, h.lng]);
    store(HOTSPOTS, { ...stored(HOTSPOTS, {}), [region]: { at: Date.now(), list } });
    $('credit').hidden = false;
    say(`${list.length} hotspots ready.`);
    if (region === `ZA-${$('state').value}` && groups.length) { suggestPlaces(); drawGroups(); }
  } catch {
    say(have ? `Couldn't reach eBird; using the ${have.list.length} hotspots saved earlier.` : "Couldn't reach eBird. Try again when you're online.");
  }
}

function savePrefs() {
  try { localStorage.setItem(PREFS, JSON.stringify({ state: $('state').value, observers: $('observers').value })); } catch { /* private mode */ }
}

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) await load(await f.arrayBuffer(), f.name, f.type, 'chosen');
  e.target.value = ''; // so the same file can be chosen again after a change
});
for (const id of ['state', 'observers', 'complete']) $(id).addEventListener('input', () => { savePrefs(); refresh(); });
$('state').addEventListener('change', () => { if (groups.length) { suggestPlaces(); drawGroups(); } getHotspots(); });
$('download').addEventListener('click', download);
$('keySave').addEventListener('click', () => {
  const key = $('key').value.trim();
  if (!key) { $('keyInfo').textContent = 'Paste your eBird key in the box first.'; return; }
  store(KEY, key);
  $('key').value = '';
  $('hotspotSetup').open = false;
  getHotspots(true);
});
$('keyForget').addEventListener('click', () => {
  localStorage.removeItem(KEY);
  localStorage.removeItem(HOTSPOTS);
  if (groups.length) { suggestPlaces(); drawGroups(); }
  getHotspots();
});

try {
  const p = JSON.parse(localStorage.getItem(PREFS)) || {};
  $('state').value = p.state || '';
  $('observers').value = p.observers || '';
} catch { /* first visit */ }

getHotspots();

let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; $('install').hidden = false; });
$('install').addEventListener('click', () => { installEvent?.prompt(); $('install').hidden = true; });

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
  await load(await res.arrayBuffer(), get('x-name'), get('x-type'), 'shared');
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js');
  takeShared();
}
