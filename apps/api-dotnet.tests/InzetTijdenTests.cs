using Vsvk.Api.Endpoints;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class InzetTijdenTests
{
  [Theory]
  [InlineData("07:00", "16:00", true)]
  [InlineData("22:00", "06:00", true)]
  [InlineData("18:00", "00:00", true)]
  [InlineData("07:00", "07:00", false)]
  [InlineData("07:00", null, false)]
  [InlineData(null, "16:00", false)]
  [InlineData(null, null, true)]
  public void Nachtdienst_mag_en_gelijke_of_halve_tijden_niet(string? start, string? eind, bool geldig) =>
    Assert.Equal(geldig, InzetTijden.Geldig(Tijd(start), Tijd(eind)));

  private static TimeOnly? Tijd(string? waarde) => waarde is null ? null : TimeOnly.Parse(waarde);
}
