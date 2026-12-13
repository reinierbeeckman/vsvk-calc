using Vsvk.Api.Db;
using Vsvk.Api.DTOs;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class WerkbonRegistratieTests
{
  private static WerkbonRegistratieWriteRequest Request(int? reis = 45, int? pauze = 30, string? opmerking = null,
    List<WerkbonExtraDto>? extra = null) =>
    new(new TimeOnly(7, 30), new TimeOnly(16, 0), reis, pauze, opmerking, extra);

  [Fact]
  public void GewoneBonIsGeldig() =>
    Assert.True(WerkbonRegistratieRepository.Geldig(Request(extra: [new("Zand", "2", "m3")])));

  [Fact]
  public void LegeTijdenMogenVoorEenHalfIngevuldeBon() =>
    Assert.True(WerkbonRegistratieRepository.Geldig(new(null, null, null, null, null, null)));

  [Theory]
  [InlineData(-1, 30)]
  [InlineData(45, -5)]
  [InlineData(1441, 0)]
  public void MinutenBuitenBereikZijnOngeldig(int reis, int pauze) =>
    Assert.False(WerkbonRegistratieRepository.Geldig(Request(reis, pauze)));

  [Fact]
  public void TeLangeTekstOfTeVeelRegelsZijnOngeldig()
  {
    Assert.False(WerkbonRegistratieRepository.Geldig(Request(opmerking: new string('x', 2001))));
    Assert.False(WerkbonRegistratieRepository.Geldig(Request(extra: Enumerable.Range(0, 51).Select(_ => new WerkbonExtraDto("a", "1", "st")).ToList())));
    Assert.False(WerkbonRegistratieRepository.Geldig(Request(extra: [new(new string('x', 301), "1", "st")])));
  }

  [Fact]
  public void ExtraBuitenDePlanningMoetBijDeSoortPassen()
  {
    var mw = Guid.NewGuid(); var stuk = Guid.NewGuid(); var artikel = Guid.NewGuid();
    bool Geldig(WerkbonExtraDto x) => WerkbonRegistratieRepository.Geldig(Request(extra: [x]));
    Assert.True(Geldig(new("Jan", "4", "uur", "mens", MedewerkerId: mw, FunctieId: 3)));
    Assert.True(Geldig(new("Piet", "2,5", "uur", "mens", InhuurmedewerkerId: mw)), "functie mag later");
    Assert.True(Geldig(new("Kraan", "1", "dag", "materieel", MaterieelId: stuk)));
    Assert.True(Geldig(new("Zand", "2", "m3", "materiaal", ArtikelId: artikel)));
    Assert.False(Geldig(new("Jan", "4", "uur", "mens")), "mens zonder persoon");
    Assert.False(Geldig(new("Jan", "4", "uur", "mens", MedewerkerId: mw, InhuurmedewerkerId: mw)), "niet allebei");
    Assert.False(Geldig(new("Kraan", "1", "dag", "materieel")), "materieel zonder stuk");
    Assert.False(Geldig(new("Zand", "2", "m3", "materiaal", MaterieelId: stuk)), "materiaal met verkeerde verwijzing");
    Assert.False(Geldig(new("Zand", "2", "m3", "vrij", ArtikelId: artikel)), "vrije regel zonder verwijzing");
    Assert.False(Geldig(new("?", "1", "st", "onbekend")));
  }

  [Theory]
  [InlineData(45, 30, 30, 22, 23)]   // geschreven reistijd verdeeld zoals gepland (30/30 → helft)
  [InlineData(60, 45, 15, 45, 15)]   // naar verhouding van de planning
  [InlineData(null, 20, 40, 20, 40)] // geen reistijd geschreven: de geplande
  [InlineData(40, 0, 0, 20, 20)]     // geen planning: helft heen, helft terug
  public void ReistijdWordtVerdeeldZoalsGepland(int? reis, int heen, int terug, int verwachtHeen, int verwachtTerug)
  {
    var (h, t) = WerkbonRegistratieRepository.VerdeelReis(new TimeOnly(6, 30), new TimeOnly(16, 0), reis, heen, terug);
    Assert.Equal(verwachtHeen, h);
    Assert.Equal(verwachtTerug, t);
  }

  [Fact]
  public void ReistijdTerugApartWordtNietVerdeeld()
  {
    Assert.Equal((40, 25), WerkbonRegistratieRepository.ReisHeenTerug(new TimeOnly(6, 30), new TimeOnly(16, 0), 40, 25));
    var (h, t) = WerkbonRegistratieRepository.ReisHeenTerug(new TimeOnly(7, 0), new TimeOnly(8, 0), 50, 50);
    Assert.True(h + t <= 60);
    Assert.False(WerkbonRegistratieRepository.Geldig(Request() with { ReistijdTerugMin = -1 }));
    Assert.True(WerkbonRegistratieRepository.Geldig(Request() with { ReistijdTerugMin = 30 }));
  }

  [Fact]
  public void OrdernummersWordenOpgeschoondEnBegrensd()
  {
    Assert.Equal(["PO-1", "PO-2"], WerkbonRegistratieRepository.SchoneOrdernummers([" PO-1 ", "", "PO-2"]));
    Assert.Null(WerkbonRegistratieRepository.SchoneOrdernummers([new string('x', 101)]));
    Assert.Null(WerkbonRegistratieRepository.SchoneOrdernummers(Enumerable.Range(0, 51).Select(i => "PO" + i).ToList()));
    Assert.Null(WerkbonRegistratieRepository.SchoneOrdernummers(null));
  }

  [Fact]
  public void ReistijdNooitLangerDanDeDag()
  {
    var (h, t) = WerkbonRegistratieRepository.VerdeelReis(new TimeOnly(7, 0), new TimeOnly(8, 0), 200, 100, 100);
    Assert.True(h + t <= 60);
  }

  [Fact]
  public void InkoopTijdenGeldigheid()
  {
    var goed = new WerkbonUrenWriteRequest(new(6, 30), new(7, 0), new(15, 30), new(16, 0), 30, null, null);
    Assert.True(WerkbonInkoopRepository.Geldig(goed));
    Assert.False(WerkbonInkoopRepository.Geldig(goed with { Terug = null }));
    Assert.False(WerkbonInkoopRepository.Geldig(goed with { InkoopMin = 2000 }));
    Assert.False(WerkbonInkoopRepository.Geldig(goed with { InkoopReden = new string('x', 501) }));
  }
}
