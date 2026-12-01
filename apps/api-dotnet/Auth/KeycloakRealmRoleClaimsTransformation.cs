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

  public KeycloakRealmRoleClaimsTransformation(IHostEnvironment environment, IConfiguration configuration)
    : this(environment, configuration, null, null)
  {
  }

  public KeycloakRealmRoleClaimsTransformation(
    IHostEnvironment environment, IConfiguration configuration, PlanningRechtenCache? rechtenCache,
    ILogger<KeycloakRealmRoleClaimsTransformation>? logger)
  {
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

    return principal;
  }
}
