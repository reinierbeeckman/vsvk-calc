using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public enum VerkoopMutatie { Ok, NietGevonden, Conflict, BestaatAl, Ongeldig, NietCompleet, OpProforma, OpSelfbill }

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
      select f.id, f.naam, t.prijs, t.eenheid, f.code
      from functies f
      left join lateral (select prijs, eenheid from standaard_tarieven s
        where s.functie_id = f.id and s.geldig_vanaf <= current_date order by s.geldig_vanaf desc, s.id desc limit 1) t on true
      where f.aan order by f.naam
      """, connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
        functies.Add(new(reader.GetInt32(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetDecimal(2), reader.IsDBNull(3) ? null : reader.GetString(3),
          reader.IsDBNull(4) ? null : reader.GetString(4), !reader.IsDBNull(2)));

    var klant = new List<VerkoopKlantTariefDto>();
    await using (var command = new NpgsqlCommand(
      "select klant_id, functie_id, tarief from klant_afwijkende_tarieven where functie_id is not null", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken)) klant.Add(new(reader.GetInt32(0), reader.GetInt32(1), reader.GetDecimal(2)));

    var toeslagen = new List<VerkoopToeslagDto>();
    await using (var command = new NpgsqlCommand("select id, naam, verkoop_pct, zzp_pct from planning_toeslagen order by volgorde, id", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken)) toeslagen.Add(new(reader.GetString(0), reader.GetString(1), reader.GetDecimal(2), reader.GetDecimal(3)));

    decimal opslag = 40, vroegKorting = 2, kmVerkoop = 0.43m; int vroegDagen = 5, termijn = 30;
    await using (var command = new NpgsqlCommand(
      "select loon_opslag, vroeg_korting, vroeg_dagen, sb_termijn, km_verkoop from planning_instellingen order by id limit 1", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      if (await reader.ReadAsync(cancellationToken))
      {
        opslag = reader.GetDecimal(0); vroegKorting = reader.GetDecimal(1); vroegDagen = reader.GetInt32(2); termijn = reader.GetInt32(3); kmVerkoop = reader.GetDecimal(4);
      }

    var medewerkers = new List<VerkoopMedewerkerDto>();
    await using (var command = new NpgsqlCommand("select medewerker_id, contract, uurloon, functie_id from planning_medewerker_contract", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
        medewerkers.Add(new(reader.GetString(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetDecimal(2), reader.IsDBNull(3) ? null : reader.GetInt32(3)));

    var materieel = new List<VerkoopMaterieelDto>();
    await using (var command = new NpgsqlCommand("""
      select m.id, m.kenteken, m.omschrijving, coalesce(t.eenheid, 'dag'),
             case when t.eenheid = 'uur' then t.prijs end, case when t.eenheid = 'dag' then t.prijs end,
             case when t.eenheid = 'week' then t.prijs end, t.prijs, t.omschrijving
      from materieel m
      left join materieel_tarief_koppeling k on k.materieel_id = m.id and k.standaard
      left join materieel_tarieven t on t.id = k.tarief_id and t.actief
      """, connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
        materieel.Add(new(reader.GetGuid(0), reader.IsDBNull(1) ? null : reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2),
          reader.GetString(3), Dec(reader, 4), Dec(reader, 5), Dec(reader, 6), Dec(reader, 7), reader.IsDBNull(8) ? null : reader.GetString(8)));

    var tarieven = new Dictionary<Guid, List<VerkoopInhuurTariefDto>>();
    // basistarief (100%) per functie; de hogere percentages zijn voor overuren/toeslagen en tellen hier niet als 'het' tarief
    await using (var command = new NpgsqlCommand("select inhuurmedewerker_id, functie_id, prijs from inhuurmedewerker_tarieven where percentage = 100", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
      {
        var id = reader.GetGuid(0);
        if (!tarieven.TryGetValue(id, out var lijst)) tarieven[id] = lijst = [];
        lijst.Add(new(reader.GetInt32(1), reader.GetDecimal(2)));
      }
    var inhuur = new List<VerkoopInhuurDto>();
    await using (var command = new NpgsqlCommand("select id, naam, zzp, kvk, km_tarief from inhuurmedewerkers order by naam", connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
      {
        var id = reader.GetGuid(0);
        inhuur.Add(new(id, reader.GetString(1), reader.GetBoolean(2), reader.IsDBNull(3) ? null : reader.GetString(3),
          tarieven.TryGetValue(id, out var lijst) ? lijst : [], Dec(reader, 4)));
      }

    var artikelen = new List<VerkoopArtikelDto>();
    await using (var command = new NpgsqlCommand("""
      select a.id, a.naam, e.naam, a.tarief from artikelen a join artikel_eenheden e on e.id = a.eenheid_id
      where a.actief order by a.naam
      """, connection))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      while (await reader.ReadAsync(cancellationToken))
        artikelen.Add(new(reader.GetGuid(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2), Dec(reader, 3)));
    return new(functies, klant, toeslagen, opslag, medewerkers, materieel, inhuur, vroegKorting, vroegDagen, termijn, artikelen, kmVerkoop);
  }

  private const string UrenstaatKolommen = """
    u.werkopdracht_id, u.datum, u.status, u.tot_verkoop, u.tot_inkoop, u.regie, u.goedgekeurd_op, u.goedgekeurd_door, u.proforma_id, u.version
    """;

  public async Task<List<UrenstaatDto>> UrenstatenAsync(DateOnly van, DateOnly tot, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    return await LeesUrenstatenAsync(connection, null, """
      join werkopdrachten wo on wo.id = u.werkopdracht_id left join vestigingen v on v.id = wo.vestiging_id
      where u.datum between @van and @tot and (@branch::text is null or v.naam = @branch::text)
      """, command =>
    {
      command.Parameters.AddWithValue("van", van);
      command.Parameters.AddWithValue("tot", tot);
      command.Parameters.Add(new NpgsqlParameter("branch", NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
    }, cancellationToken);
  }

  /// <summary>Extra kosten en aangepaste materieeluren van een (nog open) dag. Versie 0 = nog geen urenstaat.</summary>
  public async Task<VerkoopResultaat<UrenstaatDto>> SaveUrenstaatAsync(Guid werkopdrachtId, DateOnly datum, long version,
    UrenstaatWriteRequest request, string actor, string? branch, CancellationToken cancellationToken)
  {
    if (request.MaterieelUren is { Count: > 200 } || request.Extra is { Count: > 50 } ||
        request.MaterieelUren?.Any(x => x.Minuten is < 0 or > 1440) == true ||
        request.Extra?.Any(x => x.Aantal is < -100000 or > 100000 || x.Prijs is < -1000000 or > 1000000 ||
          (x.Omschrijving?.Length ?? 0) > 300 || (x.Eenheid?.Length ?? 0) > 20) == true ||
        request.MaterieelUren?.GroupBy(x => (x.KlusId, x.MaterieelId)).Any(g => g.Count() > 1) == true)
      return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    if (!await OrderInScopeAsync(connection, transaction, werkopdrachtId, branch, cancellationToken)) return new(VerkoopMutatie.NietGevonden, null);
    var sql = version == 0
      ? """
        insert into urenstaten (werkopdracht_id, datum, gewijzigd_door) values (@wo, @datum, @actor)
        on conflict (werkopdracht_id, datum) do nothing
        """
      : """
        update urenstaten set version = version + 1, gewijzigd_op = now(), gewijzigd_door = @actor
        where werkopdracht_id = @wo and datum = @datum and version = @version and status = 'open'
        """;
    await using (var command = new NpgsqlCommand(sql, connection, transaction))
    {
      command.Parameters.AddWithValue("wo", werkopdrachtId);
      command.Parameters.AddWithValue("datum", datum);
      command.Parameters.AddWithValue("version", version);
      command.Parameters.AddWithValue("actor", actor);
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    if (request.MaterieelUren is not null)
    {
      await Exec(connection, transaction, "delete from urenstaat_materieel_uren where werkopdracht_id = @wo and datum = @datum", werkopdrachtId, datum, cancellationToken);
      foreach (var uren in request.MaterieelUren)
      {
        await using var insert = new NpgsqlCommand("""
          insert into urenstaat_materieel_uren (werkopdracht_id, datum, klus_id, materieel_id, minuten) values (@wo, @datum, @klus, @mat, @min)
          """, connection, transaction);
        insert.Parameters.AddWithValue("wo", werkopdrachtId);
        insert.Parameters.AddWithValue("datum", datum);
        insert.Parameters.AddWithValue("klus", uren.KlusId);
        insert.Parameters.AddWithValue("mat", uren.MaterieelId);
        insert.Parameters.AddWithValue("min", uren.Minuten);
        await insert.ExecuteNonQueryAsync(cancellationToken);
      }
    }
    if (request.Extra is not null)
    {
      await Exec(connection, transaction, "delete from urenstaat_extra where werkopdracht_id = @wo and datum = @datum", werkopdrachtId, datum, cancellationToken);
      var volgorde = 0;
      foreach (var extra in request.Extra)
      {
        await using var insert = new NpgsqlCommand("""
          insert into urenstaat_extra (werkopdracht_id, datum, volgorde, omschrijving, aantal, prijs, eenheid)
          values (@wo, @datum, @volgorde, @oms, @aantal, @prijs, @eenheid)
          """, connection, transaction);
        insert.Parameters.AddWithValue("wo", werkopdrachtId);
        insert.Parameters.AddWithValue("datum", datum);
        insert.Parameters.AddWithValue("volgorde", volgorde++);
        insert.Parameters.AddWithValue("oms", extra.Omschrijving ?? "");
        insert.Parameters.AddWithValue("aantal", extra.Aantal);
        insert.Parameters.AddWithValue("prijs", extra.Prijs);
        insert.Parameters.Add(new NpgsqlParameter("eenheid", NpgsqlDbType.Varchar) { Value = (object?)extra.Eenheid ?? DBNull.Value });
        await insert.ExecuteNonQueryAsync(cancellationToken);
      }
    }
    var dto = await UrenstaatAsync(connection, transaction, werkopdrachtId, datum, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(VerkoopMutatie.Ok, dto);
  }

  /// <summary>Controle van de regels bij goedkeuren: soort, lengtes en het totaal moet kloppen met de regels.</summary>
  public static bool GeldigeRegels(UrenstaatGoedkeurRequest request)
  {
    if (request.Regels is null || request.Regels.Count > 500 || request.TotVerkoop is < -10_000_000 or > 10_000_000 ||
        request.TotInkoop is < -10_000_000 or > 10_000_000) return false;
    foreach (var regel in request.Regels)
    {
      if (regel.Soort is not ("uren" or "mat" or "extra" or "km") || regel.Naam is null || regel.Naam.Length > 300 ||
          (regel.Functie?.Length ?? 0) > 200 || (regel.InkoopReden?.Length ?? 0) > 500 || (regel.ToeslagTxt?.Length ?? 0) > 200 ||
          (regel.Noot?.Length ?? 0) > 200 || (regel.Code?.Length ?? 0) > 50 || (regel.WerkbonNummer?.Length ?? 0) > 50 ||
          (regel.TijdTxt?.Length ?? 0) > 20 || (regel.Eenheid?.Length ?? 0) > 20 ||
          regel.Contract is not (null or "loondienst" or "nuluren" or "zzp" or "inhuur") ||
          regel.Bedrag is < -1_000_000 or > 1_000_000 || regel.Aantal is < -100_000 or > 100_000) return false;
    }
    var som = request.Regels.Where(regel => !regel.Extern).Sum(regel => regel.Bedrag);
    return Math.Abs(som - request.TotVerkoop) <= 0.05m;
  }

  /// <summary>
  /// Dag goedkeuren: alleen als elke werkbon van eigen mensen en ZZP'ers op die dag binnen is en de inkoop vaststaat.
  /// Regels worden in dezelfde transactie vastgelegd; de bonnen gaan op Verwerkt en de werkopdracht krijgt een nieuwe versie.
  /// </summary>
  public async Task<VerkoopResultaat<UrenstaatDto>> GoedkeurenAsync(Guid werkopdrachtId, DateOnly datum, UrenstaatGoedkeurRequest request,
    string actorNaam, string actor, string? branch, CancellationToken cancellationToken)
  {
    if (!GeldigeRegels(request)) return new(VerkoopMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    if (!await OrderInScopeAsync(connection, transaction, werkopdrachtId, branch, cancellationToken)) return new(VerkoopMutatie.NietGevonden, null);

    var open = new List<string>();
    await using (var check = new NpgsqlCommand("""
      select wb.nummer, wb.status, r.inkoop_vast_op is not null
      from werkbonnen wb join inzet i on i.id = wb.inzet_id join klussen k on k.id = i.klus_id
      left join inhuurmedewerkers ih on ih.id = i.inhuurmedewerker_id
      left join werkbon_registraties r on r.werkbon_id = wb.id
      where k.werkopdracht_id = @wo and coalesce(i.datum, k.datum) = @datum and wb.status <> 'vervallen' and i.actief
        and (i.medewerker_id is not null or ih.zzp)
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
        insert into urenstaten (werkopdracht_id, datum, status, tot_verkoop, tot_inkoop, regie, goedgekeurd_op, goedgekeurd_door, gewijzigd_door)
        values (@wo, @datum, 'goedgekeurd', @totv, @toti, @regie, now(), @naam, @actor)
        on conflict (werkopdracht_id, datum) do nothing
        """
      : """
        update urenstaten set status = 'goedgekeurd', tot_verkoop = @totv, tot_inkoop = @toti, regie = @regie,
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
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return new(VerkoopMutatie.Conflict, null);
    }
    await Exec(connection, transaction, "delete from urenstaat_regels where werkopdracht_id = @wo and datum = @datum", werkopdrachtId, datum, cancellationToken);
    var volgorde = 0;
    foreach (var regel in request.Regels) await InsertRegelAsync(connection, transaction, werkopdrachtId, datum, volgorde++, regel, cancellationToken);
    await using (var bonnen = new NpgsqlCommand("""
      update werkbonnen wb set status = 'verwerkt'
      from inzet i join klussen k on k.id = i.klus_id left join inhuurmedewerkers ih on ih.id = i.inhuurmedewerker_id
      where i.id = wb.inzet_id and k.werkopdracht_id = @wo and coalesce(i.datum, k.datum) = @datum
        and (i.medewerker_id is not null or ih.zzp) and wb.status in ('retour', 'binnen');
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

  private static async Task InsertRegelAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid werkopdrachtId, DateOnly datum,
    int volgorde, UrenstaatRegelDto regel, CancellationToken cancellationToken)
  {
    await using var insert = new NpgsqlCommand("""
      insert into urenstaat_regels (werkopdracht_id, datum, volgorde, soort, werkbon_id, werkbon_nummer, medewerker_id, inhuurmedewerker_id,
        klus_id, materieel_id, code, naam, functie_id, functie, contract, extern, tijd_txt, bruto_min, reis_min, pauze_min, aantal, eenheid,
        prijs, toeslag, toeslag_txt, bedrag, afwijkend, reis_deel_min, noot, inkoop_min, inkoop_reden, inkoop_betaal_min, inkoop_prijs,
        inkoop_toeslag, inkoop_bedrag, inkoop_loon, inkoop_uurloon)
      values (@wo, @datum, @volgorde, @soort, @werkbon, @bonnr, @mw, @ih, @klus, @mat, @code, @naam, @functieId, @functie, @contract, @extern,
        @tijd, @bruto, @reis, @pauze, @aantal, @eenheid, @prijs, @toeslag, @toeslagTxt, @bedrag, @afwijkend, @reisDeel, @noot, @iMin, @iReden,
        @iBetaal, @iPrijs, @iToeslag, @iBedrag, @iLoon, @iUurloon)
      """, connection, transaction);
    var p = insert.Parameters;
    p.AddWithValue("wo", werkopdrachtId); p.AddWithValue("datum", datum); p.AddWithValue("volgorde", volgorde);
    p.AddWithValue("soort", regel.Soort); p.AddWithValue("naam", regel.Naam); p.AddWithValue("extern", regel.Extern);
    p.AddWithValue("aantal", regel.Aantal); p.AddWithValue("prijs", regel.Prijs); p.AddWithValue("toeslag", regel.Toeslag);
    p.AddWithValue("bedrag", regel.Bedrag); p.AddWithValue("afwijkend", regel.Afwijkend);
    Nul(p, "werkbon", NpgsqlDbType.Uuid, regel.WerkbonId); Nul(p, "bonnr", NpgsqlDbType.Varchar, regel.WerkbonNummer);
    Nul(p, "mw", NpgsqlDbType.Text, regel.MedewerkerId); Nul(p, "ih", NpgsqlDbType.Uuid, regel.InhuurmedewerkerId);
    Nul(p, "klus", NpgsqlDbType.Uuid, regel.KlusId); Nul(p, "mat", NpgsqlDbType.Uuid, regel.MaterieelId);
    Nul(p, "code", NpgsqlDbType.Varchar, regel.Code); Nul(p, "functieId", NpgsqlDbType.Integer, regel.FunctieId);
    Nul(p, "functie", NpgsqlDbType.Varchar, regel.Functie); Nul(p, "contract", NpgsqlDbType.Varchar, regel.Contract);
    Nul(p, "tijd", NpgsqlDbType.Varchar, regel.TijdTxt); Nul(p, "bruto", NpgsqlDbType.Integer, regel.BrutoMin);
    Nul(p, "reis", NpgsqlDbType.Integer, regel.ReisMin); Nul(p, "pauze", NpgsqlDbType.Integer, regel.PauzeMin);
    Nul(p, "eenheid", NpgsqlDbType.Varchar, regel.Eenheid); Nul(p, "toeslagTxt", NpgsqlDbType.Varchar, regel.ToeslagTxt);
    Nul(p, "reisDeel", NpgsqlDbType.Integer, regel.ReisDeelMin); Nul(p, "noot", NpgsqlDbType.Varchar, regel.Noot);
    Nul(p, "iMin", NpgsqlDbType.Integer, regel.InkoopMin); Nul(p, "iReden", NpgsqlDbType.Varchar, regel.InkoopReden);
    Nul(p, "iBetaal", NpgsqlDbType.Integer, regel.InkoopBetaalMin); Nul(p, "iPrijs", NpgsqlDbType.Numeric, regel.InkoopPrijs);
    Nul(p, "iToeslag", NpgsqlDbType.Numeric, regel.InkoopToeslag); Nul(p, "iBedrag", NpgsqlDbType.Numeric, regel.InkoopBedrag);
    Nul(p, "iLoon", NpgsqlDbType.Numeric, regel.InkoopLoon); Nul(p, "iUurloon", NpgsqlDbType.Numeric, regel.InkoopUurloon);
    await insert.ExecuteNonQueryAsync(cancellationToken);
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
    await using (var selfbill = new NpgsqlCommand("""
      select 1 from selfbill_regels s join urenstaat_regels r on r.id = s.regel_id
      where s.actief and r.werkopdracht_id = @wo and r.datum = @datum limit 1
      """, connection, transaction))
    {
      selfbill.Parameters.AddWithValue("wo", werkopdrachtId);
      selfbill.Parameters.AddWithValue("datum", datum);
      if (await selfbill.ExecuteScalarAsync(cancellationToken) is not null) return new(VerkoopMutatie.OpSelfbill, null);
    }
    await using (var command = new NpgsqlCommand("""
      update urenstaten set status = 'open', tot_verkoop = null, tot_inkoop = null, goedgekeurd_op = null,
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
    await Exec(connection, transaction, "delete from urenstaat_regels where werkopdracht_id = @wo and datum = @datum", werkopdrachtId, datum, cancellationToken);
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
        r.verkoop_min, r.functie_id, r.reistijd_terug_min, r.gereden_km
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
    DateOnly datum, CancellationToken cancellationToken) =>
    (await LeesUrenstatenAsync(connection, transaction, "where u.werkopdracht_id = @wo and u.datum = @datum", command =>
    {
      command.Parameters.AddWithValue("wo", werkopdrachtId);
      command.Parameters.AddWithValue("datum", datum);
    }, cancellationToken)).FirstOrDefault();

  internal const string RegelKolommen = """
    r.id, r.soort, r.werkbon_id, r.werkbon_nummer, r.medewerker_id, r.inhuurmedewerker_id, r.klus_id, r.materieel_id, r.code, r.naam,
    r.functie_id, r.functie, r.contract, r.extern, r.tijd_txt, r.bruto_min, r.reis_min, r.pauze_min, r.aantal, r.eenheid, r.prijs, r.toeslag,
    r.toeslag_txt, r.bedrag, r.afwijkend, r.reis_deel_min, r.noot, r.inkoop_min, r.inkoop_reden, r.inkoop_betaal_min, r.inkoop_prijs,
    r.inkoop_toeslag, r.inkoop_bedrag, r.inkoop_loon, r.inkoop_uurloon
    """;

  internal static UrenstaatRegelDto LeesRegel(NpgsqlDataReader reader, int o)
  {
    string? S(int i) => reader.IsDBNull(o + i) ? null : reader.GetString(o + i);
    Guid? G(int i) => reader.IsDBNull(o + i) ? null : reader.GetGuid(o + i);
    int? I(int i) => reader.IsDBNull(o + i) ? null : reader.GetInt32(o + i);
    decimal? D(int i) => reader.IsDBNull(o + i) ? null : reader.GetDecimal(o + i);
    return new(reader.GetGuid(o), reader.GetString(o + 1), G(2), S(3), S(4), G(5), G(6), G(7), S(8), reader.GetString(o + 9), I(10), S(11),
      S(12), reader.GetBoolean(o + 13), S(14), I(15), I(16), I(17), reader.GetDecimal(o + 18), S(19), reader.GetDecimal(o + 20),
      reader.GetDecimal(o + 21), S(22), reader.GetDecimal(o + 23), reader.GetBoolean(o + 24), I(25), S(26), I(27), S(28), I(29), D(30), D(31),
      D(32), D(33), D(34));
  }

  /// <summary>Urenstaten met hun materieeluren, extra kosten en vastgelegde regels (vier queries, geen jsonb).</summary>
  private static async Task<List<UrenstaatDto>> LeesUrenstatenAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string filter,
    Action<NpgsqlCommand> parameters, CancellationToken cancellationToken)
  {
    var kop = new List<(Guid Wo, DateOnly Datum, string Status, decimal? TotV, decimal? TotI, bool? Regie, DateTimeOffset? Op, string? Door, Guid? Pf, long Version)>();
    await using (var command = new NpgsqlCommand($"select {UrenstaatKolommen} from urenstaten u {filter} order by u.datum, u.werkopdracht_id", connection, transaction))
    {
      parameters(command);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        kop.Add((reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1), reader.GetString(2), Dec(reader, 3), Dec(reader, 4),
          reader.IsDBNull(5) ? null : reader.GetBoolean(5), reader.IsDBNull(6) ? null : reader.GetFieldValue<DateTimeOffset>(6),
          reader.IsDBNull(7) ? null : reader.GetString(7), reader.IsDBNull(8) ? null : reader.GetGuid(8), reader.GetInt64(9)));
    }
    if (kop.Count == 0) return [];
    var mat = new Dictionary<(Guid, DateOnly), List<UrenstaatMaterieelUrenDto>>();
    var extra = new Dictionary<(Guid, DateOnly), List<UrenstaatExtraDto>>();
    var regels = new Dictionary<(Guid, DateOnly), List<UrenstaatRegelDto>>();
    static List<T> Lijst<T>(Dictionary<(Guid, DateOnly), List<T>> map, (Guid, DateOnly) key)
    {
      if (!map.TryGetValue(key, out var lijst)) map[key] = lijst = [];
      return lijst;
    }
    await using (var command = new NpgsqlCommand($"""
      select m.werkopdracht_id, m.datum, m.klus_id, m.materieel_id, m.minuten
      from urenstaat_materieel_uren m join urenstaten u on u.werkopdracht_id = m.werkopdracht_id and u.datum = m.datum {filter}
      """, connection, transaction))
    {
      parameters(command);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        Lijst(mat, (reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1))).Add(new(reader.GetGuid(2), reader.GetGuid(3), reader.GetInt32(4)));
    }
    await using (var command = new NpgsqlCommand($"""
      select x.werkopdracht_id, x.datum, x.omschrijving, x.aantal, x.prijs, x.eenheid
      from urenstaat_extra x join urenstaten u on u.werkopdracht_id = x.werkopdracht_id and u.datum = x.datum {filter}
      order by x.volgorde
      """, connection, transaction))
    {
      parameters(command);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        Lijst(extra, (reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1))).Add(new(reader.GetString(2), reader.GetDecimal(3), reader.GetDecimal(4),
          reader.IsDBNull(5) ? null : reader.GetString(5)));
    }
    await using (var command = new NpgsqlCommand($"""
      select r.werkopdracht_id, r.datum, {RegelKolommen}
      from urenstaat_regels r join urenstaten u on u.werkopdracht_id = r.werkopdracht_id and u.datum = r.datum {filter}
      order by r.volgorde
      """, connection, transaction))
    {
      parameters(command);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        Lijst(regels, (reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1))).Add(LeesRegel(reader, 2));
    }
    return kop.Select(k => new UrenstaatDto(k.Wo, k.Datum, k.Status, mat.GetValueOrDefault((k.Wo, k.Datum)) ?? [],
      extra.GetValueOrDefault((k.Wo, k.Datum)) ?? [], regels.GetValueOrDefault((k.Wo, k.Datum)) ?? [], k.TotV, k.TotI, k.Regie, k.Op, k.Door,
      k.Pf, k.Version)).ToList();
  }

  private static async Task Exec(NpgsqlConnection connection, NpgsqlTransaction transaction, string sql, Guid werkopdrachtId, DateOnly datum,
    CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand(sql, connection, transaction);
    command.Parameters.AddWithValue("wo", werkopdrachtId);
    command.Parameters.AddWithValue("datum", datum);
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  internal static void Nul(NpgsqlParameterCollection parameters, string naam, NpgsqlDbType type, object? waarde) =>
    parameters.Add(new NpgsqlParameter(naam, type) { Value = waarde ?? DBNull.Value });

  private static decimal? Dec(NpgsqlDataReader reader, int i) => reader.IsDBNull(i) ? null : reader.GetDecimal(i);
}
