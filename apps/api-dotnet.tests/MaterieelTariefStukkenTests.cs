using Npgsql;
using Testcontainers.PostgreSql;
using Vsvk.Api.Db;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class MaterieelTariefStukkenTests
{
  [Fact]
  public async Task Tariefafspraak_toont_precies_de_gekoppelde_stukken()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    Guid Id(int n) => Guid.Parse($"00000000-0000-0000-0000-0000000000{n:00}");
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{Id(41)}', 'Noord', 'Straat 1', '0000AA', 'Plaats', '010', 'n@example.test', '1', '1', 'NL00', 1);
      insert into materieelcategorie(id, naam) values ('{Id(42)}', 'Testoplegger');
      insert into materieel(id, zoeknaam, omschrijving, kenteken, standplaats_id, is_active) values
        ('{Id(51)}', ' DL009 ', 'Zeil', 'AA-01', '{Id(41)}', true), ('{Id(52)}', ' ', 'Dieplader', null, null, true),
        ('{Id(53)}', null, 'Afgevoerd', null, null, false), ('{Id(54)}', null, 'Niet gekoppeld', null, null, true);
      insert into materieel_tarieven(id, materieelcategorie_id, omschrijving, eenheid) values
        ('{Id(61)}', '{Id(42)}', 'Oplegger', 'uur'), ('{Id(62)}', '{Id(42)}', 'Leeg', 'uur');
      insert into materieel_tarief_koppeling(materieel_id, tarief_id, standaard) values
        ('{Id(51)}', '{Id(61)}', true), ('{Id(52)}', '{Id(61)}', false), ('{Id(53)}', '{Id(61)}', false);
      """))
      await seed.ExecuteNonQueryAsync();
    var repository = new MaterieelTariefRepository(source);

    var stukken = (await repository.StukkenAsync(Id(61), default))!;
    Assert.Equal(new[] { "Dieplader", "Zeil", "Afgevoerd" }, stukken.Select(stuk => stuk.Omschrijving!).ToArray());
    Assert.Equal(("AA-01", "Noord", true, true), (stukken[1].Kenteken!, stukken[1].Vestiging!, stukken[1].Actief, stukken[1].Standaard));
    Assert.Equal(new[] { null, "DL009", null }, stukken.Select(stuk => stuk.Code).ToArray());
    Assert.False(stukken[2].Actief);
    Assert.Equal(stukken.Count, Assert.Single(await repository.LijstAsync(Id(61), default)).AantalStukken);
    Assert.Empty((await repository.StukkenAsync(Id(62), default))!);
    Assert.Null(await repository.StukkenAsync(Guid.NewGuid(), default));
  }
}
