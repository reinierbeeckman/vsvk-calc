const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this._text = ''; this.className = '';
    this.attributes = {}; this.events = {}; this.classList = {
      toggle: (name, active) => {
        const values = new Set(this.className.split(/\s+/).filter(Boolean));
        active ? values.add(name) : values.delete(name); this.className = [...values].join(' ');
      }
    };
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  set innerHTML(value) { this._text = String(value).replace(/<[^>]*>/g, ' '); this.html = String(value); this.children = []; }
  get innerHTML() { return this.html || ''; }
  contains() { return true; }
  get textContent() { return this._text + this.children.map(child => child.textContent || '').join(''); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; this._text = ''; }
  addEventListener(name, callback) { this.events[name] = callback; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
}
function collect(root, predicate, result = []) {
  if (predicate(root)) result.push(root);
  for (const child of root.children) collect(child, predicate, result);
  return result;
}

const script = fs.readFileSync(path.join(__dirname, '../apps/planning/planning-pages.js'), 'utf8');
function setup() {
  const document = { createElement: tag => new Element(tag) };
  const data = {
    '/api/planning/medewerkers': [{ id: 'm1', naam: 'Jan', functie: 'Grondwerker', actief: true,
      vestiging: 'Utrecht', skills: [{ naam: 'VCA', geldigTot: '2026-10-01' }] }],
    '/api/planning/materieel': [{ id: 'x1', omschrijving: 'Kraanwagen', materieelgroep: 'Kranen', standplaats: 'Utrecht' }],
    '/api/planning/werkbonnen': [{ id: 'b1', nummer: 'WB-0001-01', status: 'uitgereikt',
      datum: '2026-11-23', startTijd: '07:00', eindTijd: '16:00', medewerker: 'Jan',
      werkopdrachtNummer: 'WO-26-0001', klant: 'Klant', omschrijving: 'Werk' }]
  };
  const overzichtVraag = [];
  const VsvkPlanbord = { overzicht: async vraag => { overzichtVraag.push(vraag); return {
    dagen: [{ datum: '2026-11-23', klussen: 1, mensen: 1 }],
    groepen: [['fout', 'Eerst oplossen', 'danger', ''], ['open', 'Nog plannen', 'warn', ''], ['check', 'Controleren', 'k5', ''], ['wb', 'Afronden: werkbonnen', 'k2', '']],
    taken: [{ datum: '2026-11-23', groep: 'open', klusId: 'k1', tekst: '1 plek open', wie: 'WO-26-0001 · Klant', sub: '1× VCA', tijd: '07:00–16:00', acties: [['Invullen', 'klus', 'primary']] },
      { datum: '2026-11-23', groep: 'check', klusId: 'k1', tekst: 'Kraanwagen is aan niemand gekoppeld', wie: 'WO-26-0001 · Klant', sub: 'wie neemt het mee?', tijd: '', acties: [['Klus openen', 'klus']] }]
  }; } };
  const context = { document, window: { VsvkLoading: { begin: () => () => {} }, VsvkPlanbord },
    Intl, Date, Set, Object, Array, Number, String };
  vm.runInNewContext(script, context);
  const teamSignals = { nuAfwezig: 1, ziek: 1, botstMetPlanning: 1, certVerlopen: 1,
    certBinnenkort: 2, signaalDagen: 60, botsingen: [] };
  const teamDates = Array.from({ length: 28 }, (_, index) => {
    const date = new Date('2026-11-23T12:00:00'); date.setDate(date.getDate() + index);
    return date.toISOString().slice(0, 10);
  });
  const teamRoster = {
    dagen: teamDates.map((datum, index) => ({
      datum, weekend: index % 7 > 4, vandaag: index === 0, week: 48 + Math.floor(index / 7)
    })),
    medewerkers: [{ id: 'm1', naam: 'Jan', sub: 'Grondwerker', signaal: null,
      cellen: { '2026-11-23': { afwezigheid: { id: 'a1', type: 'Verlof', kort: 'V',
        kleur: 'k2', deel: false }, dag: true, nacht: false, botsing: true, tooltip: ['Verlof'] } } }],
    materieel: [{ id: 'x1', naam: 'Kraanwagen', sub: 'Kranen', signaal: null, cellen: {} }]
  };
  const teamCertificates = { aandachtspunten: [], skills: ['VCA'], rijen: [], keuringen: [],
    signaalDagen: 60, version: 1 };
  return { context, overzichtVraag, container: new Element(), request: async url => {
    if (url === '/api/team/signalen') return teamSignals;
    if (url.startsWith('/api/team/rooster')) return teamRoster;
    if (url === '/api/team/certificaten') return teamCertificates;
    return data[url] || {
    groepen: [{ key: 'aandacht', werkopdrachten: [{ id: 'w1', nummer: 'WO-26-0001',
      klantNaam: 'Klant', kop: 'Werk', startDatum: '2026-11-23', status: 'OPEN 1',
      openPlekken: 1, bonnenTeDoen: 1, dagen: { '2026-11-23': { bezet: 1, nodig: 2, open: 1, teDoen: 1, bezetting: 'deels' } } }] }]
    };
  }};
}

test('overview en werkbonnen tonen dezelfde databasegestuurde procesonderdelen', async () => {
  const { context, container, request, overzichtVraag } = setup();
  await context.window.VsvkPlanningPages.open({ section: 'overzicht', container, request, navigate: () => {} });
  assert.equal(overzichtVraag.length, 1);
  assert.match(container.innerHTML, /Te doen/);
  assert.match(container.innerHTML, /Nog plannen <span class="n">1<\/span>/);
  assert.match(container.innerHTML, /Controleren <span class="n">1<\/span>/);
  assert.match(container.innerHTML, /Kraanwagen is aan niemand gekoppeld/);
  assert.match(container.innerHTML, /Werkopdrachten in deze periode/);
  assert.match(container.innerHTML, /WO-26-0001/);

  await context.window.VsvkPlanningPages.open({ section: 'werkbonnen', container, request, navigate: () => {} });
  for (const label of ['Maken & printen', 'Binnen & digitaliseren', 'Inkoop', 'Verkoop', 'Proforma & factuur', 'Self-bill ZZP'])
    assert.match(container.textContent, new RegExp(label.replace('&', '\\&')));
  assert.match(container.textContent, /WB-0001-01/);
});

test('overzicht toont alleen knoppen die bij de rechten passen', async () => {
  const toon = async permissions => {
    const { context, container, request } = setup();
    await context.window.VsvkPlanningPages.open({ section: 'overzicht', container, request, navigate: () => {}, permissions });
    return container.innerHTML;
  };
  const planner = await toon({ klus: 'bewerk', werkopdracht: 'bewerk' });
  assert.match(planner, />Invullen</); assert.match(planner, />Bewerken</); assert.match(planner, /Nieuwe werkopdracht/);
  const leider = await toon({ klus: 'geen', werkopdracht: 'bekijk' });
  assert.doesNotMatch(leider, /Invullen|Klus openen|Bewerken|Nieuwe werkopdracht/);
  assert.match(leider, />Bekijken</); assert.match(leider, /<button type="button" disabled class="deels"/);
  const kijker = await toon({ klus: 'bekijk', werkopdracht: 'bekijk' });
  assert.doesNotMatch(kijker, /Invullen|Nieuwe werkopdracht/); assert.match(kijker, />Klus openen</);
});

test('een klus zonder mensen heet overal Niet ingepland, en facturen hebben een jaartal', () => {
  const lees = naam => fs.readFileSync(path.join(__dirname, '../apps/planning', naam), 'utf8');
  assert.match(lees('werkopdrachten.js'), /open: 'Niet ingepland'/);
  assert.match(lees('planning-pages.js'), /open: 'Niet ingepland'/);
  assert.match(lees('werkbonnen-scherm.js'), /'Factuurdatum ' \+ datumJaar\(/);
  assert.match(lees('werkbonnen-scherm.js'), /'Datum proforma ' \+ datumJaar\(/);
});
