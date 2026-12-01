using System.Text.Json;

namespace Vsvk.Api.DTOs;

public sealed record VerkoopFunctieDto(int Id, string Naam, decimal? Prijs, string? Eenheid);
public sealed record VerkoopKlantTariefDto(int KlantId, int FunctieId, decimal Prijs);
public sealed record VerkoopToeslagDto(string Id, string Naam, decimal Verkoop, decimal Zzp);
public sealed record VerkoopMedewerkerDto(string Id, string Contract, decimal? Uurloon, int? FunctieId);
public sealed record VerkoopMaterieelDto(Guid Id, string? Code, string? Naam, string Per, decimal? Uurprijs, decimal? Dagprijs, decimal? Weekprijs);

/// <summary>Alles wat Verkoop nodig heeft om bedragen uit te rekenen (tarieven, toeslagen, contracten, materieelprijzen).</summary>
public sealed record VerkoopReferentiesDto(
  List<VerkoopFunctieDto> Functies, List<VerkoopKlantTariefDto> KlantTarieven, List<VerkoopToeslagDto> Toeslagen,
  decimal LoonOpslag, List<VerkoopMedewerkerDto> Medewerkers, List<VerkoopMaterieelDto> Materieel);

/// <summary>Urenstaat: per werkopdracht per dag de goedkeuring van inkoop en verkoop.</summary>
public sealed record UrenstaatDto(
  Guid WerkopdrachtId, DateOnly Datum, string Status, JsonElement MatMin, JsonElement Extra, JsonElement? Snapshot,
  decimal? TotVerkoop, decimal? TotInkoop, bool? Regie, DateTimeOffset? GoedgekeurdOp, string? GoedgekeurdDoor,
  Guid? ProformaId, long Version);

public sealed record UrenstaatWriteRequest(JsonElement? MatMin, JsonElement? Extra);

public sealed record UrenstaatGoedkeurRequest(long Version, JsonElement Snapshot, decimal TotVerkoop, decimal TotInkoop, bool Regie);

public sealed record WerkbonVerkoopWriteRequest(int? VerkoopMin, int? FunctieId);

public sealed record MedewerkerContractDto(string MedewerkerId, string Contract, decimal? Uurloon, int? FunctieId, long Version);
public sealed record MedewerkerContractWriteRequest(string? Contract, decimal? Uurloon, int? FunctieId);

public sealed record MaterieelPrijsDto(Guid MaterieelId, string Per, decimal? Uurprijs, decimal? Dagprijs, decimal? Weekprijs, long Version);
public sealed record MaterieelPrijsWriteRequest(string? Per, decimal? Uurprijs, decimal? Dagprijs, decimal? Weekprijs);
