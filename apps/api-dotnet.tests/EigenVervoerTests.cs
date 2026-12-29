using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Xunit;

namespace Vsvk.Api.Tests;

/// <summary>Eigen vervoer: van plannen (kilometers per persoon) via de werkbon naar verkoop en self-bill.</summary>
public sealed class EigenVervoerTests
{
  private static UrenstaatRegelDto KmRegel(decimal km, decimal prijs, decimal? inkoop = null, Guid? werkbon = null, Guid? inhuur = null) =>
    new(Guid.NewGuid(), "km", werkbon, "WB-0001-01", null, inhuur, null, null, null, "Kees Bos", null, null, "zzp", false, null, null, null, null,
      km, "km", prijs, 0, null, Math.Round(km * prijs, 2), false, null, null, null, null, null, inkoop, null, inkoop is null ? null : Math.Round(km * inkoop.Value, 2), null, null);

  [Theory]
  [InlineData(null, true)]
  [InlineData(0, true)]
  [InlineData(2000, true)]
  [InlineData(-1, false)]
  [InlineData(2001, false)]
  public void GeredenKilometersHebbenEenGrens(int? km, bool geldig)
  {
    Assert.Equal(geldig, WerkbonRegistratieRepository.Geldig(new(null, null, null, null, null, null, GeredenKm: km)));
    Assert.Equal(geldig, WerkbonInkoopRepository.Geldig(new WerkbonUrenWriteRequest(null, null, null, null, null, null, null, km)));
  }

  [Fact]
  public void KilometersTellenMeeInHetTotaalEnKomenLeesbaarOpDeProforma()
  {
    var regel = KmRegel(92, 0.43m);
    Assert.True(VerkoopRepository.GeldigeRegels(new(0, [regel], 39.56m, 0, true)));
    var dag = new ProformaDagDto(Guid.NewGuid(), new DateOnly(2026, 12, 28), "WO-26-0001", "PO-9", "Riolering", null, regel.Bedrag, [regel]);
    var lijn = Assert.Single(ProformaVerdeler.Lijnen([dag], btwVerlegd: true, new Dictionary<Guid, string>()));
    Assert.Equal("Gereden kilometers · Kees Bos", lijn.Omschrijving);
    Assert.Equal((92m, "km", 39.56m, "verlegd"), (lijn.Aantal, lijn.Eenheid, lijn.Bedrag, lijn.Btw));
  }

  [Fact]
  public void KmVergoedingVanDeZzperHeeftEenGrens()
  {
    var goed = new InhuurZzpWriteRequest(true, "12345678", null, "21", [], 0.35m);
    Assert.True(SelfbillRepository.GeldigZzp(goed));
    Assert.True(SelfbillRepository.GeldigZzp(goed with { KmTarief = null }));
    Assert.False(SelfbillRepository.GeldigZzp(goed with { KmTarief = -0.01m }));
    Assert.False(SelfbillRepository.GeldigZzp(goed with { KmTarief = 35 }));
  }

  // Maakt een eigen tijdelijke database op de opgegeven testserver; start geen Docker.
  [PlanningDatabaseFact]
  public async Task Eigen_vervoer_loopt_van_planning_tot_self_bill()
  {
    var ct = CancellationToken.None;
    var basis = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("VSVK_PLANNING_TEST_DB")!);
    var naam = "eigenvervoer_" + Guid.NewGuid().ToString("N");
    await using var admin = new NpgsqlConnection(basis.ConnectionString);
    await admin.OpenAsync();
    await using (var maak = new NpgsqlCommand($"create database \"{naam}\"", admin)) await maak.ExecuteNonQueryAsync();
    var verbinding = new NpgsqlConnectionStringBuilder(basis.ConnectionString) { Database = naam, Pooling = false }.ConnectionString;
    try
    {
      await using var bron = NpgsqlDataSource.Create(verbinding);
      await new DatabaseMigrator(bron).MigrateAsync();
      await new DatabaseMigrator(bron).MigrateAsync(); // herhalen verandert niets
      Guid mw = Guid.NewGuid(), zzp = Guid.NewGuid(), wo = Guid.NewGuid();
      int klant;
      await using (var zaad = bron.CreateCommand($"""
        insert into user_information (keycloak_sub, display_name) values ('{mw}', 'Jan de Vries');
        insert into leveranciers (debiteurnummer, bedrijfsnaam) values ('L1', 'Bos Grondwerk');
        insert into inhuurmedewerkers (id, leverancier_id, naam) select '{zzp}', id, 'Kees Bos' from leveranciers where debiteurnummer = 'L1';
        insert into klanten (debiteurnummer, bedrijfsnaam) values ('K1', 'Gemeente') returning id;
        """)) klant = (int)(await zaad.ExecuteScalarAsync(ct))!;
      var dag = new DateOnly(2026, 12, 28); // maandag
      await using (var zaad = bron.CreateCommand($"""
        insert into werkopdrachten (id, nummer, klant_id, omschrijving, start_datum, eind_datum) values ('{wo}', 'WO-26-0001', {klant}, 'Riolering', '{dag:yyyy-MM-dd}', '{dag:yyyy-MM-dd}')
        """)) await zaad.ExecuteNonQueryAsync(ct);

      // plannen: opslaan van de hele werkopdracht (planbord) bewaart eigen vervoer
      var opties = new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(verbinding).Options;
      var klus = new PlanningBoardJobWriteDto("Riolering", dag, dag, 2, new TimeOnly(7, 0), new TimeOnly(15, 30), 0,
        [new(dag, mw, null, null, null, new("WB-0001-01", "aangemaakt", false, null, null)),
         new(dag, null, zzp, null, null, new("WB-0001-02", "uitgereikt", false, null, null), null, true, 84)], Datum: dag);
      await using (var context = new VsvkDbContext(opties))
      {
        var saved = await new PlanningBoardRepository(context, null!).SaveAsync(wo, 1, new("WO-26-0001", klant, "Riolering", dag, dag, false, "#2f8a5b", [klus]), ct);
        Assert.Equal(PlanningBoardSaveStatus.Saved, saved.Status);
      }
      PlanningBoardJobDto gelezen;
      await using (var context = new VsvkDbContext(opties)) gelezen = (await new PlanningBoardRepository(context, null!).GetAsync(wo, ct))!.Klussen.Single();
      var eigen = gelezen.Inzetten.Single(i => i.InhuurmedewerkerId == zzp); var mee = gelezen.Inzetten.Single(i => i.MedewerkerId == mw);
      Assert.Equal((true, 84), (eigen.EigenVervoer, eigen.EigenVervoerKm));
      Assert.Equal((false, null), (mee.EigenVervoer, mee.EigenVervoerKm));

      // klusvenster: kilometers wijzigen meldt een gewijzigde, al uitgereikte bon
      await using (var context = new VsvkDbContext(opties))
      {
        var board = new PlanningBoardRepository(context, null!);
        var venster = new PlanningKlusWindowRepository(context, board);
        var nu = (await venster.GetAsync(gelezen.Id, true, ct))!;
        var saved = await venster.SaveAsync(gelezen.Id, nu.Version, new(dag, new TimeOnly(7, 0), new TimeOnly(15, 30), 0, 0, 30, klant, "Riolering", "Riolering",
          null, null, null, null, null, null, null, null, "#2f8a5b",
          [new(mee.Id, mw, null, null, null, false, 50), new(eigen.Id, null, zzp, null, null, true, 90)], [], [], [], [], null), ct);
        Assert.Equal(PlanningBoardSaveStatus.Saved, saved.Status);
        var na = saved.Window!.Klus.Inzetten;
        Assert.Equal((true, 90, true), (na.Single(i => i.Id == eigen.Id).EigenVervoer, na.Single(i => i.Id == eigen.Id).EigenVervoerKm, na.Single(i => i.Id == eigen.Id).Werkbon!.GewijzigdNaUitgifte));
        Assert.Null(na.Single(i => i.Id == mee.Id).EigenVervoerKm); // geen kilometers zonder eigen vervoer
      }

      // stamgegevens: vergoeding per kilometer en standaard € 0,43 verkoop
      var selfbill = new SelfbillRepository(bron); var verkoop = new VerkoopRepository(bron);
      var stam = (await selfbill.ZzpAsync(zzp, ct))!;
      Assert.Null(stam.KmTarief);
      Assert.Equal(0.35m, (await selfbill.SaveZzpAsync(zzp, stam.Version, new(true, "12345678", null, "21", [], 0.35m), ct)).Waarde!.KmTarief);
      var refs = await verkoop.ReferentiesAsync(ct);
      Assert.Equal(0.43m, refs.KmVerkoop);
      Assert.Equal(0.35m, refs.Inhuur.Single(i => i.Id == zzp).KmTarief);

      // werkbon: zonder kilometers geen vaststelling, daarna wel
      var bonnen = new WerkbonRegistratieRepository(bron); var inkoop = new WerkbonInkoopRepository(bron);
      var ids = (await bonnen.ListAsync(null, ct)).Select(b => b.WerkbonId).ToList();
      Assert.Equal(2, ids.Count);
      Guid bonZzp;
      await using (var zoek = bron.CreateCommand("select id from werkbonnen where nummer = 'WB-0001-02'")) bonZzp = (Guid)(await zoek.ExecuteScalarAsync(ct))!;
      foreach (var id in ids)
        Assert.Equal(WerkbonRegistratieMutatie.Ok, (await bonnen.SaveAsync(id, new(new(7, 0), new(15, 30), 0, 30, null, null), null, "t", "Test", null, ct)).Status);
      var uitslag = await inkoop.VaststellenAsync(ids.Select(id => new WerkbonVaststellenItem(id, 1)), "Test", "t", null, ct);
      Assert.Equal("gereden kilometers ontbreken", uitslag.Single(u => u.Id == bonZzp).Reden);
      Assert.True(uitslag.Single(u => u.Id != bonZzp).Ok);
      var uren = await inkoop.SaveUrenAsync(bonZzp, 1, new(new(7, 0), null, null, new(15, 30), 30, null, null, 92), "t", null, ct);
      Assert.Equal(92, uren.Resultaat!.Registratie.GeredenKm);
      Assert.True((await inkoop.VaststellenAsync([new(bonZzp, 2)], "Test", "t", null, ct)).Single().Ok);
      Assert.Equal(WerkbonRegistratieMutatie.Vast, (await bonnen.SaveAsync(bonZzp, new(new(7, 0), new(15, 30), 0, 30, null, null, null, 200), 3, "t", "Test", null, ct)).Status);

      // goedkeuren en self-bill: kilometers als eigen regel met het tarief van de zzp'er
      var km = KmRegel(92, 0.43m, 0.35m, bonZzp, zzp);
      var staat = await verkoop.GoedkeurenAsync(wo, dag, new(0, [km], 39.56m, 32.20m, true), "Test", "t", null, ct);
      Assert.Equal(VerkoopMutatie.Ok, staat.Status);
      Assert.Equal("km", staat.Waarde!.Regels.Single().Soort);
      var kandidaat = Assert.Single((await selfbill.OverzichtAsync(dag, dag.AddDays(6), null, ct)).Kandidaten);
      Assert.Equal((92, 0.35m, 32.20m), (kandidaat.Regels.Single().Km, kandidaat.Regels.Single().Prijs, kandidaat.Sub));
      var gemaakt = await selfbill.MaakAsync(new(zzp, dag, [kandidaat.Regels.Single().RegelId!.Value]), "Test", null, ct);
      Assert.Equal((92, 32.20m), (gemaakt.Waarde!.Regels.Single().Km, gemaakt.Waarde.Sub));

      // instelling wijzigen; een oud scherm zonder dit veld laat het tarief staan
      var instellingen = new PlanningInstellingenRepository(bron); var i0 = await instellingen.GetAsync(ct);
      var write = new PlanningInstellingenWriteRequest(30, 30, 20, 0, 2, 5, 40, false, false, null, null, 0.45m);
      Assert.Equal(0.45m, (await instellingen.SaveAsync(write, i0.Version, "t", ct)).Instellingen!.KmVerkoop);
      Assert.Equal(0.45m, (await instellingen.SaveAsync(write with { KmVerkoop = null }, i0.Version + 1, "t", ct)).Instellingen!.KmVerkoop);
    }
    finally
    {
      await using var weg = new NpgsqlCommand($"drop database \"{naam}\" with (force)", admin);
      await weg.ExecuteNonQueryAsync();
    }
  }
}
