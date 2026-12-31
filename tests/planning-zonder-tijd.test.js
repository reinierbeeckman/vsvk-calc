'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
const laad = naam => vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/' + naam), 'utf8'), { window, document: {}, navigator: {}, console, Date, Math, JSON, Promise, setTimeout, clearTimeout });
laad('planbord-scherm.js');
const m = window.VsvkPlanbord.model;
const plain = value => JSON.parse(JSON.stringify(value));
const pad = n => String(n).padStart(2, '0');
const dag = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };

const klus = (id, d, van, tot, extra = {}) => ({ id, datum: d, startDatum: d, eindDatum: d, startTijd: van, eindTijd: tot, benodigdeMedewerkers: 1, behoeften: [{ aantal: 1, soort: 'mens' }],
  inzetten: [{ datum: d, medewerkerId: 'm1' }], materieelInzetten: [], ...extra });
const opdracht = (id, k) => ({ id, nummer: id, klant: 'Klant ' + id, klussen: [k] });
const botsing = (d, ...ks) => { m.data.klussen = m.maakKlussen(ks.map((k, i) => opdracht('w' + i, k))); const c = m.conflicten(d); return [c.mwC.size, c.matC.size]; };

test('zonder vaste tijd: geen tijdconflict, ook niet met een gewone klus', () => {
  const d = dag(3), a = klus('a', d, '07:00:00', '15:00:00'), b = klus('b', d, '08:00:00', '12:00:00');
  assert.deepEqual(botsing(d, a, b), [2, 0]);
  assert.deepEqual(botsing(d, a, { ...b, zonderTijd: true }), [0, 0]);
  assert.deepEqual(botsing(d, { ...a, zonderTijd: true }, { ...b, zonderTijd: true }), [0, 0]);
});

test('zonder vaste tijd: hetzelfde materieel botst alleen bij een andere medewerker', () => {
  const d = dag(3), mat = mw => ({ materieelInzetten: [{ datum: d, materieelId: 'x1', medewerkerId: mw }] });
  const a = klus('a', d, '07:00:00', '15:00:00', mat('m1'));
  assert.deepEqual(botsing(d, a, klus('b', d, '08:00:00', '10:00:00', { ...mat('m1'), zonderTijd: true })), [0, 0]);
  assert.deepEqual(botsing(d, a, klus('b', d, '08:00:00', '10:00:00', { ...mat('m2'), zonderTijd: true })), [0, 2]);
});

test('zonder vaste tijd: de hele dag te wijzigen, daarna voorbij', () => {
  const status = n => m.klusStatus(m.maakKlussen([opdracht('w', klus('a', dag(n), '00:00:00', '00:15:00', { zonderTijd: true }))])[0]);
  assert.equal(status(0), 'gepland');
  assert.equal(status(-1), 'voorbij');
});

const voorraad = extra => ({ id: 'w1', nummer: 'WO-1', korteWerkomschrijving: 'Maaien', werkvoorraad: true, geschatteUren: 1.5, startDatum: dag(-9), eindDatum: dag(-9), weekendOverslaan: true,
  behoeften: [{ aantal: 1, rol: 'Machinist', skill: null, soort: 'mens' }], materieel: [{ aantal: 1, rol: 'Voertuig', materieelId: 'x1', soort: 'materieel' }], klussen: [], ...extra });

test('voorraad op een medewerker: op de dag, zonder vaste tijd, medewerker en stuk staan er meteen op', () => {
  const o = voorraad(), d = dag(2);
  assert.equal(m.voorraadOpDag(o, d, 9, 'm1'), '');
  const [k] = plain(o.klussen);
  assert.equal(k.zonderTijd, true);
  assert.deepEqual([k.startTijd, k.eindTijd, o.startDatum, o.eindDatum, o.werkvoorraad], ['09:00:00', '10:30:00', d, d, false]);
  assert.deepEqual([k.inzetten[0].medewerkerId, k.materieelInzetten[0].medewerkerId], ['m1', 'm1']);
  assert.deepEqual(k.behoeften.map(n => n.soort), ['mens', 'materieel']);
  assert.ok(m.voorraadOpDag(o, d, 9, 'm1'), 'al ingepland');
});

test('voorraad: gewerkte dagen blijven, nog geplande dagen van eerder niet; laat op de dag past binnen de dag', () => {
  const oud = klus('oud', dag(-3), '07:00:00', '15:00:00'), later = klus('later', dag(1), '07:00:00', '15:00:00');
  const o = voorraad({ geschatteUren: null, klussen: [oud, later] });
  assert.equal(m.voorraadOpDag(o, dag(0), 23.5, null), '');
  assert.deepEqual(plain(o.klussen).map(k => k.id || 'nieuw'), ['oud', 'nieuw']);
  assert.deepEqual([o.startDatum, o.eindDatum, o.klussen[1].startTijd, o.klussen[1].eindTijd], [dag(-3), dag(0), '22:00:00', '23:59:00']);
  assert.deepEqual(plain(o.vrijeDagen), [dag(-2), dag(-1)]);
  assert.deepEqual(plain(o.klussen[1].inzetten), []);
});
