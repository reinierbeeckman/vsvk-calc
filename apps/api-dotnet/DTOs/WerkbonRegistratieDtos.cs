namespace Vsvk.Api.DTOs;

/// <summary>
/// Extra op de werkbon. Soort 'vrij' = meegenomen materiaal zoals het op papier staat. Bij het digitaliseren kan de
/// administratie ook buiten de planning om afrekenen: 'mens' (MedewerkerId of InhuurmedewerkerId, FunctieId, Aantal = uren),
/// 'materieel' (MaterieelId, Aantal in de eenheid van de tariefafspraak) of 'materiaal' (ArtikelId, Aantal).
/// </summary>
public sealed record WerkbonExtraDto(string Omschrijving, string Aantal, string Eenheid, string Soort = "vrij",
  Guid? MedewerkerId = null, Guid? InhuurmedewerkerId = null, int? FunctieId = null, Guid? MaterieelId = null, Guid? ArtikelId = null,
  decimal? Prijs = null);

/// <summary>Wat er op papier stond toen de bon voor het eerst werd gedigitaliseerd.</summary>
public sealed record WerkbonOrigineelDto(TimeOnly? Start, TimeOnly? Eind, int? ReistijdMin, int? PauzeMin);

public sealed record WerkbonRegistratieDto(
  Guid WerkbonId, TimeOnly? Start, TimeOnly? Eind, int? ReistijdMin, int? PauzeMin, string? Opmerking,
  List<WerkbonExtraDto> Extra, string? OvergenomenDoor, DateTimeOffset? OvergenomenOp,
  WerkbonOrigineelDto? Origineel, long Version, WerkbonUrenDto? Uren = null, int? ReistijdTerugMin = null,
  int? GeredenKm = null);

/// <summary>Per werkbon: telefoon van de medewerker (WhatsApp) en de registratie als die er is.</summary>
public sealed record WerkbonDigitaalDto(Guid WerkbonId, string? Telefoon, WerkbonRegistratieDto? Registratie);

public sealed record WerkbonRegistratieWriteRequest(
  TimeOnly? Start, TimeOnly? Eind, int? ReistijdMin, int? PauzeMin, string? Opmerking, List<WerkbonExtraDto>? Extra,
  int? ReistijdTerugMin = null, int? GeredenKm = null);

/// <summary>Resultaat van opslaan: de registratie en de (eventueel bijgewerkte) status van de werkbon.</summary>
public sealed record WerkbonRegistratieResultDto(WerkbonRegistratieDto Registratie, string Status);

/// <summary>Overgetikte tijden voor Inkoop en de vaststelling. Tijden als op de klok; over middernacht loopt door.</summary>
public sealed record WerkbonUrenDto(
  TimeOnly? Vertrek, TimeOnly? Aankomst, TimeOnly? VertrekWerk, TimeOnly? Terug,
  int? InkoopMin, string? InkoopReden, DateTimeOffset? InkoopVastOp, string? InkoopVastDoor, int? InkoopVastMin,
  int? VerkoopMin = null, int? FunctieId = null);

/// <summary>Tijden wijzigen in Inkoop (volledige vervanging van deze velden).</summary>
public sealed record WerkbonUrenWriteRequest(
  TimeOnly? Vertrek, TimeOnly? Aankomst, TimeOnly? VertrekWerk, TimeOnly? Terug, int? PauzeMin,
  int? InkoopMin, string? InkoopReden, int? GeredenKm = null);

/// <summary>Ordernummers van de klant op de werkopdracht van een werkbon (gelden voor de hele werkopdracht).</summary>
public sealed record WerkbonOrdernummersRequest(List<string>? Ordernummers);
public sealed record WerkbonOrdernummersDto(Guid WerkopdrachtId, long Version, List<string> Ordernummers);

public sealed record WerkbonVaststellenItem(Guid Id, long Version);
public sealed record WerkbonVaststellenRequest(List<WerkbonVaststellenItem>? Bonnen);
public sealed record WerkbonVaststellenUitslag(Guid Id, bool Ok, string? Reden, WerkbonRegistratieDto? Registratie);
