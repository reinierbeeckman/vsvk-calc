using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;
using Testcontainers.PostgreSql;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Endpoints;
using Vsvk.Api.Services;
using Xunit;

namespace Vsvk.Api.Tests;

/// <summary>
/// Planner: afwezigheid van zzp en extern melden, van eigen personeel alleen zien dát iemand er niet is.
/// Bedrijfsleider: alles.
/// </summary>
public sealed class TeamAfwezigheidRechtenTests
{
  private static readonly Guid Branch = Guid.NewGuid(), Other = Guid.NewGuid(), Own = Guid.NewGuid(), Hired = Guid.NewGuid(),
    Zzp = Guid.NewGuid(), Extern = Guid.NewGuid(), ExternOther = Guid.NewGuid(), Equipment = Guid.NewGuid(),
    Order = Guid.NewGuid(), Job = Guid.NewGuid(), OwnSick = Guid.NewGuid();

  private static readonly DateOnly Monday = NextMonday();
  private static DateOnly NextMonday()
  {
    var date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(3);
    while (date.DayOfWeek != DayOfWeek.Monday) date = date.AddDays(1);
    return date;
  }

  [Fact]
  public async Task Planner_reports_absence_for_hired_people_only()
  {
    await using var postgres = await SeedAsync();
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var planner = Client(app, "planner");

    foreach (var id in new[] { Own, Hired })
      Assert.Equal(HttpStatusCode.Forbidden, (await planner.PostAsJsonAsync("/api/team/afwezigheden", Absence(id))).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await planner.PostAsJsonAsync("/api/team/afwezigheden",
      new TeamAbsenceRequest("mat", null, Equipment, "Onderhoud", Monday, Monday))).StatusCode);

    using var externResponse = await planner.PostAsJsonAsync("/api/team/afwezigheden", Absence(Extern));
    Assert.Equal(HttpStatusCode.Created, externResponse.StatusCode);
    using var response = await planner.PostAsJsonAsync("/api/team/afwezigheden", Absence(Zzp));
    Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    var created = (await response.Content.ReadFromJsonAsync<TeamAbsenceDto>())!;
    Assert.True(created.Inhuur);
    Assert.Equal("Verlof", created.Type);

    // een eigen melding mag niet op een eigen medewerker worden overgezet; andermans melding niet weg
    Assert.Equal(HttpStatusCode.Forbidden, (await SendAsync(planner, HttpMethod.Put, created.Id, 1, Absence(Own))).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await SendAsync(planner, HttpMethod.Put, OwnSick, 1, Absence(Zzp))).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await SendAsync(planner, HttpMethod.Delete, OwnSick, 1)).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await planner.PostAsJsonAsync($"/api/team/afwezigheden/{OwnSick}/vervanging",
      new TeamReplacementRequest([]))).StatusCode);
    Assert.Equal(HttpStatusCode.NoContent, (await SendAsync(planner, HttpMethod.Delete, created.Id, 1)).StatusCode);

    using var manager = Client(app, "bedrijfsleider");
    foreach (var id in new[] { Own, Hired, Zzp, Extern })
      Assert.Equal(HttpStatusCode.Created, (await manager.PostAsJsonAsync("/api/team/afwezigheden", Absence(id))).StatusCode);
    Assert.Equal(HttpStatusCode.Created, (await manager.PostAsJsonAsync("/api/team/afwezigheden",
      new TeamAbsenceRequest("mat", null, Equipment, "Onderhoud", Monday, Monday))).StatusCode);

    // bij een medewerker zijn alle redenen uit de legenda te kiezen, bij materieel alleen de materieelredenen
    foreach (var type in new[] { "Onderhoud", "Reparatie", "Verhuurd", "Keuring" })
      Assert.Equal(HttpStatusCode.Created, (await manager.PostAsJsonAsync("/api/team/afwezigheden",
        Absence(Own) with { Type = type })).StatusCode);
    Assert.Equal(HttpStatusCode.BadRequest, (await manager.PostAsJsonAsync("/api/team/afwezigheden",
      new TeamAbsenceRequest("mat", null, Equipment, "Verlof", Monday, Monday))).StatusCode);

    using var basic = Client(app, "basis");
    Assert.Equal(HttpStatusCode.Forbidden, (await basic.GetAsync($"/api/team/rooster?van={Monday:yyyy-MM-dd}&dagen=28")).StatusCode);
  }

  [Fact]
  public async Task Reason_of_own_staff_is_hidden_everywhere_for_the_planner()
  {
    await using var postgres = await SeedAsync();
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var planner = Client(app, "planner");
    using var manager = Client(app, "bedrijfsleider");
    string[] urls =
    [
      $"/api/team/rooster?van={Monday:yyyy-MM-dd}&dagen=28", "/api/team/signalen", $"/api/team/medewerkers/{Own}/kaart",
      $"/api/team/afwezigheden/{OwnSick}", $"/api/team/afwezigheden/{OwnSick}/vervanging",
      $"/api/planning/planbord/beschikbaarheid?from={Monday:yyyy-MM-dd}&to={Monday:yyyy-MM-dd}",
      $"/api/planning/planbord/klussen/{Job}/venster"
    ];
    foreach (var url in urls)
    {
      using var response = await planner.GetAsync(url);
      Assert.True(response.StatusCode == HttpStatusCode.OK, $"{url}: {response.StatusCode}");
      var text = await response.Content.ReadAsStringAsync();
      Assert.DoesNotContain("Ziek", text);
      Assert.DoesNotContain("griep", text);
      Assert.Contains("fwezig", text);
    }
    var roster = (await planner.GetFromJsonAsync<TeamRosterDto>(urls[0]))!;
    var cell = roster.Medewerkers.Single(item => item.Id == Own).Cellen[Monday.ToString("yyyy-MM-dd")].Afwezigheid!;
    Assert.Equal(("Afwezig", "A", "k8"), (cell.Type, cell.Kort, cell.Kleur));
    // externen van de eigen vestiging staan erin, die van een andere niet
    Assert.Equal("extern", roster.Medewerkers.Single(item => item.Id == Extern).Contract);
    Assert.DoesNotContain(roster.Medewerkers, item => item.Id == ExternOther);

    Assert.Contains("Ziek", await manager.GetStringAsync(urls[0]));
    Assert.Contains("griep", await manager.GetStringAsync(urls[3]));
    Assert.Contains("Ziek", await manager.GetStringAsync(urls[5]));
  }

  [Fact]
  public async Task Planner_arranges_a_replacement_for_an_absent_freelancer()
  {
    await using var postgres = await SeedAsync();
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var planner = Client(app, "planner");
    using var response = await planner.PostAsJsonAsync("/api/team/afwezigheden", Absence(Zzp));
    var absence = (await response.Content.ReadFromJsonAsync<TeamAbsenceDto>())!;

    var choices = (await planner.GetFromJsonAsync<TeamReplacementDto>($"/api/team/afwezigheden/{absence.Id}/vervanging"))!;
    Assert.Equal("Piet Zzp", choices.Wie);
    var row = Assert.Single(choices.Rijen);
    Assert.Contains(row.Kandidaten, item => item.Id == Extern);
    Assert.DoesNotContain(row.Kandidaten, item => item.Id == Zzp || item.Id == Own); // zelf afwezig of ziek

    using var applied = await planner.PostAsJsonAsync($"/api/team/afwezigheden/{absence.Id}/vervanging",
      new TeamReplacementRequest([new(row.KlusId, row.Datum, Extern.ToString("D"), row.Version)]));
    Assert.Equal(HttpStatusCode.OK, applied.StatusCode);
    var result = (await applied.Content.ReadFromJsonAsync<TeamReplacementResult>())!;
    Assert.Equal((1, 1), (result.KlussenAangepast, result.WerkbonnenVervallen));

    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await using var check = source.CreateCommand($"""
      select (select count(*) from inzet where inhuurmedewerker_id = '{Extern}' and medewerker_id is null) || '/' ||
        (select count(*) from inzet where inhuurmedewerker_id = '{Zzp}') || '/' ||
        (select count(*) from klus_materieelinzet where inhuurmedewerker_id = '{Extern}') || '/' ||
        (select status || ':' || vervalreden || ':' || (inhuurmedewerker_id = '{Zzp}')::text from werkbonnen)
      """);
    Assert.Equal("1/0/1/vervallen:Medewerker afwezig · vervangen door Eva Extern:true", await check.ExecuteScalarAsync());
  }

  [Fact]
  public async Task Existing_rights_are_split_once_and_later_choices_are_kept()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    var migrator = new DatabaseMigrator(source);
    await migrator.MigrateAsync();
    // terug naar de stand van vóór de splitsing: planner geen Team, eigen rol op Bekijken, bedrijfsleider op Bewerken
    await using (var old = source.CreateCommand("""
      delete from planning_rol_rechten where onderdeel in ('team.afwinh', 'team.reden');
      update planning_rol_rechten set niveau = 'geen' where rol_id = 'planner' and onderdeel = 'team.afw';
      insert into planning_rollen (id, naam, volgorde) values ('r_uitvoerder', 'Uitvoerder', 9);
      insert into planning_rol_rechten values ('r_uitvoerder', 'team.afw', 'bekijk');
      """)) await old.ExecuteNonQueryAsync();
    await migrator.MigratePlanningRechtenAsync();

    var repository = new PlanningRechtenRepository(source);
    async Task<string> Rechten(string rol)
    {
      var rij = (await repository.GetMatrixAsync(default)).Rechten[rol];
      return string.Join('/', new[] { "team.afw", "team.afwinh", "team.reden" }.Select(id => PlanningRechten.Tekst(rij[id])));
    }
    Assert.Equal("bekijk/bewerk/geen", await Rechten("planner"));
    Assert.Equal("bewerk/bewerk/bekijk", await Rechten("bedrijfsleider"));
    Assert.Equal("bekijk/bekijk/bekijk", await Rechten("r_uitvoerder"));
    Assert.Equal("geen/geen/geen", await Rechten("bonnen"));

    var version = (await repository.GetMatrixAsync(default)).Version;
    await repository.SetRechtenAsync("planner", new Dictionary<string, PlanningNiveau> { ["team.afw"] = PlanningNiveau.Geen }, version, "test", default);
    await migrator.MigratePlanningRechtenAsync();
    Assert.Equal("geen/bewerk/geen", await Rechten("planner"));
  }

  private static TeamAbsenceRequest Absence(Guid id) => new("mw", id, null, "Verlof", Monday, Monday);

  private static async Task<HttpResponseMessage> SendAsync(HttpClient client, HttpMethod method, Guid id, long version, object? body = null)
  {
    using var request = new HttpRequestMessage(method, $"/api/team/afwezigheden/{id}");
    request.Headers.TryAddWithoutValidation("If-Match", $"\"{version}\"");
    if (body is not null) request.Content = JsonContent.Create(body);
    return await client.SendAsync(request);
  }

  private static async Task<PostgreSqlContainer> SeedAsync()
  {
    var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var day = Monday.ToString("yyyy-MM-dd");
    await using var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{Branch}', 'Eigen', 'S', '0000AA', 'P', '010', 'a@example.test', '1', '1', 'NL00', 1),
             ('{Other}', 'Ander', 'S', '0000AA', 'P', '010', 'b@example.test', '2', '2', 'NL01', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into leveranciers(id, debiteurnummer, bedrijfsnaam) values (1, 'L1', 'Inhuur BV');
      insert into user_information(keycloak_sub, display_name, job_title, is_active, vestiging_id)
      values ('{Own}', 'Jan Eigen', 'Vakman', true, '{Branch}');
      insert into inhuurmedewerkers(id, leverancier_id, naam, functie, contract_type, vestiging_id) values
        ('{Hired}', 1, 'Leo Loondienst', 'Vakman', 'loondienst', '{Branch}'), ('{Zzp}', 1, 'Piet Zzp', 'Vakman', 'zzp', '{Branch}'),
        ('{Extern}', 1, 'Eva Extern', 'Vakman', 'extern', '{Branch}'), ('{ExternOther}', 1, 'Olaf Ander', 'Vakman', 'extern', '{Other}');
      insert into materieel(id, omschrijving) values ('{Equipment}', 'Kraan');
      insert into werkopdrachten(id, nummer, klant_id, omschrijving, start_datum, eind_datum, vestiging_id)
      values ('{Order}', 'WO-1', 1, 'Werk', '{day}', '{day}', '{Branch}');
      insert into klussen(id, werkopdracht_id, omschrijving, start_datum, eind_datum, datum, start_tijd, eind_tijd, benodigde_medewerkers)
      values ('{Job}', '{Order}', 'Werk', '{day}', '{day}', '{day}', '07:00', '16:00', 2);
      insert into inzet(klus_id, datum, medewerker_id) values ('{Job}', '{day}', '{Own}');
      insert into inzet(klus_id, datum, inhuurmedewerker_id) values ('{Job}', '{day}', '{Zzp}');
      insert into klus_materieelinzet(klus_id, datum, materieel_id, inhuurmedewerker_id) values ('{Job}', '{day}', '{Equipment}', '{Zzp}');
      insert into werkbonnen(inzet_id, nummer, status) select id, 'WB-1', 'uitgereikt' from inzet where inhuurmedewerker_id = '{Zzp}';
      insert into afwezigheden(id, soort, medewerker_id, type, van, tot, opmerking, gemeld_door, gewijzigd_door)
      values ('{OwnSick}', 'mw', '{Own}', 'Ziek', '{day}', '{day}', 'griep', 'x', 'x');
      """);
    await seed.ExecuteNonQueryAsync();
    return postgres;
  }

  private static async Task<WebApplication> StartAsync(string connectionString)
  {
    var builder = WebApplication.CreateSlimBuilder();
    builder.WebHost.UseUrls("http://127.0.0.1:0");
    builder.Services.AddDbContext<VsvkDbContext>(options => options.UseNpgsql(connectionString));
    builder.Services.AddSingleton(_ => NpgsqlDataSource.Create(connectionString));
    builder.Services.AddSingleton<PlanningInstellingenRepository>();
    builder.Services.AddScoped<TeamRepository>();
    builder.Services.AddScoped<PlanningBoardRepository>();
    builder.Services.AddScoped<PlanningKlusWindowRepository>();
    builder.Services.AddScoped<PlanningWorkOrderNumberAllocator>();
    builder.Services.AddScoped<PlanningTimelineService>();
    builder.Services.AddAuthentication("Rol").AddScheme<AuthenticationSchemeOptions, RolHandler>("Rol", _ => { });
    builder.Services.AddAuthorization(options =>
    {
      options.AddPolicy(VsvkRoles.Default, policy => policy.RequireAssertion(context => VsvkRoles.IsApplicationUser(context.User)));
      options.AddPolicy("planning-lijsten", policy => policy.RequireAssertion(context => VsvkRoles.CanManagePlanning(context.User)));
      foreach (var name in new[] { "planning-bord-muteer", "inhuur-muteer" })
        options.AddPolicy(name, policy => policy.RequireAssertion(context => VsvkRoles.CanEditWorkOrders(context.User)));
    });
    var app = builder.Build();
    app.UseAuthentication();
    app.UseAuthorization();
    app.MapTeamEndpoints();
    app.MapPlanningBoardEndpoints();
    await app.StartAsync();
    return app;
  }

  private static HttpClient Client(WebApplication app, string role)
  {
    var client = new HttpClient { BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single()) };
    client.DefaultRequestHeaders.Add("X-Rol", role);
    return client;
  }

  /// <summary>Gebruiker met een Keycloak-rol en de standaardrechten uit de matrix, zoals de echte API die toekent.</summary>
  private sealed class RolHandler(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
  {
    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
      var identity = new ClaimsIdentity([new Claim("sub", "tester"), new Claim(ClaimTypes.Role, VsvkRoles.Default),
        new Claim("vestiging", Branch.ToString())], Scheme.Name);
      var matrix = new PlanningRechtenMatrix(PlanningRechten.StandaardRollen,
        PlanningRechten.StandaardRollen.ToDictionary(rol => rol.Id, rol => PlanningRechten.Standaard(rol.Id)), 1);
      PlanningRechten.VoegClaimsToe(identity, PlanningRechten.Bereken([Request.Headers["X-Rol"].ToString()], matrix));
      return Task.FromResult(AuthenticateResult.Success(new(new ClaimsPrincipal(identity), Scheme.Name)));
    }
  }
}
