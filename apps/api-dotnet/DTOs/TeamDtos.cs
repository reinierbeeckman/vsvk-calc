namespace Vsvk.Api.DTOs;

public sealed record TeamAbsenceRequest(
  string? Soort, Guid? MedewerkerId, Guid? MaterieelId, string? Type,
  DateOnly? Van, DateOnly? Tot, bool HeleDag = true,
  decimal? StartUur = null, decimal? EindUur = null, string? Opmerking = null);

public sealed record TeamAbsenceDto(
  Guid Id, string Soort, Guid? MedewerkerId, Guid? MaterieelId, string Wie, string? Sub,
  string Type, DateOnly Van, DateOnly Tot, bool HeleDag, decimal? StartUur, decimal? EindUur,
  string? Opmerking, long Version, DateTimeOffset GemeldOp, string GemeldDoor,
  DateTimeOffset GewijzigdOp, string GewijzigdDoor, bool Inhuur = false)
{
  public string ETag => Vsvk.Api.Http.StrongEtag.Format(Version);
}

public sealed record TeamJobImpactDto(
  Guid KlusId, DateOnly Datum, string Tijd, string Klant, string Kop, string WerkopdrachtNummer);
public sealed record TeamImpactResponse(List<TeamJobImpactDto> GeraakteKlussen);
public sealed record TeamAbsenceMutationResult(TeamAbsenceDto? Absence, bool Conflict, bool NotFound);
public sealed record TeamDayOutResult(TeamAbsenceDto? Absence, Guid? SplitId, bool Conflict, bool NotFound);

public sealed record TeamSignalJobDto(Guid Id, DateOnly Datum, string Klant);
public sealed record TeamAbsenceConflictDto(
  Guid AfwezigheidId, Guid? MedewerkerId, Guid? MaterieelId, string Wie, string Soort,
  string Type, string Kleur, string Periode, List<TeamSignalJobDto> Klussen, bool Inhuur = false);
public sealed record TeamSignalsDto(
  int NuAfwezig, int Ziek, int BotstMetPlanning, int CertVerlopen, int CertBinnenkort,
  int SignaalDagen, List<TeamAbsenceConflictDto> Botsingen);

public sealed record TeamRosterDayDto(DateOnly Datum, bool Weekend, bool Vandaag, int Week);
public sealed record TeamRosterAbsenceCellDto(Guid Id, string Type, string Kort, string Kleur, bool Deel);
public sealed record TeamRosterCellDto(
  TeamRosterAbsenceCellDto? Afwezigheid, bool Dag, bool Nacht, bool Botsing, List<string> Tooltip);
public sealed record TeamRosterSignalDto(string St, string Tekst);
/// <summary>Rij in het rooster. Contract: intern (user_information), loondienst, zzp of extern (inhuurmedewerkers); OpPlanbord false = niet declarabel.
/// Zoek: kenmerken die niet in het rooster staan maar wel doorzoekbaar zijn (vestiging, bij materieel ook ID, serienummer en merk).</summary>
public sealed record TeamRosterRowDto(
  Guid Id, string Naam, string? Sub, TeamRosterSignalDto? Signaal,
  Dictionary<string, TeamRosterCellDto> Cellen, bool OpPlanbord = true, string? Contract = null,
  List<string>? Zoek = null);
public sealed record TeamRosterDto(
  List<TeamRosterDayDto> Dagen, List<TeamRosterRowDto> Medewerkers, List<TeamRosterRowDto> Materieel);

public sealed record TeamCertificateCellDto(bool Heeft, DateOnly? GeldigTot, string Status);
public sealed record TeamCertificateRowDto(
  Guid Id, string Naam, Dictionary<string, TeamCertificateCellDto> Cellen);
public sealed record TeamCertificateAttentionDto(
  string Soort, Guid Id, string Wie, string Wat, DateOnly? Vervaldatum,
  string Status, int? DagenTot, int KlussenNaVerval);
public sealed record TeamInspectionDto(
  Guid Id, string Code, string Naam, string Type, DateOnly? KeuringTot, string Status,
  List<string>? Zoek = null);
public sealed record TeamCertificatesDto(
  List<TeamCertificateAttentionDto> Aandachtspunten,
  List<string> Skills, List<TeamCertificateRowDto> Rijen, List<TeamInspectionDto> Keuringen,
  int SignaalDagen, long Version);

public sealed record TeamCardAbsenceDto(
  Guid Id, string Type, DateOnly Van, DateOnly Tot, string? Opmerking, long Version, int GeraakteKlussen);
public sealed record TeamUpcomingJobDto(
  Guid Id, DateOnly Datum, string Tijd, string Klant, string WerkopdrachtNummer, string Omschrijving);
public sealed record TeamEmployeeCardDto(
  Guid Id, string? Personeelsnummer, string? Naam, string? Functie, string? Telefoon,
  string? Email, string? Vestiging, bool Actief, long Version, List<TeamCardAbsenceDto> Afwezigheden,
  List<TeamUpcomingJobDto> KomendeKlussen, List<TeamSkillDto> Skills, bool OpPlanbord = true, string? Contract = null);
public sealed record TeamSkillDto(string Naam, DateOnly? DiplomaOp, DateOnly? GeldigTot, string Status);
public sealed record TeamEquipmentCardDto(
  Guid Id, string? Code, string? Omschrijving, string? Type, string? Kenteken, string? Serienummer,
  string? Specificatie, string? Vestiging, DateOnly? KeuringTot, string KeuringStatus, long Version,
  List<TeamCardAbsenceDto> Afwezigheden, List<TeamUpcomingJobDto> KomendeKlussen);

public sealed record TeamSignaalDagenRequest(int Waarde);
/// <summary>Niet declarabel = niet op het planbord (op_planbord = false).</summary>
public sealed record TeamPlanbordRequest(bool? OpPlanbord);
public sealed record TeamSignaalDagenDto(int Waarde, long Version);
public sealed record TeamSkillWriteDto(string Skill, bool Heeft, DateOnly? GeldigTot);
public sealed record TeamInspectionUpdateRequest(DateOnly? KeuringTot);
public sealed record TeamMutationResult(bool Conflict, bool NotFound, long? Version);
public sealed record TeamReplacementCandidateDto(Guid Id, string Naam, bool KentKlus, bool AlGepland);
public sealed record TeamReplacementRowDto(
  Guid KlusId, Guid WerkopdrachtId, long Version, DateOnly Datum, string Tijd, string Klant,
  string Kop, List<TeamReplacementCandidateDto> Kandidaten, string Voorstel);
public sealed record TeamReplacementDto(
  Guid AfwezigheidId, string Wie, string Type, string Periode, List<TeamReplacementRowDto> Rijen,
  bool Inhuur = false, string Soort = "mw");
public sealed record TeamReplacementChoiceDto(Guid KlusId, DateOnly Datum, string Keuze, long Version);
public sealed record TeamReplacementRequest(List<TeamReplacementChoiceDto> Rijen);
public sealed record TeamReplacementResult(int KlussenAangepast, int WerkbonnenVervallen);
