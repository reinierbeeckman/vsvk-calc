'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function laad() {
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/beheer-scherm.js'), 'utf8'),
    { window, document: { getElementById: () => null }, console, Date, Math, JSON, Promise, setTimeout, clearTimeout, Set, Object });
  return window.VsvkBeheer;
}
const matrix = {
  version: 4,
  rollen: [{ id: 'beheerder', naam: 'Beheerder', vast: true, standaard: true }, { id: 'planner', naam: 'Planner', vast: false, standaard: true },
    { id: 'bonnen', naam: 'Bonnen maker', vast: false, standaard: true }, { id: 'r_uitvoerder', naam: 'Uitvoerder', vast: false, standaard: false }],
  rechten: {
    beheerder: {}, planner: { 'ov.taken': 'bewerk', 'wb.maak': 'bewerk', 'wb.binnen': 'geen' }, bonnen: {},
    r_uitvoerder: { 'wb.maak': 'bekijk', 'wb.binnen': 'bekijk', 'wb.inkoop': 'bekijk', 'wb.verkoop': 'bekijk', 'wb.proforma': 'bekijk', 'wb.selfbill': 'bekijk' }
  }
};

test('rollen & rechten toont de matrix uit het ontwerp met de Keycloak-naam per rol', () => {
  const B = laad();
  B.model.mij = { rollen: ['Beheerder'], beheerder: true, rechten: {} };
  B.model.st.rechten = matrix;
  const html = B.model.rollenHTML();
  assert.match(html, /<table class="rtab">/);
  assert.match(html, /<th>Beheerder<small>altijd alles<\/small><small class="num" title="Naam van de rol in Keycloak">beheerder<\/small><\/th>/);
  assert.match(html, /title="Naam van de rol in Keycloak">bonnen maker<\/small>/);
  assert.match(html, /data-act="rolweg" data-id="r_uitvoerder"/);
  assert.doesNotMatch(html, /data-act="rolweg" data-id="planner"/);
  assert.match(html, /<select class="rsel r-bewerk" data-recht="planner\|ov\.taken"/);
  assert.match(html, /<select class="rsel rgrp r-mix" data-rechtgroep="planner\|werkbonnen"[^>]*><option value="" selected>Gemengd<\/option>/);
  assert.match(html, /<select class="rsel rgrp r-bekijk" data-rechtgroep="r_uitvoerder\|werkbonnen"/);
  assert.match(html, /Lijsten › Rollen & rechten/);
  assert.match(html, /bepaalt <b>Keycloak<\/b>/);
  assert.equal((html.match(/<tr class="rhoofd">/g) || []).length, 7);
});

test('rollen & rechten is alleen voor de beheerder', () => {
  const B = laad();
  B.model.mij = { rollen: ['Planner'], beheerder: false, rechten: { 'l.instellingen': 'bewerk' } };
  B.model.st.rechten = matrix;
  assert.match(B.model.rollenHTML(), /Alleen de beheerder beheert rollen en rechten/);
});

const inst = {
  reisHeenMin: 30, reisTerugMin: 45, opslagInhuur: 20, opslagInkoop: 0, vroegKorting: 2, vroegDagen: 5, loonOpslag: 40,
  tarievenOpBon: true, contactOpBon: false, version: 7, vaardigheden: ['BHV', 'VCA'], vestigingen: ['VSVK Utrecht BV'],
  toeslagen: [{ id: 'nacht', naam: 'Avond en nacht (18:00–06:00)', verkoop: 25, zzp: 15 }]
};

test('instellingen tonen de secties uit het ontwerp met de opgeslagen waarden', () => {
  const B = laad();
  B.model.mij = { rollen: ['Bedrijfsleider'], beheerder: false, rechten: { 'l.instellingen': 'bewerk' } };
  B.model.st.inst = inst;
  const html = B.model.instellingenHTML();
  for (const kop of ['Vestigingen', 'Vaardigheden in de skillmatrix', 'Reistijd', 'Toeslagen', 'Facturatie', 'Werkbon']) assert.match(html, new RegExp('<h3[^>]*>' + kop));
  assert.match(html, /<textarea id="set_skills" rows="7">BHV\nVCA<\/textarea>/);
  assert.match(html, /<textarea id="set_vest" rows="3" readonly>VSVK Utrecht BV<\/textarea>/);
  assert.match(html, /data-setmin="reisTerugMin" min="0" max="600" step="5" value="45">/);
  assert.match(html, /data-toesl="0\|verkoop" value="25"/);
  assert.match(html, /aria-checked="true" data-set="tarievenOpBon"/);
  assert.doesNotMatch(html, /robalk/);
  assert.doesNotMatch(html, /Testdatum|Voorbeeldgegevens/);
});

test('instellingen met alleen Bekijken staan op slot', () => {
  const B = laad();
  B.model.mij = { rollen: ['Hoofdadministratie'], beheerder: false, rechten: { 'l.instellingen': 'bekijk' } };
  B.model.st.inst = inst;
  const html = B.model.instellingenHTML();
  assert.match(html, /<div class="robalk">👁 <b>Alleen bekijken<\/b>/);
  assert.match(html, /data-setpct="opslagInhuur"[^>]*disabled>/);
  assert.match(html, /data-act="skillsave" disabled>/);
});

test('huisstijl volgt het ontwerp', () => {
  const html = laad().model.huisstijlHTML();
  for (const kop of ['Merkkleuren', 'Statuskleuren', 'Letters', 'Stijlelementen', 'Regels voor uitbreidingen']) assert.ok(html.includes('<h4>' + kop + '</h4>'), kop);
  assert.match(html, /<code>--vsvk-oranje<\/code>/);
  assert.equal((html.match(/<li>/g) || []).length, 7);
});
