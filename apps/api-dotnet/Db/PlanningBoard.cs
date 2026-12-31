namespace Vsvk.Api.Db;

public sealed class Werkopdracht
{
  public Guid Id { get; set; }
  public string Nummer { get; set; } = "";
  public int KlantId { get; set; }
  public Klant Klant { get; set; } = null!;
  public string Omschrijving { get; set; } = "";
  public DateOnly StartDatum { get; set; }
  public DateOnly EindDatum { get; set; }
  public bool IsOptie { get; set; }
  public DateOnly? OptieTot { get; set; }
  public string Kleur { get; set; } = "#2f8a5b";
  public Guid? VestigingId { get; set; }
  public Vestiging? Vestiging { get; set; }
  public bool Geannuleerd { get; set; }
  public bool Voorraad { get; set; }
  public string Soort { get; set; } = "regie";
  public string? InternProjectnummer { get; set; }
  public int? BestellerId { get; set; }
  public KlantContactpersoon? Besteller { get; set; }
  public string? BestellerNaam { get; set; }
  public string? BestellerTelefoon { get; set; }
  public string? BestellerEmail { get; set; }
  public string? OptieReden { get; set; }
  public bool WeekendOverslaan { get; set; } = true;
  /// <summary>Werkbon achteraf (spoed): werk dat niet ingepland was en achteraf wordt vastgelegd; datum in het verleden mag.</summary>
  public bool Achteraf { get; set; }
  public decimal? GeschatteUren { get; set; }
  public DateOnly? UiterlijkKlaar { get; set; }
  public string Prioriteit { get; set; } = "normaal";
  public string? KorteWerkomschrijving { get; set; }
  public string? WerkInhoud { get; set; }
  public string? Instructies { get; set; }
  public string? Werkadres { get; set; }
  public string? WerkPostcode { get; set; }
  public string? WerkPlaats { get; set; }
  public string? GpsLocatie { get; set; }
  public string? ContactLocatieNaam { get; set; }
  public string? ContactLocatieTelefoon { get; set; }
  public TimeOnly? StartOpLocatie { get; set; }
  public TimeOnly? EindOpLocatie { get; set; }
  public int PauzeMinuten { get; set; } = 30;
  public bool MeerdereDiensten { get; set; }
  public ICollection<WerkopdrachtOrdernummer> Ordernummers { get; set; } = new List<WerkopdrachtOrdernummer>();
  public ICollection<WerkopdrachtVrijeDag> VrijeDagen { get; set; } = new List<WerkopdrachtVrijeDag>();
  public ICollection<WerkopdrachtMateriaal> Materialen { get; set; } = new List<WerkopdrachtMateriaal>();
  public long Version { get; set; } = 1;
  public ICollection<Klus> Klussen { get; set; } = new List<Klus>();
}

public sealed class Klus
{
  public Guid Id { get; set; }
  public Guid WerkopdrachtId { get; set; }
  public Werkopdracht Werkopdracht { get; set; } = null!;
  public string Omschrijving { get; set; } = "";
  public DateOnly StartDatum { get; set; }
  public DateOnly EindDatum { get; set; }
  public int BenodigdeMedewerkers { get; set; }
  public TimeOnly? StartTijd { get; set; }
  public TimeOnly? EindTijd { get; set; }
  public int Sorteervolgorde { get; set; }
  public DateOnly? Datum { get; set; }
  public TimeSpan? ReisHeen { get; set; }
  public TimeSpan? ReisTerug { get; set; }
  public int PauzeMinuten { get; set; } = 30;
  public bool Verwijderd { get; set; }
  public string? DienstNaam { get; set; }
  /// <summary>Klus zonder vaste tijd: gepland op de dag. Start- en eindtijd zijn alleen een richtlijn (plek en geschatte duur op het bord).</summary>
  public bool ZonderTijd { get; set; }
  public ICollection<KlusBehoefte> Behoeften { get; set; } = new List<KlusBehoefte>();
  public ICollection<Inzet> Inzetten { get; set; } = new List<Inzet>();
  public ICollection<MaterieelInzet> MaterieelInzetten { get; set; } = new List<MaterieelInzet>();
  public ICollection<KlusMateriaal> Materialen { get; set; } = new List<KlusMateriaal>();
  public ICollection<KlusInhuurRegel> InhuurRegels { get; set; } = new List<KlusInhuurRegel>();
  public KlusTarief? Tarief { get; set; }
}

public sealed class WerkopdrachtOrdernummer
{
  public Guid Id { get; set; }
  public Guid WerkopdrachtId { get; set; }
  public Werkopdracht Werkopdracht { get; set; } = null!;
  public string Nummer { get; set; } = "";
  public int Sorteervolgorde { get; set; }
}

public sealed class WerkopdrachtVrijeDag
{
  public Guid WerkopdrachtId { get; set; }
  public Werkopdracht Werkopdracht { get; set; } = null!;
  public DateOnly Datum { get; set; }
}

public sealed class WerkopdrachtMateriaal
{
  public Guid Id { get; set; }
  public Guid WerkopdrachtId { get; set; }
  public Werkopdracht Werkopdracht { get; set; } = null!;
  public decimal Aantal { get; set; }
  public Guid? ArtikelId { get; set; }
  public Artikel? Artikel { get; set; }
  public string? Omschrijving { get; set; }
  public string? Eenheid { get; set; }
  /// <summary>Op het planbord extra op een klus gesleept (werkbon: Extra meegenomen materialen) in plaats van gepland bij Wie &amp; wat nodig.</summary>
  public bool Extra { get; set; }
  /// <summary>De klus waarop het extra materiaal is gesleept (geen FK: klussen kunnen bij opslaan opnieuw worden opgebouwd).</summary>
  public Guid? KlusId { get; set; }
  /// <summary>Volgorde waarin het materiaal is toegevoegd.</summary>
  public int Sorteervolgorde { get; set; }
}

public sealed class KlusBehoefte
{
  public Guid Id { get; set; }
  public Guid KlusId { get; set; }
  public Klus Klus { get; set; } = null!;
  public int Aantal { get; set; }
  public string? Rol { get; set; }
  public string? Skill { get; set; }
  public string Soort { get; set; } = "mens";
  public Guid? MaterieelId { get; set; }
  public Materieel? Materieel { get; set; }
  public Guid? MaterieelGroepId { get; set; }
  public MaterieelGroep? MaterieelGroep { get; set; }
  public Guid? MaterieelCategorieId { get; set; }
  public MaterieelCategorie? MaterieelCategorie { get; set; }
  /// <summary>Specifieke medewerker voor deze plek (Wie &amp; wat nodig › Specifiek maken); alleen bij soort mens, aantal 1.</summary>
  public Guid? MedewerkerId { get; set; }
  /// <summary>Specifieke inhuurmedewerker voor deze plek (ook loondienst uit inhuurmedewerkers); nooit samen met MedewerkerId.</summary>
  public Guid? InhuurmedewerkerId { get; set; }
  /// <summary>Vaste volgorde van de behoefteregels binnen de klus (zoals ingevoerd).</summary>
  public int Volgorde { get; set; }
  public bool LosseVerhuur { get; set; }
}

public sealed class Inhuurmedewerker
{
  public Guid Id { get; set; }
  public int LeverancierId { get; set; }
  public Leverancier Leverancier { get; set; } = null!;
  public string Naam { get; set; } = "";
  public string? Functie { get; set; }
  public string? Telefoon { get; set; }
  public string? Email { get; set; }
  public bool Actief { get; set; } = true;
  /// <summary>Vanaf deze datum niet meer inzetbaar; de API zet Actief dan op false (zie Services/Dienstverband).</summary>
  public DateOnly? UitDienstPer { get; set; }
  /// <summary>'loondienst' (in dienst, staat op het planbord onder Loondienst), 'zzp' of 'extern'. Zie InhuurContract.</summary>
  public string ContractType { get; set; } = InhuurContract.Extern;
  /// <summary>Zichtbaar op het planbord. Bron: kolom 'Niet in planscherm' (Nee = op het planbord).</summary>
  public bool OpPlanbord { get; set; } = true;
  /// <summary>Vestiging waar deze inhuurmedewerker voor werkt; het planbord filtert hierop.</summary>
  public Guid? VestigingId { get; set; }
  public long Version { get; set; } = 1;
}

/// <summary>Vaste ploeg: mensen en materieel die vaak samen werken en in één keer op een klus komen.</summary>
public sealed class Ploeg
{
  public Guid Id { get; set; }
  public string Naam { get; set; } = "";
  public Guid? VestigingId { get; set; }
  public Vestiging? Vestiging { get; set; }
  public long Version { get; set; } = 1;
  public ICollection<PloegLid> Leden { get; set; } = new List<PloegLid>();
  public ICollection<PloegInhuurlid> Inhuurleden { get; set; } = new List<PloegInhuurlid>();
  public ICollection<PloegMaterieel> Materieel { get; set; } = new List<PloegMaterieel>();
}

public sealed class PloegLid
{
  public Guid PloegId { get; set; }
  public Ploeg Ploeg { get; set; } = null!;
  public Guid MedewerkerId { get; set; }
  public UserInformation Medewerker { get; set; } = null!;
  public int Sorteervolgorde { get; set; }
}

/// <summary>Ploeglid uit inhuurmedewerkers (loondienst, zzp of extern); deelt de volgorde met <see cref="PloegLid"/>.</summary>
public sealed class PloegInhuurlid
{
  public Guid PloegId { get; set; }
  public Ploeg Ploeg { get; set; } = null!;
  public Guid InhuurmedewerkerId { get; set; }
  public Inhuurmedewerker Inhuurmedewerker { get; set; } = null!;
  public int Sorteervolgorde { get; set; }
}

public sealed class PloegMaterieel
{
  public Guid PloegId { get; set; }
  public Ploeg Ploeg { get; set; } = null!;
  public Guid MaterieelId { get; set; }
  public Materieel Materieel { get; set; } = null!;
  /// <summary>Ploeglid dat dit materieelstuk standaard bedient.</summary>
  public Guid? MedewerkerId { get; set; }
  public UserInformation? Medewerker { get; set; }
  /// <summary>Hetzelfde voor een ploeglid uit inhuurmedewerkers; nooit samen met MedewerkerId.</summary>
  public Guid? InhuurmedewerkerId { get; set; }
  public Inhuurmedewerker? Inhuurmedewerker { get; set; }
  public int Sorteervolgorde { get; set; }
}

/// <summary>Functie (competentie) die een inhuurmedewerker mag uitvoeren.</summary>
public sealed class InhuurmedewerkerFunctie
{
  public Guid InhuurmedewerkerId { get; set; }
  public Inhuurmedewerker Inhuurmedewerker { get; set; } = null!;
  public int FunctieId { get; set; }
  public PlanningFunctie Functie { get; set; } = null!;
}

public sealed class Inzet
{
  public Guid Id { get; set; }
  public Guid KlusId { get; set; }
  public Klus Klus { get; set; } = null!;
  public DateOnly Datum { get; set; }
  public Guid? MedewerkerId { get; set; }
  public UserInformation? Medewerker { get; set; }
  public Guid? InhuurmedewerkerId { get; set; }
  public Inhuurmedewerker? Inhuurmedewerker { get; set; }
  public TimeOnly? StartTijd { get; set; }
  public TimeOnly? EindTijd { get; set; }
  /// <summary>Behoefteregel (sleutel) waarop deze persoon bewust is gezet; leeg = op functie toewijzen.</summary>
  public string? Behoefte { get; set; }
  /// <summary>Rijdt met eigen auto in plaats van met VSVK; de kilometers zijn heen en terug samen.</summary>
  public bool EigenVervoer { get; set; }
  public int? EigenVervoerKm { get; set; }
  public bool Actief { get; set; } = true;
  public Werkbon? Werkbon { get; set; }
}

public sealed class MaterieelInzet
{
  public Guid Id { get; set; }
  public Guid KlusId { get; set; }
  public Klus Klus { get; set; } = null!;
  public DateOnly Datum { get; set; }
  public Guid MaterieelId { get; set; }
  public Materieel Materieel { get; set; } = null!;
  /// <summary>Medewerker die dit materieelstuk bedient of meeneemt op deze klus.</summary>
  public Guid? MedewerkerId { get; set; }
  public UserInformation? Medewerker { get; set; }
  /// <summary>Volgorde waarin het materieel op de klus is gezet (slepen = onderaan erbij).</summary>
  public int Sorteervolgorde { get; set; }
  /// <summary>Behoefteregel (sleutel) waarop dit stuk bewust is gezet; leeg = op categorie toewijzen.</summary>
  public string? Behoefte { get; set; }
  /// <summary>Inhuurmedewerker die dit stuk bedient (in plaats van een eigen medewerker).</summary>
  public Guid? InhuurmedewerkerId { get; set; }
  public Inhuurmedewerker? Inhuurmedewerker { get; set; }
}

public sealed class KlusMateriaal
{
  public Guid Id { get; set; }
  public Guid KlusId { get; set; }
  public Klus Klus { get; set; } = null!;
  public Guid? ArtikelId { get; set; }
  public Artikel? Artikel { get; set; }
  public decimal Aantal { get; set; }
  public string? Omschrijving { get; set; }
  public string? Eenheid { get; set; }
}

public sealed class KlusInhuurRegel
{
  public Guid Id { get; set; }
  public Guid KlusId { get; set; }
  public Klus Klus { get; set; } = null!;
  public string Soort { get; set; } = "";
  public string Status { get; set; } = "";
  public string? Functie { get; set; }
  public string? Naam { get; set; }
  public string? Telefoon { get; set; }
  public int? LeverancierId { get; set; }
  public Leverancier? Leverancier { get; set; }
  public string? Contractnummer { get; set; }
  public decimal? Bedrag { get; set; }
  public string? Eenheid { get; set; }
  public decimal? Aantal { get; set; }
  public Guid? MaterieelGroepId { get; set; }
  public MaterieelGroep? MaterieelGroep { get; set; }
  public Guid? MaterieelId { get; set; }
  public Materieel? Materieel { get; set; }
  public Guid? BedienerId { get; set; }
  public UserInformation? Bediener { get; set; }
  public Guid? ArtikelId { get; set; }
  public Artikel? Artikel { get; set; }
}

public sealed class KlusTarief
{
  public Guid KlusId { get; set; }
  public Klus Klus { get; set; } = null!;
  public int? StandaardTariefId { get; set; }
  public PlanningStandaardTarief? StandaardTarief { get; set; }
  public int? KlantTariefId { get; set; }
  public PlanningKlantTarief? KlantTarief { get; set; }
  public string Naam { get; set; } = "";
  public decimal Bedrag { get; set; }
  public string Eenheid { get; set; } = "";
}

public sealed class Werkbon
{
  public Guid Id { get; set; }
  public Guid InzetId { get; set; }
  public Inzet Inzet { get; set; } = null!;
  public Guid? MedewerkerId { get; set; }
  public UserInformation? Medewerker { get; set; }
  public Guid? InhuurmedewerkerId { get; set; }
  public Inhuurmedewerker? Inhuurmedewerker { get; set; }
  public string Nummer { get; set; } = "";
  public string? OudNummer { get; set; }
  public string Status { get; set; } = "niet_geprint";
  public bool GewijzigdNaUitgifte { get; set; }
  public DateTimeOffset? UitgereiktOp { get; set; }
  public DateTimeOffset? BinnenOp { get; set; }
  public DateTimeOffset? VervallenOp { get; set; }
  public string? Vervalreden { get; set; }
}

/// <summary>Rij uit werkopdracht_behoeften (behoefte van een werkvoorraad-opdracht), gelezen met SqlQuery.</summary>
public sealed class VoorraadBehoefte
{
  public Guid WerkopdrachtId { get; set; }
  public string Soort { get; set; } = "mens";
  public int Aantal { get; set; }
  public string? Rol { get; set; }
  public string? Skill { get; set; }
  public Guid? MaterieelId { get; set; }
  public Guid? MaterieelGroepId { get; set; }
  public Guid? MaterieelCategorieId { get; set; }
  public bool LosseVerhuur { get; set; }
  public int Sorteervolgorde { get; set; }
}
