namespace Vsvk.Api.Db;

public sealed class Afwezigheid
{
  public Guid Id { get; set; }
  public string Soort { get; set; } = "";
  public Guid? MedewerkerId { get; set; }
  public UserInformation? Medewerker { get; set; }
  /// <summary>Afwezige medewerker uit inhuurmedewerkers (loondienst buitendienst of zzp); nooit samen met MedewerkerId.</summary>
  public Guid? InhuurmedewerkerId { get; set; }
  public Inhuurmedewerker? Inhuurmedewerker { get; set; }
  public Guid? MaterieelId { get; set; }
  public Materieel? Materieel { get; set; }
  public string Type { get; set; } = "";
  public DateOnly Van { get; set; }
  public DateOnly Tot { get; set; }
  public bool HeleDag { get; set; } = true;
  public decimal? StartUur { get; set; }
  public decimal? EindUur { get; set; }
  public string? Opmerking { get; set; }
  public long Version { get; set; } = 1;
  public DateTimeOffset GemeldOp { get; set; }
  public string GemeldDoor { get; set; } = "";
  public DateTimeOffset GewijzigdOp { get; set; }
  public string GewijzigdDoor { get; set; } = "";
}

public sealed class TeamInstelling
{
  public short Id { get; set; } = 1;
  public int SignaalDagen { get; set; } = 60;
  public long Version { get; set; } = 1;
  public DateTimeOffset GewijzigdOp { get; set; }
  public string GewijzigdDoor { get; set; } = "";
}

public sealed class TeamAuditEvent
{
  public Guid Id { get; set; }
  public string EntityType { get; set; } = "";
  public Guid EntityId { get; set; }
  public string Operation { get; set; } = "";
  public string Actor { get; set; } = "";
  public DateTimeOffset OccurredAt { get; set; }
  public long? OldVersion { get; set; }
  public long? NewVersion { get; set; }
  public string? OldState { get; set; }
  public string? NewState { get; set; }
}
