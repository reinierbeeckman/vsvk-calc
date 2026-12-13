using Npgsql;
using Testcontainers.PostgreSql;
using Vsvk.Api.Db;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class TeamMigrationTests
{
  [Fact]
  public async Task Team_migration_creates_versioned_absences_and_inspection_data_repeatably()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    var migrator = new DatabaseMigrator(source);
    await migrator.MigrateAsync();

    await migrator.MigrateTeamAsync();
    await migrator.MigrateTeamAsync();

    await using var command = source.CreateCommand("""
      select
        to_regclass('afwezigheden') is not null,
        to_regclass('team_audit_events') is not null,
        exists(select 1 from information_schema.columns where table_name = 'afwezigheden' and column_name = 'version'),
        exists(select 1 from information_schema.columns where table_name = 'materieel' and column_name = 'keuring_geldig_tot'),
        exists(select 1 from information_schema.columns where table_name = 'materieel' and column_name = 'is_active'),
        (select signaal_dagen = 60 from team_instellingen where id = 1),
        exists(select 1 from pg_indexes where indexname = 'ix_afwezigheden_resource_period'),
        exists(select 1 from pg_indexes where indexname = 'ix_afwezigheden_period')
      """);
    await using var reader = await command.ExecuteReaderAsync();
    Assert.True(await reader.ReadAsync());
    for (var index = 0; index < 8; index++) Assert.True(reader.GetBoolean(index));
  }
}
