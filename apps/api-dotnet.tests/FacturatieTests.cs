using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class FacturatieTests
{
  private static UrenstaatRegelDto Regel(string soort, decimal aantal, decimal bedrag, bool @extern = false, string naam = "Jan") =>
    new(Guid.NewGuid(), soort, null, "WB-1", null, null, null, null, soort == "mat" ? "MG-01" : null, naam, 2, "Grondwerker", "loondienst", @extern,
      null, null, null, null, aantal, soort == "uren" ? "uur" : "st", 50, 0, null, bedrag, false, null, null, null, null, null, null, null, null, null, null);

  private static ProformaDagDto Dag(params UrenstaatRegelDto[] regels) =>
    new(Guid.NewGuid(), new DateOnly(2026, 11, 30), "WO-26-0001", "PO-9; PO-10", "Riolering", null, regels.Sum(r => r.Bedrag), regels.ToList());

  [Fact]
  public void LijnenSlaanInhuurEnNulregelsOverMaarHoudenUren()
  {
    var lijnen = ProformaVerdeler.Lijnen([Dag(Regel("uren", 480, 400), Regel("uren", 480, 0, @extern: true), Regel("mat", 1, 0), Regel("extra", 1, 25))],
      btwVerlegd: true, new Dictionary<Guid, string>());
    Assert.Equal(2, lijnen.Count);
    Assert.All(lijnen, l => Assert.Equal("PO-9", l.Ordernummer));
    Assert.All(lijnen, l => Assert.Equal("verlegd", l.Btw));
  }

  [Fact]
  public void BtwKeuzeAlleenBijExtraKosten()
  {
    var uren = Regel("uren", 480, 400); var extra = Regel("extra", 1, 25);
    var btw = new Dictionary<Guid, string> { [uren.Id!.Value] = "21", [extra.Id!.Value] = "21" };
    var lijnen = ProformaVerdeler.Lijnen([Dag(uren, extra)], btwVerlegd: true, btw);
    Assert.Equal("verlegd", lijnen.Single(l => l.RegelId == uren.Id).Btw);
    Assert.Equal("21", lijnen.Single(l => l.RegelId == extra.Id).Btw);
  }

  [Fact]
  public void SplitsenEersteDeelKrijgtDeRestEnCentenKloppen()
  {
    var uren = Regel("uren", 480, 100);
    var lijnen = ProformaVerdeler.Lijnen([Dag(uren)], true, new Dictionary<Guid, string>());
    var verdeling = new Dictionary<Guid, List<ProformaVerdelingDto>>
    {
      [uren.Id!.Value] = [new(uren.Id.Value, 0, "PO-9", null), new(uren.Id.Value, 1, "PO-10", 160), new(uren.Id.Value, 2, "PO-11", 160)]
    };
    Assert.Empty(ProformaVerdeler.Controle(lijnen, verdeling));
    var groepen = ProformaVerdeler.PerOrder(lijnen, verdeling);
    Assert.Equal(["PO-9", "PO-10", "PO-11"], groepen.Select(g => g.Ordernummer));
    Assert.Equal(160, groepen[0].Regels.Single().Aantal);
    Assert.Equal(100m, groepen.Sum(g => g.Totaal));
    Assert.Equal(33.33m, groepen[0].Totaal);
    Assert.Equal(33.34m, groepen[2].Totaal);
  }

  [Fact]
  public void ControleMeldtOntbrekendOrdernummerEnTeGroteDelen()
  {
    var uren = Regel("uren", 480, 100);
    var lijnen = ProformaVerdeler.Lijnen([Dag(uren) with { Ordernummer = null }], true, new Dictionary<Guid, string>());
    Assert.Single(ProformaVerdeler.Controle(lijnen, new Dictionary<Guid, List<ProformaVerdelingDto>>()));
    var teVeel = new Dictionary<Guid, List<ProformaVerdelingDto>>
    {
      [uren.Id!.Value] = [new(uren.Id.Value, 0, "PO-9", null), new(uren.Id.Value, 1, "PO-10", 600)]
    };
    Assert.Contains(ProformaVerdeler.Controle(lijnen, teVeel), f => f.Contains("meer dan de regel"));
  }

  [Fact]
  public void GoedkeurenControleertTotaalTegenDeRegels()
  {
    var regels = new List<UrenstaatRegelDto> { Regel("uren", 480, 400), Regel("mat", 1, 175), Regel("uren", 480, 300, @extern: true) };
    Assert.True(VerkoopRepository.GeldigeRegels(new(0, regels, 575, 0, true)));
    Assert.False(VerkoopRepository.GeldigeRegels(new(0, regels, 875, 0, true)));
    Assert.False(VerkoopRepository.GeldigeRegels(new(0, [Regel("onzin", 1, 0)], 0, 0, true)));
  }

  [Fact]
  public void ZzpGegevensGeldigheid()
  {
    var goed = new InhuurZzpWriteRequest(true, "12345678", "NL001234567B01", "21", [new(2, 45.5m)]);
    Assert.True(SelfbillRepository.GeldigZzp(goed));
    Assert.False(SelfbillRepository.GeldigZzp(goed with { Kvk = "" }));
    Assert.True(SelfbillRepository.GeldigZzp(goed with { Zzp = false, Kvk = null }));
    Assert.False(SelfbillRepository.GeldigZzp(goed with { SbBtw = "9" }));
    Assert.False(SelfbillRepository.GeldigZzp(goed with { Tarieven = [new(2, 10), new(2, 12)] }));
    Assert.False(SelfbillRepository.GeldigZzp(goed with { Tarieven = [new(2, 5000)] }));
  }
}
