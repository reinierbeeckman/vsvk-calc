(function () {
  'use strict';

  /*
   * Materieelkaart › Tariefafspraken.
   * Afspraken worden per materieelcategorie vastgelegd (bijv. Bakwagen per uur, per kilometer) en gelden voor de stukken
   * die eraan gekoppeld zijn. Per stuk is hoogstens één afspraak de standaard; die gebruikt Werkbonnen › Verkoop.
   * Koppelingen opslaan met If-Match op de tariefversie van het stuk; een afspraak wijzigen met If-Match op zijn eigen versie.
   */
  const EENHEDEN = [['uur', 'Uur'], ['dag', 'Dag'], ['week', 'Week'], ['kilometer', 'Kilometer'], ['stuk', 'Stuk']];

  /* ---------- toestand (los te testen) ---------- */
  function beginStaat(afspraken) {
    const staat = { gekoppeld: new Set(), standaard: null };
    for (const a of afspraken || []) { if (a.gekoppeld) staat.gekoppeld.add(a.id); if (a.standaard) staat.standaard = a.id; }
    staat.volgorde = (afspraken || []).map(a => a.id);
    return staat;
  }
  function zetGekoppeld(staat, id, aan) {
    if (aan) staat.gekoppeld.add(id);
    else { staat.gekoppeld.delete(id); if (staat.standaard === id) staat.standaard = null; }
  }
  function zetStandaard(staat, id) { staat.gekoppeld.add(id); staat.standaard = id; }
  function keuzes(staat) {
    return (staat.volgorde || []).filter(id => staat.gekoppeld.has(id)).map(id => ({ tariefId: id, standaard: staat.standaard === id }));
  }
  function gewijzigd(staat, afspraken) {
    const basis = keuzes(beginStaat(afspraken));
    return JSON.stringify(basis) !== JSON.stringify(keuzes(staat));
  }
  /* na een conflict of een nieuwe afspraak: eigen keuzes op de nieuwste lijst houden; nieuw gekoppelde afspraken blijven gekoppeld */
  function herstelKeuzes(staat, afspraken) {
    const vers = beginStaat(afspraken), bekend = new Set(staat.volgorde || []);
    for (const a of afspraken || []) if (bekend.has(a.id)) zetGekoppeld(vers, a.id, staat.gekoppeld.has(a.id));
    vers.standaard = staat.standaard && vers.gekoppeld.has(staat.standaard) ? staat.standaard : (staat.standaard ? null : vers.standaard);
    if (staat.standaard === null) vers.standaard = null;
    return vers;
  }
  const bedrag = waarde => { const tekst = String(waarde ?? '').trim().replace(/\s/g, '').replace(',', '.'); return tekst === '' ? null : Number(tekst); };
  const euro = waarde => waarde == null || waarde === '' ? '—' : '€ ' + Number(waarde).toFixed(2).replace('.', ',');
  function controleer(invoer) {
    if (!String(invoer.omschrijving || '').trim()) return 'Vul een omschrijving in.';
    if (String(invoer.omschrijving).trim().length > 200) return 'De omschrijving is te lang (max. 200 tekens).';
    if (String(invoer.code || '').trim().length > 50) return 'De code is te lang (max. 50 tekens).';
    if (!EENHEDEN.some(([v]) => v === invoer.eenheid)) return 'Kies een eenheid.';
    const prijs = bedrag(invoer.prijs);
    if (prijs != null && (!Number.isFinite(prijs) || prijs < 0 || prijs > 100000)) return 'Vul een prijs tussen 0 en 100.000 in.';
    return '';
  }

  /* ---------- weergave ---------- */
  function el(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; }
  function knop(text, className, onClick) { const node = el('button', className, text); node.type = 'button'; if (onClick) node.addEventListener('click', onClick); return node; }
  /* Actief-schakelaar zoals in de lijsten (vsvk-switch); alleen-lezen of klikbaar */
  function schakelaar(aan, label, alleenLezen) {
    const s = knop('', 'vsvk-switch'); s.setAttribute('role', 'switch'); s.setAttribute('aria-checked', String(!!aan)); s.setAttribute('aria-label', label);
    if (alleenLezen) { s.setAttribute('aria-readonly', 'true'); s.title = 'Alleen bekijken'; }
    else s.addEventListener('click', () => s.setAttribute('aria-checked', String(s.getAttribute('aria-checked') !== 'true')));
    return s;
  }
  function invoerVeld(label, waarde, type = 'text') {
    const veld = el('label', 'field'); veld.append(el('strong', '', label));
    let input;
    if (type === 'eenheid') { input = el('select'); for (const [v, l] of EENHEDEN) { const o = el('option', '', l); o.value = v; input.append(o); } }
    else { input = el('input'); input.type = 'text'; if (type === 'bedrag') input.inputMode = 'decimal'; }
    input.value = waarde == null ? '' : String(type === 'bedrag' ? String(waarde).replace('.', ',') : waarde);
    input.setAttribute('aria-label', label); veld.append(input); return { veld, input };
  }

  async function sectie(container, { request, materieelId, canEdit }) {
    const section = el('section', 'fsec stam mtarieven');
    const kop = el('h3', '', 'Tariefafspraken'); const uitleg = el('p', 'hint'); const status = el('p', 'hint'); status.setAttribute('role', 'status');
    const lijst = el('div', 'mtlijst'); const acties = el('div', 'mtacties'); const formulier = el('div', 'mtnieuw'); formulier.hidden = true;
    section.append(kop, uitleg, lijst, formulier, acties, status); container.append(section);
    const url = '/api/planning/materieel/' + encodeURIComponent(materieelId) + '/tarieven';
    let data = null, staat = null, bewerkt = null, bezig = false;

    const opslaan = knop('Koppelingen opslaan', 'btn sm primary', () => bewaarKoppelingen());
    const nieuw = knop('+ Afspraak', 'btn sm', () => { formulier.hidden = false; vulFormulier(); });
    opslaan.hidden = nieuw.hidden = !canEdit;
    acties.append(nieuw, opslaan);

    async function laad(behoud) {
      const klaar = window.VsvkLoading?.begin?.() || (() => {});
      try { data = await request(url); }
      catch (error) { status.textContent = 'Tariefafspraken ophalen mislukt: ' + error.message; return false; }
      finally { klaar(); }
      staat = behoud ? herstelKeuzes(behoud, data.afspraken) : beginStaat(data.afspraken);
      teken(); return true;
    }
    function teken() {
      uitleg.textContent = data.categorieId
        ? `Afspraken van categorie ${data.categorie || ''}. ` + (canEdit ? 'Vink aan welke voor dit stuk gelden en kies de standaard: die gebruikt Verkoop.' : 'Aangevinkt = geldt voor dit stuk; ● = standaard (gebruikt Verkoop).')
        : 'Dit stuk heeft nog geen categorie. Kies eerst een categorie en sla het stuk op; daarna kun je afspraken toevoegen.';
      nieuw.disabled = !data.categorieId || bezig;
      lijst.replaceChildren();
      if (!data.afspraken.length) { lijst.append(el('p', 'hint', data.categorieId ? 'Nog geen afspraken voor deze categorie.' : '')); opslaan.disabled = true; return; }
      const tabel = el('table', 'mttabel'), thead = el('thead'), hr = el('tr');
      for (const label of ['Actief', 'Geldt', 'Standaard', 'Omschrijving', 'Eenheid', 'Prijs', 'Code', '']) { const th = el('th', '', label); th.scope = 'col'; hr.append(th); }
      thead.append(hr); const tbody = el('tbody');
      for (const a of data.afspraken) tbody.append(bewerkt === a.id ? bewerkRij(a) : rij(a));
      tabel.append(thead, tbody); lijst.append(tabel);
      opslaan.disabled = bezig || !gewijzigd(staat, data.afspraken);
    }
    function rij(a) {
      const tr = el('tr', a.actief === false ? 'off' : '');
      const geldt = el('input'); geldt.type = 'checkbox'; geldt.checked = staat.gekoppeld.has(a.id); geldt.disabled = !canEdit || bezig;
      geldt.setAttribute('aria-label', 'Geldt voor dit stuk: ' + a.omschrijving + ' per ' + a.eenheid);
      geldt.addEventListener('change', () => { zetGekoppeld(staat, a.id, geldt.checked); status.textContent = ''; teken(); });
      const std = el('input'); std.type = 'radio'; std.name = 'mt-standaard-' + materieelId; std.checked = staat.standaard === a.id; std.disabled = !canEdit || bezig;
      std.setAttribute('aria-label', 'Standaard: ' + a.omschrijving + ' per ' + a.eenheid);
      std.addEventListener('change', () => { if (std.checked) { zetStandaard(staat, a.id); status.textContent = ''; teken(); } });
      const td = inhoud => { const c = el('td'); if (inhoud instanceof Object && inhoud.nodeType !== undefined) c.append(inhoud); else c.textContent = inhoud; return c; };
      const omschrijving = el('td'); omschrijving.append(el('span', '', a.omschrijving));
      if (data.categorieId && a.categorieId !== data.categorieId) omschrijving.append(el('small', 'mtoff', ' (andere categorie)'));
      const wijzig = el('td'); if (canEdit) wijzig.append(knop('Wijzigen', 'btn sm ghost', () => { bewerkt = a.id; teken(); }));
      tr.append(td(schakelaar(a.actief !== false, 'Actief: ' + a.omschrijving + ' per ' + a.eenheid, true)), td(geldt), td(std), omschrijving, td('per ' + a.eenheid), td(euro(a.prijs)), td(a.code || '—'), wijzig);
      return tr;
    }
    function bewerkRij(a) {
      const tr = el('tr', 'mtbewerk'), cel = el('td'); cel.colSpan = 8;
      const velden = { omschrijving: invoerVeld('Omschrijving', a.omschrijving), eenheid: invoerVeld('Eenheid', a.eenheid, 'eenheid'),
        prijs: invoerVeld('Prijs (€)', a.prijs, 'bedrag'), code: invoerVeld('Code', a.code) };
      const actief = el('div', 'field'); const vink = schakelaar(a.actief !== false, 'Actief', false); actief.append(el('strong', '', 'Actief'), vink);
      const rijVelden = el('div', 'fg'); rijVelden.append(actief); for (const v of Object.values(velden)) rijVelden.append(v.veld);
      const melding = el('p', 'hint', 'Let op: een afspraak geldt voor alle gekoppelde stukken van deze categorie.');
      const bewaar = knop('Opslaan', 'btn sm primary', async () => {
        const invoer = { omschrijving: velden.omschrijving.input.value, eenheid: velden.eenheid.input.value, prijs: velden.prijs.input.value, code: velden.code.input.value };
        const fout = controleer(invoer); if (fout) { melding.textContent = fout; return; }
        bewaar.disabled = true; melding.textContent = 'Opslaan…';
        try {
          await request('/api/planning/materieel-tarieven/' + encodeURIComponent(a.id), { method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'If-Match': '"' + a.version + '"' },
            body: JSON.stringify({ code: invoer.code.trim() || null, omschrijving: invoer.omschrijving.trim(), eenheid: invoer.eenheid, prijs: bedrag(invoer.prijs), geldigVanaf: a.geldigVanaf || null, actief: vink.getAttribute('aria-checked') === 'true' }) });
          bewerkt = null; const behoud = staat; await laad(behoud); status.textContent = 'Afspraak opgeslagen.';
        } catch (error) {
          bewaar.disabled = false;
          if (error.status === 412) {
            const behoud = staat; bewerkt = null; await laad(behoud);
            status.textContent = 'Deze afspraak is intussen door iemand anders gewijzigd. De nieuwste versie staat er nu; pas hem zo nodig opnieuw aan.';
          } else melding.textContent = error.status === 409 ? 'Deze code bestaat al bij een andere afspraak.' : 'Opslaan mislukt: ' + error.message;
        }
      });
      const terug = knop('Annuleren', 'btn sm', () => { bewerkt = null; teken(); });
      const knoppen = el('div', 'mtacties'); knoppen.append(bewaar, terug);
      cel.append(rijVelden, melding, knoppen); tr.append(cel); return tr;
    }
    function vulFormulier() {
      formulier.replaceChildren();
      const velden = { omschrijving: invoerVeld('Omschrijving', data.categorie || ''), eenheid: invoerVeld('Eenheid', 'uur', 'eenheid'),
        prijs: invoerVeld('Prijs (€)', ''), code: invoerVeld('Code (optioneel)', '') };
      const rijVelden = el('div', 'fg'); for (const v of Object.values(velden)) rijVelden.append(v.veld);
      const melding = el('p', 'hint', `Nieuwe afspraak voor categorie ${data.categorie || ''}; hij wordt meteen aan dit stuk gekoppeld.`);
      const voegToe = knop('Toevoegen', 'btn sm primary', async () => {
        const invoer = { omschrijving: velden.omschrijving.input.value, eenheid: velden.eenheid.input.value, prijs: velden.prijs.input.value, code: velden.code.input.value };
        const fout = controleer(invoer); if (fout) { melding.textContent = fout; return; }
        voegToe.disabled = true; melding.textContent = 'Toevoegen…';
        try {
          const gemaakt = await request('/api/planning/materieelcategorieen/' + encodeURIComponent(data.categorieId) + '/tarieven', { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: invoer.code.trim() || null, omschrijving: invoer.omschrijving.trim(), eenheid: invoer.eenheid, prijs: bedrag(invoer.prijs), geldigVanaf: null, actief: true }) });
          formulier.hidden = true; const behoud = staat;
          if (await laad(behoud)) { zetGekoppeld(staat, gemaakt.id, true); if (!staat.standaard) zetStandaard(staat, gemaakt.id); teken(); }
          status.textContent = 'Afspraak toegevoegd. Klik op Koppelingen opslaan om hem voor dit stuk vast te leggen.';
        } catch (error) {
          voegToe.disabled = false;
          melding.textContent = error.status === 409 ? 'Deze code bestaat al bij een andere afspraak.' : 'Toevoegen mislukt: ' + error.message;
        }
      });
      const knoppen = el('div', 'mtacties'); knoppen.append(voegToe, knop('Annuleren', 'btn sm', () => { formulier.hidden = true; }));
      formulier.append(rijVelden, melding, knoppen);
    }
    async function bewaarKoppelingen() {
      if (!data || bezig) return;
      bezig = true; teken(); status.textContent = 'Opslaan…';
      try {
        await request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + data.version + '"' },
          body: JSON.stringify({ koppelingen: keuzes(staat) }) });
        bezig = false; await laad(null); status.textContent = 'Opgeslagen.';
      } catch (error) {
        bezig = false;
        if (error.status === 412) {
          const behoud = staat; await laad(behoud);
          status.textContent = 'De afspraken van dit stuk zijn intussen door iemand anders gewijzigd. Je keuzes staan er nog op de nieuwste lijst; controleer ze en klik opnieuw op Koppelingen opslaan.';
        } else { teken(); status.textContent = 'Opslaan mislukt: ' + error.message; }
      }
    }
    await laad(null);
  }

  /* Lijsten › Materieeltarieven › Openen: de stukken waarvoor de afspraak geldt (alleen bekijken; koppelen gaat op de materieelkaart) */
  async function gekoppeld(container, { request, tariefId }) {
    const section = el('section', 'fsec stam mtarieven mtgekoppeld'), kop = el('h3', '', 'Gekoppeld materieel'), uitleg = el('p', 'hint', 'Gekoppeld materieel laden…');
    uitleg.setAttribute('role', 'status'); section.append(kop, uitleg); container.append(section);
    let stukken;
    try { stukken = await request('/api/planning/materieel-tarieven/' + encodeURIComponent(tariefId) + '/materieel'); }
    catch (error) { uitleg.textContent = 'Gekoppeld materieel ophalen mislukt: ' + error.message; return; }
    kop.textContent = 'Gekoppeld materieel (' + stukken.length + ')';
    if (!stukken.length) { uitleg.textContent = 'Deze afspraak is nog aan geen enkel stuk gekoppeld. Koppelen doe je op de materieelkaart: Lijsten › Materieel › Tariefafspraken.'; return; }
    uitleg.textContent = 'Van alle vestigingen, ook niet-actief materieel. Koppelingen wijzig je op de materieelkaart. Bij Standaard \'Ja\' rekent Verkoop voor dit stuk met deze afspraak.';
    const tabel = el('table', 'mttabel'), thead = el('thead'), hr = el('tr'), tbody = el('tbody');
    for (const label of ['Actief', 'Code', 'Omschrijving', 'Kenteken', 'Vestiging', 'Standaard']) { const th = el('th', '', label); th.scope = 'col'; hr.append(th); }
    for (const m of stukken) {
      const naam = m.omschrijving || 'Zonder omschrijving', tr = el('tr', m.actief ? '' : 'off'), actief = el('td');
      actief.append(schakelaar(m.actief, 'Actief: ' + naam, true));
      tr.append(actief, el('td', '', m.code || '—'), el('td', '', naam), el('td', '', m.kenteken || '—'), el('td', '', m.vestiging || '—'), el('td', '', m.standaard ? 'Ja' : 'Nee'));
      tbody.append(tr);
    }
    const scroll = el('div', 'mtscroll'); thead.append(hr); tabel.append(thead, tbody); scroll.append(tabel); section.append(scroll);
  }

  window.VsvkMaterieelTarieven = { sectie, gekoppeld, beginStaat, zetGekoppeld, zetStandaard, keuzes, gewijzigd, herstelKeuzes, controleer, bedrag, euro };
}());
