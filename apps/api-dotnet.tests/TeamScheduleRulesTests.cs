using Vsvk.Api.Services;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class TeamScheduleRulesTests
{
  [Theory]
  [InlineData(6.5, 5, false)]
  [InlineData(10, 5, true)]
  public void Partial_absence_overlaps_only_the_intersecting_work_period(
    double jobStart, double jobDuration, bool expected)
  {
    var overlaps = TeamScheduleRules.Overlaps(
      new DateOnly(2026, 11, 25), (decimal)jobStart, (decimal)jobDuration,
      new DateOnly(2026, 11, 25), new DateOnly(2026, 11, 25),
      false, 12m, 24m);

    Assert.Equal(expected, overlaps);
  }

  [Fact]
  public void Absence_after_midnight_overlaps_the_previous_night_shift()
  {
    var overlaps = TeamScheduleRules.Overlaps(
      new DateOnly(2026, 11, 24), 20m, 10m,
      new DateOnly(2026, 11, 25), new DateOnly(2026, 11, 25),
      true, null, null);

    Assert.True(overlaps);
  }

  [Fact]
  public void Partial_absence_crossing_midnight_ends_at_midnight_on_each_day()
  {
    var overlaps = TeamScheduleRules.Overlaps(
      new DateOnly(2026, 11, 24), 23m, 4m,
      new DateOnly(2026, 11, 25), new DateOnly(2026, 11, 25),
      false, 2m, 1m);

    Assert.True(overlaps);
  }
}
