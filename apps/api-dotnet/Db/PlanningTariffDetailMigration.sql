create or replace function planning_bump_shared_rate_versions() returns trigger
language plpgsql as $$
begin
  if new.naam is distinct from old.naam or new.aan is distinct from old.aan then
    execute format('update %I.standaard_tarieven set version = version + 1 where functie_id = $1', tg_table_schema)
      using new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists planning_bump_shared_rate_versions on functies;
create trigger planning_bump_shared_rate_versions
  after update of naam, aan on functies
  for each row execute function planning_bump_shared_rate_versions();

-- Geïmporteerde functies/tarieven hebben expliciete id's: zorg dat id een sequence-default heeft en dat die voorbij het
-- hoogste bestaande id staat, anders faalt "arbeidstarief toevoegen" op een dubbele primaire sleutel.
do $$
declare t text; seq text;
begin
  foreach t in array array['functies', 'standaard_tarieven'] loop
    seq := pg_get_serial_sequence(t, 'id');
    if seq is null and not exists (select 1 from information_schema.columns
        where table_schema = current_schema() and table_name = t and column_name = 'id' and is_identity = 'YES') then
      execute format('create sequence if not exists %I owned by %I.id', t || '_id_seq', t);
      execute format('alter table %I alter column id set default nextval(%L)', t, t || '_id_seq');
      seq := pg_get_serial_sequence(t, 'id');
    end if;
    if seq is not null then
      execute format('select setval(%L, greatest(coalesce((select max(id) from %I), 0), 1), (select count(*) > 0 from %I))', seq, t, t);
    end if;
  end loop;
end $$;
