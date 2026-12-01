using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public enum VerkoopMutatie { Ok, NietGevonden, Conflict, BestaatAl, Ongeldig, NietCompleet, OpProforma }

public sealed record VerkoopResultaat<T>(VerkoopMutatie Status, T? Waarde, string? Melding = null);

/// <summary>
/// Werkbonnen › Verkoop: referenties voor de bedragen, urenstaten per werkopdracht per dag (goedkeuren/heropenen),
/// verkoop-uren en functie per werkbon, en de stamgegevens contract/uurloon (medewerker) en prijzen (materieel).
/// Optimistische concurrency: versie in het update-predicaat, aanmaken met "on conflict do nothing".
/// </summary>
public sealed class VerkoopRepository(NpgsqlDataSource dataSource)
{
  public async Task<VerkoopReferentiesDto> ReferentiesAsync(CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    var functies = new List<VerkoopFunctieDto>();
    await using (var command = new NpgsqlCommand("""
      select f.id, f.naam, t.prijs, t.eenheid
      from functies f
      left join lateral (select prijs, eenheid from standaard_tarieven s
        where s.functie_id = f.id and s.geldig_vanaf <= current_date order by s.geldig_vanaf desc, s.id desc limit 1) t on true
      where f.aan order by f.naam
      """, connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
        functies.Add(new(reader.GetInt32(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetDecimal(2), reader.IsDBNull(3) ? null : reader.GetString(3)));

    var klant = new List<VerkoopKlantTariefDto>();
    await using (var command = new NpgsqlCommand(
      "select klant_id, functie_id, tarief from klant_afwijkende_tarieven where functie_id is not null", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken)) klant.Add(new(reader.GetInt32(0), reader.GetInt32(1), reader.GetDecimal(2)));

    var toeslagen = new List<VerkoopToeslagDto>();
    await using (var command = new NpgsqlCommand("select id, naam, verkoop_pct, zzp_pct from planning_toeslagen order by volgorde, id", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken)) toeslagen.Add(new(reader.GetString(0), reader.GetString(1), reader.GetDecimal(2), reader.GetDecimal(3)));

    decimal opslag = 40;
    await using (var command = new NpgsqlCommand("select loon_opslag from planning_instellingen order by id limit 1", connection))
      if (await command.ExecuteScalarAsync(cancellationToken) is decimal waarde) opslag = waarde;

    var medewerkers = new List<VerkoopMedewerkerDto>();
    await using (var command = new NpgsqlCommand("select medewerker_id, contract, uurloon, functie_id from planning_medewerker_contract", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
        medewerkers.Add(new(reader.GetString(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetDecimal(2), reader.IsDBNull(3) ? null : reader.GetInt32(3)));

    var materieel = new List<VerkoopMaterieelDto>();
    await using (var command = new NpgsqlCommand("""
      select m.id, m.kenteken, m.omschrijving, coalesce(p.per, 'dag'), p.uurprijs, p.dagprijs, p.weekprijs
      from materieel m left join materieel_prijs p on p.materieel_id = m.id
      """, connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
        materieel.Add(new(reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2),
          reader.GetString(3), Dec(reader, 4), Dec(reader, 5), Dec(reader, 6)));

    return new(functies, klant, toeslagen, opslag, medewerkers, materieel);
  }

  private const string UrenstaatKolommen = """
    u.werkopdracht_id, u.datum, u.status, u.mat_min, u.extra, u.snapshot, u.tot_verkoop, u.tot_inkoop, u.regie,
    u.goedgekeurd_op, u.goedgekeurd_door, u.proforma_id, u.version
    """;

  public async Task<List<UrenstaatDto>> UrenstatenAsync(DateOnly van, DateOnly tot, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand($"""
      select {UrenstaatKolommen}
      from urenstaten u join werkopdrachten wo on wo.id = u.werkopdracht_id left join vestigingen v on v.id = wo.vestiging_id
      where u.datum between @van and @tot and (@branch::text is null or v.naam = @branch::text)
      order by u.datum, u.werkopdracht_id
      """, connection);
    command.Parameters.AddWithValue("van", van);
    command.Parameters.AddWithValue("tot", tot);
    command.Parameters.Add(new NpgsqlParameter("branch", NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
    var result = new List<UrenstaatDto>();
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken)) result.Add(LeesUrenstaat(reader));
    return result;
  }

  /// <summary>Extra kosten en aangepaste materieeluren van een (nog open) dag. Versie 0 = nog geen urenstaat.</summary>
  public async Task<VerkoopResultaat<UrenstaatDto>> SaveUrenstaatAsync(Guid werkopdrachtId, DateOnly datum, long version,
    UrenstaatWriteRequest request, string actor, string? branch, CancellationToken cancellationToken)
  {
    if (!GeldigJson(request.MatMin, JsonValueKind.Object) || !GeldigJson(request.Extra, JsonValueKind.Array)) return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    if (!await OrderInScopeAsync(connection, transaction, werkopdrachtId, branch, cancellationToken)) return new(VerkoopMutatie.NietGevonden, null);
    var sql = version == 0
      ? """
        insert into urenstaten (werkopdracht_id, datum, mat_min, extra, gewijzigd_door)
        values (@wo, @datum, coalesce(@mat, '{}'::jsonb), coalesce(@extra, '[]'::jsonb), @actor)
        on conflict (werkopdracht_id, datum) do nothing
        """
      : """
        update urenstaten set mat_min = coalesce(@mat, mat_min), extra = coalesce(@extra, extra),
          version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
        where werkopdracht_id = @wo and datum = @datum and version = @version and status = 'open'
        """;
    await using (var command = new NpgsqlCommand(sql, connection, transaction))
    {
      command.Parameters.AddWithValue("wo", werkopdrachtId);
      command.Parameters.AddWithValue("datum", datum);
      command.Parameters.AddWithValue("version", version);
      command.Parameters.AddWithValue("actor", actor);
      Json(command, "mat", request.MatMin);
      Json(command, "extra", request.Extra);
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    var dto = await UrenstaatAsync(connection, transaction, werkopdrachtId, datum, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(VerkoopMutatie.Ok, dto);
  }

  /// <summary>
  /// Dag goedkeuren: alleen als elke werkbon van eigen mensen op die dag binnen is en de inkoop vaststaat.
  /// De bonnen gaan op Verwerkt en de werkopdracht krijgt een nieuwe versie (zelfde transactie).
  /// </summary>
  public async Task<VerkoopResultaat<UrenstaatDto>> GoedkeurenAsync(Guid werkopdrachtId, DateOnly datum, UrenstaatGoedkeurRequest request,
    string actorNaam, string actor, string? branch, CancellationToken cancellationToken)
  {
    if (request.Snapshot.ValueKind != JsonValueKind.Object || request.TotVerkoop is < -10_000_000 or > 10_000_000 ||
        request.TotInkoop is < -10_000_000 or > 10_000_000) return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    if (!await OrderInScopeAsync(connection, transaction, werkopdrachtId, branch, cancellationToken)) return new(VerkoopMutatie.NietGevonden, null);

    var open = new List<string>();
    await using (var check = new NpgsqlCommand("""
      select wb.nummer, wb.status, r.inkoop_vast_op is not null
      from werkbonnen wb join inzet i on i.id = wb.inzet_id join klussen k on k.id = i.klus_id
      left join werkbon_registraties r on r.werkbon_id = wb.id
      where k.werkopdracht_id = @wo and coalesce(i.datum, k.datum) = @datum and wb.status <> 'vervallen' and i.medewerker_id is not null
      """, connection, transaction))
    {
      check.Parameters.AddWithValue("wo", werkopdrachtId);
      check.Parameters.AddWithValue("datum", datum);
      await using var reader = await check.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
      {
        var status = reader.GetString(1);
        if (status is "aangemaakt" or "uitgereikt") open.Add(reader.GetString(0) + " nog niet binnen");
        else if (status != "verwerkt" && !reader.GetBoolean(2)) open.Add(reader.GetString(0) + " inkoop nog niet vastgesteld");
      }
    }
    if (open.Count > 0) return new(VerkoopMutatie.NietCompleet, null, string.Join(", ", open));

    var sql = request.Version == 0
      ? """
        insert into urenstaten (werkopdracht_id, datum, status, snapshot, tot_verkoop, tot_inkoop, regie, goedgekeurd_op, goedgekeurd_door, gewijzigd_door)
        values (@wo, @datum, 'goedgekeurd', @snap, @totv, @toti, @regie, now(), @naam, @actor)
        on conflict (werkopdracht_id, datum) do nothing
        """
      : """
        update urenstaten set status = 'goedgekeurd', snapshot = @snap, tot_verkoop = @totv, tot_inkoop = @toti, regie = @regie,
          goedgekeurd_op = now(), goedgekeurd_door = @naam, version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
        where werkopdracht_id = @wo and datum = @datum and version = @version and status = 'open'
        """;
    await using (var command = new NpgsqlCommand(sql, connection, transaction))
    {
      command.Parameters.AddWithValue("wo", werkopdrachtId);
      command.Parameters.AddWithValue("datum", datum);
      command.Parameters.AddWithValue("version", request.Version);
      command.Parameters.AddWithValue("totv", request.TotVerkoop);
      command.Parameters.AddWithValue("toti", request.TotInkoop);
      command.Parameters.AddWithValue("regie", request.Regie);
      command.Parameters.AddWithValue("naam", actorNaam);
      command.Parameters.AddWithValue("actor", actor);
      command.Parameters.Add(new NpgsqlParameter("snap", NpgsqlDbType.Jsonb) { Value = request.Snapshot.GetRawText() });
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    await using (var bonnen = new NpgsqlCommand("""
      update werkbonnen wb set status = 'verwerkt'
      from inzet i join klussen k on k.id = i.klus_id
      where i.id = wb.inzet_id and k.werkopdracht_id = @wo and coalesce(i.datum, k.datum) = @datum
        and i.medewerker_id is not null and wb.status in ('retour', 'binnen');
      update werkopdrachten set version = version + 1 where id = @wo;
      """, connection, transaction))
    {
      bonnen.Parameters.AddWithValue("wo", werkopdrachtId);
      bonnen.Parameters.AddWithValue("datum", datum);
      await bonnen.ExecuteNonQueryAsync(cancellationToken);
    }
    var dto = await UrenstaatAsync(connection, transaction, werkopdrachtId, datum, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(VerkoopMutatie.Ok, dto);
  }

  public async Task<VerkoopResultaat<UrenstaatDto>> HeropenAsync(Guid werkopdrachtId, DateOnly datum, long version, string actor,
    string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    if (!await OrderInScopeAsync(connection, transaction, werkopdrachtId, branch, cancellationToken)) return new(VerkoopMutatie.NietGevonden, null);
    var huidig = await UrenstaatAsync(connection, transaction, werkopdrachtId, datum, cancellationToken);
    if (huidig is null) return new(VerkoopMutatie.NietGevonden, null);
    if (huidig.ProformaId is not null) return new(VerkoopMutatie.OpProforma, null);
    await using (var command = new NpgsqlCommand("""
      update urenstaten set status = 'open', snapshot = null, tot_verkoop = null, tot_inkoop = null, goedgekeurd_op = null,
        goedgekeurd_door = null, version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where werkopdracht_id = @wo and datum = @datum and version = @version and status = 'goedgekeurd' and proforma_id is null
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("wo", werkopdrachtId);
      command.Parameters.AddWithValue("datum", datum);
      command.Parameters.AddWithValue("version", version);
      command.Parameters.AddWithValue("actor", actor);
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    var dto = await UrenstaatAsync(connection, transaction, werkopdrachtId, datum, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(VerkoopMutatie.Ok, dto);
  }

  /// <summary>Verkoop-uren en functie van één werkbon (kan ook als de inkoop vaststaat, niet meer na goedkeuren).</summary>
  public async Task<VerkoopResultaat<WerkbonRegistratieDto>> SaveWerkbonVerkoopAsync(Guid werkbonId, long version,
    WerkbonVerkoopWriteRequest request, string actor, string? branch, CancellationToken cancellationToken)
  {
    if (request.VerkoopMin is < 0 or > 1440) return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using (var command = new NpgsqlCommand("""
      update werkbon_registraties r set verkoop_min = @min, functie_id = @functie,
        version = r.version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      from werkbonnen wb join inzet i on i.id = wb.inzet_id join klussen k on k.id = i.klus_id
      join werkopdrachten wo on wo.id = k.werkopdracht_id left join vestigingen v on v.id = wo.vestiging_id
      where r.werkbon_id = @id and wb.id = r.werkbon_id and r.version = @version and wb.status <> 'verwerkt'
        and (@branch::text is null or v.naam = @branch::text)
        and (@functie::int is null or exists (select 1 from functies f where f.id = @functie::int))
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("id", werkbonId);
      command.Parameters.AddWithValue("version", version);
      command.Parameters.AddWithValue("actor", actor);
      command.Parameters.Add(new NpgsqlParameter("min", NpgsqlDbType.Integer) { Value = (object?)request.VerkoopMin ?? DBNull.Value });
      command.Parameters.Add(new NpgsqlParameter("functie", NpgsqlDbType.Integer) { Value = (object?)request.FunctieId ?? DBNull.Value });
      command.Parameters.Add(new NpgsqlParameter("branch", NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    WerkbonRegistratieDto? dto = null;
    await using (var lees = new NpgsqlCommand("""
      select r.werkbon_id, r.start_tijd, r.eind_tijd, r.reistijd_min, r.pauze_min, r.opmerking, r.overgenomen_door, r.overgenomen_op,
        r.origineel_start, r.origineel_eind, r.origineel_reistijd_min, r.origineel_pauze_min, r.version,
        r.vertrek, r.aankomst, r.vertrek_werk, r.terug, r.inkoop_min, r.inkoop_reden, r.inkoop_vast_op, r.inkoop_vast_door, r.inkoop_vast_min,
        r.verkoop_min, r.functie_id
      from werkbon_registraties r where r.werkbon_id = @id
      """, connection, transaction))
    {
      lees.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await lees.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken)) dto = WerkbonRegistratieRepository.Lees(reader, 0, []);
    }
    await transaction.CommitAsync(cancellationToken);
    return new(VerkoopMutatie.Ok, dto);
  }

  public async Task<MedewerkerContractDto> ContractAsync(string medewerkerId, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand(
      "select contract, uurloon, functie_id, version from planning_medewerker_contract where medewerker_id = @id", connection);
    command.Parameters.AddWithValue("id", medewerkerId);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    return await reader.ReadAsync(cancellationToken)
      ? new(medewerkerId, reader.GetString(0), Dec(reader, 1), reader.IsDBNull(2) ? null : reader.GetInt32(2), reader.GetInt64(3))
      : new(medewerkerId, "loondienst", null, null, 0);
  }

  public async Task<VerkoopResultaat<MedewerkerContractDto>> SaveContractAsync(string medewerkerId, long version,
    MedewerkerContractWriteRequest request, string actor, CancellationToken cancellationToken)
  {
    if (request.Contract is not ("loondienst" or "nuluren" or "zzp") || request.Uurloon is < 0 or > 1000) return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using (var bestaat = new NpgsqlCommand("select 1 from user_information where keycloak_sub = @id", connection))
    {
      bestaat.Parameters.AddWithValue("id", medewerkerId);
      if (await bestaat.ExecuteScalarAsync(cancellationToken) is null) return new(VerkoopMutatie.NietGevonden, null);
    }
    var sql = version == 0
      ? """
        insert into planning_medewerker_contract (medewerker_id, contract, uurloon, functie_id, gewijzigd_door)
        select @id, @contract, @uurloon, @functie, @actor where @functie::int is null or exists (select 1 from functies where id = @functie::int)
        on conflict (medewerker_id) do nothing
        """
      : """
        update planning_medewerker_contract set contract = @contract, uurloon = @uurloon, functie_id = @functie,
          version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
        where medewerker_id = @id and version = @version
          and (@functie::int is null or exists (select 1 from functies where id = @functie::int))
        """;
    await using (var command = new NpgsqlCommand(sql, connection))
    {
      command.Parameters.AddWithValue("id", medewerkerId);
      command.Parameters.AddWithValue("version", version);
      command.Parameters.AddWithValue("contract", request.Contract);
      command.Parameters.AddWithValue("actor", actor);
      command.Parameters.Add(new NpgsqlParameter("uurloon", NpgsqlDbType.Numeric) { Value = (object?)request.Uurloon ?? DBNull.Value });
      command.Parameters.Add(new NpgsqlParameter("functie", NpgsqlDbType.Integer) { Value = (object?)request.FunctieId ?? DBNull.Value });
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    return new(VerkoopMutatie.Ok, await ContractAsync(medewerkerId, cancellationToken));
  }

  public async Task<MaterieelPrijsDto?> PrijsAsync(Guid materieelId, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("""
      select coalesce(p.per, 'dag'), p.uurprijs, p.dagprijs, p.weekprijs, coalesce(p.version, 0)
      from materieel m left join materieel_prijs p on p.materieel_id = m.id where m.id = @id
      """, connection);
    command.Parameters.AddWithValue("id", materieelId);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    return await reader.ReadAsync(cancellationToken)
      ? new(materieelId, reader.GetString(0), Dec(reader, 1), Dec(reader, 2), Dec(reader, 3), reader.GetInt64(4)) : null;
  }

  public async Task<VerkoopResultaat<MaterieelPrijsDto>> SavePrijsAsync(Guid materieelId, long version, MaterieelPrijsWriteRequest request,
    string actor, CancellationToken cancellationToken)
  {
    static bool Bedrag(decimal? x) => x is null or (>= 0 and <= 100000);
    if (request.Per is not ("uur" or "dag" or "week") || !Bedrag(request.Uurprijs) || !Bedrag(request.Dagprijs) || !Bedrag(request.Weekprijs))
      return new(VerkoopMutatie.Ongeldig, null);
    if (await PrijsAsync(materieelId, cancellationToken) is null) return new(VerkoopMutatie.NietGevonden, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    var sql = version == 0
      ? """
        insert into materieel_prijs (materieel_id, per, uurprijs, dagprijs, weekprijs, gewijzigd_door)
        values (@id, @per, @uur, @dag, @week, @actor) on conflict (materieel_id) do nothing
        """
      : """
        update materieel_prijs set per = @per, uurprijs = @uur, dagprijs = @dag, weekprijs = @week,
          version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
        where materieel_id = @id and version = @version
        """;
    await using (var command = new NpgsqlCommand(sql, connection))
    {
      command.Parameters.AddWithValue("id", materieelId);
      command.Parameters.AddWithValue("version", version);
      command.Parameters.AddWithValue("per", request.Per);
      command.Parameters.AddWithValue("actor", actor);
      foreach (var (naam, waarde) in new[] { ("uur", request.Uurprijs), ("dag", request.Dagprijs), ("week", request.Weekprijs) })
        command.Parameters.Add(new NpgsqlParameter(naam, NpgsqlDbType.Numeric) { Value = (object?)waarde ?? DBNull.Value });
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    return new(VerkoopMutatie.Ok, await PrijsAsync(materieelId, cancellationToken));
  }

  private static async Task<bool> OrderInScopeAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid werkopdrachtId,
    string? branch, CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand("""
      select 1 from werkopdrachten wo left join vestigingen v on v.id = wo.vestiging_id
      where wo.id = @id and (@branch::text is null or v.naam = @branch::text)
      """, connection, transaction);
    command.Parameters.AddWithValue("id", werkopdrachtId);
    command.Parameters.Add(new NpgsqlParameter("branch", NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
    return await command.ExecuteScalarAsync(cancellationToken) is not null;
  }

  private static async Task<UrenstaatDto?> UrenstaatAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid werkopdrachtId,
    DateOnly datum, CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand($"select {UrenstaatKolommen} from urenstaten u where u.werkopdracht_id = @wo and u.datum = @datum",
      connection, transaction);
    command.Parameters.AddWithValue("wo", werkopdrachtId);
    command.Parameters.AddWithValue("datum", datum);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    return await reader.ReadAsync(cancellationToken) ? LeesUrenstaat(reader) : null;
  }

  private static UrenstaatDto LeesUrenstaat(NpgsqlDataReader reader)
  {
    static JsonElement Doc(string text) { using var doc = JsonDocument.Parse(text); return doc.RootElement.Clone(); }
    return new(reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1), reader.GetString(2), Doc(reader.GetString(3)), Doc(reader.GetString(4)),
      reader.IsDBNull(5) ? null : Doc(reader.GetString(5)), Dec(reader, 6), Dec(reader, 7), reader.IsDBNull(8) ? null : reader.GetBoolean(8),
      reader.IsDBNull(9) ? null : reader.GetFieldValue<DateTimeOffset>(9), reader.IsDBNull(10) ? null : reader.GetString(10),
      reader.IsDBNull(11) ? null : reader.GetGuid(11), reader.GetInt64(12));
  }

  public static bool GeldigJson(JsonElement? waarde, JsonValueKind soort) =>
    waarde is null || waarde.Value.ValueKind == JsonValueKind.Null ||
    (waarde.Value.ValueKind == soort && waarde.Value.GetRawText().Length <= 20000);

  private static void Json(NpgsqlCommand command, string naam, JsonElement? waarde) =>
    command.Parameters.Add(new NpgsqlParameter(naam, NpgsqlDbType.Jsonb)
    {
      Value = waarde is { ValueKind: not JsonValueKind.Null and not JsonValueKind.Undefined } w ? w.GetRawText() : DBNull.Value
    });

  private static decimal? Dec(NpgsqlDataReader reader, int i) => reader.IsDBNull(i) ? null : reader.GetDecimal(i);
}
