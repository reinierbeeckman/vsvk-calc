const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/materieel-tarieven.js'), 'utf8'), { window, document: {}, console });
const t = window.VsvkMaterieelTarieven;
const plain = value => JSON.parse(JSON.stringify(value));

const afspraken = [
  { id: 'a', omschrijving: 'Bakwagen', eenheid: 'uur', prijs: 20.95, gekoppeld: true, standaard: true },
  { id: 'b', omschrijving: 'Bakwagen', eenheid: 'kilometer', prijs: 0.43, gekoppeld: true, standaard: false },
  { id: 'c', omschrijving: 'Bakwagen incl. Strippenlegger', eenheid: 'uur', prijs: 34.25, gekoppeld: false, standaard: false }
];

test('tariefafspraken: begintoestand volgt de API', () => {
  const staat = t.beginStaat(afspraken);
  assert.deepEqual(plain(t.keuzes(staat)), [{ tariefId: 'a', standaard: true }, { tariefId: 'b', standaard: false }]);
  assert.equal(t.gewijzigd(staat, afspraken), false);
});

test('tariefafspraken: standaard kiezen koppelt ook, er is hoogstens één standaard', () => {
  const staat = t.beginStaat(afspraken);
  t.zetStandaard(staat, 'c');
  assert.deepEqual(plain(t.keuzes(staat)), [{ tariefId: 'a', standaard: false }, { tariefId: 'b', standaard: false }, { tariefId: 'c', standaard: true }]);
  assert.equal(t.gewijzigd(staat, afspraken), true);
});

test('tariefafspraken: ontkoppelen van de standaard haalt de standaard weg', () => {
  const staat = t.beginStaat(afspraken);
  t.zetGekoppeld(staat, 'a', false);
  assert.deepEqual(plain(t.keuzes(staat)), [{ tariefId: 'b', standaard: false }]);
  t.zetGekoppeld(staat, 'c', true);
  assert.deepEqual(plain(t.keuzes(staat)), [{ tariefId: 'b', standaard: false }, { tariefId: 'c', standaard: false }]);
});

test('tariefafspraken: na een conflict blijven de eigen keuzes staan op de nieuwste lijst', () => {
  const staat = t.beginStaat(afspraken);
  t.zetStandaard(staat, 'b');
  const nieuw = [...afspraken.map(a => ({ ...a })), { id: 'd', omschrijving: 'Nieuw', eenheid: 'dag', prijs: 100, gekoppeld: true, standaard: false }];
  const opnieuw = t.herstelKeuzes(staat, nieuw);
  assert.deepEqual(plain(t.keuzes(opnieuw)), [{ tariefId: 'a', standaard: false }, { tariefId: 'b', standaard: true }, { tariefId: 'd', standaard: false }]);
});

test('tariefafspraak: invoer controleren en bedrag lezen met komma', () => {
  assert.equal(t.controleer({ omschrijving: '', eenheid: 'uur', prijs: '1' }), 'Vul een omschrijving in.');
  assert.equal(t.controleer({ omschrijving: 'X', eenheid: 'maand', prijs: '1' }), 'Kies een eenheid.');
  assert.equal(t.controleer({ omschrijving: 'X', eenheid: 'uur', prijs: '-1' }), 'Vul een prijs tussen 0 en 100.000 in.');
  assert.equal(t.controleer({ omschrijving: 'X', eenheid: 'uur', prijs: '20,95' }), '');
  assert.equal(t.bedrag('20,95'), 20.95);
  assert.equal(t.bedrag(''), null);
  assert.equal(t.euro(20.95), '€ 20,95');
});
