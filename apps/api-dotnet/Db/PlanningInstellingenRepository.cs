using Npgsql;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public enum PlanningInstellingenMutatie
{
  Ok,
  Conflict,
  Ongeldig,
  InGebruik
}

public sealed record PlanningInstellingenMutatieResultaat(
  PlanningInstellingenMutatie Status, PlanningInstellingenDto? Instellingen, List<string>? InGebruik = null);

/// <summary>
/// Instellingen van de planning: reistijd, toeslagen, facturatie, werkbon en de vaardighedenlijst.
/// Eén versieteller (planning_instellingen.version) voor het hele aggregaat.
/// </summary>
public sealed class PlanningInstellingenRepository(NpgsqlDataSource dataSource)
{
  public async Task<PlanningInstellingenDto> GetAsync(CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    return await LeesAsync(connection, null, cancellationToken);
  }

  public async Task<PlanningInstellingenMutatieResultaat> SaveAsync(
    PlanningInstellingenWriteRequest request, long expectedVersion, string actor, CancellationToken cancellationToken)
  {
    if (!Geldig(request)) return new(PlanningInstellingenMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using (var update = new NpgsqlCommand("""
      update planning_instellingen set
        reis_heen_min = @reisHeen, reis_terug_min = @reisTerug, opslag_inhuur = @opslagInhuur,
        opslag_inkoop = @opslagInkoop, vroeg_korting = @vroegKorting, vroeg_dagen = @vroegDagen,
        loon_opslag = @loonOpslag, tarieven_op_bon = @tarievenOpBon, contact_op_bon = @contactOpBon,
        version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where id = 1 and version = @version
      """, connection, transaction))
    {
      update.Parameters.AddWithValue("reisHeen", request.ReisHeenMin);
      update.Parameters.AddWithValue("reisTerug", request.ReisTerugMin);
      update.Parameters.AddWithValue("opslagInhuur", request.OpslagInhuur);
      update.Parameters.AddWithValue("opslagInkoop", request.OpslagInkoop);
      update.Parameters.AddWithValue("vroegKorting", request.VroegKorting);
      update.Parameters.AddWithValue("vroegDagen", request.VroegDagen);
      update.Parameters.AddWithValue("loonOpslag", request.LoonOpslag);
      update.Parameters.AddWithValue("tarievenOpBon", request.TarievenOpBon);
      update.Parameters.AddWithValue("contactOpBon", request.ContactOpBon);
      update.Parameters.AddWithValue("actor", actor);
      update.Parameters.AddWithValue("version", expectedVersion);
      if (await update.ExecuteNonQueryAsync(cancellationToken) == 0) return new(PlanningInstellingenMutatie.Conflict, null);
    }
    foreach (var toeslag in request.Toeslagen ?? [])
    {
      await using var command = new NpgsqlCommand(
        "update planning_toeslagen set verkoop_pct = @verkoop, zzp_pct = @zzp where id = @id", connection, transaction);
      command.Parameters.AddWithValue("verkoop", toeslag.Verkoop);
      command.Parameters.AddWithValue("zzp", toeslag.Zzp);
      command.Parameters.AddWithValue("id", toeslag.Id);
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(PlanningInstellingenMutatie.Ongeldig, null);
    }
    var result = await LeesAsync(connection, transaction, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningInstellingenMutatie.Ok, result);
  }

  /// <summary>
  /// Vervangt de vaardighedenlijst van de skillmatrix. Een vaardigheid die nog bij een medewerker staat, wordt
  /// niet stilletjes weggehaald (dat zou certificaten wissen): dan komt er een melding met de namen.
  /// </summary>
  public async Task<PlanningInstellingenMutatieResultaat> SaveVaardighedenAsync(
    IReadOnlyList<string> namen, long expectedVersion, string actor, CancellationToken cancellationToken)
  {
    var lijst = namen.Select(naam => naam.Trim()).Where(naam => naam.Length > 0).ToList();
    if (lijst.Count == 0 || lijst.Count > 500 || lijst.Any(naam => naam.Length > 200 || naam.Any(char.IsControl)))
      return new(PlanningInstellingenMutatie.Ongeldig, null);
    lijst = lijst.Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using (var bump = new NpgsqlCommand("""
      update planning_instellingen set version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where id = 1 and version = @version
      """, connection, transaction))
    {
      bump.Parameters.AddWithValue("actor", actor);
      bump.Parameters.AddWithValue("version", expectedVersion);
      if (await bump.ExecuteNonQueryAsync(cancellationToken) == 0) return new(PlanningInstellingenMutatie.Conflict, null);
    }

    var inGebruik = new List<string>();
    await using (var check = new NpgsqlCommand("""
      select s.name from skills s
      where not (lower(btrim(s.name)) = any(@namen))
        and exists (select 1 from user_skills us where us.skill_id = s.id)
      order by s.name
      """, connection, transaction))
    {
      check.Parameters.AddWithValue("namen", lijst.Select(naam => naam.ToLowerInvariant()).ToArray());
      await using var reader = await check.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) inGebruik.Add(reader.GetString(0));
    }
    if (inGebruik.Count > 0) return new(PlanningInstellingenMutatie.InGebruik, null, inGebruik);

    await using (var delete = new NpgsqlCommand(
      "delete from skills where not (lower(btrim(name)) = any(@namen))", connection, transaction))
    {
      delete.Parameters.AddWithValue("namen", lijst.Select(naam => naam.ToLowerInvariant()).ToArray());
      await delete.ExecuteNonQueryAsync(cancellationToken);
    }
    await using (var insert = new NpgsqlCommand("""
      insert into skills (id, name)
      select gen_random_uuid(), nieuw.naam from unnest(@namen::text[]) as nieuw(naam)
      where not exists (select 1 from skills s where lower(btrim(s.name)) = lower(nieuw.naam))
      """, connection, transaction))
    {
      insert.Parameters.AddWithValue("namen", lijst.ToArray());
      await insert.ExecuteNonQueryAsync(cancellationToken);
    }
    var result = await LeesAsync(connection, transaction, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningInstellingenMutatie.Ok, result);
  }

  public static bool Geldig(PlanningInstellingenWriteRequest request) =>
    request.ReisHeenMin is >= 0 and <= 600 && request.ReisTerugMin is >= 0 and <= 600 &&
    request.OpslagInhuur is >= 0 and <= 500 && request.OpslagInkoop is >= 0 and <= 500 &&
    request.VroegKorting is >= 0 and <= 20 && request.VroegDagen is >= 1 and <= 60 &&
    request.LoonOpslag is >= 0 and <= 150 &&
    (request.Toeslagen ?? []).All(item => !string.IsNullOrWhiteSpace(item.Id) &&
      item.Verkoop is >= 0 and <= 300 && item.Zzp is >= 0 and <= 300);

  private static async Task<PlanningInstellingenDto> LeesAsync(
    NpgsqlConnection connection, NpgsqlTransaction? transaction, CancellationToken cancellationToken)
  {
    var toeslagen = new List<PlanningToeslagDto>();
    await using (var command = new NpgsqlCommand(
      "select id, naam, verkoop_pct, zzp_pct from planning_toeslagen order by volgorde, id", connection, transaction))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
    {
      while (await reader.ReadAsync(cancellationToken))
        toeslagen.Add(new(reader.GetString(0), reader.GetString(1), reader.GetDecimal(2), reader.GetDecimal(3)));
    }
    var vaardigheden = await NamenAsync(connection, transaction, "select name from skills order by lower(name)", cancellationToken);
    var vestigingen = await NamenAsync(connection, transaction, "select naam from vestigingen order by lower(naam)", cancellationToken);

    await using var settings = new NpgsqlCommand("""
      select reis_heen_min, reis_terug_min, opslag_inhuur, opslag_inkoop, vroeg_korting, vroeg_dagen,
             loon_opslag, tarieven_op_bon, contact_op_bon, version
      from planning_instellingen where id = 1
      """, connection, transaction);
    await using var row = await settings.ExecuteReaderAsync(cancellationToken);
    if (!await row.ReadAsync(cancellationToken)) throw new InvalidOperationException("Planninginstellingen ontbreken.");
    return new(row.GetInt32(0), row.GetInt32(1), row.GetDecimal(2), row.GetDecimal(3), row.GetDecimal(4),
      row.GetInt32(5), row.GetDecimal(6), row.GetBoolean(7), row.GetBoolean(8), toeslagen, vaardigheden, vestigingen,
      row.GetInt64(9));
  }

  private static async Task<List<string>> NamenAsync(
    NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, CancellationToken cancellationToken)
  {
    var result = new List<string>();
    await using var command = new NpgsqlCommand(sql, connection, transaction);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken)) result.Add(reader.GetString(0));
    return result;
  }
}
