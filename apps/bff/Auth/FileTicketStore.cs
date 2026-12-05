using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;

namespace Vsvk.Bff.Auth;

/// <summary>
/// Sessies (claims + Keycloak-tokens) aan de serverkant, versleuteld op schijf naast de Data Protection-sleutels.
/// Het cookie bevat alleen nog een sessiesleutel. Zonder dit groeide het cookie (id-, access- en refresh-token met
/// groepen en rollen) tot boven de headerlimiet van de webserver ("Size of a request header field exceeds server limit").
/// </summary>
public sealed class FileTicketStore : ITicketStore
{
  private static readonly TimeSpan Bewaar = TimeSpan.FromDays(14);
  private readonly string map;
  private readonly IDataProtector protector;
  private readonly ILogger<FileTicketStore> logger;
  private DateTimeOffset opgeruimdOp = DateTimeOffset.MinValue;

  public FileTicketStore(string map, IDataProtectionProvider provider, ILogger<FileTicketStore> logger)
  {
    this.map = map;
    this.logger = logger;
    protector = provider.CreateProtector("Vsvk.Bff.Sessies.v1");
    Directory.CreateDirectory(map);
  }

  public async Task<string> StoreAsync(AuthenticationTicket ticket)
  {
    var key = Guid.NewGuid().ToString("N");
    await RenewAsync(key, ticket);
    Opruimen();
    return key;
  }

  public async Task RenewAsync(string key, AuthenticationTicket ticket)
  {
    var pad = Pad(key);
    if (pad is null) return;
    var data = protector.Protect(TicketSerializer.Default.Serialize(ticket));
    var tijdelijk = pad + "." + Guid.NewGuid().ToString("N") + ".tmp";
    await File.WriteAllBytesAsync(tijdelijk, data);
    File.Move(tijdelijk, pad, overwrite: true);
  }

  public async Task<AuthenticationTicket?> RetrieveAsync(string key)
  {
    var pad = Pad(key);
    if (pad is null || !File.Exists(pad)) return null;
    try
    {
      var ticket = TicketSerializer.Default.Deserialize(protector.Unprotect(await File.ReadAllBytesAsync(pad)));
      if (ticket?.Properties.ExpiresUtc is { } verloopt && verloopt < DateTimeOffset.UtcNow) { await RemoveAsync(key); return null; }
      return ticket;
    }
    catch (Exception error) when (error is IOException or System.Security.Cryptography.CryptographicException or InvalidOperationException)
    {
      logger.LogWarning(error, "Sessie {Key} kon niet worden gelezen; opnieuw inloggen nodig.", key);
      return null;
    }
  }

  public Task RemoveAsync(string key)
  {
    var pad = Pad(key);
    try { if (pad is not null) File.Delete(pad); } catch (IOException) { }
    return Task.CompletedTask;
  }

  private string? Pad(string key) =>
    key.Length == 32 && key.All(Uri.IsHexDigit) ? Path.Combine(map, key + ".ses") : null;

  /// <summary>Hooguit één keer per uur: sessies die langer dan 14 dagen niet zijn bijgewerkt verwijderen.</summary>
  private void Opruimen()
  {
    if (DateTimeOffset.UtcNow - opgeruimdOp < TimeSpan.FromHours(1)) return;
    opgeruimdOp = DateTimeOffset.UtcNow;
    try
    {
      foreach (var bestand in Directory.EnumerateFiles(map, "*.ses"))
        if (DateTime.UtcNow - File.GetLastWriteTimeUtc(bestand) > Bewaar) File.Delete(bestand);
    }
    catch (IOException error) { logger.LogWarning(error, "Opruimen van oude sessies mislukt."); }
  }
}
