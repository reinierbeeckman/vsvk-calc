using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;
using static Vsvk.Api.Db.ProformaRepository;

namespace Vsvk.Api.Db;

/// <summary>
/// Werkbonnen › Self-bill ZZP: per ZZP'er (inhuurmedewerker met zzp) per week uit de goedgekeurde inkoopregels.
/// VSVK reikt de factuur uit namens de ZZP'er; eigen nummerreeks per ZZP'er. Elke wijziging met de versie in het predicaat.
/// Ook de ZZP-stamgegevens (KvK, btw, inkooptarief per functie) op de tabel inhuurmedewerkers.
/// </summary>
public sealed class SelfbillRepository(NpgsqlDataSource dataSource)
{
  private const string KandidaatSelect = """
    select r.id, r.datum, wo.nummer, kl.bedrijfsnaam, r.werkbon_nummer, r.functie, coalesce(r.inkoop_min, 0), coalesce(r.inkoop_betaal_min, 0),
      coalesce(r.reis_min, 0), coalesce(r.inkoop_prijs, 0), coalesce(r.inkoop_toeslag, 0), coalesce(r.inkoop_bedrag, 0), r.inkoop_reden,
      coalesce(r.inkoop_min <> r.bruto_min, false), ih.id, ih.naam, ih.kvk, ih.sb_btw,
      case when r.soort = 'km' then round(r.aantal)::int end
    from urenstaat_regels r
    join urenstaten u on u.werkopdracht_id = r.werkopdracht_id and u.datum = r.datum and u.status = 'goedgekeurd'
    join werkopdrachten wo on wo.id = r.werkopdracht_id join klanten kl on kl.id = wo.klant_id
    left join vestigingen v on v.id = wo.vestiging_id
    join inhuurmedewerkers ih on ih.id = r.inhuurmedewerker_id
    """;

  public async Task<SelfbillOverzichtDto> OverzichtAsync(DateOnly van, DateOnly tot, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    var rijen = new List<(Guid Ih, string Naam, string? Kvk, string SbBtw, SelfbillRegelDto Regel)>();
    await using (var command = new NpgsqlCommand($"""
      {KandidaatSelect}
      where r.soort in ('uren', 'km') and r.contract = 'zzp' and r.datum between @van and @tot and (@branch::text is null or v.naam = @branch::text)
        and not exists (select 1 from selfbill_regels s where s.regel_id = r.id and s.actief)
      order by ih.naam, r.datum, r.volgorde
      """, connection))
    {
      Periode(command, van, tot); Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        rijen.Add((reader.GetGuid(14), reader.GetString(15), Str(reader, 16), reader.GetString(17), LeesRegel(reader)));
    }
    var kandidaten = rijen.GroupBy(x => (x.Ih, Van: Maandag(x.Regel.Datum)))
      .Select(g =>
      {
        var eerste = g.First();
        var regels = g.Select(x => x.Regel).ToList();
        return new SelfbillKandidaatDto($"{g.Key.Ih}_{g.Key.Van:yyyy-MM-dd}", g.Key.Ih, eerste.Naam, eerste.Kvk, eerste.SbBtw, g.Key.Van,
          g.Key.Van.AddDays(6), Math.Round(regels.Sum(r => r.Bedrag), 2), regels);
      }).OrderBy(k => k.Naam, StringComparer.CurrentCultureIgnoreCase).ThenBy(k => k.Van).ToList();

    var ids = new List<Guid>();
    await using (var command = new NpgsqlCommand("select id from selfbills where tot >= @van and van <= @tot order by aangemaakt_op desc", connection))
    {
      Periode(command, van, tot);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) ids.Add(reader.GetGuid(0));
    }
    var selfbills = new List<SelfbillDto>();
    foreach (var id in ids)
      if (await LeesAsync(connection, null, id, branch, cancellationToken) is { } dto) selfbills.Add(dto);
    return new(kandidaten, selfbills);
  }

  private static SelfbillRegelDto LeesRegel(NpgsqlDataReader reader) =>
    new(reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1), Str(reader, 2), Str(reader, 3), Str(reader, 4), Str(reader, 5), reader.GetInt32(6),
      reader.GetInt32(7), reader.GetInt32(8), reader.GetDecimal(9), reader.GetDecimal(10), reader.GetDecimal(11), Str(reader, 12), reader.GetBoolean(13),
      reader.IsDBNull(18) ? null : reader.GetInt32(18));

  /// <summary>Een self-bill is zichtbaar als minstens één regel van een werkopdracht in de eigen vestiging komt (of zonder vestigingsfilter).</summary>
  private static async Task<SelfbillDto?> LeesAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid id, string? branch,
    CancellationToken cancellationToken)
  {
    SelfbillDto? kop = null;
    await using (var command = new NpgsqlCommand("""
      select s.id, s.nummer, s.inhuurmedewerker_id, s.naam, s.kvk, s.btw_nummer, ih.email, s.btw_regel, s.van, s.tot, s.sub, s.snel, s.korting_perc,
        s.termijn, s.status, s.verstuurd_op, s.akkoord_datum, s.akkoord_bewijs, s.aangemaakt_op, s.aangemaakt_door, s.version
      from selfbills s join inhuurmedewerkers ih on ih.id = s.inhuurmedewerker_id
      where s.id = @id and (@branch::text is null or exists (
        select 1 from selfbill_regels sr join urenstaat_regels r on r.id = sr.regel_id join werkopdrachten wo on wo.id = r.werkopdracht_id
        left join vestigingen v on v.id = wo.vestiging_id where sr.selfbill_id = s.id and v.naam = @branch::text))
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("id", id); Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken))
        kop = new(reader.GetGuid(0), reader.GetString(1), reader.GetGuid(2), reader.GetString(3), reader.GetString(4), Str(reader, 5), Str(reader, 6),
          reader.GetString(7), reader.GetFieldValue<DateOnly>(8), reader.GetFieldValue<DateOnly>(9), reader.GetDecimal(10), reader.GetBoolean(11),
          reader.GetDecimal(12), reader.GetInt32(13), reader.GetString(14), reader.IsDBNull(15) ? null : reader.GetFieldValue<DateTimeOffset>(15),
          reader.IsDBNull(16) ? null : reader.GetFieldValue<DateOnly>(16), Str(reader, 17), reader.GetFieldValue<DateTimeOffset>(18),
          reader.GetString(19), [], [], reader.GetInt64(20));
    }
    if (kop is null) return null;
    await using (var command = new NpgsqlCommand("""
      select regel_id, datum, werkopdracht_nummer, klant, werkbon_nummer, functie, minuten, betaal_min, reis_min, prijs, toeslag, bedrag, reden, aangepast, km
      from selfbill_regels where selfbill_id = @id order by datum, werkopdracht_nummer, werkbon_nummer, km nulls first
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("id", id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        kop.Regels.Add(new(reader.IsDBNull(0) ? null : reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1), Str(reader, 2), Str(reader, 3), Str(reader, 4),
          Str(reader, 5), reader.GetInt32(6), reader.GetInt32(7), reader.GetInt32(8), reader.GetDecimal(9), reader.GetDecimal(10), reader.GetDecimal(11),
          Str(reader, 12), reader.GetBoolean(13), reader.IsDBNull(14) ? null : reader.GetInt32(14)));
    }
    kop.Historie.AddRange(await HistorieAsync(connection, transaction, "selfbill_historie", "selfbill_id", id, cancellationToken));
    return kop;
  }

  public async Task<SelfbillDto?> DetailAsync(Guid id, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    return await LeesAsync(connection, null, id, branch, cancellationToken);
  }

  /// <summary>Self-bill maken voor één ZZP'er in één week; de gekozen regels mogen nog op geen andere actieve self-bill staan.</summary>
  public async Task<FacturatieResultaat<SelfbillDto>> MaakAsync(SelfbillMaakRequest request, string actorNaam, string? branch,
    CancellationToken cancellationToken)
  {
    if (request.RegelIds is not { Count: > 0 and <= 200 } || request.RegelIds.Distinct().Count() != request.RegelIds.Count)
      return new(FacturatieMutatie.Ongeldig, null);
    for (var poging = 0; ; poging++)
    {
      try { return await MaakPogingAsync(request, actorNaam, branch, cancellationToken); }
      catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.UniqueViolation && poging < 3)
      {
        if (error.ConstraintName == "ux_selfbill_regels_actief") return new(FacturatieMutatie.Conflict, null, "Deze uren staan al op een self-bill.");
        if (error.ConstraintName != "selfbills_nummer_key") throw;
      }
    }
  }

  private async Task<FacturatieResultaat<SelfbillDto>> MaakPogingAsync(SelfbillMaakRequest request, string actorNaam, string? branch,
    CancellationToken cancellationToken)
  {
    var van = Maandag(request.Van);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    string naam = "", sbBtw = "21"; string? kvk = null, btwNummer = null; var zzp = false; var gevonden = false;
    await using (var command = new NpgsqlCommand("select naam, kvk, btw_nummer, sb_btw, zzp from inhuurmedewerkers where id = @id", connection, transaction))
    {
      command.Parameters.AddWithValue("id", request.InhuurmedewerkerId);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken))
      {
        gevonden = true; naam = reader.GetString(0); kvk = Str(reader, 1); btwNummer = Str(reader, 2); sbBtw = reader.GetString(3); zzp = reader.GetBoolean(4);
      }
    }
    if (!gevonden) return new(FacturatieMutatie.NietGevonden, null);
    if (string.IsNullOrWhiteSpace(kvk)) return new(FacturatieMutatie.NietToegestaan, null, $"Vul eerst het KvK-nummer van {naam} in (Lijsten › Leveranciers).");
    if (!zzp) return new(FacturatieMutatie.NietToegestaan, null, $"{naam} staat niet als ZZP'er.");

    var regels = new List<SelfbillRegelDto>();
    await using (var command = new NpgsqlCommand($"""
      {KandidaatSelect}
      where r.id = any(@ids) and r.soort in ('uren', 'km') and r.contract = 'zzp' and r.inhuurmedewerker_id = @ih and r.datum between @van and @tot
        and (@branch::text is null or v.naam = @branch::text)
        and not exists (select 1 from selfbill_regels s where s.regel_id = r.id and s.actief)
      order by r.datum, r.volgorde
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("ids", request.RegelIds.ToArray());
      command.Parameters.AddWithValue("ih", request.InhuurmedewerkerId);
      Periode(command, van, van.AddDays(6)); Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) regels.Add(LeesRegel(reader));
    }
    if (regels.Count != request.RegelIds.Count) return new(FacturatieMutatie.Conflict, null, "Deze self-bill bestaat al of is niet meer nodig.");

    decimal korting = 2; int termijn = 30;
    await using (var command = new NpgsqlCommand("select vroeg_korting, sb_termijn from planning_instellingen order by id limit 1", connection, transaction))
    await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
      if (await reader.ReadAsync(cancellationToken)) { korting = reader.GetDecimal(0); termijn = reader.GetInt32(1); }

    var code = "Z" + request.InhuurmedewerkerId.ToString("N")[^4..].ToUpperInvariant();
    var prefix = $"SB-{DateTime.Now:yy}-{code}-";
    Guid id;
    await using (var command = new NpgsqlCommand("""
      insert into selfbills (nummer, inhuurmedewerker_id, naam, kvk, btw_nummer, btw_regel, van, tot, sub, korting_perc, termijn, aangemaakt_door)
      values (@prefix || lpad((coalesce((select max(nullif(split_part(nummer, '-', 4), '')::int) from selfbills where inhuurmedewerker_id = @ih), 0) + 1)::text, 3, '0'),
        @ih, @naam, @kvk, @btwnr, @btw, @van, @tot, @sub, @korting, @termijn, @door)
      returning id
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("prefix", prefix);
      command.Parameters.AddWithValue("ih", request.InhuurmedewerkerId);
      command.Parameters.AddWithValue("naam", naam);
      command.Parameters.AddWithValue("kvk", kvk!.Trim());
      VerkoopRepository.Nul(command.Parameters, "btwnr", NpgsqlDbType.Varchar, btwNummer);
      command.Parameters.AddWithValue("btw", sbBtw);
      command.Parameters.AddWithValue("van", van);
      command.Parameters.AddWithValue("tot", van.AddDays(6));
      command.Parameters.AddWithValue("sub", Math.Round(regels.Sum(r => r.Bedrag), 2));
      command.Parameters.AddWithValue("korting", korting);
      command.Parameters.AddWithValue("termijn", termijn);
      command.Parameters.AddWithValue("door", actorNaam);
      id = (Guid)(await command.ExecuteScalarAsync(cancellationToken))!;
    }
    foreach (var r in regels)
    {
      await using var insert = new NpgsqlCommand("""
        insert into selfbill_regels (selfbill_id, regel_id, datum, werkopdracht_nummer, klant, werkbon_nummer, functie, minuten, betaal_min, reis_min,
          prijs, toeslag, bedrag, reden, aangepast, km)
        values (@id, @regel, @datum, @wo, @klant, @bon, @functie, @min, @betaal, @reis, @prijs, @toeslag, @bedrag, @reden, @aangepast, @km)
        """, connection, transaction);
      var p = insert.Parameters;
      p.AddWithValue("id", id); p.AddWithValue("regel", r.RegelId!.Value); p.AddWithValue("datum", r.Datum);
      VerkoopRepository.Nul(p, "wo", NpgsqlDbType.Varchar, r.WerkopdrachtNummer); VerkoopRepository.Nul(p, "klant", NpgsqlDbType.Varchar, r.Klant);
      VerkoopRepository.Nul(p, "bon", NpgsqlDbType.Varchar, r.WerkbonNummer); VerkoopRepository.Nul(p, "functie", NpgsqlDbType.Varchar, r.Functie);
      p.AddWithValue("min", r.Minuten); p.AddWithValue("betaal", r.BetaalMin); p.AddWithValue("reis", r.ReisMin);
      p.AddWithValue("prijs", r.Prijs); p.AddWithValue("toeslag", r.Toeslag); p.AddWithValue("bedrag", r.Bedrag);
      VerkoopRepository.Nul(p, "reden", NpgsqlDbType.Varchar, r.Reden); p.AddWithValue("aangepast", r.Aangepast);
      VerkoopRepository.Nul(p, "km", NpgsqlDbType.Integer, r.Km);
      await insert.ExecuteNonQueryAsync(cancellationToken);
    }
    await Sql(connection, transaction, "insert into selfbill_historie (selfbill_id, wat, door) values (@id, 'Aangemaakt', @door)", cancellationToken,
      ("id", id), ("door", actorNaam));
    var dto = await LeesAsync(connection, transaction, id, null, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(FacturatieMutatie.Ok, dto);
  }

  public Task<FacturatieResultaat<SelfbillDto>> VerstuurdAsync(Guid id, long version, string actorNaam, string? branch, CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, status) =>
    {
      if (status is not ("klaar" or "verstuurd")) return (FacturatieMutatie.NietToegestaan, "Deze self-bill kan niet meer verstuurd worden.");
      await Sql(connection, transaction, "update selfbills set status = 'verstuurd', verstuurd_op = coalesce(verstuurd_op, now()) where id = @id",
        cancellationToken, ("id", id));
      return (FacturatieMutatie.Ok, status == "klaar" ? "Verstuurd per mail" : "Opnieuw gemaild");
    });

  public Task<FacturatieResultaat<SelfbillDto>> AkkoordAsync(Guid id, long version, SelfbillAkkoordRequest request, string actorNaam, string? branch,
    CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, status) =>
    {
      if ((request.Bewijs?.Length ?? 0) > 500) return (FacturatieMutatie.Ongeldig, null);
      if (status is not ("klaar" or "verstuurd")) return (FacturatieMutatie.NietToegestaan, "Het akkoord is al vastgelegd of de self-bill is ingetrokken.");
      await Sql(connection, transaction, """
        update selfbills s set status = 'akkoord', snel = @snel, akkoord_datum = @datum, akkoord_bewijs = @bewijs, akkoord_door = @door, akkoord_op = now(),
          korting_perc = case when @snel then i.vroeg_korting else s.korting_perc end,
          termijn = case when @snel then i.vroeg_dagen else s.termijn end
        from (select vroeg_korting, vroeg_dagen from planning_instellingen order by id limit 1) i
        where s.id = @id
        """, cancellationToken, ("id", id), ("snel", request.Snel), ("datum", request.Datum),
        ("bewijs", (object?)NullIfEmpty(request.Bewijs) ?? DBNull.Value), ("door", actorNaam));
      return (FacturatieMutatie.Ok, "Akkoord" + (request.Snel ? " · snelle betaling" : ""));
    });

  public Task<FacturatieResultaat<SelfbillDto>> IntrekkenAsync(Guid id, long version, string actorNaam, string? branch, CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, status) =>
    {
      if (status is not ("klaar" or "verstuurd")) return (FacturatieMutatie.NietToegestaan, "Na akkoord kan de self-bill niet meer worden ingetrokken.");
      await Sql(connection, transaction, """
        update selfbills set status = 'vervallen' where id = @id;
        update selfbill_regels set actief = false where selfbill_id = @id;
        """, cancellationToken, ("id", id));
      return (FacturatieMutatie.Ok, "Ingetrokken");
    });

  private async Task<FacturatieResultaat<SelfbillDto>> MuteerAsync(Guid id, long version, string? branch, string actorNaam,
    CancellationToken cancellationToken, Func<NpgsqlConnection, NpgsqlTransaction, string, Task<(FacturatieMutatie Status, string? Wat)>> wijzig)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    if (await LeesAsync(connection, null, id, branch, cancellationToken) is null) return new(FacturatieMutatie.NietGevonden, null);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    string? status;
    await using (var command = new NpgsqlCommand("update selfbills set version = version + 1 where id = @id and version = @version returning status",
      connection, transaction))
    {
      command.Parameters.AddWithValue("id", id); command.Parameters.AddWithValue("version", version);
      status = await command.ExecuteScalarAsync(cancellationToken) as string;
    }
    if (status is null) { await transaction.RollbackAsync(cancellationToken); return new(FacturatieMutatie.Conflict, null); }
    var (uitslag, wat) = await wijzig(connection, transaction, status);
    if (uitslag != FacturatieMutatie.Ok) { await transaction.RollbackAsync(cancellationToken); return new(uitslag, null, wat); }
    if (wat is not null)
      await Sql(connection, transaction, "insert into selfbill_historie (selfbill_id, wat, door) values (@id, @wat, @door)", cancellationToken,
        ("id", id), ("wat", wat), ("door", actorNaam));
    var dto = await LeesAsync(connection, transaction, id, null, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(FacturatieMutatie.Ok, dto, wat);
  }

  /* ---------- ZZP-stamgegevens op inhuurmedewerkers ---------- */

  public async Task<InhuurZzpDto?> ZzpAsync(Guid id, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    return await ZzpAsync(connection, null, id, cancellationToken);
  }

  private static async Task<InhuurZzpDto?> ZzpAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid id, CancellationToken cancellationToken)
  {
    InhuurZzpDto? dto = null;
    await using (var command = new NpgsqlCommand("select naam, zzp, kvk, btw_nummer, sb_btw, version, km_tarief from inhuurmedewerkers where id = @id", connection, transaction))
    {
      command.Parameters.AddWithValue("id", id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken))
        dto = new(id, reader.GetString(0), reader.GetBoolean(1), Str(reader, 2), Str(reader, 3), reader.GetString(4), [], reader.GetInt64(5),
          reader.IsDBNull(6) ? null : reader.GetDecimal(6));
    }
    if (dto is null) return null;
    // Lijsten › Leveranciers toont en bewerkt het basistarief (100%); de tarieven voor 130/150/200% blijven daarbuiten bewaard.
    await using (var command = new NpgsqlCommand("select functie_id, prijs from inhuurmedewerker_tarieven where inhuurmedewerker_id = @id and percentage = 100 order by functie_id",
      connection, transaction))
    {
      command.Parameters.AddWithValue("id", id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) dto.Tarieven.Add(new(reader.GetInt32(0), reader.GetDecimal(1)));
    }
    return dto;
  }

  public static bool GeldigZzp(InhuurZzpWriteRequest request) =>
    (request.Kvk?.Trim().Length ?? 0) <= 20 && (request.BtwNummer?.Trim().Length ?? 0) <= 30 && (request.SbBtw is null or "21" or "verlegd" or "geen") &&
    request.Tarieven is not { Count: > 100 } && request.Tarieven?.All(t => t.Prijs is >= 0 and <= 1000) != false &&
    request.KmTarief is null or (>= 0 and <= 10) &&
    request.Tarieven?.GroupBy(t => t.FunctieId).All(g => g.Count() == 1) != false &&
    (!request.Zzp || !string.IsNullOrWhiteSpace(request.Kvk));

  /// <summary>KvK, btw en tarieven samen met de versie van de inhuurmedewerker (één aggregaat).</summary>
  public async Task<FacturatieResultaat<InhuurZzpDto>> SaveZzpAsync(Guid id, long version, InhuurZzpWriteRequest request, CancellationToken cancellationToken)
  {
    if (!GeldigZzp(request)) return new(FacturatieMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using (var command = new NpgsqlCommand("""
      update inhuurmedewerkers set zzp = @zzp, kvk = @kvk, btw_nummer = @btw, sb_btw = @sb, km_tarief = @km, version = version + 1,
        contract_type = case when @zzp then 'zzp' when contract_type = 'zzp' then 'extern' else contract_type end
      where id = @id and version = @version
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("id", id); command.Parameters.AddWithValue("version", version);
      command.Parameters.AddWithValue("zzp", request.Zzp); command.Parameters.AddWithValue("sb", request.SbBtw ?? "21");
      VerkoopRepository.Nul(command.Parameters, "kvk", NpgsqlDbType.Varchar, NullIfEmpty(request.Kvk));
      VerkoopRepository.Nul(command.Parameters, "btw", NpgsqlDbType.Varchar, NullIfEmpty(request.BtwNummer));
      VerkoopRepository.Nul(command.Parameters, "km", NpgsqlDbType.Numeric, request.KmTarief);
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0)
      {
        await transaction.RollbackAsync(cancellationToken);
        return await ZzpAsync(id, cancellationToken) is null ? new(FacturatieMutatie.NietGevonden, null) : new(FacturatieMutatie.Conflict, null);
      }
    }
    if (request.Tarieven is not null)
    {
      // Alleen het 100%-tarief vervangen; 130/150/200% blijven staan, behalve bij een functie die uit de lijst is gehaald.
      await using (var wis = new NpgsqlCommand("""
        delete from inhuurmedewerker_tarieven
        where inhuurmedewerker_id = @id and (percentage = 100 or functie_id <> all(@functies))
        """, connection, transaction))
      {
        wis.Parameters.AddWithValue("id", id);
        wis.Parameters.Add(new NpgsqlParameter("functies", NpgsqlDbType.Array | NpgsqlDbType.Integer)
          { Value = request.Tarieven.Select(t => t.FunctieId).ToArray() });
        await wis.ExecuteNonQueryAsync(cancellationToken);
      }
      foreach (var tarief in request.Tarieven)
      {
        await using var insert = new NpgsqlCommand("""
          insert into inhuurmedewerker_tarieven (inhuurmedewerker_id, functie_id, percentage, prijs)
          select @id, @functie, 100, @prijs where exists (select 1 from functies where id = @functie)
          """, connection, transaction);
        insert.Parameters.AddWithValue("id", id); insert.Parameters.AddWithValue("functie", tarief.FunctieId); insert.Parameters.AddWithValue("prijs", tarief.Prijs);
        if (await insert.ExecuteNonQueryAsync(cancellationToken) == 0) { await transaction.RollbackAsync(cancellationToken); return new(FacturatieMutatie.Ongeldig, null); }
      }
    }
    var dto = await ZzpAsync(connection, transaction, id, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(FacturatieMutatie.Ok, dto);
  }
}
