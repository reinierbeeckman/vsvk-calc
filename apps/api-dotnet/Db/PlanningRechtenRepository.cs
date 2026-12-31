using Npgsql;
using Vsvk.Api.Auth;

namespace Vsvk.Api.Db;

public enum PlanningRechtenMutatie
{
  Ok,
  Conflict,
  NietGevonden,
  Ongeldig,
  BestaatAl
}

public sealed record PlanningRechtenMutatieResultaat(PlanningRechtenMutatie Status, long? Version, string? Id = null);

/// <summary>
/// Rollen en rechten van de planning. Alle wijzigingen hogen in dezelfde transactie de ene versieteller
/// (planning_rechten_meta) op; een verouderde versie laat de database ongewijzigd.
/// </summary>
public sealed class PlanningRechtenRepository(NpgsqlDataSource dataSource)
{
  public async Task<PlanningRechtenMatrix> GetMatrixAsync(CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    long version;
    await using (var command = new NpgsqlCommand("select version from planning_rechten_meta where id = 1", connection))
      version = (long)(await command.ExecuteScalarAsync(cancellationToken) ?? 1L);

    var rollen = new List<PlanningRolDefinitie>();
    await using (var command = new NpgsqlCommand(
      "select id, naam, vast, standaard from planning_rollen order by volgorde, lower(naam)", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
    {
      while (await reader.ReadAsync(cancellationToken))
        rollen.Add(new(reader.GetString(0), reader.GetString(1), reader.GetBoolean(2), reader.GetBoolean(3)));
    }

    var opgeslagen = new Dictionary<string, Dictionary<string, PlanningNiveau>>(StringComparer.Ordinal);
    await using (var command = new NpgsqlCommand("select rol_id, onderdeel, niveau from planning_rol_rechten", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
    {
      while (await reader.ReadAsync(cancellationToken))
      {
        if (!PlanningRechten.TryParse(reader.GetString(2), out var niveau)) continue;
        var rolId = reader.GetString(0);
        if (!opgeslagen.TryGetValue(rolId, out var rij)) opgeslagen[rolId] = rij = new(StringComparer.Ordinal);
        rij[reader.GetString(1)] = niveau;
      }
    }

    var rechten = new Dictionary<string, IReadOnlyDictionary<string, PlanningNiveau>>(StringComparer.Ordinal);
    foreach (var rol in rollen)
    {
      var standaard = PlanningRechten.Standaard(rol.Id);
      opgeslagen.TryGetValue(rol.Id, out var rij);
      rechten[rol.Id] = PlanningRechten.AlleOnderdelen.ToDictionary(
        onderdeel => onderdeel,
        onderdeel => rol.Vast ? PlanningNiveau.Bewerk
          : rij is not null && rij.TryGetValue(onderdeel, out var niveau) ? niveau : standaard[onderdeel],
        StringComparer.Ordinal);
    }
    return new(rollen, rechten, version);
  }

  public async Task<PlanningRechtenMutatieResultaat> SetRechtenAsync(
    string rolId, IReadOnlyDictionary<string, PlanningNiveau> rechten, long expectedVersion, string actor,
    CancellationToken cancellationToken)
  {
    if (rechten.Count == 0 || rechten.Keys.Any(key => !PlanningRechten.IsOnderdeel(key)))
      return new(PlanningRechtenMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    var rol = await RolAsync(connection, transaction, rolId, cancellationToken);
    if (rol is null) return new(PlanningRechtenMutatie.NietGevonden, null);
    if (rol.Vast) return new(PlanningRechtenMutatie.Ongeldig, null);
    var version = await BumpAsync(connection, transaction, expectedVersion, actor, cancellationToken);
    if (version is null) return new(PlanningRechtenMutatie.Conflict, null);
    await UpsertAsync(connection, transaction, rolId, rechten, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningRechtenMutatie.Ok, version);
  }

  /// <summary>Nieuwe rol; alle onderdelen op Bekijken, net als in het ontwerp.</summary>
  public async Task<PlanningRechtenMutatieResultaat> AddRolAsync(string naam, string actor, CancellationToken cancellationToken)
  {
    naam = naam.Trim();
    if (naam.Length is 0 or > 100 || naam.Any(char.IsControl)) return new(PlanningRechtenMutatie.Ongeldig, null);
    var slug = new string(naam.ToLowerInvariant().Select(c => char.IsAsciiLetterOrDigit(c) ? c : '_').ToArray()).Trim('_');
    var id = "r_" + (slug.Length > 24 ? slug[..24] : slug);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using (var check = new NpgsqlCommand(
      "select count(*) from planning_rollen where lower(naam) = lower(@naam) or id = @id", connection, transaction))
    {
      check.Parameters.AddWithValue("naam", naam);
      check.Parameters.AddWithValue("id", id);
      if ((long)(await check.ExecuteScalarAsync(cancellationToken) ?? 0L) > 0)
        return new(PlanningRechtenMutatie.BestaatAl, null);
    }
    long version;
    await using (var bump = new NpgsqlCommand("""
      update planning_rechten_meta set version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where id = 1 returning version
      """, connection, transaction))
    {
      bump.Parameters.AddWithValue("actor", actor);
      version = (long)(await bump.ExecuteScalarAsync(cancellationToken))!;
    }
    await using (var insert = new NpgsqlCommand("""
      insert into planning_rollen (id, naam, vast, standaard, volgorde)
      values (@id, @naam, false, false, coalesce((select max(volgorde) + 1 from planning_rollen), 0))
      """, connection, transaction))
    {
      insert.Parameters.AddWithValue("id", id);
      insert.Parameters.AddWithValue("naam", naam);
      try { await insert.ExecuteNonQueryAsync(cancellationToken); }
      catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.UniqueViolation)
      {
        return new(PlanningRechtenMutatie.BestaatAl, null);
      }
    }
    await UpsertAsync(connection, transaction, id,
      PlanningRechten.AlleOnderdelen.ToDictionary(item => item, _ => PlanningNiveau.Bekijk, StringComparer.Ordinal),
      cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningRechtenMutatie.Ok, version, id);
  }

  /// <summary>Alleen zelf toegevoegde rollen kunnen weg; de standaardrollen blijven altijd bestaan.</summary>
  public async Task<PlanningRechtenMutatieResultaat> DeleteRolAsync(
    string rolId, long expectedVersion, string actor, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    var rol = await RolAsync(connection, transaction, rolId, cancellationToken);
    if (rol is null) return new(PlanningRechtenMutatie.NietGevonden, null);
    if (rol.Standaard || rol.Vast) return new(PlanningRechtenMutatie.Ongeldig, null);
    var version = await BumpAsync(connection, transaction, expectedVersion, actor, cancellationToken);
    if (version is null) return new(PlanningRechtenMutatie.Conflict, null);
    await using (var delete = new NpgsqlCommand("delete from planning_rollen where id = @id", connection, transaction))
    {
      delete.Parameters.AddWithValue("id", rolId);
      await delete.ExecuteNonQueryAsync(cancellationToken);
    }
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningRechtenMutatie.Ok, version);
  }

  /// <summary>Alle rechten terug naar de standaard (eigen rollen: alles Bekijken).</summary>
  public async Task<PlanningRechtenMutatieResultaat> ResetAsync(long expectedVersion, string actor, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    var version = await BumpAsync(connection, transaction, expectedVersion, actor, cancellationToken);
    if (version is null) return new(PlanningRechtenMutatie.Conflict, null);
    var rollen = new List<string>();
    await using (var command = new NpgsqlCommand("select id from planning_rollen where not vast", connection, transaction))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
    {
      while (await reader.ReadAsync(cancellationToken)) rollen.Add(reader.GetString(0));
    }
    foreach (var rolId in rollen)
      await UpsertAsync(connection, transaction, rolId, PlanningRechten.Standaard(rolId), cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningRechtenMutatie.Ok, version);
  }

  /// <summary>Vult ontbrekende standaardrechten aan (bij de eerste start en bij nieuwe onderdelen).</summary>
  public async Task SeedAsync(CancellationToken cancellationToken)
  {
    var rollen = new List<string>();
    var onderdelen = new List<string>();
    var niveaus = new List<string>();
    foreach (var rol in PlanningRechten.StandaardRollen.Where(item => !item.Vast))
    {
      foreach (var (onderdeel, niveau) in PlanningRechten.Standaard(rol.Id))
      {
        rollen.Add(rol.Id); onderdelen.Add(onderdeel); niveaus.Add(PlanningRechten.Tekst(niveau));
      }
    }
    await using var command = dataSource.CreateCommand("""
      insert into planning_rol_rechten (rol_id, onderdeel, niveau)
      select rol, onderdeel, niveau from unnest(@rollen::text[], @onderdelen::text[], @niveaus::text[])
        as nieuw(rol, onderdeel, niveau)
      where exists (select 1 from planning_rollen where id = nieuw.rol)
      on conflict (rol_id, onderdeel) do nothing
      """);
    command.Parameters.AddWithValue("rollen", rollen.ToArray());
    command.Parameters.AddWithValue("onderdelen", onderdelen.ToArray());
    command.Parameters.AddWithValue("niveaus", niveaus.ToArray());
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  private static async Task<PlanningRolDefinitie?> RolAsync(
    NpgsqlConnection connection, NpgsqlTransaction transaction, string rolId, CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand(
      "select id, naam, vast, standaard from planning_rollen where id = @id", connection, transaction);
    command.Parameters.AddWithValue("id", rolId);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    return await reader.ReadAsync(cancellationToken)
      ? new PlanningRolDefinitie(reader.GetString(0), reader.GetString(1), reader.GetBoolean(2), reader.GetBoolean(3))
      : null;
  }

  private static async Task<long?> BumpAsync(
    NpgsqlConnection connection, NpgsqlTransaction transaction, long expectedVersion, string actor,
    CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand("""
      update planning_rechten_meta set version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where id = 1 and version = @version returning version
      """, connection, transaction);
    command.Parameters.AddWithValue("actor", actor);
    command.Parameters.AddWithValue("version", expectedVersion);
    return await command.ExecuteScalarAsync(cancellationToken) is long version ? version : null;
  }

  private static async Task UpsertAsync(
    NpgsqlConnection connection, NpgsqlTransaction transaction, string rolId,
    IReadOnlyDictionary<string, PlanningNiveau> rechten, CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand("""
      insert into planning_rol_rechten (rol_id, onderdeel, niveau)
      select @rol, onderdeel, niveau from unnest(@onderdelen::text[], @niveaus::text[]) as nieuw(onderdeel, niveau)
      on conflict (rol_id, onderdeel) do update set niveau = excluded.niveau
      """, connection, transaction);
    command.Parameters.AddWithValue("rol", rolId);
    command.Parameters.AddWithValue("onderdelen", rechten.Keys.ToArray());
    command.Parameters.AddWithValue("niveaus", rechten.Values.Select(PlanningRechten.Tekst).ToArray());
    await command.ExecuteNonQueryAsync(cancellationToken);
  }
}
