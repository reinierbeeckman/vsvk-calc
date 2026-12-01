namespace Vsvk.Api.DTOs;

/// <summary>Extra meegenomen materiaal zoals het op de papieren werkbon staat.</summary>
public sealed record WerkbonExtraDto(string Omschrijving, string Aantal, string Eenheid);

/// <summary>Wat er op papier stond toen de bon voor het eerst werd gedigitaliseerd.</summary>
public sealed record WerkbonOrigineelDto(TimeOnly? Start, TimeOnly? Eind, int? ReistijdMin, int? PauzeMin);

public sealed record WerkbonRegistratieDto(
  Guid WerkbonId, TimeOnly? Start, TimeOnly? Eind, int? ReistijdMin, int? PauzeMin, string? Opmerking,
  List<WerkbonExtraDto> Extra, string? OvergenomenDoor, DateTimeOffset? OvergenomenOp,
  WerkbonOrigineelDto? Origineel, long Version);

/// <summary>Per werkbon: telefoon van de medewerker (WhatsApp) en de registratie als die er is.</summary>
public sealed record WerkbonDigitaalDto(Guid WerkbonId, string? Telefoon, WerkbonRegistratieDto? Registratie);

public sealed record WerkbonRegistratieWriteRequest(
  TimeOnly? Start, TimeOnly? Eind, int? ReistijdMin, int? PauzeMin, string? Opmerking, List<WerkbonExtraDto>? Extra);

/// <summary>Resultaat van opslaan: de registratie en de (eventueel bijgewerkte) status van de werkbon.</summary>
public sealed record WerkbonRegistratieResultDto(WerkbonRegistratieDto Registratie, string Status);
