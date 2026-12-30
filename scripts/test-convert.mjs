// node scripts/test-convert.mjs : checks the conversion rules with made-up records.
import assert from 'node:assert/strict';
import '../js/convert.js';
const { readBirdLasser, checklist, toEbird } = globalThis.Convert;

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

assert.throws(() => readBirdLasser('a,b\n1,2\n'), /Missing columns/);
assert.throws(() => readBirdLasser(''), /empty/);
assert.throws(() => readBirdLasser(toEbird(l, opts)), /already an eBird import file/);
assert.equal(make('A,2026/01/02,,-34,22,Seen,X,N').bad, 1);
console.log('All conversion checks passed');
