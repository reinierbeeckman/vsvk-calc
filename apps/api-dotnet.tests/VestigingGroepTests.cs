using Vsvk.Api.Services;
using Xunit;

namespace Vsvk.Api.Tests;

public class VestigingGroepTests
{
  private static readonly (Guid, string)[] Vestigingen =
    [(Guid.Parse("11111111-1111-1111-1111-111111111111"), "VSVK Pijnacker B.V."), (Guid.Parse("22222222-2222-2222-2222-222222222222"), "VSVK Utrecht B.V.")];

  [Theory]
  [InlineData("VSVK Pijnacker B.V.")]
  [InlineData("/Vestigingen/VSVK Pijnacker B.V.")]
  [InlineData("vsvk pijnacker b.v. ")]
  [InlineData("/VSVK Pijnacker BV")]
  [InlineData("Pijnacker")]
  public void Groep_met_vestigingsnaam_geeft_vestiging(string groep) =>
    Assert.Equal("VSVK Pijnacker B.V.", VestigingCache.KiesUitGroepen([groep, "/planners"], Vestigingen));

  [Fact]
  public void Geen_of_meerdere_vestigingsgroepen_geeft_null()
  {
    Assert.Null(VestigingCache.KiesUitGroepen(["/planners"], Vestigingen));
    Assert.Null(VestigingCache.KiesUitGroepen(["VSVK Pijnacker B.V.", "VSVK Utrecht B.V."], Vestigingen));
  }
}
