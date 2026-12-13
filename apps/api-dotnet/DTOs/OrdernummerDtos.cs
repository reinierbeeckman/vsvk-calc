namespace Vsvk.Api.DTOs;

/// <summary>Ordernummer van een klant (Lijsten › Ordernummers). ETag = versie, voor If-Match bij wijzigen.</summary>
public sealed record OrdernummerDto(
  Guid Id, int KlantId, string Klant, string Nummer, string? Projectleider, string? InternNr, string? Opmerking, bool Actief,
  int Werkopdrachten, long Version, string ETag);

public sealed record OrdernummerWriteRequest(int KlantId, string? Nummer, string? Projectleider, string? InternNr, string? Opmerking, bool? Actief);

public sealed record OrdernummerKlantDto(int Id, string Naam);
