using Vsvk.Api.Http;

namespace Vsvk.Api.DTOs;

public sealed record PlanningCrewEquipmentDto(Guid MaterieelId, Guid? MedewerkerId = null);

/// <summary>Ploeglid met naam; Inhuur = uit inhuurmedewerkers (loondienst, zzp of extern) in plaats van user_information.</summary>
public sealed record PlanningCrewMemberDto(Guid Id, string Naam, bool Inhuur);

/// <summary>Leden en bedieners zijn ids uit user_information of inhuurmedewerkers; Personen zegt per lid welke van de twee.</summary>
public sealed record PlanningCrewDto(
  Guid Id, string Naam, Guid? VestigingId, List<Guid> Leden,
  List<PlanningCrewEquipmentDto> Materieel, long Version, List<PlanningCrewMemberDto> Personen)
{
  public string ETag => StrongEtag.Format(Version);
}

/// <summary>Volledige ploeg: naam, leden en materieel worden samen en atomair vervangen.</summary>
public sealed record PlanningCrewWriteDto(
  string? Naam, List<Guid>? Leden, List<PlanningCrewEquipmentDto>? Materieel, Guid? VestigingId = null);

public sealed record PlanningCrewSaveResult(PlanningBoardSaveStatus Status, PlanningCrewDto? Crew);
