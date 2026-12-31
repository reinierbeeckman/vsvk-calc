/* Een klus of opdracht gaat niet door: overal hetzelfde venster (planbord, klusvenster en werkopdrachtformulier).
   Eerst zien wie en wat vrijkomt en welke werkbonnen vervallen, dan pas bevestigen. Sluiten of Escape verandert niets. */
(function () {
  'use strict';
  const DAG = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'], MAAND = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const datumKort = s => { const [j, m, d] = String(s).slice(0, 10).split('-').map(Number), x = new Date(j, m - 1, d); return DAG[x.getDay()] + ' ' + d + ' ' + MAAND[m - 1]; };
  const vandaagNu = () => { const x = new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
  const opsom = l => l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' en ' + l[l.length - 1];
  const dagVan = k => String(k.datum || k.startDatum).slice(0, 10);
  const BINNEN = ['retour', 'binnen', 'verwerkt'], OPEN = ['aangemaakt', 'uitgereikt'];
  const bonnen = k => (k.inzetten || []).map(i => i.werkbon && { ...i.werkbon, wie: i.medewerkerId || i.inhuurmedewerkerId }).filter(Boolean);
  const mensen = k => (k.inzetten || []).filter(i => i.medewerkerId || i.inhuurmedewerkerId).map(i => ({ id: i.medewerkerId || i.inhuurmedewerkerId, naam: i.medewerker || i.inhuurmedewerker || 'Medewerker' }));
  const stukken = k => (k.materieelInzetten || []).map(x => ({ id: x.materieelId, naam: x.materieel || 'Materieel' }));
  const namen = klussen => [...new Set(klussen.flatMap(k => [...mensen(k), ...stukken(k)].map(x => x.naam)))];

  /* komende dagen van de opdracht, op volgorde */
  const komend = (order, vandaag) => order.werkvoorraad ? [] : (order.klussen || []).filter(k => dagVan(k) >= vandaag)
    .sort((a, b) => dagVan(a).localeCompare(dagVan(b)) || String(a.startTijd || '').localeCompare(String(b.startTijd || '')));
  const dagNaam = (order, k) => datumKort(dagVan(k)) + ((order.klussen || []).filter(x => dagVan(x) === dagVan(k)).length > 1 && k.startTijd && !k.zonderTijd ? ' (' + String(k.startTijd).slice(0, 5) + ')' : '');

  const vrijRegel = klussen => { const n = namen(klussen); return n.length ? opsom(n) + (n.length === 1 ? ' komt' : ' komen') + ' vrij.' : 'Er staan nog geen mensen of materieel op.'; };
  const bonRegel = klussen => {
    const b = [...new Set(klussen.flatMap(bonnen).filter(x => OPEN.includes(x.status)).map(x => x.nummer))];
    return b.length ? [(b.length === 1 ? 'Werkbon ' : 'Werkbonnen ') + opsom(b) + (b.length === 1 ? ' vervalt.' : ' vervallen.')] : [];
  };

  /* wat gebeurt er bij deze keuze? Gewone zinnen, met namen en bonnummers */
  function gevolgen(keuze, order, klus, vandaag, proef) {
    const dagen = komend(order, vandaag);
    if (keuze === 'verplaatsen') {
      if (!proef) return ['De mensen, het materieel en de werkbonnen gaan mee naar de nieuwe dag. Wie dan niet kan, zie je hier zodra je een dag kiest.'];
      const weg = new Set(proef.nietMee.map(x => x.id)), mee = [...mensen(klus), ...stukken(klus)].filter(x => !weg.has(x.id)).map(x => x.naam);
      const regels = [];
      if (mee.length) regels.push(opsom(mee) + (mee.length === 1 ? ' gaat' : ' gaan') + ' mee naar ' + datumKort(proef.datum) + '.');
      else if (!proef.nietMee.length) regels.push('Er staan nog geen mensen of materieel op. De klus gaat naar ' + datumKort(proef.datum) + '.');
      proef.nietMee.forEach(x => regels.push({ let: x.naam + ' kan niet mee: ' + x.reden + '.' }));
      const bon = bonnen(klus), los = [...new Set(bon.filter(b => weg.has(b.wie) && OPEN.includes(b.status)).map(b => b.nummer))];
      if (los.length) regels.push((los.length === 1 ? 'Werkbon ' : 'Werkbonnen ') + opsom(los) + (los.length === 1 ? ' vervalt.' : ' vervallen.'));
      const opnieuw = [...new Set(bon.filter(b => !weg.has(b.wie) && b.status === 'uitgereikt').map(b => b.nummer))];
      if (opnieuw.length) regels.push({ let: (opnieuw.length === 1 ? 'Werkbon ' : 'Werkbonnen ') + opsom(opnieuw) + (opnieuw.length === 1 ? ' is' : ' zijn') + ' al uitgereikt met de oude datum. Print opnieuw.' });
      return regels;
    }
    if (keuze === 'dag') return [vrijRegel([klus]), ...bonRegel([klus]), 'De andere dagen van deze opdracht blijven staan.'];
    if (keuze === 'voorraad') {
      const weg = dagen.filter(k => !bonnen(k).some(b => BINNEN.includes(b.status)));
      return [weg.length ? opsom(weg.map(k => dagNaam(order, k))) + (weg.length === 1 ? ' gaat' : ' gaan') + ' van het planbord.' : 'Er staan geen komende dagen meer gepland.',
        ...(weg.length ? [vrijRegel(weg)] : []), ...bonRegel(weg), 'De opdracht staat daarna in de Voorraad en kun je later opnieuw plannen.'];
    }
    const alle = order.werkvoorraad ? [] : order.klussen || [];
    return [...(alle.length ? [vrijRegel(alle)] : []), ...bonRegel(alle), 'De opdracht verdwijnt uit de planning. Het nummer blijft bewaard.', { let: 'Dit kun je niet ongedaan maken.' }];
  }

  /* welke keuzes kunnen, en zo niet: waarom niet */
  function keuzes(order, klus, vandaag, begonnen) {
    const l = [];
    if (!order.werkvoorraad) {
      const geenDag = !klus ? 'Er staat geen komende dag meer gepland.' : begonnen ? 'De ploeg is deze dag al vertrokken of klaar.' : '';
      l.push({ id: 'verplaatsen', naam: 'Verplaatsen naar een andere dag', nee: geenDag, knop: 'Klus verplaatsen' });
      l.push({ id: 'dag', naam: 'Alleen deze dag vervalt', knop: 'Deze dag laten vervallen',
        nee: geenDag || ((order.klussen || []).length < 2 ? 'Dit is de enige dag van de opdracht. Kies terug naar de voorraad of annuleren.' : '') });
      l.push({ id: 'voorraad', naam: 'Terug naar de voorraad', nee: '', knop: 'Terug naar de voorraad' });
    }
    l.push({ id: 'annuleren', naam: 'Hele opdracht annuleren', nee: '', knop: 'Ja, opdracht annuleren', rood: true });
    return l;
  }

  function vensterHTML(s) {
    const { order, klus, vandaag } = s, dagen = komend(order, vandaag), opties = keuzes(order, klus, vandaag, s.begonnen), k = opties.find(x => x.id === s.keuze);
    const regel = r => typeof r === 'string' ? `<li>${esc(r)}</li>` : `<li class="let">${esc(r.let)}</li>`;
    const klaar = k && !k.nee && !s.bezig && (s.keuze !== 'verplaatsen' || s.proef);
    return `<h2 id="nd_kop">${esc([order.nummer, order.klant].filter(Boolean).join(' · '))} gaat niet door</h2>
      <p class="nd-sub">${esc(order.korteWerkomschrijving || order.omschrijving || '')}</p>
      ${s.onbewaard ? '<p class="nd-let">Je hebt wijzigingen die nog niet zijn opgeslagen. Ga je hier verder, dan gaan die verloren.</p>' : ''}
      ${dagen.length > 1 ? `<label class="f">Om welke dag gaat het?<select data-nd="klus" ${s.bezig ? 'disabled' : ''}>${dagen.map(x => `<option value="${esc(x.id)}" ${klus && x.id === klus.id ? 'selected' : ''}>${esc(dagNaam(order, x))}</option>`).join('')}</select></label>`
        : klus ? `<p>Gepland op <b>${esc(dagNaam(order, klus))}</b>.</p>` : order.werkvoorraad ? '<p>Deze opdracht staat in de Voorraad.</p>' : ''}
      <fieldset class="nd-keuzes"><legend>Wat moet er gebeuren?</legend>${opties.map(x => `<div class="nd-keuze ${s.keuze === x.id ? 'aan' : ''}">
        <label><input type="radio" name="nd_keuze" data-nd="keuze" value="${x.id}" ${s.keuze === x.id ? 'checked' : ''} ${x.nee || s.bezig ? 'disabled' : ''}><b>${esc(x.naam)}</b></label>
        ${x.nee ? `<small>${esc(x.nee)}</small>` : ''}
        ${s.keuze === x.id && !x.nee ? `${x.id === 'verplaatsen' ? `<label class="f">Nieuwe dag<input type="date" data-nd="datum" min="${esc(vandaag)}" value="${esc(s.datum)}" ${s.bezig ? 'disabled' : ''}></label>` : ''}
          <ul aria-live="polite" data-deel="gevolg">${(x.id === 'verplaatsen' && s.zoekt ? ['Even kijken wie en wat er dan kan…'] : gevolgen(x.id, order, klus, vandaag, s.proef)).map(regel).join('')}</ul>` : ''}</div>`).join('')}</fieldset>
      <div data-deel="fout">${s.fout ? `<p class="nd-let" role="alert">${esc(s.fout)}</p>` : ''}</div>
      <div class="wo-annuleer-knoppen" data-deel="knoppen"><button type="button" class="btn" data-nd="sluit">Sluiten</button>
        <button type="button" class="btn ${k && k.rood ? 'danger' : 'primary'}" data-nd="ja" ${klaar ? '' : 'disabled'}>${s.bezig ? 'Bezig…' : esc(k ? k.knop : 'Kies eerst wat er moet gebeuren')}</button></div>`;
  }

  const foutTekst = e => e.status === 412 ? 'Iemand anders heeft deze opdracht net gewijzigd. Hieronder staat de nieuwste stand, controleer die en kies opnieuw.'
    : e.status === 403 ? 'Je hebt geen recht om deze opdracht te wijzigen.' : String(e.message || 'Er ging iets mis.').replace(/ \(\d{3}\)\.$/, '');

  /* o: { request, orderId, klusId, onbewaard, toast, klaar(resultaat) } */
  async function open(o) {
    const pad = '/api/planning/werkopdrachten/' + encodeURIComponent(o.orderId);
    const s = { order: null, klus: null, begonnen: false, keuze: '', datum: '', proef: null, zoekt: false, bezig: false, fout: '', onbewaard: !!o.onbewaard, vandaag: vandaagNu() };
    let venster = null, vraag = 0;
    const teken = () => {
      if (!venster) return;
      const f = document.activeElement, sleutel = f && venster.contains(f) && f.dataset && f.dataset.nd ? `[data-nd="${f.dataset.nd}"]${f.type === 'radio' ? `[value="${f.value}"]` : ''}` : '';
      /* tijdens het typen van een datum het veld zelf laten staan, anders springt de cursor weg */
      if (sleutel === '[data-nd="datum"]' && !s.bezig) {
        const nieuw = document.createElement('div'); nieuw.innerHTML = vensterHTML(s);
        const delen = ['gevolg', 'fout', 'knoppen'].map(x => [venster.querySelector(`[data-deel="${x}"]`), nieuw.querySelector(`[data-deel="${x}"]`)]);
        if (delen.every(([a, b]) => a && b)) { delen.forEach(([a, b]) => { a.innerHTML = b.innerHTML; }); return; }
      }
      venster.innerHTML = vensterHTML(s);
      if (sleutel) venster.querySelector(sleutel)?.focus();
    };
    const klusPad = () => '/api/planning/planbord/klussen/' + encodeURIComponent(s.klus.id);
    /* is de ploeg al vertrokken? De server weet dat, met reistijd en al */
    async function kiesKlus(id) {
      const dagen = komend(s.order, s.vandaag), k = dagen.find(x => x.id === id) || dagen[0] || null, nr = ++vraag;
      s.klus = k; s.proef = null; s.zoekt = false; s.begonnen = false;
      if (k) { const v = await o.request('/api/planning/planbord/klussen/' + encodeURIComponent(k.id) + '/venster'); if (nr !== vraag) return; s.begonnen = v.status !== 'gepland'; }
      if ((keuzes(s.order, s.klus, s.vandaag, s.begonnen).find(x => x.id === s.keuze) || {}).nee) s.keuze = '';
      if (s.keuze === 'verplaatsen' && s.datum) await probeer();
    }
    async function laad(klusId) { s.order = await o.request(pad); await kiesKlus(klusId); }
    const verplaats = proef => o.request(klusPad() + '/verplaatsen', { method: 'POST', headers: { 'Content-Type': 'application/json', 'If-Match': s.order.eTag }, body: JSON.stringify({ datum: s.datum, proef }) });
    async function fout(e) {
      s.fout = foutTekst(e); s.proef = null;
      if (e.status === 412) { try { s.keuze = ''; await laad(s.klus && s.klus.id); } catch (x) { s.fout = foutTekst(x); } }
    }
    async function probeer() {
      const nr = ++vraag; s.proef = null; s.fout = ''; s.zoekt = false;
      if (!s.datum) return;
      if (s.datum < s.vandaag) { s.fout = 'Kies vandaag of een latere dag.'; return; }
      s.zoekt = true; teken();
      try { const datum = s.datum, p = await verplaats(true); if (nr === vraag) s.proef = { datum, nietMee: p.nietMee || [] }; } catch (e) { if (nr === vraag) await fout(e); }
      if (nr === vraag) s.zoekt = false;
    }
    async function uitvoeren() {
      if (s.bezig || !s.keuze) return;
      const { keuze, klus, order } = s, nr = order.nummer || 'De opdracht';
      s.bezig = true; s.fout = ''; teken();
      try {
        let tekst;
        if (keuze === 'verplaatsen') {
          const r = await verplaats(false), los = (r.nietMee || []).map(x => x.naam);
          tekst = nr + ' is verplaatst van ' + datumKort(dagVan(klus)) + ' naar ' + datumKort(s.datum) + '.' + (los.length ? ' Niet mee: ' + opsom(los) + '.' : '');
        } else if (keuze === 'dag') {
          await o.request(klusPad(), { method: 'DELETE', headers: { 'If-Match': order.eTag } });
          tekst = nr + ': ' + datumKort(dagVan(klus)) + ' is vervallen.';
        } else {
          await o.request(pad + '/' + keuze, { method: 'POST', headers: { 'If-Match': order.eTag } });
          tekst = nr + (keuze === 'annuleren' ? ' is geannuleerd. Het nummer blijft bewaard.' : ' staat weer in de Voorraad.');
        }
        venster.close(); o.toast(tekst);
        if (o.klaar) await o.klaar({ keuze, datum: s.datum });
      } catch (e) { s.bezig = false; await fout(e); teken(); }
    }

    try { await laad(o.klusId); } catch (e) { o.toast('Opdracht laden mislukt: ' + foutTekst(e), true); return; }
    venster = document.createElement('dialog');
    venster.className = 'wo-annuleer niet-door'; venster.setAttribute('aria-labelledby', 'nd_kop');
    venster.addEventListener('click', e => {
      const knop = e.target.closest ? e.target.closest('button[data-nd]') : null; if (!knop) return;
      if (knop.dataset.nd === 'sluit' && !s.bezig) venster.close();
      if (knop.dataset.nd === 'ja') uitvoeren();
    });
    venster.addEventListener('change', async e => {
      const d = e.target.dataset && e.target.dataset.nd, v = e.target.value; if (!d || s.bezig) return;
      s.fout = '';
      try {
        if (d === 'keuze') { s.keuze = v; teken(); if (v === 'verplaatsen' && s.datum) await probeer(); }
        if (d === 'datum') { s.datum = v; await probeer(); }
        if (d === 'klus') await kiesKlus(v);
      } catch (x) { await fout(x); }
      teken();
    });
    venster.addEventListener('cancel', e => { if (s.bezig) e.preventDefault(); });
    venster.addEventListener('close', () => venster.remove());
    document.body.append(venster); teken(); venster.showModal();
  }

  window.VsvkNietDoor = { open, model: { komend, gevolgen, keuzes, vensterHTML } };
})();
