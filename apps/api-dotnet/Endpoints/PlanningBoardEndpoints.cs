using System.ComponentModel.DataAnnotations;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;
using Vsvk.Api.Services;
using Vsvk.Api.Auth;
using System.Security.Claims;

namespace Vsvk.Api.Endpoints;

public static class PlanningBoardEndpoints
{
  private static readonly HashSet<string> SlipStatuses =
    new(["niet_geprint", "aangemaakt", "uitgereikt", "retour", "verwerkt", "vervallen", "binnen"], StringComparer.Ordinal);

  public static WebApplication MapPlanningBoardEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning").RequireAuthorization("planning-lijsten");

    group.MapGet("/planbord/werkopdrachten", async (
      DateOnly van, DateOnly tot, string? zoom, Guid? vestigingId, bool? alleVestigingen, ClaimsPrincipal user,
      VsvkDbContext context, PlanningTimelineService timeline, CancellationToken cancellationToken) =>
    {
      if (tot < van || tot.DayNumber - van.DayNumber > 62) return Results.BadRequest("Kies een periode van maximaal 63 dagen.");
      zoom = zoom is "dag" or "maand" ? zoom : "week";
      // vestigingkeuze in de header: iedereen kan een vestiging bekijken (het planbord toont alle opdrachten al);
      // zonder keuze geldt de eigen vestiging (of alles voor wie alle vestigingen mag zien)
      Guid? branchId = vestigingId;
      if (branchId is null && alleVestigingen != true && !VsvkRoles.HasOrganizationWideAccess(user))
      {
        var branch = VsvkRoles.GetVestiging(user);
        if (string.IsNullOrWhiteSpace(branch)) return Results.Forbid();
        branchId = Guid.TryParse(branch, out var id) ? id
          : await context.Vestigingen.AsNoTracking().Where(item => item.Naam == branch)
            .Select(item => item.Id).SingleOrDefaultAsync(cancellationToken);
        if (branchId == Guid.Empty) return Results.Forbid();
      }
      return Results.Ok(await timeline.GetAsync(van, tot, zoom!, branchId, cancellationToken));
    }).WithSummary("Daggezondheid-viewmodel voor werkopdrachten ophalen")
      .Produces<TimelineViewModel>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/planbord", async (
      DateOnly from, DateOnly to, PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      if (to < from || to.DayNumber - from.DayNumber > 62) return Results.BadRequest("Kies een periode van maximaal 63 dagen.");
      return Results.Ok(await repository.ListAsync(from, to, cancellationToken));
    }).WithSummary("Werkopdrachten voor de planbordperiode ophalen")
      .Produces<List<PlanningBoardWorkOrderDto>>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/planbord/werkvoorraad", async (ClaimsPrincipal user, VsvkDbContext db, PlanningBoardRepository repository,
      HttpContext http, CancellationToken cancellationToken) =>
    {
      Guid? branchId = null;
      if (!VsvkRoles.HasOrganizationWideAccess(user))
      {
        branchId = await ResolveBranchIdAsync(user, db, cancellationToken);
        if (branchId is null) return Results.Forbid();
      }
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.WerkvoorraadAsync(branchId, cancellationToken));
    }).WithSummary("Werkvoorraad (opdrachten zonder datum) met behoefte, voor de lade Voorraad")
      .Produces<List<PlanningStockOrderDto>>(200).Produces(401).Produces(403);

    group.MapGet("/overzicht/signalen", async (
      DateOnly van, DateOnly tot, Guid? vestigingId, bool? alleVestigingen, ClaimsPrincipal user, VsvkDbContext db, HttpContext http, CancellationToken cancellationToken) =>
    {
      if (tot < van || tot.DayNumber - van.DayNumber > 62) return Results.BadRequest("Kies een periode van maximaal 63 dagen.");
      Guid? branchId = vestigingId; // vestigingkeuze in de header (bekijken); 'Alle vestigingen' = geen filter
      if (branchId is null && alleVestigingen != true && !VsvkRoles.HasOrganizationWideAccess(user))
      {
        var branch = VsvkRoles.GetVestiging(user);
        if (string.IsNullOrWhiteSpace(branch)) return Results.Forbid();
        branchId = Guid.TryParse(branch, out var parsed) ? parsed
          : await db.Vestigingen.AsNoTracking().Where(item => item.Naam == branch).Select(item => item.Id).SingleOrDefaultAsync(cancellationToken);
        if (branchId == Guid.Empty) return Results.Forbid();
      }
      var orders = db.Werkopdrachten.AsNoTracking().Where(order => !order.Geannuleerd && (branchId == null || order.VestigingId == branchId));
      var stock = await orders.Where(order => order.Voorraad)
        .OrderBy(order => order.UiterlijkKlaar == null).ThenBy(order => order.UiterlijkKlaar).ThenBy(order => order.Nummer)
        .Select(order => new PlanningOverviewStockDto(order.Id, order.Nummer, order.Klant.Bedrijfsnaam,
          order.KorteWerkomschrijving ?? order.Omschrijving, order.UiterlijkKlaar, order.GeschatteUren, order.Prioriteit))
        .ToListAsync(cancellationToken);
      var info = await orders.Where(order => !order.Voorraad && order.StartDatum <= tot && order.EindDatum >= van)
        .Select(order => new
        {
          order.Id, order.Nummer, Klant = order.Klant.Bedrijfsnaam, order.KlantId,
          Kop = order.KorteWerkomschrijving ?? order.Omschrijving, order.StartDatum,
          GeenBesteller = order.BestellerId == null && (order.BestellerNaam == null || order.BestellerNaam == ""),
          AdresOnvolledig = order.Klant.Straat == null || order.Klant.Straat == "" || order.Klant.Postcode == null
            || order.Klant.Postcode == "" || order.Klant.Plaats == null || order.Klant.Plaats == ""
        })
        .Where(item => item.GeenBesteller || item.AdresOnvolledig)
        .OrderBy(item => item.StartDatum).ThenBy(item => item.Nummer)
        .ToListAsync(cancellationToken);
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(new PlanningOverviewSignalsDto(stock, info.Select(item => new PlanningOverviewInfoDto(
        item.Id, item.Nummer, item.Klant, item.KlantId, item.Kop, item.StartDatum, item.GeenBesteller, item.AdresOnvolledig)).ToList()));
    }).WithSummary("Werkvoorraad en ontbrekende gegevens voor het overzicht")
      .Produces<PlanningOverviewSignalsDto>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/planbord/beschikbaarheid", async (
      DateOnly from, DateOnly to, ClaimsPrincipal user, VsvkDbContext db, PlanningInstellingenRepository instellingen, HttpContext http,
      CancellationToken cancellationToken) =>
    {
      if (to < from || to.DayNumber - from.DayNumber > 62) return Results.BadRequest("Kies een periode van maximaal 63 dagen.");
      var zicht = TeamZicht.Van(user);
      var absences = (await db.Afwezigheden.AsNoTracking()
        .Where(item => item.Van <= to && item.Tot >= from && (item.MedewerkerId != null || item.InhuurmedewerkerId != null || item.MaterieelId != null))
        .OrderBy(item => item.Van)
        .Select(item => new { Inhuur = item.Inhuurmedewerker != null && item.Inhuurmedewerker.ContractType != InhuurContract.Loondienst,
          Dto = new PlanningBoardAbsenceDto(item.Id, item.MaterieelId != null ? "mat" : "mw",
          item.MaterieelId ?? item.MedewerkerId ?? item.InhuurmedewerkerId!.Value, item.Type, item.Van, item.Tot, item.HeleDag,
          item.StartUur, item.EindUur, item.Opmerking) })
        .ToListAsync(cancellationToken))
        // het planbord moet weten dát iemand er niet is; de reden alleen voor wie die mag zien
        .Select(item => zicht.RedenZichtbaar(item.Dto.Soort, item.Inhuur) ? item.Dto
          : item.Dto with { Type = TeamZicht.Verborgen, Opmerking = null }).ToList();
      var equipment = await db.MaterieelItems.AsNoTracking().Where(item => item.IsActive)
        .Select(item => new PlanningBoardEquipmentInfoDto(item.Id, item.Kenteken, item.Serienummer, item.Merk,
          item.KeuringGeldigTot, item.Standplaats == null ? null : item.Standplaats.Naam,
          db.MaterieelTariefKoppelingen.Where(link => link.MaterieelId == item.Id && link.Standaard && link.Tarief.Actief)
            .Select(link => new PlanningBoardEquipmentRateDto(link.Tarief.Omschrijving, link.Tarief.Eenheid, link.Tarief.Prijs))
            .FirstOrDefault(), item.Zoeknaam))
        .ToListAsync(cancellationToken);
      http.Response.Headers.CacheControl = "private, no-store";
      var vrijSlepen = await instellingen.VrijSlepenAsync(cancellationToken);
      return Results.Ok(new PlanningBoardAvailabilityDto(absences, equipment, vrijSlepen));
    }).WithSummary("Afwezigheid en materieelgegevens voor het planbord")
      .Produces<PlanningBoardAvailabilityDto>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/planbord/klussen/{id:guid}/venster", async (
      Guid id, ClaimsPrincipal user, HttpContext http, VsvkDbContext db,
      PlanningKlusWindowRepository repository, CancellationToken cancellationToken) =>
    {
      repository.AfwezigheidRedenZichtbaar = TeamZicht.Van(user).RedenEigen;
      var window = await repository.GetAsync(id, VsvkRoles.CanEditWorkOrders(user), cancellationToken);
      if (window is null) return Results.NotFound();
      if (!VsvkRoles.HasOrganizationWideAccess(user))
      {
        var branchId = await ResolveBranchIdAsync(user, db, cancellationToken);
        if (branchId is null || window.Werkopdracht.VestigingId != branchId) return Results.Forbid();
      }
      SetHeaders(http, window.ETag);
      return Results.Ok(window);
    }).WithSummary("Klusvenster met planning, behoeften en waarschuwingen ophalen")
      .Produces<PlanningKlusWindowDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("/planbord/klussen/{id:guid}/venster/herbereken", async (
      Guid id, PlanningKlusWindowDraftDto draft, ClaimsPrincipal user, VsvkDbContext db,
      PlanningKlusWindowRepository repository, CancellationToken cancellationToken) =>
    {
      if (draft.Datum <= DateOnly.MinValue || draft.Datum >= DateOnly.MaxValue ||
          draft.ReisHeenMinuten is < 0 or > 600 || draft.ReisTerugMinuten is < 0 or > 600 ||
          draft.Medewerkers is null || draft.Materieel is null ||
          draft.Medewerkers.Any(item => item is null ||
            item.MedewerkerId.HasValue == item.InhuurmedewerkerId.HasValue) ||
          draft.Materieel.Any(item => item is null || item.MaterieelId == Guid.Empty))
        return Results.BadRequest("Controleer datum, tijden, reistijd en inzet.");
      repository.AfwezigheidRedenZichtbaar = TeamZicht.Van(user).RedenEigen;
      var window = await repository.GetAsync(id, VsvkRoles.CanEditWorkOrders(user), cancellationToken);
      if (window is null) return Results.NotFound();
      if (!VsvkRoles.HasOrganizationWideAccess(user))
      {
        var branchId = await ResolveBranchIdAsync(user, db, cancellationToken);
        if (branchId is null || window.Werkopdracht.VestigingId != branchId) return Results.Forbid();
      }
      var warnings = await repository.RecalculateAsync(id, draft, cancellationToken);
      return warnings is null ? Results.NotFound() : Results.Ok(warnings);
    }).WithSummary("Waarschuwingen voor een niet-opgeslagen klusconcept berekenen")
      .Produces<List<PlanningKlusWindowWarningDto>>(200).Produces(400).Produces(401).Produces(403).Produces(404);

    group.MapPut("/planbord/klussen/{id:guid}", async (
      Guid id, PlanningKlusWindowWriteDto request, ClaimsPrincipal user, HttpContext http,
      VsvkDbContext db, PlanningKlusWindowRepository repository, CancellationToken cancellationToken) =>
    {
      var precondition = IfMatchParser.Parse(
        http.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (!ValidKlusWindowWrite(request))
        return Results.BadRequest("Controleer datum, tijden, materiaal, inhuur en inzet.");
      repository.AfwezigheidRedenZichtbaar = TeamZicht.Van(user).RedenEigen;
      var current = await repository.GetAsync(id, true, cancellationToken);
      if (current is null) return Results.NotFound();
      if (!VsvkRoles.HasOrganizationWideAccess(user))
      {
        var branchId = await ResolveBranchIdAsync(user, db, cancellationToken);
        if (branchId is null || current.Werkopdracht.VestigingId != branchId) return Results.Forbid();
      }
      if (current.Version != precondition.Version)
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      if (current.Status == "voorbij")
        return Results.Conflict("Deze klus is voorbij en kan niet meer worden gewijzigd.");
      if (current.Status == "bezig" &&
          (request.Datum != current.DatumOpLocatie ||
           request.StartOpLocatie != current.Klus.StartTijd ||
           request.ReisHeenMinuten != (int)(current.Klus.ReisHeen?.TotalMinutes ?? 0)))
        return Results.Conflict("De datum, starttijd en reistijd heen liggen vast omdat de klus al is begonnen.");
      if (request.Tarief is { } rate &&
          rate.StandaardTariefId.HasValue == rate.KlantTariefId.HasValue)
        return Results.BadRequest("Kies precies één tarief.");
      if (request.Materieel.Any(item => item.MedewerkerId.HasValue &&
          !request.Medewerkers.Any(person => person.MedewerkerId == item.MedewerkerId)))
        return Results.UnprocessableEntity("Een bediener moet op deze klus staan.");
      var peopleNeeded = current.Klus.Behoeften?.Where(item => item.Soort == "mens").Sum(item => item.Aantal)
        ?? current.Klus.BenodigdeMedewerkers;
      var currentlyAssigned = current.Klus.Inzetten.Count(item =>
        item.MedewerkerId.HasValue || item.InhuurmedewerkerId.HasValue);
      if (currentlyAssigned >= peopleNeeded && request.Medewerkers.Count > currentlyAssigned)
        return Results.Conflict($"Deze klus is vol ({currentlyAssigned}/{peopleNeeded} mensen). Pas het aantal mensen aan in {current.Werkopdracht.Nummer}.");
      var end = request.EindOpLocatie ?? current.Klus.EindTijd ?? new TimeOnly(16, 0);
      var start = request.StartOpLocatie ?? current.Klus.StartTijd ?? new TimeOnly(7, 0);
      var endDate = request.Datum.AddDays(end <= start ? 1 : 0);
      var endLocal = endDate.ToDateTime(end);
      var zone = TimeZoneInfo.FindSystemTimeZoneById(
        OperatingSystem.IsWindows() ? "W. Europe Standard Time" : "Europe/Amsterdam");
      var endInstant = new DateTimeOffset(endLocal, zone.GetUtcOffset(endLocal));
      if (current.Status == "bezig" && endInstant <= TeamScheduleRules.NetherlandsNow)
        return Results.Conflict("De eindtijd kan niet in het verleden liggen.");
      var departureMinutes = start.Hour * 60 + start.Minute - request.ReisHeenMinuten;
      var departureDate = request.Datum.AddDays(departureMinutes < 0 ? -1 : 0);
      var departureTime = TimeOnly.MinValue.AddMinutes((departureMinutes % 1440 + 1440) % 1440);
      var departureLocal = departureDate.ToDateTime(departureTime);
      var departureInstant = new DateTimeOffset(departureLocal, zone.GetUtcOffset(departureLocal));
      // zonder vaste tijd telt alleen de dag: vandaag plannen mag de hele dag
      if (current.Klus.ZonderTijd && !current.Werkopdracht.Achteraf && request.Datum < TeamScheduleRules.NetherlandsToday)
        return Results.Conflict("Plannen in het verleden kan niet. Kies vandaag of een latere dag.");
      if (current.Status == "gepland" && !current.Klus.ZonderTijd && !current.Werkopdracht.Achteraf && departureInstant <= TeamScheduleRules.NetherlandsNow)
        return Results.Conflict($"Plannen in het verleden kan niet. Kies een tijd na {TeamScheduleRules.NetherlandsNow:HH:mm}.");

      var result = await repository.SaveAsync(id, precondition.Version!.Value, request, cancellationToken);
      if (result.Status == PlanningBoardSaveStatus.NotFound) return Results.NotFound();
      if (result.Status == PlanningBoardSaveStatus.Conflict)
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      if (result.Status == PlanningBoardSaveStatus.Invalid)
        return Results.BadRequest("Een gekozen referentie bestaat niet meer of de klus is gewijzigd.");
      SetHeaders(http, result.Window!.ETag);
      return Results.Ok(result.Window);
    }).RequireAuthorization("planning-bord-muteer")
      .WithSummary("Eén klus atomair opslaan met If-Match, zonder andere klussen te vervangen")
      .Produces<PlanningKlusWindowDto>(200).Produces(400).Produces(401).Produces(403)
      .Produces(404).Produces(409).Produces(412).Produces(428).Produces(422);

    group.MapPost("/planbord/klussen/{id:guid}/verplaatsen", async (
      Guid id, PlanningKlusMoveWriteDto request, ClaimsPrincipal user, HttpContext http, VsvkDbContext db,
      PlanningKlusWindowRepository repository, CancellationToken cancellationToken) =>
    {
      var precondition = IfMatchParser.Parse(
        http.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (request.Datum.Year is < 2000 or > 2200) return Results.BadRequest("Kies een geldige datum.");
      var current = await repository.GetAsync(id, true, cancellationToken);
      if (current is null) return Results.NotFound();
      if (!VsvkRoles.HasOrganizationWideAccess(user))
      {
        var branchId = await ResolveBranchIdAsync(user, db, cancellationToken);
        if (branchId is null || current.Werkopdracht.VestigingId != branchId) return Results.Forbid();
      }
      if (current.Version != precondition.Version)
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      if (current.Status != "gepland")
        return Results.Conflict("Deze dag is al begonnen of voorbij en kan niet meer worden verplaatst.");
      if (request.Datum == current.DatumOpLocatie)
        return Results.Conflict("De klus staat al op deze dag. Kies een andere dag.");
      if (!KlusVerplaatsing.NogTeDoen(current.Werkopdracht, current.Klus, request.Datum))
        return Results.Conflict("Plannen in het verleden kan niet. Kies een latere dag.");
      if (!current.Werkopdracht.MeerdereDiensten && current.Werkopdracht.Klussen.Any(item =>
            item.Id != id && (item.Datum ?? item.StartDatum) == request.Datum))
        return Results.Conflict("Deze opdracht staat die dag al gepland. Kies een andere dag.");

      var result = await repository.MoveAsync(id, precondition.Version!.Value, request.Datum, request.Proef, cancellationToken);
      if (result.Status == PlanningBoardSaveStatus.NotFound) return Results.NotFound();
      if (result.Status == PlanningBoardSaveStatus.Conflict)
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      SetHeaders(http, StrongEtag.Format(result.Version!.Value));
      return Results.Ok(result);
    }).RequireAuthorization("planning-bord-muteer")
      .WithSummary("Klus met ploeg, materieel en werkbonnen naar een andere dag, of als proef tonen wat niet mee kan")
      .Produces<PlanningKlusMoveResult>(200).Produces(400).Produces(401).Produces(403)
      .Produces(404).Produces(409).Produces(412).Produces(428);

    group.MapDelete("/planbord/klussen/{id:guid}", async (
      Guid id, ClaimsPrincipal user, HttpContext http, VsvkDbContext db,
      PlanningKlusWindowRepository repository, CancellationToken cancellationToken) =>
    {
      var precondition = IfMatchParser.Parse(
        http.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      repository.AfwezigheidRedenZichtbaar = TeamZicht.Van(user).RedenEigen;
      var current = await repository.GetAsync(id, true, cancellationToken);
      if (current is null) return Results.NotFound();
      if (!VsvkRoles.HasOrganizationWideAccess(user))
      {
        var branchId = await ResolveBranchIdAsync(user, db, cancellationToken);
        if (branchId is null || current.Werkopdracht.VestigingId != branchId) return Results.Forbid();
      }
      if (current.Status != "gepland")
        return Results.Conflict("Alleen een geplande klus kan worden verwijderd.");

      var result = await repository.DeleteAsync(id, precondition.Version!.Value, cancellationToken);
      if (result.Status == PlanningBoardSaveStatus.NotFound) return Results.NotFound();
      if (result.Status == PlanningBoardSaveStatus.Conflict)
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      SetHeaders(http, StrongEtag.Format(result.Version!.Value));
      return Results.Ok(result);
    }).RequireAuthorization("planning-bord-muteer")
      .WithSummary("Klus verwijderen met If-Match, met behoud van werkbonhistorie")
      .Produces<PlanningKlusWindowDeleteResult>(200).Produces(400).Produces(401).Produces(403)
      .Produces(404).Produces(412).Produces(428);

    group.MapGet("/planbord/referenties", async (
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
      Results.Ok(await repository.GetReferencesAsync(cancellationToken)))
      .WithSummary("Referenties voor het planbord ophalen")
      .Produces<PlanningBoardReferencesDto>(200).Produces(401).Produces(403);

    group.MapGet("/werkbonnen", async (
      Guid? vestigingId, bool? alleVestigingen, ClaimsPrincipal user, VsvkDbContext db, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasRequiredVestigingScope(user)) return Results.Forbid();
      // vestigingkeuze in de header: die vestiging bekijken, of alle vestigingen; zonder keuze de eigen vestiging (of alles voor directie)
      var gekozen = vestigingId;
      var branch = gekozen != null || alleVestigingen == true || VsvkRoles.HasOrganizationWideAccess(user)
        ? null : VsvkRoles.GetVestiging(user);
      var rijen = await db.Werkbonnen.AsNoTracking()
        .Where(slip => branch == null || slip.Inzet.Klus.Werkopdracht.Vestiging!.Naam == branch)
        .Where(slip => gekozen == null || slip.Inzet.Klus.Werkopdracht.VestigingId == gekozen)
        .OrderByDescending(slip => slip.Inzet.Datum).ThenByDescending(slip => slip.Nummer)
        .Select(slip => new { InzetId = slip.InzetId, Behoefte = slip.Inzet.Behoefte, Dto = new PlanningWorkSlipListDto(
          slip.Id, slip.Nummer, slip.Status, slip.GewijzigdNaUitgifte,
          slip.Inzet.Datum, slip.Inzet.StartTijd, slip.Inzet.EindTijd,
          slip.Medewerker != null
            ? slip.Medewerker.DisplayName ?? "Onbekende medewerker"
            : slip.Inhuurmedewerker != null
              ? slip.Inhuurmedewerker.Naam
              : slip.Inzet.Medewerker != null
                ? slip.Inzet.Medewerker.DisplayName ?? "Onbekende medewerker"
                : slip.Inzet.Inhuurmedewerker != null
                  ? slip.Inzet.Inhuurmedewerker.Naam : "Onbekende medewerker",
          slip.Medewerker != null
            ? slip.Medewerker.JobTitle ?? ""
            : slip.Inhuurmedewerker != null
              ? slip.Inhuurmedewerker.Functie ?? ""
              : slip.Inzet.Medewerker != null
                ? slip.Inzet.Medewerker.JobTitle ?? ""
                : slip.Inzet.Inhuurmedewerker != null
                  ? slip.Inzet.Inhuurmedewerker.Functie ?? "" : "",
          slip.Inzet.Klus.WerkopdrachtId, slip.Inzet.Klus.Werkopdracht.Nummer,
          slip.Inzet.Klus.Werkopdracht.Klant.Bedrijfsnaam,
          slip.Inzet.Klus.Werkopdracht.KorteWerkomschrijving
            ?? slip.Inzet.Klus.Werkopdracht.Omschrijving,
          slip.UitgereiktOp, slip.BinnenOp, null, null, slip.Inzet.Klus.ZonderTijd) })
        .ToListAsync(cancellationToken);
      // Functie van de plek in Wie & wat nodig (de rol in de behoeftesleutel) en de code daarvan uit Lijsten › Arbeid.
      // Op de werkbon komt alleen de code; de administratie gebruikt de functie als standaard bij het digitaliseren.
      var functies = await db.PlanningFuncties.AsNoTracking().Select(item => new { item.Id, item.Naam, item.Code })
        .ToListAsync(cancellationToken);
      var perNaam = functies.GroupBy(item => item.Naam.Trim().ToLowerInvariant())
        .ToDictionary(group => group.Key, group => group.OrderBy(item => item.Id).First());
      // Geen bewust gekozen plek (bijv. direct op de klus gesleept): dan de plek in Wie & wat nodig die het planbord
      // hem geeft (zelfde volgorde: eerst passende functie, dan de eerste open plek).
      var plekRol = await PlekRollenAsync(db, rijen.Select(rij => rij.InzetId).ToList(), cancellationToken);
      var slips = rijen.Select(rij =>
      {
        var rol = RolUitBehoefte(rij.Behoefte) ?? plekRol.GetValueOrDefault(rij.InzetId);
        return rol is not null && perNaam.TryGetValue(rol, out var functie)
          ? rij.Dto with { FunctieId = functie.Id, FunctieCode = string.IsNullOrWhiteSpace(functie.Code) ? null : functie.Code.Trim() }
          : rij.Dto;
      }).ToList();
      return Results.Ok(slips);
    }).WithSummary("Werkbonnen met werkopdracht- en personeelscontext ophalen")
      .Produces<List<PlanningWorkSlipListDto>>(200).Produces(401).Produces(403);

    group.MapGet("/vestigingen", async (VsvkDbContext db, CancellationToken cancellationToken) =>
      Results.Ok(await db.Vestigingen.AsNoTracking().OrderBy(item => item.Naam)
        .Select(item => new PlanningBoardLookupDto(item.Id, item.Naam)).ToListAsync(cancellationToken)))
      .WithSummary("Vestigingen voor de vestigingkeuze in de header")
      .Produces<List<PlanningBoardLookupDto>>(200).Produces(401).Produces(403);

    group.MapGet("/werkopdrachten/form-referenties", async (
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
      Results.Ok(await repository.GetFormReferencesAsync(cancellationToken)))
      .WithSummary("Referenties voor nieuw werkopdrachtformulier ophalen")
      .Produces<PlanningWorkOrderFormReferencesDto>(200).Produces(401).Produces(403);

    group.MapGet("/klanten/{id:int}/recente-werkopdrachten", async (
      int id, VsvkDbContext db, CancellationToken cancellationToken) =>
      Results.Ok(await db.Werkopdrachten.AsNoTracking()
        .Where(item => item.KlantId == id && !item.Geannuleerd)
        .OrderByDescending(item => item.StartDatum).ThenByDescending(item => item.Nummer).Take(4)
        .Select(item => new PlanningRecentWorkOrderDto(
          item.Id, item.Nummer, item.Omschrijving, item.KorteWerkomschrijving, item.Werkadres,
          item.WerkPlaats, item.WerkPostcode, item.StartOpLocatie, item.EindOpLocatie,
          item.Klussen.Select(job => job.BenodigdeMedewerkers).Max(),
          item.Klussen.SelectMany(job => job.Behoeften)
            .Where(need => need.Soort == "mens").Select(need => new PlanningJobNeedDto(
              need.Aantal, need.Rol, need.Skill, null, false, null, "mens", null, null, null)).ToList(),
          item.Klussen.SelectMany(job => job.Behoeften)
            .Where(need => need.Soort == "materieel").Select(need => new PlanningJobNeedDto(
              need.Aantal, need.Rol, need.Skill, need.MaterieelId, need.LosseVerhuur, need.MaterieelGroepId, "materieel",
              need.MaterieelCategorieId, null, null)).ToList()))
        .ToListAsync(cancellationToken)))
      .WithSummary("Laatste vier werkopdrachten van klant voor snel starten ophalen")
      .Produces<List<PlanningRecentWorkOrderDto>>(200).Produces(401).Produces(403);

    group.MapPost("/werkopdrachten/drukte", async (
      PlanningWorkOrderCapacityRequest request, HttpContext context, VsvkDbContext db, CancellationToken cancellationToken) =>
    {
      // Drukte per vestiging: de vestiging van de werkopdracht; wie niet organisatiebreed werkt altijd de eigen vestiging.
      // Zonder vestiging (directie zonder keuze) telt alles.
      var branch = request.VestigingId;
      if (!VsvkRoles.HasOrganizationWideAccess(context.User))
      {
        branch = await ResolveBranchIdAsync(context.User, db, cancellationToken);
        if (branch is null) return Results.Forbid();
      }
      if (request.Tot < request.Van || request.Tot.DayNumber - request.Van.DayNumber > 366)
        return Results.BadRequest("Ongeldige capaciteitperiode.");
      var skipped = request.VrijeDagen.Select(DateOnly.Parse).ToHashSet();
      var days = Enumerable.Range(0, request.Tot.DayNumber - request.Van.DayNumber + 1)
        .Select(offset => request.Van.AddDays(offset))
        .Where(day => !skipped.Contains(day)).ToList();
      var peopleResults = new List<PlanningCapacityItemDto>();
      foreach (var grouped in (request.Mensen ?? []).GroupBy(item => item.Rol ?? "Elke functie"))
      {
        var available = await db.UserInformation.AsNoTracking()
          .CountAsync(employee => employee.IsActive && (branch == null || employee.VestigingId == branch) &&
            (grouped.Key == "Elke functie" || employee.JobTitle == grouped.Key), cancellationToken);
        var requestedNow = grouped.Sum(item => item.Aantal);
        var worst = 0;
        DateOnly? worstDay = null;
        foreach (var day in days)
        {
          var requestedOther = await db.Klussen.AsNoTracking()
            .Where(job => job.Datum == day && !job.Werkopdracht.Geannuleerd && !job.Werkopdracht.Voorraad && !job.Verwijderd &&
              job.WerkopdrachtId != request.WerkopdrachtId &&
              (branch == null || job.Werkopdracht.VestigingId == branch) &&
              job.Behoeften.Any(need => grouped.Key == "Elke functie" || need.Rol == grouped.Key))
            .Select(job => job.Behoeften.Where(need => grouped.Key == "Elke functie" || need.Rol == grouped.Key)
              .Sum(need => need.Aantal)).SumAsync(cancellationToken);
          var total = requestedOther + requestedNow;
          if (total > worst) { worst = total; worstDay = day; }
        }
        var label = worst > available ? "Overvraagd" : available == 0 || worst == 0
          ? (available == 0 ? "Vol" : "Rustig") : worst >= available ? "Vol" : worst >= .7m * available ? "Druk" : "Rustig";
        peopleResults.Add(new(grouped.Key, worst, available, label, worstDay));
      }
      // Materieel per categorie: per werkdag de vrije machines in de categorie (actief, keuring geldig, niet de hele
      // dag afwezig) tegenover wat andere opdrachten die dag al vragen plus deze opdracht. De krapste dag telt.
      var materialResults = new List<PlanningCapacityItemDto>();
      foreach (var grouped in (request.Materieel ?? []).GroupBy(item => item.Type ?? "Materieel"))
      {
        var categoryId = grouped.Select(item => item.MaterieelCategorieId).FirstOrDefault(item => item.HasValue);
        var requestedNow = grouped.Sum(item => item.Aantal);
        if (categoryId is not { } category)
        {
          materialResults.Add(new(grouped.Key, requestedNow, 0, requestedNow > 0 ? "Overvraagd" : "Rustig", null));
          continue;
        }
        var machines = await db.MaterieelItems.AsNoTracking()
          .Where(item => item.IsActive && item.MaterieelCategorieId == category && (branch == null || item.StandplaatsId == branch))
          .Select(item => new { item.Id, item.KeuringGeldigTot }).ToListAsync(cancellationToken);
        var machineIds = machines.Select(item => item.Id).ToList();
        var firstDay = days.Count > 0 ? days[0] : request.Van;
        var lastDay = days.Count > 0 ? days[^1] : request.Tot;
        var absences = await db.Afwezigheden.AsNoTracking()
          .Where(item => item.Soort == "mat" && item.HeleDag && item.MaterieelId.HasValue &&
            machineIds.Contains(item.MaterieelId.Value) && item.Van <= lastDay && item.Tot >= firstDay)
          .Select(item => new { MaterieelId = item.MaterieelId!.Value, item.Van, item.Tot }).ToListAsync(cancellationToken);
        var requestedByDay = await db.Klussen.AsNoTracking()
          .Where(job => job.Datum >= firstDay && job.Datum <= lastDay && !job.Werkopdracht.Geannuleerd && !job.Werkopdracht.Voorraad && !job.Verwijderd &&
            job.WerkopdrachtId != request.WerkopdrachtId &&
            (branch == null || job.Werkopdracht.VestigingId == branch))
          .SelectMany(job => job.Behoeften
            .Where(need => need.Soort == "materieel" && need.MaterieelCategorieId == category)
            .Select(need => new { job.Datum, need.Aantal }))
          .GroupBy(item => item.Datum).Select(item => new { Datum = item.Key, Aantal = item.Sum(x => x.Aantal) })
          .ToDictionaryAsync(item => item.Datum, item => item.Aantal, cancellationToken);
        int? worstOver = null;
        var worstRequested = requestedNow;
        var worstAvailable = machines.Count;
        DateOnly? worstDay = null;
        foreach (var day in days)
        {
          var free = machines.Count(machine =>
            (!machine.KeuringGeldigTot.HasValue || machine.KeuringGeldigTot.Value >= day) &&
            !absences.Any(absence => absence.MaterieelId == machine.Id && absence.Van <= day && absence.Tot >= day));
          var requested = (requestedByDay.TryGetValue(day, out var other) ? other : 0) + requestedNow;
          if (worstOver is null || free - requested < worstOver)
          {
            worstOver = free - requested; worstRequested = requested; worstAvailable = free; worstDay = day;
          }
        }
        var label = worstRequested > worstAvailable ? "Overvraagd" : worstRequested == 0 ? "Rustig"
          : worstRequested >= worstAvailable ? "Vol" : worstRequested >= .7m * worstAvailable ? "Druk" : "Rustig";
        materialResults.Add(new(grouped.Key, worstRequested, worstAvailable, label, days.Count > 1 ? worstDay : null));
      }
      return Results.Ok(new PlanningWorkOrderCapacityDto(peopleResults, materialResults,
        peopleResults.OrderByDescending(item => item.Beschikbaar == 0 ? double.MaxValue : (double)item.Gevraagd / item.Beschikbaar)
          .Select(item => item.DruksteDag).FirstOrDefault(),
        peopleResults.Sum(item => item.Gevraagd), peopleResults.Sum(item => item.Beschikbaar),
        materialResults.Sum(item => item.Gevraagd), materialResults.Sum(item => item.Beschikbaar)));
    }).WithSummary("Drukte-indicatie voor mensen en materieel berekenen")
      .Produces<PlanningWorkOrderCapacityDto>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/werkopdrachten/{id:guid}", async (
      Guid id, HttpContext context, PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      var item = await repository.GetAsync(id, cancellationToken);
      if (item is null) return Results.NotFound();
      SetHeaders(context, item.ETag);
      return Results.Ok(item);
    }).WithSummary("Werkopdracht met klussen, inzet en werkbonnen ophalen")
      .Produces<PlanningBoardWorkOrderDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("/werkopdrachten", async (
      PlanningBoardWorkOrderWriteDto request, HttpContext context, VsvkDbContext db,
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasOrganizationWideAccess(context.User))
      {
        var branchId = await ResolveBranchIdAsync(context.User, db, cancellationToken);
        if (branchId is null) return Results.Forbid();
        request = request with { VestigingId = branchId };
      }
      if (WorkOrderProblem(request, false) is { } createProblem) return Results.BadRequest(createProblem);
      try
      {
        var result = await repository.CreateAsync(request, cancellationToken);
        if (result.Status == PlanningBoardSaveStatus.Invalid)
          return Results.BadRequest("Een klant, medewerker of inhuurmedewerker bestaat niet.");
        var saved = result.WorkOrder!;
        SetHeaders(context, saved.ETag);
        return Results.Created($"/api/planning/werkopdrachten/{saved.Id}", saved);
      }
      catch (DbUpdateException ex) when (IsUniqueViolation(ex))
      {
        return Results.Conflict("Een werkopdracht- of werkbonnummer bestaat al.");
      }
    }).RequireAuthorization("planning-bord-muteer")
      .WithSummary("Werkopdracht met aggregate aanmaken")
      .Produces<PlanningBoardWorkOrderDto>(201).Produces(400).Produces(401).Produces(403).Produces(409);

    group.MapPut("/werkopdrachten/{id:guid}", async (
      Guid id, PlanningBoardWorkOrderWriteDto request, HttpContext context, VsvkDbContext db,
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      var precondition = IfMatchParser.Parse(
        context.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (!VsvkRoles.HasOrganizationWideAccess(context.User))
      {
        var branchId = await ResolveBranchIdAsync(context.User, db, cancellationToken);
        if (branchId is null) return Results.Forbid();
        var owned = await db.Werkopdrachten.AsNoTracking()
          .AnyAsync(order => order.Id == id && order.VestigingId == branchId, cancellationToken);
        if (!owned) return Results.Forbid();
        request = request with { VestigingId = branchId };
      }
      if (WorkOrderProblem(request, true) is { } updateProblem) return Results.BadRequest(updateProblem);
      try
      {
        var result = await repository.SaveAsync(id, precondition.Version!.Value, request, cancellationToken);
        if (result.Status == PlanningBoardSaveStatus.NotFound) return Results.NotFound();
        if (result.Status == PlanningBoardSaveStatus.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
        if (result.Status == PlanningBoardSaveStatus.Invalid) return Results.BadRequest("Een referentie bestaat niet.");
        var saved = result.WorkOrder!;
        SetHeaders(context, saved.ETag);
        return Results.Ok(saved);
      }
      catch (DbUpdateException ex) when (IsUniqueViolation(ex))
      {
        return Results.Conflict("Een werkopdracht- of werkbonnummer bestaat al.");
      }
    }).RequireAuthorization("planning-bord-muteer")
      .WithSummary("Werkopdrachtaggregate atomair opslaan met If-Match")
      .Produces<PlanningBoardWorkOrderDto>(200).Produces(400).Produces(401).Produces(403)
      .Produces(404).Produces(409).Produces(412).Produces(428);

    group.MapPut("/werkopdrachten/{id:guid}/werkbonnen", async (
      Guid id, List<PlanningWorkSlipChangeDto> request, HttpContext context, VsvkDbContext db,
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      var precondition = IfMatchParser.Parse(
        context.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (!VsvkRoles.HasOrganizationWideAccess(context.User))
      {
        var branchId = await ResolveBranchIdAsync(context.User, db, cancellationToken);
        if (branchId is null || !await db.Werkopdrachten.AsNoTracking()
              .AnyAsync(order => order.Id == id && order.VestigingId == branchId, cancellationToken))
          return Results.Forbid();
      }
      if (request is not { Count: > 0 and <= 1000 } || request.Any(item => item?.Werkbon is not { } slip ||
            string.IsNullOrWhiteSpace(slip.Nummer) || slip.Nummer.Length > 50 || slip.Status is null || !SlipStatuses.Contains(slip.Status)) ||
          request.DistinctBy(item => item.InzetId).Count() != request.Count)
        return Results.BadRequest("Een werkbon heeft een ongeldig nummer of status.");
      try
      {
        var result = await repository.SaveWorkSlipsAsync(id, precondition.Version!.Value, request, cancellationToken);
        if (result.Status == PlanningBoardSaveStatus.NotFound) return Results.NotFound();
        if (result.Status == PlanningBoardSaveStatus.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
        if (result.Status == PlanningBoardSaveStatus.Invalid) return Results.BadRequest("Een inzet bestaat niet meer.");
        SetHeaders(context, result.WorkOrder!.ETag);
        return Results.Ok(result.WorkOrder);
      }
      catch (DbUpdateException ex) when (IsUniqueViolation(ex))
      {
        return Results.Conflict("Een werkbonnummer bestaat al.");
      }
    }).RequireAuthorization("werkbonnen-muteer")
      .WithSummary("Werkbonnen maken of hun status bijwerken met If-Match, zonder de planning te wijzigen")
      .Produces<PlanningBoardWorkOrderDto>(200).Produces(400).Produces(401).Produces(403)
      .Produces(404).Produces(409).Produces(412).Produces(428);

    group.MapDelete("/werkopdrachten/{id:guid}", async (
      Guid id, HttpContext context, VsvkDbContext db,
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      var precondition = IfMatchParser.Parse(
        context.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (!VsvkRoles.HasOrganizationWideAccess(context.User))
      {
        var branchId = await ResolveBranchIdAsync(context.User, db, cancellationToken);
        if (branchId is null) return Results.Forbid();
        var owned = await db.Werkopdrachten.AsNoTracking()
          .AnyAsync(order => order.Id == id && order.VestigingId == branchId, cancellationToken);
        if (!owned) return Results.Forbid();
      }
      var result = await repository.DeleteAsync(id, precondition.Version!.Value, cancellationToken);
      return result switch
      {
        PlanningBoardSaveStatus.Saved => Results.NoContent(),
        PlanningBoardSaveStatus.NotFound => Results.NotFound(),
        _ => Results.StatusCode(StatusCodes.Status412PreconditionFailed)
      };
    }).RequireAuthorization("planning-bord-muteer")
      .WithSummary("Werkopdrachtaggregate definitief verwijderen met If-Match")
      .Produces(204).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapGet("/inhuurmedewerkers", async (
      Guid? vestigingId, PlanningBoardRepository repository, CancellationToken cancellationToken) =>
      Results.Ok(await repository.ListSubcontractorsAsync(cancellationToken, vestigingId)))
      .WithSummary("Inhuurmedewerkers met leverancier ophalen")
      .Produces<List<PlanningSubcontractorListDto>>(200).Produces(401).Produces(403);

    foreach (var lifecycle in new[] { "voorraad", "annuleren" })
      group.MapPost($"/werkopdrachten/{{id:guid}}/{lifecycle}", async (
        Guid id, HttpContext context, PlanningBoardRepository repository, CancellationToken cancellationToken) =>
      {
        var precondition = IfMatchParser.Parse(
          context.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
        if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
        var result = await repository.SetLifecycleAsync(id, precondition.Version!.Value, lifecycle, cancellationToken);
        if (result.Status == PlanningBoardSaveStatus.NotFound) return Results.NotFound();
        if (result.Status == PlanningBoardSaveStatus.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
        SetHeaders(context, result.WorkOrder!.ETag);
        return Results.Ok(result.WorkOrder);
      }).RequireAuthorization("planning-bord-muteer")
        .Produces<PlanningBoardWorkOrderDto>(200).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPost("/inhuurmedewerkers", async (
      PlanningSubcontractorWriteDto request, HttpContext context,
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      if (!ValidSubcontractor(request)) return Results.BadRequest("Controleer de inhuurmedewerker.");
      var result = await repository.CreateSubcontractorAsync(request, cancellationToken);
      if (result.Status == PlanningBoardSaveStatus.Invalid) return Results.BadRequest("De leverancier bestaat niet.");
      SetHeaders(context, result.Subcontractor!.ETag);
      return Results.Created($"/api/planning/inhuurmedewerkers/{result.Subcontractor.Id}", result.Subcontractor);
    }).RequireAuthorization("inhuur-muteer")
      .WithSummary("Inhuurmedewerker toevoegen")
      .Produces<PlanningSubcontractorListDto>(201).Produces(400).Produces(401).Produces(403);

    group.MapPut("/inhuurmedewerkers/{id:guid}", async (
      Guid id, PlanningSubcontractorWriteDto request, HttpContext context,
      PlanningBoardRepository repository, CancellationToken cancellationToken) =>
    {
      var precondition = IfMatchParser.Parse(
        context.Request.Headers.TryGetValue("If-Match", out var values) ? values.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (!ValidSubcontractor(request)) return Results.BadRequest("Controleer de inhuurmedewerker.");
      var result = await repository.SaveSubcontractorAsync(id, precondition.Version!.Value, request, cancellationToken);
      if (result.Status == PlanningBoardSaveStatus.NotFound) return Results.NotFound();
      if (result.Status == PlanningBoardSaveStatus.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      if (result.Status == PlanningBoardSaveStatus.Invalid) return Results.BadRequest("De leverancier bestaat niet.");
      SetHeaders(context, result.Subcontractor!.ETag);
      return Results.Ok(result.Subcontractor);
    }).RequireAuthorization("inhuur-muteer")
      .WithSummary("Inhuurmedewerker opslaan met If-Match")
      .Produces<PlanningSubcontractorListDto>(200).Produces(400).Produces(401).Produces(403)
      .Produces(404).Produces(412).Produces(428);

    return app;
  }

  /// <summary>
  /// Controle van een werkopdracht met klussen en inzet; geeft de reden terug (null = in orde).
  /// De invoerregels van het werkopdrachtformulier (werkadres, minstens één behoefte, intern projectnummer bij aangenomen werk)
  /// gelden bij aanmaken. Bij wijzigen blokkeren ze niet: planbord en werkbonnen sturen de hele werkopdracht mee bij een
  /// statuswijziging (bijv. bon binnen melden) en een oudere werkopdracht zonder werkadres mag dat niet tegenhouden.
  /// </summary>
  private static string? WorkOrderProblem(PlanningBoardWorkOrderWriteDto request, bool isUpdate)
  {
    if (isUpdate && (string.IsNullOrWhiteSpace(request.Nummer) || request.Nummer.Length > 50)) return "Werkopdrachtnummer ontbreekt of is te lang.";
    if (!isUpdate && request.Nummer?.Length > 50) return "Werkopdrachtnummer is te lang.";
    if (request.KlantId <= 0 && string.IsNullOrWhiteSpace(request.NieuweKlant?.Bedrijfsnaam)) return "Kies een klant.";
    if (string.IsNullOrWhiteSpace(request.KorteWerkomschrijving ?? request.Omschrijving) || string.IsNullOrWhiteSpace(request.Omschrijving))
      return "Vul een omschrijving in.";
    if (request.Omschrijving.Length > 500) return "De omschrijving is te lang (max. 500 tekens).";
    if (request.EindDatum < request.StartDatum) return "De einddatum ligt voor de startdatum.";
    if (!IsColor(request.Kleur)) return "Ongeldige kleur.";
    if (request.NieuweKlant is { } customer && (customer.Bedrijfsnaam?.Trim().Length is < 1 or > 255)) return "Ongeldige naam voor de nieuwe klant.";
    if (!isUpdate)
    {
      if (request.Soort == "aangenomen" && string.IsNullOrWhiteSpace(request.InternProjectnummer)) return "Aangenomen werk heeft een intern projectnummer nodig.";
      if (!request.Achteraf && !request.Werkvoorraad &&
          request.StartDatum < TeamScheduleRules.NetherlandsToday)
        return "Een datum in het verleden kan alleen met 'Werkbon achteraf (spoed)'.";
      var richCreate = request.KorteWerkomschrijving is not null || request.Behoeften is not null ||
        request.Materialen is not null || request.NieuweKlant is not null;
      if (richCreate && string.IsNullOrWhiteSpace(request.Werkadres) && string.IsNullOrWhiteSpace(request.GpsLocatie)) return "Vul een werkadres of gps-locatie in.";
      if (richCreate && (request.Behoeften ?? []).Sum(item => item.Aantal) + (request.Materieel ?? []).Sum(item => item.Aantal) < 1)
        return "Geef minstens één benodigde medewerker of één materieelstuk op.";
    }
    foreach (var job in request.Klussen ?? [])
    {
      var klus = string.IsNullOrWhiteSpace(job.Omschrijving) ? "Een klus" : $"Klus '{job.Omschrijving}'";
      if (string.IsNullOrWhiteSpace(job.Omschrijving)) return "Een klus heeft geen omschrijving.";
      if (job.Omschrijving.Length > 500) return $"{klus}: omschrijving is te lang.";
      // Bij wijzigen mag een klus buiten de periode liggen: na "terug naar werkvoorraad" en opnieuw inplannen blijven
      // eerdere klussen met inzet/werkbonnen als historie bestaan, terwijl de werkopdracht een nieuwe periode heeft.
      if (!isUpdate && (job.StartDatum < request.StartDatum || job.EindDatum > request.EindDatum))
        return $"{klus} ({job.StartDatum:dd-MM}–{job.EindDatum:dd-MM}) valt buiten de periode van de werkopdracht ({request.StartDatum:dd-MM}–{request.EindDatum:dd-MM}).";
      if (job.EindDatum < job.StartDatum) return $"{klus}: einddatum ligt voor de startdatum.";
      if (job.BenodigdeMedewerkers is < 0 or > 100) return $"{klus}: aantal benodigde medewerkers moet tussen 0 en 100 liggen.";
      if (job.Inzetten is not { Count: <= 1000 }) return $"{klus}: te veel inzetten.";
      foreach (var assignment in job.Inzetten)
      {
        if (assignment.Datum < job.StartDatum || assignment.Datum > job.EindDatum)
          return $"{klus}: een inzet op {assignment.Datum:dd-MM} valt buiten de klusperiode ({job.StartDatum:dd-MM}–{job.EindDatum:dd-MM}).";
        if (assignment.MedewerkerId.HasValue == assignment.InhuurmedewerkerId.HasValue)
          return $"{klus}: een inzet op {assignment.Datum:dd-MM} heeft geen (of twee) medewerkers.";
        if (InzetTijden.Gelijk(assignment.StartTijd, assignment.EindTijd))
          return $"{klus}: een inzet op {assignment.Datum:dd-MM} heeft dezelfde begin- en eindtijd.";
        if (assignment.EigenVervoerKm is < 0 or > 2000)
          return $"{klus}: de kilometers eigen vervoer op {assignment.Datum:dd-MM} moeten tussen 0 en 2000 liggen.";
        if (assignment.Werkbon is { } slip &&
            (string.IsNullOrWhiteSpace(slip.Nummer) || slip.Nummer.Length > 50 || slip.Status is null || !SlipStatuses.Contains(slip.Status)))
          return $"{klus}: werkbon {slip.Nummer} heeft een ongeldig nummer of status.";
      }
      foreach (var requirement in job.Behoeften ?? [])
        if (requirement.Aantal <= 0 || (requirement.Rol?.Length ?? 0) > 200 || (requirement.Skill?.Length ?? 0) > 200 ||
            requirement.Soort is not ("mens" or "materieel"))
          return $"{klus}: een behoefte is ongeldig.";
    }
    var dubbel = (request.Klussen ?? []).SelectMany(job => job.Inzetten ?? [])
      .GroupBy(item => (item.Datum, item.MedewerkerId, item.InhuurmedewerkerId)).FirstOrDefault(group => group.Count() > 1);
    return dubbel is null ? null : $"Dezelfde medewerker staat op {dubbel.Key.Datum:dd-MM} twee keer ingepland binnen deze werkopdracht.";
  }

  private static bool ValidSubcontractor(PlanningSubcontractorWriteDto request) =>
    request.LeverancierId > 0 && !string.IsNullOrWhiteSpace(request.Naam) && request.Naam.Length <= 255 &&
    (request.Functie is null || request.Functie.Length <= 200) &&
    (request.Telefoon is null || request.Telefoon.Length <= 50) &&
    (request.Email is null || request.Email.Length <= 255) &&
    (string.IsNullOrWhiteSpace(request.Email) || new EmailAddressAttribute().IsValid(request.Email));

  private static bool ValidKlusWindowWrite(PlanningKlusWindowWriteDto request)
  {
    if (request.Datum <= DateOnly.MinValue || request.Datum >= DateOnly.MaxValue ||
        request.KlantId <= 0 || request.ReisHeenMinuten is < 0 or > 600 ||
        request.ReisTerugMinuten is < 0 or > 600 || request.PauzeMinuten is < 0 or > 720 ||
        request.Kleur is not null && !IsColor(request.Kleur) ||
        (request.KorteWerkomschrijving?.Length ?? 0) > 500 ||
        (request.WerkInhoud?.Length ?? 0) > 5000 || (request.Instructies?.Length ?? 0) > 5000 ||
        (request.Werkadres?.Length ?? 0) > 500 || (request.WerkPostcode?.Length ?? 0) > 20 ||
        (request.WerkPlaats?.Length ?? 0) > 100 || (request.GpsLocatie?.Length ?? 0) > 500 ||
        (request.ContactLocatieNaam?.Length ?? 0) > 255 ||
        (request.ContactLocatieTelefoon?.Length ?? 0) > 50 ||
        request.Medewerkers is null || request.Materieel is null ||
        request.Materialen is null || request.InhuurRegels is null || request.Ordernummers is null)
      return false;
    if (request.Medewerkers.Count > 100 || request.Materieel.Count > 100 ||
        request.Materialen.Count > 200 || request.InhuurRegels.Count > 200 ||
        request.Ordernummers.Count > 50)
      return false;
    if (request.Medewerkers.Any(item =>
          item.MedewerkerId.HasValue == item.InhuurmedewerkerId.HasValue ||
          !InzetTijden.Geldig(item.StartTijd, item.EindTijd) || item.EigenVervoerKm is < 0 or > 2000) ||
        request.Medewerkers.Where(item => item.MedewerkerId.HasValue)
          .GroupBy(item => item.MedewerkerId).Any(group => group.Count() > 1) ||
        request.Medewerkers.Where(item => item.InhuurmedewerkerId.HasValue)
          .GroupBy(item => item.InhuurmedewerkerId).Any(group => group.Count() > 1))
      return false;
    if (request.Materieel.Any(item => item.MaterieelId == Guid.Empty) ||
        request.Materieel.GroupBy(item => item.MaterieelId).Any(group => group.Count() > 1) ||
        request.Materialen.Any(item => item.Aantal <= 0 || item.Aantal > 1000000 ||
          item.ArtikelId is null && string.IsNullOrWhiteSpace(item.Omschrijving) ||
          (item.Omschrijving?.Length ?? 0) > 500 || (item.Eenheid?.Length ?? 0) > 50))
      return false;
    foreach (var hire in request.InhuurRegels)
    {
      var validStatus = hire.Soort switch
      {
        "personeel" => hire.Status is "aangevraagd" or "bevestigd" or "aanwezig",
        "materieel" => hire.Status is "aangevraagd" or "bevestigd" or "geleverd" or "retour",
        "materiaal" => hire.Status is "besteld" or "geleverd",
        _ => false
      };
      if (!validStatus || string.IsNullOrWhiteSpace(hire.Contractnummer) ||
          hire.Contractnummer.Length > 100 || (hire.Functie?.Length ?? 0) > 200 ||
          (hire.Naam?.Length ?? 0) > 255 || (hire.Telefoon?.Length ?? 0) > 50 ||
          (hire.Bedrag is < 0 or > 10000000) || (hire.Aantal is <= 0 or > 1000000) ||
          (hire.Eenheid?.Length ?? 0) > 50)
        return false;
    }
    return true;
  }

  private static bool IsColor(string? value) =>
    value is { Length: 7 } && value[0] == '#' &&
    value[1..].All(character => Uri.IsHexDigit(character));

  private static bool IsUniqueViolation(DbUpdateException exception) =>
    exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation };

  private static async Task<Guid?> ResolveBranchIdAsync(
    ClaimsPrincipal user, VsvkDbContext context, CancellationToken cancellationToken)
  {
    var branch = VsvkRoles.GetVestiging(user);
    if (string.IsNullOrWhiteSpace(branch)) return null;
    if (Guid.TryParse(branch, out var id)) return id;
    return await context.Vestigingen.AsNoTracking().Where(item => item.Naam == branch)
      .Select(item => (Guid?)item.Id).SingleOrDefaultAsync(cancellationToken);
  }

  private static void SetHeaders(HttpContext context, string etag)
  {
    context.Response.Headers.ETag = etag;
    context.Response.Headers.CacheControl = "private, no-store";
  }

  /// <summary>Rol uit een behoeftesleutel ("mens|rol|skill|…"), in kleine letters; null als er geen rol is.</summary>
  /// <summary>
  /// Functie (rol, kleine letters) van de plek in Wie &amp; wat nodig per inzet, zoals het planbord ze vult: wie bewust op
  /// een plek staat telt daar; de rest eerst op een plek met de eigen functie, daarna op de eerstvolgende open plek.
  /// </summary>
  internal static async Task<Dictionary<Guid, string>> PlekRollenAsync(VsvkDbContext db, List<Guid> inzetIds, CancellationToken cancellationToken)
  {
    var result = new Dictionary<Guid, string>();
    if (inzetIds.Count == 0) return result;
    var klusIds = await db.Inzetten.AsNoTracking().Where(item => inzetIds.Contains(item.Id))
      .Select(item => item.KlusId).Distinct().ToListAsync(cancellationToken);
    var behoeften = await db.KlusBehoeften.AsNoTracking()
      .Where(item => klusIds.Contains(item.KlusId) && item.Soort == "mens" && item.Rol != null && item.Aantal > 0)
      .Select(item => new { item.KlusId, item.Rol, item.Aantal }).ToListAsync(cancellationToken);
    if (behoeften.Count == 0) return result;
    var inzetten = await db.Inzetten.AsNoTracking()
      .Where(item => klusIds.Contains(item.KlusId) && item.Actief)
      .OrderBy(item => item.Id)
      .Select(item => new
      {
        item.Id, item.KlusId, item.Datum, item.Behoefte,
        Functie = item.Medewerker != null ? item.Medewerker.JobTitle : item.Inhuurmedewerker != null ? item.Inhuurmedewerker.Functie : null,
        InhuurFuncties = item.InhuurmedewerkerId == null ? new List<string>()
          : db.InhuurmedewerkerFuncties.Where(link => link.InhuurmedewerkerId == item.InhuurmedewerkerId).Select(link => link.Functie.Naam).ToList()
      }).ToListAsync(cancellationToken);
    static string Norm(string? tekst) => (tekst ?? "").Trim().ToLowerInvariant();
    foreach (var groep in inzetten.GroupBy(item => (item.KlusId, item.Datum)))
    {
      var open = behoeften.Where(item => item.KlusId == groep.Key.KlusId)
        .Select(item => (Rol: Norm(item.Rol), Over: item.Aantal)).ToList();
      int Index(string rol) => open.FindIndex(item => item.Rol == rol && item.Over > 0);
      void Zet(Guid id, int index) { result[id] = open[index].Rol; open[index] = (open[index].Rol, open[index].Over - 1); }
      var vrij = new List<(Guid Id, HashSet<string> Functies)>();
      foreach (var inzet in groep)
      {
        var gekozen = RolUitBehoefte(inzet.Behoefte);
        if (gekozen is not null) { var index = Index(gekozen); if (index >= 0) Zet(inzet.Id, index); else result[inzet.Id] = gekozen; }
        else vrij.Add((inzet.Id, inzet.InhuurFuncties.Select(Norm).Append(Norm(inzet.Functie)).Where(item => item.Length > 0).ToHashSet()));
      }
      var rest = new List<Guid>();
      foreach (var (id, functies) in vrij)
      {
        var index = open.FindIndex(item => item.Over > 0 && functies.Contains(item.Rol));
        if (index >= 0) Zet(id, index); else rest.Add(id);
      }
      foreach (var id in rest)
      {
        var index = open.FindIndex(item => item.Over > 0);
        if (index >= 0) Zet(id, index);
      }
    }
    return result;
  }

  internal static string? RolUitBehoefte(string? sleutel)
  {
    if (string.IsNullOrWhiteSpace(sleutel)) return null;
    var delen = sleutel.Split('|');
    return delen.Length > 1 && delen[0] == "mens" && !string.IsNullOrWhiteSpace(delen[1]) ? delen[1].Trim().ToLowerInvariant() : null;
  }
}
