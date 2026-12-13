(function () {
  'use strict';
  const holder = document.currentScript.previousElementSibling;
  const application = holder.dataset.application;
  const navigation = holder.querySelector('nav.tabs');
  const totals = holder.querySelector('.totals');
  const header = document.createElement('header');
  header.className = 'top' + (totals ? '' : ' no-totals');
  header.innerHTML = `<div class="wrap"><div class="bar"><div class="brand"><svg class="logo-svg" viewBox="0 0 700 130" role="img" aria-label="VSVK"><path fill="var(--brand-orange)" d="M 0 127.2 L 68.1 64.4 L 0 1.5 L 58.4 1.5 L 125.6 64.1 L 58.4 127.2 Z M 0 127.2M 0 93.1 L 32.6 64.4 L 0 35.6 Z M 0 93.1M 125.7 32 L 93.4 1.5 L 125.7 1.5 Z M 125.7 32M 95.2 127.2 L 125.7 94.9 L 125.7 127.2 Z M 95.2 127.2"/><path fill="var(--logo-ink)" d="M 242.8 128.1 L 289.6 2.1 L 250.1 2.1 L 222.1 92.8 L 193.8 2.1 L 153 2.1 L 200.6 128.1 Z M 354.1 130.2 C 366.3 130.2 376.4 128.5 384.4 125 C 392.4 121.4 398.7 116.3 403.2 109.5 C 407.6 102.6 409.9 95.2 409.9 87.1 C 409.9 80.2 408.2 74 404.8 68.5 C 401.5 62.9 396.1 58.3 388.8 54.5 C 381.4 50.8 369.2 47.1 352.2 43.4 C 345.3 42 341 40.4 339.1 38.8 C 337.3 37.1 336.3 35.3 336.3 33.3 C 336.3 30.6 337.5 28.3 339.7 26.3 C 342 24.4 345.4 23.5 350 23.5 C 355.5 23.5 359.8 24.7 362.9 27.3 C 366 29.9 368.1 34 369 39.7 L 405.7 37.5 C 404.1 24.5 399.1 15 390.7 9 C 382.2 3 369.9 0 353.8 0 C 340.7 0 330.4 1.6 322.9 4.9 C 315.3 8.2 309.7 12.8 305.9 18.5 C 302.2 24.3 300.3 30.4 300.3 36.9 C 300.3 46.7 304 54.8 311.3 61.2 C 318.6 67.5 330.8 72.6 347.8 76.5 C 358.2 78.8 364.9 81.2 367.8 83.8 C 370.6 86.3 372.1 89.3 372.1 92.5 C 372.1 96 370.5 99 367.5 101.6 C 364.5 104.2 360.3 105.5 354.7 105.5 C 347.2 105.5 341.5 103 337.5 97.9 C 335.1 94.7 333.4 90.1 332.6 84.1 L 295.6 86.4 C 296.7 99.1 301.3 109.6 309.6 117.9 C 317.8 126.1 332.7 130.2 354.1 130.2 Z M 506.8 128.1 L 553.5 2.1 L 514 2.1 L 486.1 92.8 L 457.7 2.1 L 417 2.1 L 464.6 128.1 Z M 605.4 128.1 L 605.4 97.3 L 625.5 76.3 L 652.1 128.1 L 700 128.1 L 652.1 49.7 L 697.9 2.1 L 646.2 2.1 L 605.4 49.7 L 605.4 2.1 L 566.5 2.1 L 566.5 128.1 Z M 605.4 128.1"/></svg><span></span></div><nav class="app-switcher" aria-label="Applicatie wisselen"><a href="/index.html" data-application-link="calculatie" hidden>Calculatie &amp; offerte</a><a href="/planning/" data-application-link="planning">Planning</a></nav><div class="account" id="account" hidden aria-label="Ingelogde gebruiker"><div class="account-meta"><span class="account-name" id="account-name"></span><span class="account-roles" id="account-roles"></span></div><div class="account-acties"><button class="account-breed" type="button" aria-pressed="false" title="Pagina over de volle breedte van het scherm"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8l-4 4 4 4M17 8l4 4-4 4M3 12h18"/></svg><span class="sr" data-breed-label>Breed</span></button><button class="account-vol" type="button" aria-pressed="false" title="Volledig scherm (zoals F11)" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7l4-4 4 4M8 17l4 4 4-4M12 3v18"/></svg><span class="sr" data-vol-label>Volledig scherm</span></button><form class="account-logout-form" action="/bff/logout" method="post"><button class="account-logout" type="submit" title="Uitloggen" aria-label="Uitloggen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-2M9 12h12M18 9l3 3-3 3"/></svg></button></form></div><label class="account-vest" hidden title="Welke vestiging de hele planning toont"><span class="sr">Vestiging</span><select aria-label="Vestiging"></select></label><button type="button" class="deploy-balk" hidden aria-label=""><span class="rail"><span class="spot"></span><span class="vul"></span></span><span class="deploy-tip"></span></button></div></div></div>`;
  header.querySelector('.brand span').textContent = holder.dataset.title;
  const active = header.querySelector('[data-application-link="' + application + '"]');
  if (active) active.setAttribute('aria-current', 'page');
  if (totals) header.querySelector('.bar').insertBefore(totals, header.querySelector('.account'));
  if (navigation) header.querySelector('.wrap').append(navigation);
  holder.replaceWith(header);

  /* Breedvullende weergave: keuze per gebruiker in de browser (localStorage); standaard uit */
  const breedKnop = header.querySelector('.account-breed');
  let gebruiker = '';
  const lees = key => { try { return window.localStorage.getItem(key); } catch { return null; } };
  const bewaar = (key, value) => { try { window.localStorage.setItem(key, value); } catch { /* opslag niet beschikbaar */ } };
  const sleutel = () => 'vsvk-breed:' + (gebruiker || lees('vsvk-breed-gebruiker') || '').toLowerCase();
  function toonBreed(aan) {
    document.documentElement.classList.toggle('vsvk-breed', aan);
    breedKnop.setAttribute('aria-pressed', String(aan));
    (breedKnop.querySelector('[data-breed-label]') || breedKnop).textContent = aan ? 'Standaard' : 'Breed';
    breedKnop.setAttribute('title', aan ? 'Terug naar de standaardbreedte' : 'Pagina over de volle breedte van het scherm');
    window.dispatchEvent(new Event('resize')); // schermen die op de breedte rekenen (zoals het planbord) passen zich aan
  }
  toonBreed(lees(sleutel()) === '1');
  breedKnop.addEventListener('click', () => {
    const aan = !document.documentElement.classList.contains('vsvk-breed');
    bewaar(sleutel(), aan ? '1' : '0');
    toonBreed(aan);
  });

  /* Volledig scherm (zoals F11) via de Fullscreen-API; knop verborgen als de browser dat niet kan (bijv. iPhone). */
  const volKnop = header.querySelector('.account-vol');
  const docEl = document.documentElement;
  if (volKnop && docEl && typeof docEl.requestFullscreen === 'function' && document.fullscreenEnabled !== false) {
    volKnop.hidden = false;
    const toonVol = () => {
      const aan = !!document.fullscreenElement;
      volKnop.setAttribute('aria-pressed', String(aan));
      volKnop.setAttribute('title', aan ? 'Volledig scherm verlaten (Esc)' : 'Volledig scherm (zoals F11)');
      (volKnop.querySelector('[data-vol-label]') || volKnop).textContent = aan ? 'Volledig scherm verlaten' : 'Volledig scherm';
    };
    volKnop.addEventListener('click', () => {
      const actie = document.fullscreenElement ? document.exitFullscreen() : docEl.requestFullscreen();
      if (actie && actie.catch) actie.catch(() => {});
    });
    document.addEventListener('fullscreenchange', toonVol);
    toonVol();
  }

  function setAccount(name, roles) {
    gebruiker = String(name || '').trim();
    if (gebruiker) { bewaar('vsvk-breed-gebruiker', gebruiker); toonBreed(lees(sleutel()) === '1'); }
    header.querySelector('.account-name').textContent = name || 'Ingelogde gebruiker';
    header.querySelector('.account-roles').textContent = roles.length ? 'Rollen: ' + roles.join(', ') : 'Rollen: geen applicatierol gevonden';
    header.querySelector('.account').hidden = false;
  }
  window.VsvkHeader = { setAccount };

  /* Vestigingkeuze voor de hele site (onder de knop Breed): standaard de eigen vestiging, keuze per gebruiker bewaard.
     Een andere keuze dan de eigen vestiging geeft de hele pagina een oranje kader. De applicatie geeft de lijst door
     met VsvkVestiging.init(lijst, eigenId) en luistert met VsvkVestiging.onChange(cb). */
  const vest = { lijst: [], eigen: null, keuze: null, klaar: false, luisteraars: [] };
  const vestSleutel = () => 'vsvk-vest:' + (gebruiker || lees('vsvk-breed-gebruiker') || '').toLowerCase();
  const vestGeldig = id => id === 'alle' || vest.lijst.some(item => item.id === id);
  const vestEsc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const vestAnders = () => vest.klaar && vest.keuze !== (vest.eigen || 'alle');
  function vestTeken() {
    document.documentElement.classList.toggle('vsvk-andere-vest', vestAnders());
    const label = header.querySelector('.account-vest');
    if (!label) return;
    label.hidden = !vest.klaar || vest.lijst.length < 2;
    const select = label.querySelector('select');
    select.innerHTML = vest.lijst.map(item => `<option value="${vestEsc(item.id)}"${item.id === vest.keuze ? ' selected' : ''}>${vestEsc(item.naam)}${item.id === vest.eigen ? ' (eigen)' : ''}</option>`).join('')
      + `<option value="alle"${vest.keuze === 'alle' ? ' selected' : ''}>Alle vestigingen</option>`;
    select.value = vest.keuze;
  }
  const VsvkVestiging = {
    init(lijst, eigen) {
      vest.lijst = (lijst || []).filter(item => item && item.id).map(item => ({ id: String(item.id), naam: String(item.naam || item.id) }))
        .sort((a, b) => a.naam.localeCompare(b.naam, 'nl'));
      vest.eigen = eigen && vest.lijst.some(item => item.id === String(eigen)) ? String(eigen) : null;
      const bewaard = lees(vestSleutel());
      vest.keuze = bewaard && vestGeldig(bewaard) ? bewaard : (vest.eigen || 'alle');
      vest.klaar = true;
      vestTeken();
      return vest.keuze;
    },
    get: () => vest.keuze || 'alle',
    eigen: () => vest.eigen,
    lijst: () => vest.lijst.slice(),
    naam: id => ((vest.lijst.find(item => item.id === id) || {}).naam || ''),
    isAnders: vestAnders,
    set(id) {
      id = String(id || 'alle');
      if (!vestGeldig(id) || id === vest.keuze) return;
      vest.keuze = id; bewaar(vestSleutel(), id); vestTeken();
      vest.luisteraars.forEach(cb => { try { cb(id); } catch (error) { console.error(error); } });
    },
    onChange(cb) { vest.luisteraars.push(cb); }
  };
  window.VsvkVestiging = VsvkVestiging;

  /* Deploystatus (acceptatie): een balk van 5 px onder de vestiging zolang er een nieuwe versie wordt gebouwd of
     geplaatst. De workflow zet de stand in de database; zonder stand (productie) blijft de balk weg.
     Groen = klaar sinds deze pagina geladen is (klik = herladen); rood = mislukt. */
  const DEPLOY_TEKST = { upd: { bouwen: 'Nieuwe versie wordt gebouwd', uitrollen: 'Nieuwe versie wordt geplaatst · de site is zo even weg' },
    ok: 'Nieuwe versie staat klaar · klik om te herladen', err: 'Bijwerken mislukt · de vorige versie draait nog' };
  function deployWeergave(status, geladenOp, nu) {
    if (!status || !status.fase || !status.bijgewerkt) return null;
    const t = Date.parse(status.bijgewerkt); if (!Number.isFinite(t)) return null;
    if ((status.fase === 'bouwen' || status.fase === 'uitrollen') && nu - t < 30 * 60000) return { klasse: 'upd', tekst: DEPLOY_TEKST.upd[status.fase] };
    if (status.fase === 'klaar' && t > geladenOp) return { klasse: 'ok', tekst: DEPLOY_TEKST.ok };
    if (status.fase === 'mislukt' && nu - t < 2 * 3600000) return { klasse: 'err', tekst: DEPLOY_TEKST.err };
    return null;
  }
  window.VsvkDeploy = { weergave: deployWeergave };
  const deployBalk = header.querySelector('.deploy-balk');
  if (deployBalk && typeof setTimeout === 'function' && typeof fetch === 'function') {
    const geladenOp = Date.now();
    let huidig = null;
    const toon = w => {
      const klasse = w ? w.klasse : '';
      if (klasse !== (huidig && huidig.klasse)) deployBalk.className = 'deploy-balk' + (klasse ? ' ' + klasse : '');
      deployBalk.hidden = !w;
      deployBalk.setAttribute('aria-label', w ? w.tekst : '');
      const tip = deployBalk.querySelector('.deploy-tip'); if (tip) tip.textContent = w ? w.tekst : '';
      huidig = w;
    };
    deployBalk.addEventListener('click', () => { if (huidig && huidig.klasse === 'ok') window.location.reload(); });
    const vraag = async () => {
      if (document.visibilityState !== 'hidden') {
        try {
          const response = await fetch('/api/status/deploy', { credentials: 'same-origin', cache: 'no-store' });
          if (response.status === 204) toon(null);
          else if (response.ok) toon(deployWeergave(await response.json(), geladenOp, Date.now()));
          // tijdens het uitrollen is de site even weg: de balk blijft dan staan zoals hij was
        } catch { /* niet bereikbaar: laten staan */ }
      }
      setTimeout(vraag, huidig && huidig.klasse === 'upd' ? 5000 : 15000);
    };
    setTimeout(vraag, 1500);
  }
  const vestSelect = header.querySelector('.account-vest select');
  if (vestSelect && vestSelect.addEventListener) vestSelect.addEventListener('change', () => VsvkVestiging.set(vestSelect.value));

  if (holder.dataset.account !== 'external') {
    fetch('/bff/user', { credentials: 'same-origin' }).then(response => {
      if (!response.ok) return null;
      return response.json();
    }).then(user => {
      if (!user) return;
      const allowedRoles = new Set(['default-roles-vsvk', 'development', 'directie', 'finance', 'operationeel', 'planning']);
      const roles = [...new Set((Array.isArray(user.roles) ? user.roles : []).map(role => String(role).toLowerCase().trim()).filter(role => allowedRoles.has(role)))];
      setAccount(user.username || user.name, roles);
    }).catch(() => {});
  }
}());

