'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/bediener.js'), 'utf8'), { window, Date, Math });
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/werkbonnen-scherm.js'), 'utf8'),
  { window, document: { querySelector: () => null, getElementById: () => ({}) }, console, Date, Math, JSON, Promise, setTimeout, clearTimeout, encodeURIComponent });
const m = window.VsvkWerkbonnen.model;
const plain = value => JSON.parse(JSON.stringify(value)); // waarden uit de vm hebben een ander realm

const lijstItem = {
  id: 'b1', nummer: 'WB-0001-01', status: 'niet_geprint', gewijzigdNaUitgifte: false, datum: '2026-11-27',
  startTijd: '07:00:00', eindTijd: '15:30:00', medewerker: 'Jan de Vries', functie: 'Machinist',
  werkopdrachtId: 'w1', werkopdrachtNummer: 'WO-26-0001', klant: 'Gemeente', omschrijving: 'Herinrichting', uitgereiktOp: null, binnenOp: null
};

test('uur leest tijden en TimeSpans uit de API', () => {
  assert.equal(m.uur('07:30:00'), 7.5);
  assert.equal(m.uur('00:45:00'), 0.75);
  assert.equal(m.uur('1.02:00:00'), 26);
  assert.equal(m.uur(null), null);
});

test('API-statussen worden de statussen van het ontwerp', () => {
  assert.equal(m.normSlip(lijstItem).status, 'Aangemaakt');
  assert.equal(m.normSlip({ ...lijstItem, status: 'binnen' }).status, 'Retour');
  assert.equal(m.normSlip({ ...lijstItem, status: 'retour' }).status, 'Retour');
  assert.equal(m.normSlip({ ...lijstItem, status: 'vervallen' }).status, 'Vervallen');
  const s = plain(m.normSlip(lijstItem));
  assert.equal(s.start, 7); assert.equal(s.eind, 15.5); assert.equal(s.mw, 'Jan de Vries'); assert.equal(s.wo, 'WO-26-0001');
});

test('een bon hoort bij de ronde: vertrek van gisteren 18:00 t/m vandaag 18:00', () => {
  assert.equal(m.ronde({ datum: '2026-11-27', start: 7 }), '2026-11-27');
  assert.equal(m.ronde({ datum: '2026-11-27', start: 18 }), '2026-11-28');
  assert.equal(m.ronde({ datum: '2026-11-27', start: 20.5 }), '2026-11-28');
  assert.equal(m.ronde({ datum: '2026-11-27', start: 2 }), '2026-11-27');
  assert.equal(m.ronde({ datum: '2026-11-27', start: null }), '2026-11-27');
});

test('inzetten zonder werkbon zijn "nog te maken", met werkbon niet', () => {
  const orders = [{
    id: 'w1', nummer: 'WO-26-0001', klant: 'Gemeente', korteWerkomschrijving: 'Herinrichting', isOptie: false, status: 'OPEN 1',
    klussen: [{ id: 'k1', startTijd: '07:00:00', eindTijd: '15:00:00', inzetten: [
      { id: 'i1', datum: '2026-11-27', medewerker: 'Jan', startTijd: '07:00:00', eindTijd: '15:00:00', werkbon: null },
      { id: 'i2', datum: '2026-11-27', medewerker: 'Piet', startTijd: null, eindTijd: null, werkbon: { id: 'b', nummer: 'WB-0001-01', status: 'aangemaakt' } }] }]
  }, { id: 'w2', nummer: 'WO-26-0002', klant: 'X', isOptie: true, status: 'OPTIE', klussen: [{ id: 'k2', inzetten: [{ id: 'i3', datum: '2026-11-27', medewerker: 'Kees', werkbon: null }] }] },
  { id: 'w3', nummer: 'WO-26-0003', klant: 'Y', status: 'Geannuleerd', klussen: [{ id: 'k3', inzetten: [{ id: 'i4', datum: '2026-11-27', werkbon: null }] }] }];
  const r = plain(m.maakNieuw(orders));
  assert.deepEqual(r.map(x => [x.mw, x.optie, x.wo]), [['Jan', false, 'WO-26-0001'], ['Kees', true, 'WO-26-0002']]);
  assert.equal(r[0].start, 7); assert.equal(r[0].eind, 15); assert.equal(r[0].orderId, 'w1'); assert.equal(r[0].inzetId, 'i1');
});

test('volgend bonnummer telt door binnen de werkopdracht', () => {
  m.data.slips = [{ nummer: 'WB-0001-01' }, { nummer: 'WB-0001-04' }, { nummer: 'WB-0002-09' }];
  const order = { nummer: 'WO-26-0001', klussen: [{ inzetten: [{ werkbon: { nummer: 'WB-0001-06' } }, { werkbon: null }] }] };
  const gebruikt = [];
  assert.equal(m.volgendNummer(order, gebruikt), 'WB-0001-07');
  assert.equal(m.volgendNummer(order, gebruikt), 'WB-0001-08');
  assert.equal(m.volgendNummer({ nummer: 'WO-26-0007', klussen: [] }, []), 'WB-0007-01');
});

test('werkbon-voorbeeld bevat barcode, medewerker, klant, planning en uren', () => {
  const order = {
    nummer: 'WO-26-0001', korteWerkomschrijving: 'Herinrichting parkeerplaats', werkInhoud: 'Bestrating opbreken', werkadres: 'Oostpolder', werkPlaats: 'Berkel',
    ordernummers: ['PO-1'], bestellerNaam: 'R. de Groot', instructies: 'Afzetten met hekken',
    klussen: [{ id: 'k1', reisHeen: '00:30:00', reisTerug: '00:30:00', inzetten: [
      { id: 'i1', medewerkerId: 'm1', medewerker: 'Jan de Vries', werkbon: { nummer: 'WB-0001-01' } }, { id: 'i2', medewerker: 'Piet Bakker', werkbon: null }],
      materieelInzetten: [{ materieel: 'Minigraver 3t', medewerkerId: 'm1' }] }]
  };
  const html = m.paperHTML(m.normSlip(lijstItem), order);
  for (const tekst of ['WERKBON', 'WB-0001-01', 'Jan de Vries', 'Gemeente', 'Herinrichting parkeerplaats', 'Oostpolder', 'Berkel', 'PO-1', 'wbkop', 'Ploeg op deze klus', 'Instructies voor de ploeg', 'Afzetten met hekken', 'Piet Bakker', 'Minigraver 3t', '(jij)', '<span>Vertrek VSVK</span><b><span class="wbptijd">06:30</span>', 'class="bc"'])
    assert.ok(html.includes(tekst), tekst);
  assert.ok(m.paperHTML(m.normSlip(lijstItem), null).includes('WB-0001-01'), 'ook zonder werkopdracht-details');
});

test('digitaliseren: extra buiten de planning apart van de vrije regels, heen en terug naar de API', () => {
  const r = plain(m.normReg({ werkbonId: 'b1', start: '07:30:00', eind: '16:00:00', version: 1, extra: [
    { omschrijving: 'Zand', aantal: '2', eenheid: 'm3', soort: 'vrij' },
    { omschrijving: 'Piet', aantal: '4,5', eenheid: 'uur', soort: 'mens', inhuurmedewerkerId: 'ih1', functieId: 3 },
    { omschrijving: 'Kraan', aantal: '1', eenheid: 'dag', soort: 'materieel', materieelId: 'mt1' }] }));
  assert.deepEqual(r.extra.map(x => x.omschr), ['Zand'], 'vrije regels blijven op de bon');
  assert.deepEqual(r.extraT.map(x => [x.soort, x.wie || x.materieelId, x.aantal]), [['mens', 'ext:ih1', '4,5'], ['materieel', 'mt1', '1']]);
  const api = plain(r.extraT.map(m.extraNaarApi));
  assert.deepEqual([api[0].medewerkerId, api[0].inhuurmedewerkerId, api[0].functieId, api[0].materieelId], [null, 'ih1', 3, null]);
  assert.deepEqual([api[1].soort, api[1].materieelId, api[1].artikelId, api[1].functieId], ['materieel', 'mt1', null, null]);
  assert.equal(m.aantalGetal('4:30', true), 4.5);
  assert.equal(m.aantalGetal('2,5', false), 2.5);
  assert.equal(m.aantalGetal('', true), 0);
});

test('digitaliseren: reistijd heen en terug, ordernummer invulbaar, geen blok extra meegenomen materialen', () => {
  const order = { ordernummers: ['PO-1'], klussen: [] };
  const html = m.paperHTML(m.normSlip(lijstItem), order, true);
  assert.ok(html.includes('<th>Reistijd heen</th>') && html.includes('<th>Reistijd terug</th>'));
  assert.ok(html.includes('id="t_reist"'));
  assert.match(html, /id="t_ordernr" value="PO-1"/);
  assert.ok(!html.includes('Extra meegenomen materialen') && !html.includes('data-act="explus"'), 'extra gaat via Extra buiten de planning');
  assert.ok(!m.paperHTML(m.normSlip(lijstItem), order).includes('t_ordernr'), 'op de geprinte bon geen invulveld');
  assert.ok(m.paperHTML(m.normSlip(lijstItem), order).includes('<th>Reistijd terug</th>'), 'kolom ook op de geprinte bon');
});

test('digitaliseren: werkelijk en verkoop volgens de spelregels', () => {
  const slip = { ...m.normSlip(lijstItem), id: 'zzz', mw: 'Uniek Persoon' };
  const basis = { slip, order: null, reg: { start: '06:30', eind: '16:00', reis: '0:30', reisTerug: '0:45', pauze: '30' } };
  const o = m.urenOverzicht(basis);
  assert.equal(o.bruto, 570); assert.equal(o.reis, 75); assert.equal(o.tot, 540);
  assert.equal(o.voorstel, 540, 'per kwartier naar boven');
  assert.equal(m.urenOverzicht({ ...basis, reg: { ...basis.reg, start: '07:00', eind: '09:10' } }).voorstel, 240, 'minimaal 4 uur');
  assert.equal(m.urenOverzicht({ ...basis, reg: { ...basis.reg, start: '07:00', eind: '15:10', pauze: '0' } }).voorstel, 495, '8:10 wordt 8:15');
  assert.equal(m.urenOverzicht({ ...basis, reg: { start: '', eind: '' } }), null);
});

test('werkbon: de functiecode staat niet achter de naam bovenaan, wel bij de ploeg op de klus; nooit de functienaam', () => {
  const html = m.paperHTML(m.normSlip({ ...lijstItem, functieId: 7, functieCode: 'VKM2' }), null);
  assert.ok(!html.includes('class="wbcode"'), 'geen code achter de naam bovenaan de bon');
  assert.ok(!html.includes('wbcode'), 'kop zonder codevakje');
  assert.ok(!html.includes('Machinist'), 'functienaam niet op de bon');
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkbonnen-scherm.js'), 'utf8');
  assert.match(bron, /<b>\$\{esc\(p\.naam\)\}<\/b>\$\{p\.code \? ` <span class="plcode">\$\{esc\(p\.code\)\}<\/span>` : ''\}/, 'code blijft bij de naam in de ploeg');
});

test('tekst in de werkbon wordt geëscaped', () => {
  const html = m.paperHTML({ ...m.normSlip(lijstItem), mw: '<script>x</script>' }, null);
  assert.ok(!html.includes('<script>x'));
});

test('digitaliseren: registratie uit de API wordt de invoer van het ontwerp', () => {
  const r = plain(m.normReg({ werkbonId: 'b1', start: '07:30:00', eind: '16:15:00', reistijdMin: 45, pauzeMin: 30, opmerking: 'Regen',
    extra: [{ omschrijving: 'Zand', aantal: '2', eenheid: 'm3' }], overgenomenDoor: 'Kees', overgenomenOp: '2026-12-01T10:00:00Z',
    origineel: { start: '07:00:00', eind: '16:15:00', reistijdMin: 45, pauzeMin: 30 }, version: 3 }));
  assert.deepEqual([r.start, r.eind, r.reis, r.pauze, r.version], ['07:30', '16:15', '0:45', '30', 3]);
  assert.deepEqual(r.extra, [{ omschr: 'Zand', aantal: '2', eenheid: 'm3' }]);
  assert.equal(r.overgenomen.door, 'Kees');
  assert.equal(r.origineel.start, '07:00');
  assert.equal(m.regTotaal({ start: '07:30', eind: '16:15', pauze: '30' }), 8.25);
  assert.equal(m.regTotaal({ start: '22:00', eind: '06:00', pauze: '' }), 8);
  assert.equal(m.duurMin('0:45'), 45);
  assert.equal(m.duurMin('1,5'), 90);
  assert.equal(m.duurMin('50'), 50);
});

test('binnen & digitaliseren: Digitaliseren of de overgenomen tijden met ✎, net als het ontwerp', () => {
  m.data.dig = new Map([['b2', { tel: '06-12345678', reg: m.normReg({ werkbonId: 'b2', start: '07:00:00', eind: '15:30:00', pauzeMin: 30, extra: [], version: 1 }) }]]);
  const nog = { id: 'b1', nummer: 'WB-0001-01', status: 'Retour' }, klaar = { id: 'b2', nummer: 'WB-0001-02', status: 'Retour' };
  assert.equal(m.tijdenNog(nog), true);
  assert.equal(m.tijdenNog(klaar), false);
  assert.match(m.digitaalActie(nog, true), /data-wbtijd="b1"[^>]*>Digitaliseren</);
  // zonder Bewerken op stap 2 (hier: scherm niet geopend) alleen de tijden, geen knoppen om te wijzigen
  assert.equal(m.digitaalActie(klaar, true), '<span class="overgen">07:00–15:30 · p30</span>');
  assert.match(m.digitaalActie(nog, true), /disabled>Digitaliseren</);
  assert.equal(m.digitaalActie({ ...nog, status: 'Uitgereikt' }, false), '');
});

test('WhatsApp: Nederlands nummer en bericht voor de medewerker', () => {
  assert.equal(m.waNummer('06-12345678'), '31612345678');
  assert.equal(m.waNummer('+31 6 1234 5678'), '31612345678');
  assert.equal(m.waNummer('123'), '');
  const tekst = m.waTekst({ nummer: 'WB-0001-01', datum: '2026-12-02', start: 7, wo: 'WO-26-0001', klant: 'Gemeente', oms: 'Riolering', mw: 'Jan' }, null);
  assert.match(tekst, /^\*Werkbon WB-0001-01\*/);
  assert.match(tekst, /Aankomst locatie: \*07:00\*/);
  assert.match(tekst, /Klant: Gemeente · WO-26-0001/);
  assert.match(tekst, /Vul na afloop je uren in/);
});

test('bekijk-popup heeft Status, WhatsApp, Uren invullen en een PDF-keuzemenu (browser of Acrobat)', () => {
  const w = { id: 'b1', nummer: 'WB-0001-01', status: 'Retour', datum: '2026-12-02', start: 7, eind: 15.5, mw: 'Jan', functie: '', klant: 'Gemeente', wo: 'WO-26-0001', oms: '' };
  m.data.dig = new Map([['b1', { tel: null, reg: m.normReg({ werkbonId: 'b1', start: '07:00:00', eind: '15:30:00', extra: [], overgenomenDoor: 'Kees', overgenomenOp: '2026-12-02T16:00:00Z', origineel: { start: '06:30:00', eind: '15:30:00' }, version: 1 }) }]]);
  m.ui.view = 'inleveren'; m.ui.modal = { type: 'bekijk', slip: w, order: null, fout: '' };
  const html = m.modalHTML();
  assert.match(html, /<div class="mbox wide"/);
  assert.match(html, /Gedigitaliseerd door <b>Kees<\/b>/);
  assert.match(html, /op papier stond: 06:30–15:30/);
  assert.match(html, /<button class="btn wa" data-wbwa="b1" style="margin-right:auto"[^>]*>WhatsApp<\/button>/);
  assert.match(html, /<button class="btn" data-wbtijd="b1"[^>]*>Uren invullen<\/button>/);
  assert.match(html, /<button class="btn primary" data-wbpdf="b1" data-pdfwijze="browser"[^>]*>PDF<\/button>/);
  assert.match(html, /data-wbpdf="b1" data-pdfwijze="browser">Openen in browser/);
  assert.match(html, /data-wbpdf="b1" data-pdfwijze="acrobat">Openen in Acrobat/);
  assert.match(html, /<td>07:00<\/td><td><\/td><td><\/td><td><\/td><td>15:30<\/td><td>8,5 u<\/td>/);
  m.ui.view = 'alle';
  assert.doesNotMatch(m.modalHTML(), /Uren invullen/);
  m.ui.modal = null; m.data.dig = new Map();
});

test('bediener: een klus die bewust 0 medewerkers nodig heeft (alleen materieel) vraagt geen bediener', () => {
  const B = window.VsvkBediener;
  const stuk = [{ materieelId: 'x1', materieel: 'Kraan', datum: '2026-12-01' }];
  const nul = { id: 'k1', datum: '2026-12-01', benodigdeMedewerkers: 0, behoeften: [{ soort: 'materieel', aantal: 1 }], inzetten: [], materieelInzetten: stuk };
  assert.equal(B.ontbreekt({}, nul, new Map()).length, 0, '0/0 mensen: geen bediener nodig');
  assert.equal(B.zonderMensen(nul, '2026-12-01'), true);
  // staat er toch iemand op, dan geldt de gewone regel weer
  assert.deepEqual(B.ontbreekt({}, { ...nul, inzetten: [{ medewerkerId: 'm1', datum: '2026-12-01' }] }, new Map()).map(x => x.naam), ['Kraan']);
  // wel mensen nodig, of aantal onbekend: gewone regel
  assert.deepEqual(B.ontbreekt({}, { ...nul, benodigdeMedewerkers: 1, behoeften: [{ soort: 'mens', aantal: 1 }] }, new Map()).map(x => x.naam), ['Kraan']);
  assert.deepEqual(B.ontbreekt({}, { id: 'k2', datum: '2026-12-01', inzetten: [], materieelInzetten: stuk }, new Map()).map(x => x.naam), ['Kraan']);
});

test('bediener ontbreekt: materieel zonder bediener op de klus blokkeert, losse verhuur niet', () => {
  const B = window.VsvkBediener;
  const job = { id: 'k1', datum: '2026-12-01', inzetten: [{ medewerkerId: 'm1', datum: '2026-12-01' }], materieelInzetten: [{ materieelId: 'x1', materieel: 'Kraan', datum: '2026-12-01' }, { materieelId: 'x2', materieel: 'Dumper', datum: '2026-12-01', medewerkerId: 'm1' }] };
  assert.deepEqual(B.ontbreekt({}, job, new Map()).map(x => x.naam), ['Kraan']);
  assert.equal(B.ontbreekt({ materieel: [{ materieelId: 'x1', losseVerhuur: true }] }, job, new Map()).length, 0);
  assert.equal(B.tekst([{ naam: 'Kraan' }]), 'Bediener ontbreekt: Kraan');
});

test('Maken & printen: verwerkte werkbonnen staan er niet meer in', () => {
  const oud = { slips: m.data.slips, nieuw: m.data.nieuw };
  m.data.slips = [
    { id: 'a', nummer: 'WB-1', status: 'Uitgereikt', datum: '2026-12-01', start: 7, mw: 'Jan' },
    { id: 'b', nummer: 'WB-2', status: 'Verwerkt', datum: '2026-12-01', start: 7, mw: 'Piet' },
    { id: 'c', nummer: 'WB-3', status: 'Retour', datum: '2026-12-01', start: 7, mw: 'Kees' }];
  m.data.nieuw = [];
  assert.deepEqual(plain(m.maakLijst().map(w => w.id)), ['a', 'c']);
  assert.equal(m.inMaken({ status: 'Verwerkt' }), false);
  assert.equal(m.inMaken({ status: 'Retour' }), true);
  assert.equal(m.statusOptiesMaken().includes('Verwerkt'), false, 'filter heeft geen optie Verwerkt');
  const dag = m.ronde(m.data.slips[0]);
  assert.deepEqual(plain(m.printRijenVan(dag).map(w => w.id).sort()), ['a', 'c']);
  Object.assign(m.data, oud);
});

test('werkbon past op één A4: compacte opbouw en verkleinen als geheel', () => {
  assert.equal(m.pasFactor(900, 1058), 1, 'past: niet verkleinen');
  assert.equal(m.pasFactor(1058, 1058), 1);
  assert.equal(m.pasFactor(1200, 1058), 0.881);
  assert.equal(m.pasFactor(NaN, 1058), 1);
  const order = { materialen: [{ omschrijving: 'Zand', aantal: 3, eenheid: 'm3' }], klussen: [{ id: 'k1', inzetten: [{ id: 'i1', medewerkerId: 'm1', medewerker: 'Jan de Vries', werkbon: { nummer: 'WB-0001-01' } }], materieelInzetten: [{ materieel: 'Minigraver', medewerkerId: 'm1' }] }] };
  const html = m.paperHTML(m.normSlip(lijstItem), order);
  assert.match(html, /<\/table>\s*<h4>Geplande materialen<\/h4><table>[\s\S]*<td>Zand<\/td>/, 'geplande materialen los in de bon, met dezelfde ruimte onder de kop als de andere blokken');
  assert.ok(!html.includes('Extra meegenomen materialen'), 'geen blok extra meegenomen materialen meer');
  const zonder = m.paperHTML(m.normSlip(lijstItem), null);
  assert.match(zonder, /<h4>Geplande materialen<\/h4>[\s\S]*Geen materialen gepland/);
});

test('werkbon na feedback klant: geen dubbele gegevens, ploeg met telefoon, start en materieel-ID', () => {
  const order = {
    korteWerkomschrijving: 'Herinrichting', werkInhoud: 'Opbreken', werkadres: 'Oostpolder 1', werkPlaats: 'Berkel', ordernummers: ['PO-1'], bestellerNaam: 'R. de Groot',
    klussen: [{ id: 'k1', startTijd: '07:00:00', reisHeen: '00:30:00', inzetten: [
      { id: 'i1', medewerkerId: 'm1', medewerker: 'Jan de Vries', startTijd: '07:00:00', werkbon: { nummer: 'WB-0001-01' } },
      { id: 'i2', inhuurmedewerkerId: 'h1', inhuurmedewerker: 'Abdi M.', startTijd: '08:00:00', werkbon: null }],
      materieelInzetten: [
        { materieel: 'Minigraver 3t', medewerkerId: 'm1', zoeknaam: 'MG-12', kenteken: 'VK-123-B' },
        { materieel: 'Aanhanger', inhuurmedewerkerId: 'h1', zoeknaam: 'Aanhanger', kenteken: null },
        { materieel: 'Hoogwerker', zoeknaam: 'HW-01', kenteken: 'HW-01' }] }]
  };
  m.data.tel = new Map([['m1', '06 1234 5678']]);
  const html = m.paperHTML(m.normSlip(lijstItem), order);
  assert.equal(html.split('WB-0001-01').length - 1, 4, 'bonnummer bij de streepjescode (aria-label + tekst), rechtsboven en in de voet');
  assert.ok(!html.includes('wbnr'), 'geen tweede groot bonnummer');
  assert.match(html, /<div class="wbtop">\s*<div class="box wbplan">[\s\S]*<div class="box wboms">/, 'klant & planning naast werkomschrijving');
  assert.ok(!html.includes('<h4>Werkomschrijving'), 'werkomschrijving niet meer als losse tabel eronder');
  assert.ok(!html.includes('<h4>Materieel</h4>'), 'geen aparte materieeltabel meer');
  assert.match(html, /<th>Naam en telefoon<\/th><th class="num">Start<\/th><th>Materieel en ID<\/th>/);
  assert.match(html, /<b>Jan de Vries<\/b> <small>\(jij\)<\/small><br><span class="tel"><a href="tel:0612345678">06 1234 5678<\/a><\/span>/);
  assert.match(html, /<td class="num"><b class="wbptijd">06:30<\/b><\/td>/, 'start in de ploeg = vertrek VSVK, zonder aparte vertrekregel');
  assert.ok(!html.includes('<small>vertrek'));
  assert.match(html, /Minigraver 3t <span class="matid">MG-12 · VK-123-B<\/span>/);
  assert.match(html, /<b>Abdi M\.<\/b> <small>\(inhuur\)<\/small>[\s\S]*<b class="wbptijd">07:30<\/b>[\s\S]*<div class="wbmat">Aanhanger<\/div>/, 'ID gelijk aan de naam niet herhalen');
  assert.match(html, /<tr class="wblos"><td><b>Nog geen bediener<\/b><\/td><td class="num">—<\/td><td><div class="wbmat">Hoogwerker <span class="matid">HW-01<\/span>/);
  m.data.tel = new Map();
});

test('werkbon: gepland uit Wie & wat nodig, plus op het planbord gesleept materiaal van deze klus', () => {
  const order = { materialen: [
      { artikelId: 'g', aantal: 3, omschrijving: null, eenheid: null, artikelNaam: 'Zand', artikelEenheid: 'm3', extra: false },
      { artikelId: 'x', aantal: 2.5, omschrijving: null, eenheid: null, artikelNaam: 'Zandzakken', artikelEenheid: 'stuk', extra: true, klusId: 'k1' },
      { artikelId: 'y', aantal: 1, artikelNaam: 'Andere klus', extra: true, klusId: 'k2' }],
    klussen: [{ id: 'k1', inzetten: [{ id: 'i1', medewerkerId: 'm1', medewerker: 'Jan de Vries', werkbon: { nummer: 'WB-0001-01' } }],
      materialen: [{ id: 'a1', aantal: 12, omschrijving: 'Verkeersbord A1', eenheid: 'stuk' }] }, { id: 'k2', inzetten: [] }] };
  const html = m.paperHTML(m.normSlip(lijstItem), order);
  const gepland = html.split('<h4>Geplande materialen</h4>')[1].split('</table>')[0];
  assert.match(gepland, /<td>Zand<\/td><td>3<\/td><td>m3<\/td>/, 'Wie & wat nodig van de werkopdracht');
  assert.match(gepland, /<td>Verkeersbord A1<\/td><td>12<\/td><td>stuk<\/td>/, 'materialen uit het klusvenster');
  assert.match(gepland, /<td>Zandzakken<\/td><td>2,5<\/td><td>stuk<\/td>/, 'op het planbord gesleept materiaal bij gepland');
  assert.ok(!gepland.includes('Andere klus'), 'alleen wat op deze klus is gesleept');
  assert.ok(!m.paperHTML(m.normSlip(lijstItem), order, true).includes('data-exo='), 'bij digitaliseren geen invulregels meer voor extra meegenomen');
});

test('Maken & printen heeft geen knop Werkbon achteraf meer (zit nu bij de werkopdracht)', () => {
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkbonnen-scherm.js'), 'utf8');
  assert.doesNotMatch(bron, /data-act="achteraf"/);
});

test('werkbon: "Wat moet er gebeuren" is intern en staat niet op de bon of in het bericht', () => {
  const order = { werkInhoud: 'Interne notitie: klant betaalt traag', instructies: 'Afzetten met hekken', klussen: [] };
  const html = m.paperHTML(m.normSlip(lijstItem), order);
  assert.ok(!html.includes('Interne notitie'), 'niet op de werkbon');
  assert.ok(!html.includes('Wat moet er gebeuren'));
  assert.match(html, /<h4>Instructies voor de ploeg<\/h4>\s*<div class="wbwat">Afzetten met hekken<\/div>/);
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkbonnen-scherm.js'), 'utf8');
  assert.doesNotMatch(bron, /o\.werkInhoud/, 'werkInhoud wordt nergens in werkbonnen gebruikt');
});

test('Maken & printen: kolom Vertrek VSVK = start min reistijd van de klus', () => {
  m.data.orders = new Map([['w1', { id: 'w1', klussen: [{ id: 'k1', reisHeen: '00:30:00', inzetten: [{ id: 'i1', werkbon: { nummer: 'WB-0001-01' } }] }] }]]);
  assert.equal(m.vertrekUur({ _nieuw: true, orderId: 'w1', klusId: 'k1', start: 7 }), 6.5);
  assert.equal(m.vertrekUur({ nummer: 'WB-0001-01', woId: 'w1', start: 8 }), 7.5, 'eigen starttijd van de medewerker');
  assert.equal(m.vertrekUur({ _nieuw: true, orderId: 'onbekend', klusId: 'x', start: 7 }), 7, 'zonder reistijd gelijk aan start');
  assert.equal(m.vertrekUur({ start: null }), null);
  m.data.orders = new Map();
});

test('werkbon: rechtsboven het werkbonnummer, werkopdrachtnummer onder de klant', () => {
  const html = m.paperHTML(m.normSlip(lijstItem), { klussen: [] });
  assert.match(html, /<div class="t"><b>WERKBON<\/b><span><b[^>]*>WB-0001-01<\/b><\/span>/, 'alleen het nummer, zonder het woord Werkbon');
  assert.ok(!/<div class="t">[^]*Werkopdracht <b/.test(html.split('class="wbkop"')[0]), 'geen werkopdracht meer rechtsboven');
  assert.match(html, /<span>Klant<\/span><b>[^<]*<\/b>\s*<span>Werkopdracht<\/span><b class="wbwo">WO-26-0001<\/b>/);
});

test('de vestiging van de werkopdracht staat kort onder het logo op de bon', () => {
  const slip = m.normSlip(lijstItem);
  m.data.vestigingen = [{ id: 'v1', naam: 'VSVK Pijnacker BV' }, { id: 'v2', naam: 'VSVK Rilland B.V.' }];
  try {
    const html = m.paperHTML(slip, { klussen: [], vestigingId: 'v2' });
    assert.match(html, /logo-tekst">VSVK<\/b><div class="phvest">Rilland<\/div>/);
    assert.ok(m.paperHTML(slip, { klussen: [], vestigingId: 'v1' }, true).includes('>Pijnacker</div>'), 'ook bij digitaliseren');
    assert.ok(!m.paperHTML(slip, { klussen: [], vestigingId: null }).includes('phvest'), 'zonder vestiging geen lege regel');
    assert.ok(!m.paperHTML(slip, null).includes('phvest'));
    m.data.vestigingen = [];
    window.VsvkVestiging = { lijst: () => [{ id: 'v2', naam: 'VSVK Wamel BV' }] };
    assert.ok(m.paperHTML(slip, { klussen: [], vestigingId: 'v2' }).includes('>Wamel</div>'), 'anders de lijst uit de header');
  } finally { m.data.vestigingen = []; delete window.VsvkVestiging; }
});

test('alleen gewijzigde werkbonnen gaan naar de server, en een mislukte opslag telt niet als gemaakt', async () => {
  const order = () => ({ id: 'w1', nummer: 'WO-26-0099', eTag: '"3"', klussen: [{ id: 'k1', datum: '2026-11-27', inzetten: [
    { id: 'i1', datum: '2026-11-27', medewerkerId: 'm1', medewerker: 'Jan', werkbon: null },
    { id: 'i2', datum: '2026-11-27', medewerkerId: 'm2', medewerker: 'Kees', werkbon: { nummer: 'WB-0099-01', status: 'uitgereikt' } }] }] });
  const rijen = [{ _nieuw: true, orderId: 'w1', inzetId: 'i1' }];
  const proef = async lukt => {
    const calls = [];
    m.testCtx(async (url, opties = {}) => {
      if (opties.method) { calls.push({ url, ...opties }); if (!lukt) throw Object.assign(new Error('Aanvraag mislukt (403).'), { status: 403 }); return {}; }
      return url.endsWith('/w1') ? order() : [];
    });
    return { n: await m.maakBonnen(rijen), calls };
  };
  const goed = await proef(true);
  assert.equal(goed.n, 1);
  assert.equal(goed.calls[0].url, '/api/planning/werkopdrachten/w1/werkbonnen');
  assert.equal(goed.calls[0].headers['If-Match'], '"3"');
  assert.deepEqual(JSON.parse(goed.calls[0].body).map(x => [x.inzetId, x.werkbon.nummer, x.werkbon.status]), [['i1', 'WB-0099-02', 'aangemaakt']]);
  assert.equal((await proef(false)).n, 0);
});
