using Vsvk.Api.Db;
using Xunit;

namespace Vsvk.Api.Tests;

/// <summary>Vaste regel: kenteken voorop; zonder kenteken de zoeknaam; nooit het interne id.</summary>
public sealed class MaterieelLabelTests
{
  [Theory]
  [InlineData("V-37-GNP", "BW035", "SN-1", "V-37-GNP")]
  [InlineData(null, "K012", "SN-1", "K012")]
  [InlineData("", " K012 ", null, "K012")]
  [InlineData(null, "  ", "SN-1", "SN-1")]
  [InlineData(null, null, null, null)]
  public void Code_neemt_kenteken_dan_zoeknaam_dan_serienummer(string? kenteken, string? zoeknaam, string? serienummer, string? verwacht) =>
    Assert.Equal(verwacht, MaterieelLabel.Code(kenteken, zoeknaam, serienummer));

  [Theory]
  [InlineData("K012", "Minigraver U17", "K012 Minigraver U17")]
  [InlineData("K012", "k012", "k012")]
  [InlineData(null, "Minigraver U17", "Minigraver U17")]
  public void MetCode_zet_de_code_voor_de_naam_en_herhaalt_niets(string? code, string naam, string verwacht) =>
    Assert.Equal(verwacht, MaterieelLabel.MetCode(code, naam));
}
