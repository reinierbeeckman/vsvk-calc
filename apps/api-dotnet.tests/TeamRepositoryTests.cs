using Microsoft.EntityFrameworkCore;
using Npgsql;
using Testcontainers.PostgreSql;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class TeamRepositoryTests
{
  [Fact]
  public async Task Absence_updates_are_versioned_and_stale_edits_are_rejected()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    await using (var seed = source.CreateCommand("""
      insert into user_information(keycloak_sub, display_name, job_title, is_active, version)
      values ($1, 'Sanne Bakker', 'Monteur', true, 1)
      """))
    {
      seed.Parameters.AddWithValue(employeeId);
      await seed.ExecuteNonQueryAsync();
    }

    await using var db = CreateContext(source);
    var repository = new TeamRepository(db);
    var created = await repository.CreateAbsenceAsync(
      new TeamAbsenceRequest("mw", employeeId, null, "Verlof",
        new DateOnly(2026, 11, 23), new DateOnly(2026, 11, 27)),
      "actor-1", null, CancellationToken.None);
    var absence = Assert.IsType<TeamAbsenceDto>(created.Absence);

    var saved = await repository.SaveAbsenceAsync(absence.Id, absence.Version,
      new TeamAbsenceRequest("mw", employeeId, null, "Ziek",
        new DateOnly(2026, 11, 23), new DateOnly(2026, 11, 27)),
      "actor-2", null, CancellationToken.None);
    Assert.Equal(2, saved.Absence!.Version);

    var stale = await repository.SaveAbsenceAsync(absence.Id, absence.Version,
      new TeamAbsenceRequest("mw", employeeId, null, "Verlof",
        new DateOnly(2026, 11, 23), new DateOnly(2026, 11, 27)),
      "actor-3", null, CancellationToken.None);
    Assert.True(stale.Conflict);
  }

  [Fact]
  public async Task Removing_a_day_from_the_middle_splits_the_absence_atomically()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    await using (var seed = source.CreateCommand("""
      insert into user_information(keycloak_sub, display_name, is_active, version)
      values ($1, 'Sanne Bakker', true, 1)
      """))
    {
      seed.Parameters.AddWithValue(employeeId);
      await seed.ExecuteNonQueryAsync();
    }

    await using var db = CreateContext(source);
    var repository = new TeamRepository(db);
    var created = await repository.CreateAbsenceAsync(
      new TeamAbsenceRequest("mw", employeeId, null, "Verlof",
        new DateOnly(2026, 11, 23), new DateOnly(2026, 11, 27)),
      "actor-1", null, CancellationToken.None);
    var original = Assert.IsType<TeamAbsenceDto>(created.Absence);

    var result = await repository.RemoveAbsenceDayAsync(original.Id, original.Version,
      new DateOnly(2026, 11, 25), "actor-2", null, CancellationToken.None);

    Assert.False(result.Conflict);
    Assert.NotNull(result.SplitId);
    Assert.Equal(new DateOnly(2026, 11, 23), result.Absence!.Van);
    Assert.Equal(new DateOnly(2026, 11, 24), result.Absence.Tot);
    var remaining = await repository.ListAbsencesAsync(
      new DateOnly(2026, 11, 23), new DateOnly(2026, 11, 27), null, CancellationToken.None);
    var second = Assert.Single(remaining, item => item.Id == result.SplitId);
    Assert.Equal(new DateOnly(2026, 11, 26), second.Van);
    Assert.Equal(new DateOnly(2026, 11, 27), second.Tot);
  }

  private static VsvkDbContext CreateContext(NpgsqlDataSource source) =>
    new(new DbContextOptionsBuilder<VsvkDbContext>().UseNpgsql(source).Options);
}
