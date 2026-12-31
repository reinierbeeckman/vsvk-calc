using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vsvk.Api.Db;
using Vsvk.Api.Http;

namespace Vsvk.Api.Services;

/// <summary>Editable fields and current price of one standard rate.</summary>
public sealed record PlanningTariffDetailDto(int Id, int FunctieId, string Functie, bool Actief,
  decimal Prijs, string Eenheid, DateOnly GeldigVanaf, long Version, string? Code = null)
{
  public string ETag => StrongEtag.Format(Version);
}

/// <summary>Editable fields of one standard rate. Code hoort bij de functie (leeg = geen code).</summary>
public sealed record PlanningTariffDetailRequest(string? Functie, bool? Actief, decimal? Prijs, string? Eenheid, DateOnly? GeldigVanaf,
  string? Code = null);

/// <summary>De functiecode is al in gebruik bij een andere functie (functies.code is uniek).</summary>
public sealed class PlanningFunctieCodeInGebruikException(string code)
  : InvalidOperationException($"De code '{code}' is al in gebruik bij een andere functie.");

public interface IPlanningTariffDetailService
{
  Task<PlanningTariffDetailDto?> GetAsync(int id, CancellationToken cancellationToken);
  Task<PlanningTariffDetailDto> CreateAsync(PlanningTariffDetailRequest request, CancellationToken cancellationToken);
  Task<PlanningTariffDetailDto?> SaveAsync(int id, long version, PlanningTariffDetailRequest request, CancellationToken cancellationToken);
}

public sealed class PlanningTariffDetailService(VsvkDbContext context) : IPlanningTariffDetailService
{
  public Task<PlanningTariffDetailDto?> GetAsync(int id, CancellationToken cancellationToken) =>
    context.PlanningStandaardTarieven.AsNoTracking().Where(rate => rate.Id == id)
      .Select(rate => new PlanningTariffDetailDto(rate.Id, rate.FunctieId, rate.Functie.Naam, rate.Functie.Aan,
        rate.Prijs, rate.Eenheid, rate.GeldigVanaf, rate.Version, rate.Functie.Code)).FirstOrDefaultAsync(cancellationToken);

  /// <summary>Lege code wordt null; spaties eromheen tellen niet.</summary>
  public static string? NormaliseerCode(string? code) => string.IsNullOrWhiteSpace(code) ? null : code.Trim();

  private async Task ControleerCodeVrijAsync(string? code, int? functieId, CancellationToken cancellationToken)
  {
    if (code is null) return;
    var lower = code.ToLower();
    if (await context.PlanningFuncties.AsNoTracking()
        .AnyAsync(item => item.Code != null && item.Code.ToLower() == lower && (functieId == null || item.Id != functieId), cancellationToken))
      throw new PlanningFunctieCodeInGebruikException(code);
  }

  private static bool IsCodeConflict(Exception error) =>
    (error as PostgresException ?? error.InnerException as PostgresException) is { SqlState: PostgresErrorCodes.UniqueViolation } pg
    && (pg.ConstraintName ?? "").Contains("code", StringComparison.OrdinalIgnoreCase);

  /// <summary>
  /// Nieuw arbeidstarief. Bestaat de functie al (zelfde naam, hoofdletters en spaties genegeerd), dan krijgt die functie
  /// een nieuwe prijsregel met de opgegeven ingangsdatum; anders wordt de functie aangemaakt. Zo ontstaan geen dubbele functies.
  /// </summary>
  public async Task<PlanningTariffDetailDto> CreateAsync(PlanningTariffDetailRequest request, CancellationToken cancellationToken)
  {
    try
    {
      return await CreateOnceAsync(request, cancellationToken);
    }
    catch (Exception error) when (IsCodeConflict(error))
    {
      throw new PlanningFunctieCodeInGebruikException(NormaliseerCode(request.Code) ?? "");
    }
    catch (DbUpdateException error) when (error.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } pg &&
      (pg.ConstraintName ?? "").EndsWith("_pkey", StringComparison.Ordinal))
    {
      // id-sequence liep achter op geïmporteerde id's: bijzetten en één keer opnieuw
      context.ChangeTracker.Clear();
      await context.Database.ExecuteSqlRawAsync("""
        select setval(pg_get_serial_sequence('functies', 'id'), greatest(coalesce((select max(id) from functies), 0), 1));
        select setval(pg_get_serial_sequence('standaard_tarieven', 'id'), greatest(coalesce((select max(id) from standaard_tarieven), 0), 1));
        """, cancellationToken);
      return await CreateOnceAsync(request, cancellationToken);
    }
  }

  private async Task<PlanningTariffDetailDto> CreateOnceAsync(PlanningTariffDetailRequest request, CancellationToken cancellationToken)
  {
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var naam = request.Functie!.Trim();
    var lower = naam.ToLower();
    var code = NormaliseerCode(request.Code);
    var functie = await context.PlanningFuncties
      .Where(item => item.Naam.Trim().ToLower() == lower).OrderBy(item => item.Id).FirstOrDefaultAsync(cancellationToken);
    await ControleerCodeVrijAsync(code, functie?.Id, cancellationToken);
    if (functie is null)
    {
      functie = new PlanningFunctie { Naam = naam, Aan = request.Actief!.Value, Code = code };
      context.PlanningFuncties.Add(functie);
    }
    else
    {
      await context.Database.ExecuteSqlInterpolatedAsync($"select id from functies where id = {functie.Id} for update", cancellationToken);
      functie.Aan = request.Actief!.Value;
      if (code is not null) functie.Code = code; // bestaande functie: code alleen overschrijven als er een is opgegeven
    }
    var rate = new PlanningStandaardTarief
    {
      Functie = functie, Prijs = request.Prijs!.Value, Eenheid = request.Eenheid!.Trim(), GeldigVanaf = request.GeldigVanaf!.Value, Version = 1
    };
    context.PlanningStandaardTarieven.Add(rate);
    await context.SaveChangesAsync(cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return await GetAsync(rate.Id, cancellationToken)
      ?? throw new InvalidOperationException("Het aangemaakte tarief kon niet worden opgehaald.");
  }

  public async Task<PlanningTariffDetailDto?> SaveAsync(int id, long version, PlanningTariffDetailRequest request, CancellationToken cancellationToken)
  {
    try
    {
      return await SaveOnceAsync(id, version, request, cancellationToken);
    }
    catch (Exception error) when (IsCodeConflict(error))
    {
      throw new PlanningFunctieCodeInGebruikException(NormaliseerCode(request.Code) ?? "");
    }
  }

  private async Task<PlanningTariffDetailDto?> SaveOnceAsync(int id, long version, PlanningTariffDetailRequest request, CancellationToken cancellationToken)
  {
    await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
    var functieId = await context.PlanningStandaardTarieven.AsNoTracking().Where(rate => rate.Id == id)
      .Select(rate => (int?)rate.FunctieId).FirstOrDefaultAsync(cancellationToken);
    if (functieId is null) return null;

    await context.Database.ExecuteSqlInterpolatedAsync($"select id from functies where id = {functieId.Value} for update", cancellationToken);
    var code = NormaliseerCode(request.Code);
    await ControleerCodeVrijAsync(code, functieId.Value, cancellationToken);
    var oudeCode = await context.PlanningFuncties.AsNoTracking().Where(functie => functie.Id == functieId.Value)
      .Select(functie => functie.Code).FirstOrDefaultAsync(cancellationToken);
    var changed = await context.PlanningStandaardTarieven
      .Where(rate => rate.Id == id && rate.FunctieId == functieId.Value && rate.Version == version)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(rate => rate.Prijs, request.Prijs!.Value)
        .SetProperty(rate => rate.Eenheid, request.Eenheid!.Trim())
        .SetProperty(rate => rate.GeldigVanaf, request.GeldigVanaf!.Value)
        .SetProperty(rate => rate.Version, rate => rate.Version + 1), cancellationToken);
    if (changed == 0) return null;

    await context.PlanningFuncties.Where(functie => functie.Id == functieId.Value)
      .ExecuteUpdateAsync(setters => setters.SetProperty(functie => functie.Naam, request.Functie!.Trim())
        .SetProperty(functie => functie.Aan, request.Actief!.Value)
        .SetProperty(functie => functie.Code, code), cancellationToken);
    // De code hoort bij de functie: andere tarieven van dezelfde functie krijgen een nieuwe versie, zodat een
    // scherm met een oudere stand van die tarieven niet ongemerkt de oude code terugzet.
    if (!string.Equals(oudeCode, code, StringComparison.Ordinal))
      await context.PlanningStandaardTarieven.Where(rate => rate.FunctieId == functieId.Value && rate.Id != id)
        .ExecuteUpdateAsync(setters => setters.SetProperty(rate => rate.Version, rate => rate.Version + 1), cancellationToken);
    var result = await GetAsync(id, cancellationToken);
    await transaction.CommitAsync(cancellationToken);
    return result;
  }
}

