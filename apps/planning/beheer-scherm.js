(function () {
  'use strict';

  /*
   * Lijsten › Instellingen, Huisstijl en Rollen & rechten, 1-op-1 naar het klantontwerp (VSVK Planning prototype).
   * De CSS wordt uit het prototype gegenereerd (scripts/extract-prototype-css.js) en geldt alleen binnen #beheer-panel.
   *
   * Koppeling:
   *   GET  /api/planning/rechten/mij            eigen rollen en rechten (Keycloak-rol = rolnaam, lowercase)
   *   GET  /api/planning/rechten                rollen + matrix (alleen beheerder), ETag
   *   PUT  /api/planning/rechten/{rol}          rechten van een rol, If-Match
   *   POST /api/planning/rollen                 nieuwe rol (alles Bekijken)
   *   DELETE /api/planning/rollen/{rol}         eigen rol weg, If-Match
   *   POST /api/planning/rechten/standaard      alles terug naar de standaard, If-Match
   *   GET/PUT /api/planning/instellingen        instellingen, If-Match
   *   PUT  /api/planning/instellingen/vaardigheden   vaardighedenlijst, If-Match
   * Bij 412 blijft de wijziging bewaard, wordt de nieuwste stand opgehaald en kun je hem opnieuw toepassen.
   */

  const ONDERDELEN = [
    ['overzicht', 'Overzicht', [['ov.taken', 'Overzicht & signalen']]],
    ['werken', 'Werkopdrachten', [['wk.wo', 'Werkopdrachten maken & wijzigen']]],
    ['planning', 'Planbord', [['pb.bord', 'Plannen: dag, nacht en week']]],
    ['werkbonnen', 'Werkbonnen', [['wb.maak', '1 Maken & printen'], ['wb.binnen', '2 Binnen & digitaliseren'], ['wb.inkoop', '3 Inkoop'], ['wb.verkoop', '4 Verkoop'], ['wb.proforma', '5 Proforma & factuur'], ['wb.selfbill', '6 Self-bill ZZP']]],
    ['team', 'Team', [['team.afw', 'Afwezigheid: eigen personeel & materieel'], ['team.afwinh', 'Afwezigheid: zzp & extern'], ['team.reden', 'Reden van afwezigheid eigen personeel zien'], ['team.cert', 'Certificaten & keuringen'], ['team.loon', 'Loon per maand']]],
    ['lijsten', 'Lijsten', [['l.medewerkers', 'Medewerkers'], ['l.klanten', 'Klanten'], ['l.materieel', 'Materieel'], ['l.artikelen', 'Materiaal'], ['l.ordernummers', 'Ordernummers'], ['l.tarieven', 'Arbeid'], ['l.leveranciers', 'Leveranciers'], ['l.materieeltarieven', 'Materieeltarieven'], ['l.instellingen', 'Instellingen']]]];
  const NIVEAUS = [['geen', 'Geen'], ['bekijk', 'Bekijken'], ['bewerk', 'Bewerken']];
  const UITLEG = {
    instellingen: 'Instellingen die voor iedereen gelden die deze planning gebruikt.',
    huisstijl: 'De VSVK-huisstijl zoals die in deze app is vastgelegd. Elke aanpassing of uitbreiding gebruikt deze kleuren, letters en onderdelen, zodat alles dezelfde look & feel houdt.',
    rollen: 'Bepaal per rol wat iemand mag: per hoofdonderdeel en subonderdeel Geen (niet zichtbaar), Bekijken (alleen lezen) of Bewerken. De beheerder mag altijd alles en beheert dit scherm.'
  };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const etag = v => '"' + v + '"';
  const json = (method, body, version) => ({
    method, headers: { 'Content-Type': 'application/json', ...(version != null ? { 'If-Match': etag(version) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  let ctx = null, mij = null, seq = 0, toastTimer = null;
  const st = { view: 'instellingen', rechten: null, inst: null, fout: '', conflict: null, bezig: false };

  function toast(tekst, slecht) {
    let node = document.getElementById('beheer-toast');
    if (!node) { node = document.createElement('div'); node.id = 'beheer-toast'; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite'); document.body.appendChild(node); }
    node.textContent = tekst; node.className = 'board-toast show' + (slecht ? ' bad' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { node.className = 'board-toast'; }, 4500);
  }
  const recht = id => mij?.beheerder ? 'bewerk' : (mij?.rechten || {})[id] || 'geen';

  /* ---------- huisstijl (statisch, uit het ontwerp) ---------- */
  function huisstijlHTML() {
    const kl = (t, n, h, ink) => `<div class="hsw"><span class="hsw-v" style="background:var(${t})${ink ? ';color:' + ink : ''}">${esc(n)}</span><code>${esc(t)}</code><small>${esc(h)}</small></div>`;
    const kop = t => `<div class="ukkop"><h4>${esc(t)}</h4></div>`;
    return `<div class="hs">
  ${kop('Merkkleuren')}<div class="hsgrid">${kl('--vsvk-zwart', 'Zwart', '#1A1A1A · tekst, tabelkop', 'var(--vsvk-wit)')}${kl('--vsvk-wit', 'Wit', '#FFFFFF · vlakken')}${kl('--vsvk-oranje', 'Oranje', '#FF4E02 · actie, veiligheid', 'var(--vsvk-wit)')}${kl('--vsvk-beige', 'Beige', '#DBD7CD · lijnen, banden')}${kl('--vsvk-beige-licht', 'Licht beige', '#EDEBE6 · rustvlak')}${kl('--vsvk-grijs-licht', 'Licht grijs', '#F5F5F5 · achtergrond')}</div>
  ${kop('Statuskleuren')}<div class="hsgrid">${kl('--ok', 'Goed', 'klaar, vastgesteld, bewerken', 'var(--vsvk-wit)')}${kl('--warn', 'Let op', 'afwijking, wacht', 'var(--vsvk-wit)')}${kl('--danger', 'Fout', 'blokkade, verlopen', 'var(--vsvk-wit)')}${kl('--info', 'Info', 'alleen bekijken, gedigitaliseerd', 'var(--vsvk-wit)')}${kl('--paars', 'Inkoop vast', 'vastgestelde inkoop', 'var(--vsvk-wit)')}${kl('--signal-soft', 'Oranje zacht', 'markering, aangepast')}</div>
  ${kop('Letters')}<div class="hstype">
    <div><span class="hst1">Kop · Arial Black</span><small>Koppen, tabs en knoppen: altijd KAPITALEN (--f-display)</small></div>
    <div><span class="hst2">Lopende tekst in Overpass</span><small>Body 14px (--f-body). De guide noemt Interstate; Overpass is de vrij beschikbare vervanger.</small></div>
    <div><span class="hst3">WB-0021-01 · 07:30–16:00 · € 1.234,50</span><small>Cijfers, tijden en nummers (--f-mono)</small></div></div>
  ${kop('Stijlelementen')}<div class="hsel">
    <div class="pagehead hsmini"><h1>Blok + pijl</h1><p>Oranje balkje links van de titel, beige band met schuine afsnede rechts.</p></div>
    <div class="hsrij"><button class="btn primary" type="button" tabindex="-1">Primaire actie</button><button class="btn" type="button" tabindex="-1">Gewone knop</button><button class="btn ghost" type="button" tabindex="-1">Stille knop</button><button class="btn sm" type="button" tabindex="-1">Klein</button><span class="hint">Eén oranje knop per scherm: de belangrijkste volgende stap.</span></div>
    <div class="hsrij"><span class="chip st-Aangemaakt">niet geprint</span><span class="chip st-Uitgereikt">uitgereikt</span><span class="chip st-Retour">✓ binnen</span><span class="chip st-Digitaal">✓ gedigitaliseerd</span><span class="chip st-Inkoop">✓ inkoop vast</span><span class="chip st-Verwerkt">✓✓ verwerkt</span><i class="dnlbl">Nacht</i></div>
    <div class="hsrij"><input class="hsin" value="07:30" aria-label="Voorbeeld invoer" tabindex="-1"><input class="hsin" placeholder="u:mm" aria-label="Voorbeeld leeg" tabindex="-1"><span class="hint">Invoer: wit vlak, rand 1,5px, oranje bij focus. Grijze tekst = voorstel van de app.</span></div>
    <div class="dsmeld dsblok">Melding: wat er nog moet gebeuren, kort en concreet.</div>
    <div class="robalk">👁 <b>Alleen bekijken</b> · voorbeeld van de balk voor rollen zonder bewerkrecht.</div>
    <div class="scroll"><table class="uktab"><thead><tr><th>Tabelkop</th><th class="r">Zwart vlak</th><th class="r">Kapitalen</th></tr></thead><tbody><tr><td>Regel</td><td class="r num">8:30</td><td class="r num">€ 446,25</td></tr></tbody></table></div></div>
  ${kop('Regels voor uitbreidingen')}<ol class="hsregels">
    <li>Alleen de variabelen uit het huisstijlblok gebruiken; geen losse kleuren.</li>
    <li>Hoekig: geen afgeronde hoeken, geen schaduwen op knoppen.</li>
    <li>Koppen en knoppen in Arial Black, kapitalen. Tijden en bedragen in de cijferletter.</li>
    <li>Oranje alleen voor de ene belangrijkste actie, de actieve tab en signalen.</li>
    <li>Nieuwe schermen volgen de vaste opbouw: band met titel, stappen of tabs, dan het werkvlak; per taak één lijst met regels onder elkaar.</li>
    <li>Tekst: kort, krachtig, recht door zee. Zeg wat er moet gebeuren, niet wat er mis is.</li>
    <li>Logo niet vervormen, draaien of verkleuren; altijd vrije ruimte rondom.</li></ol></div>`;
  }

  /* ---------- rollen & rechten ---------- */
  function rollenHTML() {
    if (!mij?.beheerder) return '<div class="empty">Alleen de beheerder beheert rollen en rechten.</div>';
    const d = st.rechten;
    if (!d) return `<div class="empty">${esc(st.fout || 'Rollen en rechten laden…')}</div>`;
    const R = d.rollen, waarde = (rol, id) => (d.rechten[rol.id] || {})[id] || 'bekijk';
    const sel = (rol, id) => rol.vast ? '<span class="rchip r-bewerk">Bewerken</span>'
      : `<select class="rsel r-${waarde(rol, id)}" data-recht="${esc(rol.id)}|${esc(id)}" aria-label="${esc(rol.naam)} ${esc(id)}">${NIVEAUS.map(([k, l]) => `<option value="${k}" ${waarde(rol, id) === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const gsel = (rol, g) => {
      if (rol.vast) return '<span class="rchip r-bewerk">Bewerken</span>';
      const vs = g[2].map(([id]) => waarde(rol, id)), zelfde = vs.every(v => v === vs[0]);
      return `<select class="rsel rgrp r-${zelfde ? vs[0] : 'mix'}" data-rechtgroep="${esc(rol.id)}|${esc(g[0])}" aria-label="${esc(rol.naam)} ${esc(g[1])} alles">${zelfde ? '' : '<option value="" selected>Gemengd</option>'}${NIVEAUS.map(([k, l]) => `<option value="${k}" ${zelfde && vs[0] === k ? 'selected' : ''}>${zelfde ? l : 'Alles: ' + l}</option>`).join('')}</select>`;
    };
    return `${conflictHTML()}<div class="rolkop"><span class="hint">Wie welke rol heeft, bepaalt <b>Keycloak</b>: een Keycloak-rol met precies dezelfde naam als de kolom (in kleine letters, bijv. <span class="num">${esc((R[2] || R[0]).naam.toLowerCase())}</span>) geeft die rol. Wie meerdere rollen heeft, krijgt per onderdeel het hoogste recht.${mij.rollen?.length ? ' Jij: <b>' + mij.rollen.map(esc).join(', ') + '</b>.' : ''}</span>
    <span class="acties"><input id="nieuwerol" placeholder="Naam nieuwe rol" style="width:180px" maxlength="100"><button class="btn" data-act="rolplus">+ Rol</button><button class="btn ghost" data-act="rolstd" ${st.stdConfirm ? 'data-confirm="1"' : ''} title="Alle rechten terug naar de standaard">${st.stdConfirm ? 'Zeker? Standaard herstellen' : 'Standaard herstellen'}</button></span></div>
  <div class="scroll"><table class="rtab"><thead><tr><th>Onderdeel</th>${R.map(r => `<th>${esc(r.naam)}${!r.vast && !r.standaard ? ` <button class="btn ghost sm" data-act="rolweg" data-id="${esc(r.id)}" aria-label="Rol ${esc(r.naam)} verwijderen">✕</button>` : ''}${r.vast ? '<small>altijd alles</small>' : ''}<small class="num" title="Naam van de rol in Keycloak">${esc(r.naam.toLowerCase())}</small></th>`).join('')}</tr></thead><tbody>
  ${ONDERDELEN.map(g => `<tr class="rhoofd"><td><b>${esc(g[1])}</b></td>${R.map(r => `<td>${gsel(r, g)}</td>`).join('')}</tr>${g[2].length > 1 || g[2][0][1] !== g[1] ? g[2].map(([id, l]) => `<tr class="rsub"><td>${esc(l)}</td>${R.map(r => `<td>${sel(r, id)}</td>`).join('')}</tr>`).join('') : ''}`).join('')}
  <tr class="rhoofd"><td><b>Lijsten › Rollen & rechten</b></td>${R.map(r => `<td>${r.vast ? '<span class="rchip r-bewerk">Bewerken</span>' : '<span class="rchip r-geen">Geen</span>'}</td>`).join('')}</tr>
  </tbody></table></div>
  <p class="hint"><b>Geen</b>: het onderdeel is niet zichtbaar. <b>Bekijken</b>: zichtbaar, maar alle velden en knoppen die iets wijzigen staan op slot. <b>Bewerken</b>: alles mag; bij Inkoop, Verkoop, Proforma en Self-bill hoort daar ook vaststellen, goedkeuren en factureren bij.</p>`;
  }

  /* ---------- instellingen ---------- */
  function instellingenHTML() {
    const s = st.inst;
    if (!s) return `<div class="empty">${esc(st.fout || 'Instellingen laden…')}</div>`;
    const ro = recht('l.instellingen') !== 'bewerk', dis = ro ? ' disabled' : '';
    const jj = String(new Date().getFullYear()).slice(-2);
    return `${ro ? '<div class="robalk">👁 <b>Alleen bekijken</b> · je rol mag de instellingen niet wijzigen.</div>' : ''}${conflictHTML()}<div class="fsec" style="border:0;padding:0">
    <h3 style="margin-top:0">Vestigingen</h3>
    <label class="f">Eén per regel (volledige naam van de BV)<textarea id="set_vest" rows="3" readonly>${esc(s.vestigingen.join('\n'))}</textarea></label>
    <div class="row"><button class="btn" data-act="vestsave" disabled title="Vestigingen beheer je in Calculatie & offerte">Vestigingen opslaan</button><span class="hint">Vestigingen (met adres, KvK en bankgegevens) beheer je in Calculatie &amp; offerte; hier zie je de lijst.</span></div>
    <h3>Vaardigheden in de skillmatrix</h3>
    <label class="f">Eén per regel<textarea id="set_skills" rows="7"${dis}>${esc(s.vaardigheden.join('\n'))}</textarea></label>
    <div class="row"><button class="btn" data-act="skillsave"${dis}>Vaardigheden opslaan</button></div>
    <h3>Materieelcategorieën</h3>
    <label class="f">Eén per regel, in deze volgorde<textarea id="set_matcat" rows="5"${dis}>${esc((s.materieelcategorieen || []).join('\n'))}</textarea></label>
    <div class="row"><button class="btn" data-act="matcatsave"${dis}>Materieelcategorieën opslaan</button><span class="hint">Werkopdrachten vragen materieel per categorie (Wie &amp; wat nodig, drukte en voorstellen op het planbord). Een regel overschrijven is hernoemen. Machines deel je in bij Lijsten › Materieel.</span></div></div>
  <div class="fsec"><h3>Reistijd</h3>
    <div class="fg" style="max-width:420px"><label class="f">Standaard reistijd heen (min)<input type="number" class="num" id="set_rh" data-setmin="reisHeenMin" min="0" max="600" step="5" value="${esc(s.reisHeenMin)}"${dis}></label><label class="f">Standaard reistijd terug (min)<input type="number" class="num" id="set_rt" data-setmin="reisTerugMin" min="0" max="600" step="5" value="${esc(s.reisTerugMin)}"${dis}></label></div>
    <p class="hint">Wordt vooringevuld bij een nieuwe werkopdracht. Heb je eerder voor dezelfde klant gereden, dan wordt die reistijd gebruikt.</p></div>
  <div class="fsec"><h3>Toeslagen <span class="chip vb">voorbeeld</span></h3>
    <p class="hint">Voorbeeldwaarden om mee te testen, niet de echte afspraken. Toeslag geldt alleen op arbeid. De cao-toeslagen voor loondienst komen later uit de cao Metaal en Techniek.</p>
    <div class="scroll"><table class="list toesl"><thead><tr><th>Toeslag</th><th class="r">Verkoop (%)</th><th class="r">Inkoop ZZP (%)</th></tr></thead><tbody>${s.toeslagen.map((x, i) => `<tr><td>${esc(x.naam)}</td><td class="r"><input type="number" step="1" min="0" max="300" class="num" data-toesl="${i}|verkoop" value="${esc(x.verkoop)}" aria-label="Verkooptoeslag ${esc(x.naam)}"${dis}></td><td class="r"><input type="number" step="1" min="0" max="300" class="num" data-toesl="${i}|zzp" value="${esc(x.zzp)}" aria-label="ZZP-toeslag ${esc(x.naam)}"${dis}></td></tr>`).join('')}</tbody></table></div>
    <p class="hint">Verder: verkoop afronden naar boven op een kwartier, minimaal 4 uur per inzet (reistijd telt mee), hele reistijd gefactureerd, halve reistijd vergoed.</p></div>
  <div class="fsec"><h3>Facturatie</h3>
    <div class="fg" style="max-width:420px"><label class="f">Opslag op inhuur (%)<input type="number" class="num" id="set_opih" data-setpct="opslagInhuur" min="0" max="500" step="1" value="${esc(s.opslagInhuur)}"${dis}></label><label class="f">Opslag op inkoop materiaal (%)<input type="number" class="num" id="set_opink" data-setpct="opslagInkoop" min="0" max="500" step="1" value="${esc(s.opslagInkoop)}"${dis}></label><label class="f">Eigen vervoer verkoop (€ per km)<input type="number" class="num" id="set_kmv" data-setpct="kmVerkoop" min="0" max="10" step="0.01" value="${esc(s.kmVerkoop ?? 0.43)}"${dis}></label></div>
    <div class="fg" style="max-width:420px"><label class="f">Korting snelle betaling ZZP (%)<input type="number" class="num" id="set_vroegk" data-setpct="vroegKorting" min="0" max="20" step="0.5" value="${esc(s.vroegKorting)}"${dis}></label><label class="f">Snelle betaling binnen (dagen)<input type="number" class="num" id="set_vroegd" data-setpct="vroegDagen" min="1" max="60" step="1" value="${esc(s.vroegDagen)}"${dis}></label><label class="f">Werkgeverslasten op uurloon (%)<input type="number" class="num" id="set_loonop" data-setpct="loonOpslag" min="0" max="150" step="1" value="${esc(s.loonOpslag)}"${dis}></label></div>
    <p class="hint">Telt mee in de dagstaat en het factuurvoorstel. Al verwerkte dagen houden het percentage van dat moment. Per klant kies je in het factuurvoorstel of er per week of per dag gefactureerd wordt.</p></div>
  <div class="fsec"><h3>Planbord</h3>
    <span class="swl"><button class="sw" role="switch" aria-checked="${!!s.vrijSlepen}" data-set="vrijSlepen" aria-label="Altijd vrij op klussen slepen"${dis}></button>Altijd vrij op klussen slepen</span>
    <p class="hint">Uit (standaard): je zet eerst een klus open met het <b>slotje</b> op de klus op het planbord; sluit je de klus, dan gaat hij weer dicht. Alleen op die klus kun je dan medewerkers, materieel en materiaal neerzetten; zo verrijk je niet per ongeluk de verkeerde klus. Aan: je kunt op elke klus slepen zonder hem eerst open te zetten. Klussen zelf verschuiven kan altijd.</p></div>
  <div class="fsec"><h3>Werkbon</h3>
    <span class="swl"><button class="sw" role="switch" aria-checked="${!!s.tarievenOpBon}" data-set="tarievenOpBon" aria-label="Tarief tonen op de werkbon"${dis}></button>Tarief tonen op de werkbon</span>
    <span class="swl"><button class="sw" role="switch" aria-checked="${!!s.contactOpBon}" data-set="contactOpBon" aria-label="Telefoonnummers van collega's tonen op de werkbon"${dis}></button>Telefoonnummers van collega's tonen op de werkbon</span>
    <p class="hint">Nummering: werkopdrachten <span class="num">WO-${jj}-0412</span> (jaar en een volgnummer dat altijd doorloopt), werkbonnen per opdracht <span class="num">WB-0412-01</span>, <span class="num">-02</span> … Zo zie je aan elke bon bij welke opdracht hij hoort.</p></div>`;
  }

  function conflictHTML() {
    if (!st.conflict) return '';
    return `<div class="warnbox geel"><b>${esc(st.conflict.tekst)}</b><div class="row"><button class="btn sm primary" data-act="opnieuw">Mijn wijziging opnieuw toepassen</button><button class="btn sm ghost" data-act="verwerp">Verwerpen</button></div></div>`;
  }

  /* ---------- tekenen ---------- */
  function render() {
    if (!ctx) return;
    const body = st.view === 'huisstijl' ? huisstijlHTML() : st.view === 'rollen' ? rollenHTML() : instellingenHTML();
    const focus = document.activeElement && ctx.container.contains(document.activeElement) ? document.activeElement.id : '';
    ctx.container.innerHTML = `<div class="panel">${body}</div>`;
    if (focus) document.getElementById(focus)?.focus?.();
  }

  /* ---------- opslaan ---------- */
  function instBody(s) {
    return {
      reisHeenMin: s.reisHeenMin, reisTerugMin: s.reisTerugMin, opslagInhuur: s.opslagInhuur, opslagInkoop: s.opslagInkoop,
      vroegKorting: s.vroegKorting, vroegDagen: s.vroegDagen, loonOpslag: s.loonOpslag, tarievenOpBon: s.tarievenOpBon,
      contactOpBon: s.contactOpBon, vrijSlepen: !!s.vrijSlepen, kmVerkoop: s.kmVerkoop ?? null, toeslagen: s.toeslagen.map(t => ({ id: t.id, naam: t.naam, verkoop: t.verkoop, zzp: t.zzp }))
    };
  }
  /* wijzig: functie die de wijziging op een (kopie van de) instellingen toepast; zo kan hij na 412 opnieuw. */
  async function instOpslaan(wijzig, melding) {
    const kopie = JSON.parse(JSON.stringify(st.inst));
    wijzig(kopie);
    try {
      st.inst = await ctx.request('/api/planning/instellingen', json('PUT', instBody(kopie), st.inst.version));
      st.conflict = null; toast(melding);
    } catch (reason) { await opslagFout(reason, () => instOpslaan(wijzig, melding)); }
    render();
  }
  async function opslagFout(reason, opnieuw) {
    if (reason.status === 412) {
      st.conflict = { tekst: 'Dit is intussen door iemand anders gewijzigd. De nieuwste stand staat hieronder; je wijziging is nog niet opgeslagen.', opnieuw };
      await laden(true);
      toast('Intussen gewijzigd door iemand anders', true);
    } else toast((reason.message || 'Opslaan mislukt'), true);
  }

  async function rechtZet(rolId, onderdelen) {
    try {
      const res = await ctx.request('/api/planning/rechten/' + encodeURIComponent(rolId), json('PUT', { onderdelen }, st.rechten.version));
      st.rechten.version = res.version;
      st.rechten.rechten[rolId] = { ...(st.rechten.rechten[rolId] || {}), ...onderdelen };
      st.conflict = null;
    } catch (reason) { await opslagFout(reason, () => rechtZet(rolId, onderdelen)); }
    render();
  }

  async function actie(b) {
    const a = b.dataset.act;
    if (a === 'opnieuw' && st.conflict) { const f = st.conflict.opnieuw; st.conflict = null; await f(); return; }
    if (a === 'verwerp') { st.conflict = null; render(); return; }
    if (a === 'skillsave') {
      const namen = [...new Set((document.getElementById('set_skills')?.value || '').split('\n').map(s => s.trim()).filter(Boolean))];
      if (!namen.length) { toast('Minimaal één vaardigheid', true); return; }
      const opslaan = async () => {
        try {
          st.inst = await ctx.request('/api/planning/instellingen/vaardigheden', json('PUT', { namen }, st.inst.version));
          st.conflict = null; toast('Vaardigheden opgeslagen');
        } catch (reason) {
          if (reason.status === 409) toast(reason.message, true);
          else await opslagFout(reason, opslaan);
        }
        render();
      };
      await opslaan(); return;
    }
    if (a === 'matcatsave') {
      const namen = [...new Set((document.getElementById('set_matcat')?.value || '').split('\n').map(s => s.trim()).filter(Boolean))];
      if (!namen.length) { toast('Minimaal één categorie', true); return; }
      const opslaan = async () => {
        try {
          st.inst = await ctx.request('/api/planning/instellingen/materieelcategorieen', json('PUT', { namen }, st.inst.version));
          st.conflict = null; toast('Materieelcategorieën opgeslagen');
        } catch (reason) {
          if (reason.status === 409) toast(reason.message, true);
          else await opslagFout(reason, opslaan);
        }
        render();
      };
      await opslaan(); return;
    }
    if (a === 'rolplus') {
      const n = (document.getElementById('nieuwerol')?.value || '').trim();
      if (!n) { toast('Typ eerst een naam'); return; }
      try { await ctx.request('/api/planning/rollen', json('POST', { naam: n })); toast('Rol ' + n + ' toegevoegd: alles op Bekijken'); await laden(true); }
      catch (reason) { toast(reason.status === 409 ? 'Die rol bestaat al' : reason.message, true); }
      render(); return;
    }
    if (a === 'rolweg') {
      const rol = st.rechten.rollen.find(r => r.id === b.dataset.id); if (!rol) return;
      if ((mij.rollen || []).some(n => n.toLowerCase() === rol.naam.toLowerCase())) { toast('Je gebruikt deze rol nu zelf'); return; }
      const weg = async () => {
        try { await ctx.request('/api/planning/rollen/' + encodeURIComponent(rol.id), json('DELETE', undefined, st.rechten.version)); st.conflict = null; toast('Rol verwijderd'); await laden(true); }
        catch (reason) { await opslagFout(reason, weg); }
        render();
      };
      await weg(); return;
    }
    if (a === 'rolstd') {
      if (!st.stdConfirm) { st.stdConfirm = true; render(); return; }
      st.stdConfirm = false;
      const std = async () => {
        try { await ctx.request('/api/planning/rechten/standaard', json('POST', undefined, st.rechten.version)); st.conflict = null; toast('Rechten terug naar de standaard'); await laden(true); }
        catch (reason) { await opslagFout(reason, std); }
        render();
      };
      await std(); return;
    }
    if (b.dataset.set && st.inst) {
      const veld = b.dataset.set;
      await instOpslaan(s => { s[veld] = !s[veld]; }, 'Instelling opgeslagen');
    }
  }
  function onClick(e) {
    const b = e.target.closest('button'); if (!b || b.disabled || !ctx.container.contains(b)) return;
    if (b.dataset.act || b.dataset.set) actie(b);
  }
  function onChange(e) {
    const t = e.target, d = t.dataset;
    if (d.recht) { const [rol, id] = d.recht.split('|'); if (t.value) rechtZet(rol, { [id]: t.value }); return; }
    if (d.rechtgroep) {
      const [rol, h] = d.rechtgroep.split('|'), g = ONDERDELEN.find(x => x[0] === h);
      if (g && t.value) rechtZet(rol, Object.fromEntries(g[2].map(([o]) => [o, t.value])));
      return;
    }
    if (!st.inst) return;
    const getal = v => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : 0; };
    const klem = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    if (d.setmin) { const v = klem(Math.round(getal(t.value)), 0, 600); instOpslaan(s => { s[d.setmin] = v; }, 'Standaard reistijd opgeslagen'); return; }
    if (d.setpct) {
      const max = +t.max || 500, min = +t.min || 0;
      const v = d.setpct === 'vroegDagen' ? klem(Math.round(getal(t.value)), 1, 60) : klem(getal(t.value), min, max);
      instOpslaan(s => { s[d.setpct] = v; }, 'Instelling opgeslagen'); return;
    }
    if (d.toesl) {
      const [i, f] = d.toesl.split('|'), v = klem(getal(t.value), 0, 300), naam = st.inst.toeslagen[+i]?.naam || '';
      instOpslaan(s => { if (s.toeslagen[+i]) s.toeslagen[+i][f] = v; }, 'Toeslag ' + naam + ' opgeslagen');
    }
  }

  /* ---------- laden en openen ---------- */
  async function laden(stil) {
    const mijnSeq = ++seq;
    st.fout = '';
    try {
      if (st.view === 'rollen' && mij?.beheerder) {
        const r = await ctx.request('/api/planning/rechten');
        if (mijnSeq === seq) st.rechten = r;
      } else if (st.view === 'instellingen') {
        const r = await ctx.request('/api/planning/instellingen');
        if (mijnSeq === seq) st.inst = r;
      }
    } catch (reason) {
      if (mijnSeq === seq) st.fout = reason.status === 403 ? 'Je rol heeft geen toegang tot dit onderdeel.' : 'Laden mislukt: ' + reason.message;
    }
    if (!stil && mijnSeq === seq) render();
  }

  let gekoppeld = null;
  async function open(config) {
    ctx = config; st.view = config.view; st.conflict = null; st.stdConfirm = false;
    st.rechten = null; st.inst = null; st.fout = '';
    if (gekoppeld !== config.container) {
      config.container.addEventListener('click', onClick);
      config.container.addEventListener('change', onChange);
      gekoppeld = config.container;
    }
    render();
    mij = await Promise.resolve(config.rechten);
    if (!mij) { st.fout = 'Rechten ophalen mislukt. Ververs de pagina om het opnieuw te proberen.'; render(); return; }
    if (st.view === 'huisstijl') { render(); return; }
    await laden();
  }

  window.VsvkBeheer = { open, UITLEG, ONDERDELEN, model: { st, huisstijlHTML, rollenHTML, instellingenHTML, set mij(v) { mij = v; } } };
})();
