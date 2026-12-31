namespace Vsvk.Api.DTOs;

/// <summary>Memo op het planbord (aantekening voor een plandag). ETag = versie, voor If-Match.</summary>
public sealed record PlanbordMemoDto(
  Guid Id, DateOnly Datum, Guid? VestigingId, string Tekst, Guid? WerkopdrachtId, string? WerkopdrachtNummer,
  string? AangemaaktDoor, DateTimeOffset AangemaaktOp, bool Klaar, DateTimeOffset? KlaarOp, string? KlaarDoor, long Version, string ETag);

public sealed record PlanbordMemoMaakRequest(DateOnly Datum, string? Tekst, Guid? WerkopdrachtId = null, Guid? VestigingId = null);

public sealed record PlanbordMemoKlaarRequest(bool Klaar);
