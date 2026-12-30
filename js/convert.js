// BirdLasser CSV -> eBird Record Format (Extended). No page code here, so it can be tested in Node.
// A classic script (not a module) so index.html also works when opened straight from a folder.
(function (root) {
  const STATIONARY_KM = 0.03; // eBird: Stationary when birding within ~30 m of one spot
  const TRAVEL_MAX_KM = 8;    // eBird suggests Traveling checklists under 8 km (5 miles)
  const MIN_EFFORT_MIN = 5;   // shorter than this, or a single record, is reported as Incidental
  const LONG_GAP_MIN = 60;
  const FAR_KM = 1.5;

  // BirdLasser names that eBird's English (IOC) list does not have, for southern African birds.
  const NAMES = {
    'Yellow-billed Kite': 'Black Kite (Yellow-billed)',
    'White-breasted Cormorant': 'Great Cormorant (White-breasted)',
    'African Hoopoe': 'Common Hoopoe (African)',
    'Eurasian Hoopoe': 'Common Hoopoe (African)',
    'Rock Dove': 'Rock Dove (Feral Pigeon)',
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

  // One checklist for the ticked records of one day. Null when nothing is ticked.
  function checklist(dayRecords, complete) {
    const inc = dayRecords.filter((r) => r.include);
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
    const leftOut = dayRecords.some((r) => !r.include && !species.has(r.ebird));
    const warnings = [];
    if (protocol === 'Traveling' && dist > TRAVEL_MAX_KM) warnings.push(`You moved about ${dist.toFixed(1)} km. eBird suggests less than ${TRAVEL_MAX_KM} km per checklist.`);
    if (spread > FAR_KM) warnings.push(`These birds are up to ${spread.toFixed(1)} km apart, so they may be from more than one place. This page puts them all at one place.`);
    if (gap > LONG_GAP_MIN) warnings.push(`There is a gap of ${Math.round(gap)} minutes between two birds. Was it one outing?`);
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

  root.Convert = { parseCsv, readBirdLasser, checklist, toEbird, NAMES };
})(globalThis);
