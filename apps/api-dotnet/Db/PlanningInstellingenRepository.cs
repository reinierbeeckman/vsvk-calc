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
        vrij_slepen = coalesce(@vrijSlepen, vrij_slepen), km_verkoop = coalesce(@kmVerkoop, km_verkoop),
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
      update.Parameters.Add(new NpgsqlParameter("vrijSlepen", NpgsqlTypes.NpgsqlDbType.Boolean) { Value = (object?)request.VrijSlepen ?? DBNull.Value });
      update.Parameters.Add(new NpgsqlParameter("kmVerkoop", NpgsqlTypes.NpgsqlDbType.Numeric) { Value = (object?)request.KmVerkoop ?? DBNull.Value });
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
    // ook certificaten van medewerkers uit inhuurmedewerkers tellen (tabel bestaat pas na de Team-migratie)
    await using (var bestaat = new NpgsqlCommand("select to_regclass('inhuurmedewerker_skills') is not null", connection, transaction))
    {
      if (await bestaat.ExecuteScalarAsync(cancellationToken) is true)
      {
        await using var checkInhuur = new NpgsqlCommand("""
          select s.name from skills s
          where not (lower(btrim(s.name)) = any(@namen))
            and exists (select 1 from inhuurmedewerker_skills ih where ih.skill_id = s.id)
          order by s.name
          """, connection, transaction);
        checkInhuur.Parameters.AddWithValue("namen", lijst.Select(naam => naam.ToLowerInvariant()).ToArray());
        await using var reader = await checkInhuur.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
          if (!inGebruik.Contains(reader.GetString(0))) inGebruik.Add(reader.GetString(0));
      }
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

  /// <summary>
  /// Vervangt de materieelcategorieën (volgorde = regelvolgorde). Een regel die op dezelfde plek een andere naam
  /// krijgt, is een hernoeming: machines en behoeften houden hun categorie en de naam in de behoeften gaat mee
  /// (de versie van die werkopdrachten stijgt). Een weggehaalde categorie die nog bij machines of opdrachten
  /// hoort, wordt niet verwijderd: dan komt er een melding.
  /// </summary>
  public async Task<PlanningInstellingenMutatieResultaat> SaveMaterieelcategorieenAsync(
    IReadOnlyList<string> namen, long expectedVersion, string actor, CancellationToken cancellationToken)
  {
    var nieuw = namen.Select(naam => naam.Trim()).Where(naam => naam.Length > 0)
      .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    if (nieuw.Count == 0 || nieuw.Count > 100 || nieuw.Any(naam => naam.Length > 100 || naam.Any(char.IsControl)))
      return new(PlanningInstellingenMutatie.Ongeldig, null);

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

    var oud = new List<(Guid Id, string Naam)>();
    await using (var lees = new NpgsqlCommand("select id, naam from materieelcategorie order by volgorde, lower(naam)", connection, transaction))
    await using (var reader = await lees.ExecuteReaderAsync(cancellationToken))
    {
      while (await reader.ReadAsync(cancellationToken)) oud.Add((reader.GetGuid(0), reader.GetString(1)));
    }
    bool InOud(string naam) => oud.Any(item => string.Equals(item.Naam, naam, StringComparison.OrdinalIgnoreCase));
    bool InNieuw(string naam) => nieuw.Any(item => string.Equals(item, naam, StringComparison.OrdinalIgnoreCase));

    var idPerRegel = new Guid?[nieuw.Count];
    var hernoemd = new HashSet<Guid>();
    for (var index = 0; index < nieuw.Count; index++)
    {
      var bestaand = oud.FirstOrDefault(item => string.Equals(item.Naam, nieuw[index], StringComparison.OrdinalIgnoreCase));
      if (bestaand.Id != Guid.Empty) { idPerRegel[index] = bestaand.Id; continue; }
      if (index < oud.Count && !InNieuw(oud[index].Naam) && !InOud(nieuw[index]))
      {
        idPerRegel[index] = oud[index].Id; hernoemd.Add(oud[index].Id);
      }
    }
    var weg = oud.Where(item => !idPerRegel.Contains(item.Id)).ToList();

    if (weg.Count > 0)
    {
      var inGebruik = new List<string>();
      await using (var check = new NpgsqlCommand("""
        select c.naam from materieelcategorie c
        where c.id = any(@ids) and (exists (select 1 from materieel m where m.materieelcategorie_id = c.id)
          or exists (select 1 from klus_behoeften kb where kb.materieelcategorie_id = c.id))
        order by c.naam
        """, connection, transaction))
      {
        check.Parameters.AddWithValue("ids", weg.Select(item => item.Id).ToArray());
        await using var reader = await check.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken)) inGebruik.Add(reader.GetString(0));
      }
      if (inGebruik.Count > 0) return new(PlanningInstellingenMutatie.InGebruik, null, inGebruik);
      await using var delete = new NpgsqlCommand("delete from materieelcategorie where id = any(@ids)", connection, transaction);
      delete.Parameters.AddWithValue("ids", weg.Select(item => item.Id).ToArray());
      await delete.ExecuteNonQueryAsync(cancellationToken);
    }

    // Eerst tijdelijke namen, zodat omwisselen of hernoemen niet botst op de unieke naam.
    await using (var tijdelijk = new NpgsqlCommand(
      "update materieelcategorie set naam = '~' || id::text where id = any(@ids)", connection, transaction))
    {
      tijdelijk.Parameters.AddWithValue("ids", idPerRegel.Where(id => id.HasValue).Select(id => id!.Value).ToArray());
      await tijdelijk.ExecuteNonQueryAsync(cancellationToken);
    }
    for (var index = 0; index < nieuw.Count; index++)
    {
      await using var schrijf = idPerRegel[index].HasValue
        ? new NpgsqlCommand("update materieelcategorie set naam = @naam, volgorde = @volgorde where id = @id", connection, transaction)
        : new NpgsqlCommand("insert into materieelcategorie (naam, volgorde) values (@naam, @volgorde)", connection, transaction);
      schrijf.Parameters.AddWithValue("naam", nieuw[index]);
      schrijf.Parameters.AddWithValue("volgorde", index);
      if (idPerRegel[index] is Guid bestaandId) schrijf.Parameters.AddWithValue("id", bestaandId);
      await schrijf.ExecuteNonQueryAsync(cancellationToken);
    }

    if (hernoemd.Count > 0)
    {
      // De categorienaam staat ook in de behoefte (rol) van werkopdrachten: meenemen en die werkopdrachten ophogen.
      await using var behoeften = new NpgsqlCommand("""
        with gewijzigd as (
          update klus_behoeften kb set rol = c.naam
          from materieelcategorie c
          where kb.materieelcategorie_id = c.id and c.id = any(@ids) and kb.rol is distinct from c.naam
          returning kb.klus_id
        )
        update werkopdrachten wo set version = wo.version + 1
        where wo.id in (select k.werkopdracht_id from klussen k join gewijzigd on gewijzigd.klus_id = k.id)
        """, connection, transaction);
      behoeften.Parameters.AddWithValue("ids", hernoemd.ToArray());
      await behoeften.ExecuteNonQueryAsync(cancellationToken);
    }

    var result = await LeesAsync(connection, transaction, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningInstellingenMutatie.Ok, result);
  }

  public static bool Geldig(PlanningInstellingenWriteRequest request) =>
    request.ReisHeenMin is >= 0 and <= 600 && request.ReisTerugMin is >= 0 and <= 600 &&
    request.OpslagInhuur is >= 0 and <= 500 && request.OpslagInkoop is >= 0 and <= 500 &&
    request.VroegKorting is >= 0 and <= 20 && request.VroegDagen is >= 1 and <= 60 &&
    request.LoonOpslag is >= 0 and <= 150 && request.KmVerkoop is null or (>= 0 and <= 10) &&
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
    var categorieen = await NamenAsync(connection, transaction, "select naam from materieelcategorie order by volgorde, lower(naam)", cancellationToken);

    await using var settings = new NpgsqlCommand("""
      select reis_heen_min, reis_terug_min, opslag_inhuur, opslag_inkoop, vroeg_korting, vroeg_dagen,
             loon_opslag, tarieven_op_bon, contact_op_bon, version, vrij_slepen, km_verkoop
      from planning_instellingen where id = 1
      """, connection, transaction);
    await using var row = await settings.ExecuteReaderAsync(cancellationToken);
    if (!await row.ReadAsync(cancellationToken)) throw new InvalidOperationException("Planninginstellingen ontbreken.");
    return new(row.GetInt32(0), row.GetInt32(1), row.GetDecimal(2), row.GetDecimal(3), row.GetDecimal(4),
      row.GetInt32(5), row.GetDecimal(6), row.GetBoolean(7), row.GetBoolean(8), toeslagen, vaardigheden, vestigingen,
      row.GetInt64(9), categorieen, row.GetBoolean(10), row.GetDecimal(11));
  }

  /// <summary>Planbord: mag er altijd op klussen gesleept worden, of moet een klus eerst open voor slepen?</summary>
  public async Task<bool> VrijSlepenAsync(CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("select vrij_slepen from planning_instellingen where id = 1", connection);
    return await command.ExecuteScalarAsync(cancellationToken) is true;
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
