# ERR2TEXT

ERR2TEXT on veebirakendus ERR-i ja Jupiteri saadete transkriptsioonide
diariseerimiseks ja inimese poolt ülevaatamiseks. Rakendus seob saate teksti
anonüümsete kõnelejatega, võimaldab kõnelejad osalejatega siduda, kontrollida
kahtlasi kõnelejavahetusi ning vaadata ja alla laadida transkriptsiooni eri
versioone.

## Kuidas rakendus töötab

ADMIN sisestab ERR-i või Jupiteri URL-i ja valib leitud meedia. Kui ERR pakub
VTT-faili, säilitab rakendus selle `original.vtt` failina ja avaldab
normaliseeritud `normalized.vtt` artefakti. Kui VTT puudub, küsib rakendus
enne töö loomist kasutaja nõusolekut saate heliriba transkribeerimiseks.

VTT-ta saate korral registreerib API sama saateprotsessi alla kaks eraldi
ORDS-i taustatööd:

1. `asr` loob TalTechNLP eesti keele kõnetuvastusmudeliga `original.vtt` ja
   `normalized.vtt` artefaktid;
2. `diarization` käivitub pärast ASR-i ja seob normaliseeritud VTT kõnelejate
   ajavahemikega.

VTT-ga saate korral registreeritakse ainult `diarization`. Diariseerimine
kasutab mõlemal juhul sama sisendlepingut: valitud meedia ja aktiivne
`NORMALIZED_VTT` artefakt. Diariseerimine ei sõltu VTT päritolust.

Kõik ühe saate püsivad failid asuvad kataloogis
`<ERR2TEXT_RUNTIME_ROOT>/outputs/process-<id>/`. Taustatööde ajutised audio- ja
olekufailid asuvad eraldi kataloogides
`<ERR2TEXT_RUNTIME_ROOT>/work/operation-<id>/`.

Google'i autentimise järel on kasutajal roll `USER` või `ADMIN`:

- `ADMIN` saab saateid lisada, töötlust hallata, osalejaid määrata,
  transkriptsiooni üle vaadata ja saateid soft delete'ida;
- `USER` näeb valmis vaatega saateid, saab vaadata lisainfot ja videot ning
  näha ja alla laadida transkriptsiooni viimast versiooni.

## Konteinerid

Compose'i konfiguratsioonis on järgmised teenused:

- `api` – FastAPI, veebiliides, Google'i autentimine ja protsesside
  registreerimine;
- `worker` – ORDS-i järjekorrast ASR- ja diariseerimistöid täitev worker;
- `err2text` – ühekordseks käsureakasutuseks mõeldud põhipipeline;
- `whisper-review` – valikulise ajaloolise Whisperi kontrolltööriista profiil;
- `alignment-review` – valikulise forced-alignment kontrolltööriista profiil.

Rakenduse seadistus ja saladused paiknevad Gitist välistatud `.env` failis.
Vajalike muutujate nimed ja kommentaarid on failis `.env.example`.

## Konteinerite käivitamine ja uuendamine

Käivitada või ehitada uuesti API ja worker:

```bash
docker compose up -d --build api worker
```

Ehitada ja uuendada ainult API:

```bash
docker compose up -d --build api
```

Ehitada ja uuendada ainult worker:

```bash
docker compose up -d --build worker
```

Taaskäivitada olemasolev konteiner ilma image'it uuesti ehitamata:

```bash
docker compose restart api
docker compose restart worker
```

Kontrollida konteinerite olekut:

```bash
docker compose ps
```

Vaadata logisid:

```bash
docker compose logs --tail=200 api
docker compose logs --tail=200 worker
docker compose logs -f worker
```

Käsureapipeline'i abi:

```bash
docker compose run --rm err2text --help
```

Valikuliste kontrolltööriistade abi:

```bash
docker compose --profile whisper-review run --rm whisper-review --help
docker compose --profile alignment-review run --rm alignment-review --help
```

## Dokumentatsioon

Detailne ja järjepidevalt täiendatav tehniline dokumentatsioon asub
[`docs/`](docs/) kataloogis. Projekti tööreeglid on failis
[`docs/agents.md`](docs/agents.md).

Teadaolevad piirangud ja tulevikutööd on failis
[`docs/todo.md`](docs/todo.md).
