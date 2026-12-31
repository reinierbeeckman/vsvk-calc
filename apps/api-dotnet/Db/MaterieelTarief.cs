namespace Vsvk.Api.Db;

/// <summary>Tariefafspraak van een materieelcategorie (tabel materieel_tarieven); schrijven via MaterieelTariefRepository.</summary>
public sealed class MaterieelTarief
{
  public Guid Id { get; set; }
  public Guid MaterieelCategorieId { get; set; }
  public string? Code { get; set; }
  public string Omschrijving { get; set; } = "";
  public string Eenheid { get; set; } = "uur";
  public decimal? Prijs { get; set; }
  public DateOnly? GeldigVanaf { get; set; }
  public bool Actief { get; set; } = true;
  public long Version { get; set; } = 1;
}

/// <summary>Koppeling van een afspraak aan een materieelstuk, met de standaardafspraak (tabel materieel_tarief_koppeling).</summary>
public sealed class MaterieelTariefKoppeling
{
  public Guid MaterieelId { get; set; }
  public Guid TariefId { get; set; }
  public MaterieelTarief Tarief { get; set; } = null!;
  public bool Standaard { get; set; }
}
