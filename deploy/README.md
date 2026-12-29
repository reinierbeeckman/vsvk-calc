# Deploy (Docker Compose)

Deze repository draait volgens het **BFF-pattern**:

- Browser/SPA praat alleen met de **YARP BFF** (`bff`)
- `bff` doet OIDC richting Keycloak en proxyt `/api/*` naar de .NET API
- `api` valideert JWT en forceert autorisatie
- PostgreSQL en API zijn intern op het compose-netwerk

## Environment-best-practice

Gebruik altijd **exact één runtime env-file** per deployment en geef die expliciet mee met `--env-file`.

- Dev template: `deploy/env/.env.dev.example`
- Staging template: `deploy/env/.env.staging.example`
- Prod template: `deploy/env/.env.prod.example`

Kopieer op de target host het juiste template naar `deploy/env/.env` en vul secrets in.

> Gebruik geen impliciete root `.env` voor compose; forceer altijd `--env-file deploy/env/.env`.

## Lokaal draaien (dev)

Vanuit repo-root:

```powershell
# 1) Start/rebuild services met expliciete env-file
docker compose `
  --env-file deploy/env/.env `
  -f deploy/compose/docker-compose.yml `
  -f deploy/compose/docker-compose.dev.yml `
  up -d --build --force-recreate

# 2) Run migrations
docker compose `
  --env-file deploy/env/.env `
  -f deploy/compose/docker-compose.yml `
  -f deploy/compose/docker-compose.dev.yml `
  --profile migrate run --rm migrate
```

De migratie maakt relationele tabellen voor artikelen, artikelcategorieën en artikeleenheden en maakt de tabel `user_information` voor profielgegevens. Bestaande artikelen worden eenmalig uit `instellingen_algemeen.data.artikelen` overgezet; als daar nog geen artikelcatalogus staat, wordt de huidige catalogus als startdata geladen. De oude JSONB-sleutel wordt na een geslaagde import verwijderd. De migratie is versie-geregistreerd en veilig opnieuw uit te voeren.

De SPA leest de catalogus via `GET /api/articles`, `GET /api/article-categories` en `GET /api/article-units`. Alleen `directie` kan artikelen aanpassen of deactiveren; categorieën en eenheden worden als referentiedata via hun eigen opzoektabellen geleverd.

In Planning zijn de bestaande gegevens van medewerkers, vaardigheden, klanten, contactpersonen, materieel, artikelen en tarieven bewerkbaar voor gebruikers met de Keycloak-rol `development` wanneer de ontwikkeltoegang aan staat. Opslaan vereist de laatst opgehaalde ETag; bij een conflict blijft de invoer behouden. Nog niet gekoppelde onderdelen blijven niet beschikbaar.

Planning toont per functie het meest recente standaardtarief met een ingangsdatum op of vóór vandaag (Nederlandse tijd). Gebruikers met de Keycloak-rol `directie` kunnen de prijs in de tarievenlijst wijzigen. In het klantvenster kunnen zij afwijkingen opslaan of verwijderen; een leeg veld betekent het standaardtarief. Bestaande afwijkingen zonder functiekoppeling blijven als historische tarieven zichtbaar en worden niet automatisch gekoppeld of overschreven.

De API biedt `GET`/`POST /api/planning/leveranciers`, `GET`/`PUT /api/planning/leveranciers/{id}`, `GET /api/planning/tarieven`, `GET`/`PUT /api/planning/tarieven/{id}/prijs` en `GET`/`PUT /api/planning/klanten/{id}/tarieven`. De leverancierslijst toont niet-gevoelige kerngegevens aan applicatiegebruikers; leveranciersdetails zijn alleen beschikbaar voor directie. Toevoegen en wijzigen van leveranciers is uitsluitend toegestaan in Development met `DevelopmentAccess:Enabled`, een geauthenticeerde applicatiegebruiker en de rol `development`. Leverancierswijzigingen gebruiken een sterke ETag uit GET als `If-Match`; ontbrekende, ongeldige of verouderde precondities worden niet als onbeperkte write geaccepteerd. Standaardprijzen en klanttarieven zijn afzonderlijk versiebeheerd: gebruik de sterke ETag uit de desbetreffende GET-response als `If-Match` bij PUT. Alle wijzigingen in `standaard_tarieven` en `klant_afwijkende_tarieven` moeten via deze versiecontrole lopen; directe databasewijzigingen omzeilen die beveiliging. Voer na het uitrollen de migratie uit voordat de nieuwe API wordt gebruikt. Op een bestaande database met de klanttabellen kan alleen de tariefmigratie worden uitgevoerd met dezelfde Compose-opties als hierboven en `--profile migrate run --rm --no-deps migrate --migrate-planning-tarieven`.

Voor uitsluitend de klant- en tariefstructuur, inclusief versiebeheer, gebruik `--profile migrate run --rm --no-deps migrate --migrate-planning-records` met dezelfde Compose-opties. Deze migratie voert geen overige kernmigraties uit.

Het weekplanbord gebruikt relationele tabellen voor `werkopdrachten`, `klussen`, `inzet`, `inhuurmedewerkers` en `werkbonnen`. De volledige `--migrate` voert deze uit nadat klanten, leveranciers en medewerkers zijn gemigreerd. Op een bestaande kerninstallatie kan de migratie gericht worden uitgevoerd met `--profile migrate run --rm --no-deps migrate --migrate-planning-board`. De oude `--migrate-planning-records` blijft bewust onafhankelijk van die kerntabellen. Lezen van het planbord is beschikbaar voor `planning` en `directie`; aanmaken en wijzigen, inclusief inhuurmedewerkers, vereist de Keycloak-rol `planning` in iedere omgeving. Werkopdrachten zijn versiebeheerde aggregates: PUT vereist de sterke ETag uit GET als `If-Match`, en klussen, inzet en werkbonnen worden atomair opgeslagen of teruggedraaid.

Het klusvenster op het planbord haalt klusgegevens op via `GET /api/planning/planbord/klussen/{id}/venster`, rekent conceptwaarschuwingen door via `POST .../venster/herbereken` en slaat wijzigingen aan één klus gericht op via `PUT /api/planning/planbord/klussen/{id}`. Verwijderen gebruikt `DELETE` op hetzelfde pad en vereist eveneens de actuele werkopdracht-ETag. Een verwijderde klus wordt niet fysiek gewist: actieve inzetten worden gedeactiveerd, open werkbonnen vervallen met behoud van historie en de datum wordt toegevoegd aan de vrije dagen van de werkopdracht. De bestaande migratie `--migrate-planning-board` voegt hiervoor de kolom toe.

Team gebruikt relationele tabellen voor afwezigheden, audit-events en teaminstellingen; materieelkeuringen en werkbonhistorie zijn eveneens versiebeheerd. De volledige `--migrate` voert ook deze migratie uit. Op een bestaande database kan deze afzonderlijk worden uitgevoerd met `--profile migrate run --rm --no-deps migrate --migrate-team`, met dezelfde Compose-opties en env-file als hierboven. Voer de migratie uit voordat de Team-weergave wordt gebruikt. Het Team-readmodel levert een rooster van 28 dagen, impact van afwezigheid op geplande klussen, certificaten en keuringen. Wijzigingen aan bestaande gegevens vereisen `If-Match`; vervanging van meerdere klussen wordt atomair toegepast. Loonverwerking en loonexport zijn buiten scope en hebben geen Team-scherm.

De dagcheck op het planbord controleert voor de geselecteerde dag open bezetting, dubbele boekingen, materieel zonder gekoppelde medewerker en werkbonnen bij definitieve opdrachten. Opties tellen mee voor bezetting en conflicten. Afwezigheid, certificaten, keuringen, werkadres, inhuur en inkoop, memo's en automatisch aanvullen worden nog niet gecontroleerd en zijn apart te beoordelen.

De “Werkopdrachten”-weergave van het Planbord gebruikt `GET /api/planning/planbord/werkopdrachten?van=YYYY-MM-DD&tot=YYYY-MM-DD&zoom=day|week|month`. Dit readmodel groepeert werkopdrachten in aandacht/schema/afgerond en projecteert dagbezetting en werkbonstatussen. Directie leest organisatiebreed; Planning wordt server-side op de `vestiging`-claim begrensd. Mutaties lopen nog steeds via de versiebeheerde werkopdrachten-aggregate en vereisen `planning`.

Bij de eerste aanmelding maakt `GET /api/user/profile` een leeg profiel aan met de UUID uit het gevalideerde Keycloak-token. De SPA stuurt gebruikers met een onvolledig profiel direct naar **Mijn profiel** en laat de overige tabbladen pas zien nadat het telefoonnummer en alternatieve e-mailadres zijn opgeslagen. Een digitale handtekening is optioneel. Profielwijzigingen gebruiken een strong ETag en vereisen `If-Match`, net als andere updates van bestaande gegevens.

Open daarna:

- App/BFF: http://localhost:8080
- Login start: http://localhost:8080/bff/login
- Keycloak: http://localhost:8081

### Automatisch herbouwen tijdens lokaal ontwikkelen

Docker Compose Watch (Compose 2.22 of nieuwer) bouwt de API opnieuw wanneer `apps/api-dotnet` wijzigt en de BFF opnieuw wanneer `apps/bff` of `apps/calculatie` wijzigt. De BFF serveert de SPA, daarom worden wijzigingen aan de calculatiepagina ook via de BFF-container zichtbaar. De database en Keycloak worden niet opnieuw gebouwd.

Start eerst de stack en voer de database-migraties uit met de opdrachten hierboven. Start daarna in een aparte PowerShell-terminal, vanuit de repository-root, de watcher:

```powershell
docker compose `
  --env-file deploy/env/.env `
  -f deploy/compose/docker-compose.yml `
  -f deploy/compose/docker-compose.dev.yml `
  watch api bff
```

Laat dit terminalvenster open. Bij opslaan wordt de relevante container opnieuw gebouwd en gestart:

- `apps/api-dotnet`: de API-container (`api`)
- `apps/bff`: de BFF-container (`bff`)
- `apps/calculatie`: de BFF-container, die de SPA serveert

De database en Keycloak worden niet opnieuw gebouwd. Stop de watcher met `Ctrl+C`; de containers blijven draaien. Start de watcher opnieuw met hetzelfde commando. Na wijzigingen aan het databaseschema voer je de migratieopdracht hierboven opnieuw uit. Wijzigingen aan `.env`, Compose-configuratie of gedeelde buildbestanden vereisen een nieuwe `docker compose up -d --build` met dezelfde `--env-file` en `-f` opties.

Handige opdrachten vanuit de repository-root:

```powershell
# Status bekijken
docker compose --env-file deploy/env/.env -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.dev.yml ps

# Logs volgen (bijvoorbeeld de API)
docker compose --env-file deploy/env/.env -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.dev.yml logs -f api

# Containers stoppen; data-volumes blijven behouden
docker compose --env-file deploy/env/.env -f deploy/compose/docker-compose.yml -f deploy/compose/docker-compose.dev.yml down
```

Als `docker` in PowerShell nog niet wordt herkend, herstart Docker Desktop en PowerShell na installatie. Je kunt tijdelijk het volledige pad naar `docker.exe` gebruiken, bijvoorbeeld `& 'C:\Users\reini\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe' compose ...`.

De Keycloak-image bevat het VSVK-login-thema. Een nieuwe realm krijgt dit thema via de realm-import. Voor een bestaande realm moet je het eenmalig activeren in Keycloak: **Realm settings → Themes → Login theme → `vsvk` → Save**. De keuze blijft opgeslagen in de Keycloak-database.

Voor OIDC-logout moet de Keycloak-client `vsvk-bff` ook `http://localhost:8080/signout-callback-oidc` toestaan als **Valid post logout redirect URI**. De realm-import bevat deze callback voor nieuwe realms. Bij een al bestaande realm moet je deze URI handmatig toevoegen via **Clients → vsvk-bff → Settings → Logout settings**; een bestaande Keycloak-database wordt niet automatisch bijgewerkt door de import.

## Staging/Prod draaien

Gebruik dezelfde base compose met de juiste overlay en env-file.
Voor het handmatig bijwerken van de bestaande acceptatieserver via GHCR, zie
[Acceptatie bijwerken via SSH en GHCR](../docs/acceptatie-update-ghcr.md).

```bash
# Staging

docker compose --env-file deploy/env/.env \
  -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.staging.yml up -d --build

# Prod

docker compose --env-file deploy/env/.env \
  -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.prod.yml up -d --build
```

## Vereiste variabelen

### App database
- `PGDATABASE`, `PGUSER`, `PGPASSWORD`

### OIDC (BFF)
- `OIDC_AUTHORITY`
- `OIDC_METADATA_ADDRESS`
- `OIDC_CLIENT_ID`
- `OIDC_CLIENT_SECRET`
- `OIDC_CALLBACK_PATH`

### JWT (API)
- `JWT_AUTHORITY`
- `JWT_METADATA_ADDRESS`
- `JWT_AUDIENCE`

### Keycloak database (gescheiden van app-db)
- `KEYCLOAK_DB`, `KEYCLOAK_DB_USER`, `KEYCLOAK_DB_PASSWORD`

### Keycloak runtime
- `KEYCLOAK_HOSTNAME`
- `KEYCLOAK_ADMIN_USERNAME`, `KEYCLOAK_ADMIN_PASSWORD`

## Belangrijke security-regels

- Geen secrets in git; alleen in `deploy/env/.env` op de target host.
- `KEYCLOAK_HOSTNAME` moet matchen met issuer in `OIDC_AUTHORITY` en `JWT_AUTHORITY`.
- Keycloak DB credentials moeten verschillen van applicatie-DB credentials.

## Rollen en rechten

De VSVK-realm gebruikt de rollen `development`, `directie`, `finance`, `operationeel` en `planning`. Laat alle vijf rollen `default-roles-vsvk` erven. De API controleert deze gemeenschappelijke rol voor applicatietoegang; de afzonderlijke rollen bepalen aanvullende rechten:

| Recht | Rollen |
| --- | --- |
| Applicatietoegang en calculaties binnen de eigen vestiging | `default-roles-vsvk` (geërfd door alle vijf rollen) en een `vestiging`-claim |
| Planning-lijsten lezen | `default-roles-vsvk`; medewerkers en materieel binnen de eigen vestiging, of alle vestigingen voor `directie` |
| Alle vestigingen en calculaties beheren; instellingen wijzigen; status wijzigen/verwijderen | `directie` |
| Artikelcatalogus lezen; artikelen toevoegen, wijzigen of deactiveren | Lezen: `default-roles-vsvk`; schrijven: `directie` |
| IBAN- en btw-gegevens van vestigingen inzien | `directie`, `finance` |
| Team: afwezigheid en beschikbaarheid | Bekijken: `directie`, `planning`, `operationeel`; wijzigen: `directie`, `planning` |
| Team: certificaten en materieelkeuringen | Bekijken: `directie`, `planning`, `operationeel`; wijzigen: `directie` |
| Bevindingen: lezen, melden en reageren | Iedere ingelogde gebruiker binnen de eigen vestiging; `development` en `directie` alle vestigingen |
| Bevindingen: status aanpassen | Keycloak-realmrol `development` en de planningrol Beheerder (Lijsten › Rollen): elke status; de melder: eigen bevinding sluiten, heropenen of na een mislukte test terugzetten |
| Team: loon | Buiten scope; geen Team-scherm of loonexport |

De vestiging van een gebruiker komt uit het Keycloak-attribuut `vestiging` (claim `vestiging`). Ontbreekt dat attribuut, dan kijkt de API naar groepslidmaatschap: is de gebruiker lid van een Keycloak-groep waarvan de naam gelijk is aan de naam van een vestiging (bijv. `VSVK Pijnacker B.V.`, hoofdletters genegeerd, ook als subgroep zoals `/Vestigingen/VSVK Pijnacker B.V.`), dan geldt die vestiging. Hiervoor heeft de client `vsvk-bff` een mapper van het type *Group Membership* nodig met claimnaam `groups` en *Add to access token* aan (staat in de realm-import). Lid van meerdere vestigingsgroepen telt als geen vestiging.

Ontbreekt bij een gebruiker buiten `directie` de vestigingsclaim, dan weigert de API de vestigingsgebonden calculatie-endpoints en de medewerkers- en materieellijsten (`403`) in plaats van alle vestigingen te tonen. Klanten, leveranciers, artikelen en tarieven zijn voorlopig gedeeld zichtbaar zolang zij geen vestigingskoppeling hebben; klant- en leveranciersdetails blijven beperkt tot `directie`. Ontbreekt `default-roles-vsvk` in het JWT, dan wordt applicatetoegang geweigerd. De API gebruikt de Keycloak-realmrol dus als expliciete gemeenschappelijke toegangspoort.

De realm-import definieert rollen en voorbeeldgebruikers alleen bij het initialiseren van een nieuwe realm. Een al bestaande realm met persistente Keycloak-database wordt niet automatisch bijgewerkt: voeg de rollen toe via **Realm roles** en wijs ze via **Users → Role mapping** toe. De voorbeeldaccounts zijn `employee1` (`operationeel`) en `manager1` (`directie`); de accountnamen zijn alleen voorbeelden en bepalen zelf geen rechten.

In de lokale Compose-ontwikkelomgeving krijgt een ingelogde gebruiker met `development` en `default-roles-vsvk` tijdelijk dezelfde effectieve rechten als `directie`, inclusief alle vestigingen en financiële gegevens. De API kent deze rechten centraal toe; de werkelijke Keycloak-rollen blijven ongewijzigd. BFF en API vereisen hiervoor zowel `ASPNETCORE_ENVIRONMENT=Development` als `DevelopmentAccess__Enabled=true`. De ontwikkel-BFF is uitsluitend op `127.0.0.1:8080` gepubliceerd; de API heeft geen gepubliceerde poort. Schakel deze ontwikkeloptie niet in voor een publiek bereikbare omgeving. In acceptatie en productie geldt de gebruikelijke rolverdeling. Alleen bestaande mutaties zijn beschikbaar; rechten creëren geen ontbrekende functionaliteit.

## CI/CD (GHCR)

Workflow: `.github/workflows/build-and-deploy.yml`

Benodigde GitHub Environment secrets:
- `SSH_HOST`, `SSH_USER`, `SSH_PRIVATE_KEY`, `DEPLOY_DIR`

Images:
- `ghcr.io/<owner>/vsvk-calc-bff:<tag>`
- `ghcr.io/<owner>/vsvk-calc-api:<tag>`
- `ghcr.io/<owner>/vsvk-keycloak:<tag>` (bevat het VSVK-login-thema)

### Rollen & rechten van de planning (Keycloak)

De planning gebruikt de rechtenmatrix van Lijsten › Rollen & rechten. Een gebruiker krijgt een planningrol als hij in Keycloak een realmrol heeft die, in kleine letters, exact gelijk is aan de rolnaam in die matrix: `beheerder`, `planner`, `bonnenmaker`, `bedrijfsleider`, `administratie`, `hoofdadministratie`, `basis` (en eventueel zelf toegevoegde rollen). Bij Team is afwezigheid gesplitst: `team.afw` (eigen personeel, inhuur in loondienst en materieel), `team.afwinh` (zzp en extern) en `team.reden` (de reden bij eigen personeel zien; zonder dat recht geven Team én het planbord alleen “Afwezig” terug). Standaard mag de planner zzp en extern melden en eigen personeel alleen bekijken zonder reden; de bedrijfsleider mag alles. Bij meerdere rollen geldt per onderdeel het hoogste recht; de beheerder mag altijd alles en is de enige die het scherm Rollen & rechten ziet. De API zet de rechten bij elk verzoek als eigen claims (cache van 30 seconden) en controleert planbord, werkopdrachten, team en lijstdetails daarop; zonder passende rol is er geen toegang tot de planning. Records in de lijsten toevoegen en wijzigen (medewerkers, klanten, materieel, tarieven, leveranciers, artikelen en medewerkerstatus) vereist Bewerken op dat lijstonderdeel; dit vervangt de eerdere beperking tot `development`. De artikelcatalogus is gedeeld: wijzigen mag met `directie` (Calculatie) of Bewerken op Lijsten › Artikelen. Onderdelen met Geen zijn in de app niet zichtbaar; bij Bekijken staat bovenaan de balk “Alleen bekijken”. Calculatie & offerte en het vestigingsbereik (`directie` ziet alle vestigingen) blijven op de bestaande Keycloak-rollen. In Development met `DevelopmentAccess:Enabled` krijgt de rol `development` beheerdersrechten in de planning.

De tabellen `planning_rollen`, `planning_rol_rechten`, `planning_rechten_meta`, `planning_instellingen` en `planning_toeslagen` horen bij de volledige `--migrate`; op een bestaande database: `--profile migrate run --rm --no-deps migrate --migrate-planning-rechten`. Voer die migratie uit vóór de nieuwe API live gaat, anders heeft niemand rechten in de planning. Wijzigingen in rechten en instellingen vereisen `If-Match` (ETag uit de GET).

### Werkbonnen digitaliseren

Bij Werkbonnen › Binnen & digitaliseren worden de uren, reistijd, pauze, extra meegenomen materialen en opmerkingen van de papieren bon overgenomen (knop Digitaliseren of Uren invullen in de Bekijk-popup). Opslag in `werkbon_registraties` en `werkbon_registratie_extra` (onderdeel van `--migrate-planning-board` en de volledige `--migrate`). `GET /api/planning/werkbonnen/digitaal` levert per werkbon de registratie en het telefoonnummer van de medewerker (voor WhatsApp); vastleggen met `POST /api/planning/werkbonnen/{id}/registratie`, wijzigen met `PUT` en `If-Match`. Zijn begin- en eindtijd ingevuld terwijl de bon op Aangemaakt of Uitgereikt staat, dan gaat hij in dezelfde transactie naar binnen (Retour) en stijgt de versie van de werkopdracht. Lezen vereist minimaal Bekijken op een werkbonstap, schrijven Bewerken op stap 2 Binnen & digitaliseren.

### Materieelcategorieën

Werkopdrachten vragen materieel per hoofdcategorie (tabel `materieelcategorie`, start met Aanhanger, Graafmachine, Klein materieel en Voertuig), niet meer per materieelgroep uit de import. Een machine kan optioneel aan één categorie hangen (`materieel.materieelcategorie_id`, in te stellen bij Lijsten › Materieel); de materieelgroep blijft als detail bestaan. Behoeften worden opgeslagen in `klus_behoeften.materieelcategorie_id`. Stap 5 Wie & wat nodig, de drukte-check en de voorstellen in het klusvenster gebruiken de categorie. Bestaande behoeften op een groep worden automatisch omgezet zodra alle machines van die groep in één categorie zitten (bij de migratie en na elke wijziging van de indeling; de versie van de werkopdracht stijgt mee). Categorieën beheer je bij Lijsten › Instellingen (`PUT /api/planning/instellingen/materieelcategorieen` met `If-Match`); een regel overschrijven is hernoemen, een categorie die nog in gebruik is wordt niet verwijderd. Onderdeel van `--migrate-planning-board` en de volledige `--migrate`.
