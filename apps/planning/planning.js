    'use strict';
    const definitions = {
      medewerkers: { title: 'Medewerkers', singular: 'Medewerker', description: 'Contactgegevens en vaardigheden. Open een medewerker voor certificaten en vervaldata. Zet iemand uit om hem of haar van het planbord te halen.', path: '/api/planning/medewerkers', columns: [['Actief','actief'],['Declarabel','declarabel'],['Personeelsnr','personeelsnummer'],['Naam','naam'],['Soort','soort'],['Functie','functie'],['Telefoon','telefoon'],['E-mail','email'],['Vestiging','vestiging'],['Vaardigheden','skills']] },
      klanten: { title: 'Klanten', singular: 'Klant', description: 'Klantgegevens en contactpersonen. Open een klant voor de volledige beschikbare gegevens.', path: '/api/planning/klanten', columns: [['Actief','actief'],['Debiteurnr','debiteurnummer'],['Bedrijfsnaam','bedrijfsnaam'],['Telefoon','telefoon'],['Plaats','plaats'],['Standaard besteller','standaardBesteller']] },
      materieel: { title: 'Materieel', singular: 'Materieel', description: 'Machines, voertuigen en gereedschap. Deel elke machine in een categorie in; de planning vraagt materieel per categorie. Zet een machine uit om hem van het planbord te halen.', path: '/api/planning/materieel', columns: [['Actief','actief'],['Omschrijving','omschrijving'],['Categorie','materieelcategorie'],['Groep','materieelgroep'],['Vestiging','standplaats'],['Kenteken','kenteken'],['Merk','merk'],['Zoeknaam','zoeknaam'],['Serienummer','serienummer']] },
      artikelen: { title: 'Materiaal', singular: 'Materiaal', description: 'Materialen uit de gedeelde catalogus met Calculatie. Zet materiaal uit om het niet meer te kunnen kiezen in een werkopdracht.', path: '/api/articles', columns: [['Actief','actief'],['Omschrijving','naam'],['Categorie','categorie'],['Eenheid','eenheid'],['Prijs','tarief']] },
      tarieven: { title: 'Arbeid', singular: 'Arbeidstarief', description: 'Actuele standaardtarieven voor arbeid per functie. Klantspecifieke afwijkingen beheer je in het klantvenster.', path: '/api/planning/tarieven', columns: [['Actief','actief'],['Functie','functie'],['Code','code'],['Prijs','prijs'],['Eenheid','eenheid'],['Geldig vanaf','geldigVanaf']] },
      leveranciers: { title: 'Leveranciers', singular: 'Leverancier', description: 'Leveranciersgegevens uit de bestaande leverancierstabel.', path: '/api/planning/leveranciers', columns: [['Actief','actief'],['Crediteurnr','crediteurnummer'],['Bedrijfsnaam','bedrijfsnaam'],['Telefoon','telefoon'],['Plaats','plaats']] },
      materieeltarieven: { title: 'Materieeltarieven', singular: 'Tariefafspraak', description: 'Tariefafspraken voor materieel, vastgelegd per categorie (bijv. Bakwagen per uur of per kilometer). Op de materieelkaart koppel je ze aan een stuk en kies je de standaard die Verkoop gebruikt.', path: '/api/planning/materieel-tarieven', columns: [['Actief','actief'],['Categorie','categorie'],['Omschrijving','omschrijving'],['Eenheid','eenheid'],['Prijs','prijs'],['Code','code'],['Stukken','aantalStukken']] },
      ordernummers: { title: 'Ordernummers', singular: 'Ordernummer', description: 'Ordernummers per klant met de projectleider die goedkeurt en het interne nummer van de klant. Ordernummers uit werkopdrachten komen er vanzelf bij. Bij proforma en factuur kies je hieruit; de factuur per ordernummer neemt projectleider en intern nummer mee.', path: '/api/planning/ordernummers', columns: [['Actief','actief'],['Ordernummer','nummer'],['Klant','klant'],['Projectleider','projectleider'],['Intern nummer klant','internNr'],['Werkopdrachten','werkopdrachten'],['Opmerking','opmerking']] }, instellingen: { title: 'Instellingen' }, huisstijl: { title: 'Huisstijl' }, rollen: { title: 'Rollen & rechten' }
    };
    const head = document.querySelector('#head');
    const body = document.querySelector('#body');
    const message = document.querySelector('#message');
    const search = document.querySelector('#search');
    const detail = document.querySelector('#detail');
    const detailSave = document.querySelector('#detail-save');
    let current = 'medewerkers';
    let currentSection = window.VsvkPlanningPages ? 'Overzicht' : 'Lijsten';
    let vestWacht = null; // eerste laadronde wacht tot de vestigingkeuze bekend is
    let rows = [];
    /* Leveranciers: gekoppelde inhuurmedewerkers (inhuurmedewerkers.leverancier_id) als subregels */
    let inhuurPerLeverancier = null;
    const openLeveranciers = new Set();
    let loading = false;
    let loadNumber = 0;
    let detailNumber = 0;
    let stopListLoading = () => {};
    let stopDetailLoading = () => {};
    let customerRatesDirty = false;
    let customerRatesSaving = false;
    let detailDraft = null;
    let planningPermissionsFailed = false;
    const currentUser = request('/bff/user').catch(error => {
      planningPermissionsFailed = true; console.error('Rechten ophalen mislukt:', error); return false;
    });
    /* Rechten in de planning: Keycloak-rol = rolnaam op Lijsten › Rollen & rechten (lowercase); hoogste recht telt. */
    const mijnRechten = request('/api/planning/rechten/mij').catch(error => { console.error('Planningrechten ophalen mislukt:', error); return null; });
    const recht = (rechten, id) => rechten?.beheerder ? 'bewerk' : rechten?.rechten?.[id] || 'geen';
    const magBewerken = (...ids) => mijnRechten.then(rechten => ids.some(id => recht(rechten, id) === 'bewerk'));
    /* Lijsten: toevoegen en wijzigen mag met Bewerken op Lijsten › <lijst>; met Bekijken alleen lezen. */
    const lijstBewerken = list => magBewerken('l.' + list);
    let canUpdateEmployeeStatus = false;
    let canUpdateMateriaal = false;
    let rechtenGeladen = null;
    mijnRechten.then(rechten => {
      rechtenGeladen = rechten;
      if (!rechten) planningPermissionsFailed = true;
      canUpdateEmployeeStatus = recht(rechten, 'l.medewerkers') === 'bewerk';
      canUpdateMateriaal = recht(rechten, 'l.artikelen') === 'bewerk';
      render();
    });
    const workOrderPermissions = magBewerken('wk.wo');
    const boardPermissions = magBewerken('pb.bord');
    const workSlipPermissions = magBewerken('wb.maak', 'wb.binnen');
    const teamPermissions = mijnRechten.then(rechten => ({
      canViewTeamAfwezigheid: recht(rechten, 'team.afw') !== 'geen' || recht(rechten, 'team.afwinh') !== 'geen',
      canEditTeamAfwezigheid: recht(rechten, 'team.afw') === 'bewerk', canEditTeamInhuur: recht(rechten, 'team.afwinh') === 'bewerk',
      canViewTeamReden: recht(rechten, 'team.reden') !== 'geen' || recht(rechten, 'team.afw') === 'bewerk',
      canViewTeamCertificaten: recht(rechten, 'team.cert') !== 'geen', canEditTeamCertificaten: recht(rechten, 'team.cert') === 'bewerk'
    }));
    const SECTIE_ONDERDELEN = {
      Overzicht: ['ov.taken'], Werkopdrachten: ['wk.wo'], Planbord: ['pb.bord'],
      Werkbonnen: ['wb.maak', 'wb.binnen', 'wb.inkoop', 'wb.verkoop', 'wb.proforma', 'wb.selfbill'], Team: ['team.afw', 'team.afwinh', 'team.cert', 'team.loon'],
      Lijsten: ['l.medewerkers', 'l.klanten', 'l.materieel', 'l.artikelen', 'l.ordernummers', 'l.tarieven', 'l.leveranciers', 'l.materieeltarieven', 'l.instellingen']
    };
    /* Bevindingen (testen): voor iedereen die is ingelogd, los van de rechtenmatrix; de API bewaakt de vestiging en de status. */
    const VOOR_IEDEREEN = 'Bevindingen';
    const BEHEER = ['instellingen', 'huisstijl', 'rollen'];
    /* Huisstijl is naslag (altijd binnen Lijsten); Rollen & rechten alleen voor de beheerder. */
    const lijstZichtbaar = (rechten, list) => list === 'huisstijl' ? true : list === 'rollen' ? rechten?.beheerder === true : recht(rechten, 'l.' + list) !== 'geen';
    /* Overzicht: per doel van een knop of de gebruiker er niets mag, alleen mag bekijken of ook mag wijzigen. */
    const doelNiveau = (rechten, section, ...ids) => !sectieZichtbaar(rechten, section) ? 'geen' : ids.some(id => recht(rechten, id) === 'bewerk') ? 'bewerk' : 'bekijk';
    const overzichtRechten = mijnRechten.then(rechten => ({
      klus: doelNiveau(rechten, 'Planbord', 'pb.bord'), werkopdracht: doelNiveau(rechten, 'Werkopdrachten', 'wk.wo'),
      werkbonnen: doelNiveau(rechten, 'Werkbonnen', 'wb.maak'), team: doelNiveau(rechten, 'Team', 'team.cert'), klanten: recht(rechten, 'l.klanten')
    }));
    /* Hoofdmenu: alleen tonen als de rol op minstens één onderdeel ervan Bekijken of Bewerken heeft. */
    const sectieZichtbaar = (rechten, section) => (section === VOOR_IEDEREEN && !!rechten) || !!SECTIE_ONDERDELEN[section] && (rechten?.beheerder === true || SECTIE_ONDERDELEN[section].some(id => recht(rechten, id) !== 'geen'));
    /* Tot de rechten binnen zijn geen menu tonen (geen knoppen die daarna verdwijnen). */
    document.querySelectorAll('[data-section]').forEach(button => { button.hidden = true; });
    document.querySelectorAll('[data-list]').forEach(button => { button.hidden = true; });
    function geenToegang(mislukt) {
      ['#list-nav', '#list-panel', '#beheer-panel', '#planbord-panel', '#werkopdrachten-panel', '#planbord-scherm', '#werkbonnen-scherm', '#team-scherm', '#bevindingen-scherm', '#planning-pages-panel', '#robalk']
        .forEach(sel => { const node = document.querySelector(sel); if (node) node.hidden = true; });
      document.querySelector('#global-pagehead').hidden = false;
      document.querySelector('#title').textContent = 'Geen toegang';
      document.querySelector('#description').textContent = mislukt
        ? 'Je rechten konden niet worden opgehaald. Ververs de pagina of probeer het later opnieuw.'
        : 'Je rol heeft nog geen rechten in de planning. Vraag de beheerder om je rol toe te voegen bij Lijsten › Rollen & rechten.';
    }
    Promise.all([currentUser, mijnRechten]).then(([user, rechten]) => {
      if (user) window.VsvkHeader?.setAccount(user.username || user.name, rechten?.rollen || []);
    });
    /* vestigingkeuze voor de hele site (header): lijst + eigen vestiging; bij wisselen het huidige scherm opnieuw laden */
    if (window.VsvkVestiging) vestWacht = Promise.all([currentUser, mijnRechten, request('/api/planning/vestigingen').catch(() => [])])
      .then(([, rechten, lijst]) => { window.VsvkVestiging?.init(lijst || [], rechten?.vestigingId || null); })
      .catch(() => {});
    window.VsvkVestiging?.onChange(() => {
      if (typeof navTellers === 'function') navTellers(true);
      showSection(currentSection, { list: current });
    });
    /* Balk "Alleen bekijken" bovenaan, zoals in het ontwerp (Werkbonnen en Instellingen tonen hem zelf). */
    function alleenLezenBalk(section, list) {
      const balk = document.querySelector('#robalk');
      if (!balk) return;
      mijnRechten.then(rechten => {
        if (section !== currentSection || (section === 'Lijsten' && list !== current)) return;
        const ids = section === 'Lijsten' ? (BEHEER.includes(list) ? [] : ['l.' + list])
          : section === 'Werkbonnen' ? [] : SECTIE_ONDERDELEN[section] || [];
        const zichtbaar = ids.filter(id => recht(rechten, id) !== 'geen');
        const lezen = !!rechten && zichtbaar.length > 0 && zichtbaar.every(id => recht(rechten, id) === 'bekijk');
        balk.hidden = !lezen;
        if (lezen) {
          balk.replaceChildren('👁 ', Object.assign(document.createElement('b'), { textContent: 'Alleen bekijken' }),
            ' · als ' + (rechten.rollen?.join(', ') || 'jouw rol') + ' kun je dit onderdeel bekijken maar niet wijzigen.');
        }
      });
    }
    mijnRechten.then(rechten => {
      document.querySelectorAll('[data-section]').forEach(button => { button.hidden = !sectieZichtbaar(rechten, button.dataset.section); });
      document.querySelectorAll('[data-list]').forEach(button => { button.hidden = !lijstZichtbaar(rechten, button.dataset.list); });
      const eersteSectie = Object.keys(SECTIE_ONDERDELEN).find(section => sectieZichtbaar(rechten, section));
      if (!eersteSectie) return geenToegang(!rechten);
      if (!sectieZichtbaar(rechten, currentSection)) return showSection(eersteSectie);
      const alleenHuisstijl = [...document.querySelectorAll('[data-list]')].every(button => button.hidden || button.dataset.list === 'huisstijl');
      const ander = Object.keys(SECTIE_ONDERDELEN).find(section => section !== 'Lijsten' && sectieZichtbaar(rechten, section));
      if (currentSection === 'Lijsten' && alleenHuisstijl && ander) return showSection(ander);
      if (currentSection === 'Lijsten' && !lijstZichtbaar(rechten, current)) {
        const eerste = [...document.querySelectorAll('[data-list]')].find(button => !button.hidden);
        if (eerste) load(eerste.dataset.list);
      }
    });
    const drafts = new Map();
    const notices = new Map();
    const statusConflicts = new Map();
    const saving = new Set();
    const countVersions = new Map();
    window.addEventListener('beforeunload', event => { if (drafts.size || customerRatesDirty || detailDraft?.dirty) { event.preventDefault(); event.returnValue = ''; } });
    /* vestigingkeuze in de header: elke GET naar de planning- en team-API krijgt de gekozen vestiging mee
       (de API gebruikt die alleen voor wie alle vestigingen mag zien; anders blijft het de eigen vestiging) */
    function metVestiging(path, options) {
      const methode = String((options && options.method) || 'GET').toUpperCase(), V = window.VsvkVestiging;
      if (methode !== 'GET' || !V || typeof path !== 'string') return path;
      const v = V.get();
      if (!v || /[?&](vestigingId|vestiging|alle|alleVestigingen)=/.test(path)) return path;
      const plak = extra => path + (path.includes('?') ? '&' : '?') + extra;
      // 'Alle vestigingen' expliciet meegeven: de lijsten tonen dan alles, ook voor wie standaard alleen de eigen vestiging ziet
      if (v === 'alle') return path.startsWith('/api/planning/') ? plak('alleVestigingen=true') : path;
      const naam = path.startsWith('/api/planning/') ? 'vestigingId' : path.startsWith('/api/team/') ? 'vestiging' : null;
      return naam ? plak(naam + '=' + encodeURIComponent(v)) : path;
    }
    async function request(path, options) {
      if (vestWacht && typeof path === 'string' && /^\/api\/(planning|team)\//.test(path) && !/^\/api\/planning\/(vestigingen|rechten\/mij)/.test(path)) await vestWacht;
      const response = await fetch(metVestiging(path, options), { credentials: 'same-origin', cache: 'no-store', ...options });
      if (!response.ok) {
        let detail = '';
        if (response.json) {
          try {
            const body = await response.json();
            detail = typeof body === 'string' ? body : body?.detail || body?.title || '';
          } catch {}
        }
        const error = new Error(detail ? detail + ' (' + response.status + ').' : 'Aanvraag mislukt (' + response.status + ').');
        error.status = response.status; throw error;
      }
      if (response.status === 204) return null;
      return response.json();
    }
    async function requestList(list) {
      const version = (countVersions.get(list) || 0) + 1;
      countVersions.set(list, version);
      const counter = document.querySelector('[data-list="' + list + '"] .list-count');
      try {
        let result = await request(definitions[list].path);
        if (list === 'medewerkers') result = await metInhuur(result);
        if (countVersions.get(list) === version) { counter.textContent = result.length; counter.hidden = false; }
        return result;
      } catch (error) {
        if (countVersions.get(list) === version) counter.hidden = true;
        throw error;
      }
    }
    /* Medewerkers: eigen medewerkers (login) plus iedereen uit inhuurmedewerkers (loondienst, zzp, extern), met een label */
    const SOORT_LABEL = { intern: 'Eigen', loondienst: 'Loondienst', zzp: 'ZZP', extern: 'Extern inhuur' };
    async function metInhuur(eigen) {
      const vandaag = new Date().toISOString().slice(0, 10);
      let inhuur = [];
      try { inhuur = await request('/api/planning/inhuurmedewerkers'); } catch { /* geen recht of niet bereikbaar: alleen eigen */ }
      const rijen = (eigen || []).map(m => ({ ...m, contract: 'intern', soort: SOORT_LABEL.intern, declarabel: m.opPlanbord !== false }));
      for (const p of Array.isArray(inhuur) ? inhuur : []) {
        const contract = SOORT_LABEL[p.contractType] ? p.contractType : 'extern';
        rijen.push({ id: p.id, inhuur: true, contract, soort: SOORT_LABEL[contract] + (contract === 'extern' && p.leverancier ? ' · ' + p.leverancier : ''),
          personeelsnummer: '', naam: p.naam, functie: (p.functies || []).join(', ') || p.functie || '', telefoon: p.telefoon || '', email: p.email || '',
          vestiging: p.vestiging || '', skills: [], actief: !!p.actief && !(p.uitDienstPer && p.uitDienstPer <= vandaag), leverancier: p.leverancier,
          declarabel: p.opPlanbord !== false, version: p.version });
      }
      return rijen.sort((a, b) => String(a.naam || '').localeCompare(String(b.naam || ''), 'nl'));
    }
    function refreshCounts(except) {
      Object.keys(definitions).filter(list => definitions[list].path && list !== except)
        .forEach(list => { requestList(list).catch(() => {}); });
    }
    /* Oranje tellers in het hoofdmenu, zoals het prototype:
       Overzicht = fouten en open plekken in de komende 2 weken, Werkbonnen = bonnen nog niet ingeleverd,
       Team = botsingen met de planning en verlopen certificaten/keuringen. Alleen voor menu's die de rol ziet. */
    let tellersBezig = false, tellersOp = 0;
    function zetTeller(sectie, n, titel) {
      const node = document.querySelector(`[data-cnt="${sectie}"]`); if (!node) return;
      node.hidden = !n; node.textContent = n ? String(n) : ''; node.title = n ? titel : '';
    }
    /* Overzicht: precies wat de overzichtspagina (komende 2 weken) onder "Te doen" noemt, per groep in de tooltip */
    const OV_GROEP = { fout: 'eerst oplossen', open: 'nog plannen', over: 'overcapaciteit', check: 'controleren', wb: 'werkbonnen', vr: 'werkvoorraad', info: 'ter info' };
    function ovTeller(taken) {
      const lijst = taken || [], per = Object.keys(OV_GROEP).map(g => [g, lijst.filter(t => t.groep === g).length]).filter(([, n]) => n);
      zetTeller('Overzicht', lijst.length, lijst.length + ' op het overzicht (komende 2 weken): ' + per.map(([g, n]) => n + ' ' + OV_GROEP[g]).join(', '));
    }
    /* de overzichtspagina meldt haar telling zelf (zelfde periode), zodat tab en pagina altijd gelijk lopen */
    if (typeof document.addEventListener === 'function') document.addEventListener('vsvk-overzicht-taken', e => ovTeller(e.detail));
    /* Bevindingen: hoeveel er klaarstaan om te testen (zelfde getal voor iedereen binnen de vestiging) */
    const zetBevindingen = t => zetTeller('Bevindingen', t.n, t.tekst);
    const bevindingTeller = antwoord => zetBevindingen(window.VsvkBevindingen.teller(antwoord));
    if (typeof document.addEventListener === 'function') document.addEventListener('vsvk-bevindingen', e => zetBevindingen(e.detail));
    async function navTellers(force) {
      if (tellersBezig || (!force && Date.now() - tellersOp < 60000)) return;
      const rechten = await mijnRechten; if (!rechten) return;
      tellersBezig = true; tellersOp = Date.now();
      const vandaag = new Date(), iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      const van = iso(vandaag), tot = iso(new Date(vandaag.getTime() + 13 * 864e5));
      const taken = [];
      /* het overzicht rekent met de planbordmodule; niet terwijl het planbord zelf open staat (gedeelde toestand) */
      if (sectieZichtbaar(rechten, 'Overzicht') && currentSection !== 'Planbord' && window.VsvkPlanbord?.overzicht)
        taken.push(window.VsvkPlanbord.overzicht({ request, van, tot }).then(res => ovTeller(res && res.taken)).catch(() => {}));
      /* Werkopdrachten: opdrachten die vanaf vandaag nog open plekken hebben (zoals het prototype: open > 0, nog niet voorbij) */
      if (sectieZichtbaar(rechten, 'Werkopdrachten'))
        taken.push(request('/api/planning/planbord/werkopdrachten?van=' + van + '&tot=' + iso(new Date(vandaag.getTime() + 62 * 864e5)) + '&zoom=week').then(tl => {
          const open = new Map();
          for (const w of ((tl && tl.groepen) || []).flatMap(g => g.werkopdrachten || [])) {
            const plekken = Object.entries(w.dagen || {}).filter(([d]) => String(d).slice(0, 10) >= van).reduce((a, [, x]) => a + Math.max(0, (x.nodig || 0) - (x.bezet || 0)), 0);
            if (plekken) open.set(w.id, (open.get(w.id) || 0) + plekken);
          }
          const n = open.size, plek = [...open.values()].reduce((a, x) => a + x, 0);
          zetTeller('Werkopdrachten', n, n + ' werkopdracht' + (n === 1 ? '' : 'en') + ' met nog ' + plek + ' open plek' + (plek === 1 ? '' : 'ken') + ' (vanaf vandaag)');
        }).catch(() => {}));
      /* Planbord: aantal klussen in "Te plannen", opgeteld over vandaag t/m de komende 60 dagen */
      if (sectieZichtbaar(rechten, 'Planbord') && window.VsvkPlanbord?.tePlannen)
        taken.push(window.VsvkPlanbord.tePlannen({ request, van, tot: iso(new Date(vandaag.getTime() + 60 * 864e5)) }).then(n => {
          zetTeller('Planbord', n, n + ' klus' + (n === 1 ? '' : 'sen') + ' te plannen (vanaf vandaag, komende 60 dagen)');
        }).catch(() => {}));
      if (sectieZichtbaar(rechten, 'Werkbonnen'))
        taken.push(request('/api/planning/werkbonnen').then(lijst => {
          const n = (lijst || []).filter(w => ['aangemaakt', 'uitgereikt'].includes(String(w.status).toLowerCase()) && String(w.datum).slice(0, 10) <= van).length;
          zetTeller('Werkbonnen', n, n + ' werkbon' + (n === 1 ? '' : 'nen') + ' nog niet ingeleverd');
        }).catch(() => {}));
      if (sectieZichtbaar(rechten, 'Team'))
        taken.push(request('/api/team/signalen').then(sg => {
          const n = ((sg && sg.botsingen) || []).length + ((sg && sg.certVerlopen) || 0);
          zetTeller('Team', n, n + ' probleem' + (n === 1 ? '' : 'en') + ' met mensen of materieel: dubbel gepland, certificaat of keuring verlopen');
        }).catch(() => {}));
      if (window.VsvkBevindingen)
        taken.push(request('/api/planning/bevindingen').then(bevindingTeller).catch(() => {}));
      await Promise.all(taken); tellersBezig = false;
    }
    if (typeof setInterval === 'function') setInterval(() => navTellers(true), 5 * 60000);
    function showSection(section, options = {}) {
      if (typeof setTimeout === 'function') setTimeout(() => navTellers(), 1500);
      if (rechtenGeladen !== null && !sectieZichtbaar(rechtenGeladen, section)) {
        const toegestaan = Object.keys(SECTIE_ONDERDELEN).find(item => sectieZichtbaar(rechtenGeladen, item));
        if (!toegestaan) return geenToegang(false);
        section = toegestaan;
      }
      const vorigeSectie = currentSection;
      currentSection = section;
      alleenLezenBalk(section, current);
      document.querySelectorAll('[data-section]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.section === section)));
      document.querySelector('#list-nav').hidden = section !== 'Lijsten';
      const showsWorkOrders = section === 'Werkopdrachten';
      const showsWorkBoard = section === 'Planbord';
      const showsWorkSlips = section === 'Werkbonnen';
      const showsTeam = section === 'Team';
      const showsBevindingen = section === VOOR_IEDEREEN;
      document.querySelector('#werkopdrachten-panel').hidden = !showsWorkOrders;
      document.querySelector('#planbord-scherm').hidden = !showsWorkBoard;
      document.querySelector('#werkbonnen-scherm').hidden = !showsWorkSlips;
      document.querySelector('#team-scherm').hidden = !showsTeam;
      const bevindingen = document.querySelector('#bevindingen-scherm');
      if (bevindingen) bevindingen.hidden = !showsBevindingen;
      if (!showsBevindingen) window.VsvkBevindingen?.stop();
      document.querySelector('#beheer-panel').hidden = true;
      if (!showsTeam) window.VsvkTeam?.stop();
      document.querySelector('#global-pagehead').hidden = showsWorkOrders;
      const showsPlanningPage = section === 'Overzicht';
      document.querySelector('#planbord-panel').hidden = true;
      document.querySelector('#planning-pages-panel').hidden = !showsPlanningPage;
      if (section === 'Lijsten') { if (options.list && definitions[options.list]) current = options.list; refreshCounts(current); return load(current); }
      ++loadNumber;
      stopListLoading();
      loading = false;
      document.querySelector('#title').textContent = section;
      document.querySelector('#list-panel').hidden = true;
      if (showsWorkOrders) {
        window.VsvkWorkOrders.open({
          container: document.querySelector('#werkopdrachten-panel'), request, canEdit: workOrderPermissions, planbord: mijnRechten.then(rechten => sectieZichtbaar(rechten, 'Planbord')),
          navigate: (target, extra) => showSection(target, extra || {}), edit: options.edit, nieuw: options.nieuw
        });
        return;
      }
      if (showsWorkBoard) {
        document.querySelector('#description').textContent = 'Mensen en materieel inplannen op de klussen van de gekozen periode.';
        window.VsvkPlanbord.open({
          container: document.querySelector('#planbord-scherm'), request, canEdit: boardPermissions,
          navigate: (target, extra) => showSection(target, extra || {}), date: options.date, werk: options.werk, klus: options.klus, klusOpen: options.klusOpen === true
        });
        return;
      }
      if (showsWorkSlips) {
        document.querySelector('#description').textContent = 'Werkbonnen maken en printen, binnen laten komen en digitaliseren, en doorzetten naar inkoop, verkoop en facturatie.';
        window.VsvkWerkbonnen.open({
          container: document.querySelector('#werkbonnen-scherm'), request, canEdit: workSlipPermissions,
          stappen: mijnRechten.then(rechten => Object.fromEntries(['maak', 'binnen', 'inkoop', 'verkoop', 'proforma', 'selfbill']
            .map(stap => [stap, recht(rechten, 'wb.' + stap)]))),
          afronden: mijnRechten.then(rechten => !!(rechten && (rechten.beheerder || (rechten.rollen || []).some(rol => ['bedrijfsleider', 'administratie', 'hoofdadministratie'].includes(String(rol).toLocaleLowerCase('nl')))))),
          navigate: (target, extra) => showSection(target, extra || {}), view: options.view
        });
        return;
      }
      if (showsTeam) {
        document.querySelector('#description').textContent = 'Wie is er, wie niet, en mag iedereen het werk doen waarvoor hij of zij gepland staat. Afwezigheid en verlopen certificaten tellen mee bij voorstellen en ⚡ Vul aan op het planbord.';
        window.VsvkTeam.open({
          container: document.querySelector('#team-scherm'), request,
          navigate: (target, extra) => showSection(target, extra || {}),
          permissions: teamPermissions
        });
        return;
      }
      if (showsBevindingen) {
        document.querySelector('#description').textContent = 'Meld wat er tijdens het testen misgaat of anders moet, en volg wat ermee gebeurt.';
        window.VsvkBevindingen.open({ container: bevindingen, request, vanaf: vorigeSectie });
        return;
      }
      if (showsPlanningPage) {
        const descriptions = {
          Overzicht: 'Wat vraagt aandacht en welke werkopdrachten lopen in de gekozen periode?',
          Werkbonnen: 'Werkbonnen maken, uitreiken, binnenmelden en door de keten verwerken.'
        };
        document.querySelector('#description').textContent = descriptions[section];
        window.VsvkPlanningPages.open({
          section: section.toLocaleLowerCase('nl'), container: document.querySelector('#planning-pages-panel'),
          request, navigate: (target, extra) => showSection(target, extra || {}),
          permissions: overzichtRechten
        });
        return;
      }
    }
    async function load(list) {
      const sequence = ++loadNumber;
      stopListLoading();
      loading = false;
      if (rechtenGeladen && !lijstZichtbaar(rechtenGeladen, list)) return;
      current = list; rows = []; search.value = ''; message.textContent = '';
      alleenLezenBalk('Lijsten', list);
      const definition = definitions[list];
      document.querySelector('#title').textContent = definition.title;
      document.querySelector('#description').textContent = definition.description || 'Dit onderdeel van de planning wordt later gekoppeld.';
      document.querySelectorAll('[data-list]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.list === list)));
      document.querySelector('#list-panel').hidden = !definition.path;
      const showsBeheer = BEHEER.includes(list);
      document.querySelector('#beheer-panel').hidden = !showsBeheer;
      document.querySelector('#planbord-panel').hidden = true;
      document.querySelector('#werkopdrachten-panel').hidden = true;
      document.querySelector('#planbord-scherm').hidden = true;
      document.querySelector('#werkbonnen-scherm').hidden = true;
      document.querySelector('#team-scherm').hidden = true;
      window.VsvkTeam?.stop();
      document.querySelector('#global-pagehead').hidden = false;
      document.querySelector('#planning-pages-panel').hidden = true;
      if (showsBeheer) {
        document.querySelector('#description').textContent = window.VsvkBeheer.UITLEG[list];
        window.VsvkBeheer.open({ view: list, container: document.querySelector('#beheer-panel'), request, rechten: mijnRechten });
        return;
      }
      if (!definition.path) return;
      const add = document.querySelector('#add');
      add.textContent = '+ ' + definition.singular; add.disabled = true; add.title = 'Nog niet beschikbaar';
      document.querySelector('#list-hint').textContent = 'Nieuwe records, import en export zijn nog niet beschikbaar.';
      lijstBewerken(list).then(canEdit => {
        if (sequence !== loadNumber) return;
        if (!canEdit) {
          add.hidden = !planningPermissionsFailed;
          add.title = planningPermissionsFailed ? 'Rechten ophalen mislukt' : 'Je rol mag deze lijst alleen bekijken';
          document.querySelector('#list-hint').textContent = planningPermissionsFailed
            ? 'Rechten ophalen mislukt. Ververs de pagina om het opnieuw te proberen.'
            : 'Alleen bekijken: je rol mag in deze lijst niets toevoegen of wijzigen. Import en export zijn nog niet beschikbaar.';
          return;
        }
        add.hidden = false;
        if (!['medewerkers', 'klanten', 'materieel', 'artikelen', 'ordernummers', 'tarieven', 'leveranciers', 'materieeltarieven'].includes(list)) return;
        add.disabled = false; add.title = '';
        document.querySelector('#list-hint').textContent = 'Import en export zijn nog niet beschikbaar.';
      });
      search.placeholder = 'Zoeken in ' + definition.title.toLocaleLowerCase('nl') + '…';
      const finishLoading = window.VsvkLoading.begin();
      stopListLoading = finishLoading;
      loading = true; render();
      try {
        const [result, inhuur] = await Promise.all([requestList(list),
          list === 'leveranciers' ? request('/api/planning/inhuurmedewerkers').catch(() => null) : null]);
        if (sequence !== loadNumber) return;
        rows = result; message.textContent = '';
        if (list === 'leveranciers') {
          inhuurPerLeverancier = Array.isArray(inhuur) ? new Map() : null;
          for (const persoon of Array.isArray(inhuur) ? inhuur : []) {
            if (!inhuurPerLeverancier.has(persoon.leverancierId)) inhuurPerLeverancier.set(persoon.leverancierId, []);
            inhuurPerLeverancier.get(persoon.leverancierId).push(persoon);
          }
          inhuurPerLeverancier?.forEach(lijst => lijst.sort((a, b) => String(a.naam).localeCompare(String(b.naam), 'nl')));
        }
      } catch (error) {
        if (sequence !== loadNumber) return;
        message.textContent = error.status === 403 ? 'Geen toegang tot deze lijst of geen vestiging ingesteld voor je account.' : error.message;
      } finally {
        finishLoading();
        if (sequence === loadNumber) { loading = false; render(); }
      }
    }
    /* Sublijst van gekoppelde inhuurmedewerkers onder een leverancier (velden uit inhuurmedewerkers en inhuurmedewerker_functies) */
    function subregels(tbody, mensen, kolommen) {
      const rij = tbody.insertRow(); rij.className = 'subregel';
      const vak = rij.insertCell(); vak.colSpan = kolommen;
      const tabel = document.createElement('table'); tabel.className = 'subtabel';
      const kop = document.createElement('thead'), kopRij = document.createElement('tr');
      for (const label of ['Naam', 'Functies', 'Telefoon', 'E-mail', 'Actief']) { const th = document.createElement('th'); th.scope = 'col'; th.textContent = label; kopRij.append(th); }
      kop.append(kopRij);
      const lijf = document.createElement('tbody');
      for (const persoon of mensen) {
        const r = document.createElement('tr'); if (persoon.actief === false) r.className = 'off';
        const td = waarde => { const c = document.createElement('td'); c.textContent = waarde == null || waarde === '' ? '—' : waarde; r.append(c); return c; };
        td(persoon.naam);
        const functies = document.createElement('td');
        const lijst = (persoon.functies && persoon.functies.length) ? persoon.functies : persoon.functie ? [persoon.functie] : [];
        for (const f of lijst) { const chip = document.createElement('span'); chip.className = 'chip'; chip.textContent = f; functies.append(chip); }
        if (!lijst.length) functies.textContent = '—';
        r.append(functies);
        td(persoon.telefoon); td(persoon.email);
        const actief = document.createElement('td'); actief.append(switchControl(persoon.actief !== false, 'Actief ' + (persoon.naam || 'medewerker'), true)); r.append(actief);
        lijf.append(r);
      }
      tabel.append(kop, lijf); vak.append(tabel);
    }
    /* Velden van een tariefafspraak voor materieel (Lijsten › Materieeltarieven) */
    function materieelTariefFields(categorieen) {
      return [{ key: 'actief', label: 'Actief', type: 'boolean' },
        { key: 'categorieId', label: 'Categorie', type: 'select', required: true, options: (categorieen || []).map(c => ({ value: c.id, label: c.naam })) },
        { key: 'omschrijving', label: 'Omschrijving', required: true },
        { key: 'eenheid', label: 'Eenheid', type: 'select', required: true, options: [['uur', 'Uur'], ['dag', 'Dag'], ['week', 'Week'], ['kilometer', 'Kilometer'], ['stuk', 'Stuk']].map(([value, label]) => ({ value, label })) },
        { key: 'prijs', label: 'Prijs', type: 'number' }, { key: 'code', label: 'Code' }, { key: 'geldigVanaf', label: 'Geldig vanaf', type: 'date' }];
    }
    function cell(row, value) { const result = row.insertCell(); result.textContent = value == null || value === '' ? '—' : value; return result; }
    function displayValue(item, field) {
      if (field === 'skills') return (item.skills || []).map(skill => skill.naam + (skill.geldigTot ? ' (tot ' + skill.geldigTot + ')' : '')).join(', ');
      if (field === 'prijs' && item[field] != null) return formatPrice(item[field]);
      if (field === 'tarief' && item[field] == null) return 'Zie prijs';
      if (typeof item[field] === 'boolean') return item[field] ? 'Ja' : 'Nee';
      return item[field];
    }
    function formatPrice(value) { return new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(value); }
    function switchControl(value, label, readOnly = false) {
      const control = document.createElement('button'); control.type = 'button'; control.className = 'vsvk-switch';
      control.setAttribute('role', 'switch'); control.setAttribute('aria-checked', String(value)); control.setAttribute('aria-label', label);
      if (readOnly) { control.setAttribute('aria-readonly', 'true'); control.title = 'Alleen bekijken'; }
      return control;
    }
    function fieldValue(item, field, label) {
      if (typeof item[field] === 'boolean') return switchControl(item[field], label, true);
      const value = document.createElement('span'); const text = displayValue(item, field); value.textContent = text == null || text === '' ? '—' : text; return value;
    }
    function render() {
      const definition = definitions[current];
      if (!definition.path || currentSection !== 'Lijsten') return;
      head.replaceChildren(); body.replaceChildren();
      const header = head.insertRow();
      definition.columns.forEach(([label]) => { const column = document.createElement('th'); column.scope = 'col'; column.textContent = label; header.append(column); });
      const actionHeading = document.createElement('th'); actionHeading.scope = 'col'; actionHeading.textContent = 'Details'; header.append(actionHeading);
      const query = search.value.trim().toLocaleLowerCase('nl');
      const mensenVan = item => current === 'leveranciers' && inhuurPerLeverancier ? inhuurPerLeverancier.get(item.id) || [] : [];
      const mensMatch = item => !!query && mensenVan(item).some(p => [p.naam, p.telefoon, p.email, ...(p.functies || [])].join(' ').toLocaleLowerCase('nl').includes(query));
      const filtered = rows.filter(item => definition.columns.some(([, field]) => String(displayValue(item, field) ?? '').toLocaleLowerCase('nl').includes(query)) || mensMatch(item));
      document.querySelector('#count').textContent = loading ? '' : filtered.length === rows.length ? rows.length + ' ' + definition.title.toLocaleLowerCase('nl') : filtered.length + ' van ' + rows.length;
      for (const item of filtered) {
        const row = body.insertRow();
        if (item.actief === false) row.classList.add('off');
        for (const [label, field] of definition.columns) {
          if (current === 'medewerkers' && field === 'actief') {
            if (item.inhuur) { const c = row.insertCell(); c.className = 'status-cell'; c.append(switchControl(item.actief, 'Actief ' + (item.naam || 'medewerker'), true)); }
            else statusCell(row, item);
            continue;
          }
          if (current === 'medewerkers' && field === 'declarabel') { declarabelCell(row, item); continue; }
          if (current === 'artikelen' && field === 'actief' && canUpdateMateriaal) { materiaalActiefCell(row, item); continue; }
          if (field === 'soort') { const c = row.insertCell(); const chip = document.createElement('span'); chip.className = 'chip ct-' + (item.contract || 'intern'); chip.textContent = item.soort || ''; c.append(chip); continue; }
          if (typeof item[field] === 'boolean') { row.insertCell().append(switchControl(item[field], label + ' ' + (item.bedrijfsnaam || item.naam || definition.singular), true)); continue; }
          if (field === 'skills') {
            const container = row.insertCell();
            for (const skill of item.skills || []) { const chip = document.createElement('span'); chip.className = 'chip'; chip.textContent = skill.naam; container.append(chip); }
            if (!container.childNodes.length) container.textContent = '—';
          } else cell(row, displayValue(item, field));
        }
        const action = row.insertCell();
        const open = document.createElement('button'); open.type = 'button'; open.className = 'btn sm';
        if (current === 'medewerkers' && item.inhuur) {
          // gegevens van inhuur staan bij de leverancier (Lijsten › Leveranciers)
          open.textContent = 'Bij leverancier'; open.setAttribute('aria-label', 'Open ' + (item.naam || 'medewerker') + ' bij leverancier ' + (item.leverancier || ''));
          open.addEventListener('click', async () => { await load('leveranciers'); search.value = item.naam || ''; render(); });
        } else { open.textContent = 'Openen'; open.addEventListener('click', () => openDetail(current, item)); }
        action.append(open);
        const mensen = mensenVan(item);
        if (mensen.length) {
          const naamCel = row.children[definition.columns.findIndex(([, field]) => field === 'bedrijfsnaam')] || row.children[0];
          const uit = openLeveranciers.has(item.id) || mensMatch(item);
          const knop = document.createElement('button'); knop.type = 'button'; knop.className = 'subtoggle' + (uit ? ' open' : '');
          knop.setAttribute('aria-expanded', String(uit));
          knop.setAttribute('aria-label', (uit ? 'Verberg' : 'Toon') + ' ' + mensen.length + ' gekoppelde medewerkers van ' + (item.bedrijfsnaam || 'deze leverancier'));
          knop.title = mensen.length + ' gekoppelde ' + (mensen.length === 1 ? 'medewerker' : 'medewerkers');
          const pijl = document.createElement('span'); pijl.className = 'pijl'; pijl.textContent = '>';
          const aantal = document.createElement('small'); aantal.textContent = String(mensen.length);
          knop.append(pijl, aantal);
          knop.addEventListener('click', () => { if (openLeveranciers.has(item.id)) openLeveranciers.delete(item.id); else openLeveranciers.add(item.id); render(); });
          const bestaand = [...(naamCel.childNodes || [])]; naamCel.replaceChildren(knop, ...(bestaand.length ? bestaand : [naamCel.textContent || '']));
          if (uit) subregels(body, mensen, definition.columns.length + 1);
        }
      }
      const empty = document.querySelector('#empty'); empty.hidden = loading || !!filtered.length || !!message.textContent; empty.textContent = rows.length ? 'Niets gevonden.' : 'Geen gegevens gevonden.';
    }
    /* Declarabel = op het planbord. Direct opslaan met If-Match; bij een conflict de lijst opnieuw laden. */
    const declarabelBezig = new Set();
    function declarabelCell(row, item) {
      const container = row.insertCell(); container.className = 'status-cell';
      const label = 'Declarabel ' + (item.naam || item.personeelsnummer || 'medewerker');
      const toggle = switchControl(item.declarabel, label, !canUpdateEmployeeStatus);
      if (canUpdateEmployeeStatus) {
        toggle.disabled = declarabelBezig.has(item.id);
        toggle.addEventListener('click', async () => {
          const volgende = !item.declarabel;
          declarabelBezig.add(item.id); render();
          try {
            const res = await request('/api/planning/medewerkers/' + encodeURIComponent(item.id) + '/declarabel', {
              method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + item.version + '"' }, body: JSON.stringify({ declarabel: volgende }) });
            item.declarabel = volgende; item.opPlanbord = volgende; item.version = res.version; if (!item.inhuur) item.eTag = '"' + res.version + '"';
            message.textContent = '';
          } catch (error) {
            message.textContent = error.status === 412 ? 'Iemand anders heeft deze medewerker net gewijzigd; de lijst is ververst.' : 'Declarabel opslaan mislukt: ' + error.message;
            if (error.status === 412) { declarabelBezig.delete(item.id); load('medewerkers'); return; }
          }
          declarabelBezig.delete(item.id); render();
        });
      }
      container.append(toggle);
    }
    /* Materiaal aan- of uitzetten vanuit de lijst. De API kent alleen een volledige wijziging, dus de overige velden gaan
       ongewijzigd mee; If-Match bewaakt dat die nog actueel zijn. Bij een conflict: nieuwste gegevens tonen, zelf opnieuw kiezen. */
    const materiaalBezig = new Set();
    function materiaalActiefCell(row, item) {
      const container = row.insertCell(); container.className = 'status-cell';
      const toggle = switchControl(item.actief, 'Actief ' + (item.naam || 'materiaal'));
      toggle.disabled = materiaalBezig.has(item.id);
      toggle.addEventListener('click', async () => {
        if (materiaalBezig.has(item.id)) return;
        const url = '/api/articles/' + encodeURIComponent(item.id), volgende = !item.actief, sequence = loadNumber;
        const meld = tekst => { if (sequence === loadNumber) message.textContent = tekst; };
        materiaalBezig.add(item.id); meld(''); render();
        const finishLoading = window.VsvkLoading.begin();
        try {
          Object.assign(item, await request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': item.eTag },
            body: JSON.stringify({ naam: item.naam, categorieId: item.categorieId, eenheidId: item.eenheidId, tariefSoort: item.tariefSoort, tarief: item.tarief, actief: volgende }) }));
        } catch (error) {
          if (error.status === 412) {
            try {
              Object.assign(item, await request(url));
              meld(item.naam + ' is net door iemand anders gewijzigd en staat nu op ' + (item.actief ? 'actief' : 'inactief') + '. Je keuze (' + (volgende ? 'actief' : 'inactief') + ') is niet opgeslagen; pas die zo nodig opnieuw toe.');
            } catch { meld(item.naam + ' is net door iemand anders gewijzigd. Je keuze is niet opgeslagen; ververs de lijst en probeer het opnieuw.'); }
          } else meld('Actief opslaan mislukt voor ' + item.naam + ': ' + error.message);
        } finally { materiaalBezig.delete(item.id); finishLoading(); render(); }
      });
      container.append(toggle);
    }
    function statusCell(row, item) {
      const container = row.insertCell(); container.className = 'status-cell';
      if (!canUpdateEmployeeStatus) {
        container.append(switchControl(item.actief, 'Actief ' + (item.naam || item.personeelsnummer || 'medewerker'), true));
        return;
      }
      const selected = drafts.has(item.id) ? drafts.get(item.id) : item.actief;
      const conflict = statusConflicts.get(item.id);
      const toggle = switchControl(selected, 'Actief ' + (item.naam || item.personeelsnummer || 'medewerker')); toggle.disabled = saving.has(item.id) || conflict === 'unavailable';
      toggle.addEventListener('click', () => {
        const next = !selected;
        if (next === item.actief) { drafts.delete(item.id); notices.delete(item.id); statusConflicts.delete(item.id); render(); }
        else { drafts.set(item.id, next); if (conflict) render(); else saveStatus(item); }
      });
      const notice = document.createElement('small'); notice.setAttribute('role', 'status'); notice.textContent = notices.get(item.id) || '';
      container.append(toggle, notice);
      if (drafts.has(item.id) && notices.has(item.id) && !saving.has(item.id)) {
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn sm';
        retry.textContent = conflict === 'unavailable' ? 'Nieuwste status ophalen' : conflict ? 'Mijn keuze opnieuw toepassen' : 'Opnieuw proberen';
        retry.addEventListener('click', () => {
          if (conflict === 'unavailable') return refreshStatusConflict(item);
          statusConflicts.delete(item.id); return saveStatus(item);
        });
        container.append(retry);
        if (conflict === 'latest') {
          const discard = document.createElement('button'); discard.type = 'button'; discard.className = 'btn sm'; discard.textContent = 'Nieuwste status behouden';
          discard.addEventListener('click', () => { drafts.delete(item.id); notices.delete(item.id); statusConflicts.delete(item.id); render(); });
          container.append(discard);
        }
      }
    }
    async function refreshStatusConflict(item) {
      saving.add(item.id); render();
      const finishLoading = window.VsvkLoading.begin();
      try {
        const latest = await request('/api/planning/medewerkers/' + encodeURIComponent(item.id));
        updateEmployee(item, latest); statusConflicts.set(item.id, 'latest');
        notices.set(item.id, 'Gewijzigd door een ander. Huidige status: ' + (latest.actief ? 'actief' : 'inactief') + '. Je keuze is behouden; controleer en pas die zo nodig opnieuw toe.');
      } catch (error) {
        statusConflicts.set(item.id, 'unavailable');
        notices.set(item.id, 'Conflict; ophalen van de nieuwste versie mislukt. Je keuze blijft staan.');
      } finally { saving.delete(item.id); finishLoading(); render(); }
    }
    async function saveStatus(item) {
      const selected = drafts.get(item.id);
      saving.add(item.id); notices.delete(item.id); render();
      try {
        const updated = await request('/api/planning/medewerkers/' + encodeURIComponent(item.id) + '/actief', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': item.eTag }, body: JSON.stringify({ actief: selected }) });
        updateEmployee(item, updated); drafts.delete(item.id);
      } catch (error) {
        if (error.status === 412) {
          statusConflicts.set(item.id, 'unavailable');
          await refreshStatusConflict(item);
        } else notices.set(item.id, 'Opslaan mislukt: ' + error.message);
      } finally { saving.delete(item.id); render(); }
    }
    function updateEmployee(item, updated) {
      Object.assign(item, updated);
      if (current === 'medewerkers') {
        const visible = rows.find(employee => employee.id === item.id);
        if (visible && visible !== item) Object.assign(visible, updated);
      }
    }
    function employeeFields(skills, branches, requiredName = false) {
      const options = entries => entries.map(entry => ({ value: entry.naam, label: entry.naam }));
      return [{ key: 'actief', label: 'Actief', type: 'boolean' }, { key: 'personeelsnummer', label: 'Personeelsnummer' },
        { key: 'naam', label: 'Naam', required: requiredName }, { key: 'functie', label: 'Functie' }, { key: 'telefoon', label: 'Telefoon' }, { key: 'email', label: 'E-mail' },
        { key: 'vestiging', label: 'Vestiging', type: 'select', options: options(branches) }, { key: 'skills', label: 'Vaardigheden & certificaten', type: 'skills', options: options(skills) }];
    }
    function supplierFields(requiredIdentity = false) {
      return [{ key: 'actief', label: 'Actief', type: 'boolean' },
        { key: 'crediteurnummer', label: 'Crediteurnummer', required: requiredIdentity },
        { key: 'bedrijfsnaam', label: 'Bedrijfsnaam', required: true }, { key: 'kvkNummer', label: 'KvK-nummer' },
        { key: 'btwNummer', label: 'Btw-nummer' }, { key: 'website', label: 'Website' },
        { key: 'telefoon', label: 'Telefoon algemeen' }, { key: 'email', label: 'E-mail algemeen' },
        { key: 'straat', label: 'Straat' }, { key: 'huisnummer', label: 'Huisnummer' },
        { key: 'toevoeging', label: 'Toevoeging' }, { key: 'postcode', label: 'Postcode' },
        { key: 'plaats', label: 'Plaats' }, { key: 'land', label: 'Land' },
        { key: 'factuurEmail', label: 'Factuur e-mail' },
        { key: 'afwijkendFactuuradres', label: 'Afwijkend factuuradres', type: 'boolean' },
        { key: 'vasteReferentie', label: 'Vaste referentie / kostenplaats' }, { key: 'iban', label: 'IBAN' },
        { key: 'gRekeningPercentage', label: 'G-rekening (%)', type: 'number' },
        { key: 'facturerenPer', label: 'Factureren per' }, { key: 'btwVerlegd', label: 'Btw verlegd', type: 'boolean' },
        { key: 'mandagenregisterMeesturen', label: 'Mandagenregister meesturen', type: 'boolean' },
        { key: 'opmerkingen', label: 'Opmerkingen' }];
    }
    function ordernummerFields(klanten) {
      return [{ key: 'actief', label: 'Actief', type: 'boolean' }, { key: 'nummer', label: 'Ordernummer', required: true },
        { key: 'klantId', label: 'Klant', type: 'select', numeric: true, required: true, options: klanten.map(k => ({ value: k.id, label: k.naam })) },
        { key: 'projectleider', label: 'Projectleider (keurt goed)' }, { key: 'internNr', label: 'Intern nummer klant' },
        { key: 'opmerking', label: 'Opmerking' }];
    }
    async function openCreate() {
      const list = current;
      if (!['medewerkers', 'klanten', 'materieel', 'artikelen', 'ordernummers', 'tarieven', 'leveranciers', 'materieeltarieven'].includes(list) || !await lijstBewerken(list) || current !== list || currentSection !== 'Lijsten') return;
      const sequence = ++detailNumber;
      stopDetailLoading(); customerRatesDirty = false;
      detailSave.disabled = true; detailSave.onclick = null; detailSave.title = '';
      detail.classList.remove('customer-detail');
      document.querySelector('#detail-title').textContent = definitions[list].singular + ' toevoegen';
      document.querySelector('#detail-subtitle').textContent = definitions[list].title + ' · Nieuw';
      const content = document.querySelector('#detail-body'); content.textContent = 'Gegevens laden…';
      detail.showModal();
      const finishLoading = window.VsvkLoading.begin(); stopDetailLoading = finishLoading;
      try {
        if (list === 'medewerkers') {
          const [skills, branches] = await Promise.all([request('/api/planning/medewerkers/vaardigheden'), request('/api/planning/medewerkers/vestigingen')]);
          if (sequence !== detailNumber || !detail.open) return;
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, method: 'POST',
            endpoint: '/api/planning/medewerkers', request,
            item: { actief: true, personeelsnummer: null, naam: null, functie: null, telefoon: null, email: null, vestiging: null, skills: [] },
            fields: employeeFields(skills, branches, true), isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: () => { detailDraft = null; detail.close(); if (current === list) load(list); } });
        } else if (list === 'klanten') {
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, method: 'POST',
            endpoint: '/api/planning/klanten', request, item: { debiteurnummer: '', bedrijfsnaam: '' },
            fields: [{ key: 'debiteurnummer', label: 'Debiteurnummer', required: true }, { key: 'bedrijfsnaam', label: 'Bedrijfsnaam', required: true }],
            isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: () => { detailDraft = null; detail.close(); if (current === list) load(list); } });
        } else if (list === 'leveranciers') {
          const item = { actief: true, crediteurnummer: '', bedrijfsnaam: '', kvkNummer: null, btwNummer: null,
            website: null, telefoon: null, email: null, straat: null, huisnummer: null, toevoeging: null,
            postcode: null, plaats: null, land: 'Nederland', factuurEmail: null, afwijkendFactuuradres: false,
            vasteReferentie: null, iban: null, gRekeningPercentage: null, facturerenPer: null, btwVerlegd: false,
            mandagenregisterMeesturen: false, opmerkingen: null };
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, method: 'POST',
            endpoint: '/api/planning/leveranciers', request, item, fields: supplierFields(true),
            isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: () => { detailDraft = null; detail.close(); if (current === list) load(list); } });
        } else if (list === 'ordernummers') {
          const klanten = await request('/api/planning/ordernummers/klanten');
          if (sequence !== detailNumber || !detail.open) return;
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, method: 'POST',
            endpoint: '/api/planning/ordernummers', request,
            item: { actief: true, nummer: null, klantId: null, projectleider: null, internNr: null, opmerking: null },
            fields: ordernummerFields(klanten), isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: () => { detailDraft = null; detail.close(); if (current === list) load(list); } });
        } else if (list === 'materieeltarieven') {
          const categorieen = await request('/api/planning/materieel-tarieven/categorieen');
          if (sequence !== detailNumber || !detail.open) return;
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, method: 'POST',
            endpoint: '/api/planning/materieel-tarieven', request,
            item: { actief: true, categorieId: null, omschrijving: '', eenheid: 'uur', prijs: null, code: null, geldigVanaf: null },
            fields: materieelTariefFields(categorieen), isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: () => { detailDraft = null; detail.close(); if (current === list) load(list); } });
        } else if (list === 'tarieven') {
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, method: 'POST',
            endpoint: '/api/planning/tarieven', request, item: { actief: true, functie: '', code: '', prijs: null, eenheid: '', geldigVanaf: null },
            fields: [{ key: 'actief', label: 'Actief', type: 'boolean' }, { key: 'functie', label: 'Functie', required: true }, { key: 'code', label: 'Code', maxLength: 20 },
              { key: 'prijs', label: 'Prijs', type: 'number', required: true }, { key: 'eenheid', label: 'Eenheid', required: true },
              { key: 'geldigVanaf', label: 'Geldig vanaf', type: 'date', required: true }],
            isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: () => { detailDraft = null; detail.close(); if (current === list) load(list); } });
        } else if (list === 'materieel') {
          const references = await request('/api/planning/materieel/referenties');
          if (sequence !== detailNumber || !detail.open) return;
          const options = entries => entries.map(entry => ({ value: entry.id, label: entry.naam }));
          const fields = [{ key: 'actief', label: 'Actief', type: 'boolean' }, { key: 'omschrijving', label: 'Omschrijving', required: true },
            { key: 'materieelCategorieId', label: 'Categorie', type: 'select', options: options(references.categorieen || []) },
            { key: 'materieelGroepId', label: 'Groep', type: 'select', options: options(references.groepen) },
            { key: 'standplaatsId', label: 'Vestiging', type: 'select', options: options(references.vestigingen) },
            { key: 'kenteken', label: 'Kenteken' }, { key: 'merk', label: 'Merk' },
            { key: 'zoeknaam', label: 'Zoeknaam' }, { key: 'serienummer', label: 'Serienummer' }];
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, method: 'POST',
            endpoint: '/api/planning/materieel', request, item: { actief: true, omschrijving: '', materieelCategorieId: null, materieelGroepId: null, standplaatsId: null, kenteken: null, merk: null, zoeknaam: null, serienummer: null },
            fields, isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: () => { detailDraft = null; detail.close(); if (current === list) load(list); } });
        } else {
          const [categories, units] = await Promise.all([request('/api/article-categories'), request('/api/article-units')]);
          if (sequence !== detailNumber || !detail.open) return;
          renderArticleDetail(content, { naam: '', categorieId: '', eenheidId: '', tarief: null, tariefSoort: 'zie_prijs', actief: true }, categories, units, sequence, null);
        }
      } catch (error) {
        if (sequence === detailNumber && detail.open) content.textContent = 'Gegevens ophalen mislukt: ' + error.message;
      } finally { finishLoading(); }
    }
    /* Contract & tarief (medewerker) en Verhuurtarief (materieel): eigen versie, opslaan met If-Match. */
    async function stamSectie(container, soort, id, canEdit) {
      const section = document.createElement('section'); section.className = 'fsec stam';
      const heading = document.createElement('h3'); heading.textContent = soort === 'mw' ? 'Contract & tarief' : 'Verhuurtarief';
      const body = document.createElement('div'); body.className = 'fg'; const status = document.createElement('p'); status.className = 'hint'; status.setAttribute('role', 'status');
      const knop = document.createElement('button'); knop.type = 'button'; knop.className = 'btn sm primary'; knop.textContent = 'Opslaan'; knop.disabled = true; knop.hidden = !canEdit;
      section.append(heading, body, knop, status); container.append(section);
      const url = soort === 'mw' ? '/api/planning/medewerkers/' + encodeURIComponent(id) + '/contract' : '/api/planning/materieel/' + encodeURIComponent(id) + '/prijs';
      const velden = soort === 'mw'
        ? [['contract', 'Contract', 'select', [['loondienst', 'Loondienst'], ['nuluren', 'Nuluren'], ['zzp', 'ZZP']]], ['uurloon', 'Uurloon (€, bruto)', 'number'], ['functieId', 'Standaardfunctie (tarief)', 'select', []]]
        : [['per', 'Verkoop per', 'select', [['uur', 'Uur'], ['dag', 'Dag'], ['week', 'Week']]], ['uurprijs', 'Uurprijs (€)', 'number'], ['dagprijs', 'Dagprijs (€)', 'number'], ['weekprijs', 'Weekprijs (€)', 'number']];
      let basis = null; const inputs = {};
      try {
        const [rec, tarieven] = await Promise.all([request(url), soort === 'mw' ? request('/api/planning/tarieven').catch(() => []) : null]);
        basis = rec;
        if (soort === 'mw') velden[2][3] = [['', '— geen —'], ...(tarieven || []).map(t => [String(t.functieId), t.functie + ' · € ' + Number(t.prijs).toFixed(2).replace('.', ',') + '/' + (t.eenheid || 'uur')])];
      } catch (error) { status.textContent = 'Ophalen mislukt: ' + error.message; return; }
      const waarde = (rec, k) => rec[k] == null ? '' : String(rec[k]);
      for (const [k, label, type, opties] of velden) {
        const veld = document.createElement('label'); veld.className = 'field'; const naam = document.createElement('strong'); naam.textContent = label;
        let input;
        if (type === 'select') { input = document.createElement('select'); for (const [v, l] of opties) { const o = document.createElement('option'); o.value = v; o.textContent = l; input.append(o); } if (k === 'functieId' && basis.functieId != null && !opties.some(([v]) => v === String(basis.functieId))) { const o = document.createElement('option'); o.value = String(basis.functieId); o.textContent = 'Functie ' + basis.functieId; input.append(o); } }
        else { input = document.createElement('input'); input.type = 'number'; input.step = '0.01'; input.min = '0'; }
        input.value = waarde(basis, k); input.disabled = !canEdit; input.setAttribute('aria-label', label);
        input.addEventListener('input', () => { knop.disabled = false; status.textContent = ''; }); input.addEventListener('change', () => { knop.disabled = false; });
        inputs[k] = input; veld.append(naam, input); body.append(veld);
      }
      const lees = () => { const out = {}; for (const [k, , type] of velden) { const v = inputs[k].value; out[k] = type === 'number' ? (v === '' ? null : Number(v)) : k === 'functieId' ? (v === '' ? null : Number(v)) : v; } return out; };
      knop.addEventListener('click', async () => {
        const values = lees(); if (Object.values(values).some(v => typeof v === 'number' && !Number.isFinite(v))) { status.textContent = 'Controleer de bedragen.'; return; }
        knop.disabled = true; status.textContent = 'Opslaan…';
        const headers = { 'Content-Type': 'application/json', ...(basis.version ? { 'If-Match': '"' + basis.version + '"' } : { 'If-None-Match': '*' }) };
        try { basis = await request(url, { method: 'PUT', headers, body: JSON.stringify(values) }); status.textContent = 'Opgeslagen.'; }
        catch (error) {
          if (error.status === 412) {
            try { basis = await request(url); } catch { /* blijft de oude basis */ }
            status.textContent = 'Intussen gewijzigd door een ander. Je invoer staat er nog; klik nogmaals op Opslaan om die toe te passen.'; knop.disabled = false;
          } else { status.textContent = 'Opslaan mislukt: ' + error.message; knop.disabled = false; }
        }
      });
    }
    /* Inhuurmedewerkers van deze leverancier (toevoegen, gegevens, actief) en ZZP'ers met KvK, btw en inkooptarief per functie
       voor de self-bill. Per persoon opslaan met If-Match op de versie van de inhuurmedewerker. */
    async function zzpSectie(container, leverancierId, canEdit, actueel, bestaand, koppel) {
      const section = bestaand || document.createElement('section'); section.className = 'fsec stam zzp'; section.replaceChildren();
      const heading = document.createElement('h3'); heading.textContent = 'Inhuurmedewerkers & ZZP';
      const uitleg = document.createElement('p'); uitleg.className = 'hint'; uitleg.textContent = 'Mensen die via deze leverancier worden ingehuurd. Is iemand ZZP\'er (eigen bedrijf), zet dan ZZP aan en vul KvK-nummer en inkooptarief per functie in: daarmee maakt Werkbonnen › Self-bill ZZP de factuur namens hem of haar.';
      section.append(heading, uitleg); if (!bestaand) container.append(section);
      const opnieuw = () => zzpSectie(container, leverancierId, canEdit, actueel, section, koppel);
      const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
      const veld = (grid, label, input) => { const l = el('label', { className: 'field' }); l.append(el('strong', { textContent: label }), input); grid.append(l); return input; };
      if (canEdit) {
        /* twee manieren om toe te voegen: een gewone inhuurmedewerker, of meteen een ZZP'er (met KvK en btw) */
        const knoppen = el('div', { className: 'row' });
        const plusIh = el('button', { type: 'button', className: 'btn sm', textContent: '+ Inhuurmedewerker' });
        const plusZzp = el('button', { type: 'button', className: 'btn sm', textContent: '+ ZZP\'er' });
        knoppen.append(plusIh, plusZzp); section.append(knoppen);
        const nieuw = zzp => {
          knoppen.hidden = true;
          const form = el('div', { className: 'zzpkaart' }), grid = el('div', { className: 'fg' });
          form.append(el('b', { textContent: zzp ? 'Nieuwe ZZP\'er' : 'Nieuwe inhuurmedewerker' }));
          const naam = veld(grid, 'Naam *', el('input', { maxLength: 255 })), functie = veld(grid, 'Functie', el('input', { maxLength: 200 }));
          const tel = veld(grid, 'Telefoon', el('input', { maxLength: 50, type: 'tel' })), mail = veld(grid, 'E-mail', el('input', { maxLength: 255, type: 'email' }));
          const uit = veld(grid, 'Uit dienst per', el('input', { type: 'date' }));
          let kvk = null, btw = null, regel = null;
          if (zzp) {
            kvk = veld(grid, 'KvK-nummer *', el('input', { maxLength: 20, inputMode: 'numeric' }));
            btw = veld(grid, 'Btw-nummer', el('input', { maxLength: 30 }));
            regel = el('select'); [['21', 'Btw 21%'], ['verlegd', 'Btw verlegd'], ['geen', 'Geen btw (KOR)']].forEach(([w, t]) => regel.append(el('option', { value: w, textContent: t }))); veld(grid, 'Btw op de self-bill', regel);
          }
          const rij = el('div', { className: 'row' }), ok = el('button', { type: 'button', className: 'btn sm primary', textContent: 'Toevoegen' }), weg = el('button', { type: 'button', className: 'btn sm ghost', textContent: 'Annuleren' }), st = el('span', { className: 'hint' });
          st.setAttribute('role', 'status'); rij.append(ok, weg, st);
          form.append(grid); if (zzp) form.append(el('p', { className: 'hint', textContent: 'Na toevoegen vul je bij deze ZZP\'er het inkooptarief per functie in (+ Tarief).' })); form.append(rij);
          knoppen.after(form); naam.focus();
          weg.addEventListener('click', () => { form.remove(); knoppen.hidden = false; });
          ok.addEventListener('click', async () => {
            if (!naam.value.trim()) { st.textContent = 'Vul de naam in.'; return; }
            if (zzp && !kvk.value.trim()) { st.textContent = 'Een ZZP\'er heeft een KvK-nummer nodig.'; return; }
            ok.disabled = true; st.textContent = 'Toevoegen…';
            try {
              const nieuwRec = await request('/api/planning/inhuurmedewerkers', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ leverancierId: Number(leverancierId), naam: naam.value.trim(), functie: functie.value.trim() || null, telefoon: tel.value.trim() || null, email: mail.value.trim() || null, actief: true, uitDienstPer: uit.value || null }) });
              if (zzp) await request('/api/planning/inhuurmedewerkers/' + encodeURIComponent(nieuwRec.id) + '/zzp', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + nieuwRec.version + '"' },
                body: JSON.stringify({ zzp: true, kvk: kvk.value.trim(), btwNummer: btw.value.trim() || null, sbBtw: regel.value, tarieven: [] }) });
              await opnieuw();
            } catch (error) { st.textContent = 'Toevoegen mislukt: ' + error.message; ok.disabled = false; }
          });
        };
        plusIh.addEventListener('click', () => nieuw(false));
        plusZzp.addEventListener('click', () => nieuw(true));
      }
      let lijst, functies;
      try { [lijst, functies] = await Promise.all([request('/api/planning/inhuurmedewerkers'), request('/api/planning/tarieven').catch(() => [])]); }
      catch (error) { section.append(el('p', { className: 'hint', textContent: 'Inhuurmedewerkers ophalen mislukt: ' + error.message })); return; }
      if (!actueel()) return;
      const eigen = (lijst || []).filter(x => String(x.leverancierId) === String(leverancierId)).sort((x, y) => (y.actief === false ? -1 : 0) - (x.actief === false ? -1 : 0) || String(x.naam).localeCompare(String(y.naam), 'nl'));
      if (!eigen.length) { section.append(el('p', { className: 'hint', textContent: 'Nog geen inhuurmedewerkers bij deze leverancier.' + (canEdit ? ' Voeg ze toe met + Inhuurmedewerker of + ZZP\'er.' : '') })); return; }
      const opties = [...new Map((functies || []).map(t => [String(t.functieId), t.functie])).entries()];
      for (const persoon of eigen) {
        const kaart = el('div', { className: 'zzpkaart' + (persoon.actief === false ? ' off' : '') }); section.append(kaart);
        let basis, stam = persoon;
        try { basis = await request('/api/planning/inhuurmedewerkers/' + encodeURIComponent(persoon.id) + '/zzp'); }
        catch (error) { kaart.textContent = persoon.naam + ': ophalen mislukt (' + error.message + ')'; continue; }
        const teken = (rec, behoud) => {
          kaart.replaceChildren(); kaart.classList.toggle('off', stam.actief === false);
          const v = behoud || { naam: stam.naam || '', functie: stam.functie || '', telefoon: stam.telefoon || '', email: stam.email || '', actief: stam.actief !== false, uitDienstPer: stam.uitDienstPer || '',
            zzp: rec.zzp, kvk: rec.kvk || '', btwNummer: rec.btwNummer || '', sbBtw: rec.sbBtw || '21', kmTarief: rec.kmTarief == null ? '' : String(rec.kmTarief), tarieven: (rec.tarieven || []).map(t => ({ functieId: String(t.functieId), prijs: String(t.prijs) })) };
          const kop = el('div', { className: 'zzpkop' });
          const titel = el('b', { textContent: v.naam || 'Inhuurmedewerker' });
          const knoppen = el('span', { className: 'row' });
          const act = el('button', { type: 'button', className: 'vsvk-switch' + (v.actief ? ' on' : ''), disabled: !canEdit }); act.setAttribute('role', 'switch'); act.setAttribute('aria-checked', String(v.actief)); act.setAttribute('aria-label', 'Actief');
          const actL = el('label', { className: 'swl' }); actL.append(act, document.createTextNode(' Actief'));
          const cb = el('input', { type: 'checkbox', checked: !!v.zzp, disabled: !canEdit }); cb.style.width = 'auto';
          const sw = el('label', { className: 'swl' }); sw.append(cb, document.createTextNode(' ZZP\'er'));
          knoppen.append(actL, sw); kop.append(titel, knoppen); kaart.append(kop);
          const g1 = el('div', { className: 'fg' });
          const naam = veld(g1, 'Naam *', el('input', { value: v.naam, maxLength: 255, disabled: !canEdit })), functie = veld(g1, 'Functie', el('input', { value: v.functie, maxLength: 200, disabled: !canEdit }));
          const tel = veld(g1, 'Telefoon', el('input', { value: v.telefoon, maxLength: 50, type: 'tel', disabled: !canEdit })), mail = veld(g1, 'E-mail', el('input', { value: v.email, maxLength: 255, type: 'email', disabled: !canEdit }));
          const uit = veld(g1, 'Uit dienst per', el('input', { value: v.uitDienstPer, type: 'date', disabled: !canEdit, title: 'Vanaf deze datum is de inhuurmedewerker automatisch inactief' }));
          kaart.append(g1);
          const zzpDeel = el('div', { className: 'zzpdeel' }); zzpDeel.hidden = !v.zzp; kaart.append(zzpDeel);
          const grid = el('div', { className: 'fg' });
          const kvk = veld(grid, 'KvK-nummer *', el('input', { value: v.kvk, maxLength: 20, disabled: !canEdit }));
          const btw = veld(grid, 'Btw-nummer', el('input', { value: v.btwNummer, maxLength: 30, disabled: !canEdit }));
          const regel = el('select', { disabled: !canEdit }); [['21', 'Btw 21%'], ['verlegd', 'Btw verlegd'], ['geen', 'Geen btw (KOR)']].forEach(([w, t]) => regel.append(el('option', { value: w, textContent: t }))); regel.value = v.sbBtw; veld(grid, 'Btw op de self-bill', regel);
          const km = veld(grid, 'Vergoeding eigen vervoer (€/km)', el('input', { value: v.kmTarief, type: 'number', step: '0.01', min: '0', max: '10', disabled: !canEdit, title: 'Wat deze ZZP\'er per gereden kilometer rekent; komt op de self-bill' }));
          zzpDeel.append(grid);
          const tabel = el('table', { className: 'list' }); tabel.innerHTML = '<thead><tr><th>Functie</th><th>Inkooptarief (€/uur)</th><th></th></tr></thead>';
          const body = el('tbody'); tabel.append(body); zzpDeel.append(tabel);
          const regels = v.tarieven.map(t => ({ ...t }));
          const rij = el('div', { className: 'row' });
          const plus = el('button', { type: 'button', className: 'btn sm', textContent: '+ Tarief', hidden: !canEdit });
          const opslaan = el('button', { type: 'button', className: 'btn sm primary', textContent: 'Inhuurmedewerker opslaan', disabled: !behoud, hidden: !canEdit });
          const status = el('span', { className: 'hint' }); status.setAttribute('role', 'status');
          const klaar = () => { opslaan.disabled = false; if (!behoud) status.textContent = ''; koppel?.wijzig(); };
          const tekenRegels = () => {
            body.replaceChildren();
            regels.forEach((t, i) => {
              const tr = el('tr'), sel = el('select', { disabled: !canEdit }); sel.setAttribute('aria-label', 'Functie');
              [['', '— functie —'], ...opties].forEach(([w, n]) => sel.append(el('option', { value: w, textContent: n }))); sel.value = t.functieId;
              sel.addEventListener('change', () => { t.functieId = sel.value; klaar(); });
              const prijs = el('input', { type: 'number', step: '0.01', min: '0', value: t.prijs, disabled: !canEdit }); prijs.setAttribute('aria-label', 'Inkooptarief');
              prijs.addEventListener('input', () => { t.prijs = prijs.value; klaar(); });
              const weg = el('button', { type: 'button', className: 'btn ghost sm', textContent: '✕', hidden: !canEdit }); weg.setAttribute('aria-label', 'Tarief weghalen');
              weg.addEventListener('click', () => { regels.splice(i, 1); tekenRegels(); klaar(); });
              const td = x => { const c = el('td'); c.append(x); return c; };
              tr.append(td(sel), td(prijs), td(weg)); body.append(tr);
            });
          };
          tekenRegels();
          zzpDeel.append(plus);
          rij.append(opslaan, status); kaart.append(rij);
          if (behoud) status.textContent = 'Intussen gewijzigd door een ander. Je invoer staat er nog; klik op Opslaan om die toe te passen.';
          plus.addEventListener('click', () => { regels.push({ functieId: '', prijs: '' }); tekenRegels(); klaar(); });
          act.addEventListener('click', () => { const aan = act.getAttribute('aria-checked') !== 'true'; act.setAttribute('aria-checked', String(aan)); act.classList.toggle('on', aan); klaar(); });
          cb.addEventListener('change', () => { zzpDeel.hidden = !cb.checked; klaar(); });
          [naam, functie, tel, mail, uit, kvk, btw, regel, km].forEach(x => { x.addEventListener('input', klaar); x.addEventListener('change', klaar); });
          const bewaar = async () => {
            const invoer = { naam: naam.value.trim(), functie: functie.value.trim(), telefoon: tel.value.trim(), email: mail.value.trim(), actief: act.getAttribute('aria-checked') === 'true', uitDienstPer: uit.value,
              zzp: cb.checked, kvk: kvk.value.trim(), btwNummer: btw.value.trim(), sbBtw: regel.value, kmTarief: km.value.trim(), tarieven: regels.filter(t => t.functieId).map(t => ({ ...t })) };
            if (!invoer.naam) { status.textContent = 'Vul de naam in.'; return false; }
            if (invoer.zzp && !invoer.kvk) { status.textContent = 'Een ZZP\'er heeft een KvK-nummer nodig.'; return false; }
            if (invoer.tarieven.some(t => t.prijs === '' || !(Number(t.prijs) >= 0))) { status.textContent = 'Controleer de tarieven.'; return false; }
            if (new Set(invoer.tarieven.map(t => t.functieId)).size !== invoer.tarieven.length) { status.textContent = 'Elke functie maar één keer.'; return false; }
            opslaan.disabled = true; status.textContent = 'Opslaan…';
            const url = '/api/planning/inhuurmedewerkers/' + encodeURIComponent(persoon.id);
            try {
              let versie = basis.version;
              const stamGewijzigd = invoer.naam !== (stam.naam || '') || invoer.functie !== (stam.functie || '') || invoer.telefoon !== (stam.telefoon || '') || invoer.email !== (stam.email || '') || invoer.actief !== (stam.actief !== false) || invoer.uitDienstPer !== (stam.uitDienstPer || '');
              if (stamGewijzigd) {
                stam = await request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + versie + '"' },
                  body: JSON.stringify({ leverancierId: Number(leverancierId), naam: invoer.naam, functie: invoer.functie || null, telefoon: invoer.telefoon || null, email: invoer.email || null, actief: invoer.actief, uitDienstPer: invoer.uitDienstPer || null }) });
                versie = stam.version;
              }
              basis = await request(url + '/zzp', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': '"' + versie + '"' },
                body: JSON.stringify({ zzp: invoer.zzp, kvk: invoer.kvk || null, btwNummer: invoer.btwNummer || null, sbBtw: invoer.sbBtw, kmTarief: invoer.kmTarief === '' ? null : Number(invoer.kmTarief), tarieven: invoer.tarieven.map(t => ({ functieId: Number(t.functieId), prijs: Number(t.prijs) })) }) });
              stam = { ...stam, version: basis.version };
              teken(basis); kaart.querySelector('[role=status]').textContent = 'Opgeslagen.'; koppel?.wijzig(); return true;
            } catch (error) {
              if (error.status === 412) {
                try { const [l, z] = await Promise.all([request('/api/planning/inhuurmedewerkers'), request(url + '/zzp')]); stam = (l || []).find(x => x.id === persoon.id) || stam; basis = z; } catch { /* oude stand */ }
                teken(basis, invoer); return false;
              } else { status.textContent = 'Opslaan mislukt: ' + error.message; opslaan.disabled = false; return false; }
            }
          };
          opslaan.addEventListener('click', bewaar);
          if (koppel) koppel.kaarten.set(persoon.id, { dirty: () => !opslaan.disabled && !opslaan.hidden && kaart.isConnected, bewaar });
        };
        teken(basis);
      }
    }
    function addDetailSection(container, title, text) {
      const section = document.createElement('section'); section.className = 'fsec'; const heading = document.createElement('h3'); heading.textContent = title; const paragraph = document.createElement('p'); paragraph.className = 'hint'; paragraph.textContent = text; section.append(heading, paragraph); container.append(section);
    }
    function renderListFields(content, definition, item) {
      const fields = document.createElement('div'); fields.className = 'fg';
      for (const [label, field] of definition.columns) {
        if (field === 'skills') continue;
        const block = document.createElement('div'); block.className = 'field'; const name = document.createElement('strong'); name.textContent = label; block.append(name, fieldValue(item, field, label)); fields.append(block);
      }
      content.append(fields);
    }
    async function openDetail(list, item) {
      const definition = definitions[list];
      const sequence = ++detailNumber;
      stopDetailLoading();
      customerRatesDirty = false;
      detailSave.disabled = true; detailSave.onclick = null; detailSave.title = '';
      if (list === 'klanten') detail.classList.add('customer-detail'); else detail.classList.remove('customer-detail');
      document.querySelector('#detail-title').textContent = item.bedrijfsnaam || item.naam || item.omschrijving || definition.singular;
      document.querySelector('#detail-subtitle').textContent = definition.title + ' · Alleen bekijken';
      const content = document.querySelector('#detail-body'); content.replaceChildren();
      if (list === 'klanten') {
        content.textContent = 'Klantgegevens laden…';
        detail.showModal();
        const finishLoading = window.VsvkLoading.begin();
        stopDetailLoading = finishLoading;
        try {
          const [customer, canEdit] = await Promise.all([request('/api/planning/klanten/' + encodeURIComponent(item.id)), lijstBewerken('klanten')]);
          if (sequence !== detailNumber || !detail.open) return;
          document.querySelector('#detail-subtitle').textContent = (customer.debiteurnummer ? 'Debiteur ' + customer.debiteurnummer + ' · ' : '') + (canEdit ? 'Klantgegevens wijzigen' : 'Klantgegevens alleen bekijken');
          const rates = renderCustomerDetail(content, customer, canEdit, sequence, item);
          await loadCustomerRates(rates, customer.id, sequence);
        } catch (error) {
          if (sequence !== detailNumber || !detail.open) return;
          if (error.status === 403) {
            content.replaceChildren();
            renderListFields(content, definition, item);
            addDetailSection(content, 'Aanvullende gegevens', 'Geen toegang tot aanvullende gegevens.');
          } else content.textContent = 'Klantgegevens ophalen mislukt: ' + error.message;
        } finally {
          finishLoading();
        }
        return;
      }
      if (list === 'leveranciers') {
        content.textContent = 'Leveranciersgegevens laden…';
        detail.showModal();
        const finishLoading = window.VsvkLoading.begin(); stopDetailLoading = finishLoading;
        try {
          const [supplier, canEdit] = await Promise.all([
            request('/api/planning/leveranciers/' + encodeURIComponent(item.id)), lijstBewerken('leveranciers')
          ]);
          if (sequence !== detailNumber || !detail.open) return;
          document.querySelector('#detail-subtitle').textContent = 'Leveranciersgegevens ' + (canEdit ? 'wijzigen' : 'alleen bekijken');
          const fields = supplierFields(true);
          if (canEdit) {
            detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave,
              endpoint: '/api/planning/leveranciers/' + encodeURIComponent(item.id),
              readEndpoint: '/api/planning/leveranciers/' + encodeURIComponent(item.id),
              request, item: supplier, fields, isCurrent: () => sequence === detailNumber && detail.open,
              onSaved: saved => {
                Object.assign(item, { actief: saved.actief, crediteurnummer: saved.crediteurnummer,
                  bedrijfsnaam: saved.bedrijfsnaam, telefoon: saved.telefoon, plaats: saved.plaats });
                render();
              } });
          } else {
            const grid = document.createElement('div'); grid.className = 'fg';
            for (const field of fields) {
              const block = document.createElement('div'); block.className = 'field';
              const name = document.createElement('strong'); name.textContent = field.label;
              block.append(name, fieldValue(supplier, field.key, field.label)); grid.append(block);
            }
            content.replaceChildren(grid);
          }
          /* de onderste Opslaan bewaart ook de gewijzigde inhuurkaarten (anders blijft hij uit als je alleen daar iets wijzigt) */
          const kaarten = new Map();
          if (detailDraft) detailDraft.extra = { dirty: () => [...kaarten.values()].some(k => k.dirty()),
            save: async () => { for (const k of [...kaarten.values()]) if (k.dirty() && !await k.bewaar()) throw new Error('controleer de gegevens van de inhuurmedewerker'); } };
          await zzpSectie(content, item.id, canEdit, () => sequence === detailNumber && detail.open, undefined, { kaarten, wijzig: () => detailDraft?.refresh?.() });
        } catch (error) {
          if (sequence === detailNumber && detail.open) {
            if (error.status === 403) {
              content.replaceChildren();
              renderListFields(content, definition, item);
              addDetailSection(content, 'Aanvullende gegevens', 'Geen toegang tot aanvullende gegevens.');
            } else content.textContent = 'Leveranciersgegevens ophalen mislukt: ' + error.message;
          }
        } finally { finishLoading(); }
        return;
      }
      if (list === 'materieeltarieven') {
        content.textContent = 'Tariefafspraak laden…';
        detail.showModal();
        const finishLoading = window.VsvkLoading.begin(); stopDetailLoading = finishLoading;
        try {
          const url = '/api/planning/materieel-tarieven/' + encodeURIComponent(item.id);
          const [afspraak, canEdit, categorieen] = await Promise.all([request(url), lijstBewerken('materieeltarieven'), request('/api/planning/materieel-tarieven/categorieen')]);
          if (sequence !== detailNumber || !detail.open) return;
          document.querySelector('#detail-title').textContent = afspraak.omschrijving + ' per ' + afspraak.eenheid;
          document.querySelector('#detail-subtitle').textContent = 'Materieeltarief · ' + (afspraak.categorie || '') + ' · ' + (canEdit ? 'wijzigen (geldt voor alle gekoppelde stukken)' : 'bekijken');
          const fields = materieelTariefFields(categorieen);
          if (canEdit) {
            detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, endpoint: url, readEndpoint: url, request, item: afspraak, fields,
              isCurrent: () => sequence === detailNumber && detail.open,
              onSaved: saved => { Object.assign(item, saved, { categorie: (categorieen.find(c => c.id === saved.categorieId) || {}).naam || item.categorie }); render(); } });
          } else {
            const grid = document.createElement('div'); grid.className = 'fg';
            for (const field of fields) {
              const block = document.createElement('div'); block.className = 'field';
              const name = document.createElement('strong'); name.textContent = field.label;
              block.append(name, field.key === 'categorieId' ? Object.assign(document.createElement('span'), { textContent: afspraak.categorie || '—' }) : fieldValue(afspraak, field.key, field.label)); grid.append(block);
            }
            content.replaceChildren(grid);
          }
          await window.VsvkMaterieelTarieven?.gekoppeld(content, { request, tariefId: item.id });
        } catch (error) {
          if (sequence === detailNumber && detail.open) content.textContent = 'Gegevens ophalen mislukt: ' + error.message;
        } finally { finishLoading(); }
        return;
      }
      if (list === 'ordernummers') {
        content.textContent = 'Ordernummer laden…';
        detail.showModal();
        const finishLoading = window.VsvkLoading.begin(); stopDetailLoading = finishLoading;
        try {
          const url = '/api/planning/ordernummers/' + encodeURIComponent(item.id);
          const [order, canEdit, klanten] = await Promise.all([request(url), lijstBewerken('ordernummers'), request('/api/planning/ordernummers/klanten')]);
          if (sequence !== detailNumber || !detail.open) return;
          document.querySelector('#detail-title').textContent = 'Ordernummer ' + order.nummer;
          document.querySelector('#detail-subtitle').textContent = order.klant + ' · ' + (order.werkopdrachten ? order.werkopdrachten + ' werkopdracht' + (order.werkopdrachten === 1 ? '' : 'en') : 'nog geen werkopdrachten') + ' · ' + (canEdit ? 'wijzigen' : 'alleen bekijken');
          const fields = ordernummerFields(klanten);
          if (canEdit) {
            detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, endpoint: url, readEndpoint: url, request, item: order, fields,
              isCurrent: () => sequence === detailNumber && detail.open,
              onSaved: saved => { Object.assign(item, saved); render(); } });
          } else {
            const grid = document.createElement('div'); grid.className = 'fg';
            for (const field of fields) {
              const block = document.createElement('div'); block.className = 'field';
              const name = document.createElement('strong'); name.textContent = field.label;
              block.append(name, field.key === 'klantId' ? Object.assign(document.createElement('span'), { textContent: order.klant }) : fieldValue(order, field.key, field.label)); grid.append(block);
            }
            content.replaceChildren(grid);
          }
        } catch (error) {
          if (sequence === detailNumber && detail.open) content.textContent = 'Ordernummer ophalen mislukt: ' + error.message;
        } finally { finishLoading(); }
        return;
      }
      if (list === 'artikelen' && await lijstBewerken('artikelen')) {
        if (sequence !== detailNumber) return;
        detail.showModal();
        content.textContent = 'Materiaalgegevens laden…';
        const finishLoading = window.VsvkLoading.begin();
        stopDetailLoading = finishLoading;
        try {
          const [article, categories, units] = await Promise.all([
            request('/api/articles/' + encodeURIComponent(item.id)), request('/api/article-categories'), request('/api/article-units')
          ]);
          if (sequence !== detailNumber || !detail.open) return;
          document.querySelector('#detail-subtitle').textContent = 'Materiaalgegevens wijzigen';
          renderArticleDetail(content, article, categories, units, sequence, item);
        } catch (error) {
          if (sequence === detailNumber && detail.open) content.textContent = 'Materiaalgegevens ophalen mislukt: ' + error.message;
        } finally { finishLoading(); }
        return;
      }
      if (['medewerkers', 'materieel', 'tarieven'].includes(list) && await lijstBewerken(list)) {
        if (sequence !== detailNumber) return;
        detail.showModal(); content.textContent = 'Gegevens laden…';
        const finishLoading = window.VsvkLoading.begin(); stopDetailLoading = finishLoading;
        try {
          let endpoint; let readEndpoint; let fields; let record; let references;
          const options = entries => entries.map(entry => ({ value: entry.id ?? entry.naam, label: entry.naam }));
          if (list === 'medewerkers') {
            readEndpoint = '/api/planning/medewerkers/' + encodeURIComponent(item.id);
            endpoint = readEndpoint + '/gegevens';
            const [employee, skills, branches] = await Promise.all([request(readEndpoint), request('/api/planning/medewerkers/vaardigheden'), request('/api/planning/medewerkers/vestigingen')]);
            record = employee;
            fields = employeeFields(skills, branches);
          } else if (list === 'materieel') {
            endpoint = '/api/planning/materieel/' + encodeURIComponent(item.id); readEndpoint = endpoint;
            [record, references] = await Promise.all([request(endpoint), request('/api/planning/materieel/referenties')]);
            fields = [{ key: 'actief', label: 'Actief', type: 'boolean' }, { key: 'omschrijving', label: 'Omschrijving' }, { key: 'materieelCategorieId', label: 'Categorie', type: 'select', options: options(references.categorieen || []) },
              { key: 'materieelGroepId', label: 'Groep', type: 'select', options: options(references.groepen) },
              { key: 'standplaatsId', label: 'Vestiging', type: 'select', options: options(references.vestigingen) }, { key: 'kenteken', label: 'Kenteken' },
              { key: 'merk', label: 'Merk' }, { key: 'zoeknaam', label: 'Zoeknaam' }, { key: 'serienummer', label: 'Serienummer' }];
          } else {
            endpoint = '/api/planning/tarieven/' + encodeURIComponent(item.standaardTariefId) + '/detail'; readEndpoint = endpoint;
            record = await request(endpoint);
            fields = [{ key: 'actief', label: 'Actief', type: 'boolean' }, { key: 'functie', label: 'Functie', required: true }, { key: 'code', label: 'Code', maxLength: 20 },
              { key: 'prijs', label: 'Prijs', type: 'number', required: true }, { key: 'eenheid', label: 'Eenheid', required: true },
              { key: 'geldigVanaf', label: 'Geldig vanaf', type: 'date', required: true }];
          }
          if (sequence !== detailNumber || !detail.open) return;
          document.querySelector('#detail-subtitle').textContent = definition.title + ' · Wijzigen';
          detailDraft = window.VsvkPlanningEditor.create({ content, saveButton: detailSave, endpoint, readEndpoint, request, item: record, fields,
            isCurrent: () => sequence === detailNumber && detail.open,
            onSaved: saved => {
              if (list === 'medewerkers') updateEmployee(item, saved);
              else if (list === 'materieel') {
                Object.assign(item, saved);
                item.materieelgroep = references.groepen.find(group => group.id === saved.materieelGroepId)?.naam || null;
                item.materieelcategorie = (references.categorieen || []).find(category => category.id === saved.materieelCategorieId)?.naam || null;
                item.standplaats = references.vestigingen.find(branch => branch.id === saved.standplaatsId)?.naam || null;
              } else Object.assign(item, { functie: saved.functie, code: saved.code, actief: saved.actief, prijs: saved.prijs, eenheid: saved.eenheid, geldigVanaf: saved.geldigVanaf });
              render();
            }
          });
          if (list === 'medewerkers') {
            await stamSectie(content, 'mw', item.id, true);
            addDetailSection(content, 'Afwezigheid', 'Nog niet beschikbaar.');
            addDetailSection(content, 'Komende inzet', 'Nog niet beschikbaar.');
          } else if (list === 'materieel') {
            await window.VsvkMaterieelTarieven?.sectie(content, { request, materieelId: item.id, canEdit: true });
            addDetailSection(content, 'Niet beschikbaar en komende inzet', 'Nog niet beschikbaar.');
          }
        } catch (error) {
          if (sequence === detailNumber && detail.open) content.textContent = 'Gegevens ophalen mislukt: ' + error.message;
        } finally { finishLoading(); }
        return;
      }
      if (sequence !== detailNumber) return;
      renderListFields(content, definition, item);
      if (list === 'medewerkers') {
        addDetailSection(content, 'Vaardigheden & certificaten', displayValue(item, 'skills') || 'Geen vaardigheden geregistreerd.');
        stamSectie(content, 'mw', item.id, false);
        addDetailSection(content, 'Afwezigheid', 'Nog niet beschikbaar.');
        addDetailSection(content, 'Komende inzet', 'Nog niet beschikbaar.');
      }
      if (list === 'materieel') {
        window.VsvkMaterieelTarieven?.sectie(content, { request, materieelId: item.id, canEdit: false });
        addDetailSection(content, 'Niet beschikbaar en komende inzet', 'Nog niet beschikbaar.');
      }
      detail.showModal();
    }
    function renderArticleDetail(content, article, categories, units, sequence, item) {
      content.replaceChildren();
      const state = { baseline: article, dirty: false, saving: false, conflict: null };
      detailDraft = state;
      const fields = document.createElement('div'); fields.className = 'fg';
      const controls = {};
      const optionIds = {};
      function input(key, label, value, options) {
        const block = document.createElement('label'); block.className = 'field';
        const title = document.createElement('strong'); title.textContent = label;
        const control = document.createElement(options ? 'select' : 'input');
        control.setAttribute('aria-label', label);
        if (options) {
          const selectable = options.filter(option => option.actief !== false || option.id === value);
          const available = selectable.some(option => option.id === value) ? selectable : [{ id: value, naam: value ? article[key === 'categorieId' ? 'categorie' : 'eenheid'] : '—' }, ...selectable];
          optionIds[key] = new Set(available.map(entry => entry.id));
          for (const entry of available) { const option = document.createElement('option'); option.value = entry.id; option.textContent = entry.naam; control.append(option); }
        } else control.type = 'text';
        control.value = value ?? '';
        control.addEventListener('input', updateState); control.addEventListener('change', updateState);
        controls[key] = control; block.append(title, control); fields.append(block);
      }
      input('naam', 'Omschrijving', article.naam);
      input('categorieId', 'Categorie', article.categorieId, categories);
      input('eenheidId', 'Eenheid', article.eenheidId, units);
      input('tarief', 'Prijs', article.tarief == null ? '' : String(article.tarief));
      const activeLabel = document.createElement('label'); activeLabel.className = 'field';
      const activeTitle = document.createElement('strong'); activeTitle.textContent = 'Actief';
      const active = switchControl(article.actief, 'Actief');
      let activeValue = article.actief;
      active.addEventListener('click', () => { activeValue = !activeValue; active.setAttribute('aria-checked', String(activeValue)); updateState(); });
      activeLabel.append(activeTitle, active); fields.append(activeLabel);
      const status = document.createElement('p'); status.className = 'hint'; status.setAttribute('role', 'status');
      const conflict = document.createElement('div'); conflict.className = 'customer-rate-conflicts';
      const save = detailSave;
      content.append(fields, status, conflict);
      function values() {
        const price = controls.tarief.value.trim().replace(',', '.');
        return { naam: controls.naam.value.trim(), categorieId: controls.categorieId.value, eenheidId: controls.eenheidId.value,
          tariefSoort: price === '' ? 'zie_prijs' : 'vast', tarief: price === '' ? null : Number(price), actief: activeValue };
      }
      function comparable(value) { return JSON.stringify([value.naam, value.categorieId, value.eenheidId, value.tariefSoort, value.tarief, value.actief]); }
      function updateState() {
        state.dirty = comparable(values()) !== comparable(state.baseline);
        save.disabled = !state.dirty || state.saving || !!state.conflict;
        for (const control of Object.values(controls)) control.disabled = state.saving;
        active.disabled = state.saving;
      }
      async function showConflict() {
        try {
          const latest = await request('/api/articles/' + encodeURIComponent(article.id));
          if (sequence !== detailNumber || !detail.open) return;
          state.conflict = latest;
          conflict.replaceChildren();
          const description = document.createElement('p'); description.className = 'hint';
          description.textContent = 'Nieuwste gegevens: ' + latest.naam + ' · ' + latest.categorie + ' · ' + latest.eenheid + ' · ' + (latest.tarief ?? 'Zie prijs') + ' · ' + (latest.actief ? 'Actief' : 'Inactief') + '. Je invoer blijft staan.';
          const reapply = document.createElement('button'); reapply.type = 'button'; reapply.className = 'btn sm'; reapply.textContent = 'Mijn wijzigingen opnieuw toepassen';
          reapply.addEventListener('click', () => {
            const previous = state.baseline;
            for (const key of ['naam', 'categorieId', 'eenheidId']) {
              if (controls[key].value !== String(previous[key] ?? '')) continue;
              if (optionIds[key] && !optionIds[key].has(latest[key])) {
                const option = document.createElement('option'); option.value = latest[key]; option.textContent = latest[key === 'categorieId' ? 'categorie' : 'eenheid']; controls[key].append(option); optionIds[key].add(latest[key]);
              }
              controls[key].value = latest[key];
            }
            if (values().tarief === previous.tarief && values().tariefSoort === previous.tariefSoort) controls.tarief.value = latest.tarief == null ? '' : String(latest.tarief);
            if (activeValue === previous.actief) { activeValue = latest.actief; active.setAttribute('aria-checked', String(activeValue)); }
            state.baseline = latest; state.conflict = null; conflict.replaceChildren(); status.textContent = 'Controleer je wijzigingen en sla opnieuw op.'; updateState();
          });
          conflict.append(description, reapply);
        } catch (error) {
          if (sequence !== detailNumber || !detail.open) return;
          state.conflict = { unavailable: true };
          conflict.replaceChildren();
          const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn sm'; retry.textContent = 'Nieuwste gegevens ophalen'; retry.addEventListener('click', showConflict); conflict.append(retry);
          status.textContent = 'Nieuwste gegevens ophalen mislukt. Je invoer blijft behouden.';
        }
        updateState();
      }
      save.onclick = async () => {
        const data = values();
        const price = controls.tarief.value.trim().replace(',', '.');
        if (!data.naam || data.naam.length > 200 || !data.categorieId || !data.eenheidId || (price && (!/^\d+(?:\.\d{1,4})?$/.test(price) || data.tarief > 9999999999.9999))) {
          status.textContent = 'Vul een omschrijving, categorie, eenheid en een geldig tarief met maximaal vier decimalen in.'; return;
        }
        state.saving = true; status.textContent = ''; updateState();
        const finishLoading = window.VsvkLoading.begin();
        try {
          const headers = { 'Content-Type': 'application/json' };
          if (item) headers['If-Match'] = state.baseline.eTag;
          const saved = await request(item ? '/api/articles/' + encodeURIComponent(article.id) : '/api/articles', { method: item ? 'PUT' : 'POST', headers, body: JSON.stringify(data) });
          if (sequence !== detailNumber || !detail.open) return;
          if (!item) { detailDraft = null; detail.close(); if (current === 'artikelen') load('artikelen'); return; }
          state.baseline = saved; Object.assign(item, saved); status.textContent = 'Materiaal opgeslagen.'; render();
        } catch (error) {
          if (sequence !== detailNumber || !detail.open) return;
          if (error.status === 412) { state.conflict = { unavailable: true }; status.textContent = 'Het materiaal is door iemand anders gewijzigd.'; await showConflict(); }
          else status.textContent = 'Opslaan mislukt: ' + error.message;
        } finally { state.saving = false; finishLoading(); if (sequence === detailNumber && detail.open) updateState(); }
      };
      updateState();
    }
    function renderCustomerDetail(content, customer, canEdit, sequence, item) {
      content.replaceChildren();
      const customerSave = detailSave;
      customerSave.disabled = true; customerSave.onclick = null;
      customerSave.title = canEdit ? '' : 'Alleen bekijken';
      const copy = value => JSON.parse(JSON.stringify(value));
      const state = { baseline: copy(customer), draft: copy(customer), dirty: false, saving: false, conflict: null };
      if (canEdit) detailDraft = state;
      state.draft.facturatie ||= {};
      state.draft.contactpersonen ||= [];
      const billing = state.draft.facturatie;
      const fields = {};
      const fieldNames = { 'Bedrijfsnaam *': 'bedrijfsnaam', 'Debiteurnummer': 'debiteurnummer', 'KvK-nummer': 'kvkNummer', 'Btw-nummer': 'facturatie.btwNummer', 'Website': 'website', 'Telefoon algemeen': 'telefoon', 'E-mail algemeen': 'email', 'Straat': 'straat', 'Huisnr': 'huisnummer', 'Toev.': 'toevoeging', 'Postcode': 'postcode', 'Plaats': 'plaats', 'Land': 'land', 'Factuur e-mail': 'facturatie.factuurEmail', 'Vaste referentie / kostenplaats': 'facturatie.vasteReferentie', 'IBAN': 'facturatie.iban', 'G-rekening (%)': 'facturatie.gRekeningPercentage', 'Opmerkingen': 'opmerkingen' };
      const get = (obj, path) => path.split('.').reduce((value, key) => value?.[key], obj);
      const set = (obj, path, value) => { const parts = path.split('.'); const key = parts.pop(); const target = parts.reduce((value, part) => value[part], obj); target[key] = value; };
      const comparable = data => JSON.stringify([Object.keys(fieldNames).map(label => get(data, fieldNames[label]) ?? null), data.actief, data.facturatie?.afwijkendFactuuradres, data.facturatie?.btwVerlegd, data.facturatie?.mandagenregisterMeesturen, data.facturatie?.facturerenPer ?? null, data.contactpersonen]);
      let updateState = () => {};
      const element = (tag, className, text) => { const result = document.createElement(tag); if (className) result.className = className; if (text != null) result.textContent = text; return result; };
      const input = (value, label) => { const result = element('input'); result.type = 'text'; result.value = value == null ? '' : String(value); result.readOnly = !canEdit; if (label) result.setAttribute('aria-label', label); return result; };
      const field = (label, value, multiline = false) => {
        const result = element('label', 'f', label);
        const key = fieldNames[label];
        const control = multiline ? element('textarea') : input(value, label.replace(' *', ''));
        if (multiline) { control.value = value == null ? '' : String(value); control.readOnly = !canEdit; control.rows = 2; control.placeholder = 'Bijv. melden bij de bouwkeet, sleutel bij de beheerder'; }
        fields[key] = control;
        if (canEdit) control.addEventListener('input', () => { const raw = control.value; const numeric = raw.replace(',', '.'); set(state.draft, key, key === 'facturatie.gRekeningPercentage' ? (raw.trim() === '' ? null : /^\d+(?:\.\d{1,2})?$/.test(numeric) ? Number(numeric) : numeric) : (raw === '' && !['bedrijfsnaam', 'debiteurnummer'].includes(key) ? null : raw)); updateState(); });
        result.append(control); return result;
      };
      const group = (className, ...children) => { const result = element('div', className); result.append(...children); return result; };
      const section = title => { const result = element('div', 'ksec'); result.append(element('h3', '', title)); return result; };
      const booleanKeys = { 'Actief': 'actief', 'Afwijkend factuuradres': 'facturatie.afwijkendFactuuradres', 'Btw verlegd (standaard)': 'facturatie.btwVerlegd', 'Mandagenregister meesturen (bij aanneemsom alleen op verzoek)': 'facturatie.mandagenregisterMeesturen' };
      const boolean = (label, value) => {
        const result = element('span', 'swl');
        const control = typeof value === 'boolean' ? switchControl(value, label, !canEdit) : element('span', 'hint', '—');
        if (canEdit && typeof value === 'boolean') { const key = booleanKeys[label]; fields[key] = control; control.addEventListener('click', () => { const next = !get(state.draft, key); set(state.draft, key, next); control.setAttribute('aria-checked', String(next)); updateState(); }); }
        result.append(control, element('span', '', label));
        return result;
      };
      const billingPeriod = element('label', 'f', 'Factureren per');
      const periodSelect = element('select'); periodSelect.disabled = !canEdit; fields['facturatie.facturerenPer'] = periodSelect;
      const period = billing.facturerenPer == null ? '' : String(billing.facturerenPer);
      const periods = [...new Set([period, 'week', 'dag'])];
      for (const value of periods) { const option = element('option', '', value || '—'); option.value = value; periodSelect.append(option); }
      periodSelect.value = period; billingPeriod.append(periodSelect);
      if (canEdit) periodSelect.addEventListener('change', () => { state.draft.facturatie.facturerenPer = periodSelect.value || null; updateState(); });
      const company = section('Bedrijf');
      company.append(field('Bedrijfsnaam *', customer.bedrijfsnaam), group('fg', field('Debiteurnummer', customer.debiteurnummer), field('KvK-nummer', customer.kvkNummer)),
        group('fg', field('Btw-nummer', billing.btwNummer), field('Website', customer.website)),
        group('fg', field('Telefoon algemeen', customer.telefoon), field('E-mail algemeen', customer.email)), boolean('Actief', customer.actief));
      const address = section('Vestigingsadres');
      address.append(group('adr', field('Straat', customer.straat), field('Huisnr', customer.huisnummer), field('Toev.', customer.toevoeging)),
        group('adr2', field('Postcode', customer.postcode), field('Plaats', customer.plaats)), field('Land', customer.land));
      const invoicing = section('Facturatie');
      invoicing.append(field('Factuur e-mail', billing.factuurEmail), boolean('Afwijkend factuuradres', billing.afwijkendFactuuradres));
      if (billing.afwijkendFactuuradres === true) invoicing.append(element('p', 'hint', 'Afwijkend factuuradres is nog niet beschikbaar.'));
      invoicing.append(field('Vaste referentie / kostenplaats', billing.vasteReferentie), field('IBAN', billing.iban),
        group('fg', field('G-rekening (%)', billing.gRekeningPercentage), billingPeriod),
        boolean('Btw verlegd (standaard)', billing.btwVerlegd), boolean('Mandagenregister meesturen (bij aanneemsom alleen op verzoek)', billing.mandagenregisterMeesturen));
      content.append(group('kgrid', company, address, invoicing));

      const contacts = element('section', 'fsec');
      const contactAdd = element('button', 'btn sm', '+ Contactpersoon'); contactAdd.type = 'button'; contactAdd.disabled = !canEdit;
      contacts.append(group('hd', element('h3', '', 'Contactpersonen & bestellers'), contactAdd));
      const contactRows = element('div'); contacts.append(contactRows);
      let contactControls = [];
      function renderContacts() {
        contactRows.replaceChildren();
        contactControls = [];
        const people = state.draft.contactpersonen;
        if (people.length) {
        contactRows.append(group('crow2 hd', ...['★', 'Naam', 'Functie', 'Telefoon', 'E-mail', ''].map(label => element('span', '', label))));
        for (const person of people) {
          const standard = element('input'); standard.type = 'radio'; standard.name = 'customer-standard'; standard.checked = person.isStandaardBesteller === true; standard.disabled = !canEdit; standard.setAttribute('aria-label', 'Standaard besteller ' + person.naam);
          const name = input(person.naam, 'Naam contactpersoon'); name.placeholder = 'Naam';
          const job = input(person.functie, 'Functie ' + person.naam); job.className = 'opt'; job.placeholder = 'Functie';
          const phone = input(person.telefoon, 'Telefoon ' + person.naam); phone.className = 'opt'; phone.placeholder = 'Telefoon';
          const email = input(person.email, 'E-mail ' + person.naam); email.className = 'opt'; email.placeholder = 'E-mail';
          const remove = element('button', 'btn ghost', '✕'); remove.type = 'button'; remove.disabled = !canEdit; remove.setAttribute('aria-label', 'Verwijder contactpersoon ' + person.naam);
          contactControls.push(standard, name, job, phone, email, remove);
          if (canEdit) {
            for (const [control, key] of [[name, 'naam'], [job, 'functie'], [phone, 'telefoon'], [email, 'email']]) control.addEventListener('input', () => { person[key] = control.value || (key === 'naam' ? '' : null); updateState(); });
            standard.addEventListener('change', () => { people.forEach(p => { p.isStandaardBesteller = p === person; }); updateState(); });
            remove.addEventListener('click', () => { state.draft.contactpersonen = people.filter(p => p !== person); renderContacts(); updateState(); });
          }
          contactRows.append(group('crow2', standard, name, job, phone, email, remove));
        }
        contactRows.append(element('p', 'hint', '★ = standaard besteller, wordt vooringevuld bij een nieuwe werkopdracht.'));
        } else contactRows.append(element('p', 'hint', 'Nog geen contactpersonen. Voeg de besteller toe, dan staat die klaar bij een nieuwe werkopdracht.'));
      }
      if (canEdit) contactAdd.addEventListener('click', () => { state.draft.contactpersonen.push({ id: 0, naam: '', functie: null, telefoon: null, email: null, isStandaardBesteller: false }); renderContacts(); updateState(); });
      renderContacts();
      content.append(contacts);

      const rates = element('section', 'fsec customer-rates');
      rates.append(group('hd', element('h3', '', 'Afwijkende tarieven')), element('p', 'hint', 'Tarieven laden…'));
      content.append(rates, field('Opmerkingen', customer.opmerkingen, true));
      const workOrders = element('section', 'fsec');
      workOrders.append(group('hd', element('h3', '', 'Werkopdrachten')), element('p', 'hint', 'Werkopdrachten zijn nog niet gekoppeld.'));
      content.append(workOrders);
      if (canEdit) {
        const status = element('p', 'hint'); status.setAttribute('role', 'status');
        const conflict = element('div', 'customer-rate-conflicts');
        const save = customerSave;
        content.append(status, conflict);
        updateState = () => {
          state.dirty = comparable(state.draft) !== comparable(state.baseline);
          save.disabled = !state.dirty || state.saving || !!state.conflict;
          for (const control of Object.values(fields)) control.disabled = state.saving;
          contactAdd.disabled = state.saving;
          for (const control of contactControls) control.disabled = state.saving;
        };
        function refreshControls() {
          for (const [key, control] of Object.entries(fields)) {
            const value = get(state.draft, key);
            if (booleanKeys && Object.values(booleanKeys).includes(key)) control.setAttribute('aria-checked', String(value));
            else control.value = value == null ? '' : String(value);
          }
          renderContacts();
        }
        async function showConflict() {
          try {
            const latest = await request('/api/planning/klanten/' + encodeURIComponent(customer.id));
            if (sequence !== detailNumber || !detail.open) return;
            state.conflict = latest;
            conflict.replaceChildren();
            const compare = element('pre', 'hint', 'Nieuwste gegevens:\n' + JSON.stringify(latest, null, 2) + '\n\nJouw invoer:\n' + JSON.stringify(state.draft, null, 2));
            const reapply = element('button', 'btn sm', 'Mijn klantwijzigingen opnieuw toepassen'); reapply.type = 'button';
            reapply.addEventListener('click', () => {
              const keys = [...Object.values(fieldNames), ...Object.values(booleanKeys), 'facturatie.facturerenPer', 'contactpersonen'];
              for (const key of keys) if (JSON.stringify(get(state.draft, key) ?? null) === JSON.stringify(get(state.baseline, key) ?? null)) set(state.draft, key, copy(get(latest, key) ?? null));
              state.baseline = latest; state.draft.version = latest.version; state.draft.eTag = latest.eTag; state.conflict = null;
              conflict.replaceChildren(); refreshControls(); status.textContent = 'Controleer je wijzigingen en sla opnieuw op. Gewijzigde contactpersonen worden als geheel opnieuw toegepast.'; updateState();
            });
            conflict.append(compare, reapply);
          } catch (error) {
            if (sequence !== detailNumber || !detail.open) return;
            state.conflict = { unavailable: true }; conflict.replaceChildren();
            const retry = element('button', 'btn sm', 'Nieuwste klantgegevens ophalen'); retry.type = 'button'; retry.addEventListener('click', showConflict); conflict.append(retry);
            status.textContent = 'Nieuwste gegevens ophalen mislukt. Je invoer blijft behouden.';
          }
          updateState();
        }
        save.onclick = async () => {
          const data = copy(state.draft); const percentage = data.facturatie.gRekeningPercentage;
          if (!data.bedrijfsnaam?.trim() || !data.debiteurnummer?.trim() || data.contactpersonen.some(person => !person.naam?.trim()) ||
              (percentage != null && (!/^\d+(?:\.\d{1,2})?$/.test(String(percentage)) || Number(percentage) > 100))) { status.textContent = 'Vul bedrijfsnaam, debiteurnummer, contactnamen en een geldig G-rekeningpercentage in.'; return; }
          data.facturatie.gRekeningPercentage = percentage == null ? null : Number(percentage);
          state.saving = true; updateState(); const finishLoading = window.VsvkLoading.begin();
          try {
            const saved = await request('/api/planning/klanten/' + encodeURIComponent(customer.id), { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': state.baseline.eTag }, body: JSON.stringify(data) });
            if (sequence !== detailNumber || !detail.open) return;
            state.baseline = copy(saved); state.draft = copy(saved); Object.assign(item, { bedrijfsnaam: saved.bedrijfsnaam, debiteurnummer: saved.debiteurnummer, actief: saved.actief, telefoon: saved.telefoon, plaats: saved.plaats, standaardBesteller: saved.contactpersonen.find(p => p.isStandaardBesteller)?.naam });
            refreshControls(); render(); status.textContent = 'Klant opgeslagen.';
          } catch (error) {
            if (sequence !== detailNumber || !detail.open) return;
            if (error.status === 412) { state.conflict = { unavailable: true }; status.textContent = 'Deze klant is door iemand anders gewijzigd. Je invoer blijft behouden.'; await showConflict(); }
            else status.textContent = 'Opslaan mislukt: ' + error.message;
          } finally { state.saving = false; finishLoading(); if (sequence === detailNumber && detail.open) updateState(); }
        };
        updateState();
      }
      return rates;
    }
    async function loadCustomerRates(section, customerId, sequence) {
      try {
        const [standard, customerRates] = await Promise.all([
          request('/api/planning/tarieven'), request('/api/planning/klanten/' + encodeURIComponent(customerId) + '/tarieven')
        ]);
        if (sequence !== detailNumber || !detail.open) return;
        renderCustomerRates(section, customerId, standard, customerRates, sequence);
      } catch (error) {
        if (sequence !== detailNumber || !detail.open) return;
        section.replaceChildren();
        const heading = document.createElement('h3'); heading.textContent = 'Afwijkende tarieven';
        const notice = document.createElement('p'); notice.className = 'hint'; notice.textContent = 'Tarieven ophalen mislukt: ' + error.message;
        section.append(heading, notice);
      }
    }
    function renderCustomerRates(section, customerId, standard, customerRates, sequence) {
      const create = (tag, className, value) => { const element = document.createElement(tag); if (className) element.className = className; if (value != null) element.textContent = value; return element; };
      const values = rates => new Map(rates.afwijkingen.map(rate => [rate.functieId, String(rate.tarief)]));
      let baseline = values(customerRates);
      const draft = new Map(baseline);
      let version = customerRates.eTag;
      let latest = null;
      const controls = new Map();
      section.replaceChildren();
      const heading = create('div', 'hd'); heading.append(create('h3', '', 'Afwijkende tarieven'));
      const save = create('button', 'btn sm primary', 'Tarieven opslaan'); save.type = 'button'; save.disabled = true; heading.append(save);
      const explanation = create('p', 'hint', 'Laat een afwijkend tarief leeg om het standaardtarief te gebruiken. Alleen tarieven kunnen hier worden aangepast.');
      const status = create('p', 'hint'); status.setAttribute('role', 'status');
      const conflicts = create('div', 'customer-rate-conflicts');
      section.append(heading, explanation, status, conflicts);
      const normalize = value => String(value ?? '').trim().replace(',', '.');
      const comparable = value => { const normalized = normalize(value); return /^\d+(?:\.\d{1,2})?$/.test(normalized) ? String(Number(normalized)) : normalized; };
      const changed = () => standard.some(rate => comparable(draft.get(rate.functieId)) !== comparable(baseline.get(rate.functieId)));
      const updateState = () => { customerRatesDirty = changed(); save.disabled = !customerRatesDirty || customerRatesSaving || !!latest; };
      if (!standard.length) section.append(create('p', 'hint', 'Geen standaardtarieven beschikbaar.'));
      if (standard.length) {
        const labels = create('div', 'customer-rate-row customer-rate-head');
        labels.append(create('span', '', 'Functie'), create('span', '', 'Standaardtarief'), create('span', '', 'Afwijkend tarief'));
        section.append(labels);
      }
      for (const rate of standard) {
        const row = create('div', 'customer-rate-row');
        const label = create('span', '', rate.functie + (rate.actief ? '' : ' (inactief)'));
        const defaultPrice = create('span', 'hint', 'Standaard ' + formatPrice(rate.prijs) + ' / ' + rate.eenheid);
        const input = create('input'); input.type = 'text'; input.inputMode = 'decimal';
        input.placeholder = 'Standaard'; input.value = draft.get(rate.functieId) || '';
        input.disabled = !rate.actief && !baseline.has(rate.functieId);
        input.setAttribute('aria-label', 'Afwijkend tarief ' + rate.functie);
        input.addEventListener('input', () => { draft.set(rate.functieId, input.value); status.textContent = ''; updateState(); });
        controls.set(rate.functieId, input); row.append(label, defaultPrice, input); section.append(row);
      }
      const knownIds = new Set(standard.map(rate => rate.functieId));
      for (const rate of customerRates.afwijkingen.filter(rate => !knownIds.has(rate.functieId))) {
        section.append(create('p', 'hint', rate.omschrijving + ': ' + formatPrice(rate.tarief) + ' (geen geldig standaardtarief; blijft behouden)'));
      }
      for (const rate of customerRates.historischeTarieven) {
        section.append(create('p', 'hint', rate.omschrijving + ': ' + formatPrice(rate.tarief) + ' (historisch tarief; blijft behouden)'));
      }
      save.addEventListener('click', async () => {
        if (!changed() || customerRatesSaving || latest) return;
        const overrides = [];
        for (const rate of standard) {
          const raw = normalize(draft.get(rate.functieId));
          if (!raw) continue;
          const amount = Number(raw);
          if (!Number.isFinite(amount) || amount < 0 || amount >= 100000000 || !/^\d+(?:\.\d{1,2})?$/.test(raw)) {
            status.textContent = 'Vul een geldig tarief in met maximaal twee decimalen.'; return;
          }
          overrides.push({ functieId: rate.functieId, tarief: amount });
        }
        customerRatesSaving = true; updateState();
        for (const input of controls.values()) input.disabled = true;
        const finishLoading = window.VsvkLoading.begin();
        try {
          const saved = await request('/api/planning/klanten/' + encodeURIComponent(customerId) + '/tarieven', {
            method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': version }, body: JSON.stringify({ afwijkingen: overrides })
          });
          if (sequence !== detailNumber || !detail.open) return;
          baseline = values(saved); version = saved.eTag; status.textContent = 'Tarieven opgeslagen.';
        } catch (error) {
          if (sequence !== detailNumber || !detail.open) return;
          if (error.status === 412) {
            status.textContent = 'De tarieven zijn door iemand anders gewijzigd. Je wijzigingen zijn behouden.';
            try {
              latest = await request('/api/planning/klanten/' + encodeURIComponent(customerId) + '/tarieven');
              if (sequence !== detailNumber || !detail.open) return;
              const latestValues = values(latest);
              conflicts.replaceChildren(create('p', 'hint', 'Nieuwste opgeslagen tarieven:'));
              for (const rate of standard) {
                const current = latestValues.get(rate.functieId);
                const entered = normalize(draft.get(rate.functieId));
                conflicts.append(create('p', 'hint', rate.functie + ': ' + (current == null ? 'standaard ' + formatPrice(rate.prijs) : formatPrice(Number(current))) + ' · jouw invoer: ' + (!entered ? 'standaard' : /^\d+(?:\.\d{1,2})?$/.test(entered) ? formatPrice(Number(entered)) : draft.get(rate.functieId))));
              }
              const reapply = create('button', 'btn sm', 'Mijn wijzigingen opnieuw toepassen'); reapply.type = 'button';
              reapply.addEventListener('click', () => {
                for (const rate of standard) {
                  const id = rate.functieId;
                  if (comparable(draft.get(id)) === comparable(baseline.get(id))) draft.set(id, latestValues.get(id) || '');
                  controls.get(id).value = draft.get(id) || '';
                }
                baseline = latestValues; version = latest.eTag; latest = null; conflicts.replaceChildren();
                for (const rate of standard) controls.get(rate.functieId).disabled = !rate.actief && !baseline.has(rate.functieId);
                status.textContent = 'Controleer je wijzigingen en sla ze opnieuw op.'; updateState();
              });
              conflicts.append(reapply);
            } catch (refreshError) { status.textContent += ' De nieuwste tarieven ophalen is mislukt; probeer opnieuw.'; }
          } else status.textContent = 'Tarieven opslaan mislukt: ' + error.message;
        } finally {
          finishLoading(); customerRatesSaving = false;
          if (sequence === detailNumber && detail.open) {
            for (const rate of standard) controls.get(rate.functieId).disabled = !rate.actief && !baseline.has(rate.functieId);
            updateState();
          }
        }
      });
    }
    /* Tab of subtab wisselen: houd de hoogte van de pagina even vast tot de nieuwe inhoud geladen is,
       zodat het scherm niet inklapt naar een korte 'laden…'-melding en weer terugspringt. */
    const hoogteVast = (() => {
      let timer = null;
      return () => {
        const main = document.querySelector('main.wrap'); if (!main || typeof setTimeout !== 'function') return;
        if (!timer) main.style.minHeight = main.offsetHeight + 'px';
        clearTimeout(timer);
        const start = Date.now();
        const los = () => {
          const laadt = document.documentElement?.hasAttribute?.('data-vsvk-loading');
          if ((laadt || Date.now() - start < 600) && Date.now() - start < 3000) { timer = setTimeout(los, 100); return; }
          timer = null; main.style.minHeight = '';
        };
        timer = setTimeout(los, 100);
      };
    })();
    document.addEventListener?.('click', event => {
      const knop = event.target?.closest?.('[data-section],[data-list],[role="tab"],.subnav button,.tabs button');
      if (knop && !knop.disabled) hoogteVast();
    }, true);
    document.querySelectorAll('[data-section]').forEach(button => button.addEventListener('click', () => showSection(button.dataset.section)));
    document.querySelectorAll('[data-list]').forEach(button => button.addEventListener('click', () => load(button.dataset.list)));
    document.querySelector('#add').addEventListener('click', openCreate);
    const mayCloseDetail = () => !customerRatesSaving && !detailDraft?.saving && (!(customerRatesDirty || detailDraft?.dirty) || window.confirm('Niet-opgeslagen wijzigingen verwerpen?'));
    document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => { if (mayCloseDetail()) detail.close(); }));
    detail.addEventListener('cancel', event => { if (!mayCloseDetail()) event.preventDefault(); });
    detail.addEventListener('close', () => { detailNumber++; customerRatesDirty = false; detailDraft = null; detailSave.disabled = true; detailSave.onclick = null; stopDetailLoading(); });
    search.addEventListener('input', render);
    document.querySelectorAll('[data-list]').forEach(button => {
      if (!definitions[button.dataset.list].path) return;
      const counter = document.createElement('span'); counter.className = 'list-count'; counter.hidden = true; button.append(' ', counter);
    });
    refreshCounts(current);
    /* Planning opent standaard op Overzicht (zonder rechten daarop: het eerste onderdeel waar je wel bij mag).
       Is de overzichtsmodule niet geladen, dan de lijsten. */
    if (window.VsvkPlanningPages) showSection('Overzicht'); else load(current);
