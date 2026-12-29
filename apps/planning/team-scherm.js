(function () {
  'use strict';

  /*
   * Team: Afwezigheid & beschikbaarheid en Certificaten & keuringen, 1-op-1 naar het klantontwerp
   * (VSVK Planning prototype). Markup en werking komen uit het prototype; de CSS wordt daaruit gegenereerd
   * (scripts/extract-prototype-css.js) en geldt alleen binnen #team-scherm.
   *
   * Koppeling met de database (alleen bestaande API, /api/team):
   *   signalen, rooster?van&dagen=28..56 (zoveel weken als passen), certificaten          leesmodellen voor tegels, raster en certificaten
   *   medewerkers|materieel/{id}/kaart                       kaart met afwezigheden en komende inzet
   *   afwezigheden (POST, PUT/DELETE met If-Match), afwezigheden/impact, afwezigheden/{id}/dag-eruit
   *   afwezigheden/{id}/vervanging (GET + POST)
   *   medewerkers/{id}/certificaten en materieel/{id} (PUT met If-Match), instellingen/signaal-dagen
   * Bij 412 blijft de invoer staan, wordt uitgelegd dat het record is gewijzigd en wordt de nieuwste versie
   * opgehaald; er wordt nooit automatisch opnieuw opgeslagen.
   */

  const DAG = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
  const MAAND = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
  const AFW_MW = [['Verlof', 'afw-verlof'], ['Ziek', 'danger'], ['Cursus', 'k4'], ['Bijzonder verlof', 'afw-bijzonder'], ['Vrije dag / ATV', 'k7']];
  const AFW_MAT = [['Onderhoud', 'afw-onderhoud'], ['Reparatie', 'afw-reparatie'], ['Verhuurd', 'afw-verhuurd'], ['Keuring', 'afw-keuring']];
  /* Volgt uit de planning: uitleg bij het raster, geen reden die je kunt kiezen. */
  const DN_BLOKJES = [['dag'], ['nacht'], ['dag', 'nacht']].map((x, i) => [`<i class="dnleg">${x.map(k => `<b class="${k}"></b>`).join('')}</i>`, ['Dag ingepland', 'Nacht ingepland', 'Dag én nacht'][i]]);
  const AFW_KORT = { 'Verlof': 'V', 'Ziek': 'Z', 'Cursus': 'C', 'Bijzonder verlof': 'BV', 'Vrije dag / ATV': 'ATV', 'Afwezig': 'A', 'Onderhoud': 'OH', 'Reparatie': 'R', 'Verhuurd': 'VH', 'Keuring': 'K' };
  const TIJDEN = Array.from({ length: 49 }, (_, i) => i / 2);
  const CERT_LABEL = { verlopen: 'verlopen', binnenkort: 'verloopt snel', ok: 'geldig', geen: 'geen datum' };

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
  const langeDatum = s => { const d = parseD(s); return DAG[d.getDay()] + ' ' + d.getDate() + ' ' + MAAND[d.getMonth()] + ' ' + d.getFullYear(); };
  const korteDatum = s => { if (!s) return ''; const d = parseD(s); return pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear(); };
  const tijd = x => { const m = Math.round(x * 60); return pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60); };
  const afwKleur = t => { const x = [...AFW_MW, ...AFW_MAT].find(a => a[0] === t); return x ? x[1] : 'k8'; };
  const afwRedenen = soort => soort === 'mat' ? AFW_MAT : AFW_MW;
  const afwTypen = soort => afwRedenen(soort).map(x => x[0]);
  const meervoud = (n, enk, mv) => n + ' ' + (n === 1 ? enk : mv);
  const etag = version => '"' + version + '"';
  /* keuringsstatus uit de API ('geen datum', 'verloopt binnenkort', 'geldig') naar de statussen van het ontwerp */
  const keurStatus = s => ({ 'geen datum': 'geen', 'verloopt binnenkort': 'binnenkort', geldig: 'ok', verlopen: 'verlopen', binnenkort: 'binnenkort', ok: 'ok', geen: 'geen' })[s] || 'geen';
  function afwPeriode(a) {
    const tot = a.tot || a.van;
    const t = tot !== a.van ? korteDatum(a.van) + ' t/m ' + korteDatum(tot) : korteDatum(a.van);
    return t + (a.heleDag === false && a.startUur != null ? ' · ' + tijd(+a.startUur || 0) + '–' + tijd(a.eindUur == null ? 24 : +a.eindUur) : '');
  }

  /* ---------- toestand ---------- */
  const ui = { view: 'afw', start: null, nietDecl: false, q: '' };
  const model = { signals: null, roster: null, certs: null };
  let ctx = null, perms = {}, loadSeq = 0, toastTimer = null, timer = null, onFocus = null;
  let kaart = null, afw = null, verv = null, tsel = null, impactSeq = 0, impactTimer = null;
  const can = {
    get afw() { return perms.canViewTeamAfwezigheid === true; },
    /* eigen personeel (ook loondienst) en materieel */
    get afwEdit() { return perms.canEditTeamAfwezigheid === true; },
    /* zzp'ers en externen */
    get inhEdit() { return perms.canEditTeamInhuur === true; },
    get ietsEdit() { return this.afwEdit || this.inhEdit; },
    get reden() { return perms.canViewTeamReden === true; },
    get cert() { return perms.canViewTeamCertificaten === true; },
    get certEdit() { return perms.canEditTeamCertificaten === true; }
  };

  /* mag deze gebruiker de afwezigheid van deze persoon of dit stuk wijzigen? (de API controleert het ook) */
  const isInhuur = contract => contract === 'zzp' || contract === 'extern';
  const magAfw = (soort, contract) => soort !== 'mat' && isInhuur(contract) ? can.inhEdit : can.afwEdit;
  const magRij = (soort, id) => magAfw(soort, (resources(soort).find(r => r.id === id) || {}).contract);
  const geenRecht = () => !can.ietsEdit ? 'Je rol mag afwezigheid alleen bekijken.'
    : can.inhEdit ? "Je kunt alleen afwezigheid melden voor zzp'ers en externen. Eigen personeel en materieel doet de bedrijfsleider."
      : "Je kunt geen afwezigheid melden voor zzp'ers en externen.";

  const app = () => ctx && ctx.container.querySelector('[data-team-app]');
  const layer = () => ctx && ctx.container.querySelector('[data-team-layer]');
  const modalOpen = () => !!(layer() && layer().firstChild);

  function toast(tekst, slecht) {
    let node = document.getElementById('team-toast');
    if (!node) { node = document.createElement('div'); node.id = 'team-toast'; node.setAttribute('role', 'status'); node.setAttribute('aria-live', 'polite'); document.body.appendChild(node); }
    node.textContent = tekst; node.className = 'board-toast show' + (slecht ? ' bad' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { node.className = 'board-toast'; }, 4500);
  }
  const fout = (reason, wat) => reason && reason.status === 412
    ? wat + ' is intussen door iemand anders gewijzigd. De nieuwste gegevens zijn opgehaald; controleer en probeer opnieuw.'
    : wat + ' mislukt: ' + (reason && reason.message || 'onbekende fout');
  const json = (method, body, version) => ({
    method, headers: { 'Content-Type': 'application/json', ...(version != null ? { 'If-Match': etag(version) } : {}) },
    body: JSON.stringify(body)
  });

  /* ---------- gegevens ---------- */
  async function load() {
    const seq = ++loadSeq;
    const [signals, roster, certs] = await Promise.all([
      ctx.request('/api/team/signalen'),
      can.afw ? ctx.request('/api/team/rooster?van=' + ui.start + '&dagen=' + roosterDagen()) : Promise.resolve(null),
      can.cert ? ctx.request('/api/team/certificaten') : Promise.resolve(null)
    ]);
    if (seq !== loadSeq) return false;
    model.signals = signals; model.roster = roster; model.certs = certs;
    return true;
  }
  async function verversen() {
    try { if (await load()) render(); }
    catch (reason) { toast('Teamgegevens verversen mislukt: ' + reason.message, true); }
  }
  async function loadRoster() {
    const seq = ++loadSeq;
    try {
      const roster = await ctx.request('/api/team/rooster?van=' + ui.start + '&dagen=' + roosterDagen());
      if (seq !== loadSeq) return;
      model.roster = roster; render();
    } catch (reason) { toast('Rooster laden mislukt: ' + reason.message, true); }
  }
  /* Zoveel weken als er naast de namenkolom (180 px) passen, 36 px per dag: 4 tot 8 weken. */
  function roosterDagen() {
    const breedte = (app() && app().clientWidth) || 0;
    const weken = Math.max(4, Math.min(8, Math.floor((breedte - 180 - 24) / (36 * 7))));
    return (Number.isFinite(weken) ? weken : 4) * 7;
  }
  let breedteTimer = null;
  function onResize() {
    clearTimeout(breedteTimer);
    breedteTimer = setTimeout(() => { if (model.roster && (model.roster.dagen || []).length !== roosterDagen()) loadRoster(); }, 250);
  }
  const resources = soort => (soort === 'mat' ? model.roster?.materieel : model.roster?.medewerkers) || [];
  const wieNaam = (soort, id) => (resources(soort).find(r => r.id === id) || {}).naam || '';

  /* ---------- scherm ---------- */
  function render() {
    const el = app(); if (!el) return;
    const keep = el.querySelector('.tgrid') ? el.querySelector('.tgrid').parentElement.scrollLeft : 0;
    const actief = document.activeElement, zoekt = actief && actief.id === 'team_zoek' ? [actief.selectionStart, actief.selectionEnd] : null;
    el.innerHTML = teamHTML();
    if (zoekt) { const veld = document.getElementById('team_zoek'); if (veld) { veld.focus({ preventScroll: true }); veld.setSelectionRange(zoekt[0], zoekt[1]); } }
    const sc = el.querySelector('.tgrid'); if (sc && keep) sc.parentElement.scrollLeft = keep;
  }

  /*
   * Algemeen zoeken in medewerkers en materieel. Elk getypt woord moet ergens in de gegevens van de rij staan;
   * hoofdletters en accenten tellen niet mee. Eerst op eigen kenmerken (naam, functie, contract, vestiging, certificaten;
   * bij materieel kenteken, ID, omschrijving, categorie, serienummer, merk). Levert dat niets op, dan ook op wat er in de
   * getoonde weken staat (reden, klant, werkopdracht). Zo geeft een naam geen extra rijen door een klant die erop lijkt.
   */
  const plat = t => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const kaal = t => t.replace(/[^a-z0-9]/g, '');
  const zoekWoorden = () => plat(ui.q).split(/\s+/).filter(Boolean);
  const zoekActief = () => zoekWoorden().length > 0;
  /* codes met een cijfer (kenteken, ID, serienummer) passen ook zonder of met andere streepjes, punten en spaties */
  function woordenPassen(woorden, velden) {
    const plats = velden.map(plat), kalen = plats.map(kaal);
    return woorden.every(w => plats.some(v => v.includes(w)) || (/\d/.test(w) && kaal(w).length > 1 && kalen.some(v => v.includes(kaal(w)))));
  }
  function zoekRijen() {
    const rijen = new Map();
    const bij = (soort, id, eigen, planning) => {
      const key = soort + ':' + id, rij = rijen.get(key) || { eigen: [soort === 'mat' ? 'Materieel' : 'Medewerker'], planning: [] };
      rij.eigen.push(...eigen.filter(Boolean)); rij.planning.push(...(planning || [])); rijen.set(key, rij);
    };
    for (const soort of ['mw', 'mat']) for (const r of resources(soort))
      bij(soort, r.id, [r.naam, r.sub, CONTRACT_LABEL[r.contract], ...(r.zoek || [])],
        Object.values(r.cellen || {}).flatMap(c => [c.afwezigheid?.type, ...(c.tooltip || [])]).filter(Boolean));
    for (const m of model.certs?.rijen || []) bij('mw', m.id, [m.naam, ...Object.keys(m.cellen || {}).filter(s => m.cellen[s]?.heeft)]);
    for (const t of model.certs?.keuringen || []) bij('mat', t.id, [t.code, t.naam, t.type, ...(t.zoek || [])]);
    return rijen;
  }
  let zoekCache = {};
  function treffers() {
    if (zoekCache.q === ui.q && zoekCache.roster === model.roster && zoekCache.certs === model.certs) return zoekCache.keys;
    const woorden = zoekWoorden(), rijen = [...zoekRijen()];
    let raak = rijen.filter(([, r]) => woordenPassen(woorden, r.eigen));
    if (!raak.length) raak = rijen.filter(([, r]) => woordenPassen(woorden, [...r.eigen, ...r.planning]));
    zoekCache = { q: ui.q, roster: model.roster, certs: model.certs, keys: new Set(raak.map(([key]) => key)) };
    return zoekCache.keys;
  }
  const past = (soort, id) => !zoekActief() || treffers().has(soort + ':' + id);
  const geenTreffer = () => `Niets gevonden voor “${esc(ui.q.trim())}”.`;
  function zoekHTML() {
    return `<span style="position:relative;display:block;width:100%"><input type="text" id="team_zoek" data-teamzoek value="${esc(ui.q)}" placeholder="Zoeken…" aria-label="Zoek medewerker of materieel" title="Zoek op naam, functie, vestiging of certificaat, en bij materieel op kenteken, ID, omschrijving of categorie" autocomplete="off" style="height:28px;padding:3px 26px 3px 7px;font:400 13px var(--f-body);text-transform:none;letter-spacing:0">${ui.q ? '<button type="button" data-act="zoekwis" aria-label="Zoeken wissen, toon iedereen" style="position:absolute;right:0;top:0;width:26px;height:28px;border:0;background:none;color:var(--muted);font-size:14px;cursor:pointer">✕</button>' : ''}</span>`;
  }

  function teamHTML() {
    const sg = model.signals || {};
    const cV = sg.certVerlopen || 0, cB = sg.certBinnenkort || 0, ziek = sg.ziek || 0, bots = (sg.botsingen || []).filter(g => g.soort === 'mat' ? past('mat', g.materieelId) : past('mw', g.medewerkerId));
    const tiles = `<div class="tiles">
    ${can.afw ? `<button class="tile" data-act="teamview" data-v="afw"><small>Nu afwezig</small><b>${sg.nuAfwezig || 0}</b></button>
    ${can.reden ? `<button class="tile ${ziek ? 'attn' : ''}" data-act="teamview" data-v="afw"><small>Ziek</small><b>${ziek}</b></button>` : ''}
    <button class="tile ${(sg.botstMetPlanning || 0) ? 'alert' : ''}" data-act="teamview" data-v="afw"><small>Botst met planning</small><b>${sg.botstMetPlanning || 0}</b></button>` : ''}
    ${can.cert ? `<button class="tile ${cV ? 'alert' : ''}" data-act="teamview" data-v="cert"><small>Verlopen</small><b>${cV}</b></button>
    <button class="tile ${cB ? 'attn' : ''}" data-act="teamview" data-v="cert"><small>Verloopt ≤ ${sg.signaalDagen || 60} dagen</small><b>${cB}</b></button>` : ''}
  </div>`;
    const botsHTML = can.afw && bots.length ? `<div class="panel"><h2>Botst met de planning</h2><div class="scroll"><table class="list"><thead><tr><th>Wie</th><th>Reden</th><th>Periode</th><th>Geraakte klussen</th><th></th></tr></thead><tbody>
    ${bots.map(g => `<tr><td><b>${esc(g.wie)}</b></td><td><span class="chip afw" style="--kc:var(--${esc(g.kleur || afwKleur(g.type))})">${esc(g.type)}</span></td><td class="num">${esc(g.periode)}</td><td>${(g.klussen || []).map(k => `${korteDatum(k.datum)} · ${esc(k.klant)}`).join('<br>')}</td><td>${(g.soort !== 'mat' && g.inhuur ? can.inhEdit : can.afwEdit) ? `<button class="btn sm primary" data-act="oplossen" data-id="${esc(g.afwezigheidId)}">Vervanging regelen</button>` : ''}</td></tr>`).join('')}
  </tbody></table></div></div>` : '';
    const views = [['afw', 'Afwezigheid &amp; beschikbaarheid', can.afw], ['cert', 'Certificaten &amp; keuringen', can.cert]].filter(v => v[2]);
    const nav = `<div class="subnav" role="tablist" aria-label="Teamonderdelen">${views.map(([v, l]) => `<button role="tab" data-act="teamview" data-v="${v}" aria-selected="${ui.view === v}" tabindex="${ui.view === v ? 0 : -1}">${l}</button>`).join('')}</div>`;
    return `  ${tiles}${botsHTML}${nav}<div class="panel" role="tabpanel">${ui.view === 'cert' ? certViewHTML() : afwGridHTML()}</div>`;
  }

  function afwGridHTML() {
    const r = model.roster, zoek = zoekActief();
    if (!r) return '<div class="empty">Roostergegevens ontbreken.</div>';
    const mws = zichtbareMedewerkers(r), mats = (r.materieel || []).filter(t => past('mat', t.id));
    const nu = vandaag(), days = r.dagen.map(d => d.datum);
    const kort = d => parseD(d).getDate() + ' ' + MAAND[parseD(d).getMonth()].slice(0, 3);
    const weeks = [];
    for (let i = 0; i < days.length; i += 7) {
      const groep = days.slice(i, i + 7);
      weeks.push(`<th class="wk" colspan="${groep.length}">Week ${weeknr(groep[0])} · ${kort(groep[0])} – ${kort(groep[groep.length - 1])}</th>`);
    }
    const head = days.map((d, i) => `<th class="dh ${isWeekend(d) ? 'we' : ''} ${d === nu ? 'today' : ''} ${i % 7 === 0 ? 'ma' : ''}">${DAG[parseD(d).getDay()].slice(0, 2)}<br>${parseD(d).getDate()}</th>`).join('');
    const row = (soort, item) => `<tr class="${item.opPlanbord === false ? 'nietdecl' : ''}"><th class="nm" scope="row" data-kaart="${soort}:${esc(item.id)}" data-hk="${soort}:${esc(item.id)}" tabindex="0"><b>${item.signaal ? `<i class="sig ${esc(item.signaal.st)}" title="${esc(item.signaal.tekst)}"></i>` : ''}${esc(item.naam)}</b><small>${esc(item.sub || (soort === 'mat' ? 'Materieel' : ''))}</small></th>${days.map((d, i) => {
      const c = (item.cellen || {})[d] || {}, a = c.afwezigheid;
      const tt = (c.tooltip || []).join('\n');
      return `<td class="tc ${isWeekend(d) ? 'we' : ''} ${i % 7 === 0 ? 'ma' : ''} ${c.botsing ? 'clash' : ''}" data-cell="${soort}|${esc(item.id)}|${d}" ${a ? `data-afw="${esc(a.id)}"` : ''} title="${esc(langeDatum(d) + (tt ? '\n' + tt : ''))}">${a ? `<span class="ab ${a.deel ? 'deel' : ''}" style="--kc:var(--${esc(a.kleur || afwKleur(a.type))})">${esc(a.kort || AFW_KORT[a.type] || '')}</span>` : ''}${c.dag ? '<i class="dn dag"></i>' : ''}${c.nacht ? '<i class="dn nacht"></i>' : ''}</td>`;
    }).join('')}</tr>`;
    const dis = can.ietsEdit ? '' : ' disabled', disMat = can.afwEdit ? '' : ' disabled';
    const uitleg = !can.ietsEdit ? 'Je kunt hier alleen bekijken.' : (can.afwEdit && can.inhEdit ? '' : geenRecht() + ' ') + 'Sleep over de dagen in een rij om een periode te melden. Klik op een gekleurd vak om het te wijzigen.';
    return `<div class="filters">
      <div class="daybar" style="padding:0;border:0;background:none"><div class="nav"><button class="btn" data-act="teamweek" data-n="-7" aria-label="Vorige week">◀</button><button class="btn" data-act="teamnu">Deze week</button><button class="btn" data-act="teamweek" data-n="7" aria-label="Volgende week">▶</button></div></div>
      <button class="btn primary" data-act="afwnieuw"${dis}>+ Afwezigheid</button><button class="btn danger" data-act="ziekmelden"${dis}>Ziekmelding</button><button class="btn" data-act="matniet"${disMat}>+ Onderhoud / verhuur</button>
      <span class="swl" style="margin-left:auto"><button type="button" class="sw" role="switch" aria-checked="${ui.nietDecl}" data-act="nietdecltoon" aria-label="Niet declarabel tonen"></button><b>Niet declarabel tonen</b></span>
    </div>
    <p class="hint">${uitleg} Een oranje driehoek linksboven = overdag ingepland, een donkere driehoek rechtsonder = 's nachts (meeste uren tussen 18:00 en 06:00, op de dag dat de dienst begint). Een rode rand betekent dat het botst met afwezigheid.</p>
    <div class="scroll"><table class="tgrid" style="width:calc(180px + 36px * ${days.length})"><colgroup><col style="width:180px">${days.map(() => '<col style="width:36px">').join('')}</colgroup><thead><tr><th class="nm" rowspan="2" style="cursor:default;vertical-align:bottom;padding:4px 8px 5px 10px"><span style="display:block;margin-bottom:3px;font:600 11px var(--f-body);text-transform:uppercase;letter-spacing:.05em;color:var(--muted)">Medewerkers</span>${zoekHTML()}</th>${weeks.join('')}</tr><tr>${head}</tr></thead><tbody>
      ${mws.map(m => row('mw', m)).join('') || (zoek && !mats.length ? `<tr><td colspan="${days.length + 1}" class="empty">${geenTreffer()}</td></tr>` : '')}
      ${mats.length ? `<tr class="sect"><th colspan="${days.length + 1}">Materieel</th></tr>${mats.map(t => row('mat', t)).join('')}` : ''}
    </tbody></table></div>
    <div class="tlegend">${DN_BLOKJES.map(([icoon, naam]) => `<span>${icoon}${naam}</span>`).join('')}${[...(can.reden ? [] : [['Afwezig', 'k8']]), ...AFW_MW, ...AFW_MAT].map(([t, c]) => `<span><i style="--kc:var(--${c})"></i>${esc(AFW_KORT[t])} ${esc(t)}</span>`).join('')}</div>`;
  }

  /* niet declarabel = niet op het planbord; standaard verborgen in het rooster, maar wie je zoekt vind je altijd */
  function zichtbareMedewerkers(r) { return (r.medewerkers || []).filter(m => zoekActief() ? past('mw', m.id) : ui.nietDecl || m.opPlanbord !== false); }
  const CONTRACT_LABEL = { intern: 'Intern', loondienst: 'Loondienst (inhuur)', zzp: 'ZZP', extern: 'Extern (inhuur)' };

  /* hoverkaartje bij een naam in het rooster (geen title-attribuut) */
  let hkTimer = null;
  function hoverKaartHTML(soort, id) {
    const item = resources(soort).find(x => x.id === id); if (!item) return '';
    const regels = soort === 'mat'
      ? [['Materieel', item.sub || '']]
      : [['Functie', item.sub || ''], ['Contract', CONTRACT_LABEL[item.contract] || ''], ['Planbord', item.opPlanbord === false ? 'Niet declarabel' : '']];
    if (item.signaal) regels.push(['Let op', item.signaal.tekst]);
    return `<b>${esc(item.naam)}</b>${regels.filter(([, v]) => v).map(([l, v]) => `<small>${esc(l)}: ${esc(v)}</small>`).join('')}`;
  }
  function toonHover(el) {
    const hk = ctx.container.querySelector('[data-team-hk]'); if (!hk || !el.isConnected) return;
    const [soort, id] = el.dataset.hk.split(':'), html = hoverKaartHTML(soort, id); if (!html) return;
    hk.innerHTML = html; hk.hidden = false;
    const r = el.getBoundingClientRect(); hk.style.left = (r.right + 8) + 'px'; hk.style.top = r.top + 'px';
  }
  function verbergHover() { clearTimeout(hkTimer); const hk = ctx?.container.querySelector('[data-team-hk]'); if (hk) hk.hidden = true; }
  function onMouseOver(e) {
    const el = e.target.closest ? e.target.closest('[data-hk]') : null;
    if (!el) return; clearTimeout(hkTimer); hkTimer = setTimeout(() => toonHover(el), 350);
  }
  function onMouseOut(e) {
    const el = e.target.closest ? e.target.closest('[data-hk]') : null;
    if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) verbergHover();
  }

  async function kaartPlanbordOpslaan(nietDeclarabel) {
    const { card } = kaart;
    try {
      const saved = await ctx.request('/api/team/medewerkers/' + card.id + '/planbord', json('PUT', { opPlanbord: !nietDeclarabel }, card.version));
      if (kaart && kaart.id === card.id) { kaart.card = saved; renderKaart(); }
      toast(nietDeclarabel ? 'Niet declarabel: staat niet meer op het planbord' : 'Declarabel: staat weer op het planbord'); verversen();
    } catch (reason) {
      toast(fout(reason, 'Opslaan'), true);
      if (reason.status === 412 && kaart) await openKaart(kaart.soort, kaart.id);
    }
  }

  function certViewHTML() {
    const data = model.certs;
    if (!data) return '<div class="empty">Certificaatgegevens ontbreken.</div>';
    const zoek = zoekActief(), sk = data.skills || [], mats = (data.keuringen || []).filter(t => past('mat', t.id));
    const items = (data.aandachtspunten || []).filter(it => past(it.soort, it.id));
    const mws = (data.rijen || []).filter(m => past('mw', m.id));
    const dd = dt => { const x = parseD(dt); return pad(x.getDate()) + '-' + pad(x.getMonth() + 1) + '-' + String(x.getFullYear()).slice(2); };
    return `<div style="width:260px;max-width:100%">${zoekHTML()}</div>
  <div class="row" style="justify-content:space-between"><h2>Aandachtspunten</h2><label class="swl">Waarschuwen vanaf <input type="number" class="num" id="set_sig" data-setnum="signaalDagen" min="7" max="365" value="${esc(data.signaalDagen)}" style="width:70px" ${can.certEdit ? '' : 'disabled'}> dagen voor de vervaldatum</label></div>
  ${items.length ? `<div class="scroll"><table class="list"><thead><tr><th>Wie</th><th>Certificaat</th><th>Vervaldatum</th><th>Status</th><th>Gepland na vervaldatum</th><th></th></tr></thead><tbody>
    ${items.map(it => { const n = it.klussenNaVerval || 0; return `<tr><td><b>${esc(it.wie)}</b></td><td>${esc(it.wat)}</td><td class="num">${korteDatum(it.vervaldatum)}</td><td><span class="cd ${esc(it.status)}">${it.status === 'verlopen' ? 'verlopen' : 'verloopt over ' + (it.dagenTot ?? '') + ' dagen'}</span></td><td>${n ? `<span class="chip ws-open">${meervoud(n, 'klus', 'klussen')}</span>` : '—'}</td><td><button class="btn sm" data-kaart="${esc(it.soort)}:${esc(it.id)}">Bijwerken</button></td></tr>`; }).join('')}
  </tbody></table></div>` : zoek ? '<div class="empty">Geen aandachtspunten voor deze zoekopdracht.</div>' : `<div class="empty">Alles is geldig. Er verloopt niets in de komende ${esc(data.signaalDagen)} dagen.</div>`}
  ${zoek && !mws.length && mats.length ? '' : `<h2>Certificaten per medewerker</h2>
  <p class="hint">Klik op een naam om vervaldata in te vullen. Een verlopen certificaat telt niet mee bij het plannen van een werkopdracht.</p>
  ${mws.length ? `<div class="scroll"><table class="list" style="width:auto"><thead><tr><th>Medewerker</th>${sk.map(s => `<th class="c sk"><span>${esc(s)}</span></th>`).join('')}</tr></thead><tbody>
    ${mws.map(m => `<tr><td><button class="btn ghost" style="padding:2px 0;color:var(--ink);text-transform:none;letter-spacing:0;font-size:13.5px" data-kaart="mw:${esc(m.id)}">${esc(m.naam)}</button></td>${sk.map(s => { const c = (m.cellen || {})[s] || {}; return `<td class="c" style="min-width:64px">${c.heeft ? (c.geldigTot ? `<span class="cd ${esc(c.status)}" title="${esc(s)} geldig tot ${korteDatum(c.geldigTot)}">${dd(c.geldigTot)}</span>` : '<span class="cd geen" title="Geen vervaldatum">✓</span>') : ''}</td>`; }).join('')}</tr>`).join('')}
  </tbody></table></div>` : `<p class="hint">${zoek ? geenTreffer() : 'Geen actieve medewerkers.'}</p>`}`}
  ${zoek && !mats.length ? '' : '<h2>Keuringen materieel</h2>'}
  ${mats.length ? `<div class="scroll"><table class="list"><thead><tr><th>ID</th><th>Omschrijving</th><th>Type</th><th>Keuring tot</th><th>Status</th><th></th></tr></thead><tbody>
    ${mats.map(t => { const st = keurStatus(t.status); return `<tr><td class="num">${esc(t.code)}</td><td>${esc(t.naam)}</td><td>${esc(t.type || '')}</td><td class="num">${t.keuringTot ? korteDatum(t.keuringTot) : '—'}</td><td><span class="cd ${st}">${CERT_LABEL[st]}</span></td><td><button class="btn sm" data-kaart="mat:${esc(t.id)}">Bijwerken</button></td></tr>`; }).join('')}
  </tbody></table></div>` : ''}`;
  }

  /* ---------- modals ---------- */
  function showModal(html, cls = '') {
    const l = layer(); if (!l) return;
    l.innerHTML = `<div class="modal" data-modalbg="1"><div class="mbox ${cls}" role="dialog" aria-modal="true">${html}</div></div>`;
    const first = l.querySelector('.mbody select, .mbody input:not([disabled]), .mfoot .btn.primary, [data-act="sluitmodal"]');
    if (first && !l.contains(document.activeElement)) first.focus?.();
  }
  function closeModal() {
    kaart = null; afw = null; verv = null; clearTimeout(impactTimer);
    const l = layer(); if (l) l.innerHTML = '';
  }

  /* kaart medewerker / materieel */
  async function openKaart(soort, id) {
    afw = null; verv = null;
    try {
      const card = await ctx.request('/api/team/' + (soort === 'mat' ? 'materieel' : 'medewerkers') + '/' + id + '/kaart');
      kaart = { soort, id, card }; renderKaart();
    } catch (reason) { toast('Kaart laden mislukt: ' + reason.message, true); }
  }
  function renderKaart() {
    const { soort, card: r } = kaart, nu = vandaag(), mat = soort === 'mat';
    const velden = mat
      ? [['ID', r.code], ['Omschrijving', r.omschrijving], ['Type', r.type], ['Kenteken / serienr', r.kenteken || r.serienummer], ['Specificatie', r.specificatie]]
      : [['Personeelsnr', r.personeelsnummer], ['Naam', r.naam], ['Functie', r.functie], ['Contract', CONTRACT_LABEL[r.contract] || r.contract], ['Telefoon', r.telefoon], ['E-mail', r.email]];
    const dis = can.certEdit ? '' : 'disabled';
    let certs = '';
    if (can.cert) {
      if (mat) {
        const st = keurStatus(r.keuringStatus || (r.keuringTot ? '' : 'geen'));
        certs = `<div class="crow"><label>Keuring geldig tot</label><input type="date" id="kk_keuring" data-kf="keuring" value="${esc(r.keuringTot || '')}" ${dis}><span class="cd ${st}">${{ verlopen: 'verlopen', binnenkort: 'binnenkort', ok: 'geldig', geen: 'geen datum' }[st]}</span></div>`;
      } else {
        /* alleen wat de medewerker heeft; met bewerkrecht kun je via de keuzelijst een certificaat toevoegen */
        const alle = model.certs?.skills || (r.skills || []).map(s => s.naam), eigen = (r.skills || []).map(s => s.naam);
        const heeft = [...alle.filter(sk => eigen.includes(sk)), ...eigen.filter(sk => !alle.includes(sk))], rest = alle.filter(sk => !eigen.includes(sk));
        certs = heeft.map(sk => {
          const s = (r.skills || []).find(x => x.naam === sk), has = !!s, dt = s?.geldigTot || '', st = s?.status || 'geen';
          return `<div class="crow"><label><input type="checkbox" data-kcs="${esc(sk)}" ${has ? 'checked' : ''} ${dis}>${esc(sk)}</label><input type="date" data-kcd="${esc(sk)}" value="${esc(dt)}" ${has && can.certEdit ? '' : 'disabled'} aria-label="Vervaldatum ${esc(sk)}"><span class="cd ${has ? esc(st) : ''}">${has ? CERT_LABEL[st] || '' : ''}</span></div>`;
        }).join('') || '<p class="hint">Geen vaardigheden of certificaten.</p>';
        if (can.certEdit && rest.length) certs += `<div class="crow"><label for="kk_nieuw">Toevoegen</label><select id="kk_nieuw" data-kca="1" aria-label="Certificaat toevoegen" style="grid-column:2/4"><option value="">Kies een vaardigheid of certificaat…</option>${rest.map(sk => `<option>${esc(sk)}</option>`).join('')}</select></div>`;
      }
    }
    const afws = (r.afwezigheden || []).slice().sort((a, b) => String(a.van).localeCompare(String(b.van)));
    const magK = magAfw(soort, r.contract), dAfw = magK ? '' : ' disabled';
    const komend = (r.komendeKlussen || []).slice(0, 8);
    /* medewerker: donkere kopbalk met naam, functie · contract · vestiging en de schakelaar; daaronder de contactgegevens */
    const ICO = {
      tel: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2"/>',
      mail: '<rect x="3" y="5" width="18" height="14"/><path d="M3 7l9 6 9-6"/>',
      pnr: '<rect x="3" y="6" width="18" height="12"/><path d="M7 10h4M7 14h6"/><circle cx="16.5" cy="12" r="1.5"/>',
      vest: '<path d="M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>'
    };
    const ico = (k, accent) => `<svg class="${accent ? 'acc' : ''}" viewBox="0 0 24 24" aria-hidden="true">${ICO[k]}</svg>`;
    const telHref = String(r.telefoon || '').replace(/[^0-9+]/g, '');
    const kopMw = () => `<div class="mkop"><div class="mkop-t"><h2>${esc(r.naam)}</h2><p>${[esc(r.functie || 'Medewerker'), r.contract ? `<b>${esc(CONTRACT_LABEL[r.contract] || r.contract)}</b>` : '', esc(r.vestiging || '')].filter(Boolean).join(' · ')}</p></div>
      <span class="swl"><button type="button" class="sw" role="switch" aria-checked="${r.opPlanbord === false}" data-act="kaartnietdecl" aria-label="Niet declarabel (staat dan niet op het planbord)"${can.afwEdit || can.certEdit ? '' : ' disabled'}></button><b>Niet declarabel</b></span>
      <button class="btn ghost mkop-x" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>`;
    const contactMw = () => `<div class="mcontact">
      <div>${ico('tel', true)}${r.telefoon ? `<a href="tel:${esc(telHref)}">${esc(r.telefoon)}</a>` : '<span class="hint">Geen telefoon</span>'}</div>
      <div>${ico('mail', true)}${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : '<span class="hint">Geen e-mail</span>'}</div>
      <div>${ico('pnr')}${r.personeelsnummer ? `<span>Personeelsnr ${esc(r.personeelsnummer)}</span>` : '<span class="hint">Geen personeelsnummer</span>'}</div>
      <div>${ico('vest')}<span>${esc(r.vestiging || '—')}</span></div>
    </div><p class="hint mcontact-noot">Niet declarabel: staat dan niet op het planbord.</p>`;
    showModal(`${mat ? `<div class="mhead"><div><h2>${esc([r.code, r.omschrijving].filter(Boolean).join(' · '))}</h2><p class="hint" style="margin:4px 0 0 15px">${esc(r.type || 'Materieel')}</p></div><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>` : kopMw()}
  <div class="mbody">
    ${mat ? `<div class="fg">${velden.map(([l, v]) => `<label class="f">${l}<input value="${esc(v || '')}" readonly></label>`).join('')}<label class="f">Vestiging<input value="${esc(r.vestiging || '')}" readonly></label></div>` : contactMw()}
    ${can.cert ? `<div class="fsec"><div class="hd"><h3>${mat ? 'Keuring' : 'Vaardigheden &amp; certificaten'}</h3>${mat ? '' : '<span class="hint">Laat de datum leeg als het niet verloopt</span>'}</div>${certs}</div>` : ''}
    ${can.afw ? `<div class="fsec"><div class="hd"><h3>${mat ? 'Niet beschikbaar' : 'Afwezigheid'}</h3><div class="row">${mat ? '' : `<button class="btn sm danger" data-act="afwziek"${dAfw}>Ziek melden</button>`}<button class="btn sm" data-act="afwnieuw"${dAfw}>+ ${mat ? 'Onderhoud of verhuur' : 'Afwezigheid'}</button></div></div>
      <div class="alist">${afws.map(a => `<div class="arow ${(a.tot || a.van) < nu ? 'past' : ''}" style="--kc:var(--${afwKleur(a.type)})"><div class="t"><b>${esc(a.type)}</b><span>${afwPeriode(a)}${a.opmerking ? ' · ' + esc(a.opmerking) : ''}</span></div><div class="row">${a.geraakteKlussen && (a.tot || a.van) >= nu ? `<span class="chip ws-open">${meervoud(a.geraakteKlussen, 'klus', 'klussen')}</span>${magK ? `<button class="btn sm" data-act="oplossen" data-id="${esc(a.id)}">Vervangen</button>` : ''}` : ''}<button class="btn sm" data-act="afwedit" data-id="${esc(a.id)}">Wijzigen</button></div></div>`).join('') || '<p class="hint">Niets gepland.</p>'}</div>
    </div>` : ''}
    <div class="fsec"><div class="hd"><h3>Komende inzet</h3></div>
      <div class="klist">${komend.map(k => `<button class="krow" data-act="naarklus" data-datum="${esc(k.datum)}"><span>${esc(k.klant)}${k.omschrijving ? ' · ' + esc(k.omschrijving) : ''}${k.werkopdrachtNummer ? ' <span class="chip">' + esc(k.werkopdrachtNummer) + '</span>' : ''}</span><span class="num">${korteDatum(k.datum)} ${esc(k.tijd || '')}</span></button>`).join('') || '<p class="hint">Niet ingepland.</p>'}</div>
    </div>
  </div>
  <div class="mfoot"><button class="btn" data-act="sluitmodal">Sluiten</button></div>`, mat ? '' : 'mwkaart');
  }
  async function kaartCertOpslaan(skill, veld, waarde) {
    const { card } = kaart, alle = model.certs?.skills || (card.skills || []).map(s => s.naam);
    const huidig = new Map((card.skills || []).map(s => [s.naam, s.geldigTot || null]));
    if (veld === 'heeft') { if (waarde) huidig.set(skill, huidig.get(skill) || null); else huidig.delete(skill); }
    else huidig.set(skill, waarde || null);
    try {
      const saved = await ctx.request('/api/team/medewerkers/' + card.id + '/certificaten',
        json('PUT', alle.map(s => ({ skill: s, heeft: huidig.has(s), geldigTot: huidig.has(s) ? huidig.get(s) : null })), card.version));
      if (kaart && kaart.id === card.id) { kaart.card = saved; renderKaart(); }
      toast(veld === 'heeft' ? skill + (waarde ? ' toegevoegd' : ' weggehaald') : 'Vervaldatum ' + skill + ' opgeslagen');
      verversen();
    } catch (reason) {
      toast(fout(reason, 'Certificaat opslaan'), true);
      if (reason.status === 412 && kaart) await openKaart(kaart.soort, kaart.id);
      else if (kaart) renderKaart();
    }
  }
  async function kaartKeuringOpslaan(waarde) {
    const { card } = kaart;
    try {
      const saved = await ctx.request('/api/team/materieel/' + card.id, json('PUT', { keuringTot: waarde || null }, card.version));
      if (kaart && kaart.id === card.id) { kaart.card = saved; renderKaart(); }
      toast('Keuring opgeslagen'); verversen();
    } catch (reason) {
      toast(fout(reason, 'Keuring opslaan'), true);
      if (reason.status === 412 && kaart) await openKaart(kaart.soort, kaart.id);
    }
  }

  /* afwezigheid melden / wijzigen */
  function openAfw(init, terug) {
    kaart = null; verv = null;
    afw = { id: null, soort: 'mw', wie: '', type: '', van: vandaag(), tot: vandaag(), hele: true, start: 7, eind: 16, opm: '', ...init, _new: true, _terug: terug || null, imp: null };
    if (!afwTypen(afw.soort).includes(afw.type)) afw.type = afwTypen(afw.soort)[0];
    renderAfw(); impactLaden();
  }
  async function editAfw(id, terug, dag) {
    let a;
    try { a = await ctx.request('/api/team/afwezigheden/' + id); }
    catch (reason) { toast('Afwezigheid laden mislukt: ' + reason.message, true); return; }
    kaart = null; verv = null;
    afw = {
      id: a.id, soort: a.soort, inhuur: a.inhuur === true, wie: a.medewerkerId || a.materieelId, wieNaam: a.wie, type: a.type, van: a.van, tot: a.tot || a.van,
      hele: a.heleDag !== false, start: a.startUur ?? 7, eind: a.eindUur ?? 16, opm: a.opmerking || '', version: a.version,
      orig: { van: a.van, tot: a.tot || a.van }, _new: false, _terug: terug || null,
      _dag: dag && dag >= a.van && dag <= (a.tot || a.van) ? dag : null, imp: null
    };
    renderAfw(); impactLaden();
  }
  function afwImpactHTML() {
    const a = afw, imp = a.imp;
    if (!a.wie || !a.van) return '';
    if (imp == null) return '<p class="hint">Geplande klussen controleren…</p>';
    if (imp.fout) return `<p class="hint" style="color:var(--danger)">${esc(imp.fout)}</p>`;
    if (!imp.length) return '<p class="hint">Geen geplande klussen in deze periode.</p>';
    return `<div class="warnbox"><b>Raakt ${meervoud(imp.length, 'geplande klus', 'geplande klussen')}</b><br>${imp.slice(0, 6).map(k => `${korteDatum(k.datum)} ${esc(k.tijd)} · ${esc(k.klant)}${k.kop ? ' · ' + esc(k.kop) : ''}`).join('<br>')}${imp.length > 6 ? '<br>…' : ''}<br><span class="hint">Na opslaan kies je per klus een vervanger.</span></div>`;
  }
  function renderAfw() {
    const a = afw, ro = a._new ? !can.ietsEdit : !magAfw(a.soort, a.inhuur ? 'zzp' : ''), dis = ro ? ' disabled' : '';
    let opties = resources(a.soort).filter(t => magAfw(a.soort, t.contract)).map(t => [t.id, t.naam]);
    if (a.wie && !opties.some(([id]) => id === a.wie)) opties = [[a.wie, a.wieNaam || 'Onbekend'], ...opties];
    const lang = !a._new && a.orig && a.orig.van !== a.orig.tot;
    const imp = Array.isArray(a.imp) ? a.imp : [];
    showModal(`<div class="mhead"><h2>${a._new ? (a.soort === 'mat' ? 'Materieel niet beschikbaar' : 'Afwezigheid melden') : ro ? 'Afwezigheid bekijken' : 'Afwezigheid wijzigen'}</h2><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
  <div class="mbody">
    ${a._new && can.afwEdit ? `<div class="seg" role="group" aria-label="Soort"><button data-act="afwsoort" data-v="mw" aria-pressed="${a.soort === 'mw'}"${dis}>Medewerker</button><button data-act="afwsoort" data-v="mat" aria-pressed="${a.soort === 'mat'}"${dis}>Materieel</button></div>` : ''}
    <label class="f">${a.soort === 'mat' ? 'Materieel' : 'Medewerker'}<select id="af_wie" data-af="wie"${dis}><option value="">— kies —</option>${opties.map(([id, n]) => `<option value="${esc(id)}" ${id === a.wie ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
    <div class="f">Reden<div class="tpicks">${a.type === 'Afwezig' ? '<span class="hint">Niet zichtbaar voor jouw rol</span>' : afwRedenen(a.soort).map(([t, c]) => `<button type="button" class="tpick" style="--kc:var(--${c})" data-act="afwtype" data-v="${esc(t)}" aria-pressed="${a.type === t}"${dis}><i></i>${esc(t)}</button>`).join('')}</div></div>
    ${a.soort === 'mat' ? '' : `<div class="f">Uit de planning<div class="tpicks">${DN_BLOKJES.map(([icoon, naam]) => `<span class="tpick uitleg">${icoon}${naam}</span>`).join('')}</div></div>`}
    <div class="fg">
      <label class="f">Van<input type="date" id="af_van" data-af="van" value="${esc(a.van)}"${dis}></label>
      <label class="f">Tot en met<input type="date" id="af_tot" data-af="tot" value="${esc(a.tot || a.van)}" min="${esc(a.van)}"${dis}></label>
    </div>
    <span class="swl"><button class="sw" role="switch" aria-checked="${a.hele !== false}" data-act="afwhele" aria-label="Hele dag"${dis}></button>Hele dag</span>
    ${a.hele === false ? `<div class="fg"><label class="f">Vanaf<select id="af_start" data-af="start"${dis}>${TIJDEN.slice(0, 48).map(t => `<option value="${t}" ${Math.abs(t - (+a.start || 0)) < .01 ? 'selected' : ''}>${tijd(t)}</option>`).join('')}</select></label><label class="f">Tot<select id="af_eind" data-af="eind"${dis}>${TIJDEN.slice(1).map(t => `<option value="${t}" ${Math.abs(t - (+a.eind || 24)) < .01 ? 'selected' : ''}>${t === 24 ? '24:00' : tijd(t)}</option>`).join('')}</select></label></div>` : ''}
    <label class="f">Opmerking<input id="af_opm" data-af="opm" value="${esc(a.opm || '')}" placeholder="${a.soort === 'mat' ? 'Bijv. verhuurd aan …' : 'Bijv. VCA-herhaling'}"${dis}></label>
    ${lang ? `<div class="dageruit"><b>Eén dag eruit halen</b><div class="row"><input type="date" id="af_dag" value="${esc(a._dag || a.orig.van)}" min="${esc(a.orig.van)}" max="${esc(a.orig.tot)}"${dis}><button class="btn" data-act="afwdag"${dis}>Deze dag verwijderen</button></div><span class="hint">De rest van de periode blijft staan.</span></div>` : ''}
    <div data-afwimp>${afwImpactHTML()}</div>
  </div>
  <div class="mfoot">
    ${a._new ? '' : `<button class="btn danger" data-act="afwdel" ${a._confirm ? 'data-confirm="1"' : ''} style="margin-right:auto"${dis}>${a._confirm ? 'Zeker? Hele periode verwijderen' : (lang ? 'Hele periode verwijderen' : 'Verwijderen')}</button>`}
    <button class="btn" data-act="afwterug">${ro ? 'Sluiten' : 'Annuleren'}</button>
    ${ro ? '' : `<button class="btn primary" data-act="afwsave">${imp.length ? 'Opslaan · vervanging regelen' : 'Opslaan'}</button>`}
  </div>`, '');
  }
  function afwBody() {
    const a = afw, tot = a.tot && a.tot >= a.van ? a.tot : a.van;
    return {
      soort: a.soort, medewerkerId: a.soort === 'mw' ? a.wie : null, materieelId: a.soort === 'mat' ? a.wie : null,
      type: a.type, van: a.van, tot, heleDag: a.hele !== false,
      startUur: a.hele === false ? +a.start || 0 : null, eindUur: a.hele === false ? (a.eind == null ? 24 : +a.eind) : null,
      opmerking: a.opm || null
    };
  }
  function impactLaden() {
    clearTimeout(impactTimer);
    if (!afw || !afw.wie || !afw.van) { if (afw) { afw.imp = null; impactTekenen(); } return; }
    afw.imp = null; impactTekenen();
    const seq = ++impactSeq, body = afwBody();
    impactTimer = setTimeout(async () => {
      try {
        const res = await ctx.request('/api/team/afwezigheden/impact', json('POST', body));
        if (seq !== impactSeq || !afw) return;
        afw.imp = res.geraakteKlussen || [];
      } catch (reason) {
        if (seq !== impactSeq || !afw) return;
        afw.imp = { fout: 'Geplande klussen controleren mislukt: ' + reason.message };
      }
      impactTekenen();
    }, 200);
  }
  function impactTekenen() {
    const l = layer(); if (!l || !afw) return;
    const box = l.querySelector('[data-afwimp]'); if (box) box.innerHTML = afwImpactHTML();
    const save = l.querySelector('[data-act="afwsave"]');
    if (save) save.textContent = Array.isArray(afw.imp) && afw.imp.length ? 'Opslaan · vervanging regelen' : 'Opslaan';
  }
  function afwTerug() { const t = afw && afw._terug; afw = null; if (t) openKaart(t.soort, t.id); else closeModal(); }
  async function afwOpslaan(knop) {
    const a = afw;
    if (!a.wie) { toast(a.soort === 'mat' ? 'Kies het materieel.' : 'Kies een medewerker.'); return; }
    if (!a.van) { toast('Vul de startdatum in.'); return; }
    if (knop) knop.disabled = true;
    try {
      const body = afwBody();
      const saved = await ctx.request(a._new ? '/api/team/afwezigheden' : '/api/team/afwezigheden/' + a.id,
        json(a._new ? 'POST' : 'PUT', body, a._new ? null : a.version));
      const imp = Array.isArray(a.imp) ? a.imp : [];
      await verversen();
      if (imp.length) { await openVerv(saved.id); return; }
      toast(body.type + ' opgeslagen voor ' + (saved.wie || wieNaam(a.soort, a.wie)));
      afwTerug();
    } catch (reason) {
      if (knop) knop.disabled = false;
      toast(fout(reason, 'Afwezigheid opslaan'), true);
      if (reason.status === 412 && afw && afw.id) {
        try { const nieuw = await ctx.request('/api/team/afwezigheden/' + afw.id); afw.version = nieuw.version; afw.orig = { van: nieuw.van, tot: nieuw.tot || nieuw.van }; }
        catch { /* blijft staan */ }
      }
    }
  }
  async function afwDagEruit() {
    const a = afw, dag = (layer().querySelector('#af_dag') || {}).value;
    if (!dag || dag < a.orig.van || dag > a.orig.tot) { toast('Kies een dag binnen de periode'); return; }
    try {
      const res = await ctx.request('/api/team/afwezigheden/' + a.id + '/dag-eruit', json('POST', { datum: dag }, a.version));
      toast(`${datumKort(dag)} verwijderd uit ${String(a.type).toLowerCase()} van ${a.wieNaam || wieNaam(a.soort, a.wie)}` + (res && res.splitId ? ' · periode in tweeën gesplitst' : ''));
      await verversen(); afwTerug();
    } catch (reason) { toast(fout(reason, 'Dag verwijderen'), true); }
  }
  async function afwVerwijderen() {
    const a = afw;
    if (!a._confirm) { a._confirm = true; renderAfw(); return; }
    try {
      await ctx.request('/api/team/afwezigheden/' + a.id, { method: 'DELETE', headers: { 'If-Match': etag(a.version) } });
      toast('Afwezigheid verwijderd'); await verversen(); afwTerug();
    } catch (reason) { a._confirm = false; renderAfw(); toast(fout(reason, 'Verwijderen'), true); }
  }

  /* vervanging regelen */
  async function openVerv(afwId) {
    let data;
    try { data = await ctx.request('/api/team/afwezigheden/' + afwId + '/vervanging'); }
    catch (reason) { toast('Vervanging laden mislukt: ' + reason.message, true); return; }
    kaart = null; afw = null;
    verv = { afwId, data, rows: (data.rijen || []).map(r => ({ row: r, keuze: r.voorstel || 'weg' })) };
    renderVerv();
  }
  function renderVerv() {
    const d = verv.data, n = verv.rows.length, magV = d.soort !== 'mat' && d.inhuur ? can.inhEdit : can.afwEdit;
    showModal(`<div class="mhead"><h2>Vervanging regelen</h2><button class="btn ghost" data-act="sluitmodal" aria-label="Sluiten">✕</button></div>
  <div class="mbody">
    <p class="hint"><b>${esc(d.wie)}</b> · ${esc(d.type)} · ${esc(d.periode)}. ${n ? `Dit raakt ${meervoud(n, 'geplande klus', 'geplande klussen')}. De voorstellen hebben de juiste functie en geldige certificaten, zijn niet afwezig en hebben die uren nog niets. Wie de klus al kent, staat bovenaan.` : 'Er zijn geen komende klussen meer die hierdoor geraakt worden.'}</p>
    ${n ? `<div class="scroll"><table class="list vtable"><thead><tr><th>Datum</th><th>Tijd</th><th>Klant · klus</th><th>Vervanger</th></tr></thead><tbody>
    ${verv.rows.map(({ row: r, keuze }, i) => `<tr><td class="num">${korteDatum(r.datum)}</td><td class="num">${esc(r.tijd)}</td><td>${esc(r.klant)}${r.kop ? ' · ' + esc(r.kop) : ''}</td>
      <td><select id="vk_${i}" data-vk="${i}" aria-label="Vervanger voor ${esc(r.klant)} op ${korteDatum(r.datum)}"${magV ? '' : ' disabled'}>${(r.kandidaten || []).map(x => `<option value="${esc(x.id)}" ${keuze === x.id ? 'selected' : ''}>${esc(x.naam)}${x.kentKlus ? ' · kent de klus' : ''}${x.alGepland ? ' · al gepland' : ''}</option>`).join('')}<option value="weg" ${keuze === 'weg' ? 'selected' : ''}>Van klus halen, plek blijft open</option><option value="laten" ${keuze === 'laten' ? 'selected' : ''}>Laten staan</option></select></td></tr>`).join('')}
    </tbody></table></div>` : ''}
  </div>
  <div class="mfoot"><button class="btn" data-act="sluitmodal">Later</button>${n && magV ? '<button class="btn primary" data-act="vervok">Wijzigingen toepassen</button>' : ''}</div>`, 'wide');
  }
  async function vervToepassen(knop) {
    if (knop) knop.disabled = true;
    try {
      const res = await ctx.request('/api/team/afwezigheden/' + verv.afwId + '/vervanging', json('POST', {
        rijen: verv.rows.map(({ row, keuze }) => ({ klusId: row.klusId, datum: row.datum, keuze, version: row.version }))
      }));
      const n = res.klussenAangepast || 0, wb = res.werkbonnenVervallen || 0;
      closeModal();
      toast(n ? `${meervoud(n, 'klus', 'klussen')} aangepast${wb ? ` · ${meervoud(wb, 'werkbon', 'werkbonnen')} vervallen, maak nieuwe bonnen` : ''}` : 'Niets aangepast');
      verversen();
    } catch (reason) {
      if (knop) knop.disabled = false;
      toast(reason.status === 412 ? 'De planning is intussen gewijzigd. De kandidaten zijn opnieuw opgehaald; controleer de keuzes.' : 'Vervanging toepassen mislukt: ' + reason.message, true);
      if (reason.status === 412) await openVerv(verv.afwId);
    }
  }

  /* ---------- selectie in het raster (slepen) ---------- */
  function markSel() {
    const el = app(); if (!el || !tsel) return;
    const a = tsel.van < tsel.cur ? tsel.van : tsel.cur, b = tsel.van < tsel.cur ? tsel.cur : tsel.van;
    el.querySelectorAll('.tc.sel').forEach(c => c.classList.remove('sel'));
    el.querySelectorAll('.tc[data-cell]').forEach(c => {
      const [s, id, d] = c.dataset.cell.split('|');
      if (s === tsel.soort && id === tsel.id && d >= a && d <= b) c.classList.add('sel');
    });
  }
  function celKies(c) {
    const [soort, id, d] = c.dataset.cell.split('|');
    if (c.dataset.afw) editAfw(c.dataset.afw, null, d);
    else if (magRij(soort, id)) openAfw({ soort, wie: id, van: d, tot: d }, null);
    else toast(geenRecht(), true);
  }
  function onPointerMove(e) {
    if (!tsel) return;
    const el = document.elementFromPoint(e.clientX, e.clientY), c = el && el.closest && el.closest('[data-team-app] .tc[data-cell]');
    if (!c) return;
    const [, id, d] = c.dataset.cell.split('|');
    if (id !== tsel.id || d === tsel.cur) return;
    tsel.cur = d; tsel.moved = true; markSel();
  }
  function onPointerUp() {
    if (!tsel) return;
    const t = tsel; tsel = null;
    if (!t.moved && t.afw) { editAfw(t.afw, null, t.van); return; }
    app()?.querySelectorAll('.tc.sel').forEach(c => c.classList.remove('sel'));
    if (!magRij(t.soort, t.id)) { toast(geenRecht(), true); return; }
    const van = t.van < t.cur ? t.van : t.cur, tot = t.van < t.cur ? t.cur : t.van;
    openAfw({ soort: t.soort, wie: t.id, van, tot }, null);
  }
  function onPointerCancel() { if (tsel) { tsel = null; app()?.querySelectorAll('.tc.sel').forEach(c => c.classList.remove('sel')); } }

  /* ---------- acties ---------- */
  function actie(b) {
    const a = b.dataset.act, d = b.dataset;
    if (a === 'teamview') { ui.view = d.v; render(); return; }
    if (a === 'zoekwis') { ui.q = ''; render(); document.getElementById('team_zoek')?.focus(); return; }
    if (a === 'nietdecltoon') { ui.nietDecl = !ui.nietDecl; render(); return; }
    if (a === 'kaartnietdecl' && kaart) { kaartPlanbordOpslaan(kaart.card.opPlanbord !== false); return; }
    if (a === 'teamweek') { ui.start = addDays(ui.start, +d.n); loadRoster(); return; }
    if (a === 'teamnu') { ui.start = maandag(vandaag()); loadRoster(); return; }
    if (a === 'sluitmodal') { closeModal(); return; }
    if (a === 'afwnieuw') { if (kaart) openAfw({ soort: kaart.soort, wie: kaart.id }, { soort: kaart.soort, id: kaart.id }); else openAfw({ soort: 'mw' }, null); return; }
    if (a === 'ziekmelden') { openAfw({ soort: 'mw', type: 'Ziek' }, null); return; }
    if (a === 'matniet') { openAfw({ soort: 'mat' }, null); return; }
    if (a === 'afwziek' && kaart) { openAfw({ soort: 'mw', wie: kaart.id, type: 'Ziek' }, { soort: kaart.soort, id: kaart.id }); return; }
    if (a === 'afwedit') { editAfw(d.id, kaart ? { soort: kaart.soort, id: kaart.id } : null); return; }
    if (a === 'oplossen') { openVerv(d.id); return; }
    if (a === 'naarklus') { closeModal(); ctx.navigate('Planbord', { date: d.datum }); return; }
    if (afw) {
      if (a === 'afwsoort') { afw.soort = d.v; afw.wie = ''; afw.type = afwTypen(d.v)[0]; renderAfw(); impactLaden(); return; }
      if (a === 'afwtype') { afw.type = d.v; renderAfw(); return; }
      if (a === 'afwhele') { afw.hele = afw.hele === false; renderAfw(); impactLaden(); return; }
      if (a === 'afwterug') { afwTerug(); return; }
      if (a === 'afwsave') { afwOpslaan(b); return; }
      if (a === 'afwdag') { afwDagEruit(); return; }
      if (a === 'afwdel') { afwVerwijderen(); return; }
    }
    if (verv && a === 'vervok') vervToepassen(b);
  }
  function onClick(e) {
    const bg = e.target.closest('[data-modalbg]');
    if (bg && e.target === bg) { if (afw && afw._terug) afwTerug(); else closeModal(); return; }
    const b = e.target.closest('[data-act]');
    if (b && !b.disabled && ctx.container.contains(b)) { actie(b); return; }
    const k = e.target.closest('[data-kaart]');
    if (k) { const [soort, id] = k.dataset.kaart.split(':'); openKaart(soort, id); }
  }
  function onChange(e) {
    const t = e.target, d = t.dataset;
    if (d.setnum) { signaalDagenOpslaan(t); return; }
    if (kaart && d.kca) { if (t.value) kaartCertOpslaan(t.value, 'heeft', true); return; }
    if (kaart && d.kcs) { kaartCertOpslaan(d.kcs, 'heeft', t.checked); return; }
    if (kaart && d.kcd) { kaartCertOpslaan(d.kcd, 'datum', t.value); return; }
    if (kaart && d.kf === 'keuring') { kaartKeuringOpslaan(t.value); return; }
    if (afw && d.af) {
      if (d.af === 'opm') { afw.opm = t.value; return; }
      afw[d.af] = (d.af === 'start' || d.af === 'eind') ? parseFloat(t.value) : t.value;
      if (d.af === 'van' && (!afw.tot || afw.tot < afw.van)) afw.tot = afw.van;
      renderAfw(); impactLaden(); return;
    }
    if (verv && d.vk != null) verv.rows[+d.vk].keuze = t.value;
  }
  function onInput(e) {
    if (e.target.dataset.teamzoek != null) { ui.q = e.target.value; render(); return; }
    if (afw && e.target.dataset.af === 'opm') afw.opm = e.target.value;
  }
  function onKeyDown(e) {
    if (e.key === 'Escape' && modalOpen()) { e.preventDefault(); if (afw && afw._terug) afwTerug(); else closeModal(); return; }
    const t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && t.matches && t.matches('th.nm[data-kaart]')) { e.preventDefault(); const [soort, id] = t.dataset.kaart.split(':'); openKaart(soort, id); return; }
    if ((e.key === 'Enter' || e.key === ' ') && t.matches && t.matches('.tc[data-cell]')) { e.preventDefault(); celKies(t); return; }
    if (t.getAttribute && t.getAttribute('role') === 'tab' && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const tabs = [...t.parentElement.querySelectorAll('[role=tab]')], i = tabs.indexOf(t);
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      ui.view = next.dataset.v; render(); app()?.querySelector(`[role=tab][data-v="${ui.view}"]`)?.focus();
    }
  }
  function onPointerDown(e) {
    if (e.button !== 0) return;
    const c = e.target.closest('[data-team-app] .tc[data-cell]'); if (!c) return;
    const [soort, id, d] = c.dataset.cell.split('|');
    if (!c.dataset.afw && !magRij(soort, id)) { toast(geenRecht(), true); return; }
    tsel = { soort, id, van: d, cur: d, afw: c.dataset.afw || null, moved: false }; markSel();
  }
  async function signaalDagenOpslaan(input) {
    const waarde = Math.round(Number(input.value));
    if (!(waarde >= 7 && waarde <= 365)) { toast('Kies een waarde tussen 7 en 365 dagen.', true); input.value = model.certs.signaalDagen; return; }
    try {
      const res = await ctx.request('/api/team/instellingen/signaal-dagen', json('PUT', { waarde }, model.certs.version));
      model.certs.version = res.version; model.certs.signaalDagen = res.waarde;
      toast('Waarschuwingstermijn opgeslagen'); verversen();
    } catch (reason) { toast(fout(reason, 'Instelling opslaan'), true); if (reason.status === 412) verversen(); }
  }

  /* ---------- openen ---------- */
  let gekoppeld = null;
  async function open(config) {
    stop();
    ctx = { navigate: () => {}, ...config };
    perms = await Promise.resolve(config.permissions || {}) || {};
    kaart = null; afw = null; verv = null; tsel = null; ui.q = '';
    if (!ui.start) ui.start = maandag(vandaag());
    if (ui.view === 'afw' && !can.afw) ui.view = 'cert';
    if (ui.view === 'cert' && !can.cert) ui.view = 'afw';
    const c = ctx.container;
    if (!can.afw && !can.cert) { c.innerHTML = '<div class="empty">Je hebt geen rechten voor het tabblad Team.</div>'; return; }
    if (gekoppeld !== c) {
      c.addEventListener('click', onClick); c.addEventListener('change', onChange); c.addEventListener('input', onInput);
      c.addEventListener('keydown', onKeyDown); c.addEventListener('pointerdown', onPointerDown);
      c.addEventListener('mouseover', onMouseOver); c.addEventListener('mouseout', onMouseOut);
      gekoppeld = c;
    }
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerCancel);
    c.innerHTML = '<div data-team-app><div class="empty">Teamgegevens laden…</div></div><div data-team-layer></div><div class="team-hk" data-team-hk role="tooltip" hidden></div>';
    const finish = window.VsvkLoading?.begin() || (() => {});
    try { await load(); render(); }
    catch (reason) { app().innerHTML = `<div class="empty">Teamgegevens laden mislukt: ${esc(reason.message)}</div>`; }
    finally { finish(); }
    onFocus = () => { if (!modalOpen() && !tsel) verversen(); };
    window.addEventListener?.('resize', onResize);
    window.addEventListener?.('focus', onFocus);
    if (window.setInterval) timer = window.setInterval(() => { if (!modalOpen() && !tsel) verversen(); }, 60000);
  }
  function stop() {
    if (timer) window.clearInterval?.(timer);
    if (onFocus) window.removeEventListener?.('focus', onFocus);
    window.removeEventListener?.('resize', onResize);
    timer = null; onFocus = null; loadSeq++;
    if (typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerCancel);
    }
  }

  window.VsvkTeam = { open, stop, model: { ui, model, magAfw, magRij, teamHTML, zichtbareMedewerkers, hoverKaartHTML, afwGridHTML, certViewHTML, keurStatus, afwPeriode, afwKleur, afwTypen, set perms(v) { perms = v; } } };
})();
