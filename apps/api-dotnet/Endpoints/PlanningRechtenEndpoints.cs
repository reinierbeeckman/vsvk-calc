using Microsoft.EntityFrameworkCore;
using System.Security.Claims;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;
using Vsvk.Api.Services;

namespace Vsvk.Api.Endpoints;

/// <summary>
/// Rollen &amp; rechten (alleen de beheerder) en Instellingen van de planning. De rol van een gebruiker volgt uit
/// Keycloak: een realmrol die (lowercase) exact gelijk is aan de rolnaam hieronder geeft die rol.
/// </summary>
public static class PlanningRechtenEndpoints
{
  public static WebApplication MapPlanningRechtenEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning").RequireAuthorization(VsvkRoles.Default);

    group.MapGet("/rechten/mij", async (ClaimsPrincipal user, HttpContext http, VsvkDbContext context, VestigingCache vestigingen, CancellationToken cancellationToken) =>
    {
      var rechten = PlanningRechten.Lees(user);
      http.Response.Headers.CacheControl = "private, no-store";
      /* vestiging uit Keycloak: een id of een naam; hier opgezocht zodat de app hem als standaard kan invullen */
      var claim = VsvkRoles.GetVestiging(user)?.Trim();
      Guid? vestigingId = null; string? vestiging = null;
      if (!string.IsNullOrEmpty(claim))
      {
        var match = Guid.TryParse(claim, out var id)
          ? await context.Vestigingen.AsNoTracking().Where(item => item.Id == id).Select(item => new { item.Id, item.Naam }).FirstOrDefaultAsync(cancellationToken)
          : await context.Vestigingen.AsNoTracking().Where(item => item.Naam.ToLower() == claim.ToLower()).Select(item => new { item.Id, item.Naam }).FirstOrDefaultAsync(cancellationToken);
        vestigingId = match?.Id; vestiging = match?.Naam ?? claim;
      }
      return Results.Ok(new PlanningMijnRechtenDto(rechten.Rollen.ToList(), rechten.Beheerder,
        rechten.Rechten.ToDictionary(item => item.Key, item => PlanningRechten.Tekst(item.Value), StringComparer.Ordinal), vestigingId, vestiging,
        // ter controle van de Keycloak-instelling: waar de vestiging vandaan komt en welke groepen in het token staan
        VsvkRoles.HasOrganizationWideAccess(user) ? "directie (alle vestigingen)"
          : string.IsNullOrEmpty(claim) ? "geen" : user.FindFirst("vestiging")?.Issuer == "vsvk-groep" ? "groep" : "attribuut",
        VsvkRoles.Groepen(user),
        // alleen als er geen vestiging gevonden is: de namen waarmee een groep moet overeenkomen
        vestigingId is null && !VsvkRoles.HasOrganizationWideAccess(user)
          ? (await vestigingen.GetAsync(cancellationToken)).Select(v => v.Naam).Order().ToList() : null));
    }).WithSummary("Eigen rollen en rechten in de planning (volgens Keycloak-rollen)")
      .Produces<PlanningMijnRechtenDto>(200).Produces(401).Produces(403);

    group.MapGet("/rechten", async (ClaimsPrincipal user, HttpContext http, PlanningRechtenRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.IsPlanningBeheerder(user)) return Results.Forbid();
      var matrix = await repository.GetMatrixAsync(cancellationToken);
      SetEtag(http, matrix.Version);
      return Results.Ok(ToDto(matrix));
    }).WithSummary("Rollen en rechtenmatrix ophalen (beheerder)")
      .Produces<PlanningRechtenDto>(200).Produces(401).Produces(403);

    group.MapPut("/rechten/{rolId}", async (string rolId, PlanningRechtenWriteRequest request, ClaimsPrincipal user,
      HttpContext http, PlanningRechtenRepository repository, PlanningRechtenCache cache, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.IsPlanningBeheerder(user)) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var rechten = new Dictionary<string, PlanningNiveau>(StringComparer.Ordinal);
      foreach (var (onderdeel, waarde) in request.Onderdelen ?? new Dictionary<string, string>())
      {
        if (!PlanningRechten.IsOnderdeel(onderdeel) || !PlanningRechten.TryParse(waarde, out var niveau))
          return Results.BadRequest("Onbekend onderdeel of recht. Kies geen, bekijk of bewerk.");
        rechten[onderdeel] = niveau;
      }
      var result = await repository.SetRechtenAsync(rolId, rechten, precondition.Version!.Value, Actor(user), cancellationToken);
      return Resultaat(result, http, cache);
    }).WithSummary("Rechten van één rol wijzigen met If-Match")
      .Produces<PlanningVersionDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPost("/rollen", async (PlanningRolCreateRequest request, ClaimsPrincipal user, HttpContext http,
      PlanningRechtenRepository repository, PlanningRechtenCache cache, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.IsPlanningBeheerder(user)) return Results.Forbid();
      if (string.IsNullOrWhiteSpace(request.Naam)) return Results.BadRequest("Typ eerst een naam.");
      var result = await repository.AddRolAsync(request.Naam, Actor(user), cancellationToken);
      if (result.Status == PlanningRechtenMutatie.Ok)
      {
        cache.Invalidate();
        SetEtag(http, result.Version!.Value);
        return Results.Created($"/api/planning/rechten/{result.Id}", new PlanningVersionDto(result.Version.Value, result.Id));
      }
      return Resultaat(result, http, cache);
    }).WithSummary("Rol toevoegen; alle onderdelen op Bekijken")
      .Produces<PlanningVersionDto>(201).Produces(400).Produces(401).Produces(403).Produces(409);

    group.MapDelete("/rollen/{rolId}", async (string rolId, ClaimsPrincipal user, HttpContext http,
      PlanningRechtenRepository repository, PlanningRechtenCache cache, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.IsPlanningBeheerder(user)) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.DeleteRolAsync(rolId, precondition.Version!.Value, Actor(user), cancellationToken);
      return Resultaat(result, http, cache);
    }).WithSummary("Eigen rol verwijderen met If-Match")
      .Produces<PlanningVersionDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPost("/rechten/standaard", async (ClaimsPrincipal user, HttpContext http,
      PlanningRechtenRepository repository, PlanningRechtenCache cache, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.IsPlanningBeheerder(user)) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.ResetAsync(precondition.Version!.Value, Actor(user), cancellationToken);
      return Resultaat(result, http, cache);
    }).WithSummary("Alle rechten terug naar de standaard met If-Match")
      .Produces<PlanningVersionDto>(200).Produces(401).Produces(403).Produces(412).Produces(428);

    group.MapGet("/instellingen", async (ClaimsPrincipal user, HttpContext http, PlanningInstellingenRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.instellingen", PlanningNiveau.Bekijk)) return Results.Forbid();
      var result = await repository.GetAsync(cancellationToken);
      SetEtag(http, result.Version);
      return Results.Ok(result);
    }).WithSummary("Instellingen van de planning ophalen")
      .Produces<PlanningInstellingenDto>(200).Produces(401).Produces(403);

    group.MapPut("/instellingen", async (PlanningInstellingenWriteRequest request, ClaimsPrincipal user, HttpContext http,
      PlanningInstellingenRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.instellingen", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (!PlanningInstellingenRepository.Geldig(request)) return Results.BadRequest("Controleer de waarden: één of meer liggen buiten het toegestane bereik.");
      var result = await repository.SaveAsync(request, precondition.Version!.Value, Actor(user), cancellationToken);
      return InstellingenResultaat(result, http);
    }).WithSummary("Instellingen van de planning wijzigen met If-Match")
      .Produces<PlanningInstellingenDto>(200).Produces(400).Produces(401).Produces(403).Produces(412).Produces(428);

    group.MapPut("/instellingen/vaardigheden", async (PlanningVaardighedenWriteRequest request, ClaimsPrincipal user,
      HttpContext http, PlanningInstellingenRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.instellingen", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.SaveVaardighedenAsync(request.Namen ?? [], precondition.Version!.Value,
        Actor(user), cancellationToken);
      return InstellingenResultaat(result, http);
    }).WithSummary("Vaardigheden in de skillmatrix vervangen met If-Match")
      .Produces<PlanningInstellingenDto>(200).Produces(400).Produces(401).Produces(403).Produces(409).Produces(412).Produces(428);

    group.MapPut("/instellingen/materieelcategorieen", async (PlanningMaterieelcategorieenWriteRequest request,
      ClaimsPrincipal user, HttpContext http, PlanningInstellingenRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.instellingen", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.SaveMaterieelcategorieenAsync(request.Namen ?? [], precondition.Version!.Value,
        Actor(user), cancellationToken);
      return InstellingenResultaat(result, http);
    }).WithSummary("Materieelcategorieën vervangen (volgorde, hernoemen) met If-Match")
      .Produces<PlanningInstellingenDto>(200).Produces(400).Produces(401).Produces(403).Produces(409).Produces(412).Produces(428);

    return app;
  }

  private static PlanningRechtenDto ToDto(PlanningRechtenMatrix matrix) => new(
    matrix.Rollen.Select(rol => new PlanningRolDto(rol.Id, rol.Naam, rol.Vast, rol.Standaard)).ToList(),
    matrix.Rechten.ToDictionary(
      rol => rol.Key,
      rol => rol.Value.ToDictionary(item => item.Key, item => PlanningRechten.Tekst(item.Value), StringComparer.Ordinal),
      StringComparer.Ordinal),
    matrix.Version);

  private static IResult Resultaat(PlanningRechtenMutatieResultaat result, HttpContext http, PlanningRechtenCache cache)
  {
    switch (result.Status)
    {
      case PlanningRechtenMutatie.Ok:
        cache.Invalidate();
        SetEtag(http, result.Version!.Value);
        return Results.Ok(new PlanningVersionDto(result.Version.Value, result.Id));
      case PlanningRechtenMutatie.Conflict:
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      case PlanningRechtenMutatie.NietGevonden:
        return Results.NotFound();
      case PlanningRechtenMutatie.BestaatAl:
        return Results.Conflict("Die rol bestaat al.");
      default:
        return Results.BadRequest("Deze wijziging kan niet: de beheerder mag altijd alles en standaardrollen blijven bestaan.");
    }
  }

  private static IResult InstellingenResultaat(PlanningInstellingenMutatieResultaat result, HttpContext http)
  {
    switch (result.Status)
    {
      case PlanningInstellingenMutatie.Ok:
        SetEtag(http, result.Instellingen!.Version);
        return Results.Ok(result.Instellingen);
      case PlanningInstellingenMutatie.Conflict:
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      case PlanningInstellingenMutatie.InGebruik:
        return Results.Conflict("Nog in gebruik (bij medewerkers, machines of werkopdrachten), haal dit eerst daar weg: " +
          string.Join(", ", result.InGebruik ?? []) + ".");
      default:
        return Results.BadRequest("Controleer de invoer.");
    }
  }

  private static void SetEtag(HttpContext http, long version)
  {
    http.Response.Headers.ETag = StrongEtag.Format(version);
    http.Response.Headers.CacheControl = "private, no-store";
  }

  private static IfMatchParseResult ReadIfMatch(HttpRequest request) =>
    IfMatchParser.Parse(request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);

  private static string Actor(ClaimsPrincipal user) =>
    user.FindFirstValue("sub") ?? user.FindFirstValue(ClaimTypes.NameIdentifier)
    ?? throw new InvalidOperationException("Het geauthenticeerde token mist de subjectclaim.");
}
