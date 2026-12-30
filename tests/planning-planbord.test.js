'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/planbord-scherm.js'), 'utf8'), { window, document: {}, navigator: {}, console, Date, Math, JSON, Promise, setTimeout, clearTimeout });
const m = window.VsvkPlanbord.model;
const plain = value => JSON.parse(JSON.stringify(value)); // waarden uit de vm hebben een ander realm

const order = {
  id: 'w1', nummer: 'WO-26-0001', klantId: 1, klant: 'Gemeente', kleur: '#2f6fb5', korteWerkomschrijving: 'Herinrichting', isOptie: false,
  klussen: [
    {
      id: 'k1', datum: '2026-12-01', startDatum: '2026-12-01', eindDatum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:30:00', reisHeen: '00:30:00', reisTerug: '00:45:00',
      benodigdeMedewerkers: 2, behoeften: [{ aantal: 2, soort: 'mens' }, { aantal: 1, soort: 'materieel' }],
      inzetten: [{ datum: '2026-12-01', medewerkerId: 'm1', startTijd: '07:00:00', eindTijd: '15:30:00', werkbon: { nummer: 'WB1' } },
                 { datum: '2026-12-01', medewerkerId: 'm2', startTijd: '09:00:00', eindTijd: '15:30:00' }],
      materieelInzetten: [{ datum: '2026-12-01', materieelId: 'x1', materieel: 'Minigraver', medewerkerId: 'm1' }]
    },
    { id: 'k2', datum: '2026-12-02', startTijd: '22:00:00', eindTijd: '06:00:00', benodigdeMedewerkers: 1, inzetten: [], materieelInzetten: [] }
  ]
};

test('tijden: blok loopt van vertrek tot terug, inclusief reistijd', () => {
  const [k] = m.maakKlussen([order]);
  assert.equal(k.start, 6.5);
  assert.equal(k.aanwezig, 7);
  assert.equal(k.eindLoc, 15.5);
  assert.equal(k.start + k.duur, 16.25);
});

test('nachtklus loopt door na middernacht', () => {
  const k = m.maakKlussen([order]).find(x => x.id === 'k2');
  assert.equal(k.eindLoc, 30);
});

test('eigen tijd per medewerker wordt herkend', () => {
  const [k] = m.maakKlussen([order]);
  assert.equal(plain(k.tijden).m2.start, 8.5);
  assert.equal(plain(k.tijden).m1, undefined);
});

test('vulling telt mensen en materieel uit de behoefte', () => {
  const [k] = m.maakKlussen([order]);
  assert.deepEqual(plain(m.vulling(k)), { nodig: 2, open: 0, nodigMat: 1, openMat: 0, extra: 0, extraMat: 0, gepland: 2, geplandMat: 1 });
  const k2 = m.maakKlussen([order]).find(x => x.id === 'k2');
  assert.equal(m.vulling(k2).open, 1);
});

test('klusvenster rekent vertrek vóór middernacht op de vorige datum', () => {
  assert.deepEqual(plain(m.vensterTijden({
    datum: '2026-11-30', aanwezig: 0.5, reisHeen: 60, reisTerug: 30, werk: 8
  })), {
    datum: '2026-11-29', vertrek: 23.5, start: 23.5, duur: 9.5
  });
});

test('bezetting vult een behoefte alleen met een passend resource en telt niemand dubbel', () => {
  const result = m.bezettingPerBehoefte([
    { soort: 'mens', aantal: 2, rol: 'Grondwerker', skill: 'VCA' },
    { soort: 'materieel', aantal: 1, materieelGroepId: 'groep-a' }
  ], [
    { soort: 'mens', id: 'm1', functie: 'Grondwerker', skills: ['VCA'] },
    { soort: 'mens', id: 'm2', functie: 'Kraanmachinist', skills: [] },
    { soort: 'materieel', id: 'x1', materieelGroepId: 'groep-a' }
  ]);
  assert.deepEqual(plain(result.map(item => ({
    soort: item.soort, gevuld: item.gevuld.map(resource => [resource.id, resource.pastNiet]),
    open: item.open
  }))), [
    { soort: 'mens', gevuld: [['m1', false]], open: 1 },
    { soort: 'materieel', gevuld: [['x1', false]], open: 0 }
  ]);
  assert.equal(result.flatMap(item => item.gevuld).filter(resource => resource.id === 'm2').length, 0);
});

test('vulling toont per regel wat er voor mensen en materieel nodig is', () => {
  const oud = { mw: m.data.mw, mat: m.data.mat, types: m.data.types };
  m.data.mw = [{ id: 'm1', naam: 'Jan', functie: 'Uitvoerder', skills: [] }, { id: 'm2', naam: 'Piet', functie: 'Grondwerker', skills: [{ naam: 'VCA', geldigTot: '2027-01-01' }] }];
  m.data.mat = [{ id: 'x1', naam: 'Minigraver', categorieId: 'c-graaf', type: 'Graafmachine', code: '' }];
  m.data.types = [{ id: 'c-graaf', naam: 'Graafmachine' }, { id: 'c-auto', naam: 'Voertuig' }];
  try {
    const job = {
      id: 'k9', datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:00:00',
      behoeften: [{ aantal: 1, rol: 'Uitvoerder', soort: 'mens' }, { aantal: 2, skill: 'VCA', soort: 'mens' },
        { aantal: 1, rol: 'Graafmachine', materieelCategorieId: 'c-graaf', soort: 'materieel' }, { aantal: 1, materieelCategorieId: 'c-auto', soort: 'materieel' }],
      inzetten: [{ medewerkerId: 'm2' }, { medewerkerId: 'm1' }], materieelInzetten: [{ materieelId: 'x1', materieel: 'Minigraver' }]
    };
    const [k] = m.maakKlussen([{ ...order, klussen: [job] }]);
    const v = m.vulling(k);
    assert.deepEqual(plain({ nodig: v.nodig, open: v.open, nodigMat: v.nodigMat, openMat: v.openMat }), { nodig: 3, open: 1, nodigMat: 2, openMat: 1 });
    assert.deepEqual(plain(v.mensen.map(x => [m.lijnNaam(x.line), x.ids])), [['Uitvoerder', ['m1']], ['VCA', ['m2']]]);
    assert.deepEqual(plain(v.materieel.map(x => [m.matLijnNaam(x.line), x.ids])), [['Graafmachine', ['x1']], ['Voertuig', []]]);
    assert.deepEqual(plain(m.nogNodig(v)), ['1× VCA', '1× Voertuig']);
  } finally { Object.assign(m.data, oud); }
});

test('lanes zetten overlappende klussen onder elkaar', () => {
  const r = m.lanes([{ id: 'a', start: 7, duur: 4 }, { id: 'b', start: 8, duur: 2 }, { id: 'c', start: 12, duur: 1 }]);
  assert.equal(r.n, 2);
  assert.equal(r.map.get('a'), 0); assert.equal(r.map.get('b'), 1); assert.equal(r.map.get('c'), 0);
});

test('conflict: dezelfde medewerker op twee overlappende klussen', () => {
  const dubbel = { ...order, klussen: [order.klussen[0], { ...order.klussen[0], id: 'k3', startTijd: '10:00:00', eindTijd: '12:00:00', inzetten: [{ datum: '2026-12-01', medewerkerId: 'm1', startTijd: '10:00:00', eindTijd: '12:00:00' }] }] };
  m.data.klussen = m.maakKlussen([dubbel]);
  const c = m.conflicten('2026-12-01');
  assert.ok(c.mwC.has('k1') && c.mwC.has('k3'));
});

test('dagcheck toont open bezetting, conflicten en materieel zonder bediener voor de gekozen dag', () => {
  const other = { ...order, id: 'w2', nummer: 'WO-2', klussen: [{
    id: 'k3', datum: '2026-12-01', startTijd: '10:00:00', eindTijd: '12:00:00', benodigdeMedewerkers: 2,
    inzetten: [{ datum: '2026-12-01', medewerkerId: 'm1' }],
    materieelInzetten: [{ datum: '2026-12-01', materieelId: 'x1' }]
  }] };
  m.data.klussen = m.maakKlussen([order, other]);
  const check = m.dagcheck('2026-12-01');
  assert.equal(check.klussen, 2);
  assert.deepEqual(plain(check.groepen.map(g => [g.key, g.items.length])), [
    ['bezetting', 1], ['conflicten', 2], ['bediener', 1], ['werkbonnen', 3]
  ]);
  assert.equal(check.groepen[0].items[0].werkId, 'w2');
  assert.equal(m.dagcheck('2026-12-03').klussen, 0);
});

test('dagcheck herkent nachtoverlap en controleert werkbonstatus zonder opties als definitief te behandelen', () => {
  const other = { ...order, id: 'w2', isOptie: true, klussen: [{
    id: 'k3', datum: '2026-12-03', startTijd: '02:00:00', eindTijd: '04:00:00', benodigdeMedewerkers: 1,
    inzetten: [{ datum: '2026-12-03', medewerkerId: 'm1' }]
  }] };
  const night = { ...order, klussen: [{ ...order.klussen[1], inzetten: [{
    datum: '2026-12-02', medewerkerId: 'm1', werkbon: { status: 'uitgereikt', gewijzigdNaUitgifte: true }
  }] }] };
  m.data.klussen = m.maakKlussen([night, other]);
  const check = m.dagcheck('2026-12-03');
  assert.equal(check.groepen.find(g => g.key === 'conflicten').items.length, 2);
  assert.equal(check.groepen.find(g => g.key === 'werkbonnen').items.length, 0);
  assert.equal(m.dagcheck('2026-12-02').groepen.find(g => g.key === 'werkbonnen').items.length, 1);
});

test('dagcheck ziet conflicten door afwijkende medewerkerstijden', () => {
  const jobs = [
    { id: 'a', datum: '2026-12-01', startTijd: '07:00', eindTijd: '10:00', inzetten: [{ medewerkerId: 'm1', startTijd: '07:00', eindTijd: '11:00' }] },
    { id: 'b', datum: '2026-12-01', startTijd: '10:00', eindTijd: '12:00', inzetten: [{ medewerkerId: 'm1' }] }
  ];
  m.data.klussen = m.maakKlussen([{ ...order, klussen: jobs }]);
  assert.equal(m.dagcheck('2026-12-01').groepen.find(g => g.key === 'conflicten').items.length, 2);
});

test('dagcheck neemt afwijkende nachttijden mee, maar geen overlap vóór de gekozen dag', () => {
  const jobs = [
    { id: 'a', datum: '2026-12-01', startTijd: '20:00', eindTijd: '23:00', inzetten: [{ medewerkerId: 'm1', startTijd: '20:00', eindTijd: '02:00' }] },
    { id: 'b', datum: '2026-12-02', startTijd: '01:00', eindTijd: '03:00', inzetten: [{ medewerkerId: 'm1' }] },
    { id: 'c', datum: '2026-12-01', startTijd: '21:00', eindTijd: '01:00', inzetten: [{ medewerkerId: 'm2', startTijd: '21:00', eindTijd: '23:00' }] },
    { id: 'd', datum: '2026-12-01', startTijd: '22:00', eindTijd: '02:00', inzetten: [{ medewerkerId: 'm2', startTijd: '22:00', eindTijd: '23:30' }] }
  ];
  m.data.klussen = m.maakKlussen([{ ...order, klussen: jobs }]);
  const conflicts = m.dagcheck('2026-12-02').groepen.find(g => g.key === 'conflicten').items;
  assert.equal(conflicts.length, 2);
});

test('dagcheck is een venster zoals in het prototype en ontsmet gegevens', () => {
  m.data.klussen = m.maakKlussen([{ ...order, klant: '<script>', klussen: [order.klussen[1]] }]);
  m.data.afw = null; m.data.cert = null;
  const html = m.dagcheckHTML('2026-12-02');
  assert.match(html, /class="modal"/);
  assert.match(html, /class="mbox wide ocmodal" role="dialog" aria-modal="true"/);
  assert.match(html, /<h2>✓ Dagcheck<\/h2><div class="seg"/);
  assert.match(html, /class="ocring"/);
  assert.match(html, /Nog niet beschikbaar in de app/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /data-act="dagcheck-werk"/);
  assert.match(html, /data-act="ocklus" data-id="k2"/);
});

test('dagcheck-stappen: volgorde van het prototype, afwezigheid en certificaten uit Team', () => {
  m.data.klussen = m.maakKlussen([order]);
  m.data.afw = [{ wie: 'Piet', type: 'Ziek', periode: '1 dec', klussen: [{ id: 'k1', datum: '2026-12-01', klant: 'Gemeente' }] }];
  m.data.cert = [{ soort: 'mat', id: 'x1', wie: 'Minigraver', wat: 'Keuring', vervaldatum: '2026-11-30', status: 'verlopen' },
                 { soort: 'mw', id: 'm9', wie: 'Niet ingepland', wat: 'VCA', vervaldatum: '2026-11-01', status: 'verlopen' }];
  const st = plain(m.ocStappen('2026-12-01'));
  assert.deepEqual(st.map(x => x.key), ['besch', 'bezet', 'cert', 'kop', 'adres', 'inhuur', 'wb', 'memo', 'uit']);
  assert.equal(st[0].items[0].tekst, 'Piet is ziek (1 dec)');
  assert.equal(st[2].items.length, 1);
  assert.deepEqual(st.filter(x => x.nb).map(x => x.key), ['inhuur', 'memo']);
  m.data.cert = null;
  assert.equal(plain(m.ocStappen('2026-12-01'))[2].nb, true);
  assert.equal(m.ocStand('2026-12-05'), null);
  m.data.afw = null;
});

test('tijdnotatie voor de API', () => {
  assert.equal(m.apiTijd(7.5), '07:30:00');
  assert.equal(m.apiTijd(25), '01:00:00');
  assert.equal(m.ts('1.02:00:00'), 26);
  assert.equal(m.ts(null), null);
});

test('materieel onthoudt de medewerker die het bedient', () => {
  const [k] = m.maakKlussen([order]);
  assert.equal(k.materieel[0].mw, 'm1');
  const zonder = m.maakKlussen([{ ...order, klussen: [{ ...order.klussen[0], materieelInzetten: [{ datum: '2026-12-01', materieelId: 'x1', materieel: 'Minigraver' }] }] }]);
  assert.equal(zonder[0].materieel[0].mw, '');
});

test('snel achter elkaar koppelen: op de verse klus nagaan wie er al staat', () => {
  const k = { datum: '2026-12-30' }, job = { inzetten: [{ datum: '2026-12-30', medewerkerId: 'm1' }, { datum: '2026-12-31', medewerkerId: 'm2' }, { datum: null, inhuurmedewerkerId: 'h1' }] };
  assert.equal(m.staatOp(job, k, 'm1'), true);
  assert.equal(m.staatOp(job, k, 'm2'), false, 'andere dag telt niet');
  assert.equal(m.staatOp(job, k, 'ext:h1'), true);
  assert.equal(m.staatOp(job, k, 'h1'), false);
  assert.equal(m.staatOp({}, k, 'm1'), false);
});

test('nieuwe ploeg: mensen en materieel erbij, bediener via het stuk en weer eraf', () => {
  const c = { naam: 'Ploeg 3', leden: [], materieel: [] };
  assert.equal(m.conceptErbij(c, 'mat', 'x1'), '');
  assert.equal(m.conceptErbij(c, 'mw', 'm1'), '');
  assert.deepEqual(plain(c.materieel), [{ materieelId: 'x1', medewerkerId: null }], 'bediener kies je zelf');
  assert.equal(m.conceptErbij(c, 'mw', 'ext:h1', 'x1'), '', 'nieuw op het stuk: meteen lid en bediener');
  assert.deepEqual(plain(c), { naam: 'Ploeg 3', leden: ['m1', 'ext:h1'], materieel: [{ materieelId: 'x1', medewerkerId: 'ext:h1' }] });
  assert.ok(m.conceptErbij(c, 'mw', 'm1'), 'niet dubbel');
  assert.ok(m.conceptErbij(c, 'mat', 'x1'), 'niet dubbel');
  assert.equal(c.leden.length, 2); assert.equal(c.materieel.length, 1);
  m.conceptEraf(c, 'mw', 'ext:h1');
  assert.deepEqual(plain(c), { naam: 'Ploeg 3', leden: ['m1'], materieel: [{ materieelId: 'x1', medewerkerId: null }] }, 'wie weg is, bedient niets meer');
  m.conceptEraf(c, 'mat', 'x1'); assert.equal(c.materieel.length, 0);
});

test('ploeg op klus: nieuwe mensen en materieel, wie er al op staat en dubbele boekingen', () => {
  const ploeg = { id: 'p1', naam: 'Ploeg Anna', leden: ['m1', 'm3', 'm4'], materieel: [{ materieelId: 'x1', medewerkerId: 'm1' }, { materieelId: 'x2', medewerkerId: 'm3' }] };
  const andere = { ...order, id: 'w2', klussen: [{ id: 'k9', datum: '2026-12-01', startTijd: '12:00:00', eindTijd: '14:00:00', benodigdeMedewerkers: 1,
    inzetten: [{ datum: '2026-12-01', medewerkerId: 'm3' }], materieelInzetten: [{ datum: '2026-12-01', materieelId: 'x2' }] }] };
  const klussen = m.maakKlussen([order, andere]);
  m.data.klussen = klussen;
  const k1 = klussen.find(x => x.id === 'k1');
  const v = plain(m.ploegVoorstel(ploeg, k1, klussen.filter(x => x.datum === '2026-12-01'), id => id === 'm4' ? 'afwezig' : ''));
  assert.deepEqual(v.nieuw, ['m3']);
  assert.equal(v.niet.length, 1); // m4 kan niet mee, met de reden erbij
  assert.match(v.niet[0], /\(afwezig\)/);
  assert.deepEqual(v.al, ['m1']);
  assert.deepEqual(v.mats.map(x => x.materieelId), ['x2']); // x1 staat al op de klus
  assert.equal(v.waar.length, 2); // m3 en x2 zijn al bezet op een overlappende klus
});

test('ploeg naar de API: alleen naam, leden en materieel met bediener', () => {
  const body = plain(m.ploegBody({ id: 'p1', naam: 'Ploeg A', version: 3, eTag: '"3"', leden: ['m1'], materieel: [{ materieelId: 'x1' }] }));
  assert.deepEqual(body, { naam: 'Ploeg A', leden: ['m1'], materieel: [{ materieelId: 'x1', medewerkerId: null }] });
});

test('overzicht: taken en signalen per groep zoals het prototype, uit de API-gegevens', async () => {
  const D = '2030-03-05';
  const job = (id, start, eind, inzetten, extra = {}) => ({ id, datum: D, startDatum: D, eindDatum: D, startTijd: start, eindTijd: eind, inzetten, materieelInzetten: [], ...extra });
  const orders = [
    { id: 'w1', nummer: 'WO-30-0001', klantId: 1, klant: 'Gemeente', isOptie: false, klussen: [job('k1', '07:00:00', '15:00:00',
      [{ datum: D, medewerkerId: 'm1', medewerker: 'Jan', werkbon: { nummer: 'WB1', status: 'uitgereikt' } }, { datum: D, medewerkerId: 'm2', medewerker: 'Piet' }],
      { behoeften: [{ aantal: 3, soort: 'mens' }] })] },
    { id: 'w2', nummer: 'WO-30-0002', klantId: 2, klant: 'BAM', isOptie: false, klussen: [job('k2', '10:00:00', '12:00:00',
      [{ datum: D, medewerkerId: 'm1', medewerker: 'Jan', werkbon: { nummer: 'WB2', status: 'uitgereikt', gewijzigdNaUitgifte: true } }])] }
  ];
  const antwoorden = {
    '/api/planning/werkopdrachten/form-referenties': { klanten: [], materieelTypes: [], materieel: [], artikelen: [] },
    '/api/planning/medewerkers': [{ id: 'm1', naam: 'Jan', actief: true, skills: [{ naam: 'VCA', geldigTot: '2030-01-01' }] }, { id: 'm2', naam: 'Piet', actief: true, skills: [] }],
    '/api/planning/planbord/beschikbaarheid': { afwezigheden: [{ id: 'a1', soort: 'mw', wie: 'm2', type: 'Ziek', van: D, tot: D, hele: true }], materieel: [] },
    '/api/planning/overzicht/signalen': { werkvoorraad: [{ id: 'w9', nummer: 'WO-30-0009', klant: 'Utrecht', kop: 'Maaien', prioriteit: 'normaal' }],
      info: [{ werkopdrachtId: 'w2', nummer: 'WO-30-0002', klant: 'BAM', klantId: 2, kop: '', startDatum: D, geenBesteller: true, adresOnvolledig: false }] }
  };
  const vraag = [];
  const request = async url => { vraag.push(url); return url.startsWith('/api/planning/planbord?') ? orders : antwoorden[url.split('?')[0]]; };
  const res = await window.VsvkPlanbord.overzicht({ request, van: D, tot: D });
  const per = g => plain(res.taken.filter(t => t.groep === g).map(t => t.tekst));
  assert.deepEqual(per('fout'), ['Jan staat dubbel geboekt', 'Piet is afwezig (ziek)']);
  const keuze = res.taken.find(t => t.tekst === 'Jan staat dubbel geboekt').klussen;
  assert.deepEqual(plain(keuze.map(k => [k.klusId, k.datum, k.titel])), [['k1', D, 'WO-30-0001 · Gemeente'], ['k2', D, 'WO-30-0002 · BAM']], 'beide klussen te kiezen');
  assert.deepEqual(per('open'), ['1 plek open']);
  assert.deepEqual(per('check'), ['Jan: VCA']);
  assert.deepEqual(per('wb').sort(), ['1 werkbon nog maken', '1 werkbon verouderd'].sort());
  assert.deepEqual(per('vr'), ['Maaien']);
  assert.deepEqual(per('info'), ['Geen besteller ingevuld']);
  assert.deepEqual(plain(res.dagen), [{ datum: D, klussen: 2, mensen: 2 }]);
  assert.ok(vraag.some(u => u.startsWith('/api/planning/overzicht/signalen?van=' + D)));
});

test('overzicht volgt de vestigingkeuze in de header; dubbel geboekt kijkt over vestigingen heen', async () => {
  const D = '2030-03-05';
  const job = (id, start, eind, inzetten, extra = {}) => ({ id, datum: D, startDatum: D, eindDatum: D, startTijd: start, eindTijd: eind, inzetten, materieelInzetten: [], ...extra });
  const orders = [
    { id: 'w1', vestigingId: 'v1', nummer: 'WO-30-0001', klantId: 1, klant: 'Gemeente', isOptie: false, klussen: [job('k1', '07:00:00', '15:00:00',
      [{ datum: D, medewerkerId: 'm1', medewerker: 'Jan', werkbon: { nummer: 'WB1', status: 'uitgereikt' } }, { datum: D, medewerkerId: 'm2', medewerker: 'Piet' }],
      { behoeften: [{ aantal: 3, soort: 'mens' }] })] },
    { id: 'w2', vestigingId: 'v2', nummer: 'WO-30-0002', klantId: 2, klant: 'BAM', isOptie: false, klussen: [job('k2', '10:00:00', '12:00:00',
      [{ datum: D, medewerkerId: 'm1', medewerker: 'Jan', werkbon: { nummer: 'WB2', status: 'uitgereikt', gewijzigdNaUitgifte: true } }])] }
  ];
  const antwoorden = {
    '/api/planning/werkopdrachten/form-referenties': { klanten: [], materieelTypes: [], materieel: [], artikelen: [] },
    '/api/planning/medewerkers': [{ id: 'm1', naam: 'Jan', actief: true, skills: [{ naam: 'VCA', geldigTot: '2030-01-01' }] }, { id: 'm2', naam: 'Piet', actief: true, skills: [] }],
    '/api/planning/planbord/beschikbaarheid': { afwezigheden: [{ id: 'a1', soort: 'mw', wie: 'm2', type: 'Ziek', van: D, tot: D, hele: true }], materieel: [] },
    '/api/planning/overzicht/signalen': { werkvoorraad: [{ id: 'w9', nummer: 'WO-30-0009', klant: 'Utrecht', kop: 'Maaien', prioriteit: 'normaal' }],
      info: [{ werkopdrachtId: 'w2', nummer: 'WO-30-0002', klant: 'BAM', klantId: 2, kop: '', startDatum: D, geenBesteller: true, adresOnvolledig: false }] }
  };
  const vraag = [];
  const request = async url => { vraag.push(url); return url.startsWith('/api/planning/planbord?') ? orders : antwoorden[url.split('?')[0]]; };
  window.VsvkVestiging = { get: () => 'v1', lijst: () => [{ id: 'v1', naam: 'Berkel' }, { id: 'v2', naam: 'Rotterdam' }] };
  try {
    const res = await window.VsvkPlanbord.overzicht({ request, van: D, tot: D });
    const per = g => plain(res.taken.filter(t => t.groep === g).map(t => t.tekst));
    assert.deepEqual(plain(res.dagen), [{ datum: D, klussen: 1, mensen: 2 }], 'alleen de klus van Berkel');
    assert.ok(per('fout').includes('Jan staat dubbel geboekt'), 'conflict met de klus in Rotterdam blijft zichtbaar');
    assert.deepEqual(per('wb'), ['1 werkbon nog maken'], 'werkbon van Rotterdam telt niet mee');
  } finally { delete window.VsvkVestiging; }
});

test('mensenlijst: niet declarabele medewerker komt niet terug via zijn inhuurrij in loondienst', () => {
  const inhuur = [{ id: 'h1', naam: 'Edwin Erkens', lev: 'VSVK Pijnacker B.V.', contract: 'loondienst' }, { id: 'h2', naam: 'Anna', lev: 'VSVK', contract: 'loondienst' }];
  m.data.nietDeclarabel = new Set(['edwin erkens']);
  try {
    const r = m.mensenPool('loondienst,', [], inhuur);
    assert.deepEqual(plain([...r.intern, ...r.extern].map(x => x.id)), ['h2'], 'Edwin staat als medewerker op niet declarabel');
  } finally { m.data.nietDeclarabel = new Set(); }
});

test('mensenlijst: schakelaars loondienst, zzp en extern inhuur los aan en uit', () => {
  const mw = [{ id: 'm1', naam: 'Jan' }];
  const inhuur = [{ id: 'h1', naam: 'Henk', lev: 'Henk BV', contract: 'zzp' }, { id: 'h2', naam: 'Anna', lev: 'VSVK', contract: 'loondienst' },
    { id: 'h3', naam: 'Bert', lev: 'Bureau', contract: 'extern' }, { id: 'h4', naam: 'jan', lev: 'VSVK', contract: 'loondienst' }];
  const ids = soort => { const r = m.mensenPool(soort, mw, inhuur); return [...r.intern, ...r.extern].map(x => x.id); };
  assert.deepEqual(plain(ids('loondienst,zzp,')), ['m1', 'h2', 'h1'], 'h4 is dezelfde Jan als medewerker: telt één keer');
  assert.deepEqual(plain(ids('loondienst,')), ['m1', 'h2']);
  assert.deepEqual(plain(ids('zzp,')), ['h1']);
  assert.deepEqual(plain(ids('extern,')), ['h3']);
  assert.deepEqual(plain(ids('loondienst,extern,')), ['m1', 'h2', 'h3']);
  assert.deepEqual(plain(ids('loondienst,zzp,extern,')), ['m1', 'h2', 'h3', 'h1'], 'lijst per bron op naam; de volgorde op het bord regelt mensenVolgorde');
  assert.deepEqual(plain(ids('-')), [], 'alles uit');
  assert.deepEqual(plain(ids(null)), ['m1', 'h2', 'h1'], 'standaard: loondienst + zzp');
  // oude bewaarde keuzes
  assert.deepEqual(plain(ids('intern')), ['m1', 'h2']);
  assert.deepEqual(plain(ids('alles')), ['m1', 'h2', 'h1']);
  assert.deepEqual(plain(ids('planbaar')), ['m1', 'h2', 'h1']);
  assert.deepEqual(plain(ids('extern')), ['m1', 'h2', 'h1'], 'oude keuze extern (zzp + extern) = standaard');
  assert.deepEqual(plain(ids('externinhuur')), ['h3']);
  assert.deepEqual(plain(ids('zzp')), ['h1']);
});

test('mensenkeuze bewaren: altijd met komma, niets gekozen = -', () => {
  assert.equal(m.mensenWaarde(['zzp', 'loondienst']), 'loondienst,zzp,');
  assert.equal(m.mensenWaarde(['extern']), 'extern,');
  assert.equal(m.mensenWaarde([]), '-');
  assert.deepEqual(plain(m.mensenSelectie(m.mensenWaarde(['extern']))), ['extern']);
});

test('mensenvolgorde: loondienst op naam door elkaar, dan zzp, dan extern', () => {
  const mw = [{ id: 'm1', naam: 'Kees' }, { id: 'm2', naam: 'Bas' }];
  const inhuur = [{ id: 'h1', naam: 'Zoe', contract: 'zzp' }, { id: 'h2', naam: 'Anna', contract: 'loondienst' }, { id: 'h3', naam: 'Ali', contract: 'extern' }, { id: 'h4', naam: 'Ab', contract: 'zzp' }];
  const volgorde = m.mensenVolgorde(mw, inhuur).map(r => r.soort + ':' + r.x.naam);
  assert.deepEqual(plain(volgorde), ['ih:Anna', 'mw:Bas', 'mw:Kees', 'ih:Ab', 'ih:Zoe', 'ih:Ali']);
});

test('inhuurmedewerker op een klus slepen maakt een inzet met inhuurmedewerkerId', () => {
  const job = { datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:30:00', inzetten: [] };
  assert.equal(m.inhuurInzet(job, { datum: '2026-12-01' }, 'h1'), '');
  assert.deepEqual(plain(job.inzetten), [{ datum: '2026-12-01', medewerkerId: null, inhuurmedewerkerId: 'h1', startTijd: '07:00:00', eindTijd: '15:30:00', werkbon: null, behoefte: null }]);
  assert.match(m.inhuurInzet(job, { datum: '2026-12-01' }, 'h1'), /staat al op deze klus/);
  assert.equal(job.inzetten.length, 1);
});

test('planbord: inhuurregels tonen de inhuurlijst plus wie al op een klus staat, zonder dubbelen', () => {
  const ihPool = [{ id: 'h2', naam: 'Piet', lev: 'B' }, { id: 'h1', naam: 'Henk', lev: 'A' }];
  const klussen = [{ inhuur: [{ id: 'h1', naam: 'Henk', lev: 'A' }, { id: 'h9', naam: 'Oud', lev: 'C' }] }];
  assert.deepEqual(plain(m.inhuurRijen(ihPool, klussen).map(x => x.id)), ['h1', 'h9', 'h2']);
});

test('hoverkaart inhuur: vaardigheden en telefoon, anders het nummer van de leverancier', () => {
  m.data.ihPool = [
    { id: 'h1', naam: 'Abdi M.', lev: 'TCN', telefoon: '0612345678', telLev: false, functies: ['Grondwerker', 'Verkeersregelaar'] },
    { id: 'h2', naam: 'Abby M.', lev: 'JDA', telefoon: '010-1234567', telLev: true, functies: [], contract: 'loondienst' },
    { id: 'h3', naam: '<b>X</b>', lev: 'WHA', telefoon: null, telLev: false, functies: ['<i>'] }
  ];
  const eigen = m.hkIhHTML('h1');
  assert.match(eigen, /Abdi M\./);
  assert.match(eigen, /Extern inhuur · TCN/);
  assert.match(eigen, /0612345678/);
  assert.doesNotMatch(eigen, /leverancier/);
  assert.match(eigen, /<h4>Vaardigheden<\/h4>/);
  assert.match(eigen, /<span class="chip">Grondwerker<\/span><span class="chip">Verkeersregelaar<\/span>/);

  const viaLev = m.hkIhHTML('h2');
  assert.match(viaLev, /<small>Loondienst · JDA<\/small>/, 'contracttype i.p.v. "Inhuur"');
  assert.match(viaLev, /010-1234567/);
  assert.match(viaLev, /algemeen nummer JDA/);
  assert.doesNotMatch(viaLev, /Vaardigheden/);

  const leeg = m.hkIhHTML('h3');
  assert.doesNotMatch(leeg, /📞/);
  assert.doesNotMatch(leeg, /<b>X<\/b>|<i>/, 'namen en functies worden ontsmet');
  assert.equal(m.hkIhHTML('onbekend'), '');
  m.data.ihPool = [];
});

test('afwezigheid van een inhuurmedewerker blokkeert ook op het planbord', () => {
  const oud = m.data.afwLijst;
  m.data.ihPool = [{ id: 'h1', naam: 'Abdi M.', lev: 'TCN', functies: [] }];
  m.data.afwLijst = [{ id: 'a9', soort: 'mw', wie: 'h1', type: 'Ziek', van: '2000-01-01', tot: '2999-12-31', hele: true, opm: '' }];
  try {
    assert.match(m.hkIhHTML('h1'), /Afwezig · Ziek/);
    assert.doesNotMatch(m.hkIhHTML('h1'), /Beschikbaar/);
  } finally { m.data.afwLijst = oud; m.data.ihPool = []; }
});

test('inhuur vult een behoefte volledig als hij de functie bezit, anders met een aanduiding', () => {
  m.data.ihPool = [
    { id: 'h1', naam: 'Abdi M.', lev: 'TCN', functies: ['Verkeersregelaar', 'Grondwerker'] },
    { id: 'h2', naam: 'Abby M.', lev: 'JDA', functies: ['Monteur E&M'] },
    { id: 'h3', naam: 'Leeg', lev: 'WHA', functies: [] }
  ];
  const opdracht = {
    id: 'w2', nummer: 'WO-2', klantId: 1, klant: 'Gemeente', kleur: '#000', korteWerkomschrijving: 'x', isOptie: false,
    klussen: [{ id: 'k9', datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:00:00', benodigdeMedewerkers: 3,
      behoeften: [{ aantal: 1, rol: 'Grondwerker', soort: 'mens' }, { aantal: 1, rol: 'Verkeersregelaar', soort: 'mens' }, { aantal: 1, rol: 'Voorman', soort: 'mens' }],
      inzetten: [
        { datum: '2026-12-01', inhuurmedewerkerId: 'h2', inhuurmedewerker: 'Abby M.' },
        { datum: '2026-12-01', inhuurmedewerkerId: 'h1', inhuurmedewerker: 'Abdi M.' },
        { datum: '2026-12-01', inhuurmedewerkerId: 'h3', inhuurmedewerker: 'Leeg' }],
      materieelInzetten: [] }]
  };
  const [k] = m.maakKlussen([opdracht]);
  const v = m.vulling(k);
  const regels = v.mensen.map(x => ({ rol: x.line.rol, ids: [...x.ids], afw: [...x.afw] }));
  // h1 heeft Grondwerker én Verkeersregelaar: volledige match op één van beide
  const volledig = regels.filter(r => r.ids.includes('ext:h1'));
  assert.equal(volledig.length, 1);
  assert.equal(volledig[0].afw.length, 0);
  // h2 en h3 hebben de gevraagde functies niet: ze vullen een plek, maar met aanduiding
  for (const id of ['ext:h2', 'ext:h3']) {
    const r = regels.find(x => x.ids.includes(id));
    assert.ok(r, id + ' staat op een regel');
    assert.ok(r.afw.includes(id), id + ' is gemarkeerd als afwijkend');
  }
  assert.equal(v.open, 0);
  assert.equal(v.afwijkend, 2);
  const regelH2 = v.mensen.find(x => x.ids.includes('ext:h2'));
  assert.match(m.redenMw('ext:h2', regelH2.line, '2026-12-01'), /functies Monteur E&M, gevraagd: (Grondwerker|Verkeersregelaar|Voorman)/);
  const regelH3 = v.mensen.find(x => x.ids.includes('ext:h3'));
  assert.match(m.redenMw('ext:h3', regelH3.line, '2026-12-01'), /geen functies bekend \(inhuur\), gevraagd:/);
  assert.match(m.redenMw('ext:h1', { rol: 'Grondwerker', skill: 'VCA' }, '2026-12-01'), /VCA niet bekend \(inhuur\)/);
  m.data.ihPool = [];
});

test('klusvenster: een voorstel voor inhuur komt als inhuurmedewerker op de klus, eigen mensen als medewerker', () => {
  const people = [];
  assert.equal(m.kwPersoonVanVoorstel(people, { id: 'h1', inhuur: true }), true);
  assert.equal(m.kwPersoonVanVoorstel(people, { id: 'm1' }), true);
  assert.equal(m.kwPersoonVanVoorstel(people, { id: 'h1', inhuur: true }), false, 'niet dubbel');
  assert.deepEqual(plain(people.map(p => [p.medewerkerId, p.inhuurmedewerkerId])), [[null, 'h1'], ['m1', null]]);
});

test('inhuur van een klus halen verwijdert alleen die inzet op die dag', () => {
  const job = { datum: '2026-12-01', inzetten: [
    { datum: '2026-12-01', inhuurmedewerkerId: 'h1' }, { datum: '2026-12-02', inhuurmedewerkerId: 'h1' },
    { datum: '2026-12-01', medewerkerId: 'm1' }] };
  assert.equal(m.inhuurWeg(job, { datum: '2026-12-01' }, 'h1'), '');
  assert.deepEqual(plain(job.inzetten.map(x => x.inhuurmedewerkerId || x.medewerkerId)), ['h1', 'm1']);
  assert.match(m.inhuurWeg(job, { datum: '2026-12-01' }, 'h1'), /bestaat niet meer/);
});

test('vak: wat bewust op een behoefteregel is gezet, komt in dat vak (met aanduiding als het niet past)', () => {
  m.data.mat = [{ id: 't1', naam: 'HW-01', categorieId: 'c1' }, { id: 't2', naam: 'AH-03', categorieId: 'c2' }];
  m.data.types = [{ id: 'c1', naam: 'Hoogwerker' }, { id: 'c2', naam: 'Aanhanger' }, { id: 'c3', naam: 'Bakwagen' }];
  m.data.ihPool = [{ id: 'h1', naam: 'Abdi', functies: ['Verkeersregelaar'] }];
  const regels = [{ aantal: 1, soort: 'materieel', materieelCategorieId: 'c1' }, { aantal: 1, soort: 'materieel', materieelCategorieId: 'c2' },
    { aantal: 1, soort: 'materieel', materieelCategorieId: 'c3' }, { aantal: 1, rol: 'Verkeersregelaar', soort: 'mens' }, { aantal: 1, rol: 'Grondwerker', soort: 'mens' }];
  const bakwagen = m.regelSleutel(regels[2]), grondwerker = m.regelSleutel(regels[4]);
  assert.equal(bakwagen, 'materieel|||||c3');
  assert.equal(grondwerker, 'mens|grondwerker||||');
  const opdracht = { id: 'w3', nummer: 'WO-3', klantId: 1, klant: 'K', kleur: '#000', isOptie: false, klussen: [{
    id: 'k3', datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:00:00', behoeften: regels,
    inzetten: [{ datum: '2026-12-01', inhuurmedewerkerId: 'h1', inhuurmedewerker: 'Abdi', behoefte: grondwerker }],
    materieelInzetten: [{ datum: '2026-12-01', materieelId: 't1' }, { datum: '2026-12-01', materieelId: 't2', behoefte: bakwagen }] }] };
  const [k] = m.maakKlussen([opdracht]);
  const v = m.vulling(k);
  const mat = v.materieel.map(x => ({ cat: x.line.materieelCategorieId, ids: [...x.ids], afw: [...x.afw] }));
  assert.deepEqual(plain(mat), [{ cat: 'c1', ids: ['t1'], afw: [] }, { cat: 'c2', ids: [], afw: [] }, { cat: 'c3', ids: ['t2'], afw: ['t2'] }]);
  const mens = v.mensen.map(x => ({ rol: x.line.rol, ids: [...x.ids], afw: [...x.afw] }));
  assert.deepEqual(plain(mens), [{ rol: 'Verkeersregelaar', ids: [], afw: [] }, { rol: 'Grondwerker', ids: ['ext:h1'], afw: ['ext:h1'] }]);
  m.data.mat = []; m.data.types = []; m.data.ihPool = [];
});

test('vak: iets dat al op de klus staat kan naar een ander vak, alleen op die dag', () => {
  const job = { datum: '2026-12-01', inzetten: [{ datum: '2026-12-01', inhuurmedewerkerId: 'h1' }, { datum: '2026-12-01', medewerkerId: 'm1' }],
    materieelInzetten: [{ datum: '2026-12-01', materieelId: 't2' }] };
  assert.equal(m.zetVak(job, { datum: '2026-12-01' }, 'mat', 't2', 'materieel|||||c3'), '');
  assert.equal(m.zetVak(job, { datum: '2026-12-01' }, 'ih', 'h1', 'mens|grondwerker||||'), '');
  assert.equal(m.zetVak(job, { datum: '2026-12-01' }, 'mw', 'm1', null), '');
  assert.deepEqual(plain([job.materieelInzetten[0].behoefte, job.inzetten[0].behoefte, job.inzetten[1].behoefte]), ['materieel|||||c3', 'mens|grondwerker||||', null]);
  assert.match(m.zetVak(job, { datum: '2026-12-01' }, 'mat', 'tX', 'x'), /bestaat niet meer/);
});

test('bediener: inhuur kan een materieelstuk bedienen en wordt losgekoppeld als hij van de klus gaat', () => {
  const item = { materieelId: 't1', medewerkerId: 'm1', inhuurmedewerkerId: null };
  m.bedienerZet(item, 'ext:h1');
  assert.deepEqual(plain([item.medewerkerId, item.inhuurmedewerkerId]), [null, 'h1']);
  m.bedienerZet(item, 'm2');
  assert.deepEqual(plain([item.medewerkerId, item.inhuurmedewerkerId]), ['m2', null]);
  m.bedienerZet(item, null);
  assert.deepEqual(plain([item.medewerkerId, item.inhuurmedewerkerId]), [null, null]);

  const [k] = m.maakKlussen([{ id: 'w4', klantId: 1, klant: 'K', klussen: [{ id: 'k4', datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:00:00',
    inzetten: [{ datum: '2026-12-01', inhuurmedewerkerId: 'h1' }], materieelInzetten: [{ datum: '2026-12-01', materieelId: 't1', inhuurmedewerkerId: 'h1' }] }] }]);
  assert.equal(k.materieel[0].mw, 'ext:h1');

  const job = { datum: '2026-12-01', inzetten: [{ datum: '2026-12-01', inhuurmedewerkerId: 'h1' }],
    materieelInzetten: [{ datum: '2026-12-01', materieelId: 't1', inhuurmedewerkerId: 'h1', medewerkerId: null }] };
  assert.equal(m.inhuurWeg(job, { datum: '2026-12-01' }, 'h1'), '');
  assert.equal(job.materieelInzetten[0].inhuurmedewerkerId, null);
});

test('datumknop: alle teksten van het jaar zijn bekend, zodat de breedte vast kan staan', () => {
  const dagen = m.datumLabels(2026, false), weken = m.datumLabels(2026, true);
  assert.equal(dagen.length, 365 * 3, 'elke dag zonder toevoeging, met "vandaag" en met "morgen"');
  assert.ok(dagen.includes(m.datumLabelHTML('2026-09-17', false, 'vandaag')));
  assert.match(m.datumLabelHTML('2026-12-07', false, 'morgen'), /Wk 50<\/span> Maandag 7 december <span>morgen<\/span>/);
  assert.ok(weken.length >= 52 && weken.length <= 54);
  assert.match(m.datumLabelHTML('2026-12-09', true), /Wk 50/);
});

test('inhuur heeft net als een eigen medewerker een eigen begin- en eindtijd', () => {
  const [k] = m.maakKlussen([{ id: 'w5', klantId: 1, klant: 'K', klussen: [{ id: 'k5', datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:30:00',
    inzetten: [{ datum: '2026-12-01', inhuurmedewerkerId: 'h1', startTijd: '09:00:00', eindTijd: '15:30:00' },
               { datum: '2026-12-01', inhuurmedewerkerId: 'h2', startTijd: '07:00:00', eindTijd: '15:30:00' }], materieelInzetten: [] }] }]);
  assert.equal(plain(k.tijden)['ext:h1'].start, 9);
  assert.equal(plain(k.tijden)['ext:h2'], undefined, 'gelijk aan de klus: geen eigen tijd');
  assert.equal(m.kVoor(k, 'ext:h1').start, 9);

  const job = { datum: '2026-12-01', startTijd: '07:00:00', eindTijd: '15:30:00',
    inzetten: [{ datum: '2026-12-01', inhuurmedewerkerId: 'h1', startTijd: '07:00:00', eindTijd: '15:30:00' }] };
  assert.equal(m.persoonTijd(job, { datum: '2026-12-01' }, 'ext:h1', '08:00:00', '14:00:00'), '');
  assert.deepEqual(plain([job.inzetten[0].startTijd, job.inzetten[0].eindTijd]), ['08:00:00', '14:00:00']);
  assert.match(m.persoonTijd(job, { datum: '2026-12-01' }, 'ext:h9', '08:00:00', '14:00:00'), /staat niet meer/);
});

test('hoverkaart materieel toont de standaardprijs (tariefafspraak) van het stuk', () => {
  m.data.mat = [{ id: 't1', naam: 'BW035 - Bakwagen', categorieId: 'c1', type: 'Bakwagen' }, { id: 't2', naam: 'BW099 - Bakwagen', categorieId: 'c1', type: 'Bakwagen' }];
  m.data.matInfo = new Map([['t1', { id: 't1', kenteken: 'VJJ-94-P', standaardTarief: { omschrijving: 'Bakwagen <i>', eenheid: 'uur', prijs: 20.95 } }], ['t2', { id: 't2' }]]);
  const kaart = m.hkMatHTML('t1');
  assert.match(kaart, /Standaardprijs/);
  assert.match(kaart, /€ 20,95 per uur/);
  assert.match(kaart, /Bakwagen &lt;i&gt;/, 'omschrijving wordt ontsmet');
  assert.match(m.hkMatHTML('t2'), /Geen standaardprijs/);
  m.data.mat = []; m.data.matInfo = new Map();
});

test('hoverkaart materieel: kop is kenteken en zoeknaam, kenteken niet dubbel', () => {
  m.data.mat = [{ id: 't1', naam: 'VJJ-94-P - Bakwagen', omschrijving: 'Bakwagen', categorieId: 'c1', type: 'Bakwagen' },
    { id: 't2', naam: 'Trilplaat', omschrijving: 'Trilplaat', type: 'Klein materieel' }];
  m.data.matInfo = new Map([['t1', { id: 't1', kenteken: 'VJJ-94-P', zoeknaam: 'BW035', standplaats: 'Pijnacker' }], ['t2', { id: 't2', zoeknaam: 'TP01' }]]);
  const kaart = m.hkMatHTML('t1');
  assert.match(kaart, /<b>VJJ-94-P · BW035<\/b>/);
  assert.equal((kaart.match(/VJJ-94-P/g) || []).length, 1, 'kenteken maar één keer');
  assert.match(kaart, /<small>Bakwagen · Bakwagen · Pijnacker<\/small>/);
  assert.match(m.hkMatHTML('t2'), /<b>TP01<\/b>/, 'zonder kenteken alleen de zoeknaam');
  m.data.mat = []; m.data.matInfo = new Map();
});

test('lijst links: geen tab Klanten meer; een bewaarde keuze "klanten" valt terug op Mensen', () => {
  assert.deepEqual(plain(m.POOL_TABS), ['medewerkers', 'materieel', 'materiaal', 'voorraad', 'ploegen']);
  assert.equal(m.poolKeuze('klanten'), 'medewerkers');
  assert.equal(m.poolKeuze('onzin'), 'medewerkers');
  assert.equal(m.poolKeuze('ploegen'), 'ploegen');
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/planbord-scherm.js'), 'utf8');
  assert.doesNotMatch(bron, /[Ss]leep een klant/);
  assert.doesNotMatch(bron, /data-drag="klant"/);
});

test('werkbon achteraf (spoed): een klus in het verleden blijft planbaar', () => {
  const k = { datum: '2020-01-06', start: 7, duur: 8, order: {} };
  assert.equal(m.klusStatus(k), 'voorbij');
  k.order.achteraf = true;
  assert.equal(m.klusStatus(k), 'gepland');
});

test('Specifiek maken: een regel voor een bepaalde medewerker heeft een eigen sleutel; bestaande sleutels blijven gelijk', () => {
  const basis = { soort: 'mens', rol: 'Grondwerker', skill: null };
  assert.equal(m.regelSleutel(basis), 'mens|grondwerker||||');
  assert.equal(m.regelSleutel({ ...basis, medewerkerId: 'mw1' }), 'mens|grondwerker|||||mw:mw1');
});

test('specifiek gekozen medewerker die niet in de medewerkerslijst staat: naam uit de inzet en geen ⚠', () => {
  const k = { id: 'k9', datum: '2030-01-07', start: 7, duur: 8, medewerkers: ['onbekend-id'], inhuur: [], materieel: [], pins: new Map([['mw:onbekend-id', 'mens|grondwerker|||||mw:onbekend-id']]), order: {},
    job: { behoeften: [{ aantal: 1, rol: 'Grondwerker', soort: 'mens', medewerkerId: 'onbekend-id' }] } };
  const v = m.vulling(k);
  const regel = (v.mensen || v.mres || v.regels || [])[0] || v[0];
  assert.ok(regel, 'vulling geeft regels terug');
  assert.deepEqual(plain(regel.ids), ['onbekend-id']);
  assert.deepEqual(plain(regel.afw), [], 'past: het is precies de gevraagde medewerker');
});

test('materieelkaartje: kenteken, zoeknaam eronder, omschrijving gekleurd naar beschikbaarheid', () => {
  const t = { kenteken: '16-WKB-8', zoeknaam: 'SCHAFT02', omschrijving: 'Bakwagen met kraan' };
  assert.deepEqual(plain(m.matKaart(t, { cls: 'st-besch' })), { titel: '16-WKB-8', zoek: 'SCHAFT02', beschr: 'Bakwagen met kraan', vrij: true });
  assert.equal(m.matKaart(t, { cls: 'st-gepland' }).vrij, false, 'in gebruik = niet beschikbaar');
  assert.equal(m.matKaart(t, { cls: 'st-afw' }).vrij, false);
  assert.deepEqual(plain(m.matKaart({ kenteken: '', zoeknaam: 'HW-01', omschrijving: 'Hoogwerker' }, { cls: 'st-besch' })), { titel: 'HW-01', zoek: '', beschr: 'Hoogwerker', vrij: true }, 'zonder kenteken: zoeknaam als titel, niet dubbel');
  assert.equal(m.matKaart({ kenteken: 'AB-12', zoeknaam: 'AB-12', omschrijving: 'Aanhanger' }, { cls: 'st-besch' }).zoek, '', 'zoeknaam gelijk aan kenteken niet herhalen');
});

test('slepen op een klus mag pas als die klus open is gezet, tenzij de instelling vrij slepen aan staat', () => {
  const oud = m.data.vrijSlepen;
  try {
    m.data.vrijSlepen = false;
    assert.equal(m.sleepDicht('k1'), true, 'standaard dicht');
    m.sleepOpenZet('k1');
    assert.equal(m.sleepDicht('k1'), false, 'open gezette klus');
    assert.equal(m.sleepDicht('k2'), true, 'andere klussen blijven dicht');
    m.sleepOpenZet('k2');
    assert.equal(m.sleepDicht('k1'), true, 'maar één klus tegelijk open');
    m.sleepOpenZet('k2');
    assert.equal(m.sleepDicht('k2'), true, 'nogmaals klikken zet hem weer dicht');
    m.data.vrijSlepen = true;
    assert.equal(m.sleepDicht('k1'), false, 'instelling: altijd vrij slepen');
  } finally { m.data.vrijSlepen = oud; }
});

test('magazijnlijst: per dag materiaal opgeteld (werkopdracht één keer per dag), materieel en per klus', () => {
  const oudArt = m.data.artikelen;
  m.data.artikelen = [{ id: 'a1', naam: 'Zand', eenheid: 'm3' }];
  try {
    const orderA = { id: 'w1', nummer: 'WO-1', klant: 'Gemeente', klussen: [], materialen: [{ artikelId: 'a1', aantal: 2 }, { omschrijving: 'Kabelgoot', aantal: 3, eenheid: 'st' }] };
    const orderB = { id: 'w2', nummer: 'WO-2', klant: 'BAM', klussen: [], materialen: [{ artikelId: 'a1', aantal: 1.5 }] };
    const k = (id, order, datum, start, materieel) => ({ id, werkId: order.id, order, datum, klant: order.klant, start, titel: '', materieel });
    const ks = [k('k1', orderA, 'D1', 7, [{ id: 't1', naam: 'Trilplaat' }]), k('k2', orderA, 'D1', 9, []), k('k3', orderB, 'D1', 6, [{ id: 't1', naam: 'Trilplaat' }]), k('k4', orderB, 'D2', 6, [])];
    const lijst = plain(m.magazijnLijst(ks, ['D1', 'D2']));
    assert.deepEqual(lijst[0].materiaal, [{ naam: 'Kabelgoot', eenheid: 'st', aantal: 3 }, { naam: 'Zand', eenheid: 'm3', aantal: 3.5 }]);
    assert.deepEqual(lijst[0].materieel, [{ naam: 'Trilplaat', klussen: ['BAM', 'Gemeente'] }]);
    assert.deepEqual(lijst[0].perKlus.map(r => r.klant), ['BAM', 'Gemeente'], 'k2 heeft niets meer: materiaal telde al bij k1');
    assert.deepEqual(lijst[1].materiaal, [{ naam: 'Zand', eenheid: 'm3', aantal: 1.5 }]);
  } finally { m.data.artikelen = oudArt; }
});

test('klus bewust 0/0 mensen met materieel hoort niet bij Te plannen (zonderPloeg)', () => {
  const mk = (n, mat) => ({ id: 'z', datum: '2026-12-02', startTijd: '07:00:00', eindTijd: '15:00:00', benodigdeMedewerkers: n, inzetten: [], materieelInzetten: mat });
  const maak = k => m.maakKlussen([{ id: 'w', klussen: [k] }])[0];
  const alleen = maak(mk(0, [{ datum: '2026-12-02', materieelId: 'x1', materieel: 'Aanhangwagen' }]));
  assert.equal(m.zonderPloeg(alleen, m.vulling(alleen)), true, 'alleen materieel');
  const leeg = maak(mk(0, []));
  assert.equal(m.zonderPloeg(leeg, m.vulling(leeg)), false, 'niets nodig blijft te plannen');
  const mensen = maak(mk(1, [{ datum: '2026-12-02', materieelId: 'x1', materieel: 'Aanhangwagen' }]));
  assert.equal(m.zonderPloeg(mensen, m.vulling(mensen)), false, 'mensen nodig, nog niemand ingepland');
  const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/planbord-scherm.js'), 'utf8');
  assert.equal((bron.match(/!zonderPloeg\(k, v\)/g) || []).length, 3, 'dag, week en teller gebruiken dezelfde regel');
});

test('klusvenster opslaan en herberekenen sturen tijden als uu:mm:ss', () => {
  const m = window.VsvkPlanbord.model;
  const venster = { klusId: 'k1', werkopdrachtId: 'w1', datumOpLocatie: '2031-03-05',
    werkopdracht: { klantId: 7, kleur: '#2f6fb5', startOpLocatie: '07:00:00', eindOpLocatie: '16:00:00' },
    klus: { startTijd: '07:30:00', eindTijd: '15:45:00', inzetten: [{ id: 'i1', medewerkerId: 'm1', startTijd: '08:00:00', eindTijd: '12:00:00' }, { id: 'i2', medewerkerId: 'm2' }] } };
  const draft = m.vensterConcept(venster); draft.color = '#2f8a5b';
  const body = m.windowWrite({ draft, data: venster });
  assert.equal(body.startOpLocatie, '07:30:00'); assert.equal(body.eindOpLocatie, '15:45:00'); assert.equal(body.kleur, '#2f8a5b');
  assert.deepEqual(body.medewerkers.map(p => [p.startTijd, p.eindTijd]), [['08:00:00', '12:00:00'], [null, null]]);
  const her = m.herberekenWrite(draft);
  assert.equal(her.startOpLocatie, '07:30:00'); assert.equal(her.eindOpLocatie, '15:45:00');
  assert.equal(m.windowWrite({ draft: { ...draft, start: '', end: '' }, data: venster }).startOpLocatie, null);
});

test('alleen via Werkbonnen › Koppelen opent de klus zonder slotje', () => {
  const lees = naam => fs.readFileSync(path.join(__dirname, '../apps/planning/' + naam), 'utf8');
  assert.match(lees('werkbonnen-scherm.js'), /navigate\('Planbord', \{ date: d\.d, klus: d\.k, klusOpen: true \}\)/);
  assert.match(lees('planning.js'), /klusOpen: options\.klusOpen === true/);
  assert.doesNotMatch(lees('planning-pages.js'), /klusOpen/, 'vanuit Overzicht blijft het slotje gelden');
});

test('overzicht: dubbel geboekte inhuurmedewerker, met eigen tijden en nachtdienst', async () => {
  const D = '2030-03-05', E = '2030-03-06';
  const job = (id, datum, start, eind, inzet = {}) => ({ id, datum, startTijd: start, eindTijd: eind, materieelInzetten: [], behoeften: [{ aantal: 1, soort: 'mens' }],
    inzetten: [{ datum, inhuurmedewerkerId: 'i1', inhuurmedewerker: 'Ali', werkbon: { nummer: id, status: 'uitgereikt' }, ...inzet }] });
  const fouten = async (a, b) => {
    const orders = [['w1', 'Gemeente', a], ['w2', 'BAM', b]].map(([id, klant, klus]) => ({ id, nummer: id, klantId: 1, klant, klussen: [klus] }));
    const request = async url => url.startsWith('/api/planning/planbord?') ? orders : url.includes('form-referenties') ? { materieel: [] } : url.includes('beschikbaarheid') ? { afwezigheden: [], materieel: [] } : url.includes('medewerkers') ? [] : null;
    return plain((await window.VsvkPlanbord.overzicht({ request, van: D, tot: E })).taken.filter(t => t.groep === 'fout').map(t => [t.tekst, t.sub.startsWith('ook op BAM')]));
  };
  const melding = [['Ali (inhuur) staat dubbel geboekt', true]];
  assert.deepEqual(await fouten(job('k1', D, '07:00:00', '15:00:00'), job('k2', D, '10:00:00', '12:00:00')), melding, 'één melding per conflict');
  assert.deepEqual(await fouten(job('k1', D, '07:00:00', '10:00:00'), job('k2', D, '10:00:00', '12:00:00')), [], 'aansluitend is niet dubbel');
  assert.deepEqual(await fouten(job('k1', D, '07:00:00', '15:00:00', { startTijd: '07:00:00', eindTijd: '09:00:00' }), job('k2', D, '10:00:00', '12:00:00')), [], 'eigen kortere tijd telt');
  assert.deepEqual(await fouten(job('k1', D, '22:00:00', '06:00:00'), job('k2', E, '05:00:00', '12:00:00')), melding, 'nachtdienst loopt door in de volgende dag');
});

test('ploeg met inhuur: herkend uit de API, terug zonder voorvoegsel, en mee op de klus', () => {
  const p = plain(m.ploegIn({ id: 'p1', naam: 'Gemengd', leden: ['h1', 'm1'], materieel: [{ materieelId: 'x5', medewerkerId: 'h1' }, { materieelId: 'x6', medewerkerId: 'm1' }],
    personen: [{ id: 'h1', naam: 'Leo Loondienst', inhuur: true }, { id: 'm1', naam: 'Anna', inhuur: false }] }));
  assert.deepEqual(p.leden, ['ext:h1', 'm1']);
  assert.deepEqual(p.materieel.map(x => x.medewerkerId), ['ext:h1', 'm1']);
  assert.deepEqual(plain(m.ploegBody(p)), { naam: 'Gemengd', leden: ['h1', 'm1'], materieel: [{ materieelId: 'x5', medewerkerId: 'h1' }, { materieelId: 'x6', medewerkerId: 'm1' }] });

  const bezet = { ...order, id: 'w3', klussen: [{ id: 'k8', datum: '2026-12-01', startTijd: '12:00:00', eindTijd: '14:00:00', inzetten: [{ datum: '2026-12-01', inhuurmedewerkerId: 'h1' }], materieelInzetten: [] }] };
  const klussen = m.maakKlussen([order, bezet]), k1 = klussen.find(x => x.id === 'k1');
  const v = plain(m.ploegVoorstel(p, k1, klussen.filter(x => x.datum === '2026-12-01'), () => ''));
  assert.deepEqual(v.nieuw, ['ext:h1']);
  assert.deepEqual(v.al, ['m1']);
  assert.deepEqual(v.waar, ['Leo Loondienst dubbel geboekt']);
  assert.deepEqual(plain(m.ploegVoorstel(p, k1, [], id => id === 'ext:h1' ? 'afwezig' : '')).niet, ['Leo Loondienst (afwezig)']);
});
