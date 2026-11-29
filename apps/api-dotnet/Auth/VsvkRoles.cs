using System.Security.Claims;
using System.Text.Json;

namespace Vsvk.Api.Auth;

public enum TeamPermission
{
  Afwezigheid,
  Certificaten,
  Loon
}

public enum TeamAccess
{
  None,
  View,
  Edit
}

public static class VsvkRoles
{
  public const string Default = "default-roles-vsvk";
  public const string Development = "development";
  public const string Directie = "directie";
  public const string Finance = "finance";
  public const string Operationeel = "operationeel";
  public const string Planning = "planning";

  public static bool IsApplicationUser(ClaimsPrincipal user) =>
    user.IsInRole(Default) || HasDefaultRealmRole(user);

  private static bool HasDefaultRealmRole(ClaimsPrincipal user)
  {
    foreach (var realmAccess in user.FindAll("realm_access"))
    {
      try
      {
        using var document = JsonDocument.Parse(realmAccess.Value);
        if (document.RootElement.ValueKind == JsonValueKind.Object
            && document.RootElement.TryGetProperty("roles", out var roles)
            && roles.ValueKind == JsonValueKind.Array
            && roles.EnumerateArray().Any(role =>
              role.ValueKind == JsonValueKind.String
              && string.Equals(role.GetString(), Default, StringComparison.Ordinal)))
        {
          return true;
        }
      }
      catch (JsonException)
      {
        // Invalid role claims do not grant application access.
      }
    }

    return false;
  }

  public static bool HasOrganizationWideAccess(ClaimsPrincipal user) =>
    user.IsInRole(Directie);

  public static bool CanManagePlanning(ClaimsPrincipal user) =>
    IsApplicationUser(user) && (user.IsInRole(Planning) || user.IsInRole(Directie));

  public static bool CanEditWorkOrders(ClaimsPrincipal user) =>
    IsApplicationUser(user) && user.IsInRole(Planning);

  public static bool CanViewFinancialVestigingData(ClaimsPrincipal user) =>
    user.IsInRole(Directie) || user.IsInRole(Finance);

  public static TeamAccess GetTeamAccess(ClaimsPrincipal user, TeamPermission permission)
  {
    if (!IsApplicationUser(user)) return TeamAccess.None;
    if (user.IsInRole(Directie)) return TeamAccess.Edit;

    return permission switch
    {
      TeamPermission.Afwezigheid when user.IsInRole(Planning) => TeamAccess.Edit,
      TeamPermission.Afwezigheid when user.IsInRole(Operationeel) => TeamAccess.View,
      TeamPermission.Certificaten when user.IsInRole(Planning) || user.IsInRole(Operationeel) => TeamAccess.View,
      TeamPermission.Loon when user.IsInRole(Finance) => TeamAccess.Edit,
      _ => TeamAccess.None
    };
  }

  public static string? GetVestiging(ClaimsPrincipal user) =>
    user.FindFirstValue("vestiging")
    ?? user.FindFirstValue("vsvk_vestiging")
    ?? user.FindFirstValue("branch")
    ?? user.FindFirstValue("branch_id");

  public static bool HasRequiredVestigingScope(ClaimsPrincipal user) =>
    HasOrganizationWideAccess(user) || !string.IsNullOrWhiteSpace(GetVestiging(user));
}
