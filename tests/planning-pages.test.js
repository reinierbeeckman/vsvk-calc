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
  const context = { document, window: { VsvkLoading: { begin: () => () => {} } },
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
  return { context, container: new Element(), request: async url => {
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
  const { context, container, request } = setup();
  await context.window.VsvkPlanningPages.open({ section: 'overzicht', container, request, navigate: () => {} });
  assert.match(container.textContent, /Te doen en signalen/);
  assert.match(container.textContent, /Werkopdrachten in deze periode/);
  assert.match(container.textContent, /1 plekken nog open/);

  await context.window.VsvkPlanningPages.open({ section: 'werkbonnen', container, request, navigate: () => {} });
  for (const label of ['Maken & printen', 'Binnen & digitaliseren', 'Inkoop', 'Verkoop', 'Proforma & factuur', 'Self-bill ZZP'])
    assert.match(container.textContent, new RegExp(label.replace('&', '\\&')));
  assert.match(container.textContent, /WB-0001-01/);
});

test('team toont signalen, rooster en certificaten via de teamreadmodels', async () => {
  const { context, container, request } = setup();
  const urls = [];
  const trackedRequest = async url => { urls.push(url); return request(url); };
  await context.window.VsvkPlanningPages.open({
    section: 'team', container, request: trackedRequest, navigate: () => {},
    permissions: { canViewTeamAfwezigheid: true, canEditTeamAfwezigheid: true,
      canViewTeamCertificaten: true, canEditTeamCertificaten: false }
  });
  assert.match(container.textContent, /Team/);
  assert.match(container.textContent, /Nu afwezig/);
  assert.match(container.textContent, /Botst met planning/);
  assert.match(container.textContent, /Afwezigheid & beschikbaarheid/);
  assert.match(container.textContent, /Certificaten & keuringen/);
  assert.match(container.textContent, /Jan/);
  assert.match(container.textContent, /Materieel/);
  assert.equal(collect(container, element => element.className.includes('team-day-cell')).length, 56);
  assert.ok(collect(container, element => element.className.includes('team-day-cell'))
    .some(element => element.className.includes('collision') && element.textContent.includes('V')));
  assert.ok(urls.some(url => url === '/api/team/signalen'));
  assert.ok(urls.some(url => url.startsWith('/api/team/rooster')));
  assert.ok(urls.some(url => url === '/api/team/certificaten'));
  assert.ok(!urls.some(url => url.startsWith('/api/planning/medewerkers')));
  const tabs = collect(container, element => element.attributes.role === 'tab');
  assert.equal(tabs[0].attributes['aria-selected'], 'true');
  assert.equal(tabs[1].tabIndex, -1);
  tabs[1].events.click();
  assert.equal(tabs[1].attributes['aria-selected'], 'true');
  assert.equal(tabs[1].tabIndex, 0);
  assert.match(container.textContent, /Certificaten per medewerker/);
});

test('team hides tabs without permission and never exposes payroll in this scope', async () => {
  const { context, container, request } = setup();
  await context.window.VsvkPlanningPages.open({
    section: 'team', container, request, navigate: () => {},
    permissions: { canViewTeamAfwezigheid: false, canViewTeamCertificaten: true }
  });
  assert.match(container.textContent, /Certificaten & keuringen/);
  assert.doesNotMatch(container.textContent, /Afwezigheid & beschikbaarheid|Loon per maand/);
});

test('team viewers can inspect the roster but cannot create or edit absences', async () => {
  const { context, container, request } = setup();
  await context.window.VsvkPlanningPages.open({
    section: 'team', container, request, navigate: () => {},
    permissions: { canViewTeamAfwezigheid: true, canEditTeamAfwezigheid: false,
      canViewTeamCertificaten: true, canEditTeamCertificaten: false }
  });
  const toolbar = collect(container, element => element.className === 'team-toolbar')[0];
  assert.ok(toolbar);
  assert.equal(toolbar.children[3].disabled, true);
  assert.equal(toolbar.children[4].disabled, true);
  assert.equal(toolbar.children[5].disabled, true);
  const cells = collect(container, element => element.className.includes('team-day-cell'));
  assert.equal(cells[0].disabled, false);
  assert.equal(cells[1].disabled, true);
});
