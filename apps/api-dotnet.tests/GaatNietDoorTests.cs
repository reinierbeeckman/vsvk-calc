using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Services;
using Xunit;

namespace Vsvk.Api.Tests;

/// <summary>Een klus die niet doorgaat: verplaatsen neemt mensen en materieel mee, tegen een echte database.</summary>
public sealed class GaatNietDoorTests
{
  private static async Task MetDatabaseAsync(Func<string, NpgsqlDataSource, Task> test)
  {
    var basis = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("VSVK_PLANNING_TEST_DB")!);
    var naam = "nietdoor_" + Guid.NewGuid().ToString("N");
    await using var admin = new NpgsqlConnection(basis.ConnectionString);
    await admin.OpenAsync();
    await using (var maak = new NpgsqlCommand($"create database \"{naam}\"", admin)) await maak.ExecuteNonQueryAsync();
    try
    {
      var verbinding = new NpgsqlConnectionStringBuilder(basis.ConnectionString) { Database = naam, Pooling = false }.ConnectionString;
      await using var bron = NpgsqlDataSource.Create(verbinding);
      await new DatabaseMigrator(bron).MigrateAsync();
      await test(verbinding, bron);
    }
    finally
    {
      await using var weg = new NpgsqlCommand($"drop database \"{naam}\" with (force)", admin);
      await weg.ExecuteNonQueryAsync();
    }
  }

  private static readonly Guid Jan = Guid.NewGuid(), Kees = Guid.NewGuid(), Wagen = Guid.NewGuid(), Werk = Guid.NewGuid(), Ander = Guid.NewGuid();

  // een maandag ruim in de toekomst, zodat weekenden en vandaag de uitkomst niet bepalen
  private static DateOnly Maandag()
  {
    var dag = TeamScheduleRules.NetherlandsToday.AddDays(7);
    while (dag.DayOfWeek != DayOfWeek.Monday) dag = dag.AddDays(1);
    return dag;
  }

  private static async Task ZaaiAsync(NpgsqlDataSource bron, DateOnly dag)
  {
    await using var zaad = bron.CreateCommand($"""
      insert into user_information (keycloak_sub, display_name) values ('{Jan}', 'Jan'), ('{Kees}', 'Kees');
      insert into klanten (debiteurnummer, bedrijfsnaam) values ('K1', 'Gemeente');
      insert into materieel (id, omschrijving) values ('{Wagen}', 'Bakwagen');
      insert into werkopdrachten (id, nummer, klant_id, omschrijving, start_datum, eind_datum) values
        ('{Werk}', 'WO-1', (select id from klanten limit 1), 'Werk', '{dag:yyyy-MM-dd}', '{dag:yyyy-MM-dd}'),
        ('{Ander}', 'WO-2', (select id from klanten limit 1), 'Ander', '{dag:yyyy-MM-dd}', '{dag:yyyy-MM-dd}');
      """);
    await zaad.ExecuteNonQueryAsync();
  }

  private static PlanningBoardJobWriteDto Klus(DateOnly dag, string? bon, params Guid[] wie) => new("Werk", dag, dag, Math.Max(1, wie.Length), new TimeOnly(7, 0), new TimeOnly(15, 0), 0,
    wie.Select((mw, i) => new PlanningBoardAssignmentWriteDto(dag, mw, null, null, null, bon is null ? null : new($"{bon}-{i}", "uitgereikt"))).ToList(),
    [new(Math.Max(1, wie.Length), "Machinist", null), new(1, "Voertuig", null, Soort: "materieel")], dag,
    MaterieelInzetten: wie.Contains(Jan) ? [new(dag, Wagen, Jan)] : []);

  private static async Task<PlanningBoardWorkOrderDto> OpslaanAsync(string verbinding, Guid id, long versie, DateOnly van, DateOnly tot,
    List<PlanningBoardJobWriteDto>? klussen, List<DateOnly>? vrij = null, List<PlanningServiceWriteDto>? diensten = null)
  {
    await using var context = new VsvkDbContext(new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(verbinding).Options);
    var klant = await context.Klanten.Select(x => x.Id).SingleAsync();
    var saved = await new PlanningBoardRepository(context, null!).SaveAsync(id, versie, new(id == Werk ? "WO-1" : "WO-2", klant, "Werk", van, tot, false, "#2f8a5b", klussen,
      VrijeDagen: vrij, WeekendOverslaan: true, Behoeften: [new(1, "Machinist", null)], StartOpLocatie: new(7, 0), EindOpLocatie: new(15, 0), MeerdereDiensten: diensten is not null, Diensten: diensten), CancellationToken.None);
    Assert.Equal(PlanningBoardSaveStatus.Saved, saved.Status);
    return saved.WorkOrder!;
  }

  [PlanningDatabaseFact]
  public Task Periode_wijzigen_in_de_werkopdracht_neemt_de_ploeg_mee() => MetDatabaseAsync(async (verbinding, bron) =>
  {
    var ma = Maandag(); var di = ma.AddDays(1); var wo = ma.AddDays(2); var vr = ma.AddDays(4);
    await ZaaiAsync(bron, ma);
    var order = await OpslaanAsync(verbinding, Werk, 1, ma, ma, [Klus(ma, "WB", Jan)]);
    var klusId = order.Klussen.Single().Id;

    order = await OpslaanAsync(verbinding, Werk, order.Version, di, di, null);
    var klus = Assert.Single(order.Klussen);
    Assert.Equal((klusId, di), (klus.Id, klus.Datum));
    Assert.Equal((Jan, di), (klus.Inzetten.Single().MedewerkerId, klus.Inzetten.Single().Datum));
    Assert.Equal((Wagen, Jan), (klus.MaterieelInzetten!.Single().MaterieelId, klus.MaterieelInzetten!.Single().MedewerkerId));
    Assert.True(klus.Inzetten.Single().Werkbon!.GewijzigdNaUitgifte);
    Assert.Equal((di, di), (order.StartDatum, order.EindDatum));

    // langer: alleen de nieuwe dag komt erbij; korter: een dag met werkbon blijft zichtbaar gepland, een dag zonder bon vervalt
    order = await OpslaanAsync(verbinding, Werk, order.Version, di, vr, null, [wo]);
    Assert.Equal([di, ma.AddDays(3), vr], order.Klussen.Select(k => k.Datum!.Value).Order());
    order = await OpslaanAsync(verbinding, Werk, order.Version, di, vr, [.. order.Klussen.Select(k => Klus(k.Datum!.Value, k.Datum == vr ? "VR" : null, Kees))], [wo]);
    order = await OpslaanAsync(verbinding, Werk, order.Version, di, di, null);
    Assert.Equal([di, vr], order.Klussen.Select(k => k.Datum!.Value).Order());
    Assert.Equal((di, vr), (order.StartDatum, order.EindDatum));
    Assert.Equal([wo, ma.AddDays(3)], order.VrijeDagen!.Order());
  });

  [PlanningDatabaseFact]
  public Task Verplaatsen_toont_eerst_en_laat_los_wie_bezet_of_afwezig_is() => MetDatabaseAsync(async (verbinding, bron) =>
  {
    var ma = Maandag(); var di = ma.AddDays(1); var za = ma.AddDays(5);
    await ZaaiAsync(bron, ma);
    var order = await OpslaanAsync(verbinding, Werk, 1, ma, di, [Klus(ma, "WB", Jan, Kees), Klus(di, null)]);
    await OpslaanAsync(verbinding, Ander, 1, di.AddDays(1), di.AddDays(1), [Klus(di.AddDays(1), null, Kees)]);
    await using (var weg = bron.CreateCommand($"insert into afwezigheden (id, soort, materieel_id, type, gemeld_door, gewijzigd_door, van, tot, hele_dag) values (gen_random_uuid(), 'mat', '{Wagen}', 'Onderhoud', '{Kees}', '{Kees}', '{di.AddDays(1):yyyy-MM-dd}', '{di.AddDays(1):yyyy-MM-dd}', true)"))
      await weg.ExecuteNonQueryAsync();
    var klusId = order.Klussen.Single(k => k.Datum == ma).Id;

    async Task<PlanningKlusMoveResult> Verplaats(long versie, DateOnly naar, bool proef)
    {
      await using var context = new VsvkDbContext(new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(verbinding).Options);
      return await new PlanningKlusWindowRepository(context, new PlanningBoardRepository(context, null!)).MoveAsync(klusId, versie, naar, proef, CancellationToken.None);
    }
    async Task<PlanningBoardWorkOrderDto> Lees()
    {
      await using var context = new VsvkDbContext(new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(verbinding).Options);
      return (await new PlanningBoardRepository(context, null!).GetAsync(Werk, CancellationToken.None))!;
    }

    var proef = await Verplaats(order.Version, di.AddDays(1), true);
    Assert.Equal(["Bakwagen is die dag niet beschikbaar", "Kees is dan al ingepland"], proef.NietMee.Select(x => $"{x.Naam} {x.Reden}").Order());
    var gelijk = await Lees();
    Assert.Equal((order.Version, 2), (gelijk.Version, gelijk.Klussen.Single(k => k.Id == klusId).Inzetten.Count));
    Assert.Equal(PlanningBoardSaveStatus.Conflict, (await Verplaats(order.Version - 1, di.AddDays(1), false)).Status);

    var echt = await Verplaats(order.Version, di.AddDays(1), false);
    Assert.Equal(1, echt.WerkbonnenVervallen);
    var na = await Lees();
    Assert.Equal(echt.Version, na.Version);
    var klus = na.Klussen.Single(k => k.Id == klusId);
    Assert.Equal((di.AddDays(1), Jan), (klus.Datum, klus.Inzetten.Single().MedewerkerId));
    Assert.Empty(klus.MaterieelInzetten!);
    Assert.Equal((di, di.AddDays(1)), (na.StartDatum, na.EindDatum)); // de lege maandag valt uit de periode
    Assert.Empty(na.VrijeDagen!);

    // naar een zaterdag: weekend overslaan gaat uit en de klus overleeft opslaan vanuit het formulier
    await Verplaats(na.Version, za, false);
    na = await Lees();
    Assert.False(na.WeekendOverslaan);
    Assert.Equal((di, za), (na.StartDatum, na.EindDatum));
  });

  /// <summary>Alles van een klus terugsturen zoals het planbord dat doet.</summary>
  private static PlanningBoardJobWriteDto Terug(PlanningBoardJobDto job, Func<PlanningBoardAssignmentDto, bool>? wie = null) => new(
    job.Omschrijving, job.StartDatum, job.EindDatum, job.BenodigdeMedewerkers, job.StartTijd, job.EindTijd, job.Sorteervolgorde,
    job.Inzetten.Where(wie ?? (_ => true)).Select(item => new PlanningBoardAssignmentWriteDto(item.Datum, item.MedewerkerId, item.InhuurmedewerkerId, item.StartTijd, item.EindTijd,
      item.Werkbon is { } bon ? new(bon.Nummer, bon.Status) : null)).ToList(),
    job.Behoeften?.Select(need => new PlanningJobNeedWriteDto(need.Aantal, need.Rol, need.Skill, Soort: need.Soort)).ToList(), job.Datum,
    MaterieelInzetten: job.MaterieelInzetten?.Select(item => new PlanningBoardMaterialAssignmentWriteDto(item.Datum, item.MaterieelId, item.MedewerkerId)).ToList(), Id: job.Id);

  private static async Task<string> BonnenAsync(NpgsqlDataSource bron)
  {
    await using var vraag = bron.CreateCommand("select coalesce(string_agg(nummer || ':' || status, ' ' order by nummer), '') from werkbonnen");
    return (string)(await vraag.ExecuteScalarAsync())!;
  }

  [PlanningDatabaseFact]
  public Task Een_werkbon_blijft_terug_te_vinden_als_iemand_van_de_klus_gaat_of_de_dag_vervalt() => MetDatabaseAsync(async (verbinding, bron) =>
  {
    var ma = Maandag(); var di = ma.AddDays(1);
    await ZaaiAsync(bron, ma);
    var order = await OpslaanAsync(verbinding, Werk, 1, ma, di, [Klus(ma, "MA", Jan, Kees), Klus(di, "DI", Jan)]);

    // Kees van de klus: zijn bon vervalt, die van Jan blijft
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, di, order.Klussen.Select(job => Terug(job, item => item.MedewerkerId == Jan)).ToList());
    Assert.Equal("DI-0:uitgereikt MA-0:uitgereikt MA-1:vervallen", await BonnenAsync(bron));
    Assert.Equal(2, order.Klussen.Sum(job => job.Inzetten.Count));

    // Kees er weer op, met een nieuw bonnummer
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, di, order.Klussen.Select(job => job.Datum == ma
      ? Terug(job) with { Inzetten = [.. Terug(job).Inzetten!, new(ma, Kees, null, null, null, new("MA-2", "aangemaakt"))] } : Terug(job)).ToList());

    // dinsdag vervalt via het planbord; daarna overleven de vervallen bonnen nog een wijziging en opslaan in het formulier
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, di, order.Klussen.Where(job => job.Datum == ma).Select(job => Terug(job)).ToList());
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, ma, order.Klussen.Select(job => Terug(job, _ => false)).ToList());
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, di, null);
    Assert.Equal("DI-0:vervallen MA-0:vervallen MA-1:vervallen MA-2:vervallen", await BonnenAsync(bron));
    Assert.Equal([ma, di], order.Klussen.Select(job => job.Datum!.Value).Order()); // gewoon weer lege dagen om te plannen
    Assert.All(order.Klussen, job => Assert.Empty(job.Inzetten));
  });

  [PlanningDatabaseFact]
  public Task Materieel_zonder_mens_blijft_staan_bij_opslaan_en_bij_een_andere_periode() => MetDatabaseAsync(async (verbinding, bron) =>
  {
    var ma = Maandag(); var di = ma.AddDays(1);
    await ZaaiAsync(bron, ma);
    var order = await OpslaanAsync(verbinding, Werk, 1, ma, ma, [Klus(ma, null) with { MaterieelInzetten = [new(ma, Wagen)] }]);
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, ma, null);
    Assert.Equal((Wagen, ma), order.Klussen.Single().MaterieelInzetten!.Select(item => (item.MaterieelId, item.Datum)).Single());
    order = await OpslaanAsync(verbinding, Werk, order.Version, di, di, null);
    Assert.Equal((Wagen, di), order.Klussen.Single().MaterieelInzetten!.Select(item => (item.MaterieelId, item.Datum)).Single());
  });

  [PlanningDatabaseFact]
  public Task Beide_diensten_blijven_bestaan_bij_opslaan_en_een_andere_periode() => MetDatabaseAsync(async (verbinding, bron) =>
  {
    var ma = Maandag(); var di = ma.AddDays(1); var wo = ma.AddDays(2); var vr = ma.AddDays(4);
    List<PlanningServiceWriteDto> diensten = [new("Vroeg", new(7, 0), new(15, 0)), new("Laat", new(15, 0), new(23, 0))];
    await ZaaiAsync(bron, ma);
    var laat = Klus(ma, null) with { StartTijd = new(15, 0), EindTijd = new(23, 0) };
    var order = await OpslaanAsync(verbinding, Werk, 1, ma, ma, [Klus(ma, null, Jan), laat], null, diensten);

    // alleen de vroege dienst is ingevuld: de lege late dienst blijft bij opslaan bestaan
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, ma, null, null, diensten);
    Assert.Equal([(ma, 7, 1), (ma, 15, 0)], order.Klussen.OrderBy(job => job.StartTijd).Select(job => (job.Datum!.Value, job.StartTijd!.Value.Hour, job.Inzetten.Count)));

    // late dienst met bon los naar woensdag, daarna de hele opdracht naar vrijdag: allebei mee
    order = await OpslaanAsync(verbinding, Werk, order.Version, ma, wo, order.Klussen.Select(job => job.StartTijd!.Value.Hour == 7 ? Terug(job)
      : Klus(wo, "LAAT", Kees) with { Id = job.Id, StartTijd = new(15, 0), EindTijd = new(23, 0) }).ToList(), [di], diensten);
    order = await OpslaanAsync(verbinding, Werk, order.Version, vr, vr, null, null, diensten);
    Assert.Equal([(vr, 7, Jan), (vr, 15, Kees)], order.Klussen.OrderBy(job => job.StartTijd).Select(job => (job.Datum!.Value, job.StartTijd!.Value.Hour, job.Inzetten.Single().MedewerkerId!.Value)));
    Assert.Equal((vr, vr), (order.StartDatum, order.EindDatum));
    Assert.Equal("LAAT-0:uitgereikt", await BonnenAsync(bron));

    // een dienst uit het formulier halen: de lege dienst komt niet terug
    order = await OpslaanAsync(verbinding, Werk, order.Version, vr, vr, [Terug(order.Klussen.Single(job => job.StartTijd!.Value.Hour == 7)), laat with { Datum = vr, StartDatum = vr, EindDatum = vr }], null, diensten);
    order = await OpslaanAsync(verbinding, Werk, order.Version, vr, vr, null, null, [diensten[0]]);
    Assert.Equal(7, order.Klussen.Single().StartTijd!.Value.Hour);
  });

  [PlanningDatabaseFact]
  public Task Werkbon_bijwerken_raakt_de_planning_niet() => MetDatabaseAsync(async (verbinding, bron) =>
  {
    var ma = Maandag();
    await ZaaiAsync(bron, ma);
    var order = await OpslaanAsync(verbinding, Werk, 1, ma, ma, [Klus(ma, null, Jan, Kees)]);
    var inzetten = order.Klussen.Single().Inzetten;
    async Task<PlanningBoardSaveResult> Bonnen(long versie, params PlanningWorkSlipChangeDto[] bonnen)
    {
      await using var context = new VsvkDbContext(new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(verbinding).Options);
      return await new PlanningBoardRepository(context, null!).SaveWorkSlipsAsync(Werk, versie, bonnen, CancellationToken.None);
    }

    var na = await Bonnen(order.Version, new PlanningWorkSlipChangeDto(inzetten[0].Id, new("WB-1", "aangemaakt")));
    na = await Bonnen(na.WorkOrder!.Version, new PlanningWorkSlipChangeDto(inzetten[0].Id, new("WB-1", "retour")));
    Assert.Equal("WB-1:retour", await BonnenAsync(bron));
    Assert.Equal(inzetten.Select(item => item.Id).Order(), na.WorkOrder!.Klussen.Single().Inzetten.Select(item => item.Id).Order());
    Assert.Equal(Wagen, na.WorkOrder.Klussen.Single().MaterieelInzetten!.Single().MaterieelId);
    Assert.Equal(PlanningBoardSaveStatus.Conflict, (await Bonnen(order.Version, new PlanningWorkSlipChangeDto(inzetten[1].Id, new("WB-2", "aangemaakt")))).Status);
    Assert.Equal(PlanningBoardSaveStatus.Invalid, (await Bonnen(na.WorkOrder.Version, new PlanningWorkSlipChangeDto(Guid.NewGuid(), new("WB-2", "aangemaakt")))).Status);
    Assert.Equal(PlanningBoardSaveStatus.Invalid, (await Bonnen(na.WorkOrder.Version, new PlanningWorkSlipChangeDto(inzetten[0].Id, new("WB-9", "retour")))).Status);
  });
}
