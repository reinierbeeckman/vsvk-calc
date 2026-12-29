using System.Security.Claims;
using System.Globalization;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Http;
using Vsvk.Api.Services;

namespace Vsvk.Api.Endpoints;

public static class TeamEndpoints
{
  private sealed record TeamDayOutRequest(DateOnly? Datum);

  public static WebApplication MapTeamEndpoints(this WebApplication app)
  {
    var group = app.MapGroup("/api/team").RequireAuthorization(VsvkRoles.Default);

    group.MapGet("/signalen", async (
      string? vestiging, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
      CancellationToken cancellationToken) =>
    {
      var zicht = TeamZicht.Van(user);
      var accessCertificaten = VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten);
      if (zicht.Geen && accessCertificaten == TeamAccess.None) return Results.Forbid();
      var branch = await ResolveBranchAsync(vestiging, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      var result = await repository.GetSignalsAsync(branch.Id, TeamScheduleRules.NetherlandsToday, zicht, cancellationToken);
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(new TeamSignalsDto(
        result.NuAfwezig,
        result.Ziek,
        result.BotstMetPlanning,
        accessCertificaten == TeamAccess.None ? 0 : result.CertVerlopen,
        accessCertificaten == TeamAccess.None ? 0 : result.CertBinnenkort,
        result.SignaalDagen,
        result.Botsingen));
    }).WithSummary("Team-signalen voor de gekozen vestiging ophalen")
      .Produces<TeamSignalsDto>(200).Produces(401).Produces(403);

    group.MapGet("/rooster", async (
      DateOnly van, int dagen, string? vestiging, ClaimsPrincipal user, HttpContext http,
      TeamRepository repository, CancellationToken cancellationToken) =>
    {
      var zicht = TeamZicht.Van(user);
      if (zicht.Geen) return Results.Forbid();
      if (dagen < 28 || dagen > 56 || dagen % 7 != 0 || van.DayOfWeek != DayOfWeek.Monday)
        return Results.BadRequest("Het rooster begint op maandag en bevat 4 tot 8 hele weken.");
      var branch = await ResolveBranchAsync(vestiging, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      var result = await repository.GetRosterAsync(van, dagen, branch.Id,
        TeamScheduleRules.NetherlandsToday, zicht, cancellationToken);
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(result);
    }).WithSummary("Rooster voor vier weken ophalen")
      .Produces<TeamRosterDto>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/certificaten", async (
      string? vestiging, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
      CancellationToken cancellationToken) =>
    {
      if (VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten) == TeamAccess.None) return Results.Forbid();
      var branch = await ResolveBranchAsync(vestiging, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      var result = await repository.GetCertificatesAsync(branch.Id, TeamScheduleRules.NetherlandsToday, cancellationToken);
      http.Response.Headers.ETag = StrongEtag.Format(result.Version);
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(result);
    }).WithSummary("Certificaten en keuringen ophalen")
      .Produces<TeamCertificatesDto>(200).Produces(401).Produces(403);

    group.MapGet("/afwezigheden/{id:guid}", async (
    Guid id, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
    CancellationToken cancellationToken) =>
    {
    var zicht = TeamZicht.Van(user);
      if (zicht.Geen) return Results.Forbid();
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
    var absence = await repository.GetAbsenceAsync(id, branch.Id, cancellationToken);
    if (absence is null) return Results.NotFound();
    if (zicht.Voor(absence.Inhuur) == TeamAccess.None) return Results.Forbid();
    SetAbsenceHeaders(http, absence);
    return Results.Ok(zicht.Masker(absence));
    }).WithSummary("Afwezigheidsmelding ophalen")
    .Produces<TeamAbsenceDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapGet("/medewerkers/{id:guid}/kaart", async (
    Guid id, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
    CancellationToken cancellationToken) =>
    {
    var zicht = TeamZicht.Van(user);
    if (zicht.Geen &&
        VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten) == TeamAccess.None) return Results.Forbid();
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
    var card = await repository.GetEmployeeCardAsync(id, branch.Id,
      TeamScheduleRules.NetherlandsToday, TeamZicht.Van(user), cancellationToken);
    if (card is null) return Results.NotFound();
    http.Response.Headers.ETag = StrongEtag.Format(card.Version);
    http.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(card);
    }).WithSummary("Medewerkerkaart ophalen")
    .Produces<TeamEmployeeCardDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapGet("/materieel/{id:guid}/kaart", async (
    Guid id, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
    CancellationToken cancellationToken) =>
    {
    var zicht = TeamZicht.Van(user);
    if (zicht.Geen &&
        VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten) == TeamAccess.None) return Results.Forbid();
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
    var card = await repository.GetEquipmentCardAsync(id, branch.Id,
      TeamScheduleRules.NetherlandsToday, TeamZicht.Van(user), cancellationToken);
    if (card is null) return Results.NotFound();
    http.Response.Headers.ETag = StrongEtag.Format(card.Version);
    http.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(card);
    }).WithSummary("Materieelkaart ophalen")
    .Produces<TeamEquipmentCardDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPut("/medewerkers/{id:guid}/certificaten", async (
    Guid id, List<TeamSkillWriteDto> request, ClaimsPrincipal user, HttpContext http,
    TeamRepository repository, CancellationToken cancellationToken) =>
    {
    if (VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten) != TeamAccess.Edit) return Results.Forbid();
    if (request.Count > 1000 || request.Any(item => string.IsNullOrWhiteSpace(item.Skill) || item.Skill.Length > 200))
      return Results.BadRequest("Controleer de certificaatgegevens.");
    var precondition = ReadIfMatch(http.Request);
    if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
    if (await repository.GetEmployeeCardAsync(id, branch.Id,
        TeamScheduleRules.NetherlandsToday, TeamZicht.Van(user), cancellationToken) is null) return Results.NotFound();
    var saved = await repository.SaveSkillsAsync(id, precondition.Version!.Value, request,
      Actor(user), cancellationToken);
    if (saved.NotFound) return Results.NotFound();
    if (saved.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
    if (saved.Version is null) return Results.BadRequest("Selecteer bestaande, unieke vaardigheden.");
    http.Response.Headers.ETag = StrongEtag.Format(saved.Version.Value);
    http.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(await repository.GetEmployeeCardAsync(id, branch.Id,
      TeamScheduleRules.NetherlandsToday, TeamZicht.Van(user), cancellationToken));
    }).WithSummary("Certificaten van een medewerker wijzigen met If-Match")
    .Produces<TeamEmployeeCardDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPut("/medewerkers/{id:guid}/planbord", async (
    Guid id, TeamPlanbordRequest request, ClaimsPrincipal user, HttpContext http,
    TeamRepository repository, CancellationToken cancellationToken) =>
    {
    if (VsvkRoles.GetTeamAccess(user, TeamPermission.Afwezigheid) != TeamAccess.Edit &&
        VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten) != TeamAccess.Edit) return Results.Forbid();
    if (request.OpPlanbord is null) return Results.BadRequest("Geef aan of de medewerker op het planbord hoort.");
    var precondition = ReadIfMatch(http.Request);
    if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
    var saved = await repository.SetOpPlanbordAsync(id, precondition.Version!.Value, request.OpPlanbord.Value, branch.Id, cancellationToken);
    if (saved.NotFound) return Results.NotFound();
    if (saved.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
    var card = await repository.GetEmployeeCardAsync(id, branch.Id, TeamScheduleRules.NetherlandsToday, TeamZicht.Van(user), cancellationToken);
    if (card is null) return Results.NotFound();
    http.Response.Headers.ETag = StrongEtag.Format(card.Version);
    http.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(card);
    }).WithSummary("Niet declarabel (niet op het planbord) zetten met If-Match")
    .Produces<TeamEmployeeCardDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPut("/materieel/{id:guid}", async (
    Guid id, TeamInspectionUpdateRequest request, ClaimsPrincipal user, HttpContext http,
    TeamRepository repository, CancellationToken cancellationToken) =>
    {
    if (VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten) != TeamAccess.Edit) return Results.Forbid();
    var precondition = ReadIfMatch(http.Request);
    if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
    var saved = await repository.SaveInspectionAsync(id, precondition.Version!.Value,
      request.KeuringTot, Actor(user), branch.Id, cancellationToken);
    if (saved.NotFound) return Results.NotFound();
    if (saved.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
    var card = await repository.GetEquipmentCardAsync(id, branch.Id,
      TeamScheduleRules.NetherlandsToday, TeamZicht.Van(user), cancellationToken);
    if (card is null) return Results.NotFound();
    http.Response.Headers.ETag = StrongEtag.Format(card.Version);
    http.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(card);
    }).WithSummary("Materieelkeuring wijzigen met If-Match")
    .Produces<TeamEquipmentCardDto>(200).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPost("/afwezigheden/impact", async (
      TeamAbsenceRequest request, ClaimsPrincipal user, TeamRepository repository,
      CancellationToken cancellationToken) =>
    {
      var zicht = TeamZicht.Van(user);
      if (zicht.Geen) return Results.Forbid();
      var normalized = Normalize(request);
      if (normalized.Error is not null) return Results.BadRequest(normalized.Error);
      var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      if (zicht.Voor(await repository.IsInhuurAsync(normalized.Request!, cancellationToken)) == TeamAccess.None) return Results.Forbid();
      return Results.Ok(await repository.GetImpactAsync(normalized.Request!, branch.Id, cancellationToken));
    }).WithSummary("Voorbeeld van geraakte klussen berekenen")
      .Produces<TeamImpactResponse>(200).Produces(400).Produces(401).Produces(403);

    group.MapGet("/afwezigheden/{id:guid}/vervanging", async (
    Guid id, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
    CancellationToken cancellationToken) =>
    {
    var zicht = TeamZicht.Van(user);
      if (zicht.Geen) return Results.Forbid();
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
      var inhuur = await repository.IsInhuurAsync(id, branch.Id, cancellationToken);
      if (inhuur is null) return Results.NotFound();
      if (zicht.Voor(inhuur.Value) == TeamAccess.None) return Results.Forbid();
    var result = await repository.GetReplacementChoicesAsync(
      id, branch.Id, TeamScheduleRules.NetherlandsToday, cancellationToken);
    if (result is null) return Results.NotFound();
    http.Response.Headers.CacheControl = "private, no-store";
    return Results.Ok(zicht.RedenZichtbaar(result.Soort, result.Inhuur) ? result : result with { Type = TeamZicht.Verborgen });
    }).WithSummary("Vervangingskandidaten voor een afwezigheid ophalen")
    .Produces<TeamReplacementDto>(200).Produces(401).Produces(403).Produces(404);

    group.MapPost("/afwezigheden/{id:guid}/vervanging", async (
    Guid id, TeamReplacementRequest request, ClaimsPrincipal user, TeamRepository repository,
    CancellationToken cancellationToken) =>
    {
    var zicht = TeamZicht.Van(user);
      if (zicht.Eigen != TeamAccess.Edit && zicht.Inhuur != TeamAccess.Edit) return Results.Forbid();
    if (request.Rijen is null || request.Rijen.Count > 500 ||
        request.Rijen.Any(item => string.IsNullOrWhiteSpace(item.Keuze) || item.Version <= 0))
      return Results.BadRequest("Controleer de vervangingskeuzes.");
    var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
    if (branch.Denied) return Results.Forbid();
      var inhuur = await repository.IsInhuurAsync(id, branch.Id, cancellationToken);
      if (inhuur is null) return Results.NotFound();
      if (zicht.Voor(inhuur.Value) != TeamAccess.Edit) return Results.Forbid();
    var result = await repository.ApplyReplacementAsync(id, request, Actor(user), branch.Id,
      TeamScheduleRules.NetherlandsToday, cancellationToken);
    if (result.NotFound) return Results.NotFound();
    if (result.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
    if (result.Invalid) return Results.BadRequest("De vervangingskeuzes zijn ongeldig of verouderd.");
    return Results.Ok(result.Result);
    }).WithSummary("Vervanging voor alle geraakte klussen atomair toepassen")
    .Produces<TeamReplacementResult>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412);

    group.MapPost("/afwezigheden", async (
      TeamAbsenceRequest request, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
      CancellationToken cancellationToken) =>
    {
      var zicht = TeamZicht.Van(user);
      if (zicht.Eigen != TeamAccess.Edit && zicht.Inhuur != TeamAccess.Edit) return Results.Forbid();
      var normalized = Normalize(request);
      if (normalized.Error is not null) return Results.BadRequest(normalized.Error);
      var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      if (zicht.Voor(await repository.IsInhuurAsync(normalized.Request!, cancellationToken)) != TeamAccess.Edit) return Results.Forbid();
      var created = await repository.CreateAbsenceAsync(normalized.Request!, Actor(user), branch.Id, cancellationToken);
      if (created.NotFound) return Results.NotFound("De gekozen medewerker of het materieel bestaat niet in deze vestiging.");
      SetAbsenceHeaders(http, created.Absence!);
      return Results.Created($"/api/team/afwezigheden/{created.Absence!.Id}", created.Absence);
    }).WithSummary("Afwezigheid of materieelonbeschikbaarheid melden")
      .Produces<TeamAbsenceDto>(201).Produces(400).Produces(401).Produces(403).Produces(404);

    group.MapPut("/afwezigheden/{id:guid}", async (
      Guid id, TeamAbsenceRequest request, ClaimsPrincipal user, HttpContext http,
      TeamRepository repository, CancellationToken cancellationToken) =>
    {
      var zicht = TeamZicht.Van(user);
      if (zicht.Eigen != TeamAccess.Edit && zicht.Inhuur != TeamAccess.Edit) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var normalized = Normalize(request);
      if (normalized.Error is not null) return Results.BadRequest(normalized.Error);
      var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      var inhuur = await repository.IsInhuurAsync(id, branch.Id, cancellationToken);
      if (inhuur is null) return Results.NotFound();
      if (zicht.Voor(inhuur.Value) != TeamAccess.Edit) return Results.Forbid();
      // ook de nieuwe persoon of het nieuwe materieel moet binnen het recht vallen
      if (zicht.Voor(await repository.IsInhuurAsync(normalized.Request!, cancellationToken)) != TeamAccess.Edit) return Results.Forbid();
      var saved = await repository.SaveAbsenceAsync(id, precondition.Version!.Value,
        normalized.Request!, Actor(user), branch.Id, cancellationToken);
      if (saved.NotFound) return Results.NotFound();
      if (saved.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      SetAbsenceHeaders(http, saved.Absence!);
      return Results.Ok(saved.Absence);
    }).WithSummary("Afwezigheid wijzigen met If-Match")
      .Produces<TeamAbsenceDto>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapDelete("/afwezigheden/{id:guid}", async (
      Guid id, ClaimsPrincipal user, HttpContext http, TeamRepository repository,
      CancellationToken cancellationToken) =>
    {
      var zicht = TeamZicht.Van(user);
      if (zicht.Eigen != TeamAccess.Edit && zicht.Inhuur != TeamAccess.Edit) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      var inhuur = await repository.IsInhuurAsync(id, branch.Id, cancellationToken);
      if (inhuur is null) return Results.NotFound();
      if (zicht.Voor(inhuur.Value) != TeamAccess.Edit) return Results.Forbid();
      var result = await repository.DeleteAbsenceAsync(id, precondition.Version!.Value,
        Actor(user), branch.Id, cancellationToken);
      if (result.NotFound) return Results.NotFound();
      if (result.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      return Results.NoContent();
    }).WithSummary("Hele afwezigheidsperiode verwijderen met If-Match")
      .Produces(204).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPost("/afwezigheden/{id:guid}/dag-eruit", async (
      Guid id, TeamDayOutRequest request, ClaimsPrincipal user, HttpContext http,
      TeamRepository repository, CancellationToken cancellationToken) =>
    {
      var zicht = TeamZicht.Van(user);
      if (zicht.Eigen != TeamAccess.Edit && zicht.Inhuur != TeamAccess.Edit) return Results.Forbid();
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      if (!request.Datum.HasValue) return Results.BadRequest("Vul de datum in.");
      var branch = await ResolveBranchAsync(null, user, repository, cancellationToken);
      if (branch.Denied) return Results.Forbid();
      var inhuur = await repository.IsInhuurAsync(id, branch.Id, cancellationToken);
      if (inhuur is null) return Results.NotFound();
      if (zicht.Voor(inhuur.Value) != TeamAccess.Edit) return Results.Forbid();
      var result = await repository.RemoveAbsenceDayAsync(id, precondition.Version!.Value,
        request.Datum.Value, Actor(user), branch.Id, cancellationToken);
      if (result.NotFound) return Results.NotFound("De datum valt niet in de afwezigheidsperiode.");
      if (result.Conflict) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      if (result.Absence is not null) SetAbsenceHeaders(http, result.Absence);
      return Results.Ok(result);
    }).WithSummary("Eén dag uit een afwezigheidsperiode halen met If-Match")
      .Produces<TeamDayOutResult>(200).Produces(400).Produces(401).Produces(403).Produces(404).Produces(412).Produces(428);

    group.MapPut("/instellingen/signaal-dagen", async (
      TeamSignaalDagenRequest request, ClaimsPrincipal user, HttpContext http,
      TeamRepository repository, CancellationToken cancellationToken) =>
    {
      if (VsvkRoles.GetTeamAccess(user, TeamPermission.Certificaten) != TeamAccess.Edit) return Results.Forbid();
      if (request.Waarde is < 7 or > 365) return Results.BadRequest("Waarde moet tussen 7 en 365 liggen.");
      var precondition = ReadIfMatch(http.Request);
      if (!precondition.IsValid) return Results.StatusCode(precondition.StatusCode);
      var saved = await repository.SetSignaalDagenAsync(request.Waarde, precondition.Version!.Value,
        Actor(user), cancellationToken);
      if (saved is null) return Results.StatusCode(StatusCodes.Status412PreconditionFailed);
      http.Response.Headers.ETag = StrongEtag.Format(saved.Version);
      http.Response.Headers.CacheControl = "private, no-store";
      return Results.Ok(saved);
    }).WithSummary("Signaaltermijn instellen met If-Match")
      .Produces<TeamSignaalDagenDto>(200).Produces(400).Produces(401).Produces(403).Produces(412).Produces(428);

    return app;
  }

  private static (TeamAbsenceRequest? Request, string? Error) Normalize(TeamAbsenceRequest request)
  {
    if (request.Soort is not ("mw" or "mat")) return (null, "Kies medewerker of materieel.");
    if (request.Soort == "mw" && request.MedewerkerId is null) return (null, "Kies een medewerker.");
    if (request.Soort == "mat" && request.MaterieelId is null) return (null, "Kies het materieel.");
    if (!request.Van.HasValue) return (null, "Vul de startdatum in.");
    var validType = request.Type is "Onderhoud" or "Reparatie" or "Verhuurd" or "Keuring" ||
      (request.Soort == "mw" &&
       request.Type is "Verlof" or "Ziek" or "Cursus" or "Bijzonder verlof" or "Vrije dag / ATV");
    if (!validType) return (null, "Kies een geldige reden voor de gekozen soort.");
    if (request.Opmerking?.Length > 2000) return (null, "De opmerking mag maximaal 2000 tekens bevatten.");
    var to = request.Tot is null || request.Tot < request.Van ? request.Van : request.Tot;
    if (!request.HeleDag &&
        (!request.StartUur.HasValue || !request.EindUur.HasValue ||
         request.StartUur < 0 || request.StartUur >= 24 || request.EindUur < 0 || request.EindUur > 24 ||
         request.StartUur * 2 % 1 != 0 || request.EindUur * 2 % 1 != 0))
      return (null, "Vul begin- en eindtijd in stappen van een half uur in.");
    return (request with { Tot = to }, null);
  }

  private static async Task<(bool Denied, Guid? Id)> ResolveBranchAsync(
    string? requested, ClaimsPrincipal user, TeamRepository repository, CancellationToken cancellationToken)
  {
    var all = VsvkRoles.HasOrganizationWideAccess(user);
    var branch = await repository.ResolveBranchAsync(
      requested, VsvkRoles.GetVestiging(user), all, cancellationToken);
    return (branch == Guid.Empty, branch);
  }

  private static IfMatchParseResult ReadIfMatch(HttpRequest request) =>
    IfMatchParser.Parse(request.Headers.TryGetValue("If-Match", out var value) ? value.ToString() : null);

  private static string Actor(ClaimsPrincipal user) =>
    user.FindFirstValue("sub") ?? user.FindFirstValue(ClaimTypes.NameIdentifier)
    ?? throw new InvalidOperationException("Het geauthenticeerde token mist de subjectclaim.");

  private static void SetAbsenceHeaders(HttpContext context, TeamAbsenceDto absence)
  {
    context.Response.Headers.ETag = absence.ETag;
    context.Response.Headers.CacheControl = "private, no-store";
  }
}
