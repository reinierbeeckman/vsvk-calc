using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Services;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class UitDienstTests
{
  private static readonly DateOnly Vandaag = new(2026, 12, 11);

  [Theory]
  [InlineData(true, null, true)]          // geen datum: blijft actief
  [InlineData(true, "2026-12-12", true)]  // morgen uit dienst: vandaag nog actief
  [InlineData(true, "2026-12-11", false)] // uit dienst per vandaag: inactief
  [InlineData(true, "2026-12-10", false)] // datum verstreken: inactief
  [InlineData(false, null, false)]        // handmatig inactief blijft inactief
  [InlineData(false, "2027-01-01", false)]
  public void Actief_volgt_uit_dienst_per(bool gewenst, string? uitDienstPer, bool verwacht)
  {
    DateOnly? datum = uitDienstPer is null ? null : DateOnly.Parse(uitDienstPer);
    Assert.Equal(verwacht, Dienstverband.IsActief(gewenst, datum, Vandaag));
  }

  [Fact]
  public void Volgende_run_is_vijf_over_middernacht()
  {
    var nu = new DateTimeOffset(2026, 12, 11, 22, 0, 0, TimeSpan.FromHours(1));
    Assert.Equal(TimeSpan.FromHours(2) + TimeSpan.FromMinutes(5), UitDienstVerwerker.TijdTotVolgendeRun(nu));
    var netNaRun = new DateTimeOffset(2026, 12, 12, 0, 5, 30, TimeSpan.FromHours(1));
    Assert.Equal(TimeSpan.FromHours(24) - TimeSpan.FromSeconds(30), UitDienstVerwerker.TijdTotVolgendeRun(netNaRun));
  }

  // Gebruikt een tijdelijk schema in een expliciet opgegeven testdatabase; start geen Docker.
  [PlanningDatabaseFact]
  public async Task Verwerking_en_opslaan_passen_uit_dienst_toe_met_versie()
  {
    var connectionString = Environment.GetEnvironmentVariable("VSVK_PLANNING_TEST_DB")!;
    var schema = "uitdienst_test_" + Guid.NewGuid().ToString("N");
    await using var admin = new NpgsqlConnection(connectionString);
    await admin.OpenAsync();
    await using (var create = new NpgsqlCommand($"create schema \"{schema}\"", admin)) await create.ExecuteNonQueryAsync();
    try
    {
      var scoped = new NpgsqlConnectionStringBuilder(connectionString) { SearchPath = schema }.ConnectionString;
      await using (var connection = new NpgsqlConnection(scoped))
      {
        await connection.OpenAsync();
        await using var setup = new NpgsqlCommand("""
          create table leveranciers (id integer primary key, bedrijfsnaam text not null);
          create table inhuurmedewerkers (id uuid primary key, leverancier_id integer not null references leveranciers(id),
            naam text not null, functie text, telefoon text, email text, actief boolean not null default true,
            uit_dienst_per date, contract_type varchar(20) not null default 'extern', op_planbord boolean not null default true, vestiging_id uuid, version bigint not null default 1);
          insert into leveranciers values (1, 'Partner');
          insert into inhuurmedewerkers (id, leverancier_id, naam, actief, uit_dienst_per, version) values
            ('00000000-0000-0000-0000-000000000001', 1, 'Verlopen', true, current_date - 1, 1),
            ('00000000-0000-0000-0000-000000000002', 1, 'Vandaag', true, current_date, 1),
            ('00000000-0000-0000-0000-000000000003', 1, 'Toekomst', true, current_date + 30, 1),
            ('00000000-0000-0000-0000-000000000004', 1, 'Geen datum', true, null, 1),
            ('00000000-0000-0000-0000-000000000005', 1, 'Al inactief', false, current_date - 10, 7);
          """, connection);
        await setup.ExecuteNonQueryAsync();
      }
      var options = new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(scoped).Options;
      DateOnly vandaag;
      await using (var context = new VsvkDbContext(options))
      {
        vandaag = await context.Database.SqlQueryRaw<DateOnly>("select current_date as \"Value\"").SingleAsync();
        Assert.Equal(2, await UitDienstVerwerker.ZetVerlopenOpInactiefAsync(context, vandaag, CancellationToken.None));
        Assert.Equal(0, await UitDienstVerwerker.ZetVerlopenOpInactiefAsync(context, vandaag, CancellationToken.None));
      }
      await using (var verify = new VsvkDbContext(options))
      {
        var rows = await verify.Inhuurmedewerkers.AsNoTracking().ToDictionaryAsync(item => item.Naam);
        Assert.False(rows["Verlopen"].Actief); Assert.Equal(2, rows["Verlopen"].Version);
        Assert.False(rows["Vandaag"].Actief); Assert.Equal(2, rows["Vandaag"].Version);
        Assert.True(rows["Toekomst"].Actief); Assert.Equal(1, rows["Toekomst"].Version);
        Assert.True(rows["Geen datum"].Actief); Assert.Equal(1, rows["Geen datum"].Version);
        Assert.Equal(7, rows["Al inactief"].Version);
      }

      // Opslaan met 'actief' en een verstreken datum geeft inactief; een verouderde versie verandert niets.
      var id = Guid.Parse("00000000-0000-0000-0000-000000000003");
      var request = new PlanningSubcontractorWriteDto(1, "Toekomst", null, null, null, true, vandaag.AddDays(-1));
      await using (var context = new VsvkDbContext(options))
      {
        var repository = new PlanningBoardRepository(context, null!);
        var saved = await repository.SaveSubcontractorAsync(id, 1, request, CancellationToken.None);
        Assert.Equal(PlanningBoardSaveStatus.Saved, saved.Status);
        Assert.False(saved.Subcontractor!.Actief);
        Assert.Equal(vandaag.AddDays(-1), saved.Subcontractor.UitDienstPer);
        Assert.Equal(2, saved.Subcontractor.Version);
        var stale = await repository.SaveSubcontractorAsync(id, 1, request with { UitDienstPer = null }, CancellationToken.None);
        Assert.Equal(PlanningBoardSaveStatus.Conflict, stale.Status);

        var created = await repository.CreateSubcontractorAsync(
          new PlanningSubcontractorWriteDto(1, "Nieuw", null, null, null, true, vandaag), CancellationToken.None);
        Assert.Equal(PlanningBoardSaveStatus.Saved, created.Status);
        Assert.False(created.Subcontractor!.Actief);
      }
    }
    finally
    {
      await using var drop = new NpgsqlCommand($"drop schema \"{schema}\" cascade", admin);
      await drop.ExecuteNonQueryAsync();
    }
  }
}
