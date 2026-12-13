using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Hosting;
using Vsvk.Api.Services;

namespace Vsvk.Api.Auth;

/// <summary>
/// Keycloak puts realm roles in the nested claim: realm_access.roles[].
/// ASP.NET expects role claims to be flattened to ClaimTypes.Role.
/// Daarna worden de rechten van de planning bepaald: elke Keycloak-realmrol wordt (lowercase) vergeleken met
/// de rolnamen op het scherm Rollen &amp; rechten; bij meerdere rollen telt per onderdeel het hoogste recht.
/// </summary>
public sealed class KeycloakRealmRoleClaimsTransformation : IClaimsTransformation
{
  private const string DevelopmentIssuer = "vsvk-development";
  private readonly IHostEnvironment environment;
  private readonly IConfiguration configuration;
  private readonly PlanningRechtenCache? rechtenCache;
  private readonly ILogger<KeycloakRealmRoleClaimsTransformation>? logger;
  private readonly VestigingCache? vestigingCache;

  public KeycloakRealmRoleClaimsTransformation(IHostEnvironment environment, IConfiguration configuration)
    : this(environment, configuration, null, null)
  {
  }

  public KeycloakRealmRoleClaimsTransformation(
    IHostEnvironment environment, IConfiguration configuration, PlanningRechtenCache? rechtenCache,
    ILogger<KeycloakRealmRoleClaimsTransformation>? logger)
    : this(environment, configuration, rechtenCache, logger, null)
  {
  }

  public KeycloakRealmRoleClaimsTransformation(
    IHostEnvironment environment, IConfiguration configuration, PlanningRechtenCache? rechtenCache,
    ILogger<KeycloakRealmRoleClaimsTransformation>? logger, VestigingCache? vestigingCache)
  {
    this.vestigingCache = vestigingCache;
    this.environment = environment;
    this.configuration = configuration;
    this.rechtenCache = rechtenCache;
    this.logger = logger;
  }

  public async Task<ClaimsPrincipal> TransformAsync(ClaimsPrincipal principal)
  {
    var identity = principal.Identity as ClaimsIdentity;
    if (identity is null || identity.IsAuthenticated != true)
    {
      return principal;
    }

    var realmRoles = new List<string>();
    var realmAccess = principal.FindFirst("realm_access")?.Value;
    if (!string.IsNullOrWhiteSpace(realmAccess))
    {
      try
      {
        using var doc = JsonDocument.Parse(realmAccess);
        if (doc.RootElement.ValueKind == JsonValueKind.Object
            && doc.RootElement.TryGetProperty("roles", out var rolesElement) && rolesElement.ValueKind == JsonValueKind.Array)
        {
          foreach (var roleEl in rolesElement.EnumerateArray())
          {
            if (roleEl.ValueKind != JsonValueKind.String) continue;
            var role = roleEl.GetString();
            if (string.IsNullOrWhiteSpace(role)) continue;
            realmRoles.Add(role);
            if (!principal.IsInRole(role))
            {
              identity.AddClaim(new Claim(ClaimTypes.Role, role));
            }
          }
        }
      }
      catch (JsonException)
      {
      }
    }

    var developmentAccess = environment.IsDevelopment() && configuration.GetValue<bool>("DevelopmentAccess:Enabled")
      && principal.IsInRole(VsvkRoles.Development) && VsvkRoles.IsApplicationUser(principal);
    if (developmentAccess && !principal.IsInRole(VsvkRoles.Directie))
    {
      identity.AddClaim(new Claim(ClaimTypes.Role, VsvkRoles.Directie, ClaimValueTypes.String, DevelopmentIssuer));
    }

    if (rechtenCache is not null && VsvkRoles.IsApplicationUser(principal) && !PlanningRechten.IsGeladen(principal))
    {
      var keycloakRollen = realmRoles.Concat(principal.FindAll(ClaimTypes.Role)
        .Where(claim => claim.Issuer != DevelopmentIssuer).Select(claim => claim.Value));
      PlanningEffectieveRechten rechten;
      try
      {
        var matrix = await rechtenCache.GetAsync(CancellationToken.None);
        rechten = PlanningRechten.Bereken(keycloakRollen, matrix, beheerderOverride: developmentAccess);
      }
      catch (Exception exception) when (exception is not OperationCanceledException)
      {
        // Fail-safe: zonder rechtenmatrix krijgt niemand rechten in de planning.
        logger?.LogError(exception, "Rechten van de planning konden niet worden geladen.");
        rechten = PlanningRechten.Geen;
      }
      PlanningRechten.VoegClaimsToe(identity, rechten);
    }

    await VestigingUitGroepAsync(principal, identity);
    return principal;
  }

  /// <summary>
  /// Zonder vestigingsattribuut (claim "vestiging") geldt het lidmaatschap van een Keycloak-groep met de naam van een
  /// vestiging (claim "groups" via de Group Membership-mapper). Een expliciet attribuut gaat altijd voor.
  /// </summary>
  private async Task VestigingUitGroepAsync(ClaimsPrincipal principal, ClaimsIdentity identity)
  {
    if (vestigingCache is null || !string.IsNullOrWhiteSpace(VsvkRoles.GetVestiging(principal))) return;
    var groepen = new List<string>();
    foreach (var claim in principal.FindAll(c => VsvkRoles.IsGroepClaim(c.Type)))
    {
      var waarde = claim.Value?.Trim();
      if (string.IsNullOrEmpty(waarde)) continue;
      if (waarde.StartsWith('['))
      {
        try
        {
          using var doc = JsonDocument.Parse(waarde);
          groepen.AddRange(doc.RootElement.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.String).Select(e => e.GetString()!));
        }
        catch (JsonException) { }
      }
      else groepen.Add(waarde);
    }
    if (groepen.Count == 0) return;
    try
    {
      var vestiging = VestigingCache.KiesUitGroepen(groepen, await vestigingCache.GetAsync(CancellationToken.None));
      if (vestiging is not null) identity.AddClaim(new Claim("vestiging", vestiging, ClaimValueTypes.String, "vsvk-groep"));
      else logger?.LogWarning("Geen (of meer dan één) vestiging gevonden in Keycloak-groepen {Groepen}.", string.Join(", ", groepen));
    }
    catch (Exception exception) when (exception is not OperationCanceledException)
    {
      logger?.LogError(exception, "Vestigingen konden niet worden geladen voor de groepskoppeling.");
    }
  }
}
