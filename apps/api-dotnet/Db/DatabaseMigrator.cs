using Npgsql;
using NpgsqlTypes;
using System.Reflection;

namespace Vsvk.Api.Db;

/// <summary>
/// Minimal "migration" runner for local/dev.
/// In staging/production replace this with a proper migration tool (Flyway/liquibase/EF migrations).
/// </summary>
public sealed class DatabaseMigrator
{
  private readonly NpgsqlDataSource _dataSource;

  public DatabaseMigrator(NpgsqlDataSource dataSource)
  {
    _dataSource = dataSource;
  }

  public async Task MigrateAsync(CancellationToken cancellationToken = default)
  {
    const string sql = """
create extension if not exists pgcrypto;

create table if not exists stamdata (
  code text primary key,
  name text not null
);

insert into stamdata(code, name) values
  ('MAT', 'Materialen'),
  ('ARB', 'Arbeid')
on conflict (code) do nothing;

-- === Calculatie opslag (MVP) ===

create table if not exists calc_counters (
  jaar int primary key,
  last_seq int not null
);

create table if not exists calculaties (
  nummer text primary key,
  jaar int not null,
  seq int not null,
  projectnaam text not null,
  klant text not null,
  datum date null,
  door text not null,
  vestiging text not null,
  status text not null,
  bedrag_snapshot numeric(14,2) not null,
  subtotal_snapshot numeric(14,2) not null default 0,
  btw_rate_snapshot numeric(8,4) not null default 0,
  btw_amount_snapshot numeric(14,2) not null default 0,
  total_snapshot numeric(14,2) not null default 0,
  data jsonb not null,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by_sub text null,
  updated_by_sub text null,
  is_deleted boolean not null default false,
  deleted_at timestamptz null,
  unique(jaar, seq)
);

create index if not exists ix_calculaties_jaar_seq on calculaties(jaar, seq);
create index if not exists ix_calculaties_updated_at on calculaties(updated_at);
create index if not exists ix_calculaties_vestiging on calculaties(vestiging);

alter table calculaties add column if not exists subtotal_snapshot numeric(14,2) not null default 0;
alter table calculaties add column if not exists btw_rate_snapshot numeric(8,4) not null default 0;
alter table calculaties add column if not exists btw_amount_snapshot numeric(14,2) not null default 0;
alter table calculaties add column if not exists total_snapshot numeric(14,2) not null default 0;

create table if not exists calculatie_artikelen (
  id bigserial primary key,
  calculatie_nummer text not null references calculaties(nummer) on delete cascade,
  line_id text null,
  artikel_naam text not null,
  categorie text null,
  aantal numeric(14,4) null,
  dagen numeric(14,4) null,
  uren numeric(14,4) null,
  toeslag numeric(14,4) null,
  eenheidsprijs numeric(14,4) null,
  regel_totaal numeric(14,2) null,
  created_at timestamptz not null default now()
);

create index if not exists ix_calculatie_artikelen_nummer on calculatie_artikelen(calculatie_nummer);
create index if not exists ix_calculatie_artikelen_naam on calculatie_artikelen(artikel_naam);

create table if not exists instellingen_algemeen (
  id int primary key,
  data jsonb not null,
  version bigint not null default 1,
  updated_at timestamptz not null default now(),
  updated_by_sub text null
);

alter table instellingen_algemeen
  add column if not exists systeem_naam text not null default '';

insert into instellingen_algemeen(id, data) values (1, '{}'::jsonb)
on conflict (id) do nothing;

create table if not exists vestigingen (
  id uuid primary key,
  naam text not null,
  adres text not null,
  postcode text not null,
  plaats text not null,
  telefoon text not null,
  email text not null,
  kvk_nummer text not null,
  btw_nummer text not null,
  iban text not null
);

alter table vestigingen
  add column if not exists instellingen_algemeen_id int not null default 1;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'fk_vestigingen_instellingen_algemeen'
      and conrelid = 'vestigingen'::regclass
  ) then
    alter table vestigingen
      add constraint fk_vestigingen_instellingen_algemeen
      foreign key (instellingen_algemeen_id)
      references instellingen_algemeen(id)
      on delete cascade;
  end if;
end $$;

create index if not exists ix_vestigingen_instellingen_algemeen_id
  on vestigingen(instellingen_algemeen_id);

create table if not exists artikel_categorieen (
  id uuid primary key,
  code text not null unique,
  naam text not null,
  sorteervolgorde int not null default 0,
  actief boolean not null default true
);

create table if not exists artikel_eenheden (
  id uuid primary key,
  code text not null unique,
  naam text not null,
  sorteervolgorde int not null default 0,
  actief boolean not null default true
);

create table if not exists artikelen (
  id uuid primary key,
  naam text not null,
  categorie_id uuid not null references artikel_categorieen(id) on delete restrict,
  eenheid_id uuid not null references artikel_eenheden(id) on delete restrict,
  tariefsoort text not null check (tariefsoort in ('vast', 'zie_prijs')),
  tarief numeric(14,4) null,
  actief boolean not null default true,
  version bigint not null default 1,
  constraint ck_artikelen_tariefsoort_tarief check (
    (tariefsoort = 'vast' and tarief is not null)
    or (tariefsoort = 'zie_prijs' and tarief is null)
  )
);

alter table artikelen add column if not exists version bigint not null default 1;

create unique index if not exists ix_artikelen_naam_lower on artikelen (lower(naam));
create index if not exists ix_artikelen_actief on artikelen (actief);

create table if not exists vsvk_schema_migrations (
  migration_id text primary key,
  applied_at timestamptz not null default now()
);

insert into vestigingen (
  id,
  naam,
  adres,
  postcode,
  plaats,
  telefoon,
  email,
  kvk_nummer,
  btw_nummer,
  iban
)
select
  coalesce(
    nullif(v->>'id', '')::uuid,
    (
      substr(md5(coalesce(v->>'naam', '') || '|' || coalesce(v->>'adres', '') || '|' || coalesce(v->>'pc', '')), 1, 8)
      || '-'
      || substr(md5(coalesce(v->>'naam', '') || '|' || coalesce(v->>'adres', '') || '|' || coalesce(v->>'pc', '')), 9, 4)
      || '-'
      || substr(md5(coalesce(v->>'naam', '') || '|' || coalesce(v->>'adres', '') || '|' || coalesce(v->>'pc', '')), 13, 4)
      || '-'
      || substr(md5(coalesce(v->>'naam', '') || '|' || coalesce(v->>'adres', '') || '|' || coalesce(v->>'pc', '')), 17, 4)
      || '-'
      || substr(md5(coalesce(v->>'naam', '') || '|' || coalesce(v->>'adres', '') || '|' || coalesce(v->>'pc', '')), 21, 12)
    )::uuid
  ),
  coalesce(v->>'naam', ''),
  coalesce(v->>'adres', ''),
  coalesce(v->>'pc', ''),
  coalesce(v->>'plaats', ''),
  coalesce(v->>'tel', ''),
  coalesce(v->>'email', ''),
  coalesce(v->>'kvk', ''),
  coalesce(v->>'btw', ''),
  coalesce(v->>'iban', '')
from instellingen_algemeen i
cross join lateral jsonb_array_elements(coalesce(i.data->'vestigingen', '[]'::jsonb)) as v
where i.id = 1
  and not exists (select 1 from vestigingen);

with ranked_vestigingen as (
  select
    id,
    row_number() over (
      partition by
        instellingen_algemeen_id,
        naam,
        adres,
        postcode,
        plaats,
        telefoon,
        email,
        kvk_nummer,
        btw_nummer,
        iban
      order by id
    ) as duplicate_number
  from vestigingen
)
delete from vestigingen v
using ranked_vestigingen ranked
where v.id = ranked.id
  and ranked.duplicate_number > 1;

insert into vestigingen (
  id,
  naam,
  adres,
  postcode,
  plaats,
  telefoon,
  email,
  kvk_nummer,
  btw_nummer,
  iban
)
select seed.id, seed.naam, seed.adres, seed.postcode, seed.plaats, seed.telefoon,
       seed.email, seed.kvk_nummer, seed.btw_nummer, seed.iban
from (values
  ('10000000-0000-0000-0000-000000000001'::uuid, 'VSVK Pijnacker BV', 'Schouwweg 4', '2642 AK', 'Pijnacker', '085-0491729', 'administratie@pijnacker.vsvk.nl', '55442579', 'NL851714365B01', 'NL86 INGB 0006 8116 55'),
  ('10000000-0000-0000-0000-000000000002'::uuid, 'VSVK Rilland BV', 'Poort 69', '4411 PB', 'Rilland', '085-0491729', 'administratie@rilland.vsvk.nl', '20127088', 'NL822170425B01', 'NL03 INGB 0008 0954 89'),
  ('10000000-0000-0000-0000-000000000003'::uuid, 'VSVK Wamel BV', 'Sterkeburg 1', '6659 AM', 'Wamel', '085-0491729', 'administratie@wamel.vsvk.nl', '52611930', 'NL850520836B01', 'NL08 INGB 0793 9988 08')
) as seed(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban)
where not exists (
  select 1
  from vestigingen existing
  where existing.instellingen_algemeen_id = 1
    and lower(btrim(existing.kvk_nummer)) = lower(btrim(seed.kvk_nummer))
)
on conflict (id) do nothing;

update instellingen_algemeen
set
  data = coalesce(data, '{}'::jsonb) - 'vestigingen',
  version = version + 1,
  updated_at = now()
where id = 1
  and coalesce(data, '{}'::jsonb) ? 'vestigingen';
""";

    await using var cmd = _dataSource.CreateCommand(sql);
    await cmd.ExecuteNonQueryAsync(cancellationToken);
    await ImportArticleCatalogAsync(cancellationToken);
    await MigrateUserInformationAsync(cancellationToken);
    await MigrateUserInformationEmployeeFieldsAsync(cancellationToken);
    await MigrateUserInformationRelationsAsync(cancellationToken);
    await MigratePlanningEmployeeActiveAsync(cancellationToken);
    await MigrateUserSkillLinkTableAsync(cancellationToken);
    await MigrateUserSkillDiplomaDatesAsync(cancellationToken);
    await MigrateSkillsNormalizedNameUniquenessAsync(cancellationToken);
    await MigrateMaterieelAsync(cancellationToken);
    await MigrateRemoveMaterieelImportStateAsync(cancellationToken);
    await MigrateCustomersAsync(cancellationToken);
    await MigrateSuppliersAsync(cancellationToken);
    await MigratePlanningRatesAsync(cancellationToken);
    await MigratePlanningBoardAsync(cancellationToken);
    await MigrateTeamAsync(cancellationToken);
    await MigratePlanningRechtenAsync(cancellationToken);
  }

  private async Task MigrateCustomersAsync(CancellationToken cancellationToken)
  {
    const string sql = """
      create table if not exists klanten (
        id serial primary key,
        aan boolean not null default true,
        debiteurnummer varchar(50) unique not null,
        bedrijfsnaam varchar(255) not null,
        kvk_nummer varchar(20), btw_nummer varchar(30), iban varchar(50), website varchar(255),
        telefoon_algemeen varchar(50), email_algemeen varchar(255),
        straat varchar(255), huisnummer varchar(20), toevoeging varchar(20),
        postcode varchar(10), plaats varchar(100), land varchar(100) default 'Nederland',
        factuur_email varchar(255), afwijkend_factuuradres boolean not null default false,
        vaste_referentie varchar(100), g_rekening_percentage numeric(5,2) default 0.00,
        factureren_per varchar(50), btw_verlegd boolean not null default false,
        mandagenregister_meesturen boolean not null default false,
        opmerkingen text, aangemaakt_op timestamptz default current_timestamp
      );
      alter table klanten add column if not exists iban varchar(50);
      alter table klanten add column if not exists version bigint not null default 1;
      create table if not exists klant_contactpersonen (
        id serial primary key,
        klant_id integer not null references klanten(id) on delete cascade,
        is_standaard_besteller boolean not null default false,
        naam varchar(255) not null, functie varchar(100), telefoon varchar(50),
        email varchar(255), aangemaakt_op timestamptz default current_timestamp
      );
      create unique index if not exists idx_unieke_standaard_besteller
        on klant_contactpersonen (klant_id) where is_standaard_besteller = true;
      create index if not exists ix_klant_contactpersonen_klant_id on klant_contactpersonen (klant_id);
      create table if not exists klant_afwijkende_tarieven (
        id serial primary key,
        klant_id integer not null references klanten(id) on delete cascade,
        omschrijving varchar(255) not null, tarief numeric(10,2) not null,
        eenheid varchar(50), aangemaakt_op timestamptz default current_timestamp
      );
      """;
    await using var command = _dataSource.CreateCommand(sql);
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  private async Task MigrateSuppliersAsync(CancellationToken cancellationToken)
  {
    const string sql = """
      create table if not exists leveranciers (
        id serial primary key,
        aan boolean not null default true,
        debiteurnummer varchar(50) unique not null,
        bedrijfsnaam varchar(255) not null,
        kvk_nummer varchar(20), btw_nummer varchar(30), iban varchar(50), website varchar(255),
        telefoon_algemeen varchar(50), email_algemeen varchar(255),
        straat varchar(255), huisnummer varchar(20), toevoeging varchar(20),
        postcode varchar(10), plaats varchar(100), land varchar(100) default 'Nederland',
        factuur_email varchar(255), afwijkend_factuuradres boolean not null default false,
        vaste_referentie varchar(100), g_rekening_percentage numeric(5,2) default 0.00,
        factureren_per varchar(50), btw_verlegd boolean not null default false,
        mandagenregister_meesturen boolean not null default false,
        opmerkingen text, aangemaakt_op timestamptz default current_timestamp,
        tarieven_version bigint not null default 1, version bigint not null default 1
      );
      alter table leveranciers add column if not exists version bigint not null default 1;
      update leveranciers set version = 1 where version < 1;
      """;
    await using var command = _dataSource.CreateCommand(sql);
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  public async Task MigratePlanningRecordsAsync(CancellationToken cancellationToken = default)
  {
    await MigrateCustomersAsync(cancellationToken);
    await MigrateSuppliersAsync(cancellationToken);
    await MigratePlanningRatesAsync(cancellationToken);
  }

  public async Task MigratePlanningBoardAsync(CancellationToken cancellationToken = default)
  {
    var resourceName = Assembly.GetExecutingAssembly().GetManifestResourceNames()
      .Single(name => name.EndsWith("Db.PlanningBoardMigration.sql", StringComparison.Ordinal));
    await using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName)
      ?? throw new InvalidOperationException("Planning planbordmigratie ontbreekt.");
    using var reader = new StreamReader(stream);
    var migration = await reader.ReadToEndAsync(cancellationToken);
    await using var command = _dataSource.CreateCommand(migration);
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  public async Task MigrateTeamAsync(CancellationToken cancellationToken = default)
  {
    var resourceName = Assembly.GetExecutingAssembly().GetManifestResourceNames()
      .Single(name => name.EndsWith("Db.TeamMigration.sql", StringComparison.Ordinal));
    await using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName)
      ?? throw new InvalidOperationException("Team-migratie ontbreekt.");
    using var reader = new StreamReader(stream);
    var migration = await reader.ReadToEndAsync(cancellationToken);
    await using var command = _dataSource.CreateCommand(migration);
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  public async Task MigratePlanningRechtenAsync(CancellationToken cancellationToken = default)
  {
    var resourceName = Assembly.GetExecutingAssembly().GetManifestResourceNames()
      .Single(name => name.EndsWith("Db.PlanningRechtenMigration.sql", StringComparison.Ordinal));
    await using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName)
      ?? throw new InvalidOperationException("Migratie voor rollen, rechten en instellingen ontbreekt.");
    using var reader = new StreamReader(stream);
    var migration = await reader.ReadToEndAsync(cancellationToken);
    await using (var command = _dataSource.CreateCommand(migration))
      await command.ExecuteNonQueryAsync(cancellationToken);
    await new PlanningRechtenRepository(_dataSource).SeedAsync(cancellationToken);
  }

  public async Task MigratePlanningRatesAsync(CancellationToken cancellationToken = default)
  {
    const string sql = """
      create table if not exists functies (
        id serial primary key, aan boolean not null default true,
        naam varchar(255) not null, toelichting text,
        aangemaakt_op timestamptz default current_timestamp
      );
      create table if not exists standaard_tarieven (
        id serial primary key, functie_id integer not null references functies(id) on delete cascade,
        prijs numeric(10,2) not null, eenheid varchar(50) not null default 'uur',
        geldig_vanaf date not null default current_date, aangemaakt_op timestamptz default current_timestamp
      );
      create index if not exists idx_standaard_tarieven_functie_datum
        on standaard_tarieven (functie_id, geldig_vanaf desc);
      alter table standaard_tarieven add column if not exists version bigint not null default 1;
      alter table klanten add column if not exists tarieven_version bigint not null default 1;
      alter table klant_afwijkende_tarieven add column if not exists functie_id integer references functies(id);
      create unique index if not exists ix_klant_afwijkende_tarieven_klant_functie
        on klant_afwijkende_tarieven (klant_id, functie_id) where functie_id is not null;
      """;
    await using var command = _dataSource.CreateCommand(sql);
    await command.ExecuteNonQueryAsync(cancellationToken);
    var assembly = Assembly.GetExecutingAssembly();
    var resourceName = assembly.GetManifestResourceNames()
      .Single(name => name.EndsWith("Db.PlanningTariffDetailMigration.sql", StringComparison.Ordinal));
    using var stream = assembly.GetManifestResourceStream(resourceName)
      ?? throw new InvalidOperationException("Planning tariefmigratie ontbreekt.");
    using var reader = new StreamReader(stream);
    var migration = await reader.ReadToEndAsync(cancellationToken);
    await using var migrationCommand = _dataSource.CreateCommand(migration);
    await migrationCommand.ExecuteNonQueryAsync(cancellationToken);
  }

  private async Task ImportArticleCatalogAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261101_articles_relational_v1";
    const string migrationSql = """
with legacy_articles as (
  select value as item, ordinal
  from instellingen_algemeen settings
  cross join lateral jsonb_array_elements(case when jsonb_typeof(settings.data->'artikelen') = 'array' then settings.data->'artikelen' else '[]'::jsonb end) with ordinality as source(value, ordinal)
  where settings.id = 1
), seed_categories as (
  select value as naam, ordinal
  from jsonb_array_elements_text($1::jsonb->'categories') with ordinality as source(value, ordinal)
), seed_units as (
  select value as naam, ordinal
  from jsonb_array_elements_text($1::jsonb->'units') with ordinality as source(value, ordinal)
), legacy_category_names as (
  select distinct nullif(btrim(item->>'c'), '') as naam from legacy_articles
), legacy_unit_names as (
  select distinct nullif(btrim(item->>'e'), '') as naam from legacy_articles
)
insert into artikel_categorieen(id, code, naam, sorteervolgorde)
select
  (substr(md5(lower(btrim(naam))), 1, 8) || '-' || substr(md5(lower(btrim(naam))), 9, 4) || '-' || substr(md5(lower(btrim(naam))), 13, 4) || '-' || substr(md5(lower(btrim(naam))), 17, 4) || '-' || substr(md5(lower(btrim(naam))), 21, 12))::uuid,
  lower(regexp_replace(btrim(naam), '[^a-zA-Z0-9]+', '-', 'g')),
  btrim(naam),
  ordinal::int - 1
from seed_categories
where nullif(btrim(naam), '') is not null
on conflict (code) do nothing;

with seed_units as (
  select value as naam, ordinal
  from jsonb_array_elements_text($1::jsonb->'units') with ordinality as source(value, ordinal)
)
insert into artikel_eenheden(id, code, naam, sorteervolgorde)
select
  (substr(md5(lower(btrim(naam))), 1, 8) || '-' || substr(md5(lower(btrim(naam))), 9, 4) || '-' || substr(md5(lower(btrim(naam))), 13, 4) || '-' || substr(md5(lower(btrim(naam))), 17, 4) || '-' || substr(md5(lower(btrim(naam))), 21, 12))::uuid,
  lower(regexp_replace(btrim(naam), '[^a-zA-Z0-9]+', '-', 'g')),
  btrim(naam),
  ordinal::int - 1
from seed_units
where nullif(btrim(naam), '') is not null
on conflict (code) do nothing;

with legacy_articles as (
  select value as item, ordinal
  from instellingen_algemeen settings
  cross join lateral jsonb_array_elements(case when jsonb_typeof(settings.data->'artikelen') = 'array' then settings.data->'artikelen' else '[]'::jsonb end) with ordinality as source(value, ordinal)
  where settings.id = 1
), lookup_names as (
  select distinct nullif(btrim(item->>'c'), '') as naam from legacy_articles
), lookup_unit_names as (
  select distinct nullif(btrim(item->>'e'), '') as naam from legacy_articles
)
insert into artikel_categorieen(id, code, naam, sorteervolgorde)
select
  (substr(md5(lower(btrim(names.naam))), 1, 8) || '-' || substr(md5(lower(btrim(names.naam))), 9, 4) || '-' || substr(md5(lower(btrim(names.naam))), 13, 4) || '-' || substr(md5(lower(btrim(names.naam))), 17, 4) || '-' || substr(md5(lower(btrim(names.naam))), 21, 12))::uuid,
  lower(regexp_replace(btrim(names.naam), '[^a-zA-Z0-9]+', '-', 'g')),
  btrim(names.naam),
  coalesce((select max(sorteervolgorde) + 1 from artikel_categorieen), 0)
from lookup_names names
where names.naam is not null
on conflict (code) do nothing;

with legacy_articles as (
  select value as item
  from instellingen_algemeen settings
  cross join lateral jsonb_array_elements(case when jsonb_typeof(settings.data->'artikelen') = 'array' then settings.data->'artikelen' else '[]'::jsonb end) as source(value)
  where settings.id = 1
), lookup_unit_names as (
  select distinct nullif(btrim(item->>'e'), '') as naam from legacy_articles
)
insert into artikel_eenheden(id, code, naam, sorteervolgorde)
select
  (substr(md5(lower(btrim(names.naam))), 1, 8) || '-' || substr(md5(lower(btrim(names.naam))), 9, 4) || '-' || substr(md5(lower(btrim(names.naam))), 13, 4) || '-' || substr(md5(lower(btrim(names.naam))), 17, 4) || '-' || substr(md5(lower(btrim(names.naam))), 21, 12))::uuid,
  lower(regexp_replace(btrim(names.naam), '[^a-zA-Z0-9]+', '-', 'g')),
  btrim(names.naam),
  coalesce((select max(sorteervolgorde) + 1 from artikel_eenheden), 0)
from lookup_unit_names names
where names.naam is not null
on conflict (code) do nothing;

with legacy_articles as (
  select value as item, ordinal
  from instellingen_algemeen settings
  cross join lateral jsonb_array_elements(case when jsonb_typeof(settings.data->'artikelen') = 'array' then settings.data->'artikelen' else '[]'::jsonb end) with ordinality as source(value, ordinal)
  where settings.id = 1
), ranked as (
  select
    item,
    row_number() over (partition by lower(btrim(item->>'a')) order by ordinal) as duplicate_number
  from legacy_articles
  where nullif(btrim(item->>'a'), '') is not null
)
insert into artikelen(id, naam, categorie_id, eenheid_id, tariefsoort, tarief, actief)
select
  (substr(md5(lower(btrim(source.item->>'a'))), 1, 8) || '-' || substr(md5(lower(btrim(source.item->>'a'))), 9, 4) || '-' || substr(md5(lower(btrim(source.item->>'a'))), 13, 4) || '-' || substr(md5(lower(btrim(source.item->>'a'))), 17, 4) || '-' || substr(md5(lower(btrim(source.item->>'a'))), 21, 12))::uuid,
  btrim(source.item->>'a'),
  categorie.id,
  eenheid.id,
  case when coalesce(source.item->>'t', '') ~ '^-?[0-9]+([.,][0-9]+)?$' then 'vast' else 'zie_prijs' end,
  case when coalesce(source.item->>'t', '') ~ '^-?[0-9]+([.,][0-9]+)?$' then replace(source.item->>'t', ',', '.')::numeric else null end,
  lower(coalesce(source.item->>'act', 'true')) not in ('false', '0', 'nee')
from ranked source
join artikel_categorieen categorie on lower(categorie.naam) = lower(coalesce(nullif(btrim(source.item->>'c'), ''), 'Overig'))
join artikel_eenheden eenheid on lower(eenheid.naam) = lower(coalesce(nullif(btrim(source.item->>'e'), ''), 'uur'))
where source.duplicate_number = 1
on conflict do nothing;

insert into artikelen(id, naam, categorie_id, eenheid_id, tariefsoort, tarief, actief)
select
  (substr(md5(lower(btrim(seed.name))), 1, 8) || '-' || substr(md5(lower(btrim(seed.name))), 9, 4) || '-' || substr(md5(lower(btrim(seed.name))), 13, 4) || '-' || substr(md5(lower(btrim(seed.name))), 17, 4) || '-' || substr(md5(lower(btrim(seed.name))), 21, 12))::uuid,
  btrim(seed.name),
  categorie.id,
  eenheid.id,
  seed."tariffType",
  seed.tariff,
  seed.active
from jsonb_to_recordset($1::jsonb->'articles') as seed(name text, category text, unit text, "tariffType" text, tariff numeric, active boolean)
join artikel_categorieen categorie on lower(categorie.naam) = lower(seed.category)
join artikel_eenheden eenheid on lower(eenheid.naam) = lower(seed.unit)
where not exists (select 1 from artikelen)
on conflict do nothing;

update instellingen_algemeen
set data = coalesce(data, '{}'::jsonb) - 'artikelen', version = version + 1, updated_at = now()
where id = 1 and coalesce(data, '{}'::jsonb) ? 'artikelen';
""";

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    var seedJson = ReadArticleCatalogSeed();
    foreach (var statement in migrationSql.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
    {
      await using var import = new NpgsqlCommand(statement, connection, transaction);
      if (statement.Contains("$1", StringComparison.Ordinal))
      {
        import.Parameters.AddWithValue(NpgsqlDbType.Jsonb, seedJson);
      }
      await import.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateUserInformationAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261102_user_information_v1";
    const string migrationSql = """
      create table user_information (
        keycloak_sub uuid primary key,
        phone_number varchar(32) null,
        alternative_email varchar(254) null,
        digital_signature bytea null,
        digital_signature_media_type varchar(32) null,
        version bigint not null default 1,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        constraint ck_user_information_signature_size
          check (digital_signature is null or octet_length(digital_signature) <= 1048576),
        constraint ck_user_information_signature_content_type
          check ((digital_signature is null) = (digital_signature_media_type is null))
      )
      """;

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var create = new NpgsqlCommand(migrationSql, connection, transaction))
    {
      await create.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateUserInformationEmployeeFieldsAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261113_user_information_employee_fields_v1";
    const string migrationSql = """
      alter table user_information
        add column if not exists employee_number varchar(50) null,
        add column if not exists display_name varchar(200) null,
        add column if not exists job_title varchar(200) null,
        add column if not exists email_address varchar(254) null,
        add column if not exists branch_name varchar(200) null,
        add column if not exists skills text null,
        add column if not exists is_active boolean null;

      create unique index if not exists ux_user_information_employee_number
        on user_information (employee_number)
        where employee_number is not null;
      """;

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var alter = new NpgsqlCommand(migrationSql, connection, transaction))
    {
      await alter.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateUserInformationRelationsAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261113_user_information_relations_v1";
    const string migrationSql = """
      create table if not exists user_skills (
        id uuid primary key default gen_random_uuid(),
        name varchar(200) not null unique,
        constraint ck_user_skills_name_not_empty check (btrim(name) <> '')
      );

      create table if not exists user_information_skills (
        keycloak_sub uuid not null references user_information(keycloak_sub) on delete cascade,
        skill_id uuid not null references user_skills(id) on delete cascade,
        primary key (keycloak_sub, skill_id)
      );

      create index if not exists ix_user_information_skills_skill_id
        on user_information_skills(skill_id);

      alter table user_information
        add column if not exists vestiging_id uuid null;

      do $$
      begin
        if not exists (
          select 1 from pg_constraint
          where conname = 'fk_user_information_vestigingen'
            and conrelid = 'user_information'::regclass
        ) then
          alter table user_information
            add constraint fk_user_information_vestigingen
            foreign key (vestiging_id) references vestigingen(id) on delete restrict;
        end if;
      end $$;

      do $$
      begin
        if exists (
          select 1
          from user_information profile
          where nullif(btrim(profile.branch_name), '') is not null
            and (
              select count(*)
              from vestigingen branch
              where lower(btrim(branch.naam)) = lower(btrim(profile.branch_name))
            ) <> 1
        ) then
          raise exception 'Existing branch names in user_information must each match exactly one vestiging before migration.';
        end if;
      end $$;

      update user_information profile
      set vestiging_id = branch.id
      from vestigingen branch
      where profile.vestiging_id is null
        and nullif(btrim(profile.branch_name), '') is not null
        and lower(btrim(branch.naam)) = lower(btrim(profile.branch_name));

      insert into user_skills(name)
      select distinct btrim(source.skill_name)
      from user_information profile
      cross join lateral unnest(string_to_array(coalesce(profile.skills, ''), ',')) as source(skill_name)
      where btrim(source.skill_name) <> ''
      on conflict (name) do nothing;

      insert into user_information_skills(keycloak_sub, skill_id)
      select distinct profile.keycloak_sub, skill.id
      from user_information profile
      cross join lateral unnest(string_to_array(coalesce(profile.skills, ''), ',')) as source(skill_name)
      join user_skills skill on skill.name = btrim(source.skill_name)
      where btrim(source.skill_name) <> ''
      on conflict do nothing;

      alter table user_information drop column if exists branch_name;
      alter table user_information drop column if exists skills;
      alter table user_information drop column if exists is_active;
      """;

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var alter = new NpgsqlCommand(migrationSql, connection, transaction))
    {
      await alter.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateUserSkillLinkTableAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261113_user_skills_link_table_v1";
    const string migrationSql = """
      alter table user_skills rename to skills;
      alter table skills rename constraint user_skills_pkey to skills_pkey;
      alter table skills rename constraint user_skills_name_key to skills_name_key;
      alter table skills rename constraint ck_user_skills_name_not_empty to ck_skills_name_not_empty;

      alter table user_information_skills rename to user_skills;
      alter table user_skills rename constraint user_information_skills_pkey to user_skills_pkey;
      alter table user_skills rename constraint user_information_skills_keycloak_sub_fkey to user_skills_keycloak_sub_fkey;
      alter table user_skills rename constraint user_information_skills_skill_id_fkey to user_skills_skill_id_fkey;
      alter index ix_user_information_skills_skill_id rename to ix_user_skills_skill_id;
      """;

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var rename = new NpgsqlCommand(migrationSql, connection, transaction))
    {
      await rename.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateUserSkillDiplomaDatesAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261113_user_skills_diploma_dates_v1";
    const string migrationSql = """
      alter table user_skills
        add column if not exists diploma_on date null,
        add column if not exists valid_until date null;
      """;

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var addColumns = new NpgsqlCommand(migrationSql, connection, transaction))
    {
      await addColumns.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateSkillsNormalizedNameUniquenessAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261113_skills_normalized_name_unique_v1";
    const string migrationSql = """
      create unique index if not exists ux_skills_name_normalized
        on skills (lower(btrim(name)));
      """;

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var createIndex = new NpgsqlCommand(migrationSql, connection, transaction))
    {
      await createIndex.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateMaterieelAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261113_materieel_and_groups_v1";
    const string migrationSql = """
      create table if not exists materieelgroep (
        id uuid primary key default gen_random_uuid(),
        omschrijving text not null,
        version bigint not null default 1,
        constraint ck_materieelgroep_omschrijving_not_empty check (btrim(omschrijving) <> '')
      );

      create unique index if not exists ux_materieelgroep_omschrijving_normalized
        on materieelgroep (lower(btrim(omschrijving)));

      create table if not exists materieel (
        id uuid primary key default gen_random_uuid(),
        kenteken text null,
        omschrijving text null,
        standplaats_id uuid null references vestigingen(id) on delete restrict,
        merk text null,
        zoeknaam text null,
        serienummer text null,
        materieelgroep_id uuid null references materieelgroep(id) on delete restrict,
        version bigint not null default 1
      );

      create index if not exists ix_materieel_standplaats_id on materieel(standplaats_id);
      create index if not exists ix_materieel_materieelgroep_id on materieel(materieelgroep_id);

      """;

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var create = new NpgsqlCommand(migrationSql, connection, transaction))
    {
      await create.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigrateRemoveMaterieelImportStateAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261113_remove_materieel_import_state_v1";

    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    await using (var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection,
      transaction))
    {
      marker.Parameters.AddWithValue(migrationId);
      if (await marker.ExecuteScalarAsync(cancellationToken) is null)
      {
        await transaction.CommitAsync(cancellationToken);
        return;
      }
    }

    await using (var drop = new NpgsqlCommand(
      "drop table if exists public.materieel_import_state",
      connection,
      transaction))
    {
      await drop.ExecuteNonQueryAsync(cancellationToken);
    }

    await transaction.CommitAsync(cancellationToken);
  }

  private async Task MigratePlanningEmployeeActiveAsync(CancellationToken cancellationToken)
  {
    const string migrationId = "20261115_planning_employee_active_v1";
    await using var connection = await _dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using var marker = new NpgsqlCommand(
      "insert into vsvk_schema_migrations(migration_id) values ($1) on conflict do nothing returning migration_id",
      connection, transaction);
    marker.Parameters.AddWithValue(migrationId);
    if (await marker.ExecuteScalarAsync(cancellationToken) is not null)
    {
      await using var alter = new NpgsqlCommand("""
        alter table user_information add column if not exists is_active boolean;
        update user_information set is_active = true where is_active is null;
        alter table user_information alter column is_active set default true,
          alter column is_active set not null;
        """, connection, transaction);
      await alter.ExecuteNonQueryAsync(cancellationToken);
    }
    await transaction.CommitAsync(cancellationToken);
  }

  private static string ReadArticleCatalogSeed()
  {
    var resourceName = Assembly.GetExecutingAssembly().GetManifestResourceNames()
      .Single(name => name.EndsWith("Db.Seed.ArtikelCatalogus.json", StringComparison.Ordinal));
    using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName)
      ?? throw new InvalidOperationException("Artikelcatalogus seed resource is missing.");
    using var reader = new StreamReader(stream);
    return reader.ReadToEnd();
  }
}
