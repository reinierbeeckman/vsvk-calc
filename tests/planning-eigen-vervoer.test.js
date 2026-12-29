'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const bron = naam => fs.readFileSync(path.join(__dirname, '../apps/planning/' + naam), 'utf8');
const omgeving = window => ({ window, document: { querySelector: () => null }, navigator: {}, console, Date, Math, JSON, Promise, setTimeout, clearTimeout, encodeURIComponent });
const wbWindow = {}, wbOmgeving = vm.createContext(omgeving(wbWindow));
vm.runInContext(bron('bediener.js'), wbOmgeving); vm.runInContext(bron('werkbonnen-scherm.js'), wbOmgeving);
const wb = wbWindow.VsvkWerkbonnen.model;
const pbWindow = {}; vm.runInNewContext(bron('planbord-scherm.js'), omgeving(pbWindow));
const pb = pbWindow.VsvkPlanbord.model;
const plain = x => JSON.parse(JSON.stringify(x));

const datum = '2026-12-01';
const klus = {
  id: 'k1', datum, startDatum: datum, eindDatum: datum, startTijd: '07:00:00', eindTijd: '15:30:00', materieelInzetten: [], behoeften: [],
  inzetten: [
    { id: 'i1', datum, medewerkerId: 'm1', medewerker: 'Jan de Vries', behoefte: 'mens|Grondwerker', eigenVervoer: false, eigenVervoerKm: null, werkbon: { nummer: 'WB-0001-01' } },
    { id: 'i2', datum, inhuurmedewerkerId: 'z1', inhuurmedewerker: 'Kees Bos', behoefte: 'mens|Grondwerker', eigenVervoer: true, eigenVervoerKm: 84, werkbon: { nummer: 'WB-0001-02' } }]
};
const order = { id: 'w1', nummer: 'WO-26-0001', klantId: 1, klant: 'Gemeente', soort: 'regie', korteWerkomschrijving: 'Riolering', kleur: '#2f6fb5', klussen: [klus] };
const slip = (id, nummer, mw) => wb.normSlip({ id, nummer, status: 'retour', datum, startTijd: '07:00:00', eindTijd: '15:30:00', medewerker: mw, werkopdrachtId: 'w1', werkopdrachtNummer: 'WO-26-0001', klant: 'Gemeente' });
const reg = (geredenKm, extra = {}) => wb.normReg({ version: 1, start: '07:00:00', eind: '15:30:00', pauzeMin: 30, reistijdMin: 0, geredenKm,
  uren: { vertrek: '07:00:00', aankomst: '07:00:00', vertrekWerk: '15:30:00', terug: '15:30:00', ...extra } });
function dag(km, kmTarief = 0.35, soort = 'regie') {
  wb.data.slips = [slip('b1', 'WB-0001-01', 'Jan de Vries'), slip('b2', 'WB-0001-02', 'Kees Bos')];
  wb.data.dig = new Map([['b1', { reg: reg(null) }], ['b2', { reg: reg(km) }]]);
  wb.data.vkRefs = { loonOpslag: 40, kmVerkoop: 0.43, functies: [{ id: 2, naam: 'Grondwerker', prijs: 50, eenheid: 'uur' }], klantTarieven: [], toeslagen: [], materieel: [],
    medewerkers: [{ id: 'm1', contract: 'loondienst', uurloon: 20, functieId: 2 }], inhuur: [{ id: 'z1', naam: 'Kees Bos', zzp: true, kmTarief, tarieven: [{ functieId: 2, prijs: 40 }] }] };
  const wo = { ...order, soort };
  wb.data.vk = { key: '', orders: [wo], staten: new Map() };
  return { key: 'w1|' + datum, wo, datum, ks: [klus] };
}

test('planbord: standaard met VSVK, eigen vervoer per persoon met kilometers', () => {
  const [k] = pb.maakKlussen([order]);
  assert.deepEqual(plain(k.ev), { 'ext:z1': 84 });
});

test('klusvenster: eigen vervoer gaat heen en weer mee bij opslaan', () => {
  const venster = { klusId: 'k1', werkopdracht: { klantId: 1 }, klus, datumOpLocatie: datum };
  const draft = pb.vensterConcept(venster);
  assert.deepEqual(plain(draft.people.map(p => [p.eigenVervoer, p.eigenVervoerKm])), [[false, null], [true, 84]]);
  assert.deepEqual(plain(pb.windowWrite({ draft, data: venster }).medewerkers.map(p => [p.eigenVervoer, p.eigenVervoerKm])), [[false, null], [true, 84]]);
});

test('kilometers: heel getal van 0 tot en met 2000, leeg mag', () => {
  assert.equal(wb.kmGetal(''), null); assert.equal(wb.kmGetal('92 km'), 92); assert.equal(wb.kmGetal('91,6'), 92); assert.equal(wb.kmGetal('0'), 0);
  assert.equal(wb.kmGetal('veel'), undefined); assert.equal(wb.kmGetal('2001'), undefined); assert.equal(wb.kmGetal('-3'), undefined);
});

test('werkbon: blok Eigen vervoer alleen bij wie zelf rijdt', () => {
  wb.data.dig = new Map(); wb.data.tel = new Map();
  const kees = wb.paperHTML(slip('b2', 'WB-0001-02', 'Kees Bos'), order), jan = wb.paperHTML(slip('b1', 'WB-0001-01', 'Jan de Vries'), order);
  assert.match(kees, /<h4>Eigen vervoer<\/h4>[\s\S]*<td>84 km<\/td>/); assert.match(kees, /Vertrek \(eigen vervoer\)/);
  assert.ok(!jan.includes('<h4>Eigen vervoer</h4>')); assert.match(jan, /Vertrek VSVK/);
  assert.match(jan, /Kees Bos[\s\S]*<small class="evbon">Eigen vervoer<\/small>/, 'de ploeg ziet wie er zelf rijdt');
  assert.match(wb.waTekst(slip('b2', 'WB-0001-02', 'Kees Bos'), order), /eigen vervoer[\s\S]*gepland 84 km/);
});

test('verwerken: alle gereden kilometers x € 0,43 naar de klant, eigen tarief naar de zzp\'er', () => {
  const zonder = wb.ukDag(dag(0)), u = wb.ukDag(dag(92));
  assert.deepEqual(plain(u.blok), []);
  assert.deepEqual(plain(u.km.map(x => [x.naam, x.km, x.prijs, x.bedrag, x.iBedrag])), [['Kees Bos', 92, 0.43, 39.56, 32.2]]);
  assert.equal(Math.round((u.totV - zonder.totV) * 100), 3956); assert.equal(Math.round((u.totI - zonder.totI) * 100), 3220);
  assert.equal(zonder.km.length, 0, '0 km geeft geen regel');
});

test('verwerken: ontbrekende kilometers of km-vergoeding houden goedkeuren tegen', () => {
  assert.match(wb.ukDag(dag(null)).blok.join(), /WB-0001-02 \(Kees Bos\): vul de gereden kilometers in/);
  assert.match(wb.ukDag(dag(92, null)).blok.join(), /Geen vergoeding per kilometer voor ZZP'er Kees Bos/);
  assert.equal(wb.ukDag(dag(92, 0)).blok.length, 0, 'een vergoeding van 0 is een geldige afspraak');
});

test('verwerken: aangenomen werk rekent geen kilometers door aan de klant, de zzp\'er krijgt ze wel', () => {
  const u = wb.ukDag(dag(92, 0.35, 'aangenomen'));
  assert.equal(u.km[0].bedrag, 0); assert.equal(u.km[0].iBedrag, 32.2);
});

test('inkoop: ook een zzp\'er met werkbon staat in de lijst om vast te stellen', () => {
  dag(null); wb.ui.wk = { ik: '2026-11-30' }; wb.data.ik = { orders: [order] };
  assert.deepEqual(plain(wb.ikLijst()[0].bon.map(o => o.w.mw)).sort(), ['Jan de Vries', 'Kees Bos']);
});

test('proforma en self-bill tonen kilometers als eigen regel', () => {
  const p = { btwVerlegd: true, dagen: [{ datum, regels: [{ id: 'r1', soort: 'km', naam: 'Kees Bos', aantal: 92, eenheid: 'km', prijs: .43, bedrag: 39.56 }] }] };
  assert.equal(wb.pfLijnen(p)[0].oms, 'Gereden kilometers · Kees Bos');
  const html = wb.sbRegelsHTML([{ datum, km: 92, minuten: 0, betaalMin: 0, prijs: .35, bedrag: 32.2, klant: 'Gemeente' }]);
  assert.match(html, /Kilometervergoeding/); assert.match(html, /92 km/);
});
