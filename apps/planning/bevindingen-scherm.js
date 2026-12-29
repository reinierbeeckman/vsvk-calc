/* Bevindingen uit het testen (menu Bevindingen): links de lijst, rechts de bevinding met het verloop en de reacties.
   Iedereen meldt en reageert binnen de eigen vestiging; elke status zetten kan alleen als de API magStatus geeft (developer of beheerder).
   De melder sluit een eigen bevinding na het testen, of zet hem terug; de API bewaakt dat ook. */
(function () {
  'use strict';
  const PAD = '/api/planning/bevindingen';
  const STATUS = { nieuw: 'Nieuw', behandeling: 'In behandeling', vraag: 'Vraag aan melder', testen: 'Klaar om te testen', afgerond: 'Afgerond', afgewezen: 'Wordt niet gedaan' };
  const SOORT = { fout: 'Fout', wens: 'Wens', vraag: 'Vraag' };
  const ERNST = { blokkeert: 'Kan niet verder', vervelend: 'Vervelend', klein: 'Kleinigheid' };
  const SCHERMEN = ['Overzicht', 'Werkopdrachten', 'Planbord', 'Werkbonnen', 'Team', 'Lijsten', 'Calculatie', 'Anders'];
  const MAX_BEELD = 640 * 1024; // ruim onder de limiet van de server en van een proxy (1 MB) na omzetten naar tekst
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const nummer = n => 'B-' + String(n).padStart(3, '0');
  const wanneer = iso => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  const leeg = scherm => ({ titel: '', tekst: '', soort: 'fout', scherm: SCHERMEN.includes(scherm) ? scherm : '', ernst: 'vervelend', beeld: '' });

  const GESLOTEN = ['afgerond', 'afgewezen'];
  /* Knoppen onder de status: [nieuwe status, tekst, hoofdknop]. Zelfde regels als MelderMag in de API. */
  function acties(b, magStatus) {
    if (!magStatus && !b.vanMij) return [];
    if (b.status === 'afgerond' || (b.status === 'afgewezen' && magStatus)) return [['behandeling', 'Heropenen', false]];
    if (b.status === 'afgewezen') return [];
    return [...(b.status === 'testen' ? [['behandeling', 'Werkt nog niet', false]] : []), ['afgerond', 'Opgelost, sluiten', b.status === 'testen']];
  }

  const ui = { q: '', status: 'open', mijn: false, id: null, form: null, fout: '', reactie: '', bezig: false, melding: '', slecht: false };
  let ctx = null, data = null, detail = null, laadFout = '', beurt = 0, timer = null, gekoppeld = null;

  function filter(lijst, keuze) {
    const q = keuze.q.trim().toLowerCase();
    return lijst.filter(b => (!keuze.status || (keuze.status === 'open' ? !GESLOTEN.includes(b.status) : b.status === keuze.status)) && (!keuze.mijn || b.vanMij)
      && (!q || [nummer(b.nummer), b.titel, b.omschrijving, b.scherm, b.melder, b.vestiging].join(' ').toLowerCase().includes(q)));
  }
  /* Getal in het menu: wat jij moet doen. Developer: nieuwe bevindingen. Ieder ander, ook de beheerder: eigen bevindingen met een vraag of om te testen. */
  function teller(antwoord) {
    const lijst = (antwoord && antwoord.bevindingen) || [];
    if (antwoord && antwoord.developer) { const n = lijst.filter(b => b.status === 'nieuw').length; return { n, tekst: n + (n === 1 ? ' nieuwe bevinding' : ' nieuwe bevindingen') }; }
    const n = lijst.filter(b => b.vanMij && (b.status === 'vraag' || b.status === 'testen')).length;
    return { n, tekst: n + (n === 1 ? ' bevinding van jou wacht' : ' bevindingen van jou wachten') + ' op antwoord of op een test' };
  }

  const st = s => `<span class="bvst bvst-${esc(s)}">${esc(STATUS[s] || s)}</span>`;
  const opties = (bron, gekozen) => Object.entries(bron).map(([k, v]) => `<option value="${k}" ${k === gekozen ? 'selected' : ''}>${v}</option>`).join('');
  const veel = () => !!data && new Set(data.bevindingen.map(b => b.vestigingId)).size > 1;

  function rijenHTML() {
    if (laadFout) return `<div class="empty">${esc(laadFout)}</div>`;
    if (!data) return '<div class="empty">Bevindingen laden…</div>';
    const lijst = filter(data.bevindingen, ui), v = veel();
    if (!lijst.length) return `<div class="empty">${data.bevindingen.length ? ui.status === 'open' && !ui.mijn && !ui.q.trim() ? 'Geen open bevindingen. Kies Alle statussen om gesloten bevindingen te zien.' : 'Geen bevindingen gevonden. Pas het filter of de zoektekst aan.' : 'Nog geen bevindingen. Meld de eerste met + Bevinding.'}</div>`;
    return lijst.map(b => `<button type="button" class="bvrij" data-bv="open" data-id="${esc(b.id)}" aria-pressed="${!ui.form && ui.id === b.id}" title="${esc(b.titel)}"><span class="bvkop"><span class="num">${nummer(b.nummer)}</span><b>${esc(b.titel)}</b></span><span class="bvsub">${st(b.status)}<span class="bvmeta">${esc([b.scherm, b.melder, v ? b.vestiging : ''].filter(Boolean).join(' · '))}</span>${b.reacties ? `<span class="bvreac">${b.reacties === 1 ? '1 reactie' : b.reacties + ' reacties'}</span>` : ''}</span></button>`).join('');
  }
  /* Zelfde keuzelijst als bij Werkopdrachten en Werkbonnen: openen toont altijd alle schermen, ook als er al iets staat; eigen tekst mag */
  function schermHTML(waarde) {
    return `<span class="kcombo"><input id="bv_scherm" data-f="scherm" role="combobox" aria-expanded="false" aria-controls="bv_schermen" aria-autocomplete="list" autocomplete="off" maxlength="40" placeholder="Kies of typ een scherm" value="${esc(waarde)}"><button type="button" class="kcombo-knop" data-kcombo="open" tabindex="-1" aria-label="Alle schermen tonen">▾</button><ul id="bv_schermen" class="kcombo-lijst" role="listbox" aria-label="Schermen" hidden>${SCHERMEN.map(s => `<li role="option" data-kwaarde="${esc(s)}" aria-selected="${s === waarde}">${esc(s)}</li>`).join('')}<li class="kcombo-leeg" hidden>Niet in de lijst: wordt opgeslagen zoals getypt</li></ul></span>`;
  }
  /* Schrijfwijze uit de lijst als het scherm daarin staat, anders de getypte tekst */
  const schermVan = tekst => { const t = String(tekst || '').trim(); return SCHERMEN.find(s => s.toLowerCase() === t.toLowerCase()) || t; };
  function formHTML(f) {
    const waar = data && data.vestiging;
    return `<form class="bvform" data-bvform novalidate><h2>Nieuwe bevinding</h2>
      <p class="hint">${waar ? 'Zichtbaar voor iedereen van <b>' + esc(waar) + '</b>. ' : 'Kies eerst bovenin een vestiging. '}Je naam en de datum worden vanzelf ingevuld.</p>
      <label class="bvf"><span>Wat gaat er mis of wat wil je anders?</span><input id="bv_titel" data-f="titel" value="${esc(f.titel)}" maxlength="120" placeholder="Bijvoorbeeld: datum verspringt na opslaan" autocomplete="off"></label>
      <div class="bvdrie"><label class="bvf"><span>Soort</span><select id="bv_soort" data-f="soort">${opties(SOORT, f.soort)}</select></label>
        <label class="bvf"><span>Scherm</span>${schermHTML(f.scherm)}</label>
        <label class="bvf"><span>Hoe erg is het?</span><select id="bv_ernst" data-f="ernst">${opties(ERNST, f.ernst)}</select></label></div>
      <label class="bvf"><span>Uitleg</span><textarea id="bv_tekst" data-f="tekst" rows="5" maxlength="4000" placeholder="Wat deed je, wat gebeurde er en wat had je verwacht?">${esc(f.tekst)}</textarea></label>
      ${f.beeld ? `<div class="bvbeeld"><img src="${esc(f.beeld)}" alt="Gekozen schermafbeelding"><button type="button" class="btn sm" data-bv="beeldweg">Afbeelding verwijderen</button></div>`
        : '<label class="bvkies" tabindex="0">+ Schermafbeelding kiezen of plakken met Ctrl+V<input type="file" id="bv_bestand" accept="image/png,image/jpeg,image/webp" hidden></label>'}
      <p class="bvfout" role="alert">${esc(ui.fout)}</p>
      <div class="bvknop"><button type="submit" class="btn primary" ${ui.bezig ? 'disabled' : ''}>Bevinding toevoegen</button><button type="button" class="btn ghost" data-bv="annuleer">Annuleren</button></div></form>`;
  }
  function detailHTML() {
    if (!ui.id) return '<div class="empty bvleeg">Kies links een bevinding, of meld een nieuwe met + Bevinding.</div>';
    if (!detail) return '<div class="empty bvleeg">Bevinding laden…</div>';
    const b = detail.bevinding, mag = data && data.magStatus;
    const regel = r => `<div class="bvregel ${r.soort}"><small><b>${esc(r.door)}</b> · ${esc(wanneer(r.op))}</small>${r.soort === 'status' ? `<span>Status gewijzigd naar ${st(r.tekst)}</span>` : `<p>${esc(r.tekst)}</p>`}</div>`;
    return `<div class="bvdetail"><div class="bvhoofd"><div><span class="num">Bevinding ${nummer(b.nummer)}</span><h2>${esc(b.titel)}</h2></div>
        <div class="bvstatus">${mag ? `<label class="bvf"><span>Status aanpassen</span><select id="bv_status" class="bvst-${esc(b.status)}" ${ui.bezig ? 'disabled' : ''}>${opties(STATUS, b.status)}</select></label>` : `<span class="bvlabel">Status</span>${st(b.status)}`}${acties(b, mag).map(([s, tekst, hoofd]) => `<button type="button" class="btn sm ${hoofd ? 'primary' : ''}" data-bv="status" data-status="${s}" ${ui.bezig ? 'disabled' : ''}>${tekst}</button>`).join('')}</div></div>
      <p class="bvinfo"><span class="chip ${b.soort === 'fout' ? 'fout' : ''}">${esc(SOORT[b.soort] || b.soort)}</span> ${esc(b.scherm)} · <span class="${b.ernst === 'blokkeert' ? 'erg' : ''}">${esc(ERNST[b.ernst] || b.ernst)}</span> · ${esc(b.melder)}, ${esc(wanneer(b.aangemaaktOp))}${b.vestiging ? ' · ' + esc(b.vestiging) : ''}</p>
      <p class="bvtekst">${esc(b.omschrijving) || '<span class="hint">Geen uitleg ingevuld.</span>'}</p>
      ${b.heeftAfbeelding ? `<a class="bvfoto" href="${PAD}/${esc(b.id)}/afbeelding" target="_blank" rel="noopener" title="Openen op ware grootte"><img src="${PAD}/${esc(b.id)}/afbeelding" alt="Schermafbeelding bij deze bevinding"></a>` : ''}
      <h3>Verloop</h3>${detail.verloop.length ? detail.verloop.map(regel).join('') : '<p class="hint">Nog geen reacties.</p>'}</div>
      <form class="bvreageer" data-bvreactie><textarea id="bv_reactie" rows="2" maxlength="2000" aria-label="Reactie" placeholder="Schrijf een reactie">${esc(ui.reactie)}</textarea><button type="submit" class="btn" ${ui.bezig ? 'disabled' : ''}>Reageren</button></form>`;
  }
  function paginaHTML() {
    return `<div class="bvpaneel"><div class="bvlinks"><div class="bvtool"><div class="bvknop"><button type="button" class="btn primary" data-bv="nieuw" ${data ? '' : 'disabled'}>+ Bevinding</button><button type="button" class="btn" data-bv="mijn" aria-pressed="${ui.mijn}">Alleen van mij</button></div>
        <div class="bvzoek"><input type="search" id="bv_q" value="${esc(ui.q)}" aria-label="Zoeken in bevindingen" placeholder="Zoek op tekst, scherm of naam"><select id="bv_filter" aria-label="Filter op status"><option value="open" ${ui.status === 'open' ? 'selected' : ''}>Alle open</option><option value="" ${ui.status ? '' : 'selected'}>Alle statussen</option>${opties(STATUS, ui.status)}</select></div></div>
        <div class="bvlijst">${rijenHTML()}</div></div>
      <div class="bvrechts">${ui.form ? formHTML(ui.form) : laadFout ? '' : detailHTML()}</div></div><div class="bvtoast ${ui.slecht ? 'slecht' : ''}" role="status" ${ui.melding ? '' : 'hidden'}>${esc(ui.melding)}</div>`;
  }

  function render() {
    if (!ctx) return;
    const c = ctx.container, actief = document.activeElement, id = actief && actief.id && c.contains(actief) ? actief.id : '';
    const pos = id && typeof actief.selectionStart === 'number' ? [actief.selectionStart, actief.selectionEnd] : null;
    const boven = ['.bvlijst', '.bvrechts'].map(s => { const n = c.querySelector(s); return n ? n.scrollTop : 0; });
    c.innerHTML = paginaHTML();
    ['.bvlijst', '.bvrechts'].forEach((s, i) => { const n = c.querySelector(s); if (n) n.scrollTop = boven[i]; });
    if (id) { const n = document.getElementById(id); if (n) { n.focus({ preventScroll: true }); if (pos) try { n.setSelectionRange(pos[0], pos[1]); } catch { /* geen tekstveld */ } } }
  }
  let toastT = null;
  function toast(tekst, slecht) {
    clearTimeout(toastT); ui.melding = tekst; ui.slecht = !!slecht;
    const n = ctx && ctx.container.querySelector('.bvtoast'); if (n) { n.textContent = tekst; n.className = 'bvtoast' + (slecht ? ' slecht' : ''); n.hidden = !tekst; }
    if (tekst) toastT = setTimeout(() => toast(''), slecht ? 7000 : 3500);
  }
  function meldTeller() {
    if (data && typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent('vsvk-bevindingen', { detail: teller(data) }));
  }

  async function laad(stil) {
    const n = ++beurt, klaar = stil ? () => {} : window.VsvkLoading?.begin() || (() => {});
    try {
      const antwoord = await ctx.request(PAD); if (n !== beurt) return;
      data = antwoord; laadFout = '';
      if (ui.id && !data.bevindingen.some(b => b.id === ui.id)) { ui.id = null; detail = null; }
      const breed = !window.matchMedia || !window.matchMedia('(max-width:900px)').matches;
      if (!ui.id && !ui.form && breed) { const eerste = filter(data.bevindingen, ui)[0]; if (eerste) ui.id = eerste.id; }
      if (ui.id) { const d = await ctx.request(PAD + '/' + ui.id); if (n !== beurt) return; if (d.bevinding.id === ui.id) detail = d; }
      meldTeller(); render();
    } catch (error) {
      if (n !== beurt) return;
      if (stil) return; // achtergrond verversen: laat staan wat er staat
      if (!data) laadFout = 'Bevindingen laden mislukt: ' + error.message; else toast('Bevindingen laden mislukt: ' + error.message, true);
      render();
    } finally { klaar(); }
  }
  async function kies(id) {
    ui.id = id; ui.form = null; ui.reactie = ''; detail = null; render();
    const klaar = window.VsvkLoading?.begin() || (() => {});
    try { const d = await ctx.request(PAD + '/' + id); if (ui.id === id) { detail = d; render(); if (window.matchMedia?.('(max-width:900px)').matches) ctx.container.querySelector('.bvrechts')?.scrollIntoView({ block: 'start' }); } }
    catch (error) { toast('Bevinding openen mislukt: ' + error.message, true); }
    finally { klaar(); }
  }
  function verwerk(d) {
    beurt++; // een lijst die nog onderweg is, is ouder dan dit antwoord
    const i = data.bevindingen.findIndex(b => b.id === d.bevinding.id);
    if (i < 0) data.bevindingen.unshift(d.bevinding); else data.bevindingen[i] = d.bevinding;
    if (ui.id === d.bevinding.id) detail = d;
    meldTeller();
  }
  async function schrijf(pad, methode, body, etag) {
    ui.bezig = true; render();
    try { return await ctx.request(pad, { method: methode, headers: { 'Content-Type': 'application/json', ...(etag ? { 'If-Match': etag } : {}) }, body: JSON.stringify(body) }); }
    finally { ui.bezig = false; }
  }
  async function verstuur() {
    const f = ui.form; if (!f || ui.bezig) return;
    const scherm = schermVan(f.scherm);
    ui.fout = !f.titel.trim() ? 'Vul in wat er misgaat of wat je anders wilt.' : !scherm ? 'Kies of typ het scherm waar het om gaat.' : '';
    if (ui.fout) { render(); ctx.container.querySelector(f.titel.trim() ? '#bv_scherm' : '#bv_titel')?.focus(); return; }
    const vest = window.VsvkVestiging && window.VsvkVestiging.get();
    try {
      const d = await schrijf(PAD, 'POST', { titel: f.titel, omschrijving: f.tekst, soort: f.soort, scherm, ernst: f.ernst, afbeelding: f.beeld ? f.beeld.split(',')[1] : null, vestigingId: vest && vest !== 'alle' ? vest : null });
      ui.form = null; ui.id = d.bevinding.id; ui.q = ''; ui.status = 'open'; ui.reactie = ''; verwerk(d); render(); toast(nummer(d.bevinding.nummer) + ' is toegevoegd.');
    } catch (error) { ui.fout = 'Toevoegen mislukt: ' + error.message; render(); } // het formulier blijft ingevuld
  }
  async function reageer() {
    const tekst = ui.reactie.trim(), id = ui.id; if (!tekst || !id || ui.bezig) return;
    try { const d = await schrijf(`${PAD}/${id}/reacties`, 'POST', { tekst }); ui.reactie = ''; verwerk(d); render(); const r = ctx.container.querySelector('.bvdetail'); r?.lastElementChild?.scrollIntoView({ block: 'nearest' }); }
    catch (error) { render(); toast('Reageren mislukt: ' + error.message, true); }
  }
  async function zetStatus(status) {
    const b = detail && detail.bevinding; if (!b || status === b.status || ui.bezig) return render();
    try { const d = await schrijf(`${PAD}/${b.id}/status`, 'PUT', { status }, b.eTag); verwerk(d); render(); toast(status === 'afgerond' ? nummer(b.nummer) + ' is gesloten.' : nummer(b.nummer) + ' staat op ' + STATUS[status] + '.'); }
    catch (error) {
      if (error.status === 412) { await laad(true); toast('Deze bevinding is intussen gewijzigd. Je ziet nu de nieuwste stand; kies de status zo nodig opnieuw.', true); }
      else { render(); toast('Status aanpassen mislukt: ' + error.message, true); }
    }
  }

  /* Schermafbeelding verkleinen in de browser: eerst op maat, daarna in stappen lager in kwaliteit tot hij klein genoeg is */
  async function beeldVan(bestand) {
    if (!bestand || !/^image\/(png|jpeg|webp)$/.test(bestand.type)) throw new Error('Kies een PNG-, JPG- of WebP-afbeelding.');
    const url = URL.createObjectURL(bestand);
    try {
      const img = await new Promise((ok, nee) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => nee(new Error('Deze afbeelding kan niet worden gelezen.')); i.src = url; });
      let max = 1920;
      for (const kwaliteit of [.9, .8, .7, .6, .5, .5]) {
        const s = Math.min(1, max / Math.max(img.width, img.height)), doek = document.createElement('canvas');
        doek.width = Math.max(1, Math.round(img.width * s)); doek.height = Math.max(1, Math.round(img.height * s));
        const p = doek.getContext('2d'); p.fillStyle = '#fff'; p.fillRect(0, 0, doek.width, doek.height); p.drawImage(img, 0, 0, doek.width, doek.height);
        const uit = doek.toDataURL('image/jpeg', kwaliteit); if (uit.length * .75 <= MAX_BEELD) return uit;
        max = Math.round(max * .85);
      }
      throw new Error('Deze afbeelding is te groot. Maak een uitsnede en probeer het opnieuw.');
    } finally { URL.revokeObjectURL(url); }
  }
  async function zetBeeld(bestand) {
    const f = ui.form; if (!f) return;
    try { const beeld = await beeldVan(bestand); if (ui.form !== f) return; f.beeld = beeld; ui.fout = ''; } catch (error) { ui.fout = error.message; }
    render();
  }

  const comboVan = el => el && el.closest ? el.closest('.kcombo') : null;
  const comboOpties = c => [...c.querySelectorAll('li[data-kwaarde]')];
  function comboToon(c, alles) {
    const inp = c.querySelector('input'), waarde = inp.value.trim().toLowerCase(), q = alles ? '' : waarde;
    let n = 0, actief = null;
    for (const li of comboOpties(c)) {
      const w = li.dataset.kwaarde.toLowerCase(), zie = !q || w.includes(q);
      li.hidden = !zie; li.classList.remove('actief'); li.setAttribute('aria-selected', String(w === waarde));
      if (zie) { n++; if (w === waarde) actief = li; }
    }
    c.querySelector('.kcombo-leeg').hidden = n > 0; c.querySelector('ul').hidden = false; inp.setAttribute('aria-expanded', 'true');
    if (actief) actief.classList.add('actief');
    c.querySelector('ul').scrollIntoView({ block: 'nearest' });
  }
  function comboDicht(c) { if (!c || !c.isConnected) return; c.querySelector('ul').hidden = true; c.querySelector('input').setAttribute('aria-expanded', 'false'); }
  function comboKies(c, li) { const inp = c.querySelector('input'); inp.value = li.dataset.kwaarde; comboDicht(c); inp.dispatchEvent(new Event('change', { bubbles: true })); }
  function koppelCombo(container) {
    const veld = e => e.target.matches && e.target.matches('.kcombo input') ? comboVan(e.target) : null;
    container.addEventListener('mousedown', e => {
      const li = e.target.closest && e.target.closest('.kcombo li[data-kwaarde]'); if (li) { e.preventDefault(); comboKies(comboVan(li), li); return; }
      const knop = e.target.closest && e.target.closest('[data-kcombo]');
      if (knop) { e.preventDefault(); const c = comboVan(knop); if (c.querySelector('ul').hidden) { c.querySelector('input').focus(); comboToon(c, true); } else comboDicht(c); return; }
      const c = veld(e); if (c && c.querySelector('ul').hidden) comboToon(c, true);
    });
    container.addEventListener('input', e => { const c = veld(e); if (c) comboToon(c, false); });
    container.addEventListener('keydown', e => {
      const c = veld(e); if (!c) return;
      const dicht = c.querySelector('ul').hidden, zicht = comboOpties(c).filter(li => !li.hidden), i = zicht.findIndex(li => li.classList.contains('actief'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (dicht) { comboToon(c, true); return; }
        const j = Math.max(0, Math.min(zicht.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
        zicht.forEach(li => li.classList.remove('actief')); if (zicht[j]) { zicht[j].classList.add('actief'); zicht[j].scrollIntoView({ block: 'nearest' }); }
      } else if (e.key === 'Enter' && !dicht) { // kiest de gemarkeerde optie; zonder markering blijft de getypte tekst staan
        e.preventDefault(); if (zicht[i]) comboKies(c, zicht[i]); else comboDicht(c);
      } else if (e.key === 'Escape' && !dicht) { e.preventDefault(); comboDicht(c); }
    });
    container.addEventListener('focusout', e => { const c = veld(e); if (c) setTimeout(() => { if (document.activeElement !== c.querySelector('input')) comboDicht(c); }, 120); });
  }

  function koppel(c) {
    if (gekoppeld === c) return; gekoppeld = c; koppelCombo(c);
    c.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('[data-bv]') : null; if (!b || b.disabled) return;
      const a = b.dataset.bv;
      if (a === 'open') { if (ui.id !== b.dataset.id || ui.form) kiesVeilig(b.dataset.id); }
      else if (a === 'nieuw') { if (!ui.form) { ui.form = leeg(ctx.vanaf); ui.fout = ''; } render(); c.querySelector('#bv_titel')?.focus(); }
      else if (a === 'status') zetStatus(b.dataset.status).then(() => { if (b.dataset.status === 'behandeling') c.querySelector('#bv_reactie')?.focus(); });
      else if (a === 'mijn') { ui.mijn = !ui.mijn; render(); }
      else if (a === 'annuleer') { if (magWeg()) { ui.form = null; ui.fout = ''; render(); } }
      else if (a === 'beeldweg') { ui.form.beeld = ''; render(); }
    });
    c.addEventListener('input', e => {
      const t = e.target; if (!t) return;
      if (t.id === 'bv_q') { ui.q = t.value; const l = c.querySelector('.bvlijst'); if (l) l.innerHTML = rijenHTML(); }
      else if (t.id === 'bv_reactie') ui.reactie = t.value;
      else if (ui.form && t.dataset && t.dataset.f) ui.form[t.dataset.f] = t.value;
    });
    c.addEventListener('change', e => {
      const t = e.target; if (!t) return;
      if (t.id === 'bv_filter') { ui.status = t.value; render(); }
      else if (t.id === 'bv_status') zetStatus(t.value);
      else if (t.id === 'bv_bestand' && t.files && t.files[0]) zetBeeld(t.files[0]);
      else if (ui.form && t.dataset && t.dataset.f) ui.form[t.dataset.f] = t.value;
    });
    c.addEventListener('submit', e => { e.preventDefault(); if (e.target.matches('[data-bvform]')) verstuur(); else if (e.target.matches('[data-bvreactie]')) reageer(); });
    c.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'bv_reactie') { e.preventDefault(); reageer(); }
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.bvkies')) { e.preventDefault(); e.target.querySelector('input').click(); }
    });
    document.addEventListener('paste', e => {
      if (!ui.form || !ctx || ctx.container.hidden) return;
      const bestand = [...((e.clipboardData && e.clipboardData.files) || [])].find(x => /^image\//.test(x.type)); if (bestand) { e.preventDefault(); zetBeeld(bestand); }
    });
    window.addEventListener('beforeunload', e => { if (vuil()) { e.preventDefault(); e.returnValue = ''; } });
  }
  const vuil = () => !!(ui.form && (ui.form.titel.trim() || ui.form.tekst.trim() || ui.form.beeld)) || !!ui.reactie.trim();
  const magWeg = () => !vuil() || window.confirm('Wat je hebt getypt is nog niet verstuurd. Toch sluiten?');
  function kiesVeilig(id) { if (magWeg()) kies(id); }

  /* config.vanaf = het scherm waar de gebruiker vandaan komt: staat alvast ingevuld bij een nieuwe bevinding */
  async function open(config) {
    ctx = { container: config.container, request: config.request, vanaf: SCHERMEN.includes(config.vanaf) ? config.vanaf : (ctx && ctx.vanaf) || '' };
    koppel(ctx.container); data = null; detail = null; laadFout = ''; render();
    await laad(false);
    clearInterval(timer); timer = setInterval(() => { if (document.visibilityState !== 'hidden' && !ui.bezig && !ui.form && !ui.reactie) laad(true); }, 60000);
  }
  function stop() { clearInterval(timer); timer = null; beurt++; }

  window.VsvkBevindingen = { open, stop, teller, model: { filter, acties, teller, nummer, leeg, STATUS, SCHERMEN, schermHTML, schermVan, zet(d) { data = d; }, rijenHTML } };
})();
