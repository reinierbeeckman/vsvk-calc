using Npgsql;
using NpgsqlTypes;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Db;

/// <summary>Lijsten › Ordernummers: lezen, toevoegen en wijzigen (versie in het update-predicaat). Nooit hard verwijderen: Actief uit.</summary>
public sealed class OrdernummerRepository(NpgsqlDataSource dataSource)
{
  private const string Select = """
    select o.id, o.klant_id, kl.bedrijfsnaam, o.nummer, o.projectleider, o.intern_nr, o.opmerking, o.actief,
      (select count(distinct w.werkopdracht_id)::int from werkopdracht_ordernummers w join werkopdrachten wo on wo.id = w.werkopdracht_id
        where wo.klant_id = o.klant_id and lower(btrim(w.nummer)) = lower(btrim(o.nummer))), o.version
    from klant_ordernummers o join klanten kl on kl.id = o.klant_id
    """;

  public static bool Geldig(OrdernummerWriteRequest request) =>
    request.KlantId > 0 && !string.IsNullOrWhiteSpace(request.Nummer) && request.Nummer.Trim().Length <= 100 &&
    (request.Projectleider?.Length ?? 0) <= 255 && (request.InternNr?.Length ?? 0) <= 100 && (request.Opmerking?.Length ?? 0) <= 500;

  public async Task<List<OrdernummerDto>> LijstAsync(int? klantId, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand($"{Select} where (@klant::int is null or o.klant_id = @klant::int) order by kl.bedrijfsnaam, o.nummer", connection);
    command.Parameters.Add(new NpgsqlParameter("klant", NpgsqlDbType.Integer) { Value = (object?)klantId ?? DBNull.Value });
    return await LeesAsync(command, cancellationToken);
  }

  public async Task<OrdernummerDto?> GetAsync(Guid id, CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    return await GetAsync(connection, id, cancellationToken);
  }

  private static async Task<OrdernummerDto?> GetAsync(NpgsqlConnection connection, Guid id, CancellationToken cancellationToken)
  {
    await using var command = new NpgsqlCommand($"{Select} where o.id = @id", connection);
    command.Parameters.AddWithValue("id", id);
    return (await LeesAsync(command, cancellationToken)).FirstOrDefault();
  }

  public async Task<List<OrdernummerKlantDto>> KlantenAsync(CancellationToken cancellationToken)
  {
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    await using var command = new NpgsqlCommand("select id, bedrijfsnaam from klanten order by bedrijfsnaam", connection);
    var lijst = new List<OrdernummerKlantDto>();
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken)) lijst.Add(new(reader.GetInt32(0), reader.GetString(1)));
    return lijst;
  }

  /// <summary>Toevoegen; bestaat het nummer al bij deze klant, dan Dubbel (409).</summary>
  public async Task<FacturatieResultaat<OrdernummerDto>> MaakAsync(OrdernummerWriteRequest request, CancellationToken cancellationToken)
  {
    if (!Geldig(request)) return new(FacturatieMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    try
    {
      await using var command = new NpgsqlCommand("""
        insert into klant_ordernummers (klant_id, nummer, projectleider, intern_nr, opmerking, actief)
        values (@klant, @nummer, @pl, @intern, @opm, @actief) returning id
        """, connection);
      Vul(command, request);
      var id = (Guid)(await command.ExecuteScalarAsync(cancellationToken))!;
      return new(FacturatieMutatie.Ok, await GetAsync(connection, id, cancellationToken));
    }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.UniqueViolation)
    {
      return new(FacturatieMutatie.Dubbel, null, $"Ordernummer {request.Nummer!.Trim()} bestaat al bij deze klant.");
    }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.ForeignKeyViolation)
    {
      return new(FacturatieMutatie.Ongeldig, null, "Onbekende klant.");
    }
  }

  public async Task<FacturatieResultaat<OrdernummerDto>> WijzigAsync(Guid id, long version, OrdernummerWriteRequest request, CancellationToken cancellationToken)
  {
    if (!Geldig(request)) return new(FacturatieMutatie.Ongeldig, null);
    await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
    try
    {
      await using var command = new NpgsqlCommand("""
        update klant_ordernummers set klant_id = @klant, nummer = @nummer, projectleider = @pl, intern_nr = @intern, opmerking = @opm,
          actief = @actief, gewijzigd_op = now(), version = version + 1
        where id = @id and version = @version
        """, connection);
      Vul(command, request);
      command.Parameters.AddWithValue("id", id);
      command.Parameters.AddWithValue("version", version);
      if (await command.ExecuteNonQueryAsync(cancellationToken) == 0)
        return await GetAsync(connection, id, cancellationToken) is null ? new(FacturatieMutatie.NietGevonden, null) : new(FacturatieMutatie.Conflict, null);
      return new(FacturatieMutatie.Ok, await GetAsync(connection, id, cancellationToken));
    }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.UniqueViolation)
    {
      return new(FacturatieMutatie.Dubbel, null, $"Ordernummer {request.Nummer!.Trim()} bestaat al bij deze klant.");
    }
  }

  private static void Vul(NpgsqlCommand command, OrdernummerWriteRequest request)
  {
    command.Parameters.AddWithValue("klant", request.KlantId);
    command.Parameters.AddWithValue("nummer", request.Nummer!.Trim());
    VerkoopRepository.Nul(command.Parameters, "pl", NpgsqlDbType.Varchar, ProformaRepository.NullIfEmpty(request.Projectleider));
    VerkoopRepository.Nul(command.Parameters, "intern", NpgsqlDbType.Varchar, ProformaRepository.NullIfEmpty(request.InternNr));
    VerkoopRepository.Nul(command.Parameters, "opm", NpgsqlDbType.Varchar, ProformaRepository.NullIfEmpty(request.Opmerking));
    command.Parameters.AddWithValue("actief", request.Actief ?? true);
  }

  private static async Task<List<OrdernummerDto>> LeesAsync(NpgsqlCommand command, CancellationToken cancellationToken)
  {
    var lijst = new List<OrdernummerDto>();
    await using var reader = await command.ExecuteReaderAsync(cancellationToken);
    while (await reader.ReadAsync(cancellationToken))
    {
      var version = reader.GetInt64(9);
      lijst.Add(new(reader.GetGuid(0), reader.GetInt32(1), reader.GetString(2), reader.GetString(3), ProformaRepository.Str(reader, 4),
        ProformaRepository.Str(reader, 5), ProformaRepository.Str(reader, 6), reader.GetBoolean(7), reader.GetInt32(8), version, StrongEtag.Format(version)));
    }
    return lijst;
  }
}
