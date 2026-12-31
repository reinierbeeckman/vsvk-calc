using Npgsql;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Xunit;

namespace Vsvk.Api.Tests;

/// <summary>Niemand schrijft dezelfde uren twee keer, tegen een echte database.</summary>
public sealed class WerktijdControleTests
{
  [PlanningDatabaseFact]
  public async Task Dezelfde_tijd_kan_niet_op_twee_bonnen()
  {
    var ct = CancellationToken.None;
    var basis = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("VSVK_PLANNING_TEST_DB")!);
    var naam = "werktijd_" + Guid.NewGuid().ToString("N");
    await using var admin = new NpgsqlConnection(basis.ConnectionString);
    await admin.OpenAsync();
    await using (var maak = new NpgsqlCommand($"create database \"{naam}\"", admin)) await maak.ExecuteNonQueryAsync();
    try
    {
      await using var bron = NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder(basis.ConnectionString) { Database = naam, Pooling = false }.ConnectionString);
      await new DatabaseMigrator(bron).MigrateAsync();
      await new DatabaseMigrator(bron).MigrateAsync();
      Guid jan = Guid.NewGuid(), piet = Guid.NewGuid();
      await using (var zaad = bron.CreateCommand($"""
        insert into user_information (keycloak_sub, display_name) values ('{jan}', 'Jan de Vries'), ('{piet}', 'Piet');
        insert into klanten (debiteurnummer, bedrijfsnaam) values ('K1', 'Gemeente');
        """)) await zaad.ExecuteNonQueryAsync(ct);
      var nr = 0;
      // elke bon hoort bij een eigen werkopdracht
      async Task<Guid> Bon(Guid wie, string datum, string van = "07:00", string tot = "15:00", bool zonder = true)
      {
        Guid w = Guid.NewGuid(), k = Guid.NewGuid(), i = Guid.NewGuid(), b = Guid.NewGuid(); nr++;
        await using var zaad = bron.CreateCommand($"""
          insert into werkopdrachten (id, nummer, klant_id, omschrijving, start_datum, eind_datum)
            values ('{w}', 'WO-{nr}', (select id from klanten limit 1), 'Werk', '{datum}', '{datum}');
          insert into klussen (id, werkopdracht_id, omschrijving, start_datum, eind_datum, datum, benodigde_medewerkers, start_tijd, eind_tijd, reis_heen, reis_terug, zonder_tijd)
            values ('{k}', '{w}', 'Werk', '{datum}', '{datum}', '{datum}', 1, '{van}', '{tot}', '00:30', '00:30', {zonder});
          insert into inzet (id, klus_id, datum, medewerker_id) values ('{i}', '{k}', '{datum}', '{wie}');
          insert into werkbonnen (id, inzet_id, medewerker_id, nummer, status) values ('{b}', '{i}', '{wie}', 'WB-{nr}', 'uitgereikt');
          """);
        await zaad.ExecuteNonQueryAsync(ct);
        return b;
      }
      var digitaal = new WerkbonRegistratieRepository(bron); var inkoop = new WerkbonInkoopRepository(bron);
      Task<WerkbonRegistratieMutatieResultaat> Schrijf(Guid bon, string van, string tot, long? versie = null, string? opmerking = null) =>
        digitaal.SaveAsync(bon, new(TimeOnly.Parse(van), TimeOnly.Parse(tot), 0, 0, opmerking, null, 0), versie, "t", "Test", null, ct);

      // twee klussen op een dag: overlap geweigerd en niets bewaard, aansluitend mag, een collega staat er los van
      Guid a = await Bon(jan, "2026-03-02"), b = await Bon(jan, "2026-03-02"), collega = await Bon(piet, "2026-03-02");
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(a, "07:00", "11:00")).Status);
      var dubbel = await Schrijf(b, "10:45", "15:00");
      Assert.Equal(WerkbonRegistratieMutatie.Overlap, dubbel.Status);
      Assert.Contains("Jan de Vries heeft op 02-03 van 07:00 tot 11:00 al tijd geschreven op WB-1 (WO-1)", dubbel.Overlap!.Melding);
      Assert.Null((await digitaal.ListAsync(null, ct)).Single(x => x.WerkbonId == b).Registratie);
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(b, "11:00", "15:00")).Status);
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(collega, "07:00", "15:00")).Status);

      // ook bij corrigeren in Inkoop
      Assert.Equal(WerkbonRegistratieMutatie.Overlap,
        (await inkoop.SaveUrenAsync(b, 1, new(new(10, 0), null, null, new(15, 0), 0, null, null), "t", null, ct)).Status);

      // over middernacht: de nachtdienst loopt door tot in de volgende dag
      Guid nacht = await Bon(jan, "2026-03-03", "22:00", "06:00", false), ochtend = await Bon(jan, "2026-03-04");
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(nacht, "21:30", "06:30")).Status);
      Assert.Equal(WerkbonRegistratieMutatie.Overlap, (await Schrijf(ochtend, "06:00", "10:00")).Status);
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(ochtend, "06:30", "10:00")).Status);
      // vertrek op de avond ervoor (klus begint 00:15, vertrek 23:45): telt bij die avond, niet bij de avond erna
      Guid vroeg = await Bon(jan, "2026-03-06", "00:15", "08:00", false), avond = await Bon(jan, "2026-03-06");
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(vroeg, "23:45", "08:30")).Status);
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(avond, "20:00", "23:50")).Status);

      // twee bonnen tegelijk opslaan: er wordt er maar één bewaard
      Guid c = await Bon(jan, "2026-03-09"), d = await Bon(jan, "2026-03-09");
      var tegelijk = await Task.WhenAll(Schrijf(c, "07:00", "12:00"), Schrijf(d, "08:00", "13:00"));
      Assert.Equal([WerkbonRegistratieMutatie.Ok, WerkbonRegistratieMutatie.Overlap], tegelijk.Select(x => x.Status).Order());

      // oude dubbele bonnen: opmerking blijft op te slaan, vaststellen niet
      Guid e = await Bon(jan, "2026-03-10"), f = await Bon(jan, "2026-03-10");
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(e, "07:00", "12:00")).Status);
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(f, "12:00", "13:00")).Status);
      await using (var oud = bron.CreateCommand($"update werkbon_registraties set start_tijd = '08:00', vertrek = '08:00' where werkbon_id = '{f}'"))
        await oud.ExecuteNonQueryAsync(ct);
      Assert.Equal(WerkbonRegistratieMutatie.Ok, (await Schrijf(f, "08:00", "13:00", 1, "Was nat")).Status);
      var uitslag = await inkoop.VaststellenAsync([new(f, 2), new(a, 1)], "Test", "t", null, ct);
      Assert.False(uitslag[0].Ok);
      Assert.Contains("al tijd geschreven", uitslag[0].Reden);
      Assert.True(uitslag[1].Ok);
      // een vervallen bon telt niet mee
      await using (var weg = bron.CreateCommand($"update werkbonnen set status = 'vervallen' where id = '{e}'")) await weg.ExecuteNonQueryAsync(ct);
      Assert.True((await inkoop.VaststellenAsync([new(f, 2)], "Test", "t", null, ct)).Single().Ok);
    }
    finally
    {
      await using var weg = new NpgsqlCommand($"drop database \"{naam}\" with (force)", admin);
      await weg.ExecuteNonQueryAsync();
    }
  }
}
