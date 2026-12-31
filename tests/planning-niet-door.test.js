const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bron = fs.readFileSync(path.join(__dirname, '../apps/planning/niet-door.js'), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));
const V = '2099-01-05', DI = '2099-01-06', VR = '2099-01-02';
const mw = (id, naam, nummer, status) => ({ medewerkerId: id, medewerker: naam, werkbon: nummer ? { nummer, status } : null });
const maak = extra => ({ id: 'w1', nummer: 'WO-1', klant: 'Gemeente', eTag: '"3"', klussen: [
  { id: 'oud', datum: VR, inzetten: [mw('p', 'Piet')] },
  { id: 'a', datum: V, inzetten: [mw('j', 'Jan', 'WB-1', 'uitgereikt'), mw('k', 'Kees', 'WB-2', 'aangemaakt')], materieelInzetten: [{ materieelId: 'x', materieel: 'Bakwagen' }] },
  { id: 'b', datum: DI, inzetten: [] }], ...extra });

function laad(antwoord) {
  const calls = [], meldingen = [], klaar = []; let venster;
  const node = () => ({ events: {}, addEventListener(n, f) { (this.events[n] ||= []).push(f); }, setAttribute() {}, contains: () => false, querySelector: () => null,
    showModal() { this.open = true; }, close() { this.open = false; this.events.close.forEach(f => f()); }, remove() { this.weg = true; } });
  const win = {}, document = { activeElement: null, createElement: () => (venster = node()), body: { append() {} } };
  class Nu extends Date { constructor(...a) { if (a.length) super(...a); else super(2099, 0, 5, 6); } }
  vm.runInNewContext(bron, { window: win, document, Date: Nu, JSON, Promise });
  const request = async (url, opties = {}) => { calls.push({ url, ...opties }); return antwoord(url, opties); };
  const open = extra => win.VsvkNietDoor.open({ request, orderId: 'w1', klusId: 'a', toast: (t, f) => meldingen.push([t, !!f]), klaar: r => klaar.push(plain(r)), ...extra });
  const wijzig = async (nd, value) => { for (const f of venster.events.change) await f({ target: { dataset: { nd }, value } }); };
  const klik = async nd => { const k = { dataset: { nd } }; venster.events.click.forEach(f => f({ target: { closest: () => k } })); for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
  return { model: win.VsvkNietDoor.model, open, wijzig, klik, calls, meldingen, klaar, venster: () => venster, schrijf: () => calls.filter(c => c.method) };
}
const standaard = (order, extra = () => undefined) => (url, o) => extra(url, o) ?? (url.endsWith('/venster') ? { status: 'gepland' } : url.endsWith('/verplaatsen') ? { nietMee: [{ id: 'k', naam: 'Kees', reden: 'is dan al ingepland' }] } : order);

test('gevolgen noemen wie en wat vrijkomt en welke werkbonnen vervallen', () => {
  const { gevolgen } = laad().model, o = maak(), a = o.klussen[1];
  assert.deepEqual(plain(gevolgen('dag', o, a, V)), ['Jan, Kees en Bakwagen komen vrij.', 'Werkbonnen WB-1 en WB-2 vervallen.', 'De andere dagen van deze opdracht blijven staan.']);
  const voorraad = plain(gevolgen('voorraad', o, a, V)).join(' ');
  assert.match(voorraad, /^ma 5 jan en di 6 jan gaan van het planbord\./); assert.doesNotMatch(voorraad, /Piet/, 'gewerkte dag blijft staan');
  assert.match(JSON.stringify(gevolgen('annuleren', o, a, V)), /Dit kun je niet ongedaan maken/);
  const p = JSON.stringify(gevolgen('verplaatsen', o, a, V, { datum: '2099-01-07', nietMee: [{ id: 'k', naam: 'Kees', reden: 'is dan al ingepland' }] }));
  assert.match(p, /Jan en Bakwagen gaan mee naar wo 7 jan/); assert.match(p, /Kees kan niet mee: is dan al ingepland/);
  assert.match(p, /Werkbon WB-2 vervalt/); assert.match(p, /Werkbon WB-1 is al uitgereikt met de oude datum/);
});

test('keuzes die niet kunnen leggen uit waarom', () => {
  const { keuzes } = laad().model, o = maak(), nee = (...x) => Object.fromEntries(keuzes(...x).map(k => [k.id, k.nee]));
  assert.deepEqual(plain(nee(o, o.klussen[1], V, false)), { verplaatsen: '', dag: '', voorraad: '', annuleren: '' });
  assert.match(nee(o, o.klussen[1], V, true).verplaatsen, /al vertrokken/);
  assert.match(nee({ ...o, klussen: [o.klussen[1]] }, o.klussen[1], V, false).dag, /enige dag/);
  assert.deepEqual(Object.keys(nee(maak({ werkvoorraad: true }), null, V, false)), ['annuleren']);
});

test('venster: niets vooraf gekozen, sluiten verandert niets', async () => {
  const f = laad(standaard(maak())); await f.open({ onbewaard: true });
  assert.match(f.venster().innerHTML, /data-nd="ja" disabled/); assert.doesNotMatch(f.venster().innerHTML, /checked/);
  assert.match(f.venster().innerHTML, /nog niet zijn opgeslagen/);
  await f.klik('sluit');
  assert.ok(f.venster().weg); assert.equal(f.schrijf().length, 0); assert.equal(f.klaar.length, 0);
});

test('verplaatsen: eerst een proef, daarna pas echt, met If-Match', async () => {
  const f = laad(standaard(maak())); await f.open();
  await f.wijzig('keuze', 'verplaatsen'); assert.match(f.venster().innerHTML, /data-nd="ja" disabled/);
  await f.wijzig('datum', '2099-01-07');
  assert.deepEqual(JSON.parse(f.schrijf()[0].body), { datum: '2099-01-07', proef: true });
  assert.match(f.venster().innerHTML, /Kees kan niet mee/);
  await f.klik('ja');
  assert.deepEqual([JSON.parse(f.schrijf()[1].body).proef, f.schrijf()[1].headers['If-Match']], [false, '"3"']);
  assert.deepEqual(f.meldingen, [['WO-1 is verplaatst van ma 5 jan naar wo 7 jan. Niet mee: Kees.', false]]);
  assert.equal(f.klaar[0].keuze, 'verplaatsen');
});

test('deze dag, voorraad en annuleren roepen elk hun eigen route aan', async () => {
  for (const [keuze, methode, einde] of [['dag', 'DELETE', '/klussen/a'], ['voorraad', 'POST', '/w1/voorraad'], ['annuleren', 'POST', '/w1/annuleren']]) {
    const f = laad(standaard(maak())); await f.open(); await f.wijzig('keuze', keuze); assert.equal(f.schrijf().length, 0);
    await f.klik('ja');
    assert.deepEqual([f.schrijf().length, f.schrijf()[0].method, f.schrijf()[0].headers['If-Match']], [1, methode, '"3"']);
    assert.ok(f.schrijf()[0].url.endsWith(einde)); assert.equal(f.klaar.length, 1);
  }
});

test('intussen door een ander gewijzigd: niets doen, nieuwste stand laden en opnieuw laten kiezen', async () => {
  const f = laad(standaard(maak(), (u, o) => { if (o.method === 'POST') throw Object.assign(new Error('x'), { status: 412 }); }));
  await f.open(); await f.wijzig('keuze', 'annuleren'); await f.klik('ja');
  assert.match(f.venster().innerHTML, /Iemand anders heeft deze opdracht net gewijzigd/); assert.doesNotMatch(f.venster().innerHTML, /checked/);
  assert.equal(f.calls.filter(c => c.url.endsWith('/werkopdrachten/w1')).length, 2); assert.equal(f.klaar.length, 0);
});
