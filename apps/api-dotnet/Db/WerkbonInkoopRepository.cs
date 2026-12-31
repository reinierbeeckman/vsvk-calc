using Npgsql;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

/// <summary>
/// Werkbonnen › Inkoop: tijden per werkbon overtikken/corrigeren en de inkoop vaststellen of heropenen.
/// Alles op de rij van de registratie met zijn eigen versieteller (optimistisch, versie in het update-predicaat).
/// Een vastgestelde bon is niet meer te wijzigen; heropenen kan zolang de bon niet verwerkt is.
/// </summary>
public sealed class WerkbonInkoopRepository(NpgsqlDataSource dataSource)
{
  private const string RegKolommen = """
    r.werkbon_id, r.start_tijd, r.eind_tijd, r.reistijd_min, r.pauze_min, r.opmerking, r.overgenomen_door, r.overgenomen_op,
    r.origineel_start, r.origineel_eind, r.origineel_reistijd_min, r.origineel_pauze_min, r.version,
    r.vertrek, r.aankomst, r.vertrek_werk, r.terug, r.inkoop_min, r.inkoop_reden, r.inkoop_vast_op, r.inkoop_vast_door, r.inkoop_vast_min, r.verkoop_min, r.functie_id, r.reistijd_terug_min, r.gereden_km
    """;

  public async Task<WerkbonRegistratieMutatieResultaat> SaveUrenAsync(Guid werkbonId, long version, WerkbonUrenWriteRequest request,
    string actor, string? branch, CancellationToken cancellationToken)
  {
    if (!Geldig(request)) return new(WerkbonRegistratieMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    var bon = await BonAsync(connection, transaction, werkbonId, branch, cancellationToken);
    if (bon is null) return new(WerkbonRegistratieMutatie.NietGevonden, null);
    var (status, werkopdrachtId, huidig) = bon.Value;
    if (status == "vervallen") return new(WerkbonRegistratieMutatie.Ongeldig, null);
    if (huidig is null) return new(WerkbonRegistratieMutatie.NietGevonden, null);
    if (huidig.Uren?.InkoopVastOp is not null) return new(WerkbonRegistratieMutatie.Vast, null);

    // Registratie volgt de tabel: start = vertrek, eind = terug, reistijd = heen + terug, pauze.
    int? reis = null;
    if (request.Vertrek is { } v && request.Terug is { } t)
    {
      var a = request.Aankomst ?? v; var e = request.VertrekWerk ?? t;
      reis = (int)(a - v).TotalMinutes + (int)(t - e).TotalMinutes;
      if (reis > 1440) reis = 1440;
    }
    await using (var schrijf = new NpgsqlCommand("""
      update werkbon_registraties set
        vertrek = @v, aankomst = @a, vertrek_werk = @e, terug = @t, pauze_min = @pauze,
        inkoop_min = @inkoop, inkoop_reden = @reden, gereden_km = @km,
        start_tijd = coalesce(@v, start_tijd), eind_tijd = coalesce(@t, eind_tijd),
        reistijd_min = coalesce(@reis, reistijd_min),
        version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where werkbon_id = @id and version = @version and inkoop_vast_op is null
      """, connection, transaction))
    {
      schrijf.Parameters.AddWithValue("id", werkbonId);
      schrijf.Parameters.AddWithValue("version", version);
      schrijf.Parameters.AddWithValue("actor", actor);
      Tijd(schrijf, "v", request.Vertrek); Tijd(schrijf, "a", request.Aankomst); Tijd(schrijf, "e", request.VertrekWerk); Tijd(schrijf, "t", request.Terug);
      Getal(schrijf, "pauze", request.PauzeMin); Getal(schrijf, "inkoop", request.InkoopMin); Getal(schrijf, "reis", reis); Getal(schrijf, "km", request.GeredenKm);
      schrijf.Parameters.Add(new NpgsqlParameter("reden", NpgsqlTypes.NpgsqlDbType.Text) { Value = (object?)Leeg(request.InkoopReden) ?? DBNull.Value });
      if (await schrijf.ExecuteNonQueryAsync(cancellationToken) == 0) return new(WerkbonRegistratieMutatie.Conflict, null);
    }
    if ((huidig.Uren?.Vertrek != request.Vertrek || huidig.Uren?.Terug != request.Terug) &&
        await WerktijdControle.ZoekAsync(connection, transaction, werkbonId, cancellationToken) is { } overlap)
      return new(WerkbonRegistratieMutatie.Overlap, null, overlap);
    // Tijden ingevuld terwijl de bon nog buiten is: dan is hij binnen (zoals bij digitaliseren).
    if (request.Vertrek is not null && request.Terug is not null && status is "aangemaakt" or "uitgereikt")
    {
      await using var binnen = new NpgsqlCommand("""
        update werkbonnen set status = 'retour', binnen_op = coalesce(binnen_op, now()) where id = @id and status in ('aangemaakt', 'uitgereikt');
        update werkopdrachten set version = version + 1 where id = @wo;
        """, connection, transaction);
      binnen.Parameters.AddWithValue("id", werkbonId);
      binnen.Parameters.AddWithValue("wo", werkopdrachtId);
      await binnen.ExecuteNonQueryAsync(cancellationToken);
      status = "retour";
    }
    var opgeslagen = await LeesAsync(connection, transaction, werkbonId, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(WerkbonRegistratieMutatie.Ok, new(opgeslagen!, status));
  }

  /// <summary>Inkoop vaststellen per bon. Elke bon apart: een fout bij de ene houdt de andere niet tegen.</summary>
  public async Task<List<WerkbonVaststellenUitslag>> VaststellenAsync(IEnumerable<WerkbonVaststellenItem> items, string actorNaam,
    string actor, string? branch, CancellationToken cancellationToken)
  {
    var uitslag = new List<WerkbonVaststellenUitslag>();
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    foreach (var item in items)
    {
      await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
      var bon = await BonAsync(connection, transaction, item.Id, branch, cancellationToken);
      var reg = bon?.Registratie;
      string? reden = bon is null || reg is null ? "geen tijden" : bon.Value.Status == "vervallen" ? "vervallen"
        : reg.Uren?.InkoopVastOp is not null ? "staat al vast"
        : reg.Uren?.Vertrek is null || reg.Uren?.Terug is null ? "geen tijden"
        : reg.Uren?.InkoopMin is not null && string.IsNullOrWhiteSpace(reg.Uren.InkoopReden) ? "reden ontbreekt"
        : reg.Version != item.Version ? "intussen gewijzigd"
        : reg.GeredenKm is null && await EigenVervoerAsync(connection, transaction, item.Id, cancellationToken) ? "gereden kilometers ontbreken" : null;
      // Laatste controle: ook bonnen van vóór deze regel worden niet dubbel vastgesteld.
      if (reden is null && await WerktijdControle.ZoekAsync(connection, transaction, item.Id, cancellationToken) is { } overlap)
        reden = overlap.Melding;
      if (reden is null)
      {
        await using var vast = new NpgsqlCommand("""
          update werkbon_registraties set
            inkoop_vast_op = now(), inkoop_vast_door = @naam,
            inkoop_vast_min = coalesce(inkoop_min, greatest(0,
              ((extract(epoch from terug)::int - extract(epoch from vertrek)::int) / 60 + 1440) % 1440 - coalesce(pauze_min, 0))),
            version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
          where werkbon_id = @id and version = @version and inkoop_vast_op is null
          """, connection, transaction);
        vast.Parameters.AddWithValue("id", item.Id);
        vast.Parameters.AddWithValue("version", item.Version);
        vast.Parameters.AddWithValue("naam", actorNaam);
        vast.Parameters.AddWithValue("actor", actor);
        if (await vast.ExecuteNonQueryAsync(cancellationToken) == 0) reden = "intussen gewijzigd";
      }
      if (reden is not null) { await transaction.RollbackAsync(cancellationToken); uitslag.Add(new(item.Id, false, reden, reg)); continue; }
      var opgeslagen = await LeesAsync(connection, transaction, item.Id, cancellationToken);
      await transaction.CommitAsync(cancellationToken);
      uitslag.Add(new(item.Id, true, null, opgeslagen));
    }
    return uitslag;
  }

  public async Task<WerkbonRegistratieMutatieResultaat> HeropenAsync(Guid werkbonId, long version, string actor, string? branch,
    CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    var bon = await BonAsync(connection, transaction, werkbonId, branch, cancellationToken);
    if (bon?.Registratie is null) return new(WerkbonRegistratieMutatie.NietGevonden, null);
    if (bon.Value.Status == "verwerkt") return new(WerkbonRegistratieMutatie.Ongeldig, null);
    await using (var open = new NpgsqlCommand("""
      update werkbon_registraties set inkoop_vast_op = null, inkoop_vast_door = null, inkoop_vast_min = null,
        version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
      where werkbon_id = @id and version = @version and inkoop_vast_op is not null
      """, connection, transaction))
    {
      open.Parameters.AddWithValue("id", werkbonId);
      open.Parameters.AddWithValue("version", version);
      open.Parameters.AddWithValue("actor", actor);
      if (await open.ExecuteNonQueryAsync(cancellationToken) == 0) return new(WerkbonRegistratieMutatie.Conflict, null);
    }
    var opgeslagen = await LeesAsync(connection, transaction, werkbonId, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(WerkbonRegistratieMutatie.Ok, new(opgeslagen!, bon.Value.Status));
  }

  public static bool Geldig(WerkbonUrenWriteRequest request) =>
    request.PauzeMin is null or (>= 0 and <= 1440) && request.InkoopMin is null or (>= 0 and <= 1440) &&
    request.GeredenKm is null or (>= 0 and <= 2000) &&
    (request.InkoopReden?.Length ?? 0) <= 500 &&
    (request.Vertrek is null) == (request.Terug is null);

  private static async Task<bool> EigenVervoerAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid werkbonId,
    CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand(
      "select i.eigen_vervoer from werkbonnen wb join inzet i on i.id = wb.inzet_id where wb.id = @id", connection, transaction);
    command.Parameters.AddWithValue("id", werkbonId);
    return await command.ExecuteScalarAsync(cancellationToken) is true;
  }

  private static async Task<(string Status, Guid WerkopdrachtId, WerkbonRegistratieDto? Registratie)?> BonAsync(
    NpgsqlConnection connection, NpgsqlTransaction transaction, Guid werkbonId, string? branch, CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand($"""
      select wb.status, wo.id, {RegKolommen}
      from werkbonnen wb
      join inzet i on i.id = wb.inzet_id
      join klussen k on k.id = i.klus_id
      join werkopdrachten wo on wo.id = k.werkopdracht_id
      left join vestigingen v on v.id = wo.vestiging_id
      left join werkbon_registraties r on r.werkbon_id = wb.id
      where wb.id = @id and (@branch::text is null or v.naam = @branch::text)
      """, connection, transaction);
    command.Parameters.AddWithValue("id", werkbonId);
    command.Parameters.Add(new NpgsqlParameter("branch", NpgsqlTypes.NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    if (!await reader.ReadAsync(cancellationToken)) return null;
    var reg = reader.IsDBNull(2) ? null : WerkbonRegistratieRepository.Lees(reader, 2, []);
    return (reader.GetString(0), reader.GetGuid(1), reg);
  }

  private static async Task<WerkbonRegistratieDto?> LeesAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
    Guid werkbonId, CancellationToken cancellationToken)
  {
    var extra = new List<WerkbonExtraDto>();
    await using (var regels = new NpgsqlCommand(
      $"select {WerkbonRegistratieRepository.ExtraKolommen} from werkbon_registratie_extra where werkbon_id = @id order by volgorde", connection, transaction))
    {
      regels.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await regels.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) extra.Add(WerkbonRegistratieRepository.LeesExtra(reader, 0));
    }
    await using var command = new NpgsqlCommand($"select {RegKolommen} from werkbon_registraties r where r.werkbon_id = @id", connection, transaction);
    command.Parameters.AddWithValue("id", werkbonId);
    await using var lees = await command.ExecuteReaderAsync(cancellationToken);
    return await lees.ReadAsync(cancellationToken) ? WerkbonRegistratieRepository.Lees(lees, 0, extra) : null;
  }

  private static void Tijd(NpgsqlCommand command, string naam, TimeOnly? waarde) =>
    command.Parameters.Add(new NpgsqlParameter(naam, NpgsqlTypes.NpgsqlDbType.Time) { Value = waarde is { } t ? t.ToTimeSpan() : DBNull.Value });

  private static void Getal(NpgsqlCommand command, string naam, int? waarde) =>
    command.Parameters.Add(new NpgsqlParameter(naam, NpgsqlTypes.NpgsqlDbType.Integer) { Value = (object?)waarde ?? DBNull.Value });

  private static string? Leeg(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
