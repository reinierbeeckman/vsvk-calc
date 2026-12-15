/* Kaart met pinnetje bij de werkopdracht (stap Werk).
 * Achtergrondkaart en adressen: PDOK (Kadaster), zonder sleutel. Leaflet staat in vendor/leaflet en wordt pas geladen als de kaart nodig is.
 * De kaart is één element dat bewaard blijft: bij opnieuw tekenen van het formulier wordt het teruggezet in plaats van herladen. */
(function () {
  'use strict';
  const TEGELS = 'https://service.pdok.nl/brt/achtergrondkaart/wmts/v2_0/standaard/EPSG:3857/{z}/{x}/{y}.png';
  const ZOEK = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
  const NEDERLAND = [52.15, 5.38];
  let leaflet = null, vak = null, kaart = null, pin = null, beurt = 0, opPin = null, magWijzigen = false, getoond = '';
  const gevonden = new Map();

  /* 'POINT(lon lat)' → [lat, lon]; null als het geen punt is */
  function punt(wkt) {
    const m = /^POINT\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)$/i.exec(String(wkt || '').trim());
    return m ? [+m[2], +m[1]] : null;
  }
  const alsTekst = (lat, lon) => lat.toFixed(5) + ', ' + lon.toFixed(5);

  /* adres opzoeken: { plek: [lat, lon], naam, precies } of null als er niets gevonden is; een storing geeft een fout */
  async function zoekAdres(adres, haal = (...a) => fetch(...a)) {
    const q = String(adres || '').trim(); if (!q) return null;
    if (gevonden.has(q)) return gevonden.get(q);
    const antwoord = await haal(ZOEK + '?' + new URLSearchParams({ q, rows: '1', fl: 'weergavenaam,type,centroide_ll' }), { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!antwoord.ok) throw new Error('Adres zoeken mislukt (' + antwoord.status + ')');
    const doc = (((await antwoord.json()) || {}).response || {}).docs || [], plek = doc[0] && punt(doc[0].centroide_ll);
    const uit = plek ? { plek, naam: doc[0].weergavenaam || q, precies: doc[0].type === 'adres' } : null;
    gevonden.set(q, uit); return uit;
  }

  function laadLeaflet() {
    if (!leaflet) leaflet = new Promise((klaar, fout) => {
      const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/planning/vendor/leaflet/leaflet.css'; document.head.append(css);
      const js = document.createElement('script'); js.src = '/planning/vendor/leaflet/leaflet.js';
      js.onload = () => klaar(window.L); js.onerror = () => { leaflet = null; fout(new Error('Kaart laden mislukt')); };
      document.head.append(js);
    });
    return leaflet;
  }
  const PIN = '<svg viewBox="0 0 28 38" width="28" height="38" aria-hidden="true"><path d="M14 1C6.8 1 1 6.8 1 14c0 9.5 13 23 13 23s13-13.5 13-23C27 6.8 21.2 1 14 1z" fill="#ff4e02" stroke="#fff" stroke-width="2"/><circle cx="14" cy="14" r="5" fill="#fff"/></svg>';

  function bouw(L) {
    vak = document.createElement('div'); vak.className = 'wkaartvlak';
    kaart = L.map(vak, { center: NEDERLAND, zoom: 7, minZoom: 6, maxZoom: 19, scrollWheelZoom: false, attributionControl: true });
    kaart.attributionControl.setPrefix(false);
    L.tileLayer(TEGELS, { minZoom: 6, maxZoom: 19, attribution: 'Kaartgegevens © Kadaster', referrerPolicy: 'no-referrer' }).addTo(kaart);
    kaart.on('click', e => { if (magWijzigen) zet(e.latlng); });
  }
  function zet(ll) { beurt++; plaats(window.L, [ll.lat, ll.lng]); opPin?.(alsTekst(ll.lat, ll.lng)); }
  function plaats(L, plek) {
    if (!plek) { if (pin) { pin.remove(); pin = null; } return; }
    if (!pin) {
      pin = L.marker(plek, { icon: L.divIcon({ className: 'wpin', html: PIN, iconSize: [28, 38], iconAnchor: [14, 37] }), draggable: true, autoPan: true, title: 'Werklocatie', alt: 'Werklocatie' }).addTo(kaart);
      pin.on('dragend', () => zet(pin.getLatLng()));
    } else pin.setLatLng(plek);
    if (pin.dragging) pin.dragging[magWijzigen ? 'enable' : 'disable']();
  }

  /* info = { soort: 'pin' | 'adres' | 'vestiging', q }; geeft de status terug, of null als een nieuwere aanroep het overnam */
  async function toon(host, info, opties) {
    const mijn = ++beurt; opPin = opties.opPin; magWijzigen = !!opties.wijzig;
    let L; try { L = await laadLeaflet(); } catch { return mijn === beurt ? { status: 'storing' } : null; }
    if (mijn !== beurt || !host.isConnected) return null;
    if (!kaart) bouw(L);
    if (vak.parentNode !== host) host.replaceChildren(vak);
    kaart.invalidateSize();
    const sleutel = info.soort + '|' + info.q;
    if (info.soort === 'pin') {
      const plek = info.q.split(',').map(Number);
      plaats(L, plek);
      if (getoond !== sleutel && (!kaart.getBounds().contains(plek) || kaart.getZoom() < 14)) kaart.setView(plek, Math.max(kaart.getZoom(), 17));
      getoond = sleutel; return { status: 'pin' };
    }
    let r = null;
    try { r = info.q ? await zoekAdres(info.q) : null; } catch { if (mijn !== beurt) return null; plaats(L, null); getoond = ''; return { status: 'storing' }; }
    if (mijn !== beurt) return null;
    // de vestiging is alleen het startpunt van de kaart, geen werklocatie: dus zonder pinnetje
    plaats(L, r && info.soort === 'adres' ? r.plek : null);
    if (getoond !== sleutel) kaart.setView(r ? r.plek : NEDERLAND, r ? (info.soort === 'adres' && r.precies ? 17 : 14) : 7);
    getoond = sleutel;
    return r ? { status: 'gevonden', naam: r.naam, precies: r.precies } : { status: 'onbekend' };
  }
  window.VsvkWerkKaart = { toon, model: { punt, alsTekst, zoekAdres } };
}());
