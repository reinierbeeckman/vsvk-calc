using Microsoft.EntityFrameworkCore;
using Vsvk.Api.Db;

namespace Vsvk.Api.Services;

/// <summary>
/// Zet inhuurmedewerkers van wie 'uit dienst per' bereikt is op inactief: bij het opstarten en daarna elke nacht om 00:05
/// (Nederlandse tijd). Elke wijziging verhoogt de versie, zodat iemand die het record tegelijk bewerkt een conflict krijgt.
/// Meerdere API-instanties tegelijk is onschadelijk: een tweede run vindt niets meer.
/// </summary>
public sealed class UitDienstVerwerker(IServiceScopeFactory scopes, ILogger<UitDienstVerwerker> logger) : BackgroundService
{
  private static readonly TimeSpan WachtNaFout = TimeSpan.FromMinutes(15);

  public static Task<int> ZetVerlopenOpInactiefAsync(
    VsvkDbContext context, DateOnly vandaag, CancellationToken cancellationToken) =>
    context.Inhuurmedewerkers
      .Where(item => item.Actief && item.UitDienstPer != null && item.UitDienstPer <= vandaag)
      .ExecuteUpdateAsync(setters => setters
        .SetProperty(item => item.Actief, false)
        .SetProperty(item => item.Version, item => item.Version + 1), cancellationToken);

  /// <summary>Tijd tot de volgende run om 00:05 de volgende dag (nooit korter dan een minuut).</summary>
  public static TimeSpan TijdTotVolgendeRun(DateTimeOffset nu)
  {
    var volgende = new DateTimeOffset(nu.Date.AddDays(1).AddMinutes(5), nu.Offset);
    var wachten = volgende - nu;
    return wachten > TimeSpan.FromMinutes(1) ? wachten : TimeSpan.FromMinutes(1);
  }

  protected override async Task ExecuteAsync(CancellationToken stoppingToken)
  {
    while (!stoppingToken.IsCancellationRequested)
    {
      var wachten = WachtNaFout;
      try
      {
        await using var scope = scopes.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<VsvkDbContext>();
        var aantal = await ZetVerlopenOpInactiefAsync(context, TeamScheduleRules.NetherlandsToday, stoppingToken);
        if (aantal > 0) logger.LogInformation("{Aantal} inhuurmedewerker(s) op inactief gezet: uit dienst", aantal);
        wachten = TijdTotVolgendeRun(TeamScheduleRules.NetherlandsNow);
      }
      catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
      {
        return;
      }
      catch (Exception error)
      {
        logger.LogWarning(error, "Uit-dienstverwerking mislukt; nieuwe poging over {Minuten} minuten", WachtNaFout.TotalMinutes);
      }

      try { await Task.Delay(wachten, stoppingToken); }
      catch (OperationCanceledException) { return; }
    }
  }
}
