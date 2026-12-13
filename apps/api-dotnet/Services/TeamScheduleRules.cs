namespace Vsvk.Api.Services;

public static class TeamScheduleRules
{
  public static DateTimeOffset NetherlandsNow
  {
    get
    {
      var timeZoneId = OperatingSystem.IsWindows() ? "W. Europe Standard Time" : "Europe/Amsterdam";
      return TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, TimeZoneInfo.FindSystemTimeZoneById(timeZoneId));
    }
  }

  public static DateOnly NetherlandsToday => DateOnly.FromDateTime(NetherlandsNow.DateTime);

  public static bool Overlaps(
    DateOnly jobDate, decimal jobStart, decimal jobDuration,
    DateOnly absenceFrom, DateOnly absenceTo, bool fullDay,
    decimal? absenceStart, decimal? absenceEnd)
  {
    if (jobDuration <= 0 || jobStart < 0 || jobStart >= 24 || absenceTo < absenceFrom) return false;

    var jobEnd = jobStart + jobDuration;
    if (jobDate >= absenceFrom && jobDate <= absenceTo &&
        IntervalsOverlap(jobStart, Math.Min(jobEnd, 24), AbsenceStart(fullDay, absenceStart),
          AbsenceEnd(fullDay, absenceStart, absenceEnd)))
    {
      return true;
    }

    var nextDate = jobDate.AddDays(1);
    return jobEnd > 24 && nextDate >= absenceFrom && nextDate <= absenceTo &&
      IntervalsOverlap(0, jobEnd - 24, AbsenceStart(fullDay, absenceStart),
        AbsenceEnd(fullDay, absenceStart, absenceEnd));
  }

  private static decimal AbsenceStart(bool fullDay, decimal? start) => fullDay ? 0 : start ?? 0;

  private static decimal AbsenceEnd(bool fullDay, decimal? start, decimal? end)
  {
    if (fullDay) return 24;
    var from = start ?? 0;
    var until = end ?? 24;
    return until <= from ? 24 : until;
  }

  private static bool IntervalsOverlap(decimal firstStart, decimal firstEnd, decimal secondStart, decimal secondEnd) =>
    Math.Max(firstStart, secondStart) < Math.Min(firstEnd, secondEnd);
}
