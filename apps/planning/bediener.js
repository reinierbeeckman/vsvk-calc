(function () {
  'use strict';

  /*
   * Bediener bij materieel.
   * Elk materieelstuk op een klus heeft een bediener nodig: een eigen medewerker of een inhuurmedewerker
   * die die dag ook op de klus staat. Uitzonderingen: materieel dat in de werkopdracht op "losse verhuur" staat, en een klus
   * die bewust 0 medewerkers nodig heeft en waar niemand op staat (alleen materieel): daar hoort geen bediener bij.
   * Planbord, Werkbonnen en Overzicht gebruiken deze regels, zodat ze overal hetzelfde tellen.
   */

  const pad = n => String(n).padStart(2, '0');
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const vandaag = () => iso(new Date());
  const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); const x = new Date(y, m - 1, d); x.setDate(x.getDate() + n); return iso(x); };

  /* materieelId → materieelgroep, uit /werkopdrachten/form-referenties */
  function groepVan(refs) {
    const m = new Map();
    for (const x of (refs && refs.materieel) || []) m.set(x.id, x.groepId);
    return m;
  }

  function isVerhuur(order, mi, groepen) {
    const lijnen = (order && order.materieel) || [];
    const eigen = lijnen.filter(l => l.materieelId && l.materieelId === mi.materieelId);
    if (eigen.length) return eigen.every(l => !!l.losseVerhuur);
    const g = groepen && groepen.get ? groepen.get(mi.materieelId) : null;
    const vanGroep = g ? lijnen.filter(l => l.materieelGroepId === g) : [];
    return vanGroep.length > 0 && vanGroep.every(l => !!l.losseVerhuur);
  }

  /* Bewust 0/0 mensen: de klus vraagt geen medewerkers en er staat niemand op, dan is er ook niemand om materieel mee te nemen. */
  function zonderMensen(job, datum) {
    const nodig = (job.behoeften || []).filter(n => (n.soort || 'mens') === 'mens').reduce((a, n) => a + (+n.aantal || 0), 0) || +job.benodigdeMedewerkers;
    if (nodig !== 0) return false; // ook false als het aantal onbekend is (NaN)
    return !(job.inzetten || []).some(i => (!i.datum || !datum || i.datum === datum) && (i.medewerkerId || i.inhuurmedewerkerId));
  }

  /* de gekoppelde bediener telt alleen als die persoon die dag ook op de klus staat */
  function opKlus(job, datum, mi) {
    const inz = (job.inzetten || []).filter(i => !i.datum || !datum || i.datum === datum);
    if (mi.medewerkerId) return inz.some(i => i.medewerkerId === mi.medewerkerId);
    if (mi.inhuurmedewerkerId) return inz.some(i => i.inhuurmedewerkerId === mi.inhuurmedewerkerId);
    return false;
  }

  function stukken(order, job, groepen) {
    const datum = job.datum || job.startDatum, geenMensen = zonderMensen(job, datum);
    return (job.materieelInzetten || []).filter(m => !m.datum || !datum || m.datum === datum).map(m => ({
      id: m.materieelId, naam: m.materieel || 'Materieel', verhuur: isVerhuur(order, m, groepen) || geenMensen, bediend: opKlus(job, datum, m)
    }));
  }
  const ontbreekt = (order, job, groepen) => stukken(order, job, groepen).filter(s => !s.verhuur && !s.bediend);
  const tekst = lijst => 'Bediener ontbreekt: ' + lijst.map(s => s.naam).join(', ');

  /* de melding valt op zodra de mensen rond zijn of de klus vandaag/morgen is */
  const dringend = (datum, mensenRond) => !!mensenRond || (!!datum && datum <= addDays(vandaag(), 1));

  window.VsvkBediener = { groepVan, isVerhuur, zonderMensen, opKlus, stukken, ontbreekt, tekst, dringend };
}());
