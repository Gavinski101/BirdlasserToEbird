// BirdLasser CSV -> eBird Record Format (Extended). No page code here, so it can be tested in Node.
// A classic script (not a module) so index.html also works when opened straight from a folder.
(function (root) {
  const STATIONARY_KM = 0.03; // eBird: Stationary when birding within ~30 m of one spot
  const TRAVEL_MAX_KM = 8;    // eBird suggests Traveling checklists under 8 km (5 miles)
  const MIN_EFFORT_MIN = 5;   // shorter than this, or a single record, is reported as Incidental
  const LONG_GAP_MIN = 60;
  const FAR_KM = 1.5;
  const STEP_KM = 1;       // records closer than this to the one before belong to the same stop
  const STEP_GAP_MIN = 75; // ...and no longer apart than this (lists go quiet when only new species are logged)
  const STOP_MIN = 10;     // a stop lasts at least this long and has 2 or more records, else it is part of a drive
  const DRIVE_GAP_MIN = 30;
  const OWN_KM = 0.5;      // nearer than this to a place named before: use that name
  const SURE_KM = 1.5;     // nearer than this to a hotspot: use its name; further is only offered

  // BirdLasser names that eBird's English (IOC) list does not have, for southern African birds.
  const NAMES = {
    'Yellow-billed Kite': 'Black Kite (Yellow-billed)',
    'White-breasted Cormorant': 'Great Cormorant (White-breasted)',
    'African Hoopoe': 'Common Hoopoe (African)',
    'Eurasian Hoopoe': 'Common Hoopoe (African)',
    'Rock Dove': 'Rock Dove (Feral Pigeon)',
    'Common House Martin': 'Western House Martin',
    'Agulhas Long-billed Lark': 'Cape Long-billed Lark (Agulhas)',
  };

  const NEEDED = ['English IOC', 'Date', 'Time', 'Latitude', 'Longitude'];

  function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    const s = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quoted) {
        if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim()));
  }

  // -> { records, unidentified, bad }; throws an Error with a readable message if it is not a BirdLasser export.
  function readBirdLasser(text) {
    const [head, ...body] = parseCsv(text);
    if (!head) throw new Error('The file is empty.');
    if (head.length === 19 && ['Traveling', 'Stationary', 'Incidental'].includes(head[12])) {
      throw new Error('This file is already an eBird import file, so there is nothing to convert. Choose the file you exported from BirdLasser; its name usually starts with "BirdLasser_".');
    }
    const missing = NEEDED.filter((n) => !head.includes(n));
    if (missing.length) throw new Error(`This doesn't look like a BirdLasser export. Missing columns: ${missing.join(', ')}.`);
    const records = [];
    let unidentified = 0, bad = 0;
    for (const cells of body) {
      const r = Object.fromEntries(head.map((h, i) => [h, (cells[i] || '').trim()]));
      const name = r['English IOC'];
      if (name === 'Unidentified') { unidentified++; continue; }
      const lat = parseFloat(r.Latitude), lon = parseFloat(r.Longitude);
      if (!name || !/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(r.Date) || !/^\d{1,2}:\d{2}/.test(r.Time) || !isFinite(lat) || !isFinite(lon)) { bad++; continue; }
      const dontCount = r["Don't count towards lifelist"] === 'Y';
      records.push({
        name, ebird: NAMES[name] || name, date: r.Date, time: r.Time, lat, lon,
        count: /^[1-9]\d*$/.test(r.Count) ? +r.Count : 0,
        heard: r['Seen/Heard'] === 'Heard', dontCount, include: !dontCount,
      });
    }
    records.sort((a, b) => (a.date + a.time.padStart(8, '0')).localeCompare(b.date + b.time.padStart(8, '0')));
    return { records, unidentified, bad };
  }

  function minutes(t) {
    const [h, m, s] = t.split(':').map(Number);
    return h * 60 + m + (s || 0) / 60;
  }

  function km(a, b) {
    const rad = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
      + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  }

  function centre(recs) {
    const mean = (k) => recs.reduce((t, r) => t + r[k], 0) / recs.length;
    return { lat: mean('lat'), lon: mean('lon') };
  }

  // Splits sorted records into suggested checklists: stops, and drives in pieces eBird accepts.
  // -> [{ kind: 'stop' | 'drive', records }], each within one day.
  function group(records) {
    const after = (a, b) => minutes(b.time) - minutes(a.time);
    const runs = [];
    for (const r of records) {
      const run = runs[runs.length - 1], p = run && run[run.length - 1];
      if (p && p.date === r.date && km(p, r) <= STEP_KM && after(p, r) <= STEP_GAP_MIN) run.push(r);
      else runs.push([r]);
    }
    const parts = [];
    for (const run of runs) {
      const last = parts[parts.length - 1];
      const sameDay = last && last.records[0].date === run[0].date;
      const kind = run.length > 1 && after(run[0], run[run.length - 1]) >= STOP_MIN ? 'stop' : 'drive';
      const join = sameDay && last.kind === kind && (kind === 'drive' || km(centre(last.records), centre(run)) <= STEP_KM);
      if (join) last.records.push(...run); else parts.push({ kind, records: [...run] });
    }
    return parts.flatMap((part) => {
      if (part.kind === 'stop') return [part];
      const pieces = [];
      let dist = 0;
      for (const r of part.records) {
        const piece = pieces[pieces.length - 1], p = piece && piece[piece.length - 1];
        const step = p ? km(p, r) : 0;
        if (p && dist + step <= TRAVEL_MAX_KM && after(p, r) <= DRIVE_GAP_MIN) { piece.push(r); dist += step; }
        else { pieces.push([r]); dist = 0; }
      }
      return pieces.map((records) => ({ kind: 'drive', records }));
    });
  }

  // A drive covers no single place, unless all its birds were at one spot.
  function oneSpot(g) {
    const c = centre(g.records);
    return g.kind === 'stop' || g.records.every((r) => km(c, r) <= OWN_KM);
  }

  // Place names for a group. places: [[name, lat, lon]], hotspots: [{ name, km }], nearest first.
  // -> { name, nearby: [{ name, km, hotspot }] }
  // name is only given when it is a safe guess; an exact hotspot name makes eBird file the list there.
  function suggest(g, places, hotspots) {
    const c = centre(g.records);
    const own = oneSpot(g) ? places.map(([name, lat, lon]) => ({ name, hotspot: false, km: km(c, { lat, lon }) }))
      .filter((x) => x.km <= OWN_KM).sort((a, b) => a.km - b.km) : [];
    const hot = oneSpot(g) ? hotspots.map((h) => ({ name: h.name, hotspot: true, km: h.km })) : [];
    const sure = g.kind === 'stop' && hot[0] && hot[0].km <= SURE_KM ? hot[0].name : '';
    const nearby = [...own, ...hot].filter((x, i, all) => all.findIndex((y) => y.name === x.name) === i);
    const known = own[0] ? own[0].name : sure;
    return { name: known || g.hint || '', sure: !!known, nearby: nearby.slice(0, 4) };
  }

  // Groups next to each other with the same nearest hotspot, one of them close to it, are one visit: joined if
  // little time passed and the whole stays short enough, otherwise a stop only gets the name as a hint.
  // hotspotsOf(g) -> [{ name, km }], nearest first.
  function joinSame(groups, hotspotsOf) {
    const out = [];
    for (const g of groups) {
      const b = { ...g, near: hotspotsOf(g)[0] };
      const a = out[out.length - 1];
      out.push(b);
      if (!a || !a.near || !b.near || a.near.name !== b.near.name || Math.min(a.near.km, b.near.km) > SURE_KM) continue;
      const [last, first] = [a.records[a.records.length - 1], b.records[0]];
      const gap = (Date.parse(`${first.date.replace(/\//g, '-')}T${first.time}`) - Date.parse(`${last.date.replace(/\//g, '-')}T${last.time}`)) / 60000;
      if (first.date !== last.date || gap < 0 || gap > LONG_GAP_MIN) continue;
      const records = [...a.records, ...b.records];
      let length = 0;
      for (let i = 1; i < records.length; i++) length += km(records[i - 1], records[i]);
      if (gap <= DRIVE_GAP_MIN && length <= TRAVEL_MAX_KM) {
        const typed = [a, b].find((x) => x.typed && x.place.trim());
        out.splice(-2, 2, { kind: 'stop', records, open: a.open || b.open, place: typed ? typed.place : '', typed: !!typed,
          hint: a.near.name, joined: first.time.slice(0, 5), near: a.near.km < b.near.km ? a.near : b.near });
      } else {
        for (const x of [a, b]) if (x.kind === 'stop') x.hint = x.near.name;
      }
    }
    return out;
  }

  // One checklist for the ticked records of one group. Null when nothing is ticked.
  function checklist(groupRecords, complete, kind = 'stop') {
    const inc = groupRecords.filter((r) => r.include);
    if (!inc.length) return null;
    let dist = 0, spread = 0, gap = 0;
    for (let i = 0; i < inc.length; i++) {
      if (i) {
        dist += km(inc[i - 1], inc[i]);
        gap = Math.max(gap, minutes(inc[i].time) - minutes(inc[i - 1].time));
      }
      for (let j = 0; j < i; j++) spread = Math.max(spread, km(inc[i], inc[j]));
    }
    const span = minutes(inc[inc.length - 1].time) - minutes(inc[0].time);
    const effort = inc.length > 1 && span >= MIN_EFFORT_MIN;
    const protocol = !effort ? 'Incidental' : spread <= STATIONARY_KM ? 'Stationary' : 'Traveling';
    const species = new Map();
    for (const r of inc) species.set(r.ebird, Math.max(species.get(r.ebird) || 0, r.count));
    // eBird wants "not complete" when a detected species is left out on purpose.
    const leftOut = groupRecords.some((r) => !r.include && !species.has(r.ebird));
    const warnings = [];
    if (protocol === 'Traveling' && dist > TRAVEL_MAX_KM) warnings.push(`You moved about ${dist.toFixed(1)} km. eBird suggests less than ${TRAVEL_MAX_KM} km per checklist.`);
    if (kind === 'stop' && spread > FAR_KM) warnings.push(`These birds are up to ${spread.toFixed(1)} km apart, so they may be from more than one place. If so, split the group.`);
    if (gap > LONG_GAP_MIN) warnings.push(`There is a gap of ${Math.round(gap)} minutes between two birds. If you left and came back, split the group.`);
    const mid = inc[Math.floor(inc.length / 2)];
    return {
      date: inc[0].date, start: inc[0].time.slice(0, 5), end: inc[inc.length - 1].time.slice(0, 5),
      lat: mid.lat, lon: mid.lon, protocol, species, warnings,
      duration: effort ? Math.max(1, Math.round(span)) : '',
      miles: protocol === 'Traveling' ? Math.max(0.01, Math.round(dist / 1.609 * 100) / 100) : '',
      complete: complete && effort && !leftOut,
    };
  }

  // eBird allows no quotes or line breaks, and a comma would shift the columns.
  const clean = (v) => String(v).replace(/"/g, '').replace(/[\r\n]+/g, ' ').replace(/,/g, ';').trim();

  function toEbird(list, { place, state, country, observers }) {
    const [y, m, d] = list.date.split('/').map(Number);
    return [...list.species].map(([name, count]) => [
      name, '', '', count || 'X', '', place, list.lat, list.lon, `${m}/${d}/${y}`, list.start, state, country,
      list.protocol, observers, list.duration, list.complete ? 'Y' : 'N', list.miles, '', '',
    ].map(clean).join(',')).join('\r\n') + '\r\n';
  }

  root.Convert = { parseCsv, readBirdLasser, group, centre, km, oneSpot, suggest, joinSame, checklist, toEbird, NAMES };
})(globalThis);
