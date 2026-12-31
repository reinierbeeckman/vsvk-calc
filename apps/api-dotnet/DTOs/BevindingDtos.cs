namespace Vsvk.Api.DTOs;

/// <summary>Bevinding uit het testen. ETag = versie, voor If-Match bij het wijzigen van de status.</summary>
public sealed record BevindingDto(
  Guid Id, long Nummer, Guid? VestigingId, string? Vestiging, string Titel, string Omschrijving, string Soort, string Scherm,
  string Ernst, string Status, string Melder, bool VanMij, DateTimeOffset AangemaaktOp, bool HeeftAfbeelding, int Reacties,
  long Version, string ETag);

/// <summary>Regel in het verloop: een reactie of een statuswijziging (dan is Tekst de code van de nieuwe status).</summary>
public sealed record BevindingRegelDto(long Id, string Soort, string Tekst, string Door, DateTimeOffset Op);

public sealed record BevindingDetailDto(BevindingDto Bevinding, List<BevindingRegelDto> Verloop);

/// <summary>Vestiging: waar een nieuwe bevinding terechtkomt; leeg als er eerst een vestiging gekozen moet worden.</summary>
public sealed record BevindingenLijstDto(bool MagStatus, string? Vestiging, List<BevindingDto> Bevindingen, bool Developer = false);

/// <summary>Afbeelding: base64 (png, jpeg of webp), maximaal 1 MB.</summary>
public sealed record BevindingMaakRequest(
  string? Titel, string? Omschrijving, string? Soort, string? Scherm, string? Ernst, string? Afbeelding = null, Guid? VestigingId = null);

public sealed record BevindingStatusRequest(string? Status);

public sealed record BevindingReactieRequest(string? Tekst);
