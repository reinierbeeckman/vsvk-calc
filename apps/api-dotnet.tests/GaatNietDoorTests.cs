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
    List<PlanningBoardJobWriteDto>? klussen, List<DateOnly>? vrij = null)
  {
    await using var context = new VsvkDbContext(new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(verbinding).Options);
    var klant = await context.Klanten.Select(x => x.Id).SingleAsync();
    var saved = await new PlanningBoardRepository(context, null!).SaveAsync(id, versie, new(id == Werk ? "WO-1" : "WO-2", klant, "Werk", van, tot, false, "#2f8a5b", klussen,
      VrijeDagen: vrij, WeekendOverslaan: true, Behoeften: [new(1, "Machinist", null)], StartOpLocatie: new(7, 0), EindOpLocatie: new(15, 0)), CancellationToken.None);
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
}
