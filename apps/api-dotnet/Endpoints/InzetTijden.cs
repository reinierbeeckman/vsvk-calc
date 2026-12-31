namespace Vsvk.Api.Endpoints;

/// <summary>Eigen begin- en eindtijd van iemand op een klus. Een eindtijd voor de begintijd is een nachtdienst (de dag erna).</summary>
public static class InzetTijden
{
  /// <summary>Alleen gelijke tijden zijn ongeldig: dan is er geen dienst.</summary>
  public static bool Gelijk(TimeOnly? start, TimeOnly? eind) => start.HasValue && start == eind;

  /// <summary>Geen eigen tijden, of allebei ingevuld en verschillend.</summary>
  public static bool Geldig(TimeOnly? start, TimeOnly? eind) =>
    start.HasValue == eind.HasValue && !Gelijk(start, eind);
}
