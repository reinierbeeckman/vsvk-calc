const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../apps/planning/planning.js'), 'utf8');
const editorScript = fs.readFileSync(path.join(__dirname, '../apps/planning/record-editor.js'), 'utf8');
const tariefScript = fs.readFileSync(path.join(__dirname, '../apps/planning/materieel-tarieven.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

class Element {
  constructor(dataset = {}, tagName = '') { this.dataset = dataset; this.tagName = tagName.toUpperCase(); this.children = []; this.events = {}; this.attributes = {}; this.hidden = false; this.value = ''; this._text = ''; this.classList = { add() {}, remove() {} }; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
  get childNodes() { return this.children; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this._text = ''; this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, callback) { this.events[name] = callback; }
  click() { if (!this.disabled) return this.onclick?.() ?? this.events.click?.(); }
  insertRow() { const element = new Element(); this.append(element); return element; }
  insertCell() { const element = new Element(); this.append(element); return element; }
  showModal() { this.open = true; }
  close() { this.open = false; this.events.close?.(); }
}

/* Oude permissievlaggen in de fixtures omzetten naar planningrechten (Keycloak-rol → matrix). */
const ONDERDELEN = ['ov.taken', 'wk.wo', 'pb.bord', 'wb.maak', 'wb.binnen', 'team.afw', 'team.cert', 'l.medewerkers', 'l.klanten', 'l.materieel', 'l.artikelen', 'l.ordernummers', 'l.tarieven', 'l.leveranciers', 'l.materieeltarieven', 'l.instellingen'];
function rechtenVoor(bffUser) {
  const p = bffUser?.permissions || {};
  if (p.canEditPlanningRecords || p.canManageSettings) return { rollen: ['Beheerder'], beheerder: true, rechten: {} };
  return { rollen: ['Hoofdadministratie'], beheerder: false, rechten: Object.fromEntries(ONDERDELEN.map(id => [id, 'bekijk'])) };
}

function setup(detailResponse, fixtures = {}, loading = { begin: () => () => {} }) {
  const ids = ['head', 'body', 'message', 'search', 'detail', 'title', 'description', 'list-nav', 'list-panel', 'planbord-panel', 'planbord-scherm', 'werkbonnen-scherm', 'team-scherm', 'beheer-panel', 'robalk', 'werkopdrachten-panel', 'global-pagehead', 'planning-pages-panel', 'unavailable', 'add', 'list-hint', 'count', 'empty', 'detail-title', 'detail-subtitle', 'detail-body', 'detail-save'];
  const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
  const lists = ['medewerkers', 'klanten', 'materieel', 'artikelen', 'ordernummers', 'tarieven', 'leveranciers', 'materieeltarieven', 'instellingen', 'huisstijl', 'rollen'].map(list => new Element({ list }));
  const sections = [new Element({ section: 'Lijsten' }), new Element({ section: 'Werkopdrachten' }), new Element({ section: 'Planbord' })];
  const close = new Element();
  const requests = [];
  const requestDetails = [];
  const document = {
    createElement: tagName => new Element({}, tagName),
    querySelector(selector) {
      if (selector.startsWith('#')) return elements[selector.slice(1)];
      const match = selector.match(/^\[data-list="(.+)"\] \.list-count$/);
      if (match) return lists.find(element => element.dataset.list === match[1]).children.find(child => child instanceof Element);
      throw new Error('Onbekende selector: ' + selector);
    },
    querySelectorAll(selector) { return selector === '[data-list]' ? lists : selector === '[data-section]' ? sections : [close]; }
  };
  const fetch = async (url, options) => {
    requests.push(url);
    requestDetails.push({ url, options });
    if (typeof fixtures[url] === 'function') {
      const result = await fixtures[url](options);
      if (result && result.status) return { ok: result.status < 400, status: result.status, json: async () => result.body };
      return { ok: true, json: async () => result };
    }
    const data = url === '/api/planning/klanten' ? [{ id: 1, actief: true, debiteurnummer: '1001', bedrijfsnaam: 'Klant Een', telefoon: '010', plaats: 'Delft' }]
      : url === '/api/planning/rechten/mij' ? (fixtures[url] || rechtenVoor(fixtures['/bff/user'])) : url === '/api/planning/klanten/1' ? await detailResponse() : url === '/api/planning/klanten/1/tarieven' ? { eTag: '"1"', afwijkingen: [], historischeTarieven: [] } : fixtures[url] || [];
    return { ok: true, json: async () => data };
  };
  const boardOpens = [];
  const context = { document, window: {
    addEventListener() {}, VsvkLoading: loading, VsvkPlanBoard: { open: config => boardOpens.push(config) }, VsvkWorkOrders: { open: config => boardOpens.push({ ...config, mode: 'workorders' }) }, VsvkPlanbord: { open: config => boardOpens.push({ ...config, mode: 'board' }) }, VsvkWerkbonnen: { open: config => boardOpens.push({ ...config, mode: 'werkbonnen' }) }
  }, fetch, Map, Set, Error };
  vm.runInNewContext(editorScript, context);
  vm.runInNewContext(tariefScript, context);
  vm.runInNewContext(script, context);
  return { elements, lists, sections, close, requests, requestDetails, boardOpens };
}

test('lijst en details stoppen hun laadindicatie bij navigeren of sluiten', async () => {
  let active = 0;
  const loading = { begin() { active++; let ended = false; return () => { if (!ended) { active--; ended = true; } }; } };
  let resolveEmployees;
  let resolveDetail;
  const view = setup(() => new Promise(resolve => { resolveDetail = resolve; }), {
    '/api/planning/medewerkers': () => new Promise(resolve => { resolveEmployees = resolve; })
  }, loading);
  await flush();
  assert.equal(active, 1);
  view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush();
  assert.equal(active, 0);
  resolveEmployees([]);
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  assert.equal(active, 1);
  view.close.click();
  assert.equal(active, 0);
  resolveDetail({ id: 1, contactpersonen: [] });
  await flush();
  assert.equal(active, 0);
});

function descendants(element) {
  return element.children.filter(child => child instanceof Element).flatMap(child => [child, ...descendants(child)]);
}

test('leveranciers worden uit de planning-api geladen en weergegeven', async () => {
  const view = setup(async () => ({}), {
    '/api/planning/leveranciers': [{ id: 1, actief: true, crediteurnummer: 'L1', bedrijfsnaam: 'Leverancier Een', telefoon: '010123', plaats: 'Delft' }]
  });
  await flush();
  view.lists.find(element => element.dataset.list === 'leveranciers').click();
  await flush();

  assert(view.requests.includes('/api/planning/leveranciers'));
  assert.equal(view.elements.title.textContent, 'Leveranciers');
  assert.equal(view.elements.body.children.length, 1);
  assert(view.elements.body.children[0].textContent.includes('Leverancier Een'));
  assert.equal(view.elements.unavailable.hidden, true);
});

for (const [list, detailUrl, label] of [
  ['klanten', '/api/planning/klanten/1', 'Klant Een'],
  ['leveranciers', '/api/planning/leveranciers/1', 'Leverancier Een']
]) {
  test(`${list}: beperkte lezer ziet lijstgegevens bij openen zonder detailrechten`, async () => {
    const view = setup(async () => ({}), {
      '/bff/user': { permissions: { canEditPlanningRecords: false } },
      '/api/planning/leveranciers': [{ id: 1, actief: true, crediteurnummer: 'L1', bedrijfsnaam: 'Leverancier Een', plaats: 'Delft' }],
      [detailUrl]: () => ({ status: 403, body: {} })
    });
    await flush();
    view.lists.find(element => element.dataset.list === list).click();
    await flush();
    view.elements.body.children[0].children.at(-1).children[0].click();
    await flush();
    assert.match(view.elements['detail-body'].textContent, new RegExp(label));
    assert.match(view.elements['detail-body'].textContent, /aanvullende gegevens.*geen toegang/i);
    assert.equal(view.elements['detail-save'].disabled, true);
  });
}

test('alleen-lezen gebruiker krijgt geen wijzigacties voor medewerkerstatus of tarieven', async () => {
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: false, canManageSettings: false, canEditWorkOrders: false } },
    '/api/planning/medewerkers': [{ id: 'm1', naam: 'Medewerker', actief: true, skills: [] }],
    '/api/planning/tarieven': [{ standaardTariefId: 2, functieId: 1, functie: 'Grondwerker', actief: true, prijs: 50 }]
  });
  await flush();
  const toggle = descendants(view.elements.body).find(element => element.attributes['aria-label'] === 'Actief Medewerker');
  assert.equal(toggle.attributes['aria-readonly'], 'true');
  toggle.click();
  assert.equal(view.requestDetails.some(request => request.options?.method === 'PUT'), false);

  view.lists.find(element => element.dataset.list === 'tarieven').click();
  await flush();
  assert.equal(descendants(view.elements.body).some(element => element.attributes['aria-label'] === 'Tarief Grondwerker wijzigen'), false);
});

test('hoofdtab Werkopdrachten opent de werkopdrachtenweergave', async () => {
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: false, canEditWorkOrders: true } }
  });
  await flush();
  view.sections.find(section => section.dataset.section === 'Werkopdrachten').click();
  await flush();
  assert.equal(view.elements['werkopdrachten-panel'].hidden, false);
  assert.equal(view.elements['planbord-panel'].hidden, true);
  assert.equal(view.elements.unavailable.hidden, true);
  assert.equal(view.boardOpens.at(-1).mode, 'workorders');
});

test('hoofdtab Planbord opent het planbordscherm', async () => {
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: false, canEditWorkOrders: true } }
  });
  await flush();
  view.sections.find(section => section.dataset.section === 'Planbord').click();
  await flush();
  assert.equal(view.elements['planbord-scherm'].hidden, false);
  assert.equal(view.elements['werkopdrachten-panel'].hidden, true);
  assert.equal(view.boardOpens.at(-1).mode, 'board');
});

test('development kan leverancierdetails wijzigen en opslaan', async () => {
  const supplier = { id: 1, actief: true, crediteurnummer: 'L1', bedrijfsnaam: 'Leverancier', kvkNummer: null,
    btwNummer: null, website: null, telefoon: '010', email: null, straat: null, huisnummer: null, toevoeging: null,
    postcode: null, plaats: 'Delft', land: 'Nederland', factuurEmail: null, afwijkendFactuuradres: false,
    vasteReferentie: null, iban: null, gRekeningPercentage: null, facturerenPer: null, btwVerlegd: false,
    mandagenregisterMeesturen: false, opmerkingen: null, version: 1, eTag: '"1"' };
  let saved;
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/planning/leveranciers': [supplier],
    '/api/planning/leveranciers/1': options => {
      if (options?.method === 'PUT') { saved = options; return { ...supplier, bedrijfsnaam: 'Nieuwe leverancier', version: 2, eTag: '"2"' }; }
      return supplier;
    }
  });
  await flush();
  view.lists.find(element => element.dataset.list === 'leveranciers').click();
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  await flush();
  const input = descendants(view.elements['detail-body']).find(element => element.attributes['aria-label'] === 'Bedrijfsnaam');
  input.value = 'Nieuwe leverancier';
  input.events.input();
  view.elements['detail-save'].click();
  await flush();

  assert.equal(saved.headers['If-Match'], '"1"');
  assert.equal(JSON.parse(saved.body).bedrijfsnaam, 'Nieuwe leverancier');
});

test('ontwikkelaar kan materieeldetails wijzigen en opslaan', async () => {
  const equipment = { id: 'm1', omschrijving: 'Kraan', standplaatsId: null, materieelGroepId: null, actief: true, eTag: '"1"' };
  let saved;
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/planning/materieel': [{ id: 'm1', omschrijving: 'Kraan', actief: true }],
    '/api/planning/materieel/referenties': { groepen: [], vestigingen: [] },
    '/api/planning/materieel/m1': options => { if (options?.method === 'PUT') { saved = options; return { ...equipment, omschrijving: 'Nieuwe kraan', eTag: '"2"' }; } return equipment; },
    '/api/planning/materieel/m1/tarieven': { materieelId: 'm1', categorieId: 'c1', categorie: 'Kraan', version: 1, afspraken: [
      { id: 't1', categorieId: 'c1', code: 'KRAAN-UUR', omschrijving: 'Kraan', eenheid: 'uur', prijs: 55, actief: true, version: 1, gekoppeld: true, standaard: true }] }
  });
  await flush(); view.lists.find(element => element.dataset.list === 'materieel').click(); await flush();
  view.elements.body.children[0].children.at(-1).children[0].click(); await flush();
  const nodes = descendants(view.elements['detail-body']);
  const input = nodes.find(element => element.attributes['aria-label'] === 'Omschrijving');
  assert.equal(view.elements['detail-save'].disabled, true);
  input.value = 'Nieuwe kraan'; input.events.input();
  assert.equal(view.elements['detail-save'].disabled, false);
  view.elements['detail-save'].click(); await flush();
  assert.equal(view.elements['detail-save'].disabled, true);
  assert.equal(saved.headers['If-Match'], '"1"');
  assert.equal(JSON.parse(saved.body).omschrijving, 'Nieuwe kraan');
  assert.equal(JSON.parse(saved.body).actief, true);
  assert(view.requests.includes('/api/planning/materieel/m1/tarieven'), 'materieelkaart haalt de tariefafspraken op');
  assert.equal(view.requests.includes('/api/planning/materieel/m1/prijs'), false, 'de oude prijsvelden zijn weg');
  assert.match(view.elements['detail-body'].textContent, /Tariefafspraken/);
  assert.match(view.elements['detail-body'].textContent, /€ 55,00/);
});

test('ontwikkelaar kan medewerkergegevens inclusief actief opslaan', async () => {
  const employee = { id: 'm1', naam: 'Jan', actief: true, skills: [], eTag: '"1"' };
  let saved;
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/planning/medewerkers': [employee],
    '/api/planning/medewerkers/m1': employee,
    '/api/planning/medewerkers/vaardigheden': [], '/api/planning/medewerkers/vestigingen': [],
    '/api/planning/medewerkers/m1/gegevens': options => { saved = options; return { ...employee, naam: 'Janneke', eTag: '"2"' }; }
  });
  await flush(); view.elements.body.children[0].children.at(-1).children[0].click(); await flush();
  const nodes = descendants(view.elements['detail-body']);
  const input = nodes.find(element => element.attributes['aria-label'] === 'Naam');
  input.value = 'Janneke'; input.events.input();
  view.elements['detail-save'].click(); await flush();
  assert.equal(saved.headers['If-Match'], '"1"');
  assert.equal(JSON.parse(saved.body).naam, 'Janneke');
  assert.equal(JSON.parse(saved.body).actief, true);
});

test('ontwikkelaar kan alle tariefvelden in het detailscherm opslaan', async () => {
  const rate = { id: 2, functieId: 1, functie: 'Grondwerker', actief: true, prijs: 50, eenheid: 'uur', geldigVanaf: '2026-01-01', eTag: '"1"' };
  let saved;
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/planning/tarieven': [{ ...rate, standaardTariefId: 2 }],
    '/api/planning/tarieven/2/detail': options => { if (options?.method === 'PUT') { saved = options; return { ...rate, eenheid: 'dag', eTag: '"2"' }; } return rate; }
  });
  await flush(); view.lists.find(element => element.dataset.list === 'tarieven').click(); await flush();
  view.elements.body.children[0].children.at(-1).children[0].click(); await flush();
  const nodes = descendants(view.elements['detail-body']);
  const unit = nodes.find(element => element.attributes['aria-label'] === 'Eenheid');
  assert.ok(unit, view.elements['detail-body'].textContent);
  unit.value = 'dag'; unit.events.input();
  view.elements['detail-save'].click(); await flush();
  assert.equal(saved.headers['If-Match'], '"1"');
  assert.equal(JSON.parse(saved.body).eenheid, 'dag');
  assert.equal(JSON.parse(saved.body).prijs, 50);
});

test('klantmutatie bewaart invoer bij conflict en vereist expliciet opnieuw toepassen', async () => {
  let reads = 0;
  const writes = [];
  const customer = { id: 1, actief: true, debiteurnummer: '1001', bedrijfsnaam: 'Oud', facturatie: {}, contactpersonen: [], eTag: '"1"' };
  const view = setup(async () => customer, {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/planning/klanten/1': options => {
      if (options?.method === 'PUT') { writes.push(options); return writes.length === 1 ? { status: 412 } : { ...customer, bedrijfsnaam: 'Mijn klant', eTag: '"3"' }; }
      return ++reads === 1 ? customer : { ...customer, bedrijfsnaam: 'Andere klant', eTag: '"2"' };
    }
  });
  await flush(); view.lists.find(element => element.dataset.list === 'klanten').click(); await flush();
  view.elements.body.children[0].children.at(-1).children[0].click(); await flush(); await flush();
  let nodes = descendants(view.elements['detail-body']);
  const name = nodes.find(element => element.attributes['aria-label'] === 'Bedrijfsnaam');
  name.value = 'Mijn klant'; name.events.input();
  await view.elements['detail-save'].onclick();
  nodes = descendants(view.elements['detail-body']);
  assert.equal(name.value, 'Mijn klant');
  assert.match(view.elements['detail-body'].textContent, /Andere klant/);
  assert.equal(writes.length, 1);
  nodes.find(element => element.textContent === 'Mijn klantwijzigingen opnieuw toepassen').click();
  await view.elements['detail-save'].onclick();
  assert.equal(writes[1].headers['If-Match'], '"2"');
  assert.equal(JSON.parse(writes[1].body).bedrijfsnaam, 'Mijn klant');
});

test('contactpersoon toevoegen en als standaardbesteller opslaan', async () => {
  let written;
  const customer = { id: 1, actief: true, debiteurnummer: '1001', bedrijfsnaam: 'Klant', facturatie: {}, contactpersonen: [], eTag: '"1"' };
  const view = setup(async () => customer, {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/planning/klanten/1': options => { if (options?.method === 'PUT') { written = JSON.parse(options.body); return { ...written, contactpersonen: [{ ...written.contactpersonen[0], id: 10 }], eTag: '"2"' }; } return customer; }
  });
  await flush(); view.lists.find(element => element.dataset.list === 'klanten').click(); await flush();
  view.elements.body.children[0].children.at(-1).children[0].click(); await flush();
  let nodes = descendants(view.elements['detail-body']);
  nodes.find(element => element.textContent === '+ Contactpersoon').click();
  nodes = descendants(view.elements['detail-body']);
  const name = nodes.find(element => element.attributes['aria-label'] === 'Naam contactpersoon');
  name.value = 'Jan'; name.events.input();
  nodes.find(element => element.type === 'radio').events.change();
  await view.elements['detail-save'].onclick();
  assert.equal(written.contactpersonen[0].naam, 'Jan');
  assert.equal(written.contactpersonen[0].isStandaardBesteller, true);
});

test('artikelgegevens kunnen in development worden gewijzigd met versiecontrole', async () => {
  const article = { id: 'a1', naam: 'Artikel', categorieId: 'c1', categorie: 'Categorie', eenheidId: 'e1', eenheid: 'Stuk', tariefSoort: 'vast', tarief: 10, actief: true, eTag: '"1"' };
  let saved;
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/articles': [article],
    '/api/article-categories': [{ id: 'c1', naam: 'Categorie', actief: true }],
    '/api/article-units': [{ id: 'e1', naam: 'Stuk', actief: true }],
    '/api/articles/a1': options => {
      if (options?.method === 'PUT') { saved = options; return { ...article, naam: 'Gewijzigd', eTag: '"2"' }; }
      return article;
    }
  });
  await flush();
  view.lists.find(element => element.dataset.list === 'artikelen').click();
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  await flush();
  const nodes = descendants(view.elements['detail-body']);
  const name = nodes.find(element => element.attributes['aria-label'] === 'Omschrijving');
  name.value = 'Gewijzigd'; name.events.input();
  view.elements['detail-save'].click();
  await flush();
  assert.equal(saved.headers['If-Match'], '"1"');
  assert.equal(JSON.parse(saved.body).naam, 'Gewijzigd');
});

test('artikelgegevens blijven alleen-lezen zonder developmentrechten', async () => {
  const view = setup(async () => ({}), { '/bff/user': { permissions: { canEditPlanningRecords: false } }, '/api/articles': [{ id: 'a1', naam: 'Artikel', actief: true }] });
  await flush();
  view.lists.find(element => element.dataset.list === 'artikelen').click();
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  await flush();
  assert.ok(!descendants(view.elements['detail-body']).some(element => element.textContent === 'Opslaan'));
  assert.equal(view.elements['detail-save'].disabled, true);
});

test('een artikelconflict bewaart invoer en vraagt om opnieuw toepassen', async () => {
  const article = { id: 'a1', naam: 'Artikel', categorieId: 'c1', categorie: 'Categorie', eenheidId: 'e1', eenheid: 'Stuk', tariefSoort: 'vast', tarief: 10, actief: true, eTag: '"1"' };
  let reads = 0;
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/articles': [article],
    '/api/article-categories': [{ id: 'c1', naam: 'Categorie', actief: true }],
    '/api/article-units': [{ id: 'e1', naam: 'Stuk', actief: true }],
    '/api/articles/a1': options => options?.method === 'PUT' ? { status: 412 } : (++reads === 1 ? article : { ...article, naam: 'Andermans wijziging', eTag: '"2"' })
  });
  await flush();
  view.lists.find(element => element.dataset.list === 'artikelen').click();
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  await flush();
  const nodes = descendants(view.elements['detail-body']);
  const name = nodes.find(element => element.attributes['aria-label'] === 'Omschrijving');
  name.value = 'Mijn wijziging'; name.events.input();
  view.elements['detail-save'].click();
  await flush();
  assert.equal(name.value, 'Mijn wijziging');
  assert.match(view.elements['detail-body'].textContent, /Andermans wijziging/);
  assert.ok(descendants(view.elements['detail-body']).some(element => element.textContent === 'Mijn wijzigingen opnieuw toepassen'));
});

test('ja-neewaarden gebruiken toegankelijke schakelaars met behoud van bewerkrechten', async () => {
  const view = setup(async () => ({
    id: 1, actief: true, bedrijfsnaam: 'Klant Een',
    facturatie: { afwijkendFactuuradres: false, btwVerlegd: true, mandagenregisterMeesturen: false },
    contactpersonen: [{ naam: 'Jan', isStandaardBesteller: true }]
  }), {
    '/api/planning/rechten/mij': { rollen: ['Bedrijfsleider'], beheerder: false, rechten: { ...rechtenVoor().rechten, 'l.medewerkers': 'bewerk' } },
    '/api/planning/medewerkers': [{ id: 'm1', naam: 'Medewerker', actief: true, eTag: '"1"' }],
    '/api/articles': [{ id: 'a1', naam: 'Artikel', actief: false }]
  });
  await flush();
  let switches = descendants(view.elements.body).filter(element => element.attributes.role === 'switch');
  assert.equal(switches[0].attributes['aria-checked'], 'true');
  assert.notEqual(switches[0].attributes['aria-readonly'], 'true');
  assert.equal(typeof switches[0].events.click, 'function');
  assert.equal(view.elements.head.children[0].children[0].textContent, 'Actief');

  view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush();
  assert.equal(view.elements.head.children[0].children[0].textContent, 'Actief');
  switches = descendants(view.elements.body).filter(element => element.attributes.role === 'switch');
  assert.equal(switches[0].attributes['aria-checked'], 'true');
  assert.equal(switches[0].attributes['aria-readonly'], 'true');
  assert.equal(switches[0].events.click, undefined);
  view.elements.body.children[0].children.at(-1).children[0].click();
  await flush();
  switches = descendants(view.elements['detail-body']).filter(element => element.attributes.role === 'switch');
  assert.deepEqual(switches.map(element => element.attributes['aria-checked']), ['true', 'false', 'true', 'false']);
  assert.ok(switches.every(element => element.attributes['aria-readonly'] === 'true'));
  assert.ok(switches.every(element => element.attributes['aria-label']));

  view.lists.find(element => element.dataset.list === 'artikelen').click();
  await flush();
  switches = descendants(view.elements.body).filter(element => element.attributes.role === 'switch');
  assert.equal(switches[0].attributes['aria-checked'], 'false');
  assert.equal(switches[0].attributes['aria-readonly'], 'true');
});

test('klantenlijst laadt en toont de contactpersonen bij openen', async () => {
  const view = setup(async () => ({ id: 1, bedrijfsnaam: 'Klant Een', debiteurnummer: '1001', facturatie: { btwNummer: 'NL123', iban: 'NL91ABNA0417164300', gRekeningPercentage: 0, facturerenPer: 'week' }, contactpersonen: [{ naam: 'Jan', functie: 'Inkoper', telefoon: '06123', email: 'jan@example.test', isStandaardBesteller: true }, { naam: 'Piet', isStandaardBesteller: false }] }));
  await flush();
  view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush();
  assert.match(view.elements.body.textContent, /Klant Een/);
  const row = view.elements.body.children[0];
  row.children.at(-1).children[0].click();
  await flush();
  assert.ok(view.requests.includes('/api/planning/klanten/1'));
  assert.match(view.elements['detail-title'].textContent, /Klant Een/);
  const nodes = descendants(view.elements['detail-body']);
  assert.ok(nodes.some(element => element.value === 'Jan' && element.readOnly));
  assert.ok(nodes.some(element => element.value === 'Inkoper' && element.readOnly));
  assert.ok(nodes.some(element => element.value === 'NL123' && element.readOnly));
  assert.ok(nodes.some(element => element.value === 'NL91ABNA0417164300' && element.readOnly));
  assert.ok(nodes.some(element => element.value === '0' && element.readOnly));
  assert.deepEqual(nodes.filter(element => element.type === 'radio').map(element => [element.checked, element.disabled]), [[true, true], [false, true]]);
  const grid = nodes.find(element => element.className === 'kgrid');
  assert.ok(grid);
  assert.deepEqual(grid.children.map(section => section.children[0].textContent), ['Bedrijf', 'Vestigingsadres', 'Facturatie']);
  assert.ok(nodes.some(element => element.className === 'crow2 hd'));
  assert.equal(nodes.filter(element => element.className === 'crow2').length, 2);
  const billingPeriod = nodes.find(element => element.tagName === 'SELECT');
  assert.equal(billingPeriod.value, 'week');
  assert.equal(billingPeriod.disabled, true);
  assert.ok(nodes.some(element => element.tagName === 'TEXTAREA' && element.placeholder === 'Bijv. melden bij de bouwkeet, sleutel bij de beheerder'));
  for (const heading of ['Bedrijf', 'Vestigingsadres', 'Facturatie', 'Contactpersonen & bestellers', 'Afwijkende tarieven', 'Opmerkingen', 'Werkopdrachten']) assert.match(view.elements['detail-body'].textContent, new RegExp(heading));
  assert.match(view.elements['detail-body'].textContent, /standaard besteller/i);
  assert.match(view.elements['detail-body'].textContent, /G-rekening \(%\)/);
  assert.match(view.elements['detail-body'].textContent, /Geen standaardtarieven beschikbaar/);
  assert.match(view.elements['detail-subtitle'].textContent, /Debiteur 1001/);
});

test('sluiten tijdens laden opent de klantdetails niet opnieuw', async () => {
  let resolveDetail;
  const view = setup(() => new Promise(resolve => { resolveDetail = resolve; }));
  await flush();
  view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  view.close.click();
  resolveDetail({ id: 1, bedrijfsnaam: 'Klant Een', contactpersonen: [] });
  await flush();
  assert.equal(view.elements.detail.open, false);
});

test('klantvenster toont geen verzonnen facturatie of werkopdrachten', async () => {
  const view = setup(async () => ({ id: 1, bedrijfsnaam: 'Klant Een', contactpersonen: [] }));
  await flush();
  view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  await flush();
  const nodes = descendants(view.elements['detail-body']);
  assert.equal(nodes.find(element => element.tagName === 'SELECT').value, '');
  assert.match(view.elements['detail-body'].textContent, /Nog geen contactpersonen/);
  assert.match(view.elements['detail-body'].textContent, /Werkopdrachten zijn nog niet gekoppeld/);
});

test('standaardtarieven zijn zichtbaar en afwijkingen worden met versie opgeslagen', async () => {
  let saved;
  const view = setup(async () => ({ id: 1, bedrijfsnaam: 'Klant Een', contactpersonen: [] }), {
    '/api/planning/tarieven': [{ functieId: 1, functie: 'Grondwerker', actief: true, prijs: 50, eenheid: 'uur', geldigVanaf: '2026-01-01' }],
    '/api/planning/klanten/1/tarieven': options => {
      if (options?.method === 'PUT') { saved = options; return { eTag: '"2"', afwijkingen: [{ functieId: 1, tarief: 55 }], historischeTarieven: [] }; }
      return { eTag: '"1"', afwijkingen: [], historischeTarieven: [] };
    }
  });
  await flush();
  view.lists.find(element => element.dataset.list === 'tarieven').click();
  await flush();
  assert.match(view.elements.body.textContent, /Grondwerker/);
  view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush();
  view.elements.body.children[0].children.at(-1).children[0].click();
  await flush(); await flush();
  const nodes = descendants(view.elements['detail-body']);
  assert.match(view.elements['detail-body'].textContent, /Grondwerker/);
  assert.match(view.elements['detail-body'].textContent, /50,00/);
  const input = nodes.find(element => element.attributes['aria-label'] === 'Afwijkend tarief Grondwerker');
  input.value = '55.00'; input.events.input();
  const save = nodes.find(element => element.textContent === 'Tarieven opslaan');
  await save.events.click();
  assert.equal(saved.headers['If-Match'], '"1"');
  assert.deepEqual(JSON.parse(saved.body), { afwijkingen: [{ functieId: 1, tarief: 55 }] });
  assert.equal(save.disabled, true);
});

test('afwijkend klanttarief is tekstueel invoerbaar met een decimale komma', async () => {
  let saved;
  const view = setup(async () => ({ id: 1, bedrijfsnaam: 'Klant Een', contactpersonen: [] }), {
    '/api/planning/tarieven': [{ functieId: 1, functie: 'Grondwerker', actief: true, prijs: 50, eenheid: 'uur' }],
    '/api/planning/klanten/1/tarieven': options => {
      if (options?.method === 'PUT') { saved = options; return { eTag: '"2"', afwijkingen: [{ functieId: 1, tarief: 55.25 }], historischeTarieven: [] }; }
      return { eTag: '"1"', afwijkingen: [], historischeTarieven: [] };
    }
  });
  await flush(); view.lists.find(element => element.dataset.list === 'klanten').click(); await flush();
  view.elements.body.children[0].children.at(-1).children[0].click(); await flush(); await flush();
  const nodes = descendants(view.elements['detail-body']);
  const input = nodes.find(element => element.attributes['aria-label'] === 'Afwijkend tarief Grondwerker');
  const save = nodes.find(element => element.textContent === 'Tarieven opslaan');
  assert.equal(input.type, 'text');
  assert.equal(input.inputMode, 'decimal');
  input.value = '55,25'; input.events.input();
  assert.equal(save.disabled, false);
  await save.events.click();
  assert.deepEqual(JSON.parse(saved.body), { afwijkingen: [{ functieId: 1, tarief: 55.25 }] });
  assert.equal(save.disabled, true);
});

test('bij een conflict blijven wijzigingen staan en is opnieuw toepassen expliciet', async () => {
  let reads = 0;
  let writes = 0;
  const view = setup(async () => ({ id: 1, bedrijfsnaam: 'Klant Een', contactpersonen: [] }), {
    '/api/planning/tarieven': [{ functieId: 1, functie: 'Grondwerker', actief: true, prijs: 50, eenheid: 'uur' }],
    '/api/planning/klanten/1/tarieven': options => {
      if (options?.method === 'PUT') { writes++; return { status: 412 }; }
      reads++;
      return reads === 1 ? { eTag: '"1"', afwijkingen: [], historischeTarieven: [] }
        : { eTag: '"2"', afwijkingen: [{ functieId: 1, tarief: 60 }], historischeTarieven: [] };
    }
  });
  await flush(); view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush(); view.elements.body.children[0].children.at(-1).children[0].click();
  await flush(); await flush();
  let nodes = descendants(view.elements['detail-body']);
  const input = nodes.find(element => element.attributes['aria-label'] === 'Afwijkend tarief Grondwerker');
  input.value = '55'; input.events.input();
  await nodes.find(element => element.textContent === 'Tarieven opslaan').events.click();
  nodes = descendants(view.elements['detail-body']);
  assert.equal(input.value, '55');
  assert.equal(writes, 1);
  assert.match(view.elements['detail-body'].textContent, /60,00/);
  assert.ok(nodes.some(element => element.textContent === 'Mijn wijzigingen opnieuw toepassen'));
});

test('opnieuw toepassen bewaart wijzigingen van een ander bij ongewijzigde functies', async () => {
  let reads = 0;
  const writes = [];
  const view = setup(async () => ({ id: 1, bedrijfsnaam: 'Klant Een', contactpersonen: [] }), {
    '/api/planning/tarieven': [
      { functieId: 1, functie: 'Grondwerker', actief: true, prijs: 50, eenheid: 'uur' },
      { functieId: 2, functie: 'Uitvoerder', actief: true, prijs: 70, eenheid: 'uur' }
    ],
    '/api/planning/klanten/1/tarieven': options => {
      if (options?.method === 'PUT') {
        writes.push(options);
        return writes.length === 1 ? { status: 412 } : { eTag: '"3"', afwijkingen: [{ functieId: 1, tarief: 55 }, { functieId: 2, tarief: 75 }], historischeTarieven: [] };
      }
      reads++;
      return reads === 1 ? { eTag: '"1"', afwijkingen: [], historischeTarieven: [] }
        : { eTag: '"2"', afwijkingen: [{ functieId: 2, tarief: 75 }], historischeTarieven: [] };
    }
  });
  await flush(); view.lists.find(element => element.dataset.list === 'klanten').click();
  await flush(); view.elements.body.children[0].children.at(-1).children[0].click();
  await flush(); await flush();
  let nodes = descendants(view.elements['detail-body']);
  const input = nodes.find(element => element.attributes['aria-label'] === 'Afwijkend tarief Grondwerker');
  input.value = '55'; input.events.input();
  const save = nodes.find(element => element.textContent === 'Tarieven opslaan');
  await save.events.click();
  nodes = descendants(view.elements['detail-body']);
  nodes.find(element => element.textContent === 'Mijn wijzigingen opnieuw toepassen').click();
  assert.equal(writes.length, 1);
  assert.equal(nodes.find(element => element.attributes['aria-label'] === 'Afwijkend tarief Uitvoerder').value, '75');
  await save.events.click();
  assert.equal(writes[1].headers['If-Match'], '"2"');
  assert.deepEqual(JSON.parse(writes[1].body), { afwijkingen: [{ functieId: 1, tarief: 55 }, { functieId: 2, tarief: 75 }] });
});

test('tabbladen en lijsten volgen de planningrechten uit Keycloak-rollen', async () => {
  const view = setup(async () => ({}), {
    '/api/planning/rechten/mij': { rollen: ['Planner'], beheerder: false,
      rechten: { 'wk.wo': 'bewerk', 'pb.bord': 'bewerk', 'l.medewerkers': 'bekijk', 'l.klanten': 'geen', 'l.instellingen': 'geen' } }
  });
  await flush(); await flush();
  const zichtbaar = view.lists.filter(element => !element.hidden).map(element => element.dataset.list);
  assert.deepEqual(zichtbaar, ['medewerkers', 'huisstijl']);
  assert.deepEqual(view.sections.map(element => [element.dataset.section, element.hidden]),
    [['Lijsten', false], ['Werkopdrachten', false], ['Planbord', false]]);
});

test('hoofdmenu zonder enig recht op een onderdeel wordt niet getoond, ook Lijsten niet', async () => {
  const view = setup(async () => ({}), {
    '/api/planning/rechten/mij': { rollen: ['Planner'], beheerder: false,
      rechten: { 'wk.wo': 'bewerk', 'pb.bord': 'geen', 'l.medewerkers': 'geen', 'l.instellingen': 'geen' } }
  });
  await flush(); await flush();
  assert.deepEqual(view.sections.map(element => [element.dataset.section, element.hidden]),
    [['Lijsten', true], ['Werkopdrachten', false], ['Planbord', true]]);
});

test('leveranciers: gekoppelde inhuurmedewerkers openen als subregels onder de leverancier', async () => {
  const view = setup(async () => ({}), {
    '/api/planning/leveranciers': [{ id: 1, actief: true, crediteurnummer: 'TCN', bedrijfsnaam: 'Traffic Control', telefoon: '010', plaats: 'Delft' },
      { id: 2, actief: true, crediteurnummer: 'LEEG', bedrijfsnaam: 'Zonder mensen', telefoon: '', plaats: '' }],
    '/api/planning/inhuurmedewerkers': [
      { id: 'h1', leverancierId: 1, leverancier: 'Traffic Control', naam: 'Abdi M.', functie: null, functies: ['Grondwerker', 'Verkeersregelaar'], telefoon: '0612', email: 'abdi@x.nl', actief: true },
      { id: 'h2', leverancierId: 1, leverancier: 'Traffic Control', naam: 'Abby M.', functie: null, functies: [], telefoon: null, email: null, actief: false }]
  });
  await flush();
  view.lists.find(element => element.dataset.list === 'leveranciers').click();
  await flush(); await flush();
  const all = node => [node, ...(node.children || []).filter(child => typeof child === 'object').flatMap(all)];
  assert(view.requests.includes('/api/planning/inhuurmedewerkers'));
  assert.equal(view.elements.body.children.length, 2, 'standaard dicht');
  const toggle = all(view.elements.body.children[0]).find(node => node.attributes && 'aria-expanded' in node.attributes);
  assert.ok(toggle, 'leverancier met medewerkers heeft een openklapknop');
  assert.match(toggle.textContent, /2/);
  assert.equal(all(view.elements.body.children[1]).some(node => node.attributes && 'aria-expanded' in node.attributes), false, 'zonder medewerkers geen knop');
  toggle.click();
  assert.equal(view.elements.body.children.length, 3);
  const sub = view.elements.body.children[1].textContent;
  assert.match(sub, /Abdi M\./); assert.match(sub, /Grondwerker/); assert.match(sub, /Verkeersregelaar/); assert.match(sub, /0612/); assert.match(sub, /abdi@x\.nl/);
  assert.match(sub, /Abby M\./);
  const opnieuw = all(view.elements.body.children[0]).find(node => node.attributes && 'aria-expanded' in node.attributes);
  assert.equal(opnieuw.attributes['aria-expanded'], 'true');
  opnieuw.click();
  assert.equal(view.elements.body.children.length, 2);
});

test('materieeltarieven: lijst onder Lijsten met actief, categorie, prijs en aantal stukken; wijzigen met If-Match', async () => {
  const afspraak = { id: 't1', actief: true, categorieId: 'c1', categorie: 'Bakwagen', code: 'BAKWAGEN-UUR', omschrijving: 'Bakwagen', eenheid: 'uur', prijs: 20.95, geldigVanaf: null, version: 4, eTag: '"4"', aantalStukken: 46 };
  let saved;
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/planning/materieel-tarieven': [afspraak],
    '/api/planning/materieel-tarieven/categorieen': [{ id: 'c1', naam: 'Bakwagen' }, { id: 'c2', naam: 'Hoogwerker' }],
    '/api/planning/materieel-tarieven/t1/materieel': [{ id: 'm1', code: 'BW035', omschrijving: 'Bakwagen kraan', kenteken: '12-AB-34', vestiging: 'Noord', actief: true, standaard: true }, { id: 'm2', omschrijving: 'Oude bakwagen', kenteken: null, vestiging: null, actief: false, standaard: false }],
    '/api/planning/materieel-tarieven/t1': options => { if (options?.method === 'PUT') { saved = options; return { ...afspraak, prijs: 21.5, version: 5, eTag: '"5"' }; } return afspraak; }
  });
  await flush();
  view.lists.find(element => element.dataset.list === 'materieeltarieven').click();
  await flush(); await flush();
  assert(view.requests.includes('/api/planning/materieel-tarieven'));
  assert.equal(view.elements.title.textContent, 'Materieeltarieven');
  const regel = view.elements.body.children[0].textContent;
  assert.match(regel, /Bakwagen/); assert.match(regel, /20,95/); assert.match(regel, /BAKWAGEN-UUR/); assert.match(regel, /46/);
  view.elements.body.children[0].children.at(-1).children[0].click(); await flush(); await flush();
  const nodes = descendants(view.elements['detail-body']);
  const gekoppeld = view.elements['detail-body'].textContent;
  for (const deel of ['Gekoppeld materieel (2)', 'BW035', 'Bakwagen kraan', '12-AB-34', 'Noord', 'Oude bakwagen']) assert.ok(gekoppeld.includes(deel), deel);
  const prijs = nodes.find(element => element.attributes['aria-label'] === 'Prijs');
  assert.ok(prijs, 'prijsveld in het wijzigscherm');
  assert.ok(nodes.find(element => element.attributes['aria-label'] === 'Actief'), 'actief-schakelaar in het wijzigscherm');
  prijs.value = '21,50'; prijs.events.input();
  view.elements['detail-save'].click(); await flush();
  assert.equal(saved.headers['If-Match'], '"4"');
  assert.equal(JSON.parse(saved.body).prijs, 21.5);
  assert.equal(JSON.parse(saved.body).categorieId, 'c1');
});

test('materiaal is vanuit de lijst aan en uit te zetten met versiecontrole', async () => {
  const artikel = { id: 'a1', naam: 'Zand', categorieId: 'c1', categorie: 'Materiaal', eenheidId: 'e1', eenheid: 'm3', tariefSoort: 'zie_prijs', tarief: null, actief: true, eTag: '"1"' };
  const puts = []; let antwoord = () => ({ ...artikel, actief: false, eTag: '"2"' });
  const view = setup(async () => ({}), {
    '/bff/user': { permissions: { canEditPlanningRecords: true } },
    '/api/articles': [{ ...artikel }],
    '/api/articles/a1': options => { if (options?.method === 'PUT') { puts.push(options); return antwoord(); } return { ...artikel, naam: 'Zand grof', actief: false, eTag: '"3"' }; }
  });
  const schakelaar = () => descendants(view.elements.body).find(element => element.attributes.role === 'switch');
  await flush();
  view.lists.find(element => element.dataset.list === 'artikelen').click();
  await flush();
  assert.equal(view.elements.title.textContent, 'Materiaal');
  assert.notEqual(schakelaar().attributes['aria-readonly'], 'true');
  schakelaar().click();
  await flush();
  assert.equal(puts[0].headers['If-Match'], '"1"');
  assert.deepEqual(JSON.parse(puts[0].body), { naam: 'Zand', categorieId: 'c1', eenheidId: 'e1', tariefSoort: 'zie_prijs', tarief: null, actief: false });
  assert.equal(schakelaar().attributes['aria-checked'], 'false', 'blijft in de lijst staan');

  antwoord = () => ({ status: 412 });
  schakelaar().click();
  await flush();
  assert.equal(puts.length, 2, 'geen automatische herhaling');
  assert.equal(puts[1].headers['If-Match'], '"2"');
  assert.equal(schakelaar().attributes['aria-checked'], 'false');
  assert.match(view.elements.message.textContent, /Zand grof is net door iemand anders gewijzigd/);

  antwoord = () => ({ status: 500 });
  schakelaar().click();
  await flush();
  assert.equal(puts[2].headers['If-Match'], '"3"');
  assert.equal(schakelaar().attributes['aria-checked'], 'false');
  assert.match(view.elements.message.textContent, /Actief opslaan mislukt/);
});
