namespace Vsvk.Api.Db;

/// <summary>Certificaat of vaardigheid van een medewerker uit inhuurmedewerkers (loondienst buitendienst, zzp).</summary>
public sealed class InhuurmedewerkerSkill
{
  public Guid InhuurmedewerkerId { get; set; }
  public Guid SkillId { get; set; }
  public UserSkill Skill { get; set; } = null!;
  public DateOnly? GeldigTot { get; set; }
}
