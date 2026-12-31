using Microsoft.EntityFrameworkCore;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

/// <summary>
/// Ploegen voor het planbord. Een ploeg (naam, leden, materieel) is één aggregate:
/// elke wijziging controleert de versie en vervangt de onderdelen in dezelfde transactie.
/// </summary>
public sealed class PlanningCrewRepository(VsvkDbContext context)
{
  /// <param name="branchId">Vestiging van de gebruiker; <c>null</c> = alle vestigingen.</param>
  public Task<List<PlanningCrewDto>> ListAsync(Guid? branchId, CancellationToken cancellationToken) =>
    ProjectAsync(context.Ploegen.AsNoTracking()
        .Where(crew => branchId == null || crew.VestigingId == null || crew.VestigingId == branchId)
        .OrderBy(crew => crew.Naam).ThenBy(crew => crew.Id), cancellationToken);

  public async Task<PlanningCrewDto?> GetAsync(Guid id, CancellationToken cancellationToken) =>
    (await ProjectAsync(context.Ploegen.AsNoTracking().Where(crew => crew.Id == id), cancellationToken)).SingleOrDefault();

  /// <summary>Mag een gebruiker van <paramref name="branchId"/> deze ploeg wijzigen? (eigen vestiging of gedeeld)</summary>
  public Task<bool> IsVisibleAsync(Guid id, Guid branchId, CancellationToken cancellationToken) =>
    context.Ploegen.AsNoTracking()
      .AnyAsync(crew => crew.Id == id && (crew.VestigingId == null || crew.VestigingId == branchId), cancellationToken);

  public async Task<PlanningCrewSaveResult> CreateAsync(
    PlanningCrewWriteDto request, CancellationToken cancellationToken)
  {
    if (await HiredMembersAsync(request, cancellationToken) is not { } hired) return new(PlanningBoardSaveStatus.Invalid, null);
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var crew = new Ploeg { Id = Guid.NewGuid(), Naam = request.Naam!.Trim(), VestigingId = request.VestigingId, Version = 1 };
    context.Ploegen.Add(crew);
    AddChildren(crew.Id, request, hired);
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, await GetAsync(crew.Id, cancellationToken));
  }

  public async Task<PlanningCrewSaveResult> SaveAsync(
    Guid id, long version, PlanningCrewWriteDto request, CancellationToken cancellationToken)
  {
    if (await HiredMembersAsync(request, cancellationToken) is not { } hired) return new(PlanningBoardSaveStatus.Invalid, null);
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var naam = request.Naam!.Trim();
    var updated = await context.Ploegen.Where(crew => crew.Id == id && crew.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(crew => crew.Version, crew => crew.Version + 1)
        .SetProperty(crew => crew.Naam, naam), cancellationToken);
    if (updated == 0)
    {
      var exists = await context.Ploegen.AsNoTracking().AnyAsync(crew => crew.Id == id, cancellationToken);
      return new(exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound, null);
    }
    await context.PloegLeden.Where(item => item.PloegId == id).ExecuteDeleteAsync(cancellationToken);
    await context.PloegInhuurleden.Where(item => item.PloegId == id).ExecuteDeleteAsync(cancellationToken);
    await context.PloegMaterieelItems.Where(item => item.PloegId == id).ExecuteDeleteAsync(cancellationToken);
    AddChildren(id, request, hired);
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, await GetAsync(id, cancellationToken));
  }

  public async Task<PlanningBoardSaveStatus> DeleteAsync(Guid id, long version, CancellationToken cancellationToken)
  {
    var deleted = await context.Ploegen.Where(crew => crew.Id == id && crew.Version == version)
      .ExecuteDeleteAsync(cancellationToken);
    if (deleted > 0) return PlanningBoardSaveStatus.Saved;
    var exists = await context.Ploegen.AsNoTracking().AnyAsync(crew => crew.Id == id, cancellationToken);
    return exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound;
  }

  private void AddChildren(Guid crewId, PlanningCrewWriteDto request, HashSet<Guid> hired)
  {
    var members = request.Leden ?? [];
    for (var index = 0; index < members.Count; index++)
    {
      if (hired.Contains(members[index]))
        context.PloegInhuurleden.Add(new PloegInhuurlid { PloegId = crewId, InhuurmedewerkerId = members[index], Sorteervolgorde = index });
      else
        context.PloegLeden.Add(new PloegLid { PloegId = crewId, MedewerkerId = members[index], Sorteervolgorde = index });
    }
    var equipment = request.Materieel ?? [];
    for (var index = 0; index < equipment.Count; index++)
    {
      var operatorId = equipment[index].MedewerkerId;
      var isHired = operatorId.HasValue && hired.Contains(operatorId.Value);
      context.PloegMaterieelItems.Add(new PloegMaterieel
      {
        PloegId = crewId, MaterieelId = equipment[index].MaterieelId,
        MedewerkerId = isHired ? null : operatorId, InhuurmedewerkerId = isHired ? operatorId : null, Sorteervolgorde = index
      });
    }
  }

  /// <summary>Welke leden uit inhuurmedewerkers komen; <c>null</c> als een lid, materieelstuk of vestiging niet bestaat.</summary>
  private async Task<HashSet<Guid>?> HiredMembersAsync(PlanningCrewWriteDto request, CancellationToken cancellationToken)
  {
    var members = (request.Leden ?? []).Distinct().ToList();
    var equipment = (request.Materieel ?? []).Select(item => item.MaterieelId).Distinct().ToList();
    var employees = members.Count == 0 ? [] : await context.UserInformation.AsNoTracking()
      .Where(item => members.Contains(item.KeycloakSubject)).Select(item => item.KeycloakSubject).ToListAsync(cancellationToken);
    var others = members.Except(employees).ToList();
    var hired = others.Count == 0 ? [] : (await context.Inhuurmedewerkers.AsNoTracking()
      .Where(item => others.Contains(item.Id)).Select(item => item.Id).ToListAsync(cancellationToken)).ToHashSet();
    if (hired.Count != others.Count) return null;
    if (equipment.Count > 0 && await context.MaterieelItems.AsNoTracking()
          .CountAsync(item => equipment.Contains(item.Id), cancellationToken) != equipment.Count)
      return null;
    return request.VestigingId is not { } branchId ||
      await context.Vestigingen.AsNoTracking().AnyAsync(item => item.Id == branchId, cancellationToken) ? hired : null;
  }

  private static async Task<List<PlanningCrewDto>> ProjectAsync(IQueryable<Ploeg> query, CancellationToken cancellationToken)
  {
    var rows = await query.Select(crew => new
    {
      crew.Id, crew.Naam, crew.VestigingId, crew.Version,
      Leden = crew.Leden.Select(item => new { Id = item.MedewerkerId, Naam = item.Medewerker.DisplayName, item.Sorteervolgorde }).ToList(),
      Inhuur = crew.Inhuurleden.Select(item => new { Id = item.InhuurmedewerkerId, item.Inhuurmedewerker.Naam, item.Sorteervolgorde }).ToList(),
      Materieel = crew.Materieel.OrderBy(item => item.Sorteervolgorde)
        .Select(item => new PlanningCrewEquipmentDto(item.MaterieelId, item.MedewerkerId ?? item.InhuurmedewerkerId)).ToList()
    }).ToListAsync(cancellationToken);
    return rows.Select(crew =>
    {
      var people = crew.Leden.Select(item => (item.Sorteervolgorde, Lid: new PlanningCrewMemberDto(item.Id, item.Naam ?? "Onbekende medewerker", false)))
        .Concat(crew.Inhuur.Select(item => (item.Sorteervolgorde, Lid: new PlanningCrewMemberDto(item.Id, item.Naam, true))))
        .OrderBy(item => item.Sorteervolgorde).Select(item => item.Lid).ToList();
      return new PlanningCrewDto(crew.Id, crew.Naam, crew.VestigingId, people.Select(item => item.Id).ToList(),
        crew.Materieel, crew.Version, people);
    }).ToList();
  }
}
