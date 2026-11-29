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
    if (state.teamTimer) window.clearInterval?.(state.teamTimer);
    if (state.teamFocus) window.removeEventListener?.('focus', state.teamFocus);
    state.teamTimer = null; state.teamFocus = null;
    state.teamDrag = null; state.teamKeyboardSelection = null; state.suppressTeamClick = false;
    Object.assign(state, config);
    state.permissions = await Promise.resolve(config.permissions || {});
    const finish = window.VsvkLoading?.begin() || (() => {});
    state.container.replaceChildren(node('div', 'empty', 'Laden…'));
    try {
      if (state.section === 'overzicht') await renderOverview();
      else if (state.section === 'werkbonnen') await renderWorkSlips();
      else if (state.section === 'team') await renderTeam();
    } catch (reason) { error(state.container, reason); }
    finally { finish(); }
  }

  async function renderOverview() {
    const from = monday(), to = addDays(from, 13);
    const [timeline, slips] = await Promise.all([
      state.request('/api/planning/planbord/werkopdrachten?van=' + iso(from) + '&tot=' + iso(to) + '&zoom=week'),
      state.request('/api/planning/werkbonnen')
    ]);
    const orders = timeline.groepen.flatMap(group => group.werkopdrachten);
    const tasks = overviewTasks(orders, slips);
    const days = Array.from({ length: 14 }, (_, index) => addDays(from, index));
    const root = node('div', 'planning-pages overview-page');
    const top = node('div', 'board-toolbar');
    const period = node('div', 'board-group');
    for (const [label, offset, amount] of [['Deze week', 0, 7], ['Volgende week', 7, 7], ['14 dagen', 0, 14]])
      period.append(button(label, () => state.navigate('Overzicht'), amount === 14 ? 'board-toggle active' : 'board-toggle'));
    top.append(period, node('span', 'board-spacer'),
      node('strong', 'board-period', dutch.format(from) + ' – ' + dutch.format(to)));
    const dayStrip = node('div', 'overview-days');
    for (const date of days) {
      const key = iso(date);
      const dayOrders = orders.filter(order => order.dagen[key]);
      const open = dayOrders.reduce((sum, order) => sum + Number(order.dagen[key]?.open || 0), 0);
      const todo = dayOrders.reduce((sum, order) => sum + Number(order.dagen[key]?.teDoen || 0), 0);
      const tile = node('button', 'overview-day ' + (!dayOrders.length ? 'empty' : open ? 'open' : todo ? 'warning' : 'complete'));
      tile.type = 'button';
      tile.append(node('small', '', new Intl.DateTimeFormat('nl-NL', { weekday: 'short' }).format(date)),
        node('b', '', dutch.format(date)),
        node('span', '', !dayOrders.length ? '—' : open ? open + ' te doen' : todo ? 'Werkbonnen' : '✓ Rond'));
      tile.addEventListener('click', () => state.navigate('Planbord'));
      dayStrip.append(tile);
    }
    const cols = node('div', 'overview-columns');
    const taskPanel = node('section', 'panel overview-tasks');
    taskPanel.append(node('h2', '', 'Te doen en signalen'));
    if (tasks.length) taskPanel.append(...tasks.map(renderTask));
    else taskPanel.append(node('div', 'empty', '✓ Niets meer te doen. De planning is rond.'));
    const workPanel = node('section', 'panel overview-workorders');
    workPanel.append(node('h2', '', 'Werkopdrachten in deze periode'));
    if (orders.length) workPanel.append(...orders.map(renderOverviewOrder));
    else workPanel.append(node('div', 'empty', 'Geen werkopdrachten in deze periode.'));
    cols.append(taskPanel, workPanel);
    root.append(top, dayStrip, cols);
    state.container.replaceChildren(root);
  }

  function overviewTasks(orders, slips) {
    const tasks = [];
    for (const order of orders) {
      if (order.openPlekken > 0) tasks.push({
        group: 'open', date: order.startDatum, title: `${order.openPlekken} plekken nog open`,
        detail: `${order.nummer} · ${order.klantNaam}`, action: 'Invullen', target: 'Planbord'
      });
      if (order.bonnenTeDoen > 0) tasks.push({
        group: 'werkbon', date: order.startDatum, title: `${order.bonnenTeDoen} werkbonnen te doen`,
        detail: `${order.nummer} · ${order.klantNaam}`, action: 'Werkbonnen', target: 'Werkbonnen'
      });
      if (order.optie) tasks.push({
        group: 'optie', date: order.startDatum, title: 'Optie bewaken',
        detail: `${order.nummer} · ${order.klantNaam}`, action: 'Bewerken', target: 'Werkopdrachten'
      });
    }
    const changed = slips.filter(slip => slip.gewijzigdNaUitgifte);
    if (changed.length) tasks.push({
      group: 'werkbon', date: changed[0].datum, title: `${changed.length} werkbonnen gewijzigd na uitreiken`,
      detail: 'Opnieuw controleren en uitreiken', action: 'Openen', target: 'Werkbonnen'
    });
    return tasks.sort((left, right) => left.date.localeCompare(right.date));
  }

  function renderTask(task) {
    const row = node('div', 'overview-task ' + task.group);
    row.append(node('b', 'overview-task-title', task.title),
      node('span', 'overview-task-detail', task.detail),
      button(task.action, () => state.navigate(task.target), 'btn sm'));
    return row;
  }

  function renderOverviewOrder(order) {
    const card = node('article', 'overview-order');
    const top = node('div', 'overview-order-top');
    top.append(node('span', 'num', order.nummer), node('b', '', order.klantNaam));
    const stateText = order.status || (order.openPlekken ? 'OPEN ' + order.openPlekken : 'GEPLAND');
    top.append(node('span', 'chip', stateText));
    const days = node('div', 'overview-order-days');
    for (const [date, data] of Object.entries(order.dagen)) {
      const day = node('button', data.bezetting === 'vol' ? 'overview-order-day complete' :
        data.bezet ? 'overview-order-day partial' : 'overview-order-day empty');
      day.type = 'button'; day.title = `${date}: ${data.bezet}/${data.nodig} gepland`;
      day.textContent = new Date(date + 'T00:00:00').getDate();
      day.addEventListener('click', () => state.navigate('Planbord'));
      days.append(day);
    }
    card.append(top, node('p', 'hint', order.kop), days,
      button('Naar werkopdracht', () => state.navigate('Werkopdrachten'), 'board-btn'));
    return card;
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
        node('td', 'num', `${slip.startTijd || '—'}–${slip.eindTijd || '—'}`),
        node('td', '', slip.status.replaceAll('_', ' ')));
      body.append(row);
    }
    table.append(head, body); scroll.append(table); return scroll;
  }

  async function renderTeam() {
    const permissions = state.permissions || {};
    const canViewAbsence = permissions.canViewTeamAfwezigheid === true;
    const canEditAbsence = permissions.canEditTeamAfwezigheid === true;
    const canViewCertificates = permissions.canViewTeamCertificaten === true;
    const canEditCertificates = permissions.canEditTeamCertificaten === true;
    if (!canViewAbsence && !canViewCertificates) {
      state.container.replaceChildren(node('div', 'empty', 'Je hebt geen rechten voor het tabblad Team.'));
      return;
    }

    const root = node('div', 'planning-pages team-page');
    root.append(node('h2', '', 'Team'),
      node('p', 'team-intro',
        'Wie is er, wie niet, en mag iedereen het werk doen waarvoor hij of zij gepland staat. Afwezigheid en verlopen certificaten tellen mee bij voorstellen en ⚡ Vul aan op het planbord.'));
    const tiles = node('div', 'team-tiles');
    const tabs = node('div', 'subnav');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Teamonderdelen');
    const panel = node('section', 'panel team-content');
    panel.setAttribute('role', 'tabpanel');
    const views = [];
    if (canViewAbsence) views.push({ key: 'absence', label: 'Afwezigheid & beschikbaarheid' });
    if (canViewCertificates) views.push({ key: 'certificates', label: 'Certificaten & keuringen' });
    let activeView = views[0].key;
    const model = { signals: null, roster: null, certificates: null, monday: iso(monday()) };

    views.forEach(view => {
      const tab = button(view.label, () => showView(view.key), '');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(view.key === activeView));
      tab.tabIndex = view.key === activeView ? 0 : -1;
      tab.id = 'team-tab-' + view.key;
      tab.setAttribute('aria-controls', 'team-panel');
      tab.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = views.findIndex(item => item.key === view.key);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length;
        showView(views[next].key);
        tabs.children[next].focus();
      });
      tabs.append(tab);
    });
    panel.id = 'team-panel';
    panel.setAttribute('aria-label', views[0].label);
    root.append(tiles, tabs, panel);
    state.container.replaceChildren(root);

    async function loadRoster() {
      const result = await state.request('/api/team/rooster?van=' + model.monday + '&dagen=28');
      model.roster = result;
    }
    async function load() {
      panel.replaceChildren(node('div', 'empty', 'Teamgegevens laden…'));
      try {
        const [signals, roster, certificates] = await Promise.all([
          state.request('/api/team/signalen'),
          canViewAbsence ? state.request('/api/team/rooster?van=' + model.monday + '&dagen=28') : Promise.resolve(null),
          canViewCertificates ? state.request('/api/team/certificaten') : Promise.resolve(null)
        ]);
        model.signals = signals; model.roster = roster; model.certificates = certificates;
        renderTiles();
        renderActiveView();
      } catch (reason) {
        panel.replaceChildren(node('p', 'foutmelding', 'Teamgegevens laden mislukt: ' + reason.message));
      }
    }
    function renderTiles() {
      tiles.replaceChildren();
      const signal = model.signals || {};
      if (canViewAbsence) {
        tiles.append(teamTile('Nu afwezig', signal.nuAfwezig || 0, () => showView('absence')));
        tiles.append(teamTile('Ziek', signal.ziek || 0, () => showView('absence'),
          signal.ziek > 0 ? 'warning' : ''));
        tiles.append(teamTile('Botst met planning', signal.botstMetPlanning || 0,
          () => showView('absence'), signal.botstMetPlanning > 0 ? 'danger' : ''));
      }
      if (canViewCertificates) {
        tiles.append(teamTile('Verlopen', signal.certVerlopen || 0,
          () => showView('certificates'), signal.certVerlopen > 0 ? 'danger' : ''));
        tiles.append(teamTile('Verloopt ≤ ' + (signal.signaalDagen || 60) + ' dagen',
          signal.certBinnenkort || 0, () => showView('certificates'),
          signal.certBinnenkort > 0 ? 'warning' : ''));
      }
    }
    function showView(key) {
      if (!views.some(view => view.key === key)) return;
      activeView = key;
      views.forEach((view, index) => {
        tabs.children[index].setAttribute('aria-selected', String(view.key === key));
        tabs.children[index].tabIndex = view.key === key ? 0 : -1;
      });
      panel.setAttribute('aria-label', views.find(view => view.key === key).label);
      renderActiveView();
    }
    function renderActiveView() {
      if (activeView === 'absence') renderAvailability(panel);
      else renderCertificates(panel);
    }
    await load();
    state.teamFocus = () => { if (!state.teamDialog) load(); };
    window.addEventListener?.('focus', state.teamFocus);
    if (window.setInterval) state.teamTimer = window.setInterval(() => {
      if (!state.teamDialog) load();
    }, 60000);

    function teamTile(label, value, action, tone = '') {
      const tile = button('', action, 'team-tile ' + tone);
      tile.append(node('small', '', label), node('b', '', String(value)));
      return tile;
    }
    function renderAvailability(target) {
      target.replaceChildren(node('h2', '', 'Afwezigheid & beschikbaarheid'));
      const toolbar = node('div', 'team-toolbar');
      const previous = button('◀', () => moveRoster(-28), 'btn sm');
      previous.setAttribute('aria-label', 'Vier weken terug');
      const next = button('▶', () => moveRoster(28), 'btn sm');
      next.setAttribute('aria-label', 'Vier weken vooruit');
      toolbar.append(previous, button('Deze week', () => moveRoster(0), 'btn sm'), next,
        button('+ Afwezigheid', () => openAbsenceDialog({}), 'btn'),
        button('Ziekmelding', () => openAbsenceDialog({ type: 'Ziek' }), 'btn'),
        button('+ Onderhoud / verhuur', () => openAbsenceDialog({ kind: 'mat' }), 'btn'));
      toolbar.children[3].disabled = !canEditAbsence;
      toolbar.children[4].disabled = !canEditAbsence;
      toolbar.children[5].disabled = !canEditAbsence;
      target.append(toolbar,
        node('p', 'hint', "Sleep over de dagen in een rij om een periode te melden. Klik op een gekleurd vak om het te wijzigen. Een oranje driehoek linksboven = overdag ingepland, een donkere driehoek rechtsonder = 's nachts (meeste uren tussen 18:00 en 06:00, op de dag dat de dienst begint). Een rode rand betekent dat het botst met afwezigheid."));
      renderConflicts(target);
      if (model.roster) target.append(buildRoster(model.roster));
    }
    async function moveRoster(amount) {
      model.monday = amount === 0 ? iso(monday()) : iso(addDays(new Date(model.monday + 'T12:00:00'), amount));
      try { await loadRoster(); renderActiveView(); }
      catch (reason) { panel.append(node('p', 'foutmelding', 'Rooster verversen mislukt: ' + reason.message)); }
    }
    function renderConflicts(target) {
      const conflicts = model.signals?.botsingen || [];
      if (!conflicts.length) return;
      const section = node('section', 'team-conflicts');
      section.append(node('h3', '', 'Botst met de planning'));
      const table = node('table', 'list');
      const head = node('thead'), row = node('tr');
      for (const label of ['Wie', 'Reden', 'Periode', 'Geraakte klussen', ''])
        row.append(node('th', '', label));
      head.append(row); const body = node('tbody');
      for (const item of conflicts) {
        const tr = node('tr');
        tr.append(node('td', '', item.wie));
        const reason = node('td'); reason.append(node('span', 'team-chip ' + item.kleur, item.type)); tr.append(reason);
        tr.append(node('td', '', item.periode));
        const jobs = node('td', 'team-job-list');
        for (const job of item.klussen) jobs.append(node('div', '', formatTeamDate(job.datum) + ' · ' + job.klant));
        tr.append(jobs);
        const action = node('td');
        if (canEditAbsence) action.append(button('Vervanging regelen',
          () => openReplacement(item.afwezigheidId), 'btn sm'));
        tr.append(action); body.append(tr);
      }
      table.append(head, body);
      const scroll = node('div', 'scroll'); scroll.append(table); section.append(scroll); target.append(section);
    }
    function buildRoster(roster) {
      const scroll = node('div', 'scroll team-roster-scroll');
      const table = node('table', 'list team-roster');
      const head = node('thead');
      const weeks = node('tr'); weeks.append(node('th', '', 'Wie'));
      for (let index = 0; index < roster.dagen.length;) {
        const first = roster.dagen[index], group = [];
        while (index < roster.dagen.length && roster.dagen[index].week === first.week) group.push(roster.dagen[index++]);
        const cell = node('th', 'team-week', 'Week ' + first.week + ' · ' +
          formatTeamDate(first.datum) + ' – ' + formatTeamDate(group[group.length - 1].datum));
        cell.colSpan = group.length; weeks.append(cell);
      }
      const days = node('tr'); days.append(node('th', '', 'Medewerker / materieel'));
      for (const day of roster.dagen) {
        const cell = node('th', 'team-day-head ' + (day.weekend ? 'weekend ' : '') +
          (day.vandaag ? 'today' : ''), new Intl.DateTimeFormat('nl-NL', { weekday: 'short' }).format(new Date(day.datum + 'T12:00:00')) +
          ' ' + new Intl.DateTimeFormat('nl-NL', { day: 'numeric' }).format(new Date(day.datum + 'T12:00:00')));
        cell.title = formatTeamDate(day.datum); days.append(cell);
      }
      head.append(weeks, days); table.append(head);
      const body = node('tbody');
      appendRosterRows(body, roster.medewerkers, 'mw', roster.dagen);
      if (roster.materieel.length) {
        const section = node('tr', 'team-equipment-heading'); const label = node('th', '', 'Materieel');
        label.colSpan = roster.dagen.length + 1; section.append(label); body.append(section);
        appendRosterRows(body, roster.materieel, 'mat', roster.dagen);
      }
      table.append(body); scroll.append(table); return scroll;
    }
    function appendRosterRows(body, rows, kind, days) {
      for (const item of rows) {
        const tr = node('tr', 'team-roster-row');
        const label = node('td', 'team-resource');
        const name = button(item.naam, () => openCard(item.id, kind), 'team-resource-name');
        label.append(name, node('small', '', item.sub || (kind === 'mw' ? '' : 'Materieel')));
        if (item.signaal) label.append(node('small', 'team-signal ' + item.signaal.st, item.signaal.tekst));
        tr.append(label);
        for (const day of days) {
          const date = day.datum, key = date;
          const cellData = item.cellen?.[key];
          const cell = button('', null, 'team-day-cell ' +
            (day.weekend ? 'weekend ' : '') + (day.vandaag ? 'today ' : '') +
            (cellData?.botsing ? 'collision ' : '') + (cellData?.dag ? 'day ' : '') +
            (cellData?.nacht ? 'night ' : '') + (cellData?.afwezigheid ? 'absent' : ''));
          cell.disabled = !canEditAbsence && !cellData?.afwezigheid;
          const labelText = [formatTeamDate(date), item.naam,
            cellData?.afwezigheid?.type || '', ...(cellData?.tooltip || [])].filter(Boolean).join(' · ');
          cell.setAttribute('aria-label', labelText);
          if (cellData?.tooltip?.length) cell.setAttribute('title', cellData.tooltip.join('\n'));
          if (cellData?.afwezigheid) cell.append(node('span',
            'team-absence-code ' + cellData.afwezigheid.kleur, cellData.afwezigheid.kort));
          if (cellData?.dag) cell.append(node('span', 'team-day-mark', '▲'));
          if (cellData?.nacht) cell.append(node('span', 'team-night-mark', '▼'));
          cell.addEventListener('pointerdown', () => {
            state.teamDrag = { start: date, end: date, moved: false, kind, id: item.id };
          });
          cell.addEventListener('pointerenter', () => {
            if (state.teamDrag?.kind === kind && state.teamDrag?.id === item.id) {
              state.teamDrag.end = date;
              state.teamDrag.moved = state.teamDrag.start !== date;
            }
          });
          cell.addEventListener('pointerup', () => {
            if (state.teamDrag?.moved) {
              const range = [state.teamDrag.start, state.teamDrag.end].sort();
              state.suppressTeamClick = true;
              if (canEditAbsence) openAbsenceDialog({ kind: state.teamDrag.kind,
                id: state.teamDrag.id, from: range[0], to: range[1] });
            }
            state.teamDrag = null;
          });
          cell.addEventListener('click', () => {
            if (state.suppressTeamClick) { state.suppressTeamClick = false; return; }
            if (state.teamKeyboardSelection?.kind === kind && state.teamKeyboardSelection?.id === item.id) {
              const range = [state.teamKeyboardSelection.start, state.teamKeyboardSelection.end].sort();
              state.teamKeyboardSelection = null;
              if (canEditAbsence) openAbsenceDialog({ kind, id: item.id, from: range[0], to: range[1] });
              return;
            }
            if (cellData?.afwezigheid) openAbsenceDialog({
              kind, id: item.id, date, absenceId: cellData.afwezigheid.id
            });
            else if (canEditAbsence) openAbsenceDialog({ kind, id: item.id, date });
          });
          cell.addEventListener('keydown', event => {
            if (event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
              event.preventDefault();
              const selection = state.teamKeyboardSelection;
              const anchor = selection?.kind === kind && selection?.id === item.id ? selection.start : date;
              const current = new Date((selection?.kind === kind && selection?.id === item.id
                ? selection.end : date) + 'T12:00:00');
              current.setDate(current.getDate() + (event.key === 'ArrowRight' ? 1 : -1));
              const next = iso(current);
              state.teamKeyboardSelection = { start: anchor, end: next, kind, id: item.id };
              cell.classList.toggle('selected', true);
              cell.setAttribute('aria-label', labelText + ' · selectie: ' + anchor + ' t/m ' + next +
                '. Druk Enter om de periode te melden.');
            }
          });
          const cellContainer = node('td', 'team-roster-cell');
          cellContainer.append(cell);
          tr.append(cellContainer);
        }
        body.append(tr);
      }
    }
    function formatTeamDate(value) {
      return new Intl.DateTimeFormat('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric' })
        .format(new Date(value + 'T12:00:00'));
    }
    function dateInput(label, value) {
      const field = node('label', 'team-field'); field.append(node('span', '', label));
      const input = node('input'); input.type = 'date'; input.value = value || ''; field.append(input);
      return { field, input };
    }
    function selectInput(label, entries, value) {
      const field = node('label', 'team-field'); field.append(node('span', '', label));
      const select = node('select');
      for (const entry of entries) {
        const option = node('option', '', entry.label); option.value = entry.value;
        option.selected = entry.value === value; select.append(option);
      }
      field.append(select); return { field, input: select };
    }
    function timeOptions(allowEnd = false) {
      const values = [];
      for (let minute = 0; minute <= (allowEnd ? 24 * 60 : 23 * 60 + 30); minute += 30) {
        const hour = Math.floor(minute / 60), remainder = minute % 60;
        const label = String(hour).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
        values.push({ value: String(minute / 60), label });
      }
      return values;
    }
    function teamDialog(title) {
      if (state.teamDialog) state.teamDialog.close();
      const dialog = node('dialog', 'team-dialog');
      dialog.setAttribute('aria-labelledby', 'team-dialog-title');
      const box = node('div', 'mbox');
      const heading = node('header', 'mhead');
      heading.append(node('h2', '', title));
      heading.children[0].id = 'team-dialog-title';
      const close = button('Sluiten', () => dialog.close(), 'btn sm');
      heading.append(close);
      const body = node('div', 'mbody');
      const footer = node('footer', 'mfoot');
      box.append(heading, body, footer); dialog.append(box);
      dialog.addEventListener('close', () => {
        if (state.teamDialog === dialog) state.teamDialog = null;
        dialog.remove();
      });
      state.container.append(dialog); state.teamDialog = dialog;
      dialog.showModal?.();
      return { dialog, body, footer };
    }
    async function openAbsenceDialog(options) {
      if (!canViewAbsence) return;
      let existing = null;
      if (options.absenceId) {
        try { existing = await state.request('/api/team/afwezigheden/' + options.absenceId); }
        catch (reason) { panel.append(node('p', 'foutmelding', 'Afwezigheid laden mislukt: ' + reason.message)); return; }
      }
      const modal = teamDialog(existing ? 'Afwezigheid wijzigen' :
        options.kind === 'mat' ? 'Materieel niet beschikbaar' : 'Afwezigheid melden');
      const body = modal.body, footer = modal.footer;
      const canWrite = canEditAbsence;
      let kind = existing?.soort || options.kind || 'mw';
      let selectedType = existing?.type || options.type ||
        (kind === 'mw' ? 'Verlof' : 'Onderhoud');
      const reasons = { mw: ['Verlof', 'Ziek', 'Cursus', 'Bijzonder verlof', 'Vrije dag / ATV'],
        mat: ['Onderhoud', 'Reparatie', 'Verhuurd', 'Keuring'] };
      let resourceId = existing?.medewerkerId || existing?.materieelId || options.id || '';
      const kindSelect = selectInput('Soort', [{ value: 'mw', label: 'Medewerker' }, { value: 'mat', label: 'Materieel' }], kind);
      const resourceSelect = selectInput('Wie', [], resourceId);
      if (!options.kind && !existing) body.append(kindSelect.field);
      body.append(resourceSelect.field);
      const from = dateInput('Van', existing?.van || options.from || options.date || iso(new Date()));
      const to = dateInput('Tot en met', existing?.tot || options.to || options.from || options.date || iso(new Date()));
      const reasonsBox = node('div', 'team-reasons'); body.append(reasonsBox);
      const times = node('div', 'team-time-fields');
      const start = selectInput('Vanaf', timeOptions(), existing?.startUur === null ? '' : String(existing?.startUur ?? '8'));
      const end = selectInput('Tot', timeOptions(true), existing?.eindUur === null ? '' : String(existing?.eindUur ?? '16'));
      times.append(start.field, end.field);
      const allDayLabel = node('label', 'team-check');
      const allDay = node('input'); allDay.type = 'checkbox'; allDay.checked = existing?.heleDag !== false;
      allDayLabel.append(allDay, node('span', '', 'Hele dag')); body.append(from.field, to.field, allDayLabel, times);
      const noteField = node('label', 'team-field'); noteField.append(node('span', '', 'Opmerking'));
      const note = node('textarea'); note.value = existing?.opmerking || ''; note.placeholder = kind === 'mw'
        ? 'Bijv. VCA-herhaling (geen medische details)' : 'Bijv. verhuurd aan …';
      noteField.append(note); body.append(noteField);
      const impact = node('section', 'team-impact'); body.append(impact);
      const errorText = node('p', 'foutmelding'); body.append(errorText);
      let saveButton = null, impactRequest = 0, impactReady = false;
      function populateResources() {
        const items = kind === 'mw' ? model.roster?.medewerkers || [] : model.roster?.materieel || [];
        resourceSelect.input.replaceChildren(...items.map(item => {
          const option = node('option', '', item.naam); option.value = item.id; return option;
        }));
        resourceSelect.input.value = resourceId || items[0]?.id || '';
        resourceId = resourceSelect.input.value;
      }
      function renderReasons() {
        reasonsBox.replaceChildren(node('span', 'team-field-title', 'Reden'));
        for (const reason of reasons[kind]) {
          const choice = button(reason, () => { selectedType = reason; renderReasons(); updateImpact(); },
            'team-reason ' + (selectedType === reason ? 'selected ' : '') + reasonColor(reason));
          choice.setAttribute('aria-pressed', String(selectedType === reason));
          choice.disabled = !canWrite; reasonsBox.append(choice);
        }
      }
      function reasonColor(reason) {
        return ({ Verlof: 'k2', Ziek: 'danger', Cursus: 'k4', 'Bijzonder verlof': 'k5',
          'Vrije dag / ATV': 'k7', Onderhoud: 'k5', Reparatie: 'danger', Verhuurd: 'k2', Keuring: 'k4' })[reason] || '';
      }
      function values() {
        const id = resourceSelect.input.value;
        return { soort: kind, medewerkerId: kind === 'mw' ? id : null, materieelId: kind === 'mat' ? id : null,
          type: selectedType, van: from.input.value, tot: to.input.value || from.input.value,
          heleDag: allDay.checked, startUur: allDay.checked ? null : Number(start.input.value),
          eindUur: allDay.checked ? null : Number(end.input.value), opmerking: note.value || null };
      }
      let impacts = [];
      async function updateImpact() {
        const requestId = ++impactRequest;
        impactReady = false;
        impacts = [];
        if (saveButton) saveButton.disabled = true;
        times.hidden = allDay.checked;
        if (!from.input.value || !resourceSelect.input.value) {
          impact.replaceChildren(node('p', 'hint', 'Kies een medewerker of materieel en een startdatum om de impact te controleren.'));
          return;
        }
        try {
          const result = await state.request('/api/team/afwezigheden/impact',
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values()) });
          if (requestId !== impactRequest) return;
          impacts = result.geraakteKlussen || [];
          impactReady = true;
          impact.replaceChildren(node('b', '', impacts.length
            ? 'Raakt ' + impacts.length + ' geplande klussen' : 'Geen geplande klussen in deze periode.'));
          for (const job of impacts.slice(0, 6))
            impact.append(node('p', '', formatTeamDate(job.datum) + ' ' + job.tijd + ' · ' + job.klant + ' · ' + job.kop));
          if (impacts.length) impact.append(node('p', 'hint', 'Na opslaan kies je per klus een vervanger.'));
          if (saveButton) {
            saveButton.textContent = impacts.length ? 'Opslaan · vervanging regelen' : 'Opslaan';
            saveButton.disabled = !canWrite;
          }
        } catch (reason) {
          if (requestId !== impactRequest) return;
          impact.replaceChildren(node('p', 'foutmelding', 'Impact controleren mislukt: ' + reason.message));
        }
      }
      kindSelect.input.addEventListener('change', () => {
        kind = kindSelect.input.value; resourceId = ''; selectedType = reasons[kind][0];
        populateResources(); renderReasons(); updateImpact();
      });
      resourceSelect.input.addEventListener('change', () => { resourceId = resourceSelect.input.value; updateImpact(); });
      [from.input, to.input, allDay, start.input, end.input, note].forEach(input =>
        input.addEventListener('change', updateImpact));
      [from.input, to.input, allDay, start.input, end.input, note].forEach(input => { input.disabled = !canWrite; });
      resourceSelect.input.disabled = !canWrite;
      kindSelect.input.disabled = !canWrite;
      populateResources(); renderReasons();
      if (existing && existing.van !== existing.tot) {
        const removeDay = dateInput('Eén dag eruit halen', options.date || existing.van);
        const daySection = node('section', 'team-one-day');
        daySection.append(removeDay.field, node('p', 'hint', 'De rest van de periode blijft staan.'));
        const removeDayButton = button('Deze dag verwijderen', async () => {
          try {
            await state.request('/api/team/afwezigheden/' + existing.id + '/dag-eruit', {
              method: 'POST', headers: { 'Content-Type': 'application/json', 'If-Match': etag(existing.version) },
              body: JSON.stringify({ datum: removeDay.input.value })
            });
            modal.dialog.close(); await load();
          } catch (reason) { errorText.textContent = 'Dag verwijderen mislukt: ' + reason.message; }
        }, 'btn sm');
        removeDayButton.disabled = !canWrite; daySection.append(removeDayButton); body.append(daySection);
      }
      if (existing) {
        let confirmed = false;
        const remove = button('Hele periode verwijderen', async () => {
          if (!confirmed) { confirmed = true; remove.textContent = 'Zeker? Hele periode verwijderen'; return; }
          try {
            await state.request('/api/team/afwezigheden/' + existing.id,
              { method: 'DELETE', headers: { 'If-Match': etag(existing.version) } });
            modal.dialog.close(); await load();
          } catch (reason) { errorText.textContent = 'Verwijderen mislukt: ' + reason.message; }
        }, 'btn sm team-danger'); remove.disabled = !canWrite; footer.append(remove);
      }
      footer.append(button('Annuleren', () => modal.dialog.close(), 'btn'));
      saveButton = button(impacts.length ? 'Opslaan · vervanging regelen' : 'Opslaan', async () => {
        errorText.textContent = '';
        try {
          const bodyValue = values();
          const saved = await state.request(existing ? '/api/team/afwezigheden/' + existing.id : '/api/team/afwezigheden',
            { method: existing ? 'PUT' : 'POST',
              headers: { 'Content-Type': 'application/json', ...(existing ? { 'If-Match': etag(existing.version) } : {}) },
              body: JSON.stringify(bodyValue) });
          modal.dialog.close(); await load();
          if (impacts.length) await openReplacement(saved.id);
        } catch (reason) {
          errorText.textContent = reason.status === 412
            ? 'Deze melding is intussen gewijzigd. Vernieuw de gegevens voordat je opnieuw opslaat.'
            : 'Opslaan mislukt: ' + reason.message;
        }
      }, 'btn primary');
      saveButton.disabled = !canWrite || !impactReady; footer.append(saveButton);
      updateImpact();
    }
    async function openReplacement(absenceId) {
      let result;
      try { result = await state.request('/api/team/afwezigheden/' + absenceId + '/vervanging'); }
      catch (reason) { panel.append(node('p', 'foutmelding', 'Vervanging laden mislukt: ' + reason.message)); return; }
      const modal = teamDialog('Vervanging regelen');
      modal.body.append(node('p', '', result.wie + ' · ' + result.type + ' · ' + result.periode +
        '. Dit raakt ' + result.rijen.length + ' geplande klussen. De voorstellen hebben de juiste functie en geldige certificaten, zijn niet afwezig en hebben die uren nog niet ingepland. Wie de klus al kent, staat bovenaan.'));
      if (!result.rijen.length) modal.body.append(node('p', 'empty', 'Geen toekomstige klussen om te vervangen.'));
      const table = node('table', 'list'); const head = node('thead'), heading = node('tr');
      for (const label of ['Datum', 'Tijd', 'Klant · klus', 'Vervanger']) heading.append(node('th', '', label));
      head.append(heading); const body = node('tbody'); const selections = [];
      for (const row of result.rijen) {
        const tr = node('tr'); tr.append(node('td', '', formatTeamDate(row.datum)),
          node('td', '', row.tijd), node('td', '', row.klant + ' · ' + row.kop));
        const options = row.kandidaten.map(candidate => ({ value: candidate.id,
          label: candidate.naam + (candidate.kentKlus ? ' · kent de klus' : '') +
            (candidate.alGepland ? ' · al gepland' : '') }));
        options.push({ value: 'weg', label: 'Van klus halen, plek blijft open' },
          { value: 'laten', label: 'Laten staan' });
        const select = selectInput('Vervanger', options, row.voorstel);
        select.input.setAttribute('aria-label', 'Vervanger voor ' + row.klant + ' op ' + formatTeamDate(row.datum));
        const cell = node('td'); cell.append(select.input); tr.append(cell); body.append(tr);
        selections.push({ row, select: select.input });
      }
      table.append(head, body); const scroll = node('div', 'scroll'); scroll.append(table); modal.body.append(scroll);
      modal.footer.append(button('Later', () => modal.dialog.close(), 'btn'));
      const apply = button('Wijzigingen toepassen', async () => {
        try {
          const saved = await state.request('/api/team/afwezigheden/' + absenceId + '/vervanging', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rijen: selections.map(({ row, select }) =>
              ({ klusId: row.klusId, datum: row.datum, keuze: select.value, version: row.version })) })
          });
          modal.dialog.close(); await load();
          panel.append(node('p', 'team-toast', saved.klussenAangepast + ' klussen aangepast · ' +
            saved.werkbonnenVervallen + ' werkbonnen vervallen, maak nieuwe bonnen.'));
        } catch (reason) {
          const message = reason.status === 412
            ? 'De planning is gewijzigd. Vernieuw de kandidaten en controleer de keuzes opnieuw.'
            : 'Vervanging toepassen mislukt: ' + reason.message;
          modal.body.append(node('p', 'foutmelding', message));
        }
      }, 'btn primary');
      apply.disabled = !canEditAbsence || result.rijen.length === 0;
      modal.footer.append(apply);
    }
    async function openCard(id, kind) {
      try {
        const card = await state.request('/api/team/' + (kind === 'mw' ? 'medewerkers' : 'materieel') +
          '/' + id + '/kaart');
        renderCard(card, kind);
      } catch (reason) { panel.append(node('p', 'foutmelding', 'Kaart laden mislukt: ' + reason.message)); }
    }
    function renderCard(card, kind) {
      const isEmployee = kind === 'mw';
      const modal = teamDialog(isEmployee ? 'Medewerkerkaart' : 'Materieelkaart');
      const fields = isEmployee
        ? [['Personeelsnr', card.personeelsnummer], ['Naam', card.naam], ['Functie', card.functie],
          ['Telefoon', card.telefoon], ['E-mail', card.email], ['Vestiging', card.vestiging], ['Actief', card.actief ? 'Ja' : 'Nee']]
        : [['ID', card.code || card.id], ['Omschrijving', card.omschrijving], ['Type', card.type],
          ['Kenteken / serienr', card.kenteken || card.serienummer], ['Specificatie', card.specificatie],
          ['Vestiging', card.vestiging], ['Keuring geldig tot', card.keuringTot || 'Geen datum']];
      const details = node('section', 'team-card-fields');
      for (const [label, value] of fields) details.append(node('div', 'team-card-field',
        label + ': ' + (value || '—')));
      modal.body.append(details);
      if (isEmployee && canViewCertificates) {
        const heading = node('h3', '', 'Vaardigheden & certificaten'); modal.body.append(heading);
        const table = node('table', 'list'); const body = node('tbody');
        for (const skill of card.skills || []) {
          const row = node('tr'); row.append(node('td', '', skill.naam),
            node('td', '', skill.geldigTot || '✓'), node('td', 'team-status ' + skill.status, skill.status));
          body.append(row);
        }
        table.append(body); modal.body.append(table);
        if (canEditCertificates) modal.body.append(button('Certificaten bijwerken',
          () => openEmployeeSkills(card), 'btn'));
      }
      if (!isEmployee && canEditCertificates) modal.body.append(button('Keuring bijwerken',
        () => editInspection(card), 'btn'));
      renderCardAbsences(modal.body, card, kind);
      renderUpcoming(modal.body, card.komendeKlussen || []);
      modal.footer.append(button('Sluiten', () => modal.dialog.close(), 'btn'));
    }
    function renderCardAbsences(target, card, kind) {
      const section = node('section', 'team-card-section'); section.append(node('h3', '', kind === 'mw' ? 'Afwezigheid' : 'Niet beschikbaar'));
      const items = card.afwezigheden || [];
      if (!items.length) section.append(node('p', 'hint', 'Geen afwezigheden in deze periode.'));
      for (const item of items) {
        const row = node('div', 'team-card-absence');
        row.append(node('span', '', item.type + ' · ' + formatTeamDate(item.van) +
          (item.van === item.tot ? '' : ' t/m ' + formatTeamDate(item.tot)) + (item.opmerking ? ' · ' + item.opmerking : '')));
        if (item.geraakteKlussen) row.append(node('span', 'chip', item.geraakteKlussen + ' klussen'));
        if (canEditAbsence) {
          row.append(button('Wijzigen', () => openAbsenceDialog({ absenceId: item.id }), 'btn sm'));
          if (item.geraakteKlussen) row.append(button('Vervangen',
            () => openReplacement(item.id), 'btn sm'));
        }
        section.append(row);
      }
      const add = button(kind === 'mw' ? '+ Afwezigheid' : '+ Onderhoud of verhuur',
        () => openAbsenceDialog({ kind, id: card.id }), 'btn sm');
      add.disabled = !canEditAbsence; section.append(add); target.append(section);
    }
    function renderUpcoming(target, jobs) {
      const section = node('section', 'team-card-section'); section.append(node('h3', '', 'Komende klussen'));
      if (!jobs.length) section.append(node('p', 'hint', 'Geen komende klussen.'));
      for (const job of jobs.slice(0, 8))
        section.append(node('p', '', formatTeamDate(job.datum) + ' · ' + job.tijd + ' · ' +
          job.werkopdrachtNummer + ' · ' + job.klant + ' · ' + job.omschrijving));
      target.append(section);
    }
    function openEmployeeSkills(card) {
      const skills = model.certificates?.skills || [];
      const modal = teamDialog('Vaardigheden & certificaten bijwerken');
      const rows = skills.map(name => {
        const existing = (card.skills || []).find(item => item.naam === name);
        const row = node('label', 'team-skill-edit');
        const has = node('input'); has.type = 'checkbox'; has.checked = !!existing;
        const date = node('input'); date.type = 'date'; date.value = existing?.geldigTot || ''; date.disabled = !has.checked;
        has.addEventListener('change', () => { date.disabled = !has.checked; });
        row.append(has, node('span', '', name), date); modal.body.append(row);
        return { name, has, date };
      });
      modal.body.append(node('p', 'hint', 'Laat de datum leeg als het niet verloopt.'));
      modal.footer.append(button('Annuleren', () => modal.dialog.close(), 'btn'));
      modal.footer.append(button('Opslaan', async () => {
        try {
          const saved = await state.request('/api/team/medewerkers/' + card.id + '/certificaten', {
            method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': etag(card.version) },
            body: JSON.stringify(rows.map(item => ({ skill: item.name, heeft: item.has.checked,
              geldigTot: item.has.checked ? item.date.value || null : null })))
          });
          modal.dialog.close(); await load(); await openCard(saved.id, 'mw');
        } catch (reason) {
          modal.body.append(node('p', 'foutmelding', 'Certificaten opslaan mislukt: ' + reason.message));
        }
      }, 'btn primary'));
    }
    function editInspection(card) {
      const modal = teamDialog('Keuring bijwerken');
      const date = dateInput('Keuring geldig tot', card.keuringTot || '');
      modal.body.append(date.field);
      modal.footer.append(button('Annuleren', () => modal.dialog.close(), 'btn'));
      modal.footer.append(button('Opslaan', async () => {
        try {
          const saved = await state.request('/api/team/materieel/' + card.id, {
            method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': etag(card.version) },
            body: JSON.stringify({ keuringTot: date.input.value || null })
          });
          modal.dialog.close(); await load(); await openCard(saved.id, 'mat');
        } catch (reason) {
          modal.body.append(node('p', 'foutmelding', 'Keuring opslaan mislukt: ' + reason.message));
        }
      }, 'btn primary'));
    }
    function renderCertificates(target) {
      const data = model.certificates;
      if (!data) { target.replaceChildren(node('p', 'empty', 'Certificaatgegevens ontbreken.')); return; }
      target.replaceChildren(node('h2', '', 'Certificaten & keuringen'));
      const settings = node('div', 'team-setting');
      settings.append(node('span', '', 'Waarschuwen vanaf'));
      const days = node('input'); days.type = 'number'; days.min = '7'; days.max = '365';
      days.value = String(data.signaalDagen); settings.append(days, node('span', '', 'dagen voor de vervaldatum'));
      const saveDays = button('Opslaan', async () => {
        try {
          const result = await state.request('/api/team/instellingen/signaal-dagen', {
            method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': etag(data.version) },
            body: JSON.stringify({ waarde: Number(days.value) })
          });
          data.version = result.version; data.signaalDagen = result.waarde;
          await load();
        } catch (reason) { target.append(node('p', 'foutmelding', 'Instelling opslaan mislukt: ' + reason.message)); }
      }, 'btn sm');
      saveDays.disabled = !canEditCertificates; days.disabled = !canEditCertificates;
      settings.append(saveDays); target.append(settings);
      const attention = node('section', 'team-card-section'); attention.append(node('h3', '', 'Aandachtspunten'));
      if (!data.aandachtspunten.length)
        attention.append(node('p', 'hint', 'Alles is geldig. Er verloopt niets in de komende ' + data.signaalDagen + ' dagen.'));
      else {
        const table = node('table', 'list'); const head = node('thead'), hr = node('tr');
        for (const label of ['Wie', 'Certificaat', 'Vervaldatum', 'Status', 'Gepland na vervaldatum', ''])
          hr.append(node('th', '', label));
        head.append(hr); const body = node('tbody');
        for (const item of data.aandachtspunten) {
          const row = node('tr', item.status === 'verlopen' ? 'team-expired' : '');
          const name = node('td');
          name.append(button(item.wie, () => openCard(item.id, item.soort), 'team-link'));
          row.append(name, node('td', '', item.wat),
            node('td', '', item.vervaldatum ? formatTeamDate(item.vervaldatum) : '—'),
            node('td', '', item.status === 'binnenkort' ? 'Verloopt over ' + item.dagenTot + ' dagen' : item.status),
            node('td', '', item.klussenNaVerval ? item.klussenNaVerval + ' klussen' : '—'));
          const action = node('td'); action.append(button('Bijwerken', () => openCard(item.id, item.soort), 'btn sm'));
          row.append(action); body.append(row);
        }
        table.append(head, body); const scroll = node('div', 'scroll'); scroll.append(table); attention.append(scroll);
      }
      target.append(attention);
      const matrix = node('section', 'team-card-section');
      matrix.append(node('h3', '', 'Certificaten per medewerker'),
        node('p', 'hint', 'Klik op een naam om vervaldata in te vullen. Een verlopen certificaat telt niet mee bij het plannen van een werkopdracht.'));
      if (data.rijen.length) {
        const table = node('table', 'list team-cert-matrix'); const head = node('thead'), hr = node('tr');
        hr.append(node('th', '', 'Medewerker'));
        for (const skill of data.skills) {
          const th = node('th', 'vertical', skill); th.setAttribute('aria-label', skill); hr.append(th);
        }
        head.append(hr); const body = node('tbody');
        for (const person of data.rijen) {
          const row = node('tr'); const name = node('td');
          name.append(button(person.naam, () => openCard(person.id, 'mw'), 'team-link')); row.append(name);
          for (const skill of data.skills) {
            const cell = person.cellen[skill] || { heeft: false, status: 'geen' };
            const td = node('td', 'team-cert-cell ' + cell.status,
              !cell.heeft ? '' : cell.geldigTot ? shortDate(cell.geldigTot) : '✓');
            td.setAttribute('aria-label', person.naam + ' · ' + skill + ' · ' + (cell.status || 'geen'));
            row.append(td);
          }
          body.append(row);
        }
        table.append(head, body); const scroll = node('div', 'scroll'); scroll.append(table); matrix.append(scroll);
      } else matrix.append(node('p', 'hint', 'Geen actieve medewerkers.'));
      target.append(matrix);
      const inspections = node('section', 'team-card-section'); inspections.append(node('h3', '', 'Keuringen materieel'));
      const table = node('table', 'list'); const head = node('thead'), hr = node('tr');
      for (const label of ['ID', 'Omschrijving', 'Type', 'Keuring tot', 'Status', ''])
        hr.append(node('th', '', label));
      head.append(hr); const body = node('tbody');
      for (const item of data.keuringen) {
        const row = node('tr', item.status === 'verlopen' ? 'team-expired' : '');
        row.append(node('td', '', item.code), node('td', '', item.naam), node('td', '', item.type),
          node('td', '', item.keuringTot ? formatTeamDate(item.keuringTot) : '—'),
          node('td', '', item.status));
        const action = node('td'); action.append(button('Bijwerken', () => openCard(item.id, 'mat'), 'btn sm'));
        row.append(action); body.append(row);
      }
      table.append(head, body); const scroll = node('div', 'scroll'); scroll.append(table); inspections.append(scroll);
      target.append(inspections);
    }
    function shortDate(value) {
      const date = new Date(value + 'T12:00:00');
      return new Intl.DateTimeFormat('nl-NL', { day: '2-digit', month: '2-digit', year: '2-digit' }).format(date);
    }
    function etag(version) { return '"' + version + '"'; }
  }

  window.VsvkPlanningPages = { open };
})();
