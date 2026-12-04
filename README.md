# tvc-midi-player

MIDI-lejátszó Videoton TV-Computerre. A PC-n futó `midi2tvc.py` a `.mid`
fájlt tömör, képkockánkénti eseménylistává alakítja. A `build.sh` ebből és
a lejátszóból egy betölthető, magától induló `.cas` fájlt készít. Két
lejátszó van:

- **`player_poly.asm` (`--mode poly`): többszólamú.** 3 szólam választható
  hullámformával (négyszög, impulzus, háromszög, fűrész, szinusz, zaj a dobokhoz),
  szoftveres keveréssel a DAC-ként használt hangerőregiszteren.
- **`player.asm` (`--mode arp`, alap, vagy `--mode mono`): egycsatornás.**
  A hardveres hangoszcillátort használja, akkordokat arpeggióval játszik.

```sh
./build.sh dal.mid --mode poly --decay 4    # -> build/dal.cas, többszólamú
./build.sh dal.mid                          # egycsatornás, arpeggio
./build.sh dal.mid --mode mono --decay 3 --transpose -12
```

Kell hozzá: Python 3 (csak a szabványos könyvtár) és
[sjasmplus](https://github.com/z00m128/sjasmplus).

A `build/dal.cas` az [Ep128web](https://github.com/kks2003/Ep128web)
emulátorba húzva (TVC módban) magától betöltődik és elindul. Valódi gépre az
Ep128web „CAS → WAV…” funkciójával készíthető magnós hangfájl. Lejátszás
közben az **ESC** vagy a **SPACE** leállítja a zenét, és visszaadja a vezérlést
a BASIC-nek.

## Webes felület (`web/`)

A `web/index.html` böngészőben végzi el ugyanezt, telepítés nélkül:

- ráhúzott MIDI-fájl, a csatornák listája (sávnév, hangszám, hangterjedelem)
  jelölőnégyzetekkel, a lejátszó módja és a beállítások,
- azonnali újraszámolás, összegzés (hossz, méret, memória a 32k-s gépen),
- **előnézet:** a `web/preview.js` a két lejátszót szimulálja (a poly motort
  mintára pontosan), zongoratekercs-nézettel, amelyen halványan a MIDI,
  színesen a TVC kimenete látszik,
- **kottaszerkesztő** (`web/noteedit.js`, „Kottaszerkesztő…” és „Új dal…”):
  a dal hangjai zongoratekercsen, csatornánként színezve. A hangok kijelölhetők
  (kattintás, Shift, dobozos húzás), mozgathatók, a hosszuk húzható, újak
  rajzolhatók, törölhetők, az erősségük állítható. **Mi szóljon a TVC 3
  szólamán:** egy hang „★ Mindenképp” jelölést kaphat (elsőként kap szólamot,
  a legkevésbé fontosat kiszorítja), „Ha van hely” jelölést (csak a többi után)
  vagy **kihagyható** (nem kerül át a TVC-re). A jelölés a MIDI-ben a 16-os
  vezérlő (General Purpose 1) a hang előtt: 64..127 mindenképp, 1..63 ha van
  hely, 0 normál; a `midi2tvc.py` is így olvassa, mindhárom módban. Halványan látszik, melyik hangot **nem játssza le a
  TVC** (nincs szabad szólam), így eldönthető, mit érdemes kihagyni vagy
  áthelyezni. Csatornánként hangszer és **átültetés** (±félhang, ±oktáv), új
  csatorna, új dal üresből (tempóval), visszavonás, meghallgatás a TVC
  szimulációjával, mentés `.mid`-be. A „Használat a konverterben” után a dal
  Standard MIDI-ként megy a konverterbe (a `midi2tvc.js` `writeMidi`-je: 1-es
  formátum, csatornánként egy sáv), így a forráscsomag és a parancssori
  `midi2tvc.py` is ugyanazt kapja; a web_parity ellenőrzi, hogy a visszaírt
  MIDI-ből bájtra ugyanaz a dal lesz,
- **C64 SID-zene** (`web/sid2midi.js`): a `.sid` (PSID, egyszerűbb RSID) fájl a
  „MIDI / SID megnyitása…” gombbal vagy ráhúzva tölthető be. A fájlban lévő
  6502-es lejátszót egy beépített 6502-emulátor futtatja (init, majd
  képkockánként a play rutin, 50 / 60 Hz vagy a CIA-időzítő szerint); a
  SID-regiszterek írásaiból szólamonként kiolvassa a frekvenciát, a
  hullámformát, a kaput és az ADSR-t (a burkolót közelítve szimulálja), és MIDI
  lesz belőle: a 3 szólam az 1–3. csatornára (a csatorna TVC-hullámformája a
  SID-éből: háromszög, fűrész, négyszög / impulzus a kitöltés szerint), a zajos
  dobok a 10.-re, a vibrato és a csúszás hajlításként (±2 félhang). **A SID
  ADSR-je burkológörbe lesz:** a dalban használt minden ADSR-beállításból egy
  midiplay-formátumú görbe (felfutás, lecsengés exponenciálisan közelítve,
  kitartás, elengedés), a hangok programszáma erre mutat, a Hangszereknél
  „a SID-ből” néven választható (alapból be van kapcsolva, a „Burkológörbék a
  lejátszóban”-nal együtt), a Szerkesztő…-ben átírható. Ilyenkor egy
  kapunyitás egy hang, a szólamon belüli hangmagasság-váltás (arpeggio,
  vibrato, csúszás, az elengedés alatt is) ±24 félhangos hajlítás, így a görbe
  nem indul újra; a dal adata viszont nagyobb (a „nincs” beállítás a régi,
  hangjegyes átalakítás). A MIDI letöltése ilyenkor a görbefájlt is mellé
  teszi (`-adsr.txt`). Választható
  az alsó dal és a hossz (5 mp csend után magától véget ér; ezt kiírja). Az
  RSID-zenék saját megszakításait (a `$0314` / `$FFFE` vektor, a 2. CIA NMI-je)
  közelítve emulálja; ha a zene mintavételezett hangot (digit) játszik a
  hangerő-regiszteren, figyelmeztet, mert az nem alakítható hangjegyekké. A
  megnyitás hibái és figyelmeztetései a forrás alatt jól láthatóan jelennek meg. Az alapértelmezett
  hossz a HVSC Songlengths adatbázisából jön (`web/songlengths.txt`, a
  `tools/songlengths.py` készíti a HVSC `Songlengths.txt`-jéből; a SID régi,
  sidplay2-es MD5-lenyomatával, az újabb `Songlengths.md5`-höz a teljes fájl
  MD5-jével keres); a felületen saját, újabb Songlengths-fájl is betölthető. Utána minden úgy
  megy, mint egy MIDI-nél: előnézet, kottaszerkesztő, `.cas`, forráscsomag (a
  csomagban a kész MIDI van, így a parancssori konverter is ugyanazt adja),
- **rész kijelölése:** a zongoratekercsen húzással, az időmezőkkel vagy az
  „Eleje = itt” / „Vége = itt” gombokkal; csak a kijelölt rész szól és
  kerül a `.cas`-ba, a kimaradó rész a tekercsen sötétebb. A „Teljes” gomb
  (ez az alap) visszaállítja a teljes dalt. „Csend kihagyása”: az első hang
  előtti csend (és a kijelölt rész végén az utolsó hang utáni) kimarad;
  ismétlésnél a dal szünet nélkül folytatódik, ha nincs beállítva szünet,
- lejátszás, „Elölről”, ismétlésnél hurokban; a beállítások változása
  lejátszás közben is hallható,
- `.cas` letöltése (ékezet nélküli fájlnévvel), és **megnyitás az Ep128web-ben**: a program a linkben
  utazik (`#m=gép&f=…`), az emulátor betölti és elindítja,
- **forráscsomag** (`.zip`): a lejátszó assembly forrása (`player_poly.asm`
  vagy `player.asm`, `cas.inc`), a dal adatai (`build/song.bin`,
  `build/title.bin`), az eredeti MIDI, a kész `.cas`, egy `build.sh`, amely
  sjasmplus-szal bájtra ugyanezt a `.cas`-t fordítja újra, és egy README a
  beállításokkal egyenértékű `build.sh` / `midi2tvc.py` parancssorral.

A `web/midi2tvc.js` a Python konverter JavaScript-portja, a kimenete bájtra
azonos (`python3 test/web_parity.py` ellenőrzi 22 beállítással, a tesztdalon
és a DuckTales-en; a forráscsomag `build.sh`-ját és parancssorát, és az
ékezetes cím kódolását is). A lejátszók gépi kódja a `web/players.js`-ben van; a
`player*.asm` módosítása után újra kell generálni:

```sh
python3 tools/export_players.py
```

Helyben a `web/index.html` közvetlenül megnyitható (`file://` is jó). A
`.github/workflows/pages.yml` minden `main`-re kerülő változásnál kiteszi a
`web/` mappát a GitHub Pages-re: https://kks2003.github.io/tvc-midi-player/
(a repó beállításaiban: Settings → Pages → Source: GitHub Actions).

## A konverter (`midi2tvc.py`)

| Kapcsoló | Jelentés |
| --- | --- |
| `--mode poly` | többszólamú lejátszó (lásd lent); `--poly-volume` (alap 9) egy szólam legnagyobb hangereje |
| `--poly-mix clean` (alap) / `soft` | poly: keverés; `clean`: a három szólam összege arányosan 0–15-re, nem vezérel túl; `soft`: hangosabb, a `--poly-knee` (alap 10) fölött lágyan telít |
| `--wave`, `--channel-wave` | poly: hullámforma (`square`, `pulse`, `triangle`, `saw`, `sine`), csatornánként pl. `1=saw,6=sine` |
| `--poly-div N` | poly: a mintaóra osztója, mintavétel = 195312,5 / N Hz (alap 19; nagyobb osztó: több szabad CPU, tompább hang) |
| `--mode arp` (alap) | akkordok arpeggióval: legfeljebb `--max-notes` (2–4, alap 3) hang, a legmagasabbak |
| `--mode mono` | egyszólamú: `--prio high` (alap), `low` vagy `last` (a legutóbb leütött) |
| `--arp-bass` | arp módban a legmélyebb hang (basszus) mindig szól, mellette a legmagasabbak (pl. `--max-notes 2`: dallam + basszus) |
| `--arp-speed N` | arpeggio: N tickenként lép (alap 1, azaz ~50 Hz) |
| `--channels 1,2` | csak ezek a MIDI csatornák (alapból mind) |
| `--drums synth` (alap) | a 10. csatorna szintetizált dobként szól (lásd lent); `pitched`: dallamhangként, `off`: kimarad |
| `--transpose N`, `--tuning 440`, `--speed 1.0` | transzponálás (félhang), hangolás, tempószorzó |
| `--decay N`, `--decay-floor V` | lecsengés: N tickenként eggyel halkul, legfeljebb V-ig |
| `--curve`, `--min-volume`, `--max-volume` | MIDI erősség (velocity × CC7 × CC11) leképezése a 4 bites hangerőre |
| `--loop` | a dal végtelenítve szól |
| `--envelopes NÉV\|FÁJL` | többszólamú mód: hangszer-burkológörbék a midiplay formátumában: `midiplay` (a midiplay 2.4-es készlete), `tvc` (a TVC-s dav2play változat) vagy egy saját `envelope.txt` (lásd lent) |
| `--env-player` | többszólamú mód, `--envelopes`-szal: a burkológörbéket a lejátszó lépteti (`FEAT_ENVPLAY`): a dalban használt hangszerek görbéi táblaként kerülnek a programba, hangonként csak egy indító (`B6`) és egy elengedő (`B7`) parancs; a dal adata kisebb, a hang ugyanaz |
| `--bend` | többszólamú mód: hangmagasság-hajlítás (MIDI pitch bend, a tartomány RPN 0-ból, alap ±2 félhang), vibrato a modulációs kerékről (5,5 Hz, legfeljebb ±50 cent) és a burkológörbék hangmagassága (768 = egy oktáv). A frekvencia tickenként, egész számokkal (centtáblával) számolva, `B3+s lo hi` paranccsal |
| `--fast-irq` | többszólamú mód: a mintakezelő a 0038h-ra kerül (kb. 4% CPU-val kevesebb) |
| `--gain SZÁZALÉK` | globális hangerő (alap: 100; `max` = a legnagyobb, ami még nem torzít). Többszólamú módban a keverőtáblát szorozza; egyszólamúban a hangerőket, 15-ön megállva |
| `--drum-volume SZÁZALÉK` | a szintetizált dob hangereje (alap: 100; a webes felületen 10–150%) |
| `--loop-pause MP` | ismétlésnél ennyi másodperc szünet a dal vége után (a webes felületen 1–9 mp; alap: 0 = szünet nélkül folytatódik) |
| `--background` | egycsatornás lejátszó: háttérben szól, a BASIC közben fut (lásd lent) |
| `--from MP`, `--to MP` | csak a dal egy része (másodperc az eredeti MIDI idejében, a `--speed` előtt); a belelógó hangok a határon kezdődnek / végződnek |
| `--trim` | az első hang előtti csend kimarad (a `--to`-val kijelölt rész végén az utolsó hang utáni is) |
| `--compress auto\|on\|off` | önkicsomagoló `.cas` (auTVC; a `build.sh` végzi, `node` kell): `auto` = ha a program 42 155 bájtnál hosszabb (ennél hosszabbat a TVC közvetlenül nem tölt be), `on` = mindig (rövidebb betöltés), `off` = soha |
| `--title` | a betöltés után kiírt cím (alapból a fájlnév); a magyar ékezetes betűk a TVC kódjaival (Á..Ű = `80h..88h`, á..ű = `90h..98h`), legfeljebb 32 karakter |

A kimeneti fájl neve ékezet nélküli (`Árvíztűrő.mid` → `build/Arvizturo.cas`).

A konverter kezeli a tempóváltásokat, a kitartó pedált (CC64), a CC7/CC11
hangerőt és az „all notes off” üzeneteket. A nagyon rövid hangok is legalább
egy tick hosszúak. A 47,7 Hz alatti hangok (MIDI 30 alatt) egy oktávval
feljebb szólnak.

### Dob

A 10. csatorna (GM dob) hangjai szintetizált dobokká alakulnak:

| Dob | GM hangjegyek | Egycsatornás lejátszó | Többszólamú lejátszó |
| --- | --- | --- | --- |
| lábdob | 35, 36 | csúszó hang 160 → 60 Hz, zajkattanás | csúszó négyszög 147 → 45 Hz |
| pergő | 38, 40 | hang + zaj | zaj |
| perem (rimshot) | 37 | magas hang + zaj | rövid zaj |
| taps | 39 | zaj, háromszor | zaj |
| zárt cin, pedál cin | 42, 44 | rövid zaj | rövid zaj |
| nyitott cin, csörgő | 46, 54 | hosszabb, halkuló zaj | hosszabb, halkuló zaj |
| crash, kínai, splash | 49, 52, 55, 57 | hosszú zaj | hosszú zaj |
| ride | 51, 53, 59 | halk zaj | halk zaj |
| mély tam | 41, 43 | csúszó hang 190 → 95 Hz | csúszó négyszög |
| közép tam | 45, 47 | csúszó hang 260 → 140 Hz | csúszó négyszög |
| magas tam | 48, 50 | csúszó hang 350 → 190 Hz | csúszó négyszög |
| kolomp | 56 | 800 Hz-es hang | 784 Hz-es négyszög |
| minden más 27–87 között (pl. bongó, konga, triangulum) | | zárt cin | zárt cin |

A 27 alatti és 87 fölötti hangok kimaradnak. Ha egy tickre több dob esik,
a fontosabb szól (lábdob > pergő > taps > crash > tamok > nyitott cin >
ride > kolomp > perem > zárt cin). A dobütés erőssége halkítja a dobot.

- **Egycsatornás lejátszó:** egy dobütés 1–6 tickre átveszi az egyetlen
  hangcsatornát. Közben a dallam állapota tovább halad (arpeggio, lecsengés,
  új hangok), és a dob után a dallam éppen aktuális hangja szól tovább. A
  zajhoz a lejátszó a megszakításban a `05h` b4 = 0 állással DAC-ra
  kapcsolja a hangerőregisztert, és egy 16 bites LFSR-ből ~40 kHz-cel írja
  (tickenként legfeljebb ~10 ms). A dobkészlet: `DRUM_KIT`.
- **Többszólamú lejátszó:** a dob a három szólam egyikét kapja néhány
  tickre (szabadot, vagy a középső hangét), a zaj hullámtáblával. A
  dobkészlet: `POLY_KIT`.
- Mindkét dobkészlet a dallal együtt kerül a gépre, így a lejátszó
  újrafordítása nélkül hangolható. A GM hangok hozzárendelése: `GM_DRUMS`.

## Hardver

- 12 bites PITCH: alsó 8 bit a `04h`, felső 4 bit a `05h` b0–b3 bitjein.
  A frekvencia `f = 195312,5 / (4096 − PITCH)` Hz. A PITCH-táblát a konverter
  számolja (`round(4096 − 195312,5 / f)`), és a dallal együtt kerül a gépre.
- `05h` b4: **1 = az oszcillátor négyszögjele megy a hangerő-szabályzóra,
  0 = állandó „1” szint**, ekkor a `06h` amplitúdóregiszter 4 bites DAC-ként
  működik. A források itt ellentmondanak egymásnak. Ludányi László „A TV-Computer ROM
  programja” című könyve és a ROM kódja (`FA95h`: `AND EFh`, „hangjel tiltás”) ezt mondja, az ep128emu
  `tvc64vm.cpp` is így emulálja, és a lenti emulátoros teszt is ezt igazolja.
  Valódi gépen még ki kell próbálni. A `05h` b5 a hang-IT-t engedélyezi
  (a lejátszó tiltja), a b6/b7 a magnómotorokat vezérli (ezeket megőrzi).
- Hangerő: `06h` b2–b5. A b0–b1 (videómód) és a b7 (nyomtató) változatlan
  marad. A lejátszó minden íráskor frissíti a ROM `0B12h` / `0B13h` tükrét is.

## Moduláris lejátszók (`build/features.inc`)

A lejátszók kapcsolható részei `IF FEAT_…` blokkok; a `.cas`-ba csak az
kerül, amit a dal használ. A konverter a dalból dönti el, és a
`build/features.inc`-be írja (a `build.sh` ezzel fordít):

| lejátszó | rész | mikor kell |
| --- | --- | --- |
| többszólamú | `FEAT_DRUMS` | ha szól szintetizált dob (csúszás, `B8` esemény) |
| többszólamú | `FEAT_WAVE_PULSE`, `_TRI`, `_SAW`, `_NOISE`, `_SINE` | ha a dal használja az adott hullámformát (a négyszög mindig) |
| többszólamú | `FEAT_IRQ0038` | `--fast-irq`: a mintakezelő a 0038h-n (−10 ciklus mintánként; a 0038h–0088h területet a lejátszás alatt használja, a végén visszaállítja) |
| többszólamú | `FEAT_FASTMIX` | `--poly-mix fast`: keverőtábla nélkül (a szólamtáblákban már a kimenet van, a kezelő csak összead: −11 ciklus mintánként; szólamonként 6 hangerőszint) |
| többszólamú | `FEAT_WAVE_PULSE12` | ha a dal használja a keskeny (12,5%-os) impulzust (`--wave pulse12`) |
| többszólamú | `FEAT_DECAY` | ha van lecsengés (`--decay`) vagy dob |
| többszólamú | `FEAT_WAVECHG` | ha több hullámforma-hely van (`BB` esemény) |
| többszólamú | `FEAT_LOOP` | `--loop` |
| többszólamú | `FEAT_ENVPLAY` | `--env-player`: burkológörbe-léptető és a használt hangszerek görbéi (a dal végén, a fejléc `+14` szava mutat rá) |
| többszólamú | `FEAT_SHOWOUT` | induláskor kiírja, min szól: „Lejátszás: beépített hang”, vagy a kártya és a bővítőhely (pl. „SN76489, 2. hely”); a ROM `ED_CHOUT` rutinjával (`RST 30h`, 21h); `--quiet` kikapcsolja |
| többszólamú | `FEAT_PITCH` | `--bend`, ha a dalban van hajlítás, vibrato vagy burkológörbe-hangmagasság (`B3+s lo hi` parancs) |
| többszólamú | `FEAT_CARDS`, `FEAT_SN`, `FEAT_SID`, `FEAT_SAA`, `FEAT_OPL` | `--cards sn,sid,saa,opl`: hangkártya-felismerés és a kiválasztott chipek meghajtói (`chips.inc`) |
| egycsatornás | `FEAT_DRUMS` | ha van dobkészlet |
| egycsatornás | `FEAT_BG` | `--background` |

A webes felület ugyanígy, a böngészőben fordít: a `build.sh`-éval azonos
sjasmplus (v1.24.0, BSD licenc) WebAssemblyre fordítva (`web/sjasmplus/`,
`web/assembler.js`; újraépítés Emscriptennel:
`tools/build_sjasmplus_wasm.sh`). Egy fordítás néhány ms, és bájtra ugyanazt
adja, mint a `build.sh`. Ha a fordító nem tölthető be, az előre fordított,
minden részt tartalmazó lejátszó (`players.js`) a tartalék. A felület kiírja,
mi került a lejátszóba és mekkora.

## A többszólamú lejátszó (`player_poly.asm`)

- A `05h` b4 = 0 állással a hangoszcillátor nem szól, a `06h`
  amplitúdóregiszter 4 bites DAC. A hangszámláló közben **mintaóraként**
  jár: a hang-IT (`05h` b5) minden mintánál megszakítást kér,
  `195312,5 / osztó` Hz-cel (`--poly-div`, alap 19 = 10 280 Hz).
- **A mintamegszakítás** 253 ciklus (a belépéssel együtt, emulátorban
  mérve):
  - **3 szólam:** 16 bites fázisakkumulátor (IX, IY, HL'), a fázisnövekmény
    önmódosító operandus.
  - **Hullámtáblák:** szólamonként egy 256 bájtos tábla, a fázis felső
    bájtjával címezve. A tábla a hullámformát és a hangerőt is tartalmazza
    (hullámforma × 8 hangerőszint). A táblákat a lejátszó induláskor
    számolja ki a program utáni szabad memóriába, csak a dalban használt
    hullámformákhoz (hullámformánként 2 KB).
  - **Keverés:** a három érték összegét (0–45) egy 64 bájtos keverőtábla
    képezi le 0–15-re. A tábla a dallal jön. Alapból (`--poly-mix clean`) a
    három szólam teljes összegét (3 × a szólam legnagyobb hangereje)
    arányosan képezi le, így nem vezérel túl: a DuckTales-ben csak a minták
    0,4%-a telít, a dobok csúcsain. A `soft` keverés kb. 1,6 dB-lel
    hangosabb, de a térd fölött összenyom: a DuckTales mintáinak 38%-a
    esik oda, és szinuszos akkordon az akkordon kívüli energia 2,4% helyett
    6,3% (hallható torzítás).
- **Hullámformák:** négyszög, 25%-os impulzus, háromszög, fűrész, szinusz
  (`--wave`, csatornánként `--channel-wave 1=saw,6=sine`), és zaj a dobokhoz.
  A szinuszt a lejátszó egy 64 bájtos negyed-szinusz táblából tükrözéssel
  számolja; a felvételben a 3. felhang a négyszögnél 0,36, szinusznál 0,02.
- **Regiszterek:** a lejátszó az IX, IY és az árnyékregisztereket használja,
  ezeket belépéskor elmenti, kilépéskor visszaállítja (a BASIC a sajátjainak
  használja őket; USR-ből csak HL, BC, DE, AF, DE', AF' szabad).
- **Tick:** a megszakítás számolja a mintákat, és ~50 Hz-enként a zenét is
  feldolgozza (ESC/SPACE, események, lecsengés, hangcsúszás). Ez
  engedélyezett megszakítással fut, tehát közben a minták tovább mennek: a
  hang nem áll meg, a tempó és a hangmagasság a hardver órájából jön (a
  teszt 1 centen belül méri).
- **Szólamkiosztás:** minden tickben a legmagasabb hang (dallam), a
  legmélyebb (basszus), majd a következő legmagasabb kap szólamot. A
  folytatódó hangok a helyükön maradnak.
- **Dob:** minden dob egy szólamot kap néhány tickre (szabadot, vagy a
  középső, nem dallam és nem basszus hangét). A lábdob, a tamok és a kolomp
  lefelé csúszó négyszög, a pergő, a cinek, a crash és a taps a zaj
  hullámtáblán szól. A dobkészlet: `POLY_KIT` a `midi2tvc.py`-ban.
- **CPU:** a keverés az alap mintavételnél a gép idejének 83%-át viszi el,
  osztó 23-nál (8 492 Hz) 69%-át, 28-nál (6 975 Hz) 56%-át. A maradék a
  főprogramé: a `.cas`-ban ez csak a dal végét várja, de egy gépi kódú
  program ennyi idővel futhat mellette. Lejátszás közben a ROM
  megszakításkezelője nem fut (a `0038h`-n a mintamegszakítás van, a
  kurzor-IT tiltva), a végén minden visszaáll.
- **Méret:** a lejátszó kb. 1,1 KB, az 58 s-os, 8 sávos DuckTales a dallal
  együtt 5,4 KB, futás közben ehhez jön 4,3 KB hullámtábla.

Az alapötlet (a hang-IT mint mintaóra, hullámtáblák, a zene feldolgozása a
megszakításból, engedélyezett megszakítással) Szalontai Béla „Többcsatornás
hanggeneráló programcsomag”-jából való (MIT licenc). Az első változat
megszakítás nélküli, számolt idejű hurokban kevert: ott tick közben megállt
a hang, a hangmagasságot kalibrálni kellett, és a teljes CPU-t elvitte.

### Hangszer-burkológörbék (`--envelopes`)

A többszólamú módban a hangok hangszerenként (a MIDI programváltás szerint)
kaphatnak burkológörbét: felfutás, lecsengés, kitartás és elengedés. A
formátum és a működés Varga István
[midiplay](https://github.com/istvan-v/midiplay) programjából való (GPL 2
vagy későbbi); a két mellékelt készlet az `envelopes/` könyvtárban van:

- `midiplay-2.4.txt`: a midiplay repó `envelope/envelope-2.4.txt` fájlja,
- `tvc-dav2play.txt`: a midiplay TVC-s változatához (`dav2play_digi`)
  használt készlet.

Egy hangszer leírása:

```
6 P D, 33 {               # programszámok, jelzők (D: elengedés után végigfut)
   0, 58, 58, 1464, 16;   # hossz (1/50 s), bal, jobb hangerő (0..63), hangmagasság, torzítás
   4, 39, 39, 1464, 16;   # 4 képkocka alatt lineárisan 39-ig
R 50, *107, *107, 1464, 16;   # R: ismétlés vége / elengedés; *n: szorzás n/128-cal
}
```

`L` = ismétlés eleje (a hang lenyomva tartása alatt `L` és `R` között
ismétlődik), `S` = egy képkockán kitart. A görbét a konverter a midiplay
`midiconv` fordítójával bájtra azonosan számolja (ellenőrizve az eredeti C++
forrással), a lejátszást a `daveplay` szerint követi. A TVC-n a bal és jobb
hangerő nagyobbika számít, a torzítás nincs (a dobok, negatív számok
helyett a saját dobkészlet szól). A hangmagasság-változás a `--bend`-del
szól, két kivétellel: a torzítást használó hangszereknél a hangmagasság a DAVE
torzításának kiegyenlítése (pl. +768 vagy +1464 a torzított szakaszokon), ez
elmarad; és ha a kitartott (`L`…`R`) rész átlagos hangmagassága egy félhangon
belül eltér a nullától (a midiplay kórus-hangszerei, pl. 88 és 89, két
ellentétesen elhangolt rétegben szólnak, a TVC-n csak egy), a görbe az átlagra
igazodik, így nem hamis, a vibrato megmarad. Ahol a
fájl egy programot nem ír le, ott a megszokott lecsengés marad.

**A görbék a lejátszóban (`--env-player`, választható):** alapból a konverter
számolja ki a görbéket, és tickenként hangerő-parancsokat ír a dalba (a
lejátszóba nem kerül semmi, de a dal nagy). A `--env-player`-rel a dalban
használt hangszerek görbéi táblaként kerülnek a programba, és a lejátszó
lépteti őket (a midiplay `daveplay`-ével azonos módon, mint a konverter):
hangonként csak `B6 sv n e` (szólam, hangerő, hangjegy, görbe) és az
elengedéskor `B7 s`. A hang ugyanaz (az előnézetben mintára azonos, lecsengés
nélkül; az emulátoros teszt lejátszás közben a szólamok hangerejét veti össze
az előnézettel). A Fear of the Dark tvc-görbékkel 49,3 helyett 35,8 KB, a
DuckTales 3-as lecsengéssel 6,9 helyett 4,7 KB. Ha egy hang nem az elején kap
szólamot, a régi módon szól.

**Szerkesztő a webes felületen** (Hangszerek → „Szerkesztő…”): a készlet
hangszer-blokkokra bontva szerkeszthető (programszámok, szakaszok, L/R/S
jelek), a görbe rajzon látszik a billentyű elengedésével együtt, és egérrel
vagy ujjal is szerkeszthető (a pontok húzhatók, dupla kattintás: új pont /
törlés, az elengedés vonala is húzható), és a TVC
többszólamú lejátszójának szimulációjával meghallgatható. Kiindulhat a két
mellékelt készletből, egy saját fájlból vagy üresből; menthető `.txt`-be
(ugyanebben a formátumban, a parancssori konverter is olvassa), és a
„Használat a konverterben” gombbal azonnal kipróbálható a dalon. Ha
dal van betöltve, a lista alapból csak a dalban szereplő hangszereket mutatja
(hangszám, csatornák); a görbe nélküliek egy kattintással felvehetők, a
közös görbéről egy hangszer leválasztható, és a meghallgatás a hangszer
jellemző hangmagasságán szól. A szerkesztés a böngészőben megmarad
(`localStorage`).

A hangerőváltásokat a konverter tickenként a meglévő hangindító paranccsal
küldi (a fázis nem ugrik), a lejátszó változatlan. Az elengedés utáni
lecsengéshez a hang tovább foglalja a szólamot, de csak akkor, ha az új
hangoknak nem kell. A dal adata így nagyobb: a DuckTales 4,2 helyett 4,9–6,7
KB (a beállításoktól függően).

### Hangkártyák (`--cards`, `chips.inc`)

A többszólamú lejátszóba hangkártya-meghajtók is kerülhetnek. Indításkor a
program a bővítőhelyek RAM-területén (`0040h + 30h·hely`) megkeresi a kártya
nevét; ha talál ilyet, a dal a kártyán szól, különben a beépített hangon. A
kártyán ugyanazok az események és szólamállapotok futnak (hangerő,
lecsengés, csúszás, hajlítás, burkológörbék), csak a mintánkénti DAC-keverés
helyett tickenként a chip regisztereibe kerül a három szólam: a processzor
szinte szabad. A zaj-hullámformájú szólam (dobok) a chip zajcsatornáján
szól.

| kártya | név a slot területén | chip, port |
| --- | --- | --- |
| GameCard | `JOY+SN` | SN76489 a hely `+0` portján |
| Multichip Soundcard | `SndMx` | SN76489 `+0`, SAA1099 `+2` adat / `+3` cím, YM3812 (OPL2) `+4` regiszter / `+5` adat |
| TVC256k++ | `256k++` | vSID: a kártya `E0h+n` regiszterei, `+0` sorszám, `+1` érték |

A `--cards` lista: `sn` (SN76489), `sid` (vSID), `saa` (SAA1099), `opl`
(OPL2). Ha több is szólhatna, a sorrend: vSID, OPL2, SAA1099, SN76489.

Az SN76489 órajele 3 579 545 Hz, az osztó `N = órajel / (32 f)`, a
lejátszó tickenként 24/16 bites osztással számolja a fázisnövekményből; a
hangerő 2 dB-es csillapítás. A vSID (985 337 Hz) frekvenciája
`F · sid_k / 65536`, a hangerő a kitartási szint (ha nő, a kapu újraindul). Az
SAA1099 (8 MHz) `f = 15625 · 2^okt / (511 − N)`: a lejátszó úgy választja
az oktávot, hogy az osztó a legpontosabb legyen; a zaj a 0. zajgenerátor. Az
OPL2 (`f = Fnum · 49716 / 2^(20−blokk)`) a 0–2. FM-csatornát használja: a
hangszín a hullámformából jön (négyszög: 1:2 arányú moduláció, páratlan
felharmonikusok; fűrész: 1:1 visszacsatolással; háromszög, szinusz: majdnem
tiszta szinusz), a hangerő a vivő csillapítása. A webes előnézet a kártya hangját is tudja
(„Az előnézet a kártya hangjával”). Az emulátoros teszt GameCarddal,
Multichip kártyával (SN76489, SAA1099, OPL2), TVC256k++ kártyával és kártya
nélkül is lefut (hangmagasság, a kártya portjai, a végén a BASIC) (`CARDS=hely:kártya` a
harnessben).

### Nagy dalok és tömörítés (`--compress`, `FEAT_BIGMEM`)

A BASIC program a `19EFh`-tól legfeljebb a `C000h` alatti részig érhet
(fölötte a rendszer-ROM van), és a TVC közvetlenül legfeljebb 42 155 bájtos
programot tölt be. Nagyobb dalhoz:

- **Tömörítés:** a `build.sh` (és a webes felület) 42 155 bájt fölött
  önkicsomagoló `.cas`-t készít az auTVC-vel (`tools/autvc.js`,
  `web/autvc-core.js`): betöltés után a program a teljes 64 KB RAM-ba
  kicsomagolja magát, és ugyanúgy indul. `--compress on`-nal kisebb dalnál is
  kérhető (rövidebb betöltés), `--compress off`-fal kikapcsolható.
- **Az U3 RAM (`FEAT_BIGMEM`, automatikus):** ha a dal a hullámtáblákkal
  nem fér el a BASIC területén, a többszólamú lejátszó a lejátszás alatt a
  `C000h–FFFFh`-ra a ROM helyett az U3 RAM-ot kapcsolja (a lejátszás alatt
  a ROM nem kell: a megszakítást a saját kezelője viszi), a végén a `P_SAVE`
  (`0003h`) szerinti lapozás visszaáll. Csak 64k-s gépen szól.
- **A BASIC verme:** a `HIMEM` (`BFFFh`) alatti `BE00h–BFFFh` a futó BASIC
  verme, ezért a `.cas`-ban a dal ezt átugorja (kitöltés), a lejátszó
  induláskor a terület tartalmát az U3 tetejére (`FE00h`) menti, saját vermet
  használ, és a dal második felét a lyukhoz húzza (így a dal újra folytonos);
  a végén a vermet visszamásolja.

Így a dal a táblákkal együtt kb. `FD00h`-ig, azaz kb. 55 KB-ig érhet (egy
hullámformával). Az egycsatornás lejátszó a ROM megszakításkezelőjét
használja, ezért ott marad a 42 155 bájtos határ. Az emulátoros teszt egy
16 perces, 54 KB-os dallal ellenőrzi (a lyuk és a `C000h` körül a dal
folytonos, szól, ESC után a lapozás és a BASIC rendben).

## Az egycsatornás lejátszó (`player.asm`)

- A `.cas` egy kétsoros BASIC programot tartalmaz (`1 PRINT "cím"`,
  `2 X=USR(cím)`), amely mögött ott van a gépi kód és a dal. Mivel a
  programfejlécben be van állítva az autorun (FFh), a `LOAD` után magától
  elindul. A BASIC a záró `00` után kezdi a szimbólumtáblát, ezért a gépi kód
  előtt 64 bájt üresen marad.
- Időzítés: a ROM kurzor-IT-je, képkockánként egyszer (~49,7 Hz). A `0038h`
  RAM-beli belépési pontja `PUSH AF / LD A,70h / OUT (02h),A / JP C405h` (BASIC 2.2; az 1.2-es ROM-listában C412h); a
  lejátszó a `JP` célját (`003Eh`) írja át a saját kezelőjére. Így az a ROM
  lapozása (U0 U1 U2 SYS) után fut, akkor is, ha a megszakított program
  éppen a videó-RAM-ot lapozta be. A kezelő a `59h` port b4 bitjét nézi,
  lejátszik egy ticket, majd a ROM-kezelőre ugrik (az törli az IT-t a
  `07h`-val, olvassa a billentyűzetet, növeli a TIME-ot). Leálláskor az
  eredeti cím visszakerül.
- Memória: a program `19EFh`-tól kezdődik, a lejátszó kódja kb. 1,2 KB
  (ebből kb. 0,5 KB a háttér-mód betöltője), utána jön a dal, a végén a
  relokációs tábla (212 bájt). A konverter 20 000 bájt fölött figyelmeztet (a
  32k-s gépen kb. eddig biztos a hely).

### Előtér és háttér

Belépési pontok (BASIC: `X=USR(cím)`):

| Cím | Mit csinál |
| --- | --- |
| `6759` | a dal fejléce szerint (`--background`) előtérben vagy háttérben; az autorun ezt hívja |
| `6762` | előtérben: a dal végéig vagy ESC/SPACE-ig, utána visszatér |
| `6765` | háttérben: azonnal visszatér, a zene szól |

- **Előtérben** a főprogram `HALT`-tal vár, és az ESC/SPACE gombot
  közvetlenül a billentyűzetmátrixból olvassa (7. sor, `03h`/`58h`).
- **Háttérben:**
  - A lejátszó a megszakításos részét és a dalt a memória tetejére
    másolja. Ehhez a `HIMEM`-et (`0B19h`) lejjebb teszi, ugyanúgy, mint a
    ROM `HI-MEM-SET` rutinja (`C4B7h`). A BASIC a vermét és a változóit a
    `HIMEM` alá teszi, így a zene alatt új programot lehet begépelni,
    futtatni vagy betölteni.
  - A másolatot a relokációs tábla szerint javítja (sjasmplus
    `RELOCATE_START`/`RELOCATE_TABLE`). A ROM USRTAB-jába beírja:
    **`EXT 0`** leállítja, **`EXT 1`** elölről indítja.
  - A futó BASIC verme miatt 512 bájtot üresen hagy a blokk fölött.
  - Ha újra elindítod, és az új dal elfér a régi helyén, oda kerül; ha
    nincs elég hely (32k-s gép, hosszú dal), előtérben szól.
  - A program közben ne használja a `SOUND`-ot, és ne tiltsa le a
    megszakításokat.

Például egy `--background` kapcsolóval készült `zene.cas`-szal:

```basic
LOAD "zene"            a betöltés után a zene magától indul a háttérben
NEW                    a zene szól tovább, a BASIC területe üres
10 PRINT "SZOL A ZENE"
20 FOR I=1 TO 3000 : NEXT I
30 EXT 0
RUN                    a program fut, a zene szól, a 30. sor leállítja
EXT 1                  elölről indítja
```

A `6762`/`6765` belépési pont csak addig hívható, amíg a betöltött program
(a két BASIC sor és mögötte a lejátszó) érintetlen, tehát közvetlenül a
`LOAD` után. Új sorok begépelése vagy `NEW` után már csak az `EXT 0` /
`EXT 1` használható: ezek a lefoglalt blokkba mutatnak.

A lejátszó által elvett idő (emulátorban, a valódi ROM-mal mérve, a 58 s-os
DuckTales egycsatornás változatain, képkockánként 62 802 ciklusból):

| | Átlag | Legrosszabb képkocka |
| --- | --- | --- |
| a lejátszó | 2 400–2 600 ciklus (3,8–4,2%) | ~24 100 ciklus (38%, a dobok zajlökete) |
| a ROM megszakításkezelője (zene nélkül is fut) | 4 935 ciklus (7,9%) | 5 398 ciklus (8,6%) |

A többszólamú lejátszó a CPU 56–93%-át használja (a mintavételtől függően),
és a ROM megszakításkezelője közben nem fut, ezért BASIC nem futhat
mellette; gépi kódú program a maradék időben igen.

Az adatformátum leírása a `player.asm` elején található.

## Tesztelés az emulátorban

A `test/emu_test.py` az Ep128web emulátormagját (ep128emu, változatlan C++
forrás) natívan lefordítja, és a valódi TVC ROM-mal futtatja a lejátszót:

```sh
python3 test/emu_test.py --ep128web ../Ep128web --roms ep128emu_roms-2.0.11.bin
```

Lépései: tesztdal (`test/make_test_mid.py`: C-dúr skála, tempóváltás, akkordok
basszussal és dobritmus), majd `build.sh`. Ezután a `.cas` a FILE: eszközre
kerül (`/files`), a TVC 64k / BASIC 1.2 bootol (`--machine`, mint az
Ep128web alapgépe), és a teszt beírja:
`load "teszt"`. Közben rögzíti a hangkimenetet (WAV) és a `04h`–`06h`
portírásokat. Végül ellenőrzi:

- a skála hangjainak sorrendjét és a PITCH-értékeket,
- a hangkezdetek időzítését a tempótérkép szerint (±1 tick),
- az arpeggiót (tickenként váltakozó hangok),
- a dobot: a lábdob hangját, a zajlöketeket (DAC-mód) és a zajt a
  felvételben, valamint azt, hogy a dallam a dob közben is halad,
- a felvett hang frekvenciáját (C4: 261,45 Hz, a számított érték 261,46 Hz),
- a dal végi és az ESC utáni csendet,
- az IT-belépő visszaállítását,
- a többszólamú motort: a hangmagasságot (±5 cent; a mért eltérés 0,4 cent), az időzítést, hogy egy
  akkord három hangja egyszerre szól (spektrumból), a csendet a dal végén és
  az ESC-et,
- a háttér-módot: a zene alatt a BASIC végrehajt egy `POKE`-ot, a zene
  végig szól, az `EXT 0` leállítja, az `EXT 1` újraindítja, a `HIMEM`
  lejjebb kerül, és az EXT-címek a lefoglalt blokkba mutatnak,
- a képernyőn, hogy a lejátszás után a BASIC `ok`-kal folytatja, nem
  hibaüzenettel,
- `--all-machines` kapcsolóval a másik két gépen (TVC 64k+ / BASIC 2.2 és
  TVC 32k / BASIC 1.2) is mindkét lejátszót (a polyt szinusszal), és a
  32k-s gépen a háttér-módot. Ez kb. kétszer annyi idő, ezért alapból
  kimarad.

Kell hozzá g++, gcc, sjasmplus, az Ep128web (az `ep128emu` almodullal), az
ep128emu ROM-csomagja, és írási jog a `/files` könyvtárba, mert az Ep128web
FILE: eszköze ott keresi a fájlokat.

## Tervek

A tervezett bővítések (moduláris, választható funkciók; mintavételezett
dobok; pitch bend; hangkártyák: Multichip, 256k++ vSID, GameCard): [`TODO.md`](TODO.md).

## Köszönet

Akiktől ötletet és tudást vettünk át:

- **Szalontai Béla** (Fast & Force): „Többcsatornás hanggeneráló
  programcsomag” (MIT licenc).
  A többszólamú lejátszó alapötletei innen vannak: a hangszámláló mint
  mintaóra, a hullámtáblák, a zene feldolgozása a megszakításból,
  engedélyezett megszakítással.
- **Ludányi László**: „A TV-Computer ROM programja” (1988) és **Kaszanyiczki
  László**: „A Videoton TV-Computer ROM listája”: a ROM
  megszakításkezelője, a `HIMEM` és a `HI-MEM-SET`, az USRTAB, a BASIC
  tokenek és a programfájl formátuma.
- **Benedek Antal, Monok Zoltán**: „TV-Computer Hardware” (1988): a
  hanggenerátor, a portok és a megszakítások.
- **Varga István**: [ep128emu](https://github.com/istvan-v/ep128emu), az
  [Ep128web](https://github.com/kks2003/Ep128web) emulátormagja: a
  hanggenerátor pontos működése (a `05h` b4 bit), és ezen futnak a tesztek;
  valamint a [midiplay](https://github.com/istvan-v/midiplay) (GPL 2 vagy
  későbbi): a hangszer-burkológörbék formátuma, működése és a két mellékelt
  készlet (`envelopes/`).
- **High Voltage SID Collection (HVSC)**: a dalok hossza (`web/songlengths.txt`
  a HVSC `DOCUMENTS/Songlengths.txt`-jéből) a SID-átalakításhoz.
- **Márta Krisztián (Murphy)**: auTVC 2.0, önkicsomagoló TVC programok; a
  `web/autvc-core.js` ennek böngészős változata (aPLib-formátum: Jørgen
  Ibsen, apultra: Emmanuel Marty), a nagy dalok tömörítése ezzel készül.

## Licenc

Copyright (C) 2026 kks2003 és a közreműködők.

A tvc-midi-player szabad szoftver: terjeszthető és módosítható a Free
Software Foundation által kiadott **GNU General Public License 2. vagy
(választás szerint) bármely későbbi változata** szerint (a szöveg:
[`COPYING`](COPYING)). A programot a hasznosság reményében adjuk közre, de
mindenféle garancia nélkül.

Az `envelopes/` fájljai és a burkológörbe-kezelés Varga István midiplay
programjából valók (GPL 2 vagy későbbi). Az elkészült `.cas` fájlok a
felhasználóéi; a bennük lévő lejátszókód ugyanezen licenc alatt szabadon
továbbadható.
