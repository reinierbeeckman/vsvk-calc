(function () {
  'use strict';

  const dutch = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short' });
  const state = { section: 'overzicht', request: null, container: null, navigate: () => {}, permissions: {} };

  function node(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
  }
  function button(text, action, className = 'board-btn') {
    const result = node('button', className, text);
    result.type = 'button'; result.addEventListener('click', action);
    return result;
  }
  function iso(date) {
    const value = new Date(date);
    value.setMinutes(value.getMinutes() - value.getTimezoneOffset());
    return value.toISOString().slice(0, 10);
  }
  function addDays(date, count) {
    const value = new Date(date); value.setDate(value.getDate() + count); return value;
  }
  function monday(date = new Date()) {
    const value = new Date(date); value.setHours(0, 0, 0, 0);
    value.setDate(value.getDate() - ((value.getDay() + 6) % 7)); return value;
  }
  function error(container, reason) {
    container.replaceChildren(node('div', 'empty', 'Pagina laden mislukt: ' + reason.message));
  }

  async function open(config) {
    Object.assign(state, config);
    if (!state.ovGekoppeld) { state.container.addEventListener('click', ovKlik); state.ovGekoppeld = true; }
    state.permissions = await Promise.resolve(config.permissions || {});
    const finish = window.VsvkLoading?.begin() || (() => {});
    state.container.replaceChildren(node('div', 'empty', 'Laden…'));
    try {
      if (state.section === 'overzicht') await renderOverview();
      else if (state.section === 'werkbonnen') await renderWorkSlips();
    } catch (reason) { error(state.container, reason); }
    finally { finish(); }
  }

  /* ---------- Overzicht, 1-op-1 het prototype: periode, dagtegels, Te doen per groep en werkopdrachten ---------- */
  const ov = { periode: '2w', dag: null, filter: '' };
  const pad2 = n => String(n).padStart(2, '0');
  const isoS = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  const parseS = t => { const [y, m, d] = String(t).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const plus = (t, n) => { const d = parseS(t); d.setDate(d.getDate() + n); return isoS(d); };
  const vandaagS = () => isoS(new Date());
  const maandagS = t => plus(t, -((parseS(t).getDay() + 6) % 7));
  const DAGN = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
  const MAANDN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const weeknrS = t => { const d = parseS(t); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); const w1 = new Date(d.getFullYear(), 0, 4); return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7); };
  const langeDatumS = t => { const d = parseS(t); return DAGN[d.getDay()] + ' ' + d.getDate() + ' ' + MAANDN[d.getMonth()] + ' ' + d.getFullYear(); };
  const datumKortS = t => { const d = parseS(t); return DAGN[d.getDay()].slice(0, 2) + ' ' + d.getDate() + ' ' + MAANDN[d.getMonth()].slice(0, 3); };
  function ovPeriode() {
    const nu = vandaagS(), p = ov.periode;
    if (p === 'dag') return [ov.dag || nu, ov.dag || nu];
    if (p === 'week') return [maandagS(nu), plus(maandagS(nu), 6)];
    if (p === 'volgende') return [plus(maandagS(nu), 7), plus(maandagS(nu), 13)];
    return [nu, plus(nu, 13)];
  }

  async function renderOverview() {
    const [van, tot] = ovPeriode();
    const [timeline, res] = await Promise.all([
      state.request('/api/planning/planbord/werkopdrachten?van=' + van + '&tot=' + tot + '&zoom=week'),
      window.VsvkPlanbord.overzicht({ request: state.request, van, tot })
    ]);
    const orders = timeline.groepen.flatMap(group => group.werkopdrachten);
    state.container.innerHTML = overzichtHTML(van, tot, res, orders);
    state.ovTaken = res.taken; state.ovZicht = res.taken.filter(t => !ov.filter || t.datum === ov.filter);
    if (ov.periode === '2w') try { document.dispatchEvent(new CustomEvent('vsvk-overzicht-taken', { detail: res.taken })); } catch { /* geen events */ }
  }

  /* gaat een taak over meer klussen (dubbel geboekt): keuzelijst in plaats van één knop */
  const klusKeuze = (label, klussen, n) => `<details class="kluskeus"><summary class="btn sm">${esc(label)} <span aria-hidden="true">▾</span></summary><div class="kluskeus-lijst">${klussen.map((k, i) => `<button type="button" data-ov="taak" data-n="${n}" data-doel="klus" data-k="${i}"><b>${esc(k.titel)}</b><small>${esc(k.sub)}</small></button>`).join('')}</div></details>`;
  /* klik buiten de lijst of Escape sluit hem; er staat er hooguit één open */
  function kluskeusDicht(behalve) { document.querySelectorAll?.('#ovpage .kluskeus[open]').forEach(x => { if (x !== behalve) x.open = false; }); }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', e => kluskeusDicht(e.target.closest ? e.target.closest('.kluskeus') : null));
    document.addEventListener('keydown', e => { const open = e.key === 'Escape' && document.querySelector?.('#ovpage .kluskeus[open]'); if (open) { open.open = false; open.querySelector('summary')?.focus(); } });
  }
  /* Knoppen volgen de rechten: niets bij een scherm waar je niet bij mag, "Bekijken" als je er alleen mag kijken. */
  const NEUTRAAL = ['Klus openen', 'Openen', 'Team', 'Werkbonnen', 'Werkopdracht', 'Klanten'];
  const niveau = doel => state.permissions[doel] || 'geen';
  const ziet = doel => niveau(doel) !== 'geen', mag = doel => niveau(doel) === 'bewerk';
  const actiesVoor = t => t.acties.filter(([, doel]) => ziet(doel)).map(([l, doel]) => [mag(doel) || NEUTRAAL.includes(l) ? l : 'Bekijken', doel]);
  function overzichtHTML(van, tot, res, orders) {
    const nu = vandaagS(), tk = res.taken, filt = ov.filter, zicht = tk.filter(t => !filt || t.datum === filt);
    const kort = d => parseS(d).getDate() + ' ' + MAANDN[parseS(d).getMonth()].slice(0, 3);
    const dagTiles = res.dagen.map(({ datum: d, klussen: n, mensen }) => {
      const t = tk.filter(x => x.datum === d), f = t.filter(x => x.groep === 'fout').length, o = t.filter(x => x.groep === 'open' || x.groep === 'check').length, wb = t.filter(x => x.groep === 'wb').length;
      const cls = !n ? 'leeg' : f ? 'fout' : o ? 'open' : wb ? 'wb' : 'rond', st = !n ? '—' : f ? `${f + o} te doen` : o ? `${o} te doen` : wb ? 'Werkbonnen' : '✓ Rond';
      return `<button type="button" class="ovday ${cls} ${d === nu ? 'vandaag' : ''}" data-ov="filter" data-d="${d}" aria-pressed="${filt === d}" title="${esc(langeDatumS(d))}: ${n} klus${n === 1 ? '' : 'sen'}, ${mensen} mens${mensen === 1 ? '' : 'en'}"><small>${DAGN[parseS(d).getDay()].slice(0, 2)} · wk ${weeknrS(d)}</small><b>${kort(d)}</b><span class="st">${st}</span></button>`;
    }).join('');
    const werkdagen = res.dagen.filter(x => x.klussen), rond = werkdagen.filter(x => !tk.some(t => t.datum === x.datum && ['fout', 'open', 'check'].includes(t.groep))).length;
    const pct = werkdagen.length ? Math.round(rond / werkdagen.length * 100) : 100;
    const groepen = res.groepen.map(([g, titel, kleur, uitleg]) => {
      const items = zicht.map((t, n) => [t, n]).filter(([t]) => t.groep === g); if (!items.length) return '';
      return `<div class="tgroep" style="--tc:var(--${kleur})"><h3 title="${esc(uitleg)}">${titel} <span class="n">${items.length}</span></h3>${items.map(([t, n]) => `<div class="task"><div class="dt">${t.groep === 'vr' ? 'Voorraad' : esc(datumKortS(t.datum))}${t.tijd ? '<br>' + esc(t.tijd) : ''}</div><div class="tx"><b>${esc(t.tekst)}</b><span>${esc(t.wie)}${t.sub ? ' — ' + esc(t.sub) : ''}</span></div><div class="ac">${actiesVoor(t).map(([l, doel], i) => doel === 'klus' && (t.klussen || []).length > 1 ? klusKeuze(l, t.klussen, n) : `<button type="button" class="btn ${i === 0 ? 'sm' : 'link'}" data-ov="taak" data-n="${n}" data-doel="${doel}">${esc(l)}</button>`).join('')}</div></div>`).join('')}</div>`;
    }).join('');
    const woHTML = orders.map(w => {
      const dagen = Object.entries(w.dagen || {}), alleVol = dagen.length && dagen.every(([, x]) => x.bezetting === 'vol' || !x.nodig), geen = !dagen.some(([, x]) => x.bezet);
      const st = alleVol ? 'vol' : geen ? 'open' : 'deels';
      return `<div class="wocard"><div class="top"><span><span class="wonr">${esc(w.nummer || '')}</span> <b>${esc(w.klantNaam)}</b></span><span class="chip ws-${st}">${{ deels: 'Deels gepland', vol: 'Gepland', open: 'Niet ingepland' }[st]}</span></div>
      <span class="hint">${w.optie ? 'Optie · ' : ''}${esc(w.kop || '')}</span>
      <div class="dsq">${dagen.map(([d, x]) => `<button type="button" ${ziet('klus') ? '' : 'disabled '}class="${!x.nodig || x.bezetting === 'vol' ? 'vol' : x.bezet ? 'deels' : 'leeg'}" data-ov="dag" data-d="${d}" title="${esc(langeDatumS(d))}: ${x.bezet}/${x.nodig} gepland">${parseS(d).getDate()}/${parseS(d).getMonth() + 1}</button>`).join('')}</div>
      <div class="row" style="gap:2px">${w.openPlekken && mag('klus') ? `<button type="button" class="btn sm" data-ov="dag" data-d="${esc(w.startDatum)}">Invullen</button>` : ''}${ziet('werkopdracht') ? `<button type="button" class="btn link" data-ov="wo" data-id="${esc(w.id)}">${mag('werkopdracht') ? 'Bewerken' : 'Bekijken'}</button>` : ''}</div></div>`;
    }).join('');
    return `<div class="ovpage" id="ovpage">
    <div class="ovtop">
      <div class="seg" role="group" aria-label="Periode">${[['dag', 'Dag'], ['week', 'Deze week'], ['volgende', 'Volgende week'], ['2w', '14 dagen']].map(([k, l]) => `<button type="button" data-ov="per" data-v="${k}" aria-pressed="${ov.periode === k}">${l}</button>`).join('')}</div>
      ${ov.periode === 'dag' ? `<div class="daybar"><div class="nav"><button type="button" class="btn" data-ov="dagnav" data-n="-1" aria-label="Vorige dag">◀</button><button type="button" class="btn" data-ov="dagnav" data-n="0">Vandaag</button><button type="button" class="btn" data-ov="dagnav" data-n="1" aria-label="Volgende dag">▶</button></div></div>` : ''}
      <div class="ovpct"><small>${rond} van ${werkdagen.length} werkdag${werkdagen.length === 1 ? '' : 'en'} rond</small><div class="bar"><i style="width:${pct}%"></i></div></div>
    </div>
    <div class="ovdays">${dagTiles}</div>
    <div class="ovcols">
      <div class="panel"><div class="row" style="justify-content:space-between"><h2>Te doen${filt ? ' · ' + esc(langeDatumS(filt)) : ''}</h2><div class="row">${filt ? `<button type="button" class="btn sm ghost" data-ov="filter" data-d="">Hele periode</button>${ziet('klus') ? `<button type="button" class="btn sm" data-ov="dag" data-d="${filt}">Naar planbord</button>` : ''}` : ''}</div></div>
        ${groepen || `<div class="empty">${werkdagen.length ? '✓ Niets meer te doen. De planning is rond.' : 'Er staat nog geen werk in deze periode.'}</div>`}
      </div>
      <div class="panel"><h2>Werkopdrachten in deze periode</h2>${woHTML || '<div class="empty">Geen werkopdrachten in deze periode.</div>'}${mag('werkopdracht') ? '<div><button type="button" class="btn" data-ov="nieuw">+ Nieuwe werkopdracht</button></div>' : ''}</div>
    </div></div>`;
  }

  async function ovKlik(e) {
    const b = e.target.closest && e.target.closest('[data-ov]'); if (!b || !state.container.contains(b) || state.section !== 'overzicht') return;
    const d = b.dataset, a = d.ov;
    if (a === 'per') { ov.periode = d.v; ov.filter = ''; if (d.v === 'dag') ov.dag = ov.dag || vandaagS(); return herlaad(); }
    if (a === 'dagnav') { ov.dag = d.n === '0' ? vandaagS() : plus(ov.dag || vandaagS(), +d.n); ov.filter = ''; return herlaad(); }
    if (a === 'filter') { ov.filter = ov.filter === d.d ? '' : d.d; return herlaad(); }
    if (a === 'dag') return state.navigate('Planbord', { date: d.d });
    if (a === 'wo') return state.navigate('Werkopdrachten', { edit: d.id });
    if (a === 'nieuw') return state.navigate('Werkopdrachten', { nieuw: {} });
    if (a === 'taak') {
      const t = (state.ovZicht || [])[+d.n]; if (!t) return;
      if (d.doel === 'klus' && d.k != null && (t.klussen || [])[+d.k]) { const k = t.klussen[+d.k]; return state.navigate('Planbord', { date: k.datum, klus: k.klusId }); }
      if (d.doel === 'klus') return state.navigate('Planbord', { date: t.datum, klus: t.klusId });
      if (d.doel === 'werkbonnen') return state.navigate('Werkbonnen', t.datum ? { view: 'alle' } : {});
      if (d.doel === 'werkopdracht') return state.navigate('Werkopdrachten', { edit: t.werkId });
      if (d.doel === 'team') return state.navigate('Team');
      if (d.doel === 'klanten') return state.navigate('Lijsten', { list: 'klanten' });
    }
  }
  async function herlaad() {
    const finish = window.VsvkLoading?.begin() || (() => {});
    try { await renderOverview(); } catch (reason) { error(state.container, reason); } finally { finish(); }
  }

  async function renderWorkSlips() {
    const slips = await state.request('/api/planning/werkbonnen');
    const root = node('div', 'planning-pages workslips-page');
    const steps = [
      ['1', 'Maken & printen', 'werkbonnen en PDF'], ['2', 'Binnen & digitaliseren', 'scannen en overnemen'],
      ['3', 'Inkoop', 'tijden controleren'], ['4', 'Verkoop', 'per werkorder en kansen'],
      ['5', 'Proforma & factuur', 'akkoord klant en factuur'], ['6', 'Self-bill ZZP', 'per zzp’er per week']
    ];
    const tabs = node('div', 'workslip-tabs');
    for (const [index, [number, label, subtitle]] of steps.entries()) {
      const tab = button('', () => showWorkSlipStage(index, slips, panel, tabs), 'workslip-tab' + (index === 0 ? ' active' : ''));
      tab.append(node('i', '', number), node('span', '', label), node('small', '', subtitle));
      tabs.append(tab);
    }
    const panel = node('section', 'panel workslip-content');
    root.append(tabs, panel);
    showWorkSlipStage(0, slips, panel, tabs);
    state.container.replaceChildren(root);
  }

  function showWorkSlipStage(index, slips, panel, tabs) {
    [...tabs.children].forEach((tab, current) => tab.classList.toggle('active', current === index));
    panel.replaceChildren();
    const title = ['Werkbonnen', 'Binnen & digitaliseren', 'Inkoop', 'Verkoop',
      'Proforma & factuur', 'Self-bill ZZP'][index];
    panel.append(node('h2', '', title));
    if (index > 2) {
      const summary = node('div', 'workslip-stage-summary');
      const returned = slips.filter(slip => ['retour', 'verwerkt'].includes(slip.status));
      summary.append(node('b', '', `${returned.length} beschikbare bonnen`),
        node('p', 'hint', index === 3
          ? 'Alleen bonnen met vastgestelde uren komen hier in aanmerking.'
          : index === 4
            ? 'Proforma en factuur worden opgebouwd uit goedgekeurde regiedagen.'
            : 'Self-bills worden opgebouwd uit goedgekeurde zzp-uren.'));
      panel.append(summary);
    }
    const filtered = index === 0 ? slips
      : index === 1 ? slips.filter(slip => ['uitgereikt', 'retour'].includes(slip.status))
      : slips.filter(slip => ['retour', 'verwerkt'].includes(slip.status));
    panel.append(workSlipTable(filtered));
  }

  function workSlipTable(slips) {
    if (!slips.length) return node('div', 'empty', 'Geen werkbonnen voor dit procesonderdeel.');
    const scroll = node('div', 'scroll');
    const table = node('table', 'list workslip-table');
    const head = node('thead');
    const headRow = node('tr');
    for (const text of ['Werkbon', 'Medewerker', 'Klant · werkopdracht', 'Gepland', 'Status'])
      headRow.append(node('th', '', text));
    head.append(headRow);
    const body = node('tbody');
    for (const slip of slips) {
      const row = node('tr');
      row.append(node('td', 'num', slip.nummer), node('td', '', slip.medewerker),
        node('td', '', `${slip.werkopdrachtNummer} · ${slip.klant} · ${slip.omschrijving}`),
        node('td', 'num', slip.zonderTijd ? 'geen vaste tijd' : `${slip.startTijd || '—'}–${slip.eindTijd || '—'}`),
        node('td', '', slip.status.replaceAll('_', ' ')));
      body.append(row);
    }
    table.append(head, body); scroll.append(table); return scroll;
  }

  window.VsvkPlanningPages = { open };
})();
