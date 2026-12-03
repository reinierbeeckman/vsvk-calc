using Npgsql;

namespace Vsvk.Api.Services;

/// <summary>Vestigingen (id + naam) voor het koppelen van Keycloak-groepen aan een vestiging. Ververst elke 5 minuten.</summary>
public sealed class VestigingCache(NpgsqlDataSource dataSource)
{
  public static readonly TimeSpan Ttl = TimeSpan.FromMinutes(5);
  private readonly SemaphoreSlim gate = new(1, 1);
  private IReadOnlyList<(Guid Id, string Naam)>? lijst;
  private DateTimeOffset geladenOp;

  public async Task<IReadOnlyList<(Guid Id, string Naam)>> GetAsync(CancellationToken cancellationToken)
  {
    var huidig = Volatile.Read(ref lijst);
    if (huidig is not null && DateTimeOffset.UtcNow - geladenOp < Ttl) return huidig;
    await gate.WaitAsync(cancellationToken);
    try
    {
      if (lijst is not null && DateTimeOffset.UtcNow - geladenOp < Ttl) return lijst;
      var nieuw = new List<(Guid, string)>();
      await using var command = dataSource.CreateCommand("select id, naam from vestigingen");
      await using var reader = await command.ExecuteReaderAsync(cancellationToken);
      while (await reader.ReadAsync(cancellationToken)) nieuw.Add((reader.GetGuid(0), reader.GetString(1)));
      geladenOp = DateTimeOffset.UtcNow;
      Volatile.Write(ref lijst, nieuw);
      return nieuw;
    }
    finally
    {
      gate.Release();
    }
  }

  /// <summary>
  /// Kiest de vestiging uit Keycloak-groepen (claim "groups", met of zonder volledig pad, bijv. "/Vestigingen/VSVK Pijnacker B.V.").
  /// Het laatste deel van het pad wordt vergeleken met de vestigingsnaam (hoofdletters/spaties genegeerd) of het vestigings-id.
  /// Precies één vestiging → die naam; geen of meerdere → null (dan geen vestigingsbereik, zoals zonder attribuut).
  /// </summary>
  public static string? KiesUitGroepen(IEnumerable<string> groepen, IEnumerable<(Guid Id, string Naam)> vestigingen)
  {
    var namen = groepen.Select(groep => groep.Trim().TrimEnd('/').Split('/').Last().Trim())
      .Where(naam => naam.Length > 0).ToHashSet(StringComparer.OrdinalIgnoreCase);
    var gevonden = vestigingen.Where(v => namen.Contains(v.Naam.Trim()) || namen.Contains(v.Id.ToString()))
      .Select(v => v.Naam).Distinct(StringComparer.Ordinal).ToList();
    return gevonden.Count == 1 ? gevonden[0] : null;
  }
}
