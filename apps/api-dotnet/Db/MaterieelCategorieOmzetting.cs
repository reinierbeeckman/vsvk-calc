namespace Vsvk.Api.Db;

/// <summary>
/// Zet materieelbehoeften die nog op een (oude) materieelgroep staan om naar een materieelcategorie zodra alle
/// machines van die groep in dezelfde categorie zitten. De behoefte hoort bij de werkopdracht-aggregate, dus de
/// versie van elke geraakte werkopdracht gaat in hetzelfde statement omhoog. Ook opgenomen in PlanningBoardMigration.sql.
/// </summary>
public static class MaterieelCategorieOmzetting
{
  public const string Sql = """
    with groep as (
      select m.materieelgroep_id as groep_id, (array_agg(distinct m.materieelcategorie_id))[1] as categorie_id
      from materieel m where m.materieelgroep_id is not null
      group by m.materieelgroep_id
      having count(*) = count(m.materieelcategorie_id) and count(distinct m.materieelcategorie_id) = 1
    ), omgezet as (
      update klus_behoeften kb set materieelcategorie_id = groep.categorie_id, rol = c.naam
      from groep join materieelcategorie c on c.id = groep.categorie_id
      where kb.soort = 'materieel' and kb.materieelcategorie_id is null and kb.materieelgroep_id = groep.groep_id
      returning kb.klus_id
    )
    update werkopdrachten wo set version = wo.version + 1
    where wo.id in (select k.werkopdracht_id from klussen k join omgezet on omgezet.klus_id = k.id)
    """;
}
