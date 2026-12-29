using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Db;

/// <summary>Wat iemand mag zien: alles (developer, directie) of alleen de eigen vestiging. Ik = de Keycloak-sub.</summary>
public sealed record BevindingBereik(bool Alles, Guid? Eigen, string Ik);

/// <summary>
/// Bevindingen uit het testen. Elke leesactie filtert op het bereik, zodat een bevinding van een andere vestiging niet
/// bestaat voor wie hem niet mag zien. De status wijzigt met de versie in het update-predicaat, samen met de regel in het verloop.
/// </summary>
public sealed class BevindingRepository(NpgsqlDataSource dataSource)
{
  private const string Zichtbaar = "(@alles or b.vestiging_id = @eigen)";

  public async Task<List<BevindingDto>> LijstAsync(BevindingBereik bereik, Guid? vestigingId, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = Lees(connection, "(@vest is null or b.vestiging_id = @vest)", bereik);
    Uuid(command, "vest", vestigingId);
    return await LeesAsync(command, cancellationToken);
  }

  public async Task<BevindingDetailDto?> GetAsync(Guid id, BevindingBereik bereik, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = Lees(connection, "b.id = @id", bereik);
    command.Parameters.AddWithValue("id", id);
    var bevinding = (await LeesAsync(command, cancellationToken)).FirstOrDefault();
    if (bevinding is null) return null;
    await using var regels = new NpgsqlCommand("select id, soort, tekst, door, op from bevinding_regels where bevinding_id = @id order by id", connection);
    regels.Parameters.AddWithValue("id", id);
    var verloop = new List<BevindingRegelDto>();
    await using var reader = await regels.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
      verloop.Add(new(reader.GetInt64(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetFieldValue<DateTimeOffset>(4)));
    return new(bevinding, verloop);
  }

  public async Task<(byte[] Inhoud, string Type)?> AfbeeldingAsync(Guid id, BevindingBereik bereik, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand($"""
      select a.inhoud, a.type from bevinding_afbeeldingen a join bevindingen b on b.id = a.bevinding_id where b.id = @id and {Zichtbaar}
      """, connection);
    command.Parameters.AddWithValue("id", id);
    Bereik(command, bereik);
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    return await reader.ReadAsync(cancellationToken) ? (reader.GetFieldValue<byte[]>(0), reader.GetString(1)) : null;
  }

  /// <summary>Nieuwe bevinding met eventuele schermafbeelding in één transactie. Null = onbekende vestiging.</summary>
  public async Task<Guid?> MaakAsync(BevindingMaakRequest request, Guid vestigingId, string melderId, string melder,
    (byte[] Inhoud, string Type)? afbeelding, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    try
    {
      await using var command = new NpgsqlCommand("""
        insert into bevindingen (vestiging_id, titel, omschrijving, soort, scherm, ernst, melder_id, melder)
        values (@vest, @titel, @oms, @soort, @scherm, @ernst, @melderId, @melder) returning id
        """, connection, transaction);
      command.Parameters.AddWithValue("vest", vestigingId);
      command.Parameters.AddWithValue("titel", request.Titel!.Trim());
      command.Parameters.AddWithValue("oms", request.Omschrijving?.Trim() ?? "");
      command.Parameters.AddWithValue("soort", request.Soort!);
      command.Parameters.AddWithValue("scherm", request.Scherm!.Trim());
      command.Parameters.AddWithValue("ernst", request.Ernst!);
      command.Parameters.AddWithValue("melderId", melderId);
      command.Parameters.AddWithValue("melder", melder);
      var id = (Guid)(await command.ExecuteScalarAsync(cancellationToken))!;
      if (afbeelding is { } beeld)
      {
        await using var bestand = new NpgsqlCommand("insert into bevinding_afbeeldingen (bevinding_id, inhoud, type) values (@id, @inhoud, @type)", connection, transaction);
        bestand.Parameters.AddWithValue("id", id);
        bestand.Parameters.AddWithValue("inhoud", beeld.Inhoud);
        bestand.Parameters.AddWithValue("type", beeld.Type);
        await bestand.ExecuteNonQueryAsync(cancellationToken);
      }
      await transaction.CommitAsync(cancellationToken);
      return id;
    }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.ForeignKeyViolation)
    {
      return null;
    }
  }

  /// <summary>False = de versie is verouderd (of de bevinding is weg); er is dan niets gewijzigd.</summary>
  public async Task<bool> StatusAsync(Guid id, long version, string status, string door, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("update bevindingen set status = @status, version = version + 1 where id = @id and version = @version", connection, transaction);
    command.Parameters.AddWithValue("status", status);
    command.Parameters.AddWithValue("id", id);
    command.Parameters.AddWithValue("version", version);
    if (await command.ExecuteNonQueryAsync(cancellationToken) == 0) return false;
    await RegelAsync(connection, transaction, id, "status", status, door, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return true;
  }

  /// <summary>Een reactie is een eigen regel: reacties overschrijven elkaar niet en raken de versie van de bevinding niet.</summary>
  public async Task ReactieAsync(Guid id, string tekst, string door, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await RegelAsync(connection, null, id, "reactie", tekst, door, cancellationToken);
  }

  private static async Task RegelAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid id, string soort, string tekst, string door, CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand("insert into bevinding_regels (bevinding_id, soort, tekst, door) values (@id, @soort, @tekst, @door)", connection, transaction);
    command.Parameters.AddWithValue("id", id);
    command.Parameters.AddWithValue("soort", soort);
    command.Parameters.AddWithValue("tekst", tekst);
    command.Parameters.AddWithValue("door", door);
    await command.ExecuteNonQueryAsync(cancellationToken);
  }

  private static NpgsqlCommand Lees(NpgsqlConnection connection, string filter, BevindingBereik bereik)
  {
    var command = new NpgsqlCommand($"""
      select b.id, b.nummer, b.vestiging_id, v.naam, b.titel, b.omschrijving, b.soort, b.scherm, b.ernst, b.status, b.melder,
        b.melder_id = @ik, b.aangemaakt_op, exists (select 1 from bevinding_afbeeldingen a where a.bevinding_id = b.id),
        (select count(*)::int from bevinding_regels r where r.bevinding_id = b.id and r.soort = 'reactie'), b.version
      from bevindingen b left join vestigingen v on v.id = b.vestiging_id
      where {filter} and {Zichtbaar}
      order by b.nummer desc
      """, connection);
    command.Parameters.AddWithValue("ik", bereik.Ik);
    Bereik(command, bereik);
    return command;
  }

  private static void Bereik(NpgsqlCommand command, BevindingBereik bereik)
  {
    command.Parameters.AddWithValue("alles", bereik.Alles);
    Uuid(command, "eigen", bereik.Eigen);
  }

  private static void Uuid(NpgsqlCommand command, string naam, Guid? waarde) =>
    command.Parameters.Add(new NpgsqlParameter(naam, NpgsqlDbType.Uuid) { Value = (object?)waarde ?? DBNull.Value });

  private static async Task<List<BevindingDto>> LeesAsync(NpgsqlCommand command, CancellationToken cancellationToken)
  {
    var lijst = new List<BevindingDto>();
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
    {
      var version = reader.GetInt64(15);
      lijst.Add(new(reader.GetGuid(0), reader.GetInt64(1), reader.IsDBNull(2) ? null : reader.GetGuid(2), reader.IsDBNull(3) ? null : reader.GetString(3),
        reader.GetString(4), reader.GetString(5), reader.GetString(6), reader.GetString(7), reader.GetString(8), reader.GetString(9),
        reader.GetString(10), reader.GetBoolean(11), reader.GetFieldValue<DateTimeOffset>(12), reader.GetBoolean(13), reader.GetInt32(14),
        version, StrongEtag.Format(version)));
    }
    return lijst;
  }
}
