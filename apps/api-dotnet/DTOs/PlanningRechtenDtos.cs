namespace Vsvk.Api.DTOs;

/// <summary>Eigen rollen en rechten, plus de vestiging uit Keycloak (claim vestiging/branch) als die bekend is.</summary>
public sealed record PlanningMijnRechtenDto(
  List<string> Rollen, bool Beheerder, Dictionary<string, string> Rechten, Guid? VestigingId = null, string? Vestiging = null,
  string? VestigingBron = null, List<string>? Groepen = null, List<string>? BekendeVestigingen = null);

public sealed record PlanningRolDto(string Id, string Naam, bool Vast, bool Standaard);

public sealed record PlanningRechtenDto(
  List<PlanningRolDto> Rollen, Dictionary<string, Dictionary<string, string>> Rechten, long Version);

/// <summary>Een of meer onderdelen van één rol tegelijk wijzigen (los onderdeel of een heel hoofdonderdeel).</summary>
public sealed record PlanningRechtenWriteRequest(Dictionary<string, string>? Onderdelen);

public sealed record PlanningRolCreateRequest(string? Naam);

public sealed record PlanningVersionDto(long Version, string? Id = null);

public sealed record PlanningToeslagDto(string Id, string Naam, decimal Verkoop, decimal Zzp);

public sealed record PlanningInstellingenDto(
  int ReisHeenMin, int ReisTerugMin, decimal OpslagInhuur, decimal OpslagInkoop, decimal VroegKorting,
  int VroegDagen, decimal LoonOpslag, bool TarievenOpBon, bool ContactOpBon, List<PlanningToeslagDto> Toeslagen,
  List<string> Vaardigheden, List<string> Vestigingen, long Version, List<string> Materieelcategorieen, bool VrijSlepen = false,
  decimal KmVerkoop = 0.43m);

public sealed record PlanningInstellingenWriteRequest(
  int ReisHeenMin, int ReisTerugMin, decimal OpslagInhuur, decimal OpslagInkoop, decimal VroegKorting,
  int VroegDagen, decimal LoonOpslag, bool TarievenOpBon, bool ContactOpBon, List<PlanningToeslagDto>? Toeslagen,
  bool? VrijSlepen = null, decimal? KmVerkoop = null);

public sealed record PlanningVaardighedenWriteRequest(List<string>? Namen);

/// <summary>Materieelcategorieën in volgorde, één per regel zoals op het scherm.</summary>
public sealed record PlanningMaterieelcategorieenWriteRequest(List<string>? Namen);
