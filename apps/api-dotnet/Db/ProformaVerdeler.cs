using Vsvk.Api.DTOs;

namespace Vsvk.Api.Db;

/// <summary>Eén factureerbare regel van een proforma (uren, materieel of extra kosten van een goedgekeurde dag).</summary>
public sealed record ProformaLijn(
  Guid RegelId, DateOnly Datum, string? WerkopdrachtNummer, string Ordernummer, string Omschrijving, string? WerkbonNummer, decimal Aantal,
  string? Eenheid, decimal Prijs, decimal Bedrag, string Btw);

public sealed record ProformaDeel(string Ordernummer, decimal Aantal);

public sealed record ProformaOrderGroep(string Ordernummer, decimal Totaal, List<OrderfactuurRegelDto> Regels);

/// <summary>
/// Verdeling van proformaregels over ordernummers (1-op-1 het prototype): standaard alles op het eerste ordernummer van de
/// werkopdracht; bij splitsen krijgt het eerste deel de rest, en de centen tellen altijd op tot het regelbedrag.
/// </summary>
public static class ProformaVerdeler
{
  public static string EersteOrdernummer(string? ordernummers) =>
    (ordernummers ?? "").Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";

  /// <summary>Regels van goedgekeurde dagen die op de proforma komen: geen inhuur, alleen bedragen ongelijk aan nul (uren altijd).</summary>
  public static List<ProformaLijn> Lijnen(IEnumerable<ProformaDagDto> dagen, bool btwVerlegd, IReadOnlyDictionary<Guid, string> btw)
  {
    var lijnen = new List<ProformaLijn>();
    foreach (var dag in dagen.OrderBy(d => d.Datum))
    {
      var ord = EersteOrdernummer(dag.Ordernummer);
      foreach (var r in dag.Regels.Where(r => r.Id is not null && !r.Extern && (r.Soort == "uren" || r.Bedrag != 0)))
      {
        var oms = r.Soort == "km" ? "Gereden kilometers · " + r.Naam : r.Soort == "uren" ? r.Naam + (string.IsNullOrEmpty(r.Functie) ? "" : " · " + r.Functie)
          : r.Soort == "mat" ? ((r.Code ?? "") + " " + r.Naam).Trim() : (string.IsNullOrWhiteSpace(r.Naam) ? "Extra kosten" : r.Naam);
        var standaard = btwVerlegd ? "verlegd" : "21";
        var keuze = r.Soort == "extra" && btw.TryGetValue(r.Id!.Value, out var b) ? b : standaard;
        lijnen.Add(new(r.Id!.Value, dag.Datum, dag.WerkopdrachtNummer, ord, oms, r.WerkbonNummer, r.Aantal, r.Eenheid, r.Prijs, r.Bedrag, keuze));
      }
    }
    return lijnen;
  }

  public static List<ProformaDeel> Delen(ProformaLijn lijn, IReadOnlyDictionary<Guid, List<ProformaVerdelingDto>> verdeling)
  {
    if (!verdeling.TryGetValue(lijn.RegelId, out var v) || v.Count == 0) return [new(lijn.Ordernummer, lijn.Aantal)];
    var gesorteerd = v.OrderBy(d => d.Deel).ToList();
    var rest = gesorteerd.Skip(1).Sum(d => d.Aantal ?? 0);
    return [new(gesorteerd[0].Ordernummer, lijn.Aantal - rest), .. gesorteerd.Skip(1).Select(d => new ProformaDeel(d.Ordernummer, d.Aantal ?? 0))];
  }

  public static List<string> Controle(IEnumerable<ProformaLijn> lijnen, IReadOnlyDictionary<Guid, List<ProformaVerdelingDto>> verdeling)
  {
    var fout = new List<string>();
    foreach (var lijn in lijnen)
    {
      var delen = Delen(lijn, verdeling);
      if (delen.Any(d => string.IsNullOrWhiteSpace(d.Ordernummer))) fout.Add($"{lijn.Datum:dd-MM} {lijn.Omschrijving}: geen ordernummer");
      if (delen.Any(d => d.Aantal < 0)) fout.Add($"{lijn.Datum:dd-MM} {lijn.Omschrijving}: delen zijn samen meer dan de regel");
    }
    return fout;
  }

  public static List<ProformaOrderGroep> PerOrder(IEnumerable<ProformaLijn> lijnen, IReadOnlyDictionary<Guid, List<ProformaVerdelingDto>> verdeling)
  {
    var groepen = new Dictionary<string, (decimal Totaal, List<OrderfactuurRegelDto> Regels)>(StringComparer.Ordinal);
    foreach (var lijn in lijnen)
    {
      var delen = Delen(lijn, verdeling);
      var rest = lijn.Bedrag;
      for (var i = 0; i < delen.Count; i++)
      {
        var deel = delen[i];
        var bedrag = i == delen.Count - 1 ? Math.Round(rest, 2) : Math.Round(lijn.Aantal == 0 ? 0 : lijn.Bedrag * deel.Aantal / lijn.Aantal, 2);
        rest = Math.Round(rest - bedrag, 2);
        var order = string.IsNullOrWhiteSpace(deel.Ordernummer) ? "(geen ordernummer)" : deel.Ordernummer.Trim();
        if (!groepen.TryGetValue(order, out var g)) g = (0, []);
        g.Regels.Add(new(lijn.Datum, lijn.WerkopdrachtNummer, lijn.Omschrijving, lijn.WerkbonNummer, deel.Aantal, lijn.Eenheid, lijn.Prijs, bedrag,
          lijn.Btw, delen.Count > 1));
        groepen[order] = (Math.Round(g.Totaal + bedrag, 2), g.Regels);
      }
    }
    return groepen.OrderBy(g => g.Key, NaturalComparer.Instance).Select(g => new ProformaOrderGroep(g.Key, g.Value.Totaal, g.Value.Regels)).ToList();
  }

  /// <summary>Sorteert "PO-9" vóór "PO-10" (zoals localeCompare met numeric in het prototype).</summary>
  private sealed class NaturalComparer : IComparer<string>
  {
    public static readonly NaturalComparer Instance = new();
    public int Compare(string? x, string? y)
    {
      x ??= ""; y ??= "";
      int i = 0, j = 0;
      while (i < x.Length && j < y.Length)
      {
        if (char.IsDigit(x[i]) && char.IsDigit(y[j]))
        {
          var si = i; while (i < x.Length && char.IsDigit(x[i])) i++;
          var sj = j; while (j < y.Length && char.IsDigit(y[j])) j++;
          var a = x[si..i].TrimStart('0'); var b = y[sj..j].TrimStart('0');
          var c = a.Length != b.Length ? a.Length.CompareTo(b.Length) : string.CompareOrdinal(a, b);
          if (c != 0) return c;
        }
        else
        {
          var c = char.ToLowerInvariant(x[i]).CompareTo(char.ToLowerInvariant(y[j]));
          if (c != 0) return c;
          i++; j++;
        }
      }
      return (x.Length - i).CompareTo(y.Length - j);
    }
  }
}
