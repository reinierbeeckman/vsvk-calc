/* Bevindingen uit het testen (menu Bevindingen): links de lijst, rechts de bevinding met het verloop en de reacties.
   Iedereen meldt en reageert binnen de eigen vestiging; de status wijzigen kan alleen als de API magStatus geeft (rol development). */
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

  const ui = { q: '', status: '', mijn: false, id: null, form: null, fout: '', reactie: '', bezig: false, melding: '', slecht: false };
  let ctx = null, data = null, detail = null, laadFout = '', beurt = 0, timer = null, gekoppeld = null;

  function filter(lijst, keuze) {
    const q = keuze.q.trim().toLowerCase();
    return lijst.filter(b => (!keuze.status || b.status === keuze.status) && (!keuze.mijn || b.vanMij)
      && (!q || [nummer(b.nummer), b.titel, b.omschrijving, b.scherm, b.melder, b.vestiging].join(' ').toLowerCase().includes(q)));
  }
  /* Getal in het menu: wat jij moet doen. Developer: nieuwe bevindingen. Melder: eigen bevindingen met een vraag of om te testen. */
  function teller(antwoord) {
    const lijst = (antwoord && antwoord.bevindingen) || [];
    if (antwoord && antwoord.magStatus) { const n = lijst.filter(b => b.status === 'nieuw').length; return { n, tekst: n + (n === 1 ? ' nieuwe bevinding' : ' nieuwe bevindingen') }; }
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
    if (!lijst.length) return `<div class="empty">${data.bevindingen.length ? 'Geen bevindingen gevonden. Pas het filter of de zoektekst aan.' : 'Nog geen bevindingen. Meld de eerste met + Bevinding.'}</div>`;
    return lijst.map(b => `<button type="button" class="bvrij" data-bv="open" data-id="${esc(b.id)}" aria-pressed="${!ui.form && ui.id === b.id}" title="${esc(b.titel)}"><span class="bvkop"><span class="num">${nummer(b.nummer)}</span><b>${esc(b.titel)}</b></span><span class="bvsub">${st(b.status)}<span class="bvmeta">${esc([b.scherm, b.melder, v ? b.vestiging : ''].filter(Boolean).join(' · '))}</span>${b.reacties ? `<span class="bvreac">${b.reacties === 1 ? '1 reactie' : b.reacties + ' reacties'}</span>` : ''}</span></button>`).join('');
  }
  function formHTML(f) {
    const waar = data && data.vestiging;
    return `<form class="bvform" data-bvform novalidate><h2>Nieuwe bevinding</h2>
      <p class="hint">${waar ? 'Zichtbaar voor iedereen van <b>' + esc(waar) + '</b>. ' : 'Kies eerst bovenin een vestiging. '}Je naam en de datum worden vanzelf ingevuld.</p>
      <label class="bvf"><span>Wat gaat er mis of wat wil je anders?</span><input id="bv_titel" data-f="titel" value="${esc(f.titel)}" maxlength="120" placeholder="Bijvoorbeeld: datum verspringt na opslaan" autocomplete="off"></label>
      <div class="bvdrie"><label class="bvf"><span>Soort</span><select id="bv_soort" data-f="soort">${opties(SOORT, f.soort)}</select></label>
        <label class="bvf"><span>Scherm</span><input id="bv_scherm" data-f="scherm" list="bv_schermen" value="${esc(f.scherm)}" placeholder="Kies een scherm" autocomplete="off"><datalist id="bv_schermen">${SCHERMEN.map(s => `<option value="${s}"></option>`).join('')}</datalist></label>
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
        <div class="bvstatus">${mag ? `<label class="bvf"><span>Status aanpassen</span><select id="bv_status" class="bvst-${esc(b.status)}" ${ui.bezig ? 'disabled' : ''}>${opties(STATUS, b.status)}</select></label>` : `<span class="bvlabel">Status</span>${st(b.status)}`}</div></div>
      <p class="bvinfo"><span class="chip ${b.soort === 'fout' ? 'fout' : ''}">${esc(SOORT[b.soort] || b.soort)}</span> ${esc(b.scherm)} · <span class="${b.ernst === 'blokkeert' ? 'erg' : ''}">${esc(ERNST[b.ernst] || b.ernst)}</span> · ${esc(b.melder)}, ${esc(wanneer(b.aangemaaktOp))}${b.vestiging ? ' · ' + esc(b.vestiging) : ''}</p>
      <p class="bvtekst">${esc(b.omschrijving) || '<span class="hint">Geen uitleg ingevuld.</span>'}</p>
      ${b.heeftAfbeelding ? `<a class="bvfoto" href="${PAD}/${esc(b.id)}/afbeelding" target="_blank" rel="noopener" title="Openen op ware grootte"><img src="${PAD}/${esc(b.id)}/afbeelding" alt="Schermafbeelding bij deze bevinding"></a>` : ''}
      <h3>Verloop</h3>${detail.verloop.length ? detail.verloop.map(regel).join('') : '<p class="hint">Nog geen reacties.</p>'}</div>
      <form class="bvreageer" data-bvreactie><textarea id="bv_reactie" rows="2" maxlength="2000" aria-label="Reactie" placeholder="Schrijf een reactie">${esc(ui.reactie)}</textarea><button type="submit" class="btn" ${ui.bezig ? 'disabled' : ''}>Reageren</button></form>`;
  }
  function paginaHTML() {
    return `<div class="bvpaneel"><div class="bvlinks"><div class="bvtool"><div class="bvknop"><button type="button" class="btn primary" data-bv="nieuw" ${data ? '' : 'disabled'}>+ Bevinding</button><button type="button" class="btn" data-bv="mijn" aria-pressed="${ui.mijn}">Alleen van mij</button></div>
        <div class="bvzoek"><input type="search" id="bv_q" value="${esc(ui.q)}" aria-label="Zoeken in bevindingen" placeholder="Zoek op tekst, scherm of naam"><select id="bv_filter" aria-label="Filter op status"><option value="">Alle statussen</option>${opties(STATUS, ui.status)}</select></div></div>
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
    const scherm = SCHERMEN.find(s => s.toLowerCase() === f.scherm.trim().toLowerCase());
    ui.fout = !f.titel.trim() ? 'Vul in wat er misgaat of wat je anders wilt.' : !scherm ? 'Kies het scherm uit de lijst.' : '';
    if (ui.fout) { render(); ctx.container.querySelector(f.titel.trim() ? '#bv_scherm' : '#bv_titel')?.focus(); return; }
    const vest = window.VsvkVestiging && window.VsvkVestiging.get();
    try {
      const d = await schrijf(PAD, 'POST', { titel: f.titel, omschrijving: f.tekst, soort: f.soort, scherm, ernst: f.ernst, afbeelding: f.beeld ? f.beeld.split(',')[1] : null, vestigingId: vest && vest !== 'alle' ? vest : null });
      ui.form = null; ui.id = d.bevinding.id; ui.q = ''; ui.status = ''; ui.reactie = ''; verwerk(d); render(); toast(nummer(d.bevinding.nummer) + ' is toegevoegd.');
    } catch (error) { ui.fout = 'Toevoegen mislukt: ' + error.message; render(); } // het formulier blijft ingevuld
  }
  async function reageer() {
    const tekst = ui.reactie.trim(), id = ui.id; if (!tekst || !id || ui.bezig) return;
    try { const d = await schrijf(`${PAD}/${id}/reacties`, 'POST', { tekst }); ui.reactie = ''; verwerk(d); render(); const r = ctx.container.querySelector('.bvdetail'); r?.lastElementChild?.scrollIntoView({ block: 'nearest' }); }
    catch (error) { render(); toast('Reageren mislukt: ' + error.message, true); }
  }
  async function zetStatus(status) {
    const b = detail && detail.bevinding; if (!b || status === b.status || ui.bezig) return render();
    try { const d = await schrijf(`${PAD}/${b.id}/status`, 'PUT', { status }, b.eTag); verwerk(d); render(); toast(nummer(b.nummer) + ' staat op ' + STATUS[status] + '.'); }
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

  function koppel(c) {
    if (gekoppeld === c) return; gekoppeld = c;
    c.addEventListener('click', e => {
      const b = e.target.closest ? e.target.closest('[data-bv]') : null; if (!b || b.disabled) return;
      const a = b.dataset.bv;
      if (a === 'open') { if (ui.id !== b.dataset.id || ui.form) kiesVeilig(b.dataset.id); }
      else if (a === 'nieuw') { if (!ui.form) { ui.form = leeg(ctx.vanaf); ui.fout = ''; } render(); c.querySelector('#bv_titel')?.focus(); }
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

  window.VsvkBevindingen = { open, stop, teller, model: { filter, teller, nummer, leeg, STATUS, SCHERMEN, zet(d) { data = d; }, rijenHTML } };
})();
