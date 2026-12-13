using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Endpoints;

/// <summary>
/// Memo's op het planbord. Lezen: Planbord bekijken. Toevoegen, afvinken en verwijderen: Planbord bewerken.
/// Wie niet organisatiebreed werkt, ziet en schrijft alleen memo's van de eigen vestiging (en memo's zonder vestiging).
/// </summary>
public static class PlanbordMemoEndpoints
{
  public static WebApplication MapPlanbordMemoEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning/planbord/memos").RequireAuthorization(VsvkRoles.Default);

    group.MapGet("", async (DateOnly datum, Guid? vestigingId, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      PlanbordMemoRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "pb.bord", PlanningNiveau.Bekijk)) return Results.Forbid();
      var (vest, alle, mag) = await BereikAsync(user, db, vestigingId, cancellationToken);
      if (!mag) return Results.Forbid();
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(await repository.DagAsync(datum, vest, alle, cancellationToken));
    }).WithSummary("Memo's voor een plandag: open memo's tot en met die dag en de afgevinkte van die dag")
      .Produces<List<PlanbordMemoDto>>(200).Produces(401).Produces(403);

    group.MapPost("", async (PlanbordMemoMaakRequest request, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      PlanbordMemoRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "pb.bord", PlanningNiveau.Bewerk)) return Results.Forbid();
      if (string.IsNullOrWhiteSpace(request.Tekst) || request.Tekst.Trim().Length > 1000) return Results.BadRequest("Typ een memo (maximaal 1000 tekens).");
      var (vest, _, mag) = await BereikAsync(user, db, request.VestigingId, cancellationToken);
      if (!mag) return Results.Forbid();
      var memo = await repository.MaakAsync(request, vest, Naam(user), cancellationToken);
      if (memo is null) return Results.BadRequest("Onbekende werkopdracht of vestiging.");
      http.Response.Headers.ETag = memo.ETag;
      return Results.Created($"/api/planning/planbord/memos/{memo.Id}", memo);
    }).WithSummary("Memo toevoegen aan een plandag").Produces<PlanbordMemoDto>(201).Produces(400).Produces(401).Produces(403);

    group.MapPut("/{id:guid}/klaar", async (Guid id, PlanbordMemoKlaarRequest request, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      PlanbordMemoRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "pb.bord", PlanningNiveau.Bewerk)) return Results.Forbid();
      var match = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!match.IsValid) return Results.StatusCode(match.StatusCode);
      if (await GeenToegangAsync(id, user, db, repository, cancellationToken) is { } weiger) return weiger;
      var (gevonden, conflict, memo) = await repository.KlaarAsync(id, match.Version!.Value, request.Klaar, Naam(user), cancellationToken);
      if (!gevonden) return Results.NotFound();
      if (conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      http.Response.Headers.ETag = memo!.ETag;
      return Results.Ok(memo);
    }).WithSummary("Memo afvinken of weer openzetten (If-Match)").Produces<PlanbordMemoDto>(200).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapDelete("/{id:guid}", async (Guid id, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      PlanbordMemoRepository repository, CancellationToken cancellationToken) =>
    {
      if (!VsvkRoles.HasPlanningRecht(user, "pb.bord", PlanningNiveau.Bewerk)) return Results.Forbid();
      var match = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!match.IsValid) return Results.StatusCode(match.StatusCode);
      if (await GeenToegangAsync(id, user, db, repository, cancellationToken) is { } weiger) return weiger;
      var (gevonden, conflict) = await repository.VerwijderAsync(id, match.Version!.Value, cancellationToken);
      if (!gevonden) return Results.NotFound();
      return conflict ? Results.StatusCode(StatusCodes.Status412PreconditionFailed) : Results.NoContent();
    }).WithSummary("Memo verwijderen (If-Match)").Produces(204).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    return app;
  }

  /// <summary>Vestigingsbereik: directie kiest (of ziet alles), anderen alleen de eigen vestiging.</summary>
  private static async Task<(Guid? Vestiging, bool Alle, bool Mag)> BereikAsync(ClaimsPrincipal user, VsvkDbContext db, Guid? gevraagd, CancellationToken cancellationToken)
  {
    if (VsvkRoles.HasOrganizationWideAccess(user)) return (gevraagd, gevraagd is null, true);
    var eigen = await EigenVestigingAsync(user, db, cancellationToken);
    return eigen is null ? (null, false, false) : (eigen, false, true);
  }

  private static async Task<Guid?> EigenVestigingAsync(ClaimsPrincipal user, VsvkDbContext db, CancellationToken cancellationToken)
  {
    var claim = VsvkRoles.GetVestiging(user)?.Trim();
    if (string.IsNullOrEmpty(claim)) return null;
    if (Guid.TryParse(claim, out var id)) return id;
    var lower = claim.ToLower();
    return await db.Vestigingen.AsNoTracking().Where(item => item.Naam.ToLower() == lower).Select(item => (Guid?)item.Id).FirstOrDefaultAsync(cancellationToken);
  }

  private static async Task<IResult?> GeenToegangAsync(Guid id, ClaimsPrincipal user, VsvkDbContext db, PlanbordMemoRepository repository, CancellationToken cancellationToken)
  {
    var memo = await repository.GetAsync(id, cancellationToken);
    if (memo is null) return Results.NotFound();
    if (VsvkRoles.HasOrganizationWideAccess(user) || memo.VestigingId is null) return null;
    return memo.VestigingId == await EigenVestigingAsync(user, db, cancellationToken) ? null : Results.Forbid();
  }

  private static string Naam(ClaimsPrincipal user) =>
    user.FindFirstValue("name") ?? user.FindFirstValue("preferred_username") ?? user.Identity?.Name ?? "onbekend";
}
