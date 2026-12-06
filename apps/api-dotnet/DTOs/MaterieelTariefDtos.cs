namespace Vsvk.Api.DTOs;

/// <summary>Tariefafspraak van een materieelcategorie, met of hij voor het gevraagde stuk geldt en de standaard is.</summary>
public sealed record MaterieelTariefDto(
  Guid Id, Guid CategorieId, string? Code, string Omschrijving, string Eenheid, decimal? Prijs,
  DateOnly? GeldigVanaf, bool Actief, long Version, bool Gekoppeld, bool Standaard);

/// <summary>Alle afspraken van de categorie van een stuk (plus afspraken die nog aan het stuk hangen uit een andere categorie).</summary>
public sealed record MaterieelTarievenDto(
  Guid MaterieelId, Guid? CategorieId, string? Categorie, long Version, List<MaterieelTariefDto> Afspraken);

/// <summary>Welke afspraken voor het stuk gelden en welke de standaard is (hoogstens één).</summary>
public sealed record MaterieelTariefKeuze(Guid TariefId, bool Standaard);

public sealed record MaterieelTariefKoppelingWriteRequest(List<MaterieelTariefKeuze>? Koppelingen);

/// <summary>Afspraak aanmaken of wijzigen. Eenheid: uur, dag, week, kilometer of stuk.</summary>
public sealed record MaterieelTariefWriteRequest(
  string? Code, string? Omschrijving, string? Eenheid, decimal? Prijs, DateOnly? GeldigVanaf, bool Actief = true);
