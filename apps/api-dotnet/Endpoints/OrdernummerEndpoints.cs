using System.Security.Claims;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Endpoints;

/// <summary>
/// Lijsten › Ordernummers. Bekijken: l.ordernummers Bekijk (of proforma Bekijk). Toevoegen: l.ordernummers Bewerk, of proforma afronden
/// (nieuw ordernummer vanuit de verdeling). Wijzigen: l.ordernummers Bewerk met If-Match. Verwijderen bestaat niet: Actief uit.
/// </summary>
public static class OrdernummerEndpoints
{
  public static WebApplication MapOrdernummerEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning").RequireAuthorization(VsvkRoles.Default);

    group.MapGet("/ordernummers", async (int? klantId, ClaimsPrincipal user, HttpContext http, OrdernummerRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagLezen(user)) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.LijstAsync(klantId, cancellationToken));
    }).WithSummary("Ordernummers per klant, optioneel gefilterd op klant").Produces<List<OrdernummerDto>>(200).Produces(401).Produces(403);

    group.MapGet("/ordernummers/klanten", async (ClaimsPrincipal user, HttpContext http, OrdernummerRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagLezen(user)) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.KlantenAsync(cancellationToken));
    }).WithSummary("Klanten om een ordernummer aan te koppelen").Produces<List<OrdernummerKlantDto>>(200).Produces(401).Produces(403);

    group.MapGet("/ordernummers/{id:guid}", async (Guid id, ClaimsPrincipal user, HttpContext http, OrdernummerRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (!MagLezen(user)) return Results.Forbid();
      var dto = await repository.GetAsync(id, cancellationToken);
      if (dto is null) return Results.NotFound();
      Etag(http, dto.Version);
      return Results.Ok(dto);
    }).WithSummary("Eén ordernummer").Produces<OrdernummerDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("/ordernummers", async (OrdernummerWriteRequest request, ClaimsPrincipal user, HttpContext http, OrdernummerRepository repository,
      CancellationToken cancellationToken) =>
    {
      var magLijst = VsvkRoles.HasPlanningRecht(user, "l.ordernummers", PlanningNiveau.Bewerk);
      var magProforma = VsvkRoles.HasRequiredVestigingScope(user) && VsvkRoles.HasPlanningRecht(user, "wb.proforma", PlanningNiveau.Bewerk)
        && PlanningRechten.MagAfronden(user);
      if (!magLijst && !magProforma) return Results.Forbid();
      var result = await repository.MaakAsync(request, cancellationToken);
      if (result.Status == FacturatieMutatie.Dubbel) return Results.Conflict(result.Melding);
      if (result.Status != FacturatieMutatie.Ok || result.Waarde is null) return Results.BadRequest(result.Melding ?? "Vul klant en ordernummer in.");
      Etag(http, result.Waarde.Version);
      return Results.Created($"/api/planning/ordernummers/{result.Waarde.Id}", result.Waarde);
    }).WithSummary("Ordernummer toevoegen (uniek per klant)").Produces<OrdernummerDto>(201).Produces(400).Produces(401).Produces(403).Produces(409);

    group.MapPut("/ordernummers/{id:guid}", async (Guid id, OrdernummerWriteRequest request, ClaimsPrincipal user, HttpContext http,
      OrdernummerRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "l.ordernummers", PlanningNiveau.Bewerk)) return Results.Forbid();
      var precondition = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var result = await repository.WijzigAsync(id, precondition.Version!.Value, request, cancellationToken);
      switch (result.Status)
      {
        case FacturatieMutatie.Ok when result.Waarde is not null:
          Etag(http, result.Waarde.Version);
          return Results.Ok(result.Waarde);
        case FacturatieMutatie.NietGevonden: return Results.NotFound();
        case FacturatieMutatie.Conflict: return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
        case FacturatieMutatie.Dubbel: return Results.Conflict(result.Melding);
        default: return Results.BadRequest(result.Melding ?? "Vul klant en ordernummer in.");
      }
    }).WithSummary("Ordernummer wijzigen met If-Match").Produces<OrdernummerDto>(200).Produces(400).Produces(401).Produces(403).Produces(404)
      .Produces(409).Produces(412).Produces(428);

    return app;
  }

  private static bool MagLezen(ClaimsPrincipal user) =>
    VsvkRoles.HasPlanningRecht(user, "l.ordernummers", PlanningNiveau.Bekijk) || VsvkRoles.HasPlanningRecht(user, "wb.proforma", PlanningNiveau.Bekijk);

  private static void Etag(HttpContext http, long version)
  {
    http.Response.Headers.ETag = StrongEtag.Format(version);
    http.Response.Headers.CacheControl = "private, no-store";
  }
}
