const $ = (id) => document.getElementById(id);
const PREFS = 'bird-list-bridge-v1'; // province and number of people, remembered on this device
let days = []; // [{ date, records, place }]

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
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
  days = [];
  $('fileInfo').textContent = `File ${how}: ${name || '(no name)'}, type "${type || 'none'}", ${buffer.byteLength} bytes`;
  try {
    const { records, unidentified, bad } = Convert.readBirdLasser(new TextDecoder('utf-8').decode(buffer));
    if (!records.length) throw new Error('No birds found in this file.');
    const byDate = Map.groupBy ? Map.groupBy(records, (r) => r.date) : records.reduce((m, r) => m.set(r.date, [...(m.get(r.date) || []), r]), new Map());
    days = [...byDate].map(([date, recs]) => ({ date, records: recs, place: '' }));
    const species = new Set(records.map((r) => r.ebird)).size;
    $('fileInfo').append(el('div', { className: 'big', textContent: `${species} species, ${records.length} records` }));
    if (unidentified) $('fileInfo').append(el('div', { textContent: `${unidentified} "Unidentified" left out.` }));
    if (bad) $('fileInfo').append(el('div', { className: 'warn', textContent: `${bad} records left out: no date, time or position.` }));
    $('work').hidden = false;
    drawDays();
  } catch (e) {
    showError(e.message);
  }
}

function drawDays() {
  $('days').replaceChildren(...days.map((day, n) => {
    const info = el('div', { className: 'small' });
    const place = el('input', { type: 'text', id: `place${n}`, value: day.place, autocomplete: 'off', placeholder: 'Hotspot name or your own name' });
    place.addEventListener('input', () => { day.place = place.value; refresh(); });
    const birds = day.records.map((r) => {
      const box = el('input', { type: 'checkbox', checked: r.include });
      box.addEventListener('change', () => { r.include = box.checked; refresh(); });
      const row = el('label', { className: 'row bird' }, box, el('span', { className: 'name', textContent: r.name + (r.count ? ` (${r.count})` : '') }));
      if (r.heard) row.append(el('span', { className: 'tag', textContent: 'Heard' }));
      if (r.dontCount) row.append(el('span', { className: 'tag off', textContent: "Don't count" }));
      row.append(el('span', { className: 'time', textContent: r.time.slice(0, 5) }));
      return row;
    });
    day.info = info;
    return el('section', { className: 'panel' },
      el('h2', { textContent: new Date(`${day.date.replace(/\//g, '-')}T12:00`).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) }),
      el('label', { className: 'field', htmlFor: `place${n}`, textContent: 'Place' }), place, info,
      el('p', { className: 'small muted', textContent: 'Untick a bird to leave it out. The "Heard" label is only shown here, never sent to eBird.' }),
      ...birds);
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
  let any = false;
  for (const day of days) {
    day.list = Convert.checklist(day.records, $('complete').checked);
    const l = day.list;
    day.info.replaceChildren();
    if (!l) { day.info.append('Nothing ticked: this day is left out.'); continue; }
    any = true;
    const km = l.miles ? `, ${(l.miles * 1.609).toFixed(1)} km` : '';
    day.info.append(el('p', { textContent: `${l.start}–${l.end}, ${l.species.size} species, ${l.protocol}${l.duration ? `, ${l.duration} min` : ''}${km}, ${l.complete ? 'complete' : 'not complete'}` }));
    if (day.place.includes(',')) day.info.append(el('div', { className: 'warn', textContent: "eBird files can't hold a comma in the place name; it becomes a semicolon." }));
    day.info.append(...l.warnings.map((w) => el('div', { className: 'warn', textContent: w })));
    if (!day.place.trim()) todo.push(days.length > 1 ? `name the place for ${day.date}` : 'name the place');
  }
  if (!any) todo.push('tick at least one bird');
  $('todo').textContent = todo.length ? `Still to do: ${todo.join(', ')}.` : '';
  $('download').disabled = todo.length > 0;
  $('after').hidden = true; // a change makes the last download out of date
}

function download() {
  const opts = { state: $('state').value, country: 'ZA', observers: +$('observers').value };
  const used = days.filter((d) => d.list);
  const text = used.map((d) => Convert.toEbird(d.list, { ...opts, place: d.place.trim() })).join('');
  const place = used[0].place.trim().replace(/[\\/:*?"<>|,]+/g, ' ').trim();
  const name = `${used[0].date.replace(/\//g, '')} ${place} ebird import.csv`;
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  $('saved').textContent = `Saved as "${name}" in your downloads. Now:`;
  $('after').hidden = false;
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
$('download').addEventListener('click', download);

try {
  const p = JSON.parse(localStorage.getItem(PREFS)) || {};
  $('state').value = p.state || '';
  $('observers').value = p.observers || '';
} catch { /* first visit */ }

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
