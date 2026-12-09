# MVP3 keskne ORDS-i tööjärjekord

## 1. Dokumendi päritolu

Dokument kirjeldab ERR2TEXT MVP3 teostust, mis lepiti kokku ERR-i projekti,
TTÜ `ttu_loeng` projekti teostuse ja keskse ORDS API kasutusjuhendi põhjal.
Keskse API autoriteetne leping asub failis
`/home/ubuntu/projektid/jenkins/docs/api.md`.

## 2. Sisukord

- [3. Autoriteetsuse piir](#3-autoriteetsuse-piir)
- [4. Kohalik andmemudel](#4-kohalik-andmemudel)
- [5. Töö loomine](#5-töö-loomine)
- [6. Diariseerimistöö ulatus](#6-diariseerimistöö-ulatus)
- [7. Workeri protokoll](#7-workeri-protokoll)
- [8. Vead ja taastamine](#8-vead-ja-taastamine)
- [9. Kasutaja ülevaatus](#9-kasutaja-ülevaatus)
- [10. Migratsioon ja kasutuselevõtt](#10-migratsioon-ja-kasutuselevõtt)

## 3. Autoriteetsuse piir

ORDS on ainus autoriteetne taustatööde järjekord. Töö tohib alata ainult
kehtiva ORDS-i claim'i alusel. ERR-i tabelid `processes` ja `activities`
kirjeldavad äriprotsessi ning selle etappe, kuid ei ole järjekord.
`execution_started_at` on ainult kohaliku etapi tegeliku alguse auditiväli.

Töötlemise ajaloo vaates kuvatakse VTT-ga protsessil automaatne `diarization`
ühe ORDS-toiminguna. VTT-ta meedia korral on `asr` ja `diarization` ühe
saateprotsessi kaks eraldi ORDS-toimingut. Neile järgnevad kohalikud
kasutajaetapid (näiteks osalejate ülevaatus). ORDS-ile eelnenud protsessidel
`background_operations` kirjet ei ole ja nende olemasolev `activities` ajalugu
kuvatakse muutmata.

Rakenduses ei ole kohalikku claim-päringut, `SKIP LOCKED` põhist tööde valikut,
eraldi samaaegsuse loendurit ega ORDS-i tõrke korral kasutatavat varujärjekorda.
Worker töötleb korraga ühte ORDS-i antud tööd.

Nagu TTÜ loengurakenduses, kuvab ERR iga taustatoimingu kohta ühe
autoriteetse ORDS-i oleku. Kohalik `processes.status` jääb äriprotsessi ja
rakenduse sisemise etapi jaoks ning seda ei kuvata ORDS-i toimingu kõrval ega
asemel. Enne MVP3 migratsiooni loodud, ORDS-ita ajaloolised protsessid
säilitavad oma olemasoleva olekukuvamise.

## 4. Kohalik andmemudel

Migratsioon `db/schema/008_mvp3_ords_queue.sql` lisab TTÜ projektiga sama
põhimustriga tabeli `background_operations`. Kirje sisaldab:

- kohalikku `operation_id` ja avalikku UUID-d;
- ERR-i `process_id` seost;
- toiminguliiki, katse numbrit ja eelneva toimingu viidet;
- muutumatut ORDS-i idempotentsusvõtit ning keskset `ords_job_id` väärtust;
- ORDS-i registreerimisvea koodi ja kirjeldust;
- kohaliku adapteri algus-, lõpu-, tulemi- ja veaandmeid;
- tavapäraseid audit- ja soft-delete välju.

Tabel ei dubleeri ORDS-i järjekorra staatust. `ords_job_id` unikaalsus ja
idempotentsusvõti seovad ühe kohaliku toimingu ühe keskse tööga. MVP3 esimene
toiminguliigid on `asr` ja `diarization`.

## 5. Töö loomine

Pärast kasutaja kinnitust loob API alati ühe saate `processes` rea. Olemasoleva
VTT korral avaldab API enne ORDS-i töö registreerimist selle protsessi
`ORIGINAL_VTT` ja `NORMALIZED_VTT` artefaktid ning loob ühe
`background_operations` kirje. Puuduva VTT korral loob API sama protsessi alla
kaks `background_operations` kirjet: ASR ning diariseerimine.

1. salvestab allika ja valitud meedia;
2. loob uue `processes` rea staatusega `DOWNLOADING`;
3. loob esimese `DOWNLOADING` tegevuse ilma `execution_started_at` väärtuseta;
4. avaldab olemasoleva VTT korral protsessi püsivad VTT-artefaktid;
5. loob ühe või kaks `background_operations` rida ja muutumatud
   idempotentsusvõtmed;
6. commit'ib kohaliku tehingu.

Seejärel registreerib API töö või tööd `POST /application/jobs` kaudu. VTT-ta
meedia korral registreeritakse esmalt `asr` töö `previous_job_id = null`
väärtusega. API kasutab vastuseks saadud ORDS-i `job_id` väärtust kohe eraldi
diariseerimistöö registreerimisel `previous_job_id` väärtusena. Mõlemad tööd
on seega registreeritud enne FastAPI päringu lõppu; worker ei registreeri
kunagi järgnevaid töid.

Tavalise VTT-ga diariseerimistöö leping on:

```json
{
  "application_code": "err_video_to_text",
  "job_type_code": "diarization",
  "application_job_id": "<operation_id>",
  "idempotency_key": "err_video_to_text:diarization:<uuid>",
  "previous_job_id": null,
  "parameters": {
    "process_id": 123,
    "media_title": "2026-11-04 — Esimene stuudio",
    "media_published_date": "2026-11-04T00:00:00Z"
  }
}
```

`process_id` kontrollib claim'i sidumist kohaliku kontekstiga.
`media_title` ja `media_published_date` on ainult ORDS-i haldusvaate
informatiivne hetkeseis. Worker ei kasuta neid töö sisendina. Pealkiri peab
alati sisaldama saate tegelikku toimumis- või avaldamiskuupäeva.

Registreerimisvea korral säilitab rakendus sama kohaliku toimingu ja sama
idempotentsusvõtme koos veakoodiga. Tõrge ei anna õigust käivitada tööd
kohalikult.

## 6. Diariseerimistöö ulatus

Olemasoleva VTT korral valmistab API enne taustatöö registreerimist ette
diariseerimise kanonilise sisendi:

1. salvestab ERR-i muutmata VTT `original.vtt` failina ja `ORIGINAL_VTT`
   artefaktina;
2. normaliseerib selle `normalized.vtt` failiks ja `NORMALIZED_VTT`
   artefaktiks.

`diarization` töö täidab seejärel mõlemal sisenditeel sama voogu:

1. leiab valitud meedia ja protsessi aktiivse `NORMALIZED_VTT` artefakti;
2. laadib audio oma tühja `work/operation-<id>/` töökataloogi;
3. teeb audio diariseerimise;
4. liidab diariseerimise normaliseeritud VTT tekstiga;
5. materialiseerib `AUTOMATIC_DRAFT` versiooni ja selle artefaktid;
6. viib protsessi kasutaja osalejate ülevaatuse algolekusse.

Diariseerimine ei kontrolli ega haruta käitumist selle järgi, kas
`NORMALIZED_VTT` pärineb ERR-ist või ASR-ist. Püsiv väljund asub alati
`outputs/process-<id>/`; tühja kataloogi nõue kehtib ainult konkreetse
taustatoimingu ajutisele töökataloogile.

Puuduv VTT ei ole meedia puudumise viga:
URL-i kontroll tagastab leitud meedia `ASR` valikuna ning protsess ja ORDS-i
tööd luuakse alles pärast kasutaja valikut „Transkribeerime ise”. Valik
„Loobume video laadimisest” ei loo protsessi ega järjekorratööd.

Sama saateprotsessi ASR-toiming laadib audio, transkribeerib selle pin'itud TalTechNLP
`verbatim-2604` mudeliga ja salvestab sõnaajatemplitest valdavalt
4–7-sekundilised cue'd. Eelistatakse lausemärki või loomulikku pausi ning
rakendatakse 10-sekundilist ülempiiri. ASR-i toorväljund säilib
`asr_transcript.json` tehnilise artefaktina. ASR avaldab cue'd esmalt
`original.vtt` ja seejärel sama normaliseerimise läbinud `normalized.vtt`
failina, artefaktitüüpidega `ORIGINAL_VTT` ja `NORMALIZED_VTT`. Mõlema VTT
alguses on `SYSTEM_NOTICE`, mis ütleb, et transkriptsioon loodi TalTechNLP
kõnetuvastusmudeliga saate heliribast ja on toimetamata. ASR-toiming ei
diariseeri ega registreeri töid.

Sama saateprotsessi diariseerimistoiming muutub ORDS-is claim'itavaks alles
pärast ASR-i edukat lõppu. See loeb sama protsessi aktiivset
`NORMALIZED_VTT` artefakti, teeb Pyannote'i diariseerimise ning materialiseerib
tavapärase automaatse drafti. Diariseerimisworker ei transkribeeri, ei kasuta
ASR-i tehnilist JSON-i ega registreeri töid.

VTT parser jätab enne diariseerimisega liitmist vahele cue'd, mille tekst on
pärast inline-tag'ide eemaldamist ja tühikute kärpimist tühi. Tühja cue
ajavahemikku ei materialiseerita `transcript.json`-i ega
`TRANSCRIPT_SEGMENTS` tabelisse. `original.vtt` jääb muutmata ning alles
jäävate cue'de lähte-ID-d ja ajavahemikud säilivad; vahele jäetud cue tõttu ei
nummerdata järgnevaid lähte-ID-sid ümber.

## 7. Workeri protokoll

Worker:

1. loob käivitumisel uue `worker_instance_id`, loeb hosti `boot_id` väärtuse
   ja kutsub `/worker/startup`;
2. lahendab võimaliku `active_job` kirje enne uue töö küsimist;
3. küsib jõudeolekus tööd `/worker/claim` kaudu;
4. valideerib `application_job_id`, `parameters.process_id` ja
   `job_type_code` kohaliku `background_operations` kirje vastu;
5. seob vajaduse korral claim'i `job_id` kohaliku toiminguga;
6. märgib kohaliku adapteri ja aktiivse tegevuse tegeliku alguse;
7. saadab `/start`, töö ajal heartbeat'i ning lõpus `/complete`;
8. ei claim'i töötava töö kõrvale teist tööd.

OAuth tokenit hoitakse ainult mälus. Klient küsib uue tokeni enne aegumist,
kordab ühe korra `401` vastuse järel ning teeb piiratud korduskatse võrguvea,
`429` või ajutise 5xx vastuse korral.

## 8. Vead ja taastamine

Kui claim'itud `application_job_id` järgi ei ole aktiivset kohalikku toimingut
või ärikonteksti, ei saadeta `/start` päringut ega muudeta suletud kohalikke
kirjeid. ORDS-i töö lõpetatakse:

```json
{
  "outcome": "INTERRUPTED",
  "exit_code": 0,
  "end_reason": "APPLICATION_OPERATION_NOT_FOUND"
}
```

Puuduv või vale `process_id` lõpeb `FAILED` ja `INVALID_PARAMETERS`; vale
töötüüp lõpeb `FAILED` ja `INVALID_JOB_TYPE`. Kohaliku pipeline'i viga
salvestatakse nii aktiivsele tegevusele kui `background_operations` reale ning
ORDS lõpetatakse `FAILED` tulemusega.

Kui worker taaskäivitub pärast kohaliku töö lõppu, kuid enne ORDS-i
`/complete` kinnitamist, saadetakse kohalikult säilitatud tulemus ORDS-i uuesti.
Kui restart katkestas juba alanud diariseerimise, märgitakse kohalik protsess
katkestatuks ja ORDS lõpetatakse `INTERRUPTED` põhjusega `WORKER_RESTART`;
pooleli jäänud rasket töötlust ei eeldata ohutult jätkatavaks.

Katkestatud (`CANCELLED`) protsessi saab töötlemise ajaloo nupust „Töötle
uuesti” uuesti esitada. `POST /api/v1/jobs/{process_id}/retry` lubab seda ainult
katkestatud protsessile ja ainult juhul, kui samal meedial pole juba aktiivset
protsessi. API lukustab lähteprotsessi kontrolli ajaks ning kasutab selle
salvestatud `source_id`, `media_item_id`, avaldamiskuupäeva ja pealkirja.

Kordusesitamist käsitletakse uue tööna:

1. vana protsess ja selle toimingud jäävad muutmata auditajalukku;
2. luuakse uus `processes` rida, esimene tegevus ja uus
   `background_operations` rida uue idempotentsusvõtmega;
3. olemasoleva VTT korral avaldatakse uuel protsessil VTT sisendartefaktid ja
   registreeritakse uus `diarization` töö; VTT-ta meedia korral registreeritakse
   uus `asr` ning sellest sõltuv `diarization` töö;
4. worker kirjutab tulemused uue protsessi väljundkataloogi ega kasuta vana
   protsessi osalist väljundit.

Kui uue töö ORDS-is registreerimine ebaõnnestub, salvestatakse viga uuele
toimingule ning uus protsess lõpetatakse olekus `CANCELLED`. See ei anna
õigust käivitada tööd kohalikult ega muuta algset katkestatud protsessi.

## 9. Kasutaja ülevaatus

`WAITING_FOR_PARTICIPANTS` ja `IN_REVIEW` on kasutaja juhitud äriprotsessi
olekud, mitte taustatööd. Praegu ei ole kokku lepitud automaatset protsessi,
mis peab kasutaja ülevaatusele järgnema. Finaliseerimise nuppu MVP3 muudatus ei
lisa ega muuda.

Kui ülevaatusele järgnev automaatne töö hiljem otsustatakse, lisatakse selle
jaoks uus `background_operations` rida ja uus ORDS-i töö. Diariseerimise tööd
ei avata uuesti ning kohalikku järjekorda ei looda.

## 10. Migratsioon ja kasutuselevõtt

Kasutuselevõtu järjekord on:

1. luua keskse ORDS-i rakenduse ja töötüübi konfiguratsioon ning eraldi OAuth
   klient rakendusele;
2. lisada serveri `.env` faili ORDS-i baasaadress, kliendi ID ja saladus;
3. rakendada `db/schema/008_mvp3_ords_queue.sql` ERR-i skeemis;
4. ehitada API ja worker uue koodiga;
5. käivitada API ja ORDS-worker ning kontrollida startup/claim ühendust;
6. esitada uus kontrollsaade ja kontrollida kogu töö elutsüklit.

Koodi ei tohi võtta kasutusele enne migratsiooni, sest API sõltub
`background_operations` tabelist. Migratsioon ei loo toiminguid olemasolevate
saadete, varasemate protsesside ega pooleliolevate MVP2 tegevuste jaoks. Neid
ei registreerita ORDS-is tagantjärele.

MVP4 soft delete ei kustuta ORDS-i järjekorrakirjet. `CLAIMED` ja `RUNNING`
tööd ei ole kustutatavad. Kui `QUEUED` või `HELD` töö rakenduse protsess
vahepeal soft delete'itakse, lõpetab worker claim'imisel ORDS-i töö tulemusega
`INTERRUPTED` ja põhjusega `APPLICATION_OPERATION_NOT_FOUND`, käivitamata
pipeline'i. Protsessi rea lukustus workeri `mark_started` ja delete'i vahel
tagab, et juba tegelikult alanud kohalikku tööd ei saa samal ajal kustutada.
