using Vsvk.Api.Http;

namespace Vsvk.Api.DTOs;

/// <summary>Tariefafspraak van een materieelcategorie, met of hij voor het gevraagde stuk geldt en de standaard is.</summary>
public sealed record MaterieelTariefDto(
  Guid Id, Guid CategorieId, string? Code, string Omschrijving, string Eenheid, decimal? Prijs,
  DateOnly? GeldigVanaf, bool Actief, long Version, bool Gekoppeld, bool Standaard)
{
  public string ETag => StrongEtag.Format(Version);
}

/// <summary>Regel in Lijsten › Materieeltarieven: afspraak met categorienaam en het aantal gekoppelde stukken.</summary>
public sealed record MaterieelTariefLijstDto(
  Guid Id, bool Actief, Guid CategorieId, string Categorie, string? Code, string Omschrijving, string Eenheid,
  decimal? Prijs, DateOnly? GeldigVanaf, long Version, int AantalStukken)
{
  public string ETag => StrongEtag.Format(Version);
}

/// <summary>Materieelstuk waarvoor een afspraak geldt. Standaard = deze afspraak gebruikt Verkoop voor dit stuk; Code = zoeknaam van het stuk (bijv. BW035).</summary>
public sealed record MaterieelTariefStukDto(Guid Id, string? Code, string? Omschrijving, string? Kenteken, string? Vestiging, bool Actief, bool Standaard);

public sealed record MaterieelCategorieKeuzeDto(Guid Id, string Naam);

/// <summary>Alle afspraken van de categorie van een stuk (plus afspraken die nog aan het stuk hangen uit een andere categorie).</summary>
public sealed record MaterieelTarievenDto(
  Guid MaterieelId, Guid? CategorieId, string? Categorie, long Version, List<MaterieelTariefDto> Afspraken);

/// <summary>Welke afspraken voor het stuk gelden en welke de standaard is (hoogstens één).</summary>
public sealed record MaterieelTariefKeuze(Guid TariefId, bool Standaard);

public sealed record MaterieelTariefKoppelingWriteRequest(List<MaterieelTariefKeuze>? Koppelingen);

/// <summary>Afspraak aanmaken of wijzigen. Eenheid: uur, dag, week, kilometer of stuk.</summary>
/// <param name="CategorieId">Categorie bij aanmaken via Lijsten; bij wijzigen optioneel (leeg = categorie blijft).</param>
public sealed record MaterieelTariefWriteRequest(
  string? Code, string? Omschrijving, string? Eenheid, decimal? Prijs, DateOnly? GeldigVanaf, bool Actief = true, Guid? CategorieId = null);
