using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Db;

/// <summary>
/// Memo's per plandag. Lezen voor een dag geeft: alle open memo's tot en met die dag (ook van eerdere dagen, tot ze
/// zijn afgevinkt) en de afgevinkte memo's van die dag zelf. Wijzigen gaat met de versie in het update-predicaat.
/// </summary>
public sealed class PlanbordMemoRepository(NpgsqlDataSource dataSource)
{
  private const string Select = """
    select m.id, m.datum, m.vestiging_id, m.tekst, m.werkopdracht_id, w.nummer, m.aangemaakt_door, m.aangemaakt_op,
      m.klaar, m.klaar_op, m.klaar_door, m.version
    from planbord_memos m left join werkopdrachten w on w.id = m.werkopdracht_id
    """;

  public async Task<List<PlanbordMemoDto>> DagAsync(DateOnly datum, Guid? vestigingId, bool alleVestigingen, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand($"""
      {Select}
      where ((not m.klaar and m.datum <= @datum) or (m.klaar and m.datum = @datum))
        and (@alle or m.vestiging_id is null or m.vestiging_id = @vest)
      order by m.klaar, m.datum, m.aangemaakt_op
      """, connection);
    command.Parameters.AddWithValue("datum", datum);
    command.Parameters.AddWithValue("alle", alleVestigingen);
    command.Parameters.Add(new NpgsqlParameter("vest", NpgsqlDbType.Uuid) { Value = (object?)vestigingId ?? DBNull.Value });
    return await LeesAsync(command, cancellationToken);
  }

  public async Task<PlanbordMemoDto?> GetAsync(Guid id, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand($"{Select} where m.id = @id", connection);
    command.Parameters.AddWithValue("id", id);
    return (await LeesAsync(command, cancellationToken)).FirstOrDefault();
  }

  public async Task<PlanbordMemoDto?> MaakAsync(PlanbordMemoMaakRequest request, Guid? vestigingId, string door, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    try
    {
      await using var command = new NpgsqlCommand("""
        insert into planbord_memos (datum, vestiging_id, tekst, werkopdracht_id, aangemaakt_door)
        values (@datum, @vest, @tekst, @wo, @door) returning id
        """, connection);
      command.Parameters.AddWithValue("datum", request.Datum);
      command.Parameters.Add(new NpgsqlParameter("vest", NpgsqlDbType.Uuid) { Value = (object?)vestigingId ?? DBNull.Value });
      command.Parameters.AddWithValue("tekst", request.Tekst!.Trim());
      command.Parameters.Add(new NpgsqlParameter("wo", NpgsqlDbType.Uuid) { Value = (object?)request.WerkopdrachtId ?? DBNull.Value });
      command.Parameters.AddWithValue("door", door);
      var id = (Guid)(await command.ExecuteScalarAsync(cancellationToken))!;
      return await GetAsync(id, cancellationToken);
    }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.ForeignKeyViolation)
    {
      return null;
    }
  }

  /// <summary>Afvinken of weer openzetten. Null = niet gevonden, Conflict = versie verouderd.</summary>
  public async Task<(bool Gevonden, bool Conflict, PlanbordMemoDto? Memo)> KlaarAsync(Guid id, long version, bool klaar, string door, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("""
      update planbord_memos set klaar = @klaar, klaar_op = case when @klaar then now() end, klaar_door = case when @klaar then @door end,
        version = version + 1
      where id = @id and version = @version
      """, connection);
    command.Parameters.AddWithValue("klaar", klaar);
    command.Parameters.AddWithValue("door", door);
    command.Parameters.AddWithValue("id", id);
    command.Parameters.AddWithValue("version", version);
    if (await command.ExecuteNonQueryAsync(cancellationToken) == 0)
    {
      var bestaand = await GetAsync(id, cancellationToken);
      return (bestaand is not null, bestaand is not null, null);
    }
    return (true, false, await GetAsync(id, cancellationToken));
  }

  public async Task<(bool Gevonden, bool Conflict)> VerwijderAsync(Guid id, long version, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("delete from planbord_memos where id = @id and version = @version", connection);
    command.Parameters.AddWithValue("id", id);
    command.Parameters.AddWithValue("version", version);
    if (await command.ExecuteNonQueryAsync(cancellationToken) == 1) return (true, false);
    var bestaand = await GetAsync(id, cancellationToken);
    return (bestaand is not null, bestaand is not null);
  }

  private static async Task<List<PlanbordMemoDto>> LeesAsync(NpgsqlCommand command, CancellationToken cancellationToken)
  {
    var lijst = new List<PlanbordMemoDto>();
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
    {
      var version = reader.GetInt64(11);
      lijst.Add(new(reader.GetGuid(0), reader.GetFieldValue<DateOnly>(1), reader.IsDBNull(2) ? null : reader.GetGuid(2), reader.GetString(3),
        reader.IsDBNull(4) ? null : reader.GetGuid(4), reader.IsDBNull(5) ? null : reader.GetString(5), reader.IsDBNull(6) ? null : reader.GetString(6),
        reader.GetFieldValue<DateTimeOffset>(7), reader.GetBoolean(8), reader.IsDBNull(9) ? null : reader.GetFieldValue<DateTimeOffset>(9),
        reader.IsDBNull(10) ? null : reader.GetString(10), version, StrongEtag.Format(version)));
    }
    return lijst;
  }
}
