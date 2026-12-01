create table if not exists werkopdrachten (
  id uuid primary key default gen_random_uuid(),
  nummer varchar(50) not null unique,
  klant_id integer not null references klanten(id) on delete restrict,
  omschrijving varchar(500) not null,
  start_datum date not null,
  eind_datum date not null,
  is_optie boolean not null default false,
  kleur varchar(20) not null default '#2f8a5b',
  version bigint not null default 1,
  constraint ck_werkopdrachten_datum check (eind_datum >= start_datum)
);
create index if not exists ix_werkopdrachten_periode on werkopdrachten(start_datum, eind_datum);
create table if not exists werkopdracht_teller (
  id smallint primary key default 1 check (id = 1),
  last_seq integer not null default 0
);
insert into werkopdracht_teller(id, last_seq) values (1, 0) on conflict (id) do nothing;
alter table werkopdrachten add column if not exists optie_tot date;
alter table werkopdrachten add column if not exists vestiging_id uuid references vestigingen(id) on delete restrict;
alter table werkopdrachten add column if not exists geannuleerd boolean not null default false;
alter table werkopdrachten add column if not exists voorraad boolean not null default false;
alter table werkopdrachten add column if not exists soort varchar(20) not null default 'regie';
alter table werkopdrachten add column if not exists intern_projectnummer varchar(100);
alter table werkopdrachten add column if not exists besteller_id integer references klant_contactpersonen(id) on delete set null;
alter table werkopdrachten add column if not exists besteller_naam varchar(255);
alter table werkopdrachten add column if not exists besteller_telefoon varchar(50);
alter table werkopdrachten add column if not exists besteller_email varchar(255);
alter table werkopdrachten add column if not exists optie_reden text;
alter table werkopdrachten add column if not exists weekend_overslaan boolean not null default true;
alter table werkopdrachten add column if not exists geschatte_uren integer;
alter table werkopdrachten add column if not exists uiterlijk_klaar date;
alter table werkopdrachten add column if not exists prioriteit varchar(20) not null default 'normaal';
alter table werkopdrachten add column if not exists korte_werkomschrijving varchar(500);
alter table werkopdrachten add column if not exists werk_inhoud text;
alter table werkopdrachten add column if not exists instructies text;
alter table werkopdrachten add column if not exists werkadres varchar(500);
alter table werkopdrachten add column if not exists werk_postcode varchar(10);
alter table werkopdrachten add column if not exists werk_plaats varchar(100);
alter table werkopdrachten add column if not exists gps_locatie varchar(500);
alter table werkopdrachten add column if not exists contact_locatie_naam varchar(255);
alter table werkopdrachten add column if not exists contact_locatie_telefoon varchar(50);
alter table werkopdrachten add column if not exists start_op_locatie time;
alter table werkopdrachten add column if not exists eind_op_locatie time;
alter table werkopdrachten add column if not exists pauze_minuten integer not null default 30;
alter table werkopdrachten add column if not exists meerdere_diensten boolean not null default false;
do $$ begin
  alter table werkopdrachten add constraint ck_werkopdrachten_soort check (soort in ('regie','aangenomen'));
exception when duplicate_object then null;
end $$;
do $$ begin
  alter table werkopdrachten add constraint ck_werkopdrachten_prioriteit check (prioriteit in ('hoog','normaal','laag'));
exception when duplicate_object then null;
end $$;
create index if not exists ix_werkopdrachten_vestiging on werkopdrachten(vestiging_id);

create table if not exists klussen (
  id uuid primary key default gen_random_uuid(),
  werkopdracht_id uuid not null references werkopdrachten(id) on delete cascade,
  omschrijving varchar(500) not null,
  start_datum date not null,
  eind_datum date not null,
  benodigde_medewerkers integer not null default 1,
  start_tijd time,
  eind_tijd time,
  sorteervolgorde integer not null default 0,
  constraint ck_klussen_datum check (eind_datum >= start_datum),
  constraint ck_klussen_benodigd check (benodigde_medewerkers > 0)
);
create index if not exists ix_klussen_werkopdracht_sorteer on klussen(werkopdracht_id, sorteervolgorde);
alter table klussen add column if not exists datum date;
alter table klussen add column if not exists reis_heen interval;
alter table klussen add column if not exists reis_terug interval;
alter table klussen add column if not exists pauze_minuten integer not null default 30;
alter table klussen add column if not exists dienst_naam varchar(200);

create table if not exists klus_behoeften (
  id uuid primary key default gen_random_uuid(),
  klus_id uuid not null references klussen(id) on delete cascade,
  aantal integer not null,
  rol varchar(200),
  skill varchar(200),
  constraint ck_klus_behoeften_aantal check (aantal > 0)
);
alter table klus_behoeften add column if not exists materieel_id uuid references materieel(id) on delete restrict;
alter table klus_behoeften add column if not exists materieelgroep_id uuid references materieelgroep(id) on delete restrict;
alter table klus_behoeften add column if not exists losse_verhuur boolean not null default false;
alter table klus_behoeften add column if not exists soort varchar(20) not null default 'mens';
update klus_behoeften
set soort = 'materieel'
where materieel_id is not null or materieelgroep_id is not null;
update klus_behoeften kb
set soort = 'materieel',
    materieelgroep_id = coalesce(kb.materieelgroep_id, mg.id)
from materieelgroep mg
where lower(mg.omschrijving) = lower(kb.rol)
  and (kb.materieel_id is null and kb.materieelgroep_id is null);
with duplicate_needs as (
  select id, row_number() over (
    partition by klus_id, soort, rol, skill, materieel_id, materieelgroep_id, losse_verhuur
    order by aantal desc, id
  ) as position
  from klus_behoeften
)
delete from klus_behoeften kb
using duplicate_needs duplicate
where kb.id = duplicate.id and duplicate.position > 1;
update klussen k
set benodigde_medewerkers = coalesce((
  select sum(kb.aantal) from klus_behoeften kb
  where kb.klus_id = k.id and kb.soort = 'mens'
), 0)
where exists(select 1 from klus_behoeften kb where kb.klus_id = k.id);
do $$ begin
  alter table klus_behoeften add constraint ck_klus_behoeften_soort check (soort in ('mens','materieel'));
exception when duplicate_object then null;
end $$;
create index if not exists ix_klus_behoeften_klus_id on klus_behoeften(klus_id);

create table if not exists werkopdracht_ordernummers (
  id uuid primary key default gen_random_uuid(),
  werkopdracht_id uuid not null references werkopdrachten(id) on delete cascade,
  nummer varchar(100) not null,
  sorteervolgorde integer not null default 0
);
create index if not exists ix_werkopdracht_ordernummers_wo on werkopdracht_ordernummers(werkopdracht_id);

create table if not exists werkopdracht_vrije_dagen (
  werkopdracht_id uuid not null references werkopdrachten(id) on delete cascade,
  datum date not null,
  primary key (werkopdracht_id, datum)
);

create table if not exists werkopdracht_materialen (
  id uuid primary key default gen_random_uuid(),
  werkopdracht_id uuid not null references werkopdrachten(id) on delete cascade,
  aantal numeric(12,2) not null,
  artikel_id uuid references artikelen(id) on delete restrict,
  omschrijving varchar(500),
  eenheid varchar(50),
  constraint ck_werkopdracht_materialen_aantal check (aantal > 0)
);
create index if not exists ix_werkopdracht_materialen_wo on werkopdracht_materialen(werkopdracht_id);

create table if not exists inhuurmedewerkers (
  id uuid primary key default gen_random_uuid(),
  leverancier_id integer not null references leveranciers(id) on delete restrict,
  naam varchar(255) not null,
  functie varchar(200),
  telefoon varchar(50),
  email varchar(255),
  actief boolean not null default true,
  version bigint not null default 1,
  constraint ck_inhuurmedewerkers_naam check (btrim(naam) <> '')
);
create index if not exists ix_inhuurmedewerkers_leverancier_naam on inhuurmedewerkers(leverancier_id, naam);

create table if not exists inzet (
  id uuid primary key default gen_random_uuid(),
  klus_id uuid not null references klussen(id) on delete cascade,
  datum date not null,
  medewerker_id uuid references user_information(keycloak_sub) on delete restrict,
  inhuurmedewerker_id uuid references inhuurmedewerkers(id) on delete restrict,
  start_tijd time,
  eind_tijd time,
  constraint ck_inzet_resource check (
    (medewerker_id is not null and inhuurmedewerker_id is null) or
    (medewerker_id is null and inhuurmedewerker_id is not null))
);
create index if not exists ix_inzet_klus_datum on inzet(klus_id, datum);
create index if not exists ix_inzet_medewerker_datum on inzet(medewerker_id, datum);
create index if not exists ix_inzet_inhuurmedewerker_datum on inzet(inhuurmedewerker_id, datum);
alter table inzet add column if not exists actief boolean not null default true;
drop index if exists ux_inzet_intern;
create unique index ux_inzet_intern on inzet(klus_id, datum, medewerker_id)
  where medewerker_id is not null and actief;
drop index if exists ux_inzet_inhuur;
create unique index ux_inzet_inhuur on inzet(klus_id, datum, inhuurmedewerker_id)
  where inhuurmedewerker_id is not null and actief;
drop index if exists ux_inzet_intern_per_dag;
drop index if exists ux_inzet_inhuur_per_dag;

create table if not exists klus_materieelinzet (
  id uuid primary key default gen_random_uuid(),
  klus_id uuid not null references klussen(id) on delete cascade,
  datum date not null,
  materieel_id uuid not null references materieel(id) on delete restrict
);
create unique index if not exists ux_klus_materieelinzet on klus_materieelinzet(klus_id, datum, materieel_id);
create index if not exists ix_klus_materieelinzet_materieel_datum on klus_materieelinzet(materieel_id, datum);
alter table klus_materieelinzet add column if not exists medewerker_id uuid
  references user_information(keycloak_sub) on delete set null;

create table if not exists werkbonnen (
  id uuid primary key default gen_random_uuid(),
  inzet_id uuid not null unique references inzet(id) on delete cascade,
  nummer varchar(50) not null unique,
  status varchar(30) not null,
  gewijzigd_na_uitgifte boolean not null default false,
  uitgereikt_op timestamptz,
  binnen_op timestamptz,
  constraint ck_werkbonnen_status check (status in (
    'niet_geprint', 'aangemaakt', 'uitgereikt', 'retour', 'verwerkt', 'vervallen', 'binnen'))
);
alter table werkbonnen add column if not exists oud_nummer varchar(50);
alter table werkbonnen drop constraint if exists ck_werkbonnen_status;
update werkbonnen set status = 'aangemaakt' where status = 'niet_geprint';
alter table werkbonnen add constraint ck_werkbonnen_status check (status in (
  'aangemaakt', 'uitgereikt', 'retour', 'verwerkt', 'vervallen', 'binnen'));

create table if not exists ploegen (
  id uuid primary key default gen_random_uuid(),
  naam varchar(200) not null,
  vestiging_id uuid references vestigingen(id) on delete restrict,
  version bigint not null default 1,
  constraint ck_ploegen_naam check (btrim(naam) <> '')
);
create index if not exists ix_ploegen_vestiging_naam on ploegen(vestiging_id, naam);

create table if not exists ploeg_leden (
  ploeg_id uuid not null references ploegen(id) on delete cascade,
  medewerker_id uuid not null references user_information(keycloak_sub) on delete cascade,
  sorteervolgorde integer not null default 0,
  primary key (ploeg_id, medewerker_id)
);
create index if not exists ix_ploeg_leden_medewerker on ploeg_leden(medewerker_id);

create table if not exists ploeg_materieel (
  ploeg_id uuid not null references ploegen(id) on delete cascade,
  materieel_id uuid not null references materieel(id) on delete cascade,
  medewerker_id uuid references user_information(keycloak_sub) on delete set null,
  sorteervolgorde integer not null default 0,
  primary key (ploeg_id, materieel_id)
);
create index if not exists ix_ploeg_materieel_materieel on ploeg_materieel(materieel_id);

create table if not exists klus_materialen (
  id uuid primary key default gen_random_uuid(),
  klus_id uuid not null references klussen(id) on delete cascade,
  artikel_id uuid references artikelen(id) on delete restrict,
  aantal numeric(12,2) not null,
  omschrijving varchar(500),
  eenheid varchar(50),
  constraint ck_klus_materialen_aantal check (aantal > 0),
  constraint ck_klus_materialen_bron check (artikel_id is not null or nullif(btrim(omschrijving), '') is not null)
);
alter table klussen add column if not exists verwijderd boolean not null default false;
create index if not exists ix_klus_materialen_klus_id on klus_materialen(klus_id);

create table if not exists klus_inhuurregels (
  id uuid primary key default gen_random_uuid(),
  klus_id uuid not null references klussen(id) on delete cascade,
  soort varchar(20) not null,
  status varchar(20) not null,
  functie varchar(200),
  naam varchar(255),
  telefoon varchar(50),
  leverancier_id integer references leveranciers(id) on delete restrict,
  contractnummer varchar(100) not null,
  bedrag numeric(12,2),
  eenheid varchar(50),
  aantal numeric(12,2),
  materieelgroep_id uuid references materieelgroep(id) on delete restrict,
  materieel_id uuid references materieel(id) on delete restrict,
  bediener_id uuid references user_information(keycloak_sub) on delete restrict,
  artikel_id uuid references artikelen(id) on delete restrict,
  constraint ck_klus_inhuurregels_soort check (soort in ('personeel','materieel','materiaal')),
  constraint ck_klus_inhuurregels_status check (
    (soort = 'personeel' and status in ('aangevraagd','bevestigd','aanwezig')) or
    (soort = 'materieel' and status in ('aangevraagd','bevestigd','geleverd','retour')) or
    (soort = 'materiaal' and status in ('besteld','geleverd'))),
  constraint ck_klus_inhuurregels_contract check (btrim(contractnummer) <> ''),
  constraint ck_klus_inhuurregels_bedrag check (bedrag is null or bedrag >= 0),
  constraint ck_klus_inhuurregels_aantal check (aantal is null or aantal > 0)
);
create index if not exists ix_klus_inhuurregels_klus_id on klus_inhuurregels(klus_id);
create index if not exists ix_klus_inhuurregels_leverancier on klus_inhuurregels(leverancier_id);

create table if not exists klus_tarieven (
  klus_id uuid primary key references klussen(id) on delete cascade,
  standaard_tarief_id integer references standaard_tarieven(id) on delete restrict,
  klant_tarief_id integer references klant_afwijkende_tarieven(id) on delete restrict,
  naam varchar(255) not null,
  bedrag numeric(12,2) not null check (bedrag >= 0),
  eenheid varchar(50) not null,
  constraint ck_klus_tarieven_bron check (
    (standaard_tarief_id is not null and klant_tarief_id is null) or
    (standaard_tarief_id is null and klant_tarief_id is not null))
);

-- Digitaliseren: de uren en extra's van de papieren werkbon, 1-op-1 overgenomen (eigen versieteller).
create table if not exists werkbon_registraties (
  werkbon_id uuid primary key references werkbonnen(id) on delete cascade,
  start_tijd time,
  eind_tijd time,
  reistijd_min integer,
  pauze_min integer,
  opmerking text,
  overgenomen_door text,
  overgenomen_op timestamptz,
  origineel_start time,
  origineel_eind time,
  origineel_reistijd_min integer,
  origineel_pauze_min integer,
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text not null,
  constraint ck_werkbon_registraties_version check (version > 0),
  constraint ck_werkbon_registraties_minuten check (
    (reistijd_min is null or reistijd_min between 0 and 1440) and (pauze_min is null or pauze_min between 0 and 1440))
);
create table if not exists werkbon_registratie_extra (
  werkbon_id uuid not null references werkbon_registraties(werkbon_id) on delete cascade,
  volgorde integer not null,
  omschrijving varchar(300) not null default '',
  aantal varchar(30) not null default '',
  eenheid varchar(30) not null default '',
  primary key (werkbon_id, volgorde)
);

-- Materieelcategorieën: hoofdindeling voor de planning (Wie & wat nodig, drukte, voorstellen op het planbord).
-- Een machine kan optioneel aan één categorie hangen; de materieelgroep uit de import blijft als detail bestaan.
create table if not exists materieelcategorie (
  id uuid primary key default gen_random_uuid(),
  naam varchar(100) not null,
  volgorde integer not null default 0,
  constraint ck_materieelcategorie_naam check (btrim(naam) <> '' and naam = btrim(naam))
);
create unique index if not exists ux_materieelcategorie_naam on materieelcategorie (lower(naam));
insert into materieelcategorie (naam, volgorde)
select v.naam, v.volgorde from (values ('Aanhanger', 0), ('Graafmachine', 1), ('Klein materieel', 2), ('Voertuig', 3)) as v(naam, volgorde)
where not exists (select 1 from materieelcategorie);

alter table materieel add column if not exists materieelcategorie_id uuid references materieelcategorie(id) on delete set null;
create index if not exists ix_materieel_materieelcategorie on materieel(materieelcategorie_id);
alter table klus_behoeften add column if not exists materieelcategorie_id uuid references materieelcategorie(id) on delete restrict;

-- Bestaande behoeften op een materieelgroep omzetten zodra alle machines van die groep in één categorie zitten.
-- (Dezelfde omzetting draait opnieuw na het indelen van materieel; de versie van de werkopdracht gaat mee omhoog.)
with groep as (
  select m.materieelgroep_id as groep_id, (array_agg(distinct m.materieelcategorie_id))[1] as categorie_id
  from materieel m where m.materieelgroep_id is not null
  group by m.materieelgroep_id
  having count(*) = count(m.materieelcategorie_id) and count(distinct m.materieelcategorie_id) = 1
), omgezet as (
  update klus_behoeften kb set materieelcategorie_id = groep.categorie_id, rol = c.naam
  from groep join materieelcategorie c on c.id = groep.categorie_id
  where kb.soort = 'materieel' and kb.materieelcategorie_id is null and kb.materieelgroep_id = groep.groep_id
  returning kb.klus_id
)
update werkopdrachten wo set version = wo.version + 1
where wo.id in (select k.werkopdracht_id from klussen k join omgezet on omgezet.klus_id = k.id);

-- Werkbonnen › Inkoop: de overgetikte tijden (vertrek vestiging, aankomst werk, vertrek werk, terug vestiging)
-- en het vaststellen van de inkoop per werkbon. Staan in dezelfde rij als de registratie (zelfde versieteller).
alter table werkbon_registraties
  add column if not exists vertrek time,
  add column if not exists aankomst time,
  add column if not exists vertrek_werk time,
  add column if not exists terug time,
  add column if not exists inkoop_min integer,
  add column if not exists inkoop_reden text,
  add column if not exists inkoop_vast_op timestamptz,
  add column if not exists inkoop_vast_door text,
  add column if not exists inkoop_vast_min integer;
alter table werkbon_registraties drop constraint if exists ck_werkbon_registraties_inkoop;
alter table werkbon_registraties add constraint ck_werkbon_registraties_inkoop check (
  (inkoop_min is null or inkoop_min between 0 and 1440) and (inkoop_vast_min is null or inkoop_vast_min between 0 and 1440));
-- Bestaande registraties: start = vertrek, eind = terug, reistijd half heen en half terug.
update werkbon_registraties set
  vertrek = start_tijd,
  aankomst = start_tijd + make_interval(mins => coalesce(reistijd_min, 0) / 2),
  vertrek_werk = eind_tijd - make_interval(mins => coalesce(reistijd_min, 0) - coalesce(reistijd_min, 0) / 2),
  terug = eind_tijd
where vertrek is null and start_tijd is not null and eind_tijd is not null;

-- Werkbonnen › Verkoop: stamgegevens voor bedragen (contract/uurloon/functie per medewerker, prijzen per machine),
-- verkoop-uren en functie per werkbon, en de urenstaat per werkopdracht per dag (goedkeuren).
create table if not exists planning_medewerker_contract (
  medewerker_id text primary key,
  contract varchar(20) not null default 'loondienst',
  uurloon numeric(10,2),
  functie_id integer references functies(id) on delete set null,
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text,
  constraint ck_planning_medewerker_contract check (contract in ('loondienst', 'nuluren', 'zzp')),
  constraint ck_planning_medewerker_uurloon check (uurloon is null or uurloon between 0 and 1000)
);
create table if not exists materieel_prijs (
  materieel_id uuid primary key references materieel(id) on delete cascade,
  per varchar(5) not null default 'dag',
  uurprijs numeric(10,2),
  dagprijs numeric(10,2),
  weekprijs numeric(10,2),
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text,
  constraint ck_materieel_prijs_per check (per in ('uur', 'dag', 'week')),
  constraint ck_materieel_prijs_bedrag check (
    (uurprijs is null or uurprijs between 0 and 100000) and (dagprijs is null or dagprijs between 0 and 100000)
    and (weekprijs is null or weekprijs between 0 and 100000))
);
alter table werkbon_registraties
  add column if not exists verkoop_min integer,
  add column if not exists functie_id integer;
alter table werkbon_registraties drop constraint if exists ck_werkbon_registraties_verkoop;
alter table werkbon_registraties add constraint ck_werkbon_registraties_verkoop check (verkoop_min is null or verkoop_min between 0 and 1440);
create table if not exists urenstaten (
  werkopdracht_id uuid not null references werkopdrachten(id) on delete cascade,
  datum date not null,
  status varchar(20) not null default 'open',
  mat_min jsonb not null default '{}'::jsonb,
  extra jsonb not null default '[]'::jsonb,
  snapshot jsonb,
  tot_verkoop numeric(12,2),
  tot_inkoop numeric(12,2),
  regie boolean,
  goedgekeurd_op timestamptz,
  goedgekeurd_door text,
  proforma_id uuid,
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text,
  primary key (werkopdracht_id, datum),
  constraint ck_urenstaten_status check (status in ('open', 'goedgekeurd'))
);
