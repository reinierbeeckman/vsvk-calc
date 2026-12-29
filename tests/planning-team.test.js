'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* Minimale container: het teamscherm rendert met innerHTML en event delegation, net als het prototype. */
function setup(permissions) {
  const handlers = {};
  const app = { innerHTML: '', querySelector: () => null };
  const layer = { innerHTML: '', firstChild: null, querySelector: () => null, contains: () => false };
  const container = {
    _html: '', addEventListener: (name, fn) => { handlers[name] = fn; },
    set innerHTML(v) { this._html = v; app.innerHTML = ''; },
    get innerHTML() { return this._html; },
    querySelector: sel => sel === '[data-team-app]' ? app : sel === '[data-team-layer]' ? layer : null,
    contains: () => true
  };
  const window = { VsvkLoading: { begin: () => () => {} } };
  const document = { addEventListener() {}, removeEventListener() {}, getElementById: () => null, activeElement: null };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/planning/team-scherm.js'), 'utf8'),
    { window, document, console, Date, Math, JSON, Promise, setTimeout, clearTimeout, Map, Set });
  const datums = Array.from({ length: 28 }, (_, i) => { const d = new Date(2026, 10, 23 + i); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  const data = {
    signalen: { nuAfwezig: 1, ziek: 1, botstMetPlanning: 1, certVerlopen: 1, certBinnenkort: 2, signaalDagen: 60,
      botsingen: [{ afwezigheidId: 'a1', medewerkerId: 'm1', wie: 'Jan', soort: 'mw', type: 'Verlof', kleur: 'afw-verlof', periode: '23-11-2026', klussen: [{ id: 'k1', datum: '2026-11-23', klant: 'Gemeente' }] }] },
    rooster: {
      dagen: datums.map((datum, i) => ({ datum, weekend: i % 7 > 4, vandaag: false, week: 48 + Math.floor(i / 7) })),
      medewerkers: [{ id: 'm1', naam: 'Jan', sub: 'Grondwerker', signaal: { st: 'verlopen', tekst: 'VCA verlopen' },
        cellen: { '2026-11-23': { afwezigheid: { id: 'a1', type: 'Verlof', kort: 'V', kleur: 'afw-verlof', deel: false }, dag: true, nacht: false, botsing: true, tooltip: ['Verlof'] } } },
        { id: 'z1', naam: 'Piet Zzp', sub: 'Machinist · zzp', contract: 'zzp', opPlanbord: false, signaal: null, cellen: {} }],
      materieel: [{ id: 'x1', naam: 'K01 · Kraanwagen', sub: 'Kranen', signaal: null, cellen: { '2026-11-24': { afwezigheid: null, dag: false, nacht: true, botsing: false, tooltip: [] } } }]
    },
    certificaten: { aandachtspunten: [{ soort: 'mw', id: 'm1', wie: 'Jan', wat: 'VCA', vervaldatum: '2026-11-01', status: 'verlopen', dagenTot: -22, klussenNaVerval: 2 }],
      skills: ['VCA', 'BHV'], rijen: [{ id: 'm1', naam: 'Jan', cellen: { VCA: { heeft: true, geldigTot: '2026-11-01', status: 'verlopen' }, BHV: { heeft: true, geldigTot: null, status: 'geen' } } }],
      keuringen: [{ id: 'x1', code: 'K01', naam: 'Kraanwagen', type: 'Kranen', keuringTot: '2027-01-10', status: 'verloopt binnenkort' }], signaalDagen: 60, version: 3 }
  };
  const urls = [];
  const request = async url => {
    urls.push(url);
    if (url === '/api/team/signalen') return data.signalen;
    if (url.startsWith('/api/team/rooster')) return data.rooster;
    if (url === '/api/team/certificaten') return data.certificaten;
    throw new Error('onverwacht: ' + url);
  };
  return { window, container, app, request, urls, handlers, open: () => window.VsvkTeam.open({ container, request, permissions }) };
}
const alles = { canViewTeamAfwezigheid: true, canEditTeamAfwezigheid: true, canEditTeamInhuur: true, canViewTeamReden: true, canViewTeamCertificaten: true, canEditTeamCertificaten: true };
const count = (html, re) => (html.match(re) || []).length;

test('team toont tegels, botsingen en het raster zoals in het prototype', async () => {
  const t = setup(alles); await t.open();
  const html = t.app.innerHTML;
  for (const label of ['Nu afwezig', 'Ziek', 'Botst met planning', 'Verlopen', 'Verloopt ≤ 60 dagen'])
    assert.ok(html.includes('<small>' + label + '</small>'), label);
  assert.match(html, /class="tile attn"[^>]*><small>Ziek/);
  assert.match(html, /class="tile alert"[^>]*><small>Botst met planning/);
  assert.match(html, /<h2>Botst met de planning<\/h2>/);
  assert.match(html, /data-act="oplossen" data-id="a1">Vervanging regelen/);
  assert.match(html, /role="tab" data-act="teamview" data-v="afw" aria-selected="true"/);
  assert.equal(count(html, /<td class="tc /g), 56);
  assert.match(html, /class="tc[^"]*clash" data-cell="mw\|m1\|2026-11-23" data-afw="a1"/);
  assert.match(html, /<span class="ab " style="--kc:var\(--afw-verlof\)">V<\/span><i class="dn dag"><\/i>/);
  assert.match(html, /data-cell="mat\|x1\|2026-11-24"[^>]*><i class="dn nacht"><\/i>/);
  assert.match(html, /<i class="sig verlopen" title="VCA verlopen"><\/i>Jan/);
  assert.match(html, /<tr class="sect"><th colspan="29">Materieel<\/th><\/tr>/);
  assert.match(html, /Week 48 · 23 nov – 29 nov/);
  assert.match(html, /class="tlegend"/);
  assert.match(html, /data-act="teamweek" data-n="-7"/);
  assert.ok(t.urls.some(u => u.startsWith('/api/team/rooster?van=') && u.endsWith('&dagen=28')));
  assert.doesNotMatch(html, /Loon per maand/);
});

test('certificatenweergave toont aandachtspunten, matrix en keuringen met prototype-statussen', async () => {
  const t = setup(alles); await t.open();
  const m = t.window.VsvkTeam.model;
  m.ui.view = 'cert';
  const html = m.teamHTML();
  assert.match(html, /<h2>Aandachtspunten<\/h2>/);
  assert.match(html, /data-setnum="signaalDagen" min="7" max="365" value="60"/);
  assert.match(html, /<span class="cd verlopen">verlopen<\/span>/);
  assert.match(html, /<span class="chip ws-open">2 klussen<\/span>/);
  assert.match(html, /<th class="c sk"><span>VCA<\/span><\/th><th class="c sk"><span>BHV<\/span><\/th>/);
  assert.match(html, /<span class="cd verlopen" title="VCA geldig tot 01-11-2026">01-11-26<\/span>/);
  assert.match(html, /<span class="cd geen" title="Geen vervaldatum">✓<\/span>/);
  assert.match(html, /<span class="cd binnenkort">verloopt snel<\/span>/);
  assert.match(html, /data-kaart="mat:x1">Bijwerken/);
  m.ui.view = 'afw';
});

test('zonder afwezigheidsrecht verdwijnt het tabblad en gaat het scherm naar certificaten', async () => {
  const t = setup({ canViewTeamAfwezigheid: false, canViewTeamCertificaten: true });
  await t.open();
  const html = t.app.innerHTML;
  assert.doesNotMatch(html, /Afwezigheid &amp; beschikbaarheid|Botst met de planning|Nu afwezig/);
  assert.match(html, /Certificaten &amp; keuringen/);
  assert.match(html, /<h2>Aandachtspunten<\/h2>/);
  assert.ok(!t.urls.some(u => u.startsWith('/api/team/rooster')));
  assert.match(html, /data-setnum="signaalDagen"[^>]*disabled/);
});

test('alleen-lezen: knoppen uit, geen vervanging regelen', async () => {
  const t = setup({ canViewTeamAfwezigheid: true, canEditTeamAfwezigheid: false, canViewTeamCertificaten: true, canEditTeamCertificaten: false });
  await t.open();
  const html = t.app.innerHTML;
  assert.match(html, /data-act="afwnieuw" disabled>\+ Afwezigheid/);
  assert.match(html, /data-act="ziekmelden" disabled>Ziekmelding/);
  assert.match(html, /data-act="matniet" disabled>\+ Onderhoud \/ verhuur/);
  assert.doesNotMatch(html, /Vervanging regelen/);
});

test('zonder enig teamrecht een melding', async () => {
  const t = setup({});
  await t.open();
  assert.match(t.container.innerHTML, /Je hebt geen rechten voor het tabblad Team/);
});

test('keuringsstatussen en perioden volgen het prototype', () => {
  const m = setup(alles).window.VsvkTeam.model;
  assert.equal(m.keurStatus('geen datum'), 'geen');
  assert.equal(m.keurStatus('verloopt binnenkort'), 'binnenkort');
  assert.equal(m.keurStatus('geldig'), 'ok');
  assert.equal(m.afwPeriode({ van: '2026-12-01', tot: '2026-12-03' }), '01-12-2026 t/m 03-12-2026');
  assert.equal(m.afwPeriode({ van: '2026-12-01', tot: '2026-12-01', heleDag: false, startUur: 8, eindUur: 12.5 }), '01-12-2026 · 08:00–12:30');
  assert.equal(m.afwKleur('Ziek'), 'danger');
  assert.equal(m.afwKleur('Onbekend'), 'k8');
});

test('elke afwezigheidsstatus heeft een eigen kleur, los van dag en nacht', () => {
  const m = setup(alles).window.VsvkTeam.model;
  assert.equal(new Set(['Verlof', 'Bijzonder verlof', 'Onderhoud', 'Verhuurd', 'Reparatie', 'Keuring', 'Ziek', 'Cursus', 'Vrije dag / ATV'].map(m.afwKleur)).size, 9);
  const lees = naam => fs.readFileSync(path.join(__dirname, '../apps', naam), 'utf8');
  const team = lees('planning/team-scherm.css'), bord = lees('planning/planbord-scherm.css');
  const planbord = lees('planning/planbord-scherm.js'), api = lees('api-dotnet/Db/TeamRepository.Reads.cs');
  for (const type of ['Verlof', 'Bijzonder verlof', 'Onderhoud', 'Verhuurd', 'Reparatie', 'Keuring']) {
    const kleur = m.afwKleur(type), waarde = new RegExp('--' + kleur + ':(#[0-9a-f]{6})');
    assert.match(team, waarde);
    assert.equal(bord.match(waarde)[1], team.match(waarde)[1]);
    assert.ok(planbord.includes(`'${type}': '${kleur}'`), type);
    assert.match(api, new RegExp(`"${type}"[^,]*=> "${kleur}"`));
  }
});

test('medewerker en materieel hebben elk hun eigen redenen uit de legenda; dag en nacht zijn geen reden', async () => {
  const t = setup(alles); await t.open();
  const legenda = [...t.app.innerHTML.split('class="tlegend"')[1].matchAll(/<i style="--kc:var\(--[^)]+\)"><\/i>\S+ ([^<]+)<\/span>/g)].map(x => x[1]);
  assert.equal(legenda.length, 9);
  for (const label of ['Dag ingepland', 'Nacht ingepland', 'Dag én nacht']) {
    assert.ok(t.app.innerHTML.includes('</i>' + label + '</span>'), label);
    assert.ok(!legenda.includes(label), label);
  }
  const m = t.window.VsvkTeam.model;
  assert.deepEqual([...m.afwTypen('mw')], legenda.slice(0, 5));
  assert.deepEqual([...m.afwTypen('mat')], ['Onderhoud', 'Reparatie', 'Verhuurd', 'Keuring']);
  assert.deepEqual(legenda.slice(5), [...m.afwTypen('mat')]);
});

test('niet declarabele medewerkers zijn standaard verborgen en komen terug met de schakelaar', async () => {
  const t = setup(alles); await t.open();
  const m = t.window.VsvkTeam.model;
  assert.doesNotMatch(t.app.innerHTML, /Piet Zzp/);
  assert.match(t.app.innerHTML, /class="sw" role="switch" aria-checked="false" data-act="nietdecltoon"/);
  assert.match(t.app.innerHTML, /<b>Niet declarabel tonen<\/b>/);
  m.ui.nietDecl = true;
  const html = m.afwGridHTML();
  assert.match(html, /<tr class="nietdecl"><th class="nm" scope="row" data-kaart="mw:z1" data-hk="mw:z1"/);
  assert.equal(m.zichtbareMedewerkers(m.model.roster).length, 2);
  m.ui.nietDecl = false;
});

test('hoverkaartje toont materieel en contract zonder title-attribuut', async () => {
  const t = setup(alles); await t.open();
  const m = t.window.VsvkTeam.model;
  assert.match(m.hoverKaartHTML('mat', 'x1'), /<b>K01 · Kraanwagen<\/b><small>Materieel: Kranen<\/small>/);
  assert.match(m.hoverKaartHTML('mw', 'z1'), /Contract: ZZP.*Planbord: Niet declarabel/);
  assert.doesNotMatch(t.app.innerHTML, /data-kaart="mat:x1"[^>]*title=/);
});

test('zoeken toont in rooster en certificaten alleen wie past', async () => {
  const t = setup(alles); await t.open();
  const typ = q => t.handlers.input({ target: { dataset: { teamzoek: '' }, value: q } });
  assert.match(t.app.innerHTML, /<thead><tr><th class="nm" rowspan="2"[^>]*>.*?id="team_zoek"/); // linksboven in de matrix

  typ('JÁN');
  assert.match(t.app.innerHTML, /data-kaart="mw:m1"/);
  assert.match(t.app.innerHTML, /Botst met de planning<\/h2>/);
  assert.doesNotMatch(t.app.innerHTML, /data-kaart="mat:x1"|data-kaart="mw:z1"/);

  typ('zzp piet'); // woorden in elke volgorde; ook wie niet declarabel is, is te vinden
  assert.match(t.app.innerHTML, /data-kaart="mw:z1"/);
  assert.doesNotMatch(t.app.innerHTML, /data-kaart="mw:m1"|<h2>Botst met de planning/);

  typ('<b>');
  assert.match(t.app.innerHTML, /Niets gevonden voor “&lt;b&gt;”/);

  typ('jan');
  t.window.VsvkTeam.model.ui.view = 'cert';
  let html = t.window.VsvkTeam.model.teamHTML();
  assert.match(html, /data-kaart="mw:m1">Jan/);
  assert.doesNotMatch(html, /Keuringen materieel|data-kaart="mat:x1"/);
  typ('niemand');
  assert.doesNotMatch(t.app.innerHTML, /data-kaart="mw:m1"/);

  t.window.VsvkTeam.model.ui.view = 'afw';
  typ('');
  assert.match(t.app.innerHTML, /data-kaart="mw:m1"/);
  assert.match(t.app.innerHTML, /data-kaart="mat:x1"/);
});

test('algemeen zoeken vindt materieel op categorie, kenteken, ID en overige kenmerken', async () => {
  const t = setup(alles); await t.open();
  const m = t.window.VsvkTeam.model, r = m.model.roster;
  r.medewerkers[0].zoek = ['Heerlen'];
  r.medewerkers[0].cellen['2026-11-24'] = { afwezigheid: null, dag: true, tooltip: ['07:00–16:00 · WO-1234 · Kraanverhuur Limburg'] };
  r.materieel.push({ id: 'x2', naam: '12-BGT-3', sub: 'BW-07 · Bakwagen met autolaadkraan · Vrachtwagens', zoek: ['12-BGT-3', 'BW-07', 'SN998877', 'Volvo', 'Roermond'], cellen: {} });
  const zoek = q => {
    t.handlers.input({ target: { dataset: { teamzoek: '' }, value: q } });
    return [...t.app.innerHTML.matchAll(/<th class="nm" scope="row" data-kaart="([^"]+)"/g)].map(x => x[1]).join(' ');
  };
  for (const q of ['vrachtwagens', '12-BGT-3', '12bgt3', '12 bgt 3', 'bw-07', 'BW07', 'sn998877', 'volvo roermond', 'autolaadkraan']) assert.equal(zoek(q), 'mat:x2', q);
  assert.equal(zoek('kranen'), 'mat:x1');
  assert.match(t.app.innerHTML, /<tr class="sect">/);
  assert.doesNotMatch(t.app.innerHTML, /Niets gevonden/);
  assert.equal(zoek('materieel'), 'mat:x1 mat:x2');
  assert.equal(zoek('grondwerker heerlen'), 'mw:m1');
  assert.equal(zoek('vca'), 'mw:m1');
  assert.equal(zoek('kraan'), 'mat:x1 mat:x2'); // niet de medewerker die bij klant Kraanverhuur staat
  assert.equal(zoek('kraanverhuur'), 'mw:m1');  // geen eigen kenmerk: dan klant, werkopdracht en reden
  assert.equal(zoek('wo-1234'), 'mw:m1');
  assert.equal(zoek('verlof'), 'mw:m1');

  zoek('k01'); m.ui.view = 'cert';
  const html = m.teamHTML();
  assert.match(html, /Keuringen materieel.*data-kaart="mat:x1">Bijwerken/s);
  assert.doesNotMatch(html, /data-kaart="mw:m1"|Certificaten per medewerker/);
  m.ui.view = 'afw';
});

/* planner: zzp en extern melden, eigen personeel alleen zien zonder reden */
async function alsPlanner() {
  const t = setup({ canViewTeamAfwezigheid: true, canEditTeamInhuur: true, canViewTeamReden: false });
  await t.open();
  const r = t.window.VsvkTeam.model.model.roster;
  r.medewerkers[0].contract = 'intern';
  r.medewerkers[0].cellen['2026-11-23'].afwezigheid = { id: 'a1', type: 'Afwezig', kort: 'A', kleur: 'k8', deel: false };
  r.medewerkers.push({ id: 'e1', naam: 'Eva Extern', sub: 'Vakman · extern', contract: 'extern', signaal: null, cellen: {} });
  return t;
}

test('planner: uitleg, knoppen en tegels volgen het gesplitste recht', async () => {
  const t = await alsPlanner(), html = t.window.VsvkTeam.model.teamHTML();
  assert.match(html, /Je kunt alleen afwezigheid melden voor zzp'ers en externen/);
  assert.match(html, /data-act="afwnieuw">\+ Afwezigheid/);
  assert.match(html, /data-act="matniet" disabled>/);
  assert.doesNotMatch(html, /<small>Ziek<\/small>|Vervanging regelen/);
  assert.match(html, /data-kaart="mw:e1"/);
  assert.match(html, /<\/i>A Afwezig<\/span>/);
});

test('planner: alleen zzp en extern zijn te wijzigen', async () => {
  const m = (await alsPlanner()).window.VsvkTeam.model;
  assert.equal(m.magRij('mw', 'm1'), false);
  assert.equal(m.magRij('mat', 'x1'), false);
  assert.equal(m.magRij('mw', 'e1'), true);
  assert.equal(m.magAfw('mw', 'loondienst'), false);
  assert.equal(m.magAfw('mw', 'zzp'), true);
});
