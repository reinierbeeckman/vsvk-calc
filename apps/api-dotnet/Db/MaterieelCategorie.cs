namespace Vsvk.Api.Db;

/// <summary>
/// Hoofdcategorie van materieel voor de planning (bijv. Graafmachine, Aanhanger). Een werkopdracht vraagt materieel
/// per categorie; een machine kan optioneel aan één categorie zijn gekoppeld. Beheer: Lijsten › Instellingen.
/// </summary>
public sealed class MaterieelCategorie
{
  public Guid Id { get; set; }
  public string Naam { get; set; } = string.Empty;
  public int Volgorde { get; set; }
}
