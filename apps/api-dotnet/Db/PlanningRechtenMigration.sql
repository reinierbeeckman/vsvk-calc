-- Rollen & rechten van de planning (koppeling met Keycloak op rolnaam, lowercase) en planninginstellingen.
-- Eén versieteller per aggregaat: planning_rechten_meta voor rollen + rechten, planning_instellingen voor
-- instellingen + toeslagen + vaardighedenlijst.

create table if not exists planning_rechten_meta (
  id smallint primary key,
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text not null default 'systeem',
  constraint ck_planning_rechten_meta_id check (id = 1),
  constraint ck_planning_rechten_meta_version check (version > 0)
);
insert into planning_rechten_meta (id) values (1) on conflict (id) do nothing;

create table if not exists planning_rollen (
  id varchar(40) primary key,
  naam varchar(100) not null,
  vast boolean not null default false,
  standaard boolean not null default false,
  volgorde int not null,
  constraint ck_planning_rollen_naam check (btrim(naam) <> '' and naam = btrim(naam))
);
create unique index if not exists ux_planning_rollen_naam on planning_rollen (lower(naam));

create table if not exists planning_rol_rechten (
  rol_id varchar(40) not null references planning_rollen(id) on delete cascade,
  onderdeel varchar(40) not null,
  niveau varchar(10) not null,
  primary key (rol_id, onderdeel),
  constraint ck_planning_rol_rechten_niveau check (niveau in ('geen', 'bekijk', 'bewerk'))
);

insert into planning_rollen (id, naam, vast, standaard, volgorde) values
  ('beheerder', 'Beheerder', true, true, 0),
  ('planner', 'Planner', false, true, 1),
  ('bonnen', 'Bonnenmaker', false, true, 2),
  ('bedrijfsleider', 'Bedrijfsleider', false, true, 3),
  ('administratie', 'Administratie', false, true, 4),
  ('hoofdadmin', 'Hoofdadministratie', false, true, 5),
  ('basis', 'Basis', false, true, 6)
on conflict (id) do nothing;

-- Bonnenmaker is één woord (gelijk aan de Keycloak-rol 'bonnenmaker'); bestaande databases ook bijwerken.
update planning_rollen set naam = 'Bonnenmaker' where id = 'bonnen' and naam = 'Bonnen maker';

-- Afwezigheid is gesplitst: team.afw = eigen personeel en materieel, team.afwinh = zzp en extern, team.reden = de reden
-- bij eigen personeel zien. Eenmalig: elke rol houdt wat hij had; alleen de planner krijgt de nieuwe indeling
-- (eigen personeel bekijken zonder reden, zzp en extern bewerken).
do $$
begin
  if exists (select 1 from planning_rol_rechten where onderdeel = 'team.afw')
     and not exists (select 1 from planning_rol_rechten where onderdeel = 'team.afwinh') then
    insert into planning_rol_rechten (rol_id, onderdeel, niveau)
      select rol_id, 'team.afwinh', niveau from planning_rol_rechten where onderdeel = 'team.afw' and rol_id <> 'planner'
      union all
      select rol_id, 'team.reden', case when niveau = 'geen' then 'geen' else 'bekijk' end
      from planning_rol_rechten where onderdeel = 'team.afw' and rol_id <> 'planner'
      union all
      select id, nieuw.onderdeel, nieuw.niveau from planning_rollen
      cross join (values ('team.afwinh', 'bewerk'), ('team.reden', 'geen')) as nieuw(onderdeel, niveau)
      where id = 'planner'
    on conflict (rol_id, onderdeel) do nothing;
    update planning_rol_rechten set niveau = 'bekijk' where rol_id = 'planner' and onderdeel = 'team.afw';
    update planning_rechten_meta set version = version + 1, gewijzigd_op = now(), gewijzigd_door = 'migratie' where id = 1;
  end if;
end $$;

create table if not exists planning_instellingen (
  id smallint primary key,
  reis_heen_min int not null default 30,
  reis_terug_min int not null default 30,
  opslag_inhuur numeric(6,2) not null default 20,
  opslag_inkoop numeric(6,2) not null default 0,
  vroeg_korting numeric(5,2) not null default 2,
  vroeg_dagen int not null default 5,
  loon_opslag numeric(6,2) not null default 40,
  tarieven_op_bon boolean not null default false,
  contact_op_bon boolean not null default false,
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text not null default 'systeem',
  constraint ck_planning_instellingen_id check (id = 1),
  constraint ck_planning_instellingen_version check (version > 0),
  constraint ck_planning_instellingen_reis check (reis_heen_min between 0 and 600 and reis_terug_min between 0 and 600),
  constraint ck_planning_instellingen_opslag check (opslag_inhuur between 0 and 500 and opslag_inkoop between 0 and 500),
  constraint ck_planning_instellingen_vroeg check (vroeg_korting between 0 and 20 and vroeg_dagen between 1 and 60),
  constraint ck_planning_instellingen_loon check (loon_opslag between 0 and 150)
);
insert into planning_instellingen (id) values (1) on conflict (id) do nothing;
-- Betaaltermijn van een self-bill ZZP zonder snelle betaling (dagen).
alter table planning_instellingen add column if not exists sb_termijn integer not null default 30;
-- Planbord: false = eerst een klus openzetten voor slepen (bewuste actie), true = altijd vrij op klussen slepen.
alter table planning_instellingen add column if not exists vrij_slepen boolean not null default false;
-- Prijs per kilometer aan de klant als iemand met eigen vervoer rijdt.
alter table planning_instellingen add column if not exists km_verkoop numeric(6,2) not null default 0.43;

create table if not exists planning_toeslagen (
  id varchar(30) primary key,
  naam varchar(200) not null,
  volgorde int not null,
  verkoop_pct numeric(6,2) not null default 0,
  zzp_pct numeric(6,2) not null default 0,
  constraint ck_planning_toeslagen_pct check (verkoop_pct between 0 and 300 and zzp_pct between 0 and 300)
);
insert into planning_toeslagen (id, naam, volgorde, verkoop_pct, zzp_pct) values
  ('nacht', 'Avond en nacht (18:00–06:00)', 0, 25, 15),
  ('zaterdag', 'Zaterdag', 1, 50, 25),
  ('zondag', 'Zondag', 2, 100, 50),
  ('feestdag', 'Feestdag', 3, 100, 50),
  ('overuren', 'Overuren (na contracturen per week)', 4, 0, 0)
on conflict (id) do nothing;

-- Stand van de lopende uitrol (alleen acceptatie): de workflow schrijft hem, de header toont een statusbalk.
create table if not exists deploy_status (
  id smallint primary key,
  fase varchar(12) not null,
  sha varchar(40) null,
  bijgewerkt timestamptz not null default now(),
  constraint ck_deploy_status_id check (id = 1),
  constraint ck_deploy_status_fase check (fase in ('bouwen', 'uitrollen', 'klaar', 'mislukt'))
);
