using Npgsql;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public enum WerkbonRegistratieMutatie
{
  Ok,
  NietGevonden,
  Conflict,
  BestaatAl,
  Ongeldig
}

public sealed record WerkbonRegistratieMutatieResultaat(WerkbonRegistratieMutatie Status, WerkbonRegistratieResultDto? Resultaat);

/// <summary>
/// Gedigitaliseerde werkbonnen (Binnen &amp; digitaliseren). Eén registratie per werkbon met eigen versieteller.
/// Zijn begin- en eindtijd ingevuld terwijl de bon nog op Aangemaakt of Uitgereikt staat, dan gaat de bon in
/// dezelfde transactie naar Retour (binnen) en wordt de versie van de werkopdracht opgehoogd.
/// Optimistische concurrency: de versie wordt in het update-predicaat gecontroleerd, zonder rijvergrendeling.
/// </summary>
public sealed class WerkbonRegistratieRepository(NpgsqlDataSource dataSource)
{
  private const string Scope = """
    from werkbonnen wb
    join inzet i on i.id = wb.inzet_id
    join klussen k on k.id = i.klus_id
    join werkopdrachten wo on wo.id = k.werkopdracht_id
    left join vestigingen v on v.id = wo.vestiging_id
    where (@branch::text is null or v.naam = @branch::text)
    """;

  public async Task<List<WerkbonDigitaalDto>> ListAsync(string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    var extra = await ExtraAsync(connection, null, null, cancellationToken);
    var result = new List<WerkbonDigitaalDto>();
    await using var command = new NpgsqlCommand("""
      select wb.id, coalesce(mw.phone_number, ih.telefoon, imw.phone_number, iih.telefoon),
             r.werkbon_id, r.start_tijd, r.eind_tijd, r.reistijd_min, r.pauze_min, r.opmerking,
             r.overgenomen_door, r.overgenomen_op, r.origineel_start, r.origineel_eind,
             r.origineel_reistijd_min, r.origineel_pauze_min, r.version
      from werkbonnen wb
      join inzet i on i.id = wb.inzet_id
      join klussen k on k.id = i.klus_id
      join werkopdrachten wo on wo.id = k.werkopdracht_id
      left join vestigingen v on v.id = wo.vestiging_id
      left join user_information mw on mw.keycloak_sub = wb.medewerker_id
      left join inhuurmedewerkers ih on ih.id = wb.inhuurmedewerker_id
      left join user_information imw on imw.keycloak_sub = i.medewerker_id
      left join inhuurmedewerkers iih on iih.id = i.inhuurmedewerker_id
      left join werkbon_registraties r on r.werkbon_id = wb.id
      where (@branch::text is null or v.naam = @branch::text)
      """, connection);
    command.Parameters.Add(new NpgsqlParameter("branch", NpgsqlTypes.NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
    {
      var id = reader.GetGuid(0);
      result.Add(new(id, reader.IsDBNull(1) ? null : reader.GetString(1),
        reader.IsDBNull(2) ? null : Lees(reader, 2, extra.TryGetValue(id, out var regels) ? regels : [])));
    }
    return result;
  }

  public async Task<WerkbonRegistratieMutatieResultaat> SaveAsync(
    Guid werkbonId, WerkbonRegistratieWriteRequest request, long? expectedVersion, string actor, string actorNaam,
    string? branch, CancellationToken cancellationToken)
  {
    if (!Geldig(request)) return new(WerkbonRegistratieMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

    string status; Guid werkopdrachtId;
    await using (var bon = new NpgsqlCommand($"""
      select wb.status, wo.id {Scope} and wb.id = @id
      """, connection, transaction))
    {
      bon.Parameters.Add(new NpgsqlParameter("branch", NpgsqlTypes.NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
      bon.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await bon.ExecuteReaderAsync(cancellationToken);
      if (!await reader.ReadAsync(cancellationToken)) return new(WerkbonRegistratieMutatie.NietGevonden, null);
      status = reader.GetString(0); werkopdrachtId = reader.GetGuid(1);
    }
    if (status == "vervallen") return new(WerkbonRegistratieMutatie.Ongeldig, null);

    WerkbonRegistratieDto? huidig = null;
    await using (var bestaand = new NpgsqlCommand("""
      select werkbon_id, start_tijd, eind_tijd, reistijd_min, pauze_min, opmerking, overgenomen_door, overgenomen_op,
             origineel_start, origineel_eind, origineel_reistijd_min, origineel_pauze_min, version
      from werkbon_registraties where werkbon_id = @id
      """, connection, transaction))
    {
      bestaand.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await bestaand.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken)) huidig = Lees(reader, 0, []);
    }
    if (expectedVersion is null && huidig is not null) return new(WerkbonRegistratieMutatie.BestaatAl, null);
    if (expectedVersion is not null && huidig is null) return new(WerkbonRegistratieMutatie.NietGevonden, null);

    var ingevuld = request.Start is not null && request.Eind is not null;
    var tijdenAnders = huidig is null || huidig.Start != request.Start || huidig.Eind != request.Eind ||
      huidig.ReistijdMin != request.ReistijdMin || huidig.PauzeMin != request.PauzeMin;
    var overnemen = ingevuld && (tijdenAnders || huidig?.OvergenomenOp is null);

    var sql = expectedVersion is null
      ? """
        insert into werkbon_registraties (werkbon_id, start_tijd, eind_tijd, reistijd_min, pauze_min, opmerking,
          overgenomen_door, overgenomen_op, origineel_start, origineel_eind, origineel_reistijd_min, origineel_pauze_min,
          version, gewijzigd_op, gewijzigd_door)
        values (@id, @start, @eind, @reis, @pauze, @opm,
          case when @overnemen then @naam end, case when @overnemen then now() end,
          case when @overnemen then @start end, case when @overnemen then @eind end,
          case when @overnemen then @reis end, case when @overnemen then @pauze end, 1, now(), @actor)
        on conflict (werkbon_id) do nothing
        """
      : """
        update werkbon_registraties set
          start_tijd = @start, eind_tijd = @eind, reistijd_min = @reis, pauze_min = @pauze, opmerking = @opm,
          overgenomen_door = case when @overnemen then @naam else overgenomen_door end,
          overgenomen_op = case when @overnemen then now() else overgenomen_op end,
          origineel_start = case when @overnemen then @start else origineel_start end,
          origineel_eind = case when @overnemen then @eind else origineel_eind end,
          origineel_reistijd_min = case when @overnemen then @reis else origineel_reistijd_min end,
          origineel_pauze_min = case when @overnemen then @pauze else origineel_pauze_min end,
          version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
        where werkbon_id = @id and version = @version
        """;
    await using (var schrijf = new NpgsqlCommand(sql, connection, transaction))
    {
      schrijf.Parameters.AddWithValue("id", werkbonId);
      schrijf.Parameters.Add(new NpgsqlParameter("start", NpgsqlTypes.NpgsqlDbType.Time) { Value = (object?)request.Start ?? DBNull.Value });
      schrijf.Parameters.Add(new NpgsqlParameter("eind", NpgsqlTypes.NpgsqlDbType.Time) { Value = (object?)request.Eind ?? DBNull.Value });
      schrijf.Parameters.Add(new NpgsqlParameter("reis", NpgsqlTypes.NpgsqlDbType.Integer) { Value = (object?)request.ReistijdMin ?? DBNull.Value });
      schrijf.Parameters.Add(new NpgsqlParameter("pauze", NpgsqlTypes.NpgsqlDbType.Integer) { Value = (object?)request.PauzeMin ?? DBNull.Value });
      schrijf.Parameters.Add(new NpgsqlParameter("opm", NpgsqlTypes.NpgsqlDbType.Text) { Value = (object?)Leeg(request.Opmerking) ?? DBNull.Value });
      schrijf.Parameters.AddWithValue("overnemen", overnemen);
      schrijf.Parameters.AddWithValue("naam", actorNaam);
      schrijf.Parameters.AddWithValue("actor", actor);
      if (expectedVersion is not null) schrijf.Parameters.AddWithValue("version", expectedVersion.Value);
      // Versiecheck in het predicaat: een verouderde of dubbele write raakt geen rij en laat alles ongewijzigd.
      if (await schrijf.ExecuteNonQueryAsync(cancellationToken) == 0)
        return new(expectedVersion is null ? WerkbonRegistratieMutatie.BestaatAl : WerkbonRegistratieMutatie.Conflict, null);
    }

    await using (var wis = new NpgsqlCommand("delete from werkbon_registratie_extra where werkbon_id = @id", connection, transaction))
    {
      wis.Parameters.AddWithValue("id", werkbonId);
      await wis.ExecuteNonQueryAsync(cancellationToken);
    }
    var extra = (request.Extra ?? []).Where(x => !string.IsNullOrWhiteSpace(x.Omschrijving) || !string.IsNullOrWhiteSpace(x.Aantal)).ToList();
    for (var index = 0; index < extra.Count; index++)
    {
      await using var regel = new NpgsqlCommand("""
        insert into werkbon_registratie_extra (werkbon_id, volgorde, omschrijving, aantal, eenheid)
        values (@id, @volgorde, @omschrijving, @aantal, @eenheid)
        """, connection, transaction);
      regel.Parameters.AddWithValue("id", werkbonId);
      regel.Parameters.AddWithValue("volgorde", index);
      regel.Parameters.AddWithValue("omschrijving", (extra[index].Omschrijving ?? "").Trim());
      regel.Parameters.AddWithValue("aantal", (extra[index].Aantal ?? "").Trim());
      regel.Parameters.AddWithValue("eenheid", (extra[index].Eenheid ?? "").Trim());
      await regel.ExecuteNonQueryAsync(cancellationToken);
    }

    if (ingevuld && status is "aangemaakt" or "uitgereikt")
    {
      int binnen;
      await using (var bon = new NpgsqlCommand("""
        update werkbonnen set status = 'retour', binnen_op = coalesce(binnen_op, now())
        where id = @id and status in ('aangemaakt', 'uitgereikt')
        """, connection, transaction))
      {
        bon.Parameters.AddWithValue("id", werkbonId);
        binnen = await bon.ExecuteNonQueryAsync(cancellationToken);
      }
      if (binnen > 0)
      {
        // De werkbon hoort bij de werkopdracht-aggregate: zijn versie gaat in dezelfde transactie mee omhoog.
        await using var order = new NpgsqlCommand(
          "update werkopdrachten set version = version + 1 where id = @id", connection, transaction);
        order.Parameters.AddWithValue("id", werkopdrachtId);
        await order.ExecuteNonQueryAsync(cancellationToken);
        status = "retour";
      }
    }

    WerkbonRegistratieDto opgeslagen;
    await using (var lees = new NpgsqlCommand("""
      select werkbon_id, start_tijd, eind_tijd, reistijd_min, pauze_min, opmerking, overgenomen_door, overgenomen_op,
             origineel_start, origineel_eind, origineel_reistijd_min, origineel_pauze_min, version
      from werkbon_registraties where werkbon_id = @id
      """, connection, transaction))
    {
      lees.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await lees.ExecuteReaderAsync(cancellationToken);
      await reader.ReadAsync(cancellationToken);
      opgeslagen = Lees(reader, 0, extra.Select(x => new WerkbonExtraDto(
        (x.Omschrijving ?? "").Trim(), (x.Aantal ?? "").Trim(), (x.Eenheid ?? "").Trim())).ToList());
    }
    await transaction.CommitAsync(cancellationToken);
    return new(WerkbonRegistratieMutatie.Ok, new(opgeslagen, status));
  }

  public static bool Geldig(WerkbonRegistratieWriteRequest request) =>
    request.ReistijdMin is null or (>= 0 and <= 1440) && request.PauzeMin is null or (>= 0 and <= 1440) &&
    (request.Opmerking?.Length ?? 0) <= 2000 && (request.Extra?.Count ?? 0) <= 50 &&
    (request.Extra ?? []).All(x => (x.Omschrijving?.Length ?? 0) <= 300 && (x.Aantal?.Length ?? 0) <= 30 &&
      (x.Eenheid?.Length ?? 0) <= 30);

  private static string? Leeg(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

  /// <summary>Leest een registratie vanaf kolom <paramref name="o"/>: id, start, eind, reis, pauze, opm, door, op, 4× origineel, version.</summary>
  private static WerkbonRegistratieDto Lees(NpgsqlDataReader reader, int o, List<WerkbonExtraDto> extra)
  {
    TimeOnly? Tijd(int i) => reader.IsDBNull(o + i) ? null : TimeOnly.FromTimeSpan(reader.GetFieldValue<TimeSpan>(o + i));
    int? Getal(int i) => reader.IsDBNull(o + i) ? null : reader.GetInt32(o + i);
    string? Tekst(int i) => reader.IsDBNull(o + i) ? null : reader.GetString(o + i);
    var op = reader.IsDBNull(o + 7) ? (DateTimeOffset?)null : reader.GetFieldValue<DateTimeOffset>(o + 7);
    return new(reader.GetGuid(o), Tijd(1), Tijd(2), Getal(3), Getal(4), Tekst(5), extra, Tekst(6), op,
      op is null ? null : new WerkbonOrigineelDto(Tijd(8), Tijd(9), Getal(10), Getal(11)), reader.GetInt64(o + 12));
  }

  private static async Task<Dictionary<Guid, List<WerkbonExtraDto>>> ExtraAsync(
    NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid? werkbonId, CancellationToken cancellationToken)
  {
    var result = new Dictionary<Guid, List<WerkbonExtraDto>>();
    await using var command = new NpgsqlCommand("""
      select werkbon_id, omschrijving, aantal, eenheid from werkbon_registratie_extra
      where @id::uuid is null or werkbon_id = @id::uuid order by werkbon_id, volgorde
      """, connection, transaction);
    command.Parameters.Add(new NpgsqlParameter("id", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)werkbonId ?? DBNull.Value });
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
    {
      var id = reader.GetGuid(0);
      if (!result.TryGetValue(id, out var lijst)) result[id] = lijst = [];
      lijst.Add(new(reader.GetString(1), reader.GetString(2), reader.GetString(3)));
    }
    return result;
  }
}
