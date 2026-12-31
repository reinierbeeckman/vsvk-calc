using System.Security.Claims;
using System.Text.Json;

namespace Vsvk.Api.Auth;

public enum TeamPermission
{
  Afwezigheid,
  AfwezigheidInhuur,
  AfwezigheidReden,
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

  /*
   * Planning: zodra de API de rechtenmatrix heeft geladen (KeycloakRealmRoleClaimsTransformation met
   * PlanningRechtenCache, altijd zo in Program.cs) bepaalt alleen die matrix de toegang. De oude rollen hieronder
   * gelden alleen nog voor hosts zonder die transformatie (tests met een eigen authenticatieschema).
   */
  public static bool CanManagePlanning(ClaimsPrincipal user) =>
    IsApplicationUser(user) && (PlanningRechten.IsGeladen(user)
      ? PlanningRechten.HeeftToegang(user)
      : user.IsInRole(Planning) || user.IsInRole(Directie));

  public static bool CanEditWorkOrders(ClaimsPrincipal user) =>
    IsApplicationUser(user) && (PlanningRechten.IsGeladen(user)
      ? PlanningRechten.Niveau(user, "wk.wo") == PlanningNiveau.Bewerk ||
        PlanningRechten.Niveau(user, "pb.bord") == PlanningNiveau.Bewerk
      : user.IsInRole(Planning));

  /// <summary>
  /// Werkbonnen maken en hun status bijhouden: wie werkopdrachten mag wijzigen, of Bewerken heeft op Maken &amp; printen
  /// of Binnen &amp; digitaliseren (de bonnenmaker). Geeft geen recht om de planning zelf te wijzigen.
  /// </summary>
  public static bool CanEditWorkSlips(ClaimsPrincipal user) =>
    CanEditWorkOrders(user) || (IsApplicationUser(user) && PlanningRechten.IsGeladen(user) &&
      (PlanningRechten.Niveau(user, "wb.maak") == PlanningNiveau.Bewerk ||
       PlanningRechten.Niveau(user, "wb.binnen") == PlanningNiveau.Bewerk));

  /// <summary>Recht op een onderdeel van de planning; zonder geladen matrix alleen directie (oude regel).</summary>
  public static bool HasPlanningRecht(ClaimsPrincipal user, string onderdeel, PlanningNiveau minimum) =>
    IsApplicationUser(user) && (PlanningRechten.IsGeladen(user)
      ? PlanningRechten.Niveau(user, onderdeel) >= minimum
      : user.IsInRole(Directie));

  /// <summary>
  /// Artikelcatalogus (Lijsten › Materiaal) wijzigen: directie, of Bewerken op de lijst. Wie mag wijzigen ziet ook
  /// inactief materiaal, anders is het na uitzetten niet meer aan te zetten.
  /// </summary>
  public static bool CanManageArticles(ClaimsPrincipal user) =>
    user.IsInRole(Directie) || (PlanningRechten.IsGeladen(user) && HasPlanningRecht(user, "l.artikelen", PlanningNiveau.Bewerk));

  /// <summary>
  /// Records in de planningslijsten toevoegen of wijzigen: Bewerken op het lijstonderdeel. Zonder geladen matrix
  /// (alleen hosts zonder de rechtentransformatie) geldt de oude ontwikkelregel.
  /// </summary>
  public static bool CanEditPlanningRecords(ClaimsPrincipal user, string onderdeel, bool developmentAccess) =>
    IsApplicationUser(user) && (PlanningRechten.IsGeladen(user)
      ? PlanningRechten.Niveau(user, onderdeel) == PlanningNiveau.Bewerk
      : developmentAccess && user.IsInRole(Development));

  public static bool IsPlanningBeheerder(ClaimsPrincipal user) =>
    IsApplicationUser(user) && PlanningRechten.IsBeheerder(user);

  public static bool CanViewFinancialVestigingData(ClaimsPrincipal user) =>
    user.IsInRole(Directie) || user.IsInRole(Finance);

  public static TeamAccess GetTeamAccess(ClaimsPrincipal user, TeamPermission permission)
  {
    if (!IsApplicationUser(user)) return TeamAccess.None;
    if (PlanningRechten.IsGeladen(user))
    {
      return PlanningRechten.Niveau(user, permission switch
      {
        TeamPermission.Afwezigheid => "team.afw",
        TeamPermission.AfwezigheidInhuur => "team.afwinh",
        TeamPermission.AfwezigheidReden => "team.reden",
        TeamPermission.Certificaten => "team.cert",
        _ => "team.loon"
      }) switch
      {
        PlanningNiveau.Bewerk => TeamAccess.Edit,
        PlanningNiveau.Bekijk => TeamAccess.View,
        _ => TeamAccess.None
      };
    }
    if (user.IsInRole(Directie)) return TeamAccess.Edit;

    return permission switch
    {
      TeamPermission.Afwezigheid or TeamPermission.AfwezigheidInhuur or TeamPermission.AfwezigheidReden
        when user.IsInRole(Planning) => TeamAccess.Edit,
      TeamPermission.Afwezigheid or TeamPermission.AfwezigheidInhuur or TeamPermission.AfwezigheidReden
        when user.IsInRole(Operationeel) => TeamAccess.View,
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

  /// <summary>
  /// Keycloak-claim "groups". De JWT-handler van .NET hernoemt die standaard naar het SOAP-claimtype hieronder,
  /// dus beide (en "group") tellen.
  /// </summary>
  public static bool IsGroepClaim(string type) =>
    type is "groups" or "group" or "http://schemas.xmlsoap.org/claims/Group";

  public static List<string> Groepen(ClaimsPrincipal user) =>
    user.FindAll(claim => IsGroepClaim(claim.Type)).Select(claim => claim.Value).Where(v => !string.IsNullOrWhiteSpace(v)).ToList();

  public static bool HasRequiredVestigingScope(ClaimsPrincipal user) =>
    HasOrganizationWideAccess(user) || !string.IsNullOrWhiteSpace(GetVestiging(user));
}
