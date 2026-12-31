using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

/// <summary>
/// Tariefafspraken voor materieel: per categorie vastgelegd (materieel_tarieven) en per stuk gekoppeld
/// met één standaardafspraak (materieel_tarief_koppeling). Koppelingen gebruiken materieel.tarieven_version
/// als concurrency-token; een afspraak heeft een eigen version.
/// </summary>
public sealed class MaterieelTariefRepository(NpgsqlDataSource dataSource)
{
  public static readonly string[] Eenheden = ["uur", "dag", "week", "kilometer", "stuk"];

  /// <summary>Alle afspraken (Lijsten › Materieeltarieven), met categorie en aantal gekoppelde stukken.</summary>
  public async Task<List<MaterieelTariefLijstDto>> LijstAsync(Guid? id, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("""
      select t.id, t.actief, t.materieelcategorie_id, c.naam, t.code, t.omschrijving, t.eenheid, t.prijs, t.geldig_vanaf, t.version,
             (select count(*)::int from materieel_tarief_koppeling k where k.tarief_id = t.id)
      from materieel_tarieven t join materieelcategorie c on c.id = t.materieelcategorie_id
      where @id::uuid is null or t.id = @id
      order by c.naam, t.omschrijving, t.eenheid, t.code
      """, connection);
    command.Parameters.Add(new NpgsqlParameter("id", NpgsqlDbType.Uuid) { Value = (object?)id ?? DBNull.Value });
    var result = new List<MaterieelTariefLijstDto>();
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
      result.Add(new(reader.GetGuid(0), reader.GetBoolean(1), reader.GetGuid(2), reader.GetString(3),
        reader.IsDBNull(4) ? null : reader.GetString(4), reader.GetString(5), reader.GetString(6),
        reader.IsDBNull(7) ? null : reader.GetDecimal(7), reader.IsDBNull(8) ? null : reader.GetFieldValue<DateOnly>(8),
        reader.GetInt64(9), reader.GetInt32(10)));
    return result;
  }

  /// <summary>De stukken achter het getal Stukken in de lijst: alle vestigingen, ook niet-actief. Null = de afspraak bestaat niet.</summary>
  public async Task<List<MaterieelTariefStukDto>?> StukkenAsync(Guid tariefId, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("""
      select m.id, nullif(btrim(m.zoeknaam), ''), m.omschrijving, m.kenteken, v.naam, m.is_active, k.standaard
      from materieel_tarieven t
      left join materieel_tarief_koppeling k on k.tarief_id = t.id
      left join materieel m on m.id = k.materieel_id
      left join vestigingen v on v.id = m.standplaats_id
      where t.id = @id
      order by m.is_active desc, lower(m.omschrijving), m.kenteken, m.id
      """, connection);
    command.Parameters.AddWithValue("id", tariefId);
    List<MaterieelTariefStukDto>? result = null;
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
    {
      result ??= [];
      if (reader.IsDBNull(0)) continue; // afspraak zonder gekoppelde stukken
      result.Add(new(reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2),
        reader.IsDBNull(3) ? null : reader.GetString(3), reader.IsDBNull(4) ? null : reader.GetString(4), reader.GetBoolean(5), reader.GetBoolean(6)));
    }
    return result;
  }

  public async Task<List<MaterieelCategorieKeuzeDto>> CategorieenAsync(CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("select id, naam from materieelcategorie order by volgorde, naam", connection);
    var result = new List<MaterieelCategorieKeuzeDto>();
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken)) result.Add(new(reader.GetGuid(0), reader.GetString(1)));
    return result;
  }

  public async Task<MaterieelTarievenDto?> TarievenAsync(Guid materieelId, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    Guid? categorieId; string? categorie; long version;
    await using (var command = new NpgsqlCommand("""
      select m.materieelcategorie_id, c.naam, m.tarieven_version
      from materieel m left join materieelcategorie c on c.id = m.materieelcategorie_id where m.id = @id
      """, connection))
    {
      command.Parameters.AddWithValue("id", materieelId);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      if (!await reader.ReadAsync(cancellationToken)) return null;
      categorieId = reader.IsDBNull(0) ? null : reader.GetGuid(0);
      categorie = reader.IsDBNull(1) ? null : reader.GetString(1);
      version = reader.GetInt64(2);
    }
    var afspraken = new List<MaterieelTariefDto>();
    await using (var command = new NpgsqlCommand("""
      select t.id, t.materieelcategorie_id, t.code, t.omschrijving, t.eenheid, t.prijs, t.geldig_vanaf, t.actief, t.version,
             k.materieel_id is not null, coalesce(k.standaard, false)
      from materieel_tarieven t
      left join materieel_tarief_koppeling k on k.tarief_id = t.id and k.materieel_id = @id
      where t.materieelcategorie_id = @categorie or k.materieel_id is not null
      order by (k.materieel_id is null), t.omschrijving, t.eenheid, t.code
      """, connection))
    {
      command.Parameters.AddWithValue("id", materieelId);
      command.Parameters.Add(new NpgsqlParameter("categorie", NpgsqlDbType.Uuid) { Value = (object?)categorieId ?? DBNull.Value });
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        afspraken.Add(Lees(reader));
    }
    return new(materieelId, categorieId, categorie, version, afspraken);
  }

  /// <summary>Koppelingen van één stuk in één keer vervangen, met versiecontrole op materieel.tarieven_version.</summary>
  public async Task<VerkoopResultaat<MaterieelTarievenDto>> SaveKoppelingenAsync(Guid materieelId, long version,
    MaterieelTariefKoppelingWriteRequest request, CancellationToken cancellationToken)
  {
    var keuzes = request.Koppelingen ?? [];
    if (keuzes.Count > 200 || keuzes.Count(item => item.Standaard) > 1 ||
        keuzes.GroupBy(item => item.TariefId).Any(group => group.Count() > 1))
      return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using (var command = new NpgsqlCommand(
      "update materieel set tarieven_version = tarieven_version + 1 where id = @id and tarieven_version = @version", connection, transaction))
    {
      command.Parameters.AddWithValue("id", materieelId);
      command.Parameters.AddWithValue("version", version);
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0)
      {
        await transaction.RollbackAsync(cancellationToken);
        return new(await BestaatAsync(materieelId, cancellationToken) ? VerkoopMutatie.Conflict : VerkoopMutatie.NietGevonden, null);
      }
    }
    if (keuzes.Count > 0)
    {
      await using var check = new NpgsqlCommand("select count(*) from materieel_tarieven where id = any(@ids)", connection, transaction);
      check.Parameters.AddWithValue("ids", keuzes.Select(item => item.TariefId).ToArray());
      if ((long)(await check.ExecuteScalarAsync(cancellationToken) ?? 0L) != keuzes.Count)
      {
        await transaction.RollbackAsync(cancellationToken);
        return new(VerkoopMutatie.Ongeldig, null, "Een afspraak bestaat niet meer.");
      }
    }
    await using (var delete = new NpgsqlCommand("delete from materieel_tarief_koppeling where materieel_id = @id", connection, transaction))
    {
      delete.Parameters.AddWithValue("id", materieelId);
      await delete.ExecuteNonQueryAsync(cancellationToken);
    }
    foreach (var keuze in keuzes)
    {
      await using var insert = new NpgsqlCommand(
        "insert into materieel_tarief_koppeling (materieel_id, tarief_id, standaard) values (@id, @tarief, @standaard)", connection, transaction);
      insert.Parameters.AddWithValue("id", materieelId);
      insert.Parameters.AddWithValue("tarief", keuze.TariefId);
      insert.Parameters.AddWithValue("standaard", keuze.Standaard);
      await insert.ExecuteNonQueryAsync(cancellationToken);
    }
    await transaction.CommitAsync(cancellationToken);
    return new(VerkoopMutatie.Ok, await TarievenAsync(materieelId, cancellationToken));
  }

  public async Task<VerkoopResultaat<MaterieelTariefDto>> CreateAsync(Guid categorieId, MaterieelTariefWriteRequest request,
    string actor, CancellationToken cancellationToken)
  {
    if (!Geldig(request)) return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using (var exists = new NpgsqlCommand("select 1 from materieelcategorie where id = @id", connection))
    {
      exists.Parameters.AddWithValue("id", categorieId);
      if (await exists.ExecuteScalarAsync(cancellationToken) is null) return new(VerkoopMutatie.NietGevonden, null);
    }
    await using var command = new NpgsqlCommand("""
      insert into materieel_tarieven (materieelcategorie_id, code, omschrijving, eenheid, prijs, geldig_vanaf, actief, gewijzigd_door)
      values (@categorie, @code, @omschrijving, @eenheid, @prijs, @geldig, @actief, @actor)
      on conflict do nothing
      returning id, materieelcategorie_id, code, omschrijving, eenheid, prijs, geldig_vanaf, actief, version, false, false
      """, connection);
    command.Parameters.AddWithValue("categorie", categorieId);
    Vul(command, request, actor);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    return await reader.ReadAsync(cancellationToken)
      ? new(VerkoopMutatie.Ok, Lees(reader))
      : new(VerkoopMutatie.BestaatAl, null, "Deze code bestaat al.");
  }

  public async Task<VerkoopResultaat<MaterieelTariefDto>> UpdateAsync(Guid tariefId, long version, MaterieelTariefWriteRequest request,
    string actor, CancellationToken cancellationToken)
  {
    if (!Geldig(request)) return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("""
      update materieel_tarieven set materieelcategorie_id = coalesce(@categorie, materieelcategorie_id),
        code = @code, omschrijving = @omschrijving, eenheid = @eenheid, prijs = @prijs,
        geldig_vanaf = @geldig, actief = @actief, version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where id = @id and version = @version
      returning id, materieelcategorie_id, code, omschrijving, eenheid, prijs, geldig_vanaf, actief, version, false, false
      """, connection);
    command.Parameters.AddWithValue("id", tariefId);
    command.Parameters.AddWithValue("version", version);
    command.Parameters.Add(new NpgsqlParameter("categorie", NpgsqlDbType.Uuid) { Value = (object?)request.CategorieId ?? DBNull.Value });
    Vul(command, request, actor);
    try
    {
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken)) return new(VerkoopMutatie.Ok, Lees(reader));
    }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.UniqueViolation)
    {
      return new(VerkoopMutatie.BestaatAl, null, "Deze code bestaat al.");
    }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.ForeignKeyViolation)
    {
      return new(VerkoopMutatie.Ongeldig, null, "Deze categorie bestaat niet.");
    }
    await using var exists = new NpgsqlCommand("select 1 from materieel_tarieven where id = @id", connection);
    exists.Parameters.AddWithValue("id", tariefId);
    return new(await exists.ExecuteScalarAsync(cancellationToken) is null ? VerkoopMutatie.NietGevonden : VerkoopMutatie.Conflict, null);
  }

  private async Task<bool> BestaatAsync(Guid materieelId, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("select 1 from materieel where id = @id", connection);
    command.Parameters.AddWithValue("id", materieelId);
    return await command.ExecuteScalarAsync(cancellationToken) is not null;
  }

  internal static bool Geldig(MaterieelTariefWriteRequest request) =>
    !string.IsNullOrWhiteSpace(request.Omschrijving) && request.Omschrijving.Trim().Length <= 200 &&
    (request.Code is null || request.Code.Trim().Length <= 50) &&
    request.Eenheid is not null && Eenheden.Contains(request.Eenheid) &&
    request.Prijs is null or (>= 0 and <= 100000);

  private static void Vul(NpgsqlCommand command, MaterieelTariefWriteRequest request, string actor)
  {
    var code = string.IsNullOrWhiteSpace(request.Code) ? null : request.Code.Trim();
    command.Parameters.Add(new NpgsqlParameter("code", NpgsqlDbType.Varchar) { Value = (object?)code ?? DBNull.Value });
    command.Parameters.AddWithValue("omschrijving", request.Omschrijving!.Trim());
    command.Parameters.AddWithValue("eenheid", request.Eenheid!);
    command.Parameters.Add(new NpgsqlParameter("prijs", NpgsqlDbType.Numeric) { Value = (object?)request.Prijs ?? DBNull.Value });
    command.Parameters.Add(new NpgsqlParameter("geldig", NpgsqlDbType.Date) { Value = (object?)request.GeldigVanaf ?? DBNull.Value });
    command.Parameters.AddWithValue("actief", request.Actief);
    command.Parameters.AddWithValue("actor", actor);
  }

  private static MaterieelTariefDto Lees(NpgsqlDataReader reader) => new(
    reader.GetGuid(0), reader.GetGuid(1), reader.IsDBNull(2) ? null : reader.GetString(2), reader.GetString(3), reader.GetString(4),
    reader.IsDBNull(5) ? null : reader.GetDecimal(5), reader.IsDBNull(6) ? null : reader.GetFieldValue<DateOnly>(6),
    reader.GetBoolean(7), reader.GetInt64(8), reader.GetBoolean(9), reader.GetBoolean(10));
}
