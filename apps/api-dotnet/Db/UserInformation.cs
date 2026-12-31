namespace Vsvk.Api.Db;

public sealed class UserInformation
{
  public Guid KeycloakSubject { get; set; }
  public string? EmployeeNumber { get; set; }
  public string? DisplayName { get; set; }
  public string? JobTitle { get; set; }
  public string? PhoneNumber { get; set; }
  public string? EmailAddress { get; set; }
  public bool IsActive { get; set; } = true;
  /// <summary>Zichtbaar op het planbord (buitendienst). Kantoor/niet declarabel = false. Bron: kolom 'Niet in planscherm'.</summary>
  public bool OpPlanbord { get; set; } = true;
  public Guid? VestigingId { get; set; }
  public Vestiging? Vestiging { get; set; }
  public ICollection<UserInformationSkill> Skills { get; set; } = new List<UserInformationSkill>();
  public string? AlternativeEmail { get; set; }
  public byte[]? DigitalSignature { get; set; }
  public string? DigitalSignatureContentType { get; set; }
  public long Version { get; set; } = 1;
  public DateTimeOffset CreatedAt { get; set; }
  public DateTimeOffset UpdatedAt { get; set; }
}
