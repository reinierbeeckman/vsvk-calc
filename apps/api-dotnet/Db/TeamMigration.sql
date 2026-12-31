alter table materieel
  add column if not exists keuring_geldig_tot date,
  add column if not exists is_active boolean not null default true;

alter table werkbonnen
  add column if not exists vervallen_op timestamptz,
  add column if not exists vervalreden text,
  add column if not exists medewerker_id uuid references user_information(keycloak_sub) on delete set null,
  add column if not exists inhuurmedewerker_id uuid references inhuurmedewerkers(id) on delete set null;

update werkbonnen slip
set medewerker_id = assignment.medewerker_id,
    inhuurmedewerker_id = assignment.inhuurmedewerker_id
from inzet assignment
where slip.inzet_id = assignment.id
  and slip.medewerker_id is null and slip.inhuurmedewerker_id is null;

alter table inzet drop constraint if exists ck_inzet_resource;
alter table inzet add constraint ck_inzet_resource check (
  (medewerker_id is not null and inhuurmedewerker_id is null) or
  (medewerker_id is null and inhuurmedewerker_id is not null) or
  (medewerker_id is null and inhuurmedewerker_id is null)
);

create table if not exists afwezigheden (
  id uuid primary key default gen_random_uuid(),
  soort varchar(3) not null,
  medewerker_id uuid references user_information(keycloak_sub) on delete cascade,
  materieel_id uuid references materieel(id) on delete cascade,
  type varchar(30) not null,
  van date not null,
  tot date not null,
  hele_dag boolean not null default true,
  start_uur numeric(4,2),
  eind_uur numeric(4,2),
  opmerking text,
  version bigint not null default 1,
  gemeld_op timestamptz not null default now(),
  gemeld_door text not null,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text not null,
  constraint ck_afwezigheden_soort check (soort in ('mw', 'mat')),
  constraint ck_afwezigheden_resource check (
    (soort = 'mw' and medewerker_id is not null and materieel_id is null) or
    (soort = 'mat' and medewerker_id is null and materieel_id is not null)
  ),
  constraint ck_afwezigheden_type check (
    (soort = 'mw' and type in ('Verlof', 'Ziek', 'Cursus', 'Bijzonder verlof', 'Vrije dag / ATV')) or
    (soort = 'mat' and type in ('Onderhoud', 'Reparatie', 'Verhuurd', 'Keuring'))
  ),
  constraint ck_afwezigheden_dates check (tot >= van),
  constraint ck_afwezigheden_hours check (
    (hele_dag and start_uur is null and eind_uur is null) or
    (not hele_dag and start_uur is not null and eind_uur is not null
      and start_uur >= 0 and start_uur < 24 and eind_uur >= 0 and eind_uur <= 24
      and mod(start_uur * 2, 1) = 0 and mod(eind_uur * 2, 1) = 0)
  ),
  constraint ck_afwezigheden_version check (version > 0)
);

create index if not exists ix_afwezigheden_resource_period
  on afwezigheden (medewerker_id, materieel_id, van, tot);
create index if not exists ix_afwezigheden_period
  on afwezigheden (van, tot);

create table if not exists team_instellingen (
  id smallint primary key default 1 check (id = 1),
  signaal_dagen integer not null default 60,
  version bigint not null default 1,
  gewijzigd_op timestamptz not null default now(),
  gewijzigd_door text not null default 'system',
  constraint ck_team_signaal_dagen check (signaal_dagen between 7 and 365),
  constraint ck_team_instellingen_version check (version > 0)
);

insert into team_instellingen (id) values (1) on conflict (id) do nothing;

create table if not exists team_audit_events (
  id uuid primary key default gen_random_uuid(),
  entity_type varchar(30) not null,
  entity_id uuid not null,
  operation varchar(30) not null,
  actor text not null,
  occurred_at timestamptz not null default now(),
  old_version bigint,
  new_version bigint,
  old_state text,
  new_state text,
  constraint ck_team_audit_entity_type check (
    entity_type in ('afwezigheid', 'certificaat', 'materieel', 'vervanging')
  )
);

create index if not exists ix_team_audit_events_entity
  on team_audit_events (entity_type, entity_id, occurred_at desc);

-- Afwezigheid ook voor medewerkers uit inhuurmedewerkers (buitendienst in loondienst en zzp'ers): soort 'mw' met
-- óf medewerker_id (user_information) óf inhuurmedewerker_id.
do $$
begin
  if to_regclass('inhuurmedewerkers') is not null then
    alter table afwezigheden add column if not exists inhuurmedewerker_id uuid null references inhuurmedewerkers(id) on delete cascade;
    alter table afwezigheden drop constraint if exists ck_afwezigheden_resource;
    alter table afwezigheden add constraint ck_afwezigheden_resource check (
      (soort = 'mw' and materieel_id is null and ((medewerker_id is not null) <> (inhuurmedewerker_id is not null))) or
      (soort = 'mat' and medewerker_id is null and inhuurmedewerker_id is null and materieel_id is not null));
    create index if not exists ix_afwezigheden_inhuur_period on afwezigheden(inhuurmedewerker_id, van, tot)
      where inhuurmedewerker_id is not null;
  end if;
end $$;

-- Acceptatie heeft kort materieelredenen bij medewerkers toegestaan. Not valid: nieuwe en gewijzigde regels worden
-- gecontroleerd, een regel uit die tijd blijft staan en houdt de migratie niet tegen.
alter table afwezigheden drop constraint if exists ck_afwezigheden_type;
alter table afwezigheden add constraint ck_afwezigheden_type check (
  (soort = 'mw' and type in ('Verlof', 'Ziek', 'Cursus', 'Bijzonder verlof', 'Vrije dag / ATV')) or
  (soort = 'mat' and type in ('Onderhoud', 'Reparatie', 'Verhuurd', 'Keuring'))
) not valid;

-- Certificaten en vaardigheden ook voor medewerkers uit inhuurmedewerkers (zelfde vaardighedenlijst als user_skills).
do $$
begin
  if to_regclass('inhuurmedewerkers') is not null then
    create table if not exists inhuurmedewerker_skills (
      inhuurmedewerker_id uuid not null references inhuurmedewerkers(id) on delete cascade,
      skill_id uuid not null references skills(id) on delete restrict,
      geldig_tot date null,
      primary key (inhuurmedewerker_id, skill_id)
    );
  end if;
end $$;

-- Alle geschreven werktijd per persoon, één rij per aaneengesloten tijdblok. Basis voor "niemand schrijft dezelfde tijd
-- twee keer". Nu is dat één blok per werkbon; tijdblokken uit de telefoon-app komen hier later met union all bij.
-- Dag: normaal de dag van de inzet. Lag het geplande vertrek vóór middernacht, dan hoort een avondtijd bij de dag ervoor;
-- een nachttijd bij een dienst die 's avonds begint hoort bij de dag erna.
create or replace view geschreven_werktijden as
select t.werkbon_id, 1 as blok, t.persoon_id, t.dag + t.vertrek as van,
       t.dag + t.terug + case when t.terug < t.vertrek then interval '1 day' else interval '0' end as tot
from (
  select r.werkbon_id, coalesce(wb.medewerker_id, i.medewerker_id, wb.inhuurmedewerker_id, i.inhuurmedewerker_id) as persoon_id,
         coalesce(r.vertrek, r.start_tijd) as vertrek, coalesce(r.terug, r.eind_tijd) as terug,
         i.datum + case
           when k.zonder_tijd then 0
           when coalesce(i.start_tijd, k.start_tijd)::interval < coalesce(k.reis_heen, interval '0')
             and coalesce(r.vertrek, r.start_tijd) >= time '12:00' then -1
           when coalesce(i.start_tijd, k.start_tijd)::interval - coalesce(k.reis_heen, interval '0') >= interval '18 hours'
             and coalesce(r.vertrek, r.start_tijd) < time '06:00' then 1
           else 0 end as dag
  from werkbon_registraties r
  join werkbonnen wb on wb.id = r.werkbon_id and wb.status <> 'vervallen'
  join inzet i on i.id = wb.inzet_id
  join klussen k on k.id = i.klus_id
) t
where t.persoon_id is not null and t.vertrek is not null and t.terug is not null and t.vertrek <> t.terug;
