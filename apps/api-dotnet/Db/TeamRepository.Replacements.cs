using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Vsvk.Api.DTOs;
using Vsvk.Api.Services;

namespace Vsvk.Api.Db;

public sealed partial class TeamRepository
{
  public async Task<TeamReplacementDto?> GetReplacementChoicesAsync(
    Guid absenceId, Guid? branchId, DateOnly today, CancellationToken cancellationToken)
  {
    var absence = await AbsenceQuery(branchId)
      .SingleOrDefaultAsync(item => item.Id == absenceId, cancellationToken);
    if (absence is null) return null;
    // iemand uit inhuurmedewerkers (loondienst, zzp of extern) telt net zo goed als een eigen medewerker
    var absentId = absence.MedewerkerId ?? absence.InhuurmedewerkerId;
    var hired = await IsInhuurAsync(absenceId, branchId, cancellationToken) == true;

    var impactTo = absence.Tot > today.AddYears(1) ? today.AddYears(1) : absence.Tot;
    var assignments = await LoadAssignmentsAsync(today.AddDays(-1), impactTo, branchId, cancellationToken);
    var jobs = FindImpacts(absence, assignments, today)
      .Where(job => IsUpcoming(job, assignments, absence.Soort,
        absentId ?? absence.MaterieelId, today))
      .ToList();
    var jobIds = jobs.Select(item => item.KlusId).Distinct().ToList();
    var needs = await context.Klussen.AsNoTracking().Where(item => jobIds.Contains(item.Id))
      .Select(item => new
      {
        item.Id,
        Needs = item.Behoeften.Where(need => need.Soort == "mens")
          .Select(need => new { need.Rol, need.Skill }).ToList()
      }).ToDictionaryAsync(item => item.Id, item => item.Needs, cancellationToken);
    var employees = await LoadEmployeesAsync(branchId, activeOnly: true, cancellationToken,
      metInhuur: absence.InhuurmedewerkerId.HasValue, metExtern: absence.InhuurmedewerkerId.HasValue);
    var equipment = await LoadEquipmentAsync(branchId, cancellationToken);
    var otherAbsences = await ListAbsencesAsync(today.AddDays(-1), impactTo, branchId, cancellationToken);
    var absentFunction = absence.MedewerkerId.HasValue
      ? await context.UserInformation.AsNoTracking()
        .Where(item => item.KeycloakSubject == absence.MedewerkerId.Value)
        .Select(item => item.JobTitle).SingleOrDefaultAsync(cancellationToken)
      : absence.InhuurmedewerkerId.HasValue
        ? await context.Inhuurmedewerkers.AsNoTracking().Where(item => item.Id == absence.InhuurmedewerkerId.Value)
          .Select(item => item.Functie).SingleOrDefaultAsync(cancellationToken)
        : null;
    var selectedByOrder = new Dictionary<Guid, Guid>();
    var rows = new List<TeamReplacementRowDto>();

    foreach (var job in jobs)
    {
      var source = assignments.First(item => item.Soort == absence.Soort &&
        item.ResourceId == (absentId ?? absence.MaterieelId) &&
        item.KlusId == job.KlusId && item.Datum == job.Datum);
      var jobNeeds = needs.GetValueOrDefault(job.KlusId) ?? [];
      var required = absence.Soort == "mw"
        ? jobNeeds.FirstOrDefault(item => item.Rol is not null &&
          string.Equals(item.Rol, absentFunction, StringComparison.OrdinalIgnoreCase))
          ?? jobNeeds.FirstOrDefault()
        : null;
      var candidates = absence.Soort == "mw"
        ? EmployeeCandidates(source, jobNeeds.Count > 0 ? required?.Rol ?? absentFunction : null,
          required?.Skill, absentFunction, employees, assignments, otherAbsences, absentId!.Value)
        : EquipmentCandidates(source, equipment, assignments, otherAbsences, absence.MaterieelId!.Value);
      var preferred = selectedByOrder.TryGetValue(source.WerkopdrachtId, out var selectedId)
        ? candidates.FirstOrDefault(item => item.Id == selectedId && !item.AlGepland)
        : null;
      var proposal = preferred ?? candidates.FirstOrDefault(item => !item.AlGepland);
      if (proposal is not null) selectedByOrder[source.WerkopdrachtId] = proposal.Id;
      rows.Add(new TeamReplacementRowDto(source.KlusId, source.WerkopdrachtId,
        source.WerkopdrachtVersion, source.Datum, job.Tijd, job.Klant, job.Kop,
        candidates, proposal?.Id.ToString("D") ?? "weg"));
    }

    var who = absence.InhuurmedewerkerId.HasValue
      ? await context.Inhuurmedewerkers.AsNoTracking().Where(item => item.Id == absence.InhuurmedewerkerId)
        .Select(item => item.Naam).SingleAsync(cancellationToken)
      : absence.Soort == "mw"
      ? await context.UserInformation.AsNoTracking()
        .Where(item => item.KeycloakSubject == absence.MedewerkerId)
        .Select(item => item.DisplayName ?? "Onbekende medewerker").SingleAsync(cancellationToken)
      : await context.MaterieelItems.AsNoTracking()
        .Where(item => item.Id == absence.MaterieelId)
        .Select(item => item.Kenteken ?? item.Zoeknaam ?? item.Omschrijving ?? "Materieel")
        .SingleAsync(cancellationToken);
    return new(absenceId, who, absence.Type, FormatPeriod(absence.Van, absence.Tot), rows, hired, absence.Soort);
  }

  public async Task<TeamReplacementApplyResult> ApplyReplacementAsync(
    Guid absenceId, TeamReplacementRequest request, string actor, Guid? branchId,
    DateOnly today, CancellationToken cancellationToken)
  {
    await using var transaction = await context.Database.BeginTransactionAsync(
      System.Data.IsolationLevel.Serializable, cancellationToken);
    var absence = await AbsenceQuery(branchId).SingleOrDefaultAsync(item => item.Id == absenceId, cancellationToken);
    if (absence is null) return new(false, true, false, null);
    var choices = await GetReplacementChoicesAsync(absenceId, branchId, today, cancellationToken);
    if (choices is null) return new(false, true, false, null);
    var availableRows = choices.Rijen.ToDictionary(item => (item.KlusId, item.Datum));
    if (request.Rijen.Count != choices.Rijen.Count ||
        request.Rijen.Select(item => (item.KlusId, item.Datum)).Distinct().Count() != request.Rijen.Count ||
        request.Rijen.Any(item => !availableRows.TryGetValue((item.KlusId, item.Datum), out var row) ||
          row.Version != item.Version ||
          (item.Keuze != "weg" && item.Keuze != "laten" &&
            !row.Kandidaten.Any(candidate => candidate.Id.ToString("D") == item.Keuze))))
      return new(false, false, true, null);

    var changedRows = request.Rijen.Where(item => item.Keuze != "laten").ToList();
    if (changedRows.Count == 0)
    {
      await transaction.CommitAsync(cancellationToken);
      return new(false, false, false, new(0, 0));
    }
    var orders = changedRows.Select(row => availableRows[(row.KlusId, row.Datum)])
      .GroupBy(row => row.WerkopdrachtId)
      .Select(group => new { Id = group.Key, Version = group.First().Version })
      .ToList();

    foreach (var order in orders)
    {
      if (await context.Werkopdrachten.Where(item => item.Id == order.Id && item.Version == order.Version)
          .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Version, item => item.Version + 1),
            cancellationToken) == 0)
      {
        await transaction.RollbackAsync(cancellationToken);
        return new(true, false, false, null);
      }
    }

    var replacementIds = changedRows.Where(item => item.Keuze != "weg").Select(item => Guid.Parse(item.Keuze)).Distinct().ToList();
    var hiredReplacements = absence.Soort == "mw"
      ? (await context.Inhuurmedewerkers.AsNoTracking().Where(item => replacementIds.Contains(item.Id))
        .Select(item => item.Id).ToListAsync(cancellationToken)).ToHashSet()
      : [];
    var changed = 0;
    var slipsExpired = 0;
    foreach (var row in changedRows)
    {
      var job = availableRows[(row.KlusId, row.Datum)];
      if (absence.Soort == "mw")
      {
        var assignment = await context.Inzetten.AsNoTracking()
          .Where(item => item.KlusId == row.KlusId && item.Datum == row.Datum &&
            item.Actief && item.MedewerkerId == absence.MedewerkerId &&
            item.InhuurmedewerkerId == absence.InhuurmedewerkerId)
          .Select(item => new { item.Id, item.Werkbon })
          .SingleOrDefaultAsync(cancellationToken);
        if (assignment is null)
        {
          await transaction.RollbackAsync(cancellationToken);
          return new(true, false, false, null);
        }

        var replacementId = row.Keuze == "weg" ? (Guid?)null : Guid.Parse(row.Keuze);
        var hiredReplacement = replacementId is { } chosen && hiredReplacements.Contains(chosen);
        var newEmployeeId = hiredReplacement ? null : replacementId;
        var newHiredId = hiredReplacement ? replacementId : null;
        var replacementName = row.Keuze == "weg" ? "geen vervanger"
          : job.Kandidaten.Single(item => item.Id == replacementId).Naam;
        if (await context.Inzetten.Where(item => item.Id == assignment.Id)
            .ExecuteUpdateAsync(setters => setters
              .SetProperty(item => item.MedewerkerId, newEmployeeId)
              .SetProperty(item => item.InhuurmedewerkerId, newHiredId), cancellationToken) == 0)
        {
          await transaction.RollbackAsync(cancellationToken);
          return new(true, false, false, null);
        }

        await context.MaterieelInzetten.Where(item => item.KlusId == row.KlusId &&
            item.Datum == row.Datum && (absence.MedewerkerId != null
              ? item.MedewerkerId == absence.MedewerkerId : item.InhuurmedewerkerId == absence.InhuurmedewerkerId))
          .ExecuteUpdateAsync(setters => setters
            .SetProperty(item => item.MedewerkerId, newEmployeeId)
            .SetProperty(item => item.InhuurmedewerkerId, newHiredId), cancellationToken);

        if (assignment.Werkbon is not null && assignment.Werkbon.Status is "aangemaakt" or "uitgereikt")
        {
          var reason = $"Medewerker afwezig · vervangen door {replacementName}";
          var expired = await context.Werkbonnen.Where(item => item.Id == assignment.Werkbon.Id &&
              (item.Status == "aangemaakt" || item.Status == "uitgereikt"))
            .ExecuteUpdateAsync(setters => setters
              .SetProperty(item => item.MedewerkerId, item => item.MedewerkerId ?? absence.MedewerkerId)
              .SetProperty(item => item.InhuurmedewerkerId, item => item.InhuurmedewerkerId ?? absence.InhuurmedewerkerId)
              .SetProperty(item => item.Status, "vervallen")
              .SetProperty(item => item.VervallenOp, DateTimeOffset.UtcNow)
              .SetProperty(item => item.Vervalreden, reason), cancellationToken);
          slipsExpired += expired;
        }
      }
      else
      {
        var replacementId = row.Keuze == "weg" ? (Guid?)null : Guid.Parse(row.Keuze);
        var materialAssignment = context.MaterieelInzetten
          .Where(item => item.KlusId == row.KlusId && item.Datum == row.Datum &&
            item.MaterieelId == absence.MaterieelId);
        if (replacementId.HasValue)
          await materialAssignment.ExecuteUpdateAsync(setters =>
            setters.SetProperty(item => item.MaterieelId, replacementId.Value), cancellationToken);
        else
          await materialAssignment.ExecuteDeleteAsync(cancellationToken);
      }

      context.TeamAuditEvents.Add(new TeamAuditEvent
      {
        EntityType = "vervanging", EntityId = absenceId, Operation = row.Keuze == "weg" ? "weg" : "vervangen", // wie het wordt staat in NewState
        Actor = actor, OccurredAt = DateTimeOffset.UtcNow,
        OldVersion = job.Version, NewVersion = job.Version + 1,
        OldState = $"{absence.Soort}|{absence.MedewerkerId ?? absence.InhuurmedewerkerId}|{absence.MaterieelId}|{row.KlusId}|{row.Datum:yyyy-MM-dd}",
        NewState = $"{row.Keuze}|{row.KlusId}|{row.Datum:yyyy-MM-dd}"
      });
      changed++;
    }

    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(false, false, false, new(changed, slipsExpired));
  }

  private static List<TeamReplacementCandidateDto> EmployeeCandidates(
    TeamAssignment job, string? requiredFunction, string? requiredSkill, string? absentFunction,
    List<EmployeeRow> employees, List<TeamAssignment> assignments, List<TeamAbsenceDto> absences,
    Guid absentId)
  {
    return employees.Where(item => item.Id != absentId)
      .Where(item => !assignments.Any(assignment => assignment.Soort == "mw" &&
        assignment.ResourceId == item.Id && assignment.KlusId == job.KlusId && assignment.Datum == job.Datum))
      .Where(item => requiredFunction is null ||
        string.Equals(item.Functie, requiredFunction, StringComparison.OrdinalIgnoreCase))
      .Where(item => requiredSkill is null || item.Skills.Any(skill =>
        string.Equals(skill.Naam, requiredSkill, StringComparison.OrdinalIgnoreCase) &&
        (!skill.GeldigTot.HasValue || skill.GeldigTot.Value >= job.Datum)))
      .Where(item => !absences.Any(absence => absence.Soort == "mw" && absence.MedewerkerId == item.Id &&
        (!job.ZonderTijd || absence.HeleDag) && absence.Van <= job.Datum.AddDays(1) && absence.Tot >= job.Datum.AddDays(-1) &&
        TeamScheduleRules.Overlaps(job.Datum, Hours(job.Start!.Value), Duration(job.Start.Value, job.Eind!.Value),
          absence.Van, absence.Tot, absence.HeleDag, absence.StartUur, absence.EindUur)))
      .Select(item =>
      {
        var alreadyPlanned = assignments.Any(assignment => assignment.Soort == "mw" &&
          assignment.ResourceId == item.Id && assignment.KlusId != job.KlusId &&
          !job.ZonderTijd && Overlaps(job.Datum, job.Start!.Value, job.Eind!.Value, assignment));
        var knowsJob = assignments.Any(assignment => assignment.Soort == "mw" &&
          assignment.ResourceId == item.Id && assignment.WerkopdrachtId == job.WerkopdrachtId &&
          assignment.Datum != job.Datum);
        return new TeamReplacementCandidateDto(item.Id, item.Naam, knowsJob, alreadyPlanned);
      })
      .OrderBy(item => item.AlGepland)
      .ThenByDescending(item => item.KentKlus)
      .ThenByDescending(item => employees.First(employee => employee.Id == item.Id).Functie == absentFunction)
      .ThenBy(item => item.Naam, StringComparer.CurrentCulture)
      .ToList();
  }

  private static List<TeamReplacementCandidateDto> EquipmentCandidates(
    TeamAssignment job, List<EquipmentRow> equipment, List<TeamAssignment> assignments,
    List<TeamAbsenceDto> absences, Guid absentId)
  {
    var original = equipment.FirstOrDefault(item => item.Id == absentId);
    return equipment.Where(item => item.Id != absentId && item.Type == original?.Type)
      .Where(item => !assignments.Any(assignment => assignment.Soort == "mat" &&
        assignment.ResourceId == item.Id && assignment.KlusId == job.KlusId && assignment.Datum == job.Datum))
      .Where(item => !item.KeuringTot.HasValue || item.KeuringTot.Value >= job.Datum)
      .Where(item => !absences.Any(absence => absence.Soort == "mat" && absence.MaterieelId == item.Id &&
        (!job.ZonderTijd || absence.HeleDag) && absence.Van <= job.Datum.AddDays(1) && absence.Tot >= job.Datum.AddDays(-1) &&
        TeamScheduleRules.Overlaps(job.Datum, Hours(job.Start!.Value), Duration(job.Start.Value, job.Eind!.Value),
          absence.Van, absence.Tot, absence.HeleDag, absence.StartUur, absence.EindUur)))
      .Select(item => new TeamReplacementCandidateDto(item.Id, item.Naam, false,
        assignments.Any(assignment => assignment.Soort == "mat" && assignment.ResourceId == item.Id &&
          assignment.KlusId != job.KlusId && !job.ZonderTijd && Overlaps(job.Datum, job.Start!.Value, job.Eind!.Value, assignment))))
      .OrderBy(item => item.AlGepland).ThenBy(item => item.Naam, StringComparer.CurrentCulture).ToList();
  }

  private static bool IsUpcoming(
    TeamJobImpactDto job, List<TeamAssignment> assignments, string kind, Guid? resourceId, DateOnly today)
  {
    if (job.Datum > today) return true;
    if (job.Datum < today) return false;
    var assignment = assignments.FirstOrDefault(item => item.Soort == kind &&
      item.ResourceId == resourceId && item.KlusId == job.KlusId && item.Datum == job.Datum);
    return assignment?.Eind is null || assignment.ZonderTijd ||
      assignment.Eind.Value.ToTimeSpan() > TeamScheduleRules.NetherlandsNow.TimeOfDay;
  }

  private static bool Overlaps(DateOnly date, TimeOnly start, TimeOnly end, TeamAssignment other)
  {
    if (other.ZonderTijd || !other.Start.HasValue || !other.Eind.HasValue) return false;
    var firstStart = (long)date.DayNumber * 24_00 + (long)(Hours(start) * 100);
    var firstEnd = firstStart + (long)(Duration(start, end) * 100);
    var secondStart = (long)other.Datum.DayNumber * 24_00 + (long)(Hours(other.Start.Value) * 100);
    var secondEnd = secondStart + (long)(Duration(other.Start.Value, other.Eind.Value) * 100);
    return firstStart < secondEnd && secondStart < firstEnd;
  }
}

public sealed record TeamReplacementApplyResult(
  bool Conflict, bool NotFound, bool Invalid, TeamReplacementResult? Result);
