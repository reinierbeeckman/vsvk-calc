using Npgsql;
using Vsvk.Api.Auth;

namespace Vsvk.Api.Endpoints;

/// <summary>Stand van de lopende uitrol (bouwen, uitrollen, klaar, mislukt); alleen gevuld door de acceptatie-workflow.</summary>
public sealed record DeployStatusDto(string Fase, string? Sha, DateTimeOffset Bijgewerkt);

/// <summary>
/// De header toont hiermee een statusbalk tijdens een nieuwe versie. De workflow schrijft de stand weg;
/// zonder rij (of zonder tabel) is er niets te melden: 204.
/// </summary>
public static class DeployStatusEndpoints
{
  public static WebApplication MapDeployStatusEndpoints(this WebApplication app)
  {
    app.MapGet("/api/status/deploy", async (NpgsqlDataSource dataSource, HttpContext http, CancellationToken cancellationToken) =>
    {
      http.Response.Headers.CacheControl = "no-store";
      try
      {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("select fase, sha, bijgewerkt from deploy_status where id = 1", connection);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken)) return Results.NoContent();
        return Results.Ok(new DeployStatusDto(reader.GetString(0), reader.IsDBNull(1) ? null : reader.GetString(1),
          reader.GetFieldValue<DateTimeOffset>(2)));
      }
      catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.UndefinedTable)
      {
        return Results.NoContent();
      }
    }).RequireAuthorization(VsvkRoles.Default)
      .WithSummary("Stand van de lopende uitrol voor de statusbalk in de header")
      .Produces<DeployStatusDto>(200).Produces(204).Produces(401);
    return app;
  }
}
