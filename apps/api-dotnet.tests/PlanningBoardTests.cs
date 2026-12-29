using System.Net;
using System.Net.Http.Json;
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
using Vsvk.Api.Services;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class PlanningBoardTests
{
  [Fact]
  public async Task Planning_role_creates_and_updates_work_order_aggregate_with_concurrency()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    await using (var seed = source.CreateCommand("""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('00000000-0000-0000-0000-000000000011', 'Planvestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'plan@example.test', '1', '1', 'NL00', 1)
      on conflict do nothing;
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into leveranciers(id, debiteurnummer, bedrijfsnaam) values (1, 'L1', 'Leverancier');
      insert into materieel(id, omschrijving, standplaats_id)
      values ('00000000-0000-0000-0000-000000000701', 'MG-02', '00000000-0000-0000-0000-000000000011');
      """))
    {
      await seed.ExecuteNonQueryAsync();
    }
    await using (var seed = source.CreateCommand(
      "insert into user_information(keycloak_sub, display_name, job_title, is_active) values ($1, 'Interne medewerker', 'Grondwerker', true)"))
    {
      seed.Parameters.AddWithValue(employeeId);
      await seed.ExecuteNonQueryAsync();
    }
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);

    Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync(
      "/api/planning/planbord?from=2026-11-16&to=2026-11-22")).StatusCode);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Directie);
    Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(
      "/api/planning/planbord?from=2026-11-16&to=2026-11-22")).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync(
      "/api/planning/werkopdrachten", WorkOrder(employeeId))).StatusCode);
    client.DefaultRequestHeaders.Remove("X-Test-Role");
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Planvestiging");

    var doubleBooked = WorkOrder(employeeId) with
    {
      Klussen =
      [
        WorkOrder(employeeId).Klussen![0],
        new("Tweede klus", new DateOnly(2026, 11, 16), new DateOnly(2026, 11, 16), 1,
          null, null, 1,
          [new(new DateOnly(2026, 11, 16), employeeId, null, null, null, null)])
      ]
    };
    Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(
      "/api/planning/werkopdrachten", doubleBooked)).StatusCode);

    var orderWithEquipment = WorkOrder(employeeId) with
    {
      Klussen =
      [
        WorkOrder(employeeId).Klussen![0] with
        {
          MaterieelInzetten =
          [
            new PlanningBoardMaterialAssignmentWriteDto(new DateOnly(2026, 11, 16),
              Guid.Parse("00000000-0000-0000-0000-000000000701"), employeeId)
          ]
        }
      ]
    };
    using var createdResponse = await client.PostAsJsonAsync(
      "/api/planning/werkopdrachten", orderWithEquipment);
    Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
    var created = (await createdResponse.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    Assert.Equal("\"1\"", createdResponse.Headers.ETag?.ToString());
    Assert.Equal("GEPLAND", created.Status);
    Assert.Single(created.Klussen);
    Assert.Single(created.Klussen[0].Inzetten);
    var createdEquipment = Assert.Single(created.Klussen[0].MaterieelInzetten!);
    Assert.Equal("MG-02", createdEquipment.Materieel);
    Assert.Equal(employeeId, createdEquipment.MedewerkerId);
    var outside = await client.GetFromJsonAsync<List<PlanningBoardWorkOrderDto>>(
      "/api/planning/planbord?from=2026-11-23&to=2026-11-29");
    Assert.Empty(outside!);

    var read = await client.GetAsync($"/api/planning/werkopdrachten/{created.Id}");
    Assert.Equal("\"1\"", read.Headers.ETag?.ToString());
    var firstUpdate = orderWithEquipment with { Omschrijving = "Eerste wijziging" };
    var secondUpdate = orderWithEquipment with { Omschrijving = "Tweede wijziging" };
    Assert.Equal((HttpStatusCode)428, (await client.PutAsJsonAsync(
      $"/api/planning/werkopdrachten/{created.Id}", firstUpdate)).StatusCode);
    using var firstRequest = new HttpRequestMessage(HttpMethod.Put, $"/api/planning/werkopdrachten/{created.Id}")
      { Content = JsonContent.Create(firstUpdate) };
    firstRequest.Headers.TryAddWithoutValidation("If-Match", "\"1\"");
    using var secondRequest = new HttpRequestMessage(HttpMethod.Put, $"/api/planning/werkopdrachten/{created.Id}")
      { Content = JsonContent.Create(secondUpdate) };
    secondRequest.Headers.TryAddWithoutValidation("If-Match", "\"1\"");
    var responses = await Task.WhenAll(client.SendAsync(firstRequest), client.SendAsync(secondRequest));
    Assert.Single(responses, response => response.StatusCode == HttpStatusCode.OK);
    Assert.Single(responses, response => response.StatusCode == HttpStatusCode.PreconditionFailed);
    Assert.Equal("\"2\"", responses.Single(response => response.StatusCode == HttpStatusCode.OK).Headers.ETag?.ToString());
    using var stale = new HttpRequestMessage(HttpMethod.Put, $"/api/planning/werkopdrachten/{created.Id}")
    {
      Content = JsonContent.Create(firstUpdate)
    };
    stale.Headers.TryAddWithoutValidation("If-Match", "\"1\"");
    Assert.Equal(HttpStatusCode.PreconditionFailed, (await client.SendAsync(stale)).StatusCode);
  }

  [Fact]
  public async Task Work_slip_list_keeps_the_issued_employee_snapshot_after_replacement()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var originalEmployeeId = Guid.NewGuid();
    var replacementEmployeeId = Guid.NewGuid();
    var branchId = Guid.Parse("00000000-0000-0000-0000-000000000012");
    await using (var seed = source.CreateCommand("""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ($1, 'Bonvestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'bon@example.test', '1', '1', 'NL00', 1)
      """))
    {
      seed.Parameters.AddWithValue(branchId);
      await seed.ExecuteNonQueryAsync();
    }
    await using (var seed = source.CreateCommand(
      "insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant')"))
      await seed.ExecuteNonQueryAsync();
    await using (var seed = source.CreateCommand("""
      insert into user_information(keycloak_sub, display_name, job_title, is_active) values
        ($1, 'Oorspronkelijke medewerker', 'Grondwerker', true),
        ($2, 'Vervanger', 'Grondwerker', true)
      """))
    {
      seed.Parameters.AddWithValue(originalEmployeeId);
      seed.Parameters.AddWithValue(replacementEmployeeId);
      await seed.ExecuteNonQueryAsync();
    }

    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Bonvestiging");
    var original = WorkOrder(originalEmployeeId);
    var withSlip = original with
    {
      VestigingId = branchId,
      Klussen =
      [
        original.Klussen![0] with
        {
          Inzetten =
          [
            new(new DateOnly(2026, 11, 16), originalEmployeeId, null,
              new TimeOnly(7, 0), new TimeOnly(16, 0),
              new PlanningBoardWorkSlipWriteDto("WB-26-0422-01", "aangemaakt"))
          ]
        }
      ]
    };
    using var created = await client.PostAsJsonAsync("/api/planning/werkopdrachten", withSlip);
    Assert.Equal(HttpStatusCode.Created, created.StatusCode);
    var order = (await created.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    var jobId = Assert.Single(order.Klussen).Id;
    await using (var scope = app.Services.CreateAsyncScope())
    {
      var db = scope.ServiceProvider.GetRequiredService<VsvkDbContext>();
      var assignment = await db.Inzetten.SingleAsync(item => item.KlusId == jobId);
      assignment.MedewerkerId = replacementEmployeeId;
      await db.SaveChangesAsync();
    }

    var slips = await client.GetFromJsonAsync<List<PlanningWorkSlipListDto>>("/api/planning/werkbonnen");
    var slip = Assert.Single(slips!);
    Assert.Equal("Oorspronkelijke medewerker", slip.Medewerker);
    Assert.Equal("Grondwerker", slip.Functie);
  }

  [Fact]
  public async Task Subcontractor_is_a_separate_supplier_linked_resource()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    await using (var seed = source.CreateCommand(
      "insert into leveranciers(id, debiteurnummer, bedrijfsnaam) values (1, 'L1', 'Inhuurpartner')"))
      await seed.ExecuteNonQueryAsync();
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);

    using var response = await client.PostAsJsonAsync("/api/planning/inhuurmedewerkers",
      new PlanningSubcontractorWriteDto(1, "R. Smit", "Grondwerker", "06123", null));
    Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    var saved = (await response.Content.ReadFromJsonAsync<PlanningSubcontractorListDto>())!;
    Assert.Equal("Inhuurpartner", saved.Leverancier);
    Assert.Equal("\"1\"", response.Headers.ETag?.ToString());
    var list = await client.GetFromJsonAsync<List<PlanningSubcontractorListDto>>(
      "/api/planning/inhuurmedewerkers");
    Assert.Single(list!);
    Assert.Equal(saved.Id, list![0].Id);
  }

  [Fact]
  public async Task Overlapping_work_order_does_not_show_assignments_outside_selected_week()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    await using (var seed = source.CreateCommand("""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('00000000-0000-0000-0000-000000000010', 'Testvestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'test@example.test', '1', '1', 'NL00', 1)
      on conflict do nothing;
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      """)) await seed.ExecuteNonQueryAsync();
    await using (var seed = source.CreateCommand(
      "insert into user_information(keycloak_sub, display_name, is_active) values ($1, 'Medewerker', true)"))
    {
      seed.Parameters.AddWithValue(employeeId);
      await seed.ExecuteNonQueryAsync();
    }
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Testvestiging");
    var request = WorkOrder(employeeId) with
    {
      StartDatum = new DateOnly(2026, 11, 11),
      EindDatum = new DateOnly(2026, 11, 21),
      Klussen =
      [
        new("Paallijn", new DateOnly(2026, 11, 11), new DateOnly(2026, 11, 21), 1,
          new TimeOnly(7, 0), new TimeOnly(16, 0), 0,
          [new(new DateOnly(2026, 11, 11), employeeId, null, null, null, null)])
      ]
    };
    Assert.Equal(HttpStatusCode.Created, (await client.PostAsJsonAsync(
      "/api/planning/werkopdrachten", request)).StatusCode);
    var board = await client.GetFromJsonAsync<List<PlanningBoardWorkOrderDto>>(
      "/api/planning/planbord?from=2026-11-16&to=2026-11-22");
    Assert.Single(board!);
    Assert.Empty(board![0].Klussen[0].Inzetten);
  }

  [Fact]
  public async Task Timeline_contract_groups_day_health_people_and_slip_status()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    await using (var seed = source.CreateCommand("""
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Infra Noord BV');
      insert into leveranciers(id, debiteurnummer, bedrijfsnaam) values (1, 'L1', 'Inhuur BV');
      """)) await seed.ExecuteNonQueryAsync();
    await using (var seed = source.CreateCommand(
      "insert into user_information(keycloak_sub, display_name, job_title, is_active) values ($1, 'Jan de Vries', 'Grondwerker', true)"))
    {
      seed.Parameters.AddWithValue(employeeId);
      await seed.ExecuteNonQueryAsync();
    }

    await using (var seed = source.CreateCommand($"""
      insert into inhuurmedewerkers(id, leverancier_id, naam, functie)
      values ('00000000-0000-0000-0000-000000000101', 1, 'R. Smit', 'Grondwerker');
      insert into werkopdrachten(id, nummer, klant_id, omschrijving, start_datum, eind_datum, is_optie, kleur)
      values ('00000000-0000-0000-0000-000000000201', 'WO-26-0412', 1, 'Kabeltracé Parkweg vervangen', '2026-11-16', '2026-11-20', false, '#2f6fb5');
      insert into klussen(id, werkopdracht_id, omschrijving, start_datum, eind_datum, benodigde_medewerkers, start_tijd, eind_tijd, datum)
      values
        ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000201', 'Hoofddienst', '2026-11-16', '2026-11-20', 2, '06:45', '17:15', '2026-11-18');
      insert into klus_behoeften(id, klus_id, aantal, rol, soort) values
        ('00000000-0000-0000-0000-000000000311', '00000000-0000-0000-0000-000000000301', 2, 'Grondwerker', 'mens'),
        ('00000000-0000-0000-0000-000000000312', '00000000-0000-0000-0000-000000000301', 14, '33 - Transportmiddelen', 'materieel');
      insert into inzet(id, klus_id, datum, medewerker_id, inhuurmedewerker_id, start_tijd, eind_tijd) values
        ('00000000-0000-0000-0000-000000000401', '00000000-0000-0000-0000-000000000301', '2026-11-18', '{employeeId}', null, '06:45', '17:15'),
        ('00000000-0000-0000-0000-000000000402', '00000000-0000-0000-0000-000000000301', '2026-11-18', null, '00000000-0000-0000-0000-000000000101', '06:45', '17:15');
      insert into werkbonnen(id, inzet_id, nummer, status, gewijzigd_na_uitgifte)
      values
        ('00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000401', 'WB-0412-11', 'uitgereikt', false);
      """))
    {
      await seed.ExecuteNonQueryAsync();
    }
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Directie);

    var vm = await client.GetFromJsonAsync<TimelineViewModel>(
      "/api/planning/planbord/werkopdrachten?van=2026-11-16&tot=2026-11-22&zoom=week");
    Assert.NotNull(vm);
    Assert.Equal(1, vm.Totaal.Werkopdrachten);
    Assert.Equal(7, vm.Dagen.Count);
    var order = Assert.Single(vm.Groepen.SelectMany(group => group.Werkopdrachten));
    Assert.Equal("aandacht", order.Groep);
    Assert.Equal("OPEN 8", order.Status);
    Assert.Equal(1, order.Bonnen);
    Assert.Equal(0, order.BonnenBinnen);
    var day = order.Dagen[new DateOnly(2026, 11, 18)];
    Assert.Equal(2, day.Nodig);
    Assert.Equal(2, day.Bezet);
    Assert.Equal("vol", day.Bezetting);
    Assert.Equal(1, day.TeDoen);
    Assert.Equal(2, order.Mensen.Count);
    Assert.Contains(order.Mensen, person => person.Extern && person.Naam == "R. Smit"
      && person.Dagen[new DateOnly(2026, 11, 18)]!.Status == "GEEN_BON");

    var slips = await client.GetFromJsonAsync<List<PlanningWorkSlipListDto>>(
      "/api/planning/werkbonnen");
    var slip = Assert.Single(slips!);
    Assert.Equal("WB-0412-11", slip.Nummer);
    Assert.Equal("WO-26-0412", slip.WerkopdrachtNummer);
    Assert.Equal("Jan de Vries", slip.Medewerker);
    Assert.Equal("Infra Noord BV", slip.Klant);
  }

  [Fact]
  public async Task Work_order_numbers_are_allocated_atomically_without_year_reset()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    var branchId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Nummering', 'Straat 1', '0000AA', 'Plaats', '010', 'test@example.test', '1', '1', 'NL00', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into werkopdracht_teller(id, last_seq) values (1, 900) on conflict (id) do update set last_seq = 900;
      insert into werkopdrachten(id, nummer, klant_id, omschrijving, start_datum, eind_datum, vestiging_id)
      values (gen_random_uuid(), 'WO-2024-1005', 1, 'Bestaand', '2026-11-16', '2026-11-16', '{branchId}');
      insert into user_information(keycloak_sub, display_name, is_active)
      values ('{employeeId}', 'Medewerker', true);
      """))
    {
      await seed.ExecuteNonQueryAsync();
    }
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Nummering");
    var request = WorkOrder(employeeId) with { Nummer = null };
    var responses = await Task.WhenAll(
      client.PostAsJsonAsync("/api/planning/werkopdrachten", request),
      client.PostAsJsonAsync("/api/planning/werkopdrachten", request with { Omschrijving = "Tweede" }));
    Assert.All(responses, response => Assert.Equal(HttpStatusCode.Created, response.StatusCode));
    var one = await responses[0].Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>();
    var two = await responses[1].Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>();
    var numbers = new[] { one!.Nummer, two!.Nummer }.Order().ToList();
    var year = TimeZoneInfo.ConvertTime(
      DateTimeOffset.UtcNow, TimeZoneInfo.FindSystemTimeZoneById("Europe/Amsterdam")).ToString("yy");
    var prefix = $"WO-{year}-";
    Assert.Equal(new[] { prefix + "1006", prefix + "1007" }, numbers);
  }

  [Fact]
  public async Task Rich_work_order_form_creates_customer_daily_jobs_needs_orders_and_materials()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    var branchId = Guid.NewGuid();
    var equipmentGroupId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Formvestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'form@example.test', '1', '1', 'NL00', 1);
      insert into user_information(keycloak_sub, display_name, job_title, is_active)
      values ('{employeeId}', 'Medewerker', 'Grondwerker', true);
      insert into materieelgroep(id, omschrijving) values ('{equipmentGroupId}', '33 - Transportmiddelen');
      """))
    {
      await seed.ExecuteNonQueryAsync();
    }
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Formvestiging");
    var request = new PlanningBoardWorkOrderWriteDto(
      null, 0, "Sleuf graven", new DateOnly(2026, 11, 16), new DateOnly(2026, 11, 22),
      false, "#2f8a5b", [], VestigingId: branchId, Soort: "regie",
      BestellerNaam: "Kees", WeekendOverslaan: true, VrijeDagen: [new DateOnly(2026, 11, 19)],
      KorteWerkomschrijving: "Sleuf graven", Werkadres: "Parkweg 2", WerkPlaats: "Delft",
      StartOpLocatie: new TimeOnly(7, 0), EindOpLocatie: new TimeOnly(16, 0), PauzeMinuten: 30,
      Ordernummers: ["PO-123"], Behoeften: [new(2, "Grondwerker", "VCA")],
      Materieel: [new(1, equipmentGroupId, null, "33 - Transportmiddelen")],
      Materialen: [new(10, null, "Bestrating", "st")],
      NieuweKlant: new("Nieuwe klant", "Parkweg 1", "2600AA", "Delft", "010", "klant@example.test"));
    using var response = await client.PostAsJsonAsync("/api/planning/werkopdrachten", request);
    Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    var created = await response.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>();
    Assert.Equal("Nieuwe klant", created!.Klant);
    Assert.Equal(4, created.Klussen.Count);
    Assert.All(created.Klussen, job => Assert.Equal(2, job.BenodigdeMedewerkers));
    Assert.All(created.Klussen, job => {
      Assert.Contains(job.Behoeften!, need => need.Soort == "mens");
      var equipment = Assert.Single(job.Behoeften!, need => need.Soort == "materieel");
      Assert.Equal(equipmentGroupId, equipment.MaterieelGroepId);
    });
    Assert.Single(created.Materieel!);
    Assert.Equal(equipmentGroupId, created.Materieel![0].MaterieelGroepId);
    Assert.Single(created.Materialen!);
    Assert.Equal(new DateOnly(2026, 11, 16), created.Klussen[0].Datum);
    Assert.DoesNotContain(created.Klussen, job => job.Datum == new DateOnly(2026, 11, 19));
  }

  [Fact]
  public async Task Delete_work_order_requires_current_etag_and_removes_the_aggregate()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    var branchId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Verwijdervestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'delete@example.test', '1', '1', 'NL00', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into user_information(keycloak_sub, display_name, is_active)
      values ('{employeeId}', 'Medewerker', true);
      """))
      await seed.ExecuteNonQueryAsync();
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Verwijdervestiging");
    using var createdResponse = await client.PostAsJsonAsync("/api/planning/werkopdrachten",
      WorkOrder(employeeId) with { VestigingId = branchId, Nummer = null });
    var created = (await createdResponse.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;

    var withoutPrecondition = await client.DeleteAsync($"/api/planning/werkopdrachten/{created.Id}");
    Assert.Equal((HttpStatusCode)428, withoutPrecondition.StatusCode);

    using var stale = new HttpRequestMessage(HttpMethod.Delete, $"/api/planning/werkopdrachten/{created.Id}");
    stale.Headers.TryAddWithoutValidation("If-Match", "\"0\"");
    Assert.Equal(HttpStatusCode.PreconditionFailed, (await client.SendAsync(stale)).StatusCode);

    using var deletion = new HttpRequestMessage(HttpMethod.Delete, $"/api/planning/werkopdrachten/{created.Id}");
    deletion.Headers.TryAddWithoutValidation("If-Match", created.ETag);
    Assert.Equal(HttpStatusCode.NoContent, (await client.SendAsync(deletion)).StatusCode);
    Assert.Equal(HttpStatusCode.NotFound,
      (await client.GetAsync($"/api/planning/werkopdrachten/{created.Id}")).StatusCode);
  }

  [Fact]
  public async Task Job_window_returns_the_job_and_the_work_order_etag()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    var branchId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Venstervestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'window@example.test', '1', '1', 'NL00', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into user_information(keycloak_sub, display_name, job_title, is_active)
      values ('{employeeId}', 'Medewerker', 'Grondwerker', true);
      """))
      await seed.ExecuteNonQueryAsync();

    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Venstervestiging");
    var date = DateOnly.FromDateTime(DateTime.UtcNow).AddYears(1);
    var job = WorkOrder(employeeId).Klussen![0];
    using var createdResponse = await client.PostAsJsonAsync("/api/planning/werkopdrachten",
      WorkOrder(employeeId) with
      {
        VestigingId = branchId, Nummer = null, StartDatum = date, EindDatum = date,
        Klussen =
        [
          job with
          {
            StartDatum = date, EindDatum = date,
            Inzetten = [job.Inzetten![0] with { Datum = date }],
            Behoeften = [new(1, "Stratenmaker", null), new(1, "Grondwerker", null)]
          }
        ]
      });
    Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
    var created = (await createdResponse.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    var jobId = Assert.Single(created.Klussen).Id;

    using var windowResponse = await client.GetAsync(
      $"/api/planning/planbord/klussen/{jobId}/venster");
    Assert.Equal(HttpStatusCode.OK, windowResponse.StatusCode);
    Assert.Equal(created.ETag, windowResponse.Headers.ETag?.ToString());
    using var window = System.Text.Json.JsonDocument.Parse(
      await windowResponse.Content.ReadAsStringAsync());
    Assert.Equal(jobId, window.RootElement.GetProperty("klusId").GetGuid());
    Assert.Equal(created.Id, window.RootElement.GetProperty("werkopdrachtId").GetGuid());
    Assert.Equal("gepland", window.RootElement.GetProperty("status").GetString());
    Assert.True(window.RootElement.GetProperty("rechten").GetProperty("bewerken").GetBoolean());
    var needs = window.RootElement.GetProperty("behoefte").EnumerateArray().ToArray();
    Assert.Equal(0, needs.Single(item => item.GetProperty("label").GetString() == "Stratenmaker")
      .GetProperty("gevuld").GetInt32());
    Assert.Equal(1, needs.Single(item => item.GetProperty("label").GetString() == "Grondwerker")
      .GetProperty("gevuld").GetInt32());

    var draft = new PlanningKlusWindowDraftDto(date, new TimeOnly(8, 0), new TimeOnly(17, 0),
      60, 30, [new(null, employeeId, null, null, null)], []);
    using var preview = await client.PostAsJsonAsync(
      $"/api/planning/planbord/klussen/{jobId}/venster/herbereken", draft);
    Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
    using var afterPreview = await client.GetAsync(
      $"/api/planning/planbord/klussen/{jobId}/venster");
    Assert.Equal(created.ETag, afterPreview.Headers.ETag?.ToString());
    var unchanged = await afterPreview.Content.ReadFromJsonAsync<PlanningKlusWindowDto>();
    Assert.Equal(new TimeOnly(7, 0), unchanged!.Klus.StartTijd);
    Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(
      $"/api/planning/planbord/klussen/{jobId}/venster/herbereken",
      draft with { Datum = DateOnly.MinValue })).StatusCode);

    Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(
      $"/api/planning/planbord/klussen/{Guid.NewGuid()}/venster")).StatusCode);
    client.DefaultRequestHeaders.Remove("X-Test-Branch");
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Andere vestiging");
    Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync(
      $"/api/planning/planbord/klussen/{jobId}/venster")).StatusCode);
    Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync(
      $"/api/planning/planbord/klussen/{jobId}/venster/herbereken", draft)).StatusCode);
    client.DefaultRequestHeaders.Remove("X-Test-Branch");
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Venstervestiging");

    var initialAssignmentId = Assert.Single(created.Klussen[0].Inzetten).Id;
    var write = new PlanningKlusWindowWriteDto(date, new TimeOnly(8, 0), new TimeOnly(17, 0),
      60, 30, 30, 1, "Sleuf graven", "Sleuf graven aangepast", null, null, null, null,
      null, null, null, null, created.Kleur,
      [new(initialAssignmentId, employeeId, null, new TimeOnly(8, 0), new TimeOnly(17, 0))],
      [], [], [], [], null);
    using var missingMatch = await client.PutAsJsonAsync(
      $"/api/planning/planbord/klussen/{jobId}", write);
    Assert.Equal((HttpStatusCode)428, missingMatch.StatusCode);
    using var update = new HttpRequestMessage(HttpMethod.Put,
      $"/api/planning/planbord/klussen/{jobId}") { Content = JsonContent.Create(write) };
    update.Headers.TryAddWithoutValidation("If-Match", created.ETag);
    using var saved = await client.SendAsync(update);
    Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
    Assert.Equal("\"2\"", saved.Headers.ETag?.ToString());
    var savedWindow = await saved.Content.ReadFromJsonAsync<PlanningKlusWindowDto>();
    Assert.Equal(jobId, savedWindow!.KlusId);
    Assert.Equal("Sleuf graven aangepast", savedWindow.Klus.Omschrijving);
    Assert.Equal(initialAssignmentId, Assert.Single(savedWindow.Klus.Inzetten).Id);
    Assert.Equal(new TimeOnly(8, 0), savedWindow.Klus.StartTijd);

    // klus met materieel, ordernummer, materiaal en een nachtdienst: eerst toevoegen, daarna alleen de kleur wijzigen
    var equipmentId = Guid.NewGuid();
    await using (var seedEquipment = source.CreateCommand(
      $"insert into materieel(id, omschrijving, standplaats_id) values ('{equipmentId}', 'Minigraver', '{branchId}')"))
      await seedEquipment.ExecuteNonQueryAsync();
    var full = write with
    {
      StartOpLocatie = new TimeOnly(22, 0), EindOpLocatie = new TimeOnly(6, 0),
      Medewerkers = [new(initialAssignmentId, employeeId, null, new TimeOnly(22, 0), new TimeOnly(6, 0))],
      Materieel = [new(null, equipmentId, employeeId)],
      Materialen = [new(null, 2, null, "Zand", "m3")],
      Ordernummers = ["PO-1"]
    };
    async Task<PlanningKlusWindowDto> SaveAsync(PlanningKlusWindowWriteDto body, string etag)
    {
      using var message = new HttpRequestMessage(HttpMethod.Put,
        $"/api/planning/planbord/klussen/{jobId}") { Content = JsonContent.Create(body) };
      message.Headers.TryAddWithoutValidation("If-Match", etag);
      using var response = await client.SendAsync(message);
      Assert.Equal(HttpStatusCode.OK, response.StatusCode);
      return (await response.Content.ReadFromJsonAsync<PlanningKlusWindowDto>())!;
    }
    var filled = await SaveAsync(full, "\"2\"");
    var recolored = await SaveAsync(full with
    {
      Kleur = "#2f8a5b", Materialen = [new(Assert.Single(filled.Klus.Materialen!).Id, 2, null, "Zand", "m3")]
    }, "\"3\"");
    Assert.Equal("#2f8a5b", recolored.Werkopdracht.Kleur);
    Assert.Equal(["PO-1"], recolored.Werkopdracht.Ordernummers!);
    var equipment = Assert.Single(recolored.Klus.MaterieelInzetten!);
    Assert.Equal(equipmentId, equipment.MaterieelId);
    Assert.Equal(employeeId, equipment.MedewerkerId);
    Assert.Equal(new TimeOnly(6, 0), Assert.Single(recolored.Klus.Inzetten).EindTijd);
  }

  [Fact]
  public async Task Delete_job_requires_if_match_and_preserves_expired_work_slip_history()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    var branchId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Verwijderklusvestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'delete-job@example.test', '1', '1', 'NL00', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into user_information(keycloak_sub, display_name, is_active)
      values ('{employeeId}', 'Medewerker', true);
      """))
      await seed.ExecuteNonQueryAsync();

    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Verwijderklusvestiging");
    var date = DateOnly.FromDateTime(DateTime.UtcNow).AddYears(1);
    var baseJob = WorkOrder(employeeId).Klussen![0];
    using var createdResponse = await client.PostAsJsonAsync("/api/planning/werkopdrachten",
      WorkOrder(employeeId) with
      {
        VestigingId = branchId, Nummer = null, StartDatum = date, EindDatum = date,
        Klussen = [baseJob with { StartDatum = date, EindDatum = date,
          Inzetten = [baseJob.Inzetten![0] with { Datum = date }] }]
      });
    Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
    var created = (await createdResponse.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    var job = Assert.Single(created.Klussen);
    var assignment = Assert.Single(job.Inzetten);
    await using (var seedSlip = source.CreateCommand($"""
      insert into werkbonnen(inzet_id, nummer, status, uitgereikt_op)
      values ('{assignment.Id}', 'WB-DELETE-1', 'uitgereikt', now());
      """))
      await seedSlip.ExecuteNonQueryAsync();

    var missing = await client.DeleteAsync($"/api/planning/planbord/klussen/{job.Id}");
    Assert.Equal((HttpStatusCode)428, missing.StatusCode);
    using var malformed = new HttpRequestMessage(HttpMethod.Delete,
      $"/api/planning/planbord/klussen/{job.Id}");
    malformed.Headers.TryAddWithoutValidation("If-Match", "invalid");
    Assert.Equal(HttpStatusCode.BadRequest, (await client.SendAsync(malformed)).StatusCode);
    using var stale = new HttpRequestMessage(HttpMethod.Delete,
      $"/api/planning/planbord/klussen/{job.Id}");
    stale.Headers.TryAddWithoutValidation("If-Match", "\"999\"");
    Assert.Equal(HttpStatusCode.PreconditionFailed, (await client.SendAsync(stale)).StatusCode);

    using var deletion = new HttpRequestMessage(HttpMethod.Delete,
      $"/api/planning/planbord/klussen/{job.Id}");
    deletion.Headers.TryAddWithoutValidation("If-Match", created.ETag);
    using var deleted = await client.SendAsync(deletion);
    Assert.Equal(HttpStatusCode.OK, deleted.StatusCode);
    Assert.Equal("\"2\"", deleted.Headers.ETag?.ToString());
    var result = await deleted.Content.ReadFromJsonAsync<PlanningKlusWindowDeleteResult>();
    Assert.Equal(1, result!.WerkbonnenVervallen);
    Assert.True(result.WerkopdrachtLeeg);
    Assert.Equal(HttpStatusCode.NotFound,
      (await client.GetAsync($"/api/planning/planbord/klussen/{job.Id}/venster")).StatusCode);
    var remainingOrder = await client.GetAsync($"/api/planning/werkopdrachten/{created.Id}");
    Assert.Equal(HttpStatusCode.OK, remainingOrder.StatusCode);
    var order = await remainingOrder.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>();
    Assert.Empty(order!.Klussen);

    await using var verify = source.CreateCommand($"""
      select w.status || ':' || i.actief::text || ':' || w.vervalreden
      from werkbonnen w join inzet i on i.id = w.inzet_id
      where i.id = '{assignment.Id}';
      """);
    Assert.Equal("vervallen:false:Klus uit planning verwijderd", await verify.ExecuteScalarAsync());
    await using var verifySkippedDay = source.CreateCommand($"""
      select exists(
        select 1 from werkopdracht_vrije_dagen
        where werkopdracht_id = '{created.Id}' and datum = '{date:yyyy-MM-dd}');
      """);
    Assert.Equal(true, await verifySkippedDay.ExecuteScalarAsync());
  }

  [Fact]
  public async Task Cancel_work_order_requires_if_match_and_releases_people_equipment_and_materials()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    Guid employeeId = Guid.NewGuid(), colleagueId = Guid.NewGuid(), branchId = Guid.NewGuid(), equipmentId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Annuleervestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'cancel@example.test', '1', '1', 'NL00', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into user_information(keycloak_sub, display_name, is_active)
      values ('{employeeId}', 'Medewerker', true), ('{colleagueId}', 'Collega', true);
      insert into materieel(id, omschrijving) values ('{equipmentId}', 'Kraan');
      """))
      await seed.ExecuteNonQueryAsync();

    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Annuleervestiging");
    var date = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(10);
    var baseJob = WorkOrder(employeeId).Klussen![0];
    var baseAssignment = baseJob.Inzetten![0] with { Datum = date };
    using var createdResponse = await client.PostAsJsonAsync("/api/planning/werkopdrachten",
      WorkOrder(employeeId) with
      {
        VestigingId = branchId, Nummer = null, StartDatum = date, EindDatum = date,
        Klussen = [baseJob with { StartDatum = date, EindDatum = date,
          Inzetten = [baseAssignment, baseAssignment with { MedewerkerId = colleagueId }] }]
      });
    Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
    var created = (await createdResponse.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    var job = Assert.Single(created.Klussen);
    var open = job.Inzetten.Single(item => item.MedewerkerId == employeeId);
    var returned = job.Inzetten.Single(item => item.MedewerkerId == colleagueId);
    await using (var seedJob = source.CreateCommand($"""
      insert into werkbonnen(inzet_id, nummer, status) values
        ('{open.Id}', 'WB-OPEN', 'uitgereikt'), ('{returned.Id}', 'WB-BINNEN', 'verwerkt');
      insert into klus_materieelinzet(klus_id, datum, materieel_id) values ('{job.Id}', '{date:yyyy-MM-dd}', '{equipmentId}');
      insert into klus_materialen(klus_id, aantal, omschrijving) values ('{job.Id}', 2, 'Zand');
      insert into werkopdracht_materialen(werkopdracht_id, aantal, omschrijving) values ('{created.Id}', 3, 'Grind');
      """))
      await seedJob.ExecuteNonQueryAsync();

    async Task<HttpResponseMessage> Cancel(string? etag)
    {
      using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/planning/werkopdrachten/{created.Id}/annuleren");
      if (etag is not null) request.Headers.TryAddWithoutValidation("If-Match", etag);
      return await client.SendAsync(request);
    }
    const string stateSql = """
      select (select count(*) from inzet where actief) || '/' || (select count(*) from klus_materieelinzet) || '/' ||
        (select count(*) from klus_materialen) || '/' || (select count(*) from werkopdracht_materialen) || ' ' ||
        (select string_agg(nummer || '=' || status || coalesce('(' || vervalreden || ')', ''), ',' order by nummer) from werkbonnen)
      """;
    async Task<object?> State()
    {
      await using var command = source.CreateCommand(stateSql);
      return await command.ExecuteScalarAsync();
    }

    Assert.Equal((HttpStatusCode)428, (await Cancel(null)).StatusCode);
    Assert.Equal(HttpStatusCode.PreconditionFailed, (await Cancel("\"999\"")).StatusCode);
    Assert.Equal("2/1/1/1 WB-BINNEN=verwerkt,WB-OPEN=uitgereikt", await State());

    using var cancelled = await Cancel(created.ETag);
    Assert.Equal(HttpStatusCode.OK, cancelled.StatusCode);
    var order = (await cancelled.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    Assert.All(order.Klussen, item => { Assert.Empty(item.Inzetten); Assert.Empty(item.MaterieelInzetten ?? []); });
    Assert.Equal("0/0/0/0 WB-BINNEN=verwerkt,WB-OPEN=vervallen(Werkopdracht geannuleerd)", await State());
    var board = await client.GetFromJsonAsync<List<PlanningBoardWorkOrderDto>>(
      $"/api/planning/planbord?from={date:yyyy-MM-dd}&to={date:yyyy-MM-dd}");
    Assert.Empty(board!);
  }

  [Fact]
  public async Task Skipping_the_weekend_removes_staffed_weekend_jobs_and_enabling_it_restores_them()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    var branchId = Guid.NewGuid();
    var equipmentId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Weekendvestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'weekend@example.test', '1', '1', 'NL00', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into user_information(keycloak_sub, display_name, is_active, vestiging_id) values ('{employeeId}', 'Medewerker', true, '{branchId}');
      insert into materieel(id, omschrijving, standplaats_id) values ('{equipmentId}', 'Minigraver', '{branchId}');
      """))
      await seed.ExecuteNonQueryAsync();
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Weekendvestiging");

    // vrijdag t/m de maandag na het tweede weekend, ruim in de toekomst
    var friday = DateOnly.FromDateTime(DateTime.Today).AddDays(28);
    while (friday.DayOfWeek != DayOfWeek.Friday) friday = friday.AddDays(1);
    var saturday = friday.AddDays(1);
    var end = friday.AddDays(10);
    DateOnly[] weekend = [saturday, friday.AddDays(2), friday.AddDays(8), friday.AddDays(9)];
    // zoals het formulier opslaat: zonder klussen, met een specifieke medewerker en een specifiek stuk
    var form = new PlanningBoardWorkOrderWriteDto(
      null, 1, "Sleuf graven", friday, end, false, "#2f8a5b", [], VestigingId: branchId, Soort: "regie",
      WeekendOverslaan: false, KorteWerkomschrijving: "Sleuf graven", Werkadres: "Parkweg 2",
      StartOpLocatie: new TimeOnly(7, 0), EindOpLocatie: new TimeOnly(16, 0), PauzeMinuten: 30,
      Behoeften: [new(1, null, null, MedewerkerId: employeeId)],
      Materieel: [new(1, null, equipmentId, null)]);
    using var createdResponse = await client.PostAsJsonAsync("/api/planning/werkopdrachten", form);
    Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
    var order = (await createdResponse.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    form = form with { Nummer = order.Nummer };

    async Task PutAsync(bool skipWeekend, params DateOnly[] daysOff)
    {
      using var message = new HttpRequestMessage(HttpMethod.Put, $"/api/planning/werkopdrachten/{order.Id}")
        { Content = JsonContent.Create(form with { WeekendOverslaan = skipWeekend, VrijeDagen = [.. daysOff] }) };
      message.Headers.TryAddWithoutValidation("If-Match", order.ETag);
      using var response = await client.SendAsync(message);
      Assert.Equal(HttpStatusCode.OK, response.StatusCode);
      order = (await response.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    }
    async Task AssertDaysAsync(params DateOnly[] expectedWeekend)
    {
      var expected = Enumerable.Range(0, 11).Select(friday.AddDays)
        .Where(date => !weekend.Contains(date) || expectedWeekend.Contains(date)).ToList();
      var board = await client.GetFromJsonAsync<List<PlanningBoardWorkOrderDto>>(
        $"/api/planning/planbord?from={friday:yyyy-MM-dd}&to={end:yyyy-MM-dd}");
      Assert.Equal(expected, Assert.Single(board!).Klussen.Select(job => job.Datum!.Value).Order());
      var timeline = await client.GetFromJsonAsync<TimelineViewModel>(
        $"/api/planning/planbord/werkopdrachten?van={friday:yyyy-MM-dd}&tot={end:yyyy-MM-dd}&zoom=week");
      var row = Assert.Single(timeline!.Groepen.SelectMany(group => group.Werkopdrachten));
      Assert.Equal(expected, row.Dagen.Keys.Order());
      foreach (var date in expectedWeekend)
      {
        Assert.Equal(1, row.Dagen[date].Nodig);
        Assert.Equal(1, row.Dagen[date].Bezet);
      }
      // de teampagina leest de inzet van mensen en materieel
      await using var scope = app.Services.CreateAsyncScope();
      var db = scope.ServiceProvider.GetRequiredService<VsvkDbContext>();
      Assert.Equal(expected, (await db.Inzetten.Where(item => item.Actief).Select(item => item.Datum).ToListAsync()).Order());
      Assert.Equal(expected, (await db.MaterieelInzetten.Select(item => item.Datum).ToListAsync()).Order());
    }

    await AssertDaysAsync(weekend);
    await PutAsync(skipWeekend: true);
    await AssertDaysAsync();
    await PutAsync(skipWeekend: false);
    await AssertDaysAsync(weekend);

    // een losse dag uitzetten haalt de bezette klus van die dag weg, weer aanzetten brengt hem terug
    var tuesday = friday.AddDays(4);
    await PutAsync(false, tuesday);
    Assert.DoesNotContain(order.Klussen, job => job.Datum == tuesday);
    Assert.Equal(10, order.Klussen.Count);
    await PutAsync(skipWeekend: false);
    await AssertDaysAsync(weekend);

    // een weekendklus met een werkbon blijft staan; een vervallen werkbon houdt hem niet tegen
    var withSlip = order.Klussen.Single(job => job.Datum == saturday).Inzetten.Single().Id;
    var expired = order.Klussen.Single(job => job.Datum == friday.AddDays(2)).Inzetten.Single().Id;
    await using (var slips = source.CreateCommand($"""
      insert into werkbonnen(id, inzet_id, nummer, status) values
        (gen_random_uuid(), '{withSlip}', 'WB-1', 'uitgereikt'), (gen_random_uuid(), '{expired}', 'WB-2', 'vervallen');
      """))
      await slips.ExecuteNonQueryAsync();
    await PutAsync(skipWeekend: true);
    await AssertDaysAsync(saturday);

    // ook op een uitgezette losse dag blijft een klus met werkbon staan
    var tuesdaySlip = order.Klussen.Single(job => job.Datum == tuesday).Inzetten.Single().Id;
    await using (var slip = source.CreateCommand(
      $"insert into werkbonnen(id, inzet_id, nummer, status) values (gen_random_uuid(), '{tuesdaySlip}', 'WB-3', 'aangemaakt')"))
      await slip.ExecuteNonQueryAsync();
    await PutAsync(true, tuesday);
    Assert.Contains(order.Klussen, job => job.Datum == tuesday);
  }

  [Fact]
  public async Task Moving_a_job_to_the_weekend_turns_off_skipping_so_the_next_save_keeps_it()
  {
    await using var postgres = new PostgreSqlBuilder().WithImage("postgres:16-alpine").Build();
    await postgres.StartAsync();
    await using var source = NpgsqlDataSource.Create(postgres.GetConnectionString());
    await new DatabaseMigrator(source).MigrateAsync();
    var employeeId = Guid.NewGuid();
    var branchId = Guid.NewGuid();
    await using (var seed = source.CreateCommand($"""
      insert into vestigingen(id, naam, adres, postcode, plaats, telefoon, email, kvk_nummer, btw_nummer, iban, instellingen_algemeen_id)
      values ('{branchId}', 'Weekendvestiging', 'Straat 1', '0000AA', 'Plaats', '010', 'weekend@example.test', '1', '1', 'NL00', 1);
      insert into klanten(id, debiteurnummer, bedrijfsnaam) values (1, 'D1', 'Klant');
      insert into user_information(keycloak_sub, display_name, is_active) values ('{employeeId}', 'Medewerker', true);
      """))
      await seed.ExecuteNonQueryAsync();
    await using var app = await StartAsync(postgres.GetConnectionString());
    using var client = Client(app);
    client.DefaultRequestHeaders.Add("X-Test-Role", VsvkRoles.Planning);
    client.DefaultRequestHeaders.Add("X-Test-Branch", "Weekendvestiging");
    var friday = DateOnly.FromDateTime(DateTime.Today).AddDays(28);
    while (friday.DayOfWeek != DayOfWeek.Friday) friday = friday.AddDays(1);
    var saturday = friday.AddDays(1);
    var form = new PlanningBoardWorkOrderWriteDto(
      null, 1, "Sleuf graven", friday, friday.AddDays(3), false, "#2f8a5b", [], VestigingId: branchId, Soort: "regie",
      WeekendOverslaan: true, VrijeDagen: [saturday], KorteWerkomschrijving: "Sleuf graven", Werkadres: "Parkweg 2",
      StartOpLocatie: new TimeOnly(7, 0), EindOpLocatie: new TimeOnly(16, 0),
      Behoeften: [new(1, null, null, MedewerkerId: employeeId)]);
    using var createdResponse = await client.PostAsJsonAsync("/api/planning/werkopdrachten", form);
    var created = (await createdResponse.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    var job = created.Klussen.Single(item => item.Datum == friday);
    var write = new PlanningKlusWindowWriteDto(saturday, new TimeOnly(7, 0), new TimeOnly(16, 0),
      0, 0, 30, 1, "Sleuf graven", "Sleuf graven", null, "Parkweg 2", null, null,
      null, null, null, null, created.Kleur,
      [new(job.Inzetten.Single().Id, employeeId, null, new TimeOnly(7, 0), new TimeOnly(16, 0))],
      [], [], [], [], null);
    using var move = new HttpRequestMessage(HttpMethod.Put, $"/api/planning/planbord/klussen/{job.Id}")
      { Content = JsonContent.Create(write) };
    move.Headers.TryAddWithoutValidation("If-Match", created.ETag);
    using var moved = await client.SendAsync(move);
    Assert.Equal(HttpStatusCode.OK, moved.StatusCode);

    var order = (await client.GetFromJsonAsync<PlanningBoardWorkOrderDto>($"/api/planning/werkopdrachten/{created.Id}"))!;
    Assert.False(order.WeekendOverslaan);
    Assert.Equal([saturday.AddDays(1)], order.VrijeDagen!); // de zondag blijft vrij

    using var save = new HttpRequestMessage(HttpMethod.Put, $"/api/planning/werkopdrachten/{created.Id}")
      { Content = JsonContent.Create(form with { Nummer = created.Nummer, WeekendOverslaan = order.WeekendOverslaan, VrijeDagen = order.VrijeDagen }) };
    save.Headers.TryAddWithoutValidation("If-Match", order.ETag);
    using var saved = await client.SendAsync(save);
    var after = (await saved.Content.ReadFromJsonAsync<PlanningBoardWorkOrderDto>())!;
    Assert.Contains(after.Klussen, item => item.Datum == saturday && item.Inzetten.Count == 1);
    Assert.DoesNotContain(after.Klussen, item => item.Datum == saturday.AddDays(1));
  }

  private static PlanningBoardWorkOrderWriteDto WorkOrder(Guid employeeId) =>
    new("WO-26-0422", 1, "Sleuf graven", new DateOnly(2026, 11, 16), new DateOnly(2026, 11, 16),
      false, "#2f8a5b",
      [
        new("Werkdag", new DateOnly(2026, 11, 16), new DateOnly(2026, 11, 16), 1,
          new TimeOnly(7, 0), new TimeOnly(16, 0), 0,
          [
            new(new DateOnly(2026, 11, 16), employeeId, null, new TimeOnly(7, 0), new TimeOnly(16, 0), null)
          ])
      ]);

  private static async Task<WebApplication> StartAsync(string connectionString)
  {
    var builder = WebApplication.CreateSlimBuilder();
    builder.WebHost.UseUrls("http://127.0.0.1:0");
    builder.Services.AddDbContext<VsvkDbContext>(options => options.UseNpgsql(connectionString));
    builder.Services.AddSingleton(_ => NpgsqlDataSource.Create(connectionString));
    builder.Services.AddSingleton<PlanningInstellingenRepository>();
    builder.Services.AddScoped<TeamRepository>();
    builder.Services.AddScoped<PlanningRepository>();
    builder.Services.AddScoped<PlanningBoardRepository>();
    builder.Services.AddScoped<PlanningKlusWindowRepository>();
    builder.Services.AddScoped<PlanningWorkOrderNumberAllocator>();
    builder.Services.AddScoped<PlanningTimelineService>();
    builder.Services.AddScoped<IPlanningCustomerService, PlanningCustomerService>();
    builder.Services.AddAuthentication("Test").AddScheme<AuthenticationSchemeOptions, PlanningTestAuthenticationHandler>("Test", _ => { });
    builder.Services.AddAuthorization(options =>
    {
      options.AddPolicy("planning-lijsten", policy => policy.RequireAssertion(context =>
        VsvkRoles.CanManagePlanning(context.User)));
      options.AddPolicy("planning-bord-muteer", policy => policy.RequireAuthenticatedUser()
        .RequireAssertion(context => VsvkRoles.CanEditWorkOrders(context.User)));
    });
    var app = builder.Build();
    app.UseAuthentication();
    app.UseAuthorization();
    app.MapPlanningEndpoints();
    app.MapPlanningBoardEndpoints();
    await app.StartAsync();
    return app;
  }

  private static HttpClient Client(WebApplication app) => new()
  {
    BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features
      .Get<IServerAddressesFeature>()!.Addresses.Single())
  };
}
