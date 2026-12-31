using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;

namespace Vsvk.Api.Endpoints;

/// <summary>
/// Bevindingen uit het testen. Iedere ingelogde gebruiker leest, meldt en reageert binnen de eigen vestiging; developer en
/// directie zien alle vestigingen. Elke status zetten mag de developer (Keycloak-rol development) en de beheerder uit Rollen &amp; rechten; de melder mag een eigen
/// bevinding sluiten, heropenen of na een mislukte test terugzetten (zie <see cref="MelderMag"/>).
/// </summary>
public static class BevindingEndpoints
{
  public const int MaximumAfbeelding = 1024 * 1024;
  private static readonly string[] Soorten = ["fout", "wens", "vraag"];
  private static readonly string[] Ernsten = ["blokkeert", "vervelend", "klein"];
  private static readonly string[] Statussen = ["nieuw", "behandeling", "vraag", "testen", "afgerond", "afgewezen"];

  public static WebApplication MapBevindingEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/planning/bevindingen").RequireAuthorization(VsvkRoles.Default);

    group.MapGet("", async (Guid? vestigingId, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      BevindingRepository repository, CancellationToken cancellationToken) =>
    {
      http.Response.Headers.CacheControl = "private, no-store";
      var bereik = await BereikAsync(user, db, cancellationToken);
      if (bereik is null) return GeenVestiging();
      var gekozen = bereik.Alles ? vestigingId : bereik.Eigen;
      var doel = gekozen ?? bereik.Eigen;
      var naam = doel is null ? null : await db.Vestigingen.AsNoTracking().Where(item => item.Id == doel).Select(item => item.Naam).FirstOrDefaultAsync(cancellationToken);
      return Results.Ok(new BevindingenLijstDto(MagStatus(user), naam, await repository.LijstAsync(bereik, gekozen, cancellationToken), IsDeveloper(user)));
    }).WithSummary("Bevindingen van de eigen vestiging (developer en directie: gekozen of alle vestigingen)")
      .Produces<BevindingenLijstDto>(200).Produces(401).Produces(403);

    group.MapGet("/{id:guid}", async (Guid id, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      BevindingRepository repository, CancellationToken cancellationToken) =>
    {
      http.Response.Headers.CacheControl = "private, no-store";
      var bereik = await BereikAsync(user, db, cancellationToken);
      if (bereik is null) return GeenVestiging();
      return Antwoord(http, await repository.GetAsync(id, bereik, cancellationToken));
    }).WithSummary("Bevinding met reacties en verloop").Produces<BevindingDetailDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapGet("/{id:guid}/afbeelding", async (Guid id, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      BevindingRepository repository, CancellationToken cancellationToken) =>
    {
      http.Response.Headers.CacheControl = "private, no-store";
      http.Response.Headers.XContentTypeOptions = "nosniff";
      var bereik = await BereikAsync(user, db, cancellationToken);
      if (bereik is null) return GeenVestiging();
      return await repository.AfbeeldingAsync(id, bereik, cancellationToken) is { } beeld ? Results.File(beeld.Inhoud, beeld.Type) : Results.NotFound();
    }).WithSummary("Schermafbeelding bij een bevinding").Produces(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("", async (BevindingMaakRequest request, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      BevindingRepository repository, CancellationToken cancellationToken) =>
    {
      if (Fout(request) is { } fout) return Results.BadRequest(fout);
      (byte[], string)? afbeelding = null;
      if (!string.IsNullOrEmpty(request.Afbeelding))
      {
        afbeelding = LeesAfbeelding(request.Afbeelding);
        if (afbeelding is null) return Results.BadRequest("De schermafbeelding moet een PNG-, JPG- of WebP-bestand van maximaal 1 MB zijn.");
      }
      var bereik = await BereikAsync(user, db, cancellationToken);
      if (bereik is null) return GeenVestiging();
      var vestiging = (bereik.Alles ? request.VestigingId : null) ?? bereik.Eigen;
      if (vestiging is null) return Results.BadRequest("Kies eerst bovenin een vestiging voor deze bevinding.");
      var id = await repository.MaakAsync(request, vestiging.Value, bereik.Ik, Naam(user), afbeelding, cancellationToken);
      if (id is null) return Results.BadRequest("Onbekende vestiging.");
      var detail = await repository.GetAsync(id.Value, bereik, cancellationToken);
      http.Response.Headers.ETag = detail!.Bevinding.ETag;
      return Results.Created($"/api/planning/bevindingen/{id}", detail);
    }).WithMetadata(new RequestSizeLimitAttribute(2 * MaximumAfbeelding))
      .WithSummary("Bevinding melden").Produces<BevindingDetailDto>(201).Produces(400).Produces(401).Produces(403);

    group.MapPost("/{id:guid}/reacties", async (Guid id, BevindingReactieRequest request, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      BevindingRepository repository, CancellationToken cancellationToken) =>
    {
      var tekst = request.Tekst?.Trim();
      if (string.IsNullOrEmpty(tekst) || tekst.Length > 2000) return Results.BadRequest("Typ een reactie (maximaal 2000 tekens).");
      var bereik = await BereikAsync(user, db, cancellationToken);
      if (bereik is null) return GeenVestiging();
      if (await repository.GetAsync(id, bereik, cancellationToken) is null) return Results.NotFound();
      await repository.ReactieAsync(id, tekst, Naam(user), cancellationToken);
      return Antwoord(http, await repository.GetAsync(id, bereik, cancellationToken));
    }).WithSummary("Reageren op een bevinding").Produces<BevindingDetailDto>(200).Produces(400).Produces(401).Produces(403).Produces(404);

    group.MapPut("/{id:guid}/status", async (Guid id, BevindingStatusRequest request, ClaimsPrincipal user, VsvkDbContext db, HttpContext http,
      BevindingRepository repository, CancellationToken cancellationToken) =>
    {
      var match = IfMatchParser.Parse(http.Request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);
      if (!match.IsValid) return Results.StatusCode(match.StatusCode);
      if (!Statussen.Contains(request.Status)) return Results.BadRequest("Onbekende status.");
      var bereik = await BereikAsync(user, db, cancellationToken);
      if (bereik is null) return GeenVestiging();
      if (await repository.GetAsync(id, bereik, cancellationToken) is not { Bevinding: var huidig }) return Results.NotFound();
      if (!MagStatus(user) && !huidig.VanMij) return GeenStatus();
      // Eerst de versie: of de melder deze stap mag zetten hangt af van de status die hij op zijn scherm zag.
      if (huidig.Version != match.Version!.Value) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      if (!MagStatus(user) && !MelderMag(huidig.Status, request.Status!)) return GeenStatus();
      if (!await repository.StatusAsync(id, match.Version!.Value, request.Status!, Naam(user), cancellationToken))
        return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      return Antwoord(http, await repository.GetAsync(id, bereik, cancellationToken));
    }).WithSummary("Status wijzigen (rol development of beheerder, of de melder voor sluiten en heropenen; If-Match)")
      .Produces<BevindingDetailDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    return app;
  }

  public static bool MagStatus(ClaimsPrincipal user) => IsDeveloper(user) || VsvkRoles.IsPlanningBeheerder(user);

  private static bool IsDeveloper(ClaimsPrincipal user) => VsvkRoles.IsApplicationUser(user) && user.IsInRole(VsvkRoles.Development);

  /// <summary>Wat de melder met een eigen bevinding mag: sluiten zolang die open is, en na testen of sluiten terug naar de developer.</summary>
  public static bool MelderMag(string van, string naar) => (van, naar) switch
  {
    ("afgerond" or "afgewezen", "afgerond") => false,
    (_, "afgerond") => true,
    ("testen" or "afgerond", "behandeling") => true,
    _ => false
  };

  private static IResult GeenStatus() =>
    Results.Problem("Alleen de developer of beheerder kan deze status zetten. De melder kan een eigen bevinding sluiten of heropenen.", statusCode: StatusCodes.Status403Forbidden);

  /// <summary>Bepaalt het type uit de eerste bytes, niet uit wat de browser zegt. Null = geen geldige afbeelding of te groot.</summary>
  public static (byte[] Inhoud, string Type)? LeesAfbeelding(string base64)
  {
    var buffer = new byte[MaximumAfbeelding + 3];
    if (base64.Length > buffer.Length / 3 * 4 + 4 || !Convert.TryFromBase64String(base64, buffer, out var lengte) || lengte is < 12 or > MaximumAfbeelding) return null;
    var inhoud = buffer.AsSpan(0, lengte);
    var type = inhoud.StartsWith((ReadOnlySpan<byte>)[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) ? "image/png"
      : inhoud.StartsWith((ReadOnlySpan<byte>)[0xFF, 0xD8, 0xFF]) ? "image/jpeg"
      : inhoud.StartsWith("RIFF"u8) && inhoud[8..].StartsWith("WEBP"u8) ? "image/webp" : null;
    return type is null ? null : (inhoud.ToArray(), type);
  }

  private static string? Fout(BevindingMaakRequest request) =>
    string.IsNullOrWhiteSpace(request.Titel) || request.Titel.Trim().Length > 120 ? "Vul in wat er misgaat of wat je anders wilt (maximaal 120 tekens)."
    : request.Omschrijving?.Trim().Length > 4000 ? "De uitleg mag maximaal 4000 tekens zijn."
    : string.IsNullOrWhiteSpace(request.Scherm) || request.Scherm.Trim().Length > 40 ? "Kies het scherm waar het om gaat."
    : !Soorten.Contains(request.Soort) ? "Kies de soort: fout, wens of vraag."
    : !Ernsten.Contains(request.Ernst) ? "Kies hoe erg het is." : null;

  /// <summary>Null = geen toegang: niet organisatiebreed en geen bekende vestiging bij deze gebruiker.</summary>
  private static async Task<BevindingBereik?> BereikAsync(ClaimsPrincipal user, VsvkDbContext db, CancellationToken cancellationToken)
  {
    var ik = user.FindFirstValue("sub") ?? user.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(ik)) return null;
    Guid? eigen = null;
    var claim = VsvkRoles.GetVestiging(user)?.Trim();
    if (Guid.TryParse(claim, out var id)) eigen = id;
    else if (!string.IsNullOrEmpty(claim))
    {
      var lower = claim.ToLower();
      eigen = await db.Vestigingen.AsNoTracking().Where(item => item.Naam.ToLower() == lower).Select(item => (Guid?)item.Id).FirstOrDefaultAsync(cancellationToken);
    }
    // Alle statussen mogen zetten geeft de beheerder geen inzage in andere vestigingen.
    var alles = IsDeveloper(user) || VsvkRoles.HasOrganizationWideAccess(user);
    return alles || eigen is not null ? new(alles, eigen, ik) : null;
  }

  private static IResult GeenVestiging() =>
    Results.Problem("Aan je account is nog geen vestiging gekoppeld. Vraag de beheerder om dat te doen.", statusCode: StatusCodes.Status403Forbidden);

  private static IResult Antwoord(HttpContext http, BevindingDetailDto? detail)
  {
    if (detail is null) return Results.NotFound();
    http.Response.Headers.ETag = detail.Bevinding.ETag;
    return Results.Ok(detail);
  }

  private static string Naam(ClaimsPrincipal user) =>
    user.FindFirstValue("name") ?? user.FindFirstValue("preferred_username") ?? user.Identity?.Name ?? "onbekend";
}
