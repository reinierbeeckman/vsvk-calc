'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const lees = naam => fs.readFileSync(path.join(__dirname, '../apps', naam), 'utf8');
const window = {};
vm.runInNewContext(lees('planning/bevindingen-scherm.js'), { window, document: {}, console, setTimeout, clearTimeout, setInterval, clearInterval });
const m = window.VsvkBevindingen.model;
const b = (nummer, extra) => ({ id: 'id' + nummer, nummer, titel: 'Titel ' + nummer, omschrijving: '', scherm: 'Planbord', melder: 'Anna', status: 'nieuw', vanMij: false, reacties: 0, vestigingId: 'v1', vestiging: 'Noord', ...extra });
const lijst = [b(3, { vanMij: true, status: 'vraag' }), b(2, { vanMij: true, status: 'testen', scherm: 'Team' }), b(1), b(4, { status: 'vraag', melder: 'Bram' })];
const keuze = extra => ({ q: '', status: '', mijn: false, ...extra });
const nummers = k => Array.from(m.filter(lijst, keuze(k)), x => x.nummer);

test('bevindingen filteren op tekst, status en alleen van mij', () => {
  assert.deepEqual(nummers({}), [3, 2, 1, 4]);
  assert.deepEqual(nummers({ q: ' b-001 ' }), [1]);
  assert.deepEqual(nummers({ q: 'bram' }), [4]);
  assert.deepEqual(nummers({ status: 'vraag', mijn: true }), [3]);
});

test('menuteller: voor iedereen het aantal dat klaarstaat om te testen, ook van anderen', () => {
  const bevindingen = [...lijst, b(5, { status: 'testen', melder: 'Bram' }), b(6, { status: 'afgerond' })];
  for (const rol of [{ magStatus: true, developer: true }, { magStatus: true, developer: false }, { magStatus: false }])
    assert.deepEqual({ ...m.teller({ ...rol, bevindingen }) }, { n: 2, tekst: '2 bevindingen staan klaar om te testen' });
  assert.equal(m.teller({ bevindingen: [b(1)] }).n, 0);
  assert.equal(m.teller(null).n, 0);
});

test('tekst van gebruikers wordt nooit als html getoond; vestiging alleen bij meer dan één', () => {
  m.zet({ magStatus: false, bevindingen: [b(1, { titel: '<img src=x onerror=alert(1)>' })] });
  assert.doesNotMatch(m.rijenHTML(), /<img/); assert.doesNotMatch(m.rijenHTML(), /Noord/);
  m.zet({ magStatus: true, bevindingen: [b(1), b(2, { vestigingId: 'v2', vestiging: 'Zuid' })] });
  assert.match(m.rijenHTML(), /Noord/);
});

test('nieuwe bevinding krijgt het scherm waar je vandaan komt', () => {
  assert.equal(m.leeg('Werkbonnen').scherm, 'Werkbonnen');
  assert.equal(m.leeg('Bevindingen').scherm, '');
});

test('schermkeuze toont alle schermen, ook als er al een scherm is ingevuld, en accepteert eigen tekst', () => {
  for (const waarde of ['', 'Planbord', 'Rollen']) {
    const html = m.schermHTML(waarde);
    for (const s of m.SCHERMEN) assert.ok(html.includes(`data-kwaarde="${s}"`), s);
  }
  assert.doesNotMatch(m.schermHTML('"><img src=x>'), /<img/);
  assert.equal(m.schermVan(' planbord '), 'Planbord');
  assert.equal(m.schermVan(' Rollen & rechten '), 'Rollen & rechten');
  assert.equal(m.schermVan('  '), '');
});

test('gesloten bevindingen vallen buiten Alle open', () => {
  const alle = [b(1), b(2, { status: 'afgerond' }), b(3, { status: 'afgewezen' }), b(4, { status: 'testen' })];
  assert.deepEqual(Array.from(m.filter(alle, keuze({ status: 'open' })), x => x.nummer), [1, 4]);
  assert.deepEqual(Array.from(m.filter(alle, keuze({ status: 'afgerond' })), x => x.nummer), [2]);
});

test('de melder kan na het testen sluiten, terugzetten en heropenen; een ander niet', () => {
  const naar = (status, vanMij, mag) => Array.from(m.acties(b(1, { status, vanMij }), mag), a => a[0]);
  assert.deepEqual(naar('testen', true, false), ['behandeling', 'afgerond']);
  assert.deepEqual(naar('nieuw', true, false), ['afgerond']);
  assert.deepEqual(naar('afgerond', true, false), ['behandeling']);
  assert.deepEqual(naar('afgewezen', true, false), []);
  assert.deepEqual(naar('testen', false, false), []);
  assert.deepEqual(naar('afgewezen', false, true), ['behandeling']);
});

test('Bevindingen is een eigen menuoptie met scherm, script en stijl', () => {
  const html = lees('planning/index.html');
  for (const deel of ['data-section="Bevindingen"', 'id="bevindingen-scherm"', '/planning/bevindingen-scherm.js', '/planning/bevindingen-scherm.css']) assert.ok(html.includes(deel), deel);
});
