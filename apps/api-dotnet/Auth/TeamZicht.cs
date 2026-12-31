using System.Security.Claims;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Auth;

/// <summary>
/// Wat een gebruiker van afwezigheid mag. Eigen = eigen personeel (ook inhuur in loondienst) en materieel;
/// Inhuur = zzp'ers en externen. De reden bij eigen personeel (bijv. ziek) is privacygevoelig en staat er los van:
/// wie hem niet mag zien, krijgt alleen "Afwezig" zonder opmerking.
/// </summary>
public sealed record TeamZicht(TeamAccess Eigen, TeamAccess Inhuur, bool RedenEigen)
{
  public const string Verborgen = "Afwezig";

  public bool Geen => Eigen == TeamAccess.None && Inhuur == TeamAccess.None;

  public TeamAccess Voor(bool inhuur) => inhuur ? Inhuur : Eigen;

  public bool RedenZichtbaar(string soort, bool inhuur) =>
    soort != "mw" || (inhuur ? Inhuur != TeamAccess.None : RedenEigen);

  public static TeamZicht Van(ClaimsPrincipal user)
  {
    var eigen = VsvkRoles.GetTeamAccess(user, TeamPermission.Afwezigheid);
    // wie eigen personeel mag wijzigen, kiest de reden zelf en moet hem dus ook zien
    return new(eigen, VsvkRoles.GetTeamAccess(user, TeamPermission.AfwezigheidInhuur),
      eigen == TeamAccess.Edit || VsvkRoles.GetTeamAccess(user, TeamPermission.AfwezigheidReden) != TeamAccess.None);
  }

  public TeamAbsenceDto Masker(TeamAbsenceDto absence) => RedenZichtbaar(absence.Soort, absence.Inhuur)
    ? absence : absence with { Type = Verborgen, Opmerking = null };

  /// <summary>Alleen wat de gebruiker mag zien, met verborgen redenen.</summary>
  public List<TeamAbsenceDto> Filter(IEnumerable<TeamAbsenceDto> absences) =>
    absences.Where(item => Voor(item.Inhuur) != TeamAccess.None).Select(Masker).ToList();
}
