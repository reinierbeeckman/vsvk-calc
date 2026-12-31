using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Services;
using Xunit;

namespace Vsvk.Api.Tests;

/// <summary>Klussen zonder vaste tijd en terug naar de werkvoorraad, tegen een echte database.</summary>
public sealed class ZonderTijdTests
{
  // Maakt een eigen tijdelijke database op de opgegeven testserver; start geen Docker.
  [PlanningDatabaseFact]
  public async Task Zonder_vaste_tijd_en_terug_naar_voorraad()
  {
    var ct = CancellationToken.None;
    var basis = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("VSVK_PLANNING_TEST_DB")!);
    var naam = "zondertijd_" + Guid.NewGuid().ToString("N");
    await using var admin = new NpgsqlConnection(basis.ConnectionString);
    await admin.OpenAsync();
    await using (var maak = new NpgsqlCommand($"create database \"{naam}\"", admin)) await maak.ExecuteNonQueryAsync();
    var verbinding = new NpgsqlConnectionStringBuilder(basis.ConnectionString) { Database = naam, Pooling = false }.ConnectionString;
    try
    {
      await using var bron = NpgsqlDataSource.Create(verbinding);
      await new DatabaseMigrator(bron).MigrateAsync();
      await new DatabaseMigrator(bron).MigrateAsync(); // herhalen verandert niets
      Guid mw = Guid.NewGuid(), w1 = Guid.NewGuid(), w2 = Guid.NewGuid();
      int klant;
      await using (var zaad = bron.CreateCommand($"""
        insert into user_information (keycloak_sub, display_name) values ('{mw}', 'Jan de Vries');
        insert into klanten (debiteurnummer, bedrijfsnaam) values ('K1', 'Gemeente') returning id;
        """)) klant = (int)(await zaad.ExecuteScalarAsync(ct))!;
      var vandaag = TeamScheduleRules.NetherlandsToday;
      var gisteren = vandaag.AddDays(-1); var morgen = vandaag.AddDays(1); var over = vandaag.AddDays(2);
      await using (var zaad = bron.CreateCommand($"""
        insert into werkopdrachten (id, nummer, klant_id, omschrijving, start_datum, eind_datum) values
          ('{w1}', 'WO-1', {klant}, 'Riolering', '{gisteren:yyyy-MM-dd}', '{over:yyyy-MM-dd}'), ('{w2}', 'WO-2', {klant}, 'Maaien', '{morgen:yyyy-MM-dd}', '{morgen:yyyy-MM-dd}')
        """)) await zaad.ExecuteNonQueryAsync(ct);
      var opties = new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(verbinding).Options;

      PlanningBoardJobWriteDto Klus(DateOnly dag, string? bon, bool? zonder, Guid? id = null) => new("Werk", dag, dag, 1, new TimeOnly(7, 0), new TimeOnly(15, 0), 0,
        [new(dag, mw, null, null, null, bon is null ? null : new(bon, "aangemaakt"))], [new(1, "Machinist", null, MedewerkerId: mw), new(2, "Voertuig", null, Soort: "materieel")], dag, Id: id, ZonderTijd: zonder);
      async Task<PlanningBoardWorkOrderDto> Opslaan(Guid id, long versie, List<PlanningBoardJobWriteDto>? klussen, DateOnly van, DateOnly tot, decimal? uren = null)
      {
        await using var context = new VsvkDbContext(opties);
        var saved = await new PlanningBoardRepository(context, null!).SaveAsync(id, versie, new("WO-" + (id == w1 ? 1 : 2), klant, "Werk", van, tot, false, "#2f8a5b", klussen,
          WeekendOverslaan: false, GeschatteUren: uren, Behoeften: [new(1, "Machinist", null)], StartOpLocatie: new(7, 0), EindOpLocatie: new(15, 0)), ct);
        Assert.Equal(PlanningBoardSaveStatus.Saved, saved.Status);
        return saved.WorkOrder!;
      }
      async Task<PlanningKlusWindowDto> Venster(Guid klusId)
      {
        await using var context = new VsvkDbContext(opties);
        return (await new PlanningKlusWindowRepository(context, new PlanningBoardRepository(context, null!)).GetAsync(klusId, true, ct))!;
      }

      // twee klussen op dezelfde tijd: dubbel geboekt, totdat één van beide geen vaste tijd meer heeft
      var een = await Opslaan(w1, 1, [Klus(gisteren, null, false), Klus(morgen, "WB-1", false), Klus(over, null, false)], gisteren, over);
      var twee = await Opslaan(w2, 1, [Klus(morgen, null, false)], morgen, morgen, 1.5m);
      Assert.Equal(1.5m, twee.GeschatteUren);
      var tweede = twee.Klussen.Single().Id;
      Assert.Contains((await Venster(tweede)).Waarschuwingen, w => w.Soort == "dubbel");
      twee = await Opslaan(w2, 2, [Klus(morgen, null, true, tweede)], morgen, morgen);
      Assert.True(twee.Klussen.Single().ZonderTijd);
      Assert.DoesNotContain((await Venster(tweede)).Waarschuwingen, w => w.Soort == "dubbel");
      // een oud scherm dat het veld niet kent, laat de klus zoals hij is
      twee = await Opslaan(w2, 3, [Klus(morgen, null, null, tweede)], morgen, morgen);
      Assert.True(twee.Klussen.Single().ZonderTijd);
      // het formulier bouwt klussen zonder inzet opnieuw op; de keuze blijft voor die dag gelden
      twee = await Opslaan(w2, 4, [Klus(morgen, null, true, tweede) with { Inzetten = [] }], morgen, morgen);
      twee = await Opslaan(w2, 5, null, morgen, over);
      Assert.Equal([true, false], twee.Klussen.OrderBy(k => k.Datum).Select(k => k.ZonderTijd));

      // terug naar voorraad: komende dagen los, gewerkte dag blijft, behoefte bewaard zonder de gekozen persoon
      await using (var context = new VsvkDbContext(opties))
        Assert.Equal(PlanningBoardSaveStatus.Saved, (await new PlanningBoardRepository(context, null!).SetLifecycleAsync(w1, een.Version, "voorraad", ct)).Status);
      await using (var context = new VsvkDbContext(opties))
      {
        var repo = new PlanningBoardRepository(context, null!);
        var na = (await repo.GetAsync(w1, ct))!;
        Assert.True(na.Werkvoorraad);
        Assert.Equal(gisteren, Assert.Single(na.Klussen).Datum);
        Assert.Equal((1, "Machinist", (Guid?)null), (na.Behoeften!.Single().Aantal, na.Behoeften!.Single().Rol, na.Behoeften!.Single().MedewerkerId));
        Assert.Equal((2, "Voertuig"), (na.Materieel!.Single().Aantal, na.Materieel!.Single().Rol));
        Assert.Equal(2, Assert.Single(await repo.WerkvoorraadAsync(null, ct)).Behoeften!.Count);
        Assert.Equal("vervallen", (await context.Werkbonnen.AsNoTracking().SingleAsync(b => b.Nummer == "WB-1", ct)).Status);
        Assert.False(await context.Inzetten.AnyAsync(i => i.Klus.WerkopdrachtId == w1 && i.Actief && i.Datum >= vandaag, ct));
      }
    }
    finally
    {
      await using var weg = new NpgsqlCommand($"drop database \"{naam}\" with (force)", admin);
      await weg.ExecuteNonQueryAsync();
    }
  }
}
