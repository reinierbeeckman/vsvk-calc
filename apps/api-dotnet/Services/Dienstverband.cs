namespace Vsvk.Api.Services;

/// <summary>
/// Regel voor 'uit dienst per': vanaf die datum is iemand niet meer actief (dus op of na de datum inactief).
/// De regel staat in de API, niet in de database: opslaan, de nachtelijke verwerking en de leesfilters gebruiken hem alle drie.
/// </summary>
public static class Dienstverband
{
  public static bool IsActief(bool gewenstActief, DateOnly? uitDienstPer, DateOnly vandaag) =>
    gewenstActief && (uitDienstPer is not { } datum || datum > vandaag);
}
