using System.Security.Claims;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Endpoints;

/// <summary>
/// Werkbonnen › Verkoop (urenstaten per werkopdracht per dag) en de stamgegevens voor bedragen:
/// contract/uurloon/functie per medewerker (Lijsten › Medewerkers) en prijzen per machine (Lijsten › Materieel).
/// Goedkeuren, heropenen en wijzigen in Verkoop: Bewerken op 4 Verkoop én een afrondrol.
/// </summary>
public static class VerkoopEndpoints
{
  private static readonly string[] Stappen = ["wb.inkoop", "wb.verkoop", "wb.proforma", "wb.selfbill"];

  public static WebApplication MapVerkoopEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning").RequireAuthorization(VsvkRoles.Default);

    group.MapGet("/verkoop/referenties", async (ClaimsPrincipal user, HttpContext http, VerkoopRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!Stappen.Any(stap => VsvkRoles.HasPlanningRecht(user, stap, PlanningNiveau.Bekijk))) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.ReferentiesAsync(cancellationToken));
    }).WithSummary("Tarieven, toeslagen, contracten en materieelprijzen voor Verkoop")
      .Produces<VerkoopReferentiesDto>(200).Produces(401).Produces(403);

    group.MapGet("/verkoop/urenstaten", async (DateOnly van, DateOnly tot, ClaimsPrincipal user, HttpContext http,
      VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasRequiredVestigingScope(user) || !Stappen.Any(stap => VsvkRoles.HasPlanningRecht(user, stap, PlanningNiveau.Bekijk)))
        return Results.Forbid();
      if (tot < van || tot.DayNumber - van.DayNumber > 400) return Results.BadRequest("Kies een periode van maximaal 400 dagen.");
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.UrenstatenAsync(van, tot, Branch(user), cancellationToken));
    }).WithSummary("Urenstaten (per werkopdracht per dag) in een periode")
      .Produces<List<UrenstaatDto>>(200).Produces(400).Produces(401).Produces(403);

    group.MapPut("/verkoop/urenstaten/{werkopdrachtId:guid}/{datum}", async (Guid werkopdrachtId, DateOnly datum,
      UrenstaatWriteRequest request, ClaimsPrincipal user, HttpContext http, VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagVerkoop(user)) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.SaveUrenstaatAsync(werkopdrachtId, datum, precondition.Version!.Value, request, Actor(user),
        Branch(user), cancellationToken), http, dto => dto.Version);
    }).WithSummary("Extra kosten en materieeluren van een open dag opslaan (If-Match; If-None-Match: * = nieuwe urenstaat)")
      .Produces<UrenstaatDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPost("/verkoop/urenstaten/{werkopdrachtId:guid}/{datum}/goedkeuren", async (Guid werkopdrachtId, DateOnly datum,
      UrenstaatGoedkeurRequest request, ClaimsPrincipal user, HttpContext http, VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagVerkoop(user)) return Results.Forbid();
      return Uitslag(await repository.GoedkeurenAsync(werkopdrachtId, datum, request, ActorNaam(user), Actor(user), Branch(user),
        cancellationToken), http, dto => dto.Version);
    }).WithSummary("Dag goedkeuren: regels en bedragen vast, bonnen op Verwerkt (versie in de body)")
      .Produces<UrenstaatDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412);

    group.MapPost("/verkoop/urenstaten/{werkopdrachtId:guid}/{datum}/heropen", async (Guid werkopdrachtId, DateOnly datum,
      ClaimsPrincipal user, HttpContext http, VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagVerkoop(user)) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.HeropenAsync(werkopdrachtId, datum, precondition.Version!.Value, Actor(user), Branch(user),
        cancellationToken), http, dto => dto.Version);
    }).WithSummary("Goedgekeurde dag heropenen met If-Match (niet als hij op een proforma staat)")
      .Produces<UrenstaatDto>(200).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

    group.MapPut("/werkbonnen/{id:guid}/verkoop", async (Guid id, WerkbonVerkoopWriteRequest request, ClaimsPrincipal user,
      HttpContext http, VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagVerkoop(user)) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.SaveWerkbonVerkoopAsync(id, precondition.Version!.Value, request, Actor(user), Branch(user),
        cancellationToken), http, dto => dto.Version);
    }).WithSummary("Verkoop-uren en functie van een werkbon met If-Match")
      .Produces<WerkbonRegistratieDto>(200).Produces(400).Produces(401).Produces(403).Produces(412).Produces(428);

    group.MapGet("/medewerkers/{id}/contract", async (string id, ClaimsPrincipal user, HttpContext http,
      VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.medewerkers", PlanningNiveau.Bekijk)) return Results.Forbid();
      var dto = await repository.ContractAsync(id, cancellationToken);
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("Contract, uurloon en standaardfunctie van een medewerker (versie 0 = nog niet vastgelegd)")
      .Produces<MedewerkerContractDto>(200).Produces(401).Produces(403);

    group.MapPut("/medewerkers/{id}/contract", async (string id, MedewerkerContractWriteRequest request, ClaimsPrincipal user,
      HttpContext http, VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.medewerkers", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.SaveContractAsync(id, precondition.Version!.Value, request, Actor(user), cancellationToken),
        http, dto => dto.Version);
    }).WithSummary("Contract, uurloon en standaardfunctie opslaan met If-Match (If-None-Match: * = eerste keer)")
      .Produces<MedewerkerContractDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapGet("/materieel/{id:guid}/prijs", async (Guid id, ClaimsPrincipal user, HttpContext http,
      VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.materieel", PlanningNiveau.Bekijk)) return Results.Forbid();
      var dto = await repository.PrijsAsync(id, cancellationToken);
      if (dto is null) return Results.NotFound();
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("Prijzen van een machine (per uur, dag of week)")
      .Produces<MaterieelPrijsDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPut("/materieel/{id:guid}/prijs", async (Guid id, MaterieelPrijsWriteRequest request, ClaimsPrincipal user,
      HttpContext http, VerkoopRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.materieel", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = IfMatch(http);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.SavePrijsAsync(id, precondition.Version!.Value, request, Actor(user), cancellationToken),
        http, dto => dto.Version);
    }).WithSummary("Prijzen van een machine opslaan met If-Match (If-None-Match: * = eerste keer)")
      .Produces<MaterieelPrijsDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    // Tariefafspraken: per categorie vastgelegd, per stuk gekoppeld met één standaard.
    group.MapGet("/materieel/{id:guid}/tarieven", async (Guid id, ClaimsPrincipal user, HttpContext http,
      MaterieelTariefRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.materieel", PlanningNiveau.Bekijk)) return Results.Forbid();
      var dto = await repository.TarievenAsync(id, cancellationToken);
      if (dto is null) return Results.NotFound();
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("Tariefafspraken van de categorie van een stuk, met koppeling en standaard voor dat stuk")
      .Produces<MaterieelTarievenDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPut("/materieel/{id:guid}/tarieven", async (Guid id, MaterieelTariefKoppelingWriteRequest request, ClaimsPrincipal user,
      HttpContext http, MaterieelTariefRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.materieel", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      return Uitslag(await repository.SaveKoppelingenAsync(id, precondition.Version!.Value, request, cancellationToken),
        http, dto => dto.Version);
    }).WithSummary("Welke afspraken voor een stuk gelden en welke de standaard is, opslaan met If-Match")
      .Produces<MaterieelTarievenDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    // Lijsten › Materieeltarieven (eigen onderdeel in Rollen & rechten); wie Materieel mag bewerken, mag ook afspraken toevoegen op de kaart.
    group.MapGet("/materieel-tarieven", async (ClaimsPrincipal user, HttpContext http, MaterieelTariefRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagTarieven(user, PlanningNiveau.Bekijk)) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.LijstAsync(null, cancellationToken));
    }).WithSummary("Alle tariefafspraken voor materieel met categorie en aantal gekoppelde stukken")
      .Produces<List<MaterieelTariefLijstDto>>(200).Produces(401).Produces(403);

    group.MapGet("/materieel-tarieven/categorieen", async (ClaimsPrincipal user, HttpContext http, MaterieelTariefRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagTarieven(user, PlanningNiveau.Bekijk)) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.CategorieenAsync(cancellationToken));
    }).WithSummary("Materieelcategorieën om een afspraak in vast te leggen")
      .Produces<List<MaterieelCategorieKeuzeDto>>(200).Produces(401).Produces(403);

    group.MapGet("/materieel-tarieven/{id:guid}", async (Guid id, ClaimsPrincipal user, HttpContext http, MaterieelTariefRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagTarieven(user, PlanningNiveau.Bekijk)) return Results.Forbid();
      var dto = (await repository.LijstAsync(id, cancellationToken)).SingleOrDefault();
      if (dto is null) return Results.NotFound();
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("Eén tariefafspraak voor materieel")
      .Produces<MaterieelTariefLijstDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapGet("/materieel-tarieven/{id:guid}/materieel", async (Guid id, ClaimsPrincipal user, HttpContext http, MaterieelTariefRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagTarieven(user, PlanningNiveau.Bekijk)) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return await repository.StukkenAsync(id, cancellationToken) is { } stukken ? Results.Ok(stukken) : Results.NotFound();
    }).WithSummary("Materieelstukken waaraan een tariefafspraak is gekoppeld (alle vestigingen)")
      .Produces<List<MaterieelTariefStukDto>>(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("/materieel-tarieven", async (MaterieelTariefWriteRequest request, ClaimsPrincipal user,
      HttpContext http, MaterieelTariefRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagTarieven(user, PlanningNiveau.Bewerk)) return Results.Forbid();
      if (request.CategorieId is not { } categorieId) return Results.BadRequest("Kies een categorie.");
      var result = await repository.CreateAsync(categorieId, request, Actor(user), cancellationToken);
      if (result.Status == VerkoopMutatie.BestaatAl) return Results.Conflict(result.Melding);
      if (result.Status != VerkoopMutatie.Ok || result.Waarde is null) return Uitslag(result, http, dto => dto.Version);
      Etag(http, result.Waarde.Version);
      return Results.Created($"/api/planning/materieel-tarieven/{result.Waarde.Id}", result.Waarde);
    }).WithSummary("Tariefafspraak toevoegen (categorie in de body)")
      .Produces<MaterieelTariefDto>(201).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409);

    group.MapPost("/materieelcategorieen/{id:guid}/tarieven", async (Guid id, MaterieelTariefWriteRequest request, ClaimsPrincipal user,
      HttpContext http, MaterieelTariefRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagTarieven(user, PlanningNiveau.Bewerk)) return Results.Forbid();
      var result = await repository.CreateAsync(id, request, Actor(user), cancellationToken);
      if (result.Status == VerkoopMutatie.BestaatAl) return Results.Conflict(result.Melding);
      if (result.Status != VerkoopMutatie.Ok || result.Waarde is null) return Uitslag(result, http, dto => dto.Version);
      Etag(http, result.Waarde.Version);
      return Results.Created($"/api/planning/materieel-tarieven/{result.Waarde.Id}", result.Waarde);
    }).WithSummary("Tariefafspraak toevoegen aan een materieelcategorie")
      .Produces<MaterieelTariefDto>(201).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409);

    group.MapPut("/materieel-tarieven/{id:guid}", async (Guid id, MaterieelTariefWriteRequest request, ClaimsPrincipal user,
      HttpContext http, MaterieelTariefRepository repository, CancellationToken cancellationToken) =>
    {
      if (!MagTarieven(user, PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.UpdateAsync(id, precondition.Version!.Value, request, Actor(user), cancellationToken);
      if (result.Status == VerkoopMutatie.BestaatAl) return Results.Conflict(result.Melding);
      return Uitslag(result, http, dto => dto.Version);
    }).WithSummary("Tariefafspraak wijzigen met If-Match (geldt voor alle gekoppelde stukken)")
      .Produces<MaterieelTariefDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(409).Produces(412).Produces(428);

    return app;
  }

  /// <summary>Tariefafspraken: Lijsten › Materieeltarieven, of Lijsten › Materieel (op de materieelkaart).</summary>
  private static bool MagTarieven(ClaimsPrincipal user, PlanningNiveau niveau) =>
    VsvkRoles.HasPlanningRecht(user, "l.materieeltarieven", niveau) || VsvkRoles.HasPlanningRecht(user, "l.materieel", niveau);

  private static bool MagVerkoop(ClaimsPrincipal user) =>
    VsvkRoles.HasRequiredVestigingScope(user) && VsvkRoles.HasPlanningRecht(user, "wb.verkoop", PlanningNiveau.Bewerk) &&
    PlanningRechten.MagAfronden(user);

  private static IResult Uitslag<T>(VerkoopResultaat<T> result, HttpContext http, Func<T, long> versie)
  {
    switch (result.Status)
    {
      case VerkoopMutatie.Ok:
        if (result.Waarde is null) return Results.NotFound();
        Etag(http, versie(result.Waarde));
        return Results.Ok(result.Waarde);
      case VerkoopMutatie.NietGevonden: return Results.NotFound();
      case VerkoopMutatie.Conflict: return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      case VerkoopMutatie.NietCompleet: return Results.Conflict("Nog niet compleet: " + result.Melding);
      case VerkoopMutatie.OpProforma: return Results.Conflict("Deze dag staat op een proforma: trek die eerst in.");
      case VerkoopMutatie.OpSelfbill: return Results.Conflict("Uren van deze dag staan op een self-bill: trek die eerst in.");
      default: return Results.BadRequest("Controleer de invoer.");
    }
  }

  private static void Etag(HttpContext http, long version)
  {
    http.Response.Headers.ETag = StrongEtag.Format(version);
    http.Response.Headers.CacheControl = "private, no-store";
  }

  /// <summary>If-Match met de versie; aanmaken (nog geen rij) met If-None-Match: * → versie 0.</summary>
  private static IfMatchParseResult IfMatch(HttpContext http) =>
    http.Request.Headers.IfNoneMatch.ToString().Trim() == "*" && !http.Request.Headers.ContainsKey("If-Match")
      ? new IfMatchParseResult(0, StatusCodes.Status200OK)
      : IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);

  private static string? Branch(ClaimsPrincipal user) =>
    VsvkRoles.HasOrganizationWideAccess(user) ? null : VsvkRoles.GetVestiging(user);

  private static string Actor(ClaimsPrincipal user) =>
    user.FindFirstValue("sub") ?? user.FindFirstValue(ClaimTypes.NameIdentifier)
    ?? throw new InvalidOperationException("Het geauthenticeerde token mist de subjectclaim.");

  private static string ActorNaam(ClaimsPrincipal user) =>
    user.FindFirstValue("name") ?? user.FindFirstValue("preferred_username") ?? user.Identity?.Name ?? Actor(user);
}
