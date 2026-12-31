namespace Vsvk.Api.DTOs;

public sealed record PlanningKlusWindowDto(
  Guid KlusId, Guid WerkopdrachtId, long Version, DateOnly DatumOpLocatie, string Status,
  PlanningBoardWorkOrderDto Werkopdracht, PlanningBoardJobDto Klus,
  PlanningKlusWindowCustomerDto Klant, List<PlanningKlusWindowWarningDto> Waarschuwingen,
  List<PlanningKlusWindowNeedDto> Behoefte, bool KlusVol,
  PlanningWorkOrderFormReferencesDto Opties, PlanningKlusWindowRightsDto Rechten)
{
  public string ETag => Vsvk.Api.Http.StrongEtag.Format(Version);
}

public sealed record PlanningKlusWindowCustomerDto(
  string Adres, string? Opmerkingen, PlanningBoardLookupContactDto? StandaardBesteller);

public sealed record PlanningKlusWindowWarningDto(
  string Soort, Guid? ResourceId, string Naam, string Tekst, Guid? AfwezigheidId = null);

public sealed record PlanningKlusWindowNeedDto(
  string Soort, string Label, int Aantal, int Gevuld,
  List<PlanningKlusWindowResourceDto> Resources,
  List<PlanningKlusWindowResourceDto> Suggesties);

/// <param name="Inhuur">True voor een inhuurmedewerker: <paramref name="Id"/> is dan een inhuurmedewerker-id.</param>
public sealed record PlanningKlusWindowResourceDto(
  Guid Id, string Naam, string? Functie, string? Status, bool PastNiet = false, string? Reden = null, bool Inhuur = false);

public sealed record PlanningKlusWindowRightsDto(bool Bewerken);

public sealed record PlanningKlusWindowDraftDto(
  DateOnly Datum, TimeOnly? StartOpLocatie, TimeOnly? EindOpLocatie,
  int ReisHeenMinuten, int ReisTerugMinuten,
  List<PlanningKlusPersonWriteDto> Medewerkers,
  List<PlanningKlusEquipmentWriteDto> Materieel);

public sealed record PlanningKlusWindowWriteDto(
  DateOnly Datum, TimeOnly? StartOpLocatie, TimeOnly? EindOpLocatie,
  int ReisHeenMinuten, int ReisTerugMinuten, int PauzeMinuten,
  int KlantId, string? Omschrijving, string? KorteWerkomschrijving,
  string? WerkInhoud, string? Instructies, string? Werkadres, string? WerkPostcode,
  string? WerkPlaats, string? GpsLocatie, string? ContactLocatieNaam,
  string? ContactLocatieTelefoon, string? Kleur,
  List<PlanningKlusPersonWriteDto> Medewerkers,
  List<PlanningKlusEquipmentWriteDto> Materieel,
  List<PlanningKlusArticleWriteDto> Materialen,
  List<PlanningKlusExternalWriteDto> InhuurRegels,
  List<string> Ordernummers,
  PlanningKlusRateWriteDto? Tarief);

public sealed record PlanningKlusWindowSaveResult(
  PlanningBoardSaveStatus Status, PlanningKlusWindowDto? Window);

public sealed record PlanningKlusWindowDeleteResult(
  PlanningBoardSaveStatus Status, long? Version, int WerkbonnenVervallen, bool WerkopdrachtLeeg);

/// <param name="Proef">Alleen tonen wie en wat niet mee kan, zonder iets te wijzigen.</param>
public sealed record PlanningKlusMoveWriteDto(DateOnly Datum, bool Proef = false);

/// <param name="Soort">"mens" of "materieel".</param>
public sealed record PlanningKlusMoveLossDto(string Soort, Guid Id, string Naam, string Reden);

public sealed record PlanningKlusMoveResult(
  PlanningBoardSaveStatus Status, long? Version, DateOnly Datum,
  List<PlanningKlusMoveLossDto> NietMee, int WerkbonnenVervallen);

public sealed record PlanningKlusPersonWriteDto(
  Guid? Id, Guid? MedewerkerId, Guid? InhuurmedewerkerId,
  TimeOnly? StartTijd, TimeOnly? EindTijd, bool EigenVervoer = false, int? EigenVervoerKm = null);

/// <param name="InhuurmedewerkerId">Bediener uit inhuurmedewerkers (loondienst, zzp, extern); alleen als hij ook op de klus staat.</param>
public sealed record PlanningKlusEquipmentWriteDto(
  Guid? Id, Guid MaterieelId, Guid? MedewerkerId, Guid? InhuurmedewerkerId = null);

public sealed record PlanningKlusArticleWriteDto(
  Guid? Id, decimal Aantal, Guid? ArtikelId, string? Omschrijving, string? Eenheid);

public sealed record PlanningKlusExternalWriteDto(
  Guid? Id, string Soort, string Status, string? Functie, string? Naam, string? Telefoon,
  int? LeverancierId, string? LeverancierNaam, string? Contractnummer, decimal? Bedrag,
  string? Eenheid, decimal? Aantal, Guid? MaterieelGroepId, Guid? MaterieelId,
  Guid? BedienerId, Guid? ArtikelId);

public sealed record PlanningKlusRateWriteDto(
  int? StandaardTariefId, int? KlantTariefId);
