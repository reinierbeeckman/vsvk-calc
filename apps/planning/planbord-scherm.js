(function () {
  'use strict';

  /*
   * Planbord: dag-, nacht- en weekweergave 1-op-1 naar het klantontwerp (VSVK Planning prototype).
   * Opmaak en markup komen uit het prototype; de CSS wordt daaruit gegenereerd
   * (scripts/extract-prototype-css.js) en geldt alleen binnen #planbord-scherm.
   *
   * Koppeling met de database (alleen bestaande API):
   *   bord        GET  /api/planning/planbord?from&to              werkopdrachten met klussen, inzetten, materieel
   *   lijsten     GET  /api/planning/medewerkers, /werkopdrachten/form-referenties
   *   wijzigen    GET + PUT /api/planning/werkopdrachten/{id} met If-Match (inzet, materieel, tijden, optie)
   *   ploegen     GET/POST /api/planning/ploegen, PUT/DELETE /api/planning/ploegen/{id} met If-Match
   * Bij 412 wordt het scherm ververst en blijft er niets half opgeslagen; er wordt nooit automatisch herhaald.
   */

  const DAG = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
  const MAAND = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

  /* ---------- helpers ---------- */
  const pad = n => String(n).padStart(2, '0');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parseD = s => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return iso(d); };
  const vandaag = () => iso(new Date());
  const isWeekend = s => [0, 6].includes(parseD(s).getDay());
  const maandag = s => addDays(s, -((parseD(s).getDay() + 6) % 7));
  function weeknr(s) {
    const d = parseD(s); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const w1 = new Date(d.getFullYear(), 0, 4);
    return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  }
  const datumKort = s => { const x = parseD(s); return DAG[x.getDay()].slice(0, 2) + ' ' + x.getDate() + ' ' + MAAND[x.getMonth()].slice(0, 3); };
  const dagVol = s => DAG[parseD(s).getDay()] + ' ' + parseD(s).getDate() + ' ' + MAAND[parseD(s).getMonth()];
  const langeDatum = s => { const d = parseD(s); return DAG[d.getDay()] + ' ' + d.getDate() + ' ' + MAAND[d.getMonth()] + ' ' + d.getFullYear(); };
  /* Tekst van de datumknop boven het planbord (dag- of weekweergave) */
  function datumLabelHTML(d, week, extra = '') {
    if (week) return `<span class="wkchip">Wk ${weeknr(d)}</span> ${esc(datumKort(maandag(d)))} – ${esc(datumKort(addDays(maandag(d), 6)))}`;
    return `<span class="wkchip">Wk ${weeknr(d)}</span> ${esc(langeDatum(d).replace(/ \d{4}$/, '').replace(/^./, c => c.toUpperCase()))}${extra ? ' <span>' + extra + '</span>' : ''}`;
  }
  /* Alle teksten die de datumknop in een jaar kan tonen: de langste bepaalt de vaste breedte */
  function datumLabels(jaar, week) {
    const uit = [], eerste = jaar + '-01-01';
    if (week) { for (let d = maandag(eerste); d.slice(0, 4) <= String(jaar); d = addDays(d, 7)) uit.push(datumLabelHTML(d, true)); return uit; }
    for (let d = eerste; d.slice(0, 4) === String(jaar); d = addDays(d, 1)) for (const extra of ['', 'vandaag', 'morgen']) uit.push(datumLabelHTML(d, false, extra));
    return uit;
  }
  /* Vaste breedte voor de datumknop: eenmalig alle datums van het jaar meten in het echte lettertype */
  const breedteCache = new Map();
  let breedteLuistert = false, breedteTimer = null;
  function vasteDatumBreedte() {
    if (!breedteLuistert && typeof window.addEventListener === 'function') {
      breedteLuistert = true;
      // opnieuw meten als de lettertypes binnen zijn of het venster een andere tekstgrootte krijgt
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => vasteDatumBreedte()).catch(() => {});
      window.addEventListener('resize', () => { clearTimeout(breedteTimer); breedteTimer = setTimeout(vasteDatumBreedte, 150); });
    }
    const el = ctx && ctx.container.querySelector('.pbar .wklbl.pbdag'); if (!el || !el.parentNode || typeof getComputedStyle !== 'function') return;
    if (window.matchMedia && window.matchMedia('(max-width:760px)').matches) { el.style.removeProperty('width'); el.style.removeProperty('min-width'); return; }
    const cs = getComputedStyle(el), jaar = +String(ui.datum).slice(0, 4);
    const sleutel = [jaar, ui.week ? 'w' : 'd', cs.fontSize, cs.fontFamily, cs.paddingLeft, cs.paddingRight, document.fonts ? document.fonts.status : ''].join('|');
    let w = breedteCache.get(sleutel);
    if (w == null) {
      const meet = el.cloneNode(false);
      meet.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;left:-10000px;top:0;width:auto;min-width:0;max-width:none';
      el.parentNode.appendChild(meet);
      w = 0;
      for (const html of datumLabels(jaar, ui.week)) { meet.innerHTML = html; w = Math.max(w, meet.getBoundingClientRect().width); }
      meet.remove(); w = Math.ceil(w) + 2; breedteCache.set(sleutel, w);
    }
    el.style.setProperty('width', w + 'px', 'important'); el.style.setProperty('min-width', w + 'px', 'important');
  }
  const tijd = x => { const m = Math.round(x * 60); return pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60); };
  const tijdD = x => tijd(((x % 24) + 24) % 24) + (x >= 24 - 1e-9 ? ' +1' : x < -1e-9 ? ' −1' : '');
  const uren = x => { const m = Math.round((+x || 0) * 60); return Math.floor(m / 60) + ':' + pad(m % 60); };
  const snap = x => Math.round(x * 4) / 4;
  const som = l => (l || []).reduce((a, x) => a + (+x.aantal || 0), 0);
  const byName = (a, b) => String(a.naam).localeCompare(String(b.naam), 'nl');
  const vestKort = n => String(n || '').replace(/^VSVK\s+/i, '').replace(/\s+B\.?V\.?$/i, '');
  const lees = (sleutel, standaard) => { try { const v = localStorage.getItem(sleutel); return v == null ? standaard : JSON.parse(v); } catch { return standaard; } };
  const bewaar = (sleutel, waarde) => { try { localStorage.setItem(sleutel, JSON.stringify(waarde)); } catch { /* opslag niet beschikbaar */ } };

  /* "07:30:00" → 7.5 ; TimeSpan "1.02:00:00" → 26 ; leeg → null */
  function ts(x) {
    if (x == null || x === '') return null;
    const m = /^(?:(\d+)\.)?(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(x));
    return m ? (+(m[1] || 0)) * 24 + (+m[2]) + (+m[3]) / 60 : null;
  }
  const apiTijd = h => { const m = Math.round((((h % 24) + 24) % 24) * 60); return pad(Math.floor(m / 60)) + ':' + pad(m % 60) + ':00'; };
  const absMs = (datum, uur) => { const d = parseD(datum); return d.getTime() + uur * 36e5; };

  /* ---------- toestand ---------- */
  const POOL_TABS = ['medewerkers', 'materieel', 'materiaal', 'voorraad', 'ploegen'];
  const poolKeuze = k => POOL_TABS.includes(k) ? k : 'medewerkers';
  const ui = { sleepKlus: null,
    datum: vandaag(), nacht: false, week: false, compact: !!lees('vsvk-pb-compact', false), zoom: lees('vsvk-pb-zoom', 56),
    toon: 'alle', dicht: {}, max: null, uitleg: false, pool: poolKeuze(lees('vsvk-pb-pool', 'medewerkers')), mensen: lees('vsvk-pb-mensen', 'alles'), q: '', sel: null, snel: null, loading: false, fout: '', busy: false,
    plEdit: null, plDel: null, pn: null, oc: null, drawer: null, vest: null
  };
  const data = { memos: [], memoFout: '', klussen: [], orders: new Map(), mw: [], mat: [], voorraad: [], alleVoorraad: [], vestigingen: [], mijnVest: null, alleKlussen: [], alleMw: [], alleMat: [], nietDeclarabel: new Set(), types: [], klanten: [], artikelen: [], inhuur: [], ihPool: [], ploegen: [], ploegFout: '', van: '', tot: '', afw: null, cert: null, afwLijst: [], matInfo: new Map() };
  let ctx = null, loadSeq = 0, toastTimer = null, drag = null, hoverT = null, gekoppeld = null, refsKlaar = null, recalcTimer = null;

  const PBA = () => ui.nacht ? 12 : 0, PBE = () => ui.nacht ? 36 : 30, PBN = () => PBE() - PBA();
  const HW = () => ui.zoom, LN = () => ui.compact ? 34 : 46, MLN = () => ui.compact ? 24 : 32;
  const inVenster = k => !ui.nacht || ((+k.start || 0) + (+k.duur || 0) > 12 + 1e-9);

  function toast(tekst, slecht) {
    let node = document.getElementById('pb-toast');
    if (!node) { node = document.createElement('div'); node.id = 'pb-toast'; node.className = 'board-toast'; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite'); document.body.append(node); }
    node.textContent = tekst; node.className = 'board-toast show' + (slecht ? ' bad' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { node.className = 'board-toast'; }, 4500);
  }
  // 403 van de API: de werkopdracht hoort niet bij jouw vestiging of heeft nog geen vestiging.
  function geenRechtTekst(order) {
    if (order && !order.vestigingId)
      return 'Geen rechten: deze werkopdracht heeft nog geen vestiging. Laat iemand met directierechten een vestiging toekennen; daarna kun je hem wijzigen.';
    if (order)
      return 'Geen rechten: deze werkopdracht hoort bij een andere vestiging dan die van jou. Je kunt hem bekijken, maar niet wijzigen.';
    return 'Geen rechten: deze werkopdracht hoort bij een andere vestiging dan die van jou, of heeft nog geen vestiging. Je kunt hem bekijken, maar niet wijzigen.';
  }
  function foutTekst(error, standaard, order) {
    if (error && error.status === 403) return geenRechtTekst(order);
    return standaard + ': ' + error.message;
  }

  /* ---------- gegevens → klussen ---------- */
  const mwNamen = new Map(); // id → naam uit de inzetten (bijv. specifiek gekozen iemand van een andere vestiging)
  /* eigen vervoer: wie met zijn eigen auto rijdt (standaard gaat iedereen mee met VSVK), met de kilometers heen en terug samen */
  const AUTO_SVG = '<svg class="auto" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 17v-5l2.5-6h13L21 12v5zM3 12h18"/><circle cx="7.5" cy="17.5" r="2" fill="currentColor"/><circle cx="16.5" cy="17.5" r="2" fill="currentColor"/></svg>';
  const kmTxt = km => km == null || km === '' ? 'km nog invullen' : km + ' km';
  function eigenVervoerTag(k, mwId) {
    const ev = k.ev || {}, wie = Object.keys(ev); if (!wie.length) return '';
    if (mwId in ev) return `<span class="evtag" title="${esc('Eigen vervoer · ' + kmTxt(ev[mwId]))}">${AUTO_SVG}${ev[mwId] == null ? '? km' : ev[mwId] + ' km'}</span>`;
    if (!['_none', '_ovz'].includes(mwId)) return '';
    return `<span class="evtag" title="${esc('Met eigen vervoer: ' + wie.map(w => bedienerNaam(w) + ' (' + kmTxt(ev[w]) + ')').join(', '))}">${AUTO_SVG}${wie.length}</span>`;
  }
  function maakKlussen(orders) {
    const out = [];
    for (const order of orders) {
      for (const job of order.klussen || []) {
        const datum = job.datum || job.startDatum;
        if (!datum) continue;
        const aanw = ts(job.startTijd) ?? ts(order.startOpLocatie) ?? 7;
        let eind = ts(job.eindTijd) ?? ts(order.eindOpLocatie) ?? aanw + 8;
        if (eind <= aanw) eind += 24;
        const rh = ts(job.reisHeen) || 0, rt = ts(job.reisTerug) || 0;
        const k = {
          id: job.id, werkId: order.id, order, job, datum, klantId: order.klantId, klant: order.klant || '', kleur: order.kleur || '#ff4e02',
          titel: order.korteWerkomschrijving || order.omschrijving || job.omschrijving || '', start: aanw - rh, duur: eind + rt - (aanw - rh), rh, rt,
          aanwezig: aanw, eindLoc: eind, medewerkers: [], tijden: {}, ev: {}, inhuur: [], materieel: [], pins: new Map(),
          nodig: som((job.behoeften || []).filter(n => (n.soort || 'mens') === 'mens')) || +job.benodigdeMedewerkers || 0,
          nodigMat: som((job.behoeften || []).filter(n => n.soort && n.soort !== 'mens')),
          bonnen: 0, vrij: !!job.zonderTijd
        };
        for (const inzet of job.inzetten || []) {
          if (inzet.datum && inzet.datum !== datum) continue;
          if (inzet.werkbon) k.bonnen++;
          if (inzet.eigenVervoer) k.ev[inzet.medewerkerId || 'ext:' + inzet.inhuurmedewerkerId] = inzet.eigenVervoerKm ?? null;
          if (inzet.behoefte && (inzet.medewerkerId || inzet.inhuurmedewerkerId)) k.pins.set(inzet.medewerkerId ? 'mw:' + inzet.medewerkerId : 'ext:' + inzet.inhuurmedewerkerId, inzet.behoefte);
          if (inzet.medewerkerId) {
            if (!k.medewerkers.includes(inzet.medewerkerId)) k.medewerkers.push(inzet.medewerkerId);
            if (inzet.medewerker) mwNamen.set(inzet.medewerkerId, inzet.medewerker); // naam ook als hij niet in de medewerkerslijst staat
            const a = ts(inzet.startTijd), e = ts(inzet.eindTijd);
            if (a != null && e != null && (Math.abs(a - aanw) > .01 || Math.abs((e <= a ? e + 24 : e) - eind) > .01)) {
              const ee = e <= a ? e + 24 : e; k.tijden[inzet.medewerkerId] = { start: a - rh, duur: ee + rt - (a - rh) };
            }
          } else if (inzet.inhuurmedewerkerId) {
            k.inhuur.push({ id: inzet.inhuurmedewerkerId, naam: inzet.inhuurmedewerker || 'Inhuur', lev: inzet.leverancier || '', rol: inzet.functie || '' });
            const a = ts(inzet.startTijd), e = ts(inzet.eindTijd);
            if (a != null && e != null && (Math.abs(a - aanw) > .01 || Math.abs((e <= a ? e + 24 : e) - eind) > .01)) {
              const ee = e <= a ? e + 24 : e; k.tijden['ext:' + inzet.inhuurmedewerkerId] = { start: a - rh, duur: ee + rt - (a - rh) };
            }
          }
        }
        for (const m of job.materieelInzetten || []) if ((!m.datum || m.datum === datum) && m.behoefte) k.pins.set('mat:' + m.materieelId, m.behoefte);
        for (const m of job.materieelInzetten || []) if (!m.datum || m.datum === datum) k.materieel.push({ id: m.materieelId, naam: ((data.alleMat || []).find(t => t.id === m.materieelId) || {}).naam || matWeergave({ naam: m.materieel, kenteken: m.kenteken, zoeknaam: m.zoeknaam }) || 'Materieel', mw: m.medewerkerId || (m.inhuurmedewerkerId ? 'ext:' + m.inhuurmedewerkerId : '') });
        out.push(k);
      }
    }
    return out;
  }

  /* ---------- magazijnlijst: wat moet er vandaag en morgen klaarstaan ---------- */
  /* klussen → per dag het totaal per artikel en per materieelstuk, plus per klus wat erbij hoort.
     Materiaal staat op de werkopdracht: per dag telt elke werkopdracht één keer mee. */
  function magazijnLijst(klussen, dagen) {
    const artNaam = x => (data.artikelen.find(a => a.id === x.artikelId) || {}).naam || x.omschrijving || 'Materiaal';
    const artEh = x => (data.artikelen.find(a => a.id === x.artikelId) || {}).eenheid || x.eenheid || '';
    const opNaam = (a, b) => String(a.naam).localeCompare(String(b.naam), 'nl');
    return dagen.map(datum => {
      const ks = klussen.filter(k => k.datum === datum).sort((a, b) => a.start - b.start || String(a.klant).localeCompare(String(b.klant), 'nl'));
      const materiaal = new Map(), materieel = new Map(), gehad = new Set();
      const perKlus = ks.map(k => {
        const eigen = gehad.has(k.werkId) ? [] : (k.order.materialen || []).filter(x => +x.aantal > 0 || x.artikelId || x.omschrijving);
        gehad.add(k.werkId);
        for (const x of eigen) {
          const sleutel = x.artikelId || 'vrij:' + String(x.omschrijving || '').toLowerCase();
          if (!materiaal.has(sleutel)) materiaal.set(sleutel, { naam: artNaam(x), eenheid: artEh(x), aantal: 0 });
          materiaal.get(sleutel).aantal += +x.aantal || 0;
        }
        for (const t of k.materieel) {
          if (!materieel.has(t.id)) materieel.set(t.id, { naam: t.naam, klussen: [] });
          materieel.get(t.id).klussen.push(k.klant);
        }
        return { klant: k.klant, nummer: k.order.nummer || '', tijd: tijd(((k.start % 24) + 24) % 24), kop: kopVan(k),
          materieel: k.materieel.map(t => t.naam), materiaal: eigen.map(x => ({ naam: artNaam(x), eenheid: artEh(x), aantal: +x.aantal || 0 })) };
      }).filter(r => r.materieel.length || r.materiaal.length);
      return { datum, materiaal: [...materiaal.values()].sort(opNaam), materieel: [...materieel.values()].sort(opNaam), perKlus };
    });
  }
  function magazijnHTML(lijst) {
    const n = v => String(Math.round(v * 100) / 100).replace('.', ',');
    const dagHTML = d => `<section class="magdag"><h3>${esc(d.datum === vandaag() ? 'Vandaag' : 'Morgen')} · ${esc(datumKort(d.datum))}</h3>
      ${!d.materiaal.length && !d.materieel.length ? '<p class="hint">Niets nodig.</p>' : `<div class="magtot">
        <div><h4>Materiaal</h4>${d.materiaal.length ? `<table class="list"><tbody>${d.materiaal.map(x => `<tr><td>${esc(x.naam)}</td><td class="num r">${n(x.aantal)} ${esc(x.eenheid)}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">Geen materiaal.</p>'}</div>
        <div><h4>Materieel</h4>${d.materieel.length ? `<table class="list"><tbody>${d.materieel.map(x => `<tr><td>${esc(x.naam)}</td><td class="hint">${esc(x.klussen.join(', '))}</td></tr>`).join('')}</tbody></table>` : '<p class="hint">Geen materieel.</p>'}</div>
      </div>
      <h4>Per klus</h4><table class="list"><thead><tr><th>Vertrek</th><th>Klant</th><th>Materieel</th><th>Materiaal</th></tr></thead><tbody>${d.perKlus.map(r => `<tr><td class="num">${esc(r.tijd)}</td><td><b>${esc(r.klant)}</b>${r.nummer ? ` <span class="num">${esc(r.nummer)}</span>` : ''}${r.kop ? `<br><small>${esc(r.kop)}</small>` : ''}</td><td>${r.materieel.map(esc).join('<br>') || '—'}</td><td>${r.materiaal.map(x => `${n(x.aantal)} ${esc(x.eenheid)} ${esc(x.naam)}`).join('<br>') || '—'}</td></tr>`).join('')}</tbody></table>`}
    </section>`;
    const v = vestKeuze(), vest = v && v !== 'alle' ? (data.vestigingen.find(x => x.id === v) || {}).naam : '';
    return `<div class="maglijst" role="dialog" aria-label="Magazijnlijst"><div class="magkop"><h2>Magazijnlijst${vest ? ' · ' + esc(vest) : ''}</h2><div class="row"><button class="btn sm" data-act="magprint">Afdrukken</button><button class="btn ghost sm" data-act="magsluit" aria-label="Sluiten">✕</button></div></div>
      ${lijst.map(dagHTML).join('')}</div>`;
  }
  async function openMagazijn() {
    const van = vandaag(), tot = addDays(van, 1);
    try {
      const orders = await ctx.request('/api/planning/planbord?from=' + van + '&to=' + tot);
      const v = vestKeuze(), perVest = v && v !== 'alle' && data.vestigingen.some(x => x.id === v);
      const ks = maakKlussen(orders || []).filter(k => !perVest || !k.order.vestigingId || k.order.vestigingId === v);
      sluitMagazijn();
      const laag = document.createElement('div'); laag.className = 'maglaag'; laag.dataset.maglaag = '1';
      laag.innerHTML = magazijnHTML(magazijnLijst(ks, [van, tot]));
      ctx.container.appendChild(laag);
    } catch (reason) { toast('Magazijnlijst laden mislukt: ' + (reason.message || reason), true); }
  }
  function sluitMagazijn() { ctx && ctx.container.querySelectorAll('[data-maglaag]').forEach(x => x.remove()); }

  const mwNaam = id => (data.mw.find(m => m.id === id) || {}).naam || (data.alleMw || []).find(m => m.id === id)?.naam || mwNamen.get(id) || 'Onbekend';
  const ihNamen = new Map(); // namen van inhuur in ploegen, ook als die niet (meer) in de inhuurlijst staan
  const ihNaam = id => (data.ihPool.find(x => x.id === id) || {}).naam || ihNamen.get(id) || 'Inhuur';
  /* Bediener van een materieelstuk: eigen medewerker (id) of inhuur ('ext:' + id) */
  const isExt = v => String(v || '').startsWith('ext:');
  const bedienerNaam = v => isExt(v) ? ihNaam(String(v).slice(4)) : mwNaam(v);
  function bedienerZet(item, v) {
    item.medewerkerId = v && !isExt(v) ? v : null;
    item.inhuurmedewerkerId = isExt(v) ? String(v).slice(4) : null;
  }
  const bedienerVan = item => item.medewerkerId || (item.inhuurmedewerkerId ? 'ext:' + item.inhuurmedewerkerId : '');
  /* Mensenlijst op het planbord: drie schakelaars die je los aan- en uitzet.
     - Loondienst: eigen medewerkers (user_information) plus inhuurmedewerkers met contract_type 'loondienst';
     - ZZP: inhuurmedewerkers met contract_type 'zzp';
     - Extern inhuur: bureaus, staat standaard uit omdat die niet in de dagelijkse planning horen.
     De keuze wordt bewaard als 'loondienst,zzp'. Oude bewaarde keuzes: 'intern' = loondienst, 'zzp' = zzp,
     'externinhuur' = extern; 'planbaar', 'alles', 'extern' (was zzp + extern samen) en onbekend = loondienst + zzp.
     Staat iemand zowel bij de medewerkers als als loondienst-inhuur (zelfde naam), dan telt alleen de medewerker.
     intern = medewerkers, extern = de inhuurmedewerkers die in de keuze vallen. */
  const MENS_SOORTEN = [['loondienst', 'Loondienst'], ['zzp', 'ZZP'], ['extern', 'Extern inhuur']];
  const MENS_KORT = { loondienst: 'Loondienst', zzp: 'ZZP', extern: 'Extern' };
  const POOL_ICOON = {
    medewerkers: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.2c2.8.3 5 2.6 5 5.8"/>',
    materieel: '<path d="M3 17h13v-5l-3-4H3z"/><path d="M16 12h3l2 3v2h-5"/><circle cx="7" cy="18" r="1.8"/><circle cx="17.5" cy="18" r="1.8"/>',
    materiaal: '<path d="M4 8l8-4 8 4-8 4z"/><path d="M4 8v8l8 4 8-4V8"/><path d="M12 12v8"/>',
    voorraad: '<rect x="4" y="4" width="16" height="16"/><path d="M8 9h8M8 13h8M8 17h5"/>',
    ploegen: '<circle cx="7" cy="9" r="2.5"/><circle cx="17" cy="9" r="2.5"/><circle cx="12" cy="7" r="2.5"/><path d="M2.5 19c.5-3 2.3-5 4.5-5M21.5 19c-.5-3-2.3-5-4.5-5M7 20c0-3 2.2-5.5 5-5.5s5 2.5 5 5.5"/>'
  };
  const MENS_STANDAARD = ['loondienst', 'zzp'];
  function mensenSelectie(waarde) {
    const t = String(waarde ?? '').trim();
    const oud = { intern: ['loondienst'], loondienst: ['loondienst'], zzp: ['zzp'], externinhuur: ['extern'] };
    if (oud[t]) return oud[t].slice();
    if (t === '-') return [];
    if (!t.includes(',')) return MENS_STANDAARD.slice(); // planbaar, alles, extern (oud) en onbekend
    const delen = t.split(',').map(x => x.trim());
    return MENS_SOORTEN.map(([k]) => k).filter(k => delen.includes(k));
  }
  // bewaarvorm: altijd met komma ('zzp,'), zodat hij niet verward wordt met een oude enkele keuze; niets = '-'
  const mensenWaarde = sel => sel.length ? MENS_SOORTEN.map(([k]) => k).filter(k => sel.includes(k)).join(',') + ',' : '-';
  const contractVan = x => !x ? 'extern' : x.contract === 'loondienst' || x.contract === 'zzp' ? x.contract : 'extern';
  const isLoondienst = x => contractVan(x) === 'loondienst';
  const naamSleutel = x => String((x && x.naam) || '').trim().toLocaleLowerCase('nl');
  function mensenPool(soort, mw, inhuur) {
    const wil = mensenSelectie(soort), mws = (mw || []).slice().sort(byName), namen = new Set(mws.map(naamSleutel));
    return {
      intern: wil.includes('loondienst') ? mws : [],
      extern: (inhuur || []).filter(x => wil.includes(contractVan(x)) && !(isLoondienst(x) && (namen.has(naamSleutel(x)) || (data.nietDeclarabel || new Set()).has(naamSleutel(x))))).sort(byName)
    };
  }
  /* Volgorde: eerst loondienst (medewerkers en inhuur in loondienst door elkaar, op naam), dan zzp, dan extern; elk op naam. */
  function mensenVolgorde(mw, inhuur) {
    const opNaam = (a, b) => byName(a.x, b.x), ih = inhuur || [];
    const loon = [...(mw || []).map(x => ({ soort: 'mw', x })), ...ih.filter(isLoondienst).map(x => ({ soort: 'ih', x }))].sort(opNaam);
    const groep = c => ih.filter(x => contractVan(x) === c).map(x => ({ soort: 'ih', x })).sort(opNaam);
    return [...loon, ...groep('zzp'), ...groep('extern')];
  }
  const ihCode = x => isLoondienst(x) ? '' : contractVan(x) === 'zzp' ? 'ZZP' : 'INH';
  /* label op een kaartje van iemand uit de inhuur: ZZP of INH (extern); loondienst krijgt de greep van eigen personeel */
  const ihGrip = id => ihCode((data.ihPool || []).find(x => x.id === id)) || '⋮⋮';
  /* Inhuurregels op het bord: de actieve inhuurlijst plus wie al op een klus staat (ook als die niet meer actief is) */
  function inhuurRijen(ihPool, klussen) {
    const map = new Map((ihPool || []).map(x => [x.id, x]));
    (klussen || []).forEach(k => (k.inhuur || []).forEach(x => { if (!map.has(x.id)) map.set(x.id, { id: x.id, naam: x.naam || 'Inhuur', functie: x.rol || '', lev: x.lev || '' }); }));
    return [...map.values()].sort((a, b) => String(a.naam).localeCompare(String(b.naam), 'nl'));
  }
  /* Ingehuurde kracht op een klus: inzet met inhuurmedewerkerId; '' = gelukt, anders de reden */
  function inhuurInzet(job, k, ihId, lijn = null) {
    job.inzetten = job.inzetten || [];
    const datum = job.datum || k.datum;
    if (job.inzetten.some(x => x.inhuurmedewerkerId === ihId && (!x.datum || x.datum === datum))) return ihNaam(ihId) + ' staat al op deze klus.';
    job.inzetten.push({ datum, medewerkerId: null, inhuurmedewerkerId: ihId, startTijd: job.startTijd, eindTijd: job.eindTijd, werkbon: null, behoefte: lijn || null });
    return '';
  }
  /* Iets dat al op de klus staat naar een ander vak (behoefteregel) verplaatsen; '' = gelukt */
  function zetVak(job, k, soort, id, lijn) {
    const datum = job.datum || k.datum, opDag = x => !x.datum || x.datum === datum;
    const rij = soort === 'mat' ? (job.materieelInzetten || []).find(x => x.materieelId === id && opDag(x))
      : (job.inzetten || []).find(x => (soort === 'ih' ? x.inhuurmedewerkerId : x.medewerkerId) === id && opDag(x));
    if (!rij) return 'Deze inzet bestaat niet meer.';
    rij.behoefte = lijn || null;
    return '';
  }
  const matNaam = id => { const m = data.mat.find(x => x.id === id); return m ? m.naam : (data.klussen.flatMap(k => k.materieel).find(x => x.id === id) || {}).naam || 'Materieel'; };
  const dagKlussen = d => data.klussen.filter(k => k.datum === d);
  const dagStukken = d => {
    const p = addDays(d, -1);
    return [...dagKlussen(d), ...data.klussen.filter(k => k.datum === p && k.start + k.duur > 24 + 1e-9).map(k => ({ ...k, start: k.start - 24, _vervolg: true, _base: k }))].sort((a, b) => a.start - b.start);
  };
  const conflictStukken = d => [...dagStukken(d), ...data.klussen
    .filter(k => k.datum === addDays(d, -1) && k.start + k.duur <= 24 + 1e-9 && Object.values(k.tijden).some(t => t.start + t.duur > 24 + 1e-9))
    .map(k => ({ ...k, start: k.start - 24, _vervolg: true, _base: k }))];
  // hoofdklus op het bord: van de vroegste begintijd tot de laatste eindtijd van de medewerkers (de klustijd zelf blijft in _hoofd)
  const kHoofd = k => {
    if (k._vervolg) return k;
    let a = k.start, e = k.start + k.duur;
    for (const m of k.medewerkers) { const o = (k.tijden || {})[m]; if (o) { a = Math.min(a, o.start); e = Math.max(e, o.start + o.duur); } }
    return a < k.start - 1e-9 || e > k.start + k.duur + 1e-9 ? { ...k, start: a, duur: e - a, _hoofd: { start: k.start, eind: k.start + k.duur } } : k;
  };
  const kVoor = (k, m) => { const o = (k.tijden || {})[m]; if (!o) return k; const sh = k._vervolg ? -24 : 0; return { ...k, start: o.start + sh, duur: o.duur, _eigen: true }; };
  const overlap = (a, b) => a.start < b.start + b.duur - 1e-9 && b.start < a.start + a.duur - 1e-9;
  const overlapOpDag = (a, b) => Math.max(a.start, b.start, 0) < Math.min(a.start + a.duur, b.start + b.duur, 24) - 1e-9;
  /* Klus zonder vaste tijd (k.vrij): gepland op de dag, dus nooit een tijdconflict voor mensen. Materieel botst alleen als het
     die dag bij iemand anders staat. raakt = de gewone tijdvergelijking voor klussen met een tijd. */
  const mensBotst = (a, b, raakt) => !a.vrij && !b.vrij && raakt(a, b);
  function matBotst(a, b, id, raakt) {
    if (!a.vrij && !b.vrij) return raakt(a, b);
    if (a.datum !== b.datum) return false;
    const bij = k => (k.materieel.find(x => x.id === id) || {}).mw || '';
    return !!bij(a) && !!bij(b) && bij(a) !== bij(b);
  }
  const ZONDER_TIJD = 'zonder vaste tijd';
  /* tijden van een klus als tekst (vertrek–terug); zonder vaste tijd de geschatte duur */
  const klusTijd = k => k.vrij ? ZONDER_TIJD + ' (± ' + uren(k.duur) + ' u)' : tijd(((k.start % 24) + 24) % 24) + '–' + tijdD(k.start + k.duur);
  function lanes(items) {
    const s = items.slice().sort((a, b) => a.start - b.start || b.duur - a.duur), ends = [], map = new Map();
    for (const j of s) { let i = ends.findIndex(e => e <= j.start + 1e-9); if (i < 0) { i = ends.length; ends.push(0); } ends[i] = j.start + j.duur; map.set(j.id, i); }
    return { map, n: Math.max(1, ends.length) };
  }
  /* Behoefteregels zoals in het prototype: per regel mensen (functie · vaardigheid) en per regel materieel
   * (gevraagd stuk of categorie). Eerst wie precies past; daarna vult wie er bewust op staat maar niet precies
   * past een open plek (afw = met waarschuwing). Inhuur vult een regel met dezelfde functie. */
  const lijnNaam = l => [l.rol || (l.skill ? '' : 'Medewerker'), l.skill].filter(Boolean).join(' · ') + (l.opm ? ' (' + l.opm + ')' : '');
  const matLijnNaam = l => {
    const t = l.materieelId && data.mat.find(x => x.id === l.materieelId);
    const cat = l.materieelCategorieId && (data.types.find(x => x.id === l.materieelCategorieId) || {}).naam;
    return (t ? [t.code, t.naam].filter(Boolean).join(' ') : (l.rol || cat || 'Materieel')) + (l.opm ? ' (' + l.opm + ')' : '');
  };
  const gelijk = (a, b) => String(a || '').toLocaleLowerCase('nl') === String(b || '').toLocaleLowerCase('nl');
  /* Sleutel van een behoefteregel (gelijk aan RegelSleutel in de API): zo onthoudt een inzet op welk vak hij bewust is gezet */
  const regelSleutel = l => [!l.soort || l.soort === 'mens' ? 'mens' : 'materieel', String(l.rol || '').trim().toLowerCase(), String(l.skill || '').trim().toLowerCase(),
    l.materieelId || '', l.materieelGroepId || '', l.materieelCategorieId || ''].join('|') + (l.medewerkerId ? '|mw:' + l.medewerkerId : l.inhuurmedewerkerId ? '|ext:' + l.inhuurmedewerkerId : '');
  function mwPast(id, l, datum) {
    if (l.medewerkerId) return l.medewerkerId === id; // Specifiek maken: alleen deze medewerker (ook als hij niet in de lijst staat)
    if (l.inhuurmedewerkerId) return false; // specifiek een inhuurmedewerker gevraagd
    const m = data.mw.find(x => x.id === id); if (!m) return false;
    return (!l.rol || gelijk(l.rol, m.functie)) && (!l.skill || (m.skills || []).some(s => gelijk(s.naam, l.skill) && (!s.geldigTot || s.geldigTot >= datum)));
  }
  /* Inhuur: past alleen als de gevraagde functie in zijn functies (inhuurmedewerker_functies) staat; vaardigheden kennen we niet */
  const ihFuncties = id => ((data.ihPool || []).find(x => x.id === id) || {}).functies || [];
  function ihPast(id, l) {
    if (l.inhuurmedewerkerId) return l.inhuurmedewerkerId === id; // Specifiek maken: alleen deze inhuurmedewerker
    return !l.medewerkerId && (!l.rol || ihFuncties(id).some(f => gelijk(f, l.rol))) && !l.skill;
  }
  function matPast(id, l) {
    const t = data.mat.find(x => x.id === id); if (!t) return false;
    if (l.materieelId) return l.materieelId === id;
    if (l.materieelCategorieId) return l.materieelCategorieId === t.categorieId;
    if (l.materieelGroepId) return l.materieelGroepId === t.groepId;
    return !l.rol || gelijk(l.rol, t.type);
  }
  /* Waarom iemand of iets niet precies bij de regel past (zelfde tekst als het klusvenster). */
  function redenMw(id, l, datum) {
    if (String(id).startsWith('ext:')) {
      const fs = ihFuncties(String(id).slice(4)), r = [];
      if (l.rol && !fs.some(f => gelijk(f, l.rol))) r.push(fs.length ? 'functies ' + fs.join(', ') + ', gevraagd: ' + l.rol : 'geen functies bekend (inhuur), gevraagd: ' + l.rol);
      if (l.skill) r.push(l.skill + ' niet bekend (inhuur)');
      return r.join('; ') || 'past niet precies';
    }
    const m = data.mw.find(x => x.id === id), r = [];
    if (!m) return 'past niet precies';
    if (l.rol && !gelijk(l.rol, m.functie)) r.push(m.functie ? 'functie ' + m.functie + ', gevraagd: ' + l.rol : 'geen functie ingevuld, gevraagd: ' + l.rol);
    if (l.skill) { const s = (m.skills || []).find(x => gelijk(x.naam, l.skill)); if (!s) r.push('geen ' + l.skill); else if (s.geldigTot && s.geldigTot < datum) r.push(l.skill + ' verlopen op ' + datumKort(s.geldigTot)); }
    return r.join('; ') || 'past niet precies';
  }
  function redenMat(id, l) {
    const t = data.mat.find(x => x.id === id), cat = t && t.categorieId && (data.types.find(x => x.id === t.categorieId) || {}).naam;
    if (l.materieelId) return 'ander stuk dan gevraagd: ' + matLijnNaam(l);
    return cat ? 'categorie ' + cat + ', gevraagd: ' + matLijnNaam(l) : 'geen categorie ingevuld, gevraagd: ' + matLijnNaam(l);
  }
  /* klus bewust zonder mensen (0/0) maar met materieel, bv. alleen verhuur: hoeft niet bij Te plannen */
  const zonderPloeg = (k, v) => !v.nodig && !!(v.nodigMat || (k.materieel && k.materieel.length));
  function vulling(k) {
    const behoeften = (k.job && k.job.behoeften) || [];
    let mensen = behoeften.filter(n => (n.soort || 'mens') === 'mens');
    const mats = behoeften.filter(n => n.soort && n.soort !== 'mens');
    if (!mensen.length && k.nodig) mensen = [{ aantal: k.nodig, soort: 'mens' }];
    const aantal = l => +l.aantal || 0, spec = l => (l.skill ? 1 : 0) + (l.rol ? 1 : 0);
    const used = new Set(), mres = mensen.map(line => ({ line, ids: [], afw: [] }));
    const pins = k.pins || new Map(), sleutels = new Set(behoeften.map(regelSleutel));
    const pinVan = id => pins.get(String(id).startsWith('ext:') ? id : 'mw:' + id);
    const elders = (pin, x) => !!pin && sleutels.has(pin) && pin !== regelSleutel(x.line);
    const mensPast = (id, l) => String(id).startsWith('ext:') ? ihPast(String(id).slice(4), l) : mwPast(id, l, k.datum);
    const alleMensen = [...k.medewerkers, ...k.inhuur.map(ih => 'ext:' + ih.id)];
    // eerst wie bewust op een vak is gezet: die komt in dat vak, met aanduiding als de functie niet past
    mres.forEach(x => {
      for (const id of alleMensen) { if (x.ids.length >= aantal(x.line)) break; if (used.has(id) || pinVan(id) !== regelSleutel(x.line)) continue; x.ids.push(id); if (!mensPast(id, x.line)) x.afw.push(id); used.add(id); }
    });
    mres.slice().sort((a, b) => spec(b.line) - spec(a.line)).forEach(x => {
      for (const id of k.medewerkers) { if (x.ids.length >= aantal(x.line)) break; if (used.has(id) || elders(pinVan(id), x)) continue; if (mwPast(id, x.line, k.datum)) { x.ids.push(id); used.add(id); } }
    });
    // inhuur met de gevraagde functie (inhuurmedewerker_functies) is een volledige match
    mres.slice().sort((a, b) => spec(b.line) - spec(a.line)).forEach(x => {
      for (const ih of k.inhuur) { const id = 'ext:' + ih.id; if (x.ids.length >= aantal(x.line)) break; if (used.has(id) || elders(pinVan(id), x)) continue; if (ihPast(ih.id, x.line)) { x.ids.push(id); used.add(id); } }
    });
    // wie daarna nog op de klus staat vult een open plek, met aanduiding dat de functie niet past
    mres.forEach(x => {
      for (const id of alleMensen) { if (x.ids.length >= aantal(x.line)) break; if (used.has(id)) continue; x.ids.push(id); x.afw.push(id); used.add(id); }
    });
    const usedT = new Set(), tres = mats.map(line => ({ line, ids: [], afw: [] }));
    // stukken waar al een medewerker aan hangt eerst toewijzen: wat nog los staat (meestal het laatst gesleepte) wordt de overcapaciteit
    const matVolg = k.materieel.filter(y => y.mw).concat(k.materieel.filter(y => !y.mw));
    tres.forEach(x => {
      for (const y of matVolg) { if (x.ids.length >= aantal(x.line)) break; if (usedT.has(y.id) || pins.get('mat:' + y.id) !== regelSleutel(x.line)) continue; x.ids.push(y.id); if (!matPast(y.id, x.line)) x.afw.push(y.id); usedT.add(y.id); }
    });
    tres.slice().sort((a, b) => (b.line.materieelId ? 2 : 0) + (b.line.materieelCategorieId || b.line.rol ? 1 : 0) - (a.line.materieelId ? 2 : 0) - (a.line.materieelCategorieId || a.line.rol ? 1 : 0)).forEach(x => {
      for (const y of matVolg) { if (x.ids.length >= aantal(x.line)) break; if (usedT.has(y.id) || elders(pins.get('mat:' + y.id), x)) continue; if (matPast(y.id, x.line)) { x.ids.push(y.id); usedT.add(y.id); } }
    });
    tres.forEach(x => {
      for (const y of matVolg) { if (x.ids.length >= aantal(x.line)) break; if (usedT.has(y.id)) continue; x.ids.push(y.id); x.afw.push(y.id); usedT.add(y.id); }
    });
    const nodig = mres.reduce((s, x) => s + aantal(x.line), 0), nodigMat = tres.reduce((s, x) => s + aantal(x.line), 0);
    const open = mres.reduce((s, x) => s + Math.max(0, aantal(x.line) - x.ids.length), 0), openMat = tres.reduce((s, x) => s + Math.max(0, aantal(x.line) - x.ids.length), 0);
    // meer ingepland dan gevraagd (overcapaciteit): wie/wat aan geen enkele behoefteregel hangt
    const extraIds = k.medewerkers.filter(id => !used.has(id)), extraMatIds = k.materieel.map(y => y.id).filter(id => !usedT.has(id));
    const extra = (nodig ? extraIds.length : 0), extraMat = (nodigMat ? extraMatIds.length : 0);
    const uit = { nodig, open, nodigMat, openMat, extra, extraMat, gepland: nodig - open + extra, geplandMat: nodigMat - openMat + extraMat };
    Object.defineProperties(uit, { extraIds: { value: nodig ? extraIds : [] }, extraMatIds: { value: nodigMat ? extraMatIds : [] }, mensen: { value: mres }, materieel: { value: tres }, afwijkend: { value: mres.reduce((s, x) => s + x.afw.length, 0) + tres.reduce((s, x) => s + x.afw.length, 0) } });
    return uit;
  }
  /* Wat er nog open staat, per regel: "2× Grondwerker · VCA", "1× Graafmachine". */
  function nogNodig(v) {
    return [...v.mensen.filter(x => +x.line.aantal > x.ids.length).map(x => (+x.line.aantal - x.ids.length) + '× ' + lijnNaam(x.line)),
      ...v.materieel.filter(x => +x.line.aantal > x.ids.length).map(x => (+x.line.aantal - x.ids.length) + '× ' + matLijnNaam(x.line))];
  }
  function vensterTijden({ datum, aanwezig, reisHeen, reisTerug, werk }) {
    const heen = Math.max(0, +reisHeen || 0) / 60, terug = Math.max(0, +reisTerug || 0) / 60;
    const vertrek = (+aanwezig || 0) - heen;
    const vorigeDag = vertrek < 0;
    const start = vorigeDag ? vertrek + 24 : vertrek;
    return {
      datum: vorigeDag ? addDays(datum, -1) : datum,
      vertrek: start,
      start,
      duur: Math.min(30, heen + Math.max(.25, +werk || 0) + terug)
    };
  }
  function bezettingPerBehoefte(behoeften, resources) {
    const regels = (behoeften || []).map(behoefte => ({
      soort: behoefte.soort === 'materieel' || behoefte.soort === 'mat' ? 'materieel' : 'mens',
      behoefte, gevuld: [], open: Math.max(0, +behoefte.aantal || 0)
    }));
    const gebruikt = new Set();
    const past = (regel, resource) => {
      const soort = resource.soort === 'materieel' || resource.soort === 'mat' ? 'materieel' : 'mens';
      if (soort !== regel.soort) return false;
      if (soort === 'mens') {
        if (regel.behoefte.medewerkerId) return regel.behoefte.medewerkerId === resource.id;
        if (regel.behoefte.inhuurmedewerkerId) return resource.id === regel.behoefte.inhuurmedewerkerId || resource.id === 'ext:' + regel.behoefte.inhuurmedewerkerId;
        return (!regel.behoefte.rol || regel.behoefte.rol.toLocaleLowerCase() === String(resource.functie || '').toLocaleLowerCase())
          && (!regel.behoefte.skill || (resource.skills || []).some(skill =>
            String(skill).toLocaleLowerCase() === String(regel.behoefte.skill).toLocaleLowerCase()));
      }
      return (!regel.behoefte.materieelId || regel.behoefte.materieelId === resource.id)
        && (regel.behoefte.materieelCategorieId ? regel.behoefte.materieelCategorieId === resource.materieelCategorieId
          : !regel.behoefte.materieelGroepId || regel.behoefte.materieelGroepId === resource.materieelGroepId);
    };
    for (const resource of resources || []) {
      const key = (resource.soort || '') + ':' + resource.id;
      if (!resource.id || gebruikt.has(key)) continue;
      const regel = regels.find(item => item.open > 0 && past(item, resource));
      if (!regel) continue;
      regel.gevuld.push({ id: resource.id, naam: resource.naam || '', pastNiet: false });
      regel.open--;
      gebruikt.add(key);
    }
    return regels;
  }
  function conflicten(d, alleenDag = false) {
    const ks = conflictStukken(d), mwC = new Set(), matC = new Set(), matPair = new Set();
    const raakt = alleenDag ? overlapOpDag : overlap;
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
      const a = ks[i], b = ks[j];
      if (a.medewerkers.some(m => b.medewerkers.includes(m) && mensBotst(kVoor(a, m), kVoor(b, m), raakt))) { mwC.add(a.id); mwC.add(b.id); }
      for (const x of a.materieel) if (b.materieel.some(y => y.id === x.id) && matBotst(a, b, x.id, raakt)) { matC.add(a.id); matC.add(b.id); matPair.add(x.id); }
    }
    return { mwC, matC, matPair };
  }
  function dagcheck(d) {
    const klussen = dagKlussen(d), stukken = conflictStukken(d), conflicts = conflicten(d, true);
    const groepen = [
      { key: 'bezetting', titel: 'Open plekken', items: [] },
      { key: 'conflicten', titel: 'Dubbele boekingen', items: [] },
      { key: 'bediener', titel: 'Materieel zonder gekoppelde medewerker', items: [] },
      { key: 'werkbonnen', titel: 'Werkbonnen om te controleren', items: [] }
    ];
    const add = (groep, k, tekst) => groep.items.push({ werkId: k.werkId, klusId: (k._base || k).id, tekst, opdracht: [k.order.nummer, k.klant].filter(Boolean).join(' · '), tijd: tijd(((k.aanwezig % 24) + 24) % 24) });
    for (const k of klussen) {
      const v = vulling(k);
      if (v.open || v.openMat) add(groepen[0], k, [v.open ? v.open + ' mensen open' : '', v.openMat ? v.openMat + ' materieel open' : ''].filter(Boolean).join(' · '));
      for (const mat of k.materieel.filter(item => !item.mw || !k.medewerkers.includes(item.mw)))
        add(groepen[2], k, mat.naam + ' heeft geen gekoppelde ingeplande medewerker');
      if (!isOptie(k)) for (const inzet of k.job.inzetten || []) {
        if (inzet.datum && inzet.datum !== d) continue;
        if (!inzet.medewerkerId && !inzet.inhuurmedewerkerId) continue;
        const bon = inzet.werkbon;
        const probleem = !bon ? 'Werkbon ontbreekt'
          : bon.gewijzigdNaUitgifte ? 'Werkbon gewijzigd na uitgifte'
          : ['niet_geprint', 'aangemaakt'].includes(bon.status) ? 'Werkbon nog niet uitgereikt'
          : bon.status === 'vervallen' ? 'Werkbon vervallen'
          : !['uitgereikt', 'retour', 'binnen', 'verwerkt'].includes(bon.status) ? 'Werkbonstatus onbekend' : '';
        if (probleem) add(groepen[3], k, probleem + ' · ' + (inzet.medewerker || inzet.inhuurmedewerker || 'ingeplande medewerker'));
      }
    }
    for (const k of stukken) {
      const problemen = [conflicts.mwC.has(k.id) ? 'Medewerker dubbel geboekt' : '', conflicts.matC.has(k.id) ? 'Materieel dubbel geboekt' : ''].filter(Boolean);
      if (problemen.length) add(groepen[1], k, problemen.join(' · '));
    }
    return { klussen: klussen.length, groepen };
  }
  function klusStatus(k) {
    if (k.order && k.order.achteraf) return 'gepland'; // werkbon achteraf (spoed): bewust in het verleden, blijft planbaar
    if (k.vrij) return k.datum < vandaag() ? 'voorbij' : 'gepland'; // de hele dag nog te wijzigen
    const st = absMs(k.datum, k.start), e = st + (+k.duur || 0) * 36e5, n = Date.now();
    return n >= e ? 'voorbij' : n >= st ? 'bezig' : 'gepland';
  }
  const isOptie = k => !!(k.order && k.order.isOptie);
  const optieTekst = k => 'Optie voor ' + k.klant + (k.order.optieReden ? ' · ' + k.order.optieReden : '') + (k.order.optieTot ? ' · geldig t/m ' + datumKort(k.order.optieTot) : '');
  const optieVerlopen = k => !!(k.order && k.order.isOptie && k.order.optieTot && k.order.optieTot < vandaag());
  const dienstK = k => { const v = ((k.aanwezig % 24) + 24) % 24; return (v >= 18 || v < 6) && k.eindLoc - k.aanwezig > 0 && (k.eindLoc > 24 || v >= 18 || v < 6) ? 'nacht' : 'dag'; };
  const kopVan = k => k.titel;
  /* ---------- afwezigheid, 1-op-1 als het prototype ---------- */
  const AFW_KLEUR = { 'Verlof': 'afw-verlof', 'Ziek': 'danger', 'Cursus': 'k4', 'Bijzonder verlof': 'afw-bijzonder', 'Vrije dag / ATV': 'k7', 'Onderhoud': 'afw-onderhoud', 'Reparatie': 'afw-reparatie', 'Verhuurd': 'afw-verhuurd', 'Keuring': 'afw-keuring' };
  const afwKleur = t => AFW_KLEUR[t] || 'k8';
  function afwInterval(a, d) {
    if (!(a.van <= d && (a.tot || a.van) >= d)) return null;
    if (a.hele !== false) return [0, 24];
    const st = +a.start || 0, e = +a.eind; return [st, e > st ? e : 24];
  }
  /* id = medewerker, materieel of inhuurmedewerker (ook als 'ext:<id>') */
  const afwOp = (id, d) => { const w = String(id || '').startsWith('ext:') ? String(id).slice(4) : id; return data.afwLijst.filter(a => a.wie === w && afwInterval(a, d)); };
  /* de hele dag afwezig (ziek, vakantie): zonder klus die dag niet als rij op het planbord */
  const heelAfwezig = (id, d) => afwOp(id, d).some(a => a.hele !== false);
  function afwBands(id, d) {
    return afwOp(id, d).map(a => { const [st, e] = afwInterval(a, d); return `<div class="afwband" style="left:${st * HW()}px;width:${(e - st) * HW()}px;--kc:var(--${afwKleur(a.type)})"><span>${esc(a.type)}${a.opm ? ' · ' + esc(a.opm) : ''}</span></div>`; }).join('');
  }
  const SIGNAAL_DAGEN = 60;
  function certStatus(dt, ref) { if (!dt) return 'geen'; ref = ref || vandaag(); if (dt < ref) return 'verlopen'; if (dt <= addDays(ref, SIGNAAL_DAGEN)) return 'binnenkort'; return 'ok'; }
  function certSig(m, ref) {
    let st = null; const txt = [];
    (m.skills || []).forEach(s => { if (!s.geldigTot) return; const c = certStatus(s.geldigTot, ref); if (c === 'verlopen') { st = 'verlopen'; txt.push(s.naam + ' verlopen op ' + datumKort(s.geldigTot)); } else if (c === 'binnenkort') { if (!st) st = 'binnenkort'; txt.push(s.naam + ' verloopt ' + datumKort(s.geldigTot)); } });
    return st ? { st, txt: txt.join(', ') } : null;
  }
  function keurSig(t, ref) {
    const kt = (data.matInfo.get(t.id) || {}).keuringTot; if (!kt) return null;
    const c = certStatus(kt, ref);
    return c === 'verlopen' ? { st: c, txt: 'Keuring verlopen op ' + datumKort(kt) } : c === 'binnenkort' ? { st: c, txt: 'Keuring verloopt ' + datumKort(kt) } : null;
  }
  function mwStand(m, d) {
    const ks = dagKlussen(d).filter(k => k.medewerkers.includes(m.id)), u = ks.reduce((s, k) => s + kVoor(k, m.id).duur, 0), af = afwOp(m.id, d)[0];
    if (af) return { cls: 'st-afw', txt: 'Afwezig · ' + af.type + (af.hele === false ? ' ' + tijd(+af.start || 0) + '–' + tijd(+af.eind || 24) : ''), u: 0 };
    if (!u) return { cls: 'st-besch', txt: 'Beschikbaar', u: 0 };
    return { cls: 'st-gepland', txt: 'Gepland: ' + ks.map(k => kVoor(k, m.id)).sort((a, b) => a.start - b.start).map(klusTijd).join(', '), u };
  }
  /* categorie van een materieelstuk (bijv. Graafmachine), voor de tekst 'Graafmachine · Beschikbaar' */
  /* naam van een stuk op het planbord (slepen, snelkaart, blokken): kenteken voorop; zonder kenteken de zoeknaam (bijv. 'BW035 - Bakwagen') */
  function matWeergave(m) {
    const naam = String(m.naam || '').trim(), ken = String(m.kenteken || '').trim(), zoek = String(m.zoeknaam || '').trim();
    const voor = ken && ken !== naam ? ken : !ken && zoek && zoek !== naam ? zoek : '';
    return voor ? voor + ' - ' + naam : naam;
  }
  /* materieelkaartje in de lijst links: kenteken, zoeknaam eronder, omschrijving groen (beschikbaar) of rood (niet) */
  function matKaart(t, st) {
    const ken = String(t.kenteken || '').trim(), zoek = String(t.zoeknaam || '').trim(), oms = String(t.omschrijving || t.naam || '').trim();
    const titel = ken || zoek || oms || 'Materieel';
    return { titel, zoek: zoek && zoek !== titel ? zoek : '', beschr: oms && oms !== titel ? oms : '', vrij: st.cls === 'st-besch' };
  }
  const matCat = t => ((data.types || []).find(x => x.id === t.categorieId) || {}).naam || t.type || '';
  function matStand(t, d) {
    const used = dagKlussen(d).filter(k => k.materieel.some(x => x.id === t.id)), af = afwOp(t.id, d)[0];
    if (af) return { cls: 'st-afw', txt: 'Niet beschikbaar · ' + af.type };
    return used.length ? { cls: 'st-gepland', txt: 'In gebruik: ' + used.map(klusTijd).join(', ') } : { cls: 'st-besch', txt: 'Beschikbaar' };
  }

  /* ---------- laden ---------- */
  async function laadRefs() {
    if (refsKlaar) return refsKlaar;
    refsKlaar = (async () => {
      const [form, mw, arbeid, bord] = await Promise.all([
        ctx.request('/api/planning/werkopdrachten/form-referenties'),
        ctx.request('/api/planning/medewerkers?alle=true').catch(() => []),
        ctx.request('/api/planning/tarieven').catch(() => null),
        ctx.request('/api/planning/planbord/referenties').catch(() => null)
      ]);
      data.ihZicht = data.ihPool = ((bord && bord.inhuurmedewerkers) || []).map(x => ({ id: x.id, naam: x.naam || 'Inhuur', functie: x.functie || '', lev: x.leverancier || '', contract: x.contractType || 'extern', vestigingId: x.vestigingId || null,
        telefoon: x.telefoon || null, telLev: !!x.telefoonVanLeverancier, functies: x.functies || [] })).sort(byName);
      // functies uit Lijsten › Arbeid (actief); zonder rechten daarop de functies uit de referenties
      data.arbeid = [...new Set((arbeid ? arbeid.filter(t => t.actief !== false).map(t => t.functie) : (form.functies || [])).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'nl'));
      data.klanten = form.klanten || []; data.types = form.materieelTypes || []; data.artikelen = form.artikelen || [];
      data.vestigingen = (form.vestigingen || []).slice().sort((a, b) => String(a.naam).localeCompare(String(b.naam), 'nl'));
      try { const mij = await ctx.request('/api/planning/rechten/mij'); data.mijnVest = mij && mij.vestigingId || null; } catch { data.mijnVest = null; }
      data.alleMat = data.mat = (form.materieel || []).map(m => ({ id: m.id, omschrijving: m.naam, naam: matWeergave(m), kenteken: m.kenteken || '', zoeknaam: m.zoeknaam || '', groepId: m.groepId, categorieId: m.categorieId, standplaatsId: m.standplaatsId || null, type: (data.types.find(t => t.id === m.categorieId) || {}).naam || '', code: '' }));
      // eigen medewerker op niet declarabel: ook zijn inhuurrij in loondienst (zelfde naam) niet op het planbord
      data.nietDeclarabel = new Set((mw || []).filter(m => m.actief !== false && m.opPlanbord === false).map(naamSleutel));
      data.alleMw = data.mw = (mw || []).filter(m => m.actief !== false && m.opPlanbord !== false).map(m => ({ id: m.id, naam: m.naam || 'Medewerker', functie: m.functie || '', vestiging: m.vestiging || '', telefoon: m.telefoon || '', skills: (m.skills || []).map(x => ({ naam: x.naam, geldigTot: x.geldigTot || null })) })).sort(byName);
    })().catch(error => { refsKlaar = null; throw error; });
    return refsKlaar;
  }

  async function laad() {
    const seq = ++loadSeq, eind = window.VsvkLoading?.begin?.() || (() => {});
    ui.loading = true; ui.fout = '';
    render();
    try {
      const van = ui.week ? addDays(maandag(ui.datum), -1) : addDays(ui.datum, -1), tot = ui.week ? addDays(maandag(ui.datum), 6) : addDays(ui.datum, 1);
      const [orders, ploegen, voorraad] = await Promise.all([
        ctx.request('/api/planning/planbord?from=' + van + '&to=' + tot),
        ctx.request('/api/planning/ploegen').catch(() => null),
        ctx.request('/api/planning/planbord/werkvoorraad').catch(() => []),
        laadRefs(),
        laadTeam(),
        laadBeschikbaarheid(van, tot),
        laadMemos()
      ]);
      if (seq !== loadSeq) return;
      data.van = van; data.tot = tot;
      data.orders = new Map((orders || []).map(o => [o.id, o]));
      data.alleKlussen = maakKlussen(orders || []);
      data.alleVoorraad = voorraad || [];
      pasVestigingToe();
      if (ploegen) { data.ploegen = ploegen.map(ploegIn); data.ploegFout = ''; } else data.ploegFout = 'De ploegen konden niet geladen worden.';
    } catch (error) {
      if (seq === loadSeq) ui.fout = 'Planbord laden mislukt: ' + error.message;
    } finally { if (seq === loadSeq) ui.loading = false; eind(); }
    if (seq === loadSeq) render();
  }

  /* ---------- vestiging: standaard die van de gebruiker; andere vestiging of alle vestigingen te kiezen ---------- */
  // de vestiging kies je in de header (geldt voor de hele site); zonder header de eigen vestiging
  const vestKeuze = () => window.VsvkVestiging && window.VsvkVestiging.lijst().length ? window.VsvkVestiging.get() : (ui.vest || data.mijnVest || 'alle');
  const geenRecht = () => ctx && ctx.andereVest && ctx.basisEdit ? 'Je bekijkt een andere vestiging. Kies je eigen vestiging om te wijzigen.' : 'Je hebt geen rechten om de planning te wijzigen.';
  function pasVestigingToe() {
    const v = vestKeuze();
    // een andere vestiging dan de eigen (of alle vestigingen) is alleen te bekijken
    if (ctx) { if (ctx.basisEdit === undefined) ctx.basisEdit = ctx.canEdit; ctx.canEdit = ctx.basisEdit && (!data.mijnVest || v === data.mijnVest); ctx.andereVest = !!data.mijnVest && v !== data.mijnVest; }
    if (v === 'alle' || !data.vestigingen.some(x => x.id === v)) { data.klussen = data.alleKlussen; data.mw = data.alleMw; data.ihZicht = data.ihPool; data.mat = data.alleMat; data.voorraad = data.alleVoorraad; return; }
    data.voorraad = data.alleVoorraad.filter(o => !o.vestigingId || o.vestigingId === v);
    const naam = String((data.vestigingen.find(x => x.id === v) || {}).naam || '').trim().toLowerCase();
    // werkopdrachten zonder vestiging horen nergens bij: die zijn op elke vestiging te zien
    // opdrachten: van de gekozen vestiging én van je eigen vestiging (en zonder vestiging), zodat je bij een andere
    // vestiging ook je eigen opdrachten blijft zien naast hun mensen en materieel
    data.klussen = data.alleKlussen.filter(k => k.order && (k.order.vestigingId === v || !k.order.vestigingId || (data.mijnVest && k.order.vestigingId === data.mijnVest)));
    // ook wie/wat van een andere vestiging op een klus van deze vestiging staat, blijft zichtbaar; alleen klussen van
    // de gekozen vestiging tellen hier, niet je eigen opdrachten die er voor het overzicht bij staan
    const vanHier = data.klussen.filter(k => k.order && k.order.vestigingId === v);
    const mwOpKlus = new Set(vanHier.flatMap(k => (k.job.inzetten || []).map(i => i.medewerkerId).filter(Boolean)));
    const matOpKlus = new Set(vanHier.flatMap(k => (k.job.materieelInzetten || []).map(i => i.materieelId).filter(Boolean)));
    data.mw = data.alleMw.filter(m => String(m.vestiging || '').trim().toLowerCase() === naam || mwOpKlus.has(m.id));
    // inhuur zonder vestiging is overal te zien; wie op een klus van deze vestiging staat ook
    const ihOpKlus = new Set(vanHier.flatMap(k => (k.job.inzetten || []).map(i => i.inhuurmedewerkerId).filter(Boolean)));
    data.ihZicht = data.ihPool.filter(x => !x.vestigingId || x.vestigingId === v || ihOpKlus.has(x.id));
    data.mat = data.alleMat.filter(t => t.standplaatsId === v || matOpKlus.has(t.id));
  }
  function vestKeuzeHTML() {
    // de keuzelijst zit in de header; hier alleen de melding als je een andere vestiging bekijkt
    return ctx && ctx.andereVest && ctx.basisEdit ? '<span class="pastchip" title="Wijzigen kan alleen op je eigen vestiging. Kies je eigen vestiging rechtsboven.">Andere vestiging · alleen bekijken</span>' : '';
  }

  /* ---------- memo's per plandag (1-op-1 prototype): open memo's blijven staan tot ze zijn afgevinkt ---------- */
  async function laadMemos() {
    const v = vestKeuze(), q = '/api/planning/planbord/memos?datum=' + ui.datum + (v && v !== 'alle' ? '&vestigingId=' + encodeURIComponent(v) : '');
    try { data.memos = await ctx.request(q) || []; data.memoFout = ''; } catch (error) { data.memos = []; data.memoFout = error.status === 403 ? 'Geen rechten om memo’s te zien.' : 'Memo’s laden mislukt.'; }
  }
  function memoKnopHTML(d) {
    const n = data.memos.filter(m => !m.klaar && m.datum === d).length, laat = data.memos.filter(m => !m.klaar && m.datum < d && d === vandaag()).length;
    return `<button type="button" class="memoknop ${n || laat ? 'heeft' : ''}" id="memoknop" data-act="memo" aria-expanded="${!!ui.memoOpen}" title="Aantekeningen voor deze dag">📝 Memo <b>${n}</b>${laat ? `<i title="${laat} open van eerdere dagen">+${laat}</i>` : ''}</button>`;
  }
  function memoRijHTML(m) {
    const eerder = !m.klaar && m.datum < ui.datum, kan = ctx.canEdit;
    return `<label class="mpm ${m.klaar ? 'klaar' : ''} ${eerder ? 'laat' : ''}"><input type="checkbox" data-mpaf="${esc(m.id)}" ${m.klaar ? 'checked' : ''} ${kan ? '' : 'disabled'} aria-label="${m.klaar ? 'Weer openzetten' : 'Niet meer van toepassing'}"><span class="mptx">${esc(m.tekst)}<small>${[eerder ? 'van ' + datumKort(m.datum) : '', m.werkopdrachtNummer || '', m.aangemaaktDoor || '', m.klaar && m.klaarDoor ? 'afgevinkt door ' + m.klaarDoor : ''].filter(Boolean).map(esc).join(' · ')}</small></span>${kan ? `<button type="button" class="mpx" data-mpdel="${esc(m.id)}" aria-label="Verwijderen" title="Verwijderen">✕</button>` : '<span></span>'}</label>`;
  }
  function memoPaneelHTML() {
    if (!ui.memoOpen) return '<aside id="memopaneel" aria-label="Memo" hidden></aside>';
    const open = data.memos.filter(m => !m.klaar && m.datum <= ui.datum).sort((a, b) => a.datum.localeCompare(b.datum) || String(a.aangemaaktOp).localeCompare(String(b.aangemaaktOp)));
    const klaar = data.memos.filter(m => m.klaar && m.datum === ui.datum);
    return `<aside id="memopaneel" aria-label="Memo"><div class="mpkop"><b>📝 Memo <span>${esc(dagVol(ui.datum))}</span></b><button type="button" class="btn ghost sm" data-act="memo" aria-label="Sluiten">✕</button></div>
      ${ctx.canEdit ? `<div class="mpnieuw"><input id="mp_tekst" autocomplete="off" maxlength="1000" placeholder="Opmerking typen…" aria-label="Nieuwe opmerking" value="${esc(ui.memoConcept || '')}"><button type="button" class="btn sm" data-act="memoplus">+ Toevoegen</button></div>` : ''}
      <div class="mplijst" id="mp_lijst">${data.memoFout ? `<div class="mpleeg">${esc(data.memoFout)}</div>` : open.length ? open.map(memoRijHTML).join('') : '<div class="mpleeg">Geen openstaande opmerkingen.</div>'}
      ${klaar.length ? `<details class="mpklaar" ${ui.memoKlaarOpen ? 'open' : ''}><summary>Afgevinkt (${klaar.length})</summary>${klaar.map(memoRijHTML).join('')}</details>` : ''}</div></aside>`;
  }
  function memoPlaats() {
    const mp = ctx.container.querySelector('#memopaneel'), bar = ctx.container.querySelector('.pbar'); if (!mp || mp.hidden || !bar) return;
    const top = Math.max(8, bar.getBoundingClientRect().bottom + 6); mp.style.top = top + 'px'; mp.style.maxHeight = `calc(100vh - ${Math.round(top) + 12}px)`;
  }
  async function memoToevoegen() {
    const inp = ctx.container.querySelector('#mp_tekst'), t = (inp && inp.value || '').trim(); if (!t) { if (inp) inp.focus(); return; }
    if (!ctx.canEdit) return toast(geenRecht(), true);
    const v = vestKeuze();
    try {
      await ctx.request('/api/planning/planbord/memos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ datum: ui.datum, tekst: t, vestigingId: v && v !== 'alle' ? v : null }) });
      ui.memoConcept = ''; await laadMemos(); render(); const n = ctx.container.querySelector('#mp_tekst'); if (n) n.focus();
    } catch (error) { toast('Memo opslaan mislukt: ' + error.message, true); }
  }
  async function memoWijzig(id, verander) {
    const m = data.memos.find(x => x.id === id); if (!m) return;
    if (!ctx.canEdit) { toast(geenRecht(), true); render(); return; }
    try { await verander(m); }
    catch (error) { toast(error.status === 412 ? 'Deze memo is intussen door iemand anders gewijzigd. De lijst is ververst.' : 'Memo bijwerken mislukt: ' + error.message, true); }
    await laadMemos(); render();
  }

  // Afwezigheid (ziek, verlof, onderhoud …) en materieelgegevens voor de uitgeblokte rijen en de hoverkaarten.
  async function laadBeschikbaarheid(van, tot) {
    const res = await ctx.request('/api/planning/planbord/beschikbaarheid?from=' + van + '&to=' + tot).catch(() => null);
    data.afwLijst = res ? (res.afwezigheden || []).map(a => ({ id: a.id, soort: a.soort, wie: a.wie, type: a.type, van: a.van, tot: a.tot || a.van, hele: a.hele !== false, start: a.start, eind: a.eind, opm: a.opmerking || '' })) : [];
    data.matInfo = new Map(res ? (res.materieel || []).map(t => [t.id, t]) : []);
    data.vrijSlepen = !!(res && res.vrijSlepen);
  }
  /* Slepen óp een klus mag alleen als die klus bewust open is gezet (knop in de klus), tenzij de instelling 'Altijd vrij op klussen slepen' aan staat. */
  const sleepDicht = id => !data.vrijSlepen && ui.sleepKlus !== id;
  const SLEEP_DICHT = 'Zet de klus eerst open voor slepen: klik op het slotje van de klus';
  const slotIcoon = open => `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10"/><path d="${open ? 'M8 11V7a4 4 0 017.6-1.7' : 'M8 11V7a4 4 0 018 0v4'}"/></svg>`;
  /* slotje op het klusblok: zet deze klus open voor slepen en opent de klus; sluiten van de klus zet hem weer dicht */
  const slotHTML = k => !data.vrijSlepen && ctx && ctx.canEdit && klusStatus(k) !== 'voorbij'
    ? `<button type="button" class="kslot" data-slot="1" data-act="sleepslot" data-id="${esc(k.id)}" aria-pressed="${ui.sleepKlus === k.id}" aria-label="${ui.sleepKlus === k.id ? 'Klus staat open voor slepen' : 'Klus openzetten voor slepen'}: ${esc(k.klant)}">${slotIcoon(ui.sleepKlus === k.id)}</button>` : '';
  function sleepOpenZet(id) {
    ui.sleepKlus = ui.sleepKlus === id ? null : id;
    if (!ctx || !ctx.container) return;
    ctx.container.querySelectorAll('.blok.sleepopen').forEach(b => b.classList.remove('sleepopen'));
    if (ui.sleepKlus) ctx.container.querySelectorAll(`.blok[data-drag="blok"][data-id="${CSS.escape(ui.sleepKlus)}"]`).forEach(b => b.classList.add('sleepopen'));
    ctx.container.querySelectorAll('.blok [data-slot]').forEach(b => { const open = b.dataset.id === ui.sleepKlus; b.setAttribute('aria-pressed', String(open)); b.innerHTML = slotIcoon(open); });
  }

  /* ---------- wijzigen via de werkopdracht (If-Match, geen automatische herhaling) ---------- */
  async function wijzig(orderId, verander, melding, letOp = false) {
    if (!ctx.canEdit) return false;
    /* Losgelaten terwijl de vorige koppeling nog wordt opgeslagen: even wachten in plaats van stil overslaan.
       verander() werkt daarna op de nieuwste werkopdracht. Knoppen wachten niet (een dubbelklik telt één keer). */
    if (ui.busy && !ui.vanSleep) return false;
    while (ui.busy) await new Promise(klaar => setTimeout(klaar, 50));
    ui.busy = true;
    let order = null;
    try {
      order = await ctx.request('/api/planning/werkopdrachten/' + orderId);
      const bonnen = () => (order.klussen || []).flatMap(j => (j.inzetten || []).map(i => i.werkbon).filter(Boolean)), voor = bonnen();
      const probleem = verander(order);
      if (probleem) { toast(probleem, true); return false; }
      /* wie van de klus gaat, neemt zijn werkbon mee: een open bon vervalt (en dat zeggen we), een ingeleverde bon houdt hem op de klus */
      const na = new Set(bonnen().map(w => w.nummer)), weg = voor.filter(w => !na.has(w.nummer) && w.status !== 'vervallen');
      const binnen = weg.find(w => !['aangemaakt', 'uitgereikt'].includes(w.status));
      if (binnen) { toast('Werkbon ' + binnen.nummer + ' is al binnen. Deze persoon kan daarom niet meer van de klus.', true); return false; }
      await ctx.request('/api/planning/werkopdrachten/' + orderId, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': order.eTag }, body: JSON.stringify(window.VsvkPlanBoard.writeValue(order, true))
      });
      if (melding) toast(melding + (weg.length ? ' ' + (weg.length === 1 ? 'Werkbon ' : 'Werkbonnen ') + weg.map(w => w.nummer).join(', ') + (weg.length === 1 ? ' is' : ' zijn') + ' vervallen.' : ''), letOp || weg.some(w => w.status === 'uitgereikt'));
      return true;
    } catch (error) {
      toast(error.status === 412 ? 'De werkopdracht is intussen door iemand anders gewijzigd. Het bord is ververst; probeer het opnieuw.' : foutTekst(error, 'Opslaan mislukt', order), true);
      return false;
    } finally { ui.busy = false; await laad(); }
  }
  const jobIn = (order, id) => (order.klussen || []).find(j => j.id === id);

  /* afwezig (ziek, verlof, training, onderhoud …) op die dag: niet inplannen */
  function afwezigTekst(id, d) {
    const a = afwOp(id, d)[0]; if (!a) return '';
    const mat = data.alleMat.some(t => t.id === id), reden = a.type && a.type !== 'Afwezig' ? ' (' + a.type + ')' : '';
    const ih = isExt(id) ? String(id).slice(4) : data.ihPool.some(x => x.id === id) && !data.mw.some(m => m.id === id) ? id : null;
    return (mat ? matNaam(id) + ' is niet beschikbaar' : (ih ? ihNaam(ih) : mwNaam(id)) + ' is afwezig') + reden + ' en kan niet worden ingepland.';
  }
  const staatOp = (job, k, id) => (job.inzetten || []).some(x => (isExt(id) ? 'ext:' + x.inhuurmedewerkerId : x.medewerkerId) === id && (!x.datum || x.datum === k.datum));
  function plaatsMens(k, mwId, lijn = null) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    if (afwezigTekst(mwId, k.datum)) return toast(afwezigTekst(mwId, k.datum), true);
    if (k.medewerkers.includes(mwId)) return toast(mwNaam(mwId) + ' staat al op deze klus.', true);
    const naam = mwNaam(mwId);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      job.inzetten = job.inzetten || [];
      if (staatOp(job, k, mwId)) return naam + ' staat al op deze klus.';
      job.inzetten.push({ datum: job.datum || k.datum, medewerkerId: mwId, inhuurmedewerkerId: null, startTijd: job.startTijd, eindTijd: job.eindTijd, werkbon: null, behoefte: lijn || null });
      return '';
    }, naam + ' ingepland bij ' + k.klant + '.');
  }
  function plaatsInhuur(k, ihId, lijn = null) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    if (k.inhuur.some(x => x.id === ihId)) return toast(ihNaam(ihId) + ' staat al op deze klus.', true);
    if (afwezigTekst('ext:' + ihId, k.datum)) return toast(afwezigTekst('ext:' + ihId, k.datum), true);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      return inhuurInzet(job, k, ihId, lijn);
    }, ihNaam(ihId) + ' (inhuur) ingepland bij ' + k.klant + '.');
  }
  function verplaatsNaarVak(k, soort, id, lijn, vak) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    const naam = soort === 'mat' ? matNaam(id) : soort === 'ih' ? ihNaam(id) : mwNaam(id);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      return zetVak(job, k, soort, id, lijn);
    }, naam + ' staat nu bij ' + vak + '.');
  }
  function plaatsMat(k, matId, mwId, lijn = null) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    if (afwezigTekst(matId, k.datum)) return toast(afwezigTekst(matId, k.datum), true);
    if (k.materieel.some(x => x.id === matId)) return toast(matNaam(matId) + ' staat al op deze klus.', true);
    const naam = matNaam(matId);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      if ((job.materieelInzetten || []).some(x => x.materieelId === matId && (!x.datum || x.datum === k.datum))) return naam + ' staat al op deze klus.';
      const bediener = mwId && k.medewerkers.includes(mwId) ? mwId : null;
      (job.materieelInzetten = job.materieelInzetten || []).push({ datum: job.datum || k.datum, materieelId: matId, medewerkerId: bediener, behoefte: lijn || null });
      return '';
    }, naam + ' gekoppeld aan ' + k.klant + (mwId && k.medewerkers.includes(mwId) ? ' · bediener ' + mwNaam(mwId) : '') + '.');
  }
  function plaatsMateriaal(k, artId) {
    const art = data.artikelen.find(a => a.id === artId); if (!art) return;
    return wijzig(k.werkId, order => {
      order.materialen = order.materialen || [];
      // op het planbord gesleept = extra op deze klus (werkbon: Extra meegenomen materialen), los van wat bij Wie & wat nodig gepland is
      const bestaand = order.materialen.find(m => m.extra && m.klusId === k.id && m.artikelId === artId);
      if (bestaand) bestaand.aantal = (+bestaand.aantal || 0) + 1; else order.materialen.push({ aantal: 1, artikelId: artId, omschrijving: null, eenheid: null, extra: true, klusId: k.id });
      return '';
    }, art.naam + ' toegevoegd aan ' + k.klant + '.');
  }
  function haalMens(k, mwId) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      const voor = (job.inzetten || []).length;
      job.inzetten = (job.inzetten || []).filter(x => !(x.medewerkerId === mwId && (!x.datum || x.datum === k.datum)));
      (job.materieelInzetten || []).forEach(x => { if (x.medewerkerId === mwId) x.medewerkerId = null; });
      return job.inzetten.length === voor ? 'Deze inzet bestaat niet meer.' : '';
    }, mwNaam(mwId) + ' van ' + k.klant + ' gehaald.');
  }
  /* overcapaciteit oplossen: de behoefte van de klus met één ophogen voor de gekozen functie (Arbeid) of soort materieel,
     en wie/wat erop gesleept is op de klus zetten als die er nog niet op stond */
  function behoefteErbij(k, soort, waarde, resId) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    if (afwezigTekst(resId, k.datum)) return toast(afwezigTekst(resId, k.datum), true);
    const typeNaam = soort === 'mat' ? ((data.types.find(x => x.id === waarde) || {}).naam || '') : '';
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      const b = job.behoeften = (job.behoeften || []).map(n => ({ ...n }));
      if (soort === 'mens') {
        if (!b.some(n => (n.soort || 'mens') === 'mens') && +job.benodigdeMedewerkers > 0) b.push({ aantal: +job.benodigdeMedewerkers, rol: null, skill: null, soort: 'mens' });
        const regel = b.find(n => (n.soort || 'mens') === 'mens' && gelijk(n.rol, waarde) && !n.skill);
        if (regel) regel.aantal = (+regel.aantal || 0) + 1; else b.push({ aantal: 1, rol: waarde, skill: null, soort: 'mens' });
        if (!(job.inzetten || []).some(x => x.medewerkerId === resId && (!x.datum || x.datum === k.datum)))
          (job.inzetten = job.inzetten || []).push({ datum: job.datum || k.datum, medewerkerId: resId, inhuurmedewerkerId: null, startTijd: job.startTijd, eindTijd: job.eindTijd, werkbon: null });
      } else {
        const regel = b.find(n => n.soort === 'materieel' && n.materieelCategorieId === waarde && !n.materieelId);
        if (regel) regel.aantal = (+regel.aantal || 0) + 1; else b.push({ aantal: 1, rol: typeNaam, skill: null, soort: 'materieel', materieelCategorieId: waarde });
        if (!(job.materieelInzetten || []).some(x => x.materieelId === resId && (!x.datum || x.datum === k.datum)))
          (job.materieelInzetten = job.materieelInzetten || []).push({ datum: job.datum || k.datum, materieelId: resId, medewerkerId: null });
      }
      return '';
    }, 'Overcapaciteit bevestigd: ' + (soort === 'mens' ? mwNaam(resId) + (waarde ? ' (' + waarde + ')' : '') : matNaam(resId) + (typeNaam ? ' (' + typeNaam + ')' : '')) + ' · behoefte opgehoogd.');
  }
  /* overcapaciteit materieel bevestigen: medewerker op het extra stuk slepen = koppelen + materieelbehoefte (categorie) +1, in één opslag */
  function bevestigMat(k, matId, mwId) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    if (afwezigTekst(mwId, k.datum)) return toast(afwezigTekst(mwId, k.datum), true);
    const cat = (data.alleMat.find(t => t.id === matId) || {}).categorieId || null;
    const typeNaam = (data.types.find(x => x.id === cat) || {}).naam || '';
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      const item = (job.materieelInzetten || []).find(x => x.materieelId === matId && (!x.datum || x.datum === k.datum));
      if (!item) return 'Dit materieel staat niet meer op de klus.';
      const b = job.behoeften = (job.behoeften || []).map(n => ({ ...n }));
      const regel = b.find(n => n.soort === 'materieel' && n.materieelCategorieId === cat && !n.materieelId);
      if (regel) regel.aantal = (+regel.aantal || 0) + 1; else b.push({ aantal: 1, rol: typeNaam, skill: null, soort: 'materieel', materieelCategorieId: cat });
      if (isExt(mwId)) inhuurInzet(job, k, String(mwId).slice(4));
      else if (!(job.inzetten || []).some(x => x.medewerkerId === mwId && (!x.datum || x.datum === k.datum)))
        (job.inzetten = job.inzetten || []).push({ datum: job.datum || k.datum, medewerkerId: mwId, inhuurmedewerkerId: null, startTijd: job.startTijd, eindTijd: job.eindTijd, werkbon: null });
      bedienerZet(item, mwId); return '';
    }, 'Overcapaciteit bevestigd: ' + matNaam(matId) + (typeNaam ? ' (' + typeNaam + ')' : '') + ' met ' + bedienerNaam(mwId) + ' · behoefte opgehoogd.');
  }
  /* Werkvoorraad inplannen: op de dag van het bord, zonder vaste tijd (opvulwerk). De plek waar je loslaat bepaalt alleen de
     volgorde op het bord; de geschatte uren zijn een richtlijn. Losgelaten bij een medewerker: die staat er meteen op. */
  const VOORRAAD_UREN = 2;
  const voorraadDuur = o => Math.max(.5, Math.min(16, +o.geschatteUren || VOORRAAD_UREN));
  const voorraadTijd = x => { const m = Math.min(1439, Math.max(0, Math.round(x * 60))); return pad(Math.floor(m / 60)) + ':' + pad(m % 60) + ':00'; };
  /* past de werkopdracht aan; geeft een melding terug als het niet kan */
  function voorraadOpDag(order, d, h, mwId) {
    if (!order.werkvoorraad) return 'Deze werkopdracht staat al ingepland.';
    const duur = voorraadDuur(order), start = Math.max(0, Math.min(24 - duur, h));
    let mensen = (order.behoeften || []).filter(n => +n.aantal > 0);
    const stuks = (order.materieel || []).filter(n => +n.aantal > 0);
    // zonder opgegeven behoefte: één medewerker, zodat er een klus ontstaat om op te plannen
    if (!mensen.length && !stuks.length) mensen = [{ aantal: 1, rol: null, skill: null, soort: 'mens' }];
    order.behoeften = mensen;
    const behoeften = [...mensen.map(n => ({ ...n, soort: 'mens' })), ...stuks.map(n => ({ ...n, soort: 'materieel', rol: n.rol ?? n.type ?? null }))];
    // gewerkte dagen van vóór het terugzetten blijven bij de werkopdracht; wat nog gepland stond vervalt
    const gewerkt = (order.klussen || []).filter(j => (j.datum || j.startDatum) < vandaag() || (j.inzetten || []).some(i => i.werkbon && ['retour', 'binnen', 'verwerkt'].includes(i.werkbon.status)));
    const ext = isExt(mwId), specifiek = [...new Set(stuks.map(n => n.materieelId).filter(Boolean))];
    const klus = {
      omschrijving: order.korteWerkomschrijving || order.omschrijving || 'Klus', startDatum: d, eindDatum: d, datum: d, zonderTijd: true,
      benodigdeMedewerkers: som(mensen), startTijd: voorraadTijd(start), eindTijd: voorraadTijd(start + duur), reisHeen: null, reisTerug: null,
      sorteervolgorde: gewerkt.length ? Math.max(...gewerkt.map(j => +j.sorteervolgorde || 0)) + 1 : 0, behoeften,
      inzetten: mwId ? [{ datum: d, medewerkerId: ext ? null : mwId, inhuurmedewerkerId: ext ? String(mwId).slice(4) : null, startTijd: null, eindTijd: null, werkbon: null }] : [],
      materieelInzetten: specifiek.map(id => ({ datum: d, materieelId: id, medewerkerId: mwId && !ext ? mwId : null, inhuurmedewerkerId: ext ? String(mwId).slice(4) : null,
        behoefte: regelSleutel({ ...stuks.find(n => n.materieelId === id), soort: 'materieel', rol: stuks.find(n => n.materieelId === id).rol ?? stuks.find(n => n.materieelId === id).type }) }))
    };
    order.werkvoorraad = false; order.klussen = [...gewerkt, klus]; order.startOpLocatie = klus.startTijd; order.eindOpLocatie = klus.eindTijd;
    const dagen = new Set(order.klussen.map(j => j.datum || j.startDatum)), op = [...dagen].sort(), vrij = [];
    order.startDatum = op[0]; order.eindDatum = op[op.length - 1];
    if (isWeekend(d)) order.weekendOverslaan = false;
    if (dagen.size > 1) for (let x = order.startDatum; x <= order.eindDatum; x = addDays(x, 1)) if (!dagen.has(x)) vrij.push(x);
    order.vrijeDagen = vrij;
    return '';
  }
  function planVoorraad(id, h, mwId = null) {
    const o = data.alleVoorraad.find(x => x.id === id); if (!o) return;
    const d = ui.datum; if (mwId && afwezigTekst(mwId, d)) return toast(afwezigTekst(mwId, d), true);
    return wijzig(id, order => voorraadOpDag(order, d, h, mwId),
      (o.nummer ? o.nummer + ' ' : '') + 'ingepland op ' + datumKort(d) + (mwId ? ' bij ' + bedienerNaam(mwId) : '') + ', zonder vaste tijd.');
  }
  /* medewerker uit de lijst direct op een materieelstuk van de klus: zo nodig inplannen én koppelen, in één opslag */
  function plaatsMensOpMat(k, mwId, matId) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    if (afwezigTekst(mwId, k.datum)) return toast(afwezigTekst(mwId, k.datum), true);
    if (opKlus(k, mwId)) return koppelBediener(k, matId, mwId);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      const item = (job.materieelInzetten || []).find(x => x.materieelId === matId && (!x.datum || x.datum === k.datum));
      if (!item) return 'Dit materieel staat niet meer op de klus.';
      if (staatOp(job, k, mwId)) { bedienerZet(item, mwId); return ''; } // intussen al ingepland: alleen nog koppelen
      if (isExt(mwId)) { const fout = inhuurInzet(job, k, String(mwId).slice(4)); if (fout) return fout; }
      else (job.inzetten = job.inzetten || []).push({ datum: job.datum || k.datum, medewerkerId: mwId, inhuurmedewerkerId: null, startTijd: job.startTijd, eindTijd: job.eindTijd, werkbon: null });
      bedienerZet(item, mwId); return '';
    }, bedienerNaam(mwId) + ' ingepland bij ' + k.klant + ' en gekoppeld aan ' + matNaam(matId) + '.');
  }
  const opKlus = (k, v) => isExt(v) ? k.inhuur.some(x => 'ext:' + x.id === v) : k.medewerkers.includes(v);
  function koppelBediener(k, matId, mwId) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    if (mwId && !opKlus(k, mwId)) return toast(bedienerNaam(mwId) + ' staat niet op deze klus.', true);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      const item = (job.materieelInzetten || []).find(x => x.materieelId === matId && (!x.datum || x.datum === k.datum));
      if (!item) return 'Dit materieel staat niet meer op de klus.';
      bedienerZet(item, mwId || null); return '';
    }, mwId ? bedienerNaam(mwId) + ' gekoppeld aan ' + matNaam(matId) + '.' : matNaam(matId) + ' losgekoppeld.');
  }
  /* Inhuur van een klus halen (alleen de inzet op de dag van deze klus) */
  function inhuurWeg(job, k, ihId) {
    const voor = (job.inzetten || []).length, datum = job.datum || k.datum;
    job.inzetten = (job.inzetten || []).filter(x => !(x.inhuurmedewerkerId === ihId && (!x.datum || x.datum === datum)));
    (job.materieelInzetten || []).forEach(x => { if (x.inhuurmedewerkerId === ihId) x.inhuurmedewerkerId = null; });
    return job.inzetten.length === voor ? 'Deze inzet bestaat niet meer.' : '';
  }
  function haalInhuur(k, ihId) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    const naam = (k.inhuur.find(x => x.id === ihId) || {}).naam || ihNaam(ihId);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      return inhuurWeg(job, k, ihId);
    }, naam + ' (inhuur) van ' + k.klant + ' gehaald.');
  }
  function haalMat(k, matId) {
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      job.materieelInzetten = (job.materieelInzetten || []).filter(x => !(x.materieelId === matId && (!x.datum || x.datum === k.datum)));
      return '';
    }, matNaam(matId) + ' van ' + k.klant + ' gehaald.');
  }
  function haalMateriaal(k, artId) {
    return wijzig(k.werkId, order => {
      const lijst = order.materialen || [], extra = lijst.filter(m => m.extra && m.klusId === k.id && m.artikelId === artId);
      order.materialen = extra.length ? lijst.filter(m => !extra.includes(m)) : lijst.filter(m => m.artikelId !== artId);
      return '';
    }, 'Materiaal van ' + k.klant + ' gehaald.');
  }
  function zetTijden(k, start, duur) {
    const aanw = start + k.rh, eind = start + duur - k.rt;
    if (eind <= aanw + 1e-9) return toast('De klus moet minstens een kwartier op locatie duren.', true);
    if (absMs(k.datum, aanw) < Date.now() && klusStatus(k) !== 'gepland') return toast('Deze klus is al begonnen of voorbij.', true);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      const oudA = ts(job.startTijd), oudE = ts(job.eindTijd);
      job.startTijd = apiTijd(aanw); job.eindTijd = apiTijd(eind);
      for (const i of job.inzetten || []) {
        if (i.startTijd && oudA != null && Math.abs(ts(i.startTijd) - oudA) < .01) i.startTijd = job.startTijd;
        if (i.eindTijd && oudE != null && Math.abs(ts(i.eindTijd) - oudE) < .01) i.eindTijd = job.eindTijd;
      }
      return '';
    }, k.klant + ': op locatie ' + tijd(aanw % 24) + '–' + tijdD(eind) + '.');
  }
  /* Klus zonder vaste tijd: blijft op de dag staan, maar geeft geen tijdconflict meer. De tijden blijven bewaard als richtlijn. */
  function zetZonderTijd(k, aan) {
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      job.zonderTijd = aan;
      // op een uitgereikte bon staat de oude tijd: opnieuw printen of sturen
      for (const i of job.inzetten || []) if (i.werkbon && i.werkbon.status === 'uitgereikt') i.werkbon.gewijzigdNaUitgifte = true;
      return '';
    }, k.klant + (aan ? ' staat nu zonder vaste tijd op ' + datumKort(k.datum) + '.' : ': vaste tijd ' + tijd(k.aanwezig % 24) + '–' + tijdD(k.eindLoc) + '.'));
  }
  /* eigen begin-/eindtijd van één medewerker op de klus (blok zonder reistijd = tijd op locatie); gelijk aan de klus = weer de kluswaarde */
  function zetMwTijden(k, mwId, start, eind0) {
    const aanw = start + k.rh, eind = eind0 - k.rt;
    if (eind <= aanw + 1e-9) return toast('De medewerker moet minstens een kwartier op locatie zijn.', true);
    if (eind - aanw >= 24) return toast('Een inzet kan niet langer dan 24 uur duren.', true);
    const gelijk = Math.abs(aanw - k.aanwezig) < .01 && Math.abs(eind - k.eindLoc) < .01;
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      return persoonTijd(job, k, mwId, gelijk ? job.startTijd : apiTijd(aanw), gelijk ? job.eindTijd : apiTijd(eind));
    }, bedienerNaam(mwId) + ': ' + (gelijk ? 'weer gelijk aan de klus' : 'op locatie ' + tijd(((aanw % 24) + 24) % 24) + '–' + tijdD(eind)) + '.');
  }
  /* Eigen begin- en eindtijd van één persoon (eigen medewerker of 'ext:' + inhuur) op de klus; '' = gelukt */
  function persoonTijd(job, k, id, start, eind) {
    const datum = job.datum || k.datum, ext = isExt(id), sleutel = ext ? String(id).slice(4) : id;
    const inz = (job.inzetten || []).find(i => (ext ? i.inhuurmedewerkerId : i.medewerkerId) === sleutel && (!i.datum || i.datum === datum));
    if (!inz) return bedienerNaam(id) + ' staat niet meer op deze klus.';
    inz.startTijd = start; inz.eindTijd = eind;
    return '';
  }
  function bevestigOptie(k) {
    return wijzig(k.werkId, order => { order.isOptie = false; order.optieTot = null; order.optieReden = null; return ''; }, k.order.nummer + ' is definitief.');
  }

  /* ---------- ploegen: eigen record met If-Match, geen automatische herhaling ---------- */
  const ploegVan = id => data.ploegen.find(p => p.id === id);
  /* Leden uit inhuurmedewerkers (loondienst, zzp, extern) heten op het bord 'ext:' + id; de API kent alleen het id. */
  function ploegIn(p) {
    const inhuur = new Set();
    for (const x of p.personen || []) { if (x.inhuur) { inhuur.add(x.id); ihNamen.set(x.id, x.naam); } else mwNamen.set(x.id, x.naam); }
    const sleutel = id => inhuur.has(id) ? 'ext:' + id : id;
    return { ...p, leden: (p.leden || []).map(sleutel), materieel: (p.materieel || []).map(x => ({ ...x, medewerkerId: x.medewerkerId ? sleutel(x.medewerkerId) : null })) };
  }
  const kaalId = v => isExt(v) ? String(v).slice(4) : v;
  const ploegBody = p => ({
    naam: p.naam, leden: (p.leden || []).map(kaalId),
    materieel: (p.materieel || []).map(x => ({ materieelId: x.materieelId, medewerkerId: x.medewerkerId ? kaalId(x.medewerkerId) : null }))
  });
  const opKlusIds = k => [...k.medewerkers, ...k.inhuur.map(x => 'ext:' + x.id)];
  /* Waarom een ploeglid of materieelstuk op dag d niet mee kan; '' = kan mee */
  function nietMee(id, d, mat = false) {
    if (afwOp(id, d).length) return mat ? 'niet beschikbaar' : 'afwezig';
    if (mat) return '';
    const kaal = kaalId(id), [zicht, alle] = isExt(id) ? [data.ihZicht || data.ihPool, data.ihPool] : [data.mw, data.alleMw || data.mw];
    if (zicht.some(x => x.id === kaal)) return '';
    return alle.some(x => x.id === kaal) ? 'andere vestiging' : 'niet declarabel of niet meer actief';
  }
  /* Wat er gebeurt als ploeg p op klus k valt: wie en wat erbij komt, wie er al op staat, wie niet mee kan (met reden)
     en waar je op moet letten. */
  function ploegVoorstel(p, k, dag, waaromNiet = nietMee) {
    const op = opKlusIds(k), leden = p.leden || [], al = leden.filter(m => op.includes(m)), niet = [];
    const mee = (id, mat, naam) => { const reden = waaromNiet(id, k.datum, mat); if (reden) niet.push(naam + ' (' + reden + ')'); return !reden; };
    const nieuw = leden.filter(m => !op.includes(m) && mee(m, false, bedienerNaam(m)));
    const mats = (p.materieel || []).filter(x => !k.materieel.some(y => y.id === x.materieelId) && mee(x.materieelId, true, matNaam(x.materieelId)));
    const ander = dag.filter(o => o.id !== k.id), waar = [];
    nieuw.forEach(m => { if (ander.some(o => opKlusIds(o).includes(m) && mensBotst(kVoor(o, m), k, overlap))) waar.push(bedienerNaam(m) + ' dubbel geboekt'); });
    mats.forEach(x => { if (ander.some(o => o.materieel.some(y => y.id === x.materieelId) && mensBotst(o, k, overlap))) waar.push(matNaam(x.materieelId) + ' al in gebruik'); });
    return { nieuw, al, mats, waar, niet };
  }
  async function ploegSchrijf(pad, opties, melding) {
    if (ui.busy || !ctx.canEdit) return null;
    ui.busy = true;
    try {
      const antwoord = await ctx.request(pad, opties);
      if (melding) toast(melding);
      return antwoord || true;
    } catch (error) {
      toast(error.status === 412 ? 'Deze ploeg is intussen door iemand anders gewijzigd. De ploegen zijn ververst; probeer het opnieuw.' : (error.status === 403 ? 'Geen rechten om deze ploeg op te slaan. De ploeg hoort waarschijnlijk bij een andere vestiging dan die van jou.' : 'Ploeg opslaan mislukt: ' + error.message), true);
      return null;
    } finally { ui.busy = false; await laad(); }
  }
  function ploegWijzig(id, verander, melding) {
    const p = ploegVan(id); if (!p) return toast('Deze ploeg bestaat niet meer.', true);
    const kopie = { ...p, leden: [...(p.leden || [])], materieel: (p.materieel || []).map(x => ({ ...x })) };
    const probleem = verander(kopie); if (probleem) return toast(probleem, true);
    return ploegSchrijf('/api/planning/ploegen/' + encodeURIComponent(id), {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': p.eTag }, body: JSON.stringify(ploegBody(kopie))
    }, melding);
  }
  async function ploegNieuw(p, melding) {
    const nieuw = await ploegSchrijf('/api/planning/ploegen', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ploegBody(p))
    }, melding);
    if (!nieuw || !nieuw.id) return;
    ui.pool = 'ploegen'; ui.q = ''; ui.plEdit = nieuw.id; bewaar('vsvk-pb-pool', ui.pool); render();
    const veld = ctx.container.querySelector(`[data-plnaam="${CSS.escape(nieuw.id)}"]`); if (veld) { veld.focus(); veld.select(); }
  }
  /* Popup Nieuwe ploeg: een concept in ui.pn, in hetzelfde venster als de snelkaart. Pas Ploeg bewaren schrijft naar de API.
     conceptErbij geeft een melding terug als er niets te doen is; op = het materieelstuk waarop een persoon valt. */
  function conceptErbij(c, soort, id, op = null) {
    if (soort === 'mat') {
      if (c.materieel.some(x => x.materieelId === id)) return 'zit al in deze ploeg';
      c.materieel.push({ materieelId: id, medewerkerId: null }); return '';
    }
    const stuk = op ? c.materieel.find(x => x.materieelId === op) : null;
    if (c.leden.includes(id) && (!stuk || stuk.medewerkerId === id)) return stuk ? 'bedient dit al' : 'zit al in deze ploeg';
    if (!c.leden.includes(id)) c.leden.push(id);
    if (stuk) stuk.medewerkerId = id;
    return '';
  }
  function conceptEraf(c, soort, id) {
    if (soort === 'mat') { c.materieel = c.materieel.filter(x => x.materieelId !== id); return; }
    c.leden = c.leden.filter(m => m !== id); c.materieel.forEach(x => { if (x.medewerkerId === id) x.medewerkerId = null; });
  }
  const PN_OPEN = 'Bewaar of annuleer eerst de nieuwe ploeg.';
  function openPn() {
    sluitSnel(); verbergHover(); ui.plEdit = null; ui.plDel = null; ui.skPos = null;
    ui.pn = { naam: 'Ploeg ' + (data.ploegen.length + 1), leden: [], materieel: [] };
    renderPn(); const veld = ctx.container.querySelector('#pn_naam'); if (veld) { veld.focus(); veld.select(); }
  }
  function sluitPn(vraag) {
    const c = ui.pn; if (!c) return;
    if (vraag && (c.leden.length || c.materieel.length) && !window.confirm('De nieuwe ploeg is nog niet bewaard. Toch sluiten?')) return;
    ui.pn = null; ui.skPos = null; sluitSnel(); markeerPn();
  }
  async function bewaarPn() {
    const c = ui.pn; if (!c || ui.busy) return; const naam = c.naam.trim();
    if (!naam) { toast('Een ploeg heeft een naam nodig.', true); ctx.container.querySelector('#pn_naam')?.focus(); return; }
    if (!c.leden.length && !c.materieel.length) return toast('Sleep eerst een medewerker of materieel in de ploeg.', true);
    // mislukt het opslaan, dan blijft het venster met alles erin staan
    if (!await ploegSchrijf('/api/planning/ploegen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ploegBody({ ...c, naam })) }, naam + ' bewaard.')) return;
    sluitPn(false); ui.pool = 'ploegen'; ui.q = ''; bewaar('vsvk-pb-pool', ui.pool); render();
  }
  // wie of wat al in de nieuwe ploeg zit, is groen in het planbord en in de lijst links
  function markeerPn() {
    const c = ui.pn; if (!ctx || !ctx.container) return;
    ctx.container.querySelectorAll('.rh[data-drag],.pi[data-drag]').forEach(el => {
      const { drag: soort, id } = el.dataset;
      el.classList.toggle('inploeg', !!c && (soort === 'mat' ? c.materieel.some(x => x.materieelId === id) : soort === 'mw' ? c.leden.includes(id) : soort === 'ih' && c.leden.includes('ext:' + id)));
    });
  }
  function pnHTML(c) {
    const sleep = m => isExt(m) ? `data-drag="ih" data-id="${esc(kaalId(m))}"` : `data-drag="mw" data-id="${esc(m)}"`;
    const chip = m => `<span class="mwchip ${ui.pick === m ? 'pick-on' : ''}" ${sleep(m)} data-pnchip="${esc(m)}" role="button" tabindex="0" title="${esc(bedienerNaam(m))} · sleep op een materieelstuk, of klik de naam en daarna het stuk"><i class="grip">${isExt(m) ? esc(ihGrip(kaalId(m))) : '⋮⋮'}</i><span class="mwnaam">${esc(bedienerNaam(m))}</span><button type="button" class="x" data-pnweg="mw" data-id="${esc(m)}" aria-label="${esc(bedienerNaam(m))} uit de ploeg">✕</button></span>`;
    const rij = x => { const naam = matNaam(x.materieelId), mw = x.medewerkerId; return `<div class="skrow"><span class="skmat"><b title="${esc(naam)}">${esc(naam)}</b><button type="button" class="x" data-pnweg="mat" data-id="${esc(x.materieelId)}" aria-label="${esc(naam)} uit de ploeg">✕</button></span><div class="matzone ${mw ? 'vol' : ''} ${ui.pick ? 'wacht' : ''}" data-pnzone="${esc(x.materieelId)}" role="button" tabindex="0" aria-label="Medewerker voor ${esc(naam)}">${mw ? `<span class="mwchip in" ${sleep(mw)}><span class="mwnaam" title="${esc(bedienerNaam(mw))}">${esc(bedienerNaam(mw))}</span><button type="button" class="x" data-pnlos="${esc(x.materieelId)}" aria-label="${esc(bedienerNaam(mw))} loskoppelen">✕</button></span>` : `<span class="leegz">${ui.pick ? 'klik om ' + esc(bedienerNaam(ui.pick).split(' ')[0]) + ' te koppelen' : 'sleep medewerker hierheen'}</span>`}</div></div>`; };
    return `<div class="skkop"><div class="skwie"><b>Nieuwe ploeg</b><small>Sleep namen en materieel uit het planbord hierheen</small></div><button type="button" class="btn ghost sm" data-pn="sluit" aria-label="Sluiten">✕</button></div>
      <div class="skbody">
        <label class="pnlabel" for="pn_naam">Naam van de ploeg</label><input id="pn_naam" type="text" value="${esc(c.naam)}" maxlength="200" autocomplete="off">
        <div class="sktel"><span class="${c.leden.length ? 'ok' : ''}" title="Mensen in deze ploeg">P ${c.leden.length}</span><span class="${c.materieel.length ? 'ok' : ''}" title="Materieel in deze ploeg">M ${c.materieel.length}</span></div>
        <h4>Mensen</h4><div class="skploeg">${c.leden.map(chip).join('')}<span class="skleeg mens">+ sleep een medewerker hierheen</span></div>
        <h4>Materieel en wie het bedient</h4>${c.materieel.map(rij).join('')}<span class="skleeg mat">+ sleep materieel hierheen</span>
      </div>
      <div class="skfoot"><span class="hint">Venster in de weg? Versleep de kop.</span><button type="button" class="btn sm ghost" data-pn="annuleer">Annuleren</button><button type="button" class="btn sm primary" data-pn="bewaar">Ploeg bewaren</button></div>`;
  }
  function renderPn() {
    const c = ui.pn, sk = ctx.container.querySelector('#snelkaart'); if (!c || !sk) return;
    const body = sk.querySelector('.skbody'), st = body ? body.scrollTop : 0;
    sk.classList.add('pnieuw'); sk.setAttribute('aria-label', 'Nieuwe ploeg'); sk.innerHTML = pnHTML(c); sk.hidden = !!(ui.oc || ui.drawer);
    sk.querySelector('.skbody').scrollTop = st;
    // opent midden op het scherm en blijft daarna staan: het venster verspringt niet als er iets bij komt
    const p = ui.skPos = ui.skPos || { left: (window.innerWidth - sk.offsetWidth) / 2, top: (window.innerHeight - sk.offsetHeight) / 2 };
    sk.style.left = Math.min(Math.max(8, p.left), Math.max(8, window.innerWidth - sk.offsetWidth - 8)) + 'px';
    sk.style.top = Math.max(8, Math.min(p.top, window.innerHeight - sk.offsetHeight - 8)) + 'px';
    markeerPn();
  }
  function ploegWeg(id) {
    const p = ploegVan(id); ui.plDel = null; ui.plEdit = null; if (!p) return;
    return ploegSchrijf('/api/planning/ploegen/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'If-Match': p.eTag } }, p.naam + ' verwijderd.');
  }
  function ploegVoegToe(id, soort, itemId) {
    const p = ploegVan(id); if (!p) return;
    if (soort === 'mw') {
      if ((p.leden || []).includes(itemId)) return toast(bedienerNaam(itemId) + ' zit al in ' + p.naam + '.', true);
      return ploegWijzig(id, x => { x.leden.push(itemId); return ''; }, bedienerNaam(itemId) + ' toegevoegd aan ' + p.naam + '.');
    }
    if ((p.materieel || []).some(x => x.materieelId === itemId)) return toast(matNaam(itemId) + ' zit al in ' + p.naam + '.', true);
    const bediener = (p.leden || [])[0] || null;
    return ploegWijzig(id, x => { x.materieel.push({ materieelId: itemId, medewerkerId: bediener }); return ''; },
      matNaam(itemId) + ' toegevoegd aan ' + p.naam + (bediener ? ' · bij ' + bedienerNaam(bediener) : '') + '.');
  }
  function ploegOpKlus(id, k) {
    const p = ploegVan(id); if (!p) return;
    if (klusStatus(k) === 'voorbij') return toast('Deze klus is voorbij.', true);
    const v = ploegVoorstel(p, k, dagKlussen(k.datum));
    const niet = v.niet.length ? ' · niet mee: ' + v.niet.join(', ') : '';
    if (!v.nieuw.length && !v.mats.length) return toast(v.niet.length ? 'Er kan niemand uit ' + p.naam + ' op deze klus' + niet + '.' : !(p.leden || []).length && !(p.materieel || []).length ? p.naam + ' is nog leeg.' : 'Iedereen uit ' + p.naam + ' staat al op deze klus.', true);
    const melding = p.naam + ': ' + v.nieuw.length + (v.nieuw.length === 1 ? ' persoon' : ' personen') + (v.mats.length ? ' en ' + v.mats.length + ' materieel' : '') + ' op ' + k.klant +
      (v.al.length ? ' · al op de klus: ' + v.al.map(bedienerNaam).join(', ') : '') + niet + (v.waar.length ? ' · let op: ' + v.waar.join('; ') : '') + '.';
    return wijzig(k.werkId, order => {
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      const datum = job.datum || k.datum;
      job.inzetten = job.inzetten || []; job.materieelInzetten = job.materieelInzetten || [];
      const op = new Set(job.inzetten.filter(i => !i.datum || i.datum === datum).map(bedienerVan).filter(Boolean));
      v.nieuw.forEach(m => {
        if (op.has(m)) return; op.add(m);
        if (isExt(m)) inhuurInzet(job, k, kaalId(m));
        else job.inzetten.push({ datum, medewerkerId: m, inhuurmedewerkerId: null, startTijd: job.startTijd, eindTijd: job.eindTijd, werkbon: null });
      });
      v.mats.forEach(x => {
        if (job.materieelInzetten.some(y => y.materieelId === x.materieelId && (!y.datum || y.datum === datum))) return;
        const item = { datum, materieelId: x.materieelId };
        bedienerZet(item, x.medewerkerId && op.has(x.medewerkerId) ? x.medewerkerId : null);
        job.materieelInzetten.push(item);
      });
      return '';
    }, melding, v.niet.length > 0);
  }
  function ploegVanKlus(k) {
    const leden = opKlusIds(k), naam = 'Ploeg ' + (leden[0] ? bedienerNaam(leden[0]).split(' ')[0] : k.klant);
    return ploegNieuw({ naam: naam.slice(0, 200), leden, materieel: k.materieel.map(x => ({ materieelId: x.id, medewerkerId: x.mw && leden.includes(x.mw) ? x.mw : null })) },
      naam + ' bewaard · geef de ploeg eventueel een andere naam.');
  }
  function ploegHTML(p, bezet, d) {
    const edit = ctx.canEdit && ui.plEdit === p.id, leden = p.leden || [], mats = p.materieel || [];
    const nBezig = leden.filter(m => bezet.has(m)).length, voor = m => bedienerNaam(m).split(' ')[0];
    const lid = m => `<span class="plchip ${bezet.has(m) ? 'bezet' : ''}" title="${esc(bedienerNaam(m))} · ${afwOp(m, d).length ? 'afwezig op ' + esc(datumKort(d)) : bezet.has(m) ? 'al ingepland op ' + esc(datumKort(d)) : 'beschikbaar'}"><span class="pltekst">${esc(bedienerNaam(m))}</span>${edit ? `<button type="button" data-act="plweg" data-id="${esc(p.id)}" data-m="${esc(m)}" aria-label="${esc(bedienerNaam(m))} uit de ploeg">✕</button>` : ''}</span>`;
    const mat = x => `<span class="plchip mat" title="${esc(matNaam(x.materieelId))}${x.medewerkerId ? ' · bij ' + esc(bedienerNaam(x.medewerkerId)) : ''}"><span class="pltekst">${esc(matNaam(x.materieelId))}</span>${x.medewerkerId && !edit ? ` <small>${esc(voor(x.medewerkerId))}</small>` : ''}${edit ? `<select data-plmatmw="${esc(p.id)}|${esc(x.materieelId)}" aria-label="Bediener ${esc(matNaam(x.materieelId))}"><option value="">geen</option>${leden.map(m => `<option value="${esc(m)}" ${x.medewerkerId === m ? 'selected' : ''}>${esc(voor(m))}</option>`).join('')}</select><button type="button" data-act="plmatweg" data-id="${esc(p.id)}" data-m="${esc(x.materieelId)}" aria-label="${esc(matNaam(x.materieelId))} uit de ploeg">✕</button>` : ''}</span>`;
    return `<div class="pi ploeg ${edit ? 'pledit' : ''}" data-drag="ploeg" data-id="${esc(p.id)}" data-plzone="${esc(p.id)}"><div class="plkop">${edit ? `<input class="plnaam" id="plnaam-${esc(p.id)}" data-plnaam="${esc(p.id)}" value="${esc(p.naam)}" maxlength="200" placeholder="Naam ploeg" aria-label="Naam ploeg">` : `<b>${esc(p.naam || 'Ploeg')}</b>`}<span class="plteller">${leden.length} p${mats.length ? ' · ' + mats.length + ' m' : ''}${nBezig ? ` · <em>${nBezig} al gepland</em>` : ''}</span>${ctx.canEdit ? `<button type="button" class="btn link plbew" data-act="plbew" data-id="${esc(p.id)}">${edit ? 'Klaar' : 'Wijzig'}</button>` : ''}</div>
      <div class="plleden">${leden.map(lid).join('')}${mats.map(mat).join('')}${!leden.length && !mats.length ? '<span class="hint">Leeg · sleep namen of materieel uit het planbord hierop</span>' : ''}</div>
      ${edit ? `<div class="plvoet"><span class="hint">Sleep namen of materieel uit de rijen van het planbord op deze ploeg</span><button type="button" class="btn sm ghost" data-act="pldel" data-id="${esc(p.id)}">${ui.plDel === p.id ? 'Zeker? Klik nogmaals' : 'Ploeg verwijderen'}</button></div>` : ''}</div>`;
  }

  /* ---------- blokken ---------- */
  function blokHTML(k, mwId, lane, cMw, cMat, matPair) {
    const s0 = Math.max(PBA(), k.start), w = Math.max(.5, Math.min(k.start + k.duur, PBE()) - s0), v = vulling(k);
    const mine = []; const collegas = k.medewerkers.filter(m => m !== mwId);
    const matBad = k.materieel.some(x => matPair.has(x.id));
    const kst = klusStatus(k._base || k), opt = isOptie(k), wOpt = optieVerlopen(k);
    // duur op locatie: zwart = gelijk aan de klus, oranje = eigen tijd van deze medewerker
    const vrijTxt = 'Zonder vaste tijd: gepland op de dag, geschat ' + uren(k.eindLoc - k.aanwezig) + ' u';
    const opLoc = k._hoofd ? k.eindLoc - k.aanwezig : k.duur - k.rh - k.rt, eigenTxt = k._hoofd ? 'Klus op locatie ' + tijdD(k.aanwezig) + '–' + tijdD(k.eindLoc) + ' · medewerkers ' + tijdD(k.start + k.rh) + '–' + tijdD(k.start + k.duur - k.rt) + ' (gearceerd = buiten de klustijd)' : k._eigen ? 'Eigen tijd ' + bedienerNaam(mwId) + ': ' + tijdD(k.start + k.rh) + '–' + tijdD(k.start + k.duur - k.rt) + ' (klus ' + tijdD(k.aanwezig) + '–' + tijdD(k.eindLoc) + ')' : 'Op locatie ' + tijdD(k.start + k.rh) + '–' + tijdD(k.start + k.duur - k.rt);
    const tags = `<span class="duur ${k._eigen ? 'afw' : ''}" title="${esc(k.vrij ? vrijTxt : eigenTxt)}">${k.vrij ? '± ' : ''}${uren(opLoc)} u</span>` + (dienstK(k) === 'nacht' ? '<span class="dn" title="Nachtdienst">☾</span>' : '') + eigenVervoerTag(k, mwId) +
      (v.nodig ? `<span class="${v.open || v.extra ? 'need' : 'needok'}" title="${v.extra ? 'Meer mensen dan gevraagd' : 'Mensen gepland / nodig'}">P ${v.gepland}/${v.nodig}</span>` : '') +
      (v.nodigMat ? `<span class="${v.openMat || v.extraMat ? 'need' : 'needok'}" title="${v.extraMat ? 'Meer materieel dan gevraagd' : 'Materieel gepland / nodig'}">M ${v.geplandMat}/${v.nodigMat}</span>` : '');
    const geldig = (cMw && mwId !== '_none' && k.medewerkers.includes(mwId)) || matBad;
    const smal = w * HW() < 290; // te smal voor naam en labels naast elkaar: labels op de tweede regel
    return `<div class="blok ${smal ? 'smal' : ''} ${kst !== 'gepland' ? kst : ''} ${opt ? 'optie' : ''} ${opt && wOpt ? 'optieoud' : ''} ${k._vervolg ? 'vervolg' : ''} ${k.vrij ? 'zondertijd' : ''} ${geldig ? 'conflict' : ''} ${ui.sel === k.id ? 'sel' : ''} ${!data.vrijSlepen && ui.sleepKlus === k.id ? 'sleepopen' : ''}" data-drag="blok" data-id="${esc(k.id)}" data-mw="${esc(mwId)}" style="--kc:${esc(k.kleur)};left:${s0 * HW() + 1}px;width:${w * HW() - 3}px;top:${4 + lane * LN()}px" aria-label="${esc((k.order.nummer ? k.order.nummer + ' · ' : '') + k.klant + ' — ' + k.titel + (collegas.length ? ' · met ' + collegas.map(mwNaam).join(', ') : '') + (k.vrij ? ' · ' + vrijTxt.toLowerCase() : ' · vertrek ' + tijdD(k.start) + ', op locatie ' + tijdD(k.aanwezig) + '–' + tijdD(k.eindLoc) + ', terug ' + tijdD(k.start + k.duur)))}">
      <b>${esc(k.klant)}</b><small>${k.vrij ? '<em class="vrijtag">geen vaste tijd</em> ' : ''}${esc(kopVan(k)) || '&nbsp;'}</small>
      <div class="tags">${slotHTML(k)}${opt ? `<span class="optag" title="${esc(optieTekst(k))}">${wOpt ? 'OPTIE VERLOPEN' : 'OPTIE'}</span>` : ''}${matBad ? '<span class="bad" title="Materieel dubbel geboekt">!</span>' : ''}${tags}</div>${k.start + k.duur > PBE() ? `<div class="cont" title="${ui.nacht ? 'Loopt door na 12:00' : 'Loopt door na middernacht'}"></div>` : ''}${arceerHTML(k, s0, w)}${rzHTML(k, mwId)}</div>`;
  }
  // arcering (alleen hoofdklus): het deel van het blok dat buiten de oorspronkelijke klustijd valt
  function arceerHTML(k, s0, w) {
    const b = k._hoofd; if (!b) return ''; // alleen op de hoofdklus, niet in de rij van de medewerker
    const eindB = s0 + w, l = Math.min(eindB, b.start) - s0, r = eindB - Math.max(s0, b.eind);
    return (l > 1e-9 ? `<i class="arc" style="left:-5px;width:${l * HW() + 5}px" title="Buiten de klustijd"></i>` : '') + (r > 1e-9 ? `<i class="arc" style="right:0;width:${r * HW()}px" title="Buiten de klustijd"></i>` : '');
  }
  // sleepranden: in de rij van een medewerker de eigen begin-/eindtijd, in Opdrachten vandaag / Te plannen de hele klus
  function rzHTML(k, mwId) {
    if (k._vervolg) return '';
    const per = mwId && !['_none', '_ovz'].includes(mwId), wie = per ? ' van ' + bedienerNaam(mwId) : ' van de klus';
    return `<div class="rz rzl" data-resize="l" data-id="${esc(k.id)}" title="Sleep om de begintijd${esc(wie)} te wijzigen"></div><div class="rz" data-resize="r" data-id="${esc(k.id)}" title="Sleep om de eindtijd${esc(wie)} te wijzigen"></div>`;
  }
  const blokPos = (k, t, top) => `left:${Math.max(PBA(), k.start) * HW() + 1}px;width:${Math.max(.5, Math.min(PBE(), k.start + k.duur) - Math.max(PBA(), k.start)) * HW() - 3}px;top:${top}px`;

  /* ---------- planninglade ---------- */
  // Klanten staan niet meer in de lijst: een werkopdracht maak je via Werkopdrachten of uit Voorraad.
  function poolHTML() {
    const q = ui.q.trim().toLowerCase(), d = ui.datum, ks = dagKlussen(d), match = s => !q || s.toLowerCase().includes(q);
    let items = '';
    if (ui.pool === 'medewerkers') {
      const pool = mensenPool(ui.mensen, data.mw, data.ihZicht);
      const mwItem = m => {
        const st = mwStand(m, d), af = afwOp(m.id, d)[0], cs = certSig(m, d);
        return `<div class="pi pimw ${st.u ? 'busy' : ''} ${af ? 'afwp' : ''}" data-drag="mw" data-id="${esc(m.id)}"><b>${cs ? `<i class="sig ${cs.st}" aria-label="${esc(cs.txt)}"></i>` : ''}${esc(m.naam)}</b><small class="load ${st.cls}">${esc(st.txt)}</small></div>`;
      };
      const ihItem = x => {
        const op = ks.filter(k => k.inhuur.some(i => i.id === x.id)), af = afwOp(x.id, d)[0];
        const txt = af ? 'Afwezig · ' + af.type + (af.hele === false ? ' ' + tijd(+af.start || 0) + '–' + tijd(+af.eind || 24) : '')
          : op.length ? 'Gepland: ' + op.map(klusTijd).join(', ') : 'Beschikbaar';
        return `<div class="pi pih ${op.length && !af ? 'busy' : ''} ${af ? 'afwp' : ''}" data-drag="ih" data-id="${esc(x.id)}"><b>${ihCode(x) ? `<span class="ihcode">${ihCode(x)}</span> ` : ''}${esc(x.naam)}</b><small class="load ${af ? 'st-afw' : op.length ? 'st-gepland' : 'st-besch'}">${esc([x.lev, txt].filter(Boolean).join(' · '))}</small></div>`;
      };
      const mwZ = pool.intern.filter(m => match([m.naam, m.functie, ...(m.skills || []).map(x => x.naam)].join(' ')));
      const ihZ = pool.extern.filter(x => match([x.naam, x.functie, x.lev, contractVan(x), contractVan(x) === 'extern' ? 'inhuur' : ''].join(' ')));
      let vorige = null;
      items = mensenVolgorde(mwZ, ihZ).map(({ soort, x }) => {
        const groep = soort === 'mw' ? 'loondienst' : contractVan(x);
        const kop = vorige && groep !== vorige ? `<div class="pool-sub">${groep === 'zzp' ? 'ZZP' : 'Extern inhuur'}</div>` : '';
        vorige = groep;
        return kop + (soort === 'mw' ? mwItem(x) : ihItem(x));
      }).join('');
    } else if (ui.pool === 'materiaal') {
      const fmt = n => String(Math.round(n * 100) / 100).replace('.', ',');
      const tot = new Map();
      ks.forEach(k => (k.order.materialen || []).forEach(x => { const key = x.artikelId || ('vrij:' + (x.omschrijving || '')); if (!tot.has(key)) tot.set(key, { x, n: 0 }); tot.get(key).n += +x.aantal || 0; }));
      const naamA = r => { const a = data.artikelen.find(z => z.id === r.x.artikelId); return a ? a.naam : (r.x.omschrijving || 'Materiaal'); };
      const eenh = r => { const a = data.artikelen.find(z => z.id === r.x.artikelId); return a ? a.eenheid : (r.x.eenheid || ''); };
      const dag = [...tot.values()].filter(r => match(naamA(r))).sort((a, b) => naamA(a).localeCompare(naamA(b), 'nl'));
      const dagHTML = `<div class="pool-sub">Nodig op ${esc(datumKort(d))}</div>` + (dag.length ? dag.map(r => `<div class="pi nodig" ${r.x.artikelId ? `data-drag="art" data-id="${esc(r.x.artikelId)}"` : ''}><b>${esc(naamA(r))}<span class="qty">${fmt(r.n)} ${esc(eenh(r))}</span></b></div>`).join('') : '<p class="hint" style="padding:0 2px 6px">Nog geen materialen op de klussen van deze dag.</p>');
      const cat = data.artikelen.filter(a => match([a.naam, a.categorie].join(' '))).sort((a, b) => String(a.categorie || '').localeCompare(String(b.categorie || ''), 'nl') || String(a.naam).localeCompare(String(b.naam), 'nl'));
      let laatste = null;
      items = dagHTML + '<div class="pool-sub">Alle materialen</div>' + cat.map(a => {
        const kop = (a.categorie || 'Overig') !== laatste ? `<div class="pool-sub" style="padding-top:4px;color:var(--ink)">${esc(laatste = (a.categorie || 'Overig'))}</div>` : '';
        return kop + `<div class="pi" data-drag="art" data-id="${esc(a.id)}"><b>${esc(a.naam)}</b><small class="load">${esc(a.eenheid || '')}</small></div>`;
      }).join('');
    } else if (ui.pool === 'voorraad') {
      const prio = { hoog: 0, normaal: 1, laag: 2 };
      const lijst = data.voorraad.filter(o => match([o.nummer, o.klant, o.kop, o.werkPlaats, o.werkadres].join(' ')))
        .sort((a, b) => (prio[a.prioriteit] ?? 1) - (prio[b.prioriteit] ?? 1) || String(a.uiterlijkKlaar || '9999').localeCompare(String(b.uiterlijkKlaar || '9999')));
      items = lijst.map(o => {
        const mens = (o.behoeften || []).filter(n => (n.soort || 'mens') === 'mens'), mat = (o.behoeften || []).filter(n => n.soort === 'materieel');
        const nodig = [...mens.map(n => n.aantal + '× ' + (n.rol || 'Elke functie') + (n.skill ? ' (' + n.skill + ')' : '')), ...mat.map(n => n.aantal + '× ' + (n.rol || 'materieel'))].join(', ');
        const laat = o.uiterlijkKlaar && o.uiterlijkKlaar < ui.datum;
        return `<div class="pi pivr" data-drag="vr" data-id="${esc(o.id)}" style="--kc:${esc(o.kleur || '#2f8a5b')}" title="Sleep op het bord of op een medewerker om in te plannen op ${esc(datumKort(ui.datum))}">
          <div class="vrkop"><span class="wonr">${esc(o.nummer || '')}</span>${o.prioriteit && o.prioriteit !== 'normaal' ? `<span class="vrprio ${esc(o.prioriteit)}">${esc(o.prioriteit)}</span>` : ''}<button type="button" class="btn sm vropen" data-vropen="${esc(o.id)}" aria-label="Werkopdracht ${esc(o.nummer || '')} openen">Openen</button></div>
          <b>${esc(o.klant)}</b><small>${esc(o.kop || '')}</small>
          <small class="vrmeta">${o.geschatteUren ? `<span>⏱ ${esc(o.geschatteUren)} u</span>` : ''}${o.uiterlijkKlaar ? `<span class="${laat ? 'laat' : ''}">klaar vóór ${esc(datumKort(o.uiterlijkKlaar))}</span>` : ''}${o.werkPlaats ? `<span>${esc(o.werkPlaats)}</span>` : ''}</small>
          ${nodig ? `<small class="vrnodig">${esc(nodig)}</small>` : ''}</div>`;
      }).join('') || `<div class="empty">${data.voorraad.length ? 'Niets gevonden.' : 'Geen werkvoorraad. Een werkopdracht zonder datum komt hier te staan.'}</div>`;
    } else if (ui.pool === 'ploegen') {
      const bezet = new Set(ks.flatMap(opKlusIds));
      const lijst = data.ploegen.slice().sort(byName).filter(p => match([p.naam, ...(p.leden || []).map(bedienerNaam), ...(p.materieel || []).map(x => matNaam(x.materieelId))].join(' ')));
      items = (ctx.canEdit ? '<button type="button" class="btn sm plnieuw" data-act="plnieuw">+ Nieuwe ploeg</button>' : '') +
        (data.ploegFout ? `<p class="hint">${esc(data.ploegFout)}</p>` : '') + lijst.map(p => ploegHTML(p, bezet, d)).join('') +
        (lijst.length || data.ploegFout ? '' : `<div class="empty">${data.ploegen.length ? 'Niets gevonden.' : 'Nog geen ploegen. Maak er een met “+ Nieuwe ploeg”, of klik een klus en kies “Bewaar als ploeg”.'}</div>`);
    } else {
      const afd = id => afwOp(id, d).length ? 1 : 0;
      items = data.mat.filter(t => match([t.naam, t.type, t.zoeknaam, (data.matInfo.get(t.id) || {}).kenteken].join(' '))).sort((a, b) => afd(a.id) - afd(b.id) || byName(a, b)).map(t => {
        const used = ks.filter(k => k.materieel.some(x => x.id === t.id)), st = matStand(t, d), af = afwOp(t.id, d)[0], ks2 = keurSig(t, d);
        const kaart = matKaart(t, st), uitleg = [kaart.vrij ? 'Beschikbaar' : st.txt, matCat(t)].filter(Boolean).join(' · ');
        return `<div class="pi pimat ${used.length ? 'busy' : ''} ${af ? 'afwp' : ''}" data-drag="mat" data-id="${esc(t.id)}" aria-label="${esc(uitleg)}"><b>${ks2 ? `<i class="sig ${ks2.st}" aria-label="${esc(ks2.txt)}"></i>` : ''}${esc(kaart.titel)}</b><small class="pizoekrij">${kaart.zoek ? `<span class="pizoek">${esc(kaart.zoek)}</span> - ` : ''}<span class="pibeschr ${kaart.vrij ? 'vrij' : 'bezet'}">${esc(kaart.beschr || matCat(t) || '')}</span></small></div>`;
      }).join('');
    }
    const lbl = {
      medewerkers: 'Sleep op een klus om toe te voegen; zet boven de lijst Loondienst, ZZP en Extern inhuur aan of uit. Sleep een blok terug naar deze lijst om iemand van de klus te halen. Grijs = al ingepland.',
      materieel: 'Sleep materieel op een klus.', voorraad: 'Werkopdrachten zonder datum. Sleep er een op het bord, of meteen op de rij van een medewerker: hij staat dan op deze dag, zonder vaste tijd.', materiaal: 'Bovenaan wat er op deze dag nodig is. Sleep een materiaal op een klus om het toe te voegen.',
      ploegen: 'Sleep een ploeg op een klus: iedereen en het materieel komen er in één keer op. Sleep namen of materieel uit het planbord op een ploeg om hem samen te stellen.'
    }[ui.pool];
    const tab = ([k, l, n]) => `<button role="tab" data-pool="${k}" aria-selected="${ui.pool === k}" aria-label="${l} (${n})"><svg viewBox="0 0 24 24" aria-hidden="true">${POOL_ICOON[k]}</svg><span class="pl">${l}</span><span class="pn">${n}</span></button>`;
    const aantalMensen = sel => (p => p.intern.length + p.extern.length)(mensenPool(sel, data.mw, data.ihZicht));
    const mensN = aantalMensen(ui.mensen);
    const gekozen = mensenSelectie(ui.mensen);
    // alleen bij Mensen; een lege regel houdt de rijen van het paneel op hun plek
    const soortKeuze = ui.pool !== 'medewerkers' ? '<div class="mwseg-leeg"></div>' : `<div class="mwseg"><div role="group" aria-label="Welke mensen tonen op het planbord">${MENS_SOORTEN.map(([k, l]) => `<button type="button" data-mwsoort="${k}" aria-pressed="${gekozen.includes(k)}" aria-label="${l}: ${aantalMensen(mensenWaarde([k]))}">${MENS_KORT[k]} <span>${aantalMensen(mensenWaarde([k]))}</span></button>`).join('')}</div></div>`;
    const tabs = [['medewerkers', 'Mensen', mensN], ['materieel', 'Materieel', data.mat.length], ['materiaal', 'Materiaal', data.artikelen.length]];
    return `<aside class="pool">
      <div class="pool-tabs" role="tablist">${tabs.map(tab).join('')}${tab(['voorraad', 'Voorraad', data.voorraad.length])}${tab(['ploegen', 'Ploegen', data.ploegen.length])}</div>
      ${soortKeuze}
      <div class="pool-search"><input id="poolq" type="search" placeholder="${ui.pool === 'medewerkers' ? 'Zoek medewerker of functie' : ui.pool === 'materiaal' ? 'Zoek materiaal' : ui.pool === 'voorraad' ? 'Zoek werkopdracht, klant of plaats' : ui.pool === 'ploegen' ? 'Zoek ploeg of naam' : 'Zoek materieel'}" value="${esc(ui.q)}" aria-label="Zoeken in lijst" title="${esc(lbl)}"><p class="hint">${lbl}</p></div>
      <div class="pool-list">${items || '<div class="empty">Niets gevonden.</div>'}</div>
    </aside>`;
  }

  /* ---------- dagbord ---------- */
  function dagHTML() {
    const d = ui.datum, ks = dagKlussen(d), st = dagStukken(d).filter(inVenster), { mwC, matC, matPair } = conflicten(d);
    const mws = data.mw.filter(m => true);
    const mats = data.mat;
    const isToday = d === vandaag(), now = new Date(), nowH = now.getHours() + now.getMinutes() / 60;
    const totUren = ks.reduce((s, k) => s + k.duur * k.medewerkers.length, 0);
    const ingezet = new Set(ks.flatMap(k => k.medewerkers));
    const nConf = new Set([...mwC, ...matC]).size;
    const openTot = ks.reduce((s, k) => { const v = vulling(k); return s + v.open + v.openMat; }, 0);
    const nWb = ks.reduce((s, k) => s + k.bonnen, 0);
    const hours = Array.from({ length: PBN() }, (_, i) => {
      const h = (i + PBA()) % 24, volg = i + PBA() >= 24;
      return `<span class="${h < 6 || h >= 18 ? 'night' : ''} ${volg ? 'volg' : ''} ${!volg && isToday && h === Math.floor(nowH) ? 'now' : ''}">${volg && h === 0 ? `<b>${esc(DAG[parseD(addDays(d, 1)).getDay()].slice(0, 2))}</b> ` : ''}${pad(h)}</span>`;
    }).join('');
    const nowPos = isToday ? nowH : (ui.nacht && d === addDays(vandaag(), -1) ? 24 + nowH : null);
    const nowL = nowPos != null ? `<div class="nowline" style="left:${nowPos * HW()}px"></div>` : '';
    const toon = ui.toon, dicht = ui.max ? { ...ui.dicht, [ui.max]: false } : ui.dicht, toonSect = k => !ui.max || ui.max === k;
    const heeftKlus = (id, mat) => st.some(k => mat ? k.materieel.some(x => x.id === id) : k.medewerkers.includes(id));
    const zichtbaar = (id, mat) => toon === 'alle' || (toon === 'bezet' ? heeftKlus(id, mat) : !heeftKlus(id, mat));
    const soortP = mensenPool(ui.mensen, mws, inhuurRijen(data.ihZicht, st));
    const mwsZ = soortP.intern.filter(m => zichtbaar(m.id, false) && (heeftKlus(m.id, false) || !heelAfwezig(m.id, d))), matsZ = mats.filter(t => zichtbaar(t.id, true));
    const ihOp = id => st.filter(k => k.inhuur.some(x => x.id === id));
    const ihZ = soortP.extern.filter(x => (toon === 'alle' || (toon === 'bezet' ? ihOp(x.id).length : !ihOp(x.id).length)) && (ihOp(x.id).length || !heelAfwezig(x.id, d)));
    const mensTot = soortP.intern.filter(m => heeftKlus(m.id, false) || !heelAfwezig(m.id, d)).length + soortP.extern.filter(x => ihOp(x.id).length || !heelAfwezig(x.id, d)).length;
    const mwRij = m => {
      const mine = st.filter(k => k.medewerkers.includes(m.id)).map(k => kVoor(k, m.id)), L = lanes(mine);
      const u = mine.reduce((s, k) => s + Math.min(24, k.start + k.duur) - Math.max(0, k.start), 0), stand = mwStand(m, d);
      return `<div class="grow"><div class="rh klik ${stand.cls === 'st-gepland' ? 'busy' : ''}" data-drag="mw" data-id="${esc(m.id)}" title="${esc(m.naam)}${m.functie ? ' · ' + esc(m.functie) : ''} · ${esc(stand.txt)}${certSig(m, d) ? ' · ' + esc(certSig(m, d).txt) : ''} · sleep op een klus"><b>${certSig(m, d) ? `<i class="sig ${certSig(m, d).st}"></i>` : ''}${esc(m.naam)}</b><small><span class="rhst ${stand.cls}">${esc(stand.txt)}</span>${u > 10 ? `<span class="u over" title="Meer dan 10 uur ingepland op deze dag">⚠ ${uren(u)} u</span>` : ''}</small></div>
        <div class="track" data-drop="mw" data-mw="${esc(m.id)}" style="--lanes:${L.n}">${nowL}${afwBands(m.id, d)}${mine.map(k => blokHTML(k, m.id, L.map.get(k.id), mwC.has(k.id), matC.has(k.id), matPair)).join('')}</div></div>`;
    };
    // ingepland = een eigen medewerker uit de lijst óf iemand uit de inhuur (loondienst, zzp, extern) op de klus
    const actief = new Set(mws.map(m => m.id));
    const los = st.filter(k => { if (k._vervolg) return false; const v = vulling(k); return (!(k.medewerkers.some(m => actief.has(m)) || k.inhuur.length) && !zonderPloeg(k, v)) || v.open > 0 || v.openMat > 0 || v.extra > 0 || v.extraMat > 0; });
    let losRow = '';
    if (los.length) { const L = lanes(los.map(kHoofd)); const overTot = los.reduce((t, k) => { const v = vulling(k); return t + v.extra + v.extraMat; }, 0); losRow = `<div class="grow"><div class="rh open"><b>${[openTot ? openTot + ' open plek' + (openTot === 1 ? '' : 'ken') : '', overTot ? overTot + ' meer dan gevraagd' : ''].filter(Boolean).join(' · ') || 'Te plannen'}</b><small><span>${overTot ? 'Klik de klus en bevestig de overcapaciteit' : 'Sleep naar een medewerker of klik de klus'}</span></small></div><div class="track" data-drop="mw" data-mw="_none" style="--lanes:${L.n}">${nowL}${los.map(k => blokHTML(kHoofd(k), '_none', L.map.get(k.id), false, matC.has(k.id), matPair)).join('')}</div></div>`; }
    const matRows = dicht.mat ? '' : matsZ.map(t => {
      const mine = st.filter(k => k.materieel.some(x => x.id === t.id)), L = lanes(mine), stand = matStand(t, d);
      return `<div class="grow"><div class="rh klik ${stand.cls === 'st-gepland' ? 'busy' : ''}" data-drag="mat" data-id="${esc(t.id)}" title="${esc(t.naam)}${t.type ? ' · ' + esc(t.type) : ''} · ${esc(stand.txt)} · sleep op een klus"><b>${esc(t.naam)}</b><small>${matCat(t) ? `<span class="rhcat">${esc(matCat(t))}</span> · ` : ''}<span class="rhst ${stand.cls}">${esc(stand.txt)}</span></small></div>
        <div class="track mat" style="--lanes:${L.n}">${nowL}${afwBands(t.id, d)}${mine.map(k => `<div class="blok matb ${matPair.has(t.id) ? 'conflict' : ''}" data-open="${esc(k.id)}" data-drag="matblok" data-id="${esc(k.id)}" data-t="${esc(t.id)}" style="--kc:${esc(k.kleur)};${blokPos(k, 0, 4 + L.map.get(k.id) * MLN())}" title="${esc(k.klant + ' · ' + klusTijd(k))}"><b>${esc(k.klant)}</b></div>`).join('')}</div></div>`;
    }).join('');
    const ihRij = x => {
      const pid = 'ext:' + x.id, mine = ihOp(x.id).map(k => kVoor(k, pid)), L = lanes(mine);
      const af = afwOp(x.id, d)[0];
      const txt = mine.length ? 'Gepland: ' + mine.slice().sort((a, b) => a.start - b.start).map(klusTijd).join(', ') : af ? 'Afwezig · ' + af.type + (af.hele === false ? ' ' + tijd(+af.start || 0) + '–' + tijd(+af.eind || 24) : '') : 'Beschikbaar';
      return `<div class="grow ihbordrij"><div class="rh klik ${mine.length ? 'busy' : ''}" data-drag="ih" data-id="${esc(x.id)}" title="${esc(x.naam)} · ${{ loondienst: 'loondienst', zzp: 'zzp' }[contractVan(x)] || 'extern inhuur'}${x.lev ? ' via ' + esc(x.lev) : ''} · ${esc(txt)} · sleep op een klus"><b>${ihCode(x) ? `<span class="num ihcode">${ihCode(x)}</span> ` : ''}${esc(x.naam)}</b><small><span class="rhst ${mine.length ? 'st-gepland' : af ? 'st-afw' : 'st-besch'}">${esc(txt)}</span>${x.lev ? ' · ' + esc(x.lev) : ''}</small></div><div class="track" data-mw="${esc(pid)}" style="--lanes:${L.n}">${nowL}${afwBands(x.id, d)}${mine.map(k => blokHTML(k, pid, L.map.get(k.id), false, matC.has(k.id), matPair)).join('')}</div></div>`;
    };
    const mensRows = dicht.mw ? '' : mensenVolgorde(mwsZ, ihZ).map(({ soort, x }) => soort === 'mw' ? mwRij(x) : ihRij(x)).join('');
    const artMap = new Map(); st.forEach(k => (k.order.materialen || []).forEach(x => { const key = x.artikelId || ('vrij:' + (x.omschrijving || '')); if (!artMap.has(key)) artMap.set(key, { x, ks: [] }); if (!artMap.get(key).ks.some(o => o.k.id === k.id)) artMap.get(key).ks.push({ k, n: +x.aantal || 0 }); }));
    const artNaam = r => { const a = data.artikelen.find(z => z.id === r.x.artikelId); return a ? a.naam : (r.x.omschrijving || 'Materiaal'); };
    const artEh = r => { const a = data.artikelen.find(z => z.id === r.x.artikelId); return a ? a.eenheid : (r.x.eenheid || ''); };
    const artRijen = [...artMap.values()].sort((a, b) => artNaam(a).localeCompare(artNaam(b), 'nl'));
    const fmtN = n => String(Math.round(n * 100) / 100).replace('.', ',');
    const artRows = dicht.art ? '' : artRijen.map(r => {
      const L = lanes(r.ks.map(o => o.k)), tot = r.ks.reduce((a, o) => a + o.n, 0);
      return `<div class="grow"><div class="rh"><b>${esc(artNaam(r))}</b><small><span class="num">${fmtN(tot)} ${esc(artEh(r))}</span> totaal</small></div>
        <div class="track mat art" style="--lanes:${L.n}">${nowL}${r.ks.map(({ k, n }) => `<div class="blok matb artb" data-open="${esc(k.id)}" data-drag="artblok" data-id="${esc(k.id)}" data-t="${esc(r.x.artikelId || '')}" style="--kc:${esc(k.kleur)};${blokPos(k, 0, 4 + L.map.get(k.id) * MLN())}" title="${esc(fmtN(n) + ' ' + artEh(r) + ' ' + artNaam(r) + ' · ' + k.klant)}"><b class="num">${fmtN(n)} ${esc(artEh(r))}</b> <span>${esc(k.klant)}</span></div>`).join('')}</div></div>`;
    }).join('');
    // klussen die bij Te plannen staan niet ook nog bij Opdrachten vandaag tonen
    const losSet = new Set(los.map(k => k.id));
    const ovzKl = st.filter(k => !losSet.has(k.id)).sort((a, b) => (a._vervolg ? -1 : 0) - (b._vervolg ? -1 : 0) || a.start - b.start || a.klant.localeCompare(b.klant, 'nl'));
    const ovzRows = dicht.ovz ? '' : ovzKl.map(k => {
      const kk = k._base || k, v = vulling(kk), mwN = kk.medewerkers.length + kk.inhuur.length, mtN = kk.materieel.length;
      const mNod = v.nodig || mwN, tNod = v.nodigMat || mtN, okM = mwN === mNod, okT = mtN === tNod, opt = isOptie(kk);
      return `<div class="grow ovz ${opt ? 'ovzoptie' : ''}"><div class="rh klik" data-open="${esc(k.id)}" title="${esc([opt ? optieTekst(kk) : '', kk.order.nummer, kk.klant, kopVan(kk), kk.medewerkers.map(mwNaam).join(', ')].filter(Boolean).join(' · '))}"><b>${kk.order.nummer ? `<span class="wonr">${esc(kk.order.nummer)}</span> ` : ''}${esc(kk.klant)}</b><small><span class="${okM ? 'ok' : 'mis'}">${mwN}/${mNod} mensen</span>${tNod || mtN ? ` · <span class="${okT ? 'ok' : 'mis'}">${mtN}/${tNod} materieel</span>` : ''}${k._vervolg ? ' · vervolg nacht' : ''}</small></div>
        <div class="track ovzt" data-mw="_ovz" style="--lanes:1">${nowL}${blokHTML(kHoofd(k), '_none', 0, false, matC.has(k.id), matPair)}</div></div>`;
    }).join('');
    const sectKop = (key, label, n, totaal, cls) => `<div class="sectrij" style="display:flex;align-items:stretch;width:calc(var(--namew) + var(--hw) * var(--uren,24))"><button type="button" class="sect sectknop ${cls || ''}" style="flex:1;width:auto" data-act="pbdicht" data-k="${key}" aria-expanded="${!dicht[key]}"><span class="st"><i class="pijl">${dicht[key] ? '▸' : '▾'}</i>${label}<em>${n}${totaal != null && totaal !== n ? ' van ' + totaal : ''}</em></span></button><button type="button" class="btn ghost sm sectmax" style="position:sticky;right:0;flex:none;border-radius:0;border-width:0 0 1px 1px;background:var(--surface-2)" data-act="pbmax" data-k="${key}" aria-pressed="${ui.max === key}" title="${ui.max === key ? 'Terug naar alle onderdelen' : label + ' maximaliseren: alleen dit onderdeel, zo groot mogelijk'}" aria-label="${ui.max === key ? 'Herstellen' : label + ' maximaliseren'}">${ui.max === key ? '⤡ Herstellen' : '⤢'}</button></div>`;
    return { ks, ingezet, mws, nConf, openTot, nWb, totUren, isToday, html: `<div class="gridscroll ${ui.max ? 'gridmax' : ''}" id="gridscroll" ${ui.max ? 'style="max-height:calc(100vh - 150px)"' : ''}>
        <div class="grid ${ui.nacht ? 'pbnacht' : ''}" style="--uren:${PBN()};--mid:${24 - PBA()}">
          <div class="grow hdr"><div class="rh"><div class="toon" role="group" aria-label="Welke rijen tonen">${[['alle', 'Alle'], ['bezet', 'Ingepland'], ['vrij', 'Beschikbaar']].map(([k, l]) => `<button type="button" data-act="pbtoon" data-v="${k}" aria-pressed="${toon === k}">${l}</button>`).join('')}</div></div><div class="hours">${hours}</div></div>
          ${toonSect('ovz') ? `          ${sectKop('ovz', 'Opdrachten vandaag', ovzKl.length)}
          ${dicht.ovz ? '' : (ovzRows || `<div class="empty">${los.length ? 'Alle opdrachten van deze dag staan nog bij Te plannen.' : 'Nog geen opdrachten op deze dag. Maak een werkopdracht of sleep er een uit Voorraad naar het bord.'}</div>`)}` : ''}
          ${toonSect('los') ? `          ${sectKop('los', 'Te plannen', los.length, null, los.length ? 'teb' : '')}
          ${dicht.los ? '' : (losRow || `<div class="grow"><div class="rh"><b class="okt">Alles is gepland</b></div><div class="track" data-drop="mw" data-mw="_none" style="--lanes:1">${nowL}</div></div>`)}` : ''}
          ${toonSect('mw') ? `          ${sectKop('mw', 'Medewerkers', mwsZ.length + ihZ.length, mensTot)}
          ${dicht.mw ? '' : (mensRows || `<div class="empty">${mensTot ? (toon === 'bezet' ? 'Niemand ingepland op deze dag.' : 'Iedereen is ingepland.') : !mensenSelectie(ui.mensen).length ? 'Zet Loondienst, ZZP of Extern inhuur aan.' : 'Geen mensen voor deze keuze op het planbord.'}</div>`)}` : ''}
          ${toonSect('mat') ? `          ${sectKop('mat', 'Materieel', matsZ.length, mats.length)}
          ${dicht.mat ? '' : (matRows || `<div class="empty">${mats.length ? (toon === 'bezet' ? 'Geen materieel ingepland op deze dag.' : 'Al het materieel is ingepland.') : 'Nog geen materieel. Voeg het toe onder Lijsten.'}</div>`)}` : ''}
          ${toonSect('art') ? `          ${sectKop('art', 'Materiaal', artRijen.length)}
          ${dicht.art ? '' : (artRows || '<div class="empty">Geen materialen op de klussen van deze dag. Sleep ze vanuit Materiaal links op een klus.</div>')}
        ` : ''}</div></div>` };
  }

  /* ---------- weekbord ---------- */
  function weekHTML() {
    const ma = maandag(ui.datum), dagen = Array.from({ length: 7 }, (_, i) => addDays(ma, i)), v = vandaag();
    const perDag = dagen.map(d => dagKlussen(d));
    const chip = (k, mwId) => {
      const opt = isOptie(k), kv = mwId && mwId !== '_none' ? kVoor(k, mwId) : k, st = klusStatus(k);
      return `<div class="blok wkchip ${opt ? 'optie' : ''} ${st !== 'gepland' ? st : ''}" data-drag="blok" data-id="${esc(k.id)}" data-mw="${esc(mwId || '_none')}" style="--kc:${esc(k.kleur)}" title="${esc([opt ? optieTekst(k) : '', k.order.nummer, k.klant, kopVan(k), klusTijd(kv)].filter(Boolean).join(' · '))}"><b>${dienstK(k) === 'nacht' ? '☾ ' : ''}${opt ? '<i class="wkopt">OPTIE</i> ' : ''}${esc(k.klant)}</b>${kopVan(k) ? `<small>${esc(kopVan(k))}</small>` : ''}</div>`;
    };
    const kop = `<div class="wkrij wkkop"><div class="wkrh">Week ${weeknr(ma)}</div>${dagen.map((d, i) => {
      const inz = new Set(perDag[i].flatMap(k => k.medewerkers)).size, open = perDag[i].reduce((s, k) => s + vulling(k).open, 0);
      return `<button class="wkdk ${d === v ? 'vandaag' : ''} ${parseD(d).getDay() % 6 === 0 ? 'weekend' : ''}" data-act="wkdag" data-d="${d}" title="Open ${esc(dagVol(d))} in de dagweergave"><b>${esc(datumKort(d))}</b><small>${inz}/${data.mw.length} ingezet${open ? ` · <em>${open} open</em>` : ''}</small></button>`;
    }).join('')}</div>`;
    const los = dagen.map((d, i) => perDag[i].filter(k => { const v = vulling(k); return v.open > 0 || v.extra > 0 || v.extraMat > 0 || (!k.medewerkers.length && !v.nodig && !zonderPloeg(k, v)); }));
    const losRij = los.some(x => x.length) ? `<div class="wkrij wklos"><div class="wkrh"><b>Te plannen</b><small>open plekken</small></div>${dagen.map((d, i) => `<div class="wkcel" data-wkd="${d}" data-mw="_none">${los[i].map(k => chip(k, '_none')).join('')}</div>`).join('')}</div>` : '';
    const rij = m => `<div class="wkrij"><div class="wkrh rh klik" data-drag="mw" data-id="${esc(m.id)}" title="${esc(m.naam)} · sleep op een klus"><b>${esc(m.naam)}</b><small>${esc(m.functie || '')}</small></div>${dagen.map((d, i) => {
      const ks = perDag[i].filter(k => k.medewerkers.includes(m.id));
      return `<div class="wkcel ${d < v ? 'verleden' : ''} ${d === v ? 'vandaag' : ''}" ${d < v ? 'style="position:static"' : ''} data-wkd="${d}" data-mw="${esc(m.id)}">${ks.map(k => chip(k, m.id)).join('')}</div>`;
    }).join('')}</div>`;
    const matRij = t => `<div class="wkrij wkmatrij"><div class="wkrh" data-drag="mat" data-id="${esc(t.id)}" title="${esc(t.naam)}"><b>${esc(t.naam)}</b></div>${dagen.map((d, i) => {
      const ks = perDag[i].filter(k => k.materieel.some(x => x.id === t.id));
      return `<div class="wkcel ${d < v ? 'verleden' : ''}" ${d < v ? 'style="position:static"' : ''}>${ks.map(k => `<span class="wkm" title="${esc(k.klant)}">${esc(k.klant)}</span>`).join('')}</div>`;
    }).join('')}</div>`;
    return `<div class="gridscroll wkscroll" id="gridscroll"><div class="wkgrid">${kop}${losRij}<div class="wksect">Medewerkers <em>${data.mw.length}</em></div>${data.mw.map(rij).join('')}<div class="wksect">Materieel <em>${data.mat.length}</em></div>${data.mat.map(matRij).join('')}</div></div>
    <p class="hint wkhint">Klik op een dag voor de dagweergave · sleep mensen of materieel uit de lijst op een klus</p>`;
  }

  /* ---------- ✓ Dagcheck (venster, gelijk aan het prototype) ---------- */
  // Afwezigheid en certificaten komen uit Team. Zonder rechten of bij een fout blijft die stap 'niet gecontroleerd'.
  async function laadTeam() {
    const [sig, cert] = await Promise.all([
      ctx.request('/api/team/signalen').catch(() => null),
      ctx.request('/api/team/certificaten').catch(() => null)
    ]);
    data.afw = sig ? sig.botsingen || [] : null;
    data.cert = cert ? cert.aandachtspunten || [] : null;
  }
  const NB = 'Nog niet beschikbaar in de app; controleer dit zelf';
  function ocStappen(d) {
    const check = dagcheck(d), g = key => check.groepen.find(x => x.key === key).items;
    const ks = dagKlussen(d), ids = new Set(ks.map(k => k.id));
    const mens = new Set(ks.flatMap(k => k.medewerkers)).size, mat = new Set(ks.flatMap(k => k.materieel.map(x => x.id))).size;
    const item = (k, tekst, wie) => ({ werkId: k.werkId, klusId: k.id, tekst, opdracht: wie || [k.order.nummer, k.klant].filter(Boolean).join(' · '), tijd: tijd(((k.aanwezig % 24) + 24) % 24) });
    const afwezig = data.afw == null ? [] : data.afw.flatMap(b => (b.klussen || []).filter(x => x.datum === d && ids.has(x.id)).map(x => {
      const k = ks.find(y => y.id === x.id);
      return item(k, `${b.wie} is ${String(b.type || 'afwezig').toLowerCase()}${b.periode ? ' (' + b.periode + ')' : ''}`, [k.order.nummer, k.klant].filter(Boolean).join(' · '));
    }));
    const cert = data.cert == null ? null : data.cert.filter(c => c.vervaldatum && c.vervaldatum < d).flatMap(c => {
      const k = ks.find(y => c.soort === 'mat' ? y.materieel.some(x => x.id === c.id) : y.medewerkers.includes(c.id));
      return k ? [item(k, `${c.wat} van ${c.wie} verlopen op ${datumKort(c.vervaldatum)}`)] : [];
    });
    const adres = ks.filter(k => !(k.order.werkadres || '').trim() && !(k.order.werkPlaats || '').trim()).map(k => item(k, 'Geen werkadres'));
    const wb = g('werkbonnen'), nietUit = wb.filter(x => /^Werkbon nog niet uitgereikt/.test(x.tekst));
    const open = g('bezetting');
    return [
      { key: 'besch', ico: '👷', titel: 'Iedereen beschikbaar', goed: `${mens} ${mens === 1 ? 'medewerker' : 'medewerkers'} en ${mat} materieel: niemand ${data.afw == null ? '' : 'afwezig of '}dubbel`, items: [...afwezig, ...g('conflicten')], zwaar: true },
      { key: 'bezet', ico: '⚡', titel: 'Alles is gepland', goed: 'Elke werkopdracht heeft genoeg mensen en materieel', items: open, bulk: open.length > 1 },
      { key: 'cert', ico: '📋', titel: 'Certificaten en keuringen geldig', goed: 'Niets verlopen voor dit werk', items: cert || [], nb: cert == null },
      { key: 'kop', ico: '🔗', titel: 'Materieel gekoppeld', goed: 'Bij elk stuk materieel is duidelijk wie het meeneemt', items: g('bediener') },
      { key: 'adres', ico: '📍', titel: 'Werkadres bekend', goed: 'Iedereen weet waar hij heen moet', items: adres },
      { key: 'inhuur', ico: '🚚', titel: 'Inhuur & inkoop geregeld', goed: 'Alles is bevestigd of besteld, met contractnummer', items: [], nb: true },
      { key: 'wb', ico: '🧾', titel: 'Werkbonnen gemaakt en actueel', goed: 'Voor iedereen ligt een kloppende werkbon klaar', items: wb.filter(x => !nietUit.includes(x)) },
      { key: 'memo', ico: '📝', titel: 'Memo’s voor deze dag', goed: 'Geen open memo’s voor deze dag', items: [], nb: true },
      { key: 'uit', ico: '📲', titel: 'Werkbonnen bij de mensen', goed: 'Alle werkbonnen zijn verstuurd of uitgereikt',
        items: nietUit.length ? [{ tekst: `${nietUit.length} werkbon${nietUit.length > 1 ? 'nen' : ''} nog niet verstuurd`, opdracht: [...new Set(nietUit.map(x => x.tekst.split(' · ').slice(1).join(' · ')))].join(', '), tijd: '', naarWb: true }] : [] }
    ];
  }
  function ocStand(d) {
    if (!dagKlussen(d).length) return null;
    const st = ocStappen(d).filter(x => !x.nb);
    return { st, ok: st.filter(x => !x.items.length).length, n: st.length, zwaar: st.some(x => x.zwaar && x.items.length) };
  }
  // Dagcheck voor een dag buiten het geladen bereik: tijdelijk de klussen van die dag gebruiken.
  function metKlussen(lijst, fn) { if (!lijst) return fn(); const oud = data.klussen; data.klussen = lijst; try { return fn(); } finally { data.klussen = oud; } }
  const ocGeladen = d => data.van && addDays(d, -1) >= data.van && d <= data.tot;
  function ocKnopHTML(d) {
    if (ui.loading || ui.fout) return '<button class="ocknop leeg" disabled title="Planbord wordt geladen">✓ Dagcheck <b>–</b></button>';
    const o = ocStand(d);
    if (!o) return '<button class="ocknop leeg" disabled title="Niets gepland op deze dag">✓ Dagcheck <b>–</b></button>';
    const rest = o.n - o.ok;
    return `<button class="ocknop ${!rest ? 'klaar' : o.zwaar ? 'fout' : 'let'}" data-act="dagcheck" title="Loop deze dag na: beschikbaarheid, wat nog te plannen is, papieren, werkbonnen">✓ Dagcheck <b>${rest ? rest + ' punt' + (rest === 1 ? '' : 'en') : '✓ klaar'}</b></button>`;
  }
  async function openOc(d) {
    ui.oc = { d, open: {}, klussen: null, laden: false };
    sluitSnel(); render();
    await ocZetDag(d);
  }
  async function ocZetDag(d) {
    const oc = ui.oc; if (!oc) return;
    oc.d = d; oc.open = {}; oc.klussen = null;
    if (!ocGeladen(d)) {
      oc.laden = true; render();
      try {
        const orders = await ctx.request('/api/planning/planbord?from=' + addDays(d, -1) + '&to=' + addDays(d, 1));
        if (ui.oc !== oc || oc.d !== d) return;
        oc.klussen = maakKlussen(orders || []);
      } catch (error) {
        if (ui.oc === oc) toast('Dagcheck laden mislukt: ' + error.message, true);
      } finally { if (ui.oc === oc && oc.d === d) oc.laden = false; }
    }
    render();
  }
  function sluitOc() { if (!ui.oc) return; ui.oc = null; render(); }
  function dagcheckHTML(d, oc = { d, open: {} }) {
    const nu = vandaag(), morgen = addDays(nu, 1);
    const dagknop = (v, l) => `<button data-act="ocdag" data-d="${v}" aria-pressed="${d === v}">${l}</button>`;
    const seg = `<div class="seg" role="group" aria-label="Dag">${dagknop(nu, 'Vandaag')}${dagknop(morgen, 'Morgen')}${d !== nu && d !== morgen ? dagknop(d, esc(datumKort(d))) : ''}</div>`;
    const ks = dagKlussen(d);
    let body;
    if (oc.laden) body = '<div class="ocleeg">Planning van deze dag laden…</div>';
    else if (!ks.length) body = `<div class="ocleeg">Er staat niets gepland op ${esc(langeDatum(d))}.</div>`;
    else {
      const alle = ocStappen(d), st = alle.filter(x => !x.nb), ok = st.filter(x => !x.items.length).length, klaar = ok === st.length;
      const regel = t => `<div class="ocitem"><div class="tx"><b>${esc(t.tekst)}</b><span>${esc([t.opdracht, t.tijd].filter(Boolean).join(' · '))}</span></div><div class="ac">${t.naarWb
        ? '<button class="btn sm primary" data-act="toonwb">Naar werkbonnen</button>'
        : `${t.klusId ? `<button class="btn sm primary" data-act="ocklus" data-id="${esc(t.klusId)}">Klus openen</button>` : ''}${t.werkId ? `<button class="btn sm" data-act="dagcheck-werk" data-id="${esc(t.werkId)}">Werkopdracht openen</button>` : ''}`}</div></div>`;
      body = `<div class="ocvoortgang ${klaar ? 'klaar' : ''}"><div class="ocring" style="--p:${Math.round(ok / st.length * 100)}"><b>${ok}/${st.length}</b></div>
      <div><strong>${klaar ? `Alles staat klaar voor ${esc(langeDatum(d).toLowerCase())}` : `Nog ${st.length - ok} ${st.length - ok === 1 ? 'punt' : 'punten'} voor ${esc(langeDatum(d).toLowerCase())}`}</strong>
      <small>${ks.length} klus${ks.length === 1 ? '' : 'sen'} · ${new Set(ks.flatMap(k => k.medewerkers)).size} mensen ${klaar ? '· goede dag! 👍' : ''}</small></div></div>
      <ol class="ocstappen">${alle.map(s => {
        if (s.nb) return `<li class="ocstap nb"><button class="ockop" disabled><span class="ocvink">–</span><span class="ocwat"><b>${s.titel}</b><small>${NB}</small></span></button></li>`;
        const goed = !s.items.length, open = !goed && oc.open[s.key] !== false;
        return `<li class="ocstap ${goed ? 'goed' : s.zwaar ? 'fout' : 'let'}"><button class="ockop" data-act="ocklap" data-k="${s.key}" ${goed ? 'disabled' : ''} aria-expanded="${open}"><span class="ocvink">${goed ? '✓' : s.items.length}</span><span class="ocwat"><b>${s.titel}</b><small>${goed ? esc(s.goed) : s.items.length + ' ' + (s.items.length === 1 ? 'punt' : 'punten') + ' om op te lossen'}</small></span>${goed ? '' : `<i class="pijl">${open ? '▾' : '▸'}</i>`}</button>
          ${open ? `<div class="ocitems">${s.bulk ? '<div class="ocbulk"><button class="btn primary sm" disabled title="Automatisch aanvullen is nog niet beschikbaar">⚡ Vul alles aan</button></div>' : ''}${s.items.map(regel).join('')}</div>` : ''}</li>`;
      }).join('')}</ol>`;
    }
    return `<div class="modal" data-modalbg="1"><div class="mbox wide ocmodal" role="dialog" aria-modal="true" aria-label="Dagcheck">
      <div class="mhead"><h2>✓ Dagcheck</h2>${seg}<button class="btn ghost" data-act="ocsluit" aria-label="Sluiten">✕</button></div>
      <div class="mbody">${body}</div>
      <div class="mfoot">${d !== ui.datum || ui.week ? `<button class="btn" data-act="ocbord" style="margin-right:auto">Naar planbord ${esc(datumKort(d))}</button>` : ''}<button class="btn primary" data-act="ocsluit">Klaar</button></div>
    </div></div>`;
  }
  const ocVensterHTML = () => ui.oc ? metKlussen(ui.oc.klussen, () => dagcheckHTML(ui.oc.d, ui.oc)) : '';

  /* ---------- pagina ---------- */
  function paginaHTML() {
    const d = ui.datum, dag = ui.week ? null : dagHTML(), isToday = d === vandaag();
    const ks = dagKlussen(d), mws = data.mw;
    const stats = dag || { ks, ingezet: new Set(ks.flatMap(k => k.medewerkers)), mws, nConf: 0, openTot: ks.reduce((s, k) => s + vulling(k).open + vulling(k).openMat, 0), nWb: ks.reduce((s, k) => s + k.bonnen, 0), totUren: ks.reduce((s, k) => s + k.duur * k.medewerkers.length, 0) };
    const weergave = ui.week ? 'week' : ui.nacht ? 'nacht' : 'dag';
    return `<div class="planner">
    ${poolHTML()}
    <section class="board">
      <div class="pbar"><div class="prij1">
        <div class="wknav"><button class="btn" data-act="dag" data-n="-1" aria-label="${ui.week ? 'Vorige week' : 'Vorige dag'}">◀</button><div class="wklbl dagl pbdag">${datumLabelHTML(d, ui.week, d === vandaag() ? 'vandaag' : d === addDays(vandaag(), 1) ? 'morgen' : '')}</div><button class="btn" data-act="dag" data-n="1" aria-label="${ui.week ? 'Volgende week' : 'Volgende dag'}">▶</button></div>
        <button class="btn sm" data-act="vandaag" ${isToday ? 'disabled' : ''}>Vandaag</button><button class="btn sm" data-act="morgen" ${d === addDays(vandaag(), 1) ? 'disabled' : ''}>Morgen</button>
        <label class="datumkies" title="Kies een datum"><span class="sr">Kies datum</span><input type="date" id="datumkies" value="${d}" aria-label="Kies datum"></label>
        ${d < vandaag() ? '<span class="pastchip">Verleden · alleen inzien</span>' : ''}
        ${vestKeuzeHTML()}
        <div class="sp"></div>
        <div class="pacties">${ui.week ? '' : `<button class="btn sm dn-knop" data-act="pbnacht" aria-pressed="${ui.nacht}" title="${ui.nacht ? 'Nachtweergave aan: 12:00 tot 12:00 volgende dag. Klik voor dagweergave.' : 'Nachtweergave: toon 12:00 tot 12:00 volgende dag, zodat een nachtklus één blok is'}">☾<span class="lang"> Nacht</span></button>`}${ui.week ? '<span class="wkmodus">▦ Week</span>' : ''}<button class="btn sm" data-act="magazijn" title="Wat er vandaag en morgen uit het magazijn moet">📦<span class="lang"> Magazijnlijst</span></button><details class="menu pbmeer"><summary class="btn sm" title="Meer opties">⋯ Meer</summary><div class="menu-pop">
          <button disabled title="Nog niet beschikbaar">Zoeken <small>Klant, werkopdracht, medewerker… · nog niet beschikbaar</small></button>
          <div class="menu-sub"><span>Weergave</span>${[['dag', '☀ Dag'], ['nacht', '☾ Nacht'], ['week', '▦ Week']].map(([z, l]) => `<button data-act="pbweergave" data-v="${z}" aria-pressed="${weergave === z}">${l}</button>`).join('')}</div>
          <div class="menu-sub"><span>Hoogte rijen</span>${[[0, 'Ruim'], [1, 'Compact']].map(([z, l]) => `<button data-act="compact" data-v="${z}" aria-pressed="${!!ui.compact === !!z}">${l}</button>`).join('')}</div>
          <div class="menu-sub"><span>Breedte uren</span>${[[40, 'Smal'], [56, 'Normaal'], [80, 'Breed']].map(([z, l]) => `<button data-zoom="${z}" aria-pressed="${ui.zoom === z}">${l}</button>`).join('')}</div>
          <button data-act="uitleg">${ui.uitleg ? 'Uitleg verbergen' : 'Hoe werkt het planbord'} <small>Korte uitleg onder het planbord</small></button>
        </div></details>
        ${ctx.canEdit ? '<button class="btn primary nieuwwo" data-act="nieuwwerk" title="Nieuwe werkopdracht">+ Nieuwe <span class="lang">werkopdracht</span><span class="kort">WO</span></button>' : ''}
        </div></div><div class="prij2"><div class="pstats">
          <span><b>${stats.ks.length}</b>klus${stats.ks.length === 1 ? '' : 'sen'}</span>
          <span><b>${stats.ingezet.size}/${stats.mws.length}</b>ingezet</span>
          <span><b>${uren(stats.totUren)}</b>manuren</span>
          <span class="${stats.openTot ? 'bad' : ''}"><b>${stats.openTot}</b>open plek${stats.openTot === 1 ? '' : 'ken'}</span>
          <span class="${stats.nConf ? 'bad' : ''}"><b>${stats.nConf}</b>conflict${stats.nConf === 1 ? '' : 'en'}</span>
          <button type="button" class="pstat-wb" data-act="toonwb" title="Naar de werkbonnen van deze dag"><b>${stats.nWb}</b>werkbon${stats.nWb === 1 ? '' : 'nen'}</button>
        </div><div class="pacties">
          ${memoKnopHTML(d)}
          ${ocKnopHTML(d)}
        </div></div>
      </div>
      ${ui.fout ? `<p class="foutmelding" role="alert">${esc(ui.fout)}</p>` : ''}
      ${ui.week ? weekHTML() : dag.html}
      <div class="pfoot"><button class="btn link" data-act="uitleg" aria-expanded="${!!ui.uitleg}">${ui.uitleg ? 'Uitleg verbergen' : '? Hoe werkt het planbord'}</button></div>
      ${ui.uitleg ? `<div class="uitleg">
        <span><b>Werkopdracht</b> met de behoefte van de klant komt bij <b>Te plannen</b>.</span>
        <span>Sleep een <b>klant</b> op een uur om een nieuwe werkopdracht te starten.</span>
        <span>Sleep een <b>medewerker</b> of <b>materieel</b> op een klus om te koppelen.</span>
        <span>Sleep een klus naar een ander uur in <b>Opdrachten vandaag</b>; trek de <b>rechterrand</b> voor de duur.</span>
        <span>Een blok loopt van vertrek tot terugkomst bij VSVK (reistijd inbegrepen). Rode stippellijn = dubbel geboekt. ☾ = nachtdienst.</span>
        <span>Klik op een klus voor de snelle kaart; klik opnieuw of kies <b>Werkopdracht openen</b> om alles te wijzigen.</span>
      </div>` : ''}
    </section></div>`;
  }

  /* ---------- kaarten: hover en klik ---------- */
  function hkHTML(k, mwId) {
    const v = vulling(k);
    const regel = (ok, l, r, cls = '') => `<div class="hkr ${ok ? 'ok' : 'mis'} ${cls}"><span class="hki">${ok ? '✓' : '!'}</span><span class="hkl">${l}</span><span class="hkw">${r}</span></div>`;
    const naamT = id => matNaam(id);
    const wieMee = id => { const x = k.materieel.find(y => y.id === id); return x && x.mw ? bedienerNaam(x.mw).split(' ')[0] : ''; };
    const mijn = id => { const x = k.materieel.find(y => y.id === id); return !!(x && x.mw && x.mw === mwId); };
    const ihNaam = id => (k.inhuur.find(x => 'ext:' + x.id === id) || {}).naam || 'Inhuur';
    let mat = '', mens = '';
    if (v.nodigMat || k.materieel.length) {
      const gebruikt = new Set();
      v.materieel.forEach(x => {
        const n = +x.line.aantal || 0;
        x.ids.forEach(id => { gebruikt.add(id); mat += regel(true, esc(matLijnNaam(x.line)), `<b class="${mijn(id) ? 'mijn' : ''}">${esc(naamT(id))}</b>${wieMee(id) ? ` <small>(${esc(wieMee(id))}${mijn(id) ? ', neemt mee' : ''})</small>` : ''}${x.afw.includes(id) ? ` <small class="afwijk">${esc(redenMat(id, x.line))}</small>` : ''}`, x.afw.includes(id) ? 'afw' : ''); });
        for (let i = x.ids.length; i < n; i++) mat += regel(false, esc(matLijnNaam(x.line)), '<em>nog nodig</em>');
      });
      k.materieel.filter(y => !gebruikt.has(y.id)).forEach(y => { mat += regel(true, 'Extra', `<b class="${mijn(y.id) ? 'mijn' : ''}">${esc(y.naam || naamT(y.id))}</b>${wieMee(y.id) ? ` <small>(${esc(wieMee(y.id))})</small>` : ''}`); });
    }
    if (v.nodig) {
      const gebruikt = new Set();
      v.mensen.forEach(x => {
        const n = +x.line.aantal || 0;
        x.ids.forEach(id => { gebruikt.add(id); mens += regel(true, esc(lijnNaam(x.line)), `<b class="${id === mwId ? 'mijn' : ''}">${esc(id.startsWith('ext:') ? ihNaam(id) : mwNaam(id))}</b>${id.startsWith('ext:') ? ' <small>(inhuur)</small>' : ''}${x.afw.includes(id) ? ` <small class="afwijk">${esc(redenMw(id, x.line, k.datum))}</small>` : ''}`, x.afw.includes(id) ? 'afw' : ''); });
        for (let i = x.ids.length; i < n; i++) mens += regel(false, esc(lijnNaam(x.line)), '<em>nog nodig</em>');
      });
      k.medewerkers.filter(id => !gebruikt.has(id)).forEach(id => { mens += regel(true, 'Extra', `<b class="${id === mwId ? 'mijn' : ''}">${esc(mwNaam(id))}</b>`); });
    } else {
      k.medewerkers.forEach(id => { mens += regel(true, esc((data.mw.find(x => x.id === id) || {}).functie || 'Medewerker'), `<b class="${id === mwId ? 'mijn' : ''}">${esc(mwNaam(id))}</b>`); });
      k.inhuur.forEach(x => { mens += regel(true, esc(x.rol || 'Inhuur'), `<b>${esc(x.naam)}</b> <small>(inhuur)</small>`); });
    }
    const arts = [...(k.job.materialen || []), ...(k.order.materialen || [])].map(x => { const a = data.artikelen.find(y => y.id === x.artikelId); return `<span>${esc(String(+x.aantal || 0).replace('.', ','))} ${esc(x.eenheid || (a && a.eenheid) || '')} ${esc(x.omschrijving || (a && a.naam) || '')}</span>`; });
    const instr = String(k.order.instructies || '').trim();
    const adres = [k.order.werkadres, k.order.werkPlaats].filter(Boolean).join(', ');
    return `<div class="hkkop" style="--kc:${esc(k.kleur)}">${k.order.nummer ? `<span class="wonr">${esc(k.order.nummer)}</span>` : ''}<b>${esc(k.klant)}</b>${kopVan(k) ? `<small>${esc(kopVan(k))}</small>` : ''}</div>
      ${isOptie(k) ? `<div class="hkoptie ${optieVerlopen(k) ? 'oud' : ''}"><b>${optieVerlopen(k) ? 'Optie verlopen' : 'Optie · nog niet bevestigd'}</b><small>${esc(optieTekst(k))}</small><small>Klik op de klus om definitief te maken</small></div>` : ''}
      <div class="hktijd">${k.vrij ? '<b>Zonder vaste tijd</b> op deze dag' : `Vertrek <b>${tijdD(k.start)}</b> · op locatie <b>${tijd(k.aanwezig % 24)}–${tijdD(k.eindLoc)}</b>`}${adres ? `<br>📍 ${esc(adres)}` : ''}</div>
      ${mat ? `<div class="hksec"><h4>Materieel${v.nodigMat ? ` <em class="${v.openMat || v.extraMat ? 'mis' : 'ok'}">${v.geplandMat}/${v.nodigMat}</em>` : ''}</h4>${mat}</div>` : ''}
      ${mens ? `<div class="hksec"><h4>Mensen${v.nodig ? ` <em class="${v.open || v.extra ? 'mis' : 'ok'}">${v.gepland}/${v.nodig}</em>` : ''}</h4>${mens}</div>` : ''}
      ${arts.length ? `<div class="hksec"><h4>Materiaal</h4><div class="hkart">${arts.join('')}</div></div>` : ''}
      ${instr ? `<div class="hksec"><h4>Instructies</h4><p>${esc(instr.slice(0, 160))}${instr.length > 160 ? '…' : ''}</p></div>` : ''}`;
  }
  function hkMwHTML(id) {
    const m = data.mw.find(x => x.id === id); if (!m) return '';
    const d = ui.datum, ks = dagKlussen(d).filter(k => k.medewerkers.includes(id)).map(k => kVoor(k, id)).sort((a, b) => a.start - b.start), af = afwOp(id, d)[0];
    const u = ks.reduce((a, k) => a + k.duur, 0);
    const sk = (m.skills || []).map(x => { const st = x.geldigTot ? certStatus(x.geldigTot) : ''; return `<span class="chip ${st === 'verlopen' ? 'ws-open' : st === 'binnenkort' ? 'ws-deels' : ''}" title="${x.geldigTot ? 'geldig t/m ' + esc(datumKort(x.geldigTot)) : ''}">${esc(x.naam)}</span>`; }).join(' ');
    return `<div class="hkkop" style="--kc:var(--k8)"><b>${esc(m.naam)}</b><small>${esc([m.functie, m.vestiging].filter(Boolean).join(' · '))}</small></div>
      <div class="hktijd">${af ? `<b style="color:var(--danger)">Afwezig${af.type === 'Afwezig' ? '' : ' · ' + esc(af.type)}</b>${af.hele === false ? ' ' + tijd(+af.start || 0) + '–' + tijd(+af.eind || 24) : ''}${af.opm ? ' · ' + esc(af.opm) : ''}` : u ? `Gepland <b>${uren(u)} u</b> op ${esc(datumKort(d))}` : `<b style="color:var(--ok)">Beschikbaar</b> op ${esc(datumKort(d))}`}${m.telefoon ? `<br>📞 ${esc(m.telefoon)}` : ''}</div>
      ${ks.length ? `<div class="hksec"><h4>Klussen</h4>${ks.map(k => `<div class="hkr ok"><span class="hki">•</span><span class="hkl">${tijd(((k.start % 24) + 24) % 24)}–${tijdD(k.start + k.duur)}</span><span class="hkw"><b>${esc(k.klant)}</b>${kopVan(k) ? ` <small>${esc(kopVan(k))}</small>` : ''}</span></div>`).join('')}</div>` : ''}
      ${sk ? `<div class="hksec"><h4>Vaardigheden</h4><div class="hkart">${sk}</div></div>` : ''}`;
  }
  function hkIhHTML(id) {
    const x = data.ihPool.find(y => y.id === id); if (!x) return '';
    const d = ui.datum, ks = dagKlussen(d).filter(k => k.inhuur.some(i => i.id === id)).sort((a, b) => a.start - b.start), af = afwOp(id, d)[0];
    const u = ks.reduce((a, k) => a + k.duur, 0);
    const tel = x.telefoon ? `<br>📞 ${esc(x.telefoon)}${x.telLev ? ` <small>(algemeen nummer ${esc(x.lev || 'leverancier')})</small>` : ''}` : '';
    const sk = (x.functies || []).map(f => `<span class="chip">${esc(f)}</span>`).join('');
    return `<div class="hkkop" style="--kc:var(--k7)"><b>${esc(x.naam)}</b><small>${esc([({ loondienst: 'Loondienst', zzp: 'ZZP' })[contractVan(x)] || 'Extern inhuur', x.lev].filter(Boolean).join(' · '))}</small></div>
      <div class="hktijd">${af ? `<b style="color:var(--danger)">Afwezig${af.type === 'Afwezig' ? '' : ' · ' + esc(af.type)}</b>${af.hele === false ? ' ' + tijd(+af.start || 0) + '–' + tijd(+af.eind || 24) : ''}${af.opm ? ' · ' + esc(af.opm) : ''}` : u ? `Gepland <b>${uren(u)} u</b> op ${esc(datumKort(d))}` : `<b style="color:var(--ok)">Beschikbaar</b> op ${esc(datumKort(d))}`}${tel}</div>
      ${ks.length ? `<div class="hksec"><h4>Klussen</h4>${ks.map(k => `<div class="hkr ok"><span class="hki">•</span><span class="hkl">${tijd(((k.start % 24) + 24) % 24)}–${tijdD(k.start + k.duur)}</span><span class="hkw"><b>${esc(k.klant)}</b>${kopVan(k) ? ` <small>${esc(kopVan(k))}</small>` : ''}</span></div>`).join('')}</div>` : ''}
      ${sk ? `<div class="hksec"><h4>Vaardigheden</h4><div class="hkart">${sk}</div></div>` : ''}`;
  }
  function hkMatHTML(id) {
    const t = data.mat.find(x => x.id === id); if (!t) return '';
    const info = data.matInfo.get(id) || {}, d = ui.datum, ks = dagKlussen(d).filter(k => k.materieel.some(x => x.id === id)).sort((a, b) => a.start - b.start), af = afwOp(id, d)[0], ks2 = keurSig(t, d);
    // kop: kenteken en zoeknaam (bijv. VJJ-94-P · BW035); daaronder omschrijving, categorie en standplaats
    const kop = [info.kenteken, info.zoeknaam].filter(Boolean).join(' · ') || t.omschrijving || t.naam;
    return `<div class="hkkop" style="--kc:var(--k2)"><b>${esc(kop)}</b><small>${esc([t.omschrijving || t.naam, t.type, info.standplaats].filter(Boolean).join(' · '))}</small></div>
      <div class="hktijd">${af ? `<b style="color:var(--danger)">Niet beschikbaar · ${esc(af.type)}</b>${af.opm ? ' · ' + esc(af.opm) : ''}` : ks.length ? `In gebruik op ${esc(datumKort(d))}` : `<b style="color:var(--ok)">Beschikbaar</b> op ${esc(datumKort(d))}`}${info.keuringTot ? `<br>Keuring t/m <b style="color:${ks2 && ks2.st === 'verlopen' ? 'var(--danger)' : ks2 ? 'var(--warn)' : 'inherit'}">${esc(datumKort(info.keuringTot))}</b>` : ''}</div>
      ${ks.length ? `<div class="hksec"><h4>Klussen</h4>${ks.map(k => { const x = k.materieel.find(y => y.id === id); return `<div class="hkr ok"><span class="hki">•</span><span class="hkl">${tijd(((k.start % 24) + 24) % 24)}–${tijdD(k.start + k.duur)}</span><span class="hkw"><b>${esc(k.klant)}</b> <small>${x && x.mw ? esc(bedienerNaam(x.mw)) : 'geen bediener'}</small></span></div>`; }).join('')}</div>` : ''}
      ${standaardPrijsHTML(info.standaardTarief)}
      ${info.merk || info.serienummer ? `<div class="hksec"><h4>Gegevens</h4>${info.merk ? `<p>${esc(info.merk)}</p>` : ''}${info.serienummer ? `<p>Kenteken / serienr: <b>${esc(info.serienummer)}</b></p>` : ''}</div>` : ''}`;
  }
  /* standaard-tariefafspraak van een stuk (Lijsten › Materieel › Tariefafspraken) */
  function standaardPrijsHTML(t) {
    if (!t) return '<div class="hksec"><h4>Standaardprijs</h4><p class="hint">Geen standaardprijs ingesteld</p></div>';
    const prijs = t.prijs == null ? 'geen prijs' : '€ ' + Number(t.prijs).toFixed(2).replace('.', ',');
    return `<div class="hksec"><h4>Standaardprijs</h4><p><b>${prijs} per ${esc(t.eenheid)}</b>${t.omschrijving ? ' · ' + esc(t.omschrijving) : ''}</p></div>`;
  }
  function plaatsHover(hk, x, y) {
    const r = hk.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
    let L = x + 16, T = y + 18; if (L + r.width > W - 8) L = Math.max(8, x - r.width - 16); if (T + r.height > H - 8) T = Math.max(8, y - r.height - 14);
    hk.style.left = L + 'px'; hk.style.top = T + 'px';
  }
  function hoverResource(el, x, y) {
    const hk = ctx.container.querySelector('#hkaart'); if (!hk || !el.isConnected) return;
    const h = el.classList.contains('pimat') ? hkMatHTML(el.dataset.id) : el.classList.contains('pih') ? hkIhHTML(el.dataset.id) : hkMwHTML(el.dataset.id); if (!h) return;
    hk.innerHTML = h; hk.hidden = false; plaatsHover(hk, x, y);
  }
  function hoverKaart(el) {
    const k = data.klussen.find(x => x.id === (el && el.dataset.id)); const hk = ctx.container.querySelector('#hkaart');
    if (!k || !hk || !el.dataset.drag || el.dataset.drag !== 'blok') return;
    const tr = el.closest && el.closest('.track'), mw = tr && tr.dataset.mw && !['_none', '_ovz'].includes(tr.dataset.mw) ? tr.dataset.mw : null;
    hk.innerHTML = hkHTML(mw ? kVoor(k, mw) : k, mw); hk.hidden = false;
    const r = el.getBoundingClientRect(), W = hk.offsetWidth, H = hk.offsetHeight;
    hk.style.left = Math.min(Math.max(8, r.left), window.innerWidth - W - 8) + 'px';
    hk.style.top = (r.bottom + 6 + H > window.innerHeight - 8 ? Math.max(8, r.top - H - 6) : r.bottom + 6) + 'px';
  }
  function verbergHover() { clearTimeout(hoverT); if (ctx && !ctx.container.querySelector('.pi.pimw:hover,.pi.pimat:hover')) ui.hoverEl = null; const hk = ctx && ctx.container.querySelector('#hkaart'); if (hk) hk.hidden = true; }

  function snelHTML(k) {
    const v = vulling(k), kan = ctx.canEdit && klusStatus(k) !== 'voorbij';
    const aant = m => k.materieel.filter(x => x.mw === m).length;
    const chip = m => `<span class="mwchip ${ui.pick === m ? 'pick-on' : ''} ${m === ui.snelMw ? 'mijn' : ''}" ${kan ? `data-drag="mw" data-id="${esc(m)}"` : ''} data-skchip="${esc(m)}" role="button" tabindex="0" title="Sleep op een materieelstuk, of klik de naam en daarna het stuk"><i class="grip">⋮⋮</i>${esc(mwNaam(m))}${vakTekst(mensVak(m))}${aant(m) ? `<small>${aant(m)}</small>` : ''}${kan ? `<button type="button" class="x" data-skweg-mw="${esc(m)}" aria-label="${esc(mwNaam(m))} van de klus halen" title="Van de klus halen">✕</button>` : ''}</span>`;
    const xMat = new Set(kan ? v.extraMatIds : []);
    // per stuk / persoon: in welk vak (behoefteregel) het staat en of het daar past
    const matVak = id => { const r = v.materieel.find(x => x.ids.includes(id)); return r ? { naam: matLijnNaam(r.line), afw: r.afw.includes(id) ? redenMat(id, r.line) : '' } : null; };
    const mensVak = id => { const r = v.mensen.find(x => x.ids.includes(id)); return r ? { naam: lijnNaam(r.line), afw: r.afw.includes(id) ? redenMw(id, r.line, k.datum) : '' } : null; };
    const vakTekst = vk => vk ? `<small class="skvak ${vk.afw ? 'afw' : ''}" title="${esc(vk.afw ? 'Past niet precies: ' + vk.afw : 'Vult ' + vk.naam)}">${vk.afw ? '⚠ ' : ''}${esc(vk.naam)}</small>` : '';
    const rijen = k.materieel.map(x => `<div class="skrow"><span class="skmat"><b title="${esc(x.naam)}">${esc(x.naam)}</b>${vakTekst(matVak(x.id))}${kan ? `<button type="button" class="x" data-skweg-mat="${esc(x.id)}" aria-label="${esc(x.naam)} van de klus halen" title="Van de klus halen">✕</button>` : ''}</span><div class="matzone ${x.mw ? 'vol' : ''} ${ui.pick ? 'wacht' : ''}" ${kan ? `data-skzone="${esc(x.id)}" ${xMat.has(x.id) ? 'data-skbev="1"' : ''} role="button" tabindex="0"` : ''} aria-label="Medewerker voor ${esc(x.naam)}">${x.mw ? `<span class="mwchip in" ${kan ? (isExt(x.mw) ? `data-drag="ih" data-id="${esc(String(x.mw).slice(4))}"` : `data-drag="mw" data-id="${esc(x.mw)}"`) : ''} data-skchip="${esc(x.mw)}">${isExt(x.mw) ? `<i class="grip">${esc(ihGrip(String(x.mw).slice(4)))}</i>` : ''}<span class="mwnaam" title="${esc(bedienerNaam(x.mw))}">${esc(bedienerNaam(x.mw))}</span>${kan ? `<button type="button" class="x" data-sklos="${esc(x.id)}" aria-label="Loskoppelen">✕</button>` : ''}</span>${xMat.has(x.id) ? '<span class="leegz">sleep de medewerker om te bevestigen</span>' : ''}` : `<span class="leegz">${xMat.has(x.id) ? 'sleep de medewerker om te bevestigen' : ui.pick ? 'klik om ' + esc(bedienerNaam(ui.pick).split(' ')[0]) + ' te koppelen' : 'sleep medewerker hierheen'}</span>`}</div></div>`).join('');
    const nog = nogNodig(v);
    // lege plekken als vakjes waar je naartoe kunt slepen (per behoefte nog open)
    const plekMens = kan ? v.mensen.flatMap(x => Array.from({ length: Math.max(0, (+x.line.aantal || 0) - x.ids.length) }, () => `<span class="skleeg mens" data-skplek="mens" data-lijn="${esc(regelSleutel(x.line))}" data-vak="${esc(lijnNaam(x.line))}" title="Sleep een medewerker hierheen">+ ${esc(lijnNaam(x.line))}</span>`)).join('') : '';
    const plekMat = kan ? v.materieel.flatMap(x => Array.from({ length: Math.max(0, (+x.line.aantal || 0) - x.ids.length) }, () => `<div class="skrow"><span class="skmat"><b class="leegnaam">${esc(matLijnNaam(x.line))}</b></span><span class="skleeg mat" data-skplek="mat" data-lijn="${esc(regelSleutel(x.line))}" data-vak="${esc(matLijnNaam(x.line))}" title="Sleep materieel hierheen">+ sleep materieel hierheen</span></div>`)).join('') : '';
    // overcapaciteit: wie/wat er te veel op staat, bevestig je door precies die persoon of dat stuk op het rode vak te slepen
    const extraMens = kan && v.extra ? `<h4 class="skover">Meer mensen dan gevraagd (${v.gepland}/${v.nodig})</h4>` + v.extraIds.map(m => `<span class="skleeg mens skbev" data-skextra="mens" data-xid="${esc(m)}">sleep ${esc(mwNaam(m))} om overcapaciteit te bevestigen</span>`).join('') : '';
    // overcapaciteit materieel: bevestigen door een medewerker op het (grijze) vak achter dat stuk te slepen
    return `${isOptie(k) ? `<div class="skoptie ${optieVerlopen(k) ? 'oud' : ''}">${esc(optieTekst(k))}</div>` : ''}<div class="skkop"><div class="skwie">${k.order.nummer ? `<span class="wonr">${esc(k.order.nummer)}</span> ` : ''}<b>${esc(k.klant)}</b><small>${esc([kopVan(k), k.vrij ? klusTijd(k) : tijd(k.aanwezig % 24) + '–' + tijdD(k.eindLoc)].filter(Boolean).join(' · '))}</small></div><button type="button" class="btn ghost sm" data-sk="sluit" aria-label="Sluiten">✕</button></div>
      <div class="skbody">
        ${v.nodig || v.nodigMat ? `<div class="sktel"><span class="${v.open || v.extra ? 'mis' : 'ok'}">P ${v.gepland}/${v.nodig}</span><span class="${v.openMat || v.extraMat ? 'mis' : 'ok'}">M ${v.geplandMat}/${v.nodigMat}</span>${nog.length ? `<em>nog nodig: ${esc(nog.join(', '))}</em>` : ''}</div>` : ''}
        <h4>Ploeg</h4><div class="skploeg">${(k.medewerkers.map(chip).join('') + k.inhuur.map(x => `<span class="mwchip ${ui.pick === 'ext:' + x.id ? 'pick-on' : ''}" ${kan ? `data-drag="ih" data-id="${esc(x.id)}"` : ''} data-skchip="ext:${esc(x.id)}" role="button" tabindex="0" title="Sleep op een materieelstuk, of klik de naam en daarna het stuk"><i class="grip">${esc(ihGrip(x.id))}</i>${esc(x.naam)}${vakTekst(mensVak('ext:' + x.id))}${aant('ext:' + x.id) ? `<small>${aant('ext:' + x.id)}</small>` : ''}${kan ? `<button type="button" class="x" data-skweg-ih="${esc(x.id)}" aria-label="${esc(x.naam)} van de klus halen" title="Van de klus halen">✕</button>` : ''}</span>`).join('') + plekMens) || (kan ? '<span class="skleeg mens">+ sleep een medewerker hierheen</span>' : '<span class="hint">Nog niemand ingepland</span>')}</div>
        ${extraMens}<h4>Koppel medewerker aan materieel</h4>${(rijen + plekMat) || (kan ? '<div class="skrow"><span class="skmat"><b class="leegnaam">Materieel</b></span><span class="skleeg mat">+ sleep materieel hierheen</span></div>' : '<p class="hint" style="margin:0">Geen materieel op deze klus.</p>')}
      </div>
      ${kan ? `<div class="sktijd"><span class="hint">${k.vrij ? 'Zonder vaste tijd: geen tijdconflict met andere klussen op deze dag.' : 'Meer klussen op deze dag combineren? Laat dan de tijd los.'}</span><button type="button" class="btn sm" data-sk="vrijetijd">${k.vrij ? 'Weer een vaste tijd' : 'Tijd loslaten'}</button></div>` : ''}
      ${skMorgenHTML(k)}
      <div class="skfoot"><span class="hint">Nog een keer klikken op de klus = alles wijzigen</span>${ctx.canEdit && isOptie(k) ? `<button type="button" class="btn sm primary" data-sk="bevestig" title="${esc(optieTekst(k))}">✓ Optie definitief maken</button>` : ''}${ctx.canEdit && opKlusIds(k).length ? '<button type="button" class="btn sm ghost" data-sk="alsploeg" title="Bewaar de mensen en het materieel van deze klus als vaste ploeg">Bewaar als ploeg</button>' : ''}${ctx.canEdit ? '<button type="button" class="btn sm" data-sk="nietdoor" title="Verplaatsen, deze dag laten vervallen, terug naar de voorraad of annuleren">Gaat niet door…</button>' : ''}<button type="button" class="btn sm" data-sk="open">Klus openen</button></div>`;
  }
  /* ---------- morgen ook: dezelfde werkopdracht een dag verlengen met dezelfde tijden, ploeg en materieel (1-op-1 het prototype) ---------- */
  function morgenDatum(k) { let d = addDays(k.datum, 1); const nu = vandaag(); if (d < nu) d = nu; return d; }
  const klusOp = (order, d, behalve) => (order.klussen || []).some(j => j.id !== behalve && (j.datum || j.startDatum) === d);
  function skMorgenHTML(k) {
    if (!ctx.canEdit) return '';
    if (!ui.snelOvz) return '<div class="skmorgen"><span class="hint">Doorplannen naar een andere dag: klik de opdracht in de rij <b>Opdrachten vandaag</b> of <b>Te plannen</b>.</span></div>';
    const m = morgenDatum(k), al = klusOp(k.order, m, k.id);
    let ma = m; while (isWeekend(ma)) ma = addDays(ma, 1);
    return `<div class="skmorgen">${al ? `<span class="hint" style="margin-right:4px">Deze opdracht staat ${esc(datumKort(m))} al gepland</span>`
      : `<button type="button" class="btn sm primary" data-sk="morgen" title="Zelfde werkopdracht een dag verlengen, met dezelfde tijden, ploeg en materieel">→ Morgen ook <span class="mono">(${esc(datumKort(m))})</span></button>${isWeekend(m) && !klusOp(k.order, ma, k.id) ? `<button type="button" class="btn sm" data-sk="naarma" data-d="${ma}">→ ${esc(datumKort(ma))}</button>` : ''}`}
      ${ui.skAnder ? `<span class="skander"><input type="date" id="sk_datum" value="${esc(m)}" min="${esc(vandaag())}" aria-label="Kopiëren naar datum"><button type="button" class="btn sm" data-sk="naar">Kopiëren</button></span>` : '<button type="button" class="btn sm ghost" data-sk="ander">andere dag…</button>'}</div>`;
  }
  async function morgenOok(k, d) {
    d = d || morgenDatum(k);
    if (klusOp(k.order, d, k.id)) { toast('Deze opdracht staat ' + datumKort(d) + ' al gepland.', true); return; }
    let orders = [], besch = null;
    try {
      [orders, besch] = await Promise.all([ctx.request('/api/planning/planbord?from=' + addDays(d, -1) + '&to=' + d),
        ctx.request('/api/planning/planbord/beschikbaarheid?from=' + d + '&to=' + d).catch(() => null)]);
    } catch (error) { toast(foutTekst(error, 'Kopiëren lukte niet'), true); return; }
    /* bezet op de nieuwe dag: overlap in tijd met een andere klus (ook een nachtdienst van de avond ervoor) */
    const doel = { start: k.start, eind: k.start + k.duur }, busyM = new Set(), busyT = new Set();
    for (const x of maakKlussen(orders || [])) {
      if (x.werkId === k.werkId && x.datum === d) continue;
      const sh = x.datum === d ? 0 : x.datum === addDays(d, -1) ? -24 : null; if (sh == null) continue;
      if (k.vrij || x.vrij || !(x.start + sh < doel.eind && x.start + x.duur + sh > doel.start)) continue;
      x.medewerkers.forEach(m => busyM.add(m)); x.inhuur.forEach(i => busyM.add(i.id)); x.materieel.forEach(t => busyT.add(t.id));
    }
    const afw = id => ((besch && besch.afwezigheden) || []).find(a => a.wie === id && a.van <= d && (a.tot || a.van) >= d);
    const keur = id => { const t = ((besch && besch.materieel) || []).find(x => x.id === id); return t && t.keuringTot && t.keuringTot < d; };
    const niet = [], meeMw = new Set();
    const job0 = k.job, inz = (job0.inzetten || []).filter(i => !i.datum || i.datum === k.datum), mats = (job0.materieelInzetten || []).filter(x => !x.datum || x.datum === k.datum);
    const inzetten = [];
    for (const i of inz) {
      const id = i.medewerkerId || i.inhuurmedewerkerId, naam = i.medewerkerId ? mwNaam(i.medewerkerId) : (i.inhuurmedewerker || 'Inhuur'), a = afw(id);
      if (a) { niet.push(naam + ' (' + String(a.type || 'afwezig').toLowerCase() + ')'); continue; }
      if (busyM.has(id)) { niet.push(naam + ' (al ingepland)'); continue; }
      meeMw.add(id); inzetten.push({ datum: d, medewerkerId: i.medewerkerId || null, inhuurmedewerkerId: i.inhuurmedewerkerId || null, startTijd: i.startTijd, eindTijd: i.eindTijd, werkbon: null,
        eigenVervoer: !!i.eigenVervoer, eigenVervoerKm: i.eigenVervoer ? i.eigenVervoerKm ?? null : null });
    }
    const materieelInzetten = [];
    for (const x of mats) {
      const naam = x.materieel || matNaam(x.materieelId), a = afw(x.materieelId);
      if (a) { niet.push(naam + ' (' + String(a.type || 'niet beschikbaar').toLowerCase() + ')'); continue; }
      if (busyT.has(x.materieelId)) { niet.push(naam + ' (al in gebruik)'); continue; }
      if (keur(x.materieelId)) { niet.push(naam + ' (keuring verlopen)'); continue; }
      materieelInzetten.push({ datum: d, materieelId: x.materieelId, medewerkerId: x.medewerkerId && meeMw.has(x.medewerkerId) ? x.medewerkerId : null });
    }
    const melding = `${k.order.nummer ? k.order.nummer + ' verlengd met' : 'Klus gekopieerd naar'} ${datumKort(d)}` + (niet.length ? ' · niet mee: ' + niet.join(', ') : ' · ploeg en materieel overgenomen');
    const ok = await wijzig(k.werkId, order => {
      if (klusOp(order, d, k.id)) return 'Deze opdracht staat ' + datumKort(d) + ' al gepland.';
      const job = jobIn(order, k.id); if (!job) return 'Deze klus bestaat niet meer.';
      order.klussen.push({ omschrijving: job.omschrijving || order.korteWerkomschrijving || order.omschrijving || 'Klus', startDatum: d, eindDatum: d, datum: d,
        benodigdeMedewerkers: job.benodigdeMedewerkers || 1, startTijd: job.startTijd, eindTijd: job.eindTijd, reisHeen: job.reisHeen, reisTerug: job.reisTerug, zonderTijd: !!job.zonderTijd,
        sorteervolgorde: Math.max(0, ...order.klussen.map(j => +j.sorteervolgorde || 0)) + 1, behoeften: JSON.parse(JSON.stringify(job.behoeften || [])),
        inzetten, materieelInzetten });
      /* periode van de werkopdracht bijwerken; dagen ertussen zonder klus worden vrije dagen (zoals het prototype) */
      const oudVan = order.startDatum, oudTot = order.eindDatum, van = d < oudVan ? d : oudVan, tot = d > oudTot ? d : oudTot;
      const metKlus = new Set(order.klussen.map(j => j.datum || j.startDatum)), vrij = new Set((order.vrijeDagen || []).filter(x => x !== d));
      if (isWeekend(d) && order.weekendOverslaan !== false) {
        order.weekendOverslaan = false;
        for (let x = van; x <= tot; x = addDays(x, 1)) if (isWeekend(x) && !metKlus.has(x)) vrij.add(x);
      }
      for (let x = van; x <= tot; x = addDays(x, 1)) if ((x < oudVan || x > oudTot) && !metKlus.has(x)) vrij.add(x);
      order.startDatum = van; order.eindDatum = tot; order.vrijeDagen = [...vrij].sort();
      return '';
    }, melding);
    if (!ok) return;
    sluitSnel(); ui.datum = d; await laad();
    const nk = data.klussen.find(x => x.werkId === k.werkId && x.datum === d);
    if (nk) setTimeout(() => { const el = ctx.container.querySelector(`.track[data-mw="_ovz"] .blok[data-id="${CSS.escape(nk.id)}"]`) || ctx.container.querySelector(`.blok[data-id="${CSS.escape(nk.id)}"]`); if (el) { el.scrollIntoView({ block: 'nearest' }); openSnel(nk.id, el); } }, 120);
  }
  function openSnel(id, el) {
    const k = data.klussen.find(x => x.id === id); const sk = ctx.container.querySelector('#snelkaart'); if (!k || !sk) return;
    if (ui.pn) return toast(PN_OPEN, true);
    if (ui.snel !== id) ui.skAnder = false;
    if (ui.sleepKlus && ui.sleepKlus !== id) sleepOpenZet(ui.sleepKlus);
    if (el) { const tr = el.closest && el.closest('.track'); ui.snelOvz = !!(tr && (tr.dataset.mw === '_ovz' || tr.dataset.mw === '_none')); } else if (ui.snel !== id) ui.snelOvz = false;
    verbergHover(); if (ui.snel !== id) ui.pick = null; ui.snel = id; ui.sel = id; ui.snelWerk = k.werkId; ui.snelDatum = k.datum;
    { const tr = el && el.closest && el.closest('.track'); const mw = tr && tr.dataset.mw; ui.snelMw = mw && mw !== '_none' && mw !== '_ovz' ? mw : (ui.snelMw || null); }
    sk.innerHTML = snelHTML(k); sk.hidden = false;
    const r = (el && el.isConnected ? el : ctx.container.querySelector(`.blok[data-id="${CSS.escape(id)}"]`))?.getBoundingClientRect() || { left: 200, top: 200, bottom: 240 };
    const W = sk.offsetWidth, H = sk.offsetHeight;
    if (ui.skPos && ui.skPos.id === id) {
      // door de gebruiker verplaatst: op die plek laten (binnen het scherm)
      sk.style.left = Math.min(Math.max(8, ui.skPos.left), window.innerWidth - W - 8) + 'px'; sk.style.top = Math.min(Math.max(8, ui.skPos.top), Math.max(8, window.innerHeight - 60)) + 'px';
    } else {
      ui.skPos = null;
      let top = r.bottom + 6; if (top + H > window.innerHeight - 8) top = Math.max(8, r.top - H - 6);
      sk.style.left = Math.min(Math.max(8, r.left + 16), window.innerWidth - W - 8) + 'px'; sk.style.top = top + 'px';
    }
    ctx.container.querySelectorAll('.blok.sel').forEach(b => b.classList.remove('sel'));
    ctx.container.querySelectorAll(`.blok[data-id="${CSS.escape(id)}"]`).forEach(b => b.classList.add('sel'));
  }
  function sluitSnel() { if (ui.sleepKlus) sleepOpenZet(ui.sleepKlus); ui.pick = null; ui.snelMw = null; const sk = ctx && ctx.container.querySelector('#snelkaart'); ui.snel = null; ui.sel = null; if (sk && !ui.pn) { sk.hidden = true; sk.innerHTML = ''; sk.classList.remove('pnieuw'); sk.setAttribute('aria-label', 'Klus snel koppelen'); } ctx && ctx.container.querySelectorAll('.blok.sel').forEach(b => b.classList.remove('sel')); }

  function vensterConcept(windowData) {
    const job = windowData.klus, order = windowData.werkopdracht;
    return {
      date: windowData.datumOpLocatie,
      klantId: order.klantId,
      start: String(job.startTijd || order.startOpLocatie || '07:00').slice(0, 5),
      end: String(job.eindTijd || order.eindOpLocatie || '16:00').slice(0, 5),
      travelOut: Math.round(ts(job.reisHeen) * 60) || 0,
      travelBack: Math.round(ts(job.reisTerug) * 60) || 0,
      pause: job.pauzeMinuten ?? order.pauzeMinuten ?? 30,
      shortDescription: order.korteWerkomschrijving || job.omschrijving || '',
      description: order.werkInhoud || '',
      instructions: order.instructies || '',
      address: order.werkadres || '',
      postcode: order.werkPostcode || '',
      city: order.werkPlaats || '',
      maps: order.gpsLocatie || '',
      contactName: order.contactLocatieNaam || '',
      contactPhone: order.contactLocatieTelefoon || '',
      color: order.kleur || '#ff4e02',
      people: (job.inzetten || []).map(item => ({
        id: item.id, medewerkerId: item.medewerkerId || null,
        inhuurmedewerkerId: item.inhuurmedewerkerId || null,
        startTijd: item.startTijd || null, eindTijd: item.eindTijd || null,
        eigenVervoer: !!item.eigenVervoer, eigenVervoerKm: item.eigenVervoerKm ?? null
      })),
      equipment: (job.materieelInzetten || []).map(item => ({
        id: item.id, materieelId: item.materieelId, medewerkerId: item.medewerkerId || null, inhuurmedewerkerId: item.inhuurmedewerkerId || null
      })),
      materials: (job.materialen || []).map(item => ({
        id: item.id, aantal: item.aantal, artikelId: item.artikelId || null,
        omschrijving: item.omschrijving || null, eenheid: item.eenheid || null
      })),
      hire: (job.inhuurRegels || []).map(item => ({ ...item })),
      orderNumbers: order.ordernummers || [],
      rate: job.tarief ? {
        standaardTariefId: job.tarief.standaardTariefId || null,
        klantTariefId: job.tarief.klantTariefId || null
      } : null
    };
  }
  const drawerDirty = drawer => JSON.stringify(drawer.draft) !== drawer.initial;
  const drawerEsc = esc;
  const KW_KLEUREN = ['#ff4e02', '#2f6fb5', '#2f8a5b', '#8b5cc7', '#c48a12', '#c2416b', '#3d8f99', '#5d5a54'];
  const IH_ST = { personeel: ['aangevraagd', 'bevestigd', 'aanwezig'], materieel: ['aangevraagd', 'bevestigd', 'geleverd', 'retour'], materiaal: ['besteld', 'geleverd'] };
  const IH_PER = { personeel: ['uur', 'dag'], materieel: ['dag', 'week', 'totaal'], materiaal: ['st', 'm', 'm²', 'm³', 'ton', 'kg', 'totaal'] };
  const hhmm = x => { const h = ts(x); return h == null ? '' : tijd(h); };
  /* tijden van de klus uit het concept: aanwezig/eind op locatie (uur), reis (uur) */
  function kwTijden(draft) {
    const aanw = ts(draft.start) ?? 7; let eind = ts(draft.end) ?? aanw + 8; if (eind <= aanw) eind += 24;
    const rh = (+draft.travelOut || 0) / 60, rt = (+draft.travelBack || 0) / 60;
    return { aanwezig: aanw, eindLoc: eind, werk: Math.round((eind - aanw) * 100) / 100, rh, rt, vertrek: aanw - rh, terug: eind + rt };
  }
  const kwKwartieren = sel => Array.from({ length: 96 }, (_, i) => i / 4).map(h => `<option value="${tijd(h)}" ${tijd(h) === sel ? 'selected' : ''}>${tijd(h)}</option>`).join('');
  /* bezet / afwezig op de dag en het tijdvak van het concept (uit het geladen bord en de afwezigheden) */
  function kwBezet(drawer) {
    const draft = drawer.draft, T = kwTijden(draft), m = new Set(), t = new Set();
    for (const k of data.klussen) {
      if (k.id === drawer.data.klusId || k.vrij || (drawer.data.klus || {}).zonderTijd) continue; // zonder vaste tijd: geen tijdconflict
      const sh = k.datum === draft.date ? 0 : k.datum === addDays(draft.date, -1) ? -24 : k.datum === addDays(draft.date, 1) ? 24 : null; if (sh == null) continue;
      if (!(k.start + sh < T.terug && k.start + k.duur + sh > T.vertrek)) continue;
      k.medewerkers.forEach(x => m.add(x)); k.materieel.forEach(x => t.add(x.id));
    }
    const afw = id => afwOp(id, draft.date)[0] || null;
    return { m, t, afw };
  }
  /* bediener van een stuk in het klusvenster: eigen medewerker (id) of inhuurmedewerker ('ext:' + id) */
  const kwSleutel = p => p.medewerkerId || (p.inhuurmedewerkerId ? 'ext:' + p.inhuurmedewerkerId : '');
  const kwZetBediener = (item, sleutel) => {
    const ext = String(sleutel || '').startsWith('ext:');
    item.medewerkerId = sleutel && !ext ? sleutel : null; item.inhuurmedewerkerId = ext ? String(sleutel).slice(4) : null;
  };
  const kwBedienerNaam = (drawer, item) => item.medewerkerId ? mwNaam(item.medewerkerId)
    : item.inhuurmedewerkerId ? kwPersoonNaam(drawer, (drawer.draft.people || []).find(p => p.inhuurmedewerkerId === item.inhuurmedewerkerId) || { inhuurmedewerkerId: item.inhuurmedewerkerId }) : '';
  const kwPickNaam = (drawer, sleutel) => String(sleutel).startsWith('ext:')
    ? kwPersoonNaam(drawer, (drawer.draft.people || []).find(p => p.inhuurmedewerkerId === String(sleutel).slice(4)) || { inhuurmedewerkerId: String(sleutel).slice(4) }) : mwNaam(sleutel);
  const kwPersoonNaam = (drawer, person) => data.mw.find(item => item.id === person.medewerkerId)?.naam
    || (drawer.data.werkopdracht.klussen || []).flatMap(item => item.inzetten || []).find(item => item.id === person.id)?.inhuurmedewerker
    || (data.inhuur || []).find(item => item.id === person.inhuurmedewerkerId)?.naam
    || (drawer.data.behoefte || []).flatMap(n => [...(n.suggesties || []), ...(n.resources || [])]).find(x => x.id === (person.medewerkerId || person.inhuurmedewerkerId))?.naam
    || (person.medewerkerId ? 'Medewerker' : 'Inhuurmedewerker');
  const kwMatNaam = id => { const r = data.mat.find(x => x.id === id); return r ? `${r.code ? r.code + ' · ' : ''}${r.naam}` : 'Materieel'; };
  /* Voorstel uit het klusvenster op de klus zetten: inhuur als inhuurmedewerker, anders als eigen medewerker. false = stond er al. */
  function kwPersoonVanVoorstel(people, c) {
    const ext = !!c.inhuur;
    if (people.some(p => ext ? p.inhuurmedewerkerId === c.id : p.medewerkerId === c.id)) return false;
    people.push({ id: null, medewerkerId: ext ? null : c.id, inhuurmedewerkerId: ext ? c.id : null, startTijd: null, eindTijd: null });
    return true;
  }
  /* slimme kiezer bij "Behoefte van de klant": de beste 3 direct, de rest in een zoekbare lijst per beschikbaarheid */
  function kwKiesLijst(drawer, need, index) {
    const q = String(drawer.needQ || '').trim().toLowerCase(), alle = need.suggesties || [];
    const lijst = alle.filter(x => !q || [x.naam, x.functie, x.status].filter(Boolean).join(' ').toLowerCase().includes(q));
    const groep = (titel, items) => items.length ? `<div class="kwpick-groep"><h5>${titel} <span>${items.length}</span></h5>${items.map(x =>
      `<button type="button" class="kwpick-rij ${x.status ? 'busy' : ''}" data-kw-suggest="${drawerEsc(x.id)}" data-kw-kind="${need.soort}" ${x.inhuur ? 'data-kw-ext="1"' : ''}><b>${x.inhuur ? '<span class="ihcode">INH</span> ' : ''}${drawerEsc(x.naam)}</b><small>${drawerEsc(x.functie || '')}</small>${x.status ? `<em>${drawerEsc(String(x.status).toLowerCase())}</em>` : ''}</button>`).join('')}</div>` : '';
    const vrij = lijst.filter(x => !x.status), bezet = lijst.filter(x => /gepland|gebruik/i.test(x.status || '')), weg = lijst.filter(x => x.status && !/gepland|gebruik/i.test(x.status));
    return `<div class="kwpick" data-kw-pick="${index}"><input type="search" class="kwpick-zoek" data-kw-needq="${index}" value="${drawerEsc(drawer.needQ || '')}" placeholder="Zoek op naam of functie…" aria-label="Zoek kandidaat">
      <div class="kwpick-lijst">${groep('Beschikbaar', vrij)}${groep(need.soort === 'mens' ? 'Al ingepland op dat moment' : 'In gebruik op dat moment', bezet)}${groep(need.soort === 'mens' ? 'Afwezig' : 'Niet beschikbaar', weg) || ''}${lijst.length ? '' : '<p class="hint">Niemand gevonden.</p>'}</div></div>`;
  }
  function ihRijHTML(x, i, draft, locked) {
    const dis = locked ? 'disabled' : '', soort = x.soort, lev = x.leverancierNaam || ((data.leveranciers || []).find(l => l.id === x.leverancierId) || {}).bedrijfsnaam || '';
    const titel = soort === 'personeel' ? 'Inhuur personeel' : soort === 'materieel' ? 'Inhuur' : 'Inkoop';
    const functies = [...new Set([...data.mw.map(m => m.functie).filter(Boolean), x.functie].filter(Boolean))].sort((p, q) => p.localeCompare(q, 'nl'));
    return `<div class="ihrij ${soort} ${x.contractnummer ? '' : 'open'}"><div class="ihkop"><b>${titel}</b><select data-kw-ih="${i}" data-f="status" aria-label="Status" ${dis}>${IH_ST[soort].map(st => `<option ${st === x.status ? 'selected' : ''}>${st}</option>`).join('')}</select><button type="button" class="btn ghost sm" data-kw-ihdel="${i}" aria-label="Weghalen" ${dis}>✕</button></div>
      <div class="ihvelden">${soort === 'personeel' ? `<label class="f">Functie<select data-kw-ih="${i}" data-f="functie" ${dis}><option value="">— kies —</option>${functies.map(f => `<option ${f === x.functie ? 'selected' : ''}>${drawerEsc(f)}</option>`).join('')}</select></label><label class="f">Naam <span class="fnote">mag later</span><input data-kw-ih="${i}" data-f="naam" value="${drawerEsc(x.naam || '')}" ${dis}></label><label class="f">Telefoon<input data-kw-ih="${i}" data-f="telefoon" value="${drawerEsc(x.telefoon || '')}" inputmode="tel" ${dis}></label>`
        : soort === 'materieel' ? `<label class="f">Soort<select data-kw-ih="${i}" data-f="naam" ${dis}><option value="">— kies —</option>${[...new Set([...data.types.map(t => t.naam), x.naam].filter(Boolean))].map(t => `<option ${t === x.naam ? 'selected' : ''}>${drawerEsc(t)}</option>`).join('')}</select></label>`
        : `<label class="f">Materiaal<input data-kw-ih="${i}" data-f="naam" value="${drawerEsc(x.naam || '')}" ${dis}></label><label class="f kort">Aantal<input data-kw-ih="${i}" data-f="aantal" class="num" value="${drawerEsc(x.aantal ?? 1)}" ${dis}></label>`}
        <label class="f">Leverancier<input data-kw-ihlev="${i}" list="kw_levs" value="${drawerEsc(lev)}" autocomplete="off" ${dis}></label>
        <label class="f">${soort === 'materiaal' ? 'Order- / contractnummer' : soort === 'personeel' ? 'Inhuurcontract' : 'Contractnummer'} *<input data-kw-ih="${i}" data-f="contractnummer" value="${drawerEsc(x.contractnummer || '')}" class="${x.contractnummer ? '' : 'leegveld'}" ${dis}></label>
        <label class="f kort">${soort === 'personeel' ? 'Tarief (€)' : 'Kosten (€)'}<input data-kw-ih="${i}" data-f="bedrag" class="num" inputmode="decimal" value="${drawerEsc(x.bedrag ?? '')}" ${dis}></label>
        <label class="f kort">${soort === 'materiaal' ? 'Eenheid' : 'Per'}<select data-kw-ih="${i}" data-f="eenheid" ${dis}>${IH_PER[soort].map(v => `<option ${v === (x.eenheid || IH_PER[soort][0]) ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        ${soort === 'materieel' ? `<label class="f">Bediener / meenemer<select data-kw-ih="${i}" data-f="bedienerId" ${dis}><option value="">— niemand —</option>${draft.people.filter(p => p.medewerkerId).map(p => `<option value="${drawerEsc(p.medewerkerId)}" ${p.medewerkerId === x.bedienerId ? 'selected' : ''}>${drawerEsc(mwNaam(p.medewerkerId))}</option>`).join('')}</select></label>` : ''}
      </div></div>`;
  }
  function drawerHTML(drawer) {
    const windowData = drawer.data, draft = drawer.draft, order = windowData.werkopdracht;
    const status = windowData.status, locked = !ctx.canEdit || status === 'voorbij', started = status === 'bezig', dis = locked ? 'disabled' : '';
    const T = kwTijden(draft), bz = kwBezet(drawer), klant = windowData.klant || {};
    /* Behoefte van de klant: per regel de beste 3 kandidaten en een zoekbare kiezer met alle kandidaten */
    const behoefte = windowData.behoefte || [];
    const needLine = (need, index) => {
      const open = Math.max(0, need.aantal - need.gevuld), mens = need.soort === 'mens', sug = need.suggesties || [];
      const wie = (need.resources || []).map(r => r.pastNiet ? `<span class="afwijk" title="Past niet precies bij ${drawerEsc(need.label)}">⚠ ${drawerEsc(r.naam)} (${drawerEsc(r.reden || r.functie || 'past niet precies')})</span>` : drawerEsc(r.naam)).join(', ');
      const top = [...sug.filter(x => !x.status), ...sug.filter(x => x.status)].slice(0, 3), meer = sug.length - top.length, uit = drawer.needOpen === index;
      return `<div class="need ${open ? 'open' : 'ok'}"><div class="nt"><b>${need.aantal} × ${drawerEsc(need.label)}</b><span>${need.gevuld}/${need.aantal}</span></div>
        ${wie ? `<div class="who">${wie}</div>` : ''}
        ${open && !locked ? (sug.length ? `<div class="sugs">${top.map(item => `<button type="button" class="sug ${item.status ? 'busy' : ''}" data-kw-suggest="${drawerEsc(item.id)}" data-kw-kind="${need.soort}" ${item.inhuur ? 'data-kw-ext="1"' : ''}>+ ${item.inhuur ? '<span class="ihcode">INH</span> ' : ''}${drawerEsc(item.naam)}${item.status ? ` <small>${drawerEsc(String(item.status).toLowerCase())}</small>` : ''}</button>`).join('')}${meer > 0 || uit ? `<button type="button" class="sug meer" data-kw-needopen="${index}" aria-expanded="${uit}">${uit ? 'Inklappen ▴' : `Kies uit alle ${sug.length} ▾`}</button>` : ''}</div>${uit ? kwKiesLijst(drawer, need, index) : ''}`
          : `<div class="who">${mens ? 'Geen medewerker met deze functie en een geldig certificaat.' : 'Geen materieel van dit type beschikbaar.'}</div>`) : ''}</div>`;
    };
    const geordend = [...behoefte.filter(n => n.soort === 'mens'), ...behoefte.filter(n => n.soort !== 'mens')];
    const needs = geordend.map(n => needLine(n, behoefte.indexOf(n))).join('');
    const needsOpen = behoefte.some(need => need.gevuld < need.aantal);
    /* waarschuwingen zoals het prototype: afwezig, dubbel geboekt (met oplossen), certificaat/keuring */
    const W = windowData.waarschuwingen || [];
    const afwW = W.filter(w => w.soort === 'afwezig'), dubW = W.filter(w => w.soort === 'dubbel' || w.soort === 'dubbel_materieel'), cW = W.filter(w => w.soort === 'certificaat' || w.soort === 'keuring');
    const oplos = w => {
      if (w.soort !== 'dubbel_materieel' || locked) return '';
      const idx = draft.equipment.findIndex(x => x.materieelId === w.resourceId); if (idx < 0) return '';
      const r = data.mat.find(x => x.id === w.resourceId) || {}, vrij = data.mat.filter(x => x.categorieId && x.categorieId === r.categorieId && x.id !== r.id && !bz.t.has(x.id) && !bz.afw(x.id) && !draft.equipment.some(e => e.materieelId === x.id));
      return `<div class="oplos"><b>${drawerEsc(kwMatNaam(w.resourceId))} oplossen:</b>${vrij.length ? `<select data-kw-ruil="${idx}" aria-label="Ander stuk"><option value="">Ander beschikbaar stuk (${vrij.length})…</option>${vrij.map(v => `<option value="${v.id}">${drawerEsc(kwMatNaam(v.id))}</option>`).join('')}</select>` : `<span class="hint">geen eigen ${drawerEsc(r.type || 'stuk')} beschikbaar</span>`}<button type="button" class="btn sm" data-kw-inhuurmat="${idx}">Inhuren</button><span class="hint">of versleep de klus op het planbord</span></div>`;
    };
    const warnHTML = `${status === 'bezig' ? '<div class="warnbox geel"><b>Deze klus is al begonnen</b><br>Datum en starttijd liggen vast. Mensen, materieel en de eindtijd kun je nog aanpassen.</div>' : ''}
      ${status === 'voorbij' ? '<div class="warnbox geel"><b>Deze klus is voorbij</b><br>De planning kan niet meer gewijzigd worden. Leg afwijkingen vast op de werkbon.</div>' : ''}
      ${afwW.length ? `<div class="warnbox"><b>Afwezig op deze klus</b><br>${afwW.map(w => drawerEsc(w.tekst)).join('<br>')}${locked ? '' : `<div class="row"><button type="button" class="btn sm" data-kw-vervang="1">Vervanging regelen</button></div>`}</div>` : ''}
      ${dubW.length ? `<div class="warnbox"><b>Dubbel geboekt</b><br>${dubW.map(w => drawerEsc(w.tekst)).join('<br>')}${dubW.map(oplos).join('')}</div>` : ''}
      ${cW.length ? `<div class="warnbox geel"><b>Certificaat of keuring verlopen</b><br>${cW.map(w => drawerEsc(w.tekst)).join('<br>')}</div>` : ''}`;
    /* medewerkers: keuzelijst in groepen (beschikbaar / al ingepland / afwezig), chips met eigen tijd */
    const nodig = behoefte.filter(n => n.soort === 'mens').reduce((a, n) => a + n.aantal, 0), aantalMens = draft.people.length;
    const vol = nodig > 0 && aantalMens >= nodig;
    const vrijeMw = data.mw.filter(m => !draft.people.some(p => p.medewerkerId === m.id));
    const groepMw = g => vrijeMw.filter(m => (bz.afw(m.id) ? 2 : bz.m.has(m.id) ? 1 : 0) === g);
    const mwSelect = `<select data-kw-add-person class="mwadd" aria-label="Medewerker toevoegen" ${locked ? 'disabled' : ''}><option value="">+ Medewerker toevoegen…</option>${[[0, 'Beschikbaar'], [1, 'Al ingepland op dat moment'], [2, 'Afwezig']].map(([g, l]) => { const lst = groepMw(g); return lst.length ? `<optgroup label="${l}">${lst.map(m => `<option value="${drawerEsc(m.id)}">${drawerEsc(m.naam)}${m.functie ? ' · ' + drawerEsc(m.functie) : ''}</option>`).join('')}</optgroup>` : ''; }).join('')}</select>`;
    const chips = draft.people.map((p, i) => {
      const naam = kwPersoonNaam(drawer, p), af = p.medewerkerId && bz.afw(p.medewerkerId), dub = p.medewerkerId && bz.m.has(p.medewerkerId), sl = kwSleutel(p), n = draft.equipment.filter(x => sl && kwSleutel(x) === sl).length, eig = !!(p.startTijd || p.eindTijd);
      return `<span class="mwchip ${sl && drawer.pick === sl ? 'pick-on' : ''} ${af || dub ? 'let' : ''}" ${sl && !locked ? `draggable="true" data-kw-mwchip="${drawerEsc(sl)}"` : ''} title="${p.medewerkerId ? 'Sleep naar een materieelstuk hieronder' : 'Inhuurmedewerker · sleep naar een materieelstuk hieronder'}${af ? ' · afwezig: ' + drawerEsc(af.type) : dub ? ' · staat ook op een andere klus' : ''}"><i class="grip" aria-hidden="true">${p.medewerkerId ? '⋮⋮' : drawerEsc(ihGrip(p.inhuurmedewerkerId))}</i>${drawerEsc(naam)}${n ? `<small>${n}</small>` : ''}${af ? ` <span class="chip afw" style="--kc:var(--${afwKleur(af.type)})">${drawerEsc(af.type)}</span>` : ''}<button type="button" class="ot ${eig ? 'on' : ''}" data-kw-tijd="${i}" title="${eig ? 'Eigen tijd: ' + hhmm(p.startTijd || draft.start) + '–' + hhmm(p.eindTijd || draft.end) + ' · klik om aan te passen' : 'Andere tijd voor deze medewerker'}" ${dis}>⏱</button><button type="button" class="ot ev ${p.eigenVervoer ? 'on' : ''}" data-kw-ev="${i}" aria-pressed="${!!p.eigenVervoer}" title="${p.eigenVervoer ? 'Rijdt met eigen vervoer · klik om weer met VSVK mee te gaan' : 'Gaat mee met VSVK · klik voor eigen vervoer'}" ${dis}>${AUTO_SVG}<span>Eigen vervoer</span></button><button type="button" class="x" data-kw-remove-person="${i}" aria-label="Weghalen" ${locked || started ? 'disabled' : ''}>✕</button></span>`;
    }).join('');
    const tp = drawer.tijdOpen != null ? draft.people[drawer.tijdOpen] : null;
    const otpanel = tp ? `<div class="otpanel"><div class="otkop"><b>⏱ Eigen tijd · ${drawerEsc(kwPersoonNaam(drawer, tp))}</b><button type="button" class="btn sm ghost" data-kw-tijd="${drawer.tijdOpen}" aria-label="Sluiten">✕</button></div>
      <div class="fg t2"><label class="f">Aanwezig op locatie<select data-kw-ot="start" ${dis}>${kwKwartieren(hhmm(tp.startTijd || draft.start))}</select></label><label class="f">Eind op locatie<select data-kw-ot="eind" ${dis}>${kwKwartieren(hhmm(tp.eindTijd || draft.end))}</select></label></div>
      <p class="hint" style="margin:4px 0">De rest van de ploeg: ${tijd(T.aanwezig % 24)}–${tijdD(T.eindLoc)}.</p>${tp.startTijd || tp.eindTijd ? `<button type="button" class="btn sm" data-kw-otreset="1" ${dis}>Terug naar de tijd van de ploeg</button>` : ''}</div>` : '';
    const evpanel = draft.people.some(p => p.eigenVervoer) ? `<div class="otpanel evpanel"><div class="otkop"><b>${AUTO_SVG} Eigen vervoer</b><span class="hint">kilometers heen en terug samen</span></div>${draft.people.map((p, i) => p.eigenVervoer ? `<label class="evrij"><span>${drawerEsc(kwPersoonNaam(drawer, p))}</span><input type="number" id="kw_ev_${i}" class="num" min="0" max="2000" step="1" inputmode="numeric" data-kw-evkm="${i}" value="${p.eigenVervoerKm ?? ''}" placeholder="0" aria-label="Kilometers ${drawerEsc(kwPersoonNaam(drawer, p))}" ${dis}> km</label>` : '').join('')}<p class="hint" style="margin:4px 0 0">Komt op de werkbon. De werkelijk gereden kilometers gaan naar de klant en, bij een zzp'er, op de self-bill.</p></div>` : '';
    const ihVan = soort => draft.hire.map((x, i) => x.soort === soort ? ihRijHTML(x, i, draft, locked) : '').join('');
    const matRows = draft.equipment.map((x, i) => `<div class="mrow"><select data-kw-matsel="${i}" aria-label="Materieel" ${dis}>${data.mat.filter(t => t.id === x.materieelId || !draft.equipment.some(e => e.materieelId === t.id)).map(t => `<option value="${t.id}" ${t.id === x.materieelId ? 'selected' : ''}>${drawerEsc(kwMatNaam(t.id))}${t.id !== x.materieelId && (bz.t.has(t.id) || bz.afw(t.id)) ? ' (bezet)' : ''}</option>`).join('')}</select>
      <div class="matzone ${kwSleutel(x) ? 'vol' : ''} ${drawer.pick ? 'wacht' : ''}" ${locked ? '' : `data-kw-zone="${i}" role="button" tabindex="0"`} aria-label="Medewerker voor dit stuk">${kwSleutel(x) ? `<span class="mwchip in"><span class="mwnaam" title="${drawerEsc(kwBedienerNaam(drawer, x))}">${drawerEsc(kwBedienerNaam(drawer, x))}</span>${locked ? '' : `<button type="button" class="x" data-kw-matlos="${i}" aria-label="Loskoppelen">✕</button>`}</span>` : `<span class="leegz">${drawer.pick ? 'klik om ' + drawerEsc(String(kwPickNaam(drawer, drawer.pick)).split(' ')[0]) + ' te koppelen' : 'sleep medewerker hierheen'}</span>`}</div>
      <button type="button" class="btn ghost" data-kw-remove-equipment="${i}" aria-label="Verwijder" ${dis}>✕</button></div>`).join('');
    const besteller = order.bestellerNaam ? { naam: order.bestellerNaam, telefoon: order.bestellerTelefoon, email: order.bestellerEmail, eigen: true } : klant.standaardBesteller;
    const kinfo = besteller || klant.adres || klant.opmerkingen ? `<div class="kinfo">${besteller ? `<div>${besteller.eigen ? 'Besteller: ' : ''}${drawerEsc(besteller.naam)}${besteller.telefoon ? ' · ' + drawerEsc(besteller.telefoon) : ''}${besteller.email ? ' · ' + drawerEsc(besteller.email) : ''}</div>` : ''}${klant.adres ? `<span>${drawerEsc(klant.adres)}</span>` : ''}${klant.opmerkingen ? `<span>${drawerEsc(klant.opmerkingen)}</span>` : ''}</div>` : '';
    const customers = (windowData.opties?.klanten || []).map(item => `<option value="${item.id}" ${String(draft.klantId) === String(item.id) ? 'selected' : ''}>${drawerEsc(item.naam)}</option>`).join('');
    const adres = [draft.address, [draft.postcode, draft.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || klant.adres || '';
    const mapsUrl = draft.maps ? (/^https?:/i.test(draft.maps) ? draft.maps : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(draft.maps)) : adres ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(adres) : '';
    const tarieven = data.tarieven || [], rate = draft.rate || {}, huidig = windowData.klus.tarief;
    const tariefOpts = `<option value="">— geen —</option>${tarieven.map(t => `<option value="s:${t.standaardTariefId}" ${rate.standaardTariefId === t.standaardTariefId ? 'selected' : ''}>${drawerEsc(t.functie)} · € ${Number(t.prijs).toFixed(2).replace('.', ',')}/${drawerEsc(t.eenheid || 'uur')}</option>`).join('')}${huidig && huidig.klantTariefId ? `<option value="k:${huidig.klantTariefId}" ${rate.klantTariefId === huidig.klantTariefId ? 'selected' : ''}>${drawerEsc(huidig.naam)} · € ${Number(huidig.bedrag).toFixed(2).replace('.', ',')}/${drawerEsc(huidig.eenheid || 'uur')} (klanttarief)</option>` : ''}${huidig && huidig.standaardTariefId && !tarieven.some(t => t.standaardTariefId === huidig.standaardTariefId) ? `<option value="s:${huidig.standaardTariefId}" selected>${drawerEsc(huidig.naam)} · € ${Number(huidig.bedrag).toFixed(2).replace('.', ',')}/${drawerEsc(huidig.eenheid || 'uur')}</option>` : ''}`;
    const artikelen = data.artikelen || [];
    return `<div class="scrim" data-kw-close></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="Klus bewerken">
      <div class="dhead"><div><h2>${drawerEsc(order.klant || 'Klus')}</h2><small>${drawerEsc(langeDatum(windowData.datumOpLocatie))} · ${windowData.klus.zonderTijd ? 'zonder vaste tijd' : tijdD(T.vertrek) + '–' + tijdD(T.terug)}</small></div><button type="button" class="btn ghost" data-kw-close aria-label="Sluiten">✕</button></div>
      <div class="dbody" tabindex="0">
        <div class="werkinfo"><span>Werkopdracht <span class="wonr">${drawerEsc(order.nummer || '')}</span> <b>${drawerEsc(order.korteWerkomschrijving || order.klant || '')}</b></span><button type="button" class="btn sm" data-kw-workorder>Werkopdracht bewerken</button></div>
        ${warnHTML}
        ${needs ? `<div class="fsec" style="border-top:0;padding-top:0"><div class="hd"><h3>Behoefte van de klant</h3>${needsOpen ? (locked ? '' : '<button type="button" class="btn sm primary" data-kw-autovul title="Vult de open plekken met de best passende beschikbare mensen en materieel (nog niet opgeslagen)">⚡ Vul aan</button>') : '<span class="chip ws-vol">volledig gepland</span>'}</div>${needs}</div>` : ''}
        <div class="fsec"><div class="hd"><h3>Medewerkers op deze klus</h3><span class="hint">${aantalMens}</span></div>
          ${vol ? `<div class="volmsg"><span>${aantalMens > nodig ? `<b>${aantalMens - nodig} te veel</b> ten opzichte van de werkopdracht.` : `Klus is vol: <b>${nodig} van ${nodig}</b> mensen.`} Extra medewerker nodig? Pas het aantal aan in de werkopdracht.</span><button type="button" class="btn sm" data-kw-workorder>${drawerEsc(order.nummer || 'Werkopdracht')} aanpassen</button></div>` : mwSelect}
          <div class="picks">${chips}</div>${otpanel}${evpanel}
        </div>
        <div class="fsec ihsec"><div class="hd"><h3>Inhuur personeel</h3><button type="button" class="btn sm" data-kw-ihplus="personeel" ${dis}>+ Inhuur personeel</button></div>
          ${draft.hire.some(x => x.soort === 'personeel') ? '' : '<p class="hint" style="margin:0">Mensen van een bureau, onderaannemer of zzp\'er die niet op je planning staan. Ze krijgen een eigen werkbon.</p>'}${ihVan('personeel')}</div>
        <div class="fsec"><div class="hd"><h3>Koppel medewerker aan materieel</h3><button type="button" class="btn sm" data-kw-add-equipment ${data.mat.length && !locked ? '' : 'disabled'}>+ Materieel</button></div>
          ${draft.equipment.length && draft.people.length ? '<p class="hint" style="margin:-2px 0 4px">Sleep een medewerker van hierboven op het materieelstuk. Op een tablet: tik eerst de naam, dan het stuk.</p>' : ''}
          ${matRows || '<p class="hint" style="margin:0">Nog geen materieel op deze klus.</p>'}</div>
        <div class="fsec ihsec"><div class="hd"><h3>Inhuur materieel</h3><button type="button" class="btn sm" data-kw-ihplus="materieel" ${dis}>+ Inhuur materieel</button></div><datalist id="kw_levs">${(data.leveranciers || []).filter(l => l.actief !== false).map(l => `<option value="${drawerEsc(l.bedrijfsnaam)}">`).join('')}</datalist>
          ${draft.hire.some(x => x.soort === 'materieel') ? '' : '<p class="hint" style="margin:0">Materieel huren dat VSVK niet heeft of dat al gepland is? Leg het hier vast met het contractnummer, voor de factuur.</p>'}${ihVan('materieel')}</div>
        <h3 class="ladekop">Werkopdracht &amp; tijden</h3>
        ${windowData.klus.zonderTijd ? '<p class="hint">Deze klus heeft geen vaste tijd. De tijden hieronder zijn alleen een richtlijn voor de duur en geven geen conflict.</p>' : ''}
        <label class="f">Klant<select data-kw-field="klantId" ${dis}>${customers}</select></label>
        ${kinfo}
        <label class="f">Korte werkomschrijving<input data-kw-field="shortDescription" value="${drawerEsc(draft.shortDescription)}" ${dis}></label>
        <label class="f">Ordernummer klant<input data-kw-field="orderNumbersText" value="${drawerEsc((draft.orderNumbers || []).join('; '))}" placeholder="Meerdere scheiden met ;" ${dis}></label>
        <div class="fg"><label class="f">Datum op locatie<input type="date" data-kw-field="date" value="${drawerEsc(draft.date)}" ${locked || started ? 'disabled' : ''}></label></div>
        <div class="fg t4">
          <label class="f">Starttijd op locatie<select data-kw-field="start" ${locked || started ? 'disabled' : ''}>${kwKwartieren(hhmm(draft.start))}</select></label>
          <label class="f">Werktijd (u)<input type="number" data-kw-field="werk" class="num" min="0.25" max="24" step="0.25" value="${T.werk}" ${dis}></label>
          <label class="f">Reis heen (min)<input type="number" data-kw-field="travelOut" class="num" min="0" max="600" step="5" value="${draft.travelOut}" ${locked || started ? 'disabled' : ''}></label>
          <label class="f">Reis terug (min)<input type="number" data-kw-field="travelBack" class="num" min="0" max="600" step="5" value="${draft.travelBack}" ${dis}></label>
        </div>
        <div class="tl zacht"><div><small>Vertrek VSVK</small><b>${tijdD(T.vertrek)}</b></div><div><small>Aanwezig op locatie</small><b>${tijdD(T.aanwezig)}</b></div><div><small>Eind op locatie</small><b>${tijdD(T.eindLoc)}</b></div><div><small>Terug op VSVK</small><b>${tijdD(T.terug)}</b></div></div>
        <div class="f">Kleur<div class="colors">${KW_KLEUREN.map((c, i) => `<button type="button" data-kw-kleur="${c}" style="--c:${c}" aria-pressed="${String(draft.color).toLowerCase() === c}" aria-label="Kleur ${i + 1}" ${dis}></button>`).join('')}</div></div>
        <label class="f">Werkomschrijving<textarea data-kw-field="description" rows="3" ${dis}>${drawerEsc(draft.description)}</textarea></label>
        <label class="f">Werkadres (als anders)<span class="adresrij"><input data-kw-field="address" value="${drawerEsc(draft.address)}" placeholder="${drawerEsc(klant.adres || '')}" ${dis}>${mapsUrl ? `<a class="btn sm mapsbtn" href="${drawerEsc(mapsUrl)}" target="_blank" rel="noopener" title="Open in Google Maps">📍 Kaart</a>` : ''}</span></label>
        <div class="fg t2"><label class="f">Postcode<input data-kw-field="postcode" value="${drawerEsc(draft.postcode)}" ${dis}></label><label class="f">Plaats<input data-kw-field="city" value="${drawerEsc(draft.city)}" ${dis}></label></div>
        <label class="f">Google Maps-locatie<input data-kw-field="maps" value="${drawerEsc(draft.maps)}" placeholder="Maps-link of coördinaten" ${dis}></label>
        <div class="bestel"><h3>Contactpersoon op locatie</h3>
          <div class="fg t2"><label class="f">Naam<input data-kw-field="contactName" value="${drawerEsc(draft.contactName)}" ${dis}></label><label class="f">Telefoon<input data-kw-field="contactPhone" value="${drawerEsc(draft.contactPhone)}" inputmode="tel" ${dis}></label></div></div>
        <label class="f">Instructies voor de ploeg<textarea data-kw-field="instructions" rows="2" ${dis}>${drawerEsc(draft.instructions)}</textarea></label>
        <label class="f">Tarief<select data-kw-tarief ${dis}>${tariefOpts}</select></label>
        <div class="fsec"><div class="hd"><h3>Materialen / artikelen</h3><button type="button" class="btn sm" data-kw-add-material ${artikelen.length && !locked ? '' : 'disabled'}>+ Artikel</button></div>
          ${draft.materials.map((x, i) => `<div class="lrow art"><select data-kw-artsel="${i}" ${dis}>${!x.artikelId ? `<option value="" selected>${drawerEsc(x.omschrijving || 'Kies materiaal…')}</option>` : ''}${artikelen.map(a2 => `<option value="${a2.id}" ${a2.id === x.artikelId ? 'selected' : ''}>${drawerEsc(a2.naam)}${a2.categorie ? ' · ' + drawerEsc(a2.categorie) : ''}</option>`).join('')}</select><input type="number" class="num" step="any" min="0" data-kw-artqty="${i}" value="${drawerEsc(x.aantal)}" aria-label="Aantal ${drawerEsc(x.eenheid || '')}" ${dis}><button type="button" class="btn ghost" data-kw-remove-material="${i}" aria-label="Verwijder" ${dis}>✕</button></div>`).join('') || '<p class="hint">Geen materialen gepland.</p>'}
          ${ihVan('materiaal')}
          <button type="button" class="btn sm" data-kw-ihplus="materiaal" title="Materiaal dat niet op voorraad is en ingekocht wordt" ${dis}>+ Inkoop materiaal</button>
        </div>
      </div>
      <div class="dfoot">
        <div class="row"><button type="button" class="btn primary" data-kw-save ${locked || drawer.saving ? 'disabled' : ''}>${drawer.saving ? 'Opslaan…' : 'Opslaan'}</button><button type="button" class="btn" data-kw-werkbonnen>Werkbonnen</button><span class="hint kwstat">${drawerDirty(drawer) ? 'Niet opgeslagen' : ''}</span></div>
        <div class="row">${ctx.canEdit ? `<button type="button" class="btn sm danger" data-kw-delete ${drawer.saving ? 'disabled' : ''}>Gaat niet door…</button>` : ''}</div>
      </div>
    </aside>`;
  }
  function renderDrawer() {
    if (!ctx || !ui.drawer) return;
    const body = ctx.container.querySelector('.kw-overlay .dbody');
    const scrollTop = body?.scrollTop || 0;
    const overlay = ctx.container.querySelector('.kw-overlay');
    if (overlay) overlay.innerHTML = drawerHTML(ui.drawer);
    const nextBody = ctx.container.querySelector('.kw-overlay .dbody');
    if (nextBody) nextBody.scrollTop = scrollTop;
  }
  async function openEditor(jobId) {
    sluitSnel();
    try {
      const [windowData] = await Promise.all([ctx.request(`/api/planning/planbord/klussen/${encodeURIComponent(jobId)}/venster`),
        data.tarieven ? null : ctx.request('/api/planning/tarieven').then(r => { data.tarieven = (r || []).filter(t => t.actief !== false); }).catch(() => { data.tarieven = []; }),
        data.leveranciers ? null : ctx.request('/api/planning/leveranciers').then(r => { data.leveranciers = r || []; }).catch(() => { data.leveranciers = []; }),
        data.inhuurLijst ? null : ctx.request('/api/planning/inhuurmedewerkers').then(r => { data.inhuurLijst = r || []; data.inhuur = r || []; }).catch(() => { data.inhuurLijst = []; })]);
      const draft = vensterConcept(windowData);
      ui.drawer = { data: windowData, draft, initial: JSON.stringify(draft), warnings: windowData.waarschuwingen || [], saving: false };
      render();
      const dialog = ctx.container.querySelector('.kw-overlay .drawer');
      dialog?.querySelector('[data-kw-close]')?.focus();
    } catch (error) {
      toast(foutTekst(error, 'Klusvenster openen mislukt'), true);
    }
  }
  function closeEditor(force = false) {
    if (!ui.drawer) return;
    if (!force && drawerDirty(ui.drawer) &&
        !window.confirm('Wijzigingen niet opgeslagen. Sluiten zonder opslaan?')) return;
    ui.drawer = null;
    render();
  }
  /* tijden voor de API: altijd uu:mm:ss; de server weigert uu:mm uit een tijdveld met een kale 400 */
  const klokApi = v => { const h = ts(v); return h == null ? null : apiTijd(h); };
  const mensenApi = people => (people || []).map(p => ({ ...p, startTijd: klokApi(p.startTijd), eindTijd: klokApi(p.eindTijd) }));
  const herberekenWrite = draft => ({
    datum: draft.date, startOpLocatie: klokApi(draft.start), eindOpLocatie: klokApi(draft.end),
    reisHeenMinuten: +draft.travelOut || 0, reisTerugMinuten: +draft.travelBack || 0,
    medewerkers: mensenApi(draft.people), materieel: draft.equipment
  });
  function windowWrite(drawer) {
    const draft = drawer.draft, original = drawer.data;
    return {
      datum: draft.date, startOpLocatie: klokApi(draft.start), eindOpLocatie: klokApi(draft.end),
      reisHeenMinuten: +draft.travelOut || 0, reisTerugMinuten: +draft.travelBack || 0,
      pauzeMinuten: +draft.pause || 0, klantId: +draft.klantId,
      omschrijving: draft.shortDescription, korteWerkomschrijving: draft.shortDescription,
      werkInhoud: draft.description || null, instructies: draft.instructions || null,
      werkadres: draft.address || null, werkPostcode: draft.postcode || null, werkPlaats: draft.city || null,
      gpsLocatie: draft.maps || null, contactLocatieNaam: draft.contactName || null,
      contactLocatieTelefoon: draft.contactPhone || null, kleur: draft.color,
      medewerkers: mensenApi(draft.people), materieel: draft.equipment, materialen: draft.materials,
      inhuurRegels: draft.hire, ordernummers: draft.orderNumbers, tarief: draft.rate,
      werkopdrachtId: original.werkopdrachtId
    };
  }
  async function saveEditor() {
    const drawer = ui.drawer;
    if (!drawer || drawer.saving || !ctx.canEdit) return;
    const zonder = drawer.draft.hire.filter(x => !String(x.contractnummer || '').trim());
    if (zonder.length) { toast('Vul bij elke inhuur- of inkoopregel het contractnummer in (verplicht voor de factuur).', true); ctx.container.querySelector('.ihrij .leegveld')?.focus(); return; }
    drawer.saving = true; renderDrawer();
    try {
      const saved = await ctx.request(`/api/planning/planbord/klussen/${encodeURIComponent(drawer.data.klusId)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': drawer.data.eTag },
        body: JSON.stringify(windowWrite(drawer))
      });
      ui.drawer = null;
      toast('Klus opgeslagen');
      ui.datum = saved.datumOpLocatie || drawer.draft.date;
      await laad();
    } catch (error) {
      drawer.saving = false;
      if (error.status === 412) {
        toast('De werkopdracht is intussen gewijzigd. Je concept is bewaard; sluit en open de klus opnieuw om te vergelijken.', true);
      } else toast(foutTekst(error, 'Opslaan mislukt'), true);
      renderDrawer();
    }
  }
  /* zelfde venster als in Werkopdrachten; hierna staat het bord weer op de nieuwste stand */
  function gaatNietDoor(orderId, klusId, onbewaard) {
    window.VsvkNietDoor.open({ request: ctx.request, toast, orderId, klusId, onbewaard, klaar: async () => { ui.drawer = null; sluitSnel(); await laad(); } });
  }
  function scheduleRecalculate() {
    clearTimeout(recalcTimer);
    recalcTimer = setTimeout(async () => {
      const drawer = ui.drawer;
      if (!drawer || !ctx.canEdit) return;
      try {
        const warnings = await ctx.request(`/api/planning/planbord/klussen/${encodeURIComponent(drawer.data.klusId)}/venster/herbereken`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(herberekenWrite(drawer.draft))
        });
        if (ui.drawer === drawer) {
          drawer.data.waarschuwingen = warnings;
          renderDrawer();
        }
      } catch (error) {
        toast('Waarschuwingen herberekenen mislukt: ' + error.message, true);
      }
    }, 150);
  }

  /* ---------- tekenen ---------- */
  function render() {
    if (!ctx || !ctx.container) return;
    const actief = document.activeElement, id = actief && actief.id && ctx.container.contains(actief) ? actief.id : '';
    const gs = ctx.container.querySelector('#gridscroll'), sl = gs ? gs.scrollLeft : null, st = gs ? gs.scrollTop : null;
    const poolList = ctx.container.querySelector('.pool-list'), pst = poolList ? poolList.scrollTop : 0;
    const ocBody = ctx.container.querySelector('.ocmodal .mbody'), ocst = ocBody ? ocBody.scrollTop : 0;
    ctx.container.style.setProperty('--hw', HW() + 'px'); ctx.container.style.setProperty('--lane', LN() + 'px'); ctx.container.style.setProperty('--mlane', MLN() + 'px');
    ctx.container.innerHTML = `<div class="${ui.compact ? 'compact' : ''}">${paginaHTML()}<div id="hkaart" role="tooltip" hidden></div><div id="snelkaart" role="dialog" aria-label="Klus snel koppelen" hidden></div>${memoPaneelHTML()}<div class="kw-overlay"></div>${ocVensterHTML()}</div>`;
    const ocB2 = ctx.container.querySelector('.ocmodal .mbody'); if (ocB2) ocB2.scrollTop = ocst;
    const g2 = ctx.container.querySelector('#gridscroll');
    if (g2) { g2.scrollLeft = sl != null ? sl : (ui.week ? 0 : Math.max(0, (6 - PBA()) * HW() - 10)); if (st != null) g2.scrollTop = st; }
    const p2 = ctx.container.querySelector('.pool-list'); if (p2) p2.scrollTop = pst;
    if (ui.pn) renderPn();
    memoPlaats();
    vasteDatumBreedte();
    if (id) { const n = document.getElementById(id); if (n) { n.focus({ preventScroll: true }); try { if (n.setSelectionRange) n.setSelectionRange(n.value.length, n.value.length); } catch { /* geen selectie */ } } }
    if (ui.snel) {
      // na opslaan kan een klus (oude API) een nieuw id hebben: zoek dan dezelfde werkopdracht op dezelfde dag
      if (!data.klussen.some(x => x.id === ui.snel) && ui.snelWerk) { const z = data.klussen.find(x => x.werkId === ui.snelWerk && x.datum === ui.snelDatum); if (z) ui.snel = z.id; }
      openSnel(ui.snel, null);
    }
    if (ui.drawer) renderDrawer();
    lichtOp();
  }

  /* ---------- slepen ---------- */
  function ghostTekst(dr) {
    if (dr.type === 'vr') { const o = data.alleVoorraad.find(x => x.id === dr.id) || {}; return [o.nummer, o.klant].filter(Boolean).join(' · '); }
    if (dr.type === 'mw') return mwNaam(dr.id);
    if (dr.type === 'ih') return ihNaam(dr.id);
    if (dr.type === 'mat') return matNaam(dr.id);
    if (dr.type === 'art') return (data.artikelen.find(a => a.id === dr.id) || {}).naam || '';
    if (dr.type === 'ploeg') return (ploegVan(dr.id) || {}).naam || 'Ploeg';
    return '';
  }
  function dropTip(e, tekst, ok) {
    let t = document.getElementById('droptip');
    if (!tekst) { if (t) t.remove(); if (drag && drag.ghost) drag.ghost.classList.remove('ok', 'nee'); return; }
    if (!t) { t = document.createElement('div'); t.id = 'droptip'; t.setAttribute('role', 'status'); ctx.container.appendChild(t); }
    t.className = ok ? 'ok' : 'nee'; t.textContent = (ok ? '✓ Laat los: ' : '✕ ') + tekst;
    t.style.left = Math.min(e.clientX + 16, window.innerWidth - t.offsetWidth - 8) + 'px'; t.style.top = (e.clientY + 34) + 'px';
    if (drag && drag.ghost) { drag.ghost.classList.toggle('ok', !!ok); drag.ghost.classList.toggle('nee', !ok); }
  }
  function wisHover() {
    ctx.container.querySelectorAll('.blok.target,.pi.ploeg.target').forEach(x => x.classList.remove('target'));
    ctx.container.querySelectorAll('.grow.drophover').forEach(r => r.classList.remove('drophover'));
    ctx.container.querySelectorAll('.pool.dropzone').forEach(p => p.classList.remove('dropzone'));
    ctx.container.querySelectorAll('.track.hover,.track.hovernee').forEach(t => t.classList.remove('hover', 'hovernee'));
    ctx.container.querySelectorAll('.slot').forEach(s => s.remove());
    ctx.container.querySelectorAll('#snelkaart.droptarget,#snelkaart .matzone.over,#snelkaart .skleeg.over').forEach(x => x.classList.remove('droptarget', 'over'));
  }
  function beginSleep() {
    drag.started = true; document.body.classList.add('dragging'); verbergHover();
    if (drag.type === 'resize') {
      drag.k = data.klussen.find(x => x.id === drag.id); if (!drag.k) return;
      drag.per = drag.from && !['_none', '_ovz'].includes(drag.from) ? drag.from : null;
      const kv = drag.per ? kVoor(drag.k, drag.per) : drag.k;
      drag.ns = kv.start; drag.ne = kv.start + kv.duur; drag.s0 = (parseFloat(drag.el.style.left) - 1) / HW(); drag.r0 = drag.el.getBoundingClientRect(); drag.el.classList.add('rzbezig'); drag.min = drag.k.rh + drag.k.rt + .25;
      return;
    }
    let g;
    if (['blok', 'matblok', 'artblok'].includes(drag.type)) { g = drag.el.cloneNode(true); g.style.position = 'fixed'; g.style.left = ''; g.style.top = ''; g.style.width = drag.el.offsetWidth + 'px'; g.classList.add('dragghost'); drag.el.classList.add('dim'); drag.k = data.klussen.find(x => x.id === drag.id); }
    else { g = document.createElement('div'); g.className = 'dragghost chipg'; g.textContent = ghostTekst(drag); }
    ctx.container.appendChild(g); drag.ghost = g;
    const sk = (ui.snel || ui.pn) && ctx.container.querySelector('#snelkaart'); if (sk) sk.classList.toggle('sleept-mw', drag.type === 'mw' || (!!ui.pn && drag.type === 'ih')), sk.classList.toggle('sleept-mat', drag.type === 'mat');
  }
  function beweeg(e) {
    if (drag.type === 'resize') {
      if (!drag.k) return;
      const h = snap(drag.s0 + (e.clientX - drag.r0.left) / HW());
      if (drag.rz === 'l') drag.ns = Math.max(PBA(), Math.min(drag.ne - drag.min, h)); else drag.ne = Math.min(PBE(), Math.max(drag.ns + drag.min, h));
      drag.gewijzigd = true;
      drag.el.style.left = (Math.max(PBA(), drag.ns) * HW() + 1) + 'px'; drag.el.style.width = ((drag.ne - Math.max(PBA(), drag.ns)) * HW() - 3) + 'px';
      const k = drag.k, wie = drag.per ? bedienerNaam(drag.per) : k.klant;
      return dropTip(e, wie + ': op locatie ' + tijdD(drag.ns + k.rh) + '–' + tijdD(drag.ne - k.rt) + ' (' + uren(drag.ne - drag.ns - k.rh - k.rt) + ' u)', true);
    }
    const g = drag.ghost;
    if (drag.type === 'blok') { g.style.left = (e.clientX - drag.grabX) + 'px'; g.style.top = (e.clientY - 14) + 'px'; } else { g.style.left = (e.clientX + 12) + 'px'; g.style.top = (e.clientY + 8) + 'px'; }
    wisHover();
    const t = document.elementFromPoint(e.clientX, e.clientY); drag.target = null; if (!t) return dropTip(e, '');
    const blok = t.closest('.blok[data-drag="blok"]'), track = t.closest('.track[data-mw]'), poolEl = t.closest('.pool');
    const wat = ghostTekst(drag) || 'item';
    const pnk = ui.pn && t.closest('#snelkaart');
    if (pnk) {
      if (!['mw', 'mat', 'ih'].includes(drag.type)) return dropTip(e, 'alleen mensen en materieel kunnen in een ploeg', false);
      const soort = drag.type === 'mat' ? 'mat' : 'mw', id = drag.type === 'ih' ? 'ext:' + drag.id : drag.id, zone = soort === 'mw' ? t.closest('[data-pnzone]') : null, op = zone ? zone.dataset.pnzone : null;
      pnk.classList.add('droptarget'); if (zone) zone.classList.add('over'); else { const vak = pnk.querySelector(soort === 'mat' ? '.skleeg.mat' : '.skleeg.mens'); if (vak) vak.classList.add('over'); }
      const al = conceptErbij({ leden: [...ui.pn.leden], materieel: ui.pn.materieel.map(x => ({ ...x })) }, soort, id, op);
      drag.target = al ? null : { kind: 'pn', soort, id, op };
      return dropTip(e, al ? wat + ' ' + al : op ? wat + ' bedient ' + matNaam(op) : wat + ' → ' + (ui.pn.naam.trim() || 'nieuwe ploeg'), !al && ctx.canEdit);
    }
    const sk = ui.snel && ['mw', 'mat', 'ih'].includes(drag.type) ? t.closest('#snelkaart') : null;
    if (sk) {
      const k = data.klussen.find(x => x.id === ui.snel); if (!k) return dropTip(e, '');
      if (sleepDicht(k.id)) return dropTip(e, SLEEP_DICHT, false);
      sk.classList.add('droptarget');
      const ex = t.closest('[data-skextra]');
      if (ex) {
        const mens = ex.dataset.skextra === 'mens', xid = ex.dataset.xid, naam = mens ? mwNaam(xid) : matNaam(xid);
        if (drag.id !== xid || (drag.type === 'mw') !== mens) { drag.target = null; return dropTip(e, 'sleep ' + naam + ' om de overcapaciteit te bevestigen', false); }
        // de behoefte gaat omhoog voor de eigen functie van de medewerker of de categorie van het materieel
        const waarde = mens ? ((data.alleMw.find(m => m.id === xid) || {}).functie || null) : ((data.alleMat.find(t => t.id === xid) || {}).categorieId || null);
        ex.classList.add('over'); drag.target = { kind: 'skextra', id: k.id, soort: ex.dataset.skextra, waarde };
        return dropTip(e, 'overcapaciteit bevestigen: ' + naam + (mens && waarde ? ' als ' + waarde : ''), ctx.canEdit && klusStatus(k) !== 'voorbij');
      }
      const zone = drag.type === 'mw' || drag.type === 'ih' ? t.closest('[data-skzone]') : null;
      if (zone) {
        const bev = !!zone.dataset.skbev;
        zone.classList.add('over'); drag.target = { kind: 'skmat', id: k.id, mat: zone.dataset.skzone, bev };
        return dropTip(e, bev ? 'overcapaciteit bevestigen: ' + wat + ' bedient ' + matNaam(zone.dataset.skzone) : wat + ' bedient ' + matNaam(zone.dataset.skzone), ctx.canEdit && klusStatus(k) !== 'voorbij');
      }
      const al = drag.type === 'mw' ? k.medewerkers.includes(drag.id) : drag.type === 'ih' ? k.inhuur.some(x => x.id === drag.id) : k.materieel.some(x => x.id === drag.id);
      // een leeg vak (behoefteregel): wat je erop loslaat komt precies in dat vak
      const plek = t.closest('[data-skplek]');
      if (plek && (plek.dataset.skplek === 'mat') === (drag.type === 'mat')) {
        const regel = (plek.dataset.skplek === 'mat' ? vulling(k).materieel : vulling(k).mensen).map(x => x.line).find(l => regelSleutel(l) === plek.dataset.lijn) || {};
        const past = drag.type === 'mat' ? matPast(drag.id, regel) : drag.type === 'ih' ? ihPast(drag.id, regel) : mwPast(drag.id, regel, k.datum);
        const reden = past ? '' : drag.type === 'mat' ? redenMat(drag.id, regel) : redenMw(drag.type === 'ih' ? 'ext:' + drag.id : drag.id, regel, k.datum);
        plek.classList.add('over');
        drag.target = { kind: al ? 'vak' : 'blok', id: k.id, mw: null, lijn: plek.dataset.lijn, vak: plek.dataset.vak };
        return dropTip(e, wat + ' → ' + plek.dataset.vak + (past ? '' : ' · ⚠ ' + reden), ctx.canEdit && klusStatus(k) !== 'voorbij');
      }
      drag.target = al ? null : { kind: 'blok', id: k.id, mw: null };
      return dropTip(e, al ? wat + ' staat al op deze klus' : wat + ' → ' + [(k.order || {}).nummer, k.klant].filter(Boolean).join(' · '), !al && ctx.canEdit && klusStatus(k) !== 'voorbij');
    }
    if (drag.type === 'blok' && poolEl && drag.from && drag.from !== '_none' && drag.from !== '_ovz') { poolEl.classList.add('dropzone'); drag.target = { kind: 'pool' }; return dropTip(e, bedienerNaam(drag.from) + ' van deze klus halen', ctx.canEdit); }
    if (drag.type === 'matblok' || drag.type === 'artblok') { if (poolEl) { poolEl.classList.add('dropzone'); drag.target = { kind: 'pool' }; return dropTip(e, 'van de klus halen', ctx.canEdit); } return dropTip(e, 'Sleep naar de lijst links om van de klus te halen', false); }
    if (['mw', 'mat', 'art', 'ih', 'ploeg'].includes(drag.type) && blok && sleepDicht(blok.dataset.id)) return dropTip(e, SLEEP_DICHT, false);
    if (['mw', 'mat', 'art', 'ih'].includes(drag.type) && blok) {
      blok.classList.add('target'); const row = blok.closest('.grow'); if (row) row.classList.add('drophover');
      drag.target = { kind: 'blok', id: blok.dataset.id, mw: blok.dataset.mw }; const k = data.klussen.find(x => x.id === blok.dataset.id) || {};
      return dropTip(e, wat + ' → ' + [(k.order || {}).nummer, k.klant].filter(Boolean).join(' · '), ctx.canEdit);
    }
    if (drag.type === 'vr' && track) {
      const o = data.alleVoorraad.find(x => x.id === drag.id) || {}, duur = voorraadDuur(o), mw = track.dataset.mw && !['_none', '_ovz'].includes(track.dataset.mw) ? track.dataset.mw : null;
      const tr = track.getBoundingClientRect(), h = Math.max(0, PBA(), Math.min(24 - duur, snap((e.clientX - tr.left) / HW()) + PBA())), past = ui.datum < vandaag(), afw = mw ? afwezigTekst(mw, ui.datum) : '', nee = past ? 'deze dag is voorbij' : afw;
      track.classList.add(nee ? 'hovernee' : 'hover');
      const s = document.createElement('div'); s.className = 'slot' + (nee ? ' nee' : ''); s.style.left = (h * HW() + 1) + 'px'; s.style.width = (Math.min(duur, PBE() - h) * HW() - 3) + 'px'; s.style.top = '4px';
      s.textContent = nee ? 'Kan niet: ' + nee : '± ' + uren(duur) + ' u · ' + (o.nummer || ''); track.appendChild(s);
      drag.target = nee ? null : { kind: 'track', h, mw };
      return dropTip(e, nee || wat + ' op ' + datumKort(ui.datum) + (mw ? ' bij ' + bedienerNaam(mw) : '') + ', zonder vaste tijd', !nee && ctx.canEdit);
    }
    if (drag.type === 'blok' && track && track.dataset.mw === '_ovz' && drag.from === '_none' && drag.el.closest('.track') === track) {
      const tr = track.getBoundingClientRect(), x = e.clientX - tr.left - drag.grabX, h = Math.max(PBA(), Math.min(23.75, snap(x / HW()) + PBA()));
      const k = drag.k, past = k.vrij ? ui.datum < vandaag() : absMs(ui.datum, h) < Date.now();
      track.classList.add(past ? 'hovernee' : 'hover');
      const s = document.createElement('div'); s.className = 'slot' + (past ? ' nee' : ''); s.style.left = (h * HW() + 1) + 'px'; s.style.width = (Math.min(k.duur, PBE() - h) * HW() - 3) + 'px'; s.style.top = '4px';
      s.textContent = past ? 'Kan niet: dit tijdstip is voorbij' : tijd(h) + '–' + tijdD(Math.min(PBE(), h + k.duur)); track.appendChild(s);
      drag.target = { kind: 'verplaats', h }; return dropTip(e, past ? 'dit tijdstip is voorbij' : 'verplaatsen naar ' + tijd(h), !past && ctx.canEdit);
    }
    const plz = t.closest('[data-plzone]');
    if (['mw', 'ih', 'mat'].includes(drag.type) && plz) {
      const p = ploegVan(plz.dataset.plzone) || {}, al = drag.type !== 'mat' ? (p.leden || []).includes(drag.type === 'ih' ? 'ext:' + drag.id : drag.id) : (p.materieel || []).some(x => x.materieelId === drag.id);
      plz.classList.add('target'); drag.target = al ? null : { kind: 'ploeg', id: plz.dataset.plzone };
      return dropTip(e, al ? wat + ' zit al in ' + (p.naam || 'deze ploeg') : wat + ' → ' + (p.naam || 'ploeg'), !al && ctx.canEdit);
    }
    if (drag.type === 'ploeg' && blok) {
      blok.classList.add('target'); const row = blok.closest('.grow'); if (row) row.classList.add('drophover');
      drag.target = { kind: 'blok', id: blok.dataset.id, mw: blok.dataset.mw }; const k = data.klussen.find(x => x.id === blok.dataset.id) || {};
      return dropTip(e, wat + ' → ' + [(k.order || {}).nummer, k.klant].filter(Boolean).join(' · '), ctx.canEdit);
    }
    dropTip(e, ['mw', 'mat', 'art', 'ploeg', 'ih'].includes(drag.type) ? 'Sleep ' + wat + ' op een klus' : drag.type === 'blok' ? 'Sleep naar de lijst links of in Opdrachten vandaag' : 'Sleep naar een rij in het planbord', false);
  }
  function eindSleep(e, commit) {
    const d = drag; dropTip(e, ''); drag = null; document.body.classList.remove('dragging'); wisHover(); ui.sleepEinde = Date.now(); ctx.container.querySelectorAll('#snelkaart').forEach(x => x.classList.remove('sleept-mw', 'sleept-mat'));
    if (d.ghost) d.ghost.remove(); if (d.el) d.el.classList.remove('dim');
    if (commit && ctx.canEdit) {
      const k = d.k;
      if (d.type === 'resize') { if (k && d.gewijzigd) { if (d.per) zetMwTijden(k, d.per, d.ns, d.ne); else zetTijden(k, d.ns, d.ne - d.ns); } else render(); return; }
      const t = d.target; if (!t) return;
      ui.vanSleep = true; try { legNeer(d, t, k); } finally { ui.vanSleep = false; }
    } else if (commit && !ctx.canEdit) toast(geenRecht(), true);
  }
  function legNeer(d, t, k) {
    if (t.kind === 'pool') { if (d.type === 'blok') { if (isExt(d.from)) haalInhuur(k, String(d.from).slice(4)); else haalMens(k, d.from); } else if (d.type === 'matblok') haalMat(k, d.t); else if (d.type === 'artblok') haalMateriaal(k, d.t); return; }
    if (t.kind === 'pn') { if (ui.pn) { conceptErbij(ui.pn, t.soort, t.id, t.op); ui.pick = null; renderPn(); } return; }
    if (t.kind === 'ploeg') { ploegVoegToe(t.id, d.type === 'ih' ? 'mw' : d.type, d.type === 'ih' ? 'ext:' + d.id : d.id); return; }
    if (t.kind === 'skextra') { const doel = data.klussen.find(x => x.id === t.id); if (doel) behoefteErbij(doel, t.soort, t.waarde, d.id); return; }
    if (t.kind === 'skmat') { const doel = data.klussen.find(x => x.id === t.id), pid = d.type === 'ih' ? 'ext:' + d.id : d.id; if (doel) { if (t.bev) bevestigMat(doel, t.mat, pid); else plaatsMensOpMat(doel, pid, t.mat); } return; }
    if (t.kind === 'vak') { const doel = data.klussen.find(x => x.id === t.id); if (doel) verplaatsNaarVak(doel, d.type, d.id, t.lijn, t.vak); return; }
    if (t.kind === 'blok') { const doel = data.klussen.find(x => x.id === t.id); if (!doel) return; if (d.type === 'ploeg') ploegOpKlus(d.id, doel); else if (d.type === 'mw') plaatsMens(doel, d.id, t.lijn); else if (d.type === 'ih') plaatsInhuur(doel, d.id, t.lijn); else if (d.type === 'mat') plaatsMat(doel, d.id, t.mw, t.lijn); else if (d.type === 'art') plaatsMateriaal(doel, d.id); return; }
    if (t.kind === 'track' && d.type === 'vr') { planVoorraad(d.id, t.h, t.mw); return; }
    if (t.kind === 'verplaats' && k) zetTijden(k, t.h, k.duur);
  }

  /* ---------- acties ---------- */
  function zetDatum(d, herlaad = true) { ui.datum = d; sluitSnel(); if (herlaad) laad(); else render(); }
  function klik(b) {
    const d = b.dataset, a = d.act;
    if (d.kwClose != null) { closeEditor(); return true; }
    if (d.kwDelete != null) { const w = ui.drawer; if (w && !w.saving) gaatNietDoor(w.data.werkopdrachtId, w.data.klusId, drawerDirty(w)); return true; }
    if (d.kwSave != null) { saveEditor(); return true; }
    if (d.kwWorkorder != null) {
      const workOrderId = ui.drawer?.data.werkopdrachtId;
      closeEditor(true);
      if (workOrderId) ctx.navigate('Werkopdrachten', { edit: workOrderId });
      return true;
    }
    if (d.kwWerkbonnen != null) { if (!ui.drawer || !drawerDirty(ui.drawer) || window.confirm('Wijzigingen niet opgeslagen. Toch naar Werkbonnen?')) { closeEditor(true); ctx.navigate('Werkbonnen'); } return true; }
    const drawer = ui.drawer;
    if (drawer && d.kwAddEquipment != null) {
      const bz = kwBezet(drawer), vrij = data.mat.filter(c => !drawer.draft.equipment.some(e => e.materieelId === c.id));
      const item = vrij.find(c => !bz.t.has(c.id) && !bz.afw(c.id)) || vrij[0];
      if (!item) return toast('Er is geen ander materieel beschikbaar.', true);
      drawer.draft.equipment.push({ id: null, materieelId: item.id, medewerkerId: null, inhuurmedewerkerId: null });
      renderDrawer(); scheduleRecalculate(); return true;
    }
    if (drawer && d.kwRemovePerson != null) {
      const removed = drawer.draft.people.splice(+d.kwRemovePerson, 1)[0];
      if (removed) { const weg = kwSleutel(removed); drawer.draft.equipment.forEach(item => { if (weg && kwSleutel(item) === weg) kwZetBediener(item, null); }); drawer.tijdOpen = null; renderDrawer(); scheduleRecalculate(); }
      return true;
    }
    if (drawer && d.kwRemoveEquipment != null) { drawer.draft.equipment.splice(+d.kwRemoveEquipment, 1); renderDrawer(); scheduleRecalculate(); return true; }
    if (drawer && d.kwAddMaterial != null) {
      const article = data.artikelen.find(a2 => !drawer.draft.materials.some(m => m.artikelId === a2.id)) || data.artikelen[0];
      if (!article) return toast('Er zijn geen artikelen beschikbaar.', true);
      drawer.draft.materials.push({ id: null, aantal: 1, artikelId: article.id, omschrijving: null, eenheid: article.eenheid || null });
      renderDrawer(); return true;
    }
    if (drawer && d.kwRemoveMaterial != null) { drawer.draft.materials.splice(+d.kwRemoveMaterial, 1); renderDrawer(); return true; }
    if (drawer && d.kwSuggest != null) {
      if (d.kwKind === 'mens') kwPersoonVanVoorstel(drawer.draft.people, { id: d.kwSuggest, inhuur: d.kwExt === '1' });
      else if (!drawer.draft.equipment.some(e => e.materieelId === d.kwSuggest)) drawer.draft.equipment.push({ id: null, materieelId: d.kwSuggest, medewerkerId: null });
      drawer.needOpen = null; drawer.needQ = '';
      renderDrawer(); scheduleRecalculate(); return true;
    }
    if (drawer && d.kwNeedopen != null) { drawer.needOpen = drawer.needOpen === +d.kwNeedopen ? null : +d.kwNeedopen; drawer.needQ = ''; renderDrawer(); setTimeout(() => ctx.container.querySelector('.kwpick-zoek')?.focus(), 0); return true; }
    if (drawer && d.kwAutovul != null) {
      /* vul open regels met de best passende beschikbare kandidaten (de API sorteert: eigen vestiging, beschikbaar, naam) */
      let n = 0;
      for (const need of drawer.data.behoefte || []) {
        let open = Math.max(0, need.aantal - need.gevuld);
        for (const c of (need.suggesties || []).filter(x => !x.status)) {
          if (open <= 0) break;
          if (need.soort === 'mens') { if (!kwPersoonVanVoorstel(drawer.draft.people, c)) continue; }
          else { if (drawer.draft.equipment.some(e => e.materieelId === c.id)) continue; drawer.draft.equipment.push({ id: null, materieelId: c.id, medewerkerId: null }); }
          open--; n++;
        }
      }
      toast(n ? `${n} ${n === 1 ? 'plek' : 'plekken'} aangevuld · controleer en sla op` : 'Geen beschikbare kandidaten voor de open plekken.', !n);
      renderDrawer(); scheduleRecalculate(); return true;
    }
    if (drawer && d.kwVervang != null) {
      /* afwezige mensen van de klus halen; hun plek komt open in de behoefte met suggesties */
      const afw = new Set((drawer.data.waarschuwingen || []).filter(w => w.soort === 'afwezig').map(w => w.resourceId));
      const weg = drawer.draft.people.filter(p => afw.has(p.medewerkerId)).map(p => kwPersoonNaam(drawer, p));
      drawer.draft.people = drawer.draft.people.filter(p => !afw.has(p.medewerkerId));
      drawer.draft.equipment = drawer.draft.equipment.filter(e => !afw.has(e.materieelId)).map(e => afw.has(e.medewerkerId) ? { ...e, medewerkerId: null } : e);
      toast(weg.length ? weg.join(', ') + ' van de klus gehaald · kies een vervanger' : 'Afwezig materieel van de klus gehaald · kies een ander stuk');
      renderDrawer(); scheduleRecalculate(); setTimeout(() => ctx.container.querySelector('.mwadd')?.focus(), 0); return true;
    }
    if (drawer && d.kwInhuurmat != null) {
      const e = drawer.draft.equipment[+d.kwInhuurmat]; if (!e) return true;
      const r = data.mat.find(x => x.id === e.materieelId) || {};
      drawer.draft.equipment.splice(+d.kwInhuurmat, 1);
      drawer.draft.hire.push({ id: null, soort: 'materieel', status: 'aangevraagd', naam: r.type || r.naam || '', contractnummer: '', eenheid: 'dag', bedienerId: e.medewerkerId || null });
      renderDrawer(); scheduleRecalculate(); return true;
    }
    if (drawer && d.kwIhplus) {
      const soort = d.kwIhplus;
      drawer.draft.hire.push({ id: null, soort, status: IH_ST[soort][0], functie: null, naam: '', telefoon: null, leverancierId: null, contractnummer: '', bedrag: null, eenheid: IH_PER[soort][0], aantal: soort === 'materiaal' ? 1 : null, materieelGroepId: null, materieelId: null, bedienerId: null, artikelId: null });
      renderDrawer(); return true;
    }
    if (drawer && d.kwIhdel != null) { drawer.draft.hire.splice(+d.kwIhdel, 1); renderDrawer(); return true; }
    if (drawer && d.kwTijd != null) { drawer.tijdOpen = drawer.tijdOpen === +d.kwTijd ? null : +d.kwTijd; renderDrawer(); return true; }
    if (drawer && d.kwEv != null) {
      const p0 = drawer.draft.people[+d.kwEv]; if (!p0) return true;
      p0.eigenVervoer = !p0.eigenVervoer; if (!p0.eigenVervoer) p0.eigenVervoerKm = null;
      renderDrawer(); if (p0.eigenVervoer) document.getElementById('kw_ev_' + d.kwEv)?.focus();
      return true;
    }
    if (drawer && d.kwOtreset != null) { const p0 = drawer.draft.people[drawer.tijdOpen]; if (p0) { p0.startTijd = null; p0.eindTijd = null; } renderDrawer(); scheduleRecalculate(); return true; }
    if (drawer && d.kwKleur) { drawer.draft.color = d.kwKleur; renderDrawer(); return true; }
    if (drawer && d.kwMatlos != null) { const e = drawer.draft.equipment[+d.kwMatlos]; if (e) kwZetBediener(e, null); renderDrawer(); return true; }
    if (drawer && d.kwZone != null) {
      const e = drawer.draft.equipment[+d.kwZone];
      if (e && drawer.pick) { kwZetBediener(e, drawer.pick); drawer.pick = null; renderDrawer(); scheduleRecalculate(); }
      else toast('Tik eerst op een medewerker hierboven, dan op het stuk.', true);
      return true;
    }
    if (drawer && d.kwMwchip) { drawer.pick = drawer.pick === d.kwMwchip ? null : d.kwMwchip; renderDrawer(); return true; }
    if (d.mwsoort) {
      const sel = mensenSelectie(ui.mensen), aan = sel.includes(d.mwsoort);
      ui.mensen = mensenWaarde(aan ? sel.filter(k => k !== d.mwsoort) : [...sel, d.mwsoort]); bewaar('vsvk-pb-mensen', ui.mensen); render(); return true;
    }
    if (d.pool) { ui.pool = poolKeuze(d.pool); ui.q = ''; bewaar('vsvk-pb-pool', ui.pool); render(); return true; }
    if (d.zoom) { ui.zoom = +d.zoom; bewaar('vsvk-pb-zoom', ui.zoom); render(); return true; }
    if (d.pn === 'bewaar') { bewaarPn(); return true; }
    if (d.pn) { sluitPn(d.pn === 'sluit'); return true; }
    if (ui.pn && d.pnweg) { conceptEraf(ui.pn, d.pnweg, d.id); if (ui.pick === d.id) ui.pick = null; renderPn(); return true; }
    if (ui.pn && d.pnlos) { const x = ui.pn.materieel.find(y => y.materieelId === d.pnlos); if (x) x.medewerkerId = null; renderPn(); return true; }
    if (ui.pn && d.pnchip) { ui.pick = ui.pick === d.pnchip ? null : d.pnchip; renderPn(); return true; }
    if (ui.pn && d.pnzone) { if (ui.pick) { conceptErbij(ui.pn, 'mw', ui.pick, d.pnzone); ui.pick = null; renderPn(); } else toast('Klik eerst op een naam in de ploeg, of sleep een medewerker hierheen.'); return true; }
    if (d.sk === 'sluit') { sluitSnel(); return true; }
    if (d.sk === 'open') { const k = data.klussen.find(x => x.id === ui.snel); if (k) openEditor(k.id); return true; }
    if (d.vropen) { ctx.navigate('Werkopdrachten', { edit: d.vropen }); return true; }
    if (d.sk === 'nietdoor') { const k = data.klussen.find(x => x.id === ui.snel); if (k) gaatNietDoor(k.werkId, k.id); return true; }
    if (d.sk === 'alsploeg') { const k = data.klussen.find(x => x.id === ui.snel); if (k) { sluitSnel(); ploegVanKlus(k); } return true; }
    if (d.sk === 'morgen' || d.sk === 'naarma') { const k = data.klussen.find(x => x.id === ui.snel); if (k && ui.snelOvz) morgenOok(k, d.d || null); return true; }
    if (d.sk === 'ander') { ui.skAnder = true; const k = data.klussen.find(x => x.id === ui.snel), sk = ctx.container.querySelector('#snelkaart'); if (k && sk) { sk.innerHTML = snelHTML(k); setTimeout(() => sk.querySelector('#sk_datum')?.focus(), 0); } return true; }
    if (d.sk === 'naar') { const k = data.klussen.find(x => x.id === ui.snel), v = (ctx.container.querySelector('#sk_datum') || {}).value; if (!k || !ui.snelOvz) return true; if (!v) { toast('Kies een datum', true); return true; } if (v < vandaag()) { toast('Kies vandaag of later', true); return true; } morgenOok(k, v); return true; }
    if (d.sk === 'vrijetijd') { const k = data.klussen.find(x => x.id === ui.snel); if (k) zetZonderTijd(k, !k.vrij); return true; }
    if (d.sk === 'bevestig') { const k = data.klussen.find(x => x.id === ui.snel); if (k) { sluitSnel(); bevestigOptie(k); } return true; }
    if (d.skwegMw) { const k = data.klussen.find(x => x.id === ui.snel); if (k) haalMens(k, d.skwegMw); return true; }
    if (d.skwegIh) { const k = data.klussen.find(x => x.id === ui.snel); if (k) haalInhuur(k, d.skwegIh); return true; }
    if (d.skwegMat) { const k = data.klussen.find(x => x.id === ui.snel); if (k) haalMat(k, d.skwegMat); return true; }
    if (d.sklos) { const k = data.klussen.find(x => x.id === ui.snel); if (k) koppelBediener(k, d.sklos, null); return true; }
    if (d.skzone) { const k = data.klussen.find(x => x.id === ui.snel); if (k && ui.pick) { const mw = ui.pick; ui.pick = null; if (d.skbev) bevestigMat(k, d.skzone, mw); else koppelBediener(k, d.skzone, mw); } return true; }
    if (d.skchip) { ui.pick = ui.pick === d.skchip ? null : d.skchip; const k = data.klussen.find(x => x.id === ui.snel); const sk = ctx.container.querySelector('#snelkaart'); if (k && sk) { sk.innerHTML = snelHTML(k); } return true; }
    if (d.mpdel) { memoWijzig(d.mpdel, m => ctx.request('/api/planning/planbord/memos/' + encodeURIComponent(m.id), { method: 'DELETE', headers: { 'If-Match': m.eTag } }).then(() => toast('Memo verwijderd.'))); return true; }
    if (!a) return false;
    if (a === 'dag') { const n = +d.n; zetDatum(addDays(ui.datum, ui.week ? 7 * n : n)); return true; }
    if (a === 'vandaag') { zetDatum(vandaag()); return true; }
    if (a === 'magazijn') { openMagazijn(); return true; }
    if (a === 'sleepslot') { if (ui.sleepKlus !== d.id) sleepOpenZet(d.id); openSnel(d.id, b.closest('.blok')); return true; }
    if (a === 'magsluit') { sluitMagazijn(); return true; }
    if (a === 'magprint') { try { window.print(); } catch { /* geen printer */ } return true; }
    if (a === 'morgen') { zetDatum(addDays(vandaag(), 1)); return true; }
    if (a === 'wkdag') { ui.week = false; zetDatum(d.d); return true; }
    if (a === 'pbnacht') { ui.nacht = !ui.nacht; render(); return true; }
    if (a === 'memo') { ui.memoOpen = !ui.memoOpen; render(); if (ui.memoOpen) { const n = ctx.container.querySelector('#mp_tekst'); if (n) n.focus(); } return true; }
    if (a === 'memoplus') { memoToevoegen(); return true; }
    if (a === 'pbweergave') { ui.week = d.v === 'week'; ui.nacht = d.v === 'nacht'; sluitSnel(); laad(); return true; }
    if (a === 'compact') { ui.compact = d.v === '1'; bewaar('vsvk-pb-compact', ui.compact); render(); return true; }
    if (a === 'uitleg') { ui.uitleg = !ui.uitleg; render(); return true; }
    if (a === 'pbtoon') { ui.toon = d.v; render(); return true; }
    if (a === 'pbmax') { ui.max = ui.max === d.k ? null : d.k; render(); const b = ctx.container.querySelector('.board'); if (b && ui.max) b.scrollIntoView({ block: 'start' }); return true; }
    if (a === 'pbdicht') { ui.dicht = { ...ui.dicht, [d.k]: !ui.dicht[d.k] }; render(); return true; }
    if (a === 'nieuwwerk') { ctx.navigate('Werkopdrachten', { nieuw: { van: ui.datum } }); return true; }
    if (a === 'dagcheck') { openOc(ui.datum); return true; }
    if (a === 'ocsluit') { sluitOc(); return true; }
    if (a === 'ocdag') { ocZetDag(d.d); return true; }
    if (a === 'ocklap') { if (ui.oc) { ui.oc.open[d.k] = ui.oc.open[d.k] === false; render(); } return true; }
    if (a === 'ocbord') { const dag = ui.oc && ui.oc.d; ui.oc = null; ui.week = false; if (dag) zetDatum(dag); else render(); return true; }
    if (a === 'ocklus') { ui.oc = null; render(); openEditor(d.id); return true; }
    if (a === 'dagcheck-werk') { ui.oc = null; ctx.navigate('Werkopdrachten', { edit: d.id }); return true; }
    if (a === 'toonwb') { ui.oc = null; ctx.navigate('Werkbonnen'); return true; }
    if (a === 'plnieuw') { if (ui.pn) ctx.container.querySelector('#pn_naam')?.focus(); else openPn(); return true; }
    if (a === 'plbew') { ui.plEdit = ui.plEdit === d.id ? null : d.id; ui.plDel = null; render(); return true; }
    if (a === 'plweg') {
      ploegWijzig(d.id, x => { x.leden = x.leden.filter(m => m !== d.m); x.materieel.forEach(y => { if (y.medewerkerId === d.m) y.medewerkerId = null; }); return ''; }, bedienerNaam(d.m) + ' uit de ploeg gehaald.');
      return true;
    }
    if (a === 'plmatweg') { ploegWijzig(d.id, x => { x.materieel = x.materieel.filter(y => y.materieelId !== d.m); return ''; }, matNaam(d.m) + ' uit de ploeg gehaald.'); return true; }
    if (a === 'pldel') { if (ui.plDel !== d.id) { ui.plDel = d.id; render(); } else ploegWeg(d.id); return true; }
    return false;
  }

  /* ---------- koppelen aan de pagina ---------- */
  function koppel(container) {
    if (gekoppeld === container) return;
    gekoppeld = container;
    container.addEventListener('click', e => {
      if (drag && drag.started) return;
      if (Date.now() - (ui.sleepEinde || 0) < 400) return; // klik die bij het loslaten van een sleep hoort: snelkaart niet sluiten
      if (ui.oc && e.target.matches && e.target.matches('.modal[data-modalbg]')) { sluitOc(); return; }
      const knop = e.target.closest ? e.target.closest('[data-act],[data-vropen],[data-pn],[data-pnweg],[data-pnlos],[data-pnchip],[data-pnzone],[data-mpdel],[data-pool],[data-mwsoort],[data-zoom],[data-sk],[data-skweg-mw],[data-skweg-ih],[data-skweg-mat],[data-sklos],[data-skzone],[data-skchip],[data-kw-close],[data-kw-save],[data-kw-delete],[data-kw-workorder],[data-kw-werkbonnen],[data-kw-add-equipment],[data-kw-remove-person],[data-kw-remove-equipment],[data-kw-add-material],[data-kw-remove-material],[data-kw-suggest],[data-kw-needopen],[data-kw-autovul],[data-kw-vervang],[data-kw-inhuurmat],[data-kw-ihplus],[data-kw-ihdel],[data-kw-tijd],[data-kw-ev],[data-kw-otreset],[data-kw-kleur],[data-kw-matlos],[data-kw-zone],[data-kw-mwchip]') : null;
      if (knop && !knop.disabled && container.contains(knop)) { if (klik(knop)) e.preventDefault(); return; }
      const open = e.target.closest ? e.target.closest('[data-open]') : null;
      if (open && container.contains(open)) { const k = data.klussen.find(x => x.id === open.dataset.open); if (k) ctx.navigate('Werkopdrachten', { edit: k.werkId }); return; }
      // klikken in de lijst links (zoeken, filteren, kaarten) laat de snelkaart open: zo kun je doorwerken
      // namen en materieel in het bord zijn net zo goed een bron om uit te slepen; staat de klus open voor slepen (slotje),
      // dan sluit alleen ✕, Escape of een andere klus, dag of weergave het venster
      if (ui.snel && ui.sleepKlus !== ui.snel && !(e.target.closest && e.target.closest('#snelkaart,.blok,.pool,[data-drag]'))) sluitSnel();
    });
    container.addEventListener('input', e => {
      const t = e.target;
      if (ui.drawer && t && t.dataset && t.dataset.kwNeedq != null) {
        const dr = ui.drawer, need = (dr.data.behoefte || [])[+t.dataset.kwNeedq]; dr.needQ = t.value;
        const tmp = document.createElement('div'); tmp.innerHTML = kwKiesLijst(dr, need, +t.dataset.kwNeedq);
        const oud = container.querySelector('.kwpick-lijst'), nieuw = tmp.querySelector('.kwpick-lijst'); if (oud && nieuw) oud.replaceWith(nieuw);
        return;
      }
    });
    container.addEventListener('dragstart', e => { const c = e.target.closest && e.target.closest('[data-kw-mwchip]'); if (c && ui.drawer) { e.dataTransfer.setData('text/kw-mw', c.dataset.kwMwchip); e.dataTransfer.effectAllowed = 'link'; } });
    container.addEventListener('dragover', e => { const z = e.target.closest && e.target.closest('[data-kw-zone]'); if (z && ui.drawer && [...(e.dataTransfer.types || [])].includes('text/kw-mw')) { e.preventDefault(); z.classList.add('over'); } });
    container.addEventListener('dragleave', e => { const z = e.target.closest && e.target.closest('[data-kw-zone]'); if (z) z.classList.remove('over'); });
    container.addEventListener('drop', e => {
      const z = e.target.closest && e.target.closest('[data-kw-zone]'), mw = e.dataTransfer && e.dataTransfer.getData('text/kw-mw');
      if (!z || !ui.drawer || !mw) return; e.preventDefault();
      const it = ui.drawer.draft.equipment[+z.dataset.kwZone]; if (it) { kwZetBediener(it, mw); ui.drawer.pick = null; renderDrawer(); scheduleRecalculate(); }
    });
    container.addEventListener('input', e => { if (e.target && e.target.id === 'poolq') { ui.q = e.target.value; const p = container.querySelector('.pool'); if (p) { const tmp = document.createElement('div'); tmp.innerHTML = poolHTML(); const l = tmp.querySelector('.pool-list'), o = container.querySelector('.pool-list'); if (l && o) o.replaceWith(l); markeerPn(); } } });
    container.addEventListener('input', e => { if (ui.pn && e.target && e.target.id === 'pn_naam') ui.pn.naam = e.target.value; });
    container.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target && e.target.id === 'pn_naam') { e.preventDefault(); bewaarPn(); } });
    container.addEventListener('change', e => {
      const t = e.target; if (!t || !t.dataset) return;
      if (t.dataset.mwsoort) {
        const sel = mensenSelectie(ui.mensen).filter(k => k !== t.dataset.mwsoort);
        if (t.checked) sel.push(t.dataset.mwsoort);
        ui.mensen = mensenWaarde(sel); bewaar('vsvk-pb-mensen', ui.mensen); render(); return;
      }
      if (t.dataset.mpaf) { const klaar = t.checked; memoWijzig(t.dataset.mpaf, m => ctx.request('/api/planning/planbord/memos/' + encodeURIComponent(m.id) + '/klaar', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': m.eTag }, body: JSON.stringify({ klaar }) })); return; }
      const dr = ui.drawer;
      if (dr && t.dataset.kwField) {
        const key = t.dataset.kwField, draft = dr.draft;
        if (key === 'werk') { const T = kwTijden(draft), w = Math.max(.25, Math.min(24, +t.value || 0)); draft.end = tijd((T.aanwezig + w) % 24); }
        else if (key === 'start') { const T = kwTijden(draft), a0 = ts(t.value); if (a0 != null) { draft.start = tijd(a0); draft.end = tijd((a0 + T.werk) % 24); } }
        else if (key === 'orderNumbersText') draft.orderNumbers = t.value.split(/\s*[;,]\s*/).map(x => x.trim()).filter(Boolean);
        else draft[key] = ['travelOut', 'travelBack', 'pause', 'klantId'].includes(key) ? (t.value === '' ? 0 : +t.value) : t.value;
        renderDrawer();
        if (['date', 'start', 'werk', 'travelOut', 'travelBack', 'klantId'].includes(key)) scheduleRecalculate();
        return;
      }
      if (dr && t.dataset.kwAddPerson != null && t.value) { dr.draft.people.push({ id: null, medewerkerId: t.value, inhuurmedewerkerId: null, startTijd: null, eindTijd: null }); renderDrawer(); scheduleRecalculate(); return; }
      if (dr && t.dataset.kwMatsel != null) { const e = dr.draft.equipment[+t.dataset.kwMatsel]; if (e && t.value) e.materieelId = t.value; renderDrawer(); scheduleRecalculate(); return; }
      if (dr && t.dataset.kwRuil != null && t.value) { const e = dr.draft.equipment[+t.dataset.kwRuil]; if (e) e.materieelId = t.value; renderDrawer(); scheduleRecalculate(); return; }
      if (dr && t.dataset.kwOt) { const p0 = dr.draft.people[dr.tijdOpen]; if (p0) { const v = t.value + ':00'; if (t.dataset.kwOt === 'start') { p0.startTijd = v; p0.eindTijd = p0.eindTijd || dr.draft.end + ':00'; } else { p0.eindTijd = v; p0.startTijd = p0.startTijd || dr.draft.start + ':00'; } } renderDrawer(); scheduleRecalculate(); return; }
      if (dr && t.dataset.kwEvkm != null) {
        // niet opnieuw tekenen: een klik op Opslaan direct na het typen moet gewoon aankomen
        const p0 = dr.draft.people[+t.dataset.kwEvkm], km = String(t.value).trim() === '' ? null : Math.round(+t.value);
        if (p0) { p0.eigenVervoerKm = km == null || !Number.isFinite(km) ? null : Math.max(0, Math.min(2000, km)); t.value = p0.eigenVervoerKm ?? ''; }
        return;
      }
      if (dr && t.dataset.kwTarief != null) { const [k, id] = String(t.value).split(':'); dr.draft.rate = !t.value ? null : k === 's' ? { standaardTariefId: +id, klantTariefId: null } : { standaardTariefId: null, klantTariefId: +id }; renderDrawer(); return; }
      if (dr && t.dataset.kwArtsel != null) { const m = dr.draft.materials[+t.dataset.kwArtsel], a2 = data.artikelen.find(x => x.id === t.value); if (m && a2) { m.artikelId = a2.id; m.eenheid = a2.eenheid || null; m.omschrijving = null; } renderDrawer(); return; }
      if (dr && t.dataset.kwArtqty != null) { const m = dr.draft.materials[+t.dataset.kwArtqty]; if (m) m.aantal = Math.max(0, +String(t.value).replace(',', '.') || 0); renderDrawer(); return; }
      if (dr && t.dataset.kwIh != null) {
        const x = dr.draft.hire[+t.dataset.kwIh], f = t.dataset.f; if (!x) return;
        if (f === 'bedrag' || f === 'aantal') { const n = String(t.value).trim() === '' ? null : +String(t.value).replace(',', '.'); x[f] = Number.isFinite(n) ? n : null; }
        else x[f] = t.value || (f === 'contractnummer' || f === 'naam' ? '' : null);
        renderDrawer(); return;
      }
      if (dr && t.dataset.kwIhlev != null) {
        const x = dr.draft.hire[+t.dataset.kwIhlev], naam = t.value.trim(); if (!x) return;
        const l = (data.leveranciers || []).find(y => String(y.bedrijfsnaam).toLowerCase() === naam.toLowerCase());
        x.leverancierId = l ? l.id : null; x.leverancierNaam = l ? null : (naam || null);
        if (naam && !l) toast('Onbekende leverancier · voeg hem toe bij Lijsten › Leveranciers of kies er een uit de lijst.', true);
        renderDrawer(); return;
      }
      if (t.id === 'datumkies' && t.value) { zetDatum(t.value); return; }
      if (t.dataset.plnaam) {
        const p = ploegVan(t.dataset.plnaam), naam = t.value.trim();
        if (!p || naam === p.naam) return;
        if (!naam) { t.value = p.naam; toast('Een ploeg heeft een naam nodig.', true); return; }
        ploegWijzig(p.id, x => { x.naam = naam; return ''; }, 'Ploeg hernoemd naar ' + naam + '.'); return;
      }
      if (t.dataset.plmatmw) {
        const [pid, mid] = t.dataset.plmatmw.split('|'), mw = t.value || null;
        ploegWijzig(pid, x => { const item = x.materieel.find(y => y.materieelId === mid); if (!item) return 'Dit materieel zit niet meer in de ploeg.'; item.medewerkerId = mw; return ''; },
          mw ? bedienerNaam(mw) + ' bedient ' + matNaam(mid) + '.' : matNaam(mid) + ' zonder vaste bediener.');
      }
    });
    container.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target && e.target.dataset && e.target.dataset.plnaam) { e.preventDefault(); e.target.blur(); } });
    container.addEventListener('keydown', e => { if (e.target && e.target.id === 'mp_tekst' && e.key === 'Enter') { e.preventDefault(); memoToevoegen(); } });
    window.addEventListener('scroll', () => { if (ui.memoOpen && ctx) memoPlaats(); }, true); window.addEventListener('resize', () => { if (ui.memoOpen && ctx) memoPlaats(); });
    container.addEventListener('input', e => { if (e.target && e.target.id === 'mp_tekst') ui.memoConcept = e.target.value; });
    container.addEventListener('toggle', e => { if (e.target.classList && e.target.classList.contains('mpklaar')) ui.memoKlaarOpen = e.target.open; }, true);
    // snelkaart verplaatsen: sleep aan de kop
    container.addEventListener('pointerdown', e => {
      const kop = e.button === 0 && e.target.closest ? e.target.closest('#snelkaart .skkop') : null;
      if (!kop || e.target.closest('button,a,input,select')) return;
      const sk = kop.closest('#snelkaart'), r = sk.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      e.preventDefault(); sk.classList.add('verplaatst');
      const beweeg = ev => {
        const left = Math.min(Math.max(8, ev.clientX - dx), window.innerWidth - r.width - 8), top = Math.min(Math.max(8, ev.clientY - dy), window.innerHeight - 40);
        sk.style.left = left + 'px'; sk.style.top = top + 'px'; ui.skPos = { id: ui.snel, left, top };
      };
      const klaar = () => { document.removeEventListener('pointermove', beweeg); document.removeEventListener('pointerup', klaar); sk.classList.remove('verplaatst'); ui.sleepEinde = Date.now(); };
      document.addEventListener('pointermove', beweeg); document.addEventListener('pointerup', klaar);
    });
    container.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest('[data-slot]')) return;
      let rz = e.target.closest('[data-resize]'); const el0 = e.target.closest('[data-drag]');
      // de gekleurde linkerrand van een blok hoort bij de begintijd-greep
      if (!rz && el0 && el0.matches('.blok[data-drag="blok"]') && e.clientX - el0.getBoundingClientRect().left <= 5) rz = el0.querySelector('[data-resize="l"]');
      const el = rz || el0;
      if (!el || !container.contains(el)) return;
      if (el.dataset.drag === 'ploeg' && e.target.closest('input,select,button')) return;
      const blokEl = el.closest('.blok');
      drag = { type: rz ? 'resize' : el.dataset.drag, rz: rz ? rz.dataset.resize : null, id: el.dataset.id, t: el.dataset.t, from: blokEl ? blokEl.dataset.mw : null, el: blokEl || el, x0: e.clientX, y0: e.clientY, started: false };
      if (blokEl) { const r = blokEl.getBoundingClientRect(); drag.grabX = e.clientX - r.left; }
      if (!['mw', 'mat', 'art', 'ih'].includes(drag.type)) e.preventDefault();
      // wie vandaag afwezig is kan niet op een klus, maar mag wel in een ploeg (tab Ploegen open): de klus weigert hem zelf
      if (ui.pool !== 'ploegen' && !ui.pn && ['mw', 'mat', 'ih'].includes(drag.type)) { const rid = drag.type === 'ih' ? 'ext:' + drag.id : drag.id; if (afwOp(rid, el.dataset.d || ui.datum).length) drag.geblokt = afwezigTekst(rid, el.dataset.d || ui.datum); }
    });
    container.addEventListener('dragstart', e => { const c = e.target.closest ? e.target.closest('[data-skchip]') : null; if (c && e.dataTransfer) { e.dataTransfer.setData('text/plain', c.dataset.skchip); e.dataTransfer.effectAllowed = 'move'; ui.pick = null; } });
    container.addEventListener('dragover', e => { const z = e.target.closest ? e.target.closest('[data-skzone]') : null; if (z) { e.preventDefault(); z.classList.add('over'); } });
    container.addEventListener('dragleave', e => { const z = e.target.closest ? e.target.closest('[data-skzone]') : null; if (z) z.classList.remove('over'); });
    container.addEventListener('drop', e => { const z = e.target.closest ? e.target.closest('[data-skzone]') : null; if (!z) return; e.preventDefault(); const mw = e.dataTransfer && e.dataTransfer.getData('text/plain'), k = data.klussen.find(x => x.id === ui.snel); if (k && mw) { if (z.dataset.skbev) bevestigMat(k, z.dataset.skzone, mw); else koppelBediener(k, z.dataset.skzone, mw); } });
    container.addEventListener('mouseover', e => {
      const p = e.target.closest ? e.target.closest('.pi.pimw,.pi.pimat,.pi.pih') : null;
      if (p) { if (drag || p === ui.hoverEl) return; verbergHover(); ui.hoverEl = p; const x = e.clientX, y = e.clientY; hoverT = setTimeout(() => { if (!drag && ui.hoverEl === p) hoverResource(p, ui.muisX ?? x, ui.muisY ?? y); }, 350); return; }
      const b = e.target.closest ? e.target.closest('.blok[data-drag="blok"]') : null;
      if (!b || drag || ui.snel) return; clearTimeout(hoverT); hoverT = setTimeout(() => hoverKaart(b), 350);
    });
    container.addEventListener('mousemove', e => {
      ui.muisX = e.clientX; ui.muisY = e.clientY;
      const hk = ui.hoverEl && container.querySelector('#hkaart'); if (hk && !hk.hidden) plaatsHover(hk, e.clientX, e.clientY);
    });
    container.addEventListener('mouseout', e => {
      const p = e.target.closest ? e.target.closest('.pi.pimw,.pi.pimat,.pi.pih') : null;
      if (p) { if (e.relatedTarget && p.contains(e.relatedTarget)) return; ui.hoverEl = null; verbergHover(); return; }
      const b = e.target.closest ? e.target.closest('.blok[data-drag="blok"]') : null; if (b) verbergHover();
    });
    document.addEventListener('pointermove', e => {
      if (!drag) return;
      if (!drag.started) {
        if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
        if (drag.geblokt) { toast(drag.geblokt, true); drag = null; ui.geweigerd = true; return; }
        if (!ctx.canEdit) { toast(geenRecht(), true); drag = null; ui.geweigerd = true; return; }
        const k = data.klussen.find(x => x.id === drag.id), st = k ? klusStatus(k) : '';
        if ((drag.type === 'resize' || drag.type === 'blok') && (st === 'voorbij' || (st === 'bezig' && drag.type === 'blok' && drag.from === '_none'))) { toast(st === 'voorbij' ? 'Deze klus is voorbij en kan niet meer verschuiven.' : 'Deze klus is al begonnen; de starttijd ligt vast.', true); drag = null; return; }
        beginSleep();
      }
      beweeg(e);
    });
    document.addEventListener('pointerup', e => {
      if (ui.geweigerd) { ui.geweigerd = false; ui.sleepEinde = Date.now(); } // de klik na een geweigerde sleep sluit de snelkaart niet
      if (!drag) return; const d = drag;
      if (!d.started) {
        drag = null;
        if (ui.pn && ['blok', 'resize'].includes(d.type)) { toast(PN_OPEN, true); return; }
        if (d.type === 'blok') {
          if (ui.snel === d.id) openEditor(d.id);
          else openSnel(d.id, d.el);
        } else if (d.type === 'resize') {
          const block = d.el.closest('.blok');
          const id = block?.dataset.id;
          if (id) openEditor(id);
        }
        return;
      }
      eindSleep(e, true);
    });
    document.addEventListener('pointercancel', () => { if (drag && drag.started) eindSleep(null, false); drag = null; });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && ctx.container.querySelector('[data-maglaag]')) { sluitMagazijn(); return; }
      if (e.key === 'Escape') { if (drag && drag.started) eindSleep(null, false); else if (ui.oc) sluitOc(); else if (ui.drawer) closeEditor(); else if (ui.pn) sluitPn(true); else if (ui.snel) sluitSnel(); else if (ui.max && !(e.target.matches && e.target.matches('input,select,textarea'))) { ui.max = null; render(); } }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && ui.drawer) { e.preventDefault(); toast('Sluit eerst het venster, dan kun je ongedaan maken.', true); }
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-skchip],[data-skzone],[data-pnchip],[data-pnzone]') && ctx.container.contains(e.target)) { e.preventDefault(); klik(e.target); }
    });
  }

  /* via Werkbonnen › Koppelen staat de klus meteen open voor slepen (geen slotje nodig); sluiten zet hem weer dicht */
  function zetKlusOpen(id) {
    const k = data.klussen.find(x => x.id === id);
    if (k && ctx.canEdit && klusStatus(k) !== 'voorbij' && sleepDicht(id)) sleepOpenZet(id);
  }
  /* vanuit Werkopdrachten: het blok van die opdracht kort laten oplichten. De stand staat in ui, zodat het oplichten
     doorloopt als het bord intussen opnieuw getekend wordt */
  const LICHT_MS = 4000;
  function lichtBlokken() {
    const l = ui.licht; if (!l) return [];
    const ids = new Set(data.klussen.filter(k => k.werkId === l.werk && k.datum === l.datum).map(k => k.id));
    return [...ctx.container.querySelectorAll('.track[data-mw="_none"] .blok[data-id], .track[data-mw="_ovz"] .blok[data-id]')].filter(b => ids.has(b.dataset.id) && !b.classList.contains('vervolg'));
  }
  function lichtOp() {
    if (!ui.licht) return;
    const voorbij = Date.now() - ui.licht.sinds;
    if (voorbij >= LICHT_MS || ui.week || ui.datum !== ui.licht.datum) { ui.licht = null; ctx.container.querySelectorAll('.blok.oplicht').forEach(b => b.classList.remove('oplicht')); return; }
    lichtBlokken().forEach(b => { b.style.animationDelay = -voorbij + 'ms'; b.classList.add('oplicht'); });
  }
  function toonWerk(werk) {
    const klus = data.klussen.find(k => k.werkId === werk && k.datum === ui.datum);
    if (!klus) {
      if ((data.alleKlussen || []).some(k => k.werkId === werk)) toast(data.klussen.some(k => k.werkId === werk) ? 'Deze werkopdracht heeft op deze dag geen klus.' : 'Deze werkopdracht hoort bij een andere vestiging. Kies die vestiging bovenin om hem te zien.', true);
      return;
    }
    ui.licht = { werk, datum: ui.datum, sinds: Date.now() };
    /* staat het blok in een dichtgeklapt of weggelaten deel van het bord, zet dat dan eerst open */
    if (!lichtBlokken().length) { if (!inVenster(klus)) ui.nacht = false; ui.max = null; ui.dicht = { ...ui.dicht, ovz: false, los: false }; render(); }
    const blok = lichtBlokken()[0];
    if (!blok) { ui.licht = null; return; }
    ui.licht.sinds = Date.now(); lichtOp();
    blok.scrollIntoView({ block: 'nearest', inline: 'center' }); // niet verder schuiven dan nodig, zodat de datum zo mogelijk in beeld blijft
    setTimeout(lichtOp, LICHT_MS + 50);
  }
  async function open(config) {
    ctx = { container: config.container, request: config.request, canEdit: (await config.canEdit) === true, navigate: config.navigate || (() => {}) };
    ctx.container.classList.add('pb-scope');
    koppel(ctx.container);
    refsKlaar = null; // medewerkers en inhuur opnieuw ophalen: een wijziging in Lijsten (bijv. declarabel) is meteen zichtbaar
    ui.datum = config.date || ui.datum || vandaag(); ui.snel = null; ui.pn = null; ui.sel = null; ui.sleepKlus = null; ui.q = ''; ui.oc = null; ui.licht = null;
    if (config.date) ui.week = false;
    render();
    await laad();
    if (config.werk) toonWerk(config.werk);
    /* vanuit Werkbonnen (bediener ontbreekt / vervanger kiezen): open meteen de snelkaart van die klus */
    if (config.klus) { const el = ctx.container.querySelector(`.blok[data-id="${CSS.escape(config.klus)}"]`); if (el) { el.scrollIntoView({ block: 'center', inline: 'center' }); openSnel(config.klus, el); if (config.klusOpen) zetKlusOpen(config.klus); }
      else if ((data.alleKlussen || []).some(x => x.id === config.klus)) toast('Deze klus hoort bij een andere vestiging. Kies die vestiging bovenin om hem te openen.', true); }
  }

  /* ---------- Overzicht: taken en signalen over een periode, 1-op-1 de regels van het prototype ----------
   * Gegevens komen uit de API (planbord, medewerkers/materieel, afwezigheid, werkvoorraad en ontbrekende gegevens);
   * de regels (open plekken, dubbel geboekt, afwezig, certificaten, keuring, bediener, werkbonnen) zijn dezelfde
   * als op het planbord, zodat Overzicht en Planbord hetzelfde tellen. */
  const TGROEP = [['fout', 'Eerst oplossen', 'danger', 'Dubbel geboekt of afwezig: dit klopt nu niet.'], ['open', 'Nog plannen', 'warn', 'Er ontbreken mensen of materieel.'],
    ['over', 'Overcapaciteit', 'warn', 'Meer mensen of materieel ingepland dan gevraagd: bevestig dit in de klus.'],
    ['check', 'Controleren', 'k5', 'Certificaten, keuringen en koppelingen.'], ['wb', 'Afronden: werkbonnen', 'k2', 'Alles staat, alleen de werkbonnen nog.'],
    ['vr', 'Werkvoorraad · inplannen als er ruimte is', 'k7', 'Opvulwerk voor klanten zonder vaste datum.'], ['info', 'Ter info', 'k8', 'Gegevens om aan te vullen.']];
  async function overzicht({ request, van, tot }) {
    if (!ctx) ctx = { container: null, request, canEdit: false, navigate: () => {} };
    else if (request) ctx.request = request; // altijd de request van de aanroeper (bijv. Overzicht met de vestigingkeuze)
    ++loadSeq; // een lopende planbordlading mag dit niet overschrijven; het planbord laadt opnieuw bij openen
    const [orders, sig] = await Promise.all([
      ctx.request('/api/planning/planbord?from=' + addDays(van, -1) + '&to=' + addDays(tot, 1)),
      ctx.request('/api/planning/overzicht/signalen?van=' + van + '&tot=' + tot).catch(() => null),
      laadRefs(), laadBeschikbaarheid(addDays(van, -1), addDays(tot, 1))
    ]);
    data.orders = new Map((orders || []).map(o => [o.id, o]));
    data.klussen = maakKlussen(orders || []);
    data.van = addDays(van, -1); data.tot = addDays(tot, 1);
    // vestigingkeuze in de header: taken alleen voor klussen van die vestiging; dubbel geboekt kijkt wel naar alle klussen
    const vest = window.VsvkVestiging ? window.VsvkVestiging.get() : 'alle';
    const inVest = k => !vest || vest === 'alle' || (k.order && k.order.vestigingId === vest);
    const vestKlussen = d => dagKlussen(d).filter(inVest);
    const groepen = new Map(data.mat.map(m => [m.id, m.groepId]));
    const abs = k => ({ a: absMs(k.datum, k.start), b: absMs(k.datum, k.start + k.duur) });
    const raaktTijd = (x, y) => { const p = abs(x), q = abs(y); return p.a < q.b - 1 && q.a < p.b - 1; };
    const raakt = (x, y) => mensBotst(x, y, raaktTijd);
    const afwRaakt = (a, k) => { if (k.vrij && a.hele === false) return false; const iv = afwInterval(a, k.datum); return !!iv && iv[0] < Math.min(24, k.start + k.duur) - 1e-9 && Math.max(0, k.start) < iv[1] - 1e-9; };
    // dubbel geboekt: beide klussen, zodat de planner in het Overzicht kan kiezen welke hij opent
    const keuzes = (...ks) => ks.slice().sort((a, b) => abs(a).a - abs(b).a).map(x => ({ klusId: x.id, datum: x.datum, titel: [x.order.nummer, x.klant].filter(Boolean).join(' · '),
      sub: [datumKort(x.datum) + ' ' + klusTijd(x), kopVan(x)].filter(Boolean).join(' · ') }));
    const out = [], dub = new Set(), certAgg = new Map(), wbAgg = new Map(), dagen = [];
    for (let d = van; d <= tot; d = addDays(d, 1)) dagen.push(d);
    for (const d of dagen) for (const k of vestKlussen(d)) {
      const naam = k.klant + (kopVan(k) ? ' · ' + kopVan(k) : ''), nr = k.order.nummer ? k.order.nummer + ' · ' : '';
      const base = { datum: d, klusId: k.id, werkId: k.werkId, wie: nr + naam, tijd: k.vrij ? ZONDER_TIJD : klusTijd(k), voorbij: klusStatus(k) === 'voorbij' };
      // dubbel geboekt
      for (const o of data.klussen) {
        if (o.id === k.id) continue;
        for (const m of k.medewerkers.filter(m => o.medewerkers.includes(m) && raakt(kVoor(k, m), kVoor(o, m)))) {
          const key = [k.id, o.id].sort().join('|') + m; if (dub.has(key)) continue; dub.add(key);
          out.push({ ...base, groep: 'fout', tekst: `${mwNaam(m)} staat dubbel geboekt`, sub: `ook op ${o.klant} ${datumKort(o.datum)}`, klussen: keuzes(k, o), acties: [['Klus openen', 'klus']] });
        }
        for (const x of k.inhuur.filter(x => o.inhuur.some(y => y.id === x.id) && raakt(kVoor(k, 'ext:' + x.id), kVoor(o, 'ext:' + x.id)))) {
          const key = [k.id, o.id].sort().join('|') + 'ext:' + x.id; if (dub.has(key)) continue; dub.add(key);
          out.push({ ...base, groep: 'fout', tekst: `${x.naam} (inhuur) staat dubbel geboekt`, sub: `ook op ${o.klant} ${datumKort(o.datum)}`, klussen: keuzes(k, o), acties: [['Klus openen', 'klus']] });
        }
        for (const x of k.materieel.filter(x => o.materieel.some(y => y.id === x.id) && matBotst(k, o, x.id, raaktTijd))) {
          const key = [k.id, o.id].sort().join('|') + x.id; if (dub.has(key)) continue; dub.add(key);
          out.push({ ...base, groep: 'fout', tekst: `${x.naam} is dubbel ingezet`, sub: `ook op ${o.klant} ${datumKort(o.datum)}`, klussen: keuzes(k, o), acties: [['Klus openen', 'klus']] });
        }
      }
      // afwezig maar ingepland
      for (const m of k.medewerkers) { const a = data.afwLijst.find(a => a.wie === m && afwRaakt(a, kVoor(k, m))); if (a) out.push({ ...base, groep: 'fout', tekst: `${mwNaam(m)} is afwezig${a.type === 'Afwezig' ? '' : ` (${String(a.type).toLowerCase()})`}`, sub: 'maar staat ingepland', acties: [['Vervanging regelen', 'klus', 'primary']] }); }
      for (const x of k.materieel) { const a = data.afwLijst.find(a => a.wie === x.id && afwRaakt(a, k)); if (a) out.push({ ...base, groep: 'fout', tekst: `${x.naam} is niet beschikbaar (${String(a.type).toLowerCase()})`, sub: 'maar staat ingepland', acties: [['Vervanging regelen', 'klus', 'primary']] }); }
      // open plekken
      const v = vulling(k);
      if (v.open || v.openMat) out.push({ ...base, groep: 'open', tekst: `${v.open + v.openMat} plek${v.open + v.openMat > 1 ? 'ken' : ''} open`, sub: nogNodig(v).join(', '), acties: [['Invullen', 'klus', 'primary']] });
      if (v.extra || v.extraMat) out.push({ ...base, groep: 'over', tekst: [v.extra ? `${v.extra} ${v.extra === 1 ? 'mens' : 'mensen'} meer dan gevraagd (${v.gepland}/${v.nodig})` : '', v.extraMat ? `${v.extraMat} materieel meer dan gevraagd (${v.geplandMat}/${v.nodigMat})` : ''].filter(Boolean).join(' · '), sub: 'open de klus en bevestig de overcapaciteit', acties: [['Klus openen', 'klus', 'primary']] });
      if (!(v.open || v.openMat) && !k.medewerkers.length && !k.inhuur.length && !v.nodig && !(v.nodigMat || k.materieel.length)) out.push({ ...base, groep: 'open', tekst: 'Nog niemand ingepland', sub: 'losse klus zonder medewerker', acties: [['Openen', 'klus', 'primary']] });
      // certificaten en keuringen
      for (const m of k.medewerkers) {
        const mw = data.mw.find(x => x.id === m); if (!mw) continue;
        for (const sk of mw.skills || []) if (sk.geldigTot && sk.geldigTot < k.datum) {
          const key = m + '|' + sk.naam; if (!certAgg.has(key)) certAgg.set(key, { ...base, groep: 'check', tekst: `${mw.naam}: ${sk.naam}`, dt: sk.geldigTot, n: 0, acties: [['Certificaat bijwerken', 'team']] }); certAgg.get(key).n++;
        }
      }
      for (const x of k.materieel) {
        const kt = (data.matInfo.get(x.id) || {}).keuringTot;
        if (kt && kt < k.datum) out.push({ ...base, groep: 'check', tekst: `${x.naam}: keuring verlopen`, sub: 'sinds ' + korteDatum(kt), acties: [['Team', 'team']] });
      }
      // bediener: materieel moet gekoppeld zijn aan iemand die die dag op de klus staat (behalve losse verhuur)
      if (window.VsvkBediener) for (const st of window.VsvkBediener.ontbreekt(k.order, k.job, groepen))
        out.push({ ...base, groep: 'check', tekst: `${st.naam} is aan niemand gekoppeld`, sub: 'wie neemt het mee?', acties: [['Klus openen', 'klus']] });
      // werkbonnen
      if (!isOptie(k)) {
        const inz = (k.job.inzetten || []).filter(i => (!i.datum || i.datum === k.datum) && (i.medewerkerId || i.inhuurmedewerkerId));
        const zonder = inz.filter(i => !i.werkbon || i.werkbon.status === 'vervallen');
        const oud = inz.filter(i => i.werkbon && i.werkbon.gewijzigdNaUitgifte && ['uitgereikt', 'aangemaakt', 'niet_geprint'].includes(i.werkbon.status));
        if (zonder.length) { if (!wbAgg.has(d)) wbAgg.set(d, { datum: d, klusId: null, wie: '', tijd: '', groep: 'wb', n: 0, ks: 0, acties: [['Werkbonnen maken', 'werkbonnen']] }); const g = wbAgg.get(d); g.n += zonder.length; g.ks++; }
        if (oud.length) out.push({ ...base, groep: 'wb', tekst: `${oud.length} werkbon${oud.length > 1 ? 'nen' : ''} verouderd`, sub: 'gewijzigd na het uitreiken · opnieuw printen', acties: [['Werkbonnen', 'werkbonnen', 'primary']] });
      }
    }
    certAgg.forEach(c => out.push({ ...c, tijd: '', sub: `staat op ${c.n} klus${c.n > 1 ? 'sen' : ''}`, wie: 'verlopen sinds ' + korteDatum(c.dt) }));
    wbAgg.forEach(g => out.push({ ...g, tekst: `${g.n} werkbon${g.n > 1 ? 'nen' : ''} nog maken`, wie: `${g.ks} klus${g.ks > 1 ? 'sen' : ''} op ${datumKort(g.datum)}` }));
    for (const x of (sig && sig.info) || []) {
      const base = { datum: x.startDatum, werkId: x.werkopdrachtId, wie: (x.nummer ? x.nummer + ' · ' : '') + x.klant + (x.kop ? ' · ' + x.kop : ''), tijd: '' };
      if (x.geenBesteller) out.push({ ...base, groep: 'info', tekst: 'Geen besteller ingevuld', sub: '', acties: [['Werkopdracht', 'werkopdracht']] });
      if (x.adresOnvolledig) out.push({ ...base, groep: 'info', tekst: 'Adres van de klant onvolledig', sub: x.klant, acties: [['Klanten', 'klanten']] });
    }
    const taken = out.filter(t => !(t.voorbij && ['fout', 'open', 'check'].includes(t.groep))).sort((a, b) => a.datum.localeCompare(b.datum));
    for (const w of (sig && sig.werkvoorraad) || []) taken.push({ datum: '', groep: 'vr', werkId: w.id, tekst: w.kop || 'Opvulwerk', wie: (w.nummer ? w.nummer + ' · ' : '') + w.klant,
      sub: [w.uiterlijkKlaar ? 'uiterlijk klaar ' + korteDatum(w.uiterlijkKlaar) : '', w.geschatteUren ? '± ' + w.geschatteUren + ' uur' : '', w.prioriteit && w.prioriteit !== 'normaal' ? 'prioriteit ' + w.prioriteit : ''].filter(Boolean).join(' · '),
      tijd: '', acties: [['Inplannen', 'werkopdracht', 'primary']] });
    const dagInfo = dagen.map(d => { const ks = vestKlussen(d); return { datum: d, klussen: ks.length, mensen: new Set(ks.flatMap(k => k.medewerkers)).size }; });
    return { dagen: dagInfo, taken, groepen: TGROEP };
  }
  const korteDatum = s => { const d = parseD(s); return pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear(); };

  /* Teller voor het hoofdmenu: klussen in "Te plannen" (niemand ingepland of nog open plekken mensen/materieel),
     opgeteld over de periode, zonder de gedeelde planbordtoestand te raken. Voorbije klussen tellen niet. */
  async function tePlannen({ request, van, tot }) {
    const orders = await request('/api/planning/planbord?from=' + van + '&to=' + tot);
    return maakKlussen(orders || []).filter(k => k.datum >= van && k.datum <= tot && klusStatus(k) !== 'voorbij')
      .filter(k => { const v = vulling(k); return (!k.medewerkers.length && !k.inhuur.length && !zonderPloeg(k, v)) || v.open > 0 || v.openMat > 0 || v.extra > 0 || v.extraMat > 0; }).length;
  }
  window.VsvkPlanbord = {
    open,
    overzicht,
    tePlannen,
    model: { voorraadOpDag, klusTijd, zonderPloeg, magazijnLijst, magazijnHTML, sleepDicht, sleepOpenZet, matKaart, POOL_TABS, poolKeuze, ts, apiTijd, maakKlussen, vulling, nogNodig, lijnNaam, matLijnNaam, vensterTijden, bezettingPerBehoefte, lanes, conflicten, dagStukken, dagcheck, dagcheckHTML, ocStappen, ocStand, kVoor, klusStatus, ploegVoorstel, ploegBody, ploegIn, staatOp, conceptErbij, conceptEraf, pnHTML, nietMee, datumLabels, datumLabelHTML, mensenPool, mensenVolgorde, mensenSelectie, mensenWaarde, inhuurInzet, inhuurRijen, hkIhHTML, hkMatHTML, persoonTijd, redenMw, kwPersoonVanVoorstel, inhuurWeg, regelSleutel, zetVak, bedienerZet, vensterConcept, windowWrite, herberekenWrite, data }
  };
}());
