namespace Vsvk.Api.DTOs;

/// <param name="Arbeid">Staat in Lijsten › Arbeid (aan en met een geldend standaardtarief).</param>
public sealed record VerkoopFunctieDto(int Id, string Naam, decimal? Prijs, string? Eenheid, string? Code = null, bool Arbeid = false);
public sealed record VerkoopKlantTariefDto(int KlantId, int FunctieId, decimal Prijs);
public sealed record VerkoopToeslagDto(string Id, string Naam, decimal Verkoop, decimal Zzp);
public sealed record VerkoopMedewerkerDto(string Id, string Contract, decimal? Uurloon, int? FunctieId);
/// <summary>
/// Prijs van een machine voor Verkoop, uit de standaard-tariefafspraak van het stuk. Per = eenheid van die afspraak
/// (uur, dag, week, kilometer, stuk); de prijs staat in het veld van die eenheid en altijd in Prijs.
/// Zonder standaardafspraak: Per "dag" en geen prijzen.
/// </summary>
public sealed record VerkoopMaterieelDto(Guid Id, string? Code, string? Naam, string Per, decimal? Uurprijs, decimal? Dagprijs, decimal? Weekprijs,
  decimal? Prijs = null, string? Afspraak = null);
public sealed record VerkoopInhuurTariefDto(int FunctieId, decimal Prijs);
/// <summary>Artikel (materiaal) met verkooptarief per eenheid; Tarief leeg = 'zie prijs' (geen vast tarief).</summary>
public sealed record VerkoopArtikelDto(Guid Id, string Naam, string? Eenheid, decimal? Tarief);
/// <summary>Inhuurmedewerker; ZZP'ers (eigen bedrijf) hebben KvK en een inkooptarief per functie voor de self-bill.</summary>
public sealed record VerkoopInhuurDto(Guid Id, string Naam, bool Zzp, string? Kvk, List<VerkoopInhuurTariefDto> Tarieven,
  decimal? KmTarief = null);

/// <summary>Alles wat Verkoop nodig heeft om bedragen uit te rekenen (tarieven, toeslagen, contracten, materieelprijzen).</summary>
public sealed record VerkoopReferentiesDto(
  List<VerkoopFunctieDto> Functies, List<VerkoopKlantTariefDto> KlantTarieven, List<VerkoopToeslagDto> Toeslagen,
  decimal LoonOpslag, List<VerkoopMedewerkerDto> Medewerkers, List<VerkoopMaterieelDto> Materieel, List<VerkoopInhuurDto> Inhuur,
  decimal VroegKorting, int VroegDagen, int SbTermijn, List<VerkoopArtikelDto>? Artikelen = null,
  decimal KmVerkoop = 0.43m);

public sealed record UrenstaatMaterieelUrenDto(Guid KlusId, Guid MaterieelId, int Minuten);
public sealed record UrenstaatExtraDto(string? Omschrijving, decimal Aantal, decimal Prijs, string? Eenheid);

/// <summary>
/// Vastgelegde regel van een goedgekeurde dag. Soort uren: Aantal = verkoopminuten; mat: minuten (per uur) of aantal dagen/weken;
/// extra: aantal in de eenheid; km: gereden kilometers met eigen vervoer. Inkoopvelden alleen bij uren en km.
/// </summary>
public sealed record UrenstaatRegelDto(
  Guid? Id, string Soort, Guid? WerkbonId, string? WerkbonNummer, string? MedewerkerId, Guid? InhuurmedewerkerId, Guid? KlusId,
  Guid? MaterieelId, string? Code, string Naam, int? FunctieId, string? Functie, string? Contract, bool Extern, string? TijdTxt,
  int? BrutoMin, int? ReisMin, int? PauzeMin, decimal Aantal, string? Eenheid, decimal Prijs, decimal Toeslag, string? ToeslagTxt,
  decimal Bedrag, bool Afwijkend, int? ReisDeelMin, string? Noot, int? InkoopMin, string? InkoopReden, int? InkoopBetaalMin,
  decimal? InkoopPrijs, decimal? InkoopToeslag, decimal? InkoopBedrag, decimal? InkoopLoon, decimal? InkoopUurloon);

/// <summary>Urenstaat: per werkopdracht per dag de goedkeuring van inkoop en verkoop.</summary>
public sealed record UrenstaatDto(
  Guid WerkopdrachtId, DateOnly Datum, string Status, List<UrenstaatMaterieelUrenDto> MaterieelUren, List<UrenstaatExtraDto> Extra,
  List<UrenstaatRegelDto> Regels, decimal? TotVerkoop, decimal? TotInkoop, bool? Regie, DateTimeOffset? GoedgekeurdOp,
  string? GoedgekeurdDoor, Guid? ProformaId, long Version);

public sealed record UrenstaatWriteRequest(List<UrenstaatMaterieelUrenDto>? MaterieelUren, List<UrenstaatExtraDto>? Extra);

public sealed record UrenstaatGoedkeurRequest(long Version, List<UrenstaatRegelDto> Regels, decimal TotVerkoop, decimal TotInkoop, bool Regie);

public sealed record WerkbonVerkoopWriteRequest(int? VerkoopMin, int? FunctieId);

public sealed record MedewerkerContractDto(string MedewerkerId, string Contract, decimal? Uurloon, int? FunctieId, long Version);
public sealed record MedewerkerContractWriteRequest(string? Contract, decimal? Uurloon, int? FunctieId);

public sealed record MaterieelPrijsDto(Guid MaterieelId, string Per, decimal? Uurprijs, decimal? Dagprijs, decimal? Weekprijs, long Version);
public sealed record MaterieelPrijsWriteRequest(string? Per, decimal? Uurprijs, decimal? Dagprijs, decimal? Weekprijs);
