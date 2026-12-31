(function () {
  'use strict';

  /*
   * Werkbonnen: onderdeel 1 (Maken & printen) en 2 (Binnen & digitaliseren), 1-op-1 naar het klantontwerp
   * (VSVK Planning prototype). Opmaak en markup komen uit het prototype; de CSS wordt daaruit gegenereerd
   * (scripts/extract-prototype-css.js) en geldt alleen binnen #werkbonnen-scherm.
   *
   * Koppeling met de database (alleen bestaande API):
   *   lijst       GET  /api/planning/werkbonnen                    alle werkbonnen met medewerker, klant, tijden
   *   te maken    GET  /api/planning/planbord?from&to              inzetten zonder werkbon
   *   wijzigen    GET + PUT /api/planning/werkopdrachten/{id} met If-Match (nieuwe bon, status, vervallen)
   * Bij 412 wordt het scherm ververst en blijft er niets half opgeslagen; er wordt nooit automatisch herhaald.
   * Onderdeel 3 t/m 6 worden in een volgende stap overgenomen en tonen voorlopig de bonnen die binnen zijn.
   */

  const DAG = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
  const MAAND = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
  const STATUS = ['Aangemaakt', 'Uitgereikt', 'Retour', 'Verwerkt', 'Vervallen'];
  const WBLBL = { Aangemaakt: 'niet uitgereikt', Uitgereikt: 'uitgereikt', Retour: '✓ binnen', Verwerkt: '✓✓ verwerkt', Vervallen: 'vervallen' };
  const GRENS = 18; /* dag D = vertrek van D-1 18:00 t/m D 18:00 */
  const API_STATUS = { Aangemaakt: 'aangemaakt', Uitgereikt: 'uitgereikt', Retour: 'retour', Verwerkt: 'verwerkt', Vervallen: 'vervallen' };
  const UI_STATUS = { niet_geprint: 'Aangemaakt', aangemaakt: 'Aangemaakt', uitgereikt: 'Uitgereikt', retour: 'Retour', binnen: 'Retour', verwerkt: 'Verwerkt', vervallen: 'Vervallen' };

  /* ---------- helpers ---------- */
  const pad = n => String(n).padStart(2, '0');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parseD = s => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return iso(d); };
  const vandaag = () => iso(new Date());
  const isWeekend = s => [0, 6].includes(parseD(s).getDay());
  const maandag = s => addDays(s, -((parseD(s).getDay() + 6) % 7));
  const plannerDag = d => { let x = d; while (isWeekend(x)) x = addDays(x, 1); return x; };
  function weeknr(s) {
    const d = parseD(s); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const w1 = new Date(d.getFullYear(), 0, 4);
    return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  }
  const datumJaar = s => datumKort(s) + ' ' + parseD(s).getFullYear(); // op facturen en proforma's
  const datumKort = s => { const x = parseD(s); return DAG[x.getDay()].slice(0, 2) + ' ' + x.getDate() + ' ' + MAAND[x.getMonth()].slice(0, 3); };
  const dagVol = s => DAG[parseD(s).getDay()] + ' ' + parseD(s).getDate() + ' ' + MAAND[parseD(s).getMonth()];
  const langeDatum = s => { const d = parseD(s); return DAG[d.getDay()] + ' ' + d.getDate() + ' ' + MAAND[d.getMonth()] + ' ' + d.getFullYear(); };
  const korteDatum = s => { if (!s) return ''; const d = parseD(s); return pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear(); };
  const tijd = x => { const m = Math.round(x * 60); return pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60); };
  const tijdD = x => tijd(((x % 24) + 24) % 24) + (x >= 24 - 1e-9 ? ' +1' : x < -1e-9 ? ' −1' : '');
  const uurNu = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60; };
  const werkdagenTussen = (a, b) => { let n = 0, x = a; while (x < b) { x = addDays(x, 1); if (!isWeekend(x)) n++; } return n; };
  /* '07:30:00' → 7.5 ; TimeSpan '00:45:00' of '0.00:45:00' → 0.75 */
  const uur = t => { if (!t) return null; const m = /^(?:(\d+)\.)?(\d{1,2}):(\d{2})/.exec(String(t)); return m ? (+m[1] || 0) * 24 + +m[2] + +m[3] / 60 : null; };
  const nl = (a, b) => String(a || '').localeCompare(String(b || ''), 'nl');
  const al = x => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  /* ---------- toestand ---------- */
  const ui = {
    view: 'alle', dag: null, filter: { status: '', mw: '', q: '' }, sel: new Set(), printSel: new Set(), printSelDag: '',
    scanLog: [], busy: false, modal: null, fout: '', loading: false, wk: {}, ikWO: null, ikConflict: null
  };
  const data = { vestigingen: [], slips: [], nieuw: [], orders: new Map(), dig: new Map(), groepen: new Map(), mist: new Map(), bonKlus: new Map(), afw: [], tel: new Map() };
  /* bediener bij materieel: zonder bediener geen werkbonnen voor die klus (zie planning/bediener.js) */
  function bedienerStand(orders) {
    data.mist = new Map(); data.bonKlus = new Map();
    for (const o of orders || []) for (const j of o.klussen || []) {
      const mist = window.VsvkBediener.ontbreekt(o, j, data.groepen);
      if (mist.length) data.mist.set(j.id, mist);
      for (const i of j.inzetten || []) if (i.werkbon && i.werkbon.nummer) data.bonKlus.set(i.werkbon.nummer, { klusId: j.id, datum: j.datum || String(i.datum).slice(0, 10), mwId: i.medewerkerId || null });
    }
  }
  /* afwezigheid (ziek, verlof …) uit /planbord/beschikbaarheid: medewerker `wie`, hele dag of deel van de dag */
  const afwOp = (mwId, datum) => data.afw.find(a => a.soort !== 'materieel' && a.wie === mwId && a.van <= datum && (a.tot || a.van) >= datum && a.hele !== false) || null;
  const klusVan = r => r._nieuw ? { klusId: r.klusId, datum: r.datum, mwId: r.mwId } : data.bonKlus.get(r.nummer) || null;
  const mistVan = r => { const k = klusVan(r); return (k && data.mist.get(k.klusId)) || []; };
  /* zieke medewerker: zijn bon wordt pas gemaakt of geprint als een collega zijn plek heeft overgenomen */
  const ziekVan = r => { const k = klusVan(r); return k && k.mwId ? afwOp(k.mwId, r.datum) : null; };
  const geblokt = r => mistVan(r).length > 0 || !!ziekVan(r);
  const redenVan = r => ziekVan(r) ? r.mw + ' is ' + String(ziekVan(r).type || 'afwezig').toLowerCase() + ' gemeld · kies een collega, die neemt deze bon over' : window.VsvkBediener.tekst(mistVan(r)) + ' · eerst koppelen, daarna kun je deze bon maken of printen';
  const mistChip = r => ziekVan(r) ? `<span class="chip wbv-mist" title="${esc(redenVan(r))}">${esc(String(ziekVan(r).type || 'afwezig').toLowerCase())} · vervangen</span>` : `<span class="chip wbv-mist" title="${esc(window.VsvkBediener.tekst(mistVan(r)))}. Eerst koppelen op het planbord.">bediener ontbreekt</span>`;
  const koppelKnop = r => { const k = klusVan(r), z = ziekVan(r); return `<button class="btn sm wbkoppel" data-act="naarpb" data-k="${esc(k.klusId)}" data-d="${esc(k.datum)}" title="Open deze klus op het planbord">${z ? 'Vervanger kiezen' : 'Koppelen'}</button>`; };
  const mistRegel = r => geblokt(r) ? `<div class="wbwijz wbmist">⚠ ${esc(redenVan(r))} ${koppelKnop(r)}</div>` : '';
  function meldGeblokt(rijen) {
    const ziek = rijen.filter(ziekVan), bed = rijen.filter(r => !ziekVan(r));
    const namen = [...new Set(bed.flatMap(r => mistVan(r).map(s => s.naam)))];
    const delen = [ziek.length ? 'ziek gemeld: ' + [...new Set(ziek.map(r => r.mw))].join(', ') + ' (kies eerst een vervanger)' : '', bed.length ? 'bediener ontbreekt bij ' + namen.join(', ') : ''].filter(Boolean);
    toast(rijen.length + ' bon' + (rijen.length === 1 ? '' : 'nen') + ' overgeslagen · ' + delen.join(' · ') + '.', true);
  }
  let ctx = null, loadSeq = 0, toastTimer = null;

  function toast(tekst, slecht) {
    let node = document.getElementById('wb-toast');
    if (!node) { node = document.createElement('div'); node.id = 'wb-toast'; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite'); document.body.appendChild(node); }
    node.textContent = tekst; node.className = 'board-toast show' + (slecht ? ' bad' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { node.className = 'board-toast'; }, 4500);
  }

  /* ---------- dagkeuze (gedeeld door onderdeel 1 en 2, blijft staan tot je hem zelf verandert) ---------- */
  function standaardDag() { return uurNu() < 12 ? vandaag() : addDays(vandaag(), 1); }
  function dagStand() {
    if (ui.dag == null) {
      let v = null;
      try { const o = JSON.parse(localStorage.getItem('vsvk-wbdag') || 'null'); if (o && o.v && Math.abs((parseD(o.v === 'alle' ? vandaag() : o.v) - parseD(vandaag())) / 864e5) <= 21) v = o.v; } catch { /* geen opslag */ }
      ui.dag = v || standaardDag();
    }
    return ui.dag;
  }
  function dagZet(v) { ui.dag = v; try { localStorage.setItem('vsvk-wbdag', JSON.stringify({ v })); } catch { /* geen opslag */ } }

  /* ---------- gegevens ---------- */
  function normSlip(x) {
    return {
      id: x.id, nummer: x.nummer, status: UI_STATUS[x.status] || x.status, gewijzigd: !!x.gewijzigdNaUitgifte,
      datum: String(x.datum).slice(0, 10), start: uur(x.startTijd), eind: uur(x.eindTijd),
      mw: x.medewerker || '', functie: x.functie || '', woId: x.werkopdrachtId, wo: x.werkopdrachtNummer || '',
      klant: x.klant || '', oms: x.omschrijving || '', uitgereiktOp: x.uitgereiktOp, binnenOp: x.binnenOp,
      // functie van de plek in Wie & wat nodig; op de bon staat alleen de code (Lijsten › Arbeid)
      functieId: x.functieId ?? null, functieCode: x.functieCode || '', vrij: !!x.zonderTijd // klus zonder vaste tijd
    };
  }
  const ronde = r => addDays(r.datum, Math.floor(((r.start ?? 0) - GRENS) / 24) + 1);
  const verstuurdGewijzigd = w => w.status === 'Uitgereikt' && w.gewijzigd;

  /* ---------- digitaliseren: uren en extra's van de papieren bon (GET/POST/PUT .../registratie) ---------- */
  const hhmm = t => t ? String(t).slice(0, 5) : '';
  const hmNaarUur = v => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim()); return m ? +m[1] + +m[2] / 60 : null; };
  const duurMin = v => { v = String(v ?? '').trim().replace(/\s/g, ''); if (!v) return null; const m = /^(\d{1,3})[:u](\d{1,2})$/.exec(v); if (m) return +m[1] * 60 + +m[2]; const n = parseFloat(v.replace(',', '.')); if (!isFinite(n) || n < 0) return null; return n <= 24 ? Math.round(n * 60) : Math.round(n); };
  const minHm = m => m == null ? '' : Math.floor(m / 60) + ':' + pad(m % 60);
  const urenTxt = x => (Math.round(x * 100) / 100).toLocaleString('nl-NL', { maximumFractionDigits: 2 });
  const hmu = x => { const m = Math.round((+x || 0) * 60); return Math.floor(m / 60) + ':' + pad(m % 60); };
  function regTotaal(r) { const a = hmNaarUur(r.start), b = hmNaarUur(r.eind); if (a == null || b == null) return null; let t = b - a; if (t < 0) t += 24; t -= (parseFloat(String(r.pauze).replace(',', '.')) || 0) / 60; return Math.max(0, t); }
  /* Extra buiten de planning (digitaliseren): soort mens (wie = medewerker-id of 'ext:' + inhuurmedewerker-id, functie, uren),
     materieel (stuk, aantal in de eenheid van de tariefafspraak) of materiaal (artikel, aantal). Verkoop rekent ze af. */
  const EXTRA_SOORTEN = [['mens', '+ Medewerker'], ['materieel', '+ Materieel'], ['materiaal', '+ Materiaal']];
  const extraUitApi = x => ({ soort: x.soort, wie: x.medewerkerId || (x.inhuurmedewerkerId ? 'ext:' + x.inhuurmedewerkerId : ''), functieId: x.functieId ?? null,
    materieelId: x.materieelId || '', artikelId: x.artikelId || '', aantal: x.aantal || '', eenheid: x.eenheid || '', omschr: x.omschrijving || '',
    prijs: x.prijs == null ? '' : String(x.prijs).replace('.', ',') });
  const extraNaarApi = x => {
    const ext = String(x.wie || '').startsWith('ext:');
    return { omschrijving: String(x.omschr || '').slice(0, 300), aantal: String(x.aantal || '').trim().slice(0, 30), eenheid: String(x.eenheid || '').slice(0, 30), soort: x.soort,
      medewerkerId: x.soort === 'mens' && x.wie && !ext ? x.wie : null, inhuurmedewerkerId: x.soort === 'mens' && ext ? x.wie.slice(4) : null,
      functieId: x.soort === 'mens' && x.functieId ? +x.functieId : null, materieelId: x.soort === 'materieel' ? x.materieelId || null : null,
      artikelId: x.soort === 'materiaal' ? x.artikelId || null : null,
      // eigen tarief alleen bij materieel/materiaal dat niet in de lijst staat
      prijs: eigenRegel(x) && prijsGetal(x.prijs) != null ? prijsGetal(x.prijs) : null };
  };
  /* materieel of materiaal met alleen een eigen omschrijving: niet in de lijst, dus met eigen tarief */
  const eigenRegel = x => (x.soort === 'materieel' && !x.materieelId || x.soort === 'materiaal' && !x.artikelId) && !!String(x.omschr || '').trim();
  const prijsGetal = v => { const t = String(v ?? '').trim().replace(/\s|€/g, '').replace(',', '.'); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null; };
  // een extra regel is compleet met een keuze uit de lijst óf een eigen omschrijving (niet in de lijst)
  const vrijeTekst = x => !!String(x.omschr || '').trim();
  const extraCompleet = x => x.soort === 'mens' ? !!x.wie || vrijeTekst(x)
    : x.soort === 'materieel' ? !!x.materieelId || vrijeTekst(x) && prijsGetal(x.prijs) != null
    : x.soort === 'materiaal' ? !!x.artikelId || vrijeTekst(x) && prijsGetal(x.prijs) != null : false;
  function normReg(r) {
    if (!r) return null;
    return {
      start: hhmm(r.start), eind: hhmm(r.eind), reis: minHm(r.reistijdMin), reisTerug: minHm(r.reistijdTerugMin), pauze: r.pauzeMin == null ? '' : String(r.pauzeMin),
      opmerking: r.opmerking || '', extra: (r.extra || []).filter(x => !x.soort || x.soort === 'vrij').map(x => ({ omschr: x.omschrijving || '', aantal: x.aantal || '', eenheid: x.eenheid || '' })),
      extraT: (r.extra || []).filter(x => x.soort && x.soort !== 'vrij').map(extraUitApi),
      overgenomen: r.overgenomenOp ? { door: r.overgenomenDoor || '', op: r.overgenomenOp } : null,
      origineel: r.origineel ? { start: hhmm(r.origineel.start), eind: hhmm(r.origineel.eind), reis: minHm(r.origineel.reistijdMin), pauze: r.origineel.pauzeMin == null ? '' : String(r.origineel.pauzeMin) } : null,
      version: r.version,
      uren: r.uren ? { vertrek: hhmm(r.uren.vertrek), aankomst: hhmm(r.uren.aankomst), vertrekWerk: hhmm(r.uren.vertrekWerk), terug: hhmm(r.uren.terug),
        inkoopMin: r.uren.inkoopMin, inkoopReden: r.uren.inkoopReden || '', vastOp: r.uren.inkoopVastOp || null, vastDoor: r.uren.inkoopVastDoor || '', vastMin: r.uren.inkoopVastMin } : null,
      pauzeMin: r.pauzeMin, geredenKm: r.geredenKm == null ? '' : String(r.geredenKm),
      verkoopMin: r.uren && r.uren.verkoopMin != null ? r.uren.verkoopMin : null, functieId: r.uren && r.uren.functieId != null ? r.uren.functieId : null
    };
  }
  /* kilometers als heel getal 0–2000; leeg = null, ongeldig = undefined */
  const kmGetal = v => { const t = String(v ?? '').trim().replace(/\s*km$/i, '').replace(',', '.'); if (!t) return null; const n = Math.round(Number(t)); return Number.isFinite(n) && n >= 0 && n <= 2000 ? n : undefined; };
  const regVan = w => (data.dig.get(w.id) || {}).reg || null;
  const tijdenNog = w => w.status === 'Retour' && !((regVan(w) || {}).start && (regVan(w) || {}).eind);
  const tijdenNogLijst = () => data.slips.filter(w => tijdenNog(w) && ronde(w) >= addDays(vandaag(), -62))
    .sort((a, b) => ronde(a).localeCompare(ronde(b)) || nl(a.mw, b.mw));
  const tijdStip = iso => { const d = new Date(iso); return isNaN(d) ? '' : korteDatum(iso.slice(0, 10)) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  function papierAnders(r) {
    const o = r && r.origineel; if (!o) return '';
    return ['start', 'eind', 'pauze', 'reis'].some(f => String(o[f] ?? '') !== String(r[f] ?? ''))
      ? ` · op papier stond: ${esc(o.start)}–${esc(o.eind)}${o.pauze ? ', pauze ' + esc(o.pauze) : ''}` : '';
  }
  async function laadDigitaal() {
    try {
      const lijst = await ctx.request('/api/planning/werkbonnen/digitaal');
      data.dig = new Map((lijst || []).map(x => [x.werkbonId, { tel: x.telefoon || null, reg: normReg(x.registratie) }]));
    } catch { /* zonder registraties blijft het scherm bruikbaar; digitaliseren laat dan geen eerdere invoer zien */ }
  }

  /* telefoonnummers voor de ploeg op de bon: eigen medewerkers en inhuur */
  async function laadTelefoons() {
    try {
      const [mws, ihs] = await Promise.all([ctx.request('/api/planning/medewerkers?alle=true').catch(() => []), ctx.request('/api/planning/inhuurmedewerkers').catch(() => [])]);
      data.tel = new Map([...(mws || []).map(m => [m.id, m.telefoon || '']), ...(ihs || []).map(m => ['ih:' + m.id, m.telefoon || ''])]);
    } catch { /* zonder nummers toont de bon een streepje */ }
  }

  /* inzetten zonder werkbon, uit het planbord */
  function maakNieuw(orders) {
    const uit = [];
    for (const o of orders || []) {
      if (/annul|vervallen/i.test(String(o.status || ''))) continue;
      for (const j of o.klussen || []) for (const i of j.inzetten || []) {
        if (i.werkbon) continue;
        uit.push({
          _nieuw: true, id: 'n' + j.id + i.id, key: j.id + '|' + i.id, orderId: o.id, klusId: j.id, inzetId: i.id, mwId: i.medewerkerId || null,
          wo: o.nummer, klant: o.klant, oms: o.korteWerkomschrijving || o.omschrijving || j.omschrijving || '',
          datum: String(i.datum).slice(0, 10), start: uur(i.startTijd ?? j.startTijd), eind: uur(i.eindTijd ?? j.eindTijd),
          mw: i.medewerker || i.inhuurmedewerker || '', optie: !!o.isOptie, vrij: !!j.zonderTijd
        });
      }
    }
    return uit;
  }

  async function laad() {
    const seq = ++loadSeq, eind = window.VsvkLoading?.begin?.() || (() => {});
    ui.loading = true; ui.fout = '';
    try {
      const van = addDays(vandaag(), -4), tot = addDays(vandaag(), 10);
      const [slips, orders, refs] = await Promise.all([
        ctx.request('/api/planning/werkbonnen'),
        ctx.request('/api/planning/planbord?from=' + van + '&to=' + tot).catch(() => []),
        laadDigitaal(),
        laadTelefoons(),
        ctx.request('/api/planning/werkopdrachten/form-referenties').catch(() => ({}))
      ]);
      if (seq !== loadSeq) return;
      data.slips = (slips || []).map(normSlip);
      /* een open venster volgt de bon op nummer, ook als de server een nieuwe versie teruggeeft */
      if (ui.modal && ui.modal.slip) { const nu = data.slips.find(w => w.nummer === ui.modal.slip.nummer); if (nu) ui.modal.slip = nu; }
      /* vestigingkeuze in de header: alleen opdrachten van precies die vestiging */
      const vest = window.VsvkVestiging ? window.VsvkVestiging.get() : 'alle';
      data.orders = new Map((orders || []).filter(o => !vest || vest === 'alle' || o.vestigingId === vest).map(o => [o.id, o]));
      data.groepen = window.VsvkBediener.groepVan(refs);
      data.vestigingen = (refs && refs.vestigingen) || [];
      data.afw = await ctx.request('/api/planning/planbord/beschikbaarheid?from=' + van + '&to=' + tot).then(r => (r && r.afwezigheden) || []).catch(() => []);
      if (seq !== loadSeq) return;
      bedienerStand(orders || []);
      data.nieuw = maakNieuw(orders || []);
    } catch (error) {
      if (seq === loadSeq) ui.fout = 'Werkbonnen laden mislukt: ' + error.message;
    } finally { if (seq === loadSeq) ui.loading = false; eind(); }
    if (seq === loadSeq) render();
  }

  /* ---------- wijzigen via de werkopdracht (If-Match, geen automatische herhaling) ---------- */
  async function muteer(orderId, verander, melding) {
    if (ui.busy) return false;
    if (stapRecht(tabVan(ui.view)) !== 'bewerk') { toast('Je rol mag deze stap alleen bekijken.', true); return false; }
    ui.busy = true;
    try {
      const order = await ctx.request('/api/planning/werkopdrachten/' + orderId);
      const stand = () => new Map(inzettenVan(order).map(x => [x.i.id, JSON.stringify(x.i.werkbon || null)]));
      const voor = stand(), probleem = verander(order);
      if (probleem) { toast(probleem, true); return false; }
      /* alleen de bonnen die veranderen: zo wijzigt dit scherm nooit de planning zelf en volstaat het recht op werkbonnen */
      const na = stand(), bonnen = inzettenVan(order).filter(x => x.i.werkbon && na.get(x.i.id) !== voor.get(x.i.id)).map(({ i }) => ({
        inzetId: i.id, werkbon: { nummer: i.werkbon.nummer, status: i.werkbon.status, gewijzigdNaUitgifte: !!i.werkbon.gewijzigdNaUitgifte,
          uitgereiktOp: i.werkbon.uitgereiktOp || null, binnenOp: i.werkbon.binnenOp || null } }));
      if (bonnen.length) await ctx.request('/api/planning/werkopdrachten/' + orderId + '/werkbonnen', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': order.eTag }, body: JSON.stringify(bonnen)
      });
      if (melding) toast(melding);
      return true;
    } catch (error) {
      toast(error.status === 412 ? 'De werkopdracht is intussen door iemand anders gewijzigd. Het scherm is ververst; probeer het opnieuw.' : 'Opslaan mislukt: ' + error.message, true);
      return false;
    } finally { ui.busy = false; await laad(); }
  }
  const inzettenVan = order => (order.klussen || []).flatMap(j => (j.inzetten || []).map(i => ({ j, i })));
  const perOrder = lijst => { const m = new Map(); lijst.forEach(x => { const k = x.woId || x.orderId; if (!m.has(k)) m.set(k, []); m.get(k).push(x); }); return m; };

  /* nieuw bonnummer: WB-{werkopdrachtvolgnummer}-{nn} */
  function volgendNummer(order, gebruikt) {
    const seq = (/(\d+)\D*$/.exec(String(order.nummer || '')) || [])[1] || '0';
    const pre = 'WB-' + seq.padStart(4, '0') + '-';
    const alle = [...data.slips.map(w => w.nummer), ...inzettenVan(order).map(x => x.i.werkbon && x.i.werkbon.nummer), ...gebruikt];
    const n = alle.reduce((m, nr) => String(nr || '').startsWith(pre) ? Math.max(m, parseInt(String(nr).slice(pre.length)) || 0) : m, 0) + 1;
    const nummer = pre + pad(n); gebruikt.push(nummer); return nummer;
  }
  async function maakBonnen(rijen) {
    const alleNieuw = rijen.filter(r => r._nieuw), stop = alleNieuw.filter(geblokt), nieuw = alleNieuw.filter(r => !geblokt(r)); let n = 0, klaar = 0;
    if (stop.length) meldGeblokt(stop);
    for (const [orderId, lijst] of perOrder(nieuw)) {
      const ok = await muteer(orderId, order => {
        const gebruikt = [];
        for (const r of lijst) {
          const hit = inzettenVan(order).find(x => x.i.id === r.inzetId);
          if (!hit) return 'Een inzet bestaat niet meer.';
          if (order.isOptie) return 'Deze werkopdracht is nog een optie: eerst definitief maken, dan pas werkbonnen.';
          const mist = window.VsvkBediener.ontbreekt(order, hit.j, data.groepen);
          if (mist.length) return window.VsvkBediener.tekst(mist) + ' (' + (order.nummer || '') + '). Koppel eerst een bediener op het planbord.';
          const af = hit.i.medewerkerId && afwOp(hit.i.medewerkerId, String(hit.i.datum || hit.j.datum).slice(0, 10));
          if (af) return (hit.i.medewerker || 'Deze medewerker') + ' is ' + String(af.type || 'afwezig').toLowerCase() + ' gemeld. Kies eerst een vervanger.';
          if (!hit.i.werkbon) { hit.i.werkbon = { nummer: volgendNummer(order, gebruikt), status: 'aangemaakt', gewijzigdNaUitgifte: false, uitgereiktOp: null, binnenOp: null }; n++; }
        }
        return '';
      });
      if (!ok) return klaar; // alleen tellen wat echt is opgeslagen
      klaar = n;
    }
    return klaar;
  }
  async function zetStatus(slips, status, melding) {
    let gelukt = true;
    for (const [orderId, lijst] of perOrder(slips)) {
      const nu = new Date().toISOString();
      const ok = await muteer(orderId, order => {
        for (const w of lijst) {
          const hit = inzettenVan(order).find(x => x.i.werkbon && x.i.werkbon.nummer === w.nummer);
          if (!hit) return w.status === 'Vervallen' ? 'Werkbon ' + w.nummer + ' kan niet worden teruggehaald: ' + (w.mw || 'deze medewerker') + ' staat niet meer op deze klus.' : 'Werkbon ' + w.nummer + ' bestaat niet meer.';
          const b = hit.i.werkbon; b.status = API_STATUS[status];
          if (status === 'Uitgereikt') { b.uitgereiktOp = b.uitgereiktOp || nu; b.gewijzigdNaUitgifte = false; b.binnenOp = null; }
          if (status === 'Aangemaakt') { b.uitgereiktOp = null; b.binnenOp = null; b.gewijzigdNaUitgifte = false; }
          if (status === 'Retour') b.binnenOp = b.binnenOp || nu;
        }
        return '';
      });
      if (!ok) gelukt = false;
    }
    if (gelukt && melding) toast(melding);
    return gelukt;
  }

  /* Printen verandert de status niet (dat doet het vinkje Uitgereikt in de lijst). Een uitgereikte bon die na
   * uitgifte is gewijzigd en opnieuw is geprint, is daarna wel weer actueel: alleen die markering gaat eraf. */
  async function naPrinten(slips) {
    const ws = slips.filter(verstuurdGewijzigd);
    if (!ws.length || stapRecht(tabVan(ui.view)) !== 'bewerk') return;
    for (const [orderId, lijst] of perOrder(ws)) {
      await muteer(orderId, order => {
        for (const w of lijst) { const hit = inzettenVan(order).find(x => x.i.werkbon && x.i.werkbon.nummer === w.nummer); if (hit) hit.i.werkbon.gewijzigdNaUitgifte = false; }
        return '';
      });
    }
  }

  /* ---------- barcode (Code 128-B) en werkbon-voorbeeld ---------- */
  const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];
  const code128B = txt => { const v = [...txt].map(c => c.charCodeAt(0) - 32); let sum = 104; v.forEach((x, i) => { sum += x * (i + 1); }); return [104, ...v, sum % 103, 106].map(i => C128[i]).join(''); };
  function barcodeSvg(txt, h = 44) {
    const runs = []; let x = 10, bar = true;
    for (const ch of code128B(txt)) { const w = +ch; if (bar) runs.push([x, w]); x += w; bar = !bar; }
    const total = x + 10;
    return `<svg class="bc" viewBox="0 0 ${total} ${h}" preserveAspectRatio="none" role="img" aria-label="Streepjescode ${esc(txt)}" style="width:${Math.round(total * 1.25)}px;height:${h}px"><rect width="${total}" height="${h}" fill="#ffffff"/>${runs.map(([a, w]) => `<rect x="${a}" y="0" width="${w}" height="${h}" fill="#000000"/>`).join('')}</svg>`;
  }
  const logo = () => { const n = document.querySelector && document.querySelector('.logo-svg'); return n ? n.outerHTML : '<b class="logo-tekst">VSVK</b>'; };

  /* PDF-knop als dropdown: standaard openen in de browser, of downloaden zodat hij opent in Acrobat (je PDF-programma) */
  function pdfKnop(id, label = 'PDF', primair = false) {
    const k = primair ? 'btn' : 'btn sm';
    return `<span class="pdfsplit"><button class="${k}${primair ? ' primary' : ''}" data-wbpdf="${id}" data-pdfwijze="browser" title="Open de werkbon als PDF in een nieuw tabblad">${label}</button><details class="menu pdfmenu"><summary class="${k}${primair ? ' primary' : ''}" aria-label="PDF-opties">▾</summary><div class="menu-pop"><button type="button" data-wbpdf="${id}" data-pdfwijze="browser">Openen in browser<small>Standaard · nieuw tabblad</small></button><button type="button" data-wbpdf="${id}" data-pdfwijze="acrobat">Openen in Acrobat<small>Downloadt het bestand; het opent in je PDF-programma</small></button></div></details></span>`;
  }
  /* materieel op de werkbon: omschrijving plus ID (zoeknaam/machine-ID en kenteken), zodat de administratie het stuk zonder navragen herkent */
  function matId(x) {
    const naam = String(x.materieel || '').trim().toLowerCase();
    return [x.zoeknaam, x.kenteken].map(v => String(v || '').trim()).filter((v, n, a) => v && v.toLowerCase() !== naam && a.indexOf(v) === n).join(' · ');
  }
  function matCel(lijst) {
    if (!lijst.length) return '—';
    return lijst.map(x => { const id = matId(x); return `<div class="wbmat">${esc(x.materieel || 'Materieel')}${id ? ` <span class="matid">${esc(id)}</span>` : ''}</div>`; }).join('');
  }
  /* code van het type arbeid (Lijsten › Arbeid) voor iemand in de ploeg: van zijn eigen bon, anders van de rol van zijn plek */
  function arbeidCodeVan(x) {
    const bon = x.werkbon && x.werkbon.nummer ? (data.slips || []).find(s => s.nummer === x.werkbon.nummer) : null;
    if (bon && bon.functieCode) return bon.functieCode;
    const delen = String(x.behoefte || '').split('|'), rol = delen[0] === 'mens' ? String(delen[1] || '').trim().toLowerCase() : '';
    const f = rol ? ((data.vkRefs && data.vkRefs.functies) || []).find(y => String(y.naam || '').trim().toLowerCase() === rol) : null;
    return (f && f.code) || '';
  }
  /* vestiging van de werkopdracht, kort ('VSVK Rilland BV' → 'Rilland'): VSVK staat er al als logo boven */
  function vestigingVan(order) {
    const id = order && order.vestigingId; if (!id) return '';
    const lijst = data.vestigingen.length ? data.vestigingen : (window.VsvkVestiging ? window.VsvkVestiging.lijst() : []);
    const naam = String((lijst.find(v => v.id === id) || {}).naam || '').trim();
    return naam.replace(/^VSVK\s+/i, '').replace(/\s+B\.?V\.?$/i, '') || naam;
  }
  function paperHTML(w, order, invul) {
    const hit = order ? inzettenVan(order).find(x => x.i.werkbon && x.i.werkbon.nummer === w.nummer) : null;
    const j = hit ? hit.j : null, i = hit ? hit.i : null;
    const adres = order ? [order.werkadres, [order.werkPostcode, order.werkPlaats].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '';
    const vrij = !!((j && j.zonderTijd) || w.vrij), start = vrij ? null : w.start, eind = vrij ? null : w.eind; // zonder vaste tijd: geen geplande tijden op de bon
    const vertrek = start != null ? start - (uur(j && j.reisHeen) || 0) : null, terug = eind != null ? eind + (uur(j && j.reisTerug) || 0) : null;
    const dag = String(w.datum).slice(0, 10);
    const matVanDag = j ? (j.materieelInzetten || []).filter(m => !m.datum || String(m.datum).slice(0, 10) === dag) : [];
    const ploeg = j ? (j.inzetten || []).filter(x => !x.datum || String(x.datum).slice(0, 10) === dag).map(x => {
      const key = x.medewerkerId || (x.inhuurmedewerkerId ? 'ih:' + x.inhuurmedewerkerId : '');
      const st = uur(x.startTijd ?? j.startTijd);
      const mat = matVanDag.filter(m => (x.medewerkerId && m.medewerkerId === x.medewerkerId) || (x.inhuurmedewerkerId && m.inhuurmedewerkerId === x.inhuurmedewerkerId));
      return { naam: x.medewerker || x.inhuurmedewerker || '', code: arbeidCodeVan(x), tel: data.tel.get(key) || '', ev: !!x.eigenVervoer, vertrek: st != null && !vrij ? st - (uur(j.reisHeen) || 0) : null, mat, jij: !!i && x.id === i.id, inhuur: !x.medewerkerId };
    }).filter(p => p.naam).sort((a, b) => (b.jij - a.jij) || a.naam.localeCompare(b.naam, 'nl')) : [];
    /* materieel dat bij niemand in de ploeg hoort (losse verhuur of nog geen bediener) komt als eigen regel in dezelfde tabel */
    const los = matVanDag.filter(m => !ploeg.some(p => p.mat.includes(m)));
    /* gepland = Wie & wat nodig van de werkopdracht plus de materialen in het klusvenster
       en wat op het planbord extra op deze klus is gesleept */
    const opdrMat = order ? (order.materialen || []) : [];
    const materialen = [...opdrMat.filter(x => !x.extra), ...(j ? (j.materialen || []) : [])].map(x => ({ ...x, omschrijving: x.omschrijving || x.artikelNaam || '', eenheid: x.eenheid || x.artikelEenheid || '' }));
    const klusIds = new Set(((order && order.klussen) || []).map(k => k.id));
    // bestaat de klus niet meer (opnieuw opgebouwd), dan op elke bon van de werkopdracht tonen in plaats van kwijtraken
    const gesleept = opdrMat.filter(x => x.extra && (!x.klusId || !j || x.klusId === j.id || !klusIds.has(x.klusId))).map(x => ({ omschr: x.omschrijving || x.artikelNaam || '', aantal: x.aantal != null ? String(x.aantal).replace('.', ',') : '', eenheid: x.eenheid || x.artikelEenheid || '' })).filter(x => x.omschr);
    // op het planbord extra op deze klus gesleept materiaal staat bij de geplande materialen
    // (extra buiten de planning leg je vast bij digitaliseren, in 'Extra buiten de planning')
    materialen.push(...gesleept.map(x => ({ omschrijving: x.omschr, aantal: x.aantal, eenheid: x.eenheid })));
    const o = order || {}, vestiging = vestigingVan(order);
    const rg = (invul && ui.modal && ui.modal.reg) || regVan(w) || {};
    const IV = (id, v, ph, t) => `<input class="pin" id="${id}" type="${t || 'text'}" value="${esc(v ?? '')}" placeholder="${ph || ''}">`;
    const opgeslagen = regVan(w);
    const extra = ((rg.extra && rg.extra.length) ? rg.extra : opgeslagen ? (opgeslagen.extra || []) : gesleept).slice();
    const regels = invul ? Math.max(3, extra.length) : Math.max(4, extra.length + 2); // op papier altijd ruimte om bij te schrijven
    while (extra.length < regels) extra.push({});
    /* eigen vervoer: op papier alleen als het gepland (of ingevuld) is; bij digitaliseren altijd, want het kan op de dag zelf anders gaan */
    const evAan = !!(i && i.eigenVervoer), kmGepland = evAan && i.eigenVervoerKm != null ? i.eigenVervoerKm + ' km' : '';
    const evHTML = evAan || invul || kmGetal(rg.geredenKm) ? `<h4>Eigen vervoer</h4><table class="wbev"><thead><tr><th>Datum</th><th>Gepland (heen en terug)</th><th>Werkelijk gereden km</th></tr></thead><tbody><tr class="tline"><td>${korteDatum(w.datum)}</td><td>${evAan ? esc(kmGepland || 'eigen vervoer') : 'met VSVK'}</td><td>${invul ? IV('t_km', rg.geredenKm, evAan ? 'km' : 'leeg = met VSVK') : kmGetal(rg.geredenKm) != null ? esc(rg.geredenKm) + ' km' : ''}</td></tr></tbody></table>` : '';
    const tel = t => t ? `<a href="tel:${esc(t.replace(/\s+/g, ''))}">${esc(t)}</a>` : '<span class="geen">geen nummer</span>';
    return `<div class="paper">
    <div class="ph"><div class="phl">${logo()}${vestiging ? `<div class="phvest">${esc(vestiging)}</div>` : ''}${o.internProjectnummer ? `<div class="phord"><span>Projectnummer VSVK</span><b>${esc(o.internProjectnummer)}</b></div>` : ''}</div><div class="bcw">${barcodeSvg(w.nummer)}<span>${esc(w.nummer)}</span></div><div class="t"><b>WERKBON</b><span><b style="display:inline;font:600 12.5px var(--f-mono)">${esc(w.nummer)}</b></span><br><span>${esc(langeDatum(w.datum))}</span></div></div>
    <div class="wbkop"><span class="wbnaam">${esc(w.mw)}</span></div>
    <div class="wbtop">
      <div class="box wbplan"><span class="lbl">Klant &amp; planning</span>
        <div class="wbpgrid">
          <span>Klant</span><b>${esc(w.klant)}</b>
          ${w.wo ? `<span>Werkopdracht</span><b class="wbwo">${esc(w.wo)}</b>` : ''}
          ${o.bestellerNaam ? `<span>Besteller</span><b>${esc(o.bestellerNaam)}</b>` : ''}
          ${vrij ? '<span>Tijd</span><b>geen vaste tijd <span class="wbpsub">schrijf je echte begin- en eindtijd op</span></b>' : `<span>${i && i.eigenVervoer ? 'Vertrek (eigen vervoer)' : 'Vertrek VSVK'}</span><b><span class="wbptijd">${vertrek != null ? tijdD(vertrek) : '—'}</span><span class="wbpsub">aankomst locatie <span class="wbptijd">${start != null ? tijdD(start) : '—'}</span></span></b>`}
          <span>Werkadres</span><b>${esc([o.werkadres, [o.werkPostcode, o.werkPlaats].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '—')}${adres || o.gpsLocatie ? ` <a class="mapslink" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(adres || o.gpsLocatie)}" target="_blank" rel="noopener">📍 Route</a>` : ''}</b>
        </div></div>
      <div class="box wboms"><span class="lbl">Werkomschrijving</span>
        <div class="wbpgrid">
          <span>Omschrijving</span><b>${esc(o.korteWerkomschrijving || w.oms || '—')}</b>
          <span>Ordernr. klant</span><b>${invul && order ? `<input class="pin" id="t_ordernr" value="${esc((o.ordernummers || []).join(', '))}" placeholder="ordernummer" aria-label="Ordernummer klant (geldt voor de hele werkopdracht)" title="Geldt voor de hele werkopdracht">` : esc((o.ordernummers || []).join(', ') || '—')}</b>
          <span>Contact locatie</span><b>${esc([o.contactLocatieNaam, o.contactLocatieTelefoon].filter(Boolean).join(' · ') || '—')}</b>
        </div></div>
    </div>
    <h4>Instructies voor de ploeg</h4>
    <div class="wbwat">${esc(o.instructies || '') || '&nbsp;'}</div>
    ${ploeg.length || los.length ? `<h4>Ploeg op deze klus</h4><table class="ploeg"><thead><tr><th>Naam en telefoon</th><th class="num">Start</th><th>Materieel en ID</th></tr></thead><tbody>${ploeg.map(p => `<tr class="${p.jij ? 'jij' : ''}"><td><b>${esc(p.naam)}</b>${p.code ? ` <span class="plcode">${esc(p.code)}</span>` : ''}${p.jij ? ' <small>(jij)</small>' : p.inhuur ? ' <small>(inhuur)</small>' : ''}<br><span class="tel">${tel(p.tel)}</span>${p.ev ? '<br><small class="evbon">Eigen vervoer</small>' : ''}</td><td class="num"><b class="wbptijd">${p.vertrek != null ? tijdD(p.vertrek) : '—'}</b></td><td>${matCel(p.mat)}</td></tr>`).join('')}${los.map(x => `<tr class="wblos"><td><b>${window.VsvkBediener.isVerhuur(order, x, data.groepen) ? 'Losse verhuur' : 'Nog geen bediener'}</b></td><td class="num">—</td><td>${matCel([x])}</td></tr>`).join('')}</tbody></table>` : ''}
    <h4>Geplande materialen</h4><table><thead><tr><th>Omschrijving</th><th>Aantal</th><th>Eenheid</th></tr></thead><tbody>${materialen.length ? materialen.map(x => `<tr><td>${esc(x.omschrijving || '')}</td><td>${esc(x.aantal)}</td><td>${esc(x.eenheid || '')}</td></tr>`).join('') : '<tr><td colspan="3" class="wbleeg">Geen materialen gepland</td></tr>'}</tbody></table>
    <h4>Uren</h4>
    <table><thead><tr><th>Datum</th><th>Starttijd</th><th>Reistijd heen</th><th>Pauze</th><th>Reistijd terug</th><th>Eindtijd</th><th>Totaal</th></tr></thead><tbody>
      ${invul ? `<tr class="tline"><td>${korteDatum(w.datum)}</td><td>${IV('t_start', rg.start, '', 'time')}</td><td>${IV('t_reis', rg.reis, '0:30')}</td><td>${IV('t_pauze', rg.pauze, 'min')}</td><td>${IV('t_reist', rg.reisTerug, '0:30')}</td><td>${IV('t_eind', rg.eind, '', 'time')}</td><td id="t_tot" class="num">${regTotaal(rg) != null ? hmu(regTotaal(rg)) + ' u' : ''}</td></tr>` : `<tr class="tline"><td>${korteDatum(w.datum)}</td><td>${esc(rg.start)}</td><td>${esc(rg.reis)}</td><td>${rg.pauze ? esc(rg.pauze) + ' min' : ''}</td><td>${esc(rg.reisTerug || '')}</td><td>${esc(rg.eind)}</td><td>${regTotaal(rg) != null ? urenTxt(regTotaal(rg)) + ' u' : ''}</td></tr>
      <tr class="tline"><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`}</tbody></table>
    ${evHTML}<h4>Opmerkingen</h4>${invul ? `<textarea class="pin" id="t_opm" rows="3" aria-label="Opmerkingen">${esc(rg.opmerking || '')}</textarea>` : `<table><tbody><tr><td class="wbopm">${esc(rg.opmerking || '')}</td></tr></tbody></table>`}
    <div class="foot"><span>VSVK · Werkbon ${esc(w.nummer)}</span><span>Lever deze bon na afloop in bij de planning</span></div>
  </div>`;
  }
  /* ---------- PDF downloaden (jsPDF, zelfde opmaak als het prototype) ---------- */
  let jspdfLaden = null, logoPng;
  function laadJsPdf() {
    if (window.jspdf) return Promise.resolve(true);
    if (!jspdfLaden) jspdfLaden = new Promise(res => { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'; sc.onload = () => res(!!window.jspdf); sc.onerror = () => { jspdfLaden = null; res(false); }; document.head.appendChild(sc); });
    return jspdfLaden;
  }
  function maakLogoPng() {
    return new Promise(res => {
      if (logoPng !== undefined) return res(logoPng);
      try {
        const n = document.querySelector('.logo-svg'); if (!n) { logoPng = null; return res(null); }
        let svg = n.outerHTML.replace(/var\(--logo-ink\)/g, '#1a1a1a'); if (!svg.includes('xmlns')) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        const img = new Image();
        img.onload = () => { const c = document.createElement('canvas'); c.width = 1400; c.height = 260; c.getContext('2d').drawImage(img, 0, 0, 1400, 260); try { logoPng = c.toDataURL('image/png'); } catch { logoPng = null; } res(logoPng); };
        img.onerror = () => { logoPng = null; res(null); };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      } catch { logoPng = null; res(null); }
    });
  }
  /* Download: één PDF-bestand (meerdere bonnen = één pagina per bon, gesorteerd per medewerker). Verandert de status niet.
     De PDF is een afdruk van precies dezelfde bon als bij Bekijken (paperHTML), via html2canvas op A4-breedte. */
  let h2cLaden = null;
  function laadHtml2canvas() {
    if (window.html2canvas) return Promise.resolve(true);
    if (!h2cLaden) h2cLaden = new Promise(res => { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js'; sc.onload = () => res(!!window.html2canvas); sc.onerror = () => { h2cLaden = null; res(false); }; document.head.appendChild(sc); });
    return h2cLaden;
  }
  async function bonAlsBeeld(w, order, laag) {
    laag.innerHTML = paperHTML(w, order);
    const paper = laag.querySelector('.paper');
    /* het logo als ingebakken kleur (html2canvas kent geen CSS-variabelen in svg) en links zonder onderstreping */
    paper.querySelectorAll('svg').forEach(svg => { svg.innerHTML = svg.innerHTML.replace(/var\(--logo-ink\)/g, '#1a1a1a'); svg.querySelectorAll('[fill^="var("]').forEach(n => n.setAttribute('fill', '#1a1a1a')); });
    const canvas = await window.html2canvas(paper, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false });
    return canvas;
  }
  async function pdfDownload(slips, naam, wijze = 'download') {
    if (!slips.length) return false;
    const [okPdf, okH2c] = await Promise.all([laadJsPdf(), laadHtml2canvas()]);
    if (!okPdf || !okH2c) { toast('De PDF-bibliotheek kon niet laden. Controleer je verbinding en probeer opnieuw.', true); return false; }
    const orders = new Map();
    for (const w of slips) if (!orders.has(w.woId)) { try { orders.set(w.woId, await orderVan(w.woId)); } catch { orders.set(w.woId, null); } }
    const gesorteerd = [...slips].sort((a, b) => nl(a.mw, b.mw) || a.datum.localeCompare(b.datum) || (a.start ?? 0) - (b.start ?? 0));
    const laag = document.createElement('div'); laag.className = 'pdflaag'; laag.setAttribute('aria-hidden', 'true');
    laag.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;pointer-events:none';
    ctx.container.appendChild(laag);
    const eind = window.VsvkLoading?.begin?.() || (() => {});
    try {
      const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' }), PW = 210, PH = 297, M = 6, BW = PW - 2 * M;
      for (let n = 0; n < gesorteerd.length; n++) {
        const w = gesorteerd[n], canvas = await bonAlsBeeld(w, orders.get(w.woId), laag);
        if (n) pdf.addPage();
        /* altijd één A4 per bon: is hij te lang, dan schaalt hij als geheel (gecentreerd) in plaats van over twee pagina's */
        const hoogMm = canvas.height * (BW / canvas.width), f = pasFactor(hoogMm, PH - 2 * M), bw = BW * f;
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', M + (BW - bw) / 2, M, bw, hoogMm * f);
      }
      const bestand = (naam || (gesorteerd.length === 1 ? 'Werkbon ' + gesorteerd[0].nummer + (gesorteerd[0].mw ? ' ' + gesorteerd[0].mw : '') : 'Werkbonnen ' + korteDatum(gesorteerd[0].datum))).replace(/[\\/:*?"<>|]+/g, '-') + '.pdf';
      const blob = pdf.output('blob');
      if (wijze !== 'download') {
        /* openen in de browser: nieuw tabblad met de PDF (lukt dat niet, dan alsnog downloaden) */
        const url = URL.createObjectURL(new File([blob], bestand, { type: 'application/pdf' }));
        const tab = typeof wijze === 'object' && wijze ? wijze : window.open('', '_blank');
        if (tab && !tab.closed) { tab.location.href = url; setTimeout(() => URL.revokeObjectURL(url), 60000); toast('PDF geopend in een nieuw tabblad: ' + bestand); return true; }
        URL.revokeObjectURL(url);
      }
      /* als neutraal bestand aanbieden: zo toont de browser (Edge/Chrome) de PDF niet zelf in een tabblad, maar slaat hem op voor je PDF-programma */
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' })), a = document.createElement('a');
      a.href = url; a.download = bestand; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(wijze === 'download' ? 'PDF gedownload: ' + bestand + ' · open het bestand, het opent in je PDF-programma (bijv. Acrobat Reader)' : 'Nieuw tabblad geblokkeerd · PDF gedownload: ' + bestand);
      return true;
    } catch (error) {
      toast('PDF maken mislukt: ' + error.message, true); return false;
    } finally { laag.remove(); eind(); }
  }
  async function orderVan(woId) {
    if (data.orders.has(woId) && data.orders.get(woId).__vol) return data.orders.get(woId);
    const order = await ctx.request('/api/planning/werkopdrachten/' + woId);
    order.__vol = true; data.orders.set(woId, order); return order;
  }

  /* Werkbon op één A4: past hij (uitzonderlijk) niet, dan verkleinen we hem in zijn geheel in plaats van hem over twee pagina's te knippen. */
  const A4_PRINT = { breedte: 733, hoogte: 1058 }; // A4 min 8 mm marge, in CSS-pixels (96 dpi)
  const pasFactor = (hoogte, max) => !(hoogte > max) || !(max > 0) ? 1 : Math.floor((max / hoogte) * 1000) / 1000;
  function pasOpEenPagina(laag) {
    const oud = laag.getAttribute('style') || '';
    laag.style.cssText = `display:block;position:absolute;left:-10000px;top:0;width:${A4_PRINT.breedte}px;visibility:hidden`;
    laag.querySelectorAll('.paper').forEach(p => { p.style.zoom = ''; const f = pasFactor(p.getBoundingClientRect().height, A4_PRINT.hoogte); if (f < 1) p.style.zoom = String(f); });
    laag.setAttribute('style', oud);
  }

  /* printen: de bonnen komen in een printlaag; de browser maakt er een PDF van (Opslaan als PDF) */
  async function printBonnen(slips) {
    if (!slips.length) return false;
    const orders = new Map();
    for (const w of slips) if (!orders.has(w.woId)) { try { orders.set(w.woId, await orderVan(w.woId)); } catch { orders.set(w.woId, null); } }
    const gesorteerd = [...slips].sort((a, b) => nl(a.mw, b.mw) || a.datum.localeCompare(b.datum) || (a.start ?? 0) - (b.start ?? 0));
    let laag = ctx.container.querySelector('.printlaag'); if (laag) laag.remove();
    laag = document.createElement('div'); laag.className = 'printlaag';
    laag.innerHTML = gesorteerd.map(w => paperHTML(w, orders.get(w.woId))).join('');
    ctx.container.appendChild(laag);
    pasOpEenPagina(laag);
    if (!document.getElementById('wb-print-css')) {
      const s = document.createElement('style'); s.id = 'wb-print-css';
      s.textContent = '#werkbonnen-scherm .printlaag{display:none}@media print{body *{visibility:hidden}#werkbonnen-scherm .printlaag,#werkbonnen-scherm .printlaag *{visibility:visible}#werkbonnen-scherm .printlaag{display:block;position:absolute;left:0;top:0;width:100%}#werkbonnen-scherm .printlaag .paper{break-after:page;break-inside:avoid;box-shadow:none;border:0}}@page{size:A4;margin:8mm}';
      document.head.appendChild(s);
    }
    try { window.print(); } finally { setTimeout(() => { const l = ctx.container.querySelector('.printlaag'); if (l) l.remove(); }, 400); }
    return true;
  }
  /* maakt ontbrekende bonnen en print ze; Uitgereikt zet je met het vinkje in de lijst */
  async function printRijen(rijen) {
    if (!rijen.length) { toast('Vink eerst bonnen aan.', true); return; }
    const stop = rijen.filter(geblokt);
    if (stop.length) { rijen = rijen.filter(r => !geblokt(r)); if (!rijen.length) { meldGeblokt(stop); return; } }
    const sleutels = new Set(rijen.filter(r => r._nieuw).map(r => r.key));
    if (sleutels.size) {
      const n = await maakBonnen(rijen);
      if (!n) return;
    }
    /* na het maken zijn de nieuwe bonnen terug te vinden op medewerker + werkopdracht + dag */
    const gekozen = rijen.map(r => r._nieuw
      ? data.slips.find(w => w.woId && w.datum === r.datum && w.mw === r.mw && w.wo === r.wo && w.status !== 'Vervallen' && !rijen.some(x => !x._nieuw && x.id === w.id))
      : data.slips.find(w => w.id === r.id)).filter(Boolean);
    if (!gekozen.length) { toast('De werkbonnen zijn gemaakt, maar niet terug te vinden om te printen. Ververs het scherm.', true); return; }
    await printBonnen(gekozen);
    await naPrinten(gekozen);
    ui.printSel = new Set();
    if (stop.length) meldGeblokt(stop);
  }

  /* ---------- weergave ---------- */
  const chip = w => w.status === 'Vervallen' ? `<span class="chip st-Vervallen">vervallen</span>`
    : verstuurdGewijzigd(w) ? `<span class="chip ws-open" title="De planning is gewijzigd nadat de bon is verstuurd">gewijzigd · opnieuw printen</span>`
    : `<span class="chip st-${w.status}">${WBLBL[w.status] || esc(w.status)}</span>`;
  const wijzHTML = w => verstuurdGewijzigd(w) ? `<div class="wbwijz">⚠ Gewijzigd na versturen — <b>opnieuw printen of sturen</b></div>` : '';
  const wkLabel = m => `Week ${weeknr(m)} <span>${esc(datumKort(m))} – ${esc(datumKort(addDays(m, 6)))}</span>`;
  const gepland = w => w.vrij ? 'zonder tijd' : w.start != null ? tijd(w.start) + '–' + tijdD(w.eind ?? w.start) : '—';
  /* Vertrek VSVK in de lijsten: starttijd van de medewerker min de reistijd heen van zijn klus */
  function vertrekUur(w) {
    if (w.start == null || w.vrij) return null;
    if (w._nieuw) {
      const o = data.orders.get(w.orderId), j = o && (o.klussen || []).find(k => k.id === w.klusId);
      return w.start - (uur(j && j.reisHeen) || 0);
    }
    return vertrekVan(w, data.orders.get(w.woId));
  }
  const vertrekCel = w => { const v = vertrekUur(w); return `<td class="nw num wbvert"${v != null && v !== w.start ? ` title="Vertrek VSVK: ${tijd(v)} · reistijd ${Math.round((w.start - v) * 60)} min"` : ''}>${v != null ? tijd(v) : '—'}</td>`; };

  function dagBar(n, woord, zoek, zonderAlle) {
    const st = dagStand(), alle = st === 'alle' || zoek, d = alle ? vandaag() : st, gt = tijd(GRENS);
    return `<div class="wkbar">
    <div class="wknav"><button class="btn" data-act="dagnav" data-n="-1" aria-label="Vorige dag" ${alle ? 'disabled' : ''}>◀</button><div class="wklbl dagl">${alle ? (zoek ? 'Zoeken in alle dagen' : 'Alle dagen') : `<span class="wkchip">Wk ${weeknr(d)}</span> ${esc(dagVol(d).replace(/^./, c => c.toUpperCase()))} <span>vertrek ${esc(datumKort(addDays(d, -1)))} ${gt} t/m ${esc(datumKort(d))} ${gt}</span>`}</div><button class="btn" data-act="dagnav" data-n="1" aria-label="Volgende dag" ${alle ? 'disabled' : ''}>▶</button></div>
    ${zoek ? '' : `<button class="btn sm" data-act="dagnav" data-n="v" ${!alle && d === vandaag() ? 'disabled' : ''}>Vandaag</button><button class="btn sm" data-act="dagnav" data-n="m" ${!alle && d === addDays(vandaag(), 1) ? 'disabled' : ''}>Morgen</button>${zonderAlle ? `<span class="swl" aria-hidden="true" style="visibility:hidden"><span class="sw"></span>Alle dagen</span>` : `<span class="swl"><button class="sw" role="switch" aria-checked="${st === 'alle'}" data-act="dagalle" aria-label="Alle dagen tonen"></button>Alle dagen</span>`}`}
    <span class="hint wkn">${n} ${woord}</span></div>`;
  }
  function rijGroep(rows, datumVan, cols, aan, rij) {
    if (!aan) return rows.map(rij).join('');
    const tel = new Map(); rows.forEach(r => { const m = maandag(datumVan(r)); tel.set(m, (tel.get(m) || 0) + 1); });
    let last = null;
    return rows.map(r => { const m = maandag(datumVan(r)); const h = m !== last ? (last = m, `<tr class="wkrij" style="display:table-row"><td colspan="${cols}"><div class="wkkop"><h3>${wkLabel(m)}</h3><b>${tel.get(m)}</b></div></td></tr>`) : ''; return h + rij(r); }).join('');
  }
  const colgroup = '<colgroup><col class="k-c"><col class="k-nr"><col class="k-mw"><col><col class="k-gp"><col class="k-st"><col class="k-ac"></colgroup>';
  const colgroupVert = '<colgroup><col class="k-c"><col class="k-nr"><col class="k-mw"><col><col class="k-vt"><col class="k-gp"><col class="k-st"><col class="k-ac"></colgroup>';
  const klantCel = r => `${r.wo ? `<span class="wonr">${esc(r.wo)}</span> · ` : ''}${esc(r.klant)}${r.oms ? ` <span class="hint">· ${esc(r.oms)}</span>` : ''}`;

  const openRetour = () => data.slips.filter(w => (w.status === 'Aangemaakt' || w.status === 'Uitgereikt') && ronde(w) <= vandaag());
  const herpLijst = () => data.slips.filter(w => verstuurdGewijzigd(w) && w.datum >= addDays(vandaag(), -1));
  const klaarVoorbij = w => w.vrij ? w.datum < vandaag() : (parseD(w.datum) - parseD(vandaag())) / 36e5 + (w.eind ?? w.start ?? 0) <= uurNu();

  function todoHTML() {
    const nHer = herpLijst().length, nRet = openRetour().filter(klaarVoorbij).length;
    const t = [['printen', nHer, `⚠ ${nHer} gewijzigd, opnieuw printen`, '', ''], ['inleveren', nRet, `${nRet} bon${nRet === 1 ? '' : 'nen'} nog niet binnen`, 'ret', 'info']].filter(x => x[1] > 0);
    return `<div class="todobalk"><b>Te doen</b>${t.length ? t.map(([v, , l, k, soort]) => `<button class="todo ${soort}" data-act="todo" data-v="${v}" data-k="${k}">${esc(l)}</button>`).join('<span class="todopijl" aria-hidden="true">›</span>') : '<span class="todo ok">✓ Niets open: alles is bijgewerkt</span>'}</div>`;
  }

  function maakStrook(D) {
    const gt = tijd(GRENS), tm = data.nieuw.filter(r => ronde(r) === D && !r.optie), nN = tm.length;
    const T = plannerDag(D), tmT = T > D ? data.nieuw.filter(r => ronde(r) >= D && ronde(r) <= T && !r.optie).length : 0;
    const herp = herpLijst().filter(w => ronde(w) === D), optie = data.nieuw.filter(r => ronde(r) === D && r.optie).length;
    const heeftKlus = data.slips.some(w => ronde(w) === D) || data.nieuw.some(r => ronde(r) === D);
    return `<div class="wbstrook ${nN || herp.length ? 'open' : 'klaar'}">
    <span>${herp.length ? `<b class="wbherp">⚠ ${herp.length} verstuurde bon${herp.length === 1 ? '' : 'nen'} gewijzigd · opnieuw printen</b>${nN ? ' · ' : ''}` : ''}${nN ? `<b>${nN} bon${nN === 1 ? '' : 'nen'} nog te maken</b>` : herp.length ? '' : heeftKlus ? '<b>✓ Alle bonnen van deze dag zijn gemaakt</b>' : 'Geen klussen in deze ronde'}${optie ? ` <span class="hint">· ${optie} inzet${optie === 1 ? '' : 'ten'} nog een optie</span>` : ''}</span>
    ${nN ? `<button class="btn primary" data-act="wbmaakdag" data-tot="${D}">Werkbonnen maken (${nN})</button>` : ''}
    ${herp.length ? `<button class="btn ${nN ? '' : 'primary'}" data-act="wbherprint" data-ids="${herp.map(w => w.id).join(',')}">Opnieuw printen (${herp.length})</button>` : ''}
    ${tmT && tmT > nN ? `<button class="btn" data-act="wbmaakdag" data-tot="${T}" title="Vertrek ${esc(datumKort(addDays(D, -1)))} ${gt} t/m ${esc(datumKort(T))} ${gt}">Maken t/m ${esc(datumKort(T))} (${tmT})</button>` : ''}
  </div>`;
  }

  /* Maken & printen: verwerkte bonnen zijn klaar en staan hier niet meer (wel in Verkoop en verder) */
  const inMaken = w => w.status !== 'Verwerkt';
  const maakLijst = () => data.slips.filter(inMaken);
  const statusOptiesMaken = () => STATUS.filter(x => x !== 'Verwerkt');
  function lijstHTML() {
    const f = ui.filter, q = f.q.trim().toLowerCase();
    if (f.status === 'Verwerkt') f.status = '';
    const alle = [...maakLijst()].sort((a, b) => b.datum.localeCompare(a.datum) || nl(b.nummer, a.nummer));
    const rows = alle.filter(w => (!f.status || w.status === f.status) && (!f.mw || w.mw === f.mw) && (!q || [w.nummer, w.wo, w.klant, w.oms, w.mw, w.datum].join(' ').toLowerCase().includes(q)));
    const st = dagStand(), wbAlle = st === 'alle' || !!q;
    if (!wbAlle) {
      const vt = w => w.datum + String(1000 + (w.start ?? 0)).padStart(8, '0');
      const keep = rows.filter(w => ronde(w) === st).sort((a, b) => vt(a).localeCompare(vt(b)) || nl(a.nummer, b.nummer));
      rows.length = 0; rows.push(...keep);
      if (!f.status && !f.mw) data.nieuw.filter(r => ronde(r) === st && !r.optie).forEach(r => rows.push(r));
      rows.sort((a, b) => vt(a).localeCompare(vt(b)) || String(a.nummer || '~').localeCompare(String(b.nummer || '~')));
    }
    const retR = rows.filter(w => !w._nieuw && w.status === 'Retour');
    [...ui.sel].forEach(id => { if (!retR.some(w => w.id === id)) ui.sel.delete(id); });
    const namen = [...new Set(data.slips.map(w => w.mw).filter(Boolean))].sort(nl);
    const nSel = [...ui.sel].length, magMaak = stapRecht('maak') === 'bewerk';
    const rij = w => {
      if (w._nieuw) return `<tr class="wbnieuw ${geblokt(w) ? 'wbgeblokt' : ''}"><td class="c"></td><td class="nw">${geblokt(w) ? mistChip(w) : '<span class="chip wbv-nieuw">nog te maken</span>'}</td><td class="nw">${esc(w.mw)}</td><td class="ell">${klantCel(w)}${mistRegel(w)}</td>${vertrekCel(w)}<td class="nw num">${gepland(w)}</td><td></td><td></td></tr>`;
      const open = w.status === 'Aangemaakt' || w.status === 'Uitgereikt';
      return `<tr class="wbst-${w.status} ${verstuurdGewijzigd(w) ? 'wbherrij' : ''}">
        <td class="c">${w.status === 'Retour' ? `<input type="checkbox" class="wbvink" data-wbsel="${w.id}" ${ui.sel.has(w.id) ? 'checked' : ''} aria-label="${esc(w.nummer)} aanvinken voor verwerken">`
          : open ? `<input type="checkbox" class="wbvink wbuit" data-wbuit="${w.id}" ${w.status === 'Uitgereikt' ? 'checked' : ''} ${magMaak ? '' : 'disabled'} aria-label="${esc(w.nummer)} uitgereikt" title="${w.status === 'Uitgereikt' ? 'Uitgereikt · uitvinken zet de bon terug op niet geprint' : 'Aanvinken als de bon is uitgereikt'}">` : ''}</td>
        <td class="nw num"><b>${esc(w.nummer)}</b></td>
        <td class="nw">${esc(w.mw)}</td>
        <td class="ell">${klantCel(w)}${wijzHTML(w)}${open ? mistRegel(w) : ''}</td>
        ${vertrekCel(w)}
        <td class="nw num">${wbAlle ? `<small class="gpdag">${datumKort(w.datum)}</small>` : ''}${gepland(w)}</td>
        <td class="nw">${chip(w)}</td>
        <td class="nw acties"><button class="btn sm" data-wbview="${w.id}">Bekijk</button>${open && geblokt(w) ? koppelKnop(w) : open ? pdfKnop(w.id) : ''}${w.status === 'Retour' ? `<button class="btn sm" data-act="wbverwerk" data-ids="${w.id}" title="Uren verwerkt en gefactureerd">Verwerkt</button>` : ''}${open ? `<button class="btn sm ghost" data-wbdel="${w.id}" aria-label="Vervallen" title="Bon laten vervallen (nummer blijft bewaard)">✕</button>` : ''}</td>
      </tr>`;
    };
    return `<div class="panel">
 ${dagBar(rows.length, rows.length === 1 ? 'bon' : 'bonnen', !!q)}
    ${wbAlle ? '' : maakStrook(st)}
    <div class="filters wbfilt"><input type="search" id="wbq" placeholder="Zoek op nummer, klant, medewerker…" value="${esc(f.q)}" aria-label="Zoeken"><select id="wbst" aria-label="Status"><option value="">Alle statussen</option>${statusOptiesMaken().map(x => `<option ${f.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select><select id="wbmw" aria-label="Medewerker"><option value="">Alle medewerkers</option>${namen.map(m => `<option ${f.mw === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>${nSel ? `<button class="btn sm primary" data-act="wbverwerk" data-ids="${[...ui.sel].join(',')}">Verwerkt (${nSel})</button>` : retR.length ? '<span class="hint">Vink bonnen aan die binnen zijn om ze op Verwerkt te zetten</span>' : ''}</div>
    ${rows.length ? `<div class="scroll"><table class="rijen wb wbt">${colgroupVert}<thead><tr><th class="c">Uitgereikt</th><th>Werkbon</th><th>Medewerker</th><th>Klant · werkopdracht</th><th title="Tijd waarop de medewerker bij VSVK vertrekt (start min reistijd)">Vertrek VSVK</th><th>Gepland</th><th>Status</th><th></th></tr></thead><tbody>
    ${rijGroep(rows, x => x.datum, 7, wbAlle, rij)}
    </tbody></table></div>` : `<div class="empty">${alle.length ? (wbAlle ? 'Geen werkbonnen gevonden met deze filters.' : 'Geen werkbonnen voor deze dag.') : 'Nog geen werkbonnen.'}</div>`}
  </div>`;
  }

  /* rijen voor "Printen voor de ploeg": bestaande bonnen en nog te maken bonnen van deze ronde */
  function printRijenVan(d) {
    const rijen = [...data.slips.filter(w => w.status !== 'Vervallen' && inMaken(w) && ronde(w) === d), ...data.nieuw.filter(r => ronde(r) === d && !r.optie)];
    return rijen.sort((a, b) => nl(a.mw, b.mw) || a.datum.localeCompare(b.datum) || (a.start ?? 0) - (b.start ?? 0));
  }
  function printenHTML() {
    const st = dagStand(), d = st === 'alle' ? vandaag() : st;
    const rijen = printRijenVan(d);
    if (ui.printSelDag !== d) { ui.printSel = new Set(); ui.printSelDag = d; }
    const sel = ui.printSel; [...sel].forEach(x => { if (!rijen.some(r => r.id === x)) sel.delete(x); });
    const nSel = sel.size, alleAan = rijen.length && nSel === rijen.length;
    [...sel].forEach(x => { const r = rijen.find(y => y.id === x); if (r && geblokt(r)) sel.delete(x); });
    const nMist = rijen.filter(geblokt).length, nKan = rijen.length - nMist;
    const nNieuw = rijen.filter(r => r._nieuw).length, nOud = rijen.filter(r => !r._nieuw && verstuurdGewijzigd(r)).length;
    const nGeprint = rijen.filter(r => !r._nieuw && r.status !== 'Aangemaakt').length, nTe = rijen.length - nGeprint;
    const klaar = rijen.length && !nTe && !nOud && !nNieuw;
    const strook = `<div class="wbstrook ${klaar ? 'klaar' : 'open'}"><span>${!rijen.length ? 'Niemand ingepland in deze ronde' : klaar ? '<b>✓ Alle bonnen van deze dag zijn uitgereikt</b>' : `<b>${nTe} nog niet uitgereikt</b>${nNieuw ? ` · ${nNieuw} nog te maken (gebeurt bij printen)` : ''}${nOud ? ` · <b class="wbherp">⚠ ${nOud} gewijzigd · opnieuw printen</b>` : ''}${nMist ? ` · <b class="wbherp">⚠ ${nMist} geblokkeerd · ${[rijen.some(r => geblokt(r) && ziekVan(r)) ? 'ziek gemeld' : '', rijen.some(r => geblokt(r) && !ziekVan(r)) ? 'bediener ontbreekt' : ''].filter(Boolean).join(' / ')}</b>` : ''} <span class="hint">· ${nGeprint} van ${rijen.length} uitgereikt</span>`}</span>
    <button class="btn" data-act="printsel" ${nSel ? '' : 'disabled'}>Aangevinkte printen (${nSel})</button><button class="btn ${klaar ? '' : 'primary'}" data-act="printdag" ${nKan ? '' : 'disabled'}>Alle bonnen printen (${nKan})</button></div>`;
    const filt = rijen.length ? `<div class="wbfilt"><span class="hint">Aanvinken:</span><button class="btn sm" data-act="pselset" data-v="alle">Alles</button><button class="btn sm" data-act="pselset" data-v="ongeprint">Nog niet uitgereikt</button><button class="btn sm" data-act="pselset" data-v="verouderd">Gewijzigd</button><button class="btn sm ghost" data-act="pselset" data-v="geen" ${nSel ? '' : 'disabled'}>Niets</button><span class="hint wbfilt-r">Eén PDF, gesorteerd per medewerker · Uitgereikt vink je aan in de lijst Werkbonnen</span></div>` : '';
    const tabel = rijen.length ? `<div class="scroll"><table class="rijen wbt">${colgroupVert}<thead><tr><th class="c"><input type="checkbox" class="wbvink" data-pselall="1" ${alleAan ? 'checked' : ''} aria-label="Alles aanvinken"></th><th>Werkbon</th><th>Medewerker</th><th>Klant · werkopdracht</th><th title="Tijd waarop de medewerker bij VSVK vertrekt (start min reistijd)">Vertrek VSVK</th><th>Gepland</th><th>Status</th><th></th></tr></thead><tbody>
    ${rijen.map(r => `<tr class="prow ${sel.has(r.id) ? 'gekozen' : ''} ${!r._nieuw && r.status !== 'Aangemaakt' && !verstuurdGewijzigd(r) ? 'klaar' : ''}"><td class="c"><input type="checkbox" class="wbvink" data-psel="${r.id}" ${sel.has(r.id) ? 'checked' : ''} ${geblokt(r) ? 'disabled title="Bediener ontbreekt: eerst koppelen"' : ''} aria-label="${esc(r.mw)} aanvinken"></td><td class="nw num"><b>${r._nieuw ? '—' : esc(r.nummer)}</b></td><td class="nw">${esc(r.mw)}</td><td class="ell">${klantCel(r)}${mistRegel(r)}</td>${vertrekCel(r)}<td class="nw num">${gepland(r)}</td><td class="nw">${geblokt(r) ? mistChip(r) : r._nieuw ? '<span class="chip wbv-nieuw">nog te maken</span>' : chip(r)}</td><td class="nw acties">${r._nieuw ? '' : `<button class="btn sm" data-wbview="${r.id}">Bekijk</button>`}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Er staat niemand ingepland in deze ronde.</div>';
    return `<div class="panel">${dagBar(rijen.length, rijen.length === 1 ? 'bon' : 'bonnen', false, true)}${strook}${filt}${tabel}</div>`;
  }

  /* Binnen & digitaliseren: Digitaliseren (nog te doen) of de overgenomen tijden met ✎ om een tikfout te herstellen */
  function digitaalActie(w, bin) {
    if (!bin) return '';
    const mag = stapRecht('binnen') === 'bewerk';
    if (tijdenNog(w)) return `<button class="btn sm primary" data-wbtijd="${w.id}" title="Neem alles 1-op-1 over van de papieren bon"${mag ? '' : ' disabled'}>Digitaliseren</button>`;
    const r = regVan(w); if (!r || !r.start) return '';
    const tt = `${esc(r.start)}–${esc(r.eind)}${r.pauze && r.pauze !== '0' ? ' · p' + esc(r.pauze) : ''}`;
    return w.status === 'Verwerkt' || !mag ? `<span class="overgen">${tt}</span>` : `<button class="btn link sm overgen" data-wbtijd="${w.id}" title="Gedigitaliseerd · klik om een tikfout te herstellen">${tt} ✎</button>`;
  }

  function inleverenHTML() {
    const nu = vandaag();
    const alleOpen = openRetour().sort((a, b) => a.datum.localeCompare(b.datum) || nl(a.mw, b.mw));
    const rSt = dagStand(), rAlle = rSt === 'alle', open = rAlle ? alleOpen : alleOpen.filter(w => ronde(w) === rSt);
    const andere = new Map(); if (!rAlle) alleOpen.filter(w => ronde(w) !== rSt).forEach(w => { const m = ronde(w); andere.set(m, (andere.get(m) || 0) + 1); });
    const binnenL = rAlle ? [] : data.slips.filter(w => (w.status === 'Retour' || w.status === 'Verwerkt') && ronde(w) === rSt);
    const nogT = rAlle ? tijdenNogLijst() : binnenL.filter(tijdenNog);
    const volg = w => tijdenNog(w) ? 0 : (w.status === 'Retour' || w.status === 'Verwerkt') ? 2 : 1;
    const rijenR = rAlle ? [...nogT, ...open].sort((a, b) => ronde(a).localeCompare(ronde(b)) || volg(a) - volg(b) || nl(a.mw, b.mw)) : [...open, ...binnenL].sort((a, b) => volg(a) - volg(b) || nl(a.mw, b.mw) || nl(a.nummer, b.nummer));
    const log = ui.scanLog, klaar = !open.length && (binnenL.length || rAlle);
    const strook = `<div class="wbstrook ${klaar ? 'klaar' : 'open'} scanstrook"><label for="scanin"><b>Scan of typ werkbonnummer</b></label><input id="scanin" autocomplete="off" placeholder="WB-0412-01" autofocus><span class="hint">Enter = binnen</span>
    <span class="wbstrook-tel">${rAlle ? `<b>${open.length}</b> nog niet retour` : `<b>${open.length}</b> open · <b>${binnenL.length}</b> binnen`}${nogT.length ? ` · <b class="nogt">${nogT.length}</b> nog te digitaliseren` : ''}</span></div>`;
    const filt = `<div class="wbfilt">${log.length ? `<span class="scanlog">${log.slice(-10).reverse().map(x => `<span class="${x.ok ? '' : 'nee'}" title="${esc(x.msg)}">${x.ok ? '✓' : '✕'} ${esc(x.nr)}</span>`).join('')}</span>` : ''}${andere.size ? `<span class="hint">Ook nog open:</span>${[...andere.entries()].sort().map(([m, n]) => `<button class="btn sm ${werkdagenTussen(m, nu) >= 3 ? 'oud' : ''}" data-act="dagspring" data-m="${m}">${esc(datumKort(m))} · ${n}</button>`).join('')}` : ''}<span class="hint wbfilt-r">Oranje: 2 werkdagen buiten · rood: langer</span></div>`;
    const rij = w => {
      const bin = w.status === 'Retour' || w.status === 'Verwerkt', oud = werkdagenTussen(ronde(w), nu);
      return `<tr class="retrow ${bin ? 'binnen' : oud >= 3 ? 'ouder2' : oud >= 2 ? 'ouder1' : ''}"><td class="c"><input type="checkbox" class="wbvink" data-retour="${w.id}" ${bin ? 'checked' : ''} ${w.status === 'Verwerkt' ? 'disabled title="Al verwerkt: zet de status terug in Alle werkbonnen"' : ''} aria-label="${esc(w.nummer)} ${bin ? 'binnen, klik om terug te zetten' : 'is binnen'}"></td><td class="nw num"><b>${esc(w.nummer)}</b></td><td class="nw">${esc(w.mw)}</td><td class="ell">${klantCel(w)}</td><td class="nw num">${gepland(w)}</td><td class="nw">${chip(w)}${!bin && oud >= 2 ? ` <span class="leeft ${oud >= 3 ? 'o2' : 'o1'}">${oud} werkdagen buiten</span>` : ''}</td><td class="nw acties">${digitaalActie(w, bin)}<button class="btn sm" data-wbview="${w.id}">Bekijk</button></td></tr>`;
    };
    let tabel;
    if (rijenR.length) {
      let body;
      if (rAlle) {
        const g = new Map(); rijenR.forEach(w => { const d = ronde(w); if (!g.has(d)) g.set(d, []); g.get(d).push(w); });
        body = [...g.entries()].map(([d, ws]) => { const oud = werkdagenTussen(d, nu); return `<tr class="wkrij" style="display:table-row"><td colspan="7"><div class="wkkop"><h3>${esc(langeDatum(d))} <span class="leeft ${oud >= 3 ? 'o2' : oud >= 2 ? 'o1' : ''}">${oud === 0 ? 'vandaag' : oud + ' werkdag' + (oud > 1 ? 'en' : '') + ' buiten'}</span></h3><b>${ws.length}</b></div></td></tr>` + ws.map(rij).join(''); }).join('');
      } else body = rijenR.map(rij).join('');
      tabel = `<div class="scroll"><table class="rijen wbt ret">${colgroup}<thead><tr><th class="c">Binnen</th><th>Werkbon</th><th>Medewerker</th><th>Klant · werkopdracht</th><th>Gepland</th><th>Status</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`;
    } else tabel = `<div class="empty">${rAlle ? '✓ Alle werkbonnen tot en met vandaag zijn binnen.' : (rSt > nu ? 'Deze dag ligt nog in de toekomst; bonnen tellen pas mee als het werk gedaan is.' : 'Geen bonnen in deze ronde.')}</div>`;
    return `<div class="panel">${dagBar(rijenR.length, rijenR.length === 1 ? 'bon' : 'bonnen', false)}${strook}${filt}${tabel}</div>`;
  }

  /* onderdeel 3 t/m 6: volgen in een volgende stap */
  function volgendeStapHTML(v) {
    const titel = { inkoop: 'Inkoop', werk: 'Verkoop', uren: 'Verkoop', proforma: 'Proforma & factuur', selfbill: 'Self-bill ZZP' }[v] || v;
    const binnen = data.slips.filter(w => w.status === 'Retour' || w.status === 'Verwerkt').sort((a, b) => b.datum.localeCompare(a.datum) || nl(b.nummer, a.nummer));
    return `<div class="panel"><div class="wbstrook open"><span><b>${esc(titel)}</b> <span class="hint">· dit onderdeel wordt in een volgende stap overgenomen en aan de API gekoppeld</span></span></div>
    ${binnen.length ? `<div class="scroll"><table class="rijen wbt">${colgroup}<thead><tr><th class="c"></th><th>Werkbon</th><th>Medewerker</th><th>Klant · werkopdracht</th><th>Gepland</th><th>Status</th><th></th></tr></thead><tbody>${binnen.map(w => `<tr><td class="c"></td><td class="nw num"><b>${esc(w.nummer)}</b></td><td class="nw">${esc(w.mw)}</td><td class="ell">${klantCel(w)}</td><td class="nw num"><small class="gpdag">${datumKort(w.datum)}</small>${gepland(w)}</td><td class="nw">${chip(w)}</td><td class="nw acties"><button class="btn sm" data-wbview="${w.id}">Bekijk</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Geen werkbonnen die binnen zijn.</div>'}</div>`;
  }

  /* ===== stap 3: Inkoop vaststellen per werkopdracht, per werkbon (1-op-1 het prototype) =====
   * Gegevens: /planbord (klussen, inzet, geplande tijden), /werkbonnen (status) en /werkbonnen/digitaal (tijden,
   * vaststelling). Schrijven: PUT .../uren, POST .../inkoop/vaststellen en .../inkoop/heropen (versie per bon). */
  const tMin = x => { x = String(x ?? '').trim().replace(/\s/g, ''); if (!x) return null; let m = /^(\d{1,2})[:.,u](\d{2})$/.exec(x) || /^(\d{1,2})(\d{2})$/.exec(x); if (m) { const h = +m[1], mi = +m[2]; return h <= 24 && mi < 60 ? h * 60 + mi : null; } m = /^(\d{1,2})$/.exec(x); return m && +m[1] <= 24 ? +m[1] * 60 : null; };
  const kTxt = m => m == null ? '' : pad(Math.floor((((m % 1440) + 1440) % 1440) / 60)) + ':' + pad((((m % 1440) + 1440) % 1440) % 60);
  const dTxt = m => hmu((+m || 0) / 60);
  const wkStand = k => { const st = (ui.wk || {})[k]; return st === 'alle' ? 'alle' : (st || maandag(vandaag())); };
  const isoJaar = s => { const d = parseD(s); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); return d.getFullYear(); };
  const wkLabelJ = m => `Week ${weeknr(m)}${isoJaar(m) !== isoJaar(vandaag()) ? ' · ' + isoJaar(m) : ''} <span>${esc(datumKort(m))} – ${esc(datumKort(addDays(m, 6)))}</span>`;
  function weekBar(k, n, woord) {
    const st = wkStand(k), alle = st === 'alle', nu = st === maandag(vandaag());
    return `<div class="wkbar">
    <div class="wknav"><button class="btn" data-act="wk" data-k="${k}" data-n="-1" aria-label="Vorige week" ${alle ? 'disabled' : ''}>◀</button><div class="wklbl">${alle ? 'Alle weken' : wkLabelJ(st)}</div><button class="btn" data-act="wk" data-k="${k}" data-n="1" aria-label="Volgende week" ${alle ? 'disabled' : ''}>▶</button></div>
    <button class="btn sm" data-act="wk" data-k="${k}" data-n="0" ${nu ? 'disabled' : ''}>Deze week</button><span class="swl"><button class="sw" role="switch" aria-checked="${st === 'alle'}" data-act="wkalle" data-k="${k}" aria-label="Alle weken tonen"></button>Alle weken</span>
    <span class="hint wkn">${n} ${woord}</span></div>`;
  }
  const magAfronden = () => !!(ctx && ctx.afronden);
  function ikBereik() { const st = wkStand('ik'), v = vandaag(); return st === 'alle' ? { st, van: addDays(v, -62), tot: v, alle: true } : { st, van: st, tot: addDays(st, 6), alle: false }; }
  async function laadInkoop(force) {
    const b = ikBereik(), key = b.van + '|' + b.tot;
    if (!force && data.ik && data.ik.key === key) return;
    data.ik = { key, orders: (data.ik && data.ik.key === key && data.ik.orders) || [], laden: true, fout: '' }; render();
    const eind = window.VsvkLoading?.begin?.() || (() => {});
    try {
      const [orders] = await Promise.all([ctx.request('/api/planning/planbord?from=' + b.van + '&to=' + b.tot), force ? laadDigitaal() : null,
        data.vkRefs ? null : ctx.request('/api/planning/verkoop/referenties').then(refs => { data.vkRefs = refs; })]); // wie zzp'er is (die krijgt ook inkoop)
      if (data.ik.key === key) data.ik = { key, orders: orders || [], laden: false, fout: '' };
    } catch (error) { if (data.ik.key === key) data.ik = { key, orders: [], laden: false, fout: 'Inkoop laden mislukt: ' + error.message }; }
    finally { eind(); }
    render();
  }
  function bonTijden(reg) {
    const u = reg && reg.uren; if (!u) return null;
    let v = tMin(u.vertrek), a = tMin(u.aankomst), e = tMin(u.vertrekWerk), t = tMin(u.terug); if (v == null || t == null) return null;
    if (a == null) a = v; if (e == null) e = t; const q = [v, a, e, t]; for (let i = 1; i < 4; i++) { while (q[i] < q[i - 1]) q[i] += 1440; } [v, a, e, t] = q;
    const pauze = Math.max(0, Math.round(+reg.pauzeMin || 0)), bruto = t - v, tot = Math.max(0, bruto - pauze), reis = (a - v) + (t - e);
    return { v, a, e, t, pauze, bruto, tot, reis };
  }
  /* per werkopdracht de dagen met klussen (t/m vandaag) en de werkbonnen van eigen medewerkers */
  function ikLijst() {
    const b = ikBereik(), v = vandaag(), perNummer = new Map(data.slips.map(w => [w.nummer, w])), m = new Map();
    for (const o of (data.ik && data.ik.orders) || []) for (const j of o.klussen || []) {
      const d = String(j.datum || j.startDatum || '').slice(0, 10); if (!d || d < b.van || d > b.tot || d > v) continue;
      const key = 'w_' + o.id; if (!m.has(key)) m.set(key, { key, wo: o, dagen: new Map(), bon: [] });
      const x = m.get(key); if (!x.dagen.has(d)) x.dagen.set(d, []); x.dagen.get(d).push(j);
      const rh = Math.round((uur(j.reisHeen) || 0) * 60), rt = Math.round((uur(j.reisTerug) || 0) * 60);
      for (const i of j.inzetten || []) {
        const ih = !i.medewerkerId && i.inhuurmedewerkerId ? inhuurVan(i.inhuurmedewerkerId) : null;
        if (!i.werkbon || !(i.medewerkerId || (ih && ih.zzp)) || (i.datum && String(i.datum).slice(0, 10) !== d)) continue;
        const w = perNummer.get(i.werkbon.nummer); if (!w || w.status === 'Vervallen') continue;
        const st0 = Math.round((uur(i.startTijd ?? j.startTijd) ?? 7) * 60), e0 = Math.round((uur(i.eindTijd ?? j.eindTijd) ?? 15) * 60);
        const pv = st0 - rh, pt = (e0 <= st0 ? e0 + 1440 : e0) + rt;
        x.bon.push({ w, j, i, datum: d, pv, pt, reg: regVan(w) });
      }
    }
    let ws = [...m.values()].map(x => {
      x.dagen = [...x.dagen.entries()].sort((a, c) => a[0].localeCompare(c[0])).map(([datum, ks]) => ({ datum, ks }));
      x.van = x.dagen[0].datum;
      x.bon.forEach(o => { o.bt = bonTijden(o.reg); o.st = ikStaat(o); });
      x.bon.sort((a, c) => a.datum.localeCompare(c.datum) || a.pv - c.pv || nl(a.w.mw, c.w.mw));
      x.tel = {}; x.bon.forEach(o => { x.tel[o.st] = (x.tel[o.st] || 0) + 1; });
      x.sig = x.bon.filter(o => o.st === 'open' && ikSignalen(o, x).length).length;
      x.klaar = x.bon.length > 0 && x.bon.every(o => o.st === 'vast');
      return x;
    }).filter(x => x.bon.length);
    if (b.alle) ws = ws.filter(x => !x.klaar);
    return ws.sort((a, c) => a.van.localeCompare(c.van) || nl(a.wo.nummer || '~', c.wo.nummer || '~'));
  }
  /* eigen vervoer: gepland met eigen auto, of op de bon staan gereden kilometers */
  const kmVan = reg => reg ? kmGetal(reg.geredenKm) : null;
  const opEigen = (i, reg) => !!(i && i.eigenVervoer) || kmVan(reg) > 0;
  const kmMist = (i, reg) => !!(i && i.eigenVervoer) && kmVan(reg) == null;
  const ikVast = o => !!((o.reg && o.reg.uren && o.reg.uren.vastOp) || o.w.status === 'Verwerkt');
  function ikStaat(o) { if (ikVast(o)) return 'vast'; if (o.w.status === 'Aangemaakt' || o.w.status === 'Uitgereikt') return 'buiten'; if (!o.bt) return 'tik'; return 'open'; }
  const IK_ST = { vast: ['✓ vastgesteld', 'ok'], open: ['controleren', 'klaar'], tik: ['nog digitaliseren', 'open'], buiten: ['nog niet binnen', 'wacht'] };
  function ikVerschil(a, b) { let d = ((a - b) % 1440 + 1440) % 1440; if (d > 720) d -= 1440; return d; }
  const ikTxt = d => (d > 0 ? '+' : '−') + dTxt(Math.abs(d));
  const absMin = (datum, m) => Math.round(parseD(datum).getTime() / 6e4) + m;
  function ikSignalen(o, x) {
    const bt = o.bt; if (!bt) return []; const out = [];
    const dv = ikVerschil(bt.v, o.pv), dt = ikVerschil(bt.t, o.pt);
    if (!o.j.zonderTijd && Math.abs(dv) > 15) out.push({ n: Math.abs(dv) > 60 ? 2 : 1, t: `vertrek ${ikTxt(dv)} t.o.v. planning (${kTxt(o.pv)})` });
    if (!o.j.zonderTijd && Math.abs(dt) > 15) out.push({ n: Math.abs(dt) > 60 ? 2 : 1, t: `terug ${ikTxt(dt)} t.o.v. planning (${kTxt(o.pt)})` });
    for (const c of x.bon) {
      if (c === o || c.j.id !== o.j.id || !c.bt) continue;
      if (Math.abs(ikVerschil(bt.v, c.bt.v)) > 15 || Math.abs(ikVerschil(bt.t, c.bt.t)) > 15) out.push({ n: 1, t: `andere tijden dan ${c.w.mw} (${kTxt(c.bt.v)}–${kTxt(c.bt.t)})` });
    }
    if (kmMist(o.i, o.reg)) out.push({ n: 2, t: 'gereden kilometers ontbreken (eigen vervoer)' });
    if (bt.tot > 600) out.push({ n: 2, t: `lange dag: ${dTxt(bt.tot)}` });
    if (!bt.pauze && bt.tot - bt.reis > 330) out.push({ n: 1, t: 'geen pauze geschreven' });
    const nachtDag = y => !y.j.zonderTijd && y.pv < 0 && y.bt.v >= 720 ? -1440 : !y.j.zonderTijd && y.pv >= 1080 && y.bt.v < 360 ? 1440 : 0;
    const mijn = { s: absMin(o.datum, bt.v) + nachtDag(o), e: absMin(o.datum, bt.t) + nachtDag(o) };
    for (const y of ikLijst.cache || []) for (const c of y.bon) {
      if (c === o || (c.i.medewerkerId || c.i.inhuurmedewerkerId) !== (o.i.medewerkerId || o.i.inhuurmedewerkerId) || !c.bt) continue;
      const s2 = absMin(c.datum, c.bt.v) + nachtDag(c), e2 = absMin(c.datum, c.bt.t) + nachtDag(c);
      if (mijn.s < e2 && s2 < mijn.e) out.push({ n: 2, t: `overlapt met ${c.w.nummer}, vaststellen kan pas als dit klopt` });
    }
    return out;
  }
  function ikStip(x, d) {
    const bs = x.bon.filter(o => o.datum === d.datum), c = !bs.length ? 'nog' : bs.every(o => o.st === 'vast') ? 'ok' : bs.some(o => o.st === 'open') ? 'klaar' : bs.some(o => o.st === 'tik') ? 'open' : 'wacht';
    return `<span class="wlstip wl-${c}" title="${esc(dagVol(d.datum))}">${esc(DAG[parseD(d.datum).getDay()].slice(0, 2))}</span>`;
  }
  const woKop = o => o.korteWerkomschrijving || o.omschrijving || '';
  function inkoopHTML() {
    if (!data.ik || data.ik.key !== ikBereik().van + '|' + ikBereik().tot) { setTimeout(() => laadInkoop(), 0); return '<div class="panel"><div class="empty">Inkoop laden…</div></div>'; }
    if (data.ik.fout) return `<div class="panel"><div class="empty">${esc(data.ik.fout)}</div></div>`;
    ikLijst.cache = null; const ws = ikLijst(); ikLijst.cache = ws; const b = ikBereik();
    ws.forEach(x => { x.sig = x.bon.filter(o => o.st === 'open' && ikSignalen(o, x).length).length; });
    if (ui.ikWO) { const i = ws.findIndex(x => x.key === ui.ikWO); if (i >= 0) return ikWoHTML(ws, i); ui.ikWO = null; }
    const bon = ws.flatMap(x => x.bon), vast = bon.filter(o => o.st === 'vast').length;
    return `<div class="panel">${weekBar('ik', ws.length, ws.length === 1 ? 'werkopdracht' : 'werkopdrachten')}
    <div class="wbstrook ${vast < bon.length ? 'open' : 'klaar'}"><span><b>Inkoop vaststellen</b><br><span class="hint">Per werkopdracht de geschreven tijden van elke werkbon naast de planning en de collega's. Klopt het, dan stel je de inkoop vast: die uren gaan naar loon en self-bill.</span></span><span class="wbstrook-tel"><b>${vast}</b> van <b>${bon.length}</b> bonnen vastgesteld</span></div>
    ${data.ik.laden ? '<div class="empty">Laden…</div>' : ws.length ? `<div class="wllijst">${ws.map(x => {
      const st = x.klaar ? 'ok' : x.tel.open ? 'klaar' : x.tel.tik ? 'open' : 'wacht', kop = woKop(x.wo);
      return `<button class="wlrij wlr-${st}" data-act="ikopen" data-k="${esc(x.key)}"><span class="wlwo"><span class="wonr">${esc(x.wo.nummer || 'Losse klus')}</span><b>${esc(x.wo.klant || '')}</b>${kop ? `<small>${esc(kop)}</small>` : ''}</span>
        <span class="wlstippen">${x.dagen.map(d => ikStip(x, d)).join('')}</span>
        <span class="wlinfo">${x.bon.length} bon${x.bon.length === 1 ? '' : 'nen'}<small>${x.klaar ? '✓ inkoop vast' : [x.tel.open ? x.tel.open + ' controleren' : '', x.sig ? x.sig + ' met signaal' : '', x.tel.tik ? x.tel.tik + ' nog digitaliseren' : '', x.tel.buiten ? x.tel.buiten + ' niet binnen' : ''].filter(Boolean).join(' · ')}</small></span><span class="wlpijl" aria-hidden="true">›</span></button>`;
    }).join('')}</div>
      <p class="hint wllegenda"><span class="wlstip wl-klaar">ma</span> controleren <span class="wlstip wl-open">ma</span> nog digitaliseren <span class="wlstip wl-wacht">ma</span> niet binnen <span class="wlstip wl-ok">ma</span> inkoop vast</p>` : `<div class="empty">${b.alle ? 'Alle inkoop is vastgesteld.' : 'Geen werkbonnen in deze week.'}</div>`}</div>`;
  }
  function ikWoHTML(ws, i) {
    const x = ws[i], volg = ws.slice(i + 1).concat(ws.slice(0, i)).find(y => !y.klaar && y.key !== x.key), kan = magAfronden() && stapRecht('inkoop') === 'bewerk';
    const rijen = x.bon.map(o => ({ ...o, sig: o.st === 'open' || o.st === 'vast' ? ikSignalen(o, x) : [] }));
    const open = rijen.filter(o => o.st === 'open'), zonder = open.filter(o => !o.sig.length);
    const u = o => (o.reg && o.reg.uren) || {};
    const conflict = ui.ikConflict;
    const ti = (o, f) => `<input id="ik_${o.w.id}_${f}" class="tijdin uki" data-uk="${o.w.id}|${f}" value="${esc(u(o)[f] ?? '')}" placeholder="uu:mm" inputmode="numeric" ${o.st !== 'open' || !kan ? 'disabled' : ''} aria-label="${esc(f)}">`;
    const mi = o => `<input id="ik_${o.w.id}_pauze" class="tijdin uki ikmin" data-uk="${o.w.id}|pauze" value="${esc(o.reg && o.reg.pauzeMin != null ? o.reg.pauzeMin : '')}" placeholder="0" inputmode="numeric" ${o.st !== 'open' || !kan ? 'disabled' : ''} aria-label="pauze">`;
    const metKm = rijen.some(o => opEigen(o.i, o.reg)), kolommen = metKm ? 12 : 11;
    const ki = o => opEigen(o.i, o.reg) ? `<input id="ik_${o.w.id}_geredenKm" class="tijdin uki ikmin ${kmMist(o.i, o.reg) ? 'fout' : ''}" data-uk="${o.w.id}|geredenKm" value="${esc(o.reg ? o.reg.geredenKm : '')}" placeholder="${o.i.eigenVervoerKm ?? 'km'}" inputmode="numeric" ${o.st !== 'open' || !kan ? 'disabled' : ''} aria-label="Gereden kilometers ${esc(o.w.mw)}">` : '<span class="hint">VSVK</span>';
    let vorigeDag = '';
    const body = rijen.map(o => {
      const aanp = u(o).inkoopMin != null && u(o).inkoopMin !== '', iMin = o.st === 'vast' && u(o).vastMin != null ? u(o).vastMin : aanp ? +u(o).inkoopMin : (o.bt ? o.bt.tot : null), niv = o.sig.reduce((a, z) => Math.max(a, z.n), 0);
      const dagkop = o.datum !== vorigeDag ? `<tr class="ikdag"><td colspan="${kolommen}">${esc(langeDatum(o.datum))}</td></tr>` : ''; vorigeDag = o.datum;
      const heropen = kan && u(o).vastOp && o.w.status !== 'Verwerkt';
      return dagkop + `<tr class="ikrij ik-${o.st} ${niv === 2 ? 'ik-rood' : niv === 1 ? 'ik-oranje' : ''}" data-ukbon="${o.w.id}">
      <td><b>${esc(o.w.mw)}</b><small class="num">${esc(o.w.nummer)}</small></td>
      <td class="nw num ikplan">${o.j.zonderTijd ? 'geen vaste tijd' : kTxt(o.pv) + '–' + kTxt(o.pt)}</td>
      ${o.st === 'tik' || o.st === 'buiten' ? `<td colspan="${metKm ? 7 : 6}"><span class="chip ikst-${IK_ST[o.st][1]}">${IK_ST[o.st][0]}</span>${o.st === 'tik' && stapRecht('binnen') === 'bewerk' ? ` <button class="btn sm" data-wbtijd="${o.w.id}">Digitaliseren</button>` : ''}</td>`
        : `<td>${ti(o, 'vertrek')}</td><td>${ti(o, 'aankomst')}</td><td>${ti(o, 'vertrekWerk')}</td><td>${ti(o, 'terug')}</td><td class="r">${mi(o)}</td><td class="r num">${o.bt ? dTxt(o.bt.reis) : '—'}</td>${metKm ? `<td class="r">${ki(o)}</td>` : ''}`}
      <td class="r">${o.st === 'open' && kan ? `<input id="ik_${o.w.id}_inkoopMin" class="tijdin uki ${aanp ? 'aanp' : ''}" data-ukd="${o.w.id}|inkoopMin" value="${aanp ? dTxt(iMin) : ''}" placeholder="${o.bt ? dTxt(o.bt.tot) : 'u:mm'}" aria-label="Inkoopuren">${aanp ? `<input id="ik_${o.w.id}_inkoopReden" class="uki ivreden ${u(o).inkoopReden ? '' : 'fout'}" data-uk="${o.w.id}|inkoopReden" value="${esc(u(o).inkoopReden || '')}" placeholder="Reden *" aria-label="Reden">` : ''}` : `<b class="num">${iMin != null ? dTxt(iMin) : '—'}</b>`}</td>
      <td class="iksig">${o.sig.length ? o.sig.map(z => `<span class="iks iks-${z.n}">${esc(z.t)}</span>`).join('') : o.bt ? '<span class="iks iks-0">✓ klopt met planning</span>' : ''}</td>
      <td class="r nw">${o.st === 'vast' ? `<span class="chip ikst-ok" title="${esc(u(o).vastOp ? 'door ' + (u(o).vastDoor || '') + ' op ' + String(u(o).vastOp).slice(0, 10) : 'bon is verwerkt')}">✓ vast</span>${heropen ? ` <button class="btn link sm" data-act="ikheropen" data-id="${o.w.id}">heropen</button>` : ''}` : o.st === 'open' && kan ? `<button class="btn sm primary" data-act="ikvast" data-id="${o.w.id}">Vaststellen</button>` : ''}</td></tr>`;
    }).join('');
    const eind = x.klaar ? `<div class="wbstrook klaar wleind"><span><b>✓ Inkoop van deze werkopdracht staat vast</b><br><span class="hint">Volgende stap: Verkoop.</span></span><span class="acties">${volg ? `<button class="btn primary" data-act="ikopen" data-k="${esc(volg.key)}">Volgende werkopdracht ▶</button>` : ''}${stapRecht('verkoop') !== 'geen' ? '<button class="btn" data-act="wbview" data-v="werk">Naar Verkoop</button>' : ''}</span></div>` : '';
    const conflictHTML = conflict ? `<div class="wbwijz groot">⚠ ${esc(conflict.tekst)} <button class="btn sm primary" data-act="ikopnieuw">Mijn wijziging opnieuw toepassen</button> <button class="btn sm" data-act="ikweg">Nieuwste behouden</button></div>` : '';
    const kop = woKop(x.wo);
    return `<div class="panel"><div class="wlkop"><button class="btn sm" data-act="ikterug">◀ Inkoop</button><div><span class="wonr">${esc(x.wo.nummer || 'Losse klus')}</span> <b>${esc(x.wo.klant || '')}</b>${kop ? ` <span class="hint">· ${esc(kop)}</span>` : ''}<small>Werkopdracht ${i + 1} van ${ws.length} · ${x.bon.length} werkbonnen</small></div>${volg ? `<button class="btn sm" data-act="ikopen" data-k="${esc(volg.key)}">Volgende ▶</button>` : ''}</div>
    ${eind}${conflictHTML}${kan ? '' : '<p class="hint">Alleen de bedrijfsleider, administratie of hoofdadministratie (met Bewerken op Inkoop) wijzigt tijden en stelt de inkoop vast.</p>'}
    <div class="scroll"><table class="uktab iktab"><thead><tr><th>Medewerker · werkbon</th><th>Gepland</th><th>Vertrek vestiging</th><th>Aankomst werk</th><th>Vertrek werk</th><th>Terug vestiging</th><th class="r">Pauze <small>min</small></th><th class="r">Reis</th>${metKm ? '<th class="r">Eigen vervoer <small>km</small></th>' : ''}<th class="r">Inkoop uren</th><th>Controle</th><th></th></tr></thead><tbody>${body}</tbody></table></div>
    <p class="hint">Alle velden zijn aan te passen zolang de bon niet is vastgesteld. Typ tijden als 0730 of 07:30. Inkoop uren is standaard vertrek tot terug min pauze; wijkt de inkoop af, dan is een reden verplicht. Tijdregistratie of GPS van de bus kan later als extra controle worden gekoppeld.</p>
    ${kan && open.length ? `<div class="ivbalk"><span><b>${open.length}</b> te controleren${zonder.length < open.length ? ` · <b>${open.length - zonder.length}</b> met signaal` : ''}</span><span class="acties">${zonder.length ? `<button class="btn" data-act="ikvast" data-id="${esc(zonder.map(o => o.w.id).join('|'))}">${zonder.length === open.length ? 'Alles vaststellen' : zonder.length + ' zonder signaal vaststellen'}</button>` : ''}${zonder.length < open.length ? `<button class="btn primary" data-act="ikvast" data-id="${esc(open.map(o => o.w.id).join('|'))}">Alle ${open.length} vaststellen</button>` : ''}</span></div>` : ''}
    <details class="ivweg ikrap"><summary>Urenrapport per medewerker (week)</summary>${ikRapportHTML(x)}</details>${x.klaar ? '' : eind}</div>`;
  }
  /* urenrapport: inkoop-uren per medewerker per dag (kosten volgen bij Verkoop en Self-bill) */
  function ikRapportHTML(x) {
    const per = new Map();
    x.bon.forEach(o => { if (!per.has(o.w.mw)) per.set(o.w.mw, { naam: o.w.mw, dag: new Map(), min: 0 }); const p = per.get(o.w.mw), u = (o.reg && o.reg.uren) || {};
      const m = o.st === 'vast' && u.vastMin != null ? u.vastMin : u.inkoopMin != null ? +u.inkoopMin : o.bt ? o.bt.tot : 0; p.dag.set(o.datum, (p.dag.get(o.datum) || 0) + m); p.min += m; });
    const rs = [...per.values()].sort((a, b) => nl(a.naam, b.naam));
    return `<div class="ivblok"><div class="ukkop"><h4>Inkoop · urenrapport per medewerker</h4><span class="hint">echte uren van de bonnen · voor loon, self-bill ZZP en controle inhuur</span></div>
    ${rs.length ? `<div class="scroll"><table class="uktab ivtab"><thead><tr><th>Medewerker</th>${x.dagen.map(d => `<th class="r">${esc(datumKort(d.datum))}</th>`).join('')}<th class="r">Week</th></tr></thead><tbody>
    ${rs.map(p => `<tr><td><b>${esc(p.naam)}</b></td>${x.dagen.map(d => `<td class="r num">${p.dag.has(d.datum) ? dTxt(p.dag.get(d.datum)) : '<span class="hint">—</span>'}</td>`).join('')}<td class="r num"><b>${dTxt(p.min)}</b></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Nog geen werkbonnen met uren.</div>'}</div>`;
  }
  /* tijden wijzigen: volledige waarden van de bon met de nieuwe waarde, If-Match op de registratie */
  function ikWaarden(reg) { const u = reg.uren || {}; return { vertrek: u.vertrek || '', aankomst: u.aankomst || '', vertrekWerk: u.vertrekWerk || '', terug: u.terug || '', pauze: reg.pauzeMin == null ? '' : String(reg.pauzeMin), inkoopMin: u.inkoopMin == null ? '' : u.inkoopMin, inkoopReden: u.inkoopReden || '', geredenKm: reg.geredenKm || '' }; }
  async function ikZet(id, veld, waarde) {
    const e = data.dig.get(id), reg = e && e.reg; if (!reg) return;
    const w = ikWaarden(reg);
    if (veld === 'inkoopMin') { const m = String(waarde).trim() ? tMin(waarde) : null; if (String(waarde).trim() && m == null) { toast('Typ inkoopuren als 7:45 of 0745', true); render(); return; } w.inkoopMin = m == null ? '' : m; }
    else if (veld === 'pauze') { const m = String(waarde).trim() === '' ? '' : Math.round(+String(waarde).replace(',', '.')); if (m !== '' && !(m >= 0 && m <= 1440)) { toast('Pauze in minuten', true); render(); return; } w.pauze = m === '' ? '' : String(m); }
    else if (veld === 'geredenKm') { const km = kmGetal(waarde); if (km === undefined) { toast('Kilometers: vul een heel getal in tussen 0 en 2000', true); render(); return; } w.geredenKm = km == null ? '' : String(km); }
    else if (veld === 'inkoopReden') w.inkoopReden = waarde;
    else { const m = String(waarde).trim() ? tMin(waarde) : null; if (String(waarde).trim() && m == null) { toast('Typ een tijd als 0730 of 07:30', true); render(); return; } w[veld] = m == null ? '' : kTxt(m); }
    await ikSchrijf(id, w, reg.version);
  }
  async function ikSchrijf(id, w, versie) {
    const t = x => x ? x + ':00' : null;
    if (!!w.vertrek !== !!w.terug) { toast('Vul vertrek én terug in', true); render(); return; }
    const body = { vertrek: t(w.vertrek), aankomst: t(w.aankomst), vertrekWerk: t(w.vertrekWerk), terug: t(w.terug), pauzeMin: w.pauze === '' ? null : +w.pauze,
      inkoopMin: w.inkoopMin === '' || w.inkoopMin == null ? null : +w.inkoopMin, inkoopReden: w.inkoopReden || null, geredenKm: kmGetal(w.geredenKm) ?? null };
    ui.busy = true;
    try {
      const res = await ctx.request('/api/planning/werkbonnen/' + id + '/uren', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + versie + '"' }, body: JSON.stringify(body) });
      zetRegistratie(id, res); ui.ikConflict = null;
    } catch (error) {
      if (error.status === 412) { await laadDigitaal(); ui.ikConflict = { id, w, tekst: 'Deze werkbon is intussen door iemand anders gewijzigd. Hieronder de nieuwste tijden; je wijziging is bewaard.' }; }
      else toast(error.status === 409 ? 'De inkoop van deze bon staat al vast.' : error.status === 422 ? zonderCode(error) : 'Opslaan mislukt: ' + error.message, true);
    } finally { ui.busy = false; render(); }
  }
  const zonderCode = error => String(error.message || '').replace(/ \(\d{3}\)\.$/, '');
  function zetRegistratie(id, res) {
    const e = data.dig.get(id) || { tel: null }; e.reg = normReg(res.registratie); data.dig.set(id, e);
    const w = data.slips.find(x => x.id === id); if (w && res.status) w.status = UI_STATUS[res.status] || w.status;
  }
  async function ikVaststellen(ids) {
    const bonnen = ids.map(id => ({ id, version: ((data.dig.get(id) || {}).reg || {}).version })).filter(b => b.version);
    if (!bonnen.length) return;
    ui.busy = true;
    try {
      const uit = await ctx.request('/api/planning/werkbonnen/inkoop/vaststellen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bonnen }) });
      const ok = uit.filter(x => x.ok), fout = uit.filter(x => !x.ok);
      uit.forEach(x => { if (x.registratie) zetRegistratie(x.id, { registratie: x.registratie }); });
      const nr = id => (data.slips.find(w => w.id === id) || {}).nummer || '';
      toast(ok.length ? `Inkoop vastgesteld voor ${ok.length} bon${ok.length === 1 ? '' : 'nen'}${fout.length ? ' · ' + fout.map(x => nr(x.id) + ': ' + x.reden).join(', ') : ''}` : fout.map(x => nr(x.id) + ': ' + x.reden).join(', ') || 'Niets vast te stellen', !ok.length);
      if (fout.some(x => x.reden === 'intussen gewijzigd')) await laadDigitaal();
    } catch (error) { toast('Vaststellen mislukt: ' + error.message, true); }
    finally { ui.busy = false; render(); }
  }
  async function ikHeropen(id) {
    const reg = (data.dig.get(id) || {}).reg; if (!reg) return;
    try {
      const res = await ctx.request('/api/planning/werkbonnen/' + id + '/inkoop/heropen', { method: 'POST', headers: { 'If-Match': '"' + reg.version + '"' } });
      zetRegistratie(id, res); toast(((data.slips.find(w => w.id === id) || {}).nummer || 'Bon') + ' heropend');
    } catch (error) {
      if (error.status === 412) { await laadDigitaal(); toast('Intussen gewijzigd; de nieuwste stand staat er nu. Probeer opnieuw.', true); }
      else toast(error.status === 409 ? 'Deze bon is al verwerkt: heropen eerst de dag in Verkoop.' : 'Heropenen mislukt: ' + error.message, true);
    }
    render();
  }

  /* ===== stap 4: Verkoop per werkopdracht per dag (1-op-1 het prototype: overtikken, inkoop, verkoop, goedkeuren) =====
   * Gegevens: /planbord, /werkbonnen/digitaal, /verkoop/urenstaten en /verkoop/referenties (tarieven, toeslagen,
   * contracten, materieelprijzen). Schrijven: PUT .../uren (tijden, inkoop), PUT /werkbonnen/{id}/verkoop,
   * PUT/POST /verkoop/urenstaten/... (extra kosten, materieeluren, goedkeuren, heropenen). */
  const r2 = x => Math.round((+x || 0) * 100) / 100;
  const euro = x => '€ ' + r2(x).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const getal = x => { const n = parseFloat(String(x ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
  const UK_ST = { nog: 'Nog niet uitgevoerd', open: 'Overtikken', klaar: 'Klaar om goed te keuren', Goedgekeurd: 'Goedgekeurd' };
  const CT = { loondienst: 'loondienst', nuluren: 'nuluren', zzp: 'ZZP', inhuur: 'inhuur' };
  function vkBereik() {
    const v = vandaag();
    if (ui.view === 'werk') { const st = wkStand('wl'); return st === 'alle' ? { van: addDays(v, -62), tot: v } : { van: st, tot: addDays(st, 6) }; }
    const d = ui.ukDag || v; return d === 'alle' ? { van: addDays(v, -62), tot: v } : { van: addDays(d, -1), tot: addDays(d, 1) };
  }
  async function laadVerkoop(force) {
    const b = vkBereik(), key = b.van + '|' + b.tot;
    if (!force && data.vk && data.vk.key === key) return;
    data.vk = { ...(data.vk || {}), key, laden: true, fout: '' }; render();
    const eind = window.VsvkLoading?.begin?.() || (() => {});
    try {
      const [orders, staten, refs] = await Promise.all([
        ctx.request('/api/planning/planbord?from=' + b.van + '&to=' + b.tot),
        ctx.request('/api/planning/verkoop/urenstaten?van=' + b.van + '&tot=' + b.tot),
        data.vkRefs && !force ? data.vkRefs : ctx.request('/api/planning/verkoop/referenties'),
        force ? laadDigitaal() : null
      ]);
      data.vkRefs = refs;
      if (data.vk.key === key) data.vk = { key, orders: orders || [], staten: new Map((staten || []).map(r => [r.werkopdrachtId + '|' + r.datum, normStaat(r)])), laden: false, fout: '' };
    } catch (error) { if (data.vk.key === key) data.vk = { key, orders: [], staten: new Map(), laden: false, fout: 'Verkoop laden mislukt: ' + error.message }; }
    finally { eind(); }
    render();
  }
  /* urenstaat uit de API (relationele regels) naar de vorm van het prototype: matMin, extra en snapshot {rows, mat, extra} */
  function normStaat(r) {
    const regels = r.regels || [];
    return { ...r, matMin: Object.fromEntries((r.materieelUren || []).map(x => [x.klusId + '|' + x.materieelId, x.minuten])),
      extra: (r.extra || []).map(x => ({ oms: x.omschrijving || '', aantal: x.aantal, prijs: x.prijs, eenheid: x.eenheid || '' })),
      snapshot: !regels.length ? null : {
        rows: regels.filter(x => x.soort === 'uren').map(x => ({ id: x.id, bonId: x.werkbonId, bon: x.werkbonNummer, naam: x.naam, mw: x.medewerkerId || x.inhuurmedewerkerId, ext: x.extern, contract: x.contract, functieId: x.functieId, functie: x.functie || '',
          tijdTxt: x.tijdTxt || '', bt: x.brutoMin != null ? { tot: x.brutoMin, reis: x.reisMin || 0, pauze: x.pauzeMin || 0 } : null, vMin: +x.aantal, prijsV: +x.prijs, afwijkend: x.afwijkend, toeslagV: +x.toeslag, toeslagTxt: x.toeslagTxt || '',
          bedragV: +x.bedrag, reisDeel: x.reisDeelMin, iMin: x.inkoopMin, iReden: x.inkoopReden || '', iBetaal: x.inkoopBetaalMin, iPrijs: x.inkoopPrijs, iToeslag: x.inkoopToeslag, iBedrag: x.inkoopBedrag, iLoon: x.inkoopLoon, iUurloon: x.inkoopUurloon })),
        km: regels.filter(x => x.soort === 'km').map(x => ({ id: x.id, bonId: x.werkbonId, bon: x.werkbonNummer, naam: x.naam, contract: x.contract, km: +x.aantal, prijs: +x.prijs, bedrag: +x.bedrag, iPrijs: x.inkoopPrijs, iBedrag: x.inkoopBedrag })),
        mat: regels.filter(x => x.soort === 'mat').map(x => ({ id: x.id, sl: x.klusId + '|' + x.materieelId, code: x.code || '', naam: x.naam, per: x.eenheid || 'dag', min: x.eenheid === 'uur' ? +x.aantal : 0, aantal: x.eenheid === 'uur' ? +x.aantal / 60 : +x.aantal, prijs: +x.prijs, bedrag: +x.bedrag, noot: x.noot || '' })),
        extra: regels.filter(x => x.soort === 'extra').map(x => ({ id: x.id, oms: x.naam, aantal: +x.aantal, eenheid: x.eenheid || '', prijs: +x.prijs, bedrag: +x.bedrag })) } };
  }
  const vkRec = key => (data.vk.staten.get(key)) || { status: 'open', matMin: {}, extra: [], version: 0 };
  /* groepen: per werkopdracht per dag de klussen (t/m vandaag), met de bonnen van die dag */
  function vkGroepen(filter) {
    const m = new Map(), v = vandaag();
    for (const o of data.vk.orders || []) for (const j of o.klussen || []) {
      const d = String(j.datum || j.startDatum || '').slice(0, 10); if (!d || !filter(d)) continue;
      const key = o.id + '|' + d; if (!m.has(key)) m.set(key, { key, wo: o, datum: d, ks: [] }); m.get(key).ks.push(j);
    }
    return [...m.values()].sort((a, b) => a.datum.localeCompare(b.datum) || nl(a.wo.nummer, b.wo.nummer));
  }
  const klusEind = (j, d) => { if (j.zonderTijd) return parseD(d).getTime(); const st = uur(j.startTijd) ?? 7, e0 = uur(j.eindTijd) ?? 15, e = e0 <= st ? e0 + 24 : e0; return parseD(d).getTime() + (e + (uur(j.reisTerug) || 0)) * 36e5; };
  function toeslagMin(datum, bt, kolom) {
    if (!bt || bt.bruto <= 0) return { eq: 0, txt: '' };
    const T = (data.vkRefs && data.vkRefs.toeslagen) || [], p = id => getal((T.find(x => x.id === id) || {})[kolom]);
    const pc = { nacht: p('nacht'), zaterdag: p('zaterdag'), zondag: p('zondag') }, per = { nacht: 0, zaterdag: 0, zondag: 0 }; let eq = 0;
    const d0 = parseD(datum).getDay();
    for (let m = bt.v; m < bt.t; m++) { const dag = (d0 + Math.floor(m / 1440) + 70) % 7, h = ((m % 1440) + 1440) % 1440 / 60; let best = 0, soort = '';
      if (dag === 0 && pc.zondag > best) { best = pc.zondag; soort = 'zondag'; } if (dag === 6 && pc.zaterdag > best) { best = pc.zaterdag; soort = 'zaterdag'; } if ((h >= 18 || h < 6) && pc.nacht > best) { best = pc.nacht; soort = 'nacht'; }
      if (best) { eq += best / 100; per[soort]++; } }
    const f = bt.tot / bt.bruto, NM = { nacht: 'nacht', zaterdag: 'za', zondag: 'zo' };
    return { eq: eq * f, txt: Object.entries(per).filter(([, n]) => n).map(([k, n]) => `${NM[k]} ${dTxt(Math.round(n * f))} +${String(pc[k]).replace('.', ',')}%`).join(', ') };
  }
  function verkoopTarief(klantId, functieId) {
    const R = data.vkRefs || {}, f = (R.functies || []).find(x => String(x.id) === String(functieId)); if (!f) return null;
    const af = (R.klantTarieven || []).find(x => String(x.klantId) === String(klantId) && String(x.functieId) === String(functieId));
    return { id: f.id, naam: f.naam, eenheid: f.eenheid || 'uur', prijs: af ? +af.prijs : +(f.prijs || 0), afwijkend: !!af };
  }
  const inhuurVan = id => ((data.vkRefs && data.vkRefs.inhuur) || []).find(x => x.id === id) || null;
  const contractVan = id => ((data.vkRefs && data.vkRefs.medewerkers) || []).find(x => x.id === id) || null;
  /* functie van de plek in Wie & wat nodig: de rol in de behoeftesleutel van de inzet ('mens|rol|…'), of wat de API bij de bon meegaf */
  const arbeidLabel = f => f.naam + (f.code ? ' (' + f.code + ')' : '');
  function functieVanPlek(i, w) {
    if (w && w.functieId) return w.functieId;
    const delen = String((i && i.behoefte) || '').split('|'), rol = delen[0] === 'mens' ? String(delen[1] || '').trim().toLowerCase() : '';
    if (!rol) return null;
    const f = (((data.vkRefs && data.vkRefs.functies) || []).find(x => String(x.naam || '').trim().toLowerCase() === rol));
    return f ? f.id : null;
  }
  const functieNaam = id => (((data.vkRefs && data.vkRefs.functies) || []).find(x => String(x.id) === String(id)) || {}).naam || '';
  function bonnenVan(g) {
    const perNummer = new Map(data.slips.map(w => [w.nummer, w])), uit = [];
    for (const j of g.ks) for (const i of j.inzetten || []) {
      if (i.datum && String(i.datum).slice(0, 10) !== g.datum) continue;
      const w = i.werkbon && perNummer.get(i.werkbon.nummer); uit.push({ j, i, w: w && w.status !== 'Vervallen' ? w : null });
    }
    return uit;
  }
  /* aantal als getal: '4,5' of '4.5'; bij uren ook '4:30' */
  const aantalGetal = (v, uren) => { const t = String(v ?? '').trim(); const m = uren && /^(\d{1,3}):(\d{2})$/.exec(t); if (m) return +m[1] + +m[2] / 60; const n = parseFloat(t.replace(',', '.')); return isFinite(n) && n > 0 ? n : 0; };
  /* Extra buiten de planning van de bonnen in deze groep (Digitaliseren): mens tegen het arbeidstarief van de functie
     (klanttarief gaat voor), materieel tegen de prijs van de standaard-tariefafspraak, materiaal tegen het artikeltarief. */
  function bonExtraRegels(g, wo, regie, blok, waar) {
    const R = data.vkRefs || {}, uit = [], gezien = new Set();
    for (const { w } of bonnenVan(g)) {
      if (!w || gezien.has(w.id)) continue; gezien.add(w.id);
      const reg = regVan(w); if (!reg) continue;
      for (const x of reg.extraT || []) {
        const basis = { bonId: w.id, bron: w.nummer, soort: x.soort };
        if (x.soort === 'mens') {
          const ext = String(x.wie || '').startsWith('ext:'), c = !ext && x.wie ? contractVan(x.wie) : null;
          const functieId = x.functieId || (c && c.functieId) || null, naam = x.omschr || 'Medewerker', uren = aantalGetal(x.aantal, true);
          const vt = regie ? verkoopTarief(wo.klantId, functieId) : null;
          if (regie && !vt) blok.push(`${w.nummer}: extra medewerker ${naam} heeft geen functie met tarief`);
          if (!uren) blok.push(`${w.nummer}: vul de uren in bij extra medewerker ${naam}`);
          const prijs = vt ? vt.prijs : 0;
          uit.push({ ...basis, oms: naam + (vt ? ' · ' + vt.naam : ''), aantal: uren, eenheid: 'uur', prijs, bedrag: r2(uren * prijs), afwijkend: !!(vt && vt.afwijkend) });
        } else if (x.soort === 'materieel') {
          const m = (R.materieel || []).find(y => y.id === x.materieelId) || {}, eigen = !x.materieelId && prijsGetal(x.prijs) != null;
          const per = eigen ? (x.eenheid || 'dag') : m.per || 'dag', aantal = aantalGetal(x.aantal, per === 'uur');
          const prijs = eigen ? prijsGetal(x.prijs) : getal(per === 'uur' ? m.uurprijs : per === 'dag' ? m.dagprijs : per === 'week' ? m.weekprijs : m.prijs);
          if (!prijs && regie) waar.push(`${w.nummer}: extra materieel ${x.omschr || ''} heeft geen prijs (kies of vul in op de materieelkaart)`);
          if (!aantal) blok.push(`${w.nummer}: vul het aantal in bij extra materieel ${x.omschr || ''}`);
          uit.push({ ...basis, oms: [m.code, m.naam].filter(Boolean).join(' ') || x.omschr || 'Materieel', aantal, eenheid: per, prijs, bedrag: r2(aantal * prijs) });
        } else if (x.soort === 'materiaal') {
          const a = (R.artikelen || []).find(y => y.id === x.artikelId) || {}, eigen = !x.artikelId && prijsGetal(x.prijs) != null;
          const aantal = aantalGetal(x.aantal, false), prijs = eigen ? prijsGetal(x.prijs) : getal(a.tarief);
          if (!eigen && a.tarief == null && regie) waar.push(`${w.nummer}: materiaal ${a.naam || x.omschr || ''} heeft geen vast tarief (zie prijs) — vul het in bij Extra kosten`);
          if (!aantal) blok.push(`${w.nummer}: vul het aantal in bij materiaal ${a.naam || x.omschr || ''}`);
          uit.push({ ...basis, oms: a.naam || x.omschr || 'Materiaal', aantal, eenheid: a.eenheid || x.eenheid || '', prijs, bedrag: r2(aantal * prijs) });
        }
      }
    }
    return uit;
  }
  function ukDag(g) {
    const rec = vkRec(g.key), wo = g.wo, regie = wo.soort !== 'aangenomen', rows = [], km = [], mat = [], blok = [], waar = []; let nog = false;
    const opslag = getal((data.vkRefs || {}).loonOpslag ?? 40);
    for (const j of g.ks.slice().sort((a, b) => (uur(a.startTijd) || 0) - (uur(b.startTijd) || 0))) {
      if (klusEind(j, g.datum) > Date.now()) nog = true;
      const rh = Math.round((uur(j.reisHeen) || 0) * 60);
      for (const { i, w } of bonnenVan(g).filter(x => x.j === j)) {
        const naam = i.medewerker || i.inhuurmedewerker || (w && w.mw) || 'Medewerker';
        if (!w) { if (!i.werkbon) blok.push('Nog geen werkbon voor ' + naam); continue; }
        const reg = regVan(w), bt = bonTijden(reg), ih = !i.medewerkerId && i.inhuurmedewerkerId ? inhuurVan(i.inhuurmedewerkerId) : null, zzpIh = !!(ih && ih.zzp);
        const ext = !i.medewerkerId && !zzpIh, c = i.medewerkerId ? contractVan(i.medewerkerId) : null, contract = zzpIh ? 'zzp' : ext ? 'inhuur' : (c && c.contract) || 'loondienst';
        const functieId = (reg && reg.functieId) || functieVanPlek(i, w) || (c && c.functieId) || (ih && ih.tarieven && ih.tarieven[0] && ih.tarieven[0].functieId) || '', wie = i.medewerkerId || i.inhuurmedewerkerId;
        if (!bt) blok.push(`${w.nummer} (${naam}): tijden nog niet overgetikt` + (reg && reg.start && reg.eind ? ` · op de bon staat ${reg.start}–${reg.eind}` : ''));
        const zus = ext || !bt ? [] : vkGroepen(() => true).flatMap(x => x.key === g.key ? [] : bonnenVan(x).filter(y => y.w && (y.i.medewerkerId || y.i.inhuurmedewerkerId) === wie && x.datum === g.datum).map(y => bonTijden(regVan(y.w))).filter(Boolean));
        const reisDeel = bt && zus.length ? Math.round((bt.reis + zus.reduce((a, x) => a + x.reis, 0)) / (1 + zus.length)) : null;
        const vBasis = bt ? (reisDeel != null ? bt.tot - bt.reis + reisDeel : bt.tot) : 0;
        const afgerond = bt ? Math.max(240, Math.ceil(vBasis / 15) * 15) : 0, vAanp = reg && reg.verkoopMin != null, vMin = vAanp ? +reg.verkoopMin : afgerond;
        const vt = !ext && regie ? verkoopTarief(wo.klantId, functieId) : null; if (!ext && regie && !vt) blok.push('Geen functie of tarief voor ' + naam);
        const tsV = toeslagMin(g.datum, bt, 'verkoop'), sV = bt && bt.tot ? vMin / bt.tot : 0, prijsV = vt ? vt.prijs : 0, toeslagV = r2(tsV.eq * sV / 60 * prijsV), bedragV = r2(vMin * prijsV / 60) + toeslagV;
        const u = (reg && reg.uren) || {}, iAanp = u.inkoopMin != null && u.inkoopMin !== '', iMin = u.vastOp && u.vastMin != null ? u.vastMin : iAanp ? +u.inkoopMin : (bt ? bt.tot : 0);
        if (iAanp && !String(u.inkoopReden || '').trim()) blok.push(`${w.nummer} (${naam}): geef een reden bij de aangepaste inkoopuren`);
        const ul = c && c.uurloon != null ? +c.uurloon : 0, iLoon = (contract === 'loondienst' || contract === 'nuluren') && ul ? r2(iMin / 60 * ul * (1 + opslag / 100)) : null;
        let iPrijs = null, iBetaal = iMin, iToeslag = 0, iBedrag = null;
        if (contract === 'zzp') {
          const t = ih ? ((ih.tarieven || []).find(x => String(x.functieId) === String(functieId)) || (ih.tarieven || [])[0]) : null; iPrijs = t ? +t.prijs : null;
          if (iPrijs == null) blok.push(ih ? `Geen inkooptarief voor ZZP'er ${naam} (Lijsten › Leveranciers › inhuurmedewerker)` : `${naam} heeft contract ZZP maar staat niet als inhuurmedewerker met tarief: leg ZZP'ers vast bij hun leverancier`);
          iBetaal = Math.max(0, iMin - (bt ? Math.round(bt.reis / 2) : 0));
          const tsZ = toeslagMin(g.datum, bt, 'zzp'), sZ = bt && bt.tot ? iMin / bt.tot : 0; iToeslag = r2(tsZ.eq * sZ / 60 * (iPrijs || 0)); iBedrag = r2(r2(iBetaal * (iPrijs || 0) / 60) + iToeslag);
        }
        const vv = bt ? bt.v : null, pv = Math.round((uur(i.startTijd ?? j.startTijd) ?? 7) * 60) - rh;
        if (vv != null && !j.zonderTijd) { const df = Math.abs((((vv - pv) % 1440) + 1440) % 1440), afw = Math.min(df, 1440 - df); if (afw > 120) waar.push(`${w.nummer} ${naam}: vertrek ${kTxt(vv)} wijkt ${dTxt(afw)} af van de planning (${kTxt(pv)}). Klopt de dag en de tijd?`); }
        if (bt && bt.tot > 16 * 60) waar.push(`${w.nummer} ${naam}: ${dTxt(bt.tot)} op één dag, klopt dat?`);
        if (kmMist(i, reg) && bt) (ext ? waar : blok).push(`${w.nummer} (${naam}): vul de gereden kilometers in (eigen vervoer)${u.vastOp ? '; heropen daarvoor eerst de inkoop' : ''}`);
        if (kmVan(reg) > 0) {
          const aantal = kmVan(reg), prijs = regie ? getal((data.vkRefs || {}).kmVerkoop ?? .43) : 0, kmI = contract === 'zzp' && ih && ih.kmTarief != null ? +ih.kmTarief : null;
          if (contract === 'zzp' && kmI == null) blok.push(`Geen vergoeding per kilometer voor ZZP'er ${naam} (Lijsten › Leveranciers › inhuurmedewerker)`);
          km.push({ bonId: w.id, bon: w.nummer, klusId: j.id, medewerkerId: i.medewerkerId || null, inhuurmedewerkerId: i.inhuurmedewerkerId || null, naam, contract, km: aantal, prijs, bedrag: r2(aantal * prijs), iPrijs: kmI, iBedrag: kmI == null ? null : r2(aantal * kmI) });
        }
        rows.push({ ev: opEigen(i, reg), kmPlan: i.eigenVervoerKm ?? null, bonId: w.id, bon: w.nummer, klusId: j.id, mw: wie, medewerkerId: i.medewerkerId || null, inhuurmedewerkerId: i.inhuurmedewerkerId || null, naam, ext, contract, functieId, functie: functieNaam(functieId), bt, reg,
          tijdTxt: bt ? `${kTxt(bt.v)}–${kTxt(bt.t)}` : '', reisDeel, afgerond, vMin, vAanp, prijsV, afwijkend: !!(vt && vt.afwijkend), toeslagV, toeslagTxt: tsV.txt, bedragV: ext ? 0 : bedragV,
          iMin, iAanp, iReden: u.inkoopReden || '', iLoon, iUurloon: ul || null, iBetaal, iPrijs, iToeslag, iBedrag, inkoopVast: !!u.vastOp, bonStatus: w.status });
      }
      for (const x of j.materieelInzetten || []) {
        if (x.datum && String(x.datum).slice(0, 10) !== g.datum) continue;
        const m = ((data.vkRefs && data.vkRefs.materieel) || []).find(y => y.id === x.materieelId) || { id: x.materieelId, naam: x.materieel, per: 'dag' };
        const kop = rows.find(r => r.klusId === j.id && r.mw === (x.medewerkerId || x.inhuurmedewerkerId)), sl = j.id + '|' + x.materieelId, per = m.per || 'dag', ov = (rec.matMin || {})[sl];
        const duur = (() => { const st = uur(j.startTijd) ?? 7, e0 = uur(j.eindTijd) ?? 15; return ((e0 <= st ? e0 + 24 : e0) - st) * 60; })();
        const geschreven = !kop && j.zonderTijd ? Math.max(0, ...rows.filter(r => r.klusId === j.id && r.bt).map(r => r.vMin)) : 0;
        const standaard = kop ? kop.vMin : geschreven || Math.max(240, Math.ceil(duur / 15) * 15), min = ov != null && ov !== '' ? +ov : standaard; let prijs = 0, aantal = 0, eenheid = per, noot = '';
        if (per === 'uur') { prijs = getal(m.uurprijs); aantal = min / 60; eenheid = 'uur'; }
        else if (per === 'dag') { prijs = getal(m.dagprijs); aantal = 1; }
        else if (per !== 'week') { prijs = getal(m.prijs); aantal = 0; eenheid = per; if (regie) waar.push(`${m.code || m.naam || x.materieel}: standaardafspraak is per ${per}; dat kan Verkoop nog niet registreren — kies op de materieelkaart een afspraak per uur, dag of week als standaard`); }
        else { prijs = getal(m.weekprijs); const ma = maandag(g.datum), eerder = (wo.klussen || []).some(k2 => { const d2 = String(k2.datum || k2.startDatum || '').slice(0, 10); return d2 >= ma && d2 < g.datum && (k2.materieelInzetten || []).some(y => y.materieelId === x.materieelId); }); aantal = eerder ? 0 : 1; if (eerder) noot = 'valt onder het weektarief'; }
        if (!prijs && regie && ['uur', 'dag', 'week'].includes(per)) waar.push(`${m.code || m.naam || x.materieel}: ${m.afspraak ? 'geen prijs bij de standaardafspraak' : 'geen standaard-tariefafspraak'} (kies of vul in op de materieelkaart)`);
        mat.push({ sl, klusId: j.id, matId: x.materieelId, code: m.code || '', naam: m.naam || x.materieel || '', per, min, aanp: ov != null && ov !== '', volgt: kop ? kop.naam : '', aantal, eenheid, prijs, noot, bedrag: r2(aantal * prijs) });
      }
    }
    const extra = (rec.extra || []).map(x => ({ ...x, bedrag: r2(getal(x.aantal) * getal(x.prijs)) }));
    const bonExtra = bonExtraRegels(g, wo, regie, blok, waar);
    const totV = r2(rows.reduce((a, r) => a + r.bedragV, 0) + km.reduce((a, r) => a + r.bedrag, 0) + mat.reduce((a, r) => a + r.bedrag, 0) + extra.reduce((a, r) => a + r.bedrag, 0)
      + bonExtra.reduce((a, r) => a + r.bedrag, 0));
    const totI = r2([...rows, ...km].reduce((a, r) => a + (r.iBedrag || 0), 0));
    return { rec, regie, rows, km, mat, extra, bonExtra, totV, totI, nog, blok: [...new Set(blok)], waar: [...new Set(waar)] };
  }
  const ukVast = rec => rec && rec.status === 'goedgekeurd';
  function ukStaat(g) { const rec = vkRec(g.key); if (ukVast(rec)) return { st: 'Goedgekeurd', rec, u: null }; const u = ukDag(g); return { st: u.nog ? 'nog' : u.blok.length ? 'open' : 'klaar', rec, u }; }
  const ikOpenIn = u => u.rows.filter(r => !r.ext && !r.inkoopVast && r.bonStatus !== 'Verwerkt');
  const magVerkoop = () => magAfronden() && stapRecht('verkoop') === 'bewerk';
  function ukKaartHTML(g) {
    const s = ukStaat(g), vast = s.st === 'Goedgekeurd', u = vast ? { ...(s.rec.snapshot || {}), totV: +s.rec.totVerkoop || 0, totI: +s.rec.totInkoop || 0, regie: s.rec.regie !== false, blok: [], waar: [] } : s.u;
    u.rows = u.rows || []; u.km = u.km || []; u.mat = u.mat || []; u.extra = u.extra || []; u.bonExtra = u.bonExtra || [];
    const kan = !vast && magVerkoop() && s.st !== 'nog', k = esc(g.key), dis = kan ? '' : 'disabled';
    const uit = !!(ui.ukUit || (ui.ukOpen && ui.ukOpen.has(g.key)) || (!vast && u.blok.some(b => /reden/.test(b))));
    const TIJD = uit ? [['vertrek', 'Vertrek vestiging'], ['aankomst', 'Aankomst werk'], ['vertrekWerk', 'Vertrek werk'], ['terug', 'Terug vestiging']] : [['vertrek', 'Vertrek vestiging'], ['terug', 'Terug vestiging']];
    const inp = (r, f) => { const vastI = r.inkoopVast || !kan; const val = f === 'geredenKm' ? (r.reg && r.reg.geredenKm) || '' : f === 'pauze' ? (r.reg && r.reg.pauzeMin != null ? r.reg.pauzeMin : '') : ((r.reg && r.reg.uren) || {})[f] || ''; return `<input id="uk_${r.bonId}_${f}" class="tijdin uki" data-uk="${r.bonId}|${f}" value="${esc(val)}" placeholder="${f === 'geredenKm' ? r.kmPlan ?? 'km' : f === 'pauze' ? '0' : 'uu:mm'}" inputmode="numeric" ${vastI || !r.reg ? 'disabled' : ''} aria-label="${esc(r.naam)} ${f}">`; };
    const fOpts = sel => `<option value="">— functie —</option>${((data.vkRefs && data.vkRefs.functies) || []).map(f => `<option value="${f.id}" ${String(f.id) === String(sel) ? 'selected' : ''}>${f.code ? esc(f.code) + ' · ' : ''}${esc(f.naam)}${f.prijs != null ? ' · ' + euro(f.prijs) + '/' + esc(f.eenheid || 'uur') : ''}</option>`).join('')}`;
    const metKm = u.rows.some(r => r.ev);
    const tik = vast ? '' : `<div class="ukblok"><div class="ukkop"><h4>Uren${uit ? ' overtikken' : ''}</h4></div>
    <div class="scroll"><table class="uktab"><thead><tr><th>Medewerker</th><th>Functie</th>${TIJD.map(([, l]) => `<th>${l}</th>`).join('')}<th class="r">Pauze <small>min</small></th>${metKm ? '<th class="r">Eigen vervoer <small>km</small></th>' : ''}<th class="r">Totaal</th></tr></thead><tbody>
    ${u.rows.map(r => `<tr class="${r.bt ? '' : 'leeg'}" data-ukbon="${r.bonId}"><td><b>${esc(r.naam)}</b> <span class="chip ct-${r.contract}">${CT[r.contract] || r.contract}</span><small class="num">${esc(r.bon)}</small></td>
      <td>${r.ext ? '<span class="hint">via inhuur</span>' : `<select id="uk_${r.bonId}_functieId" data-vkf="${r.bonId}" ${dis} aria-label="Functie ${esc(r.naam)}">${fOpts(r.functieId)}</select>`}</td>
      ${r.reg ? TIJD.map(([f]) => `<td>${inp(r, f)}</td>`).join('') + `<td class="r">${inp(r, 'pauze')}</td>${metKm ? `<td class="r">${r.ev ? inp(r, 'geredenKm') : '<span class="hint">VSVK</span>'}</td>` : ''}` : `<td colspan="${TIJD.length + (metKm ? 2 : 1)}"><span class="chip ikst-open">nog digitaliseren</span>${stapRecht('binnen') === 'bewerk' ? ` <button class="btn sm" data-wbtijd="${r.bonId}">Digitaliseren</button>` : ''}</td>`}
      <td class="r num"><b>${r.bt ? dTxt(r.bt.tot) : '—'}</b>${r.bt ? `<small>reis ${dTxt(r.bt.reis)}</small>` : ''}</td></tr>`).join('')}
    </tbody></table></div>${u.rows.some(r => r.inkoopVast) ? '<p class="hint">Bonnen met vastgestelde inkoop zijn hier niet te wijzigen; heropen ze in Inkoop.</p>' : ''}</div>`;
    const loon = r2(u.rows.reduce((a, r) => a + (r.iLoon || 0), 0));
    const ink = `<div class="ukkol"><div class="ukkop"><h4>2 · Inkoop</h4><span class="hint">echte uren · reden verplicht bij aanpassen</span></div>
    <table class="uktab ukzij"><thead><tr><th>Medewerker</th><th class="r">Uren</th><th>Reden aanpassing</th><th class="r">Bedrag</th></tr></thead><tbody>
    ${u.rows.map(r => { const d2 = vast || r.inkoopVast || !kan || !r.reg; return `<tr><td>${esc(r.naam)}<small>${r.bt ? 'geschreven ' + dTxt(r.bt.tot) : ''}${r.inkoopVast ? ' · inkoop vast' : ''}</small></td><td class="r">${d2 ? `<b class="num">${dTxt(r.iMin)}</b>` : `<input id="uk_${r.bonId}_inkoopMin" class="tijdin uki ${r.iAanp ? 'aanp' : ''}" data-ukd="${r.bonId}|inkoopMin" value="${r.iAanp ? dTxt(r.iMin) : ''}" placeholder="${r.bt ? dTxt(r.bt.tot) : 'u:mm'}" aria-label="Inkoopuren ${esc(r.naam)}">`}</td>
      <td>${d2 ? esc(r.iReden || '') : `<input id="uk_${r.bonId}_inkoopReden" class="uki ${r.iAanp && !r.iReden ? 'fout' : ''}" data-uk="${r.bonId}|inkoopReden" value="${esc(r.iReden || '')}" placeholder="${r.iAanp ? 'Reden is verplicht' : '—'}" aria-label="Reden ${esc(r.naam)}">`}</td>
      <td class="r num">${r.contract === 'zzp' ? (r.iPrijs != null ? `${euro(r.iBedrag)}<small>${dTxt(r.iBetaal)} à ${euro(r.iPrijs)}${r.iToeslag ? ' +ts' : ''}</small>` : '<span class="hint">geen ZZP-tarief</span>') : r.ext ? '<span class="hint">inhuur</span>' : r.iLoon != null ? `${euro(r.iLoon)}<small>loon ${euro(r.iUurloon)}/u + ${String(getal((data.vkRefs || {}).loonOpslag ?? 40)).replace('.', ',')}%</small>` : '<span class="hint">loon (geen uurloon)</span>'}</td></tr>`; }).join('')}
    ${u.km.filter(x => x.contract === 'zzp').map(x => `<tr class="ukkm"><td>${esc(x.naam)}<small>gereden kilometers</small></td><td class="r num">${x.km} km</td><td></td><td class="r num">${x.iPrijs != null ? `${euro(x.iBedrag)}<small>${x.km} km à ${euro(x.iPrijs)}</small>` : '<span class="hint">geen km-vergoeding</span>'}</td></tr>`).join('')}
    </tbody></table><div class="uktot sub"><span>Loonkosten (indicatie)</span><span class="num">${euro(loon)}</span></div><div class="uktot"><span>Inkoop totaal</span><b class="num">${euro(r2((u.totI || 0) + loon))}</b></div></div>`;
    const ver = `<div class="ukkol"><div class="ukkop"><h4>3 · Verkoop</h4><span class="acties">${kan ? `<button class="btn sm" data-act="ukgelijk" data-k="${k}" title="Iedereen op de meest voorkomende uren">Maak gelijk</button><button class="btn sm ghost" data-act="ukreset" data-k="${k}">Terug naar geschreven</button>` : ''}</span></div>
    ${u.regie ? '' : '<p class="hint">Aangenomen werk: geen regieverkoop, uren alleen voor de nacalculatie.</p>'}
    <table class="uktab ukzij"><thead><tr><th>Omschrijving</th><th class="r">Aantal</th><th class="r">Prijs</th><th class="r">Bedrag</th></tr></thead><tbody>
    ${u.rows.filter(r => !r.ext).map(r => `<tr><td>${esc(r.naam)}<small>${esc(r.functie || '—')}${r.afwijkend ? ' · klanttarief' : ''}${r.toeslagTxt ? ' · ' + esc(r.toeslagTxt) : ''}${r.reisDeel != null ? ' · reistijd gedeeld: ' + dTxt(r.reisDeel) : ''}</small></td>
      <td class="r">${vast || !kan || !r.reg ? `<b class="num">${dTxt(r.vMin)}</b>` : `<input id="uk_${r.bonId}_verkoopMin" class="tijdin uki ${r.vAanp ? 'aanp' : ''}" data-vkm="${r.bonId}" value="${r.vAanp ? dTxt(r.vMin) : ''}" placeholder="${r.bt ? dTxt(r.afgerond) : 'u:mm'}" aria-label="Verkoopuren ${esc(r.naam)}">`}</td>
      <td class="r num">${euro(r.prijsV)}${r.toeslagV ? `<small>+ ${euro(r.toeslagV)} toeslag</small>` : ''}</td><td class="r num">${euro(r.bedragV)}</td></tr>`).join('')}
    ${u.km.map(x => `<tr class="ukkm"><td>Gereden kilometers · ${esc(x.naam)}<small>eigen vervoer · ${esc(x.bon || '')}</small></td><td class="r num">${x.km} km</td><td class="r num">${euro(x.prijs)}</td><td class="r num">${euro(x.bedrag)}</td></tr>`).join('')}
    ${u.mat.map(x => `<tr class="ukmat"><td>${esc(x.code)} ${esc(x.naam)}<small>${x.per === 'uur' ? (x.volgt ? 'volgt ' + esc(x.volgt) : 'geplande uren') : 'per ' + x.per}${x.noot ? ' · ' + esc(x.noot) : ''}</small></td>
      <td class="r">${x.per === 'uur' && !vast ? `<input id="uk_m_${esc(x.sl.replace(/\W/g, ''))}" class="tijdin uki ${x.aanp ? 'aanp' : ''}" data-ukm="${k}|${esc(x.sl)}" value="${x.aanp ? dTxt(x.min) : ''}" placeholder="${dTxt(x.min)}" ${dis} aria-label="Uren ${esc(x.code || x.naam)}">` : `<span class="num">${x.per === 'uur' ? dTxt(x.min) : x.aantal + ' ' + x.per}</span>`}</td>
      <td class="r num">${euro(x.prijs)}</td><td class="r num">${euro(x.bedrag)}</td></tr>`).join('')}
    ${u.bonExtra.map(x => `<tr class="ukbonx"><td>${esc(x.oms)}<small>extra buiten de planning · ${esc(x.bron)}${x.afwijkend ? ' · klanttarief' : ''}</small></td><td class="r num">${String(Math.round(x.aantal * 100) / 100).replace('.', ',')} ${esc(x.eenheid || '')}</td><td class="r num">${euro(x.prijs)}</td><td class="r num">${euro(x.bedrag)}</td></tr>`).join('')}
    ${u.extra.map((x, i) => vast || !kan ? `<tr><td>${esc(x.oms)}</td><td class="r num">${String(getal(x.aantal)).replace('.', ',')} ${esc(x.eenheid || '')}</td><td class="r num">${euro(getal(x.prijs))}</td><td class="r num">${euro(x.bedrag)}</td></tr>`
      : `<tr class="ukx"><td><input id="ukx_${i}_${esc(g.key.replace(/\W/g, ''))}_oms" class="uki" data-ukx="${k}|${i}|oms" value="${esc(x.oms || '')}" placeholder="Omschrijving extra kosten"></td><td class="r"><input id="ukx_${i}_${esc(g.key.replace(/\W/g, ''))}_aantal" class="uki num" data-ukx="${k}|${i}|aantal" value="${esc(x.aantal ?? '')}" placeholder="1" style="width:56px"></td><td class="r"><input id="ukx_${i}_${esc(g.key.replace(/\W/g, ''))}_prijs" class="uki num" data-ukx="${k}|${i}|prijs" value="${esc(x.prijs ?? '')}" placeholder="€" style="width:80px"></td><td class="r num">${euro(x.bedrag)} <button class="btn ghost sm" data-act="ukxdel" data-k="${k}" data-i="${i}" aria-label="Weghalen">✕</button></td></tr>`).join('')}
    </tbody></table>${kan ? `<button class="btn sm" data-act="ukxplus" data-k="${k}">+ Extra kosten</button>` : ''}<div class="uktot"><span>Verkoop excl. btw</span><b class="num">${euro(u.totV)}</b></div>${(() => { const ik = r2((u.totI || 0) + loon), m = r2(u.totV - ik); return u.regie && u.totV ? `<div class="uktot marge ${m < 0 ? 'neg' : ''}"><span>Marge (verkoop − inkoop)</span><b class="num">${euro(m)} <small>${Math.round(m / u.totV * 100)}%</small></b></div>` : ''; })()}</div>`;
    const ik = r2((u.totI || 0) + loon), mg = r2(u.totV - ik), open = vast ? [] : ikOpenIn(u);
    const kop = woKop(g.wo), ordernr = (g.wo.ordernummers || []).join(', ');
    return `<article class="ukkaart uk-${s.st}" data-uk-k="${k}"><header><div><span class="wonr">${esc(g.wo.nummer || 'Losse klus')}</span> <b>${esc(g.wo.klant || '')}</b>${kop ? ` <span class="hint">· ${esc(kop)}</span>` : ''}${ordernr ? `<small>Ordernummer klant <span class="num">${esc(ordernr)}</span></small>` : ''}</div>
      <span class="chip ukst ukst-${s.st}">${UK_ST[s.st]}${s.rec.proformaId ? ' · proforma' : ''}</span></header>
    ${!vast && u.blok.length ? `<ul class="dsmeld dsblok">${u.blok.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${!vast && u.waar.length ? `<ul class="dsmeld warn">${u.waar.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${tik}${uit ? `<div class="ukzijaan">${ink}${ver}</div>${ui.ukUit ? '' : `<button class="btn sm ghost ukdicht" data-act="ukdetail" data-k="${k}">Inkoop &amp; verkoop inklappen ▴</button>`}`
      : `<div class="uksam"><span>Verkoop <b class="num">${euro(u.totV)}</b></span><span>Inkoop <b class="num">${euro(ik)}</b></span>${u.regie && u.totV ? `<span class="${mg < 0 ? 'neg' : 'pos'}">Marge <b class="num">${euro(mg)}</b> <small>${Math.round(mg / u.totV * 100)}%</small></span>` : ''}<button class="btn sm" data-act="ukdetail" data-k="${k}">Inkoop &amp; verkoop ${vast ? 'bekijken' : 'bekijken of aanpassen'} ▾</button></div>`}
    <footer><span class="hint">${vast ? `Goedgekeurd ${esc(datumKort(String(s.rec.goedgekeurdOp || '').slice(0, 10)))} door ${esc(s.rec.goedgekeurdDoor || '')}` : magVerkoop() ? 'Na goedkeuren liggen de uren vast en gaan de bonnen op Verwerkt.' : 'Alleen de bedrijfsleider, administratie of hoofdadministratie tikt over en keurt goed.'}</span>
      <span class="acties">${s.st === 'klaar' && magVerkoop() ? (open.length ? `<button class="btn" data-act="ikopen" data-k="${esc('w_' + g.wo.id)}" data-naar="inkoop" title="Eerst de inkoop van deze bonnen vaststellen">Eerst inkoop vaststellen ▶</button>` : `<button class="btn primary" data-act="ukok" data-k="${k}">Goedkeuren</button>`) : ''}${vast && magVerkoop() && !s.rec.proformaId ? `<button class="btn sm" data-act="ukheropen" data-k="${k}">Heropenen</button>` : ''}</span></footer></article>`;
  }
  function vkKlaar() { if (!data.vk || data.vk.key !== vkBereik().van + '|' + vkBereik().tot) { setTimeout(() => laadVerkoop(), 0); return '<div class="panel"><div class="empty">Verkoop laden…</div></div>'; } if (data.vk.fout) return `<div class="panel"><div class="empty">${esc(data.vk.fout)}</div></div>`; return ''; }
  function ukHTML() {
    const wacht = vkKlaar(); if (wacht) return wacht;
    const st = ui.ukDag || vandaag(), alle = st === 'alle', v = vandaag();
    const gs = vkGroepen(alle ? d => d <= v : d => d === st);
    const met = gs.map(g => ({ g, s: ukStaat(g) })), toon = alle ? met.filter(x => x.s.st === 'open' || x.s.st === 'klaar') : met;
    const nK = met.filter(x => x.s.st === 'klaar').length, nO = met.filter(x => x.s.st === 'open').length, nG = met.filter(x => x.s.st === 'Goedgekeurd').length;
    const bar = `<div class="wkbar"><div class="wknav"><button class="btn" data-act="ukdag" data-n="-1" aria-label="Vorige dag" ${alle ? 'disabled' : ''}>◀</button><div class="wklbl dagl">${alle ? 'Alle open dagen' : esc(dagVol(st).replace(/^./, c => c.toUpperCase()))}</div><button class="btn" data-act="ukdag" data-n="1" aria-label="Volgende dag" ${alle ? 'disabled' : ''}>▶</button></div>
      <button class="btn sm" data-act="ukdag" data-n="0" ${!alle && st === v ? 'disabled' : ''}>Vandaag</button><span class="swl"><button class="sw" role="switch" aria-checked="${alle}" data-act="ukalle" aria-label="Alle open dagen"></button>Alle open dagen</span>
      <span class="swl" style="margin-left:auto"><button class="sw" role="switch" aria-checked="${!!ui.ukUit}" data-act="ukuit" aria-label="Alles uitgeklapt tonen"></button>Alles uitgeklapt</span><span class="hint wkn">${toon.length} ${toon.length === 1 ? 'opdracht' : 'opdrachten'}</span></div>`;
    const toek = !alle && st > v ? `<div class="dsmeld warn">Deze dag ligt na vandaag (${esc(datumKort(v))}). Overtikken en goedkeuren kan pas als het werk voorbij is.</div>` : '';
    return `<div class="panel">${bar}${toek}
    <div class="wbstrook ${nO || nK ? 'open' : 'klaar'}"><span><b>${alle ? 'Alle open dagen' : 'Uren ' + esc(langeDatum(st))}</b><br><span class="hint">Controleer de tijden en keur de dag goed. Inkoop en verkoop rekent de app zelf uit.</span></span><span class="wbstrook-tel"><b>${nO}</b> overtikken · <b>${nK}</b> klaar${alle ? '' : ` · <b>${nG}</b> goedgekeurd`}</span>${nK > 1 && magVerkoop() ? `<button class="btn primary" data-act="ukok" data-k="${esc(met.filter(x => x.s.st === 'klaar').map(x => x.g.key).join('~'))}">Alle ${nK} goedkeuren</button>` : ''}</div>
    ${data.vk.laden ? '<div class="empty">Laden…</div>' : toon.length ? `<div class="dslijst">${toon.map(x => (alle ? `<h3 class="dsdag">${esc(langeDatum(x.g.datum))}</h3>` : '') + ukKaartHTML(x.g)).join('')}</div>` : `<div class="empty">${alle ? 'Alles is goedgekeurd.' : 'Geen werk op deze dag.'}</div>`}</div>`;
  }
  /* werklijst per week: per werkopdracht de dagen afwerken */
  const WL_ST = { open: ['overtikken', 'open'], klaar: ['goedkeuren', 'klaar'], Goedgekeurd: ['goedgekeurd', 'ok'], nog: ['nog niet uitgevoerd', 'nog'] };
  function wlLijst() {
    const st = wkStand('wl'), v = vandaag(), b = st === 'alle' ? { van: addDays(v, -62), tot: v, alle: true } : { van: st, tot: addDays(st, 6), alle: false };
    const m = new Map();
    for (const g of vkGroepen(d => d >= b.van && d <= b.tot && d <= v)) { const key = 'w_' + g.wo.id; if (!m.has(key)) m.set(key, { key, wo: g.wo, dagen: [] }); m.get(key).dagen.push({ g, st: ukStaat(g).st }); }
    let ws = [...m.values()].map(x => { x.tel = {}; x.dagen.forEach(d => { x.tel[d.st] = (x.tel[d.st] || 0) + 1; }); x.klaarOk = x.dagen.every(d => d.st === 'Goedgekeurd'); x.teDoen = x.dagen.some(d => d.st === 'open' || d.st === 'klaar'); x.som = x.dagen.reduce((a, d) => { if (d.st === 'nog') return a; const s = ukStaat(d.g), u = s.st === 'Goedgekeurd' ? { totV: +s.rec.totVerkoop || 0 } : s.u; return a + (u.totV || 0); }, 0); return x; });
    if (b.alle) ws = ws.filter(x => !x.klaarOk);
    return { ws: ws.sort((a, c) => a.dagen[0].g.datum.localeCompare(c.dagen[0].g.datum) || nl(a.wo.nummer, c.wo.nummer)), b };
  }
  const wlStip = d => `<span class="wlstip wl-${WL_ST[d.st][1]}" title="${esc(dagVol(d.g.datum) + ': ' + WL_ST[d.st][0])}">${esc(DAG[parseD(d.g.datum).getDay()].slice(0, 2))}</span>`;
  function wlHTML() {
    const wacht = vkKlaar(); if (wacht) return wacht;
    const { ws, b } = wlLijst();
    if (ui.wlWO) { const i = ws.findIndex(x => x.key === ui.wlWO); if (i >= 0) return wlWoHTML(ws, i); ui.wlWO = null; }
    return `<div class="panel">${weekBar('wl', ws.length, ws.length === 1 ? 'werkopdracht' : 'werkopdrachten')}
    <div class="wbstrook ${ws.some(x => x.teDoen) ? 'open' : 'klaar'}"><span><b>Verkoop per werkopdracht</b><br><span class="hint">Werk per werkopdracht de dagen af: overtikken, controleren en goedkeuren. Daarna gaan ze naar de proforma.</span></span></div>
    ${data.vk.laden ? '<div class="empty">Laden…</div>' : ws.length ? `<div class="wllijst">${ws.map(x => { const st = x.klaarOk ? 'ok' : x.tel.klaar ? 'klaar' : x.tel.open ? 'open' : 'nog', kop = woKop(x.wo);
      return `<button class="wlrij wlr-${st}" data-act="wlopen" data-k="${esc(x.key)}"><span class="wlwo"><span class="wonr">${esc(x.wo.nummer || 'Losse klus')}</span><b>${esc(x.wo.klant || '')}</b>${kop ? `<small>${esc(kop)}</small>` : ''}</span>
        <span class="wlstippen">${x.dagen.map(wlStip).join('')}</span><span class="wlinfo">${x.som ? `<b class="num">${euro(x.som)}</b>` : `${x.dagen.length} dag${x.dagen.length === 1 ? '' : 'en'}`}<small>${x.klaarOk ? '✓ klaar' : [x.tel.open ? x.tel.open + ' overtikken' : '', x.tel.klaar ? x.tel.klaar + ' goedkeuren' : '', x.tel.nog ? x.tel.nog + ' nog niet uitgevoerd' : ''].filter(Boolean).join(' · ')}</small></span><span class="wlpijl" aria-hidden="true">›</span></button>`; }).join('')}</div>
      <p class="hint wllegenda"><span class="wlstip wl-open">ma</span> overtikken <span class="wlstip wl-klaar">ma</span> goedkeuren <span class="wlstip wl-ok">ma</span> goedgekeurd <span class="wlstip wl-nog">ma</span> nog niet uitgevoerd</p>` : `<div class="empty">${b.alle ? 'Alles is goedgekeurd.' : 'Geen werk in deze week.'}</div>`}</div>`;
  }
  function wlWoHTML(ws, i) {
    const x = ws[i], volg = ws.slice(i + 1).concat(ws.slice(0, i)).find(y => y.teDoen && y.key !== x.key), kop = woKop(x.wo), rest = x.dagen.filter(d => d.st === 'open' || d.st === 'klaar');
    const eind = x.klaarOk || !rest.length ? `<div class="wbstrook ${x.klaarOk ? 'klaar' : 'open'} wleind"><span><b>${x.klaarOk ? '✓ Deze werkopdracht is klaar' : 'Alles wat binnen is, is goedgekeurd'}</b></span><span class="acties">${volg ? `<button class="btn primary" data-act="wlopen" data-k="${esc(volg.key)}">Volgende werkopdracht ▶</button>` : ''}<button class="btn" data-act="wlterug">Terug naar werklijst</button></span></div>` : '';
    return `<div class="panel"><div class="wlkop"><button class="btn sm" data-act="wlterug">◀ Werklijst</button><div><span class="wonr">${esc(x.wo.nummer || 'Losse klus')}</span> <b>${esc(x.wo.klant || '')}</b>${kop ? ` <span class="hint">· ${esc(kop)}</span>` : ''}<small>Werkopdracht ${i + 1} van ${ws.length} · ${x.dagen.map(wlStip).join('')}</small></div>${volg ? `<button class="btn sm" data-act="wlopen" data-k="${esc(volg.key)}">Volgende ▶</button>` : ''}</div>
    ${eind}<div class="dslijst">${x.dagen.map(d => `<h3 class="dsdag">${esc(langeDatum(d.g.datum))}</h3>` + ukKaartHTML(d.g)).join('')}</div></div>`;
  }
  /* --- schrijven --- */
  async function vkUrenstaat(key, wijzig) {
    const rec = vkRec(key), [wo, datum] = key.split('|'), body = { matMin: { ...(rec.matMin || {}) }, extra: (rec.extra || []).map(x => ({ ...x })) };
    wijzig(body);
    const api = { materieelUren: Object.entries(body.matMin).map(([sl, min]) => { const [klusId, materieelId] = sl.split('|'); return { klusId, materieelId, minuten: Math.round(+min) }; }),
      extra: body.extra.map(x => ({ omschrijving: x.oms || '', aantal: getal(x.aantal), prijs: getal(x.prijs), eenheid: x.eenheid || null })) };
    const headers = { 'Content-Type': 'application/json', ...(rec.version ? { 'If-Match': '"' + rec.version + '"' } : { 'If-None-Match': '*' }) };
    try { const r = await ctx.request('/api/planning/verkoop/urenstaten/' + wo + '/' + datum, { method: 'PUT', headers, body: JSON.stringify(api) }); data.vk.staten.set(key, normStaat(r)); }
    catch (error) { toast(error.status === 412 ? 'Deze dag is intussen gewijzigd; de nieuwste stand staat er nu. Voer je wijziging opnieuw in.' : 'Opslaan mislukt: ' + error.message, true); if (error.status === 412) await laadVerkoop(true); }
    render();
  }
  async function vkBonVerkoop(id, patch) {
    const e = data.dig.get(id), reg = e && e.reg; if (!reg) return;
    const body = { verkoopMin: reg.verkoopMin ?? null, functieId: reg.functieId ?? null, ...patch };
    try { const r = await ctx.request('/api/planning/werkbonnen/' + id + '/verkoop', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + reg.version + '"' }, body: JSON.stringify(body) }); e.reg = normReg(r && r.registratie ? r.registratie : r); }
    catch (error) { toast(error.status === 412 ? 'Deze werkbon is intussen gewijzigd; de nieuwste stand staat er nu. Voer je wijziging opnieuw in.' : 'Opslaan mislukt: ' + error.message, true); if (error.status === 412) await laadDigitaal(); }
    render();
  }
  async function ukGoedkeuren(keys) {
    let n = 0, over = 0;
    for (const key of keys) {
      const g = vkGroepen(() => true).find(x => x.key === key); if (!g) continue;
      const s = ukStaat(g); if (s.st !== 'klaar') { over++; continue; }
      const u = s.u, [wo, datum] = key.split('|');
      const regels = [
        ...u.rows.map(r => ({ soort: 'uren', werkbonId: r.bonId, werkbonNummer: r.bon, medewerkerId: r.medewerkerId, inhuurmedewerkerId: r.inhuurmedewerkerId, klusId: r.klusId, naam: r.naam,
          functieId: r.functieId ? +r.functieId : null, functie: r.functie || null, contract: r.contract, extern: r.ext, tijdTxt: r.tijdTxt || null, brutoMin: r.bt ? r.bt.tot : null, reisMin: r.bt ? r.bt.reis : null,
          pauzeMin: r.bt ? r.bt.pauze : null, aantal: r.vMin, eenheid: 'uur', prijs: r.prijsV, toeslag: r.toeslagV, toeslagTxt: r.toeslagTxt || null, bedrag: r.bedragV, afwijkend: r.afwijkend,
          reisDeelMin: r.reisDeel, inkoopMin: r.iMin, inkoopReden: r.iReden || null, inkoopBetaalMin: r.iBetaal, inkoopPrijs: r.iPrijs, inkoopToeslag: r.iToeslag, inkoopBedrag: r.iBedrag,
          inkoopLoon: r.iLoon, inkoopUurloon: r.iUurloon })),
        ...u.km.map(x => ({ soort: 'km', werkbonId: x.bonId, werkbonNummer: x.bon, medewerkerId: x.medewerkerId, inhuurmedewerkerId: x.inhuurmedewerkerId, klusId: x.klusId, naam: x.naam, contract: x.contract,
          extern: false, aantal: x.km, eenheid: 'km', prijs: x.prijs, toeslag: 0, bedrag: x.bedrag, afwijkend: false, inkoopPrijs: x.iPrijs, inkoopBedrag: x.iBedrag })),
        ...u.mat.map(x => ({ soort: 'mat', klusId: x.klusId, materieelId: x.matId, code: x.code || null, naam: x.naam || '', aantal: x.per === 'uur' ? x.min : x.aantal, eenheid: x.per,
          prijs: x.prijs, toeslag: 0, bedrag: x.bedrag, afwijkend: false, extern: false, noot: x.noot || null })),
        ...u.extra.map(x => ({ soort: 'extra', naam: x.oms || '', aantal: getal(x.aantal), eenheid: x.eenheid || null, prijs: getal(x.prijs), toeslag: 0, bedrag: x.bedrag, afwijkend: false, extern: false })),
        ...(u.bonExtra || []).map(x => ({ soort: 'extra', werkbonId: x.bonId, werkbonNummer: x.bron, naam: x.oms + ' (' + x.bron + ')', aantal: r2(x.aantal), eenheid: x.eenheid || null,
          prijs: x.prijs, toeslag: 0, bedrag: x.bedrag, afwijkend: !!x.afwijkend, extern: false }))];
      try {
        const r = await ctx.request('/api/planning/verkoop/urenstaten/' + wo + '/' + datum + '/goedkeuren', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: u.rec.version || 0, regels, totVerkoop: u.totV, totInkoop: r2(u.totI + u.rows.reduce((a, x) => a + (x.iLoon || 0), 0)), regie: u.regie }) });
        data.vk.staten.set(key, normStaat(r)); n++;
        u.rows.forEach(x => { const w = data.slips.find(y => y.id === x.bonId); if (w && !x.ext && (w.status === 'Retour')) w.status = 'Verwerkt'; });
      } catch (error) { over++; toast((error.status === 409 ? '' : 'Goedkeuren mislukt: ') + error.message, true); if (error.status === 412) await laadVerkoop(true); }
    }
    if (n) toast(`${n} dag${n === 1 ? '' : 'en'} goedgekeurd${over ? ' · ' + over + ' nog niet compleet' : ''}`);
    render();
  }
  async function ukHeropen(key) {
    const rec = vkRec(key), [wo, datum] = key.split('|');
    try { const r = await ctx.request('/api/planning/verkoop/urenstaten/' + wo + '/' + datum + '/heropen', { method: 'POST', headers: { 'If-Match': '"' + rec.version + '"' } }); data.vk.staten.set(key, normStaat(r)); toast('Dag heropend'); }
    catch (error) { toast(error.status === 409 ? error.message : error.status === 412 ? 'Intussen gewijzigd; probeer opnieuw.' : 'Heropenen mislukt: ' + error.message, true); if (error.status === 412) await laadVerkoop(true); }
    render();
  }
  async function ukGelijk(key) {
    const g = vkGroepen(() => true).find(x => x.key === key); if (!g) return; const u = ukDag(g), rs = u.rows.filter(r => !r.ext && r.bt && r.reg);
    if (rs.length < 2) { toast('Gelijk maken kan pas vanaf twee medewerkers met tijden', true); return; }
    const tel = new Map(); rs.forEach(r => tel.set(r.afgerond, (tel.get(r.afgerond) || 0) + 1)); const doel = [...tel.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
    for (const r of rs) await vkBonVerkoop(r.bonId, { verkoopMin: doel });
    toast('Verkoop gelijk gemaakt op ' + dTxt(doel) + ' per medewerker');
  }
  async function ukReset(key) {
    const g = vkGroepen(() => true).find(x => x.key === key); if (!g) return; const u = ukDag(g);
    for (const r of u.rows.filter(r => r.vAanp)) await vkBonVerkoop(r.bonId, { verkoopMin: null });
    if (Object.keys(vkRec(key).matMin || {}).length) await vkUrenstaat(key, b => { b.matMin = {}; });
    toast('Verkoop terug naar de geschreven uren');
  }

  /* ===== stap 5: Proforma & factuur en stap 6: Self-bill ZZP (1-op-1 het prototype) =====
   * Gegevens: /api/planning/proformas (voorstellen, lijst, open regiedagen), /proformas/{id} (detail) en /selfbills.
   * Elke wijziging met If-Match op de versie van de proforma of self-bill; bij 412 blijft je wijziging bewaard. */
  const PF_ST = { klaar: 'Klaar om te versturen', verstuurd: 'Verstuurd, wacht op akkoord', akkoord: 'Akkoord', gefactureerd: 'Gefactureerd', vervallen: 'Ingetrokken' };
  const SB_ST = { klaar: 'Klaar om te versturen', verstuurd: 'Verstuurd, wacht op akkoord', akkoord: 'Akkoord ZZP\'er', vervallen: 'Ingetrokken' };
  const SB_BTW = { 21: 'Btw 21%', verlegd: 'Btw verlegd', geen: 'Geen btw (KOR)' };
  const magPf = () => magAfronden() && stapRecht('proforma') === 'bewerk';
  const magSb = () => magAfronden() && stapRecht('selfbill') === 'bewerk';
  const periodeTxt = (van, tot) => van === tot ? langeDatum(van) : `Week ${weeknr(van)} · ${datumKort(van)} t/m ${datumKort(tot)}`;
  const pctTxt = x => String(r2(getal(x))).replace('.', ',');
  const qTxt = (q, e) => e === 'uur' ? dTxt(q) : String(r2(q)).replace('.', ',') + ' ' + (e || '');
  const ordEerste = t => String(t || '').split(/\s*;\s*/).map(x => x.trim()).find(Boolean) || '';
  function fbBereik(k) { const st = wkStand(k), v = vandaag(); return st === 'alle' ? { van: addDays(v, -365), tot: addDays(v, 31), alle: true } : { van: st, tot: addDays(st, 6), alle: false }; }
  async function laadFb(soort, force) {
    const k = soort === 'pf' ? 'pf' : 'sb', b = fbBereik(k), key = b.van + '|' + b.tot, d = data[k];
    if (!force && d && d.key === key && !d.fout) return;
    data[k] = { ...(d || {}), key, laden: true, fout: '' }; render();
    const eind = window.VsvkLoading?.begin?.() || (() => {});
    try {
      const [o, refs] = await Promise.all([ctx.request(`/api/planning/${soort === 'pf' ? 'proformas' : 'selfbills'}?van=${b.van}&tot=${b.tot}`),
        data.vkRefs ? data.vkRefs : ctx.request('/api/planning/verkoop/referenties').catch(() => null)]);
      if (refs) data.vkRefs = refs;
      if (data[k].key === key) data[k] = { key, o, laden: false, fout: '' };
    } catch (error) { if (data[k].key === key) data[k] = { key, o: null, laden: false, fout: (soort === 'pf' ? 'Proforma\'s' : 'Self-bills') + ' laden mislukt: ' + error.message }; }
    finally { eind(); }
    render();
  }
  function fbKlaar(k) {
    const b = fbBereik(k), d = data[k];
    if (!d || d.key !== b.van + '|' + b.tot) { setTimeout(() => laadFb(k), 0); return '<div class="panel"><div class="empty">Laden…</div></div>'; }
    if (d.fout) return `<div class="panel"><div class="empty">${esc(d.fout)}</div></div>`;
    if (!d.o) return '<div class="panel"><div class="empty">Laden…</div></div>';
    return '';
  }
  const etagVan = v => '"' + v + '"';
  async function fbSchrijf(url, versie, body, opnieuw) {
    try {
      const r = await ctx.request(url, { method: body === undefined ? 'POST' : body.__put ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json', 'If-Match': etagVan(versie) },
        body: JSON.stringify(body && body.__put ? body.data : body || {}) });
      ui.fbConflict = null; return r;
    } catch (error) {
      if (error.status === 412) { ui.fbConflict = { tekst: 'Intussen door iemand anders gewijzigd. Hieronder de nieuwste stand; je wijziging is bewaard.', opnieuw }; return null; }
      toast(error.status === 409 || error.status === 400 ? String(error.message || 'Dit kan nu niet.').replace(/^"|"$/g, '') : 'Opslaan mislukt: ' + error.message, true);
      return null;
    }
  }
  /* --- proforma: overzicht --- */
  const dagRegels = d => [...(d.regels || []).filter(x => x.soort === 'uren' && !x.extern), ...(d.regels || []).filter(x => x.soort !== 'uren' && +x.bedrag)];
  const kmOms = x => x.soort === 'km' ? 'Gereden kilometers · ' + x.naam : ((x.code || '') + ' ' + x.naam).trim();
  function pfVoorbeeldHTML(dagen) {
    const per = new Map(); dagen.forEach(d => { const k = d.werkopdrachtNummer || d.werkopdrachtId; if (!per.has(k)) per.set(k, { wo: d.werkopdrachtNummer, ord: d.ordernummer, kop: d.kop, ds: [] }); per.get(k).ds.push(d); });
    return [...per.values()].map(w => `<tr class="dsgrp"><td colspan="5">${esc(w.wo || 'Losse klus')}${w.ord ? ' · ordernr ' + esc(w.ord) : ''}${w.kop ? ' · ' + esc(w.kop) : ''}</td></tr>` + w.ds.map(d => dagRegels(d).map(x => x.soort === 'uren'
      ? `<tr><td class="nw">${esc(datumKort(d.datum))}</td><td>${esc(x.naam)}<small>${esc(x.functie || '')}${x.toeslagTxt ? ' · ' + esc(x.toeslagTxt) : ''}</small></td><td class="r num">${dTxt(+x.aantal)}</td><td class="r num">${euro(x.prijs)}</td><td class="r num">${euro(x.bedrag)}</td></tr>`
      : `<tr><td class="nw">${esc(datumKort(d.datum))}</td><td>${esc(kmOms(x))}</td><td class="r num">${qTxt(+x.aantal, x.eenheid)}</td><td class="r num">${euro(x.prijs)}</td><td class="r num">${euro(x.bedrag)}</td></tr>`).join('')).join('')).join('');
  }
  function pfHTML() {
    const wacht = fbKlaar('pf'); if (wacht) return wacht;
    const st = wkStand('pf'), alle = st === 'alle', o = data.pf.o, ks = o.kandidaten || [], ps = o.proformas || [], open = o.openDagen || [];
    const kand = ks.map(x => `<article class="fackaart" data-pfk="${esc(x.key)}"><header><div><b>${esc(x.klant)}</b>${x.debiteurnummer ? ` <span class="num hint">deb. ${esc(x.debiteurnummer)}</span>` : ''}<small>${esc(periodeTxt(x.van, x.tot))} · ${x.dagen.length} dag${x.dagen.length === 1 ? '' : 'en'} goedgekeurd · per ${x.perDag ? 'dag' : 'week'}</small></div><b class="num">${euro(x.totaal)}</b></header>
      <div class="scroll"><table class="dsreg facreg"><thead><tr><th>Datum</th><th>Omschrijving</th><th class="r">Uren / aantal</th><th class="r">Prijs</th><th class="r">Bedrag</th></tr></thead><tbody>${pfVoorbeeldHTML(x.dagen)}</tbody></table></div>
      <footer><span class="hint">${x.btwVerlegd ? 'Btw verlegd' : 'Met btw'} · G-rekening ${pctTxt(x.gPerc)}%</span><span class="acties">${magPf() ? `<button class="btn primary" data-act="pfmaak" data-k="${esc(x.key)}">Maak proforma</button>` : '<span class="hint">Alleen bedrijfsleider of administratie</span>'}</span></footer></article>`).join('');
    const lijst = ps.length ? `<h3 class="dsdag">Proforma's in deze periode</h3><div class="scroll"><table class="list std pfl"><thead><tr><th>Proforma</th><th>Klant</th><th>Periode</th><th class="r">Bedrag</th><th>Status</th><th>Volgende stap</th></tr></thead><tbody>${ps.map(p => `<tr class="pf-${p.status}"><td class="num nw"><b>${esc(p.nummer)}</b></td><td>${esc(p.klant)}</td><td class="nw">${esc(periodeTxt(p.van, p.tot))}</td><td class="num r nw">${euro(p.totaal)}</td>
      <td><span class="chip pfst-${p.status}">${PF_ST[p.status] || p.status}</span>${p.akkoordNaam ? `<small class="hint" style="display:block">${esc(p.akkoordNaam)} · ${esc(datumKort(p.akkoordDatum))}${p.akkoordInternNr ? ' · ' + esc(p.akkoordInternNr) : ''}</small>` : ''}</td>
      <td class="pfvolg">${pfStapHTML(p)}<div class="acties">${pfVolgendeHTML(p)}${p.status !== 'vervallen' ? `${p.status !== 'akkoord' ? `<button class="btn sm" data-act="pfopen" data-id="${p.id}" title="Verdelen, facturen en mandagenregister">Openen</button>` : ''}<button class="btn sm" data-act="pfpdf" data-id="${p.id}">PDF</button>` : ''}${magPf() && p.status === 'klaar' ? `<button class="btn sm ghost" data-act="pfak" data-id="${p.id}" title="Akkoord al binnen, bijvoorbeeld telefonisch">Akkoord</button>` : ''}${magPf() && p.status === 'verstuurd' ? `<button class="btn sm ghost" data-act="pfmail" data-id="${p.id}">Opnieuw mailen</button>` : ''}${magPf() && (p.status === 'klaar' || p.status === 'verstuurd') ? `<button class="btn sm ghost" data-act="pfintrek" data-id="${p.id}">${ui.pfTerug === p.id ? 'Zeker? Klik nogmaals' : 'Intrekken'}</button>` : ''}</div></td></tr>`).join('')}</tbody></table></div>` : '';
    return `<div class="panel">${weekBar('pf', ks.length, ks.length === 1 ? 'voorstel' : 'voorstellen')}
      <div class="wbstrook ${ks.length ? 'open' : 'klaar'}"><span><b>Proforma ${alle ? 'alle weken' : 'week ' + weeknr(st)}</b><br><span class="hint">Alleen goedgekeurde regiedagen. De klant keurt de proforma per mail goed; daarna factureer je per ordernummer.</span></span><span class="wbstrook-tel"><b>${ks.length}</b> klaar om te maken · <b>${ps.filter(p => p.status === 'verstuurd').length}</b> wacht op akkoord</span></div>
      ${open.length ? `<div class="dsmeld warn">⚠ ${open.length} regiedag${open.length === 1 ? '' : 'en'} in deze periode ${open.length === 1 ? 'is' : 'zijn'} nog niet goedgekeurd: ${open.slice(0, 8).map(g => `<button class="btn link inl" data-act="pfnaardag" data-d="${g.datum}">${esc(datumKort(g.datum))}${g.werkopdrachtNummer ? ' ' + esc(g.werkopdrachtNummer) : ''}</button>`).join(', ')}.</div>` : ''}
      ${data.pf.laden ? '<div class="empty">Laden…</div>' : kand ? `<div class="dslijst">${kand}</div>` : '<div class="empty">Geen goedgekeurde dagen die nog op een proforma moeten.</div>'}${lijst}</div>`;
  }
  function pfStapHTML(p) {
    if (p.status === 'vervallen') return '';
    const st = p.status, nf = p.facturen != null ? p.facturen : (p.facturenLijst || []).length;
    const n = st === 'klaar' ? 1 : st === 'verstuurd' ? 2 : st === 'akkoord' ? (nf ? 4 : 3) : st === 'gefactureerd' ? 5 : 1;
    return `<ol class="pfstap" aria-label="Voortgang">${['Gemaakt', 'Verstuurd', 'Akkoord klant', 'Facturen klaar', 'Gefactureerd'].map((l, i) => `<li class="${i < n ? 'ok' : i === n ? 'nu' : ''}">${l}</li>`).join('')}</ol>`;
  }
  function pfVolgendeHTML(p) {
    if (p.status === 'vervallen') return '';
    if (!magPf()) return p.status === 'gefactureerd' ? '' : '<span class="hint">Volgende stap: bedrijfsleider of administratie</span>';
    if (p.status === 'klaar') return `<button class="btn sm primary" data-act="pfmail" data-id="${p.id}">Versturen per mail</button>`;
    if (p.status === 'verstuurd') return `<button class="btn sm primary" data-act="pfak" data-id="${p.id}">Akkoord registreren</button>`;
    if (p.status === 'akkoord') return `<button class="btn sm primary" data-act="pfopen" data-id="${p.id}">${p.facturen ? 'Factuurnummers invullen' : 'Verdelen en facturen klaarzetten'}</button>`;
    return '<span class="chip pfst-akkoord">✓ klaar</span>';
  }
  async function pfDetail(id) { const p = await ctx.request('/api/planning/proformas/' + id); data.pfDet = data.pfDet || new Map(); data.pfDet.set(id, p); return p; }
  async function pfMaak(key) {
    const x = (data.pf.o.kandidaten || []).find(v => v.key === key); if (!x) { toast('Dit voorstel bestaat niet meer', true); return; }
    try {
      const p = await ctx.request('/api/planning/proformas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ klantId: x.klantId, van: x.van, tot: x.tot, dagen: x.dagen.map(d => ({ werkopdrachtId: d.werkopdrachtId, datum: d.datum })) }) });
      toast(p.nummer + ' gemaakt · download de PDF en verstuur hem');
    } catch (error) { toast(error.status === 409 ? String(error.message).replace(/^"|"$/g, '') : 'Proforma maken mislukt: ' + error.message, true); }
    await laadFb('pf', true);
  }
  async function pfMail(id) {
    const p = await pfDetail(id), kl = p.klant, aan = kl.email || kl.factuurEmail || '';
    const per = p.van === p.tot ? langeDatum(p.van) : `week ${weeknr(p.van)} (${datumKort(p.van)} t/m ${datumKort(p.tot)})`;
    const body = `Beste ${'heer/mevrouw'},\n\nHierbij de proforma ${p.nummer} voor de uitgevoerde werkzaamheden in ${per}, totaal ${euro(p.totaal)} excl. btw.\n\nWilt u deze controleren en per mail akkoord geven? Graag met uw naam, de datum en uw interne nummer voor de facturatie. Hoort een deel bij een ander ordernummer, laat het ons weten, dan verdelen wij het.\n\nNa uw akkoord ontvangt u de factuur.\n\nMet vriendelijke groet,\n${(ctx.user && ctx.user.name) || 'VSVK'}\nVSVK`;
    try { window.open(`mailto:${encodeURIComponent(aan)}?subject=${encodeURIComponent(`Proforma ${p.nummer} – ${kl.naam} – ${per}`)}&body=${encodeURIComponent(body)}`, '_blank'); } catch { /* geen mailprogramma */ }
    const r = await fbSchrijf('/api/planning/proformas/' + id + '/verstuurd', p.version, { aan: aan || null }, () => pfMail(id));
    if (r) toast('Je mailprogramma opent · voeg de PDF ' + p.nummer + '.pdf als bijlage toe');
    await laadFb('pf', true);
  }
  async function pfAkOpen(id) { const p = await pfDetail(id); ui.modal = { type: 'pfak', id, p }; render(); setTimeout(() => document.getElementById('pfa_naam')?.focus(), 0); }
  async function pfAkOk() {
    const m = ui.modal, waarde = id => ((document.getElementById(id) || {}).value || '').trim(), naam = waarde('pfa_naam'), datum = waarde('pfa_datum');
    if (!naam || !datum) { toast('Vul de naam en de datum van het akkoord in', true); return; }
    m.invoer = { naam, datum, internNr: waarde('pfa_intern') || null, bewijs: waarde('pfa_bewijs') || null };
    const r = await fbSchrijf('/api/planning/proformas/' + m.id + '/akkoord', m.p.version, m.invoer);
    if (r) { ui.modal = null; toast(r.nummer + ' akkoord vastgelegd'); await laadFb('pf', true); return; }
    if (ui.fbConflict) { m.p = await pfDetail(m.id); render(); }
  }
  async function pfIntrek(id) {
    if (ui.pfTerug !== id) { ui.pfTerug = id; render(); return; }
    ui.pfTerug = null; const p = await pfDetail(id);
    if (await fbSchrijf('/api/planning/proformas/' + id + '/intrekken', p.version)) toast(p.nummer + ' ingetrokken · de dagen zijn weer vrij');
    await laadFb('pf', true);
  }
  /* --- proforma: detail (verdelen, facturen, mandagenregister) --- */
  function pfLijnen(p) {
    const btw = new Map((p.btw || []).map(b => [b.regelId, b.btw])), out = [];
    (p.dagen || []).slice().sort((a, b) => a.datum.localeCompare(b.datum)).forEach(d => dagRegels(d).forEach(x => {
      const oms = x.soort === 'uren' ? x.naam + (x.functie ? ' · ' + x.functie : '') : x.soort === 'mat' || x.soort === 'km' ? kmOms(x) : (x.naam || 'Extra kosten');
      out.push({ key: x.id, datum: d.datum, woNr: d.werkopdrachtNummer || '', ordWO: ordEerste(d.ordernummer), soort: x.soort, oms, bon: x.werkbonNummer || '', qty: +x.aantal, eenheid: x.eenheid || '', prijs: +x.prijs, bedrag: +x.bedrag,
        btwKeus: x.soort === 'extra', btw: x.soort === 'extra' && btw.get(x.id) ? btw.get(x.id) : p.btwVerlegd ? 'verlegd' : '21' });
    }));
    return out;
  }
  function pfVerd(p) { const m = {}; (p.verdeling || []).slice().sort((a, b) => a.deel - b.deel).forEach(v => { (m[v.regelId] = m[v.regelId] || []).push({ order: v.ordernummer, qty: v.aantal == null ? null : +v.aantal }); }); return m; }
  function pfDelen(v, l) { const d = v[l.key]; if (!d || !d.length) return [{ order: l.ordWO, qty: l.qty }]; const rest = d.slice(1).reduce((a, x) => a + (+x.qty || 0), 0); return [{ order: d[0].order, qty: l.qty - rest }, ...d.slice(1).map(x => ({ order: x.order, qty: +x.qty || 0 }))]; }
  function pfCheck(ls, v) { const fout = []; let open = 0; ls.forEach(l => { const ds = pfDelen(v, l); if (ds.some(d => !String(d.order || '').trim())) { open += l.bedrag; fout.push(`${datumKort(l.datum)} ${l.oms}: geen ordernummer`); } if (ds.some(d => d.qty < 0)) fout.push(`${datumKort(l.datum)} ${l.oms}: delen zijn samen meer dan de regel`); }); return { ok: !fout.length, fout, open: r2(open) }; }
  function pfPerOrder(ls, v) {
    const m = new Map(); ls.forEach(l => { const ds = pfDelen(v, l); let rest = l.bedrag;
      ds.forEach((d, i) => { const b = i === ds.length - 1 ? r2(rest) : r2(l.qty ? l.bedrag * d.qty / l.qty : 0); rest = r2(rest - b); const o = String(d.order || '').trim() || '(geen ordernummer)';
        if (!m.has(o)) m.set(o, { order: o, totaal: 0 }); m.get(o).totaal = r2(m.get(o).totaal + b); }); });
    return [...m.values()].sort((a, b) => a.order.localeCompare(b.order, 'nl', { numeric: true }));
  }
  function pfOrdOpts(p, ls, sel) {
    const nrs = [...new Set([...(p.ordernummers || []), ...ls.map(l => l.ordWO), ...(ui.pfOrdExtra || []), sel].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'nl', { numeric: true }));
    const pl = pfOrdInfo(p);
    return `<option value="">— kies ordernummer —</option>${nrs.map(n => { const i = pl(n); return `<option value="${esc(n)}" ${n === sel ? 'selected' : ''}>${esc(n)}${i && i.projectleider ? ' · ' + esc(i.projectleider) : ''}</option>`; }).join('')}`;
  }
  /* ordernummer → projectleider/intern nummer uit Lijsten › Ordernummers */
  function pfOrdInfo(p) {
    const m = new Map((p.ordernummerInfo || []).map(o => [String(o.nummer).trim().toLowerCase(), o]));
    return n => m.get(String(n || '').trim().toLowerCase()) || null;
  }
  /* nieuw ordernummer: meteen in Lijsten › Ordernummers bij deze klant; bestaat het al, dan dat gebruiken */
  async function pfOrdPlus(v) {
    const m = ui.modal; if (!m || m.type !== 'pf') return;
    const p = m.p, bestaand = (p.ordernummers || []).find(n => n.trim().toLowerCase() === v.toLowerCase());
    if (bestaand) { toast('Ordernummer ' + bestaand + ' staat al in de lijst.'); return; }
    try {
      const o = await ctx.request('/api/planning/ordernummers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ klantId: p.klant.id, nummer: v, actief: true }) });
      p.ordernummers = [...(p.ordernummers || []), o.nummer]; p.ordernummerInfo = [...(p.ordernummerInfo || []), { nummer: o.nummer, projectleider: o.projectleider, internNr: o.internNr }];
      toast('Ordernummer ' + o.nummer + ' toegevoegd aan Lijsten › Ordernummers.');
    } catch (e) {
      if (e.status === 409) {
        try { const p2 = await pfDetail(m.id); if (ui.modal === m) { p.ordernummers = p2.ordernummers; p.ordernummerInfo = p2.ordernummerInfo; } } catch { /* lijst blijft */ }
        if (!(p.ordernummers || []).some(n => n.trim().toLowerCase() === v.toLowerCase())) ui.pfOrdExtra = [...new Set([...(ui.pfOrdExtra || []), v])];
        toast('Ordernummer ' + v + ' bestaat al bij deze klant (mogelijk inactief); het is nu te kiezen.');
      } else {
        ui.pfOrdExtra = [...new Set([...(ui.pfOrdExtra || []), v])];
        toast('Opslaan in Lijsten › Ordernummers lukte niet' + (e.status === 403 ? ' (geen rechten)' : '') + '; alleen voor deze proforma te kiezen.', true);
      }
    }
    if (ui.modal === m) render();
  }
  async function pfOpen(id) { ui.pfOrdExtra = []; ui.fbConflict = null; const p = await pfDetail(id); ui.modal = { type: 'pf', id, p }; render(); }
  function pfModalHTML(m) {
    const p = m.p, fs = p.facturen || [], vast = fs.length > 0 || p.status === 'vervallen' || p.status === 'gefactureerd' || !magPf(), ls = pfLijnen(p), v = m.verd || pfVerd(p), chk = pfCheck(ls, v), per = pfPerOrder(ls, v), kl = p.klant;
    const woGroep = [...new Set(ls.map(l => l.woNr || 'Losse klus'))], kk = s => esc(String(s).replace(/\W/g, ''));
    const regel = l => { const ds = pfDelen(v, l); return `<tr class="pfl-r"><td class="nw">${esc(datumKort(l.datum))}</td><td>${esc(l.oms)}${l.bon ? `<small class="num">${esc(l.bon)}</small>` : ''}</td><td class="r num nw">${qTxt(l.qty, l.eenheid)}</td><td class="r num nw">${euro(l.bedrag)}</td>
      <td>${ds.map((d, i) => `<div class="pfdeel">${vast ? `<span class="num">${esc(d.order || '—')}</span>` : `<select id="pfo_${kk(l.key)}_${i}" data-pfo="${esc(l.key)}|${i}" aria-label="Ordernummer">${pfOrdOpts(p, ls, d.order)}</select>`}
        ${ds.length > 1 ? (i === 0 ? `<span class="hint num">${qTxt(d.qty, l.eenheid)} <small>rest</small></span>` : vast ? `<span class="num">${qTxt(d.qty, l.eenheid)}</span>` : `<input id="pfq_${kk(l.key)}_${i}" class="uki num" data-pfq="${esc(l.key)}|${i}" value="${l.eenheid === 'uur' ? dTxt(d.qty) : String(d.qty).replace('.', ',')}" aria-label="Deel"><button class="btn ghost sm" data-act="pfdeeldel" data-k="${esc(l.key)}" data-i="${i}" aria-label="Deel weghalen">✕</button>`) : ''}</div>`).join('')}
        ${vast ? '' : `<button class="btn link inl" data-act="pfsplits" data-k="${esc(l.key)}">splitsen</button>`}</td>
      <td>${l.btwKeus && !vast ? `<select data-pfb="${esc(l.key)}" aria-label="Btw"><option value="verlegd" ${l.btw === 'verlegd' ? 'selected' : ''}>verlegd</option><option value="21" ${l.btw === '21' ? 'selected' : ''}>21%</option></select>` : `<span class="hint">${l.btw === '21' ? '21%' : 'verlegd'}</span>`}</td></tr>`; };
    return `<div class="modal" data-modalbg="1"><div class="mbox wide pfmodal" role="dialog" aria-modal="true">
    <div class="mhead"><div><h2>Proforma ${esc(p.nummer)}</h2><p class="hint" style="margin:4px 0 0 15px">${esc(kl.naam)} · ${esc(periodeTxt(p.van, p.tot))} · ${euro(p.totaal)} · <span class="chip pfst-${p.status}">${PF_ST[p.status] || p.status}</span>${p.akkoord ? ` · akkoord ${esc(p.akkoord.naam)} ${esc(datumKort(p.akkoord.datum))}` : ''}</p></div><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
    <div class="mbody">${pfStapHTML({ ...p, facturen: fs.length })}${fbConflictHTML()}
      <div class="fsec"><div class="hd"><h3>1 · Verdelen over ordernummers</h3>${vast ? `<span class="hint">${fs.length ? 'Vast: er staan al facturen klaar' : ''}</span>` : `<span class="row"><input id="pf_nieuword" placeholder="Nieuw ordernummer" style="width:170px" aria-label="Nieuw ordernummer"><button class="btn sm" data-act="pfordplus">+ Toevoegen</button></span>`}</div>
        <p class="hint">Standaard staat alles op het ordernummer van de werkopdracht. Splits een regel als de klant een deel op een ander ordernummer wil; het eerste deel krijgt automatisch de rest, het totaal blijft altijd gelijk.</p>
        ${!vast && woGroep.length ? `<div class="row pfwo">${woGroep.map(w => `<label class="f" style="min-width:220px">Alles van ${esc(w)} naar<select data-pfwo="${esc(w)}"><option value="">— kies —</option>${pfOrdOpts(p, ls, '').replace('<option value="">— kies ordernummer —</option>', '')}</select></label>`).join('')}</div>` : ''}
        <div class="scroll"><table class="uktab pfvt"><thead><tr><th>Datum</th><th>Omschrijving</th><th class="r">Aantal</th><th class="r">Bedrag</th><th>Ordernummer</th><th>Btw</th></tr></thead><tbody>${ls.map(regel).join('')}</tbody></table></div>
        <div class="uktot ${chk.ok ? '' : 'fout'}"><span>${chk.ok ? 'Alles verdeeld ✓' : 'Nog te verdelen'}</span><b class="num">${chk.ok ? euro(p.totaal) : euro(chk.open)}</b></div>
        ${chk.ok ? '' : `<ul class="dsmeld warn">${chk.fout.slice(0, 6).map(x => `<li>${esc(x)}</li>`).join('')}</ul>`}
      </div>
      <div class="fsec"><div class="hd"><h3>2 · Facturen per ordernummer</h3><span class="hint">Na akkoord en volledige verdeling</span></div>
        <div class="scroll"><table class="list std"><thead><tr><th>Ordernummer</th><th class="r">Bedrag</th><th class="r">G-rekening</th><th>Factuur Infra Works</th><th></th></tr></thead><tbody>
        ${(fs.length ? fs : per.map(g => { const i = pfOrdInfo(p)(g.order) || {}; return { ordernummer: g.order, totaal: g.totaal, projectleider: i.projectleider, internNr: i.internNr || (p.akkoord || {}).internNr, _voorstel: 1 }; })).map(f => { const g = r2(f.totaal * getal(p.gPerc) / 100);
          return `<tr><td class="num nw"><b>${esc(f.ordernummer)}</b>${f.projectleider ? `<small class="hint" style="display:block">PL ${esc(f.projectleider)}</small>` : ''}${f.internNr ? `<small class="hint" style="display:block">intern ${esc(f.internNr)}</small>` : ''}</td><td class="r num nw">${euro(f.totaal)}</td><td class="r num nw">${euro(g)} <small class="hint">${pctTxt(p.gPerc)}%</small></td>
          <td class="nw">${f._voorstel ? '<span class="hint">nog niet klaargezet</span>' : f.status === 'gefactureerd' ? `<b class="num">${esc(f.factuurnr || '—')}</b> <span class="chip pfst-akkoord">gefactureerd</span>` : magPf() ? `<input id="pff_${f.id}" class="num" placeholder="Factuurnr" style="width:120px" aria-label="Factuurnummer Infra Works" value="${esc((m.factuurnr || {})[f.id] || '')}"> <button class="btn sm primary" data-act="pffact" data-id="${f.id}">Gefactureerd</button>` : ''}</td>
          <td class="nw">${f._voorstel ? '' : `<button class="btn sm" data-act="pfcsv" data-id="${f.id}">CSV</button>`}</td></tr>`; }).join('')}
        </tbody></table></div>
        <div class="row">${!fs.length && magPf() ? `<button class="btn primary" data-act="pffacmaak" ${p.status === 'akkoord' && chk.ok ? '' : 'disabled'}>Facturen klaarzetten (${per.length})</button><span class="hint">${p.status === 'klaar' || p.status === 'verstuurd' ? 'Eerst akkoord van de klant registreren.' : chk.ok ? '' : 'Eerst alles verdelen.'}</span>` : ''}${fs.length && magPf() && !fs.some(f => f.status === 'gefactureerd') ? `<button class="btn sm ghost" data-act="pffacterug">Facturen terugzetten</button>` : ''}</div>
      </div>
      <div class="fsec"><div class="hd"><h3>3 · Mandagenregister</h3></div>
        ${kl.mandagen ? `<p class="hint">Uit de goedgekeurde uren: per dag wie er gewerkt heeft. BSN vult de administratie zelf aan.</p><button class="btn sm" data-act="pfmandag">Mandagenregister (CSV)</button>` : '<p class="hint">Deze klant vraagt geen mandagenregister (aan te zetten op de klantkaart).</p><button class="btn sm ghost" data-act="pfmandag">Toch downloaden (CSV)</button>'}
      </div>
      ${(p.historie || []).length ? `<div class="fsec"><div class="hd"><h3>Historie</h3></div><ul class="hist">${p.historie.map(h => `<li><span class="num">${esc(tijdStip(h.op))}</span> ${esc(h.wat)} <span class="hint">· ${esc(h.door)}</span></li>`).join('')}</ul></div>` : ''}
    </div>
    <div class="mfoot"><button class="btn" data-act="pfpdf" data-id="${p.id}">PDF</button><button class="btn primary" data-act="sluitmodal">Sluiten</button></div></div></div>`;
  }
  const fbConflictHTML = () => ui.fbConflict ? `<div class="wbwijz groot" role="alert">${esc(ui.fbConflict.tekst)} ${ui.fbConflict.opnieuw ? '<button class="btn sm primary" data-act="fbopnieuw">Mijn wijziging opnieuw toepassen</button>' : ''} <button class="btn sm ghost" data-act="fbweg">Weggooien</button></div>` : '';
  /* verdeling wijzigen: lokale kopie, in één PUT naar de API (met If-Match); bij 412 blijft de kopie staan om opnieuw toe te passen */
  async function pfZetVerdeling(fn) {
    const m = ui.modal; if (!m || m.type !== 'pf') return;
    const p = m.p, ls = pfLijnen(p), v = JSON.parse(JSON.stringify(m.verd || pfVerd(p))), btw = Object.fromEntries((p.btw || []).map(b => [b.regelId, b.btw]));
    fn(v, ls, btw); m.verd = v; render();
    await pfBewaarVerdeling(v, btw);
  }
  async function pfBewaarVerdeling(v, btw) {
    const m = ui.modal; if (!m || m.type !== 'pf') return;
    const regels = [...new Set([...Object.keys(v), ...Object.keys(btw)])].map(regelId => ({ regelId, delen: (v[regelId] || []).map((d, i) => ({ ordernummer: d.order || '', aantal: i === 0 ? null : +d.qty || 0 })), btw: btw[regelId] || null }));
    const r = await fbSchrijf('/api/planning/proformas/' + m.id + '/verdeling', m.p.version, { __put: true, data: { regels } }, () => pfBewaarVerdeling(v, btw));
    if (r) { m.p = r; m.verd = null; }
    else if (ui.fbConflict) m.p = await pfDetail(m.id);
    render();
  }
  async function pfActie(pad, body, melding) {
    const m = ui.modal; if (!m || m.type !== 'pf') return;
    const r = await fbSchrijf('/api/planning/proformas/' + m.id + '/' + pad, m.p.version, body, () => pfActie(pad, body, melding));
    if (r) { m.p = r; toast(melding); } else if (ui.fbConflict) m.p = await pfDetail(m.id);
    render(); laadFb('pf', true);
  }
  function csvDownload(regels, naam) {
    const q = x => { let s0 = String(x ?? ''); if (/^[=+@\t\r-]/.test(s0) && !/^-?\d/.test(s0)) s0 = "'" + s0; return /[;"\n\r]/.test(s0) ? '"' + s0.replace(/"/g, '""') + '"' : s0; };
    const blob = new Blob(['﻿' + regels.map(r => r.map(q).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = naam.replace(/[\\/:*?"<>|]+/g, '-'); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Gedownload: ' + a.download);
  }
  const csvN = x => String(r2(x)).replace('.', ',');
  function pfCsv(p, f) {
    const kl = p.klant, H = ['Proforma', 'Factuurnummer', 'Debiteurnr', 'Klant', 'Btw-nummer klant', 'Ordernummer', 'Intern nummer klant', 'Projectleider', 'Datum', 'Werkopdracht', 'Omschrijving', 'Werkbon', 'Aantal', 'Eenheid', 'Prijs', 'Bedrag excl. btw', 'Btw', 'G-rekening %'];
    csvDownload([H, ...f.regels.map(l => [p.nummer, f.factuurnr || '', kl.debiteurnummer || '', kl.naam, kl.btwNummer || '', f.ordernummer, f.internNr || '', f.projectleider || '', l.datum, l.werkopdrachtNummer || '', l.omschrijving, l.werkbonNummer || '', l.eenheid === 'uur' ? csvN(l.aantal / 60) : csvN(l.aantal), l.eenheid || '', csvN(l.prijs), csvN(l.bedrag), l.btw === '21' ? '21%' : 'verlegd', csvN(p.gPerc)])],
      `${p.nummer}-${String(f.ordernummer).replace(/[^A-Za-z0-9]+/g, '-')}.csv`);
  }
  function pfMandagen(p) {
    const H = ['Datum', 'Werkopdracht', 'Ordernummer', 'Werkadres', 'Naam', 'Personeelsnr', 'Contract', 'KvK (ZZP)', 'BSN', 'Begin', 'Eind', 'Uren'], kvk = new Map((p.kvk || []).map(x => [x.inhuurmedewerkerId, x.kvk])), rows = [], per = new Map();
    (p.dagen || []).slice().sort((a, b) => a.datum.localeCompare(b.datum)).forEach(d => (d.regels || []).filter(x => x.soort === 'uren').forEach(x => {
      const wie = x.medewerkerId || x.inhuurmedewerkerId || x.naam, sl = d.datum + '|' + (d.werkopdrachtNummer || d.werkopdrachtId) + '|' + wie, [bg, en] = String(x.tijdTxt || '').split('–'), min = x.brutoMin || 0, o = per.get(sl);
      if (o) { o.min += min; if (en) o.row[10] = en; o.row[11] = o.min ? csvN(o.min / 60) : ''; return; }
      const row = [d.datum, d.werkopdrachtNummer || '', d.ordernummer || '', d.werkadres || '', x.naam, '', x.contract === 'zzp' ? 'ZZP' : x.contract === 'inhuur' ? 'Inhuur' : x.contract === 'nuluren' ? 'Nulurencontract' : 'Loondienst', x.contract === 'zzp' ? kvk.get(x.inhuurmedewerkerId) || '' : '', '', bg || '', en || '', min ? csvN(min / 60) : ''];
      per.set(sl, { min, row }); rows.push(row);
    }));
    csvDownload([H, ...rows], `Mandagenregister-${p.nummer}.csv`);
  }
  /* --- PDF's (zelfde opmaak als de werkbon) --- */
  function fbPdfBasis(titel, nummer, sub, voetTekst) {
    const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' }), L = 14, R = 196, W = R - L, OR = [255, 78, 2], BE = [219, 215, 205], BL = [237, 235, 230], st = { y: 12 };
    const txt = (t, x, yy, o = {}) => { pdf.setFont('helvetica', o.b ? 'bold' : 'normal'); pdf.setFontSize(o.s || 9); pdf.setTextColor(...(o.c || [17, 17, 17])); pdf.text(String(t ?? ''), x, yy, o.a ? { align: o.a } : undefined); };
    const voet = () => { pdf.setDrawColor(...OR); pdf.setLineWidth(.8); pdf.line(L, 286, R, 286); txt(voetTekst, L, 291, { s: 7.5, c: [93, 90, 84] }); txt('Pagina ' + pdf.getNumberOfPages(), R, 291, { s: 7.5, c: [93, 90, 84], a: 'right' }); };
    const need = h => { if (st.y + h > 280) { voet(); pdf.addPage(); st.y = 16; } };
    const W6 = [20, 72, 22, 22, 22, 24];
    const kopRij = hs => { pdf.setFillColor(...BE); pdf.rect(L, st.y, W, 5.5, 'F'); let x = L; hs.forEach((h, i) => { txt(h.toUpperCase(), i >= 2 ? x + W6[i] - 1.5 : x + 1.5, st.y + 3.8, { s: 7, b: true, a: i >= 2 ? 'right' : undefined }); x += W6[i]; }); st.y += 5.5; };
    const rij = (c, o = {}) => { need(6); let x = L; pdf.setDrawColor(...BE); pdf.setLineWidth(.2); pdf.line(L, st.y + 6, R, st.y + 6); c.forEach((v, i) => { const t = pdf.splitTextToSize(String(v ?? ''), W6[i] - 3)[0] || ''; txt(t, i >= 2 ? x + W6[i] - 1.5 : x + 1.5, st.y + 4.2, { s: 8.3, b: o.b, a: i >= 2 ? 'right' : undefined, c: o.dun ? [93, 90, 84] : undefined }); x += W6[i]; }); st.y += 6; };
    const blokken = bs => { const cw = (W - 4) / 2; bs.forEach(([t, ls], i) => { const x = L + i * (cw + 4); pdf.setFillColor(...BL); pdf.rect(x, st.y, cw, 24, 'F'); txt(t.toUpperCase(), x + 2.5, st.y + 4.5, { s: 7, b: true, c: [93, 90, 84] }); ls.filter(Boolean).slice(0, 4).forEach((l, j) => txt(pdf.splitTextToSize(String(l), cw - 5)[0], x + 2.5, st.y + 9.5 + j * 4.3, { s: 8.8, b: j === 0 })); }); st.y += 29; };
    return { pdf, L, R, W, OR, BL, st, txt, voet, need, kopRij, rij, blokken, async kop() { const logo = await maakLogoPng(); if (logo) pdf.addImage(logo, 'PNG', L, st.y, 52, 52 * 130 / 700); else txt('VSVK', L, st.y + 8, { s: 20, b: true }); txt(titel, R, st.y + 6, { s: 18, b: true, a: 'right' }); txt(nummer, R, st.y + 12, { s: 11, a: 'right' }); txt(sub, R, st.y + 17, { s: 8.5, a: 'right', c: OR, b: true }); st.y += 24; pdf.setFillColor(...OR); pdf.rect(L, st.y, W, 1.2, 'F'); st.y += 5; } };
  }
  function pdfOpslaan(pdf, naam) { const url = URL.createObjectURL(pdf.output('blob')), a = document.createElement('a'); a.href = url; a.download = naam; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); toast('PDF gedownload: ' + naam); }
  async function pfPdf(id) {
    if (!await laadJsPdf()) { toast('De PDF-bibliotheek kon niet laden. Controleer je verbinding en probeer opnieuw.', true); return; }
    const p = await pfDetail(id), kl = p.klant, D = fbPdfBasis('PROFORMA', p.nummer, 'Ter goedkeuring · dit is geen factuur', 'VSVK · Proforma ' + p.nummer + ' · ter goedkeuring, dit is geen factuur'); await D.kop();
    D.blokken([['Klant', [kl.naam, kl.adres || '', kl.debiteurnummer ? 'Debiteur ' + kl.debiteurnummer : '', kl.btwNummer ? 'Btw ' + kl.btwNummer : '']], ['Periode', [p.van === p.tot ? langeDatum(p.van) : `Week ${weeknr(p.van)}: ${datumKort(p.van)} t/m ${datumKort(p.tot)}`, 'Datum proforma ' + datumJaar(String(p.aangemaaktOp).slice(0, 10)), 'Opgesteld door ' + (p.aangemaaktDoor || 'VSVK')]]]);
    const per = new Map(); (p.dagen || []).forEach(d => { const k = d.werkopdrachtNummer || d.werkopdrachtId; if (!per.has(k)) per.set(k, { d, ds: [] }); per.get(k).ds.push(d); });
    const fn = new Map();
    per.forEach(({ d, ds }) => { D.need(18); D.pdf.setFillColor(...D.OR); D.pdf.rect(D.L, D.st.y + .4, 1.4, 4.6, 'F'); D.txt([d.werkopdrachtNummer || 'Losse klus', d.ordernummer ? 'Ordernummer ' + d.ordernummer : '', d.kop].filter(Boolean).join(' · ').toUpperCase(), D.L + 3.5, D.st.y + 4, { s: 8.8, b: true }); D.st.y += 7;
      D.kopRij(['Datum', 'Omschrijving', 'Uren', 'Tarief', 'Toeslag', 'Bedrag']);
      ds.slice().sort((a, b) => a.datum.localeCompare(b.datum)).forEach(x => dagRegels(x).forEach(r => {
        if (r.soort === 'uren') { D.rij([datumKort(x.datum), r.naam + (r.functie ? ' · ' + r.functie : ''), dTxt(+r.aantal), euro(r.prijs), +r.toeslag ? euro(r.toeslag) : '', euro(r.bedrag)]); const f = fn.get(r.functie || '—') || { min: 0, bedrag: 0 }; f.min += +r.aantal; f.bedrag = r2(f.bedrag + +r.bedrag); fn.set(r.functie || '—', f); }
        else D.rij([datumKort(x.datum), kmOms(r), qTxt(+r.aantal, r.eenheid), euro(r.prijs), '', euro(r.bedrag)]);
      })); D.st.y += 3; });
    D.need(40); D.txt('TOTAAL PER FUNCTIE', D.L, D.st.y + 4, { s: 8.8, b: true }); D.st.y += 6; fn.forEach((f, k) => D.rij(['', k, dTxt(f.min), '', '', euro(f.bedrag)], { dun: true }));
    D.st.y += 2; D.rij(['', 'Totaal excl. btw', '', '', '', euro(p.totaal)], { b: true });
    D.rij(['', p.btwVerlegd ? 'Btw verlegd naar de opdrachtgever' : 'Btw 21%', '', '', '', p.btwVerlegd ? '' : euro(r2(p.totaal * .21))], { dun: true });
    D.rij(['', `Waarvan te storten op G-rekening (${pctTxt(p.gPerc)}%)`, '', '', '', euro(r2(p.totaal * getal(p.gPerc) / 100))], { dun: true });
    D.need(34); D.st.y += 6; D.pdf.setFillColor(...D.BL); D.pdf.rect(D.L, D.st.y, D.W, 28, 'F'); D.txt('AKKOORD OPDRACHTGEVER', D.L + 2.5, D.st.y + 5, { s: 7.5, b: true, c: [93, 90, 84] });
    const a = p.akkoord || {}; [['Naam', a.naam || ''], ['Datum', a.datum ? datumKort(a.datum) : ''], ['Intern nummer', a.internNr || '']].forEach(([l, w], i) => { const x = D.L + 2.5 + i * (D.W / 3); D.txt(l, x, D.st.y + 12, { s: 7.5, c: [93, 90, 84] }); D.pdf.setDrawColor(219, 215, 205); D.pdf.line(x, D.st.y + 21, x + D.W / 3 - 8, D.st.y + 21); D.txt(w, x, D.st.y + 19.5, { s: 9.5, b: true }); });
    D.st.y += 30; D.voet(); pdfOpslaan(D.pdf, p.nummer + '.pdf');
  }
  /* --- self-bill ZZP --- */
  const vroegKorting = () => getal((data.vkRefs || {}).vroegKorting ?? 2), vroegDagen = () => +((data.vkRefs || {}).vroegDagen || 5);
  function sbBedragen(s) { const sub = r2(s.sub), korting = s.snel ? r2(sub * getal(s.kortingPerc) / 100) : 0, basis = r2(sub - korting), btw = s.btwRegel === '21' ? r2(basis * .21) : 0; return { sub, korting, basis, btw, totaal: r2(basis + btw) }; }
  const sbRegelsHTML = rs => rs.map(l => l.km != null ? `<tr class="sbkm"><td class="nw">${esc(datumKort(l.datum))}</td><td>${esc(l.werkopdrachtNummer || '')} ${esc(l.klant || '')}<small>Kilometervergoeding${l.werkbonNummer ? ' · ' + esc(l.werkbonNummer) : ''}</small></td><td class="r num">${l.km} km</td><td class="r num">${l.km} km</td><td class="r num">${euro(l.prijs)}</td><td class="r num">${euro(l.bedrag)}</td></tr>` : `<tr><td class="nw">${esc(datumKort(l.datum))}</td><td>${esc(l.werkopdrachtNummer || '')} ${esc(l.klant || '')}<small>${esc(l.functie || '')}${l.werkbonNummer ? ' · ' + esc(l.werkbonNummer) : ''}${l.aangepast && l.reden ? ' · aangepast: ' + esc(l.reden) : ''}</small></td><td class="r num">${dTxt(l.minuten)}<small>${l.reisMin ? '½ reis −' + dTxt(Math.round(l.reisMin / 2)) : ''}</small></td><td class="r num">${dTxt(l.betaalMin)}</td><td class="r num">${euro(l.prijs)}${+l.toeslag ? `<small>+ ${euro(l.toeslag)} toeslag</small>` : ''}</td><td class="r num">${euro(l.bedrag)}</td></tr>`).join('');
  function sbHTML() {
    const wacht = fbKlaar('sb'); if (wacht) return wacht;
    const st = wkStand('sb'), alle = st === 'alle', o = data.sb.o, ks = o.kandidaten || [], ss = o.selfbills || [];
    const kand = ks.map(x => `<article class="fackaart" data-sbk="${esc(x.key)}"><header><div><b>${esc(x.naam)}</b> <span class="chip ct-zzp">ZZP</span>${x.kvk ? ` <span class="num hint">KvK ${esc(x.kvk)}</span>` : ' <span class="chip ws-open">KvK ontbreekt</span>'}<small>Week ${weeknr(x.van)} · ${esc(datumKort(x.van))} t/m ${esc(datumKort(x.tot))} · ${(n => n + ' dag' + (n === 1 ? '' : 'en'))(x.regels.filter(r => r.km == null).length)} · ${SB_BTW[x.sbBtw || '21']}</small></div><b class="num">${euro(x.sub)}</b></header>
      <div class="scroll"><table class="dsreg"><thead><tr><th>Datum</th><th>Opdracht</th><th class="r">Uren</th><th class="r">Betaald</th><th class="r">Tarief</th><th class="r">Bedrag</th></tr></thead><tbody>${sbRegelsHTML(x.regels)}</tbody></table></div>
      <footer><span class="hint">Factuur uitgereikt door afnemer · eigen nummerreeks per ZZP'er</span><span class="acties">${magSb() ? `<button class="btn primary" data-act="sbmaak" data-k="${esc(x.key)}">Maak self-bill</button>` : '<span class="hint">Alleen bedrijfsleider of administratie</span>'}</span></footer></article>`).join('');
    const lijst = ss.length ? `<h3 class="dsdag">Self-bills in deze periode</h3><div class="scroll"><table class="list std"><thead><tr><th>Self-bill</th><th>ZZP'er</th><th>Week</th><th class="r">Bedrag</th><th>Status</th><th></th></tr></thead><tbody>${ss.map(s => { const b = sbBedragen(s); return `<tr class="pf-${s.status}"><td class="num nw"><b>${esc(s.nummer)}</b></td><td>${esc(s.naam)}</td><td class="nw">Wk ${weeknr(s.van)}</td><td class="num r nw">${euro(b.totaal)}${s.snel ? `<small class="hint" style="display:block">−${pctTxt(s.kortingPerc)}% snel</small>` : ''}</td>
      <td><span class="chip pfst-${s.status}">${SB_ST[s.status] || s.status}</span>${s.akkoordDatum ? `<small class="hint" style="display:block">${esc(datumKort(s.akkoordDatum))} · betalen binnen ${s.termijn} dagen</small>` : ''}</td>
      <td class="nw acties">${s.status !== 'vervallen' ? `<button class="btn sm" data-act="sbpdf" data-id="${s.id}">PDF</button>` : ''}${magSb() && (s.status === 'klaar' || s.status === 'verstuurd') ? `<button class="btn sm" data-act="sbmail" data-id="${s.id}">Mail</button><button class="btn sm primary" data-act="sbak" data-id="${s.id}">Akkoord</button><button class="btn sm ghost" data-act="sbintrek" data-id="${s.id}">${ui.sbTerug === s.id ? 'Zeker? Klik nogmaals' : 'Intrekken'}</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '';
    return `<div class="panel">${weekBar('sb', ks.length, ks.length === 1 ? 'self-bill te maken' : 'self-bills te maken')}
      <div class="wbstrook ${ks.length ? 'open' : 'klaar'}"><span><b>Self-bill ZZP ${alle ? 'alle weken' : 'week ' + weeknr(st)}</b><br><span class="hint">Per ZZP'er per week uit de goedgekeurde inkoopuren: echte uren, halve reistijd, eigen tarief en toeslag. VSVK maakt de factuur namens de ZZP'er; hij of zij geeft per mail akkoord.</span></span><span class="wbstrook-tel"><b>${ks.length}</b> te maken · <b>${ss.filter(s => s.status === 'verstuurd').length}</b> wacht op akkoord</span></div>
      ${fbConflictHTML()}${data.sb.laden ? '<div class="empty">Laden…</div>' : kand ? `<div class="dslijst">${kand}</div>` : '<div class="empty">Geen goedgekeurde ZZP-uren die nog op een self-bill moeten.</div>'}${lijst}</div>`;
  }
  const sbVan = id => ((data.sb && data.sb.o && data.sb.o.selfbills) || []).find(s => s.id === id);
  async function sbMaak(key) {
    const x = (data.sb.o.kandidaten || []).find(v => v.key === key); if (!x) { toast('Deze self-bill bestaat al of is niet meer nodig', true); return; }
    if (!x.kvk) { toast('Vul eerst het KvK-nummer van ' + x.naam + ' in (Lijsten › Leveranciers › inhuurmedewerker)', true); return; }
    try {
      const s = await ctx.request('/api/planning/selfbills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inhuurmedewerkerId: x.inhuurmedewerkerId, van: x.van, regelIds: x.regels.map(r => r.regelId) }) });
      toast(`Self-bill ${s.nummer} gemaakt · download de PDF en stuur hem naar ${x.naam}`);
    } catch (error) { toast(error.status === 409 ? String(error.message).replace(/^"|"$/g, '') : 'Self-bill maken mislukt: ' + error.message, true); }
    await laadFb('sb', true);
  }
  async function sbMail(id) {
    const s = sbVan(id); if (!s) return; const b = sbBedragen(s);
    const body = `Beste ${s.naam.split(' ')[0]},\n\nHierbij de self-bill ${s.nummer} voor week ${weeknr(s.van)} (${datumKort(s.van)} t/m ${datumKort(s.tot)}): ${euro(b.totaal)}${s.btwRegel === '21' ? ' incl. btw' : ''}.\n\nDeze factuur stellen wij op namens jou, volgens onze afspraak over self-billing. Klopt alles? Antwoord dan met “akkoord”. Klopt er iets niet, laat het binnen 5 werkdagen weten.\n\nWil je sneller betaald worden? Kies dan voor betaling binnen ${vroegDagen()} dagen met ${pctTxt(vroegKorting())}% korting; anders betalen we binnen ${s.termijn} dagen.\n\nMet vriendelijke groet,\n${(ctx.user && ctx.user.name) || 'VSVK'}\nVSVK`;
    try { window.open(`mailto:${encodeURIComponent(s.email || '')}?subject=${encodeURIComponent(`Self-bill ${s.nummer} – week ${weeknr(s.van)}`)}&body=${encodeURIComponent(body)}`, '_blank'); } catch { /* geen mailprogramma */ }
    if (await fbSchrijf('/api/planning/selfbills/' + id + '/verstuurd', s.version, undefined, () => sbMail(id))) toast('Je mailprogramma opent · voeg de PDF ' + s.nummer + '.pdf als bijlage toe');
    await laadFb('sb', true);
  }
  function sbAkOpen(id) { const s = sbVan(id); if (!s) return; ui.modal = { type: 'sbak', id, s }; render(); }
  async function sbAkOk() {
    const m = ui.modal, datum = ((document.getElementById('sba_datum') || {}).value || '').trim(); if (!datum) { toast('Vul de datum in', true); return; }
    const body = { datum, bewijs: ((document.getElementById('sba_bewijs') || {}).value || '').trim() || null, snel: !!(document.getElementById('sba_snel') || {}).checked };
    const r = await fbSchrijf('/api/planning/selfbills/' + m.id + '/akkoord', m.s.version, body);
    if (r) { ui.modal = null; toast(r.nummer + ' akkoord' + (body.snel ? ' · snelle betaling met korting' : '')); }
    else if (ui.fbConflict) { ui.modal = null; }
    await laadFb('sb', true);
  }
  async function sbIntrek(id) {
    if (ui.sbTerug !== id) { ui.sbTerug = id; render(); return; }
    ui.sbTerug = null; const s = sbVan(id); if (!s) return;
    if (await fbSchrijf('/api/planning/selfbills/' + id + '/intrekken', s.version)) toast(s.nummer + ' ingetrokken · de uren zijn weer vrij');
    await laadFb('sb', true);
  }
  async function sbPdf(id) {
    if (!await laadJsPdf()) { toast('De PDF-bibliotheek kon niet laden. Controleer je verbinding en probeer opnieuw.', true); return; }
    const s = sbVan(id); if (!s) return; const b = sbBedragen(s);
    const D = fbPdfBasis('FACTUUR', s.nummer, 'Factuur uitgereikt door afnemer', 'Factuur uitgereikt door afnemer (VSVK) namens ' + s.naam + ' · ' + s.nummer); await D.kop();
    D.blokken([['Leverancier (ZZP\'er)', [s.naam, 'KvK ' + (s.kvk || '—'), s.btwNummer ? 'Btw ' + s.btwNummer : '']], ['Afnemer', ['VSVK', 'Factuurdatum ' + datumJaar(String(s.aangemaaktOp).slice(0, 10)), `Periode week ${weeknr(s.van)}: ${datumKort(s.van)} t/m ${datumKort(s.tot)}`]]]);
    D.kopRij(['Datum', 'Opdracht', 'Uren', 'Betaald', 'Tarief', 'Bedrag']);
    s.regels.forEach(l => l.km != null ? D.rij([datumKort(l.datum), [l.werkopdrachtNummer, l.klant, 'Kilometervergoeding'].filter(Boolean).join(' · '), l.km + ' km', l.km + ' km', euro(l.prijs), euro(l.bedrag)]) : D.rij([datumKort(l.datum), [l.werkopdrachtNummer, l.klant, l.functie].filter(Boolean).join(' · '), dTxt(l.minuten), dTxt(l.betaalMin), euro(l.prijs) + (+l.toeslag ? ' +' + euro(l.toeslag) : ''), euro(l.bedrag)]));
    D.st.y += 2; D.rij(['', 'Subtotaal', '', '', '', euro(b.sub)], { b: true });
    if (s.snel) D.rij(['', `Korting snelle betaling (${pctTxt(s.kortingPerc)}%)`, '', '', '', '−' + euro(b.korting)], { dun: true });
    D.rij(['', SB_BTW[s.btwRegel] || 'Btw', '', '', '', s.btwRegel === '21' ? euro(b.btw) : '—'], { dun: true });
    D.rij(['', 'Totaal te betalen', '', '', '', euro(b.totaal)], { b: true });
    D.need(26); D.st.y += 5; D.txt('Halve reistijd vergoed. Betaling binnen ' + s.termijn + ' dagen' + (s.snel ? ' (gekozen voor snelle betaling met korting)' : '') + '.', D.L, D.st.y, { s: 8.5 }); D.st.y += 5;
    D.txt('Deze factuur is opgesteld door VSVK namens de leverancier, volgens de schriftelijke afspraak over self-billing.', D.L, D.st.y, { s: 8.5, c: [93, 90, 84] }); D.st.y += 5;
    if (s.akkoordDatum) D.txt('Akkoord leverancier: ' + datumKort(s.akkoordDatum) + (s.akkoordBewijs ? ' · ' + s.akkoordBewijs : ''), D.L, D.st.y, { s: 8.5, b: true });
    D.voet(); pdfOpslaan(D.pdf, s.nummer + '.pdf');
  }
  function fbModalHTML(m) {
    if (m.type === 'pf') return pfModalHTML(m);
    if (m.type === 'pfak') {
      const p = m.p, i = m.invoer || {};
      return `<div class="modal" data-modalbg="1"><div class="mbox" role="dialog" aria-modal="true"><div class="mhead"><div><h2>Akkoord registreren</h2><p class="hint" style="margin:4px 0 0 15px">${esc(p.nummer)} · ${esc(p.klant.naam)} · ${euro(p.totaal)}</p></div><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
      <div class="mbody">${fbConflictHTML()}<p class="hint">Vul in wat de klant in zijn mail aangeeft. Het akkoord wordt vastgelegd als “via mail, geregistreerd door ${esc((ctx.user && ctx.user.name) || 'jou')}”.</p>
        <div class="fg"><label class="f">Naam projectleider *<input id="pfa_naam" list="pfa_namen" autocomplete="off" value="${esc(i.naam || '')}"><datalist id="pfa_namen">${(p.klant.contacten || []).map(c => `<option value="${esc(c)}">`).join('')}</datalist></label><label class="f">Datum akkoord *<input id="pfa_datum" type="date" value="${esc(i.datum || vandaag())}"></label></div>
        <div class="fg"><label class="f">Intern nummer klant (facturatie)<input id="pfa_intern" value="${esc(i.internNr || '')}"></label><label class="f">Bewijs<input id="pfa_bewijs" placeholder="Bijv. mail van 12-11 09:14, onderwerp …" value="${esc(i.bewijs || '')}"></label></div></div>
      <div class="mfoot"><button class="btn" data-act="sluitmodal">Annuleren</button><button class="btn primary" data-act="pfakok">Akkoord vastleggen</button></div></div></div>`;
    }
    if (m.type === 'sbak') {
      const s = m.s, b = sbBedragen(s);
      return `<div class="modal" data-modalbg="1"><div class="mbox" role="dialog" aria-modal="true"><div class="mhead"><div><h2>Akkoord ZZP'er</h2><p class="hint" style="margin:4px 0 0 15px">${esc(s.nummer)} · ${esc(s.naam)} · ${euro(b.totaal)}</p></div><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
      <div class="mbody"><div class="fg"><label class="f">Datum akkoord *<input id="sba_datum" type="date" value="${vandaag()}"></label><label class="f">Bewijs<input id="sba_bewijs" placeholder="Bijv. mail van 12-11 08:30"></label></div>
        <label class="swl"><input type="checkbox" id="sba_snel" style="width:auto"> Snelle betaling binnen ${vroegDagen()} dagen met ${pctTxt(vroegKorting())}% korting (${euro(r2(s.sub * vroegKorting() / 100))} minder)</label>
        <p class="hint">Zonder keuze betalen we binnen ${s.termijn} dagen het volledige bedrag.</p></div>
      <div class="mfoot"><button class="btn" data-act="sluitmodal">Annuleren</button><button class="btn primary" data-act="sbakok">Akkoord vastleggen</button></div></div></div>`;
    }
    return '';
  }

  /* Rechten per stap (Lijsten › Rollen & rechten): geen = stap niet zichtbaar, bekijk = alleen lezen. */
  const tabVan = v => v === 'printen' || v === 'alle' ? 'maak' : v === 'inleveren' ? 'binnen' : v === 'uren' || v === 'werk' ? 'verkoop' : v;
  const stapRecht = k => (ctx && ctx.stappen ? ctx.stappen[k] : null) || (ctx && ctx.canEdit ? 'bewerk' : 'bekijk');

  function paginaHTML() {
    if (ui.loading && !data.slips.length && !ui.fout) return '<div class="empty">Werkbonnen laden…</div>';
    if (ui.fout) return `<div class="empty">${esc(ui.fout)}</div>`;
    const wv = ui.view;
    const WBT = [['maak', '1', 'Maken & printen', 'werkbonnen en PDF', 'alle'], ['binnen', '2', 'Binnen & digitaliseren', 'scannen en overnemen', 'inleveren'], ['inkoop', '3', 'Inkoop', 'tijden controleren', 'inkoop'], ['verkoop', '4', 'Verkoop', 'per werkorder, kansen', 'werk'], ['proforma', '5', 'Proforma & factuur', 'akkoord klant, factuur', 'proforma'], ['selfbill', '6', 'Self-bill ZZP', 'per ZZP\'er per week', 'selfbill']];
    const SUB = { maak: [['alle', 'Werkbonnen'], ['printen', 'Printen voor de ploeg']], verkoop: [['werk', 'Per werkorder'], ['uren', 'Per dag']] };
    const nOpen = openRetour().length, nHer = herpLijst().length;
    const tab = tabVan(wv), subs = SUB[tab];
    const zichtbaar = WBT.filter(([k]) => stapRecht(k) !== 'geen');
    if (!zichtbaar.length) return '<div class="empty">Je rol heeft geen toegang tot de werkbonnen.</div>';
    if (stapRecht(tab) === 'geen') { ui.view = zichtbaar[0][4]; return paginaHTML(); }
    /* alle zes stappen blijven zichtbaar; zonder recht (Rollen & rechten: geen) is de knop uitgeschakeld */
    const nav = `<div class="wbtabs" role="tablist" style="--nst:${WBT.length}">${WBT.map(([k, n, l, sub, dv]) => stapRecht(k) === 'geen'
      ? `<button role="tab" class="geen" data-tab="${k}" aria-selected="false" aria-disabled="true" disabled title="Je rol heeft geen rechten voor deze stap (Lijsten › Rollen & rechten)"><i>${n}</i><span><b>${l}</b><small>geen rechten</small></span></button>`
      : `<button role="tab" data-act="wbview" data-v="${dv}" data-tab="${k}" aria-selected="${tab === k}"><i>${n}</i><span><b>${l}</b><small>${sub}</small></span>${k === 'maak' && nHer ? `<em title="Gewijzigd na printen">⚠ ${nHer}</em>` : k === 'binnen' && nOpen ? `<em title="Bonnen nog binnen te melden">${nOpen}</em>` : ''}</button>`).join('')}</div>`;
    const subNav = subs ? `<div class="wbsub" role="tablist">${subs.map(([v, l]) => `<button role="tab" data-act="wbview" data-v="${v}" aria-selected="${wv === v}">${esc(l)}${v === 'printen' && nHer ? ` <em>⚠ ${nHer}</em>` : ''}</button>`).join('')}</div>` : '';
    const inhoud = wv === 'printen' ? printenHTML() : wv === 'inleveren' ? inleverenHTML() : wv === 'alle' ? lijstHTML() : wv === 'inkoop' ? inkoopHTML() : wv === 'werk' ? wlHTML() : wv === 'uren' ? ukHTML() : wv === 'proforma' ? pfHTML() : wv === 'selfbill' ? sbHTML() : volgendeStapHTML(wv);
    const alleenLezen = stapRecht(tab) === 'bekijk'
      ? '<div class="robalk" role="status">👁 <b>Alleen bekijken</b> · je rol kan deze stap bekijken maar niet wijzigen.</div>' : '';
    return `${todoHTML()}${nav}${subNav}${alleenLezen}${inhoud}`;
  }

  /* ---------- modals ---------- */
  function modalHTML() {
    const m = ui.modal; if (!m) return '';
    if (m.type === 'pf' || m.type === 'pfak' || m.type === 'sbak') return fbModalHTML(m);
    if (m.type === 'maken') {
      const rows = m.rows, nStop = m.klaar ? 0 : rows.filter(geblokt).length, nNieuw = rows.length - nStop;
      return `<div class="modal" data-modalbg="1"><div class="mbox wide" role="dialog" aria-modal="true">
      <div class="mhead"><h2>${m.klaar ? 'Werkbonnen klaar' : 'Werkbonnen maken'}</h2><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
      <div class="mbody">
       ${rows.length ? '' : '<div class="empty">Deze klussen hebben nog geen medewerkers.</div>'}
       ${m.klaar ? `<p class="hint">Elke medewerker heeft een eigen werkbon met uniek nummer. Print ze los of als één PDF.</p>` : `<p class="hint">${nNieuw} nieuwe werkbon${nNieuw === 1 ? '' : 'nen'}. Werkbonnen die al bestaan blijven ongewijzigd.</p>${nStop ? `<div class="wbwijz wbmist">⚠ ${nStop} bon${nStop === 1 ? ' kan' : 'nen kunnen'} nog niet gemaakt worden: er ontbreekt een bediener bij het materieel, of de medewerker is ziek gemeld. Regel dat eerst op het planbord; de rest wordt gewoon gemaakt.</div>` : ''}`}
       <div class="scroll"><table class="list"><thead><tr><th>Nummer</th><th>Medewerker</th><th>Klant · klus</th><th>Tijd</th><th>Status</th>${m.klaar ? '<th></th>' : ''}</tr></thead><tbody>
       ${rows.map(r => { const w = m.klaar ? data.slips.find(x => x.woId && x.datum === r.datum && x.mw === r.mw && x.wo === r.wo && x.status !== 'Vervallen') : null; return `<tr><td class="num">${w ? esc(w.nummer) : '<span class="chip">nieuw</span>'}</td><td>${esc(r.mw)}</td><td>${esc(r.klant)}${r.oms ? ' · ' + esc(r.oms) : ''}</td><td class="num">${korteDatum(r.datum)} ${gepland(r)}</td><td>${w ? `<span class="chip st-${w.status}">${w.status}</span>` : !m.klaar && geblokt(r) ? mistChip(r) + ' ' + koppelKnop(r) : ''}</td>${m.klaar && w ? `<td><div class="row"><button class="btn sm" data-wbview="${w.id}">Bekijk</button>${pdfKnop(w.id)}</div></td>` : m.klaar ? '<td></td>' : ''}</tr>`; }).join('')}
       </tbody></table></div>
      </div>
      <div class="mfoot">${m.klaar ? `<button class="btn primary" data-act="pdfalle">Alle werkbonnen als één PDF</button><button class="btn" data-act="sluitmodal">Sluiten</button>` : `<button class="btn" data-act="sluitmodal">Annuleren</button><button class="btn primary" data-act="wbok" ${nNieuw ? '' : 'disabled'}>Werkbonnen maken${nStop ? ' (' + nNieuw + ')' : ''}</button>`}</div></div></div>`;
    }
    if (m.type === 'bekijk') {
      const w = m.slip, r = regVan(w), magUren = stapRecht('binnen') === 'bewerk';
      return `<div class="modal" data-modalbg="1"><div class="mbox wide" role="dialog" aria-modal="true">
      <div class="mhead"><h2>${esc(w.nummer)}</h2><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
      <div class="mbody">${r && r.overgenomen ? `<p class="hint" style="margin:0 0 8px">Gedigitaliseerd door <b>${esc(r.overgenomen.door)}</b> op ${esc(tijdStip(r.overgenomen.op))}${papierAnders(r)}</p>` : ''}${w.status === 'Vervallen' ? `<div class="wbwijz groot verv">Deze bon is <b>vervallen</b> en telt niet meer mee. Het nummer blijft bewaard. Terughalen kan met de keuzelijst Status hieronder.</div>` : ''}${verstuurdGewijzigd(w) ? `<div class="wbwijz groot">⚠ De planning is gewijzigd nadat deze bon is verstuurd. Hieronder de oude versie; Download PDF of WhatsApp maakt en verstuurt de nieuwe.</div>` : ''}${m.fout ? `<div class="empty">${esc(m.fout)}</div>` : paperHTML(w, m.order)}</div>
      ${geblokt(w) && (w.status === 'Aangemaakt' || w.status === 'Uitgereikt') ? `<div class="wbwijz wbmist">⚠ ${esc(redenVan(w))}. Printen kan weer zodra dat geregeld is.</div>` : ''}
      <div class="mfoot"><label class="stwijzig">Status <select class="stsel" data-wbsetstat="${w.id}" aria-label="Status aanpassen">${STATUS.map(x => `<option ${x === w.status ? 'selected' : ''}>${x}</option>`).join('')}</select></label><button class="btn wa" data-wbwa="${w.id}" style="margin-right:auto" title="Stuur de werkbon naar ${esc(w.mw || 'de medewerker')} via WhatsApp">WhatsApp</button>${['alle', 'printen'].includes(ui.view) || w.status === 'Vervallen' ? '' : `<button class="btn" data-wbtijd="${w.id}"${magUren ? '' : ' disabled title="Je rol mag werkbonnen niet digitaliseren"'}>Uren invullen</button>`}${pdfKnop(w.id, 'PDF', true)}</div></div></div>`;
    }
    if (m.type === 'tijd') {
      const w = m.slip, nr = tijdenNogLijst().filter(x => x.id !== w.id).length, r = regVan(w);
      return `<div class="modal" data-modalbg="1"><div class="mbox wide" role="dialog" aria-modal="true">
      <div class="mhead"><div><h2>Werkbon digitaliseren · ${esc(w.nummer)}</h2><p class="hint" style="margin:4px 0 0 15px">${esc(w.mw)} · ${esc(w.klant)} · ${korteDatum(w.datum)} · neem alles 1-op-1 over van de papieren bon</p></div><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
      <div class="mbody">${m.fout ? `<div class="wbwijz groot">${m.fout}</div>` : ''}
        <p class="hint tijdwarn" id="t_warn">${esc(tijdWarn(m.reg, w, m.order))}</p>
        <div class="invulbon">${paperHTML(w, m.order, true)}</div>
        ${urenOvHTML(m)}
        ${extraTHTML(m)}
        <p class="hint">Controleren en corrigeren doet de bedrijfsleider daarna bij Binnen &amp; digitaliseren › Per dag.${r && r.overgenomen ? ` · Eerder gedigitaliseerd door ${esc(r.overgenomen.door)} op ${esc(tijdStip(r.overgenomen.op))}` : ''}</p>
      </div>
      <div class="mfoot"><button class="btn" data-act="sluitmodal">Annuleren</button><span class="hint" style="margin-right:auto">${nr ? nr + ' bon' + (nr === 1 ? '' : 'nen') + ' nog te digitaliseren' : 'Dit is de laatste bon om te digitaliseren'}</span><button class="btn" data-act="tijdsave">Opslaan</button>${nr ? `<button class="btn primary" data-act="tijdsave" data-volg="1" title="Enter">Opslaan en volgende bon</button>` : ''}</div></div></div>`;
    }
    if (m.type === 'wa') {
      return `<div class="modal" data-modalbg="1"><div class="mbox" role="dialog" aria-modal="true"><div class="mhead"><h2>WhatsApp</h2><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div><div class="mbody"><p>Klik op de knop om WhatsApp te openen met het bericht voor ${esc(m.slip.mw || 'de medewerker')}.</p><p><a class="btn primary" href="${esc(m.url)}" target="_blank" rel="noopener">WhatsApp openen</a></p></div></div></div>`;
    }
    return '';
  }

  function render() {
    if (!ctx) return;
    const actief = document.activeElement, id = actief && actief.id && ctx.container.contains(actief) ? actief.id : '';
    const laag = ctx.container.querySelector('.printlaag');
    // scrollpositie van het venster (werkbon) en de pagina bewaren: opnieuw tekenen mag de werkbon niet laten verspringen
    const SCROLL = ['#wb-modallaag .mbody', '#wb-modallaag .modal'];
    const voor = SCROLL.map(sel => { const el = ctx.container.querySelector(sel); return el ? el.scrollTop : 0; });
    const pagina = typeof window !== 'undefined' ? window.scrollY : 0, modalVoor = ui.modal;
    ctx.container.innerHTML = `<div class="wb-scherm">${paginaHTML()}</div><div id="wb-modallaag">${modalHTML()}</div>`;
    if (laag) ctx.container.appendChild(laag);
    // alleen als hetzelfde venster opnieuw getekend wordt (bijv. + Materieel), niet bij een ander venster of scherm
    if (modalVoor && ui.modal === modalVoor) {
      SCROLL.forEach((sel, n) => { const el = ctx.container.querySelector(sel); if (el && voor[n]) el.scrollTop = voor[n]; });
      if (typeof window !== 'undefined' && window.scrollY !== pagina && typeof window.scrollTo === 'function') window.scrollTo(window.scrollX || 0, pagina);
    }
    if (id) { const n = document.getElementById(id); if (n) { n.focus({ preventScroll: true }); try { if (n.setSelectionRange) n.setSelectionRange(n.value.length, n.value.length); } catch { /* geen selectie */ } } }
  }

  /* ---------- acties ---------- */
  function zoekWerkbon(nr) {
    const q = String(nr || '').trim().toUpperCase().replace(/\s+/g, ''); if (!q) return null;
    const ws = data.slips; const r = ws.find(w => String(w.nummer).toUpperCase() === q) || ws.find(w => al(w.nummer) === al(q)); if (r) return r;
    const m = /^(?:WB)?[^0-9]*0*(\d{1,4})[^0-9]+0*(\d{1,3})$/.exec(q);
    if (m) { const nr2 = `WB-${m[1].padStart(4, '0')}-${m[2].padStart(2, '0')}`; return ws.find(w => w.nummer === nr2) || null; }
    return null;
  }
  async function bonBinnen(nr) {
    const w = zoekWerkbon(nr), log = ui.scanLog;
    if (!w) { log.push({ nr: String(nr).trim(), ok: false, msg: 'Onbekend nummer' }); toast('Werkbon ' + String(nr).trim() + ' niet gevonden', true); render(); return; }
    if (w.status === 'Retour' || w.status === 'Verwerkt') { log.push({ nr: w.nummer, ok: true, msg: 'Was al binnen' }); toast(w.nummer + ' was al binnen'); render(); return; }
    if (w.status === 'Vervallen') { log.push({ nr: w.nummer, ok: false, msg: 'Vervallen bon' }); toast(w.nummer + ' is vervallen', true); render(); return; }
    const ok = await zetStatus([w], 'Retour', w.nummer + ' binnen · ' + w.mw);
    log.push({ nr: w.nummer, ok, msg: ok ? 'Binnen' : 'Opslaan mislukt' }); render();
    const x = document.getElementById('scanin'); if (x) x.focus();
  }
  function openMaken(totDag) {
    const D = dagStand() === 'alle' ? vandaag() : dagStand();
    const rows = data.nieuw.filter(r => ronde(r) >= D && ronde(r) <= totDag && !r.optie);
    if (!rows.length) { toast('Er zijn geen bonnen om te maken.'); return; }
    ui.modal = { type: 'maken', rows, klaar: false }; render();
  }
  async function bekijk(id) {
    const w = data.slips.find(x => x.id === id); if (!w) return;
    ui.modal = { type: 'bekijk', slip: w, order: null, fout: '' }; render();
    try { const order = await orderVan(w.woId); if (ui.modal && ui.modal.slip === w) { ui.modal.order = order; render(); } }
    catch (error) { if (ui.modal && ui.modal.slip === w) { ui.modal.fout = 'Details laden mislukt: ' + error.message; render(); } }
  }
  const slipsVan = ids => String(ids || '').split(',').map(id => data.slips.find(w => w.id === id)).filter(Boolean);

  /* ---------- digitaliseren (Uren invullen) ---------- */
  function vertrekVan(w, order) {
    const hit = order ? inzettenVan(order).find(x => x.i.werkbon && x.i.werkbon.nummer === w.nummer) : null;
    return w.start != null && !w.vrij ? w.start - (uur(hit && hit.j.reisHeen) || 0) : null;
  }
  const afwTxt = m => m % 60 ? `${Math.floor(m / 60)} uur ${m % 60} min` : `${m / 60} uur`;
  function tijdWarn(r, w, order) {
    const st = hmNaarUur(r && r.start), pv0 = vertrekVan(w, order); if (st == null || pv0 == null) return '';
    const a = Math.round(st * 60), pv = Math.round(pv0 * 60), df = Math.abs((((a - pv) % 1440) + 1440) % 1440), afw = Math.min(df, 1440 - df);
    return afw > 120 ? `⚠ Starttijd ${kTxt(a)} wijkt ${afwTxt(afw)} af van de geplande vertrektijd ${kTxt(pv)}. Klopt dat?` : '';
  }
  function leesTijd() {
    const m = ui.modal; if (!m || m.type !== 'tijd') return;
    const r = m.reg, q = sel => ctx.container.querySelector(sel), v = id => { const el = q('#' + id); return el ? el.value : ''; };
    r.start = v('t_start'); r.reis = v('t_reis'); r.reisTerug = v('t_reist'); r.pauze = v('t_pauze'); r.eind = v('t_eind'); r.opmerking = v('t_opm'); if (q('#t_km')) r.geredenKm = v('t_km');
    if (q('#t_ordernr')) m.ordernr = v('t_ordernr');
    if (q('#t_verkoop')) m.verkoop = v('t_verkoop');
    if (q('#t_functie')) m.functieId = v('t_functie');
    const ex = [...ctx.container.querySelectorAll('.modal [data-exo]')].map(el => {
      const n = el.dataset.exo; return { omschr: el.value || '', aantal: (q(`.modal [data-exa="${n}"]`) || {}).value || '', eenheid: (q(`.modal [data-exe="${n}"]`) || {}).value || '' };
    });
    if (ex.length) r.extra = ex;
    // aantallen van de regels buiten de planning (ook als Enter wordt gedrukt vóór de change)
    ctx.container.querySelectorAll('.modal [data-ext]').forEach(el => { const [i, veld] = String(el.dataset.ext).split('|'); if (['aantal', 'prijs', 'eenheid'].includes(veld) && r.extraT && r.extraT[+i]) r.extraT[+i][veld] = el.value.trim(); });
  }
  function focusStart() { setTimeout(() => { const i = ctx.container.querySelector('#t_start'); if (i) { i.scrollIntoView?.({ block: 'center' }); i.focus(); } }, 30); }
  /* Keuzes voor Extra buiten de planning: mensen, materieel en artikelen uit de werkopdrachtreferenties,
     functies (met code) uit Verkoop of anders uit Lijsten › Arbeid. Eén keer per sessie. */
  async function laadExtraRefs() {
    if (data.exRefs) return data.exRefs;
    const [form, vk, tar] = await Promise.all([
      ctx.request('/api/planning/werkopdrachten/form-referenties').catch(() => null),
      data.vkRefs ? data.vkRefs : ctx.request('/api/planning/verkoop/referenties').catch(() => null),
      ctx.request('/api/planning/tarieven').catch(() => null)]);
    if (vk && !data.vkRefs) data.vkRefs = vk;
    const nl = (a, b) => String(a.label).localeCompare(String(b.label), 'nl');
    const functies = vk && vk.functies ? vk.functies.filter(f => f.arbeid !== false).map(f => ({ id: f.id, label: arbeidLabel(f) }))
      : (tar || []).map(t => ({ id: t.functieId, label: (t.code ? t.code + ' · ' : '') + t.functie }));
    data.exRefs = {
      mensen: [...((form && form.medewerkers) || []).map(m => ({ id: m.id, label: m.naam })),
        ...((form && form.inhuurmedewerkers) || []).map(x => ({ id: 'ext:' + x.id, label: x.naam + (x.contractType === 'loondienst' ? '' : ' · ' + (x.contractType === 'zzp' ? 'zzp' : 'inhuur') + (x.leverancier ? ' ' + x.leverancier : '')) }))].sort(nl),
      functies: functies.sort(nl),
      materieel: ((form && form.materieel) || []).map(t => ({ id: t.id, label: [...new Set([String(t.kenteken || '').trim() || String(t.zoeknaam || '').trim(), t.naam])].filter(Boolean).join(' · ') })).sort(nl),
      artikelen: ((form && form.artikelen) || []).map(a => ({ id: a.id, label: a.naam, eenheid: a.eenheid || '' })).sort(nl)
    };
    return data.exRefs;
  }
  /* label uit de keuzelijst terug naar een id (bij change, niet bij elke toets); onbekende tekst = eigen omschrijving zonder koppeling */
  function extraWijzig(sleutel, waarde) {
    const [i, veld] = String(sleutel).split('|'), r = ui.modal.reg, x = (r.extraT || [])[+i]; if (!x) return;
    const R = data.exRefs || { mensen: [], materieel: [], artikelen: [] }, t = String(waarde || '').trim().toLowerCase();
    const zoek = opties => (opties.find(o => String(o.label).toLowerCase() === t) || {});
    leesTijd();
    const vrij = String(waarde || '').trim().slice(0, 300);
    if (veld === 'wie') { const o = zoek(R.mensen); x.wie = o.id || ''; x.omschr = o.label || vrij; }
    else if (veld === 'materieelId') { const o = zoek(R.materieel); x.materieelId = o.id || ''; x.omschr = o.label || vrij; x.eenheid = o.id ? ((((data.vkRefs && data.vkRefs.materieel) || []).find(y => y.id === o.id) || {}).per || 'dag') : (x.eenheid || 'dag'); }
    else if (veld === 'artikelId') { const o = zoek(R.artikelen); x.artikelId = o.id || ''; x.omschr = o.label || vrij; x.eenheid = o.id ? (o.eenheid || '') : (x.eenheid || 'stuk'); }
    else if (veld === 'functieId') x.functieId = waarde ? +waarde : null;
    else if (veld === 'aantal') { x.aantal = String(waarde || '').trim(); return; }
    else if (veld === 'prijs' || veld === 'eenheid') { x[veld] = String(waarde || '').trim().slice(0, 30); if (veld === 'eenheid') render(); return; }
    render();
  }
  /* doorzoekbare keuzelijst zoals elders (werkopdracht): ▾ toont alles, typen filtert; tekst buiten de lijst mag ook */
  function comboHTML({ id, ext, waarde, opties, leeg, label }) {
    return `<span class="kcombo exk"><input id="${id}" data-ext="${ext}" role="combobox" aria-expanded="false" aria-controls="${id}_lijst" aria-autocomplete="list" autocomplete="off" aria-label="${esc(label)}" placeholder="${esc(leeg)}" value="${esc(waarde)}"><button type="button" class="kcombo-knop" data-kcombo="open" tabindex="-1" aria-label="Alle opties tonen">▾</button><ul id="${id}_lijst" class="kcombo-lijst" role="listbox" aria-label="${esc(label)}" hidden>${opties.map(o => `<li role="option" data-kwaarde="${esc(o)}" aria-selected="${o === waarde}">${esc(o)}</li>`).join('')}<li class="kcombo-leeg" hidden>Niet in de lijst: wordt opgeslagen zoals getypt</li></ul></span>`;
  }
  const comboVan = el => el && el.closest ? el.closest('.kcombo') : null;
  const comboOpties = c => [...c.querySelectorAll('li[data-kwaarde]')];
  function comboToon(c, alles) {
    if (!c) return;
    const inp = c.querySelector('input'), lijst = c.querySelector('ul'), q = alles ? '' : inp.value.trim().toLowerCase();
    let n = 0;
    for (const li of comboOpties(c)) { const zie = !q || li.dataset.kwaarde.toLowerCase().includes(q); li.hidden = !zie; li.classList.remove('actief'); if (zie) n++; }
    c.querySelector('.kcombo-leeg').hidden = n > 0;
    lijst.hidden = false; inp.setAttribute('aria-expanded', 'true');
    const g = comboOpties(c).find(li => !li.hidden && li.getAttribute('aria-selected') === 'true') || (q ? comboOpties(c).find(li => !li.hidden) : null);
    if (g) { g.classList.add('actief'); g.scrollIntoView({ block: 'nearest' }); }
  }
  function comboDicht(c) { if (!c || !c.isConnected) return; c.querySelector('ul').hidden = true; c.querySelector('input').setAttribute('aria-expanded', 'false'); }
  function comboKies(c, li) { const inp = c.querySelector('input'); inp.value = li.dataset.kwaarde; comboDicht(c); inp.dispatchEvent(new Event('change', { bubbles: true })); }
  function koppelCombo(container) {
    container.addEventListener('mousedown', e => {
      const li = e.target.closest && e.target.closest('.kcombo li[data-kwaarde]');
      if (li) { e.preventDefault(); comboKies(comboVan(li), li); return; }
      const knop = e.target.closest && e.target.closest('[data-kcombo]');
      if (knop) { e.preventDefault(); const c = comboVan(knop); if (c.querySelector('ul').hidden) { comboToon(c, true); c.querySelector('input').focus(); } else comboDicht(c); return; }
      if (e.target.matches && e.target.matches('.kcombo input') && comboVan(e.target).querySelector('ul').hidden) comboToon(comboVan(e.target), true);
    });
    container.addEventListener('input', e => { if (e.target.matches && e.target.matches('.kcombo input')) comboToon(comboVan(e.target), false); });
    container.addEventListener('keydown', e => {
      if (!(e.target.matches && e.target.matches('.kcombo input'))) return;
      const c = comboVan(e.target), lijst = c.querySelector('ul'), zicht = comboOpties(c).filter(li => !li.hidden), i = zicht.findIndex(li => li.classList.contains('actief'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (lijst.hidden) { comboToon(c, !e.target.value); return; }
        const j = Math.max(0, Math.min(zicht.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
        zicht.forEach(li => li.classList.remove('actief')); if (zicht[j]) { zicht[j].classList.add('actief'); zicht[j].scrollIntoView({ block: 'nearest' }); }
      } else if (e.key === 'Enter' && !lijst.hidden) {
        // Enter kiest de gemarkeerde optie; zonder markering blijft de getypte tekst staan
        e.preventDefault(); e.stopImmediatePropagation();
        if (zicht[i]) comboKies(c, zicht[i]); else { comboDicht(c); e.target.dispatchEvent(new Event('change', { bubbles: true })); }
      } else if (e.key === 'Escape' && !lijst.hidden) { e.preventDefault(); e.stopImmediatePropagation(); comboDicht(c); }
    });
    container.addEventListener('focusout', e => { if (e.target.matches && e.target.matches('.kcombo input')) { const c = comboVan(e.target); setTimeout(() => comboDicht(c), 120); } });
  }
  function extraTHTML(m) {
    const R = data.exRefs || { mensen: [], functies: [], materieel: [], artikelen: [] }, rijen = m.reg.extraT || [];
    const lijst = (id, opties) => `<datalist id="${id}">${opties.map(o => `<option value="${esc(o.label)}">`).join('')}</datalist>`;
    const label = (opties, id) => (opties.find(o => String(o.id) === String(id)) || {}).label || '';
    const matEenheid = id => ((((data.vkRefs && data.vkRefs.materieel) || []).find(y => y.id === id)) || {}).per || 'dag';
    const rij = (x, i) => {
      const veld = (soort, opties, dl, waarde, ph) => comboHTML({ id: 'ex_' + i + '_' + soort, ext: i + '|' + soort, waarde: label(opties, waarde) || x.omschr || '', opties: opties.map(o => o.label), leeg: ph, label: ph });
      const aantal = (ph, eenh) => `<input class="exa num" data-ext="${i}|aantal" value="${esc(x.aantal || '')}" placeholder="${ph}" aria-label="Aantal" inputmode="decimal"><span class="exe">${esc(eenh)}</span>`;
      const del = `<button type="button" class="btn ghost sm" data-act="extdel" data-i="${i}" aria-label="Regel weghalen">✕</button>`;
      if (x.soort === 'mens') return `<div class="extrij"><b class="exs">Medewerker</b>${veld('wie', R.mensen, 'exdl_mens', x.wie, 'Kies medewerker')}<select data-ext="${i}|functieId" aria-label="Functie (tarief)"><option value="">— functie / tarief —</option>${R.functies.map(f => `<option value="${f.id}" ${String(f.id) === String(x.functieId) ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select>${aantal('uren', 'uur')}${del}</div>`;
      const tarief = () => `<span class="exprijs"><label>€<input class="num" data-ext="${i}|prijs" value="${esc(x.prijs || '')}" placeholder="tarief" aria-label="Tarief (verplicht, niet in de lijst)" inputmode="decimal"></label><label>per<input data-ext="${i}|eenheid" value="${esc(x.eenheid || '')}" placeholder="${x.soort === 'materieel' ? 'dag' : 'stuk'}" aria-label="Eenheid" maxlength="30"></label></span>`;
      if (x.soort === 'materieel') return `<div class="extrij"><b class="exs">Materieel</b>${veld('materieelId', R.materieel, 'exdl_mat', x.materieelId, 'Kies materieel')}${eigenRegel(x) ? tarief() : '<span></span>'}${aantal('aantal', x.materieelId ? matEenheid(x.materieelId) : (x.eenheid || 'dag'))}${del}</div>`;
      return `<div class="extrij"><b class="exs">Materiaal</b>${veld('artikelId', R.artikelen, 'exdl_art', x.artikelId, 'Kies materiaal')}${eigenRegel(x) ? tarief() : '<span></span>'}${aantal('aantal', x.artikelId ? (R.artikelen.find(a => a.id === x.artikelId) || {}).eenheid || '' : (x.eenheid || 'stuk'))}${del}</div>`;
    };
    return `<section class="extbuiten"><h3>Extra buiten de planning</h3><p class="hint">Wie of wat er extra is ingezet dan gepland. Verkoop rekent het af tegen het arbeidstarief van de functie, de prijs van het materieel of het tarief van het materiaal. Komt niet op de werkbon.</p>

      ${rijen.map(rij).join('') || ''}
      <div class="row">${EXTRA_SOORTEN.map(([k, l]) => `<button type="button" class="btn sm" data-act="extplus" data-soort="${k}">${l}</button>`).join('')}</div></section>`;
  }
  /* Uren in het digitaliseerscherm: wat er geschreven is, wat dat werkelijk is (inkoop) en wat verkocht kan worden
     volgens de spelregels van Verkoop (afronden per kwartier naar boven, minimaal 4 uur, reistijd gedeeld met andere
     bonnen van dezelfde medewerker op die dag). Tijden zoals op de bon: start = vertrek, eind = terug. */
  function urenOverzicht(m) {
    const r = m.reg, w = m.slip, a = hmNaarUur(r.start), b = hmNaarUur(r.eind);
    if (a == null || b == null) return null;
    let bruto = Math.round((b - a) * 60); if (bruto <= 0) bruto += 1440;
    const pauze = Math.max(0, Math.round(parseFloat(String(r.pauze || '').replace(',', '.')) || 0));
    const heen = duurMin(r.reis) || 0, terug = String(r.reisTerug || '').trim() ? (duurMin(r.reisTerug) || 0) : null;
    const reis = Math.min(bruto, heen + (terug || 0)), tot = Math.max(0, bruto - pauze);
    const zus = data.slips.filter(x => x.id !== w.id && x.mw && x.mw === w.mw && x.datum === w.datum && x.status !== 'Vervallen')
      .map(x => bonTijden(regVan(x))).filter(Boolean);
    const reisDeel = zus.length ? Math.round((reis + zus.reduce((t, x) => t + x.reis, 0)) / (1 + zus.length)) : null;
    const vBasis = reisDeel != null ? tot - reis + reisDeel : tot;
    const hit = m.order ? inzettenVan(m.order).find(x => x.i.werkbon && x.i.werkbon.nummer === w.nummer) : null;
    const ih = hit && !hit.i.medewerkerId && hit.i.inhuurmedewerkerId ? inhuurVan(hit.i.inhuurmedewerkerId) : null;
    return { bruto, pauze, heen, terug, reis, tot, reisDeel, zus: zus.length, voorstel: Math.max(240, Math.ceil(vBasis / 15) * 15),
      zzp: !!(ih && ih.zzp), betaald: Math.max(0, tot - Math.round(reis / 2)), plekFunctie: hit ? functieVanPlek(hit.i, w) : (w.functieId || null) };
  }
  function urenOvTeksten(m) {
    const o = urenOverzicht(m);
    if (!o) return { ges: 'vul start- en eindtijd in', werk: '—', vk: '—', voorstel: '' };
    const reisTxt = o.terug == null ? (o.heen ? 'reistijd ' + dTxt(o.heen) + ' (wordt verdeeld)' : 'geen reistijd') : 'reis heen ' + dTxt(o.heen) + ', terug ' + dTxt(o.terug);
    return {
      ges: `${m.reg.start}–${m.reg.eind} · ${reisTxt} · pauze ${o.pauze} min · ${dTxt(o.bruto)} u`,
      werk: `${dTxt(o.tot)} u (vertrek tot terug min pauze)` + (o.zzp ? ` · zzp betaald ${dTxt(o.betaald)} u (min ½ reistijd)` : ''),
      vk: `voorstel ${dTxt(o.voorstel)} u · per kwartier naar boven, minimaal 4 uur` + (o.zus ? ` · reistijd gedeeld met ${o.zus} andere bon${o.zus === 1 ? '' : 'nen'}` : ''),
      voorstel: dTxt(o.voorstel)
    };
  }
  function urenOvHTML(m) {
    const t = urenOvTeksten(m), o = urenOverzicht(m), reg = regVan(m.slip);
    if (m.verkoop == null) m.verkoop = m.verkoopStart = reg && reg.verkoopMin != null ? dTxt(reg.verkoopMin) : '';
    if (m.functieId == null) m.functieId = m.functieStart = String((reg && reg.functieId) || (o && o.plekFunctie) || m.slip.functieId || '');
    // alleen de functies uit Lijsten › Arbeid (omschrijving en code); een eerder gekozen andere functie blijft zichtbaar
    const functies = ((data.vkRefs && data.vkRefs.functies) || []).filter(f => f.arbeid !== false || String(f.id) === String(m.functieId));
    return `<section class="urovz"><h3>Uren voor inkoop en verkoop</h3>
      <table><tbody>
        <tr><th>Geschreven</th><td id="t_ov_ges" colspan="2">${esc(t.ges)}</td></tr>
        <tr><th>Werkelijk (inkoop)</th><td id="t_ov_werk" colspan="2">${esc(t.werk)}</td></tr>
        <tr><th>Verkoop</th><td id="t_ov_vk">${esc(t.vk)}</td><td><input class="pin" id="t_verkoop" value="${esc(m.verkoop)}" placeholder="${esc(t.voorstel)}" aria-label="Verkochte uren" title="Leeg = het voorstel volgens de spelregels"></td></tr>
        ${functies.length ? `<tr><th>Functie (tarief)</th><td colspan="2"><select id="t_functie" aria-label="Functie en tarief"><option value="">— functie —</option>${functies.map(f => `<option value="${f.id}" ${String(f.id) === String(m.functieId) ? 'selected' : ''}>${esc(arbeidLabel(f))}</option>`).join('')}</select></td></tr>` : ''}
      </tbody></table></section>`;
  }
  /* Na opslaan van de bon: verkoopuren en functie bij de bon (vervolgstap Verkoop) en het ordernummer op de werkopdracht. */
  async function naDigitaliseren(m, w, dig, vkMin) {
    const reg = dig.reg, functieId = m.functieId ? +m.functieId : null;
    // alleen als de gebruiker verkoopuren of functie hier zelf heeft aangepast; anders rekent Verkoop met het voorstel
    const gewijzigd = String(m.verkoop || '').trim() !== String(m.verkoopStart || '').trim() || String(m.functieId || '') !== String(m.functieStart || '');
    if (reg && gewijzigd) {
      try {
        const r = await ctx.request('/api/planning/werkbonnen/' + w.id + '/verkoop', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + reg.version + '"' },
          body: JSON.stringify({ verkoopMin: vkMin, functieId }) });
        dig.reg = normReg(r && r.registratie ? r.registratie : r);
      } catch (error) { toast('Uren zijn opgeslagen, maar verkoopuren/functie niet: ' + error.message, true); }
    }
    const o = m.order;
    if (o && m.ordernr != null) {
      const nieuw = String(m.ordernr).split(/[,;]/).map(x => x.trim()).filter(Boolean), oud = (o.ordernummers || []).map(x => String(x).trim()).filter(Boolean);
      if (nieuw.join('|') !== oud.join('|')) {
        try {
          const r = await ctx.request('/api/planning/werkbonnen/' + w.id + '/ordernummers', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + o.version + '"' },
            body: JSON.stringify({ ordernummers: nieuw }) });
          o.ordernummers = r.ordernummers; o.version = r.version;
        } catch (error) {
          toast(error.status === 412 ? 'Het ordernummer is niet opgeslagen: de werkopdracht is intussen gewijzigd. Open de bon opnieuw en voer het nummer nogmaals in.' : 'Ordernummer niet opgeslagen: ' + error.message, true);
          data.orders.delete(w.woId);
        }
      }
    }
  }
  function urenOvBij() {
    const m = ui.modal; if (!m || m.type !== 'tijd') return;
    const t = urenOvTeksten(m), q = id => ctx.container.querySelector('#' + id);
    if (q('t_ov_ges')) q('t_ov_ges').textContent = t.ges;
    if (q('t_ov_werk')) q('t_ov_werk').textContent = t.werk;
    if (q('t_ov_vk')) q('t_ov_vk').textContent = t.vk;
    if (q('t_verkoop')) q('t_verkoop').placeholder = t.voorstel;
  }
  async function openTijd(id) {
    const w = data.slips.find(x => x.id === id); if (!w) return;
    laadExtraRefs().then(() => { if (ui.modal && ui.modal.type === 'tijd') { leesTijd(); render(); } }).catch(() => {});
    if (stapRecht('binnen') !== 'bewerk') { toast('Je rol mag werkbonnen niet digitaliseren.', true); return; }
    const r = regVan(w);
    const reg = r ? JSON.parse(JSON.stringify(r)) : { start: '', reis: '', pauze: '', eind: '', extra: [], opmerking: '' };
    const bekend = data.orders.get(w.woId);
    ui.modal = { type: 'tijd', slip: w, order: bekend && bekend.__vol ? bekend : null, reg, fout: '' }; render(); focusStart();
    try {
      const order = await orderVan(w.woId);
      if (ui.modal && ui.modal.type === 'tijd' && ui.modal.slip === w && !ui.modal.order) { leesTijd(); ui.modal.order = order; render(); focusStart(); }
    } catch { /* de bon is ook zonder werkopdrachtdetails in te vullen */ }
  }
  async function tijdOpslaan(volgende) {
    const m = ui.modal; if (!m || m.type !== 'tijd' || ui.busy) return;
    leesTijd();
    const r = m.reg, w = m.slip;
    r.extra = (r.extra || []).filter(x => String(x.omschr || '').trim() || String(x.aantal || '').trim());
    const onaf = (r.extraT || []).filter(x => !extraCompleet(x));
    if (onaf.length) { toast(onaf.some(x => eigenRegel(x)) ? 'Vul een tarief in bij materieel of materiaal dat niet in de lijst staat.' : 'Kies bij elke extra regel buiten de planning wie of wat het is, of haal de regel weg.', true); return; }
    const tijdOk = v => !v || /^\d{1,2}:\d{2}$/.test(v);
    if (!tijdOk(r.start) || !tijdOk(r.eind)) { toast('Vul start- en eindtijd in als uu:mm.', true); return; }
    const reis = r.reis ? duurMin(r.reis) : null;
    if (r.reis && reis == null) { toast('Reistijd heen: vul in als u:mm (bijv. 0:45) of in minuten.', true); return; }
    const reisTerug = String(r.reisTerug || '').trim() ? duurMin(r.reisTerug) : null;
    if (String(r.reisTerug || '').trim() && reisTerug == null) { toast('Reistijd terug: vul in als u:mm (bijv. 0:45) of in minuten.', true); return; }
    const vkMin = String(m.verkoop || '').trim() ? duurMin(m.verkoop) : null;
    if (String(m.verkoop || '').trim() && (vkMin == null || vkMin > 1440)) { toast('Verkochte uren: vul in als u:mm (bijv. 8:30).', true); return; }
    const pauze = String(r.pauze || '').trim() === '' ? null : Math.round(parseFloat(String(r.pauze).replace(',', '.')));
    if (pauze != null && !(pauze >= 0 && pauze <= 1440)) { toast('Pauze: vul het aantal minuten in.', true); return; }
    const km = kmGetal(r.geredenKm);
    if (km === undefined) { toast('Gereden kilometers: vul een heel getal in tussen 0 en 2000.', true); return; }
    const body = {
      start: r.start ? r.start.padStart(5, '0') + ':00' : null, eind: r.eind ? r.eind.padStart(5, '0') + ':00' : null,
      reistijdMin: reis, reistijdTerugMin: reisTerug, pauzeMin: pauze, geredenKm: km, opmerking: String(r.opmerking || '').trim() || null,
      extra: [...r.extra.map(x => ({ omschrijving: String(x.omschr || ''), aantal: String(x.aantal || ''), eenheid: String(x.eenheid || '') })),
        ...(r.extraT || []).filter(extraCompleet).map(extraNaarApi)]
    };
    const bestaand = regVan(w);
    ui.busy = true;
    try {
      const res = await ctx.request('/api/planning/werkbonnen/' + w.id + '/registratie', {
        method: bestaand ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(bestaand ? { 'If-Match': '"' + bestaand.version + '"' } : {}) },
        body: JSON.stringify(body)
      });
      const dig = data.dig.get(w.id) || { tel: null }; dig.reg = normReg(res.registratie); data.dig.set(w.id, dig);
      w.status = UI_STATUS[res.status] || w.status;
      await naDigitaliseren(m, w, dig, vkMin);
      const volg = volgende ? tijdenNogLijst().filter(x => x.id !== w.id) : [];
      ui.busy = false;
      if (volg.length) { const vd = volg.find(x => ronde(x) === ronde(w)) || volg[0]; toast(w.nummer + ' gedigitaliseerd · nu ' + vd.nummer); await openTijd(vd.id); }
      else { toast(w.nummer + ' gedigitaliseerd'); ui.modal = null; render(); }
    } catch (error) {
      ui.busy = false;
      if (error.status === 412 || error.status === 409) {
        await laadDigitaal();
        const nu = regVan(w);
        m.fout = '⚠ Deze bon is intussen door iemand anders gedigitaliseerd of gewijzigd' +
          (nu && nu.start ? ` (nu: <b>${esc(nu.start)}–${esc(nu.eind)}</b>${nu.pauze ? ', pauze ' + esc(nu.pauze) : ''}${nu.overgenomen ? ' door ' + esc(nu.overgenomen.door) : ''})` : '') +
          '. Jouw invoer staat er nog. Vergelijk en klik opnieuw op Opslaan om jouw versie te bewaren.';
      } else { const tekst = error.status === 422 ? zonderCode(error) : 'Opslaan mislukt: ' + error.message; m.fout = esc(tekst); toast(tekst, true); } // ook onderin: de melding bovenaan kan uit beeld zijn
      render();
    }
  }

  /* ---------- WhatsApp: bericht klaar voor de medewerker; de PDF maak je via Download PDF ---------- */
  function waNummer(tel) { let t = String(tel || '').replace(/[^\d+]/g, ''); if (!t) return ''; if (t.startsWith('+')) t = t.slice(1); else if (t.startsWith('00')) t = t.slice(2); else if (t.startsWith('0')) t = '31' + t.slice(1); return t.length >= 10 ? t : ''; }
  function waTekst(w, order) {
    const o = order || {}, hit = order ? inzettenVan(order).find(x => x.i.werkbon && x.i.werkbon.nummer === w.nummer) : null;
    const j = hit ? hit.j : null, i = hit ? hit.i : null, vertrek = vertrekVan(w, order), regels = [];
    regels.push(`*Werkbon ${w.nummer}*`);
    regels.push(`📅 ${langeDatum(w.datum)}`);
    if (vertrek != null) regels.push(i && i.eigenVervoer ? `🚗 Vertrek met eigen vervoer: *${tijdD(vertrek)}*` : `🚐 Vertrek VSVK: *${tijdD(vertrek)}*`);
    if (i && i.eigenVervoer) regels.push(`Schrijf de gereden kilometers op je werkbon${i.eigenVervoerKm != null ? ` (gepland ${i.eigenVervoerKm} km heen en terug)` : ''}.`);
    if (w.vrij) regels.push('🕒 Geen vaste tijd: schrijf je echte begin- en eindtijd op de werkbon.');
    else if (w.start != null) regels.push(`📍 Aankomst locatie: *${tijdD(w.start)}*`);
    regels.push('');
    regels.push(`Klant: ${w.klant || ''}${w.wo ? ' · ' + w.wo : ''}`);
    if (o.korteWerkomschrijving || w.oms) regels.push(`Werk: ${o.korteWerkomschrijving || w.oms}`);
    if ((o.ordernummers || []).length) regels.push(`Ordernummer klant: ${o.ordernummers.join(', ')}`);
    if (o.internProjectnummer) regels.push(`Projectnummer intern: ${o.internProjectnummer}`);
    const adres = [o.werkadres, [o.werkPostcode, o.werkPlaats].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    if (adres) regels.push(`Werkadres: ${adres}`);
    if (adres || o.gpsLocatie) regels.push(`📍 Route: https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(adres || o.gpsLocatie)}`);
    if (o.contactLocatieNaam || o.contactLocatieTelefoon) regels.push(`Contact op locatie: ${[o.contactLocatieNaam, o.contactLocatieTelefoon].filter(Boolean).join(' · ')}`);
    // 'Wat moet er gebeuren' (werkInhoud) is intern en gaat niet naar de ploeg
    if (o.instructies) { regels.push(''); regels.push(`⚠️ Instructies: ${o.instructies}`); }
    const mat = j ? (j.materieelInzetten || []) : [];
    const eigen = mat.filter(x => i && x.medewerkerId && x.medewerkerId === i.medewerkerId), ander = mat.filter(x => !eigen.includes(x));
    if (eigen.length) { regels.push(''); regels.push(`Jij neemt mee: ${eigen.map(x => x.materieel || '').join(', ')}`); }
    if (ander.length) regels.push(`Collega's nemen mee: ${ander.map(x => x.materieel || '').join(', ')}`);
    const collegas = j ? (j.inzetten || []).filter(x => !i || x.id !== i.id).map(x => x.medewerker || x.inhuurmedewerker).filter(Boolean) : [];
    if (collegas.length) regels.push(`Collega's: ${collegas.join(', ')}`);
    if ((o.materialen || []).length) { regels.push(''); regels.push(`Materialen: ${o.materialen.map(x => String(x.aantal ?? '').replace('.', ',') + ' ' + (x.eenheid || '') + ' ' + (x.omschrijving || '')).join(', ')}`); }
    regels.push('');
    regels.push('Vul na afloop je uren in en lever de bon in bij de planning.');
    return regels.join('\n');
  }
  async function waVersturen(w) {
    let order = null; try { order = await orderVan(w.woId); } catch { /* bericht kan ook zonder details */ }
    const nr = waNummer((data.dig.get(w.id) || {}).tel);
    const url = (nr ? 'https://wa.me/' + nr : 'https://wa.me/') + '?text=' + encodeURIComponent(waTekst(w, order));
    const win = window.open(url, '_blank'); if (win) win.opener = null;
    if (!win) { ui.modal = { type: 'wa', slip: w, url }; render(); }
    toast(nr ? `WhatsApp geopend voor ${w.mw} · maak met Download PDF de bon en sleep hem in het gesprek`
      : 'Geen (geldig) telefoonnummer bij deze medewerker: kies zelf het gesprek in WhatsApp · maak met Download PDF de bon');
  }

  async function klik(e) {
    const b = e.target.closest && e.target.closest('button,[data-wbview]'); if (!b || !ctx.container.contains(b)) return;
    const d = b.dataset;
    if (d.wbview) { await bekijk(d.wbview); return; }
    if (d.wbtijd) { await openTijd(d.wbtijd); return; }
    if (d.wbwa) { const w = data.slips.find(x => x.id === d.wbwa); if (w) await waVersturen(w); return; }
    if (d.wbpdf) {
      const w = data.slips.find(x => x.id === d.wbpdf); b.closest('details')?.removeAttribute('open');
      if (w && geblokt(w)) { meldGeblokt([w]); return; }
      /* het tabblad meteen openen (in de klik), anders blokkeert de browser het als pop-up */
      const tab = d.pdfwijze === 'acrobat' ? null : window.open('', '_blank');
      if (tab) try { tab.document.title = 'Werkbon ' + (w ? w.nummer : ''); tab.document.body.style.cssText = 'font:14px system-ui;padding:24px;color:#5d5a54'; tab.document.body.textContent = 'PDF wordt gemaakt…'; } catch { /* ander tabblad */ }
      if (w && await pdfDownload([w], null, tab ? tab : d.pdfwijze === 'acrobat' ? 'download' : 'browser')) await naPrinten([w]); else if (tab) tab.close();
      return;
    }
    if (d.wbdel) {
      if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Zeker?'; setTimeout(() => { if (b.isConnected) { b.dataset.confirm = ''; b.textContent = '✕'; } }, 3000); return; }
      const w = data.slips.find(x => x.id === d.wbdel); if (w) await zetStatus([w], 'Vervallen', w.nummer + ' vervallen · het nummer blijft bewaard'); return;
    }
    const a = d.act; if (!a) return;
    if (a === 'pfmaak') { if (!ui.busy) { ui.busy = true; try { await pfMaak(d.k); } finally { ui.busy = false; } } return; }
    if (a === 'pfmail') { await pfMail(d.id); return; }
    if (a === 'pfak') { await pfAkOpen(d.id); return; }
    if (a === 'pfakok') { await pfAkOk(); return; }
    if (a === 'pfintrek') { await pfIntrek(d.id); return; }
    if (a === 'pfopen') { await pfOpen(d.id); return; }
    if (a === 'pfpdf') { await pfPdf(d.id); return; }
    if (a === 'pfnaardag') { ui.view = 'uren'; ui.ukDag = d.d; render(); return; }
    if (a === 'pfordplus') { const x = document.getElementById('pf_nieuword'), v = (x && x.value || '').trim(); if (v) await pfOrdPlus(v); return; }
    if (a === 'pfsplits') { await pfZetVerdeling((v, ls) => { const l = ls.find(y => y.key === d.k); if (!l) return; if (!v[d.k] || !v[d.k].length) v[d.k] = [{ order: l.ordWO, qty: null }]; v[d.k].push({ order: '', qty: 0 }); }); return; }
    if (a === 'pfdeeldel') { await pfZetVerdeling(v => { if (v[d.k]) { v[d.k].splice(+d.i, 1); if (v[d.k].length === 1) delete v[d.k]; } }); return; }
    if (a === 'pffacmaak') { await pfActie('facturen', undefined, 'Facturen per ordernummer klaargezet'); return; }
    if (a === 'pffacterug') { await pfActie('facturen/terug', undefined, 'Facturen teruggezet · je kunt de verdeling weer aanpassen'); return; }
    if (a === 'pffact') { const x = document.getElementById('pff_' + d.id), nr = (x && x.value || '').trim(); if (!nr) { toast('Vul het factuurnummer uit Infra Works in', true); return; } ui.modal.factuurnr = { ...(ui.modal.factuurnr || {}), [d.id]: nr }; await pfActie('facturen/' + d.id + '/gefactureerd', { factuurnr: nr }, 'Gefactureerd als ' + nr); return; }
    if (a === 'pfcsv') { const m = ui.modal, f = m && m.p && (m.p.facturen || []).find(x => x.id === d.id); if (f) pfCsv(m.p, f); return; }
    if (a === 'pfmandag') { if (ui.modal && ui.modal.p) pfMandagen(ui.modal.p); return; }
    if (a === 'fbopnieuw') { const c = ui.fbConflict; ui.fbConflict = null; if (c && c.opnieuw) await c.opnieuw(); return; }
    if (a === 'fbweg') { ui.fbConflict = null; if (ui.modal && ui.modal.type === 'pf') ui.modal.verd = null; render(); return; }
    if (a === 'sbmaak') { if (!ui.busy) { ui.busy = true; try { await sbMaak(d.k); } finally { ui.busy = false; } } return; }
    if (a === 'sbmail') { await sbMail(d.id); return; }
    if (a === 'sbak') { sbAkOpen(d.id); return; }
    if (a === 'sbakok') { await sbAkOk(); return; }
    if (a === 'sbintrek') { await sbIntrek(d.id); return; }
    if (a === 'sbpdf') { await sbPdf(d.id); return; }
    if (a === 'ukdag') { const st = ui.ukDag && ui.ukDag !== 'alle' ? ui.ukDag : vandaag(); ui.ukDag = d.n === '0' ? vandaag() : addDays(st, +d.n); render(); return; }
    if (a === 'ukalle') { ui.ukDag = ui.ukDag === 'alle' ? vandaag() : 'alle'; render(); return; }
    if (a === 'ukuit') { ui.ukUit = !ui.ukUit; render(); return; }
    if (a === 'ukdetail') { ui.ukOpen = ui.ukOpen || new Set(); ui.ukOpen.has(d.k) ? ui.ukOpen.delete(d.k) : ui.ukOpen.add(d.k); render(); return; }
    if (a === 'ukok') { if (!ui.busy) { ui.busy = true; try { await ukGoedkeuren(String(d.k).split('~')); } finally { ui.busy = false; } } return; }
    if (a === 'ukheropen') { await ukHeropen(d.k); return; }
    if (a === 'ukgelijk') { await ukGelijk(d.k); return; }
    if (a === 'ukreset') { await ukReset(d.k); return; }
    if (a === 'ukxplus') { await vkUrenstaat(d.k, x => { x.extra.push({ oms: '', aantal: 1, prijs: 0, eenheid: '' }); }); return; }
    if (a === 'ukxdel') { await vkUrenstaat(d.k, x => { x.extra.splice(+d.i, 1); }); return; }
    if (a === 'wlopen') { ui.wlWO = d.k; render(); window.scrollTo?.({ top: 0 }); return; }
    if (a === 'wlterug') { ui.wlWO = null; render(); return; }
    if (a === 'ikopen' && d.naar) { ui.view = 'inkoop'; ui.ikWO = d.k; ui.ikConflict = null; render(); window.scrollTo?.({ top: 0 }); return; }
    if (a === 'ikopen') { ui.ikWO = d.k; ui.ikConflict = null; render(); window.scrollTo?.({ top: 0 }); return; }
    if (a === 'ikterug') { ui.ikWO = null; ui.ikConflict = null; render(); return; }
    if (a === 'wk') { const st = wkStand(d.k); ui.wk[d.k] = d.n === '0' ? maandag(vandaag()) : addDays(st === 'alle' ? maandag(vandaag()) : st, 7 * +d.n); render(); return; }
    if (a === 'wkalle') { ui.wk[d.k] = wkStand(d.k) === 'alle' ? maandag(vandaag()) : 'alle'; render(); return; }
    if (a === 'ikvast') { if (!ui.busy) await ikVaststellen(String(d.id).split('|').filter(Boolean)); return; }
    if (a === 'ikheropen') { await ikHeropen(d.id); return; }
    if (a === 'ikopnieuw' && ui.ikConflict) { const c = ui.ikConflict, reg = (data.dig.get(c.id) || {}).reg; if (reg) await ikSchrijf(c.id, c.w, reg.version); return; }
    if (a === 'ikweg') { ui.ikConflict = null; render(); return; }
    if (a === 'sluitmodal') { ui.modal = null; render(); }
    else if (a === 'tijdsave') await tijdOpslaan(!!d.volg);
    else if (a === 'extplus' && ui.modal && ui.modal.type === 'tijd') { leesTijd(); const r = ui.modal.reg; r.extraT = [...(r.extraT || []), { soort: d.soort, wie: '', functieId: null, materieelId: '', artikelId: '', aantal: '', eenheid: d.soort === 'mens' ? 'uur' : '', omschr: '' }]; render(); }
    else if (a === 'extdel' && ui.modal && ui.modal.type === 'tijd') { leesTijd(); ui.modal.reg.extraT = (ui.modal.reg.extraT || []).filter((x, n) => n !== +d.i); render(); }
    else if (a === 'exdel' && ui.modal && ui.modal.type === 'tijd') { leesTijd(); ui.modal.reg.extra = (ui.modal.reg.extra || []).filter((x, n) => n !== +d.i); render(); }
    else if (a === 'explus' && ui.modal && ui.modal.type === 'tijd') { leesTijd(); ui.modal.reg.extra = [...(ui.modal.reg.extra || []), { omschr: '', aantal: '', eenheid: '' }]; render(); }
    else if (a === 'dagnav') { const st = dagStand(), d0 = st === 'alle' ? vandaag() : st; dagZet(d.n === 'v' ? vandaag() : d.n === 'm' ? addDays(vandaag(), 1) : addDays(d0, +d.n)); render(); }
    else if (a === 'dagalle') { dagZet(dagStand() === 'alle' ? vandaag() : 'alle'); render(); }
    else if (a === 'dagspring') { dagZet(d.m); render(); }
    else if (a === 'wbview' && stapRecht(tabVan(d.v)) === 'geen') { toast('Je rol heeft geen rechten voor deze stap.', true); }
    else if (a === 'wbview') { ui.view = d.v; render(); if (d.v === 'inleveren') setTimeout(() => { const x = document.getElementById('scanin'); if (x) x.focus(); }, 0); }
    else if (a === 'todo') { ui.view = d.v; if (d.k === 'ret') dagZet('alle'); render(); }
    else if (a === 'wbmaakdag') openMaken(d.tot);
    else if (a === 'wbok') { const rows = ui.modal.rows; const n = await maakBonnen(rows); if (ui.modal) { ui.modal.klaar = n > 0; if (!n) ui.modal = null; } if (n) toast(n + ' nieuwe werkbon' + (n === 1 ? '' : 'nen') + ' gemaakt'); render(); }
    else if (a === 'pdfalle') { const m = ui.modal; const ws = m ? m.rows.map(r => data.slips.find(x => x.woId && x.datum === r.datum && x.mw === r.mw && x.wo === r.wo && x.status !== 'Vervallen')).filter(Boolean) : []; await printBonnen(ws); await naPrinten(ws); }
    else if (a === 'wbherprint') { const alle = slipsVan(d.ids), stop = alle.filter(geblokt), ws = alle.filter(w => !geblokt(w)); if (stop.length) meldGeblokt(stop); if (!ws.length) return; await printBonnen(ws); await naPrinten(ws); }
    else if (a === 'wbverwerk') { const ws = slipsVan(d.ids).filter(w => w.status === 'Retour'); if (ws.length && await zetStatus(ws, 'Verwerkt', ws.length + ' werkbon' + (ws.length === 1 ? '' : 'nen') + ' op Verwerkt')) ui.sel = new Set(); }
    else if (a === 'printdag') { const dd = dagStand() === 'alle' ? vandaag() : dagStand(); await printRijen(printRijenVan(dd)); }
    else if (a === 'printsel') { const dd = dagStand() === 'alle' ? vandaag() : dagStand(); await printRijen(printRijenVan(dd).filter(r => ui.printSel.has(r.id))); }
    else if (a === 'pselset') {
      const dd = dagStand() === 'alle' ? vandaag() : dagStand(), S = new Set();
      printRijenVan(dd).forEach(r => { const ok = d.v === 'alle' || (d.v === 'ongeprint' && (r._nieuw || r.status === 'Aangemaakt')) || (d.v === 'verouderd' && !r._nieuw && verstuurdGewijzigd(r)); if (ok && d.v !== 'geen' && !geblokt(r)) S.add(r.id); });
      ui.printSel = S; ui.printSelDag = dd; render();
    }
    else if (a === 'naarpb') { ui.modal = null; ctx.navigate('Planbord', { date: d.d, klus: d.k, klusOpen: true }); }
  }

  async function wijzigEvent(e) {
    const t = e.target, d = t.dataset || {};
    if (d.ext && ui.modal && ui.modal.type === 'tijd') { extraWijzig(d.ext, t.value); return; }
    if (d.pfo) { const [k, i] = String(d.pfo).split('|'); await pfZetVerdeling((v, ls) => { const l = ls.find(y => y.key === k); if (!l) return; if (!v[k] || !v[k].length) v[k] = [{ order: l.ordWO, qty: null }]; v[k][+i].order = t.value; }); return; }
    if (d.pfq) { const [k, i] = String(d.pfq).split('|'); await pfZetVerdeling((v, ls) => { const l = ls.find(y => y.key === k); if (!l || !v[k] || !v[k][+i]) return; const q = l.eenheid === 'uur' ? tMin(t.value) : getal(t.value); v[k][+i].qty = q == null ? 0 : q; }); return; }
    if (d.pfb) { await pfZetVerdeling((v, ls, btw) => { btw[d.pfb] = t.value; }); return; }
    if (d.pfwo) { const doel = t.value; if (!doel) return; await pfZetVerdeling((v, ls) => { ls.filter(l => (l.woNr || 'Losse klus') === d.pfwo).forEach(l => { v[l.key] = [{ order: doel, qty: null }]; }); }); return; }
    if (d.vkf) { await vkBonVerkoop(d.vkf, { functieId: t.value ? +t.value : null }); return; }
    if (d.vkm) { const v = String(t.value).trim(), m = v ? tMin(v) : null; if (v && m == null) { toast('Typ uren als 8:00 of 0800', true); render(); return; } await vkBonVerkoop(d.vkm, { verkoopMin: m }); return; }
    if (d.ukm) { const [k, sl] = String(d.ukm).split(/\|(?=[^|]*\|[^|]*$)/); const v = String(t.value).trim(), m = v ? tMin(v) : null; if (v && m == null) { toast('Typ uren als 8:00 of 0800', true); render(); return; } await vkUrenstaat(k, x => { if (m == null) delete x.matMin[sl]; else x.matMin[sl] = m; }); return; }
    if (d.ukx) { const p = String(d.ukx).split('|'), veld = p.pop(), i = +p.pop(), k = p.join('|'); await vkUrenstaat(k, x => { if (!x.extra[i]) return; x.extra[i][veld] = veld === 'oms' ? t.value : getal(t.value); }); return; }
    if (d.uk || d.ukd) { const [id, veld] = String(d.uk || d.ukd).split('|'); await ikZet(id, veld, t.value); return; }
    if (t.id === 'wbst') { ui.filter.status = t.value; render(); return; }
    if (t.id === 'wbmw') { ui.filter.mw = t.value; render(); return; }
    if (d.retour) {
      const w = data.slips.find(x => x.id === d.retour); if (!w) return;
      if (t.checked) { if (w.status !== 'Retour' && w.status !== 'Verwerkt' && w.status !== 'Vervallen') await zetStatus([w], 'Retour', w.nummer + ' binnen'); }
      else if (w.status === 'Retour') await zetStatus([w], 'Uitgereikt', w.nummer + ' teruggezet op Uitgereikt');
      const x = document.getElementById('scanin'); if (x) x.focus(); return;
    }
    if (d.wbsetstat) { const w = data.slips.find(x => x.id === d.wbsetstat); if (w && await zetStatus([w], t.value, w.nummer + ' · ' + t.value) && ui.modal) ui.modal.slip = data.slips.find(x => x.id === w.id) || ui.modal.slip; render(); return; }
    if (d.wbuit) {
      const w = data.slips.find(x => x.id === d.wbuit); if (!w) return;
      if (t.checked && w.status === 'Aangemaakt') await zetStatus([w], 'Uitgereikt', w.nummer + ' op Uitgereikt');
      else if (!t.checked && w.status === 'Uitgereikt') await zetStatus([w], 'Aangemaakt', w.nummer + ' teruggezet · niet uitgereikt');
      else render();
      return;
    }
    if (d.wbsel) { t.checked ? ui.sel.add(d.wbsel) : ui.sel.delete(d.wbsel); render(); return; }
    if (d.wbselall) { ui.sel = new Set(); if (t.checked) ctx.container.querySelectorAll('input[data-wbsel]').forEach(x => ui.sel.add(x.dataset.wbsel)); render(); return; }
    if (d.psel) { t.checked ? ui.printSel.add(d.psel) : ui.printSel.delete(d.psel); render(); return; }
    if (d.pselall) { const dd = dagStand() === 'alle' ? vandaag() : dagStand(); ui.printSel = new Set(t.checked ? printRijenVan(dd).filter(r => !geblokt(r)).map(r => r.id) : []); render(); }
  }
  function invoer(e) {
    if (e.target.id === 'wbq') { ui.filter.q = e.target.value; render(); return; }
    if (ui.modal && ui.modal.type === 'tijd' && ['t_start', 't_eind', 't_pauze', 't_reis', 't_reist'].includes(e.target.id)) {
      leesTijd(); urenOvBij();
      const t = regTotaal(ui.modal.reg), tot = ctx.container.querySelector('#t_tot'), wn = ctx.container.querySelector('#t_warn');
      if (tot) tot.textContent = t != null ? hmu(t) + ' u' : '';
      if (wn) wn.textContent = tijdWarn(ui.modal.reg, ui.modal.slip, ui.modal.order);
    }
  }
  function toets(e) {
    if (e.target.id === 'scanin' && e.key === 'Enter') { e.preventDefault(); const v = e.target.value; if (v.trim()) bonBinnen(v); return; }
    if (e.key === 'Enter' && ui.modal && ui.modal.type === 'tijd' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
      e.preventDefault(); tijdOpslaan(tijdenNogLijst().some(x => x.id !== ui.modal.slip.id)); return;
    }
    if (e.key === 'Escape' && ui.modal) { ui.modal = null; render(); }
  }

  let gekoppeld = null;
  function koppel(container) {
    if (gekoppeld === container) return; gekoppeld = container;
    container.addEventListener('click', e => {
      /* een open PDF-keuzemenu sluit bij een klik ernaast */
      container.querySelectorAll('details.pdfmenu[open]').forEach(m => { if (!m.contains(e.target)) m.removeAttribute('open'); });
      if (e.target.closest && e.target.closest('.mbox') === null && e.target.dataset && e.target.dataset.modalbg) { ui.modal = null; render(); return; }
      klik(e);
    });
    container.addEventListener('change', wijzigEvent);
    /* PDF-keuzemenu zweeft boven tabellen met scrollbalk: vaste positie onder (of in de modalvoet boven) de knop */
    container.addEventListener('toggle', e => {
      const m = e.target; if (!m.classList || !m.classList.contains('pdfmenu') || !m.open) return;
      const pop = m.querySelector('.menu-pop'), r = m.querySelector('summary').getBoundingClientRect(); if (!pop) return;
      const omhoog = !!m.closest('.mfoot');
      pop.style.position = 'fixed'; pop.style.right = 'auto'; pop.style.left = Math.max(8, r.right - 240) + 'px';
      pop.style.top = omhoog ? 'auto' : (r.bottom + 4) + 'px'; pop.style.bottom = omhoog ? (window.innerHeight - r.top + 4) + 'px' : 'auto';
    }, true);
    koppelCombo(container);
    container.addEventListener('input', invoer);
    container.addEventListener('keydown', toets);
  }

  async function open(config) {
    ctx = { container: config.container, request: config.request, canEdit: (await config.canEdit) === true, navigate: config.navigate || (() => {}),
      stappen: (await config.stappen) || null, afronden: (await config.afronden) === true };
    ctx.container.classList.add('wb-scope');
    koppel(ctx.container);
    ui.modal = null;
    if (config.view) ui.view = config.view;
    render();
    await laad();
  }

  window.VsvkWerkbonnen = {
    open,
    model: { maakBonnen, testCtx: request => { ctx = { container: { querySelector: () => null, querySelectorAll: () => [], contains: () => false }, request, canEdit: true, stappen: null }; }, urenOverzicht, extraNaarApi, extraUitApi, aantalGetal, vertrekUur, pasFactor, ronde, normSlip, inMaken, maakLijst, statusOptiesMaken, printRijenVan, maakNieuw, volgendNummer, uur, barcodeSvg, paperHTML, data, ui, normReg, regTotaal, duurMin, tijdenNog, waNummer, waTekst, digitaalActie, modalHTML, kmGetal, normStaat, ukDag, ukKaartHTML, ikLijst, pfLijnen, sbRegelsHTML }
  };
}());
