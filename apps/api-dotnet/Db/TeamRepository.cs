using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public sealed partial class TeamRepository(VsvkDbContext context)
{
  public async Task<TeamAbsenceDto?> GetAbsenceAsync(
    Guid id, Guid? branchId, CancellationToken cancellationToken) =>
    await AbsenceQuery(branchId).Where(item => item.Id == id)
      .Select(item => new TeamAbsenceDto(
        item.Id, item.Soort, item.MedewerkerId ?? item.InhuurmedewerkerId, item.MaterieelId,
        item.Soort == "mw"
          ? (item.Medewerker != null ? item.Medewerker.DisplayName ?? "Onbekende medewerker"
            : item.Inhuurmedewerker != null ? item.Inhuurmedewerker.Naam : "Onbekende medewerker")
          : item.Materieel!.Kenteken ?? item.Materieel.Zoeknaam ?? item.Materieel.Omschrijving ?? "Materieel",
        item.Soort == "mw"
          ? (item.Medewerker != null ? item.Medewerker.JobTitle : item.Inhuurmedewerker != null ? item.Inhuurmedewerker.Functie : null)
          : item.Materieel!.MaterieelCategorie != null ? item.Materieel.MaterieelCategorie.Naam : item.Materieel.Omschrijving,
        item.Type, item.Van, item.Tot, item.HeleDag, item.StartUur, item.EindUur,
        item.Opmerking, item.Version, item.GemeldOp, item.GemeldDoor,
        item.GewijzigdOp, item.GewijzigdDoor,
        item.Inhuurmedewerker != null && item.Inhuurmedewerker.ContractType != InhuurContract.Loondienst))
      .FirstOrDefaultAsync(cancellationToken);

  public async Task<List<TeamAbsenceDto>> ListAbsencesAsync(
    DateOnly from, DateOnly to, Guid? branchId, CancellationToken cancellationToken) =>
    await AbsenceQuery(branchId).Where(item => item.Van <= to && item.Tot >= from)
      .OrderBy(item => item.Van).ThenBy(item => item.Id)
      .Select(item => new TeamAbsenceDto(
        item.Id, item.Soort, item.MedewerkerId ?? item.InhuurmedewerkerId, item.MaterieelId,
        item.Soort == "mw"
          ? (item.Medewerker != null ? item.Medewerker.DisplayName ?? "Onbekende medewerker"
            : item.Inhuurmedewerker != null ? item.Inhuurmedewerker.Naam : "Onbekende medewerker")
          : item.Materieel!.Kenteken ?? item.Materieel.Zoeknaam ?? item.Materieel.Omschrijving ?? "Materieel",
        item.Soort == "mw"
          ? (item.Medewerker != null ? item.Medewerker.JobTitle : item.Inhuurmedewerker != null ? item.Inhuurmedewerker.Functie : null)
          : item.Materieel!.MaterieelCategorie != null ? item.Materieel.MaterieelCategorie.Naam : item.Materieel.Omschrijving,
        item.Type, item.Van, item.Tot, item.HeleDag, item.StartUur, item.EindUur,
        item.Opmerking, item.Version, item.GemeldOp, item.GemeldDoor,
        item.GewijzigdOp, item.GewijzigdDoor,
        item.Inhuurmedewerker != null && item.Inhuurmedewerker.ContractType != InhuurContract.Loondienst))
      .ToListAsync(cancellationToken);

  public async Task<TeamAbsenceMutationResult> CreateAbsenceAsync(
    TeamAbsenceRequest request, string actor, Guid? branchId, CancellationToken cancellationToken)
  {
    if (!await ResourceExistsAsync(request, branchId, cancellationToken))
      return new(null, false, true);

    var now = DateTimeOffset.UtcNow;
    var (medewerkerId, inhuurmedewerkerId) = await WieAsync(request, cancellationToken);
    var absence = new Afwezigheid
    {
      Id = Guid.NewGuid(), Soort = request.Soort!, MedewerkerId = medewerkerId, InhuurmedewerkerId = inhuurmedewerkerId,
      MaterieelId = request.MaterieelId, Type = request.Type!, Van = request.Van!.Value,
      Tot = request.Tot ?? request.Van!.Value, HeleDag = request.HeleDag,
      StartUur = request.HeleDag ? null : request.StartUur,
      EindUur = request.HeleDag ? null : request.EindUur,
      Opmerking = request.Opmerking?.Trim(), Version = 1,
      GemeldOp = now, GemeldDoor = actor, GewijzigdOp = now, GewijzigdDoor = actor
    };

    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    context.Afwezigheden.Add(absence);
    context.TeamAuditEvents.Add(Audit(absence, "create", actor, null, Snapshot(absence)));
    await context.SaveChangesAsync(cancellationToken);
    var result = await GetAbsenceAsync(absence.Id, branchId, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(result, false, false);
  }

  public async Task<TeamAbsenceMutationResult> SaveAbsenceAsync(
    Guid id, long version, TeamAbsenceRequest request, string actor, Guid? branchId,
    CancellationToken cancellationToken)
  {
    var current = await AbsenceQuery(branchId).SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
    if (current is null) return new(null, false, true);
    if (!await ResourceExistsAsync(request, branchId, cancellationToken))
      return new(null, false, true);

    var oldState = Snapshot(current);
    var now = DateTimeOffset.UtcNow;
    var (medewerkerId, inhuurmedewerkerId) = await WieAsync(request, cancellationToken);
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var updated = await AbsenceQuery(branchId).Where(item => item.Id == id && item.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Soort, request.Soort!)
        .SetProperty(item => item.MedewerkerId, medewerkerId)
        .SetProperty(item => item.InhuurmedewerkerId, inhuurmedewerkerId)
        .SetProperty(item => item.MaterieelId, request.MaterieelId)
        .SetProperty(item => item.Type, request.Type!)
        .SetProperty(item => item.Van, request.Van!.Value)
        .SetProperty(item => item.Tot, request.Tot ?? request.Van!.Value)
        .SetProperty(item => item.HeleDag, request.HeleDag)
        .SetProperty(item => item.StartUur, request.HeleDag ? null : request.StartUur)
        .SetProperty(item => item.EindUur, request.HeleDag ? null : request.EindUur)
        .SetProperty(item => item.Opmerking, request.Opmerking == null ? null : request.Opmerking.Trim())
        .SetProperty(item => item.Version, item => item.Version + 1)
        .SetProperty(item => item.GewijzigdOp, now)
        .SetProperty(item => item.GewijzigdDoor, actor), cancellationToken);
    if (updated == 0)
    {
      await transaction.RollbackAsync(cancellationToken);
      return new(null, true, false);
    }

    var saved = await AbsenceQuery(branchId).SingleAsync(item => item.Id == id, cancellationToken);
    context.TeamAuditEvents.Add(Audit(saved, "update", actor, oldState, Snapshot(saved), version, version + 1));
    await context.SaveChangesAsync(cancellationToken);
    var result = await GetAbsenceAsync(id, branchId, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(result, false, false);
  }

  public async Task<(bool Conflict, bool NotFound)> DeleteAbsenceAsync(
    Guid id, long version, string actor, Guid? branchId, CancellationToken cancellationToken)
  {
    var current = await AbsenceQuery(branchId).SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
    if (current is null) return (false, true);
    var oldState = Snapshot(current);
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var deleted = await AbsenceQuery(branchId).Where(item => item.Id == id && item.Version == version)
      .ExecuteDeleteAsync(cancellationToken);
    if (deleted == 0)
    {
      await transaction.RollbackAsync(cancellationToken);
      return (true, false);
    }

    context.TeamAuditEvents.Add(new TeamAuditEvent
    {
      EntityType = "afwezigheid", EntityId = id, Operation = "delete", Actor = actor,
      OccurredAt = DateTimeOffset.UtcNow, OldVersion = version, OldState = oldState
    });
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return (false, false);
  }

  public async Task<TeamDayOutResult> RemoveAbsenceDayAsync(
    Guid id, long version, DateOnly date, string actor, Guid? branchId, CancellationToken cancellationToken)
  {
    var current = await AbsenceQuery(branchId).SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
    if (current is null) return new(null, null, false, true);
    if (date < current.Van || date > current.Tot) return new(null, null, false, true);

    var oldState = Snapshot(current);
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var splitId = (Guid?)null;
    if (current.Van == current.Tot)
    {
      var deleted = await AbsenceQuery(branchId).Where(item => item.Id == id && item.Version == version)
        .ExecuteDeleteAsync(cancellationToken);
      if (deleted == 0)
      {
        await transaction.RollbackAsync(cancellationToken);
        return new(null, null, true, false);
      }
    }
    else if (date == current.Van || date == current.Tot)
    {
      var updated = await AbsenceQuery(branchId).Where(item => item.Id == id && item.Version == version)
        .ExecuteUpdateAsync(setters => setters
          .SetProperty(item => item.Van, date == current.Van ? date.AddDays(1) : current.Van)
          .SetProperty(item => item.Tot, date == current.Tot ? date.AddDays(-1) : current.Tot)
          .SetProperty(item => item.Version, item => item.Version + 1)
          .SetProperty(item => item.GewijzigdOp, DateTimeOffset.UtcNow)
          .SetProperty(item => item.GewijzigdDoor, actor), cancellationToken);
      if (updated == 0)
      {
        await transaction.RollbackAsync(cancellationToken);
        return new(null, null, true, false);
      }
    }
    else
    {
      var updated = await AbsenceQuery(branchId).Where(item => item.Id == id && item.Version == version)
        .ExecuteUpdateAsync(setters => setters
          .SetProperty(item => item.Tot, date.AddDays(-1))
          .SetProperty(item => item.Version, item => item.Version + 1)
          .SetProperty(item => item.GewijzigdOp, DateTimeOffset.UtcNow)
          .SetProperty(item => item.GewijzigdDoor, actor), cancellationToken);
      if (updated == 0)
      {
        await transaction.RollbackAsync(cancellationToken);
        return new(null, null, true, false);
      }

      splitId = Guid.NewGuid();
      var split = new Afwezigheid
      {
        Id = splitId.Value, Soort = current.Soort, MedewerkerId = current.MedewerkerId, InhuurmedewerkerId = current.InhuurmedewerkerId,
        MaterieelId = current.MaterieelId, Type = current.Type, Van = date.AddDays(1), Tot = current.Tot,
        HeleDag = current.HeleDag, StartUur = current.StartUur, EindUur = current.EindUur,
        Opmerking = current.Opmerking, Version = 1, GemeldOp = current.GemeldOp,
        GemeldDoor = current.GemeldDoor, GewijzigdOp = DateTimeOffset.UtcNow, GewijzigdDoor = actor
      };
      context.Afwezigheden.Add(split);
      context.TeamAuditEvents.Add(Audit(split, "split", actor, null, Snapshot(split)));
    }

    var currentAfter = await AbsenceQuery(branchId).SingleOrDefaultAsync(item => item.Id == id, cancellationToken);
    if (currentAfter is null)
    {
      context.TeamAuditEvents.Add(new TeamAuditEvent
      {
        EntityType = "afwezigheid", EntityId = id, Operation = "delete-day", Actor = actor,
        OccurredAt = DateTimeOffset.UtcNow, OldVersion = version, OldState = oldState
      });
    }
    else
    {
      context.TeamAuditEvents.Add(Audit(currentAfter, "remove-day", actor, oldState, Snapshot(currentAfter), version, version + 1));
    }
    await context.SaveChangesAsync(cancellationToken);
    var result = currentAfter is null ? null : await GetAbsenceAsync(id, branchId, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(result, splitId, false, false);
  }

  public async Task<Guid?> ResolveBranchAsync(string? requestedBranch, string? userBranch, bool organizationWide,
    CancellationToken cancellationToken)
  {
    var branch = organizationWide ? requestedBranch : userBranch;
    if (organizationWide && string.IsNullOrWhiteSpace(branch)) return null;
    if (string.IsNullOrWhiteSpace(branch)) return Guid.Empty;
    if (Guid.TryParse(branch, out var id)) return id;
    return await context.Vestigingen.AsNoTracking().Where(item => item.Naam == branch)
      .Select(item => (Guid?)item.Id).SingleOrDefaultAsync(cancellationToken) ?? Guid.Empty;
  }

  public async Task<TeamSignaalDagenDto?> SetSignaalDagenAsync(
    int value, long version, string actor, CancellationToken cancellationToken)
  {
    var changed = await context.TeamInstellingen.Where(item => item.Id == 1 && item.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.SignaalDagen, value)
        .SetProperty(item => item.Version, item => item.Version + 1)
        .SetProperty(item => item.GewijzigdOp, DateTimeOffset.UtcNow)
        .SetProperty(item => item.GewijzigdDoor, actor), cancellationToken);
    if (changed == 0) return null;
    return await context.TeamInstellingen.AsNoTracking().Where(item => item.Id == 1)
      .Select(item => new TeamSignaalDagenDto(item.SignaalDagen, item.Version))
      .SingleAsync(cancellationToken);
  }

  public async Task<TeamMutationResult> SaveSkillsAsync(
    Guid employeeId, long version, IReadOnlyList<TeamSkillWriteDto> skills, string actor,
    CancellationToken cancellationToken)
  {
    var employeeExists = await context.UserInformation.AsNoTracking()
      .AnyAsync(item => item.KeycloakSubject == employeeId, cancellationToken);
    if (!employeeExists)
      return await context.Inhuurmedewerkers.AsNoTracking().AnyAsync(item => item.Id == employeeId, cancellationToken)
        ? await SaveInhuurSkillsAsync(employeeId, version, skills, actor, cancellationToken)
        : new(false, true, null);

    var skillNames = skills.Select(item => item.Skill.Trim()).ToList();
    if (skillNames.Any(string.IsNullOrWhiteSpace) ||
        skillNames.Distinct(StringComparer.OrdinalIgnoreCase).Count() != skillNames.Count)
      return new(false, false, null);
    var skillIds = await context.Skills.AsNoTracking()
      .Where(item => skillNames.Contains(item.Name))
      .Select(item => new { item.Id, item.Name })
      .ToDictionaryAsync(item => item.Name, item => item.Id, StringComparer.Ordinal, cancellationToken);
    if (skillIds.Count != skillNames.Count) return new(false, false, null);

    var oldSkills = await context.Set<UserInformationSkill>().AsNoTracking()
      .Where(item => item.KeycloakSubject == employeeId)
      .OrderBy(item => item.Skill.Name)
      .Select(item => item.Skill.Name + ":" + (item.ValidUntil.HasValue
        ? item.ValidUntil.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : ""))
      .ToListAsync(cancellationToken);
    var newSkills = skills.Where(item => item.Heeft)
      .OrderBy(item => item.Skill, StringComparer.Ordinal)
      .Select(item => item.Skill.Trim() + ":" + (item.GeldigTot.HasValue
        ? item.GeldigTot.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : ""))
      .ToList();

    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var updated = await context.UserInformation.Where(item =>
        item.KeycloakSubject == employeeId && item.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Version, item => item.Version + 1)
        .SetProperty(item => item.UpdatedAt, DateTimeOffset.UtcNow), cancellationToken);
    if (updated == 0)
    {
      await transaction.RollbackAsync(cancellationToken);
      return new(true, false, null);
    }

    await context.Set<UserInformationSkill>().Where(item => item.KeycloakSubject == employeeId)
      .ExecuteDeleteAsync(cancellationToken);
    context.Set<UserInformationSkill>().AddRange(skills.Where(item => item.Heeft).Select(item =>
      new UserInformationSkill
      {
        KeycloakSubject = employeeId,
        SkillId = skillIds[item.Skill.Trim()],
        ValidUntil = item.GeldigTot
      }));
    context.TeamAuditEvents.Add(new TeamAuditEvent
    {
      EntityType = "certificaat", EntityId = employeeId, Operation = "update", Actor = actor,
      OccurredAt = DateTimeOffset.UtcNow, OldVersion = version, NewVersion = version + 1,
      OldState = string.Join(';', oldSkills), NewState = string.Join(';', newSkills)
    });
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(false, false, version + 1);
  }

  /// <summary>Certificaten van een medewerker uit inhuurmedewerkers; versie van de inhuurmedewerker als If-Match.</summary>
  private async Task<TeamMutationResult> SaveInhuurSkillsAsync(
    Guid id, long version, IReadOnlyList<TeamSkillWriteDto> skills, string actor, CancellationToken cancellationToken)
  {
    var skillNames = skills.Select(item => item.Skill.Trim()).ToList();
    if (skillNames.Any(string.IsNullOrWhiteSpace) ||
        skillNames.Distinct(StringComparer.OrdinalIgnoreCase).Count() != skillNames.Count)
      return new(false, false, null);
    var skillIds = await context.Skills.AsNoTracking()
      .Where(item => skillNames.Contains(item.Name))
      .Select(item => new { item.Id, item.Name })
      .ToDictionaryAsync(item => item.Name, item => item.Id, StringComparer.Ordinal, cancellationToken);
    if (skillIds.Count != skillNames.Count) return new(false, false, null);
    var oldSkills = await context.Set<InhuurmedewerkerSkill>().AsNoTracking()
      .Where(item => item.InhuurmedewerkerId == id)
      .OrderBy(item => item.Skill.Name)
      .Select(item => item.Skill.Name + ":" + (item.GeldigTot.HasValue
        ? item.GeldigTot.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : ""))
      .ToListAsync(cancellationToken);
    var newSkills = skills.Where(item => item.Heeft)
      .OrderBy(item => item.Skill, StringComparer.Ordinal)
      .Select(item => item.Skill.Trim() + ":" + (item.GeldigTot.HasValue
        ? item.GeldigTot.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : ""))
      .ToList();

    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var updated = await context.Inhuurmedewerkers.Where(item => item.Id == id && item.Version == version)
      .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Version, item => item.Version + 1), cancellationToken);
    if (updated == 0)
    {
      await transaction.RollbackAsync(cancellationToken);
      return new(true, false, null);
    }
    await context.Set<InhuurmedewerkerSkill>().Where(item => item.InhuurmedewerkerId == id)
      .ExecuteDeleteAsync(cancellationToken);
    context.Set<InhuurmedewerkerSkill>().AddRange(skills.Where(item => item.Heeft).Select(item =>
      new InhuurmedewerkerSkill { InhuurmedewerkerId = id, SkillId = skillIds[item.Skill.Trim()], GeldigTot = item.GeldigTot }));
    context.TeamAuditEvents.Add(new TeamAuditEvent
    {
      EntityType = "certificaat", EntityId = id, Operation = "update", Actor = actor,
      OccurredAt = DateTimeOffset.UtcNow, OldVersion = version, NewVersion = version + 1,
      OldState = string.Join(';', oldSkills), NewState = string.Join(';', newSkills)
    });
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(false, false, version + 1);
  }

  public async Task<TeamMutationResult> SaveInspectionAsync(
    Guid equipmentId, long version, DateOnly? inspectionDate, string actor,
    Guid? branchId, CancellationToken cancellationToken)
  {
    var current = await context.MaterieelItems.AsNoTracking()
      .Where(item => item.Id == equipmentId &&
        (branchId == null || item.StandplaatsId == null || item.StandplaatsId == branchId))
      .Select(item => new { item.KeuringGeldigTot, item.Version })
      .SingleOrDefaultAsync(cancellationToken);
    if (current is null) return new(false, true, null);
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var changed = await context.MaterieelItems.Where(item =>
        item.Id == equipmentId && item.Version == version &&
        (branchId == null || item.StandplaatsId == null || item.StandplaatsId == branchId))
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.KeuringGeldigTot, inspectionDate)
        .SetProperty(item => item.Version, item => item.Version + 1), cancellationToken);
    if (changed == 0)
    {
      await transaction.RollbackAsync(cancellationToken);
      return new(true, false, null);
    }

    context.TeamAuditEvents.Add(new TeamAuditEvent
    {
      EntityType = "materieel", EntityId = equipmentId, Operation = "inspection-update",
      Actor = actor, OccurredAt = DateTimeOffset.UtcNow, OldVersion = version, NewVersion = version + 1,
      OldState = current.KeuringGeldigTot?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
      NewState = inspectionDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
    });
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(false, false, version + 1);
  }

  private IQueryable<Afwezigheid> AbsenceQuery(Guid? branchId)
  {
    var query = context.Afwezigheden.AsNoTracking();
    if (branchId is null) return query;
    return query.Where(item => item.MedewerkerId != null
      ? item.Medewerker!.VestigingId == null || item.Medewerker.VestigingId == branchId
      : item.InhuurmedewerkerId != null
        ? item.Inhuurmedewerker!.VestigingId == null || item.Inhuurmedewerker.VestigingId == branchId
        : item.Materieel!.StandplaatsId == null || item.Materieel.StandplaatsId == branchId);
  }

  /// <summary>Gaat het om een zzp'er of externe (true) of om eigen personeel, loondienst of materieel (false)?</summary>
  public async Task<bool> IsInhuurAsync(TeamAbsenceRequest request, CancellationToken cancellationToken) =>
    request.Soort == "mw" && request.MedewerkerId is { } id &&
    !await context.UserInformation.AsNoTracking().AnyAsync(item => item.KeycloakSubject == id, cancellationToken) &&
    await context.Inhuurmedewerkers.AsNoTracking().AnyAsync(item =>
      item.Id == id && item.ContractType != InhuurContract.Loondienst, cancellationToken);

  /// <summary>Hetzelfde voor een bestaande melding; null als die er (in deze vestiging) niet is.</summary>
  public async Task<bool?> IsInhuurAsync(Guid absenceId, Guid? branchId, CancellationToken cancellationToken) =>
    await AbsenceQuery(branchId).Where(item => item.Id == absenceId)
      .Select(item => (bool?)(item.Inhuurmedewerker != null && item.Inhuurmedewerker.ContractType != InhuurContract.Loondienst))
      .SingleOrDefaultAsync(cancellationToken);

  /// <summary>Id van een afwezige medewerker: uit user_information of anders uit inhuurmedewerkers.</summary>
  private async Task<(Guid? MedewerkerId, Guid? InhuurmedewerkerId)> WieAsync(TeamAbsenceRequest request, CancellationToken cancellationToken)
  {
    if (request.Soort != "mw" || request.MedewerkerId is not { } id) return (null, null);
    return await context.UserInformation.AsNoTracking().AnyAsync(item => item.KeycloakSubject == id, cancellationToken)
      ? (id, null) : (null, id);
  }

  /// <summary>Niet declarabel = niet op het planbord. Voor een medewerker uit user_information of inhuurmedewerkers.</summary>
  public async Task<TeamMutationResult> SetOpPlanbordAsync(Guid id, long version, bool opPlanbord, Guid? branchId,
    CancellationToken cancellationToken)
  {
    if (await context.UserInformation.AsNoTracking().AnyAsync(item => item.KeycloakSubject == id &&
        (branchId == null || item.VestigingId == null || item.VestigingId == branchId), cancellationToken))
    {
      var updated = await context.UserInformation.Where(item => item.KeycloakSubject == id && item.Version == version)
        .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.OpPlanbord, opPlanbord)
          .SetProperty(item => item.Version, item => item.Version + 1)
          .SetProperty(item => item.UpdatedAt, DateTimeOffset.UtcNow), cancellationToken);
      return updated == 0 ? new(true, false, null) : new(false, false, version + 1);
    }
    if (await context.Inhuurmedewerkers.AsNoTracking().AnyAsync(item => item.Id == id &&
        (branchId == null || item.VestigingId == null || item.VestigingId == branchId), cancellationToken))
    {
      var updated = await context.Inhuurmedewerkers.Where(item => item.Id == id && item.Version == version)
        .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.OpPlanbord, opPlanbord)
          .SetProperty(item => item.Version, item => item.Version + 1), cancellationToken);
      return updated == 0 ? new(true, false, null) : new(false, false, version + 1);
    }
    return new(false, true, null);
  }

  private async Task<bool> ResourceExistsAsync(
    TeamAbsenceRequest request, Guid? branchId, CancellationToken cancellationToken)
  {
    if (request.Soort == "mw" && request.MedewerkerId.HasValue && request.MaterieelId is null)
    {
      return await context.UserInformation.AsNoTracking().AnyAsync(item =>
        item.KeycloakSubject == request.MedewerkerId && item.IsActive &&
        (branchId == null || item.VestigingId == null || item.VestigingId == branchId), cancellationToken)
        || await context.Inhuurmedewerkers.AsNoTracking().AnyAsync(item =>
          item.Id == request.MedewerkerId && item.Actief &&
          (branchId == null || item.VestigingId == null || item.VestigingId == branchId), cancellationToken);
    }

    if (request.Soort == "mat" && request.MaterieelId.HasValue && request.MedewerkerId is null)
    {
      return await context.MaterieelItems.AsNoTracking().AnyAsync(item =>
        item.Id == request.MaterieelId &&
        (branchId == null || item.StandplaatsId == null || item.StandplaatsId == branchId), cancellationToken);
    }

    return false;
  }

  private static string Snapshot(Afwezigheid item) => string.Join('|',
    item.Soort, item.MedewerkerId ?? item.InhuurmedewerkerId, item.MaterieelId, item.Type, item.Van.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
    item.Tot.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), item.HeleDag,
    item.StartUur?.ToString(CultureInfo.InvariantCulture), item.EindUur?.ToString(CultureInfo.InvariantCulture),
    item.Opmerking);

  private static TeamAuditEvent Audit(Afwezigheid item, string operation, string actor,
    string? oldState, string? newState, long? oldVersion = null, long? newVersion = null) => new()
  {
    EntityType = "afwezigheid", EntityId = item.Id, Operation = operation, Actor = actor,
    OccurredAt = DateTimeOffset.UtcNow, OldVersion = oldVersion, NewVersion = newVersion,
    OldState = oldState, NewState = newState
  };
}
