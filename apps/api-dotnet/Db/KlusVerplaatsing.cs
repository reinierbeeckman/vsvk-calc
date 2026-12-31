using Microsoft.EntityFrameworkCore;
using Vsvk.Api.DTOs;
using Vsvk.Api.Services;
using Venster = Vsvk.Api.Db.PlanningKlusWindowRepository;

namespace Vsvk.Api.Db;

/// <summary>
/// Eén klus met zijn ploeg, materieel en werkbonnen naar een andere dag. Gedeeld door de knop "Gaat niet door…" en door
/// het werkopdrachtformulier (periode gewijzigd), zodat verplaatsen overal hetzelfde doet.
/// </summary>
internal static class KlusVerplaatsing
{
  /// <summary>Wie en wat op de nieuwe dag afwezig of al bezet is en dus niet mee kan.</summary>
  /// <param name="samen">Klussen die tegelijk meegaan (diensten op dezelfde dag); die tellen niet als bezet.</param>
  public static async Task<List<PlanningKlusMoveLossDto>> NietMeeAsync(
    VsvkDbContext context, PlanningBoardRepository board, PlanningBoardWorkOrderDto order, PlanningBoardJobDto job,
    DateOnly datum, IReadOnlyCollection<Guid> samen, CancellationToken cancellationToken)
  {
    var materieel = job.MaterieelInzetten ?? [];
    if (job.Inzetten.Count == 0 && materieel.Count == 0) return [];
    DateOnly van = datum.AddDays(-1), tot = datum.AddDays(1);
    var bezet = (await board.ListAsync(van, tot, cancellationToken)).SelectMany(Venster.Intervals)
      .Where(item => item.KlusId != job.Id && !samen.Contains(item.KlusId)).ToList();
    var mensen = job.Inzetten.Where(item => item.MedewerkerId.HasValue).Select(item => item.MedewerkerId!.Value).ToList();
    var stukken = materieel.Select(item => item.MaterieelId).ToList();
    var afwezig = await context.Afwezigheden.AsNoTracking()
      .Where(item => item.Van <= tot && item.Tot >= van &&
        ((item.MedewerkerId.HasValue && mensen.Contains(item.MedewerkerId.Value)) ||
         (item.MaterieelId.HasValue && stukken.Contains(item.MaterieelId.Value))))
      .Select(item => new Venster.AbsenceRow(item.Id, item.Soort, item.MedewerkerId, item.MaterieelId, item.Type,
        item.Van, item.Tot, item.HeleDag, item.StartUur, item.EindUur))
      .ToListAsync(cancellationToken);

    var nietMee = new List<PlanningKlusMoveLossDto>();
    foreach (var inzet in job.Inzetten)
    {
      if ((inzet.MedewerkerId ?? inzet.InhuurmedewerkerId) is not { } id) continue;
      var eigen = Venster.JobInterval(job, order, datum, inzet.StartTijd, inzet.EindTijd) with { Soort = "mw", ResourceId = id };
      var reden = Venster.FindAbsence(afwezig, "mw", id, eigen) is not null ? "is die dag afwezig"
        : bezet.Any(item => item.Soort == "mw" && item.ResourceId == id && Venster.Overlaps(eigen, item)) ? "is dan al ingepland" : null;
      if (reden is not null) nietMee.Add(new("mens", id, inzet.Medewerker ?? inzet.Inhuurmedewerker ?? "Medewerker", reden));
    }
    foreach (var stuk in materieel)
    {
      var eigen = Venster.JobInterval(job, order, datum, null, null) with
      {
        Soort = "mat", ResourceId = stuk.MaterieelId, BedienerId = stuk.MedewerkerId ?? stuk.InhuurmedewerkerId
      };
      var reden = Venster.FindAbsence(afwezig, "mat", stuk.MaterieelId, eigen) is not null ? "is die dag niet beschikbaar"
        : bezet.Any(item => item.Soort == "mat" && item.ResourceId == stuk.MaterieelId && Venster.Overlaps(eigen, item)) ? "is dan al in gebruik" : null;
      if (reden is not null) nietMee.Add(new("materieel", stuk.MaterieelId, stuk.Materieel ?? "Materieel", reden));
    }
    return nietMee;
  }

  /// <summary>Zet de klus op de nieuwe dag. Aanroepen binnen een transactie. Geeft het aantal vervallen werkbonnen.</summary>
  public static async Task<int> VerplaatsAsync(
    VsvkDbContext context, Guid jobId, DateOnly datum, List<PlanningKlusMoveLossDto> nietMee, CancellationToken cancellationToken)
  {
    var mensen = nietMee.Where(item => item.Soort == "mens").Select(item => (Guid?)item.Id).ToList();
    var stukken = nietMee.Where(item => item.Soort == "materieel").Select(item => item.Id).ToList();
    var vervallen = 0;
    if (mensen.Count > 0)
    {
      vervallen = await context.Werkbonnen
        .Where(slip => slip.Inzet.KlusId == jobId && slip.Inzet.Actief &&
          (mensen.Contains(slip.Inzet.MedewerkerId) || mensen.Contains(slip.Inzet.InhuurmedewerkerId)) &&
          (slip.Status == "aangemaakt" || slip.Status == "uitgereikt"))
        .ExecuteUpdateAsync(setters => setters
          .SetProperty(slip => slip.Status, "vervallen")
          .SetProperty(slip => slip.VervallenOp, DateTimeOffset.UtcNow)
          .SetProperty(slip => slip.Vervalreden, "Klus verplaatst, medewerker kon niet mee"), cancellationToken);
      await context.Inzetten.Where(item => item.KlusId == jobId && item.Actief &&
          (mensen.Contains(item.MedewerkerId) || mensen.Contains(item.InhuurmedewerkerId)))
        .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Actief, false), cancellationToken);
      // een stuk blijft op de klus staan zonder bediener die niet mee kan
      await context.MaterieelInzetten.Where(item => item.KlusId == jobId && mensen.Contains(item.MedewerkerId))
        .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.MedewerkerId, (Guid?)null), cancellationToken);
      await context.MaterieelInzetten.Where(item => item.KlusId == jobId && mensen.Contains(item.InhuurmedewerkerId))
        .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.InhuurmedewerkerId, (Guid?)null), cancellationToken);
    }
    if (stukken.Count > 0)
      await context.MaterieelInzetten.Where(item => item.KlusId == jobId && stukken.Contains(item.MaterieelId))
        .ExecuteDeleteAsync(cancellationToken);

    await context.Klussen.Where(item => item.Id == jobId).ExecuteUpdateAsync(setters => setters
      .SetProperty(item => item.Datum, datum)
      .SetProperty(item => item.StartDatum, datum).SetProperty(item => item.EindDatum, datum), cancellationToken);
    await context.Inzetten.Where(item => item.KlusId == jobId && item.Actief)
      .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Datum, datum), cancellationToken);
    await context.MaterieelInzetten.Where(item => item.KlusId == jobId)
      .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Datum, datum), cancellationToken);
    await context.Werkbonnen
      .Where(slip => slip.Inzet.KlusId == jobId && slip.Inzet.Actief && slip.Status == "uitgereikt")
      .ExecuteUpdateAsync(setters => setters.SetProperty(slip => slip.GewijzigdNaUitgifte, true), cancellationToken);
    return vervallen;
  }

  /// <summary>
  /// Werkt de periode en vrije dagen van de werkopdracht bij nadat een klus van <paramref name="oud"/> naar
  /// <paramref name="nieuw"/> gaat: de lege oude dag valt weg (anders maakt het formulier daar later weer een lege klus).
  /// </summary>
  public static async Task WerkBijAsync(
    VsvkDbContext context, Werkopdracht order, Guid jobId, DateOnly oud, DateOnly nieuw, CancellationToken cancellationToken)
  {
    if (nieuw < order.StartDatum) order.StartDatum = nieuw;
    if (nieuw > order.EindDatum) order.EindDatum = nieuw;
    if (oud == nieuw) return;
    // Op de nieuwe dag wordt nu gewerkt: dan is het geen vrije dag meer, anders vervalt de klus bij de volgende keer opslaan.
    await context.WerkopdrachtVrijeDagen.Where(item => item.WerkopdrachtId == order.Id && item.Datum == nieuw)
      .ExecuteDeleteAsync(cancellationToken);
    var werkdagen = (await context.Klussen.AsNoTracking()
        .Where(item => item.WerkopdrachtId == order.Id && item.Id != jobId && !item.Verwijderd && item.Datum != null)
        .Select(item => item.Datum!.Value).ToListAsync(cancellationToken)).ToHashSet();
    werkdagen.Add(nieuw);
    var vrij = (await context.WerkopdrachtVrijeDagen.AsNoTracking()
      .Where(item => item.WerkopdrachtId == order.Id).Select(item => item.Datum).ToListAsync(cancellationToken)).ToHashSet();
    void MaakVrij(DateOnly dag)
    {
      if (!werkdagen.Contains(dag) && vrij.Add(dag))
        context.WerkopdrachtVrijeDagen.Add(new WerkopdrachtVrijeDag { WerkopdrachtId = order.Id, Datum = dag });
    }
    if (!werkdagen.Contains(oud))
    {
      if (oud == order.StartDatum) order.StartDatum = werkdagen.Min();
      else if (oud == order.EindDatum) order.EindDatum = werkdagen.Max();
      else MaakVrij(oud);
    }
    // Bewust naar een weekenddag verplaatst: weekend overslaan gaat uit en de overige weekenddagen zonder klus worden vrije
    // dagen (zoals "Morgen ook" op het planbord), anders vervalt deze klus bij de volgende keer opslaan van de werkopdracht.
    if (order.WeekendOverslaan && nieuw.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday)
    {
      order.WeekendOverslaan = false;
      for (var dag = order.StartDatum; dag <= order.EindDatum; dag = dag.AddDays(1))
        if (dag.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) MaakVrij(dag);
    }
  }

  /// <summary>Is de klus op deze dag nog niet begonnen (vertrek in de toekomst)?</summary>
  public static bool NogTeDoen(PlanningBoardWorkOrderDto order, PlanningBoardJobDto job, DateOnly datum) =>
    Venster.GetStatus(Venster.JobInterval(job, order, datum, null, null)) == "gepland";
}
