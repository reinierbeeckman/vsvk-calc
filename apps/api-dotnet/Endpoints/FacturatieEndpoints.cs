using System.Security.Claims;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Endpoints;

/// <summary>
/// Werkbonnen › 5 Proforma &amp; factuur en 6 Self-bill ZZP, plus de ZZP-gegevens van inhuurmedewerkers.
/// Bekijken: Bekijken op het onderdeel. Maken, versturen, akkoord, verdelen en factureren: Bewerken én een afrondrol
/// (bedrijfsleider, administratie, hoofdadministratie of beheerder). Elke wijziging met If-Match op de versie.
/// </summary>
public static class FacturatieEndpoints
{
  public static WebApplication MapFacturatieEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning").RequireAuthorization(VsvkRoles.Default);

    /* ---------- proforma ---------- */
    group.MapGet("/proformas", async (DateOnly van, DateOnly tot, ClaimsPrincipal user, HttpContext http, ProformaRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!Mag(user, "wb.proforma", PlanningNiveau.Bekijk)) return Results.Forbid();
      if (tot < van || tot.DayNumber - van.DayNumber > 400) return Results.BadRequest("Kies een periode van maximaal 400 dagen.");
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.OverzichtAsync(van, tot, Branch(user), cancellationToken));
    }).WithSummary("Voorstellen (goedgekeurde regiedagen per klant per week), proforma's en nog open regiedagen in een periode")
      .Produces<ProformaOverzichtDto>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/proformas/{id:guid}", async (Guid id, ClaimsPrincipal user, HttpContext http, ProformaRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!Mag(user, "wb.proforma", PlanningNiveau.Bekijk)) return Results.Forbid();
      var dto = await repository.DetailAsync(id, Branch(user), cancellationToken);
      if (dto is null) return Results.NotFound();
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("Proforma met regels, verdeling, facturen per ordernummer en historie")
      .Produces<ProformaDetailDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("/proformas", async (ProformaMaakRequest request, ClaimsPrincipal user, HttpContext http, ProformaRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.proforma")) return Results.Forbid();
      var result = await repository.MaakAsync(request, ActorNaam(user), Branch(user), cancellationToken);
      if (result.Status != FacturatieMutatie.Ok) return Uitslag(result, http, dto => dto.Version);
      Etag(http, result.Waarde!.Version);
      return Results.Created($"/api/planning/proformas/{result.Waarde.Id}", result.Waarde);
    }).WithSummary("Proforma maken van goedgekeurde regiedagen van één klant")
      .Produces<ProformaDetailDto>(201).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409);

    MapProformaActie<ProformaVerstuurdRequest>(group, "verstuurd", "Proforma als verstuurd vastleggen (mail)",
      (r, id, v, req, naam, branch, ct) => r.VerstuurdAsync(id, v, req, naam, branch, ct));
    MapProformaActie<ProformaAkkoordRequest>(group, "akkoord", "Akkoord van de klant registreren",
      (r, id, v, req, naam, branch, ct) => r.AkkoordAsync(id, v, req, naam, branch, ct));
    MapProformaActie(group, "intrekken", "Proforma intrekken: de dagen komen weer vrij", (r, id, v, naam, branch, ct) => r.IntrekkenAsync(id, v, naam, branch, ct));
    MapProformaActie(group, "facturen", "Facturen per ordernummer klaarzetten", (r, id, v, naam, branch, ct) => r.FacturenAsync(id, v, naam, branch, ct));
    MapProformaActie(group, "facturen/terug", "Klaargezette facturen terugzetten", (r, id, v, naam, branch, ct) => r.FacturenTerugAsync(id, v, naam, branch, ct));

    group.MapPut("/proformas/{id:guid}/verdeling", async (Guid id, ProformaVerdelingRequest request, ClaimsPrincipal user, HttpContext http,
      ProformaRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.proforma")) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.VerdelingAsync(id, precondition.Version!.Value, request, ActorNaam(user), Branch(user), cancellationToken),
        http, dto => dto.Version);
    }).WithSummary("Verdeling over ordernummers en btw-keuzes vervangen (If-Match)")
      .Produces<ProformaDetailDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

    group.MapPost("/proformas/{id:guid}/facturen/{factuurId:guid}/gefactureerd", async (Guid id, Guid factuurId,
      OrderfactuurGefactureerdRequest request, ClaimsPrincipal user, HttpContext http, ProformaRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.proforma")) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.GefactureerdAsync(id, factuurId, precondition.Version!.Value, request, ActorNaam(user), Branch(user),
        cancellationToken), http, dto => dto.Version);
    }).WithSummary("Factuurnummer uit Infra Works vastleggen (If-Match op de proforma)")
      .Produces<ProformaDetailDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

    /* ---------- self-bill ZZP ---------- */
    group.MapGet("/selfbills", async (DateOnly van, DateOnly tot, ClaimsPrincipal user, HttpContext http, SelfbillRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!Mag(user, "wb.selfbill", PlanningNiveau.Bekijk)) return Results.Forbid();
      if (tot < van || tot.DayNumber - van.DayNumber > 400) return Results.BadRequest("Kies een periode van maximaal 400 dagen.");
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.OverzichtAsync(van, tot, Branch(user), cancellationToken));
    }).WithSummary("Te maken self-bills (ZZP-uren per week) en self-bills in een periode")
      .Produces<SelfbillOverzichtDto>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/selfbills/{id:guid}", async (Guid id, ClaimsPrincipal user, HttpContext http, SelfbillRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!Mag(user, "wb.selfbill", PlanningNiveau.Bekijk)) return Results.Forbid();
      var dto = await repository.DetailAsync(id, Branch(user), cancellationToken);
      if (dto is null) return Results.NotFound();
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("Self-bill met regels en historie").Produces<SelfbillDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("/selfbills", async (SelfbillMaakRequest request, ClaimsPrincipal user, HttpContext http, SelfbillRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.selfbill")) return Results.Forbid();
      var result = await repository.MaakAsync(request, ActorNaam(user), Branch(user), cancellationToken);
      if (result.Status != FacturatieMutatie.Ok) return Uitslag(result, http, dto => dto.Version);
      Etag(http, result.Waarde!.Version);
      return Results.Created($"/api/planning/selfbills/{result.Waarde.Id}", result.Waarde);
    }).WithSummary("Self-bill maken voor één ZZP'er in één week")
      .Produces<SelfbillDto>(201).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409);

    MapSelfbillActie(group, "verstuurd", "Self-bill als verstuurd vastleggen", (r, id, v, naam, branch, ct) => r.VerstuurdAsync(id, v, naam, branch, ct));
    MapSelfbillActie(group, "intrekken", "Self-bill intrekken: de uren komen weer vrij", (r, id, v, naam, branch, ct) => r.IntrekkenAsync(id, v, naam, branch, ct));
    group.MapPost("/selfbills/{id:guid}/akkoord", async (Guid id, SelfbillAkkoordRequest request, ClaimsPrincipal user, HttpContext http,
      SelfbillRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.selfbill")) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.AkkoordAsync(id, precondition.Version!.Value, request, ActorNaam(user), Branch(user), cancellationToken),
        http, dto => dto.Version);
    }).WithSummary("Akkoord van de ZZP'er vastleggen, met of zonder snelle betaling (If-Match)")
      .Produces<SelfbillDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

    /* ---------- ZZP-gegevens van een inhuurmedewerker ---------- */
    group.MapGet("/inhuurmedewerkers/{id:guid}/zzp", async (Guid id, ClaimsPrincipal user, HttpContext http, SelfbillRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.leveranciers", PlanningNiveau.Bekijk)) return Results.Forbid();
      var dto = await repository.ZzpAsync(id, cancellationToken);
      if (dto is null) return Results.NotFound();
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("ZZP, KvK, btw en inkooptarief per functie van een inhuurmedewerker")
      .Produces<InhuurZzpDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPut("/inhuurmedewerkers/{id:guid}/zzp", async (Guid id, InhuurZzpWriteRequest request, ClaimsPrincipal user, HttpContext http,
      SelfbillRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.leveranciers", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.SaveZzpAsync(id, precondition.Version!.Value, request, cancellationToken), http, dto => dto.Version);
    }).WithSummary("ZZP-gegevens en inkooptarieven opslaan met If-Match (versie van de inhuurmedewerker)")
      .Produces<InhuurZzpDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    return app;
  }

  private delegate Task<FacturatieResultaat<ProformaDetailDto>> ProformaActie<T>(ProformaRepository repository, Guid id, long version, T request,
    string actorNaam, string? branch, CancellationToken cancellationToken);
  private delegate Task<FacturatieResultaat<ProformaDetailDto>> ProformaActie(ProformaRepository repository, Guid id, long version, string actorNaam,
    string? branch, CancellationToken cancellationToken);
  private delegate Task<FacturatieResultaat<SelfbillDto>> SelfbillActie(SelfbillRepository repository, Guid id, long version, string actorNaam,
    string? branch, CancellationToken cancellationToken);

  private static void MapProformaActie<T>(RouteGroupBuilder group, string pad, string samenvatting, ProformaActie<T> actie) =>
    group.MapPost($"/proformas/{{id:guid}}/{pad}", async (Guid id, T request, ClaimsPrincipal user, HttpContext http, ProformaRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.proforma")) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await actie(repository, id, precondition.Version!.Value, request, ActorNaam(user), Branch(user), cancellationToken), http,
        dto => dto.Version);
    }).WithSummary(samenvatting + " (If-Match)")
      .Produces<ProformaDetailDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

  private static void MapProformaActie(RouteGroupBuilder group, string pad, string samenvatting, ProformaActie actie) =>
    group.MapPost($"/proformas/{{id:guid}}/{pad}", async (Guid id, ClaimsPrincipal user, HttpContext http, ProformaRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.proforma")) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await actie(repository, id, precondition.Version!.Value, ActorNaam(user), Branch(user), cancellationToken), http, dto => dto.Version);
    }).WithSummary(samenvatting + " (If-Match)")
      .Produces<ProformaDetailDto>(200).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

  private static void MapSelfbillActie(RouteGroupBuilder group, string pad, string samenvatting, SelfbillActie actie) =>
    group.MapPost($"/selfbills/{{id:guid}}/{pad}", async (Guid id, ClaimsPrincipal user, HttpContext http, SelfbillRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagAfronden(user, "wb.selfbill")) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await actie(repository, id, precondition.Version!.Value, ActorNaam(user), Branch(user), cancellationToken), http, dto => dto.Version);
    }).WithSummary(samenvatting + " (If-Match)")
      .Produces<SelfbillDto>(200).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

  private static bool Mag(ClaimsPrincipal user, string onderdeel, PlanningNiveau niveau) =>
    VsvkRoles.HasRequiredVestigingScope(user) && VsvkRoles.HasPlanningRecht(user, onderdeel, niveau);

  private static bool MagAfronden(ClaimsPrincipal user, string onderdeel) =>
    Mag(user, onderdeel, PlanningNiveau.Bewerk) && PlanningRechten.MagAfronden(user);

  private static IResult Uitslag<T>(FacturatieResultaat<T> result, HttpContext http, Func<T, long> versie)
  {
    switch (result.Status)
    {
      case FacturatieMutatie.Ok:
        if (result.Waarde is null) return Results.NotFound();
        Etag(http, versie(result.Waarde));
        return Results.Ok(result.Waarde);
      case FacturatieMutatie.NietGevonden: return Results.NotFound();
      case FacturatieMutatie.Conflict when result.Melding is null: return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      case FacturatieMutatie.Conflict or FacturatieMutatie.NietToegestaan or FacturatieMutatie.Dubbel:
        return Results.Conflict(result.Melding ?? "Dit kan nu niet.");
      default: return Results.BadRequest(result.Melding ?? "Controleer de invoer.");
    }
  }

  private static void Etag(HttpContext http, long version)
  {
    http.Response.Headers.ETag = StrongEtag.Format(version);
    http.Response.Headers.CacheControl = "private, no-store";
  }

  private static IfMatchParseResult IfMatch(HttpContext http) =>
    IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);

  private static string? Branch(ClaimsPrincipal user) =>
    VsvkRoles.HasOrganizationWideAccess(user) ? null : VsvkRoles.GetVestiging(user);

  private static string ActorNaam(ClaimsPrincipal user) =>
    user.FindFirstValue("name") ?? user.FindFirstValue("preferred_username") ?? user.Identity?.Name ?? user.FindFirstValue("sub") ?? "onbekend";
}
