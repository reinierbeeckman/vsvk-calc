using Npgsql;

namespace Vsvk.Api.Db;

/// <summary>Een andere bon van dezelfde persoon met geschreven tijd die de opgeslagen tijd overlapt.</summary>
public sealed record WerktijdOverlap(string? Persoon, Guid WerkbonId, string Nummer, string Werkopdracht, DateTime Van, DateTime Tot)
{
  public string Melding =>
    $"{Persoon ?? "Deze medewerker"} heeft op {Van:dd-MM} van {Van:HH:mm} tot {Tot:HH:mm} al tijd geschreven op {Nummer} ({Werkopdracht}). Dezelfde uren kunnen niet twee keer. Pas één van de bonnen aan.";
}

/// <summary>
/// Niemand schrijft dezelfde tijd twee keer, over alle werkopdrachten en vestigingen heen en ook over middernacht.
/// De regel leest de view geschreven_werktijden (één rij per aaneengesloten tijdblok). Komen er tijdblokken uit de
/// telefoon-app bij, dan hoeft alleen die view te worden uitgebreid. Verkoop staat hier los van: elke bon houdt zijn
/// eigen verkoopuren en minimum.
/// </summary>
public static class WerktijdControle
{
  /// <summary>
  /// Aanroepen ná het wegschrijven, in dezelfde transactie; bij een overlap draait de aanroeper de transactie terug.
  /// De vergrendeling geldt per persoon en alleen tot het einde van deze korte transactie: twee bonnen die tegelijk
  /// worden opgeslagen hebben elk hun eigen versie en zouden elkaar anders niet zien.
  /// </summary>
  public static async Task<WerktijdOverlap?> ZoekAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
    Guid werkbonId, CancellationToken cancellationToken)
  {
    await using (var slot = new NpgsqlCommand("""
      select pg_advisory_xact_lock(hashtextextended('werktijd:' || persoon_id::text, 0))
      from geschreven_werktijden where werkbon_id = @id limit 1
      """, connection, transaction))
    {
      slot.Parameters.AddWithValue("id", werkbonId);
      await slot.ExecuteNonQueryAsync(cancellationToken);
    }
    await using var zoek = new NpgsqlCommand("""
      select coalesce(mw.display_name, ih.naam), a.werkbon_id, wb.nummer, wo.nummer, a.van, a.tot
      from geschreven_werktijden e
      join geschreven_werktijden a on a.persoon_id = e.persoon_id and (a.werkbon_id, a.blok) <> (e.werkbon_id, e.blok)
        and a.van < e.tot and e.van < a.tot
      join werkbonnen wb on wb.id = a.werkbon_id
      join inzet i on i.id = wb.inzet_id
      join klussen k on k.id = i.klus_id
      join werkopdrachten wo on wo.id = k.werkopdracht_id
      left join user_information mw on mw.keycloak_sub = a.persoon_id
      left join inhuurmedewerkers ih on ih.id = a.persoon_id
      where e.werkbon_id = @id
      order by a.van, wb.nummer limit 1
      """, connection, transaction);
    zoek.Parameters.AddWithValue("id", werkbonId);
    await using var reader = await zoek.ExecuteReaderAsync(cancellationToken);
    if (!await reader.ReadAsync(cancellationToken)) return null;
    return new(reader.IsDBNull(0) ? null : reader.GetString(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3),
      reader.GetDateTime(4), reader.GetDateTime(5));
  }
}
