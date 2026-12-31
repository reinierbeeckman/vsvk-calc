using Microsoft.EntityFrameworkCore;
using Vsvk.Api.Auth;
using Vsvk.Api.DTOs;
using System.Data;
using Vsvk.Api.Services;

namespace Vsvk.Api.Db;

public sealed class PlanningKlusWindowRepository(
  VsvkDbContext context, PlanningBoardRepository board)
{
  private sealed record EmployeeRow(
    Guid Id, string Naam, string? Functie, Guid? VestigingId, string? Vestiging, bool Actief,
    List<SkillRow> Skills);

  private sealed record SkillRow(string Naam, DateOnly? GeldigTot);

  /// <summary>Inhuurmedewerker met leverancier en functies (inhuurmedewerker_functies).</summary>
  private sealed record ExternalRow(Guid Id, string Naam, string Leverancier, bool Actief, List<string> Functies);

  private sealed record EquipmentRow(
    Guid Id, string Naam, string? Code, Guid? GroepId, string? Type,
    Guid? VestigingId, DateOnly? KeuringTot, bool Actief, Guid? CategorieId, string? Categorie)
  {
    /// <summary>Kenteken (of zoeknaam) met de omschrijving erachter.</summary>
    public string Weergave => MaterieelLabel.MetCode(Code, Naam);
  }

  /// <summary>Past een machine bij de behoefte? Categorie gaat voor; oude behoeften op een groep blijven op de groep.</summary>
  private static bool PastBij(PlanningJobNeedDto need, EquipmentRow item) =>
    (!need.MaterieelId.HasValue || need.MaterieelId == item.Id) &&
    (need.MaterieelCategorieId.HasValue
      ? need.MaterieelCategorieId == item.CategorieId
      : !need.MaterieelGroepId.HasValue || need.MaterieelGroepId == item.GroepId);

  internal sealed record AbsenceRow(
    Guid Id, string Soort, Guid? MedewerkerId, Guid? MaterieelId, string Type,
    DateOnly Van, DateOnly Tot, bool HeleDag, decimal? StartUur, decimal? EindUur);

  internal sealed record AssignmentInterval(
    string Soort, Guid ResourceId, DateOnly Datum, decimal Start, decimal Duur,
    string Klant, Guid KlusId, bool ZonderTijd = false, Guid? BedienerId = null);

  /// <summary>Mag de gebruiker de reden van afwezigheid van eigen personeel zien? Standaard niet (veiligste stand).</summary>
  public bool AfwezigheidRedenZichtbaar { get; set; }

  private AbsenceRow Masker(AbsenceRow absence) => absence.Soort == "mw" && !AfwezigheidRedenZichtbaar
    ? absence with { Type = TeamZicht.Verborgen } : absence;

  private static string MetReden(string text, string type) => type == TeamZicht.Verborgen ? text : $"{text}: {type}";

  public async Task<PlanningKlusWindowDto?> GetAsync(
    Guid jobId, bool canEdit, CancellationToken cancellationToken)
  {
    var workOrderId = await context.Klussen.AsNoTracking()
      .Where(item => item.Id == jobId)
      .Select(item => (Guid?)item.WerkopdrachtId)
      .SingleOrDefaultAsync(cancellationToken);
    if (workOrderId is null) return null;

    var order = await board.GetAsync(workOrderId.Value, cancellationToken);
    var job = order?.Klussen.SingleOrDefault(item => item.Id == jobId);
    if (order is null || job is null) return null;
    var materials = await context.KlusMaterialen.AsNoTracking()
      .Where(item => item.KlusId == jobId)
      .Select(item => new PlanningKlusArticleDto(
        item.Id, item.Aantal, item.ArtikelId, item.Omschrijving, item.Eenheid))
      .ToListAsync(cancellationToken);
    var hireRows = await context.KlusInhuurRegels.AsNoTracking()
      .Where(item => item.KlusId == jobId)
      .Select(item => new PlanningKlusExternalWriteDto(
        item.Id, item.Soort, item.Status, item.Functie, item.Naam, item.Telefoon,
        item.LeverancierId, item.Leverancier == null ? null : item.Leverancier.Bedrijfsnaam,
        item.Contractnummer, item.Bedrag, item.Eenheid, item.Aantal,
        item.MaterieelGroepId, item.MaterieelId, item.BedienerId, item.ArtikelId))
      .ToListAsync(cancellationToken);
    var rate = await context.KlusTarieven.AsNoTracking()
      .Where(item => item.KlusId == jobId)
      .Select(item => new PlanningKlusRateDto(
        item.StandaardTariefId, item.KlantTariefId, item.Naam, item.Bedrag, item.Eenheid))
      .SingleOrDefaultAsync(cancellationToken);
    job = job with { Materialen = materials, InhuurRegels = hireRows, Tarief = rate };

    var date = job.Datum ?? job.StartDatum;
    var employeeRows = await LoadEmployeesAsync(cancellationToken);
    var equipmentRows = await LoadEquipmentAsync(cancellationToken);
    var absenceRows = (await context.Afwezigheden.AsNoTracking()
      .Where(item => item.Van <= date.AddDays(1) && item.Tot >= date.AddDays(-1))
      .Select(item => new AbsenceRow(
        item.Id, item.Soort, item.MedewerkerId, item.MaterieelId, item.Type,
        item.Van, item.Tot, item.HeleDag, item.StartUur, item.EindUur))
      .ToListAsync(cancellationToken)).Select(Masker).ToList();
    var otherOrders = await board.ListAsync(date.AddDays(-1), date.AddDays(1), cancellationToken);
    var otherIntervals = otherOrders.SelectMany(item => Intervals(item))
      .Where(item => item.KlusId != jobId).ToList();
    var ownIntervals = Intervals(order).Where(item => item.KlusId == jobId).ToList();
    var windowInterval = JobInterval(job, order, date, null, null);
    var warnings = new List<PlanningKlusWindowWarningDto>();
    var externalRows = await LoadExternalsAsync(cancellationToken);
    var needs = BuildNeeds(job, employeeRows, equipmentRows, absenceRows,
      otherIntervals, order.VestigingId, date, windowInterval, externalRows);
    AddAssignedWarnings(job, employeeRows, equipmentRows, absenceRows, ownIntervals, otherIntervals, warnings);

    var customerData = await context.Klanten.AsNoTracking()
      .Where(item => item.Id == order.KlantId)
      .Select(item => new
      {
        item.Straat, item.Postcode, item.Plaats, item.Opmerkingen
      })
      .SingleAsync(cancellationToken);
    var defaultContact = await context.KlantContactpersonen.AsNoTracking()
      .Where(item => item.KlantId == order.KlantId && item.IsStandaardBesteller)
      .OrderBy(item => item.Id)
      .Select(item => new PlanningBoardLookupContactDto(
        item.Id, item.Naam, item.Telefoon, item.Email, item.IsStandaardBesteller))
      .FirstOrDefaultAsync(cancellationToken);
    var customer = new PlanningKlusWindowCustomerDto(
      string.Join(", ", new[] { customerData.Straat, customerData.Postcode, customerData.Plaats }
        .Where(value => !string.IsNullOrWhiteSpace(value))),
      customerData.Opmerkingen, defaultContact);
    var references = await board.GetFormReferencesAsync(cancellationToken);
    var humanNeed = job.Behoeften?.Where(item => item.Soort == "mens").Sum(item => item.Aantal)
      ?? job.BenodigdeMedewerkers;
    var assignedPeople = job.Inzetten.Count(item => item.MedewerkerId.HasValue || item.InhuurmedewerkerId.HasValue);
    // werkbon achteraf (spoed): de klus ligt bewust in het verleden en blijft planbaar
    var status = order.Achteraf ? "gepland" : GetStatus(windowInterval);
    return new(job.Id, order.Id, order.Version, date, status, order, job, customer,
      warnings, needs, humanNeed > 0 && assignedPeople >= humanNeed, references,
      new PlanningKlusWindowRightsDto(canEdit));
  }

  public async Task<List<PlanningKlusWindowWarningDto>?> RecalculateAsync(
    Guid jobId, PlanningKlusWindowDraftDto draft, CancellationToken cancellationToken)
  {
    var window = await GetAsync(jobId, true, cancellationToken);
    if (window is null) return null;
    var draftInterval = JobInterval(window.Klus, window.Werkopdracht, draft.Datum,
      draft.StartOpLocatie, draft.EindOpLocatie, draft.ReisHeenMinuten, draft.ReisTerugMinuten);
    var orderIntervals = await board.ListAsync(draft.Datum.AddDays(-1), draft.Datum.AddDays(1), cancellationToken);
    var intervals = orderIntervals.SelectMany(Intervals)
      .Where(item => item.KlusId != jobId).ToList();
    var employeeIds = draft.Medewerkers.SelectMany(item =>
      new[] { item.MedewerkerId, item.InhuurmedewerkerId }).Where(item => item.HasValue)
      .Select(item => item!.Value).Distinct().ToList();
    var equipmentIds = draft.Materieel.Select(item => item.MaterieelId).Distinct().ToList();
    var warnings = new List<PlanningKlusWindowWarningDto>();

    foreach (var absence in await context.Afwezigheden.AsNoTracking()
      .Where(item => item.Van <= draft.Datum.AddDays(1) && item.Tot >= draft.Datum.AddDays(-1) &&
        ((item.Soort == "mw" && item.MedewerkerId.HasValue && employeeIds.Contains(item.MedewerkerId.Value)) ||
         (item.Soort == "mat" && item.MaterieelId.HasValue && equipmentIds.Contains(item.MaterieelId.Value))))
      .Select(item => new AbsenceRow(
        item.Id, item.Soort, item.MedewerkerId, item.MaterieelId, item.Type,
        item.Van, item.Tot, item.HeleDag, item.StartUur, item.EindUur))
      .ToListAsync(cancellationToken))
    {
      if (draftInterval.ZonderTijd && !absence.HeleDag) continue; // zonder vaste tijd: er is nog tijd buiten de afwezigheid
      if (TeamScheduleRules.Overlaps(draftInterval.Datum, draftInterval.Start, draftInterval.Duur,
            absence.Van, absence.Tot, absence.HeleDag, absence.StartUur, absence.EindUur))
      {
        var id = absence.MedewerkerId ?? absence.MaterieelId;
        warnings.Add(new("afwezig", id, "", MetReden("Afwezig", Masker(absence).Type), absence.Id));
      }
    }

    foreach (var id in employeeIds)
      if (intervals.Any(item => item.Soort == "mw" && item.ResourceId == id &&
          Overlaps(draftInterval, item)))
        warnings.Add(new("dubbel", id, "", "Medewerker dubbel geboekt"));
    foreach (var id in equipmentIds)
      if (intervals.Any(item => item.Soort == "mat" && item.ResourceId == id &&
          Overlaps(draftInterval with { Soort = "mat", BedienerId = draft.Materieel.Where(stuk => stuk.MaterieelId == id)
            .Select(stuk => stuk.MedewerkerId ?? stuk.InhuurmedewerkerId).FirstOrDefault() }, item)))
        warnings.Add(new("dubbel_materieel", id, "", "Materieel dubbel geboekt"));
    return warnings;
  }

  public async Task<PlanningKlusWindowSaveResult> SaveAsync(
    Guid jobId, long expectedVersion, PlanningKlusWindowWriteDto request,
    CancellationToken cancellationToken)
  {
    var workOrderId = await context.Klussen.AsNoTracking()
      .Where(item => item.Id == jobId)
      .Select(item => (Guid?)item.WerkopdrachtId)
      .SingleOrDefaultAsync(cancellationToken);
    if (workOrderId is null)
      return new(PlanningBoardSaveStatus.NotFound, null);
    if (!await ReferencesExistAsync(request, cancellationToken))
      return new(PlanningBoardSaveStatus.Invalid, null);

    await using var transaction = await context.Database.BeginTransactionAsync(
      IsolationLevel.Serializable, cancellationToken);
    var updated = await context.Werkopdrachten
      .Where(item => item.Id == workOrderId && item.Version == expectedVersion)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Version, item => item.Version + 1), cancellationToken);
    if (updated == 0)
    {
      var exists = await context.Werkopdrachten.AsNoTracking()
        .AnyAsync(item => item.Id == workOrderId, cancellationToken);
      return new(exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound, null);
    }

    var job = await context.Klussen
      .Include(item => item.Werkopdracht)
      .Include(item => item.Inzetten).ThenInclude(item => item.Werkbon)
      .Include(item => item.Materialen)
      .Include(item => item.InhuurRegels)
      .Include(item => item.Tarief)
      .SingleAsync(item => item.Id == jobId, cancellationToken);
    var order = job.Werkopdracht;
    order.Version = expectedVersion + 1;
    order.KlantId = request.KlantId;
    order.KorteWerkomschrijving = request.KorteWerkomschrijving;
    order.WerkInhoud = request.WerkInhoud;
    order.Instructies = request.Instructies;
    order.Werkadres = request.Werkadres;
    order.WerkPostcode = request.WerkPostcode;
    order.WerkPlaats = request.WerkPlaats;
    order.GpsLocatie = request.GpsLocatie;
    order.ContactLocatieNaam = request.ContactLocatieNaam;
    order.ContactLocatieTelefoon = request.ContactLocatieTelefoon;
    order.Kleur = request.Kleur ?? order.Kleur;
    order.StartOpLocatie = request.StartOpLocatie;
    order.EindOpLocatie = request.EindOpLocatie;
    order.PauzeMinuten = request.PauzeMinuten;
    // Nieuwe rijen altijd via de DbSet toevoegen: ze hebben al een id, en een rij met id die alleen in een collectie van een
    // gevolgde klus wordt gezet, ziet EF als bestaande rij (update van 0 rijen = DbUpdateConcurrencyException, 500).
    await context.WerkopdrachtOrdernummers.Where(item => item.WerkopdrachtId == order.Id).ExecuteDeleteAsync(cancellationToken);
    foreach (var (number, index) in request.Ordernummers
      .Where(item => !string.IsNullOrWhiteSpace(item)).Select((item, index) => (item, index)))
      context.WerkopdrachtOrdernummers.Add(new WerkopdrachtOrdernummer
      {
        Id = Guid.NewGuid(), WerkopdrachtId = order.Id, Nummer = number.Trim(), Sorteervolgorde = index
      });

    var oudeDatum = job.Datum ?? job.StartDatum;
    job.Datum = request.Datum;
    job.StartDatum = request.Datum;
    job.EindDatum = request.Datum;
    job.StartTijd = request.StartOpLocatie;
    job.EindTijd = request.EindOpLocatie;
    job.ReisHeen = TimeSpan.FromMinutes(request.ReisHeenMinuten);
    job.ReisTerug = TimeSpan.FromMinutes(request.ReisTerugMinuten);
    job.PauzeMinuten = request.PauzeMinuten;
    job.Omschrijving = request.KorteWerkomschrijving?.Trim() ?? job.Omschrijving;
    await KlusVerplaatsing.WerkBijAsync(context, order, job.Id, oudeDatum, request.Datum, cancellationToken);

    var retainedAssignmentIds = request.Medewerkers.Where(item => item.Id.HasValue)
      .Select(item => item.Id!.Value).ToHashSet();
    foreach (var assignment in job.Inzetten.Where(item => item.Actief &&
      !retainedAssignmentIds.Contains(item.Id)))
    {
      if (assignment.Werkbon is { Status: "aangemaakt" or "uitgereikt" } slip)
      {
        slip.Status = "vervallen";
        slip.VervallenOp = DateTimeOffset.UtcNow;
        slip.Vervalreden = assignment.InhuurmedewerkerId.HasValue
          ? "Ingehuurde kracht van de klus gehaald" : "Medewerker van de klus gehaald";
      }
      assignment.Actief = false;
    }
    foreach (var person in request.Medewerkers)
    {
      var assignment = person.Id.HasValue
        ? job.Inzetten.SingleOrDefault(item => item.Id == person.Id.Value && item.Actief)
        : null;
      if (person.Id.HasValue && assignment is null)
        return new(PlanningBoardSaveStatus.Invalid, null);
      if (assignment is not null &&
          (assignment.MedewerkerId != person.MedewerkerId ||
           assignment.InhuurmedewerkerId != person.InhuurmedewerkerId))
        return new(PlanningBoardSaveStatus.Invalid, null);
      if (assignment is null)
      {
        assignment = new Inzet { Id = Guid.NewGuid(), KlusId = job.Id, Actief = true };
        context.Inzetten.Add(assignment);
      }
      var wasChanged = assignment.Datum != request.Datum ||
        assignment.StartTijd != person.StartTijd || assignment.EindTijd != person.EindTijd ||
        assignment.EigenVervoer != person.EigenVervoer || assignment.EigenVervoerKm != (person.EigenVervoer ? person.EigenVervoerKm : null);
      assignment.Datum = request.Datum;
      assignment.MedewerkerId = person.MedewerkerId;
      assignment.InhuurmedewerkerId = person.InhuurmedewerkerId;
      assignment.StartTijd = person.StartTijd;
      assignment.EindTijd = person.EindTijd;
      assignment.EigenVervoer = person.EigenVervoer;
      assignment.EigenVervoerKm = person.EigenVervoer ? person.EigenVervoerKm : null;
      if (wasChanged && assignment.Werkbon is { Status: "uitgereikt" } issued)
        issued.GewijzigdNaUitgifte = true;
      if (wasChanged && assignment.Werkbon is { Status: "aangemaakt" } prepared)
      {
        prepared.MedewerkerId = assignment.MedewerkerId;
        prepared.InhuurmedewerkerId = assignment.InhuurmedewerkerId;
      }
    }

    // de regel waarop een stuk bewust was gezet (planbord) blijft bewaard als het stuk op de klus blijft
    var pins = (await context.MaterieelInzetten.AsNoTracking()
        .Where(item => item.KlusId == job.Id && item.Behoefte != null)
        .Select(item => new { item.MaterieelId, item.Behoefte }).ToListAsync(cancellationToken))
      .GroupBy(item => item.MaterieelId).ToDictionary(group => group.Key, group => group.First().Behoefte);
    // een inhuurbediener blijft alleen staan als hij ook op de klus staat
    var remainingExternals = request.Medewerkers.Where(item => item.InhuurmedewerkerId.HasValue)
      .Select(item => item.InhuurmedewerkerId!.Value).ToHashSet();
    await context.MaterieelInzetten.Where(item => item.KlusId == job.Id).ExecuteDeleteAsync(cancellationToken);
    foreach (var (material, volgorde) in request.Materieel.Select((item, index) => (item, index)))
      context.MaterieelInzetten.Add(new MaterieelInzet
      {
        Id = Guid.NewGuid(), KlusId = job.Id, Datum = request.Datum,
        MaterieelId = material.MaterieelId, MedewerkerId = material.MedewerkerId, Sorteervolgorde = volgorde,
        // bediener uit de inhuur zoals gekozen in het klusvenster (alleen als hij ook op de klus staat)
        InhuurmedewerkerId = !material.MedewerkerId.HasValue && material.InhuurmedewerkerId is { } gekozen && remainingExternals.Contains(gekozen)
          ? gekozen : null,
        Behoefte = pins.GetValueOrDefault(material.MaterieelId)
      });

    var materialIds = request.Materialen.Where(item => item.Id.HasValue)
      .Select(item => item.Id!.Value).ToHashSet();
    context.KlusMaterialen.RemoveRange(job.Materialen.Where(item => !materialIds.Contains(item.Id)));
    foreach (var material in request.Materialen)
    {
      var row = material.Id.HasValue
        ? job.Materialen.SingleOrDefault(item => item.Id == material.Id.Value)
        : null;
      if (material.Id.HasValue && row is null)
        return new(PlanningBoardSaveStatus.Invalid, null);
      if (row is null)
      {
        row = new KlusMateriaal { Id = Guid.NewGuid(), KlusId = job.Id };
        context.KlusMaterialen.Add(row);
      }
      row.Aantal = material.Aantal;
      row.ArtikelId = material.ArtikelId;
      row.Omschrijving = material.Omschrijving;
      row.Eenheid = material.Eenheid;
    }

    var hireIds = request.InhuurRegels.Where(item => item.Id.HasValue)
      .Select(item => item.Id!.Value).ToHashSet();
    context.KlusInhuurRegels.RemoveRange(job.InhuurRegels.Where(item => !hireIds.Contains(item.Id)));
    foreach (var hire in request.InhuurRegels)
    {
      var row = hire.Id.HasValue
        ? job.InhuurRegels.SingleOrDefault(item => item.Id == hire.Id.Value)
        : null;
      if (hire.Id.HasValue && row is null)
        return new(PlanningBoardSaveStatus.Invalid, null);
      if (row is null)
      {
        row = new KlusInhuurRegel { Id = Guid.NewGuid(), KlusId = job.Id };
        context.KlusInhuurRegels.Add(row);
      }
      row.Soort = hire.Soort;
      row.Status = hire.Status;
      row.Functie = hire.Functie;
      row.Naam = hire.Naam;
      row.Telefoon = hire.Telefoon;
      row.LeverancierId = hire.LeverancierId;
      row.Contractnummer = hire.Contractnummer?.Trim();
      row.Bedrag = hire.Bedrag;
      row.Eenheid = hire.Eenheid;
      row.Aantal = hire.Aantal;
      row.MaterieelGroepId = hire.MaterieelGroepId;
      row.MaterieelId = hire.MaterieelId;
      row.BedienerId = hire.BedienerId;
      row.ArtikelId = hire.ArtikelId;
    }

    if (request.Tarief is null)
    {
      if (job.Tarief is not null) context.KlusTarieven.Remove(job.Tarief);
    }
    else
    {
      var rate = job.Tarief ?? new KlusTarief { KlusId = job.Id };
      rate.StandaardTariefId = request.Tarief.StandaardTariefId;
      rate.KlantTariefId = request.Tarief.KlantTariefId;
      if (rate.StandaardTariefId is { } standardId)
      {
        var standard = await context.PlanningStandaardTarieven.AsNoTracking()
          .Where(item => item.Id == standardId)
          .Select(item => new { Naam = item.Functie.Naam, item.Prijs, item.Eenheid })
          .SingleAsync(cancellationToken);
        rate.Naam = standard.Naam;
        rate.Bedrag = standard.Prijs;
        rate.Eenheid = standard.Eenheid;
      }
      else if (rate.KlantTariefId is { } customerRateId)
      {
        var customerRate = await context.PlanningKlantTarieven.AsNoTracking()
          .Where(item => item.Id == customerRateId && item.KlantId == request.KlantId)
          .Select(item => new { item.Omschrijving, item.Tarief, item.Eenheid })
          .SingleAsync(cancellationToken);
        rate.Naam = customerRate.Omschrijving;
        rate.Bedrag = customerRate.Tarief;
        rate.Eenheid = customerRate.Eenheid ?? "";
      }
      if (job.Tarief is null) context.KlusTarieven.Add(rate);
    }

    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    context.ChangeTracker.Clear();
    return new(PlanningBoardSaveStatus.Saved,
      await GetAsync(jobId, true, cancellationToken));
  }

  /// <summary>
  /// Verplaatst een klus met ploeg, materieel en werkbonnen naar een andere dag. Wie of wat daar afwezig of bezet is, komt
  /// los. Met <paramref name="proef"/> verandert er niets en komt alleen terug wat er zou loskomen.
  /// </summary>
  public async Task<PlanningKlusMoveResult> MoveAsync(
    Guid jobId, long expectedVersion, DateOnly datum, bool proef, CancellationToken cancellationToken)
  {
    var workOrderId = await context.Klussen.AsNoTracking().Where(item => item.Id == jobId && !item.Verwijderd)
      .Select(item => (Guid?)item.WerkopdrachtId).SingleOrDefaultAsync(cancellationToken);
    if (workOrderId is null) return new(PlanningBoardSaveStatus.NotFound, null, datum, [], 0);

    await using var transaction = await context.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken);
    var order = await context.Werkopdrachten.SingleAsync(item => item.Id == workOrderId, cancellationToken);
    if (order.Version != expectedVersion) return new(PlanningBoardSaveStatus.Conflict, null, datum, [], 0);
    var stand = (await board.GetAsync(order.Id, cancellationToken))!;
    var job = stand.Klussen.Single(item => item.Id == jobId);
    var nietMee = await KlusVerplaatsing.NietMeeAsync(context, board, stand, job, datum, [], cancellationToken);
    if (proef) return new(PlanningBoardSaveStatus.Saved, expectedVersion, datum, nietMee, 0);

    var updated = await context.Werkopdrachten.Where(item => item.Id == workOrderId && item.Version == expectedVersion)
      .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Version, item => item.Version + 1), cancellationToken);
    if (updated == 0) return new(PlanningBoardSaveStatus.Conflict, null, datum, [], 0);
    await context.Entry(order).ReloadAsync(cancellationToken);
    await KlusVerplaatsing.WerkBijAsync(context, order, jobId, job.Datum ?? job.StartDatum, datum, cancellationToken);
    var vervallen = await KlusVerplaatsing.VerplaatsAsync(context, jobId, datum, nietMee, cancellationToken);
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    context.ChangeTracker.Clear();
    return new(PlanningBoardSaveStatus.Saved, expectedVersion + 1, datum, nietMee, vervallen);
  }

  public async Task<PlanningKlusWindowDeleteResult> DeleteAsync(
    Guid jobId, long expectedVersion, CancellationToken cancellationToken)
  {
    var job = await context.Klussen.AsNoTracking()
      .Where(item => item.Id == jobId && !item.Verwijderd)
      .Select(item => new { item.WerkopdrachtId, Datum = item.Datum ?? item.StartDatum })
      .SingleOrDefaultAsync(cancellationToken);
    if (job is null)
      return new(PlanningBoardSaveStatus.NotFound, null, 0, false);
    var workOrderId = job.WerkopdrachtId;

    await using var transaction = await context.Database.BeginTransactionAsync(
      IsolationLevel.Serializable, cancellationToken);
    var updated = await context.Werkopdrachten
      .Where(item => item.Id == workOrderId && item.Version == expectedVersion)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Version, item => item.Version + 1), cancellationToken);
    if (updated == 0)
    {
      var exists = await context.Werkopdrachten.AsNoTracking()
        .AnyAsync(item => item.Id == workOrderId, cancellationToken);
      return new(exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound,
        null, 0, false);
    }

    var removed = await context.Klussen
      .Where(item => item.Id == jobId && item.WerkopdrachtId == workOrderId && !item.Verwijderd)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Verwijderd, true), cancellationToken);
    if (removed == 0)
      return new(PlanningBoardSaveStatus.NotFound, null, 0, false);

    // Staat er die dag nog een andere klus (tweede dienst), dan blijft het een werkdag.
    var andereKlus = await context.Klussen.AsNoTracking().AnyAsync(item => item.WerkopdrachtId == workOrderId &&
      item.Id != jobId && !item.Verwijderd && (item.Datum ?? item.StartDatum) == job.Datum, cancellationToken);
    if (!andereKlus && !await context.WerkopdrachtVrijeDagen.AsNoTracking()
      .AnyAsync(item => item.WerkopdrachtId == workOrderId && item.Datum == job.Datum, cancellationToken))
      context.WerkopdrachtVrijeDagen.Add(new WerkopdrachtVrijeDag
      {
        WerkopdrachtId = workOrderId, Datum = job.Datum
      });

    var expired = await context.Werkbonnen
      .Where(item => item.Inzet.KlusId == jobId && item.Inzet.Actief &&
        (item.Status == "aangemaakt" || item.Status == "uitgereikt"))
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Status, "vervallen")
        .SetProperty(item => item.VervallenOp, DateTimeOffset.UtcNow)
        .SetProperty(item => item.Vervalreden, "Klus uit planning verwijderd"), cancellationToken);
    await context.Inzetten
      .Where(item => item.KlusId == jobId && item.Actief)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Actief, false), cancellationToken);

    var hasRemainingJobs = await context.Klussen.AsNoTracking()
      .AnyAsync(item => item.WerkopdrachtId == workOrderId && !item.Verwijderd, cancellationToken);
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    context.ChangeTracker.Clear();
    return new(PlanningBoardSaveStatus.Saved, expectedVersion + 1, expired, !hasRemainingJobs);
  }

  private async Task<bool> ReferencesExistAsync(
    PlanningKlusWindowWriteDto request, CancellationToken cancellationToken)
  {
    if (request.KlantId <= 0 ||
        !await context.Klanten.AsNoTracking().AnyAsync(item => item.Id == request.KlantId, cancellationToken))
      return false;
    var employeeIds = request.Medewerkers.Where(item => item.MedewerkerId.HasValue)
      .Select(item => item.MedewerkerId!.Value).Distinct().ToList();
    var subcontractorIds = request.Medewerkers.Where(item => item.InhuurmedewerkerId.HasValue)
      .Select(item => item.InhuurmedewerkerId!.Value).Distinct().ToList();
    var equipmentIds = request.Materieel.Select(item => item.MaterieelId).Distinct().ToList();
    var operatorIds = request.Materieel.Where(item => item.MedewerkerId.HasValue)
      .Select(item => item.MedewerkerId!.Value).Distinct().ToList();
    var articleIds = request.Materialen.Where(item => item.ArtikelId.HasValue)
      .Select(item => item.ArtikelId!.Value)
      .Concat(request.InhuurRegels.Where(item => item.ArtikelId.HasValue).Select(item => item.ArtikelId!.Value))
      .Distinct().ToList();
    var supplierIds = request.InhuurRegels.Where(item => item.LeverancierId.HasValue)
      .Select(item => item.LeverancierId!.Value).Distinct().ToList();
    return await context.UserInformation.AsNoTracking().CountAsync(
        item => employeeIds.Contains(item.KeycloakSubject), cancellationToken) == employeeIds.Count
      && await context.UserInformation.AsNoTracking().CountAsync(
        item => operatorIds.Contains(item.KeycloakSubject), cancellationToken) == operatorIds.Count
      && await context.Inhuurmedewerkers.AsNoTracking().CountAsync(
        item => subcontractorIds.Contains(item.Id), cancellationToken) == subcontractorIds.Count
      && await context.MaterieelItems.AsNoTracking().CountAsync(
        item => equipmentIds.Contains(item.Id), cancellationToken) == equipmentIds.Count
      && await context.Artikelen.AsNoTracking().CountAsync(
        item => articleIds.Contains(item.Id), cancellationToken) == articleIds.Count
      && await context.Leveranciers.AsNoTracking().CountAsync(
        item => supplierIds.Contains(item.Id), cancellationToken) == supplierIds.Count;
  }

  /// <summary>Alle inhuurmedewerkers met leverancier en functies, voor toetsen en voorstellen per behoefte.</summary>
  private async Task<List<ExternalRow>> LoadExternalsAsync(CancellationToken cancellationToken)
  {
    var vandaag = TeamScheduleRules.NetherlandsToday;
    return await context.Inhuurmedewerkers.AsNoTracking()
      .OrderBy(item => item.Naam)
      .Select(item => new ExternalRow(item.Id, item.Naam, item.Leverancier.Bedrijfsnaam,
        item.Actief && item.OpPlanbord && (item.UitDienstPer == null || item.UitDienstPer > vandaag),
        context.InhuurmedewerkerFuncties.Where(link => link.InhuurmedewerkerId == item.Id)
          .OrderBy(link => link.Functie.Naam).Select(link => link.Functie.Naam).ToList()))
      .ToListAsync(cancellationToken);
  }

  private async Task<List<EmployeeRow>> LoadEmployeesAsync(CancellationToken cancellationToken) =>
    await context.UserInformation.AsNoTracking()
      .OrderBy(item => item.DisplayName)
      .Select(item => new EmployeeRow(
        item.KeycloakSubject, item.DisplayName ?? "Onbekende medewerker", item.JobTitle,
        item.VestigingId, item.Vestiging == null ? null : item.Vestiging.Naam,
        item.IsActive && item.OpPlanbord,
        item.Skills.Select(skill => new SkillRow(skill.Skill.Name, skill.ValidUntil)).ToList()))
      .ToListAsync(cancellationToken);

  private async Task<List<EquipmentRow>> LoadEquipmentAsync(CancellationToken cancellationToken) =>
    await context.MaterieelItems.AsNoTracking()
      .OrderBy(item => item.Kenteken).ThenBy(item => item.Omschrijving)
      .Select(item => new EquipmentRow(
        item.Id, item.Omschrijving ?? item.Zoeknaam ?? item.Kenteken ?? "Materieel",
        MaterieelLabel.Code(item.Kenteken, item.Zoeknaam, item.Serienummer),
        item.MaterieelGroepId, item.MaterieelGroep == null ? null : item.MaterieelGroep.Omschrijving,
        item.StandplaatsId, item.KeuringGeldigTot, item.IsActive,
        item.MaterieelCategorieId, item.MaterieelCategorie == null ? null : item.MaterieelCategorie.Naam))
      .ToListAsync(cancellationToken);

  private static List<PlanningKlusWindowNeedDto> BuildNeeds(
    PlanningBoardJobDto job, List<EmployeeRow> employees, List<EquipmentRow> equipment,
    List<AbsenceRow> absences, List<AssignmentInterval> otherIntervals,
    Guid? branchId, DateOnly date, AssignmentInterval windowInterval,
    List<ExternalRow> externals)
  {
    var externalById = externals.ToDictionary(item => item.Id);
    List<string> FunctiesVan(Guid? externalId) =>
      externalId.HasValue && externalById.TryGetValue(externalId.Value, out var row) ? row.Functies : [];
    var assignedExternalIds = job.Inzetten.Where(item => item.InhuurmedewerkerId.HasValue)
      .Select(item => item.InhuurmedewerkerId!.Value).ToHashSet();
    var assignedEmployeeIds = job.Inzetten.Where(item => item.MedewerkerId.HasValue)
      .Select(item => item.MedewerkerId!.Value).ToHashSet();
    var assignedEquipmentIds = (job.MaterieelInzetten ?? []).Select(item => item.MaterieelId).ToHashSet();
    var used = new HashSet<string>(StringComparer.Ordinal);
    var result = new List<PlanningKlusWindowNeedDto>();
    // Per regel de oorspronkelijke behoefte, om bij een afwijking te kunnen zeggen wát er niet past.
    var bron = new Dictionary<PlanningKlusWindowNeedDto, PlanningJobNeedDto>(ReferenceEqualityComparer.Instance);

    // Wie of wat op het planbord bewust op een regel (vak) is gezet, telt eerst voor die regel.
    var lineKeys = (job.Behoeften ?? []).Select(RegelSleutel).ToHashSet(StringComparer.Ordinal);
    bool EldersGepind(string? pin, string sleutel) => pin != null && pin != sleutel && lineKeys.Contains(pin);

    foreach (var need in job.Behoeften ?? [])
    {
      var isEquipment = need.Soort == "materieel";
      var filled = new List<PlanningKlusWindowResourceDto>();
      var count = Math.Max(0, need.Aantal);
      var sleutel = RegelSleutel(need);
      if (isEquipment)
      {
        foreach (var assignment in (job.MaterieelInzetten ?? []).Where(item => item.Behoefte == sleutel))
        {
          if (filled.Count >= count) break;
          if (!used.Add("mat:" + assignment.MaterieelId)) continue;
          var item = equipment.FirstOrDefault(candidate => candidate.Id == assignment.MaterieelId);
          var naam = item is null ? assignment.Materieel ?? "Materieel" : item.Weergave;
          var categorieKlopt = item is not null && PastBij(need, item);
          var keuringGeldig = item is null || !item.KeuringTot.HasValue || item.KeuringTot.Value >= date;
          filled.Add(categorieKlopt && keuringGeldig
            ? new(assignment.MaterieelId, naam, item!.Categorie ?? item.Type, null)
            : new(assignment.MaterieelId, naam, item?.Categorie ?? item?.Type, null, true,
                categorieKlopt ? "keuring verlopen" : RedenMat(need, item, equipment)));
        }
        foreach (var assignment in job.MaterieelInzetten ?? [])
        {
          if (EldersGepind(assignment.Behoefte, sleutel)) continue;
          var item = equipment.FirstOrDefault(candidate => candidate.Id == assignment.MaterieelId);
          if (item is null || filled.Count >= count) continue;
          var matches = PastBij(need, item);
          var inspectionValid = !item.KeuringTot.HasValue || item.KeuringTot.Value >= date;
          if (matches && inspectionValid && used.Add("mat:" + item.Id))
            filled.Add(new(item.Id, item.Weergave, item.Categorie ?? item.Type, null));
        }
        var suggestions = equipment.Where(item => item.Actief &&
            (!item.KeuringTot.HasValue || item.KeuringTot.Value >= date) &&
            !assignedEquipmentIds.Contains(item.Id) &&
            !used.Contains("mat:" + item.Id) &&
            PastBij(need, item))
          .Select(item => new
          {
            Item = item,
            Absence = FindAbsence(absences, "mat", item.Id,
              windowInterval with { Soort = "mat", ResourceId = item.Id }),
            Busy = otherIntervals.Any(interval => interval.Soort == "mat" &&
              interval.ResourceId == item.Id &&
              Overlaps(windowInterval with { Soort = "mat", ResourceId = item.Id }, interval)),
            Branch = branchId.HasValue && item.VestigingId == branchId
          })
          .OrderByDescending(item => item.Branch).ThenBy(item => item.Absence is not null)
          .ThenBy(item => item.Busy).ThenBy(item => item.Item.Code, StringComparer.Ordinal)
          .Take(100).Select(item => new PlanningKlusWindowResourceDto(
            item.Item.Id, item.Item.Weergave, item.Item.Categorie ?? item.Item.Type,
            item.Absence?.Type ?? (item.Busy ? "in gebruik" : null))).ToList();
        var regelMat = new PlanningKlusWindowNeedDto("materieel", MatLijnNaam(need, equipment), count, filled.Count, filled, suggestions);
        result.Add(regelMat); bron[regelMat] = need;
      }
      else
      {
        foreach (var assignment in job.Inzetten.Where(item => item.Behoefte == sleutel))
        {
          if (filled.Count >= count) break;
          var id = assignment.MedewerkerId ?? assignment.InhuurmedewerkerId;
          if (!id.HasValue || !used.Add((assignment.MedewerkerId.HasValue ? "mw:" : "ext:") + id)) continue;
          if (assignment.MedewerkerId.HasValue)
          {
            var person = employees.FirstOrDefault(item => item.Id == assignment.MedewerkerId.Value);
            var functie = person?.Functie ?? assignment.Functie;
            var reden = RedenMens(need, functie, person?.Skills, true, date);
            var past = need.InhuurmedewerkerId is null
              && (need.MedewerkerId is null || need.MedewerkerId == assignment.MedewerkerId)
              && (string.IsNullOrWhiteSpace(need.Rol) || string.Equals(need.Rol, functie, StringComparison.OrdinalIgnoreCase))
              && (string.IsNullOrWhiteSpace(need.Skill) || (person?.Skills ?? []).Any(skill =>
                string.Equals(skill.Naam, need.Skill, StringComparison.OrdinalIgnoreCase) &&
                (!skill.GeldigTot.HasValue || skill.GeldigTot.Value >= date)));
            filled.Add(new(id.Value, person?.Naam ?? assignment.Medewerker ?? "Medewerker", functie, null,
              !past, past ? null : reden));
          }
          else
          {
            var functies = FunctiesVan(assignment.InhuurmedewerkerId);
            var past = need.MedewerkerId is null && (need.InhuurmedewerkerId is { } gevraagdIh
              ? assignment.InhuurmedewerkerId == gevraagdIh
              : (string.IsNullOrWhiteSpace(need.Rol) || functies.Any(functie =>
                  string.Equals(functie, need.Rol, StringComparison.OrdinalIgnoreCase)))
                && string.IsNullOrWhiteSpace(need.Skill));
            filled.Add(new(id.Value, assignment.Inhuurmedewerker ?? "Inhuur",
              functies.Count > 0 ? string.Join(", ", functies) : assignment.Functie, null,
              !past, past ? null : RedenInhuur(need, functies), Inhuur: true));
          }
        }
        foreach (var assignment in job.Inzetten)
        {
          if (filled.Count >= count) break;
          if (EldersGepind(assignment.Behoefte, sleutel)) continue;
          var person = assignment.MedewerkerId.HasValue
            ? employees.FirstOrDefault(item => item.Id == assignment.MedewerkerId.Value)
            : null;
          var externalId = assignment.MedewerkerId.HasValue ? null : assignment.InhuurmedewerkerId;
          var name = person?.Naam ?? assignment.Inhuurmedewerker ?? "Inhuur";
          var externalFunctionNames = FunctiesVan(externalId);
          var role = person?.Functie ?? (externalFunctionNames.Count > 0 ? string.Join(", ", externalFunctionNames) : assignment.Functie);
          var skills = person?.Skills ?? [];
          // Inhuur: volledige match als de gevraagde functie in inhuurmedewerker_functies staat; vaardigheden zijn niet bekend.
          // een specifiek gevraagde medewerker: alleen die persoon vult deze plek
          var matches = need.MedewerkerId is { } gevraagd ? assignment.MedewerkerId == gevraagd
            : need.InhuurmedewerkerId is { } gevraagdExtern ? externalId == gevraagdExtern
            : externalId.HasValue
            ? (string.IsNullOrWhiteSpace(need.Rol) || externalFunctionNames.Any(functie =>
                string.Equals(functie, need.Rol, StringComparison.OrdinalIgnoreCase)))
              && string.IsNullOrWhiteSpace(need.Skill)
            : (string.IsNullOrWhiteSpace(need.Rol) || string.Equals(need.Rol, role, StringComparison.OrdinalIgnoreCase))
              && (string.IsNullOrWhiteSpace(need.Skill) || skills.Any(skill =>
                string.Equals(skill.Naam, need.Skill, StringComparison.OrdinalIgnoreCase) &&
                (!skill.GeldigTot.HasValue || skill.GeldigTot.Value >= date)));
          var id = assignment.MedewerkerId ?? externalId;
          if (!id.HasValue) continue;
          var key = assignment.MedewerkerId.HasValue ? "mw:" + id : "ext:" + id;
          if (matches && used.Add(key))
            filled.Add(new(id.Value, name, role, null, Inhuur: externalId.HasValue));
        }
        var suggestions = employees.Where(item => need.InhuurmedewerkerId is null && item.Actief && !assignedEmployeeIds.Contains(item.Id) &&
            (need.MedewerkerId is { } gekozen ? item.Id == gekozen :
            (string.IsNullOrWhiteSpace(need.Rol) || string.Equals(need.Rol, item.Functie, StringComparison.OrdinalIgnoreCase)) &&
            (string.IsNullOrWhiteSpace(need.Skill) || item.Skills.Any(skill =>
              string.Equals(skill.Naam, need.Skill, StringComparison.OrdinalIgnoreCase) &&
              (!skill.GeldigTot.HasValue || skill.GeldigTot.Value >= date)))))
          .Select(item => new
          {
            Item = item,
            Absence = FindAbsence(absences, "mw", item.Id,
              windowInterval with { Soort = "mw", ResourceId = item.Id }),
            Busy = otherIntervals.Any(interval => interval.Soort == "mw" &&
              interval.ResourceId == item.Id &&
              Overlaps(windowInterval with { Soort = "mw", ResourceId = item.Id }, interval)),
            Branch = branchId.HasValue && item.VestigingId == branchId
          })
          .OrderByDescending(item => item.Branch).ThenBy(item => item.Absence is not null)
          .ThenBy(item => item.Busy).ThenBy(item => item.Item.Naam, StringComparer.Ordinal)
          .Take(100).Select(item => new PlanningKlusWindowResourceDto(
            item.Item.Id, item.Item.Naam, item.Item.Functie,
            item.Absence?.Type ?? (item.Busy ? "al gepland" : null))).ToList();
        // Inhuur na de eigen mensen: alleen wie de gevraagde functie bezit; vaardigheden van inhuur zijn niet bekend.
        // Specifiek gekozen inhuurmedewerker: alleen die persoon, ook zonder de gevraagde functie.
        if (need.MedewerkerId is null && (need.InhuurmedewerkerId is not null || string.IsNullOrWhiteSpace(need.Skill)))
        {
          suggestions.AddRange(externals.Where(item => item.Actief && !assignedExternalIds.Contains(item.Id) &&
              (need.InhuurmedewerkerId is { } gekozenExtern ? item.Id == gekozenExtern :
              string.IsNullOrWhiteSpace(need.Rol) || item.Functies.Any(functie =>
                string.Equals(functie, need.Rol, StringComparison.OrdinalIgnoreCase))))
            .Select(item => new
            {
              Item = item,
              Busy = otherIntervals.Any(interval => interval.Soort == "mw" &&
                interval.ResourceId == item.Id &&
                Overlaps(windowInterval with { Soort = "mw", ResourceId = item.Id }, interval))
            })
            .OrderBy(item => item.Busy).ThenBy(item => item.Item.Naam, StringComparer.Ordinal)
            .Take(100).Select(item => new PlanningKlusWindowResourceDto(
              item.Item.Id, item.Item.Naam,
              string.Join(" · ", new[] { "Inhuur", item.Item.Leverancier, string.Join(", ", item.Item.Functies) }
                .Where(part => !string.IsNullOrWhiteSpace(part))),
              item.Busy ? "al gepland" : null, Inhuur: true)));
        }
        var lijnNaam = LijnNaam(need);
        if (need.MedewerkerId is { } specifiek)
          lijnNaam += " · " + (employees.FirstOrDefault(item => item.Id == specifiek)?.Naam ?? "specifieke medewerker");
        else if (need.InhuurmedewerkerId is { } specifiekExtern)
          lijnNaam += " · " + (externals.FirstOrDefault(item => item.Id == specifiekExtern)?.Naam ?? "specifieke inhuurmedewerker");
        var regelMens = new PlanningKlusWindowNeedDto("mens", lijnNaam, count, filled.Count, filled, suggestions);
        result.Add(regelMens); bron[regelMens] = need;
      }
    }

    // Tweede ronde (zoals het prototype): wie er bewust op staat maar niet precies past, vult een open plek
    // met een waarschuwing. Wie daarna overblijft, staat alleen in de lijst met medewerkers/materieel.
    foreach (var assignment in job.Inzetten)
    {
      var id = assignment.MedewerkerId ?? assignment.InhuurmedewerkerId;
      if (!id.HasValue || used.Contains((assignment.MedewerkerId.HasValue ? "mw:" : "ext:") + id)) continue;
      var line = result.FirstOrDefault(regel => regel.Soort == "mens" && regel.Resources.Count < regel.Aantal);
      if (line is null) break;
      var person = employees.FirstOrDefault(candidate => candidate.Id == assignment.MedewerkerId);
      var naam = person?.Naam ?? assignment.Medewerker ?? assignment.Inhuurmedewerker ?? "Medewerker";
      if (assignment.MedewerkerId.HasValue)
      {
        var functie = person?.Functie ?? assignment.Functie;
        line.Resources.Add(new(id.Value, naam, functie, null, true,
          RedenMens(bron[line], functie, person?.Skills, true, date)));
      }
      else
      {
        var functies = FunctiesVan(assignment.InhuurmedewerkerId);
        line.Resources.Add(new(id.Value, naam, functies.Count > 0 ? string.Join(", ", functies) : assignment.Functie, null, true,
          RedenInhuur(bron[line], functies), Inhuur: true));
      }
    }
    foreach (var assignment in job.MaterieelInzetten ?? [])
    {
      if (used.Contains("mat:" + assignment.MaterieelId)) continue;
      var line = result.FirstOrDefault(regel => regel.Soort == "materieel" && regel.Resources.Count < regel.Aantal);
      if (line is null) break;
      var stuk = equipment.FirstOrDefault(candidate => candidate.Id == assignment.MaterieelId);
      line.Resources.Add(new(assignment.MaterieelId,
        stuk is null ? assignment.Materieel ?? "Materieel" : stuk.Weergave,
        stuk?.Categorie ?? stuk?.Type, null, true, RedenMat(bron[line], stuk, equipment)));
    }
    // Mensen eerst, dan materieel, net als in het prototype.
    return result.Select(regel => regel with { Gevuld = regel.Resources.Count })
      .OrderBy(regel => regel.Soort == "mens" ? 0 : 1).ToList();
  }

  /// <summary>Waarom iemand niet precies bij de regel past, in gewone woorden.</summary>
  private static string RedenMens(PlanningJobNeedDto need, string? functie, List<SkillRow>? skills, bool eigenMedewerker, DateOnly date)
  {
    var redenen = new List<string>();
    if (!string.IsNullOrWhiteSpace(need.Rol) && !string.Equals(need.Rol, functie, StringComparison.OrdinalIgnoreCase))
      redenen.Add(string.IsNullOrWhiteSpace(functie)
        ? $"geen functie ingevuld, gevraagd: {need.Rol}"
        : $"functie {functie}, gevraagd: {need.Rol}");
    if (!string.IsNullOrWhiteSpace(need.Skill))
    {
      var skill = (skills ?? []).FirstOrDefault(item => string.Equals(item.Naam, need.Skill, StringComparison.OrdinalIgnoreCase));
      if (skill is null) redenen.Add(eigenMedewerker ? $"geen {need.Skill}" : $"{need.Skill} niet bekend (inhuur)");
      else if (skill.GeldigTot.HasValue && skill.GeldigTot.Value < date)
        redenen.Add($"{need.Skill} verlopen op {skill.GeldigTot.Value:dd-MM-yyyy}");
    }
    return redenen.Count > 0 ? string.Join("; ", redenen) : "past niet precies";
  }

  /// <summary>
  /// Sleutel van een behoefteregel, gelijk aan regelSleutel() in planbord-scherm.js:
  /// soort|rol|vaardigheid|materieel|groep|categorie. Zo blijft een bewuste keuze voor een vak geldig,
  /// ook als de regels bij het opslaan opnieuw worden aangemaakt.
  /// </summary>
  internal static string RegelSleutel(PlanningJobNeedDto need) => string.Join("|",
    string.IsNullOrEmpty(need.Soort) || need.Soort == "mens" ? "mens" : "materieel",
    (need.Rol ?? "").Trim().ToLowerInvariant(), (need.Skill ?? "").Trim().ToLowerInvariant(),
    need.MaterieelId?.ToString() ?? "", need.MaterieelGroepId?.ToString() ?? "", need.MaterieelCategorieId?.ToString() ?? "")
    // specifieke medewerker alleen toevoegen als die er is: bestaande sleutels (vastgezette plekken) blijven gelijk
    + (need.MedewerkerId is { } mw ? "|mw:" + mw : need.InhuurmedewerkerId is { } ih ? "|ext:" + ih : "");

  /// <summary>Waarom een inhuurmedewerker niet precies bij de regel past: zijn functies tegenover de gevraagde functie.</summary>
  private static string RedenInhuur(PlanningJobNeedDto need, List<string> functies)
  {
    var redenen = new List<string>();
    if (!string.IsNullOrWhiteSpace(need.Rol) &&
        !functies.Any(functie => string.Equals(functie, need.Rol, StringComparison.OrdinalIgnoreCase)))
      redenen.Add(functies.Count == 0
        ? $"geen functies bekend (inhuur), gevraagd: {need.Rol}"
        : $"functies {string.Join(", ", functies)}, gevraagd: {need.Rol}");
    if (!string.IsNullOrWhiteSpace(need.Skill))
      redenen.Add($"{need.Skill} niet bekend (inhuur)");
    return redenen.Count > 0 ? string.Join("; ", redenen) : "past niet precies";
  }

  /// <summary>Waarom een machine niet precies bij de regel past.</summary>
  private static string RedenMat(PlanningJobNeedDto need, EquipmentRow? stuk, List<EquipmentRow> equipment)
  {
    if (need.MaterieelId.HasValue) return "ander stuk dan gevraagd: " + MatLijnNaam(need, equipment);
    var categorie = stuk?.Categorie;
    return string.IsNullOrWhiteSpace(categorie)
      ? "geen categorie ingevuld, gevraagd: " + MatLijnNaam(need, equipment)
      : $"categorie {categorie}, gevraagd: {MatLijnNaam(need, equipment)}";
  }

  /// <summary>Naam van een regel mensen zoals op het planbord: functie · vaardigheid.</summary>
  internal static string LijnNaam(PlanningJobNeedDto need)
  {
    var delen = new[] { string.IsNullOrWhiteSpace(need.Rol) ? (string.IsNullOrWhiteSpace(need.Skill) ? "Medewerker" : null) : need.Rol, need.Skill }
      .Where(value => !string.IsNullOrWhiteSpace(value));
    return string.Join(" · ", delen);
  }

  /// <summary>Naam van een regel materieel: het gevraagde stuk, anders de categorie.</summary>
  private static string MatLijnNaam(PlanningJobNeedDto need, List<EquipmentRow> equipment)
  {
    var stuk = need.MaterieelId.HasValue ? equipment.FirstOrDefault(item => item.Id == need.MaterieelId.Value) : null;
    if (stuk is not null) return stuk.Weergave;
    if (!string.IsNullOrWhiteSpace(need.Rol)) return need.Rol;
    var categorie = need.MaterieelCategorieId.HasValue
      ? equipment.FirstOrDefault(item => item.CategorieId == need.MaterieelCategorieId)?.Categorie : null;
    return categorie ?? "Materieel";
  }

  private static void AddAssignedWarnings(
    PlanningBoardJobDto job, List<EmployeeRow> employees, List<EquipmentRow> equipment,
    List<AbsenceRow> absences, List<AssignmentInterval> ownIntervals, List<AssignmentInterval> otherIntervals,
    List<PlanningKlusWindowWarningDto> warnings)
  {
    var date = job.Datum ?? job.StartDatum;
    foreach (var assignment in job.Inzetten)
    {
      var id = assignment.MedewerkerId ?? assignment.InhuurmedewerkerId;
      if (!id.HasValue) continue;
      var employee = employees.FirstOrDefault(item => item.Id == id.Value);
      var name = employee?.Naam ?? assignment.Inhuurmedewerker ?? "Inhuur";
      var interval = ownIntervals.FirstOrDefault(item => item.Soort == "mw" && item.ResourceId == id.Value);
      if (interval is not null && FindAbsence(absences, "mw", id.Value, interval) is { } absence)
        warnings.Add(new("afwezig", id, name, MetReden($"{name} is afwezig", absence.Type), absence.Id));
      if (employee is not null)
        foreach (var skill in employee.Skills.Where(item => item.GeldigTot.HasValue &&
          item.GeldigTot.Value < date))
          warnings.Add(new("certificaat", id, name,
            $"{name}: {skill.Naam} verlopen op {skill.GeldigTot:dd-MM-yyyy}"));
      if (assignment.MedewerkerId.HasValue &&
          otherIntervals.Any(item => item.Soort == "mw" && item.ResourceId == id &&
            ownIntervals.Any(own => own.Soort == "mw" && own.ResourceId == id && Overlaps(own, item))))
        warnings.Add(new("dubbel", id, name, $"{name} is dubbel geboekt"));
    }
    foreach (var assignment in job.MaterieelInzetten ?? [])
    {
      var item = equipment.FirstOrDefault(candidate => candidate.Id == assignment.MaterieelId);
      var name = item?.Code ?? item?.Naam ?? "Materieel";
      var interval = ownIntervals.FirstOrDefault(item =>
        item.Soort == "mat" && item.ResourceId == assignment.MaterieelId);
      if (interval is not null &&
          FindAbsence(absences, "mat", assignment.MaterieelId, interval) is { } absence)
        warnings.Add(new("afwezig", assignment.MaterieelId, name,
          $"{name} is niet beschikbaar: {absence.Type}", absence.Id));
      if (item?.KeuringTot is { } inspection && inspection < date)
        warnings.Add(new("keuring", item.Id, name,
          $"{name}: keuring verlopen op {inspection:dd-MM-yyyy}"));
      if (otherIntervals.Any(interval => interval.Soort == "mat" &&
          interval.ResourceId == assignment.MaterieelId &&
          ownIntervals.Any(own => own.Soort == "mat" && own.ResourceId == assignment.MaterieelId &&
            Overlaps(own, interval))))
        warnings.Add(new("dubbel_materieel", assignment.MaterieelId, name,
          $"{name} is dubbel ingezet"));
    }
  }

  internal static (Guid Id, string Type)? FindAbsence(
    List<AbsenceRow> absences, string kind, Guid resourceId, AssignmentInterval interval)
  {
    foreach (var absence in absences)
    {
      var absenceResourceId = kind == "mw" ? absence.MedewerkerId : absence.MaterieelId;
      if (absence.Soort == kind && absenceResourceId == resourceId && (!interval.ZonderTijd || absence.HeleDag) &&
          TeamScheduleRules.Overlaps(interval.Datum, interval.Start, interval.Duur,
            absence.Van, absence.Tot, absence.HeleDag, absence.StartUur, absence.EindUur))
        return (absence.Id, absence.Type);
    }
    return null;
  }

  internal static List<AssignmentInterval> Intervals(PlanningBoardWorkOrderDto order)
  {
    var result = new List<AssignmentInterval>();
    foreach (var job in order.Klussen)
    {
      foreach (var assignment in job.Inzetten)
      {
        var id = assignment.MedewerkerId ?? assignment.InhuurmedewerkerId;
        if (!id.HasValue) continue;
        result.Add(JobInterval(job, order, assignment.Datum,
          assignment.StartTijd, assignment.EindTijd) with { Soort = "mw", ResourceId = id.Value });
      }
      foreach (var assignment in job.MaterieelInzetten ?? [])
        result.Add(JobInterval(job, order, assignment.Datum, null, null) with
        {
          Soort = "mat", ResourceId = assignment.MaterieelId,
          BedienerId = assignment.MedewerkerId ?? assignment.InhuurmedewerkerId
        });
    }
    return result;
  }

  internal static AssignmentInterval JobInterval(
    PlanningBoardJobDto job, PlanningBoardWorkOrderDto order, DateOnly date,
    TimeOnly? ownStart, TimeOnly? ownEnd, int? travelOutMinutes = null, int? travelBackMinutes = null)
  {
    var start = ownStart ?? job.StartTijd ?? order.StartOpLocatie ?? new TimeOnly(7, 0);
    var end = ownEnd ?? job.EindTijd ?? order.EindOpLocatie ?? new TimeOnly(16, 0);
    var endHours = end.ToTimeSpan().TotalHours;
    var startHours = start.ToTimeSpan().TotalHours;
    if (endHours <= startHours) endHours += 24;
    var travelOut = travelOutMinutes.HasValue
      ? travelOutMinutes.Value / 60m : (decimal)(job.ReisHeen?.TotalHours ?? 0);
    var travelBack = travelBackMinutes.HasValue
      ? travelBackMinutes.Value / 60m : (decimal)(job.ReisTerug?.TotalHours ?? 0);
    var departure = (decimal)startHours - travelOut;
    var intervalDate = date;
    if (departure < 0)
    {
      departure += 24;
      intervalDate = date.AddDays(-1);
    }
    return new("", Guid.Empty, intervalDate, departure,
      (decimal)(endHours - startHours) + travelOut + travelBack, order.Klant, job.Id, job.ZonderTijd);
  }

  internal static bool Overlaps(AssignmentInterval first, AssignmentInterval second)
  {
    // Klus zonder vaste tijd: geen tijdconflict. Materieel botst alleen als het die dag bij iemand anders staat.
    if (first.ZonderTijd || second.ZonderTijd)
      return first.Soort == "mat" && second.Soort == "mat" && first.Datum == second.Datum &&
        first.BedienerId is { } eerste && second.BedienerId is { } tweede && eerste != tweede;
    var firstStart = first.Datum.DayNumber * 24m + first.Start;
    var secondStart = second.Datum.DayNumber * 24m + second.Start;
    return firstStart < secondStart + second.Duur && secondStart < firstStart + first.Duur;
  }

  internal static string GetStatus(AssignmentInterval interval)
  {
    var zone = TimeZoneInfo.FindSystemTimeZoneById(
      OperatingSystem.IsWindows() ? "W. Europe Standard Time" : "Europe/Amsterdam");
    var start = AmsterdamTime(interval.Datum, interval.Start, zone);
    var end = start.AddHours((double)interval.Duur);
    var now = TeamScheduleRules.NetherlandsNow;
    // zonder vaste tijd blijft de klus de hele dag te wijzigen
    if (interval.ZonderTijd) return DateOnly.FromDateTime(now.DateTime) > interval.Datum ? "voorbij" : "gepland";
    return now >= end ? "voorbij" : now >= start ? "bezig" : "gepland";
  }

  private static DateTimeOffset AmsterdamTime(DateOnly date, decimal hour, TimeZoneInfo zone)
  {
    var minute = (int)Math.Round(hour * 60, MidpointRounding.AwayFromZero);
    var local = date.ToDateTime(TimeOnly.MinValue).AddMinutes(minute);
    return new DateTimeOffset(local, zone.GetUtcOffset(local));
  }
}
