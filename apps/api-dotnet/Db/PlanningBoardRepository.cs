using Microsoft.EntityFrameworkCore;
using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

public sealed class PlanningBoardRepository(
  VsvkDbContext context, PlanningWorkOrderNumberAllocator numberAllocator)
{
  public async Task<List<PlanningBoardWorkOrderDto>> ListAsync(
    DateOnly from, DateOnly to, CancellationToken cancellationToken, Guid? workOrderId = null)
  {
    var items = await context.Werkopdrachten.AsNoTracking()
      .Where(order => order.StartDatum <= to && order.EindDatum >= from)
      .Where(order => !workOrderId.HasValue || order.Id == workOrderId)
      // Het planbord toont geen geannuleerde of werkvoorraad-opdrachten; één opdracht op id (werkbon, venster,
      // bewerken) moet wél te openen zijn, anders geeft printen of de status van een bon een 404.
      .Where(order => workOrderId.HasValue || (!order.Geannuleerd && !order.Voorraad))
      .OrderBy(order => order.StartDatum).ThenBy(order => order.Nummer)
      .Select(order => new PlanningBoardWorkOrderDto(
        order.Id, order.Nummer, order.KlantId, order.Klant.Bedrijfsnaam, order.Omschrijving,
        order.StartDatum, order.EindDatum, order.IsOptie, order.Kleur, "",
        order.Version,
        order.Klussen.Where(job => !job.Verwijderd).OrderBy(job => job.Sorteervolgorde).ThenBy(job => job.StartDatum)
          .Select(job => new PlanningBoardJobDto(
            job.Id, job.Omschrijving, job.StartDatum, job.EindDatum, job.BenodigdeMedewerkers,
            job.StartTijd, job.EindTijd, job.Sorteervolgorde,
            job.Inzetten.Where(assignment => assignment.Actief && assignment.Datum >= from && assignment.Datum <= to)
              .OrderBy(assignment => assignment.Datum)
              .Select(assignment => new PlanningBoardAssignmentDto(
                assignment.Id, assignment.Datum, assignment.MedewerkerId,
                assignment.Medewerker != null ? assignment.Medewerker.DisplayName : null,
                assignment.Medewerker != null ? assignment.Medewerker.JobTitle
                  : assignment.Inhuurmedewerker != null ? assignment.Inhuurmedewerker.Functie : null,
                assignment.InhuurmedewerkerId,
                assignment.Inhuurmedewerker != null ? assignment.Inhuurmedewerker.Naam : null,
                assignment.Inhuurmedewerker != null ? assignment.Inhuurmedewerker.Leverancier.Bedrijfsnaam : null,
                assignment.StartTijd, assignment.EindTijd,
                assignment.Werkbon != null ? new PlanningBoardWorkSlipDto(
                  assignment.Werkbon.Id, assignment.Werkbon.Nummer, assignment.Werkbon.Status,
                  assignment.Werkbon.GewijzigdNaUitgifte, assignment.Werkbon.UitgereiktOp,
                  assignment.Werkbon.BinnenOp) : null, assignment.Behoefte,
                assignment.EigenVervoer, assignment.EigenVervoerKm)).ToList(),
            job.Behoeften.OrderBy(need => need.Volgorde).ThenBy(need => need.Id)
              .Select(need => new PlanningJobNeedDto(need.Aantal, need.Rol, need.Skill, need.MaterieelId, need.LosseVerhuur, need.MaterieelGroepId, need.Soort, need.MaterieelCategorieId, need.MedewerkerId, need.InhuurmedewerkerId)).ToList(),
            job.Datum, job.ReisHeen, job.ReisTerug,
            job.MaterieelInzetten.Where(assignment => assignment.Datum >= from && assignment.Datum <= to)
              .OrderBy(assignment => assignment.Datum).ThenBy(assignment => assignment.Sorteervolgorde)
              .Select(assignment => new PlanningBoardMaterialAssignmentDto(
                assignment.Id, assignment.Datum, assignment.MaterieelId,
                assignment.Materieel.Omschrijving ?? assignment.Materieel.Zoeknaam ?? assignment.Materieel.Kenteken,
                assignment.MedewerkerId, assignment.Behoefte, assignment.InhuurmedewerkerId,
                assignment.Materieel.Kenteken, assignment.Materieel.Zoeknaam)).ToList(),
            // Materialen uit 'Wie en wat nodig' van de klus (voor werkbon en planbord); naam/eenheid uit het artikel als ze leeg zijn
            job.Materialen.OrderBy(item => item.Omschrijving).Select(item => new PlanningKlusArticleDto(
              item.Id, item.Aantal, item.ArtikelId,
              item.Omschrijving ?? (item.Artikel != null ? item.Artikel.Naam : null),
              item.Eenheid ?? (item.Artikel != null ? item.Artikel.Eenheid.Naam : null))).ToList(),
            null, null, job.ZonderTijd)).ToList(),
        order.VestigingId, order.OptieTot, order.Soort, order.InternProjectnummer, order.BestellerId,
        order.BestellerNaam, order.BestellerTelefoon, order.BestellerEmail, order.OptieReden,
        order.WeekendOverslaan, order.VrijeDagen.Select(item => item.Datum).ToList(), order.Voorraad,
        order.GeschatteUren, order.UiterlijkKlaar, order.Prioriteit, order.KorteWerkomschrijving,
        order.WerkInhoud, order.Instructies, order.Werkadres, order.WerkPostcode, order.WerkPlaats,
        order.GpsLocatie, order.ContactLocatieNaam, order.ContactLocatieTelefoon,
        order.StartOpLocatie, order.EindOpLocatie, order.PauzeMinuten, order.MeerdereDiensten,
        order.Ordernummers.OrderBy(item => item.Sorteervolgorde).Select(item => item.Nummer).ToList(),
        order.Klussen.Where(job => job.Sorteervolgorde == 0).SelectMany(job => job.Behoeften)
          .Where(need => need.Soort == "mens")
          .Select(need => new PlanningJobNeedDto(need.Aantal, need.Rol, need.Skill, null, false, null, "mens", null, need.MedewerkerId, need.InhuurmedewerkerId)).ToList(),
        order.Klussen.Where(job => job.Sorteervolgorde == 0).SelectMany(job => job.Behoeften)
          .Where(need => need.Soort == "materieel")
          .Select(need => new PlanningJobNeedDto(need.Aantal, need.Rol, need.Skill, need.MaterieelId, need.LosseVerhuur, need.MaterieelGroepId, "materieel", need.MaterieelCategorieId, null, null)).ToList(),
        order.Materialen.OrderBy(item => item.Sorteervolgorde).Select(item => new PlanningWorkMaterialWriteDto(
          item.Aantal, item.ArtikelId, item.Omschrijving, item.Eenheid,
          item.Artikel != null ? item.Artikel.Naam : null, item.Artikel != null ? item.Artikel.Eenheid.Naam : null,
          item.Extra, item.KlusId)).ToList(), order.Achteraf))
      .ToListAsync(cancellationToken);
    return items.Select(WithStatus).ToList();
  }

  public async Task<PlanningBoardWorkOrderDto?> GetAsync(Guid id, CancellationToken cancellationToken)
  {
    var item = (await ListAsync(DateOnly.MinValue, DateOnly.MaxValue, cancellationToken, id)).FirstOrDefault(order => order.Id == id);
    if (item is null || !item.Werkvoorraad) return item;
    // in de voorraad is de bewaarde behoefte leidend, ook als er nog gewerkte dagen aan de werkopdracht hangen
    var lijst = await VoorraadBehoeftenAsync([id], cancellationToken);
    if (lijst.Count == 0) return item;
    return item with
    {
      Behoeften = lijst.Where(need => need.Soort == "mens").Select(need => new PlanningJobNeedDto(need.Aantal, need.Rol, need.Skill, null, false, null, "mens", null)).ToList(),
      Materieel = lijst.Where(need => need.Soort == "materieel").Select(need => new PlanningJobNeedDto(need.Aantal, need.Rol, need.Skill, need.MaterieelId, need.LosseVerhuur, need.MaterieelGroepId, "materieel", need.MaterieelCategorieId)).ToList()
    };
  }

  /// <summary>Werkvoorraad (opdrachten zonder datum) met hun behoefte, voor de lade Voorraad op het planbord.</summary>
  public async Task<List<PlanningStockOrderDto>> WerkvoorraadAsync(Guid? branchId, CancellationToken cancellationToken)
  {
    var orders = await context.Werkopdrachten.AsNoTracking()
      .Where(order => order.Voorraad && !order.Geannuleerd && (branchId == null || order.VestigingId == branchId))
      .OrderBy(order => order.UiterlijkKlaar == null).ThenBy(order => order.UiterlijkKlaar).ThenBy(order => order.Nummer)
      .Select(order => new { order.Id, order.Nummer, Klant = order.Klant.Bedrijfsnaam, Kop = order.KorteWerkomschrijving ?? order.Omschrijving,
        order.UiterlijkKlaar, order.GeschatteUren, order.Prioriteit, order.VestigingId, order.Werkadres, order.WerkPlaats, order.StartOpLocatie, order.Kleur })
      .ToListAsync(cancellationToken);
    var behoeften = await VoorraadBehoeftenAsync(orders.Select(order => order.Id).ToList(), cancellationToken);
    return orders.Select(order => new PlanningStockOrderDto(order.Id, order.Nummer, order.Klant, order.Kop, order.UiterlijkKlaar, order.GeschatteUren,
      order.Prioriteit, order.VestigingId, order.Werkadres, order.WerkPlaats, order.StartOpLocatie, order.Kleur,
      behoeften.Where(need => need.WerkopdrachtId == order.Id).Select(need => new PlanningJobNeedDto(need.Aantal, need.Rol, need.Skill, need.MaterieelId,
        need.LosseVerhuur, need.MaterieelGroepId, need.Soort, need.MaterieelCategorieId)).ToList())).ToList();
  }

  private Task<List<VoorraadBehoefte>> VoorraadBehoeftenAsync(List<Guid> ids, CancellationToken cancellationToken) =>
    ids.Count == 0 ? Task.FromResult(new List<VoorraadBehoefte>()) : context.Database.SqlQuery<VoorraadBehoefte>($"""
      select werkopdracht_id as "WerkopdrachtId", soort as "Soort", aantal as "Aantal", rol as "Rol", skill as "Skill",
        materieel_id as "MaterieelId", materieel_groep_id as "MaterieelGroepId", materieel_categorie_id as "MaterieelCategorieId",
        losse_verhuur as "LosseVerhuur", sorteervolgorde as "Sorteervolgorde"
      from werkopdracht_behoeften where werkopdracht_id = any({ids.ToArray()}) order by sorteervolgorde
      """).ToListAsync(cancellationToken);

  /// <summary>Behoefte van een werkvoorraad-opdracht bewaren (vervangt de vorige); bij een opdracht met datum leeg.</summary>
  private async Task SchrijfVoorraadBehoeftenAsync(Guid id, PlanningBoardWorkOrderWriteDto request, CancellationToken cancellationToken)
  {
    await context.Database.ExecuteSqlInterpolatedAsync($"delete from werkopdracht_behoeften where werkopdracht_id = {id}", cancellationToken);
    if (!request.Werkvoorraad) return;
    var volgorde = 0;
    foreach (var need in (request.Behoeften ?? []).Where(need => need.Aantal > 0))
      await context.Database.ExecuteSqlInterpolatedAsync($"""
        insert into werkopdracht_behoeften (werkopdracht_id, soort, aantal, rol, skill, sorteervolgorde)
        values ({id}, 'mens', {need.Aantal}, {need.Rol}, {need.Skill}, {volgorde++})
        """, cancellationToken);
    foreach (var need in (request.Materieel ?? []).Where(need => need.Aantal > 0))
      await context.Database.ExecuteSqlInterpolatedAsync($"""
        insert into werkopdracht_behoeften (werkopdracht_id, soort, aantal, rol, materieel_id, materieel_groep_id, materieel_categorie_id, losse_verhuur, sorteervolgorde)
        values ({id}, 'materieel', {need.Aantal}, {need.Type}, {need.MaterieelId}, {need.MaterieelGroepId}, {need.MaterieelCategorieId}, {need.LosseVerhuur}, {volgorde++})
        """, cancellationToken);
  }

  /// <summary>Namen van eigen medewerkers (gebruikers) op niet declarabel. Hun inhuurrij in loondienst met dezelfde naam
  /// is dezelfde persoon en hoort dan ook niet op het planbord.</summary>
  private IQueryable<string> NietDeclarabeleNamen() =>
    context.UserInformation.Where(user => user.IsActive && !user.OpPlanbord && user.DisplayName != null)
      .Select(user => user.DisplayName!.Trim().ToLower());

  public async Task<PlanningBoardReferencesDto> GetReferencesAsync(CancellationToken cancellationToken)
  {
    var customers = await context.Klanten.AsNoTracking().Where(customer => customer.Aan)
      .OrderBy(customer => customer.Bedrijfsnaam)
      .Select(customer => new PlanningBoardCustomerLookupDto(customer.Id, customer.Bedrijfsnaam))
      .ToListAsync(cancellationToken);
    var employees = await context.UserInformation.AsNoTracking().Where(employee => employee.IsActive)
      .OrderBy(employee => employee.DisplayName)
      .Select(employee => new PlanningBoardLookupDto(employee.KeycloakSubject, employee.DisplayName ?? "Onbekende medewerker"))
      .ToListAsync(cancellationToken);
    var vandaag = Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday;
    var nietDeclarabel = NietDeclarabeleNamen();
    var subcontractors = await context.Inhuurmedewerkers.AsNoTracking()
      .Where(item => item.Actief && item.OpPlanbord && (item.UitDienstPer == null || item.UitDienstPer > vandaag))
      .Where(item => !(item.ContractType == InhuurContract.Loondienst && nietDeclarabel.Contains(item.Naam.Trim().ToLower())))
      .OrderBy(item => item.Naam)
      .Select(item => new PlanningBoardSubcontractorLookupDto(
        item.Id, item.Naam, item.Functie, item.LeverancierId, item.Leverancier.Bedrijfsnaam,
        item.Telefoon != null && item.Telefoon.Trim() != "" ? item.Telefoon : item.Leverancier.TelefoonAlgemeen,
        !(item.Telefoon != null && item.Telefoon.Trim() != "") && item.Leverancier.TelefoonAlgemeen != null && item.Leverancier.TelefoonAlgemeen.Trim() != "",
        context.InhuurmedewerkerFuncties.Where(link => link.InhuurmedewerkerId == item.Id)
          .OrderBy(link => link.Functie.Naam).Select(link => link.Functie.Naam).ToList(),
        item.ContractType, item.VestigingId))
      .ToListAsync(cancellationToken);
    var suppliers = await context.Leveranciers.AsNoTracking().Where(item => item.Aan)
      .OrderBy(item => item.Bedrijfsnaam)
      .Select(item => new PlanningBoardSupplierLookupDto(item.Id, item.Bedrijfsnaam))
      .ToListAsync(cancellationToken);
    var branches = await context.Vestigingen.AsNoTracking().OrderBy(item => item.Naam)
      .Select(item => new PlanningBoardLookupDto(item.Id, item.Naam)).ToListAsync(cancellationToken);
    return new(customers, employees, subcontractors, suppliers, branches);
  }

  public async Task<PlanningWorkOrderFormReferencesDto> GetFormReferencesAsync(
    CancellationToken cancellationToken)
  {
    var customers = await context.Klanten.AsNoTracking().Where(item => item.Aan)
      .OrderBy(item => item.Bedrijfsnaam)
      .Select(item => new PlanningCustomerReferenceDto(
        item.Id, item.Bedrijfsnaam, item.Debiteurnummer, item.Straat, item.Postcode, item.Plaats,
        item.TelefoonAlgemeen, item.EmailAlgemeen,
        item.Contactpersonen.OrderByDescending(contact => contact.IsStandaardBesteller)
          .ThenBy(contact => contact.Naam).Select(contact => new PlanningBoardLookupContactDto(
            contact.Id, contact.Naam, contact.Telefoon, contact.Email, contact.IsStandaardBesteller)).ToList(),
        new List<PlanningBoardWorkOrderDto>()))
      .ToListAsync(cancellationToken);
    var branches = await context.Vestigingen.AsNoTracking().OrderBy(item => item.Naam)
      .Select(item => new PlanningBoardLookupDto(item.Id, item.Naam)).ToListAsync(cancellationToken);
    // Functies voor 'Wie & wat nodig' = de lijst Arbeid: actieve functies met een geldend standaardtarief
    // (de tabel functies bevat ook competenties van inhuurmedewerkers zonder arbeidstarief).
    var vandaag = Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday;
    var functieRijen = await context.PlanningFuncties.AsNoTracking()
      .Where(item => item.Aan && context.PlanningStandaardTarieven.Any(rate => rate.FunctieId == item.Id && rate.GeldigVanaf <= vandaag))
      .OrderBy(item => item.Naam).Select(item => new { item.Naam, item.Code }).ToListAsync(cancellationToken);
    var functions = functieRijen.Select(item => item.Naam).ToList();
    // code van het type arbeid achter de omschrijving in Wie & wat nodig
    var functieCodes = functieRijen.Where(item => !string.IsNullOrWhiteSpace(item.Code))
      .GroupBy(item => item.Naam).ToDictionary(group => group.Key, group => group.First().Code!.Trim());
    // "Types" in Wie & wat nodig zijn de materieelcategorieën (hoofdindeling), niet de materieelgroepen uit de import.
    var equipmentTypes = await context.MaterieelCategorieen.AsNoTracking().OrderBy(item => item.Volgorde).ThenBy(item => item.Naam)
      .Select(item => new PlanningMaterialLookupDto(item.Id, item.Naam)).ToListAsync(cancellationToken);
    var equipment = await context.MaterieelItems.AsNoTracking().Where(item => item.IsActive)
      .OrderBy(item => item.Omschrijving)
      .Select(item => new PlanningEquipmentLookupDto(
        item.Id, item.Omschrijving ?? item.Zoeknaam ?? item.Kenteken ?? "Materieel", item.MaterieelGroepId, item.MaterieelCategorieId, item.StandplaatsId, item.Kenteken, item.Zoeknaam))
      .ToListAsync(cancellationToken);
    var articles = await context.Artikelen.AsNoTracking().Where(item => item.Actief)
      .OrderBy(item => item.Naam).Select(item => new PlanningArticleLookupDto(
        item.Id, item.Naam, item.Categorie.Naam, item.Eenheid.Naam)).ToListAsync(cancellationToken);
    var employees = await context.UserInformation.AsNoTracking().Where(item => item.IsActive && item.OpPlanbord)
      .OrderBy(item => item.DisplayName)
      .Select(item => new PlanningWorkOrderEmployeeLookupDto(item.KeycloakSubject, item.DisplayName ?? "Onbekende medewerker", item.JobTitle))
      .ToListAsync(cancellationToken);
    var nietDeclarabel = NietDeclarabeleNamen();
    // Specifiek maken: ook alle inzetbare inhuurmedewerkers (loondienst, zzp en extern)
    var subcontractors = await context.Inhuurmedewerkers.AsNoTracking()
      .Where(item => item.Actief && item.OpPlanbord && (item.UitDienstPer == null || item.UitDienstPer > vandaag))
      .Where(item => !(item.ContractType == InhuurContract.Loondienst && nietDeclarabel.Contains(item.Naam.Trim().ToLower())))
      .OrderBy(item => item.Naam)
      .Select(item => new PlanningWorkOrderSubcontractorLookupDto(item.Id, item.Naam, item.Functie, item.Leverancier.Bedrijfsnaam, item.ContractType))
      .ToListAsync(cancellationToken);
    return new(customers, branches, functions, equipmentTypes, equipment, articles, employees, subcontractors, functieCodes);
  }

  /// <param name="vestigingId">Gekozen vestiging in de header; inhuur zonder vestiging blijft altijd zichtbaar.</param>
  public Task<List<PlanningSubcontractorListDto>> ListSubcontractorsAsync(CancellationToken cancellationToken, Guid? vestigingId = null) =>
    context.Inhuurmedewerkers.AsNoTracking()
      .Where(item => vestigingId == null || item.VestigingId == null || item.VestigingId == vestigingId)
      .OrderBy(item => item.Naam)
      .Select(item => new PlanningSubcontractorListDto(
        item.Id, item.LeverancierId, item.Leverancier.Bedrijfsnaam, item.Naam, item.Functie,
        item.Telefoon, item.Email, item.Actief, item.Version,
        context.InhuurmedewerkerFuncties.Where(link => link.InhuurmedewerkerId == item.Id)
          .OrderBy(link => link.Functie.Naam).Select(link => link.Functie.Naam).ToList(), item.UitDienstPer, item.ContractType,
        context.Vestigingen.Where(branch => branch.Id == item.VestigingId).Select(branch => branch.Naam).FirstOrDefault(), item.OpPlanbord))
      .ToListAsync(cancellationToken);

  public async Task<PlanningBoardSaveResult> CreateAsync(
    PlanningBoardWorkOrderWriteDto request, CancellationToken cancellationToken)
  {
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    if (request.NieuweKlant is { } newCustomer)
    {
      var customer = new Klant
      {
        Aan = true, Debiteurnummer = "N-" + Guid.NewGuid().ToString("N")[..12].ToUpperInvariant(),
        Bedrijfsnaam = newCustomer.Bedrijfsnaam!.Trim(), Straat = newCustomer.Straat,
        Postcode = newCustomer.Postcode, Plaats = newCustomer.Plaats,
        TelefoonAlgemeen = newCustomer.Telefoon, EmailAlgemeen = newCustomer.Email,
        Version = 1, TarievenVersion = 1
      };
      context.Klanten.Add(customer);
      await context.SaveChangesAsync(cancellationToken);
      request = request with { KlantId = customer.Id };
    }
    if (request.NieuweBesteller is { } newBuyer && request.KlantId > 0)
    {
      var buyer = new KlantContactpersoon
      {
        KlantId = request.KlantId, Naam = newBuyer.Naam!.Trim(),
        Telefoon = newBuyer.Telefoon, Email = newBuyer.Email
      };
      context.KlantContactpersonen.Add(buyer);
      await context.SaveChangesAsync(cancellationToken);
      request = request with { BestellerId = buyer.Id, BestellerNaam = buyer.Naam,
        BestellerTelefoon = buyer.Telefoon, BestellerEmail = buyer.Email };
    }
    if (!await ReferencesExistAsync(request, cancellationToken))
      return new(PlanningBoardSaveStatus.Invalid, null);
    var number = await numberAllocator.AllocateAsync(cancellationToken);
    var order = new Werkopdracht
    {
      Id = Guid.NewGuid(), Nummer = number, KlantId = request.KlantId,
      Omschrijving = request.Omschrijving!.Trim(), StartDatum = request.StartDatum,
      EindDatum = request.EindDatum, IsOptie = request.IsOptie, OptieTot = request.OptieTot,
      Kleur = request.Kleur!, VestigingId = request.VestigingId, Soort = request.Soort,
      InternProjectnummer = request.InternProjectnummer, BestellerId = request.BestellerId,
      BestellerNaam = request.BestellerNaam, BestellerTelefoon = request.BestellerTelefoon,
      BestellerEmail = request.BestellerEmail, OptieReden = request.OptieReden,
      WeekendOverslaan = request.WeekendOverslaan, Achteraf = request.Achteraf, GeschatteUren = request.GeschatteUren,
      UiterlijkKlaar = request.UiterlijkKlaar, Prioriteit = request.Prioriteit,
      KorteWerkomschrijving = request.KorteWerkomschrijving, WerkInhoud = request.WerkInhoud,
      Instructies = request.Instructies, Werkadres = request.Werkadres, WerkPostcode = request.WerkPostcode,
      WerkPlaats = request.WerkPlaats, GpsLocatie = request.GpsLocatie,
      ContactLocatieNaam = request.ContactLocatieNaam, ContactLocatieTelefoon = request.ContactLocatieTelefoon,
      StartOpLocatie = request.StartOpLocatie, EindOpLocatie = request.EindOpLocatie,
      PauzeMinuten = request.PauzeMinuten, MeerdereDiensten = request.MeerdereDiensten,
      Voorraad = request.Werkvoorraad, Version = 1
    };
    if (request.Klussen is { Count: > 0 }) AddJobs(order, request.Klussen);
    else AddGeneratedJobs(order, request);
    AddChildren(order, request);
    context.Werkopdrachten.Add(order);
    await context.SaveChangesAsync(cancellationToken);
    await SchrijfVoorraadBehoeftenAsync(order.Id, request, cancellationToken);
    if (request.Klussen is not { Count: > 0 }) await ZetSpecifiekeMedewerkersAsync(order.Id, request, cancellationToken);
    if (request.Klussen is not { Count: > 0 }) await ZetSpecifiekMaterieelAsync(order.Id, request, cancellationToken);
    var saved = await GetAsync(order.Id, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, saved);
  }

  public async Task<PlanningBoardSaveResult> SaveAsync(
    Guid id, long version, PlanningBoardWorkOrderWriteDto request, CancellationToken cancellationToken)
  {
    if (!await ReferencesExistAsync(request, cancellationToken))
      return new(PlanningBoardSaveStatus.Invalid, null);
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var updated = await context.Werkopdrachten.Where(order => order.Id == id && order.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(order => order.Version, order => order.Version + 1)
        .SetProperty(order => order.Nummer, request.Nummer!.Trim())
        .SetProperty(order => order.KlantId, request.KlantId)
        .SetProperty(order => order.Omschrijving, request.Omschrijving!.Trim())
        .SetProperty(order => order.StartDatum, request.StartDatum)
        .SetProperty(order => order.EindDatum, request.EindDatum)
        .SetProperty(order => order.IsOptie, request.IsOptie)
        .SetProperty(order => order.OptieTot, request.OptieTot)
        .SetProperty(order => order.VestigingId, request.VestigingId)
        .SetProperty(order => order.Kleur, request.Kleur!)
        .SetProperty(order => order.Soort, request.Soort)
        .SetProperty(order => order.InternProjectnummer, request.InternProjectnummer)
        .SetProperty(order => order.BestellerId, request.BestellerId)
        .SetProperty(order => order.BestellerNaam, request.BestellerNaam)
        .SetProperty(order => order.BestellerTelefoon, request.BestellerTelefoon)
        .SetProperty(order => order.BestellerEmail, request.BestellerEmail)
        .SetProperty(order => order.OptieReden, request.OptieReden)
        .SetProperty(order => order.WeekendOverslaan, request.WeekendOverslaan)
        .SetProperty(order => order.Achteraf, request.Achteraf)
        .SetProperty(order => order.GeschatteUren, request.GeschatteUren)
        .SetProperty(order => order.UiterlijkKlaar, request.UiterlijkKlaar)
        .SetProperty(order => order.Prioriteit, request.Prioriteit)
        .SetProperty(order => order.KorteWerkomschrijving, request.KorteWerkomschrijving)
        .SetProperty(order => order.WerkInhoud, request.WerkInhoud)
        .SetProperty(order => order.Instructies, request.Instructies)
        .SetProperty(order => order.Werkadres, request.Werkadres)
        .SetProperty(order => order.WerkPostcode, request.WerkPostcode)
        .SetProperty(order => order.WerkPlaats, request.WerkPlaats)
        .SetProperty(order => order.GpsLocatie, request.GpsLocatie)
        .SetProperty(order => order.ContactLocatieNaam, request.ContactLocatieNaam)
        .SetProperty(order => order.ContactLocatieTelefoon, request.ContactLocatieTelefoon)
        .SetProperty(order => order.StartOpLocatie, request.StartOpLocatie)
        .SetProperty(order => order.EindOpLocatie, request.EindOpLocatie)
        .SetProperty(order => order.PauzeMinuten, request.PauzeMinuten)
        .SetProperty(order => order.MeerdereDiensten, request.MeerdereDiensten)
        .SetProperty(order => order.Voorraad, request.Werkvoorraad), cancellationToken);
    if (updated == 0)
    {
      var exists = await context.Werkopdrachten.AsNoTracking().AnyAsync(order => order.Id == id, cancellationToken);
      return new(exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound, null);
    }
    var today = DateOnly.FromDateTime(DateTime.Today);
    // De klussen worden hieronder opnieuw opgebouwd. Een werkbon houdt daarbij zijn id (op nummer) en zijn
    // gedigitaliseerde uren, zodat printen/status wijzigen geen bestaande bon of registratie weggooit.
    var werkbonIds = await context.Werkbonnen.AsNoTracking()
      .Where(slip => slip.Inzet.Klus.WerkopdrachtId == id)
      .Select(slip => new { slip.Nummer, slip.Id }).ToDictionaryAsync(slip => slip.Nummer, slip => slip.Id, StringComparer.Ordinal, cancellationToken);
    var bewaarRegistraties = request.Klussen is { Count: > 0 } && werkbonIds.Count > 0;
    if (bewaarRegistraties)
    {
      // Tijdelijke kopie binnen deze transactie (verdwijnt bij commit of rollback).
      await context.Database.ExecuteSqlRawAsync(
        "create temp table tmp_wb_reg (like werkbon_registraties) on commit drop; " +
        "create temp table tmp_wb_reg_extra (like werkbon_registratie_extra) on commit drop;", cancellationToken);
      await context.Database.ExecuteSqlInterpolatedAsync($"""
        insert into tmp_wb_reg
          select r.* from werkbon_registraties r
          join werkbonnen w on w.id = r.werkbon_id join inzet i on i.id = w.inzet_id join klussen k on k.id = i.klus_id
          where k.werkopdracht_id = {id}
        """, cancellationToken);
      await context.Database.ExecuteSqlRawAsync(
        "insert into tmp_wb_reg_extra select e.* from werkbon_registratie_extra e " +
        "where e.werkbon_id in (select werkbon_id from tmp_wb_reg);", cancellationToken);
    }
    // Klussen die met hun id terugkomen blijven bestaan (zelfde id, met hun materialen, inhuur, tarief, pauze en
    // dienstnaam); alleen behoefte, inzet en materieelinzet worden vervangen. Klussen die niet terugkomen vervallen.
    var behouden = new HashSet<Guid>();
    // dagen die zonder vaste tijd gepland staan: het formulier kent dit niet en bouwt klussen zonder inzet opnieuw op
    // Lege klussen (nog geen mens erop) bouwt het formulier opnieuw op. Hier staat wat daarvan moet terugkomen: het
    // materieel dat er al op stond en, bij meerdere diensten, de dienst zelf.
    var leeg = new List<LegeKlus>();
    var dagenZonderTijd = (await context.Klussen.AsNoTracking()
      .Where(job => job.WerkopdrachtId == id && !job.Verwijderd && job.ZonderTijd && job.Datum != null)
      .Select(job => job.Datum!.Value).ToListAsync(cancellationToken)).ToHashSet();
    if (request.Klussen is { Count: > 0 })
    {
      var gevraagd = request.Klussen.Where(job => job.Id.HasValue).Select(job => job.Id!.Value).ToList();
      behouden = (await context.Klussen.Where(job => job.WerkopdrachtId == id && gevraagd.Contains(job.Id))
        .Select(job => job.Id).ToListAsync(cancellationToken)).ToHashSet();
      var bewaar = behouden.ToList();
      // Bonnen die in het verzoek staan worden hieronder met hun eigen id opnieuw gezet, ook als ze naar een andere klus gaan.
      var genoemd = request.Klussen.SelectMany(job => job.Inzetten ?? []).Where(item => item.Werkbon is not null)
        .Select(item => item.Werkbon!.Nummer!.Trim()).ToList();
      await context.Inzetten.Where(item => item.Klus.WerkopdrachtId == id && item.Actief && item.Werkbon != null && genoemd.Contains(item.Werkbon.Nummer))
        .ExecuteDeleteAsync(cancellationToken);
      await VerwijderKlussenAsync(context.Klussen.Where(job => job.WerkopdrachtId == id && !job.Verwijderd && !bewaar.Contains(job.Id)),
        "Klus uit planning verwijderd", cancellationToken);
      await context.KlusBehoeften.Where(item => bewaar.Contains(item.KlusId)).ExecuteDeleteAsync(cancellationToken);
      // Wie van de klus is gehaald en al een werkbon had: de inzet vervalt, de bon blijft terug te vinden.
      await LaatWerkbonnenVervallenAsync(context.Inzetten.Where(item => bewaar.Contains(item.KlusId) && item.Actief && item.Werkbon != null),
        "Medewerker van de klus gehaald", cancellationToken);
      await context.Inzetten.Where(item => bewaar.Contains(item.KlusId) && item.Werkbon == null).ExecuteDeleteAsync(cancellationToken);
      await context.MaterieelInzetten.Where(item => bewaar.Contains(item.KlusId)).ExecuteDeleteAsync(cancellationToken);
      foreach (var job in request.Klussen.Where(job => job.Id.HasValue && behouden.Contains(job.Id.Value)).DistinctBy(job => job.Id))
      {
        var benodigd = job.Behoeften is { Count: > 0 } ? job.Behoeften.Where(item => item.Soort == "mens").Sum(item => item.Aantal) : job.BenodigdeMedewerkers;
        await context.Klussen.Where(item => item.Id == job.Id!.Value).ExecuteUpdateAsync(setters => setters
          .SetProperty(item => item.Omschrijving, job.Omschrijving!.Trim())
          .SetProperty(item => item.StartDatum, job.StartDatum).SetProperty(item => item.EindDatum, job.EindDatum)
          .SetProperty(item => item.BenodigdeMedewerkers, benodigd)
          .SetProperty(item => item.StartTijd, job.StartTijd).SetProperty(item => item.EindTijd, job.EindTijd)
          .SetProperty(item => item.Sorteervolgorde, job.Sorteervolgorde).SetProperty(item => item.Datum, job.Datum)
          .SetProperty(item => item.ReisHeen, job.ReisHeen).SetProperty(item => item.ReisTerug, job.ReisTerug)
          .SetProperty(item => item.ZonderTijd, item => job.ZonderTijd ?? item.ZonderTijd), cancellationToken);
      }
    }
    else
    {
      if (!request.Werkvoorraad) await KlussenBuitenPeriodeAsync(id, request, dagenZonderTijd, leeg, cancellationToken);
      leeg.AddRange((await context.Klussen.AsNoTracking().Include(job => job.MaterieelInzetten)
        .Where(job => job.WerkopdrachtId == id && !job.Verwijderd && job.Datum >= today && !job.Inzetten.Any(assignment => assignment.Actief))
        .OrderBy(job => job.Datum).ThenBy(job => job.Sorteervolgorde).ToListAsync(cancellationToken))
        .Select(job => new LegeKlus(job.Datum!.Value, job.StartTijd, job.EindTijd, [.. job.MaterieelInzetten.OrderBy(item => item.Sorteervolgorde)])));
      await VerwijderKlussenAsync(context.Klussen.Where(job => job.WerkopdrachtId == id && !job.Verwijderd &&
        job.Datum >= today && !job.Inzetten.Any(assignment => assignment.Actief)), "Klus uit planning verwijderd", cancellationToken);
      // Weekend overslaan: ook bezette weekendklussen vanaf vandaag vervallen, anders blijven mensen en materieel op het
      // planbord en de teampagina in het weekend staan. Een klus met een geldige werkbon blijft staan.
      if (request.WeekendOverslaan)
        await VerwijderKlussenAsync(context.Klussen.Where(job => job.WerkopdrachtId == id && !job.Verwijderd && job.Datum >= today &&
            (job.Datum!.Value.DayOfWeek == DayOfWeek.Saturday || job.Datum!.Value.DayOfWeek == DayOfWeek.Sunday) &&
            !job.Inzetten.Any(assignment => assignment.Werkbon != null && assignment.Werkbon.Status != "vervallen")),
          "Weekend overgeslagen", cancellationToken);
      // Hetzelfde voor losse dagen die in het formulier zijn uitgezet.
      var uitgezet = (request.VrijeDagen ?? []).Where(date => date >= today).Select(date => (DateOnly?)date).ToList();
      if (uitgezet.Count > 0)
        await VerwijderKlussenAsync(context.Klussen.Where(job => job.WerkopdrachtId == id && !job.Verwijderd && uitgezet.Contains(job.Datum) &&
            !job.Inzetten.Any(assignment => assignment.Werkbon != null && assignment.Werkbon.Status != "vervallen")),
          "Dag uitgezet in de werkopdracht", cancellationToken);
      // reistijd uit het formulier geldt ook voor de klussen die blijven staan (vanaf vandaag; bij spoed ook eerder)
      // klussen in het verleden alleen aanvullen als ze nog geen reistijd hebben (bijv. omdat het formulier die vroeger niet meestuurde)
      var achteraf = request.Achteraf;
      if (Minuten(request.ReisHeenMinuten) is { } heen)
        await context.Klussen.Where(job => job.WerkopdrachtId == id && (achteraf || job.Datum == null || job.Datum >= today || job.ReisHeen == null))
          .ExecuteUpdateAsync(setters => setters.SetProperty(job => job.ReisHeen, heen), cancellationToken);
      if (Minuten(request.ReisTerugMinuten) is { } terug)
        await context.Klussen.Where(job => job.WerkopdrachtId == id && (achteraf || job.Datum == null || job.Datum >= today || job.ReisTerug == null))
          .ExecuteUpdateAsync(setters => setters.SetProperty(job => job.ReisTerug, terug), cancellationToken);
    }
    await context.WerkopdrachtOrdernummers.Where(item => item.WerkopdrachtId == id).ExecuteDeleteAsync(cancellationToken);
    await context.WerkopdrachtVrijeDagen.Where(item => item.WerkopdrachtId == id).ExecuteDeleteAsync(cancellationToken);
    await context.WerkopdrachtMaterialen.Where(item => item.WerkopdrachtId == id).ExecuteDeleteAsync(cancellationToken);
    var order = new Werkopdracht { Id = id };
    if (request.Klussen is { Count: > 0 }) AddJobs(order, request.Klussen, werkbonIds, behouden);
    else
    {
      var staan = await context.Klussen.AsNoTracking()
        .Where(job => job.WerkopdrachtId == id && !job.Verwijderd && job.Datum != null)
        .Select(job => new { Datum = job.Datum!.Value, job.StartTijd }).ToListAsync(cancellationToken);
      AddGeneratedJobs(order, request, staan.ToLookup(job => job.Datum, job => job.StartTijd), leeg);
      foreach (var job in order.Klussen) job.ZonderTijd = dagenZonderTijd.Contains(job.Datum!.Value);
      ZetMaterieelTerug(order, leeg);
    }
    AddChildren(order, request);
    foreach (var job in order.Klussen)
    {
      if (!behouden.Contains(job.Id)) { context.Klussen.Add(job); continue; }
      // bestaande klus: alleen de vervangen onderdelen toevoegen
      context.KlusBehoeften.AddRange(job.Behoeften);
      context.Inzetten.AddRange(job.Inzetten);
      context.MaterieelInzetten.AddRange(job.MaterieelInzetten);
    }
    context.WerkopdrachtOrdernummers.AddRange(order.Ordernummers);
    context.WerkopdrachtVrijeDagen.AddRange(order.VrijeDagen);
    context.WerkopdrachtMaterialen.AddRange(order.Materialen);
    await context.SaveChangesAsync(cancellationToken);
    if (bewaarRegistraties)
      await context.Database.ExecuteSqlRawAsync("""
        insert into werkbon_registraties
          select t.* from tmp_wb_reg t where exists (select 1 from werkbonnen w where w.id = t.werkbon_id)
          on conflict do nothing;
        insert into werkbon_registratie_extra
          select t.* from tmp_wb_reg_extra t where exists (select 1 from werkbon_registraties r where r.werkbon_id = t.werkbon_id)
          on conflict do nothing;
        drop table tmp_wb_reg;
        drop table tmp_wb_reg_extra;
        """, cancellationToken);
    await SchrijfVoorraadBehoeftenAsync(id, request, cancellationToken);
    if (request.Klussen is not { Count: > 0 }) await ZetSpecifiekeMedewerkersAsync(id, request, cancellationToken);
    if (request.Klussen is not { Count: > 0 }) await ZetSpecifiekMaterieelAsync(id, request, cancellationToken);
    if (request.Klussen is not { Count: > 0 }) await PeriodeOmGeplandeDagenAsync(id, request, cancellationToken);
    var saved = await GetAsync(id, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, saved);
  }

  /// <summary>Maakt werkbonnen bij bestaande inzetten of werkt ze bij; de planning zelf blijft ongewijzigd.</summary>
  public async Task<PlanningBoardSaveResult> SaveWorkSlipsAsync(
    Guid id, long version, IReadOnlyCollection<PlanningWorkSlipChangeDto> changes, CancellationToken cancellationToken)
  {
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var updated = await context.Werkopdrachten.Where(order => order.Id == id && order.Version == version)
      .ExecuteUpdateAsync(setters => setters.SetProperty(order => order.Version, order => order.Version + 1), cancellationToken);
    if (updated == 0)
    {
      var exists = await context.Werkopdrachten.AsNoTracking().AnyAsync(order => order.Id == id, cancellationToken);
      return new(exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound, null);
    }
    var ids = changes.Select(change => change.InzetId).ToList();
    var assignments = await context.Inzetten.Include(item => item.Werkbon)
      .Where(item => ids.Contains(item.Id) && item.Actief && !item.Klus.Verwijderd && item.Klus.WerkopdrachtId == id)
      .ToDictionaryAsync(item => item.Id, cancellationToken);
    if (assignments.Count != ids.Count) return new(PlanningBoardSaveStatus.Invalid, null);
    foreach (var change in changes)
    {
      var assignment = assignments[change.InzetId];
      var request = change.Werkbon!;
      var nummer = request.Nummer!.Trim();
      if (assignment.Werkbon is not { } slip)
        context.Werkbonnen.Add(slip = new Werkbon
        {
          Id = Guid.NewGuid(), InzetId = assignment.Id, Nummer = nummer,
          MedewerkerId = assignment.MedewerkerId, InhuurmedewerkerId = assignment.InhuurmedewerkerId
        });
      // een bestaande bon houdt altijd zijn eigen nummer
      else if (slip.Nummer != nummer) return new(PlanningBoardSaveStatus.Invalid, null);
      slip.Status = request.Status!;
      slip.GewijzigdNaUitgifte = request.GewijzigdNaUitgifte;
      slip.UitgereiktOp = request.UitgereiktOp;
      slip.BinnenOp = request.BinnenOp;
    }
    await context.SaveChangesAsync(cancellationToken);
    var saved = await GetAsync(id, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, saved);
  }

  public async Task<PlanningSubcontractorSaveResult> CreateSubcontractorAsync(
    PlanningSubcontractorWriteDto request, CancellationToken cancellationToken)
  {
    if (!await context.Leveranciers.AsNoTracking().AnyAsync(item => item.Id == request.LeverancierId, cancellationToken))
      return new(PlanningBoardSaveStatus.Invalid, null);
    var item = new Inhuurmedewerker
    {
      Id = Guid.NewGuid(), LeverancierId = request.LeverancierId, Naam = request.Naam!.Trim(),
      Functie = request.Functie, Telefoon = request.Telefoon, Email = request.Email,
      Actief = Vsvk.Api.Services.Dienstverband.IsActief(
        request.Actief, request.UitDienstPer, Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday),
      UitDienstPer = request.UitDienstPer, Version = 1
    };
    context.Inhuurmedewerkers.Add(item);
    await context.SaveChangesAsync(cancellationToken);
    var saved = await context.Inhuurmedewerkers.AsNoTracking().Where(candidate => candidate.Id == item.Id)
      .Select(candidate => new PlanningSubcontractorListDto(
        candidate.Id, candidate.LeverancierId, candidate.Leverancier.Bedrijfsnaam, candidate.Naam,
        candidate.Functie, candidate.Telefoon, candidate.Email, candidate.Actief, candidate.Version, null,
        candidate.UitDienstPer, candidate.ContractType, null, candidate.OpPlanbord))
      .SingleAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, saved);
  }

  public async Task<PlanningBoardSaveStatus> DeleteAsync(
    Guid id, long version, CancellationToken cancellationToken)
  {
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var deleted = await context.Werkopdrachten
      .Where(order => order.Id == id && order.Version == version)
      .ExecuteDeleteAsync(cancellationToken);
    if (deleted == 0)
    {
      var exists = await context.Werkopdrachten.AsNoTracking().AnyAsync(order => order.Id == id, cancellationToken);
      return exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound;
    }
    await transaction.CommitAsync(cancellationToken);
    return PlanningBoardSaveStatus.Saved;
  }

  public async Task<PlanningBoardSaveResult> SetLifecycleAsync(
    Guid id, long version, string state, CancellationToken cancellationToken)
  {
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var updated = await context.Werkopdrachten.Where(order => order.Id == id && order.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(order => order.Version, order => order.Version + 1)
        .SetProperty(order => order.Voorraad, state == "voorraad")
        .SetProperty(order => order.Geannuleerd, state == "annuleren"), cancellationToken);
    if (updated == 0)
    {
      var exists = await context.Werkopdrachten.AsNoTracking().AnyAsync(order => order.Id == id, cancellationToken);
      return new(exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound, null);
    }
    if (state == "voorraad") await NaarVoorraadAsync(id, cancellationToken);
    if (state == "annuleren") await ReleaseResourcesAsync(id, cancellationToken);
    var saved = await GetAsync(id, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, saved);
  }

  /// <summary>
  /// Terug naar de werkvoorraad: de behoefte van de eerstvolgende klus wordt bewaard bij de werkopdracht en alle klussen
  /// vanaf vandaag vervallen, met mensen en materieel. Gewerkte dagen (eerdere dagen, of een bon die al binnen is) blijven.
  /// Een klus met een open werkbon wordt verborgen in plaats van verwijderd, zodat de vervallen bon terug te vinden is.
  /// </summary>
  private async Task NaarVoorraadAsync(Guid id, CancellationToken cancellationToken)
  {
    var vandaag = Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday;
    var bron = await context.Klussen.AsNoTracking()
      .Where(job => job.WerkopdrachtId == id && !job.Verwijderd && job.Behoeften.Any(need => need.Aantal > 0))
      .OrderBy(job => job.Datum == null || job.Datum < vandaag).ThenBy(job => job.Datum).ThenBy(job => job.Sorteervolgorde)
      .Select(job => (Guid?)job.Id).FirstOrDefaultAsync(cancellationToken);
    if (bron is { } klusId)
    {
      await context.Database.ExecuteSqlInterpolatedAsync($"delete from werkopdracht_behoeften where werkopdracht_id = {id}", cancellationToken);
      var volgorde = 0;
      // zonder de specifiek gekozen medewerker: die kies je pas weer bij het inplannen
      foreach (var need in await context.KlusBehoeften.AsNoTracking().Where(item => item.KlusId == klusId && item.Aantal > 0)
        .OrderBy(item => item.Volgorde).ThenBy(item => item.Id).ToListAsync(cancellationToken))
        await context.Database.ExecuteSqlInterpolatedAsync($"""
          insert into werkopdracht_behoeften (werkopdracht_id, soort, aantal, rol, skill, materieel_id, materieel_groep_id, materieel_categorie_id, losse_verhuur, sorteervolgorde)
          values ({id}, {need.Soort}, {need.Aantal}, {need.Rol}, {need.Skill}, {need.MaterieelId}, {need.MaterieelGroepId}, {need.MaterieelCategorieId}, {need.LosseVerhuur}, {volgorde++})
          """, cancellationToken);
    }

    var los = await context.Klussen.AsNoTracking()
      .Where(job => job.WerkopdrachtId == id && !job.Verwijderd && job.Datum >= vandaag && !job.Inzetten.Any(item =>
        item.Werkbon != null && (item.Werkbon.Status == "retour" || item.Werkbon.Status == "binnen" || item.Werkbon.Status == "verwerkt")))
      .Select(job => new { job.Id, MetBon = job.Inzetten.Any(item => item.Werkbon != null) }).ToListAsync(cancellationToken);
    var ids = los.Select(job => job.Id).ToList();
    await VerwijderKlussenAsync(context.Klussen.Where(job => ids.Contains(job.Id)), "Werkopdracht terug naar de werkvoorraad", cancellationToken);
  }

  /// <summary>
  /// Haalt klussen uit de planning. Hoort er een werkbon bij, dan wordt de klus verborgen in plaats van verwijderd: de bon
  /// is al uitgereikt of gemaakt en moet met zijn nummer en uren terug te vinden blijven.
  /// </summary>
  private async Task VerwijderKlussenAsync(IQueryable<Klus> klussen, string reden, CancellationToken cancellationToken)
  {
    var los = await klussen.AsNoTracking()
      .Select(job => new { job.Id, MetBon = job.Inzetten.Any(item => item.Werkbon != null) }).ToListAsync(cancellationToken);
    var weg = los.Where(job => !job.MetBon).Select(job => job.Id).ToList();
    var verbergen = los.Where(job => job.MetBon).Select(job => job.Id).ToList();
    if (weg.Count > 0) await context.Klussen.Where(job => weg.Contains(job.Id)).ExecuteDeleteAsync(cancellationToken);
    if (verbergen.Count == 0) return;
    await LaatWerkbonnenVervallenAsync(context.Inzetten.Where(item => verbergen.Contains(item.KlusId)), reden, cancellationToken);
    await context.MaterieelInzetten.Where(item => verbergen.Contains(item.KlusId)).ExecuteDeleteAsync(cancellationToken);
    await context.Klussen.Where(job => verbergen.Contains(job.Id))
      .ExecuteUpdateAsync(setters => setters.SetProperty(job => job.Verwijderd, true), cancellationToken);
  }

  /// <summary>Open werkbonnen vervallen, bonnen die al binnen zijn houden hun status; de inzetten worden inactief.</summary>
  private async Task LaatWerkbonnenVervallenAsync(IQueryable<Inzet> inzetten, string reden, CancellationToken cancellationToken)
  {
    var ids = await inzetten.Select(item => item.Id).ToListAsync(cancellationToken);
    if (ids.Count == 0) return;
    await context.Werkbonnen
      .Where(slip => ids.Contains(slip.InzetId) && (slip.Status == "aangemaakt" || slip.Status == "uitgereikt"))
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(slip => slip.Status, "vervallen")
        .SetProperty(slip => slip.VervallenOp, DateTimeOffset.UtcNow)
        .SetProperty(slip => slip.Vervalreden, reden), cancellationToken);
    await context.Inzetten.Where(item => ids.Contains(item.Id))
      .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Actief, false), cancellationToken);
  }

  /// <summary>
  /// Maakt mensen, materieel en materiaal los van alle klussen van een geannuleerde werkopdracht. Inzetten worden
  /// inactief in plaats van verwijderd: de werkbon (met eventueel gedigitaliseerde uren) hangt eraan en blijft bewaard.
  /// Open werkbonnen vervallen; bonnen die al binnen zijn houden hun status.
  /// </summary>
  private async Task ReleaseResourcesAsync(Guid workOrderId, CancellationToken cancellationToken)
  {
    await context.Werkbonnen
      .Where(slip => slip.Inzet.Klus.WerkopdrachtId == workOrderId &&
        (slip.Status == "aangemaakt" || slip.Status == "uitgereikt"))
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(slip => slip.Status, "vervallen")
        .SetProperty(slip => slip.VervallenOp, DateTimeOffset.UtcNow)
        .SetProperty(slip => slip.Vervalreden, "Werkopdracht geannuleerd"), cancellationToken);
    await context.Inzetten.Where(item => item.Klus.WerkopdrachtId == workOrderId && item.Actief)
      .ExecuteUpdateAsync(setters => setters.SetProperty(item => item.Actief, false), cancellationToken);
    await context.MaterieelInzetten.Where(item => item.Klus.WerkopdrachtId == workOrderId)
      .ExecuteDeleteAsync(cancellationToken);
    await context.KlusMaterialen.Where(item => item.Klus.WerkopdrachtId == workOrderId)
      .ExecuteDeleteAsync(cancellationToken);
    await context.WerkopdrachtMaterialen.Where(item => item.WerkopdrachtId == workOrderId)
      .ExecuteDeleteAsync(cancellationToken);
  }

  public async Task<PlanningSubcontractorSaveResult> SaveSubcontractorAsync(
    Guid id, long version, PlanningSubcontractorWriteDto request, CancellationToken cancellationToken)
  {
    if (!await context.Leveranciers.AsNoTracking().AnyAsync(item => item.Id == request.LeverancierId, cancellationToken))
      return new(PlanningBoardSaveStatus.Invalid, null);
    var actief = Vsvk.Api.Services.Dienstverband.IsActief(
      request.Actief, request.UitDienstPer, Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday);
    var updated = await context.Inhuurmedewerkers.Where(item => item.Id == id && item.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Version, item => item.Version + 1)
        .SetProperty(item => item.LeverancierId, request.LeverancierId)
        .SetProperty(item => item.Naam, request.Naam!.Trim())
        .SetProperty(item => item.Functie, request.Functie)
        .SetProperty(item => item.Telefoon, request.Telefoon)
        .SetProperty(item => item.Email, request.Email)
        .SetProperty(item => item.UitDienstPer, request.UitDienstPer)
        .SetProperty(item => item.Actief, actief), cancellationToken);
    if (updated == 0)
    {
      var exists = await context.Inhuurmedewerkers.AsNoTracking().AnyAsync(item => item.Id == id, cancellationToken);
      return new(exists ? PlanningBoardSaveStatus.Conflict : PlanningBoardSaveStatus.NotFound, null);
    }
    var saved = await context.Inhuurmedewerkers.AsNoTracking().Where(item => item.Id == id)
      .Select(item => new PlanningSubcontractorListDto(
        item.Id, item.LeverancierId, item.Leverancier.Bedrijfsnaam, item.Naam, item.Functie,
        item.Telefoon, item.Email, item.Actief, item.Version, null, item.UitDienstPer, item.ContractType, null, item.OpPlanbord)).SingleAsync(cancellationToken);
    return new(PlanningBoardSaveStatus.Saved, saved);
  }

  private async Task<bool> ReferencesExistAsync(
    PlanningBoardWorkOrderWriteDto request, CancellationToken cancellationToken)
  {
    if (!await context.Klanten.AsNoTracking().AnyAsync(item => item.Id == request.KlantId, cancellationToken))
      return false;
    var jobs = request.Klussen ?? [];
    var employeeIds = jobs.SelectMany(job => job.Inzetten ?? [])
      .Where(item => item.MedewerkerId.HasValue).Select(item => item.MedewerkerId!.Value).Distinct().ToList();
    var subcontractorIds = jobs.SelectMany(job => job.Inzetten ?? [])
      .Where(item => item.InhuurmedewerkerId.HasValue).Select(item => item.InhuurmedewerkerId!.Value)
      .Concat((request.Behoeften ?? []).Concat(jobs.SelectMany(job => job.Behoeften ?? []))
        .Where(need => need.InhuurmedewerkerId.HasValue).Select(need => need.InhuurmedewerkerId!.Value))
      .Distinct().ToList();
    var equipmentIds = jobs.SelectMany(job => job.MaterieelInzetten ?? [])
      .Select(item => item.MaterieelId).Distinct().ToList();
    var operatorIds = jobs.SelectMany(job => job.MaterieelInzetten ?? [])
      .Where(item => item.MedewerkerId.HasValue).Select(item => item.MedewerkerId!.Value).Distinct().ToList();
    return await context.UserInformation.AsNoTracking().CountAsync(
      item => employeeIds.Contains(item.KeycloakSubject), cancellationToken) == employeeIds.Count
      && await context.UserInformation.AsNoTracking().CountAsync(
        item => operatorIds.Contains(item.KeycloakSubject), cancellationToken) == operatorIds.Count
      && await context.Inhuurmedewerkers.AsNoTracking().CountAsync(
        item => subcontractorIds.Contains(item.Id), cancellationToken) == subcontractorIds.Count
      && await context.MaterieelItems.AsNoTracking().CountAsync(
        item => equipmentIds.Contains(item.Id), cancellationToken) == equipmentIds.Count;
  }

  private static void AddJobs(Werkopdracht order, IEnumerable<PlanningBoardJobWriteDto> requests,
    IReadOnlyDictionary<string, Guid>? werkbonIds = null, IReadOnlySet<Guid>? behouden = null)
  {
    var gebruikt = new HashSet<Guid>(); // een gekopieerde klus met hetzelfde id krijgt een nieuw id
    foreach (var jobRequest in requests)
    {
      var job = new Klus
      {
        Id = jobRequest.Id is { } bestaand && behouden is not null && behouden.Contains(bestaand) && gebruikt.Add(bestaand) ? bestaand : Guid.NewGuid(), WerkopdrachtId = order.Id, Omschrijving = jobRequest.Omschrijving!.Trim(),
        StartDatum = jobRequest.StartDatum, EindDatum = jobRequest.EindDatum,
        BenodigdeMedewerkers = jobRequest.Behoeften is { Count: > 0 }
          ? jobRequest.Behoeften.Where(item => item.Soort == "mens").Sum(item => item.Aantal)
          : jobRequest.BenodigdeMedewerkers, StartTijd = jobRequest.StartTijd,
        EindTijd = jobRequest.EindTijd, Sorteervolgorde = jobRequest.Sorteervolgorde,
        Datum = jobRequest.Datum, ReisHeen = jobRequest.ReisHeen, ReisTerug = jobRequest.ReisTerug,
        ZonderTijd = jobRequest.ZonderTijd ?? false
      };
      foreach (var (need, volgorde) in (jobRequest.Behoeften ?? []).Select((item, index) => (item, index)))
        job.Behoeften.Add(new KlusBehoefte
        {
          Id = Guid.NewGuid(), KlusId = job.Id, Volgorde = volgorde, Aantal = need.Aantal, Rol = need.Rol, Skill = need.Skill,
          Soort = need.Soort, MaterieelId = need.MaterieelId, MaterieelGroepId = need.MaterieelGroepId,
          MaterieelCategorieId = need.MaterieelCategorieId, MedewerkerId = need.Soort == "mens" ? need.MedewerkerId : null,
          InhuurmedewerkerId = need.Soort == "mens" && need.MedewerkerId is null ? need.InhuurmedewerkerId : null,
          LosseVerhuur = need.LosseVerhuur
        });
      foreach (var assignmentRequest in jobRequest.Inzetten!)
      {
        var assignment = new Inzet
        {
          Id = Guid.NewGuid(), KlusId = job.Id, Datum = assignmentRequest.Datum,
          MedewerkerId = assignmentRequest.MedewerkerId, InhuurmedewerkerId = assignmentRequest.InhuurmedewerkerId,
          StartTijd = assignmentRequest.StartTijd, EindTijd = assignmentRequest.EindTijd,
          Behoefte = BehoefteSleutel(assignmentRequest.Behoefte),
          EigenVervoer = assignmentRequest.EigenVervoer,
          EigenVervoerKm = assignmentRequest.EigenVervoer ? assignmentRequest.EigenVervoerKm : null
        };
        if (assignmentRequest.Werkbon is { } slip)
          assignment.Werkbon = new Werkbon
          {
            Id = werkbonIds is not null && werkbonIds.TryGetValue(slip.Nummer!.Trim(), out var bestaandId) ? bestaandId : Guid.NewGuid(),
            InzetId = assignment.Id, Nummer = slip.Nummer!.Trim(),
            MedewerkerId = assignmentRequest.MedewerkerId,
            InhuurmedewerkerId = assignmentRequest.InhuurmedewerkerId,
            Status = slip.Status!, GewijzigdNaUitgifte = slip.GewijzigdNaUitgifte,
            UitgereiktOp = slip.UitgereiktOp, BinnenOp = slip.BinnenOp
          };
        job.Inzetten.Add(assignment);
      }
      foreach (var (materialRequest, volgorde) in (jobRequest.MaterieelInzetten ?? []).Select((item, index) => (item, index)))
        job.MaterieelInzetten.Add(new MaterieelInzet
        {
          Id = Guid.NewGuid(), KlusId = job.Id, Datum = materialRequest.Datum,
          MaterieelId = materialRequest.MaterieelId, MedewerkerId = materialRequest.MedewerkerId, Sorteervolgorde = volgorde,
          InhuurmedewerkerId = materialRequest.MedewerkerId.HasValue ? null : materialRequest.InhuurmedewerkerId,
          Behoefte = BehoefteSleutel(materialRequest.Behoefte)
        });

      order.Klussen.Add(job);
    }
  }

  /// <summary>Behoeftesleutel van het planbord opschonen: leeg wordt null, nooit langer dan de kolom.</summary>
  /// <summary>
  /// Wie &amp; wat nodig › Specifiek maken: een specifiek gekozen medewerker staat meteen ingepland op elke (komende) klus
  /// van de werkopdracht, vastgezet op zijn regel. Alleen bij opslaan vanuit het werkopdrachtformulier; wie niet meer
  /// specifiek gevraagd wordt en nog geen werkbon heeft, gaat er weer af.
  /// </summary>
  private async Task ZetSpecifiekeMedewerkersAsync(Guid orderId, PlanningBoardWorkOrderWriteDto request, CancellationToken cancellationToken)
  {
    if (request.Werkvoorraad) return;
    var mensen = (request.Behoeften ?? []).Where(need => string.IsNullOrEmpty(need.Soort) || need.Soort == "mens").ToList();
    var gevraagd = mensen.Where(need => need.MedewerkerId.HasValue)
      .GroupBy(need => need.MedewerkerId!.Value).Select(group => group.First()).ToList();
    // specifiek gekozen inhuurmedewerkers (ook loondienst uit inhuurmedewerkers)
    var gevraagdExtern = mensen.Where(need => need.MedewerkerId is null && need.InhuurmedewerkerId.HasValue)
      .GroupBy(need => need.InhuurmedewerkerId!.Value).Select(group => group.First()).ToList();
    var vandaag = Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday;
    var jobs = await context.Klussen.Where(job => job.WerkopdrachtId == orderId && !job.Verwijderd && (request.Achteraf || (job.Datum ?? job.StartDatum) >= vandaag))
      .Select(job => new { job.Id, Datum = job.Datum ?? job.StartDatum, job.StartTijd, job.EindTijd })
      .ToListAsync(cancellationToken);
    if (jobs.Count == 0) return;
    var jobIds = jobs.Select(job => job.Id).ToList();
    var gevraagdeIds = gevraagd.Select(need => need.MedewerkerId!.Value).ToList();
    var gevraagdeExterneIds = gevraagdExtern.Select(need => need.InhuurmedewerkerId!.Value).ToList();
    // eerder automatisch gezet, nu niet meer specifiek gevraagd en nog zonder werkbon: weghalen
    await context.Inzetten.Where(item => jobIds.Contains(item.KlusId) && item.MedewerkerId.HasValue &&
        item.Behoefte != null && item.Behoefte.Contains("|mw:") && !gevraagdeIds.Contains(item.MedewerkerId.Value) &&
        item.Werkbon == null)
      .ExecuteDeleteAsync(cancellationToken);
    await context.Inzetten.Where(item => jobIds.Contains(item.KlusId) && item.InhuurmedewerkerId.HasValue &&
        item.Behoefte != null && item.Behoefte.Contains("|ext:") && !gevraagdeExterneIds.Contains(item.InhuurmedewerkerId.Value) &&
        item.Werkbon == null)
      .ExecuteDeleteAsync(cancellationToken);
    if (gevraagd.Count == 0 && gevraagdExtern.Count == 0) return;
    var alGepland = await context.Inzetten.AsNoTracking()
      .Where(item => jobIds.Contains(item.KlusId) && item.Actief)
      .Select(item => new { item.KlusId, item.MedewerkerId, item.InhuurmedewerkerId }).ToListAsync(cancellationToken);
    foreach (var job in jobs)
    {
      foreach (var need in gevraagd)
      {
        if (alGepland.Any(item => item.KlusId == job.Id && item.MedewerkerId == need.MedewerkerId)) continue;
        var sleutel = PlanningKlusWindowRepository.RegelSleutel(new PlanningJobNeedDto(
          need.Aantal, need.Rol, need.Skill, null, false, null, "mens", null, need.MedewerkerId, null));
        context.Inzetten.Add(new Inzet
        {
          Id = Guid.NewGuid(), KlusId = job.Id, Datum = job.Datum, MedewerkerId = need.MedewerkerId,
          StartTijd = job.StartTijd, EindTijd = job.EindTijd, Behoefte = BehoefteSleutel(sleutel), Actief = true
        });
      }
      foreach (var need in gevraagdExtern)
      {
        if (alGepland.Any(item => item.KlusId == job.Id && item.InhuurmedewerkerId == need.InhuurmedewerkerId)) continue;
        var sleutel = PlanningKlusWindowRepository.RegelSleutel(new PlanningJobNeedDto(
          need.Aantal, need.Rol, need.Skill, null, false, null, "mens", null, null, need.InhuurmedewerkerId));
        context.Inzetten.Add(new Inzet
        {
          Id = Guid.NewGuid(), KlusId = job.Id, Datum = job.Datum, InhuurmedewerkerId = need.InhuurmedewerkerId,
          StartTijd = job.StartTijd, EindTijd = job.EindTijd, Behoefte = BehoefteSleutel(sleutel), Actief = true
        });
      }
    }
    await context.SaveChangesAsync(cancellationToken);
  }

  /// <summary>
  /// Wie &amp; wat nodig › Specifiek maken: een specifiek gekozen materieelstuk staat meteen op elke (komende) klus van de
  /// werkopdracht, vastgezet op zijn behoefteregel, en is daarmee op het planbord bezet, ook zonder medewerker die het bedient.
  /// Een stuk dat niet meer specifiek gevraagd wordt en nog geen bediener heeft, gaat er weer af.
  /// </summary>
  private async Task ZetSpecifiekMaterieelAsync(Guid orderId, PlanningBoardWorkOrderWriteDto request, CancellationToken cancellationToken)
  {
    if (request.Werkvoorraad) return;
    var gevraagd = (request.Materieel ?? []).Where(need => need.Aantal > 0 && need.MaterieelId.HasValue)
      .GroupBy(need => need.MaterieelId!.Value).Select(group => group.First()).ToList();
    var vandaag = Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday;
    var jobs = await context.Klussen.Where(job => job.WerkopdrachtId == orderId && !job.Verwijderd && (request.Achteraf || (job.Datum ?? job.StartDatum) >= vandaag))
      .Select(job => new { job.Id, Datum = job.Datum ?? job.StartDatum })
      .ToListAsync(cancellationToken);
    if (jobs.Count == 0) return;
    var jobIds = jobs.Select(job => job.Id).ToList();
    var gevraagdeIds = gevraagd.Select(need => need.MaterieelId!.Value).ToList();
    var bestaand = await context.MaterieelInzetten.Where(item => jobIds.Contains(item.KlusId)).ToListAsync(cancellationToken);
    // eerder automatisch gezet (vastgezet op een regel met dit stuk), nu niet meer specifiek gevraagd en zonder bediener: weghalen
    var weg = bestaand.Where(item => !gevraagdeIds.Contains(item.MaterieelId) && item.MedewerkerId == null &&
        item.InhuurmedewerkerId == null && item.Behoefte != null && item.Behoefte.StartsWith("materieel|", StringComparison.Ordinal) &&
        item.Behoefte.Split('|').ElementAtOrDefault(3) == item.MaterieelId.ToString()).ToList();
    context.MaterieelInzetten.RemoveRange(weg);
    bestaand = bestaand.Where(item => !weg.Contains(item)).ToList();
    foreach (var job in jobs)
    {
      var volgorde = bestaand.Where(item => item.KlusId == job.Id).Select(item => item.Sorteervolgorde).DefaultIfEmpty(-1).Max() + 1;
      foreach (var need in gevraagd)
      {
        if (bestaand.Any(item => item.KlusId == job.Id && item.MaterieelId == need.MaterieelId!.Value)) continue;
        var sleutel = PlanningKlusWindowRepository.RegelSleutel(new PlanningJobNeedDto(
          need.Aantal, need.Type, null, need.MaterieelId, need.LosseVerhuur, need.MaterieelGroepId, "materieel", need.MaterieelCategorieId));
        context.MaterieelInzetten.Add(new MaterieelInzet
        {
          Id = Guid.NewGuid(), KlusId = job.Id, Datum = job.Datum, MaterieelId = need.MaterieelId!.Value,
          Sorteervolgorde = volgorde++, Behoefte = BehoefteSleutel(sleutel)
        });
      }
    }
    await context.SaveChangesAsync(cancellationToken);
  }

  /// <summary>Klus zonder mensen die het formulier opnieuw opbouwt, met wat er al op stond.</summary>
  private sealed record LegeKlus(DateOnly Datum, TimeOnly? Start, TimeOnly? Eind, List<MaterieelInzet> Materieel);

  /// <summary>Zet materieel van een opnieuw opgebouwde klus terug op dezelfde dag en, als dat kan, dezelfde dienst.</summary>
  private static void ZetMaterieelTerug(Werkopdracht order, List<LegeKlus> leeg)
  {
    foreach (var oud in leeg.Where(item => item.Materieel.Count > 0))
    {
      var dag = order.Klussen.Where(job => job.Datum == oud.Datum).ToList();
      var job = dag.FirstOrDefault(item => item.StartTijd == oud.Start && item.EindTijd == oud.Eind) ?? dag.FirstOrDefault();
      if (job is null) continue;
      foreach (var stuk in oud.Materieel.Where(stuk => job.MaterieelInzetten.All(item => item.MaterieelId != stuk.MaterieelId)))
        job.MaterieelInzetten.Add(new MaterieelInzet
        {
          Id = Guid.NewGuid(), KlusId = job.Id, Datum = oud.Datum, MaterieelId = stuk.MaterieelId, MedewerkerId = stuk.MedewerkerId,
          InhuurmedewerkerId = stuk.InhuurmedewerkerId, Behoefte = stuk.Behoefte, Sorteervolgorde = job.MaterieelInzetten.Count
        });
    }
  }

  private static TimeSpan? Minuten(int? minuten) => minuten is >= 0 and <= 24 * 60 ? TimeSpan.FromMinutes(minuten.Value) : null;

  internal static string? BehoefteSleutel(string? value)
  {
    var trimmed = value?.Trim();
    return string.IsNullOrEmpty(trimmed) ? null : trimmed.Length > 300 ? trimmed[..300] : trimmed;
  }

  /// <summary>
  /// De periode in het formulier is gewijzigd en er staan nog klussen op dagen daarbuiten. Die gaan met ploeg, materieel en
  /// werkbonnen naar de nieuwe dagen, in dezelfde volgorde. Zijn er minder dagen dan voorheen, dan vervallen de overgebleven
  /// dagen; een dag met een open werkbon blijft staan. Gewerkte en begonnen dagen blijven altijd staan.
  /// </summary>
  private async Task KlussenBuitenPeriodeAsync(
    Guid id, PlanningBoardWorkOrderWriteDto request, HashSet<DateOnly> dagenZonderTijd, List<LegeKlus> leeg, CancellationToken cancellationToken)
  {
    var order = await GetAsync(id, cancellationToken);
    if (order is null) return;
    static DateOnly Dag(PlanningBoardJobDto job) => job.Datum ?? job.StartDatum;
    var buiten = order.Klussen.Where(job => Dag(job) < request.StartDatum || Dag(job) > request.EindDatum)
      .GroupBy(Dag).OrderBy(group => group.Key)
      .Where(group => group.All(job => (request.Achteraf || KlusVerplaatsing.NogTeDoen(order, job, group.Key)) &&
        !job.Inzetten.Any(item => item.Werkbon is { Status: "retour" or "binnen" or "verwerkt" })))
      .ToList();
    if (buiten.Count == 0) return;
    var vandaag = Vsvk.Api.Services.TeamScheduleRules.NetherlandsToday;
    var bezet = order.Klussen.Select(Dag).Concat(request.VrijeDagen ?? []).ToHashSet();
    var nieuw = new Queue<DateOnly>();
    for (var date = request.StartDatum; date <= request.EindDatum; date = date.AddDays(1))
      if (!bezet.Contains(date) && (request.Achteraf || date >= vandaag) &&
          !(request.WeekendOverslaan && date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday))
        nieuw.Enqueue(date);

    static bool Gepland(PlanningBoardJobDto job) => job.Inzetten.Count > 0 || job.MaterieelInzetten is { Count: > 0 };
    // Bij meerdere diensten: welke diensten staan er al op elke nieuwe dag. Zijn de dagen op, dan sluit een dienst die nog
    // op een andere dag stond (los verplaatst) hier weer aan in plaats van weg te vallen.
    var perDag = new SortedDictionary<DateOnly, List<PlanningBoardJobDto>>();
    async Task VerplaatsAsync(PlanningBoardJobDto job, DateOnly datum, List<Guid> samen)
    {
      var nietMee = await KlusVerplaatsing.NietMeeAsync(context, this, order, job, datum, samen, cancellationToken);
      await KlusVerplaatsing.VerplaatsAsync(context, job.Id, datum, nietMee, cancellationToken);
      if (job.ZonderTijd) dagenZonderTijd.Add(datum);
      if (!perDag.TryGetValue(datum, out var diensten)) perDag[datum] = diensten = [];
      diensten.Add(job);
    }
    DateOnly? DagZonder(PlanningBoardJobDto job) => !request.MeerdereDiensten ? null : perDag
      .Where(dag => !dag.Value.Any(item => item.StartTijd == job.StartTijd && item.EindTijd == job.EindTijd))
      .Select(dag => (DateOnly?)dag.Key).FirstOrDefault();

    foreach (var dag in buiten.Where(group => group.Any(Gepland)))
    {
      var groep = dag.ToList();
      if (nieuw.TryDequeue(out var datum))
      {
        var samen = groep.Select(job => job.Id).ToList();
        foreach (var job in groep) await VerplaatsAsync(job, datum, samen);
        continue;
      }
      foreach (var job in groep.ToList())
        if (DagZonder(job) is { } aansluiten)
        {
          await VerplaatsAsync(job, aansluiten, [job.Id]);
          groep.Remove(job);
        }
      var over = groep.Select(job => job.Id).ToList();
      if (over.Count == 0) continue;
      if (!groep.Any(job => job.Inzetten.Any(item => item.Werkbon is { Status: not "vervallen" })))
        await VerwijderKlussenAsync(context.Klussen.Where(job => over.Contains(job.Id)), "Dag valt buiten de nieuwe periode", cancellationToken);
    }
    // klussen zonder mensen en materieel worden hierna opnieuw opgebouwd; alleen "zonder vaste tijd" verhuist mee
    foreach (var groep in buiten.Where(group => !group.Any(Gepland)))
      if (nieuw.TryDequeue(out var datum)) { if (groep.Any(job => job.ZonderTijd)) dagenZonderTijd.Add(datum); }
      else
        foreach (var job in groep)
          if (DagZonder(job) is { } aansluiten)
          {
            perDag[aansluiten].Add(job);
            leeg.Add(new(aansluiten, job.StartTijd, job.EindTijd, []));
          }
  }

  /// <summary>
  /// Dagen met mensen die buiten de gevraagde periode blijven staan (gewerkt, begonnen of met een open werkbon) horen bij de
  /// periode, anders verdwijnen ze van het planbord. De lege dagen ertussen worden vrije dagen.
  /// </summary>
  private async Task PeriodeOmGeplandeDagenAsync(Guid id, PlanningBoardWorkOrderWriteDto request, CancellationToken cancellationToken)
  {
    if (request.Werkvoorraad) return;
    var dagen = (await context.Klussen.AsNoTracking()
        .Where(job => job.WerkopdrachtId == id && !job.Verwijderd && job.Datum != null && job.Inzetten.Any(item => item.Actief))
        .Select(job => job.Datum!.Value).ToListAsync(cancellationToken)).ToHashSet();
    if (dagen.Count == 0) return;
    var van = dagen.Min() < request.StartDatum ? dagen.Min() : request.StartDatum;
    var tot = dagen.Max() > request.EindDatum ? dagen.Max() : request.EindDatum;
    if (van == request.StartDatum && tot == request.EindDatum) return;
    var vrij = (request.VrijeDagen ?? []).ToHashSet();
    for (var date = van; date <= tot; date = date.AddDays(1))
      if ((date < request.StartDatum || date > request.EindDatum) && !dagen.Contains(date) && !vrij.Contains(date) &&
          !(request.WeekendOverslaan && date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday))
        context.WerkopdrachtVrijeDagen.Add(new WerkopdrachtVrijeDag { WerkopdrachtId = id, Datum = date });
    await context.SaveChangesAsync(cancellationToken);
    await context.Werkopdrachten.Where(order => order.Id == id).ExecuteUpdateAsync(setters => setters
      .SetProperty(order => order.StartDatum, van).SetProperty(order => order.EindDatum, tot), cancellationToken);
  }

  private static void AddGeneratedJobs(
    Werkopdracht order, PlanningBoardWorkOrderWriteDto request, ILookup<DateOnly, TimeOnly?>? existingDays = null,
    IReadOnlyCollection<LegeKlus>? leeg = null)
  {
    if (request.Werkvoorraad) return;
    var skipped = (request.VrijeDagen ?? []).ToHashSet();
    for (var date = request.StartDatum; date <= request.EindDatum; date = date.AddDays(1))
    {
      // Een dag met een klus blijft zoals hij is. Alleen een dienst die daar net leeg van af ging, komt er weer bij.
      var staan = existingDays?[date].ToList() ?? [];
      var terug = leeg?.Count(item => item.Datum == date) ?? 0;
      if ((staan.Count > 0 && terug == 0) || skipped.Contains(date) ||
          (request.WeekendOverslaan && date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday))
        continue;
      var needsTemplate = (request.Behoeften ?? []).Select(need => new KlusBehoefte
      {
        Id = Guid.NewGuid(), Aantal = need.Aantal, Rol = need.Rol, Skill = need.Skill,
        MaterieelId = need.MaterieelId, LosseVerhuur = need.LosseVerhuur, Soort = "mens",
        MaterieelGroepId = need.MaterieelGroepId, MedewerkerId = need.MedewerkerId,
        InhuurmedewerkerId = need.MedewerkerId is null ? need.InhuurmedewerkerId : null
      }).ToList();
      needsTemplate.AddRange((request.Materieel ?? []).Select(need => new KlusBehoefte
      {
        Id = Guid.NewGuid(), Aantal = need.Aantal, MaterieelId = need.MaterieelId,
        MaterieelGroepId = need.MaterieelGroepId, MaterieelCategorieId = need.MaterieelCategorieId,
        Rol = need.Type, LosseVerhuur = need.LosseVerhuur, Soort = "materieel"
      }));
      var services = request.Diensten is { Count: > 0 }
        ? request.Diensten
        : [new PlanningServiceWriteDto("Dagdienst", request.StartOpLocatie ?? TimeOnly.MinValue,
          request.EindOpLocatie ?? new TimeOnly(16, 0))];
      foreach (var service in staan.Count == 0 ? services : [.. services.Where(item => !staan.Contains(item.Start)).Take(terug)])
      {
        var job = new Klus
        {
          Id = Guid.NewGuid(), WerkopdrachtId = order.Id,
          Omschrijving = request.KorteWerkomschrijving ?? request.Omschrijving ?? "",
          StartDatum = request.StartDatum, EindDatum = request.EindDatum, Datum = date,
          BenodigdeMedewerkers = request.Behoeften?.Where(item => item.Soort == "mens")
            .Sum(item => item.Aantal) ?? 0,
          StartTijd = service.Start, EindTijd = service.Eind, DienstNaam = service.Naam,
          // reistijd uit het werkopdrachtformulier (tijdbalk); anders zoals de eerste klus van het verzoek
          ReisHeen = request.Klussen?.FirstOrDefault()?.ReisHeen ?? Minuten(request.ReisHeenMinuten),
          ReisTerug = request.Klussen?.FirstOrDefault()?.ReisTerug ?? Minuten(request.ReisTerugMinuten),
          PauzeMinuten = request.PauzeMinuten, Sorteervolgorde = order.Klussen.Count
        };
        foreach (var (sourceNeed, volgorde) in needsTemplate.Select((item, index) => (item, index)))
          job.Behoeften.Add(new KlusBehoefte
          {
            Id = Guid.NewGuid(), KlusId = job.Id, Volgorde = volgorde, Aantal = sourceNeed.Aantal,
            Rol = sourceNeed.Rol, Skill = sourceNeed.Skill, MaterieelId = sourceNeed.MaterieelId,
            MaterieelGroepId = sourceNeed.MaterieelGroepId, MaterieelCategorieId = sourceNeed.MaterieelCategorieId,
            LosseVerhuur = sourceNeed.LosseVerhuur, MedewerkerId = sourceNeed.MedewerkerId,
            InhuurmedewerkerId = sourceNeed.InhuurmedewerkerId,
            Soort = sourceNeed.Soort
          });
        order.Klussen.Add(job);
      }
    }
  }

  private static void AddChildren(Werkopdracht order, PlanningBoardWorkOrderWriteDto request)
  {
    foreach (var number in (request.Ordernummers ?? []).Where(value => !string.IsNullOrWhiteSpace(value)).Select((value, index) =>
      new WerkopdrachtOrdernummer
      {
        Id = Guid.NewGuid(), WerkopdrachtId = order.Id, Nummer = value.Trim(), Sorteervolgorde = index
      }))
      order.Ordernummers.Add(number);
    foreach (var date in request.VrijeDagen ?? [])
      order.VrijeDagen.Add(new WerkopdrachtVrijeDag { WerkopdrachtId = order.Id, Datum = date });
    foreach (var (material, volgorde) in (request.Materialen ?? []).Select((item, index) => (item, index)))
      order.Materialen.Add(new WerkopdrachtMateriaal
      {
        Id = Guid.NewGuid(), WerkopdrachtId = order.Id, Aantal = material.Aantal, Sorteervolgorde = volgorde,
        ArtikelId = material.ArtikelId, Omschrijving = material.Omschrijving, Eenheid = material.Eenheid,
        Extra = material.Extra, KlusId = material.Extra ? material.KlusId : null
      });
  }

  private static PlanningBoardWorkOrderDto WithStatus(PlanningBoardWorkOrderDto order)
  {
    var assignments = order.Klussen.SelectMany(job => job.Inzetten).ToList();
    var required = 0;
    var covered = 0;
    foreach (var job in order.Klussen)
    {
      foreach (var date in Enumerable.Range(0, job.EindDatum.DayNumber - job.StartDatum.DayNumber + 1)
        .Select(offset => job.StartDatum.AddDays(offset))
        .Where(date => date.DayOfWeek is not DayOfWeek.Saturday and not DayOfWeek.Sunday))
      {
        required += job.BenodigdeMedewerkers;
        covered += Math.Min(job.BenodigdeMedewerkers, job.Inzetten.Count(item => item.Datum == date));
      }
    }
    var slipped = assignments.Where(item => item.Werkbon != null).ToList();
    var completed = order.EindDatum < DateOnly.FromDateTime(DateTime.Today)
      && slipped.Count == assignments.Count       && slipped.All(item => item.Werkbon!.Status is "binnen" or "retour" or "verwerkt")
      && covered >= required;
    var status = order.IsOptie ? "OPTIE" : completed ? "AFGEROND"
      : covered == 0 ? "NIET INGEPLAND" : covered < required ? $"OPEN {required - covered}" : "GEPLAND";
    return order with { Status = status };
  }
}
