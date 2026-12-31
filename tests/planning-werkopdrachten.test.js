'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8'), { window, document: {}, navigator: {}, console, Date, Math, JSON, Promise, setTimeout, clearTimeout });
const m = window.VsvkWorkOrders.model;
const plain = value => JSON.parse(JSON.stringify(value)); // waarden uit de vm hebben een ander realm
const refs = { klanten: [], vestigingen: [{ id: 'v1', naam: 'VSVK Pijnacker BV' }], functies: ['Vakman'], materieelTypes: [{ id: 'g1', naam: 'Graafmachine' }], materieel: [], artikelen: [] };
const detail = {
  id: 'w1', nummer: 'WO-26-0001', klantId: 7, eTag: '"3"', version: 3, vestigingId: 'v1', soort: 'regie', startDatum: '2026-12-01', eindDatum: '2026-12-03',
  isOptie: false, weekendOverslaan: true, vrijeDagen: [], werkvoorraad: false, korteWerkomschrijving: 'Kop', werkInhoud: 'Inhoud', werkadres: 'Straat 1',
  startOpLocatie: '07:00:00', eindOpLocatie: '15:30:00', pauzeMinuten: 30, ordernummers: ['A1'], kleur: '#ff4e02',
  behoeften: [{ aantal: 2, rol: 'Vakman', skill: null, soort: 'mens' }], materieel: [{ aantal: 1, rol: 'Graafmachine', materieelGroepId: 'g1', losseVerhuur: false }],
  klussen: [{ datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:30:00', reisHeen: '00:20:00', reisTerug: '00:40:00' }], materialen: []
};

test('tijden: vertrek, aanwezig, eind en terug volgen uit starttijd, werktijd en reistijd', () => {
  const t = m.wTijden({ aanwezig: 7, werkuren: 8, reisHeen: .5, reisTerug: 1 });
  assert.deepEqual([t.vertrek, t.aanwezig, t.eindLoc, t.terug], [6.5, 7, 15, 16]);
});

test('leesTijd begrijpt 730, 0730, 7:30 en 7.30 en weigert onzin', () => {
  for (const x of ['730', '0730', '7:30', '7.30', '07:30']) assert.equal(m.leesTijd(x), 7.5);
  assert.ok(Number.isNaN(m.leesTijd('25:00')));
  assert.ok(Number.isNaN(m.leesTijd('abc')));
});

test('werkdagen slaan weekend en vrije dagen over', () => {
  const d = m.werkDagen({ van: '2026-12-04', tot: '2026-12-08', skip: true, uitDagen: ['2026-12-07'] });
  assert.deepEqual(plain(d), ['2026-12-04', '2026-12-08']);
});

test('weekend overslaan: een weekendklus met werkbon die blijft staan wordt gemeld', () => {
  const order = { weekendOverslaan: true, klussen: [{ datum: '2099-01-02' }, { datum: '2099-01-03' }] }; // vrijdag en zaterdag
  assert.match(m.planGevolg(null, order), /^ Let op: .* blijft gepland, want daar is al een werkbon voor/);
  assert.equal(m.planGevolg(null, { ...order, weekendOverslaan: false }), '');
  assert.equal(m.planGevolg(null, { ...order, klussen: [{ datum: '2099-01-02' }] }), '');
  assert.match(m.planGevolg(null, { weekendOverslaan: false, vrijeDagen: ['2099-01-02'], klussen: [{ datum: '2099-01-02' }] }), /blijft gepland/); // losse dag uitgezet
});

test('opslaan stuurt klussen: [] zodat de API de klussen genereert en bestaande inzet ongemoeid blijft', () => {
  const w = m.uitApi(detail, refs);
  const out = m.naarApi(w, refs);
  assert.deepEqual(plain(out.klussen), []);
  assert.equal(out.startOpLocatie, '07:00:00');
  assert.equal(out.eindOpLocatie, '15:30:00');
  assert.equal(out.korteWerkomschrijving, 'Kop');
  assert.equal(out.werkInhoud, 'Inhoud');
  assert.deepEqual(plain(out.ordernummers), ['A1']);
  assert.equal(out.behoeften[0].rol, 'Vakman');
  // materieelTypes zijn materieelcategorieën: Graafmachine wordt opgeslagen op de categorie, niet op een groep
  assert.equal(out.materieel[0].materieelCategorieId, 'g1');
  assert.equal(out.materieel[0].materieelGroepId, null);
  assert.match(out.kleur, /^#[0-9a-f]{6}$/i);
});

test('werkvoorraad krijgt één datum, geen vrije dagen en geschatte uren', () => {
  const w = m.uitApi(detail, refs); w.voorraad = true; w.schatUren = 16; w.uitDagen = ['2026-12-02'];
  const out = m.naarApi(w, refs);
  assert.equal(out.werkvoorraad, true);
  assert.equal(out.startDatum, out.eindDatum);
  assert.deepEqual(plain(out.vrijeDagen), []);
  assert.equal(out.geschatteUren, 16);
});

test('nieuwe klant en besteller gaan als nieuweKlant en nieuweBesteller mee', () => {
  const w = m.nieuwConcept(refs); w.vestigingId = 'v1'; w._nk = { bedrijf: 'Nieuw BV', straat: 'Dorpsstraat', huisnr: '5', postcode: '1234 AB', plaats: 'Delft' };
  w.besteller = { naam: 'Jan', telefoon: '06', email: '', _keuze: '' };
  const out = m.naarApi(w, refs);
  assert.equal(out.klantId, 0);
  assert.equal(out.nieuweKlant.bedrijfsnaam, 'Nieuw BV');
  assert.equal(out.nieuweKlant.straat, 'Dorpsstraat 5');
  assert.equal(out.nieuweBesteller.naam, 'Jan');
});

test('aangenomen werk bewaart het interne projectnummer, regie niet', () => {
  const w = m.uitApi(detail, refs); w.soort = 'aangenomen'; w.internNr = 'P-100';
  assert.equal(m.naarApi(w, refs).internProjectnummer, 'P-100');
  w.soort = 'regie';
  assert.equal(m.naarApi(w, refs).internProjectnummer, null);
});

test('lijstregel bepaalt status en bezetting uit de tijdlijn', () => {
  const item = { id: 'w1', nummer: 'WO-26-0001', klantNaam: 'K', kop: 'x', startDatum: '2026-12-01', eindDatum: '2026-12-01', dagen: { '2026-12-01': { nodig: 3, bezet: 1 } }, bonnen: 0 };
  const r = m.lijstRegel(item, detail, refs);
  assert.equal(r.st, 'deels'); assert.equal(r.open, 2); assert.equal(r.vestiging, 'VSVK Pijnacker BV');
});

test('oude materieelbehoefte op een groep blijft staan tot hij een categorie krijgt', () => {
  const oud = { ...detail, materieel: [{ aantal: 2, rol: 'Kranen (oud)', materieelGroepId: 'oudeGroep', materieelCategorieId: null, losseVerhuur: false }] };
  const out = m.naarApi(m.uitApi(oud, refs), refs);
  assert.equal(out.materieel[0].type, 'Kranen (oud)');
  assert.equal(out.materieel[0].materieelGroepId, 'oudeGroep');
  assert.equal(out.materieel[0].materieelCategorieId, null);
  const nieuw = { ...detail, materieel: [{ aantal: 1, rol: 'Graafmachine', materieelGroepId: null, materieelCategorieId: 'g1', losseVerhuur: false }] };
  const uit = m.naarApi(m.uitApi(nieuw, refs), refs);
  assert.equal(uit.materieel[0].materieelCategorieId, 'g1');
});

test('werkopdracht opslaan bewaart op het planbord gesleept extra materiaal, zonder het in het formulier te tonen', () => {
  const d = { ...detail, materialen: [
    { aantal: 2, artikelId: 'a1', omschrijving: null, eenheid: null, extra: false },
    { aantal: 1, artikelId: 'a2', omschrijving: null, eenheid: null, extra: true, klusId: 'k9', artikelNaam: 'Zandzakken' }] };
  const w = m.uitApi(d, refs);
  assert.deepEqual(plain(w.artikelen.map(a => a.id)), ['a1']);
  const out = m.naarApi(w, refs);
  assert.deepEqual(plain(out.materialen), [
    { aantal: 2, artikelId: 'a1', omschrijving: null, eenheid: null },
    { aantal: 1, artikelId: 'a2', omschrijving: null, eenheid: null, extra: true, klusId: 'k9' }]);
});

test('werkbon achteraf (spoed): optie in Wanneer; alleen dan mag een datum in het verleden', () => {
  const vandaag = new Date().toISOString().slice(0, 10);
  const nieuw = m.nieuwConcept(refs, { van: vandaag });
  assert.equal(nieuw.achteraf, false);
  assert.equal(m.datumMin(nieuw), vandaag, 'zonder optie: niet vóór vandaag');
  assert.equal(m.verledenFout({ ...nieuw, van: '2020-01-01' }), true);
  nieuw.achteraf = true;
  assert.equal(m.datumMin(nieuw), '', 'met optie: ook in het verleden');
  assert.equal(m.verledenFout({ ...nieuw, van: '2020-01-01' }), false);
  assert.equal(m.verledenFout({ ...nieuw, achteraf: false, voorraad: true, van: '' }), false, 'werkvoorraad heeft geen datum');
  const w = m.uitApi({ ...detail, achteraf: true }, refs);
  assert.equal(w.achteraf, true);
  assert.equal(m.naarApi(w, refs).achteraf, true);
  assert.equal(m.naarApi(m.uitApi({ ...detail }, refs), refs).achteraf, false);
  assert.equal(m.datumMin(w), '', 'bestaande opdracht: datum blijft vrij (kan al begonnen zijn)');
});

test('Specifiek maken: één regel per persoon/stuk, met gekozen medewerker; opslaan bundelt weer', () => {
  const d = { ...detail,
    behoeften: [{ aantal: 3, rol: 'Grondwerker', skill: null, soort: 'mens' }, { aantal: 1, rol: 'Grondwerker', skill: null, soort: 'mens', medewerkerId: 'mw-jan' }],
    materieel: [{ aantal: 2, rol: 'Graafmachine', materieelCategorieId: 'g1', materieelId: null, losseVerhuur: false }] };
  const w = m.uitApi(d, refs);
  assert.equal(w.mensen.length, 4, '3 + 1 grondwerkers = 4 regels');
  assert.ok(w.mensen.every(l => l.aantal === 1 && l.rol === 'Grondwerker'));
  assert.deepEqual(plain(w.mensen.map(l => l.mw)), ['', '', '', 'mw-jan']);
  assert.equal(w.materieel.length, 2, '2 graafmachines = 2 regels');
  w.mensen[1].mw = 'mw-piet'; w.materieel[0].mid = 'gm-07';
  const out = m.naarApi(w, refs);
  assert.deepEqual(plain(out.behoeften), [
    { aantal: 2, rol: 'Grondwerker', skill: null, soort: 'mens', medewerkerId: null, inhuurmedewerkerId: null },
    { aantal: 1, rol: 'Grondwerker', skill: null, soort: 'mens', medewerkerId: 'mw-piet', inhuurmedewerkerId: null },
    { aantal: 1, rol: 'Grondwerker', skill: null, soort: 'mens', medewerkerId: 'mw-jan', inhuurmedewerkerId: null }]);
  assert.deepEqual(plain(out.materieel.map(x => [x.aantal, x.materieelId])), [[1, 'gm-07'], [1, null]]);
  assert.equal(out.materieel.reduce((a, x) => a + x.aantal, 0), 2);
});

test('tabs: de tab die je verlaat telt als bevestigd, ook via de tabknoppen; opslaan niet', () => {
  let klaar = m.tabVerlaten(new Set(), 'klant');
  assert.deepEqual(plain([...klaar]), ['klant']);
  klaar = m.tabVerlaten(klaar, 'wanneer');
  assert.deepEqual(plain([...klaar]), ['klant', 'wanneer'], 'overgeslagen tab blijft onbevestigd');
  klaar = m.tabVerlaten(klaar, 'opslaan');
  assert.deepEqual(plain([...klaar]), ['klant', 'wanneer']);
  assert.deepEqual(plain([...m.tabVerlaten(undefined, '')]), []);
});

test('Specifiek maken: inhuurmedewerker (ook loondienst) kiezen en weer inlezen', () => {
  const d = { ...detail, behoeften: [{ aantal: 1, rol: null, skill: null, soort: 'mens', inhuurmedewerkerId: 'ih-anna' }], materieel: [] };
  const w = m.uitApi(d, refs);
  assert.deepEqual(plain(w.mensen.map(l => l.mw)), ['ext:ih-anna']);
  w.mensen.push({ ...w.mensen[0], id: 'x2', mw: 'mw-jan' });
  const out = m.naarApi(w, refs);
  assert.deepEqual(plain(out.behoeften.map(x => [x.medewerkerId, x.inhuurmedewerkerId])), [[null, 'ih-anna'], ['mw-jan', null]]);
  const lijst = m.mensKeuzelijst({ medewerkers: [{ id: 'mw-jan', naam: 'Jan', functie: 'Grondwerker' }],
    inhuurmedewerkers: [{ id: 'ih-anna', naam: 'Anna', functie: null, leverancier: 'VSVK', contractType: 'loondienst' },
      { id: 'ih-bob', naam: 'Bob', functie: 'Vakman', leverancier: 'Bureau', contractType: 'extern' },
      { id: 'ih-cor', naam: 'Cor', functie: null, leverancier: 'COR', contractType: 'zzp' },
      { id: 'ih-jan', naam: 'jan', functie: null, leverancier: 'VSVK', contractType: 'loondienst' }] });
  assert.deepEqual(plain(lijst.map(m.mwLabel)), ['Anna', 'Bob · Vakman · extern inhuur via Bureau', 'Cor · zzp · COR', 'Jan · Grondwerker'],
    'Jan staat ook als loondienst-inhuur: alleen de medewerker telt');
  assert.equal(m.mwVanTekst(lijst, 'Bob · Vakman · extern inhuur via Bureau'), 'ext:ih-bob');
});

test('Specifiek maken: medewerker kiezen via label, onbekende tekst = niemand', () => {
  const mw = [{ id: 'a', naam: 'Jan de Vries', functie: 'Grondwerker' }, { id: 'b', naam: 'Piet Bakker', functie: null }];
  assert.equal(m.mwLabel(mw[0]), 'Jan de Vries · Grondwerker');
  assert.equal(m.mwLabel(mw[1]), 'Piet Bakker');
  assert.equal(m.mwVanTekst(mw, 'jan de vries · grondwerker'), 'a');
  assert.equal(m.mwVanTekst(mw, 'Piet Bakker'), 'b');
  assert.equal(m.mwVanTekst(mw, 'Jan'), '', 'alleen volledige naam of label');
  assert.equal(m.mwVanTekst(mw, ''), '');
});

test('Specifiek maken: stuk zoeken op omschrijving, kenteken en code (zoeknaam)', () => {
  const r = { materieelTypes: [{ id: 'b', naam: 'Botsabsorber' }, { id: 'k', naam: 'Bakwagen' }], materieel: [
    { id: '1', naam: 'Trekker/Bots/Strippenlegger', kenteken: '13-BKP-3', zoeknaam: ' B016 ', categorieId: 'b' },
    { id: '2', naam: 'Bakwagen', kenteken: '18-BTJ-6', zoeknaam: 'BW038', categorieId: 'k' },
    { id: '3', naam: 'Bakwagen', kenteken: '19-BTJ-6', zoeknaam: 'BW039', categorieId: 'k' },
    { id: '4', naam: 'BW040', kenteken: '', zoeknaam: 'BW040', categorieId: 'k' }] };
  assert.equal(m.stukLabel(r.materieel[0]), 'Trekker/Bots/Strippenlegger · 13-BKP-3 · B016');
  assert.equal(m.stukLabel(r.materieel[3]), 'BW040', 'dubbele tekst maar één keer');
  assert.equal(m.stukLabel({}), 'Materieel');
  assert.deepEqual(plain(m.stukkenVoor(r, 'Bakwagen').map(x => x.id)), ['2', '3', '4']);
  assert.equal(m.stukkenVoor(r, '').length, 4);
  for (const tekst of ['b016', '13-bkp-3', 'Trekker/Bots/Strippenlegger', m.stukLabel(r.materieel[0])]) assert.equal(m.stukVanTekst(r.materieel, tekst), '1');
  assert.equal(m.stukVanTekst(r.materieel, 'Bakwagen'), '', 'omschrijving van meer stukken: niet gokken');
  assert.equal(m.stukVanTekst(r.materieel, 'BW03'), '', 'deel van een code kiest niets');
  assert.equal(m.stukVanTekst(m.stukkenVoor(r, 'Bakwagen'), 'B016'), '', 'stuk van een andere soort');
  assert.equal(m.stukVanTekst(r.materieel, ''), '');
});

test('Materialen: categorie staat vast op Materiaal; alleen materiaalartikelen', () => {
  assert.equal(m.MATERIAAL_CAT, 'Materiaal');
  assert.equal(m.isMateriaal({ categorie: 'Materiaal' }), true);
  assert.equal(m.isMateriaal({ categorie: ' materiaal ' }), true);
  assert.equal(m.isMateriaal({ categorie: 'Gereedschap' }), false);
  assert.equal(m.isMateriaal(null), false);
});

test('Wat moet er gebeuren heeft een label Intern in het veld', () => {
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8');
  assert.match(bron, /id="w_omschrijving"[^>]*>\$\{esc\(w\.omschrijving\)\}<\/textarea><span class="intlabel"[^>]*>Intern<\/span>/);
});

test('opslaan stuurt de reistijd van de tijdbalk mee (voor vertrek VSVK op de werkbon)', () => {
  const w = m.uitApi({ ...detail, klussen: [{ id: 'k1', reisHeen: '00:45:00', reisTerug: '00:20:00' }] }, refs);
  const out = m.naarApi(w, refs);
  assert.equal(out.reisHeenMinuten, 45);
  assert.equal(out.reisTerugMinuten, 20);
  assert.equal(m.naarApi(m.uitApi({ ...detail, klussen: [] }, refs), refs).reisHeenMinuten, 30, 'standaard 30 minuten');
});

test('kaart bij stap Werk: GPS gaat voor werkadres, zonder beide de vestiging van de werkopdracht', () => {
  const r = { vestigingen: [{ id: 'v1', naam: 'Pijnacker', adres: 'Industrieweg 1', pc: '2641 AA', plaats: 'Pijnacker' }, { id: 'v2', naam: 'Zonder adres' }] };
  assert.deepEqual(plain(m.kaartInfo({ vestigingId: 'v1', locatie: '', maps: '' }, r)), { soort: 'vestiging', q: 'Industrieweg 1, 2641 AA, Pijnacker' });
  assert.deepEqual(plain(m.kaartInfo({ vestigingId: 'v2', locatie: '', maps: '' }, r)), { soort: 'vestiging', q: 'Zonder adres' });
  assert.deepEqual(plain(m.kaartInfo({ vestigingId: 'v1', locatie: ' Dorpsstraat 5, Delft ', maps: '' }, r)), { soort: 'adres', q: 'Dorpsstraat 5, Delft' });
  assert.deepEqual(plain(m.kaartInfo({ vestigingId: 'v1', locatie: 'Dorpsstraat 5', maps: '52,0123; 4,3567' }, r)), { soort: 'pin', q: '52.0123,4.3567' });
  assert.deepEqual(plain(m.kaartInfo({ vestigingId: 'v1', locatie: '', maps: 'https://maps.app.goo.gl/abc' }, r)), { soort: 'vestiging', q: 'Industrieweg 1, 2641 AA, Pijnacker' });
  assert.equal(m.kaartInfo({ vestigingId: '', locatie: '', maps: '' }, r).q, '');
  assert.match(m.kaartTekst({ vestigingId: 'v1', locatie: '', maps: '' }, r), /vestiging Pijnacker/);
  assert.match(m.kaartTekst({ vestigingId: '', locatie: '', maps: '' }, r), /Kies een vestiging/);
});

test('stap Werk: velden links en kaart rechts, met het label Intern behouden', () => {
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8');
  const sectie = bron.slice(bron.indexOf('id="stap_werk"'), bron.indexOf('id="sec_mensen"'));
  assert.ok(sectie.indexOf('class="wwerkvelden"') < sectie.indexOf('class="wkaartkol"'));
  assert.match(sectie, /class="intlabel"[^>]*>Intern<\/span>/);
  assert.match(sectie, /<aside class="wkaartkol"[\s\S]*data-kaart[\s\S]*btn gmaps[\s\S]*<\/aside>/);
});

test('samenvatting staat als balk onderaan op de invulstappen en op de laatste tab in de sectie, nooit dubbel', () => {
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8');
  assert.equal(bron.split('class="wsamen"').length - 1, 1); // één bron voor de samenvatting
  const opslaan = bron.slice(bron.indexOf('id="stap_opslaan"'), bron.indexOf('</section>', bron.indexOf('id="stap_opslaan"')));
  assert.match(opslaan, /\$\{tab === 'opslaan' \? samen : ''\}/);
  assert.match(bron, /\$\{tab === 'opslaan' \? '' : `<aside class="wsambalk"[^`]*\$\{samen\}<\/aside>`\}/);
  assert.match(bron, /navKnoppen = tab === 'opslaan' \? \['', ''\]/); // Vorige/Volgende uit de balk, op de laatste tab alleen Vorige
});

test('stap 1 voegt klant en opdracht VSVK samen in drie vakken, met alle velden', () => {
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8');
  const sectie = bron.slice(bron.indexOf('id="stap_klant"'), bron.indexOf('id="stap_wanneer"'));
  assert.equal(sectie.split('class="wsec wvak"').length - 1, 3);
  for (const veld of ['w_klantId', 'wk_bedrijf', 'w_bkeuze', 'w_bnaam', 'w_btel', 'w_bmail', 'w_titel', 'w_internNr', 'w_optieNoot', 'w_optieTot']) assert.ok(sectie.includes(`id="${veld}"`), veld);
  assert.match(sectie, /comboHTML\(\{ id: 'w_vestiging', attr: 'vestzoek'/, 'vestiging is dezelfde doorzoekbare lijst als klant');
  assert.match(sectie, /keus\('wsoort'/); assert.match(sectie, /keus\('woptie'/);
  assert.doesNotMatch(bron, /'vsvk'/, 'de losse stap bestaat niet meer');
});

test('opslaan mag met alleen materieel (geen medewerker): tab 5 is dan ook ingevuld', () => {
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8');
  assert.match(bron, /if \(!som\(w\.mensen\) && !som\(w\.materieel\)\) \{ w\._mensFout = true;/);
  assert.match(bron, /nodig: \(nMens > 0 \|\| nMat > 0\) && !verhuurFout \}/);
  assert.match(bron, /Minstens 1 persoon of 1 materieelstuk nodig\./);
});

test('geen mensen nodig: opslaan kan alleen als al het materieel losse verhuur is', () => {
  assert.equal(m.alleVerhuur({ materieel: [{ aantal: 1, verhuur: true }, { aantal: 2, verhuur: true }] }), true);
  assert.equal(m.alleVerhuur({ materieel: [{ aantal: 1, verhuur: true }, { aantal: 1, verhuur: false }] }), false);
  assert.equal(m.alleVerhuur({ materieel: [{ aantal: 1, verhuur: true }, { aantal: 0, verhuur: false }] }), true, 'regel met 0 stuks telt niet');
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8');
  assert.match(bron, /if \(!som\(w\.mensen\) && som\(w\.materieel\) && !alleVerhuur\(w\)\) \{ ui\.wtab = 'nodig'/, 'opslaan() blokkeert');
  assert.match(bron, /Geen mensen nodig: vink bij elk materieel <b>losse verhuur<\/b> aan/, 'melding bij stap 5');
});

test('melding losse verhuur staat ook in de samenvatting (kolom rechts en tab 6)', () => {
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8');
  const samen = bron.slice(bron.indexOf('const samen = `'), bron.indexOf('const samen = `') + 4000);
  assert.match(samen, /\$\{verhuurFout \? '<p class="foutmelding" role="alert">Geen mensen nodig/);
});

test('kaart: adres opzoeken bij PDOK, coördinaten uitlezen en tekst onder de kaart', async () => {
  const win = {}; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/werk-kaart.js'), 'utf8'), { window: win, URLSearchParams, Map });
  const k = win.VsvkWerkKaart.model;
  assert.deepEqual(plain(k.punt('POINT(4.35693 52.01158)')), [52.01158, 4.35693]);
  assert.equal(k.punt('LINESTRING(4 52)'), null);
  assert.equal(k.alsTekst(52.0115812, 4.3569321), '52.01158, 4.35693');
  const vraag = [], haal = docs => async (url, o) => { vraag.push([url, o]); return { ok: true, json: async () => ({ response: { docs } }) }; };
  const r = await k.zoekAdres('Dorpsstraat 1, Delft', haal([{ weergavenaam: 'Dorpsstraat 1, Delft', type: 'adres', centroide_ll: 'POINT(4.35 52.01)' }]));
  assert.deepEqual(plain(r), { plek: [52.01, 4.35], naam: 'Dorpsstraat 1, Delft', precies: true });
  await k.zoekAdres('Dorpsstraat 1, Delft', haal([])); assert.equal(vraag.length, 1, 'zelfde adres niet opnieuw opvragen');
  assert.equal(vraag[0][1].credentials, 'omit');
  assert.equal(await k.zoekAdres('onzin', haal([])), null);
  await assert.rejects(k.zoekAdres('storing', async () => ({ ok: false, status: 503 })));
  const r1 = { vestigingen: [{ id: 'v1', naam: 'Pijnacker' }] }, w = { vestigingId: 'v1', locatie: 'Dorpsstraat 1, Delft', maps: '' };
  assert.match(m.kaartTekst(w, r1, { status: 'gevonden', naam: 'Dorpsstraat 1', precies: true }, true), /^Pinnetje op: Dorpsstraat 1\. Versleep/);
  assert.match(m.kaartTekst(w, r1, { status: 'gevonden', naam: 'Delft', precies: false }, false), /bij benadering: Delft\.$/);
  assert.match(m.kaartTekst(w, r1, { status: 'onbekend' }, true), /niet gevonden\. Klik op de kaart/);
  assert.match(m.kaartTekst(w, r1, { status: 'storing' }, true), /niet bereikbaar/);
});

/* formulier openen met een minimale DOM, zodat de knoppen echt door klik() lopen */
async function openFormulier() {
  const calls = [], vensters = [];
  const node = () => ({
    events: {}, dataset: {}, classList: { add() {}, remove() {}, contains: () => false }, style: {}, children: [], attrs: {},
    addEventListener(n, f) { (this.events[n] = this.events[n] || []).push(f); }, setAttribute(k, v) { this.attrs[k] = v; },
    append(...k) { this.children.push(...k); }, remove() { this.weg = true; }, contains: () => true, querySelector: () => null, querySelectorAll: () => [],
    showModal() { this.open = true; vensters.push(this); }, close() { this.open = false; (this.events.close || []).forEach(f => f()); }
  });
  const nietDoor = [], container = node(), win = { scrollTo() {}, VsvkNietDoor: { open: o => nietDoor.push(o) } };
  const document = { createElement: node, body: node(), activeElement: null, getElementById: () => null, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/werkopdrachten.js'), 'utf8'),
    { window: win, document, navigator: {}, console, Date, Math, JSON, Promise, setTimeout: () => 0, clearTimeout() {} });
  const request = async (url, opties = {}) => {
    calls.push({ url, ...opties });
    if (url.endsWith('/form-referenties')) return refs;
    if (url.includes('/planbord/werkopdrachten')) return { groepen: [] };
    if (url.endsWith('/werkopdrachten/w1')) return detail;
    return url.includes('rechten') ? {} : [];
  };
  await win.VsvkWorkOrders.open({ container, request, canEdit: true, edit: 'w1' });
  const klik = (doel, dataset) => { const knop = { dataset, closest: () => knop }; doel.events.click.forEach(f => f({ target: { closest: s => /tijdvoor/.test(s) ? null : knop }, preventDefault() {} })); };
  return { container, klik, vensters, nietDoor, geannuleerd: () => calls.filter(c => c.url.endsWith('/annuleren')) };
}

test('knop Gaat niet door… opent het gedeelde venster en meldt niet-opgeslagen wijzigingen', async () => {
  const f = await openFormulier();
  assert.match(f.container.innerHTML, /data-act="werkdel"[^>]*>Gaat niet door…</);
  assert.doesNotMatch(f.container.innerHTML, /data-act="wterug"/);
  f.klik(f.container, { act: 'werkdel' });
  assert.deepEqual(plain(f.nietDoor.map(o => [o.orderId, o.onbewaard])), [['w1', false]]);
  assert.equal(f.geannuleerd().length, 0, 'het formulier zelf annuleert niets meer');
  f.klik(f.container, { act: 'wprio', v: 'hoog' });
  f.klik(f.container, { act: 'werkdel' });
  assert.equal(f.nietDoor[1].onbewaard, true);
});

test('opslaan met een andere periode meldt wie mee is, wie niet mee kon en welke dag verviel', () => {
  const mw = (id, naam) => ({ medewerkerId: id, medewerker: naam });
  const voor = { klussen: [{ id: 'a', datum: '2099-01-05', inzetten: [mw('j', 'Jan'), mw('k', 'Kees')] }, { id: 'b', datum: '2099-01-06', inzetten: [mw('p', 'Piet')] }] };
  const na = { weekendOverslaan: true, klussen: [{ id: 'a', datum: '2099-01-08', inzetten: [mw('j', 'Jan')] }] };
  const t = m.planGevolg(voor, na, '2099-01-08', '2099-01-08');
  assert.match(t, /De ploeg van ma 5 jan staat nu op do 8 jan\. Niet mee, die dag bezet of afwezig: Kees\./);
  assert.match(t, /di 6 jan is vervallen, vrij: Piet\./);
  assert.doesNotMatch(t, /Let op/);
  assert.equal(m.planGevolg(voor, voor, '2099-01-05', '2099-01-06'), '');
  assert.match(m.planGevolg(voor, voor, '2099-01-05', '2099-01-05'), /Let op: di 6 jan blijft gepland/);
});

test('lege week: meldt wat er in de komende weken staat, met dezelfde telling als het menu', () => {
  const o = (id, startDatum, dagen) => ({ id, startDatum, dagen });
  const k = m.komendInfo({ groepen: [{ werkopdrachten: [
    o('a', '2027-01-12', { '2027-01-12': { nodig: 2, bezet: 0 } }), o('b', '2027-01-06', { '2027-01-06': { nodig: 1, bezet: 1 } }),
    o('c', '2026-12-20', { '2026-12-20': { nodig: 3, bezet: 0 }, '2027-02-01': { nodig: 1, bezet: 1 } })] },
    { werkopdrachten: [o('a', '2027-01-12', { '2027-01-12': { nodig: 2, bezet: 0 } })] }] }, '2027-01-04');
  assert.deepEqual(plain(k), { n: 3, open: 1, week: '2027-01-04' }, 'dubbele telt één keer; open plekken van vóór vandaag tellen niet');
  const h = m.leegHTML('2026-12-28', { n: 3, open: 3, week: '2027-01-04' });
  assert.match(h, /staan er 3 werkopdrachten, waarvan 3 met open plekken/); assert.match(h, /data-m="2027-01-04">Naar week 1</);
  assert.doesNotMatch(m.leegHTML('2027-01-04', { n: 1, open: 0, week: '2027-01-04' }), /wknaar|open plekken/);
  assert.match(m.leegHTML('2026-12-28', { n: 0, open: 0, week: '' }), /ook niet in de komende 9 weken/);
  assert.equal(m.leegHTML('2026-12-28', null), 'Geen werkopdrachten in deze week.');
});

test('knop Planbord: opent de eerste werkdag vanaf vandaag', () => {
  const dagen = { '2027-01-08': {}, '2027-01-04': {}, '2027-01-11': {} };
  assert.equal(m.planDag({ dagen, startDatum: '2027-01-04' }, '2027-01-09'), '2027-01-11', 'weekend overslaan');
  assert.equal(m.planDag({ dagen, startDatum: '2027-01-04' }, '2027-02-01'), '2027-01-04', 'voorbij: eerste dag');
  assert.equal(m.planDag({ dagen: {}, startDatum: '2027-01-04', eindDatum: '2027-01-10' }, '2027-01-06'), '2027-01-06');
  assert.equal(m.planDag({ startDatum: '2027-01-04' }, '2027-01-01'), '2027-01-04');
});
