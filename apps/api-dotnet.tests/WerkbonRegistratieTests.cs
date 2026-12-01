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
}
