namespace Vsvk.Api.DTOs;

/* ---------- Proforma & factuur ---------- */

public sealed record ProformaDagDto(
  Guid WerkopdrachtId, DateOnly Datum, string? WerkopdrachtNummer, string? Ordernummer, string? Kop, string? Werkadres, decimal TotVerkoop,
  List<UrenstaatRegelDto> Regels);

/// <summary>Voorstel: goedgekeurde regiedagen van één klant in één week (of dag, als de klant per dag factureert).</summary>
public sealed record ProformaKandidaatDto(
  string Key, int KlantId, string Klant, string? Debiteurnummer, DateOnly Van, DateOnly Tot, bool PerDag, bool BtwVerlegd, decimal GPerc,
  decimal Totaal, List<ProformaDagDto> Dagen);

public sealed record ProformaOpenDagDto(Guid WerkopdrachtId, DateOnly Datum, string? WerkopdrachtNummer);

public sealed record ProformaLijstDto(
  Guid Id, string Nummer, int KlantId, string Klant, DateOnly Van, DateOnly Tot, decimal Totaal, string Status, string? AkkoordNaam,
  DateOnly? AkkoordDatum, string? AkkoordInternNr, int Facturen, int Gefactureerd, long Version);

public sealed record ProformaOverzichtDto(List<ProformaKandidaatDto> Kandidaten, List<ProformaLijstDto> Proformas, List<ProformaOpenDagDto> OpenDagen);

public sealed record ProformaKlantDto(
  int Id, string Naam, string? Debiteurnummer, string? BtwNummer, string? Adres, string? FactuurEmail, string? Email, bool Mandagen,
  List<string> Contacten);

public sealed record ProformaAkkoordDto(string Naam, DateOnly Datum, string? InternNr, string? Bewijs, string Door, DateTimeOffset Op);

public sealed record ProformaVerdelingDto(Guid RegelId, int Deel, string Ordernummer, decimal? Aantal);

public sealed record ProformaBtwDto(Guid RegelId, string Btw);

public sealed record OrderfactuurRegelDto(
  DateOnly Datum, string? WerkopdrachtNummer, string Omschrijving, string? WerkbonNummer, decimal Aantal, string? Eenheid, decimal Prijs,
  decimal Bedrag, string Btw, bool Gedeeld);

public sealed record OrderfactuurDto(
  Guid Id, string Ordernummer, string? InternNr, decimal Totaal, string Status, string? Factuurnr, DateTimeOffset? GefactureerdOp,
  List<OrderfactuurRegelDto> Regels, string? Projectleider = null);

/// <summary>Actief ordernummer van de klant (Lijsten › Ordernummers) als keuze in de verdeling.</summary>
public sealed record ProformaOrdernummerDto(string Nummer, string? Projectleider, string? InternNr);

public sealed record HistorieDto(DateTimeOffset Op, string Wat, string Door);

public sealed record ProformaKvkDto(Guid InhuurmedewerkerId, string? Kvk);

public sealed record ProformaDetailDto(
  Guid Id, string Nummer, ProformaKlantDto Klant, DateOnly Van, DateOnly Tot, decimal Totaal, bool BtwVerlegd, decimal GPerc, string Status,
  DateTimeOffset? VerstuurdOp, string? VerstuurdAan, ProformaAkkoordDto? Akkoord, DateTimeOffset AangemaaktOp, string AangemaaktDoor,
  List<ProformaDagDto> Dagen, List<ProformaVerdelingDto> Verdeling, List<ProformaBtwDto> Btw, List<OrderfactuurDto> Facturen,
  List<HistorieDto> Historie, List<string> Ordernummers, List<ProformaKvkDto> Kvk, long Version,
  List<ProformaOrdernummerDto>? OrdernummerInfo = null);

public sealed record ProformaMaakDagDto(Guid WerkopdrachtId, DateOnly Datum);
public sealed record ProformaMaakRequest(int KlantId, DateOnly Van, DateOnly Tot, List<ProformaMaakDagDto> Dagen);
public sealed record ProformaVerstuurdRequest(string? Aan);
public sealed record ProformaAkkoordRequest(string? Naam, DateOnly Datum, string? InternNr, string? Bewijs);
public sealed record ProformaDeelDto(string? Ordernummer, decimal? Aantal);
public sealed record ProformaVerdelingRegelDto(Guid RegelId, List<ProformaDeelDto>? Delen, string? Btw);
public sealed record ProformaVerdelingRequest(List<ProformaVerdelingRegelDto> Regels);
public sealed record OrderfactuurGefactureerdRequest(string? Factuurnr);

/* ---------- Self-bill ZZP ---------- */

public sealed record SelfbillRegelDto(
  Guid? RegelId, DateOnly Datum, string? WerkopdrachtNummer, string? Klant, string? WerkbonNummer, string? Functie, int Minuten, int BetaalMin,
  int ReisMin, decimal Prijs, decimal Toeslag, decimal Bedrag, string? Reden, bool Aangepast,
  int? Km = null);

public sealed record SelfbillKandidaatDto(
  string Key, Guid InhuurmedewerkerId, string Naam, string? Kvk, string SbBtw, DateOnly Van, DateOnly Tot, decimal Sub, List<SelfbillRegelDto> Regels);

public sealed record SelfbillDto(
  Guid Id, string Nummer, Guid InhuurmedewerkerId, string Naam, string Kvk, string? BtwNummer, string? Email, string BtwRegel, DateOnly Van,
  DateOnly Tot, decimal Sub, bool Snel, decimal KortingPerc, int Termijn, string Status, DateTimeOffset? VerstuurdOp, DateOnly? AkkoordDatum,
  string? AkkoordBewijs, DateTimeOffset AangemaaktOp, string AangemaaktDoor, List<SelfbillRegelDto> Regels, List<HistorieDto> Historie, long Version);

public sealed record SelfbillOverzichtDto(List<SelfbillKandidaatDto> Kandidaten, List<SelfbillDto> Selfbills);

public sealed record SelfbillMaakRequest(Guid InhuurmedewerkerId, DateOnly Van, List<Guid> RegelIds);
public sealed record SelfbillAkkoordRequest(DateOnly Datum, string? Bewijs, bool Snel);

/// <summary>ZZP-gegevens van een inhuurmedewerker (Lijsten › Leveranciers): KvK, btw, inkooptarief per functie en vergoeding per kilometer.</summary>
public sealed record InhuurZzpDto(
  Guid Id, string Naam, bool Zzp, string? Kvk, string? BtwNummer, string SbBtw, List<VerkoopInhuurTariefDto> Tarieven, long Version,
  decimal? KmTarief = null);
public sealed record InhuurZzpWriteRequest(bool Zzp, string? Kvk, string? BtwNummer, string? SbBtw, List<VerkoopInhuurTariefDto>? Tarieven,
  decimal? KmTarief = null);
