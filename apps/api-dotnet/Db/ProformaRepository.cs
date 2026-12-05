using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public enum FacturatieMutatie { Ok, NietGevonden, Conflict, Ongeldig, NietToegestaan, Dubbel }

public sealed record FacturatieResultaat<T>(FacturatieMutatie Status, T? Waarde, string? Melding = null);

/// <summary>
/// Werkbonnen › Proforma &amp; factuur. Een proforma is één aggregaat met één versie: kop, verdeling over ordernummers,
/// btw-keuzes en facturen per ordernummer. Elke wijziging controleert de versie in het update-predicaat en hoogt hem op.
/// </summary>
public sealed class ProformaRepository(NpgsqlDataSource dataSource)
{
  private const string DagSelect = """
    select u.werkopdracht_id, u.datum, wo.nummer,
      (select string_agg(o.nummer, '; ' order by o.sorteervolgorde) from werkopdracht_ordernummers o where o.werkopdracht_id = wo.id),
      coalesce(nullif(wo.korte_werkomschrijving, ''), wo.omschrijving),
      nullif(concat_ws(', ', nullif(wo.werkadres, ''), nullif(wo.werk_plaats, '')), ''), coalesce(u.tot_verkoop, 0)
    """;

  /* ---------- lezen ---------- */

  public async Task<ProformaOverzichtDto> OverzichtAsync(DateOnly van, DateOnly tot, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    var dagen = await DagenAsync(connection, null, """
      join klanten kl on kl.id = wo.klant_id
      where u.status = 'goedgekeurd' and coalesce(u.regie, true) and u.datum between @van and @tot
        and (u.proforma_id is null or exists (select 1 from proformas p where p.id = u.proforma_id and p.status = 'vervallen'))
        and (@branch::text is null or v.naam = @branch::text)
      """, command => { Periode(command, van, tot); Branch(command, branch); }, cancellationToken, metKlant: true);

    var kandidaten = dagen.GroupBy(d =>
      {
        var ma = Maandag(d.Dag.Datum);
        return (d.KlantId, Van: d.PerDag ? d.Dag.Datum : ma, Tot: d.PerDag ? d.Dag.Datum : ma.AddDays(6), d.PerDag);
      })
      .Select(g =>
      {
        var eerste = g.First();
        var lijst = g.Select(x => x.Dag).OrderBy(x => x.Datum).ThenBy(x => x.WerkopdrachtNummer, StringComparer.Ordinal).ToList();
        return new ProformaKandidaatDto($"{g.Key.KlantId}_{(g.Key.PerDag ? "d" : "w")}{g.Key.Van:yyyy-MM-dd}", g.Key.KlantId, eerste.Klant,
          eerste.Debiteur, g.Key.Van, g.Key.Tot, g.Key.PerDag, eerste.BtwVerlegd, eerste.GPerc, Math.Round(lijst.Sum(x => x.TotVerkoop), 2), lijst);
      })
      .OrderBy(k => k.Klant, StringComparer.CurrentCultureIgnoreCase).ThenBy(k => k.Van).ToList();

    var proformas = new List<ProformaLijstDto>();
    await using (var command = new NpgsqlCommand("""
      select p.id, p.nummer, p.klant_id, kl.bedrijfsnaam, p.van, p.tot, p.totaal, p.status, p.akkoord_naam, p.akkoord_datum, p.akkoord_intern_nr,
        (select count(*)::int from orderfacturen f where f.proforma_id = p.id and f.status <> 'vervallen'),
        (select count(*)::int from orderfacturen f where f.proforma_id = p.id and f.status = 'gefactureerd'), p.version
      from proformas p join klanten kl on kl.id = p.klant_id
      where p.tot >= @van and p.van <= @tot and (@branch::text is null or p.vestiging is null or p.vestiging = @branch::text)
      order by p.aangemaakt_op desc
      """, connection))
    {
      Periode(command, van, tot); Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        proformas.Add(new(reader.GetGuid(0), reader.GetString(1), reader.GetInt32(2), reader.GetString(3), reader.GetFieldValue<DateOnly>(4),
          reader.GetFieldValue<DateOnly>(5), reader.GetDecimal(6), reader.GetString(7), Str(reader, 8),
          reader.IsDBNull(9) ? null : reader.GetFieldValue<DateOnly>(9), Str(reader, 10), reader.GetInt32(11), reader.GetInt32(12), reader.GetInt64(13)));
    }

    var open = new List<ProformaOpenDagDto>();
    await using (var command = new NpgsqlCommand("""
      select distinct wo.id, coalesce(i.datum, k.datum) as dag, wo.nummer
      from klussen k join werkopdrachten wo on wo.id = k.werkopdracht_id left join vestigingen v on v.id = wo.vestiging_id
      join inzet i on i.klus_id = k.id and i.actief
      left join urenstaten u on u.werkopdracht_id = wo.id and u.datum = coalesce(i.datum, k.datum)
      where wo.soort = 'regie' and not wo.geannuleerd and not wo.is_optie and coalesce(i.datum, k.datum) between @van and least(@tot, current_date)
        and (u.status is null or u.status = 'open') and (@branch::text is null or v.naam = @branch::text)
      order by dag, wo.nummer limit 200
      """, connection))
    {
      Periode(command, van, tot); Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        open.Add(new(reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1), Str(reader, 2)));
    }
    return new(kandidaten, proformas, open);
  }

  public async Task<ProformaDetailDto?> DetailAsync(Guid id, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    return await DetailAsync(connection, null, id, branch, cancellationToken);
  }

  private static async Task<ProformaDetailDto?> DetailAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid id, string? branch,
    CancellationToken cancellationToken)
  {
    ProformaKlantDto? klant = null;
    (string Nummer, DateOnly Van, DateOnly Tot, decimal Totaal, bool Verlegd, decimal GPerc, string Status, DateTimeOffset? VerstuurdOp,
      string? Aan, ProformaAkkoordDto? Akkoord, DateTimeOffset Op, string Door, long Version) kop;
    await using (var command = new NpgsqlCommand("""
      select p.nummer, p.van, p.tot, p.totaal, p.btw_verlegd, p.g_perc, p.status, p.verstuurd_op, p.verstuurd_aan,
        p.akkoord_naam, p.akkoord_datum, p.akkoord_intern_nr, p.akkoord_bewijs, p.akkoord_door, p.akkoord_op, p.aangemaakt_op, p.aangemaakt_door,
        p.version, kl.id, kl.bedrijfsnaam, kl.debiteurnummer, kl.btw_nummer,
        nullif(concat_ws(', ', nullif(trim(concat_ws(' ', kl.straat, concat(kl.huisnummer, kl.toevoeging))), ''),
          nullif(trim(concat_ws(' ', kl.postcode, kl.plaats)), '')), ''),
        kl.factuur_email, coalesce((select c.email from klant_contactpersonen c where c.klant_id = kl.id and c.is_standaard_besteller limit 1), kl.email_algemeen),
        kl.mandagenregister_meesturen
      from proformas p join klanten kl on kl.id = p.klant_id
      where p.id = @id and (@branch::text is null or p.vestiging is null or p.vestiging = @branch::text)
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("id", id); Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      if (!await reader.ReadAsync(cancellationToken)) return null;
      var akkoord = reader.IsDBNull(9) ? null : new ProformaAkkoordDto(reader.GetString(9), reader.GetFieldValue<DateOnly>(10), Str(reader, 11),
        Str(reader, 12), Str(reader, 13) ?? "", reader.IsDBNull(14) ? DateTimeOffset.MinValue : reader.GetFieldValue<DateTimeOffset>(14));
      kop = (reader.GetString(0), reader.GetFieldValue<DateOnly>(1), reader.GetFieldValue<DateOnly>(2), reader.GetDecimal(3), reader.GetBoolean(4),
        reader.GetDecimal(5), reader.GetString(6), reader.IsDBNull(7) ? null : reader.GetFieldValue<DateTimeOffset>(7), Str(reader, 8), akkoord,
        reader.GetFieldValue<DateTimeOffset>(15), reader.GetString(16), reader.GetInt64(17));
      klant = new(reader.GetInt32(18), reader.GetString(19), Str(reader, 20), Str(reader, 21), Str(reader, 22), Str(reader, 23), Str(reader, 24),
        reader.GetBoolean(25), []);
    }
    await using (var command = new NpgsqlCommand("select naam from klant_contactpersonen where klant_id = @k order by naam", connection, transaction))
    {
      command.Parameters.AddWithValue("k", klant.Id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) klant.Contacten.Add(reader.GetString(0));
    }
    var dagen = (await DagenAsync(connection, transaction, "where u.proforma_id = @pid", command => command.Parameters.AddWithValue("pid", id),
      cancellationToken)).Select(x => x.Dag).ToList();

    var verdeling = new List<ProformaVerdelingDto>();
    await using (var command = new NpgsqlCommand(
      "select regel_id, deel, ordernummer, aantal from proforma_verdeling where proforma_id = @pid order by regel_id, deel", connection, transaction))
    {
      command.Parameters.AddWithValue("pid", id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        verdeling.Add(new(reader.GetGuid(0), reader.GetInt32(1), reader.GetString(2), reader.IsDBNull(3) ? null : reader.GetDecimal(3)));
    }
    var btw = new List<ProformaBtwDto>();
    await using (var command = new NpgsqlCommand("select regel_id, btw from proforma_regel_btw where proforma_id = @pid", connection, transaction))
    {
      command.Parameters.AddWithValue("pid", id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) btw.Add(new(reader.GetGuid(0), reader.GetString(1)));
    }
    var facturen = new List<OrderfactuurDto>();
    await using (var command = new NpgsqlCommand("""
      select id, ordernummer, intern_nr, totaal, status, factuurnr, gefactureerd_op, projectleider from orderfacturen
      where proforma_id = @pid and status <> 'vervallen' order by ordernummer
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("pid", id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        facturen.Add(new(reader.GetGuid(0), reader.GetString(1), Str(reader, 2), reader.GetDecimal(3), reader.GetString(4), Str(reader, 5),
          reader.IsDBNull(6) ? null : reader.GetFieldValue<DateTimeOffset>(6), [], Str(reader, 7)));
    }
    if (facturen.Count > 0)
    {
      await using var command = new NpgsqlCommand("""
        select r.orderfactuur_id, r.datum, r.werkopdracht_nummer, r.omschrijving, r.werkbon_nummer, r.aantal, r.eenheid, r.prijs, r.bedrag, r.btw, r.gedeeld
        from orderfactuur_regels r where r.orderfactuur_id = any(@ids) order by r.volgorde
        """, connection, transaction);
      command.Parameters.AddWithValue("ids", facturen.Select(f => f.Id).ToArray());
      var perId = facturen.ToDictionary(f => f.Id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        perId[reader.GetGuid(0)].Regels.Add(new(reader.GetFieldValue<DateOnly>(1), Str(reader, 2), reader.GetString(3), Str(reader, 4),
          reader.GetDecimal(5), Str(reader, 6), reader.GetDecimal(7), reader.GetDecimal(8), reader.GetString(9), reader.GetBoolean(10)));
    }
    var historie = await HistorieAsync(connection, transaction, "proforma_historie", "proforma_id", id, cancellationToken);
    // keuzes: de actieve ordernummers van de klant (Lijsten › Ordernummers; nummers uit werkopdrachten staan daar vanzelf in)
    var ordernummerInfo = new List<ProformaOrdernummerDto>();
    await using (var command = new NpgsqlCommand("""
      select nummer, projectleider, intern_nr from klant_ordernummers where klant_id = @k and actief order by nummer
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("k", klant.Id);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) ordernummerInfo.Add(new(reader.GetString(0), Str(reader, 1), Str(reader, 2)));
    }
    var ordernummers = ordernummerInfo.Select(o => o.Nummer).ToList();
    var kvk = new List<ProformaKvkDto>();
    var ihIds = dagen.SelectMany(d => d.Regels).Where(r => r.InhuurmedewerkerId is not null).Select(r => r.InhuurmedewerkerId!.Value).Distinct().ToArray();
    if (ihIds.Length > 0)
    {
      await using var command = new NpgsqlCommand("select id, kvk from inhuurmedewerkers where id = any(@ids)", connection, transaction);
      command.Parameters.AddWithValue("ids", ihIds);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) kvk.Add(new(reader.GetGuid(0), Str(reader, 1)));
    }
    return new(id, kop.Nummer, klant, kop.Van, kop.Tot, kop.Totaal, kop.Verlegd, kop.GPerc, kop.Status, kop.VerstuurdOp, kop.Aan, kop.Akkoord,
      kop.Op, kop.Door, dagen, verdeling, btw, facturen, historie, ordernummers, kvk, kop.Version, ordernummerInfo);
  }

  private sealed record DagMetKlant(ProformaDagDto Dag, int KlantId, string Klant, string? Debiteur, bool BtwVerlegd, decimal GPerc, bool PerDag);

  private static async Task<List<DagMetKlant>> DagenAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string filter,
    Action<NpgsqlCommand> parameters, CancellationToken cancellationToken, bool metKlant = false)
  {
    var dagen = new List<DagMetKlant>();
    var klantKolommen = metKlant
      ? ", kl.id, kl.bedrijfsnaam, kl.debiteurnummer, kl.btw_verlegd, coalesce(kl.g_rekening_percentage, 0), lower(coalesce(kl.factureren_per, '')) like '%dag%'"
      : "";
    await using (var command = new NpgsqlCommand($"""
      {DagSelect}{klantKolommen}
      from urenstaten u join werkopdrachten wo on wo.id = u.werkopdracht_id left join vestigingen v on v.id = wo.vestiging_id
      {filter}
      order by u.datum, wo.nummer
      """, connection, transaction))
    {
      parameters(command);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
      {
        var dag = new ProformaDagDto(reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1), Str(reader, 2), Str(reader, 3), Str(reader, 4), Str(reader, 5),
          reader.GetDecimal(6), []);
        dagen.Add(metKlant
          ? new(dag, reader.GetInt32(7), reader.GetString(8), Str(reader, 9), reader.GetBoolean(10), reader.GetDecimal(11), reader.GetBoolean(12))
          : new(dag, 0, "", null, false, 0, false));
      }
    }
    if (dagen.Count == 0) return dagen;
    var perDag = dagen.ToDictionary(d => (d.Dag.WerkopdrachtId, d.Dag.Datum));
    await using (var command = new NpgsqlCommand($"""
      select r.werkopdracht_id, r.datum, {VerkoopRepository.RegelKolommen}
      from urenstaat_regels r
      where (r.werkopdracht_id, r.datum) in (select x.wo, x.d from unnest(@wos, @ds) as x(wo, d))
      order by r.volgorde
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("wos", dagen.Select(d => d.Dag.WerkopdrachtId).ToArray());
      command.Parameters.Add(new NpgsqlParameter("ds", NpgsqlDbType.Array | NpgsqlDbType.Date) { Value = dagen.Select(d => d.Dag.Datum).ToArray() });
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken))
        if (perDag.TryGetValue((reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1)), out var dag)) dag.Dag.Regels.Add(VerkoopRepository.LeesRegel(reader, 2));
    }
    return dagen;
  }

  /* ---------- schrijven ---------- */

  /// <summary>Proforma maken van goedgekeurde regiedagen van één klant; de dagen krijgen de proforma (versie +1).</summary>
  public async Task<FacturatieResultaat<ProformaDetailDto>> MaakAsync(ProformaMaakRequest request, string actorNaam, string? branch,
    CancellationToken cancellationToken)
  {
    if (request.Dagen is not { Count: > 0 and <= 400 } || request.Tot < request.Van || request.Tot.DayNumber - request.Van.DayNumber > 31 ||
        request.Dagen.Any(d => d.Datum < request.Van || d.Datum > request.Tot)) return new(FacturatieMutatie.Ongeldig, null);
    for (var poging = 0; ; poging++)
    {
      try { return await MaakPogingAsync(request, actorNaam, branch, cancellationToken); }
      catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.UniqueViolation && error.ConstraintName == "proformas_nummer_key" && poging < 3) { }
    }
  }

  private async Task<FacturatieResultaat<ProformaDetailDto>> MaakPogingAsync(ProformaMaakRequest request, string actorNaam, string? branch,
    CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    var wos = request.Dagen.Select(d => d.WerkopdrachtId).ToArray();
    var ds = request.Dagen.Select(d => d.Datum).ToArray();
    decimal totaal = 0; string? vestiging = null; var gevonden = 0;
    await using (var command = new NpgsqlCommand("""
      select u.tot_verkoop, v.naam
      from urenstaten u join werkopdrachten wo on wo.id = u.werkopdracht_id left join vestigingen v on v.id = wo.vestiging_id
      where (u.werkopdracht_id, u.datum) in (select x.wo, x.d from unnest(@wos, @ds) as x(wo, d))
        and u.status = 'goedgekeurd' and coalesce(u.regie, true) and wo.klant_id = @klant
        and (u.proforma_id is null or exists (select 1 from proformas p where p.id = u.proforma_id and p.status = 'vervallen'))
        and (@branch::text is null or v.naam = @branch::text)
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("wos", wos);
      command.Parameters.Add(new NpgsqlParameter("ds", NpgsqlDbType.Array | NpgsqlDbType.Date) { Value = ds });
      command.Parameters.AddWithValue("klant", request.KlantId);
      Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) { gevonden++; totaal += reader.IsDBNull(0) ? 0 : reader.GetDecimal(0); vestiging ??= Str(reader, 1); }
    }
    if (gevonden != request.Dagen.Distinct().Count()) return new(FacturatieMutatie.Conflict, null, "Een of meer dagen staan al op een proforma of zijn heropend.");

    var jaar = DateTime.Now.ToString("yy");
    Guid id;
    await using (var command = new NpgsqlCommand("""
      insert into proformas (nummer, klant_id, van, tot, totaal, btw_verlegd, g_perc, vestiging, aangemaakt_door)
      select 'PF-' || @jaar || '-' || lpad((coalesce((select max(nullif(split_part(nummer, '-', 3), '')::int) from proformas
          where nummer like 'PF-' || @jaar || '-%'), 0) + 1)::text, 4, '0'),
        kl.id, @van, @tot, @totaal, kl.btw_verlegd, coalesce(kl.g_rekening_percentage, 0), @vestiging, @door
      from klanten kl where kl.id = @klant
      returning id
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("jaar", jaar);
      command.Parameters.AddWithValue("van", request.Van);
      command.Parameters.AddWithValue("tot", request.Tot);
      command.Parameters.AddWithValue("totaal", Math.Round(totaal, 2));
      command.Parameters.AddWithValue("klant", request.KlantId);
      command.Parameters.AddWithValue("door", actorNaam);
      VerkoopRepository.Nul(command.Parameters, "vestiging", NpgsqlDbType.Varchar, vestiging);
      if (await command.ExecuteScalarAsync(cancellationToken) is not Guid nieuw) return new(FacturatieMutatie.NietGevonden, null);
      id = nieuw;
    }
    await using (var command = new NpgsqlCommand("""
      update urenstaten set proforma_id = @id, version = version + 1, gewijzigd_op = now()
      where (werkopdracht_id, datum) in (select x.wo, x.d from unnest(@wos, @ds) as x(wo, d));
      insert into proforma_historie (proforma_id, wat, door) values (@id, 'Aangemaakt', @door);
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("id", id);
      command.Parameters.AddWithValue("wos", wos);
      command.Parameters.Add(new NpgsqlParameter("ds", NpgsqlDbType.Array | NpgsqlDbType.Date) { Value = ds });
      command.Parameters.AddWithValue("door", actorNaam);
      await command.ExecuteNonQueryAsync(cancellationToken);
    }
    var dto = await DetailAsync(connection, transaction, id, null, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(FacturatieMutatie.Ok, dto);
  }

  public Task<FacturatieResultaat<ProformaDetailDto>> VerstuurdAsync(Guid id, long version, ProformaVerstuurdRequest request, string actorNaam,
    string? branch, CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, p) =>
    {
      if (p.Status is not ("klaar" or "verstuurd")) return (FacturatieMutatie.NietToegestaan, "Deze proforma kan niet meer verstuurd worden.");
      if ((request.Aan?.Length ?? 0) > 255) return (FacturatieMutatie.Ongeldig, null);
      await Sql(connection, transaction, """
        update proformas set status = 'verstuurd', verstuurd_op = coalesce(verstuurd_op, now()), verstuurd_aan = coalesce(@aan::varchar, verstuurd_aan)
        where id = @id
        """, cancellationToken, ("id", id), ("aan", (object?)NullIfEmpty(request.Aan) ?? DBNull.Value));
      return (FacturatieMutatie.Ok, p.Status == "klaar" ? "Verstuurd per mail" : "Opnieuw gemaild");
    });

  public Task<FacturatieResultaat<ProformaDetailDto>> AkkoordAsync(Guid id, long version, ProformaAkkoordRequest request, string actorNaam,
    string? branch, CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, p) =>
    {
      var naam = request.Naam?.Trim();
      if (string.IsNullOrEmpty(naam) || naam.Length > 255 || (request.InternNr?.Length ?? 0) > 100 || (request.Bewijs?.Length ?? 0) > 500)
        return (FacturatieMutatie.Ongeldig, "Vul de naam en de datum van het akkoord in.");
      if (p.Status is not ("klaar" or "verstuurd")) return (FacturatieMutatie.NietToegestaan, "Het akkoord is al vastgelegd of de proforma is ingetrokken.");
      await Sql(connection, transaction, """
        update proformas set status = 'akkoord', akkoord_naam = @naam, akkoord_datum = @datum, akkoord_intern_nr = @intern, akkoord_bewijs = @bewijs,
          akkoord_door = @door, akkoord_op = now()
        where id = @id
        """, cancellationToken, ("id", id), ("naam", naam), ("datum", request.Datum),
        ("intern", (object?)NullIfEmpty(request.InternNr) ?? DBNull.Value), ("bewijs", (object?)NullIfEmpty(request.Bewijs) ?? DBNull.Value),
        ("door", actorNaam));
      return (FacturatieMutatie.Ok, "Akkoord " + naam);
    });

  public Task<FacturatieResultaat<ProformaDetailDto>> IntrekkenAsync(Guid id, long version, string actorNaam, string? branch,
    CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, p) =>
    {
      if (p.Status is not ("klaar" or "verstuurd") || p.Facturen > 0) return (FacturatieMutatie.NietToegestaan, "Na akkoord kan de proforma niet meer worden ingetrokken.");
      await Sql(connection, transaction, """
        update proformas set status = 'vervallen' where id = @id;
        update urenstaten set proforma_id = null, version = version + 1, gewijzigd_op = now() where proforma_id = @id;
        """, cancellationToken, ("id", id));
      return (FacturatieMutatie.Ok, "Ingetrokken");
    });

  /// <summary>Verdeling over ordernummers en btw-keuzes in één keer vervangen (alleen zolang er geen facturen klaarstaan).</summary>
  public Task<FacturatieResultaat<ProformaDetailDto>> VerdelingAsync(Guid id, long version, ProformaVerdelingRequest request, string actorNaam,
    string? branch, CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, p) =>
    {
      if (p.Status is "vervallen" or "gefactureerd" || p.Facturen > 0) return (FacturatieMutatie.NietToegestaan, "Er staan al facturen klaar: zet ze eerst terug.");
      if (request.Regels is null || request.Regels.Count > 2000 || request.Regels.Any(r => r.Btw is not (null or "verlegd" or "21") ||
          (r.Delen?.Count ?? 0) > 50 || r.Delen?.Any(d => (d.Ordernummer?.Length ?? 0) > 100 || d.Aantal is < 0 or > 100_000) == true))
        return (FacturatieMutatie.Ongeldig, null);
      var eigen = new HashSet<Guid>();
      await using (var command = new NpgsqlCommand("""
        select r.id from urenstaat_regels r join urenstaten u on u.werkopdracht_id = r.werkopdracht_id and u.datum = r.datum where u.proforma_id = @id
        """, connection, transaction))
      {
        command.Parameters.AddWithValue("id", id);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken)) eigen.Add(reader.GetGuid(0));
      }
      if (request.Regels.Any(r => !eigen.Contains(r.RegelId))) return (FacturatieMutatie.Ongeldig, "Onbekende regel.");
      await Sql(connection, transaction, "delete from proforma_verdeling where proforma_id = @id; delete from proforma_regel_btw where proforma_id = @id;",
        cancellationToken, ("id", id));
      foreach (var regel in request.Regels)
      {
        var deel = 0;
        foreach (var d in regel.Delen ?? [])
          await Sql(connection, transaction, """
            insert into proforma_verdeling (proforma_id, regel_id, deel, ordernummer, aantal) values (@id, @regel, @deel, @order, @aantal)
            """, cancellationToken, ("id", id), ("regel", regel.RegelId), ("deel", deel++), ("order", (d.Ordernummer ?? "").Trim()),
            ("aantal", deel == 1 ? DBNull.Value : (object?)d.Aantal ?? 0m));
        if (regel.Btw is not null)
          await Sql(connection, transaction, "insert into proforma_regel_btw (proforma_id, regel_id, btw) values (@id, @regel, @btw)",
            cancellationToken, ("id", id), ("regel", regel.RegelId), ("btw", regel.Btw));
      }
      return (FacturatieMutatie.Ok, null);
    });

  /// <summary>Facturen per ordernummer klaarzetten: na akkoord en als alles verdeeld is. Bedragen tellen op tot de proforma.</summary>
  public Task<FacturatieResultaat<ProformaDetailDto>> FacturenAsync(Guid id, long version, string actorNaam, string? branch,
    CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, p) =>
    {
      if (p.Status != "akkoord") return (FacturatieMutatie.NietToegestaan, "Eerst het akkoord van de klant registreren.");
      if (p.Facturen > 0) return (FacturatieMutatie.NietToegestaan, "De facturen staan al klaar.");
      var detail = (await DetailAsync(connection, transaction, id, null, cancellationToken))!;
      var lijnen = ProformaVerdeler.Lijnen(detail.Dagen, detail.BtwVerlegd, detail.Btw.ToDictionary(b => b.RegelId, b => b.Btw));
      var verdeling = detail.Verdeling.GroupBy(v => v.RegelId).ToDictionary(g => g.Key, g => g.ToList());
      var fout = ProformaVerdeler.Controle(lijnen, verdeling);
      if (fout.Count > 0) return (FacturatieMutatie.NietToegestaan, "Eerst alles verdelen: " + string.Join("; ", fout.Take(3)));
      foreach (var groep in ProformaVerdeler.PerOrder(lijnen, verdeling))
      {
        Guid factuurId;
        await using (var insert = new NpgsqlCommand("""
          insert into orderfacturen (proforma_id, ordernummer, intern_nr, projectleider, totaal, aangemaakt_door)
          select @id, @order, coalesce(ko.intern_nr, @intern), ko.projectleider, @totaal, @door
          from (select 1) x left join klant_ordernummers ko on ko.klant_id = @klant and lower(btrim(ko.nummer)) = lower(btrim(@order))
          returning id
          """, connection, transaction))
        {
          insert.Parameters.AddWithValue("id", id);
          insert.Parameters.AddWithValue("order", groep.Ordernummer);
          insert.Parameters.AddWithValue("klant", detail.Klant.Id);
          VerkoopRepository.Nul(insert.Parameters, "intern", NpgsqlDbType.Varchar, detail.Akkoord?.InternNr);
          insert.Parameters.AddWithValue("totaal", groep.Totaal);
          insert.Parameters.AddWithValue("door", actorNaam);
          factuurId = (Guid)(await insert.ExecuteScalarAsync(cancellationToken))!;
        }
        var volgorde = 0;
        foreach (var r in groep.Regels)
        {
          await using var insert = new NpgsqlCommand("""
            insert into orderfactuur_regels (orderfactuur_id, volgorde, datum, werkopdracht_nummer, omschrijving, werkbon_nummer, aantal, eenheid, prijs, bedrag, btw, gedeeld)
            values (@f, @v, @datum, @wo, @oms, @bon, @aantal, @eenheid, @prijs, @bedrag, @btw, @gedeeld)
            """, connection, transaction);
          insert.Parameters.AddWithValue("f", factuurId); insert.Parameters.AddWithValue("v", volgorde++);
          insert.Parameters.AddWithValue("datum", r.Datum); insert.Parameters.AddWithValue("oms", r.Omschrijving.Length > 400 ? r.Omschrijving[..400] : r.Omschrijving);
          VerkoopRepository.Nul(insert.Parameters, "wo", NpgsqlDbType.Varchar, r.WerkopdrachtNummer);
          VerkoopRepository.Nul(insert.Parameters, "bon", NpgsqlDbType.Varchar, r.WerkbonNummer);
          VerkoopRepository.Nul(insert.Parameters, "eenheid", NpgsqlDbType.Varchar, r.Eenheid);
          insert.Parameters.AddWithValue("aantal", r.Aantal); insert.Parameters.AddWithValue("prijs", r.Prijs);
          insert.Parameters.AddWithValue("bedrag", r.Bedrag); insert.Parameters.AddWithValue("btw", r.Btw); insert.Parameters.AddWithValue("gedeeld", r.Gedeeld);
          await insert.ExecuteNonQueryAsync(cancellationToken);
        }
      }
      return (FacturatieMutatie.Ok, "Facturen klaargezet per ordernummer");
    });

  public Task<FacturatieResultaat<ProformaDetailDto>> FacturenTerugAsync(Guid id, long version, string actorNaam, string? branch,
    CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, p) =>
    {
      if (p.Gefactureerd > 0) return (FacturatieMutatie.NietToegestaan, "Er is al een factuur gemaakt in Infra Works.");
      if (p.Facturen == 0) return (FacturatieMutatie.NietToegestaan, "Er staan geen facturen klaar.");
      await Sql(connection, transaction, "update orderfacturen set status = 'vervallen' where proforma_id = @id and status = 'klaar'", cancellationToken, ("id", id));
      return (FacturatieMutatie.Ok, "Facturen teruggezet");
    });

  public Task<FacturatieResultaat<ProformaDetailDto>> GefactureerdAsync(Guid id, Guid factuurId, long version, OrderfactuurGefactureerdRequest request,
    string actorNaam, string? branch, CancellationToken cancellationToken) =>
    MuteerAsync(id, version, branch, actorNaam, cancellationToken, async (connection, transaction, p) =>
    {
      var nummer = request.Factuurnr?.Trim();
      if (string.IsNullOrEmpty(nummer) || nummer.Length > 50) return (FacturatieMutatie.Ongeldig, "Vul het factuurnummer uit Infra Works in.");
      await using (var dubbel = new NpgsqlCommand("select 1 from orderfacturen where status = 'gefactureerd' and upper(factuurnr) = upper(@nr) limit 1", connection, transaction))
      {
        dubbel.Parameters.AddWithValue("nr", nummer);
        if (await dubbel.ExecuteScalarAsync(cancellationToken) is not null) return (FacturatieMutatie.Dubbel, $"Factuurnummer {nummer} is al gebruikt.");
      }
      string? order;
      await using (var update = new NpgsqlCommand("""
        update orderfacturen set status = 'gefactureerd', factuurnr = @nr, gefactureerd_op = now()
        where id = @f and proforma_id = @id and status = 'klaar' returning ordernummer
        """, connection, transaction))
      {
        update.Parameters.AddWithValue("nr", nummer); update.Parameters.AddWithValue("f", factuurId); update.Parameters.AddWithValue("id", id);
        order = await update.ExecuteScalarAsync(cancellationToken) as string;
      }
      if (order is null) return (FacturatieMutatie.NietGevonden, null);
      await Sql(connection, transaction, """
        update proformas set status = 'gefactureerd' where id = @id and not exists
          (select 1 from orderfacturen f where f.proforma_id = @id and f.status = 'klaar')
        """, cancellationToken, ("id", id));
      return (FacturatieMutatie.Ok, $"{order} gefactureerd als {nummer}");
    });

  private sealed record ProformaKop(string Status, int Facturen, int Gefactureerd);

  /// <summary>Eén mutatie: versie controleren en ophogen, de wijziging en de historieregel in dezelfde transactie.</summary>
  private async Task<FacturatieResultaat<ProformaDetailDto>> MuteerAsync(Guid id, long version, string? branch, string actorNaam,
    CancellationToken cancellationToken,
    Func<NpgsqlConnection, NpgsqlTransaction, ProformaKop, Task<(FacturatieMutatie Status, string? Wat)>> wijzig)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    ProformaKop? kop = null;
    await using (var command = new NpgsqlCommand("""
      update proformas p set version = p.version + 1 where p.id = @id and p.version = @version
        and (@branch::text is null or p.vestiging is null or p.vestiging = @branch::text)
      returning p.status,
        (select count(*)::int from orderfacturen f where f.proforma_id = p.id and f.status <> 'vervallen'),
        (select count(*)::int from orderfacturen f where f.proforma_id = p.id and f.status = 'gefactureerd')
      """, connection, transaction))
    {
      command.Parameters.AddWithValue("id", id); command.Parameters.AddWithValue("version", version); Branch(command, branch);
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      if (await reader.ReadAsync(cancellationToken)) kop = new(reader.GetString(0), reader.GetInt32(1), reader.GetInt32(2));
    }
    if (kop is null)
    {
      await transaction.RollbackAsync(cancellationToken);
      return await BestaatAsync(id, branch, cancellationToken) ? new(FacturatieMutatie.Conflict, null) : new(FacturatieMutatie.NietGevonden, null);
    }
    var (status, wat) = await wijzig(connection, transaction, kop);
    if (status != FacturatieMutatie.Ok)
    {
      await transaction.RollbackAsync(cancellationToken);
      return new(status, null, wat);
    }
    if (wat is not null)
      await Sql(connection, transaction, "insert into proforma_historie (proforma_id, wat, door) values (@id, @wat, @door)", cancellationToken,
        ("id", id), ("wat", wat.Length > 300 ? wat[..300] : wat), ("door", actorNaam));
    var dto = await DetailAsync(connection, transaction, id, null, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(FacturatieMutatie.Ok, dto, wat);
  }

  private async Task<bool> BestaatAsync(Guid id, string? branch, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand(
      "select 1 from proformas p where p.id = @id and (@branch::text is null or p.vestiging is null or p.vestiging = @branch::text)", connection);
    command.Parameters.AddWithValue("id", id); Branch(command, branch);
    return await command.ExecuteScalarAsync(cancellationToken) is not null;
  }

  /* ---------- hulpjes (ook voor de self-bill) ---------- */

  internal static async Task<List<HistorieDto>> HistorieAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string tabel, string kolom,
    Guid id, CancellationToken cancellationToken)
  {
    var lijst = new List<HistorieDto>();
    await using var command = new NpgsqlCommand($"select op, wat, door from {tabel} where {kolom} = @id order by op, id", connection, transaction);
    command.Parameters.AddWithValue("id", id);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken)) lijst.Add(new(reader.GetFieldValue<DateTimeOffset>(0), reader.GetString(1), reader.GetString(2)));
    return lijst;
  }

  internal static async Task Sql(NpgsqlConnection connection, NpgsqlTransaction transaction, string sql, CancellationToken cancellationToken,
    params (string Naam, object Waarde)[] parameters)
  {
    await using var command = new NpgsqlCommand(sql, connection, transaction);
    foreach (var (naam, waarde) in parameters) command.Parameters.AddWithValue(naam, waarde);
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  internal static DateOnly Maandag(DateOnly datum) => datum.AddDays(-(((int)datum.DayOfWeek + 6) % 7));
  internal static string? Str(NpgsqlDataReader reader, int i) => reader.IsDBNull(i) ? null : reader.GetString(i);
  internal static string? NullIfEmpty(string? waarde) => string.IsNullOrWhiteSpace(waarde) ? null : waarde.Trim();

  internal static void Periode(NpgsqlCommand command, DateOnly van, DateOnly tot)
  {
    command.Parameters.AddWithValue("van", van);
    command.Parameters.AddWithValue("tot", tot);
  }

  internal static void Branch(NpgsqlCommand command, string? branch) =>
    command.Parameters.Add(new NpgsqlParameter("branch", NpgsqlDbType.Text) { Value = (object?)branch ?? DBNull.Value });
}
