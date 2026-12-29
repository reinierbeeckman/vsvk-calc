using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Testcontainers.PostgreSql;
using Vsvk.Api.Auth;
using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Vsvk.Api.Endpoints;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class BevindingTests
{
  private const string Pad = "/api/planning/bevindingen";
  private static readonly Guid Noord = Guid.Parse("00000000-0000-0000-0000-000000000031");
  private static readonly Guid Zuid = Guid.Parse("00000000-0000-0000-0000-000000000032");
  private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4, 5];

  [Fact]
  public void Bevinding_afbeelding_wordt_herkend_aan_de_inhoud()
  {
    Assert.Equal("image/png", BevindingEndpoints.LeesAfbeelding(Convert.ToBase64String(Png))!.Value.Type);
    Assert.Null(BevindingEndpoints.LeesAfbeelding(Convert.ToBase64String("<svg onload=alert(1)></svg>"u8.ToArray())));
    Assert.Null(BevindingEndpoints.LeesAfbeelding("geen base64!"));
    var groot = new byte[BevindingEndpoints.MaximumAfbeelding + 1]; Png.CopyTo(groot, 0);
    Assert.Null(BevindingEndpoints.LeesAfbeelding(Convert.ToBase64String(groot)));
    Assert.NotNull(BevindingEndpoints.LeesAfbeelding(Convert.ToBase64String(groot[..^1])));
  }

  [Fact]
  public async Task Bevindingen_blijven_binnen_de_vestiging()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await using var app = await StartAsync(postgres);
    using var anna = Client(app, "basis", "Noord", "anna");
    using var bram = Client(app, "basis", "Noord", "bram");
    using var zoe = Client(app, "basis", "Zuid", "zoe");

    // een gewone gebruiker kan geen andere vestiging opgeven: het wordt altijd de eigen
    var gemaakt = await anna.PostAsJsonAsync(Pad, Nieuw(Convert.ToBase64String(Png), Zuid));
    Assert.Equal(HttpStatusCode.Created, gemaakt.StatusCode);
    var bevinding = (await gemaakt.Content.ReadFromJsonAsync<BevindingDetailDto>())!.Bevinding;
    Assert.Equal((Noord, "nieuw", "anna", true, true), (bevinding.VestigingId!.Value, bevinding.Status, bevinding.Melder, bevinding.VanMij, bevinding.HeeftAfbeelding));

    var lijst = (await bram.GetFromJsonAsync<BevindingenLijstDto>($"{Pad}?vestigingId={Zuid}"))!;
    Assert.Equal((false, "Noord", false), (lijst.MagStatus, lijst.Vestiging, Assert.Single(lijst.Bevindingen).VanMij));
    var beeld = await bram.GetAsync($"{Pad}/{bevinding.Id}/afbeelding");
    Assert.Equal("image/png", beeld.Content.Headers.ContentType!.MediaType);
    Assert.Equal(Png, await beeld.Content.ReadAsByteArrayAsync());

    Assert.Empty((await zoe.GetFromJsonAsync<BevindingenLijstDto>($"{Pad}?vestigingId={Noord}"))!.Bevindingen);
    Assert.Equal(HttpStatusCode.NotFound, (await zoe.GetAsync($"{Pad}/{bevinding.Id}")).StatusCode);
    Assert.Equal(HttpStatusCode.NotFound, (await zoe.GetAsync($"{Pad}/{bevinding.Id}/afbeelding")).StatusCode);
    Assert.Equal(HttpStatusCode.NotFound, (await zoe.PostAsJsonAsync($"{Pad}/{bevinding.Id}/reacties", new BevindingReactieRequest("hoi"))).StatusCode);

    using var zonder = Client(app, "basis", null, "kees");
    Assert.Equal(HttpStatusCode.Forbidden, (await zonder.GetAsync(Pad)).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await zonder.PostAsJsonAsync(Pad, Nieuw())).StatusCode);

    // developer en directie zien alle vestigingen en kunnen er één kiezen
    foreach (var rol in new[] { VsvkRoles.Development, VsvkRoles.Directie })
    {
      using var breed = Client(app, rol, null, rol);
      Assert.Single((await breed.GetFromJsonAsync<BevindingenLijstDto>(Pad))!.Bevindingen);
      Assert.Empty((await breed.GetFromJsonAsync<BevindingenLijstDto>($"{Pad}?vestigingId={Zuid}"))!.Bevindingen);
      Assert.Equal(HttpStatusCode.BadRequest, (await breed.PostAsJsonAsync(Pad, Nieuw())).StatusCode);
    }
    using var dev = Client(app, VsvkRoles.Development, null, "dev");
    Assert.Equal(HttpStatusCode.Created, (await dev.PostAsJsonAsync(Pad, Nieuw(vestiging: Zuid))).StatusCode);
    Assert.Single((await zoe.GetFromJsonAsync<BevindingenLijstDto>(Pad))!.Bevindingen);
  }

  [Fact]
  public async Task Bevinding_status_door_developer_met_versie()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await using var app = await StartAsync(postgres);
    using var anna = Client(app, "basis", "Noord", "anna");
    using var directie = Client(app, VsvkRoles.Directie, null, "baas");
    using var dev = Client(app, VsvkRoles.Development, null, "dev");
    var bevinding = (await (await anna.PostAsJsonAsync(Pad, Nieuw())).Content.ReadFromJsonAsync<BevindingDetailDto>())!.Bevinding;
    var url = $"{Pad}/{bevinding.Id}/status";

    Assert.Equal(HttpStatusCode.Forbidden, (await anna.SendAsync(Status(url, "testen", "\"1\""))).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await directie.SendAsync(Status(url, "afgerond", "\"1\""))).StatusCode);
    Assert.Equal((HttpStatusCode)428, (await dev.SendAsync(Status(url, "vraag", null))).StatusCode);
    Assert.Equal(HttpStatusCode.BadRequest, (await dev.SendAsync(Status(url, "vraag", "1"))).StatusCode);
    Assert.Equal(HttpStatusCode.BadRequest, (await dev.SendAsync(Status(url, "onzin", "\"1\""))).StatusCode);

    // een reactie van de melder verandert de versie niet
    Assert.Equal(HttpStatusCode.OK, (await anna.PostAsJsonAsync($"{Pad}/{bevinding.Id}/reacties", new BevindingReactieRequest(" Ook op vrijdag "))).StatusCode);
    Assert.Equal(HttpStatusCode.BadRequest, (await anna.PostAsJsonAsync($"{Pad}/{bevinding.Id}/reacties", new BevindingReactieRequest(" "))).StatusCode);

    // twee vensters met dezelfde versie: alleen de eerste telt
    var antwoorden = await Task.WhenAll(dev.SendAsync(Status(url, "vraag", "\"1\"")), dev.SendAsync(Status(url, "vraag", "\"1\"")));
    Assert.Equal(new[] { HttpStatusCode.OK, HttpStatusCode.PreconditionFailed }, antwoorden.Select(a => a.StatusCode).Order().ToArray());
    var detail = (await anna.GetFromJsonAsync<BevindingDetailDto>($"{Pad}/{bevinding.Id}"))!;
    Assert.Equal(("vraag", "\"2\"", 1), (detail.Bevinding.Status, detail.Bevinding.ETag, detail.Bevinding.Reacties));
    Assert.Equal(new[] { "reactie:Ook op vrijdag:anna", "status:vraag:dev" }, detail.Verloop.Select(r => $"{r.Soort}:{r.Tekst}:{r.Door}").ToArray());
  }

  [Fact]
  public async Task Bevinding_beheerder_zet_elke_status_binnen_de_eigen_vestiging()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await using var app = await StartAsync(postgres);
    using var anna = Client(app, "basis", "Noord", "anna");
    using var beheer = Client(app, "basis", "Noord", "beheer");
    using var ver = Client(app, "basis", "Zuid", "ver");
    foreach (var client in new[] { beheer, ver }) client.DefaultRequestHeaders.Add("X-Test-Beheerder", "true");
    var bevinding = (await (await anna.PostAsJsonAsync(Pad, Nieuw())).Content.ReadFromJsonAsync<BevindingDetailDto>())!.Bevinding;
    var url = $"{Pad}/{bevinding.Id}/status";

    var lijst = (await beheer.GetFromJsonAsync<BevindingenLijstDto>(Pad))!;
    Assert.Equal((true, false), (lijst.MagStatus, lijst.Developer));
    var versie = 1;
    foreach (var status in new[] { "behandeling", "vraag", "testen", "afgerond", "afgewezen", "nieuw" })
      Assert.Equal(HttpStatusCode.OK, (await beheer.SendAsync(Status(url, status, $"\"{versie++}\""))).StatusCode);
    Assert.Equal(HttpStatusCode.NotFound, (await ver.SendAsync(Status(url, "vraag", $"\"{versie}\""))).StatusCode);
  }

  [Theory]
  [InlineData("nieuw", "afgerond", true)]
  [InlineData("testen", "afgerond", true)]
  [InlineData("testen", "behandeling", true)]
  [InlineData("afgerond", "behandeling", true)]
  [InlineData("nieuw", "behandeling", false)]
  [InlineData("behandeling", "testen", false)]
  [InlineData("afgewezen", "afgerond", false)]
  [InlineData("afgewezen", "behandeling", false)]
  public void Bevinding_melder_mag_sluiten_en_heropenen(string van, string naar, bool mag) => Assert.Equal(mag, BevindingEndpoints.MelderMag(van, naar));

  [Fact]
  public async Task Bevinding_melder_sluit_na_testen()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await using var app = await StartAsync(postgres);
    using var anna = Client(app, "basis", "Noord", "anna");
    using var bram = Client(app, "basis", "Noord", "bram");
    using var zoe = Client(app, "basis", "Zuid", "zoe");
    using var dev = Client(app, VsvkRoles.Development, null, "dev");
    var bevinding = (await (await anna.PostAsJsonAsync(Pad, Nieuw())).Content.ReadFromJsonAsync<BevindingDetailDto>())!.Bevinding;
    var url = $"{Pad}/{bevinding.Id}/status";
    Assert.Equal(HttpStatusCode.OK, (await dev.SendAsync(Status(url, "testen", "\"1\""))).StatusCode);

    Assert.Equal(HttpStatusCode.Forbidden, (await bram.SendAsync(Status(url, "afgerond", "\"2\""))).StatusCode);
    Assert.Equal(HttpStatusCode.NotFound, (await zoe.SendAsync(Status(url, "afgerond", "\"2\""))).StatusCode);
    Assert.Equal((HttpStatusCode)428, (await anna.SendAsync(Status(url, "afgerond", null))).StatusCode);
    Assert.Equal(HttpStatusCode.PreconditionFailed, (await anna.SendAsync(Status(url, "afgerond", "\"1\""))).StatusCode);
    Assert.Equal(HttpStatusCode.OK, (await anna.SendAsync(Status(url, "behandeling", "\"2\""))).StatusCode);
    Assert.Equal(HttpStatusCode.OK, (await anna.SendAsync(Status(url, "afgerond", "\"3\""))).StatusCode);
    Assert.Equal(HttpStatusCode.OK, (await anna.SendAsync(Status(url, "behandeling", "\"4\""))).StatusCode);
    var detail = (await bram.GetFromJsonAsync<BevindingDetailDto>($"{Pad}/{bevinding.Id}"))!;
    Assert.Equal(new[] { "testen:dev", "behandeling:anna", "afgerond:anna", "behandeling:anna" }, detail.Verloop.Select(r => $"{r.Tekst}:{r.Door}").ToArray());
  }

  [Fact]
  public async Task Bevinding_invoer_wordt_gecontroleerd()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await using var app = await StartAsync(postgres);
    using var anna = Client(app, "basis", "Noord", "anna");
    foreach (var fout in new[] { Nieuw() with { Titel = " " }, Nieuw() with { Titel = new string('x', 121) }, Nieuw() with { Soort = "anders" },
      Nieuw() with { Ernst = null }, Nieuw() with { Scherm = "" }, Nieuw("bm9uc2Vuc2Vub25zZW5zZQ==") })
      Assert.Equal(HttpStatusCode.BadRequest, (await anna.PostAsJsonAsync(Pad, fout)).StatusCode);
    Assert.Empty((await anna.GetFromJsonAsync<BevindingenLijstDto>(Pad))!.Bevindingen);
  }

  private static BevindingMaakRequest Nieuw(string? afbeelding = null, Guid? vestiging = null) =>
    new("Datum verspringt", "Na opslaan", "fout", "Planbord", "vervelend", afbeelding, vestiging);

  private static HttpRequestMessage Status(string url, string status, string? etag)
  {
    var request = new HttpRequestMessage(HttpMethod.Put, url) { Content = JsonContent.Create(new BevindingStatusRequest(status)) };
    if (etag is not null) request.Headers.TryAddWithoutValidation("If-Match", etag);
    return request;
  }

  private static async Task<WebApplication> StartAsync(PostgreSqlContainer postgres)
  {
    await postgres.StartAsync();
    var connectionString = postgres.GetConnectionString();
    var source = NpgsqlDataSource.Create(connectionString);
    await new DatabaseMigrator(source).MigrateAsync();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{Noord}', 'Noord', 'Straat 1', '0000AA', 'Plaats', '010', 'n@example.test', '1', '1', 'NL00', 1),
             ('{Zuid}', 'Zuid', 'Straat 2', '0000AB', 'Plaats', '010', 'z@example.test', '2', '2', 'NL01', 1)
      """))
      await seed.ExecuteNonQueryAsync();
    var builder = WebApplication.CreateSlimBuilder();
    builder.WebHost.UseUrls("http://127.0.0.1:0");
    builder.Services.AddDbContext<VsvkDbContext>(options => options.UseNpgsql(connectionString));
    builder.Services.AddSingleton(_ => source);
    builder.Services.AddSingleton<BevindingRepository>();
    builder.Services.AddAuthentication("Test").AddScheme<AuthenticationSchemeOptions, PlanningTestAuthenticationHandler>("Test", _ => { });
    builder.Services.AddAuthorization(options => options.AddPolicy(VsvkRoles.Default, policy => policy.RequireAssertion(context => VsvkRoles.IsApplicationUser(context.User))));
    var app = builder.Build();
    app.UseAuthentication();
    app.Use((context, next) =>
    {
      var sub = context.Request.Headers["X-Test-Sub"].ToString();
      ((ClaimsIdentity)context.User.Identity!).AddClaims([new Claim("sub", sub), new Claim("name", sub)]);
      if (context.Request.Headers.ContainsKey("X-Test-Beheerder"))
        ((ClaimsIdentity)context.User.Identity!).AddClaim(new Claim(PlanningRechten.BeheerderClaimType, "true", ClaimValueTypes.String, PlanningRechten.Issuer));
      return next();
    });
    app.UseAuthorization();
    app.MapBevindingEndpoints();
    await app.StartAsync();
    return app;
  }

  private static HttpClient Client(WebApplication app, string rol, string? vestiging, string sub)
  {
    var client = new HttpClient { BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single()) };
    client.DefaultRequestHeaders.Add("X-Test-Role", rol);
    if (vestiging is not null) client.DefaultRequestHeaders.Add("X-Test-Branch", vestiging);
    client.DefaultRequestHeaders.Add("X-Test-Sub", sub);
    return client;
  }
}
