using System.Security.Claims;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Endpoints;

/// <summary>
/// Werkbonnen › Binnen &amp; digitaliseren: de uren en extra's van de papieren bon overnemen (Uren invullen /
/// Digitaliseren) en het telefoonnummer van de medewerker voor WhatsApp.
/// Lezen: minimaal Bekijken op een werkbonstap. Schrijven: Bewerken op 2 Binnen &amp; digitaliseren.
/// </summary>
public static class WerkbonRegistratieEndpoints
{
  private static readonly string[] Stappen = ["wb.maak", "wb.binnen", "wb.inkoop", "wb.verkoop", "wb.proforma", "wb.selfbill"];

  public static WebApplication MapWerkbonRegistratieEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning/werkbonnen").RequireAuthorization(VsvkRoles.Default);

    group.MapGet("/digitaal", async (ClaimsPrincipal user, HttpContext http, WerkbonRegistratieRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasRequiredVestigingScope(user)) return Results.Forbid();
      if (!Stappen.Any(stap => VsvkRoles.HasPlanningRecht(user, stap, PlanningNiveau.Bekijk))) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.ListAsync(Branch(user), cancellationToken));
    }).WithSummary("Registraties (gedigitaliseerde uren) en telefoonnummers per werkbon")
      .Produces<List<WerkbonDigitaalDto>>(200).Produces(401).Produces(403);

    group.MapPost("/{id:guid}/registratie", async (Guid id, WerkbonRegistratieWriteRequest request, ClaimsPrincipal user,
      HttpContext http, WerkbonRegistratieRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagSchrijven(user)) return Results.Forbid();
      var result = await repository.SaveAsync(id, request, null, Actor(user), ActorNaam(user), Branch(user), cancellationToken);
      return Resultaat(result, http, created: true);
    }).WithSummary("Werkbon digitaliseren: uren en extra's voor het eerst vastleggen")
      .Produces<WerkbonRegistratieResultDto>(201).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).ProducesProblem(422);

    group.MapPut("/{id:guid}/registratie", async (Guid id, WerkbonRegistratieWriteRequest request, ClaimsPrincipal user,
      HttpContext http, WerkbonRegistratieRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagSchrijven(user)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.SaveAsync(id, request, precondition.Version, Actor(user), ActorNaam(user), Branch(user), cancellationToken);
      return Resultaat(result, http, created: false);
    }).WithSummary("Gedigitaliseerde uren en extra's wijzigen met If-Match")
      .Produces<WerkbonRegistratieResultDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).ProducesProblem(422).Produces(428);

    // Ordernummers van de klant (horen bij de werkopdracht) vanuit Digitaliseren; If-Match = versie van de werkopdracht.
    group.MapPut("/{id:guid}/ordernummers", async (Guid id, WerkbonOrdernummersRequest request, ClaimsPrincipal user,
      HttpContext http, WerkbonRegistratieRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagSchrijven(user)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var nummers = WerkbonRegistratieRepository.SchoneOrdernummers(request.Ordernummers);
      if (nummers is null) return Results.BadRequest("Maximaal 50 ordernummers van elk maximaal 100 tekens.");
      var (status, resultaat) = await repository.SaveOrdernummersAsync(id, precondition.Version!.Value, nummers, Branch(user), cancellationToken);
      if (status == WerkbonRegistratieMutatie.NietGevonden) return Results.NotFound();
      if (status == WerkbonRegistratieMutatie.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      http.Response.Headers.ETag = StrongEtag.Format(resultaat!.Version);
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(resultaat);
    }).WithSummary("Ordernummers van de klant op de werkopdracht van deze werkbon wijzigen met If-Match")
      .Produces<WerkbonOrdernummersDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    // Inkoop: tijden corrigeren, vaststellen en heropenen (recht Bewerken op 3 Inkoop én een afrondrol).
    group.MapPut("/{id:guid}/uren", async (Guid id, WerkbonUrenWriteRequest request, ClaimsPrincipal user,
      HttpContext http, WerkbonInkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagInkoop(user)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.SaveUrenAsync(id, precondition.Version!.Value, request, Actor(user), Branch(user), cancellationToken);
      return Resultaat(result, http, created: false);
    }).WithSummary("Inkoop: tijden van een werkbon corrigeren met If-Match")
      .Produces<WerkbonRegistratieResultDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).ProducesProblem(422).Produces(428);

    group.MapPost("/inkoop/vaststellen", async (WerkbonVaststellenRequest request, ClaimsPrincipal user,
      HttpContext http, WerkbonInkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagInkoop(user)) return Results.Forbid();
      var items = request.Bonnen ?? [];
      if (items.Count is 0 or > 500) return Results.BadRequest("Kies 1 tot 500 werkbonnen.");
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.VaststellenAsync(items, ActorNaam(user), Actor(user), Branch(user), cancellationToken));
    }).WithSummary("Inkoop vaststellen voor een of meer werkbonnen (versie per bon)")
      .Produces<List<WerkbonVaststellenUitslag>>(200).Produces(400).Produces(401).Produces(403);

    group.MapPost("/{id:guid}/inkoop/heropen", async (Guid id, ClaimsPrincipal user, HttpContext http,
      WerkbonInkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagInkoop(user)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.HeropenAsync(id, precondition.Version!.Value, Actor(user), Branch(user), cancellationToken);
      if (result.Status == WerkbonRegistratieMutatie.Ongeldig) return Results.Conflict("Deze bon is al verwerkt: heropen eerst de dag in Verkoop.");
      return Resultaat(result, http, created: false);
    }).WithSummary("Inkoop van een werkbon heropenen met If-Match")
      .Produces<WerkbonRegistratieResultDto>(200).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

    return app;
  }

  private static bool MagInkoop(ClaimsPrincipal user) =>
    VsvkRoles.HasRequiredVestigingScope(user) && VsvkRoles.HasPlanningRecht(user, "wb.inkoop", PlanningNiveau.Bewerk) &&
    PlanningRechten.MagAfronden(user);

  private static bool MagSchrijven(ClaimsPrincipal user) =>
    VsvkRoles.HasRequiredVestigingScope(user) && VsvkRoles.HasPlanningRecht(user, "wb.binnen", PlanningNiveau.Bewerk);

  private static IResult Resultaat(WerkbonRegistratieMutatieResultaat result, HttpContext http, bool created)
  {
    switch (result.Status)
    {
      case WerkbonRegistratieMutatie.Ok:
        var dto = result.Resultaat!;
        http.Response.Headers.ETag = StrongEtag.Format(dto.Registratie.Version);
        http.Response.Headers.CacheControl = "private, no-store";
        return created
          ? Results.Created($"/api/planning/werkbonnen/{dto.Registratie.WerkbonId}/registratie", dto)
          : Results.Ok(dto);
      case WerkbonRegistratieMutatie.NietGevonden:
        return Results.NotFound();
      case WerkbonRegistratieMutatie.Conflict:
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      case WerkbonRegistratieMutatie.Vast:
        return Results.Conflict("De inkoop van deze werkbon staat vast. Heropen hem eerst in Inkoop.");
      case WerkbonRegistratieMutatie.Overlap:
        // Melding voor het scherm, losse velden voor de telefoon-app.
        var overlap = result.Overlap!;
        return Results.Problem(overlap.Melding, statusCode: StatusCodes.Status422UnprocessableEntity, title: "Tijd is al geschreven",
          extensions: new Dictionary<string, object?>
          {
            ["code"] = "tijd_overlapt", ["werkbonId"] = overlap.WerkbonId, ["werkbon"] = overlap.Nummer,
            ["werkopdracht"] = overlap.Werkopdracht, ["van"] = overlap.Van, ["tot"] = overlap.Tot
          });
      case WerkbonRegistratieMutatie.BestaatAl:
        return Results.Conflict("Deze werkbon is intussen al gedigitaliseerd. Haal de nieuwste versie op.");
      default:
        return Results.BadRequest("Controleer de invoer. Een vervallen werkbon kan niet worden gedigitaliseerd.");
    }
  }

  private static string? Branch(ClaimsPrincipal user) =>
    VsvkRoles.HasOrganizationWideAccess(user) ? null : VsvkRoles.GetVestiging(user);

  private static string Actor(ClaimsPrincipal user) =>
    user.FindFirstValue("sub") ?? user.FindFirstValue(ClaimTypes.NameIdentifier)
    ?? throw new InvalidOperationException("Het geauthenticeerde token mist de subjectclaim.");

  private static string ActorNaam(ClaimsPrincipal user) =>
    user.FindFirstValue("name") ?? user.FindFirstValue("preferred_username") ?? user.Identity?.Name ?? Actor(user);
}
