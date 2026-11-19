# MVP4 videoga transkriptsioonivaade

## Nõuded

- Transkriptsiooni olemasolul kuvatakse töö juures nupp „Vaade”.
- Vaade avab TTÜ projektiga sama kujundusmustriga modaali: üleval video, all
  sünkroonitud transkriptsioon ja versioonivalik.
- Avamisel on video nähtav, kuid ei käivitu. Esitus käivitub ainult kasutaja
  Play-nupust või ajamärgi klõpsust.
- Ajamärk otsib video õigesse kohta, käivitab esituse ja taastab teksti
  jälgimise. Kasutaja kerimise järel taastab „Jälgi teksti” automaatse jälgimise.
- Brauser jätab saate viimase vaatamiskoha meelde. Video tuleb otse ERR-i või
  Jupiteri voost; videofaili ei laadita alla ega salvestata.

## Lahendus

- API tagastab protsessi aktiivsed transkriptsiooniversioonid ja valitud versiooni
  ajastatud segmendid.
- Brauser valib vaikimisi viimase versiooni, ehitab segmentidest klõpsatavad
  ajamärgid ning hoiab aktiivset segmenti video `timeupdate` sündmusega kooskõlas.
- Esituskoht on `localStorage`-is protsessi kaupa. Vaate sulgemine peatab voo.
- ERR-i videovoo enda subtiitrirajad on mängijas välja lülitatud, sest tekst
  kuvatakse rakenduse sünkroonitud transkriptsioonina video all.

Olemasolevad ERR-i HLS URL-id jäävad muutmata. Tuntud ERR-i
`dash/{vod|etvsaated}/.../v/manifest.mpd` taasesitus-URL teisendatakse ainult
API väljundis sama meedia HLS-sõsaraks `hls/.../v/master.m3u8`; andmebaasi
kanonilist URL-i ei muudeta.

## Autentimine ja rollid

- Veeb ja `/api/v1` nõuavad Google Identity Services sisselogimist. Sessioon
  on signeeritud, `Secure` ja `SameSite=Lax`; muutvad päringud nõuavad CSRF
  päist.
- Kui sessioon on aegunud, peidab keskne API-päringukiht rakenduse kohe,
  peatab taustapollingu ja suunab brauseri puhtale `/` sisselogimisvaatele.
  Pooleliolev vaade ei tohi 401 vastust veateate või osalise lehena kuvada.
- Esmakordsel sisselogimisel luuakse `app_users` rida rolliga `USER`.
  `ADMIN` määratakse otse andmebaasis.
- `ADMIN` kasutab kogu senist ja lisanduvat funktsionaalsust.
- `USER` näeb ainult aktiivseid töid, millel on sama tingimuse järgi olemas
  „Vaade” ehk aktiivne transkriptsiooniversioon ja aktiivne Markdown-artefakt.
  URL-i sisestust, töötlusajalugu, kordustöötlust, osalejate määramist,
  ülevaatust ega kustutamist talle ei näidata ja API keelab need toimingud.
- `USER` saab avada lisainfo, „Vaade” ja „Tulemused”. Nii vaade kui tulemused
  annavad ainult viimase aktiivse transkriptsiooniversiooni; versioonivalikut
  ei kuvata. Artefakti otselink rakendab sama töö- ja versioonipiirangut.

## Saate soft delete

- `ADMIN` saab aktiivse saate kustutada kinnitava modaali kaudu. Kustutamine
  seab ainult `processes.end_date`; seotud allikaid, meediat, versioone,
  artefakte ega faile füüsiliselt ei kustutata.
- Nupp puudub, kui ORDS-i töö on `CLAIMED` või `RUNNING`, ning API kontrollib
  sama piirangut uuesti. Protsessi rida lukustatakse, et kustutamine ja workeri
  tegelik käivitumine ei saaks võidu joosta.
- `QUEUED` või `HELD` ORDS-i tööd eraldi ei kustutata. Kui worker selleni
  jõuab, ei leia ta enam aktiivset rakenduse protsessi ja lõpetab ORDS-i töö
  tulemusega `INTERRUPTED` / `APPLICATION_OPERATION_NOT_FOUND` ilma pipeline'i
  käivitamata.
