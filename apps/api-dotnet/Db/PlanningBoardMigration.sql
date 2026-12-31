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

-- Urenstaat als relationele regels (geen jsonb): aangepaste materieeluren, extra kosten en de vastgelegde regels bij goedkeuren.
create table if not exists urenstaat_materieel_uren (
  werkopdracht_id uuid not null,
  datum date not null,
  klus_id uuid not null,
  materieel_id uuid not null,
  minuten integer not null,
  primary key (werkopdracht_id, datum, klus_id, materieel_id),
  foreign key (werkopdracht_id, datum) references urenstaten(werkopdracht_id, datum) on delete cascade,
  constraint ck_urenstaat_materieel_uren check (minuten between 0 and 1440)
);
create table if not exists urenstaat_extra (
  id uuid primary key default gen_random_uuid(),
  werkopdracht_id uuid not null,
  datum date not null,
  volgorde integer not null default 0,
  omschrijving varchar(300) not null default '',
  aantal numeric(12,2) not null default 0,
  prijs numeric(12,2) not null default 0,
  eenheid varchar(20),
  foreign key (werkopdracht_id, datum) references urenstaten(werkopdracht_id, datum) on delete cascade,
  constraint ck_urenstaat_extra check (aantal between -100000 and 100000 and prijs between -1000000 and 1000000)
);
create index if not exists ix_urenstaat_extra_dag on urenstaat_extra(werkopdracht_id, datum);
create table if not exists urenstaat_regels (
  id uuid primary key default gen_random_uuid(),
  werkopdracht_id uuid not null,
  datum date not null,
  volgorde integer not null default 0,
  soort varchar(10) not null,
  werkbon_id uuid,
  werkbon_nummer varchar(50),
  medewerker_id text,
  inhuurmedewerker_id uuid,
  klus_id uuid,
  materieel_id uuid,
  code varchar(50),
  naam varchar(300) not null default '',
  functie_id integer,
  functie varchar(200),
  contract varchar(20),
  extern boolean not null default false,
  tijd_txt varchar(20),
  bruto_min integer,
  reis_min integer,
  pauze_min integer,
  aantal numeric(12,2) not null default 0,
  eenheid varchar(20),
  prijs numeric(12,2) not null default 0,
  toeslag numeric(12,2) not null default 0,
  toeslag_txt varchar(200),
  bedrag numeric(12,2) not null default 0,
  afwijkend boolean not null default false,
  reis_deel_min integer,
  noot varchar(200),
  inkoop_min integer,
  inkoop_reden varchar(500),
  inkoop_betaal_min integer,
  inkoop_prijs numeric(12,2),
  inkoop_toeslag numeric(12,2),
  inkoop_bedrag numeric(12,2),
  inkoop_loon numeric(12,2),
  inkoop_uurloon numeric(12,2),
  foreign key (werkopdracht_id, datum) references urenstaten(werkopdracht_id, datum) on delete cascade,
  constraint ck_urenstaat_regels_soort check (soort in ('uren', 'mat', 'extra'))
);
create index if not exists ix_urenstaat_regels_dag on urenstaat_regels(werkopdracht_id, datum);
create index if not exists ix_urenstaat_regels_inhuur on urenstaat_regels(inhuurmedewerker_id) where contract = 'zzp';

-- Eenmalige omzetting van de eerste (jsonb-)versie van urenstaten naar de relationele tabellen.
do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'urenstaten' and column_name = 'snapshot') then
    insert into urenstaat_materieel_uren (werkopdracht_id, datum, klus_id, materieel_id, minuten)
    select u.werkopdracht_id, u.datum, split_part(e.key, '|', 1)::uuid, split_part(e.key, '|', 2)::uuid, (e.value #>> '{}')::numeric::int
    from urenstaten u, jsonb_each(u.mat_min) e
    where split_part(e.key, '|', 2) ~ '^[0-9a-f-]{36}$' and split_part(e.key, '|', 1) ~ '^[0-9a-f-]{36}$'
    on conflict do nothing;
    insert into urenstaat_extra (werkopdracht_id, datum, volgorde, omschrijving, aantal, prijs, eenheid)
    select u.werkopdracht_id, u.datum, x.n::int, left(coalesce(x.v->>'oms', ''), 300),
      coalesce(nullif(x.v->>'aantal', '')::numeric, 0), coalesce(nullif(x.v->>'prijs', '')::numeric, 0), nullif(x.v->>'eenheid', '')
    from urenstaten u, jsonb_array_elements(u.extra) with ordinality x(v, n);
    insert into urenstaat_regels (werkopdracht_id, datum, volgorde, soort, werkbon_id, werkbon_nummer, naam, functie_id, functie, contract, extern,
      tijd_txt, bruto_min, reis_min, pauze_min, aantal, eenheid, prijs, toeslag, toeslag_txt, bedrag, afwijkend, reis_deel_min,
      inkoop_min, inkoop_reden, inkoop_loon, inkoop_uurloon, inkoop_bedrag)
    select u.werkopdracht_id, u.datum, x.n::int, 'uren', nullif(x.v->>'bonId', '')::uuid, x.v->>'bon', coalesce(x.v->>'naam', ''),
      nullif(x.v->>'functieId', '')::int, x.v->>'functie', x.v->>'contract', coalesce((x.v->>'ext')::boolean, false), x.v->>'tijdTxt',
      (x.v#>>'{bt,tot}')::numeric::int, (x.v#>>'{bt,reis}')::numeric::int, (x.v#>>'{bt,pauze}')::numeric::int,
      coalesce((x.v->>'vMin')::numeric, 0), 'uur', coalesce((x.v->>'prijsV')::numeric, 0), coalesce((x.v->>'toeslagV')::numeric, 0),
      x.v->>'toeslagTxt', coalesce((x.v->>'bedragV')::numeric, 0), coalesce((x.v->>'afwijkend')::boolean, false), (x.v->>'reisDeel')::numeric::int,
      (x.v->>'iMin')::numeric::int, x.v->>'iReden', (x.v->>'iLoon')::numeric, (x.v->>'iUurloon')::numeric, (x.v->>'iBedrag')::numeric
    from urenstaten u, jsonb_array_elements(coalesce(u.snapshot->'rows', '[]'::jsonb)) with ordinality x(v, n)
    where u.snapshot is not null;
    insert into urenstaat_regels (werkopdracht_id, datum, volgorde, soort, klus_id, materieel_id, code, naam, aantal, eenheid, prijs, bedrag, noot)
    select u.werkopdracht_id, u.datum, 1000 + x.n::int, 'mat', nullif(x.v->>'klusId', '')::uuid, nullif(x.v->>'matId', '')::uuid, x.v->>'code',
      coalesce(x.v->>'naam', ''), case when x.v->>'per' = 'uur' then coalesce((x.v->>'min')::numeric, 0) else coalesce((x.v->>'aantal')::numeric, 0) end,
      x.v->>'per', coalesce((x.v->>'prijs')::numeric, 0), coalesce((x.v->>'bedrag')::numeric, 0), x.v->>'noot'
    from urenstaten u, jsonb_array_elements(coalesce(u.snapshot->'mat', '[]'::jsonb)) with ordinality x(v, n)
    where u.snapshot is not null;
    insert into urenstaat_regels (werkopdracht_id, datum, volgorde, soort, naam, aantal, eenheid, prijs, bedrag)
    select u.werkopdracht_id, u.datum, 2000 + x.n::int, 'extra', coalesce(x.v->>'oms', ''), coalesce(nullif(x.v->>'aantal', '')::numeric, 0),
      x.v->>'eenheid', coalesce(nullif(x.v->>'prijs', '')::numeric, 0), coalesce((x.v->>'bedrag')::numeric, 0)
    from urenstaten u, jsonb_array_elements(coalesce(u.snapshot->'extra', '[]'::jsonb)) with ordinality x(v, n)
    where u.snapshot is not null;
    alter table urenstaten drop column snapshot, drop column mat_min, drop column extra;
  end if;
end $$;

-- ZZP'ers zijn inhuurmedewerkers (eigen bedrijf): KvK, btw en inkooptarief per functie voor de self-bill.
alter table inhuurmedewerkers
  add column if not exists zzp boolean not null default false,
  add column if not exists kvk varchar(20),
  add column if not exists btw_nummer varchar(30),
  add column if not exists sb_btw varchar(10) not null default '21';
-- Uit dienst per: vanaf die datum is de inhuurmedewerker inactief. De API past die regel toe (bij opslaan en elke nacht).
alter table inhuurmedewerkers add column if not exists uit_dienst_per date;
alter table inhuurmedewerkers drop constraint if exists ck_inhuurmedewerkers_sb_btw;
alter table inhuurmedewerkers add constraint ck_inhuurmedewerkers_sb_btw check (sb_btw in ('21', 'verlegd', 'geen'));
-- Contracttype: loondienst (op het planbord bij Loondienst), zzp of extern. Bestaande rijen volgen de zzp-vlag.
alter table inhuurmedewerkers add column if not exists contract_type varchar(20);
update inhuurmedewerkers set contract_type = case when zzp then 'zzp' else 'extern' end where contract_type is null;
alter table inhuurmedewerkers alter column contract_type set default 'extern';
alter table inhuurmedewerkers alter column contract_type set not null;
alter table inhuurmedewerkers drop constraint if exists ck_inhuurmedewerkers_contract_type;
alter table inhuurmedewerkers add constraint ck_inhuurmedewerkers_contract_type
  check (contract_type in ('loondienst', 'zzp', 'extern'));
-- Op het planbord (buitendienst) of niet (kantoor / niet declarabel). Bron: kolom 'Niet in planscherm' (Nee = op het bord).
alter table inhuurmedewerkers add column if not exists op_planbord boolean not null default true;
alter table user_information add column if not exists op_planbord boolean not null default true;
-- Vestiging van een inhuurmedewerker; het planbord filtert hierop zoals bij eigen medewerkers.
alter table inhuurmedewerkers add column if not exists vestiging_id uuid null references vestigingen(id) on delete set null;
create index if not exists ix_inhuurmedewerkers_vestiging on inhuurmedewerkers(vestiging_id);
create table if not exists inhuurmedewerker_tarieven (
  inhuurmedewerker_id uuid not null references inhuurmedewerkers(id) on delete cascade,
  functie_id integer not null references functies(id) on delete restrict,
  prijs numeric(10,2) not null,
  primary key (inhuurmedewerker_id, functie_id),
  constraint ck_inhuurmedewerker_tarieven_prijs check (prijs between 0 and 1000)
);
-- Tarief per percentage (100/130/150/200): de bedragen zijn vrij per persoon, geen factor van het 100%-tarief.
-- Bestaande rijen zijn 100%. De primaire sleutel wordt (inhuurmedewerker, functie, percentage).
alter table inhuurmedewerker_tarieven add column if not exists percentage smallint not null default 100;
alter table inhuurmedewerker_tarieven drop constraint if exists ck_inhuurmedewerker_tarieven_percentage;
alter table inhuurmedewerker_tarieven add constraint ck_inhuurmedewerker_tarieven_percentage
  check (percentage in (100, 130, 150, 200));
do $$
declare pk text; def text;
begin
  select conname, pg_get_constraintdef(oid) into pk, def
  from pg_constraint where conrelid = 'inhuurmedewerker_tarieven'::regclass and contype = 'p';
  if pk is null or def not like '%percentage%' then
    if pk is not null then execute format('alter table inhuurmedewerker_tarieven drop constraint %I', pk); end if;
    alter table inhuurmedewerker_tarieven add constraint inhuurmedewerker_tarieven_pkey
      primary key (inhuurmedewerker_id, functie_id, percentage);
  end if;
end $$;

-- Proforma per klant per week (of dag), verdeling over ordernummers en facturen per ordernummer. Eén versie per proforma.
create table if not exists proformas (
  id uuid primary key default gen_random_uuid(),
  nummer varchar(20) not null unique,
  klant_id integer not null references klanten(id) on delete restrict,
  van date not null,
  tot date not null,
  totaal numeric(12,2) not null,
  btw_verlegd boolean not null,
  g_perc numeric(5,2) not null default 0,
  status varchar(20) not null default 'klaar',
  verstuurd_op timestamptz,
  verstuurd_aan varchar(255),
  akkoord_naam varchar(255),
  akkoord_datum date,
  akkoord_intern_nr varchar(100),
  akkoord_bewijs varchar(500),
  akkoord_door varchar(255),
  akkoord_op timestamptz,
  vestiging varchar(100),
  aangemaakt_op timestamptz not null default now(),
  aangemaakt_door varchar(255) not null,
  version bigint not null default 1,
  constraint ck_proformas_status check (status in ('klaar', 'verstuurd', 'akkoord', 'gefactureerd', 'vervallen')),
  constraint ck_proformas_periode check (tot >= van)
);
create index if not exists ix_proformas_periode on proformas(van, tot);
create table if not exists proforma_historie (
  id bigserial primary key,
  proforma_id uuid not null references proformas(id) on delete cascade,
  op timestamptz not null default now(),
  wat varchar(300) not null,
  door varchar(255) not null
);
create index if not exists ix_proforma_historie on proforma_historie(proforma_id);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'fk_urenstaten_proforma') then
    update urenstaten set proforma_id = null where proforma_id is not null and proforma_id not in (select id from proformas);
    alter table urenstaten add constraint fk_urenstaten_proforma foreign key (proforma_id) references proformas(id) on delete set null;
  end if;
end $$;
create index if not exists ix_urenstaten_proforma on urenstaten(proforma_id);
create table if not exists proforma_verdeling (
  proforma_id uuid not null references proformas(id) on delete cascade,
  regel_id uuid not null references urenstaat_regels(id) on delete cascade,
  deel integer not null,
  ordernummer varchar(100) not null default '',
  aantal numeric(12,2),
  primary key (proforma_id, regel_id, deel),
  constraint ck_proforma_verdeling_deel check (deel between 0 and 50)
);
create table if not exists proforma_regel_btw (
  proforma_id uuid not null references proformas(id) on delete cascade,
  regel_id uuid not null references urenstaat_regels(id) on delete cascade,
  btw varchar(10) not null,
  primary key (proforma_id, regel_id),
  constraint ck_proforma_regel_btw check (btw in ('verlegd', '21'))
);
create table if not exists orderfacturen (
  id uuid primary key default gen_random_uuid(),
  proforma_id uuid not null references proformas(id) on delete cascade,
  ordernummer varchar(100) not null,
  intern_nr varchar(100),
  totaal numeric(12,2) not null,
  status varchar(20) not null default 'klaar',
  factuurnr varchar(50),
  gefactureerd_op timestamptz,
  aangemaakt_op timestamptz not null default now(),
  aangemaakt_door varchar(255) not null,
  constraint ck_orderfacturen_status check (status in ('klaar', 'gefactureerd', 'vervallen'))
);
create index if not exists ix_orderfacturen_proforma on orderfacturen(proforma_id);
create unique index if not exists ux_orderfacturen_factuurnr on orderfacturen(upper(factuurnr)) where status = 'gefactureerd';
create table if not exists orderfactuur_regels (
  id uuid primary key default gen_random_uuid(),
  orderfactuur_id uuid not null references orderfacturen(id) on delete cascade,
  regel_id uuid references urenstaat_regels(id) on delete set null,
  volgorde integer not null,
  datum date not null,
  werkopdracht_nummer varchar(50),
  omschrijving varchar(400) not null,
  werkbon_nummer varchar(50),
  aantal numeric(12,2) not null,
  eenheid varchar(20),
  prijs numeric(12,2) not null,
  bedrag numeric(12,2) not null,
  btw varchar(10) not null,
  gedeeld boolean not null default false
);
create index if not exists ix_orderfactuur_regels on orderfactuur_regels(orderfactuur_id);

-- Self-bill ZZP: per ZZP'er (inhuurmedewerker) per week, eigen nummerreeks per ZZP'er.
create table if not exists selfbills (
  id uuid primary key default gen_random_uuid(),
  nummer varchar(40) not null unique,
  inhuurmedewerker_id uuid not null references inhuurmedewerkers(id) on delete restrict,
  naam varchar(255) not null,
  kvk varchar(20) not null,
  btw_nummer varchar(30),
  btw_regel varchar(10) not null,
  van date not null,
  tot date not null,
  sub numeric(12,2) not null,
  snel boolean not null default false,
  korting_perc numeric(5,2) not null,
  termijn integer not null,
  status varchar(20) not null default 'klaar',
  verstuurd_op timestamptz,
  akkoord_datum date,
  akkoord_bewijs varchar(500),
  akkoord_door varchar(255),
  akkoord_op timestamptz,
  aangemaakt_op timestamptz not null default now(),
  aangemaakt_door varchar(255) not null,
  version bigint not null default 1,
  constraint ck_selfbills_status check (status in ('klaar', 'verstuurd', 'akkoord', 'vervallen')),
  constraint ck_selfbills_btw check (btw_regel in ('21', 'verlegd', 'geen'))
);
create index if not exists ix_selfbills_periode on selfbills(van, tot);
create table if not exists selfbill_historie (
  id bigserial primary key,
  selfbill_id uuid not null references selfbills(id) on delete cascade,
  op timestamptz not null default now(),
  wat varchar(300) not null,
  door varchar(255) not null
);
create index if not exists ix_selfbill_historie on selfbill_historie(selfbill_id);
create table if not exists selfbill_regels (
  id uuid primary key default gen_random_uuid(),
  selfbill_id uuid not null references selfbills(id) on delete cascade,
  regel_id uuid references urenstaat_regels(id) on delete set null,
  actief boolean not null default true,
  datum date not null,
  werkopdracht_nummer varchar(50),
  klant varchar(255),
  werkbon_nummer varchar(50),
  functie varchar(200),
  minuten integer not null,
  betaal_min integer not null,
  reis_min integer not null default 0,
  prijs numeric(12,2) not null,
  toeslag numeric(12,2) not null default 0,
  bedrag numeric(12,2) not null,
  reden varchar(500),
  aangepast boolean not null default false
);
create index if not exists ix_selfbill_regels on selfbill_regels(selfbill_id);
create unique index if not exists ux_selfbill_regels_actief on selfbill_regels(regel_id) where actief;

-- Lijsten › Ordernummers: ordernummers per klant met de projectleider die goedkeurt en het interne nummer van de klant.
-- Nummers uit werkopdrachten komen er vanzelf in (trigger); één ordernummer kan bij meerdere werkopdrachten horen.
create table if not exists klant_ordernummers (
  id uuid primary key default gen_random_uuid(),
  klant_id integer not null references klanten(id) on delete restrict,
  nummer varchar(100) not null,
  projectleider varchar(255),
  intern_nr varchar(100),
  opmerking varchar(500),
  actief boolean not null default true,
  aangemaakt_op timestamptz not null default now(),
  gewijzigd_op timestamptz not null default now(),
  version bigint not null default 1,
  constraint ck_klant_ordernummers_nummer check (btrim(nummer) <> '')
);
create unique index if not exists ux_klant_ordernummers on klant_ordernummers(klant_id, lower(btrim(nummer)));
create or replace function klant_ordernummer_uit_werkopdracht() returns trigger language plpgsql as $$
begin
  insert into klant_ordernummers (klant_id, nummer, projectleider, opmerking)
  select wo.klant_id, btrim(new.nummer),
    coalesce(nullif(btrim(wo.besteller_naam), ''), (select c.naam from klant_contactpersonen c where c.id = wo.besteller_id)),
    left('Uit ' || coalesce(wo.nummer, 'werkopdracht'), 500)
  from werkopdrachten wo
  where wo.id = new.werkopdracht_id and wo.klant_id is not null and btrim(new.nummer) <> ''
  on conflict do nothing;
  return new;
end $$;
drop trigger if exists tr_klant_ordernummer_uit_werkopdracht on werkopdracht_ordernummers;
create trigger tr_klant_ordernummer_uit_werkopdracht after insert or update of nummer on werkopdracht_ordernummers
  for each row execute function klant_ordernummer_uit_werkopdracht();
-- bestaande nummers uit werkopdrachten eenmalig overnemen (oudste werkopdracht levert de projectleider)
insert into klant_ordernummers (klant_id, nummer, projectleider, opmerking)
select distinct on (wo.klant_id, lower(btrim(o.nummer))) wo.klant_id, btrim(o.nummer),
  coalesce(nullif(btrim(wo.besteller_naam), ''), (select c.naam from klant_contactpersonen c where c.id = wo.besteller_id)),
  left('Uit ' || coalesce(wo.nummer, 'werkopdracht'), 500)
from werkopdracht_ordernummers o join werkopdrachten wo on wo.id = o.werkopdracht_id
where wo.klant_id is not null and btrim(o.nummer) <> ''
order by wo.klant_id, lower(btrim(o.nummer)), wo.start_datum nulls last
on conflict do nothing;
-- de factuur per ordernummer neemt de projectleider van het ordernummer mee
alter table orderfacturen add column if not exists projectleider varchar(255);

-- Werkvoorraad: de behoefte (mensen/materieel) van een opdracht zonder datum. Een opdracht met datum bewaart die per
-- klus; een werkvoorraad-opdracht heeft nog geen klussen, dus staat de behoefte hier tot hij wordt ingepland.
create table if not exists werkopdracht_behoeften (
  id uuid primary key default gen_random_uuid(),
  werkopdracht_id uuid not null references werkopdrachten(id) on delete cascade,
  soort varchar(20) not null default 'mens' check (soort in ('mens', 'materieel')),
  aantal integer not null check (aantal > 0),
  rol varchar(200),
  skill varchar(200),
  materieel_id uuid,
  materieel_groep_id uuid,
  materieel_categorie_id uuid,
  losse_verhuur boolean not null default false,
  sorteervolgorde integer not null default 0
);
create index if not exists ix_werkopdracht_behoeften_wo on werkopdracht_behoeften(werkopdracht_id);

-- Memo's op het planbord: aantekeningen per plandag (per vestiging). Open memo's van eerdere dagen blijven zichtbaar
-- tot ze zijn afgevinkt.
create table if not exists planbord_memos (
  id uuid primary key default gen_random_uuid(),
  datum date not null,
  vestiging_id uuid references vestigingen(id) on delete set null,
  tekst varchar(1000) not null check (length(btrim(tekst)) > 0),
  werkopdracht_id uuid references werkopdrachten(id) on delete set null,
  aangemaakt_door varchar(255),
  aangemaakt_op timestamptz not null default now(),
  klaar boolean not null default false,
  klaar_op timestamptz,
  klaar_door varchar(255),
  version bigint not null default 1
);
create index if not exists ix_planbord_memos_datum on planbord_memos(datum);
create index if not exists ix_planbord_memos_open on planbord_memos(klaar, datum);

-- Volgorde van materieel op een klus en materiaal op een werkopdracht: wat erbij gesleept wordt komt onderaan.
alter table klus_materieelinzet add column if not exists sorteervolgorde integer not null default 0;
alter table werkopdracht_materialen add column if not exists sorteervolgorde integer not null default 0;

-- Functies (competenties) per inhuurmedewerker; functies.code is de korte code uit de inhuurlijst (A, B, C1, N2 …).
alter table functies add column if not exists code varchar(20);
create unique index if not exists uq_functies_code on functies(code);
create table if not exists inhuurmedewerker_functies (
  inhuurmedewerker_id uuid not null references inhuurmedewerkers(id) on delete cascade,
  functie_id integer not null references functies(id) on delete restrict,
  constraint inhuurmedewerker_functies_pkey primary key (inhuurmedewerker_id, functie_id)
);
create index if not exists ix_inhuurmedewerker_functies_functie on inhuurmedewerker_functies(functie_id);

-- Vaste volgorde van behoefteregels en de regel waarop iemand of iets bewust is gezet (planbord: slepen op een vak).
alter table klus_behoeften add column if not exists volgorde integer not null default 0;
alter table inzet add column if not exists behoefte varchar(300);
alter table klus_materieelinzet add column if not exists behoefte varchar(300);

-- Een materieelstuk kan ook door een inhuurmedewerker worden bediend.
alter table klus_materieelinzet add column if not exists inhuurmedewerker_id uuid references inhuurmedewerkers(id) on delete set null;
create index if not exists ix_klus_materieelinzet_inhuur on klus_materieelinzet(inhuurmedewerker_id) where inhuurmedewerker_id is not null;

-- Tariefafspraken voor materieel: vastgelegd per categorie (bijv. Bakwagen per uur, per kilometer),
-- per materieelstuk gekoppeld met één afspraak als standaard. Vervangt materieel_prijs (uur/dag/week-velden).
create table if not exists materieel_tarieven (
  id uuid primary key default gen_random_uuid(),
  materieelcategorie_id uuid not null references materieelcategorie(id) on delete restrict,
  code varchar(50),
  omschrijving varchar(200) not null,
  eenheid varchar(20) not null,
  prijs numeric(10,2),
  geldig_vanaf date,
  actief boolean not null default true,
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text,
  constraint ck_materieel_tarieven_omschrijving check (btrim(omschrijving) <> ''),
  constraint ck_materieel_tarieven_eenheid check (eenheid in ('uur', 'dag', 'week', 'kilometer', 'stuk')),
  constraint ck_materieel_tarieven_prijs check (prijs is null or prijs between 0 and 100000)
);
create unique index if not exists uq_materieel_tarieven_code on materieel_tarieven (lower(code)) where code is not null;
create index if not exists ix_materieel_tarieven_categorie on materieel_tarieven (materieelcategorie_id);
create table if not exists materieel_tarief_koppeling (
  materieel_id uuid not null references materieel(id) on delete cascade,
  tarief_id uuid not null references materieel_tarieven(id) on delete cascade,
  standaard boolean not null default false,
  constraint materieel_tarief_koppeling_pkey primary key (materieel_id, tarief_id)
);
create unique index if not exists uq_materieel_tarief_standaard on materieel_tarief_koppeling (materieel_id) where standaard;
create index if not exists ix_materieel_tarief_koppeling_tarief on materieel_tarief_koppeling (tarief_id);
-- versie van de koppelingen per stuk (If-Match), los van de versie van de materieelgegevens
alter table materieel add column if not exists tarieven_version bigint not null default 1;

-- Materiaal dat op het planbord extra op een klus is gesleept: op de werkbon bij Extra meegenomen materialen
alter table werkopdracht_materialen add column if not exists extra boolean not null default false;
alter table werkopdracht_materialen add column if not exists klus_id uuid null;

-- Werkbon achteraf (spoed): werkopdracht mag in het verleden liggen
alter table werkopdrachten add column if not exists achteraf boolean not null default false;

-- Wie & wat nodig › Specifiek maken: een plek voor een bepaalde medewerker
alter table klus_behoeften add column if not exists medewerker_id uuid null;
-- ... of een bepaalde inhuurmedewerker (ook loondienst uit inhuurmedewerkers); nooit allebei
alter table klus_behoeften add column if not exists inhuurmedewerker_id uuid null
  references inhuurmedewerkers(id) on delete set null;
alter table klus_behoeften drop constraint if exists ck_klus_behoeften_specifiek;
alter table klus_behoeften add constraint ck_klus_behoeften_specifiek
  check (medewerker_id is null or inhuurmedewerker_id is null);

-- Extra buiten de planning op een werkbon (Digitaliseren): naast vrije regels ook een medewerker (uren tegen het
-- arbeidstarief van de functie), een stuk materieel of een materiaal (artikel), zodat Verkoop ze met tarief afrekent.
alter table werkbon_registratie_extra
  add column if not exists soort varchar(20) not null default 'vrij',
  add column if not exists medewerker_id uuid null references user_information(keycloak_sub) on delete set null,
  add column if not exists inhuurmedewerker_id uuid null references inhuurmedewerkers(id) on delete set null,
  add column if not exists functie_id integer null references functies(id) on delete set null,
  add column if not exists materieel_id uuid null references materieel(id) on delete set null,
  add column if not exists artikel_id uuid null references artikelen(id) on delete set null;
alter table werkbon_registratie_extra drop constraint if exists ck_werkbon_registratie_extra_soort;
alter table werkbon_registratie_extra add constraint ck_werkbon_registratie_extra_soort
  check (soort in ('vrij', 'mens', 'materieel', 'materiaal'));
alter table werkbon_registratie_extra drop constraint if exists ck_werkbon_registratie_extra_wie;
alter table werkbon_registratie_extra add constraint ck_werkbon_registratie_extra_wie
  check (medewerker_id is null or inhuurmedewerker_id is null);

-- Eigen tarief bij een extra regel die niet in de lijst staat (materieel of materiaal met alleen een omschrijving).
alter table werkbon_registratie_extra add column if not exists prijs numeric(10,2) null;

-- Reistijd terug apart op de werkbon. Leeg = oude manier: reistijd_min is de totale reistijd en wordt verdeeld zoals gepland.
-- Ingevuld = reistijd_min is de reistijd heen en reistijd_terug_min de reistijd terug, zoals de medewerker ze schreef.
alter table werkbon_registraties add column if not exists reistijd_terug_min integer null;
alter table werkbon_registraties drop constraint if exists ck_werkbon_registraties_reis_terug;
alter table werkbon_registraties add constraint ck_werkbon_registraties_reis_terug
  check (reistijd_terug_min is null or reistijd_terug_min between 0 and 1440);

-- Een werkopdracht met alleen materieel (geen medewerkers) mag klussen hebben zonder benodigde medewerker: 0 is toegestaan.
alter table klussen drop constraint if exists ck_klussen_benodigd;
alter table klussen add constraint ck_klussen_benodigd check (benodigde_medewerkers >= 0);

-- Een ploeg kan ook mensen uit inhuurmedewerkers bevatten (loondienst, zzp, extern) en die kunnen het materieel bedienen.
create table if not exists ploeg_inhuurleden (
  ploeg_id uuid not null references ploegen(id) on delete cascade,
  inhuurmedewerker_id uuid not null references inhuurmedewerkers(id) on delete cascade,
  sorteervolgorde integer not null default 0,
  primary key (ploeg_id, inhuurmedewerker_id)
);
create index if not exists ix_ploeg_inhuurleden_inhuurmedewerker on ploeg_inhuurleden(inhuurmedewerker_id);
alter table ploeg_materieel add column if not exists inhuurmedewerker_id uuid references inhuurmedewerkers(id) on delete set null;
alter table ploeg_materieel drop constraint if exists ck_ploeg_materieel_bediener;
alter table ploeg_materieel add constraint ck_ploeg_materieel_bediener
  check (medewerker_id is null or inhuurmedewerker_id is null);

-- Bevindingen uit het testen: per vestiging gemeld, met reacties en een verloop. Alleen de developer wijzigt de status.
create table if not exists bevindingen (
  id uuid primary key default gen_random_uuid(),
  nummer bigint generated always as identity,
  vestiging_id uuid references vestigingen(id) on delete set null,
  titel varchar(120) not null check (length(btrim(titel)) > 0),
  omschrijving varchar(4000) not null default '',
  soort varchar(20) not null,
  scherm varchar(40) not null,
  ernst varchar(20) not null,
  status varchar(20) not null default 'nieuw',
  melder_id varchar(255) not null,
  melder varchar(255) not null,
  aangemaakt_op timestamptz not null default now(),
  version bigint not null default 1,
  constraint uq_bevindingen_nummer unique (nummer),
  constraint ck_bevindingen_soort check (soort in ('fout', 'wens', 'vraag')),
  constraint ck_bevindingen_ernst check (ernst in ('blokkeert', 'vervelend', 'klein')),
  constraint ck_bevindingen_status check (status in ('nieuw', 'behandeling', 'vraag', 'testen', 'afgerond', 'afgewezen'))
);
create index if not exists ix_bevindingen_vestiging on bevindingen(vestiging_id, nummer desc);
create table if not exists bevinding_regels (
  id bigint generated always as identity primary key,
  bevinding_id uuid not null references bevindingen(id) on delete cascade,
  soort varchar(20) not null,
  tekst varchar(2000) not null,
  door varchar(255) not null,
  op timestamptz not null default now(),
  constraint ck_bevinding_regels_soort check (soort in ('reactie', 'status'))
);
create index if not exists ix_bevinding_regels_bevinding on bevinding_regels(bevinding_id, id);
create table if not exists bevinding_afbeeldingen (
  bevinding_id uuid primary key references bevindingen(id) on delete cascade,
  inhoud bytea not null,
  type varchar(20) not null,
  constraint ck_bevinding_afbeeldingen_type check (type in ('image/png', 'image/jpeg', 'image/webp')),
  constraint ck_bevinding_afbeeldingen_grootte check (octet_length(inhoud) between 1 and 1048576)
);

-- Eigen vervoer: iemand rijdt met zijn eigen auto naar de klus in plaats van met VSVK. Kilometers = heen en terug samen.
alter table inzet add column if not exists eigen_vervoer boolean not null default false;
alter table inzet add column if not exists eigen_vervoer_km integer;
alter table inzet drop constraint if exists ck_inzet_eigen_vervoer_km;
alter table inzet add constraint ck_inzet_eigen_vervoer_km check (eigen_vervoer_km is null or (eigen_vervoer and eigen_vervoer_km between 0 and 2000));
-- Werkelijk gereden kilometers van de werkbon.
alter table werkbon_registraties add column if not exists gereden_km integer;
alter table werkbon_registraties drop constraint if exists ck_werkbon_registraties_gereden_km;
alter table werkbon_registraties add constraint ck_werkbon_registraties_gereden_km check (gereden_km is null or gereden_km between 0 and 2000);
-- Vergoeding per kilometer die een zzp'er rekent (inkoop); leeg = nog geen afspraak.
alter table inhuurmedewerkers add column if not exists km_tarief numeric(12,2);
-- Goedgekeurde dag: kilometers zijn een eigen soort regel, ook op de self-bill.
alter table urenstaat_regels drop constraint if exists ck_urenstaat_regels_soort;
alter table urenstaat_regels add constraint ck_urenstaat_regels_soort check (soort in ('uren', 'mat', 'extra', 'km'));
alter table selfbill_regels add column if not exists km integer;

-- Klus zonder vaste tijd: meerdere klussen op een dag zonder tijdconflict. Start/eind blijven staan als richtlijn.
alter table klussen add column if not exists zonder_tijd boolean not null default false;
-- Geschatte uren van opvulwerk mogen ook halve uren zijn.
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'werkopdrachten'
    and column_name = 'geschatte_uren' and data_type = 'integer') then
    alter table werkopdrachten alter column geschatte_uren type numeric(6,2);
  end if;
end $$;
