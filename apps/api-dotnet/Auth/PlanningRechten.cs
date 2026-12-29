using System.Security.Claims;

namespace Vsvk.Api.Auth;

/// <summary>Recht per onderdeel van de planning, zoals op het scherm Rollen &amp; rechten.</summary>
public enum PlanningNiveau
{
  Geen = 0,
  Bekijk = 1,
  Bewerk = 2
}

public sealed record PlanningOnderdeel(string Id, string Naam);

public sealed record PlanningHoofdonderdeel(string Id, string Naam, IReadOnlyList<PlanningOnderdeel> Sub);

public sealed record PlanningRolDefinitie(string Id, string Naam, bool Vast, bool Standaard);

public sealed record PlanningRechtenMatrix(
  IReadOnlyList<PlanningRolDefinitie> Rollen,
  IReadOnlyDictionary<string, IReadOnlyDictionary<string, PlanningNiveau>> Rechten,
  long Version);

public sealed record PlanningEffectieveRechten(
  IReadOnlyList<string> Rollen,
  bool Beheerder,
  IReadOnlyDictionary<string, PlanningNiveau> Rechten);

/// <summary>
/// Rechtenmatrix van de planning. Een gebruiker krijgt de rollen waarvan de naam (lowercase) exact gelijk is aan
/// een Keycloak-realmrol (lowercase). Bij meerdere rollen geldt per onderdeel het hoogste recht.
/// De beheerder mag altijd alles en is de enige die Rollen &amp; rechten beheert.
/// </summary>
public static class PlanningRechten
{
  public const string ClaimType = "vsvk_planning_recht";
  public const string BeheerderClaimType = "vsvk_planning_beheerder";
  public const string GeladenClaimType = "vsvk_planning_rechten_geladen";
  public const string RolClaimType = "vsvk_planning_rol";
  public const string Issuer = "vsvk-planning-rechten";
  public const string BeheerderId = "beheerder";
  public const string RollenOnderdeel = "l.rollen";

  public static readonly IReadOnlyList<PlanningHoofdonderdeel> Onderdelen =
  [
    new("overzicht", "Overzicht", [new("ov.taken", "Overzicht & signalen")]),
    new("werken", "Werkopdrachten", [new("wk.wo", "Werkopdrachten maken & wijzigen")]),
    new("planning", "Planbord", [new("pb.bord", "Plannen: dag, nacht en week")]),
    new("werkbonnen", "Werkbonnen",
    [
      new("wb.maak", "1 Maken & printen"), new("wb.binnen", "2 Binnen & digitaliseren"), new("wb.inkoop", "3 Inkoop"),
      new("wb.verkoop", "4 Verkoop"), new("wb.proforma", "5 Proforma & factuur"), new("wb.selfbill", "6 Self-bill ZZP")
    ]),
    new("team", "Team",
    [
      new("team.afw", "Afwezigheid: eigen personeel & materieel"), new("team.afwinh", "Afwezigheid: zzp & extern"),
      new("team.reden", "Reden van afwezigheid eigen personeel zien"), new("team.cert", "Certificaten & keuringen"),
      new("team.loon", "Loon per maand")
    ]),
    new("lijsten", "Lijsten",
    [
      new("l.medewerkers", "Medewerkers"), new("l.klanten", "Klanten"), new("l.materieel", "Materieel"),
      new("l.artikelen", "Artikelen"), new("l.ordernummers", "Ordernummers"), new("l.tarieven", "Arbeid"),
      new("l.leveranciers", "Leveranciers"), new("l.materieeltarieven", "Materieeltarieven"), new("l.instellingen", "Instellingen")
    ])
  ];

  public static readonly IReadOnlyList<string> AlleOnderdelen =
    Onderdelen.SelectMany(item => item.Sub).Select(item => item.Id).ToList();

  public static readonly IReadOnlyList<PlanningRolDefinitie> StandaardRollen =
  [
    new(BeheerderId, "Beheerder", true, true),
    new("planner", "Planner", false, true),
    new("bonnen", "Bonnenmaker", false, true),
    new("bedrijfsleider", "Bedrijfsleider", false, true),
    new("administratie", "Administratie", false, true),
    new("hoofdadmin", "Hoofdadministratie", false, true),
    new("basis", "Basis", false, true)
  ];

  private const PlanningNiveau G = PlanningNiveau.Geen, K = PlanningNiveau.Bekijk, W = PlanningNiveau.Bewerk;

  /// <summary>Standaardrechten uit het klantontwerp, in de volgorde van <see cref="AlleOnderdelen"/>.</summary>
  private static readonly IReadOnlyDictionary<string, PlanningNiveau[]> StandaardTabel = new Dictionary<string, PlanningNiveau[]>
  {
    //                  ov  wk  pb  maak binn inko verk prof self afw inh reden cert loon med kla mat art ord tar lev mtar inst
    ["planner"] =        [W, W, W, W, G, G, G, G, G, K, W, G, G, G, G, G, G, G, G, G, G, G, G],
    ["bonnen"] =         [G, G, G, W, W, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G],
    ["bedrijfsleider"] = [K, K, G, G, G, W, W, G, G, W, W, W, W, W, W, W, W, W, W, W, W, W, W],
    ["administratie"] =  [G, G, K, G, G, W, G, W, G, K, K, K, K, W, G, G, G, G, G, G, G, G, G],
    ["hoofdadmin"] =     [K, K, K, K, K, K, K, W, W, K, K, K, K, K, K, K, K, K, K, K, K, K, K],
    ["basis"] =          [G, G, K, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G, G]
  };

  /// <summary>Standaardrechten voor een rol; een eigen rol staat overal op Bekijken.</summary>
  public static IReadOnlyDictionary<string, PlanningNiveau> Standaard(string rolId)
  {
    var result = new Dictionary<string, PlanningNiveau>(StringComparer.Ordinal);
    StandaardTabel.TryGetValue(rolId, out var rij);
    for (var index = 0; index < AlleOnderdelen.Count; index++)
      result[AlleOnderdelen[index]] = rolId == BeheerderId ? W : rij is null ? K : rij[index];
    return result;
  }

  public static bool IsOnderdeel(string? id) => id is not null && AlleOnderdelen.Contains(id, StringComparer.Ordinal);

  public static string Tekst(PlanningNiveau niveau) => niveau switch
  {
    PlanningNiveau.Bewerk => "bewerk",
    PlanningNiveau.Bekijk => "bekijk",
    _ => "geen"
  };

  public static bool TryParse(string? value, out PlanningNiveau niveau)
  {
    switch (value)
    {
      case "geen": niveau = PlanningNiveau.Geen; return true;
      case "bekijk": niveau = PlanningNiveau.Bekijk; return true;
      case "bewerk": niveau = PlanningNiveau.Bewerk; return true;
      default: niveau = PlanningNiveau.Geen; return false;
    }
  }

  /// <summary>Exacte vergelijking op kleine letters, zonder spaties weg te halen.</summary>
  public static string Normaliseer(string value) => value.ToLowerInvariant();

  public static PlanningEffectieveRechten Geen { get; } = new([], false,
    AlleOnderdelen.Append(RollenOnderdeel).ToDictionary(id => id, _ => PlanningNiveau.Geen, StringComparer.Ordinal));

  public static PlanningEffectieveRechten Bereken(
    IEnumerable<string> keycloakRollen, PlanningRechtenMatrix matrix, bool beheerderOverride = false)
  {
    var namen = new HashSet<string>(
      keycloakRollen.Where(role => !string.IsNullOrEmpty(role)).Select(Normaliseer), StringComparer.Ordinal);
    var gematcht = matrix.Rollen.Where(rol => namen.Contains(Normaliseer(rol.Naam))).ToList();
    var beheerder = beheerderOverride || gematcht.Any(rol => rol.Vast);
    var rechten = new Dictionary<string, PlanningNiveau>(StringComparer.Ordinal);
    foreach (var onderdeel in AlleOnderdelen)
    {
      var niveau = beheerder ? PlanningNiveau.Bewerk : PlanningNiveau.Geen;
      if (!beheerder)
      {
        foreach (var rol in gematcht)
        {
          if (matrix.Rechten.TryGetValue(rol.Id, out var rij) && rij.TryGetValue(onderdeel, out var waarde) &&
              waarde > niveau) niveau = waarde;
        }
      }
      rechten[onderdeel] = niveau;
    }
    rechten[RollenOnderdeel] = beheerder ? PlanningNiveau.Bewerk : PlanningNiveau.Geen;
    return new(gematcht.Select(rol => rol.Naam).ToList(), beheerder, rechten);
  }

  /* ---------- claims: de API zet ze zelf (eigen issuer), tokenclaims met dezelfde naam tellen niet ---------- */

  public static void VoegClaimsToe(ClaimsIdentity identity, PlanningEffectieveRechten rechten)
  {
    identity.AddClaim(new Claim(GeladenClaimType, "true", ClaimValueTypes.String, Issuer));
    if (rechten.Beheerder) identity.AddClaim(new Claim(BeheerderClaimType, "true", ClaimValueTypes.String, Issuer));
    foreach (var rol in rechten.Rollen) identity.AddClaim(new Claim(RolClaimType, rol, ClaimValueTypes.String, Issuer));
    foreach (var (onderdeel, niveau) in rechten.Rechten)
      identity.AddClaim(new Claim(ClaimType, onderdeel + "=" + Tekst(niveau), ClaimValueTypes.String, Issuer));
  }

  public static bool IsGeladen(ClaimsPrincipal user) =>
    user.HasClaim(claim => claim.Type == GeladenClaimType && claim.Issuer == Issuer);

  public static bool IsBeheerder(ClaimsPrincipal user) =>
    user.HasClaim(claim => claim.Type == BeheerderClaimType && claim.Issuer == Issuer && claim.Value == "true");

  public static PlanningNiveau Niveau(ClaimsPrincipal user, string onderdeel)
  {
    if (IsBeheerder(user)) return PlanningNiveau.Bewerk;
    var prefix = onderdeel + "=";
    var result = PlanningNiveau.Geen;
    foreach (var claim in user.FindAll(ClaimType))
    {
      if (claim.Issuer != Issuer || !claim.Value.StartsWith(prefix, StringComparison.Ordinal)) continue;
      if (TryParse(claim.Value[prefix.Length..], out var niveau) && niveau > result) result = niveau;
    }
    return result;
  }

  public static PlanningEffectieveRechten Lees(ClaimsPrincipal user)
  {
    if (!IsGeladen(user)) return Geen;
    var rechten = AlleOnderdelen.Append(RollenOnderdeel)
      .ToDictionary(id => id, id => Niveau(user, id), StringComparer.Ordinal);
    var rollen = user.FindAll(RolClaimType).Where(claim => claim.Issuer == Issuer).Select(claim => claim.Value).ToList();
    return new(rollen, IsBeheerder(user), rechten);
  }

  /// <summary>Rollen die inkoop vaststellen, de week afronden en proforma's en self-bills maken en akkoord zetten.</summary>
  public static readonly IReadOnlyList<string> AfrondRollen = ["Bedrijfsleider", "Administratie", "Hoofdadministratie"];

  /// <summary>Mag afronden (vaststellen, akkoord): beheerder of een van de <see cref="AfrondRollen"/>.</summary>
  public static bool MagAfronden(ClaimsPrincipal user) =>
    IsBeheerder(user) || user.FindAll(RolClaimType).Any(claim => claim.Issuer == Issuer &&
      AfrondRollen.Any(rol => string.Equals(rol, claim.Value, StringComparison.OrdinalIgnoreCase)));

  /// <summary>Heeft de gebruiker ergens in de planning minimaal Bekijken?</summary>
  public static bool HeeftToegang(ClaimsPrincipal user) =>
    IsBeheerder(user) || AlleOnderdelen.Any(onderdeel => Niveau(user, onderdeel) >= PlanningNiveau.Bekijk);
}
