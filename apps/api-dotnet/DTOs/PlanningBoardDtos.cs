using Vsvk.Api.Http;

namespace Vsvk.Api.DTOs;

public sealed record PlanningBoardWorkSlipDto(
  Guid Id, string Nummer, string Status, bool GewijzigdNaUitgifte,
  DateTimeOffset? UitgereiktOp, DateTimeOffset? BinnenOp);
public sealed record PlanningWorkSlipListDto(
  Guid Id, string Nummer, string Status, bool GewijzigdNaUitgifte,
  DateOnly Datum, TimeOnly? StartTijd, TimeOnly? EindTijd,
  string Medewerker, string Functie, Guid WerkopdrachtId, string WerkopdrachtNummer,
  string Klant, string Omschrijving, DateTimeOffset? UitgereiktOp, DateTimeOffset? BinnenOp,
  int? FunctieId = null, string? FunctieCode = null, bool ZonderTijd = false);

public sealed record PlanningBoardAssignmentDto(
  Guid Id, DateOnly Datum, Guid? MedewerkerId, string? Medewerker,
  string? Functie, Guid? InhuurmedewerkerId, string? Inhuurmedewerker,
  string? Leverancier, TimeOnly? StartTijd, TimeOnly? EindTijd,
  PlanningBoardWorkSlipDto? Werkbon, string? Behoefte = null, bool EigenVervoer = false, int? EigenVervoerKm = null);

public sealed record PlanningBoardJobDto(
  Guid Id, string Omschrijving, DateOnly StartDatum, DateOnly EindDatum,
  int BenodigdeMedewerkers, TimeOnly? StartTijd, TimeOnly? EindTijd, int Sorteervolgorde,
  List<PlanningBoardAssignmentDto> Inzetten, List<PlanningJobNeedDto>? Behoeften = null,
  DateOnly? Datum = null, TimeSpan? ReisHeen = null, TimeSpan? ReisTerug = null,
  List<PlanningBoardMaterialAssignmentDto>? MaterieelInzetten = null,
  List<PlanningKlusArticleDto>? Materialen = null,
  List<PlanningKlusExternalWriteDto>? InhuurRegels = null,
  PlanningKlusRateDto? Tarief = null, bool ZonderTijd = false);

public sealed record PlanningKlusArticleDto(
  Guid Id, decimal Aantal, Guid? ArtikelId, string? Omschrijving, string? Eenheid);

public sealed record PlanningKlusRateDto(
  int? StandaardTariefId, int? KlantTariefId, string Naam, decimal Bedrag, string Eenheid);

public sealed record PlanningBoardMaterialAssignmentDto(
  Guid Id, DateOnly Datum, Guid MaterieelId, string? Materieel, Guid? MedewerkerId = null, string? Behoefte = null,
  Guid? InhuurmedewerkerId = null, string? Kenteken = null, string? Zoeknaam = null);

public sealed record PlanningJobNeedDto(
  int Aantal, string? Rol, string? Skill, Guid? MaterieelId = null, bool LosseVerhuur = false,
  Guid? MaterieelGroepId = null, string Soort = "mens", Guid? MaterieelCategorieId = null, Guid? MedewerkerId = null,
  Guid? InhuurmedewerkerId = null);

public sealed record PlanningBoardWorkOrderDto(
  Guid Id, string Nummer, int KlantId, string Klant, string Omschrijving,
  DateOnly StartDatum, DateOnly EindDatum, bool IsOptie, string Kleur, string Status,
  long Version, List<PlanningBoardJobDto> Klussen, Guid? VestigingId = null, DateOnly? OptieTot = null,
  string Soort = "regie", string? InternProjectnummer = null, int? BestellerId = null,
  string? BestellerNaam = null, string? BestellerTelefoon = null, string? BestellerEmail = null,
  string? OptieReden = null, bool WeekendOverslaan = true, List<DateOnly>? VrijeDagen = null,
  bool Werkvoorraad = false, decimal? GeschatteUren = null, DateOnly? UiterlijkKlaar = null,
  string Prioriteit = "normaal", string? KorteWerkomschrijving = null, string? WerkInhoud = null,
  string? Instructies = null, string? Werkadres = null, string? WerkPostcode = null, string? WerkPlaats = null,
  string? GpsLocatie = null, string? ContactLocatieNaam = null, string? ContactLocatieTelefoon = null,
  TimeOnly? StartOpLocatie = null, TimeOnly? EindOpLocatie = null, int PauzeMinuten = 30,
  bool MeerdereDiensten = false, List<string>? Ordernummers = null,
  List<PlanningJobNeedDto>? Behoeften = null, List<PlanningJobNeedDto>? Materieel = null,
  List<PlanningWorkMaterialWriteDto>? Materialen = null, bool Achteraf = false)
{
  public string ETag => StrongEtag.Format(Version);
}

public sealed record PlanningBoardLookupDto(Guid Id, string Naam);
public sealed record PlanningBoardCustomerLookupDto(int Id, string Naam);
/// <param name="Telefoon">Eigen nummer van de inhuurmedewerker, anders het algemene nummer van de leverancier.</param>
/// <param name="TelefoonVanLeverancier">True als <paramref name="Telefoon"/> het algemene nummer van de leverancier is.</param>
/// <param name="Functies">Namen van de functies (competenties) die de inhuurmedewerker mag uitvoeren.</param>
public sealed record PlanningBoardSubcontractorLookupDto(Guid Id, string Naam, string? Functie, int LeverancierId, string Leverancier,
  string? Telefoon, bool TelefoonVanLeverancier, List<string> Functies, string ContractType, Guid? VestigingId);
public sealed record PlanningBoardSupplierLookupDto(int Id, string Naam);
public sealed record PlanningBoardReferencesDto(
  List<PlanningBoardCustomerLookupDto> Klanten,
  List<PlanningBoardLookupDto> Medewerkers,
  List<PlanningBoardSubcontractorLookupDto> Inhuurmedewerkers,
  List<PlanningBoardSupplierLookupDto> Leveranciers,
  List<PlanningBoardLookupDto> Vestigingen);

public sealed record PlanningBoardWorkSlipWriteDto(
  string? Nummer, string? Status, bool GewijzigdNaUitgifte = false,
  DateTimeOffset? UitgereiktOp = null, DateTimeOffset? BinnenOp = null);

/// <summary>Werkbon maken of bijwerken bij een bestaande inzet, zonder de planning zelf te wijzigen.</summary>
public sealed record PlanningWorkSlipChangeDto(Guid InzetId, PlanningBoardWorkSlipWriteDto? Werkbon);

public sealed record PlanningBoardAssignmentWriteDto(
  DateOnly Datum, Guid? MedewerkerId, Guid? InhuurmedewerkerId,
  TimeOnly? StartTijd, TimeOnly? EindTijd, PlanningBoardWorkSlipWriteDto? Werkbon, string? Behoefte = null,
  bool EigenVervoer = false, int? EigenVervoerKm = null);

/// <param name="ZonderTijd">Klus zonder vaste tijd; null (oud scherm) laat een bestaande klus zoals hij is.</param>
public sealed record PlanningBoardJobWriteDto(
  string? Omschrijving, DateOnly StartDatum, DateOnly EindDatum, int BenodigdeMedewerkers,
  TimeOnly? StartTijd, TimeOnly? EindTijd, int Sorteervolgorde,
  List<PlanningBoardAssignmentWriteDto>? Inzetten, List<PlanningJobNeedWriteDto>? Behoeften = null,
  DateOnly? Datum = null, TimeSpan? ReisHeen = null, TimeSpan? ReisTerug = null,
  List<PlanningBoardMaterialAssignmentWriteDto>? MaterieelInzetten = null, Guid? Id = null, bool? ZonderTijd = null);

/// <param name="Behoefte">Sleutel van de behoefteregel waarop het stuk bewust is gezet (zie planbord), of null.</param>
/// <param name="InhuurmedewerkerId">Inhuurmedewerker die het stuk bedient; alleen als <paramref name="MedewerkerId"/> leeg is.</param>
public sealed record PlanningBoardMaterialAssignmentWriteDto(DateOnly Datum, Guid MaterieelId, Guid? MedewerkerId = null, string? Behoefte = null,
  Guid? InhuurmedewerkerId = null);

public sealed record PlanningBoardWorkOrderWriteDto(
  string? Nummer, int KlantId, string? Omschrijving, DateOnly StartDatum, DateOnly EindDatum,
  bool IsOptie, string? Kleur, List<PlanningBoardJobWriteDto>? Klussen,
  Guid? VestigingId = null, DateOnly? OptieTot = null, string Soort = "regie",
  string? InternProjectnummer = null, int? BestellerId = null, string? BestellerNaam = null,
  string? BestellerTelefoon = null, string? BestellerEmail = null, string? OptieReden = null,
  bool WeekendOverslaan = true, List<DateOnly>? VrijeDagen = null, bool Werkvoorraad = false,
  decimal? GeschatteUren = null, DateOnly? UiterlijkKlaar = null, string Prioriteit = "normaal",
  string? KorteWerkomschrijving = null, string? WerkInhoud = null, string? Instructies = null,
  string? Werkadres = null, string? WerkPostcode = null, string? WerkPlaats = null, string? GpsLocatie = null,
  string? ContactLocatieNaam = null, string? ContactLocatieTelefoon = null,
  TimeOnly? StartOpLocatie = null, TimeOnly? EindOpLocatie = null, int PauzeMinuten = 30,
  bool MeerdereDiensten = false, List<string>? Ordernummers = null,
  List<PlanningJobNeedWriteDto>? Behoeften = null,
  List<PlanningMaterialNeedWriteDto>? Materieel = null,
  List<PlanningWorkMaterialWriteDto>? Materialen = null,
  PlanningInlineCustomerWriteDto? NieuweKlant = null,
  PlanningInlineContactWriteDto? NieuweBesteller = null,
  List<PlanningServiceWriteDto>? Diensten = null, bool Achteraf = false,
  int? ReisHeenMinuten = null, int? ReisTerugMinuten = null);

public sealed record PlanningServiceWriteDto(string Naam, TimeOnly Start, TimeOnly Eind);

public sealed record PlanningJobNeedWriteDto(int Aantal, string? Rol, string? Skill, Guid? MaterieelId = null,
  bool LosseVerhuur = false, Guid? MaterieelGroepId = null, string Soort = "mens", Guid? MaterieelCategorieId = null,
  Guid? MedewerkerId = null, Guid? InhuurmedewerkerId = null);
public sealed record PlanningMaterialNeedWriteDto(int Aantal, Guid? MaterieelGroepId, Guid? MaterieelId, string? Type,
  bool LosseVerhuur = false, Guid? MaterieelCategorieId = null);
/// <summary>Materiaal op de werkopdracht. ArtikelNaam/ArtikelEenheid zijn alleen-lezen (voor de werkbon) en worden bij opslaan genegeerd.</summary>
public sealed record PlanningWorkMaterialWriteDto(decimal Aantal, Guid? ArtikelId, string? Omschrijving, string? Eenheid,
  string? ArtikelNaam = null, string? ArtikelEenheid = null, bool Extra = false, Guid? KlusId = null);
public sealed record PlanningInlineCustomerWriteDto(
  string? Bedrijfsnaam, string? Straat, string? Postcode, string? Plaats, string? Telefoon, string? Email);
public sealed record PlanningInlineContactWriteDto(string? Naam, string? Telefoon, string? Email);

public sealed record PlanningWorkOrderCapacityDto(
  List<PlanningCapacityItemDto> Mensen, List<PlanningCapacityItemDto> Materieel,
  DateOnly? DruksteDag, int MensenGevraagd, int MensenBeschikbaar,
  int MaterieelGevraagd, int MaterieelBeschikbaar);
/// <param name="WerkopdrachtId">De werkopdracht die bewerkt wordt: telt niet nog een keer mee als opgeslagen klus.</param>
public sealed record PlanningWorkOrderCapacityRequest(
  DateOnly Van, DateOnly Tot, List<string> VrijeDagen, List<PlanningJobNeedWriteDto>? Mensen,
  List<PlanningMaterialNeedWriteDto>? Materieel, Guid? VestigingId = null, Guid? WerkopdrachtId = null);

public sealed record PlanningCapacityItemDto(
  string Naam, int Gevraagd, int Beschikbaar, string Label, DateOnly? DruksteDag);

public sealed record PlanningWorkOrderFormReferencesDto(
  List<PlanningCustomerReferenceDto> Klanten,
  List<PlanningBoardLookupDto> Vestigingen,
  List<string> Functies,
  List<PlanningMaterialLookupDto> MaterieelTypes, List<PlanningEquipmentLookupDto> Materieel,
  List<PlanningArticleLookupDto> Artikelen, List<PlanningWorkOrderEmployeeLookupDto>? Medewerkers = null,
  List<PlanningWorkOrderSubcontractorLookupDto>? Inhuurmedewerkers = null,
  Dictionary<string, string>? FunctieCodes = null);
/// <summary>Actieve eigen medewerker voor 'Specifiek maken' in Wie &amp; wat nodig.</summary>
public sealed record PlanningWorkOrderEmployeeLookupDto(Guid Id, string Naam, string? Functie);
/// <summary>Inhuurmedewerker voor Specifiek maken; ContractType 'loondienst', 'zzp' of 'extern'.</summary>
public sealed record PlanningWorkOrderSubcontractorLookupDto(Guid Id, string Naam, string? Functie, string Leverancier, string ContractType);
public sealed record PlanningMaterialLookupDto(Guid Id, string Naam);
public sealed record PlanningEquipmentLookupDto(Guid Id, string Naam, Guid? GroepId, Guid? CategorieId = null, Guid? StandplaatsId = null, string? Kenteken = null, string? Zoeknaam = null);
public sealed record PlanningArticleLookupDto(Guid Id, string Naam, string Categorie, string Eenheid);

public sealed record PlanningCustomerReferenceDto(
  int Id, string Naam, string Debiteurnummer, string? Straat, string? Postcode, string? Plaats,
  string? Telefoon, string? Email, List<PlanningBoardLookupContactDto> Contacten,
  List<PlanningBoardWorkOrderDto> RecenteOpdrachten);
public sealed record PlanningBoardLookupContactDto(
  int Id, string Naam, string? Telefoon, string? Email, bool IsStandaardBesteller);
public sealed record PlanningRecentWorkOrderDto(
  Guid Id, string Nummer, string Omschrijving, string? KorteWerkomschrijving, string? Werkadres,
  string? WerkPlaats, string? WerkPostcode, TimeOnly? StartOpLocatie, TimeOnly? EindOpLocatie,
  int? BenodigdeMedewerkers, List<PlanningJobNeedDto> Behoeften, List<PlanningJobNeedDto> Materieel);

/// <param name="Functies">Functies uit inhuurmedewerker_functies (alleen gevuld in de lijst).</param>
public sealed record PlanningSubcontractorListDto(
  Guid Id, int LeverancierId, string Leverancier, string Naam, string? Functie,
  string? Telefoon, string? Email, bool Actief, long Version, List<string>? Functies = null, DateOnly? UitDienstPer = null,
  string? ContractType = null, string? Vestiging = null, bool OpPlanbord = true)
{
  public string ETag => StrongEtag.Format(Version);
}

public sealed record PlanningSubcontractorWriteDto(
  int LeverancierId, string? Naam, string? Functie, string? Telefoon, string? Email, bool Actief = true,
  DateOnly? UitDienstPer = null);

public enum PlanningBoardSaveStatus { Saved, NotFound, Conflict, Invalid }
public sealed record PlanningBoardSaveResult(PlanningBoardSaveStatus Status, PlanningBoardWorkOrderDto? WorkOrder);
public sealed record PlanningSubcontractorSaveResult(
  PlanningBoardSaveStatus Status, PlanningSubcontractorListDto? Subcontractor);

public sealed record TimelinePeriodDto(DateOnly Van, DateOnly Tot, DateOnly Vandaag, string Zoom, string Titel);
public sealed record TimelineDayDto(DateOnly Datum, string Kort, int Nr, bool Weekend, bool Vandaag);
public sealed record TimelineDayCellDto(
  List<Guid> KlusIds, int Nodig, int Bezet, int Open, string Bezetting, int TeDoen,
  string BonSamenvatting, string Vertrek, TimeOnly? EindTijd);
public sealed record TimelinePersonDayDto(
  string Status, Guid? BonId, string? Nummer, string? OudNummer, Guid KlusId);
public sealed record TimelinePersonDto(
  Guid Id, string Naam, string? Functie, bool Extern, Dictionary<DateOnly, TimelinePersonDayDto?> Dagen);
public sealed record TimelineWorkOrderDto(
  Guid Id, string Nummer, string KlantNaam, string Kop, DateOnly StartDatum, DateOnly EindDatum,
  string Kleur, bool Optie,
  int OpenPlekken, int BonnenTeDoen, string Groep,
  Dictionary<DateOnly, TimelineDayCellDto> Dagen, List<TimelinePersonDto> Mensen,
  string Status, int Bonnen, int BonnenBinnen);
public sealed record TimelineGroupDto(string Key, string Label, List<TimelineWorkOrderDto> Werkopdrachten);
public sealed record TimelineTotalDto(int Werkopdrachten);
public sealed record TimelineViewModel(
  TimelinePeriodDto Periode, List<TimelineDayDto> Dagen,
  List<TimelineGroupDto> Groepen, TimelineTotalDto Totaal);

/// <summary>Afwezigheid op het planbord: de rij van de medewerker of het materieel wordt over die uren uitgeblokt.</summary>
public sealed record PlanningBoardAbsenceDto(
  Guid Id, string Soort, Guid Wie, string Type, DateOnly Van, DateOnly Tot, bool Hele,
  decimal? Start, decimal? Eind, string? Opmerking);

/// <summary>Gegevens van een materieelstuk voor de hoverkaart op het planbord.</summary>
/// <param name="StandaardTarief">Actieve standaard-tariefafspraak van het stuk, of null.</param>
public sealed record PlanningBoardEquipmentInfoDto(
  Guid Id, string? Kenteken, string? Serienummer, string? Merk, DateOnly? KeuringTot, string? Standplaats,
  PlanningBoardEquipmentRateDto? StandaardTarief, string? Zoeknaam);

/// <summary>Standaardprijs van een stuk voor de hoverkaart: omschrijving, eenheid en verkoopprijs van de afspraak.</summary>
public sealed record PlanningBoardEquipmentRateDto(string Omschrijving, string Eenheid, decimal? Prijs);

public sealed record PlanningBoardAvailabilityDto(
  List<PlanningBoardAbsenceDto> Afwezigheden, List<PlanningBoardEquipmentInfoDto> Materieel, bool VrijSlepen = false);

/// <summary>Werkvoorraad: opvulwerk zonder vaste datum, voor het overzicht.</summary>
public sealed record PlanningOverviewStockDto(
  Guid Id, string Nummer, string Klant, string Kop, DateOnly? UiterlijkKlaar, decimal? GeschatteUren, string Prioriteit);

/// <summary>Ontbrekende gegevens bij een werkopdracht in de periode (besteller, klantadres).</summary>
public sealed record PlanningOverviewInfoDto(
  Guid WerkopdrachtId, string Nummer, string Klant, int KlantId, string Kop, DateOnly StartDatum,
  bool GeenBesteller, bool AdresOnvolledig);

public sealed record PlanningOverviewSignalsDto(
  List<PlanningOverviewStockDto> Werkvoorraad, List<PlanningOverviewInfoDto> Info);

/// <summary>Werkvoorraad-opdracht (nog geen datum) voor de lade Voorraad op het planbord, met de behoefte.</summary>
public sealed record PlanningStockOrderDto(
  Guid Id, string Nummer, string Klant, string? Kop, DateOnly? UiterlijkKlaar, decimal? GeschatteUren, string Prioriteit,
  Guid? VestigingId, string? Werkadres, string? WerkPlaats, TimeOnly? StartOpLocatie, string Kleur, List<PlanningJobNeedDto> Behoeften);
