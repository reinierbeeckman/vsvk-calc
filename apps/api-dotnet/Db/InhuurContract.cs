namespace Vsvk.Api.Db;

/// <summary>Waarden van inhuurmedewerkers.contract_type (gelijk aan de check-constraint in de migratie).</summary>
public static class InhuurContract
{
  public const string Loondienst = "loondienst";
  public const string Zzp = "zzp";
  public const string Extern = "extern";
}
