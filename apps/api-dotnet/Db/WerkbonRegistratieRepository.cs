using Npgsql;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public enum WerkbonRegistratieMutatie
{
  Ok,
  NietGevonden,
  Conflict,
  BestaatAl,
  Ongeldig,
  Vast,
  Overlap
}

public sealed record WerkbonRegistratieMutatieResultaat(WerkbonRegistratieMutatie Status, WerkbonRegistratieResultDto? Resultaat,
  WerktijdOverlap? Overlap = null);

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
             r.origineel_reistijd_min, r.origineel_pauze_min, r.version,
             r.vertrek, r.aankomst, r.vertrek_werk, r.terug, r.inkoop_min, r.inkoop_reden,
             r.inkoop_vast_op, r.inkoop_vast_door, r.inkoop_vast_min, r.verkoop_min, r.functie_id, r.reistijd_terug_min, r.gereden_km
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
             origineel_start, origineel_eind, origineel_reistijd_min, origineel_pauze_min, version,
             vertrek, aankomst, vertrek_werk, terug, inkoop_min, inkoop_reden, inkoop_vast_op, inkoop_vast_door, inkoop_vast_min, verkoop_min, functie_id, reistijd_terug_min, gereden_km
      from werkbon_registraties where werkbon_id = @id
      """, connection, transaction))
    {
      bestaand.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await bestaand.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken)) huidig = Lees(reader, 0, []);
    }
    if (expectedVersion is null && huidig is not null) return new(WerkbonRegistratieMutatie.BestaatAl, null);
    if (huidig?.Uren?.InkoopVastOp is not null && (huidig.Start != request.Start || huidig.Eind != request.Eind ||
        huidig.ReistijdMin != request.ReistijdMin || huidig.PauzeMin != request.PauzeMin || huidig.ReistijdTerugMin != request.ReistijdTerugMin ||
        huidig.GeredenKm != request.GeredenKm))
      return new(WerkbonRegistratieMutatie.Vast, null);
    if (expectedVersion is not null && huidig is null) return new(WerkbonRegistratieMutatie.NietGevonden, null);

    var ingevuld = request.Start is not null && request.Eind is not null;
    var tijdenAnders = huidig is null || huidig.Start != request.Start || huidig.Eind != request.Eind ||
      huidig.ReistijdMin != request.ReistijdMin || huidig.PauzeMin != request.PauzeMin || huidig.ReistijdTerugMin != request.ReistijdTerugMin;
    var overnemen = ingevuld && (tijdenAnders || huidig?.OvergenomenOp is null);
    var urenOpnieuw = ingevuld && (tijdenAnders || huidig?.Uren?.Vertrek is null);

    var sql = expectedVersion is null
      ? """
        insert into werkbon_registraties (werkbon_id, start_tijd, eind_tijd, reistijd_min, pauze_min, opmerking,
          overgenomen_door, overgenomen_op, origineel_start, origineel_eind, origineel_reistijd_min, origineel_pauze_min,
          version, gewijzigd_op, gewijzigd_door, reistijd_terug_min, gereden_km)
        values (@id, @start, @eind, @reis, @pauze, @opm,
          case when @overnemen then @naam end, case when @overnemen then now() end,
          case when @overnemen then @start end, case when @overnemen then @eind end,
          case when @overnemen then @reis end, case when @overnemen then @pauze end, 1, now(), @actor, @reisTerug, @km)
        on conflict (werkbon_id) do nothing
        """
      : """
        update werkbon_registraties set
          start_tijd = @start, eind_tijd = @eind, reistijd_min = @reis, pauze_min = @pauze, opmerking = @opm,
          reistijd_terug_min = @reisTerug, gereden_km = @km,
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
      schrijf.Parameters.Add(new NpgsqlParameter("reisTerug", NpgsqlTypes.NpgsqlDbType.Integer) { Value = (object?)request.ReistijdTerugMin ?? DBNull.Value });
      schrijf.Parameters.Add(new NpgsqlParameter("km", NpgsqlTypes.NpgsqlDbType.Integer) { Value = (object?)request.GeredenKm ?? DBNull.Value });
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
    var extra = (request.Extra ?? []).Where(x => !string.IsNullOrWhiteSpace(x.Omschrijving) || !string.IsNullOrWhiteSpace(x.Aantal)
      || ExtraSoort(x) != "vrij").Select(Schoon).ToList();
    for (var index = 0; index < extra.Count; index++)
    {
      var x = extra[index];
      await using var regel = new NpgsqlCommand("""
        insert into werkbon_registratie_extra (werkbon_id, volgorde, omschrijving, aantal, eenheid,
          soort, medewerker_id, inhuurmedewerker_id, functie_id, materieel_id, artikel_id, prijs)
        values (@id, @volgorde, @omschrijving, @aantal, @eenheid, @soort, @mw, @ih, @functie, @materieel, @artikel, @prijs)
        """, connection, transaction);
      regel.Parameters.AddWithValue("id", werkbonId);
      regel.Parameters.AddWithValue("volgorde", index);
      regel.Parameters.AddWithValue("omschrijving", x.Omschrijving);
      regel.Parameters.AddWithValue("aantal", x.Aantal);
      regel.Parameters.AddWithValue("eenheid", x.Eenheid);
      regel.Parameters.AddWithValue("soort", x.Soort);
      regel.Parameters.Add(new NpgsqlParameter("mw", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)x.MedewerkerId ?? DBNull.Value });
      regel.Parameters.Add(new NpgsqlParameter("ih", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)x.InhuurmedewerkerId ?? DBNull.Value });
      regel.Parameters.Add(new NpgsqlParameter("functie", NpgsqlTypes.NpgsqlDbType.Integer) { Value = (object?)x.FunctieId ?? DBNull.Value });
      regel.Parameters.Add(new NpgsqlParameter("materieel", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)x.MaterieelId ?? DBNull.Value });
      regel.Parameters.Add(new NpgsqlParameter("artikel", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)x.ArtikelId ?? DBNull.Value });
      regel.Parameters.Add(new NpgsqlParameter("prijs", NpgsqlTypes.NpgsqlDbType.Numeric) { Value = x.Prijs is { } p ? (object)Math.Round(p, 2) : DBNull.Value });
      await regel.ExecuteNonQueryAsync(cancellationToken);
    }

    if (urenOpnieuw)
      await UrenUitRegistratieAsync(connection, transaction, werkbonId, request.Start!.Value, request.Eind!.Value,
        request.ReistijdMin, request.ReistijdTerugMin, cancellationToken);
    // Alleen als de tijden wijzigen: een opmerking bij een oude bon blijft gewoon op te slaan.
    if (ingevuld && tijdenAnders && await WerktijdControle.ZoekAsync(connection, transaction, werkbonId, cancellationToken) is { } overlap)
      return new(WerkbonRegistratieMutatie.Overlap, null, overlap);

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
             origineel_start, origineel_eind, origineel_reistijd_min, origineel_pauze_min, version,
             vertrek, aankomst, vertrek_werk, terug, inkoop_min, inkoop_reden, inkoop_vast_op, inkoop_vast_door, inkoop_vast_min, verkoop_min, functie_id, reistijd_terug_min, gereden_km
      from werkbon_registraties where werkbon_id = @id
      """, connection, transaction))
    {
      lees.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await lees.ExecuteReaderAsync(cancellationToken);
      await reader.ReadAsync(cancellationToken);
      opgeslagen = Lees(reader, 0, extra);
    }
    await transaction.CommitAsync(cancellationToken);
    return new(WerkbonRegistratieMutatie.Ok, new(opgeslagen, status));
  }

  /// <summary>
  /// Papieren tijden → overtik-tabel (zoals het prototype): start = vertrek vestiging, eind = terug vestiging; de
  /// geschreven reistijd wordt verdeeld zoals gepland (heen/terug), zonder geschreven reistijd geldt de geplande.
  /// </summary>
  private static async Task UrenUitRegistratieAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
    Guid werkbonId, TimeOnly start, TimeOnly eind, int? reisMin, int? reisTerugMin, CancellationToken cancellationToken)
  {
    int ph = 0, pt = 0;
    await using (var plan = new NpgsqlCommand("""
      select coalesce(extract(epoch from k.reis_heen) / 60, 0)::int, coalesce(extract(epoch from k.reis_terug) / 60, 0)::int
      from werkbonnen wb join inzet i on i.id = wb.inzet_id join klussen k on k.id = i.klus_id where wb.id = @id
      """, connection, transaction))
    {
      plan.Parameters.AddWithValue("id", werkbonId);
      await using var reader = await plan.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken)) { ph = reader.GetInt32(0); pt = reader.GetInt32(1); }
    }
    var (heen, terug) = reisTerugMin is { } rt
      ? ReisHeenTerug(start, eind, reisMin ?? 0, rt)
      : VerdeelReis(start, eind, reisMin, ph, pt);
    await using var zet = new NpgsqlCommand("""
      update werkbon_registraties set vertrek = @v, aankomst = @a, vertrek_werk = @e, terug = @t where werkbon_id = @id
      """, connection, transaction);
    zet.Parameters.AddWithValue("id", werkbonId);
    zet.Parameters.Add(new NpgsqlParameter("v", NpgsqlTypes.NpgsqlDbType.Time) { Value = start.ToTimeSpan() });
    zet.Parameters.Add(new NpgsqlParameter("a", NpgsqlTypes.NpgsqlDbType.Time) { Value = start.AddMinutes(heen).ToTimeSpan() });
    zet.Parameters.Add(new NpgsqlParameter("e", NpgsqlTypes.NpgsqlDbType.Time) { Value = eind.AddMinutes(-terug).ToTimeSpan() });
    zet.Parameters.Add(new NpgsqlParameter("t", NpgsqlTypes.NpgsqlDbType.Time) { Value = eind.ToTimeSpan() });
    await zet.ExecuteNonQueryAsync(cancellationToken);
  }

  public static List<string>? SchoneOrdernummers(List<string>? nummers)
  {
    if (nummers is null || nummers.Count > 50) return null;
    var schoon = nummers.Where(value => !string.IsNullOrWhiteSpace(value)).Select(value => value.Trim()).ToList();
    return schoon.All(value => value.Length <= 100 && !value.Any(char.IsControl)) ? schoon : null;
  }

  /// <summary>
  /// Ordernummers van de klant wijzigen vanuit het digitaliseren. Ze horen bij de werkopdracht van de bon: de versie van
  /// de werkopdracht wordt in het predicaat gecontroleerd en in dezelfde transactie opgehoogd.
  /// </summary>
  public async Task<(WerkbonRegistratieMutatie Status, WerkbonOrdernummersDto? Resultaat)> SaveOrdernummersAsync(
    Guid werkbonId, long version, List<string> nummers, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    Guid werkopdrachtId;
    await using (var zoek = new NpgsqlCommand($"select wo.id {Scope} and wb.id = @id", connection, transaction))
    {
      zoek.Parameters.AddWithValue("id", werkbonId);
      zoek.Parameters.Add(new NpgsqlParameter("branch", NpgsqlTypes.NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
      if (await zoek.ExecuteScalarAsync(cancellationToken) is not Guid gevonden) return (WerkbonRegistratieMutatie.NietGevonden, null);
      werkopdrachtId = gevonden;
    }
    long nieuweVersie;
    await using (var bump = new NpgsqlCommand(
      "update werkopdrachten set version = version + 1 where id = @wo and version = @version returning version", connection, transaction))
    {
      bump.Parameters.AddWithValue("wo", werkopdrachtId);
      bump.Parameters.AddWithValue("version", version);
      if (await bump.ExecuteScalarAsync(cancellationToken) is not long v) return (WerkbonRegistratieMutatie.Conflict, null);
      nieuweVersie = v;
    }
    await using (var wis = new NpgsqlCommand("delete from werkopdracht_ordernummers where werkopdracht_id = @wo", connection, transaction))
    {
      wis.Parameters.AddWithValue("wo", werkopdrachtId);
      await wis.ExecuteNonQueryAsync(cancellationToken);
    }
    for (var index = 0; index < nummers.Count; index++)
    {
      await using var zet = new NpgsqlCommand("""
        insert into werkopdracht_ordernummers (id, werkopdracht_id, nummer, sorteervolgorde) values (gen_random_uuid(), @wo, @nummer, @volgorde)
        """, connection, transaction);
      zet.Parameters.AddWithValue("wo", werkopdrachtId);
      zet.Parameters.AddWithValue("nummer", nummers[index]);
      zet.Parameters.AddWithValue("volgorde", index);
      await zet.ExecuteNonQueryAsync(cancellationToken);
    }
    await transaction.CommitAsync(cancellationToken);
    return (WerkbonRegistratieMutatie.Ok, new(werkopdrachtId, nieuweVersie, nummers));
  }

  /// <summary>Reistijd heen en terug zoals geschreven, samen nooit meer dan de hele dag van vertrek tot terug.</summary>
  public static (int Heen, int Terug) ReisHeenTerug(TimeOnly start, TimeOnly eind, int heen, int terug)
  {
    var max = (int)((eind - start).TotalMinutes);
    if (max <= 0) max += 1440;
    heen = Math.Max(0, heen); terug = Math.Max(0, terug);
    if (heen + terug > max) { heen = Math.Min(heen, max / 2); terug = Math.Min(terug, max - heen); }
    return (heen, terug);
  }

  /// <summary>Reistijd heen en terug in minuten, nooit meer dan de hele dag van vertrek tot terug.</summary>
  public static (int Heen, int Terug) VerdeelReis(TimeOnly start, TimeOnly eind, int? reisMin, int geplandHeen, int geplandTerug)
  {
    var max = (int)((eind - start).TotalMinutes);
    if (max <= 0) max += 1440;
    int heen, terug;
    if (reisMin is { } rm)
    {
      heen = geplandHeen + geplandTerug > 0 ? (int)Math.Round(rm * (double)geplandHeen / (geplandHeen + geplandTerug)) : rm / 2;
      terug = rm - heen;
    }
    else { heen = geplandHeen; terug = geplandTerug; }
    if (heen + terug > max) { heen = Math.Min(heen, max / 2); terug = Math.Min(terug, max - heen); }
    return (Math.Max(0, heen), Math.Max(0, terug));
  }

  public static bool Geldig(WerkbonRegistratieWriteRequest request) =>
    request.ReistijdMin is null or (>= 0 and <= 1440) && request.PauzeMin is null or (>= 0 and <= 1440) &&
    request.ReistijdTerugMin is null or (>= 0 and <= 1440) && request.GeredenKm is null or (>= 0 and <= 2000) &&
    (request.Opmerking?.Length ?? 0) <= 2000 && (request.Extra?.Count ?? 0) <= 50 &&
    (request.Extra ?? []).All(x => (x.Omschrijving?.Length ?? 0) <= 300 && (x.Aantal?.Length ?? 0) <= 30 &&
      (x.Eenheid?.Length ?? 0) <= 30 && ExtraGeldig(x));

  private static string ExtraSoort(WerkbonExtraDto x) => string.IsNullOrWhiteSpace(x.Soort) ? "vrij" : x.Soort.Trim().ToLowerInvariant();

  /// <summary>Soort klopt en de verwijzing past bij de soort: mens = medewerker óf inhuurmedewerker, materieel = stuk, materiaal = artikel.</summary>
  internal static bool ExtraGeldig(WerkbonExtraDto x) => ExtraSoort(x) switch
  {
    "vrij" => x.MedewerkerId is null && x.InhuurmedewerkerId is null && x.FunctieId is null && x.MaterieelId is null && x.ArtikelId is null,
    // een keuze uit de lijst óf een eigen omschrijving (iets dat niet in de lijst staat)
    "mens" => (x.MedewerkerId is null || x.InhuurmedewerkerId is null) && (x.MedewerkerId is not null || x.InhuurmedewerkerId is not null || HeeftTekst(x))
      && x.MaterieelId is null && x.ArtikelId is null && x.FunctieId is null or > 0,
    // materieel of materiaal dat niet in de lijst staat heeft een eigen tarief nodig
    "materieel" => (x.MaterieelId is not null || HeeftTekst(x) && x.Prijs is >= 0) && x.MedewerkerId is null && x.InhuurmedewerkerId is null && x.FunctieId is null && x.ArtikelId is null,
    "materiaal" => (x.ArtikelId is not null || HeeftTekst(x) && x.Prijs is >= 0) && x.MedewerkerId is null && x.InhuurmedewerkerId is null && x.FunctieId is null && x.MaterieelId is null,
    _ => false
  };

  private static bool HeeftTekst(WerkbonExtraDto x) => !string.IsNullOrWhiteSpace(x.Omschrijving);

  private static WerkbonExtraDto Schoon(WerkbonExtraDto x) => x with
  {
    Omschrijving = (x.Omschrijving ?? "").Trim(), Aantal = (x.Aantal ?? "").Trim(), Eenheid = (x.Eenheid ?? "").Trim(), Soort = ExtraSoort(x)
  };

  /// <summary>Kolommen van werkbon_registratie_extra in de volgorde van <see cref="LeesExtra"/>.</summary>
  internal const string ExtraKolommen =
    "omschrijving, aantal, eenheid, soort, medewerker_id, inhuurmedewerker_id, functie_id, materieel_id, artikel_id, prijs";

  internal static WerkbonExtraDto LeesExtra(NpgsqlDataReader reader, int o)
  {
    Guid? Id(int i) => reader.IsDBNull(o + i) ? null : reader.GetGuid(o + i);
    return new(reader.GetString(o), reader.GetString(o + 1), reader.GetString(o + 2), reader.GetString(o + 3),
      Id(4), Id(5), reader.IsDBNull(o + 6) ? null : reader.GetInt32(o + 6), Id(7), Id(8),
      reader.IsDBNull(o + 9) ? null : reader.GetDecimal(o + 9));
  }

  private static string? Leeg(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

  /// <summary>Leest een registratie vanaf kolom <paramref name="o"/>: id, start, eind, reis, pauze, opm, door, op,
  /// 4× origineel, version, vertrek, aankomst, vertrek werk, terug, inkoop min/reden, vast op/door/min.</summary>
  internal static WerkbonRegistratieDto Lees(NpgsqlDataReader reader, int o, List<WerkbonExtraDto> extra)
  {
    TimeOnly? Tijd(int i) => reader.IsDBNull(o + i) ? null : TimeOnly.FromTimeSpan(reader.GetFieldValue<TimeSpan>(o + i));
    int? Getal(int i) => reader.IsDBNull(o + i) ? null : reader.GetInt32(o + i);
    string? Tekst(int i) => reader.IsDBNull(o + i) ? null : reader.GetString(o + i);
    var op = reader.IsDBNull(o + 7) ? (DateTimeOffset?)null : reader.GetFieldValue<DateTimeOffset>(o + 7);
    var vastOp = reader.IsDBNull(o + 19) ? (DateTimeOffset?)null : reader.GetFieldValue<DateTimeOffset>(o + 19);
    return new(reader.GetGuid(o), Tijd(1), Tijd(2), Getal(3), Getal(4), Tekst(5), extra, Tekst(6), op,
      op is null ? null : new WerkbonOrigineelDto(Tijd(8), Tijd(9), Getal(10), Getal(11)), reader.GetInt64(o + 12),
      new WerkbonUrenDto(Tijd(13), Tijd(14), Tijd(15), Tijd(16), Getal(17), Tekst(18), vastOp, Tekst(20), Getal(21),
        Getal(22), Getal(23)), reader.FieldCount > o + 24 ? Getal(24) : null, reader.FieldCount > o + 25 ? Getal(25) : null);
  }

  private static async Task<Dictionary<Guid, List<WerkbonExtraDto>>> ExtraAsync(
    NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid? werkbonId, CancellationToken cancellationToken)
  {
    var result = new Dictionary<Guid, List<WerkbonExtraDto>>();
    await using var command = new NpgsqlCommand($"""
      select werkbon_id, {ExtraKolommen} from werkbon_registratie_extra
      where @id::uuid is null or werkbon_id = @id::uuid order by werkbon_id, volgorde
      """, connection, transaction);
    command.Parameters.Add(new NpgsqlParameter("id", NpgsqlTypes.NpgsqlDbType.Uuid) { Value = (object?)werkbonId ?? DBNull.Value });
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
    {
      var id = reader.GetGuid(0);
      if (!result.TryGetValue(id, out var lijst)) result[id] = lijst = [];
      lijst.Add(LeesExtra(reader, 1));
    }
    return result;
  }
}
