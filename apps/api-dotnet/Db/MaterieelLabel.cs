namespace Vsvk.Api.Db;

/// <summary>
/// Eén omschrijving voor een stuk materieel, zoals het planbord die toont: titel = kenteken, anders zoeknaam, anders
/// omschrijving; detail = zoeknaam en omschrijving voor zover die niet al de titel zijn. De categorie (planningsindeling)
/// zetten de schermen erachter; de groep uit de import niet meer.
/// </summary>
public static class MaterieelLabel
{
  public sealed record Label(string Titel, string? Detail);

  public static Label Van(string? kenteken, string? zoeknaam, string? omschrijving)
  {
    static string? Schoon(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    var ken = Schoon(kenteken); var zoek = Schoon(zoeknaam); var oms = Schoon(omschrijving);
    var titel = ken ?? zoek ?? oms ?? "Materieel";
    var delen = new[] { zoek, oms }.Where(part => part is not null && !string.Equals(part, titel, StringComparison.OrdinalIgnoreCase))
      .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    return new(titel, delen.Count > 0 ? string.Join(" · ", delen) : null);
  }

  /// <summary>Herkenbare code van een stuk: kenteken, zonder kenteken de zoeknaam, anders het serienummer. Nooit het interne id.</summary>
  public static string? Code(string? kenteken, string? zoeknaam, string? serienummer = null) =>
    new[] { kenteken, zoeknaam, serienummer }.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim();

  /// <summary>Code voor de naam, zonder dezelfde tekst twee keer te tonen.</summary>
  public static string MetCode(string? code, string naam) =>
    string.IsNullOrWhiteSpace(code) || string.Equals(code, naam.Trim(), StringComparison.OrdinalIgnoreCase) ? naam : code + " " + naam;

  public static string Tekst(string? kenteken, string? zoeknaam, string? omschrijving)
  {
    var label = Van(kenteken, zoeknaam, omschrijving);
    return label.Detail is null ? label.Titel : label.Titel + " · " + label.Detail;
  }
}
