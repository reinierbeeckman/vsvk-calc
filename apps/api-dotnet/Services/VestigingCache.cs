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
  /// Het laatste deel van het pad wordt vergeleken met de vestigingsnaam of het id. Vergelijken gebeurt op letters en cijfers
  /// (hoofdletters, spaties en leestekens genegeerd: "VSVK Pijnacker B.V." = "vsvk pijnacker bv"). Lukt dat niet, dan telt een
  /// unieke vestiging waarvan de naam in de groepsnaam zit of andersom ("Pijnacker" ↔ "VSVK Pijnacker B.V.").
  /// Precies één vestiging → die naam; geen of meerdere → null.
  /// </summary>
  public static string? KiesUitGroepen(IEnumerable<string> groepen, IEnumerable<(Guid Id, string Naam)> vestigingen)
  {
    var namen = groepen.Select(groep => groep.Trim().TrimEnd('/').Split('/').Last().Trim()).Where(naam => naam.Length > 0).ToList();
    var sleutels = namen.Select(Sleutel).Where(k => k.Length > 0).ToHashSet(StringComparer.Ordinal);
    var lijst = vestigingen.ToList();
    var exact = lijst.Where(v => sleutels.Contains(Sleutel(v.Naam)) || namen.Contains(v.Id.ToString(), StringComparer.OrdinalIgnoreCase))
      .Select(v => v.Naam).Distinct(StringComparer.Ordinal).ToList();
    if (exact.Count > 0) return exact.Count == 1 ? exact[0] : null;
    var deels = lijst.Where(v => Sleutel(v.Naam) is { Length: >= 4 } k && sleutels.Any(g => g.Length >= 4 && (g.Contains(k) || k.Contains(g))))
      .Select(v => v.Naam).Distinct(StringComparer.Ordinal).ToList();
    return deels.Count == 1 ? deels[0] : null;
  }

  private static string Sleutel(string tekst) =>
    new(tekst.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
}
