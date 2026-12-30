// node scripts/test-convert.mjs : checks the conversion rules with made-up records.
import assert from 'node:assert/strict';
import '../js/convert.js';
const { readBirdLasser, group, suggest, joinSame, checklist, toEbird } = globalThis.Convert;

const HEAD = "English IOC,Date,Time,Latitude,Longitude,Seen/Heard,Count,Don't count towards lifelist";
const make = (...rows) => readBirdLasser(`\uFEFF${HEAD}\r\n${rows.join('\r\n')}\r\n`);
const opts = { place: 'Test, "Place"', state: 'WC', country: 'ZA', observers: 2 };

let r = make(
  'Grey Heron,2026/01/02,08:30:00,-34.0000,22.0000,Seen,2,N',
  'Cape Robin-Chat,2026/01/02,08:00:00,-34.0000,22.0000,Heard,X,N',
  'Grey Heron,2026/01/02,08:40:00,-34.0050,22.0000,Seen,5,N',
  'Unidentified,2026/01/02,08:41:00,-34.0050,22.0000,Seen,X,N',
  'Yellow-billed Kite,2026/01/02,09:00:00,-34.0050,22.0000,Seen,X,N',
);
assert.equal(r.unidentified, 1);
let l = checklist(r.records, true);
assert.equal(l.protocol, 'Traveling');
assert.equal(l.start, '08:00');
assert.equal(l.duration, 60);
assert.equal(l.complete, true);
let lines = toEbird(l, opts).trimEnd().split('\r\n');
assert.equal(lines.length, 3);
assert.ok(lines.every((x) => x.split(',').length === 19 && !x.includes('"')));
assert.equal(lines[1], 'Grey Heron,,,5,,Test; Place,-34.005,22,1/2/2026,08:00,WC,ZA,Traveling,2,60,Y,0.35,,');
assert.ok(lines[2].startsWith('Black Kite (Yellow-billed),,,X,'));
assert.ok(!/heard/i.test(lines.join()));

// Leaving a species out makes the list incomplete, unless another record of it stays in.
r.records.find((x) => x.name === 'Grey Heron').include = false;
assert.equal(checklist(r.records, true).complete, true);
r.records.find((x) => x.name === 'Cape Robin-Chat').include = false;
assert.equal(checklist(r.records, true).complete, false);

// Don't count starts unticked; one spot = Stationary; one record = Incidental without effort.
r = make('A,2026/01/02,08:00:00,-34,22,Seen,X,N', 'B,2026/01/02,08:10:00,-34,22,Seen,X,N', 'C,2026/01/02,08:20:00,-34,22,Seen,X,Y');
l = checklist(r.records, true);
assert.deepEqual([l.protocol, l.miles, l.complete, l.species.size], ['Stationary', '', false, 2]);
l = checklist(make('A,2026/01/02,08:00:00,-34,22,Seen,X,N').records, true);
assert.deepEqual([l.protocol, l.duration, l.complete], ['Incidental', '', false]);
assert.equal(checklist([], true), null);

// Grouping: a stop, a drive cut at 8 km travelled or a 30 min gap, the same place again, a new day.
const at = (d, t, lat) => `A,2026/01/0${d},${t}:00,${lat},22,Seen,X,N`;
const g = group(make(
  at(2, '08:00', -34), at(2, '08:20', -34.001),
  at(2, '08:30', -34.05), at(2, '08:35', -34.09), at(2, '08:40', -34.14), at(2, '09:20', -34.16),
  at(2, '10:00', -34.3), at(2, '10:15', -34.3), at(2, '12:00', -34.3), at(2, '12:15', -34.3),
  at(3, '12:20', -34.3),
).records);
assert.deepEqual(g.map((x) => [x.kind, x.records.length]), [['stop', 2], ['drive', 2], ['drive', 1], ['drive', 1], ['stop', 4], ['drive', 1]]);

// Names: own place first, then a hotspot within 1.5 km; further away is only offered.
const hs = [{ name: 'Near', km: 0.5 }, { name: 'Far', km: 3 }];
const s = suggest(g[0], [], hs);
assert.deepEqual([s.name, s.nearby.map((x) => x.name)], ['Near', ['Near', 'Far']]);
assert.equal(suggest(g[0], [['Mine', -34.001, 22]], hs).name, 'Mine');
assert.equal(suggest(g[0], [], hs.slice(1)).name, '');
assert.deepEqual(suggest(g[1], [], hs), { name: '', sure: false, nearby: [] });

// Same nearest hotspot and one part close to it = one visit; a long gap only gives the name.
const visit = (second, nearKm, other = 'Lake') => {
  const gs = group(make(at(2, '08:00', -34), at(2, '08:20', -34), at(2, second, -34.03)).records);
  assert.equal(gs.length, 2);
  return joinSame(gs, (x) => (x === gs[0] ? [{ name: 'Lake', km: 3.4 }] : [{ name: other, km: nearKm }]));
};
let v = visit('08:40', 0.7);
assert.deepEqual([v.length, v[0].joined, suggest(v[0], [], []).name, suggest(v[0], [], []).sure], [1, '08:40', 'Lake', false]);
v = visit('09:10', 0.7);
assert.deepEqual([v.length, v[0].hint, v[1].hint], [2, 'Lake', undefined]);
for (const w of [visit('08:40', 2), visit('08:40', 0.7, 'Dam'), visit('09:30', 0.7)]) assert.deepEqual([w.length, w[0].hint], [2, undefined]);

assert.throws(() => readBirdLasser('a,b\n1,2\n'), /Missing columns/);
assert.throws(() => readBirdLasser(''), /empty/);
assert.throws(() => readBirdLasser(toEbird(l, opts)), /already an eBird import file/);
assert.equal(make('A,2026/01/02,,-34,22,Seen,X,N').bad, 1);
console.log('All conversion checks passed');
