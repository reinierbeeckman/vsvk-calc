const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const headerScript = fs.readFileSync(path.join(root, 'apps/shared/header.js'), 'utf8');

function renderHeader({ application, external = false, response, opslag = new Map() } = {}) {
  const classes = new Set();
  const label = { textContent: '' };
  const breed = { attributes: {}, events: {}, textContent: '', querySelector: () => label, get label() { return label; }, setAttribute(key, value) { this.attributes[key] = value; }, addEventListener(name, cb) { this.events[name] = cb; } };
  const name = {};
  const roles = {};
  const account = { hidden: true };
  const title = {};
  const active = { setAttribute(key, value) { this[key] = value; } };
  const navigation = {};
  const totals = application === 'calculatie' ? {} : null;
  const bar = { insertBefore(element) { this.totals = element; } };
  const wrap = { append(element) { this.navigation = element; } };
  const holder = {
    dataset: { application, title: 'Testapplicatie', account: external ? 'external' : '' },
    querySelector(selector) { return selector === 'nav.tabs' ? navigation : totals; },
    replaceWith(element) { this.header = element; }
  };
  const header = {
    querySelector(selector) {
      if (selector === '.brand span') return title;
      if (selector.startsWith('[data-application-link=')) return active;
      return { '.account-name': name, '.account-roles': roles, '.account': account, '.bar': bar, '.wrap': wrap, '.account-breed': breed }[selector];
    }
  };
  let fetchCount = 0;
  const window = { localStorage: { getItem: key => opslag.has(key) ? opslag.get(key) : null, setItem: (key, value) => opslag.set(key, String(value)) }, dispatchEvent() {} };
  const documentElement = { classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name), contains: name => classes.has(name) } };
  const document = { currentScript: { previousElementSibling: holder }, createElement: () => header, documentElement };
  const fetch = async () => { fetchCount++; return response || { ok: false }; };
  vm.runInNewContext(headerScript, { window, document, fetch, Set, String, Event: class { constructor(type) { this.type = type; } } });
  return { breed, classes, opslag, window, holder, title, active, account, name, roles, navigation, totals, bar, wrap, fetchCount: () => fetchCount };
}

test('planning toont de ingelogde gebruiker en de actieve applicatie', async () => {
  const view = renderHeader({ application: 'planning', response: { ok: true, json: async () => ({ username: 'jan', roles: ['planning', 'default-roles-vsvk', 'onbekend'] }) } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.name.textContent, 'jan');
  assert.equal(view.roles.textContent, 'Rollen: planning, default-roles-vsvk');
  assert.equal(view.account.hidden, false);
  assert.equal(view.active['aria-current'], 'page');
  assert.equal(view.wrap.navigation, view.navigation);
  assert.equal(view.holder.header.className, 'top no-totals');
});

test('calculatie behoudt de totalen en vult het account zelf', () => {
  const view = renderHeader({ application: 'calculatie', external: true });
  assert.equal(view.fetchCount(), 0);
  assert.equal(view.bar.totals, view.totals);
  assert.equal(view.account.hidden, true);
  view.window.VsvkHeader.setAccount('piet', ['directie']);
  assert.equal(view.name.textContent, 'piet');
  assert.equal(view.roles.textContent, 'Rollen: directie');
  assert.equal(view.account.hidden, false);
});

test('een mislukte accountaanvraag toont geen fictieve gebruiker', async () => {
  const view = renderHeader({ application: 'planning' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.account.hidden, true);
});

test('applicaties gebruiken gedeelde header en externe stylesheets', () => {
  for (const app of ['calculatie', 'planning']) {
    const html = fs.readFileSync(path.join(root, 'apps', app, 'index.html'), 'utf8');
    assert.match(html, /\/shared\/layout\.css/);
    assert.match(html, /\/shared\/header\.js/);
    assert.doesNotMatch(html, /<style\b|\sstyle=/i);
  }
});

test('header en inhoud gebruiken dezelfde gedeelde container', () => {
  const layout = fs.readFileSync(path.join(root, 'apps/shared/layout.css'), 'utf8');
  assert.match(layout, /(?:^|\n)\.wrap\{[^}]*max-width:1500px[^}]*\}/);
  for (const app of ['calculatie', 'planning']) {
    const html = fs.readFileSync(path.join(root, 'apps', app, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'apps', app, `${app}.css`), 'utf8');
    assert.match(html, /<main\s+class="wrap"/);
    assert.doesNotMatch(css, /\.wrap\s*\{/);
  }
});

test('inhoud sluit direct aan op de header', () => {
  for (const app of ['calculatie', 'planning']) {
    const css = fs.readFileSync(path.join(root, 'apps', app, `${app}.css`), 'utf8');
    assert.match(css, /main\{[^}]*padding-block:\s*0\s+60px/);
  }
});

test('lijstregels gebruiken een gedeelde hoverkleur in lichte en donkere modus', () => {
  const layout = fs.readFileSync(path.join(root, 'apps/shared/layout.css'), 'utf8');
  assert.match(layout, /:root\{[^}]*--list-row-hover:/);
  assert.match(layout, /prefers-color-scheme:dark[\s\S]*--list-row-hover:/);
  assert.match(layout, /:root\[data-theme="dark"\]\{[^}]*--list-row-hover:/);
  assert.match(layout, /table:not\(\.price\):not\(\.plan\)\s*>\s*tbody\s*>\s*tr:not\(\.confirm-row\):hover\s*>\s*td\{background:var\(--list-row-hover\)\}/);
});

test('breedvullend: knop wisselt heen en weer, standaard uit, en onthoudt de keuze per gebruiker', () => {
  const opslag = new Map();
  const view = renderHeader({ application: 'planning', external: true, opslag });
  assert.equal(view.classes.has('vsvk-breed'), false, 'standaard de huidige weergave');
  assert.equal(view.breed.attributes['aria-pressed'], 'false');
  view.window.VsvkHeader.setAccount('Jan', ['planning']);
  view.breed.events.click();
  assert.equal(view.classes.has('vsvk-breed'), true);
  assert.equal(view.breed.attributes['aria-pressed'], 'true');
  assert.equal(view.breed.label.textContent, 'Standaard');
  assert.equal(opslag.get('vsvk-breed:jan'), '1');
  view.breed.events.click();
  assert.equal(view.classes.has('vsvk-breed'), false);
  assert.equal(view.breed.label.textContent, 'Breed');
  view.breed.events.click();

  // zelfde gebruiker later: meteen breedvullend (ook vóór het inloggen bekend is)
  const terug = renderHeader({ application: 'planning', external: true, opslag });
  assert.equal(terug.classes.has('vsvk-breed'), true);
  // andere gebruiker: eigen keuze, standaard uit
  terug.window.VsvkHeader.setAccount('piet', ['planning']);
  assert.equal(terug.classes.has('vsvk-breed'), false);
});

test('vestigingkeuze: standaard de eigen vestiging, keuze per gebruiker bewaard, oranje kader bij een andere', () => {
  const view = renderHeader({ application: 'planning', external: true });
  view.window.VsvkHeader.setAccount('Jan', ['planning']);
  const V = view.window.VsvkVestiging;
  const lijst = [{ id: 'v2', naam: 'Rotterdam' }, { id: 'v1', naam: 'Berkel' }];
  assert.equal(V.init(lijst, 'v1'), 'v1');
  assert.equal(V.get(), 'v1');
  assert.equal(V.isAnders(), false);
  assert.equal(view.classes.has('vsvk-andere-vest'), false);
  assert.deepEqual(V.lijst().map(x => x.naam), ['Berkel', 'Rotterdam']);
  const gezien = [];
  V.onChange(id => gezien.push(id));
  V.set('v2');
  assert.equal(V.get(), 'v2');
  assert.equal(V.isAnders(), true);
  assert.equal(view.classes.has('vsvk-andere-vest'), true, 'oranje kader');
  assert.equal(view.opslag.get('vsvk-vest:jan'), 'v2');
  V.set('onbekend');
  assert.equal(V.get(), 'v2', 'onbekende vestiging wordt genegeerd');
  V.set('alle');
  assert.deepEqual(gezien, ['v2', 'alle']);
  V.set('v1');
  assert.equal(view.classes.has('vsvk-andere-vest'), false);
  // opnieuw laden: bewaarde keuze terug
  const view2 = renderHeader({ application: 'planning', external: true, opslag: view.opslag });
  view2.window.VsvkHeader.setAccount('jan', []);
  view.opslag.set('vsvk-vest:jan', 'v2');
  assert.equal(view2.window.VsvkVestiging.init(lijst, 'v1'), 'v2');
  // zonder eigen vestiging: alle vestigingen, geen kader
  const view3 = renderHeader({ application: 'planning', external: true });
  assert.equal(view3.window.VsvkVestiging.init(lijst, null), 'alle');
  assert.equal(view3.classes.has('vsvk-andere-vest'), false);
});

test('deploystatus: balk alleen bij bouwen/uitrollen (recent), klaar na laden en mislukt (recent)', () => {
  const view = renderHeader({ application: 'planning', external: true });
  const w = view.window.VsvkDeploy.weergave;
  const nu = Date.parse('2026-12-12T10:00:00Z'), geladen = Date.parse('2026-12-12T09:55:00Z');
  const st = (fase, min) => ({ fase, bijgewerkt: new Date(nu - min * 60000).toISOString() });
  assert.equal(w(null, geladen, nu), null);
  assert.equal(w(st('bouwen', 1), geladen, nu).klasse, 'upd');
  assert.equal(w(st('uitrollen', 1), geladen, nu).tekst, 'Nieuwe versie wordt geplaatst · de site is zo even weg');
  assert.equal(w(st('bouwen', 45), geladen, nu), null, 'blijft niet eeuwig hangen');
  assert.equal(w(st('klaar', 1), geladen, nu).klasse, 'ok', 'klaar nadat de pagina geladen is: herladen');
  assert.equal(w(st('klaar', 10), geladen, nu), null, 'al klaar voor het laden: niets tonen');
  assert.equal(w(st('mislukt', 30), geladen, nu).klasse, 'err');
  assert.equal(w(st('mislukt', 180), geladen, nu), null);
});
