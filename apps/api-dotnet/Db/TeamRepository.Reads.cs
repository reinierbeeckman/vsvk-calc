using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Vsvk.Api.Auth;
using Vsvk.Api.DTOs;
using Vsvk.Api.Services;

namespace Vsvk.Api.Db;

public sealed partial class TeamRepository
{
  private sealed record TeamAssignment(
    string Soort, Guid ResourceId, Guid KlusId, Guid WerkopdrachtId, long WerkopdrachtVersion,
    DateOnly Datum, TimeOnly? Start, TimeOnly? Eind, string Klant, string WerkopdrachtNummer,
    string Omschrijving, string ResourceName, Guid? MedewerkerId, string? WerkbonStatus, bool ZonderTijd = false);

  private sealed record EmployeeRow(
    Guid Id, string Naam, string? Functie, string? Vestiging, long Version,
    List<TeamSkillDto> Skills, string Contract = "intern", bool OpPlanbord = true);

  private sealed record EquipmentRow(
    Guid Id, string Naam, string? Code, string? Type, string? Vestiging,
    string? Kenteken, string? Serienummer, string? Specificatie, DateOnly? KeuringTot, long Version, string? Zoeknaam);

  public async Task<TeamImpactResponse> GetImpactAsync(
    TeamAbsenceRequest request, Guid? branchId, CancellationToken cancellationToken)
  {
    var from = request.Van ?? TeamScheduleRules.NetherlandsToday;
    var to = request.Tot ?? from;
    var assignments = await LoadAssignmentsAsync(from.AddDays(-1), to, branchId, cancellationToken);
    var absence = new Afwezigheid
    {
      Soort = request.Soort ?? "", MedewerkerId = request.MedewerkerId, MaterieelId = request.MaterieelId,
      Van = from, Tot = to, HeleDag = request.HeleDag,
      StartUur = request.StartUur, EindUur = request.EindUur
    };
    return new(FindImpacts(absence, assignments, TeamScheduleRules.NetherlandsToday));
  }

  public async Task<TeamSignalsDto> GetSignalsAsync(
    Guid? branchId, DateOnly today, TeamZicht zicht, CancellationToken cancellationToken)
  {
    var through = today.AddDays(30);
    var visible = zicht.Filter(await ListAbsencesAsync(today, through, branchId, cancellationToken));
    var hired = visible.Where(item => item.Inhuur).Select(item => item.Id).ToHashSet();
    var absences = visible.Select(item => new Afwezigheid
      {
        Id = item.Id, Soort = item.Soort, MedewerkerId = item.MedewerkerId, MaterieelId = item.MaterieelId,
        Type = item.Type, Van = item.Van, Tot = item.Tot, HeleDag = item.HeleDag,
        StartUur = item.StartUur, EindUur = item.EindUur
      }).ToList();
    var assignments = await LoadAssignmentsAsync(today.AddDays(-1), through, branchId, cancellationToken);
    var current = absences.Where(item => item.Van <= today && item.Tot >= today && item.Soort == "mw").ToList();
    var conflicts = absences.Select(absence => new
      {
        Absence = absence,
        Jobs = FindImpacts(absence, assignments, today)
      })
      .Where(item => item.Jobs.Count > 0)
      .Select(item => new TeamAbsenceConflictDto(
        item.Absence.Id, item.Absence.MedewerkerId, item.Absence.MaterieelId,
        assignments.FirstOrDefault(job => job.Soort == item.Absence.Soort &&
          job.ResourceId == (item.Absence.MedewerkerId ?? item.Absence.MaterieelId))?.ResourceName
          ?? GetResourceName(item.Absence, assignments),
        item.Absence.Soort, item.Absence.Type, AbsenceColor(item.Absence.Type),
        FormatPeriod(item.Absence.Van, item.Absence.Tot),
        item.Jobs.Select(job => new TeamSignalJobDto(job.KlusId, job.Datum, job.Klant)).ToList(),
        hired.Contains(item.Absence.Id)))
      .ToList();
    var certificates = await GetCertificatesAsync(branchId, today, cancellationToken);
    var settings = await context.TeamInstellingen.AsNoTracking().SingleAsync(item => item.Id == 1, cancellationToken);
    return new(current.Select(item => item.MedewerkerId).Distinct().Count(),
      current.Where(item => item.Type == "Ziek").Select(item => item.MedewerkerId).Distinct().Count(),
      conflicts.Sum(item => item.Klussen.Count),
      certificates.Aandachtspunten.Count(item => item.Status == "verlopen"),
      certificates.Aandachtspunten.Count(item => item.Status == "binnenkort"),
      settings.SignaalDagen, conflicts);
  }

  public async Task<TeamRosterDto> GetRosterAsync(
    DateOnly from, int days, Guid? branchId, DateOnly today, TeamZicht zicht, CancellationToken cancellationToken)
  {
    var to = from.AddDays(days - 1);
    var employees = (await LoadEmployeesAsync(branchId, activeOnly: true, cancellationToken, metInhuur: true, metExtern: true))
      .Where(item => zicht.Voor(item.Contract is InhuurContract.Zzp or InhuurContract.Extern) != TeamAccess.None).ToList();
    var equipment = zicht.Eigen == TeamAccess.None ? [] : await LoadEquipmentAsync(branchId, cancellationToken);
    var absences = zicht.Filter(await ListAbsencesAsync(from.AddDays(-1), to, branchId, cancellationToken));
    var assignments = await LoadAssignmentsAsync(from.AddDays(-1), to, branchId, cancellationToken);
    var settings = await context.TeamInstellingen.AsNoTracking().SingleAsync(item => item.Id == 1, cancellationToken);
    var dates = Enumerable.Range(0, days).Select(offset => from.AddDays(offset)).ToList();

    var employeeRows = employees.Select(employee => BuildRosterRow(
      employee.Id, employee.Naam, employee.Contract == "intern" ? employee.Functie
        : string.Join(" · ", new[] { employee.Functie, employee.Contract }.Where(part => !string.IsNullOrWhiteSpace(part))),
      EmployeeSignal(employee.Skills, today, settings.SignaalDagen),
      "mw", dates, absences, assignments) with
      { OpPlanbord = employee.OpPlanbord, Contract = employee.Contract, Zoek = SearchTerms(employee.Vestiging) }).ToList();
    var equipmentRows = equipment.Select(item => BuildRosterRow(
      item.Id, item.Naam, item.Type, EquipmentSignal(item.KeuringTot, today, settings.SignaalDagen),
      "mat", dates, absences, assignments) with { Zoek = EquipmentSearchTerms(item) }).ToList();
    var dayRows = dates.Select(date => new TeamRosterDayDto(
      date, date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday, date == today,
      ISOWeek.GetWeekOfYear(date.ToDateTime(TimeOnly.MinValue)))).ToList();
    return new(dayRows, employeeRows, equipmentRows);
  }

  public async Task<TeamCertificatesDto> GetCertificatesAsync(
    Guid? branchId, DateOnly today, CancellationToken cancellationToken)
  {
    var employees = await LoadEmployeesAsync(branchId, activeOnly: true, cancellationToken, metInhuur: true);
    var equipment = await LoadEquipmentAsync(branchId, cancellationToken);
    var skills = await context.Skills.AsNoTracking().OrderBy(item => item.Name)
      .Select(item => item.Name).ToListAsync(cancellationToken);
    var settings = await context.TeamInstellingen.AsNoTracking().SingleAsync(item => item.Id == 1, cancellationToken);
    var assignments = await LoadAssignmentsAsync(today, today.AddYears(2), branchId, cancellationToken);

    var rows = employees.Select(employee => new TeamCertificateRowDto(
      employee.Id, employee.Naam, skills.ToDictionary(
        skill => skill,
        skill =>
        {
          var certificate = employee.Skills.FirstOrDefault(item => item.Naam == skill);
          return new TeamCertificateCellDto(certificate is not null, certificate?.GeldigTot,
            CertificateStatus(certificate?.GeldigTot, today, settings.SignaalDagen));
        }, StringComparer.Ordinal))).ToList();

    var employeeAttention = employees.SelectMany(employee => employee.Skills
      .Where(skill => skill.GeldigTot.HasValue && skill.GeldigTot.Value <= today.AddDays(settings.SignaalDagen))
      .Select(skill =>
      {
        var date = skill.GeldigTot!.Value;
        var count = assignments.Count(item => item.Soort == "mw" && item.ResourceId == employee.Id && item.Datum > date);
        var status = date < today ? "verlopen" : "binnenkort";
        return new TeamCertificateAttentionDto("mw", employee.Id, employee.Naam, skill.Naam, date,
          status, date.DayNumber - today.DayNumber, count);
      }));
    var equipmentAttention = equipment.Where(item => item.KeuringTot.HasValue &&
        item.KeuringTot.Value <= today.AddDays(settings.SignaalDagen))
      .Select(item =>
      {
        var date = item.KeuringTot!.Value;
        var count = assignments.Count(assignment =>
          assignment.Soort == "mat" && assignment.ResourceId == item.Id && assignment.Datum > date);
        return new TeamCertificateAttentionDto("mat", item.Id, item.Naam, "Keuring", date,
          date < today ? "verlopen" : "binnenkort", date.DayNumber - today.DayNumber, count);
      });
    var inspections = equipment.Select(item => new TeamInspectionDto(
      item.Id, item.Code ?? item.Naam, item.Naam, item.Type ?? "Materieel",
      item.KeuringTot, EquipmentStatus(item.KeuringTot, today, settings.SignaalDagen),
      EquipmentSearchTerms(item))).ToList();
    var attention = employeeAttention.Concat(equipmentAttention)
      .OrderBy(item => item.Vervaldatum).ThenBy(item => item.Wie).ToList();
    return new(attention, skills, rows, inspections, settings.SignaalDagen, settings.Version);
  }

  public async Task<TeamEmployeeCardDto?> GetEmployeeCardAsync(
    Guid employeeId, Guid? branchId, DateOnly today, TeamZicht zicht, CancellationToken cancellationToken)
  {
    var employee = await context.UserInformation.AsNoTracking()
      .Where(item => item.KeycloakSubject == employeeId &&
        (branchId == null || item.VestigingId == null || item.VestigingId == branchId))
      .Select(item => new
      {
        item.KeycloakSubject, item.EmployeeNumber, item.DisplayName, item.JobTitle, item.PhoneNumber,
        item.EmailAddress, Vestiging = item.Vestiging == null ? null : item.Vestiging.Naam,
        item.IsActive, item.Version, item.OpPlanbord,
        Skills = item.Skills.OrderBy(skill => skill.Skill.Name)
          .Select(skill => new { skill.Skill.Name, skill.DiplomaOn, skill.ValidUntil }).ToList()
      })
      .SingleOrDefaultAsync(cancellationToken);
    if (employee is null) return await GetInhuurCardAsync(employeeId, branchId, today, zicht, cancellationToken);

    var absences = zicht.Filter(await ListAbsencesAsync(today.AddDays(-60), DateOnly.MaxValue, branchId, cancellationToken));
    var employeeAbsences = absences.Where(item => item.Soort == "mw" && item.MedewerkerId == employeeId).ToList();
    var assignments = await LoadAssignmentsAsync(today.AddDays(-1), today.AddYears(1), branchId, cancellationToken,
      employeeId, "mw");
    var cards = employeeAbsences.Select(item => new TeamCardAbsenceDto(
      item.Id, item.Type, item.Van, item.Tot, item.Opmerking, item.Version,
      FindImpacts(new Afwezigheid
      {
        Soort = item.Soort, MedewerkerId = item.MedewerkerId, Van = item.Van, Tot = item.Tot,
        HeleDag = item.HeleDag, StartUur = item.StartUur, EindUur = item.EindUur
      }, assignments, today).Count)).ToList();
    var upcoming = UpcomingJobs(assignments, employeeId, "mw", today);
    var settings = await context.TeamInstellingen.AsNoTracking().SingleAsync(item => item.Id == 1, cancellationToken);
    var skills = employee.Skills.Select(item => new TeamSkillDto(
      item.Name, item.DiplomaOn, item.ValidUntil,
      CertificateStatus(item.ValidUntil, today, settings.SignaalDagen))).ToList();
    return new(employee.KeycloakSubject, employee.EmployeeNumber, employee.DisplayName, employee.JobTitle,
      employee.PhoneNumber, employee.EmailAddress, employee.Vestiging, employee.IsActive, employee.Version,
      cards, upcoming, skills, employee.OpPlanbord, "intern");
  }

  /// <summary>Kaart van een medewerker uit inhuurmedewerkers (loondienst buitendienst of zzp); certificaten volgen later.</summary>
  private async Task<TeamEmployeeCardDto?> GetInhuurCardAsync(
    Guid id, Guid? branchId, DateOnly today, TeamZicht zicht, CancellationToken cancellationToken)
  {
    var person = await context.Inhuurmedewerkers.AsNoTracking()
      .Where(item => item.Id == id && (branchId == null || item.VestigingId == null || item.VestigingId == branchId))
      .Select(item => new
      {
        item.Id, item.Naam, item.Functie, item.Telefoon, item.Email, item.Actief, item.Version, item.OpPlanbord, item.ContractType,
        Vestiging = context.Vestigingen.Where(branch => branch.Id == item.VestigingId).Select(branch => branch.Naam).FirstOrDefault()
      })
      .SingleOrDefaultAsync(cancellationToken);
    if (person is null) return null;
    var absences = zicht.Filter(await ListAbsencesAsync(today.AddDays(-60), DateOnly.MaxValue, branchId, cancellationToken));
    var assignments = await LoadAssignmentsAsync(today.AddDays(-1), today.AddYears(1), branchId, cancellationToken, id, "mw");
    var cards = absences.Where(item => item.Soort == "mw" && item.MedewerkerId == id).Select(item => new TeamCardAbsenceDto(
      item.Id, item.Type, item.Van, item.Tot, item.Opmerking, item.Version,
      FindImpacts(new Afwezigheid
      {
        Soort = item.Soort, MedewerkerId = id, Van = item.Van, Tot = item.Tot,
        HeleDag = item.HeleDag, StartUur = item.StartUur, EindUur = item.EindUur
      }, assignments, today).Count)).ToList();
    var settings = await context.TeamInstellingen.AsNoTracking().SingleAsync(item => item.Id == 1, cancellationToken);
    var skills = ((await InhuurSkillsAsync([id], cancellationToken)).GetValueOrDefault(id) ?? [])
      .Select(item => item with { Status = CertificateStatus(item.GeldigTot, today, settings.SignaalDagen) }).ToList();
    return new(person.Id, null, person.Naam, person.Functie, person.Telefoon, person.Email, person.Vestiging,
      person.Actief, person.Version, cards, UpcomingJobs(assignments, id, "mw", today), skills, person.OpPlanbord,
      person.ContractType);
  }

  public async Task<TeamEquipmentCardDto?> GetEquipmentCardAsync(
    Guid equipmentId, Guid? branchId, DateOnly today, TeamZicht zicht, CancellationToken cancellationToken)
  {
    var equipment = await context.MaterieelItems.AsNoTracking()
      .Where(item => item.Id == equipmentId && item.IsActive &&
        (branchId == null || item.StandplaatsId == null || item.StandplaatsId == branchId))
      .Select(item => new
      {
        item.Id, item.Kenteken, item.Zoeknaam, item.Omschrijving, Type = item.MaterieelCategorie == null ? null : item.MaterieelCategorie.Naam,
        item.Serienummer, item.Merk, Vestiging = item.Standplaats == null ? null : item.Standplaats.Naam,
        item.KeuringGeldigTot, item.Version
      })
      .SingleOrDefaultAsync(cancellationToken);
    if (equipment is null) return null;

    var absences = zicht.Filter(await ListAbsencesAsync(today.AddDays(-60), DateOnly.MaxValue, branchId, cancellationToken));
    var equipmentAbsences = absences.Where(item => item.Soort == "mat" && item.MaterieelId == equipmentId).ToList();
    var assignments = await LoadAssignmentsAsync(today.AddDays(-1), today.AddYears(1), branchId, cancellationToken,
      equipmentId, "mat");
    var cards = equipmentAbsences.Select(item => new TeamCardAbsenceDto(
      item.Id, item.Type, item.Van, item.Tot, item.Opmerking, item.Version,
      FindImpacts(new Afwezigheid
      {
        Soort = item.Soort, MaterieelId = item.MaterieelId, Van = item.Van, Tot = item.Tot,
        HeleDag = item.HeleDag, StartUur = item.StartUur, EindUur = item.EindUur
      }, assignments, today).Count)).ToList();
    var upcoming = UpcomingJobs(assignments, equipmentId, "mat", today);
    var settings = await context.TeamInstellingen.AsNoTracking().SingleAsync(item => item.Id == 1, cancellationToken);
    return new(equipment.Id, MaterieelLabel.Code(equipment.Kenteken, equipment.Zoeknaam, equipment.Serienummer), equipment.Omschrijving,
      equipment.Type, equipment.Kenteken, equipment.Serienummer, equipment.Merk, equipment.Vestiging,
      equipment.KeuringGeldigTot, EquipmentStatus(equipment.KeuringGeldigTot, today, settings.SignaalDagen),
      equipment.Version, cards, upcoming);
  }

  /// <param name="metInhuur">Ook medewerkers uit inhuurmedewerkers in loondienst en zzp.</param>
  /// <param name="metExtern">Daarbij ook externen.</param>
  private async Task<List<EmployeeRow>> LoadEmployeesAsync(
    Guid? branchId, bool activeOnly, CancellationToken cancellationToken, bool metInhuur = false, bool metExtern = false)
  {
    var query = context.UserInformation.AsNoTracking();
    if (activeOnly) query = query.Where(item => item.IsActive);
    if (branchId.HasValue)
      query = query.Where(item => item.VestigingId == null || item.VestigingId == branchId);
    var intern = await query.OrderBy(item => item.DisplayName)
      .Select(item => new EmployeeRow(
        item.KeycloakSubject, item.DisplayName ?? "Onbekende medewerker", item.JobTitle,
        item.Vestiging == null ? null : item.Vestiging.Naam, item.Version,
        item.Skills.OrderBy(skill => skill.Skill.Name)
          .Select(skill => new TeamSkillDto(skill.Skill.Name, skill.DiplomaOn, skill.ValidUntil, ""))
          .ToList(), "intern", item.OpPlanbord))
      .ToListAsync(cancellationToken);
    if (!metInhuur) return intern;
    var vandaag = TeamScheduleRules.NetherlandsToday;
    var inhuurQuery = context.Inhuurmedewerkers.AsNoTracking()
      .Where(item => item.ContractType == InhuurContract.Loondienst || item.ContractType == InhuurContract.Zzp ||
        (metExtern && item.ContractType == InhuurContract.Extern));
    if (activeOnly) inhuurQuery = inhuurQuery.Where(item => item.Actief && (item.UitDienstPer == null || item.UitDienstPer > vandaag));
    if (branchId.HasValue) inhuurQuery = inhuurQuery.Where(item => item.VestigingId == null || item.VestigingId == branchId);
    var inhuur = await inhuurQuery
      .Select(item => new EmployeeRow(item.Id, item.Naam, item.Functie,
        context.Vestigingen.Where(branch => branch.Id == item.VestigingId).Select(branch => branch.Naam).FirstOrDefault(),
        item.Version, new List<TeamSkillDto>(), item.ContractType, item.OpPlanbord))
      .ToListAsync(cancellationToken);
    var inhuurIds = inhuur.Select(item => item.Id).ToList();
    var inhuurSkills = (await InhuurSkillsAsync(inhuurIds, cancellationToken));
    foreach (var row in inhuur) if (inhuurSkills.TryGetValue(row.Id, out var lijst)) row.Skills.AddRange(lijst);
    // staat iemand ook als medewerker met login (zelfde naam), dan telt alleen die
    var namen = intern.Select(item => item.Naam.Trim().ToLowerInvariant()).ToHashSet();
    return intern.Concat(inhuur.Where(item => !(item.Contract == "loondienst" && namen.Contains(item.Naam.Trim().ToLowerInvariant()))))
      .OrderBy(item => item.Naam, StringComparer.InvariantCultureIgnoreCase).ToList();
  }

  /// <summary>Certificaten van medewerkers uit inhuurmedewerkers, per id; status wordt door de aanroeper bepaald.</summary>
  private async Task<Dictionary<Guid, List<TeamSkillDto>>> InhuurSkillsAsync(
    IReadOnlyCollection<Guid> ids, CancellationToken cancellationToken)
  {
    if (ids.Count == 0) return new();
    var rows = await context.Set<InhuurmedewerkerSkill>().AsNoTracking()
      .Where(item => ids.Contains(item.InhuurmedewerkerId))
      .OrderBy(item => item.Skill.Name)
      .Select(item => new { item.InhuurmedewerkerId, item.Skill.Name, item.GeldigTot })
      .ToListAsync(cancellationToken);
    return rows.GroupBy(item => item.InhuurmedewerkerId).ToDictionary(group => group.Key,
      group => group.Select(item => new TeamSkillDto(item.Name, null, item.GeldigTot, "")).ToList());
  }

  private async Task<List<EquipmentRow>> LoadEquipmentAsync(Guid? branchId, CancellationToken cancellationToken)
  {
    var query = context.MaterieelItems.AsNoTracking().Where(item => item.IsActive);
    if (branchId.HasValue)
      query = query.Where(item => item.StandplaatsId == null || item.StandplaatsId == branchId);
    var rows = await query.OrderBy(item => item.Kenteken).ThenBy(item => item.Omschrijving)
      .Select(item => new
      {
        item.Id, item.Kenteken, item.Zoeknaam, item.Omschrijving, item.Serienummer, item.Merk, item.KeuringGeldigTot, item.Version,
        Categorie = item.MaterieelCategorie == null ? null : item.MaterieelCategorie.Naam,
        Vestiging = item.Standplaats == null ? null : item.Standplaats.Naam
      })
      .ToListAsync(cancellationToken);
    return rows.Select(item =>
    {
      var label = MaterieelLabel.Van(item.Kenteken, item.Zoeknaam, item.Omschrijving);
      return new EquipmentRow(item.Id, label.Titel, MaterieelLabel.Code(item.Kenteken, item.Zoeknaam, item.Serienummer),
        string.Join(" · ", new[] { label.Detail, item.Categorie }.Where(part => !string.IsNullOrWhiteSpace(part))) is { Length: > 0 } sub ? sub : null,
        item.Vestiging, item.Kenteken, item.Serienummer, item.Merk, item.KeuringGeldigTot, item.Version, item.Zoeknaam);
    }).ToList();
  }

  private async Task<List<TeamAssignment>> LoadAssignmentsAsync(
    DateOnly from, DateOnly to, Guid? branchId, CancellationToken cancellationToken,
    Guid? resourceId = null, string? resourceKind = null)
  {
    // Geannuleerd werk houdt niemand bezet, ook niet als er van vóór het loskoppelen nog inzet aan hangt.
    // Werk dat terug is in de werkvoorraad houdt vanaf vandaag ook niemand meer bezet.
    var vandaag = TeamScheduleRules.NetherlandsToday;
    var employeeQuery = context.Inzetten.AsNoTracking()
      .Where(item => !item.Klus.Werkopdracht.Geannuleerd && (!item.Klus.Werkopdracht.Voorraad || item.Datum < vandaag) && item.Actief && item.MedewerkerId != null && item.Datum >= from && item.Datum <= to);
    var materialQuery = context.MaterieelInzetten.AsNoTracking()
      .Where(item => !item.Klus.Werkopdracht.Geannuleerd && (!item.Klus.Werkopdracht.Voorraad || item.Datum < vandaag) && item.Datum >= from && item.Datum <= to);
    if (resourceKind == "mw") employeeQuery = employeeQuery.Where(item => item.MedewerkerId == resourceId);
    if (resourceKind == "mat") materialQuery = materialQuery.Where(item => item.MaterieelId == resourceId);
    if (branchId.HasValue)
    {
      employeeQuery = employeeQuery.Where(item => item.Klus.Werkopdracht.VestigingId == null ||
        item.Klus.Werkopdracht.VestigingId == branchId);
      materialQuery = materialQuery.Where(item => item.Klus.Werkopdracht.VestigingId == null ||
        item.Klus.Werkopdracht.VestigingId == branchId);
    }

    var inhuurQuery = context.Inzetten.AsNoTracking()
      .Where(item => !item.Klus.Werkopdracht.Geannuleerd && (!item.Klus.Werkopdracht.Voorraad || item.Datum < vandaag) && item.Actief && item.MedewerkerId == null && item.InhuurmedewerkerId != null && item.Datum >= from && item.Datum <= to);
    if (resourceKind == "mw") inhuurQuery = inhuurQuery.Where(item => item.InhuurmedewerkerId == resourceId);
    if (resourceKind == "mat") inhuurQuery = inhuurQuery.Where(item => false);
    if (branchId.HasValue)
      inhuurQuery = inhuurQuery.Where(item => item.Klus.Werkopdracht.VestigingId == null || item.Klus.Werkopdracht.VestigingId == branchId);
    var inhuur = await inhuurQuery.Select(item => new TeamAssignment(
      "mw", item.InhuurmedewerkerId!.Value, item.KlusId, item.Klus.WerkopdrachtId,
      item.Klus.Werkopdracht.Version, item.Datum,
      item.StartTijd ?? item.Klus.StartTijd, item.EindTijd ?? item.Klus.EindTijd,
      item.Klus.Werkopdracht.Klant.Bedrijfsnaam, item.Klus.Werkopdracht.Nummer,
      item.Klus.Omschrijving, item.Inhuurmedewerker!.Naam,
      null, item.Werkbon == null ? null : item.Werkbon.Status, item.Klus.ZonderTijd))
      .ToListAsync(cancellationToken);
    var employees = await employeeQuery.Select(item => new TeamAssignment(
      "mw", item.MedewerkerId!.Value, item.KlusId, item.Klus.WerkopdrachtId,
      item.Klus.Werkopdracht.Version, item.Datum,
      item.StartTijd ?? item.Klus.StartTijd, item.EindTijd ?? item.Klus.EindTijd,
      item.Klus.Werkopdracht.Klant.Bedrijfsnaam, item.Klus.Werkopdracht.Nummer,
      item.Klus.Omschrijving, item.Medewerker!.DisplayName ?? "Onbekende medewerker",
      item.MedewerkerId, item.Werkbon == null ? null : item.Werkbon.Status, item.Klus.ZonderTijd))
      .ToListAsync(cancellationToken);
    var materials = await materialQuery.Select(item => new TeamAssignment(
      "mat", item.MaterieelId, item.KlusId, item.Klus.WerkopdrachtId,
      item.Klus.Werkopdracht.Version, item.Datum, item.Klus.StartTijd, item.Klus.EindTijd,
      item.Klus.Werkopdracht.Klant.Bedrijfsnaam, item.Klus.Werkopdracht.Nummer,
      item.Klus.Omschrijving,
      item.Materieel.Kenteken ?? item.Materieel.Zoeknaam ?? item.Materieel.Omschrijving ?? "Materieel",
      item.MedewerkerId, null, item.Klus.ZonderTijd))
      .ToListAsync(cancellationToken);
    return employees.Concat(inhuur).Concat(materials).ToList();
  }

  private static List<TeamJobImpactDto> FindImpacts(
    Afwezigheid absence, List<TeamAssignment> assignments, DateOnly notBefore)
  {
    var resourceId = absence.MedewerkerId ?? absence.InhuurmedewerkerId ?? absence.MaterieelId;
    if (resourceId is null) return [];
    return assignments.Where(item => item.Soort == absence.Soort && item.ResourceId == resourceId &&
        item.Datum >= notBefore && item.Start.HasValue && item.Eind.HasValue && (!item.ZonderTijd || absence.HeleDag))
      .Where(item => TeamScheduleRules.Overlaps(item.Datum, Hours(item.Start!.Value),
        Duration(item.Start.Value, item.Eind!.Value), absence.Van, absence.Tot,
        absence.HeleDag, absence.StartUur, absence.EindUur))
      .OrderBy(item => item.Datum).ThenBy(item => item.Start)
      .Select(item => new TeamJobImpactDto(item.KlusId, item.Datum,
        JobTime(item), item.Klant,
        item.Omschrijving, item.WerkopdrachtNummer))
      .DistinctBy(item => (item.KlusId, item.Datum))
      .ToList();
  }

  private static List<TeamUpcomingJobDto> UpcomingJobs(
    List<TeamAssignment> assignments, Guid resourceId, string kind, DateOnly today) =>
    assignments.Where(item => item.ResourceId == resourceId && item.Soort == kind && item.Datum >= today)
      .OrderBy(item => item.Datum).ThenBy(item => item.Start)
      .Select(item => new TeamUpcomingJobDto(item.KlusId, item.Datum,
        JobTime(item),
        item.Klant, item.WerkopdrachtNummer, item.Omschrijving))
      .DistinctBy(item => item.Id).Take(8).ToList();

  private static string JobTime(TeamAssignment item) => item.ZonderTijd ? "zonder vaste tijd"
    : item.Start.HasValue && item.Eind.HasValue ? FormatTime(item.Start.Value, item.Eind.Value) : "—";

  private static List<string> SearchTerms(params string?[] values) =>
    values.Where(value => !string.IsNullOrWhiteSpace(value)).Select(value => value!.Trim())
      .Distinct(StringComparer.OrdinalIgnoreCase).ToList();

  private static List<string> EquipmentSearchTerms(EquipmentRow item) =>
    SearchTerms(item.Kenteken, item.Zoeknaam, item.Serienummer, item.Specificatie, item.Vestiging);

  private static TeamRosterRowDto BuildRosterRow(
    Guid id, string name, string? sub, TeamRosterSignalDto? signal, string kind,
    List<DateOnly> dates, List<TeamAbsenceDto> absences, List<TeamAssignment> assignments)
  {
    var cells = new Dictionary<string, TeamRosterCellDto>(StringComparer.Ordinal);
    foreach (var date in dates)
    {
      var key = date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
      var absence = absences.FirstOrDefault(item =>
        item.Soort == kind && (kind == "mw" ? item.MedewerkerId : item.MaterieelId) == id &&
        item.Van <= date && item.Tot >= date);
      var jobs = assignments.Where(item => item.Soort == kind && item.ResourceId == id &&
        (item.Datum == date || item.Datum.AddDays(1) == date) && item.Start.HasValue && item.Eind.HasValue).ToList();
      var activeJobs = jobs.Where(item => item.Datum == date).ToList();
      var conflicts = absence is not null && jobs.Any(item => (!item.ZonderTijd || absence.HeleDag) &&
        TeamScheduleRules.Overlaps(item.Datum, Hours(item.Start!.Value), Duration(item.Start.Value, item.Eind!.Value),
          date, date, absence.HeleDag, absence.StartUur, absence.EindUur));
      var tooltips = new List<string>();
      if (absence is not null) tooltips.Add($"{absence.Type} · {absence.Opmerking}".TrimEnd(' ', '·'));
      tooltips.AddRange(jobs.Select(item =>
        $"{(item.Datum == date ? "" : "☾ ")}{JobTime(item)} · {item.WerkopdrachtNummer} · {item.Klant}"));
      if (absence is not null || jobs.Count > 0)
      {
        var day = false;
        var night = false;
        foreach (var job in activeJobs)
        {
          var duration = Duration(job.Start!.Value, job.Eind!.Value);
          var nightHours = NightHours(Hours(job.Start.Value), duration);
          if (nightHours > duration / 2) night = true;
          else day = true;
        }
        cells[key] = new(absence is null ? null : new TeamRosterAbsenceCellDto(
          absence.Id, absence.Type, AbsenceShort(absence.Type), AbsenceColor(absence.Type),
          !absence.HeleDag), day, night, conflicts, tooltips);
      }
    }
    return new(id, name, sub, signal, cells);
  }

  private static TeamRosterSignalDto? EmployeeSignal(List<TeamSkillDto> skills, DateOnly today, int days)
  {
    var skill = skills.Where(item => item.GeldigTot.HasValue)
      .OrderBy(item => item.GeldigTot).FirstOrDefault(item => item.GeldigTot < today || item.GeldigTot <= today.AddDays(days));
    if (skill is null) return null;
    var status = skill.GeldigTot < today ? "verlopen" : "binnenkort";
    return new(status, $"{skill.Naam} {status} op {skill.GeldigTot:dd-MM-yyyy}");
  }

  private static TeamRosterSignalDto? EquipmentSignal(DateOnly? expires, DateOnly today, int days)
  {
    if (!expires.HasValue || expires.Value > today.AddDays(days)) return null;
    var status = expires.Value < today ? "verlopen" : "binnenkort";
    return new(status, $"Keuring {status} op {expires:dd-MM-yyyy}");
  }

  private static string CertificateStatus(DateOnly? date, DateOnly today, int days) =>
    !date.HasValue ? "geen" : date.Value < today ? "verlopen"
      : date.Value <= today.AddDays(days) ? "binnenkort" : "ok";

  private static string EquipmentStatus(DateOnly? date, DateOnly today, int days) =>
    !date.HasValue ? "geen datum" : date.Value < today ? "verlopen"
      : date.Value <= today.AddDays(days) ? "verloopt binnenkort" : "geldig";

  private static string AbsenceShort(string type) => type switch
  {
    "Verlof" => "V", "Ziek" => "Z", "Cursus" => "C", "Bijzonder verlof" => "BV",
    "Vrije dag / ATV" => "ATV", "Onderhoud" => "OH", "Reparatie" => "R",
    "Verhuurd" => "VH", "Keuring" => "K", TeamZicht.Verborgen => "A", _ => type
  };

  private static string AbsenceColor(string type) => type switch
  {
    "Verlof" => "afw-verlof", "Verhuurd" => "afw-verhuurd", "Ziek" => "danger",
    "Reparatie" => "afw-reparatie", "Cursus" => "k4", "Keuring" => "afw-keuring", "Bijzonder verlof" => "afw-bijzonder",
    "Onderhoud" => "afw-onderhoud",
    "Vrije dag / ATV" => "k7", TeamZicht.Verborgen => "k8", _ => "k2"
  };

  private static string FormatPeriod(DateOnly from, DateOnly to) =>
    from == to ? from.ToString("dd-MM-yyyy", CultureInfo.InvariantCulture)
      : $"{from:dd-MM-yyyy} t/m {to:dd-MM-yyyy}";

  private static string GetResourceName(Afwezigheid absence, List<TeamAssignment> assignments) =>
    assignments.FirstOrDefault(item => item.Soort == absence.Soort &&
      item.ResourceId == (absence.MedewerkerId ?? absence.MaterieelId))?.ResourceName
    ?? "Onbekend";

  private static decimal Hours(TimeOnly time) => (decimal)time.ToTimeSpan().TotalHours;

  private static decimal Duration(TimeOnly start, TimeOnly end)
  {
    var startHours = Hours(start);
    var endHours = Hours(end);
    return endHours <= startHours ? endHours + 24 - startHours : endHours - startHours;
  }

  private static string FormatTime(TimeOnly start, TimeOnly end) =>
    $"{start:HH\\:mm}–{end:HH\\:mm}";

  private static decimal NightHours(decimal start, decimal duration)
  {
    var end = start + duration;
    var hours = 0m;
    for (var day = -1; day <= 2; day++)
      hours += Math.Max(0, Math.Min(end, 30 + 24 * day) - Math.Max(start, 18 + 24 * day));
    return hours;
  }
}
