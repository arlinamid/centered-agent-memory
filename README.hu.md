<div align="center">

<img src="docs/cam.svg" width="56" height="56" alt="cam">

# centered-agent-memory

[![version](https://img.shields.io/badge/cam-v0.10.9-8B7355?style=flat&labelColor=2a2622)](CHANGELOG.md)
[![CI](https://github.com/arlinamid/centered-agent-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/arlinamid/centered-agent-memory/actions/workflows/ci.yml)
[![node](https://img.shields.io/badge/node-%3E%3D24-8B7355?style=flat&labelColor=2a2622)](https://github.com/arlinamid/centered-agent-memory/blob/main/README.hu.md#telep%C3%ADt%C3%A9s)

Egy index a gép minden AI kódoló eszközéről — Claude Code, Claude Desktop / Cowork, Codex, Cursor, Gemini CLI, Antigravity, Devin — projektenként. CLI és MCP, hogy bármelyik ágens megnézhesse, mit csináltak a többiek.

[English](README.md) · [docs](docs/install.hu.md) · [English docs](docs/install.md)

<img src="docs/cam-rule.svg" width="220" height="12" alt="">

</div>

```
$ cam dossier demo

# demo  (D:/work/demo)

47 session · 1820 turn · 6 subagent thread(s)

## Tools
  cursor             22 session    980 turn  2026-03-02 → 2026-08-28
  claude_code        14 session    610 turn  2026-04-11 → 2026-08-27
  codex              11 session    230 turn  2026-05-01 → 2026-08-20

## Attribution
  strong:38  medium:7  none:2

## Recent topics
  2026-08-28  cursor         Docker port 80
  2026-08-27  claude_code    recall ranking

$ cam recall "docker port"

2026-06-07 14:22  cursor  demo  · Docker port
  You moved the Docker port from 3000 to 80
  cursor:9f2a1c…#seq12-18

1 hit(s). Marks: ~ medium, ? weak, ?? unattributed project.
```

A termék (CLI, MCP, skill) angolul beszél. A fenti kimenet szándékosan az igazi.

Referenciagép: **1 643** session, **32 054** turn — kollektor-ellenőrzés ~**330 ms**, `cam recall` **55 ms**, `cam dossier` **8 ms**, ismételt `cam sync` ~**4,6 s**.

```mermaid
flowchart LR
  A[Claude Code] --> H[(hub.sqlite)]
  B[Codex] --> H
  C[Cursor] --> H
  D[Desktop / Cowork] --> H
  E[Gemini CLI] --> H
  F[Antigravity] --> H
  G[Devin] --> H
  H --> CLI
  H --> MCP
```

Az index **hivatkozásokat** tárol, nem másolatot. A források read-onlyak. Semmi nem hagyja el a gépet.

| Szabály | Mit jelent |
|---|---|
| Hivatkozás, nem másolat | Egy turn: fájl + bájt-offset, vagy SQLite-kulcs. A szöveget lekérdezéskor olvassuk vissza. Kivétel a múlandó scratchpad (`artifacts`). |
| Nem tippelünk | Ismeretlen projekt `unattributed` marad. Minden találat megnevezi a jelet és a megbízhatóságot (`strong` / `medium` / `weak` / `none`). |
| A forrás read-only | Szerkezeti: `openSourceReadonly`. A `cam` sosem ír másik ágens tárolójába. |
| Opcionális modellhasználat | Nincs telemetria. Az álomfázis, az embedding és a frissítés külön bekapcsolást igényel. A generálás kiírja a tervezett szövegmennyiséget; bekapcsolt szemantikus keresésnél a kérdés szövege is átkerül a beállított embedding parancshoz. |
| Megmondja, milyen régi | Minden MCP-válasz az index korával végződik. A `STALE` azt jelenti: ne idézd frissként. |

---

## Telepítés

> [!IMPORTANT]
> Node **24+** (aktív LTS). Nincs fent az npm registryn — checkoutból, aztán a tarballból.

```bash
git clone https://github.com/arlinamid/centered-agent-memory.git
cd centered-agent-memory
npm ci --ignore-scripts
npm pack
npm install -g --ignore-scripts ./centered-agent-memory-*.tgz
cam install --dry-run          # a terv
cam install                    # MCP, skill, ütemezés
```

A `cam install` beköti a szervert minden megtalált ágens-eszközbe, melléteszi a skillt, ad az álom fázisnak modellt a gépen már meglévő CLI-k közül, és beállítja az óránkénti frissítést. Kikapcsolók: [`docs/install.hu.md`](docs/install.hu.md).

A Claude Code (és a Claude Code Desktop, ugyanaz a mappa) skilljét külön is fel lehet tenni:

```bash
npx skills add arlinamid/centered-agent-memory --skill agent-memory --agent claude-code -g -y
```

A Claude Desktop Chat és Cowork felülete pluginként kapja a skillt: **Directory → Plugins → Personal → Add marketplace** → `arlinamid/centered-agent-memory`, utána az **agent-memory** telepítése. A plugin a Claude Code-ba is bekerül, és a `cam install` ott elhagyja a saját másolatát. Részletek: [`docs/install.hu.md`](docs/install.hu.md#skill).

> [!WARNING]
> **A szervert ne `npx`-ből kösd be.** A gyorsítótárat később kitakarítják, a bekötés némán meghal. A telepítő ezt felismeri, nem ír semmit, és `npm i -g`-t javasol. Egyszeri lekérdezésre az `npx` jó — az index a felhasználói adatmappában van.

<details>
<summary>Miért tarball, és miért <code>--ignore-scripts</code></summary>

Az `npm link` és az `npm install -g .` is a checkoutra **linkel**. A checkout elmozdítása vagy törlése az imént bekötött klienseket viszi magával. A tarball önálló másolat.

Ebben a függőségi fában egyetlen telepítő szkriptre sincs szükség. Az SQLite-kötés hoz prebuildet, az npm mégis lefuttatná a `node-gyp rebuild`-et — ami Windowson Visual Studiót keres egy üres projekthez. Az `--ignore-scripts` azt a fordítót ugorja át, ami nem kell.

</details>

<details>
<summary>Hol van az index, és hogyan mozgatod</summary>

Windowson `%LOCALAPPDATA%\centered-agent-memory\hub.sqlite`, máshol `$XDG_DATA_HOME/centered-agent-memory/hub.sqlite` (vagy `~/.local/share/...`). A checkout, amelyikben már van `.data/hub.sqlite`, azt használja. A `cam doctor` kiírja az érvényes útvonalakat.

Felülírás: `--db <útvonal>`, `CAM_DB`, vagy a konfig (`%APPDATA%\centered-agent-memory\config.json` / `$XDG_CONFIG_HOME/centered-agent-memory/config.json`, `CAM_CONFIG` mozgatja):

```json
{
  "dbPath": "D:/index/hub.sqlite",
  "roots": { "codexStateDb": "D:/codex/state_5.sqlite" }
}
```

A `roots` alatt mind a tíz tárolóhely felülírható.

</details>

---

## Gyors indítás

```bash
cam sync                       # inkrementális beolvasás
cam projects                   # amit az index ismer
cam dossier <projekt>          # egy projekt, minden eszköz
cam recall "ahogy megbeszéltük" # teljes szöveg; ékezetre érzéketlen
cam get cursor:9f2a…#seq12-18  # a recall által adott hivatkozás
```

Közös kapcsolók: `--json`, `--since` / `--until`, `--tool <eszköz>`, `--subagents`, `--include-weak`, `--limit N`, `--db <útvonal>`, `--quiet`, `--verbose`. Kilépés `0` / `1` / `2` = rendben / hiba / használat. Két `cam sync` közül a második kilép.

A `--quiet` csak hibánál beszél. A választ sosem nyeli el: a `cam recall --json --quiet` kiírja a JSON-t.

---

## MCP

```bash
cam install                    # bekötés minden kliensbe
cam-mcp                        # vagy kézzel: stdio, JSON-RPC a stdout-on
```

Nyolc csak-olvasó tool: `cam_dossier`, `cam_timeline`, `cam_recall`, `cam_get`, `cam_projects`, `cam_memory`, `cam_status`, valamint a `cam_docs` a projekt saját fájljaihoz. Bekötés: [`docs/mcp.hu.md`](docs/mcp.hu.md).

Minden válasz — a hibás is — az index korával végződik:

```
— index: 2026-08-29 17:37 UTC (1 min ago) · 1643 session · 32054 turn
```

24 óra után (`staleAfterHours`) a sor azt írja: `STALE, run: cam sync`, és a szerver utasítása megmondja az ágensnek, hogy ezt jelentse, ne idézze a régit frissként. A lábléc a tool-regisztrációba van kötve, későbbi tool sem hagyhatja ki.

---

## Mit olvas be

| Eszköz | Forrás | Projekt-kulcs |
|---|---|---|
| Claude Code | `~/.claude/projects/<slug>/*.jsonl` (ha van, a `CLAUDE_CONFIG_DIR`) + `<id>/subagents/*.jsonl` | rekordbeli `cwd` |
| Codex | `~/.codex` (`CODEX_HOME`): `state_5.sqlite` + rolloutok; webes szálak a `sqlite/codex.db`-ben | `threads.cwd` / `session_meta.cwd` |
| Cursor | `<appdata>/Cursor/User/globalStorage/state.vscdb` | fájlútvonalak a beszélgetésből |
| Cowork | a Claude Desktop adatmappájának `local-agent-mode-sessions/**` része | `userSelectedFolders` |
| Claude Desktop | ugyanennek a mappának a `claude-code-sessions/**` része | index + cím |
| Cursor előzmények | `<appdata>/Cursor/User/History/*/entries.json` | idő-korreláció bemenete |
| Gemini CLI | `~/.gemini/tmp/<projekt>/chats/session-*.json` | `.project_root` a chatek mellett |
| Antigravity | `~/.gemini/antigravity-cli/conversation_summaries.db` + `history.jsonl` + `brain/**/*.md` | `workspace_uris` |
| Devin CLI | `<appdata>/devin/cli/sessions.db` | `sessions.working_directory` |
| Devin asztali / Windsurf | `~/.codeium/windsurf/cascade/<uuid>.pb` (titkosított; törzs a `cam get`-tel) | `workspace_uris` az élő language serverből |

A Claude Desktop 4.16 óta ez az adatmappa a `%LOCALAPPDATA%\Claude-Data\<csomag>` (harmadik feles profilnál a `%LOCALAPPDATA%\Claude-3p`). A régi `%APPDATA%\Claude` a költözés után csak egy lock fájl; a cam minden olyan mappát használ, amelyben még van session.

Az Antigravity beszélgetés-törzsei (`conversations/*.pb`) titkosítottak — mérve 7,998 bit entrópia bájtonként —, ezért az összefoglalót, a begépelt promptokat és az ügynök terv-dokumentumait indexeljük. A `cam get antigravity:<id>` az élő language servertől kéri a törzset. A Devin asztali / Windsurf Cascade ugyanez a titkosított store összefoglaló adatbázis nélkül: a `cam sync` a fájlnevet jegyzi, a `cam get devin:<id>` ugyanígy hozza a szöveget.

Formátumok és buktatók: [`docs/sources.hu.md`](docs/sources.hu.md). Séma: [`docs/architecture.hu.md`](docs/architecture.hu.md).

---

## Projektfájlok

A beszélgetések a miértet mondják el, a fájlok a mit. A `cam docs` kulcsszavas keresésre indexeli egy projekt saját fájljait — kódot és szöveget —, a `cam note` pedig egy mondatot csatol egy fájlhoz vagy mappához, amit minden alatta lévő találat magával visz.

```bash
cam docs add [útvonal]                      # projekt indexelése (alapból: az aktuális mappa)
cam docs add --known [--dry-run]            # minden ismert projekt, amin az elmúlt 90 napban dolgoztál
cam docs query "computeInvoiceTotal"        # BM25 kulcsszavas keresés, sorral, részlettel, jegyzettel
cam docs get <gyűjtemény>/<útvonal>         # egy fájl indexelt szövege
cam note add src/billing "Pénz: minden módosításhoz második átnéző kell."
cam note list
```

A keresés csak kulcsszavas (BM25, [qmd](https://github.com/tobi/qmd)): modellt nem tölt le és nem tölt be, így bármilyen gépen — csak CPU-val is — ezredmásodpercek alatt válaszol. Azokkal a szavakkal keress, amiket a kód használna.

Amit a projekt nem tart a sajátjának, kimarad: amit a `.gitignore` (minden szinten, és a `.git/info/exclude`), a `.ignore`, a `.vercelignore` és a `.cursorignore` kizár, valamint a `node_modules`, `dist`, lock fájlok és a rejtett fájlok. A szabályokat minden frissítés újraolvassa. A `.npmignore` és a `.dockerignore` nem számít — ezek rendszerint a `src/`-t és a `test/`-et is felsorolják.

A `--known` a hubban ismert projekteket veszi, amelyeknek a mappája még megvan. Az alprojekteket tartalmazó projekt (monorepo, `.git` vagy `package.json` jelölővel) egészben kerül be; a sima projektgyűjtő mappa projektjei egyenként; a rejtett mappák, a 3000 fájl fölöttiek és a `cam docs remove`-val eltávolítottak kimaradnak, mindegyik indoklással. `{"docs": {"autoAdd": true}}` mellett minden `cam sync` ugyanezt teszi az újonnan látott projektekkel (`{"autoAdd": {"sinceDays": 30, "maxFiles": 5000}}` állítja a határokat).

A `cam sync` (és a `cam docs index`) csak a megváltozott projekteket olvassa újra. Git-repóban ezt a git mondja meg: a kicsekkolt commit és a `git status`, a változott fájlok méretével és módosítási idejével — két git-hívás, fájlolvasás nélkül. Máshol a mappát bejárja, és a méreteket, módosítási időket veti össze. 54 projektnél a változatlan ellenőrzés kb. másfél másodperc; a `cam docs index --force` mindent újraolvas. Az 1 MB-nál nagyobb fájlok (offline bundle-ök, tokenizerek, adatdumpok) kimaradnak; a `{"docs": {"maxFileBytes": …}}` állítja a határt. Így a `cam_docs` MCP-tool a fájlokat a mostani állapotukban látja. Az index a hub melletti `docs.sqlite`; a `{"docs": {"enabled": false}}` kikapcsolja.

---

## Memória

Egy emlék attól lesz hosszú távú, hogy **többször, több napon, többféle kérdésre** előjött — nem attól, hogy fontosnak látszik. Modell nem kell. Kapuk: ≥ 3 előhívás, ≥ 3 különböző kérdés, pontszám ≥ 0,8.

```bash
cam memory consolidate         # a nyomból promóció
cam memory list                # a promotált emlékek
cam memory show <id>           # egy emlék a bizonyítékával
cam memory dream [--dry-run]   # opcionális mondat, beállított modelltől
```

Ugyanaz az adatbázis, ugyanaz a promóció. A promotált emlék sem tárol szöveget — chunk-hivatkozás. Részletek: [`docs/memory.hu.md`](docs/memory.hu.md).

A `cam memory dream` alapból ki van kapcsolva, a `consolidate` sosem hívja, kiírja, mi menne ki *mielőtt* kimegy, és a generált mondatot a modell nevével címkézi.

## Frissítés

A `cam update --check` összeveti a telepített verziót a legutóbbi GitHub release-szel; a `cam update --yes` telepíti. Mindkettő ki van kapcsolva, amíg a konfigurációs fájl nem mondja, hogy `{"update": {"enabled": true}}`, a `cam update --dry-run` pedig megmutatja, mit keresne meg — anélkül, hogy megkeresné.

A frissítés előbb leállítja a futó `cam-mcp` szervereket (az MCP kliens a következő eszközhívásnál újat indít), felveszi a sync-lockot, hogy ütemezett futás ne ütközzön bele, és — ha épp azt a példányt cserélné le, amelyik fut — egy ideiglenes könyvtárba írt szkriptre bízza a telepítést, ami megvárja a folyamat kilépését. Az indexet ezután azonnal az újonnan telepített bináris migrálja, nem hajnali 4-kor egy felügyelet nélküli job. Az újabb verzió által írt indexet visszautasítja, nem bélyegzi vissza csendben.

A cam által az egyes agent-eszközökbe telepített skill az eszköz saját könyvtárában lévő másolat, így a csomag cseréje nem éri el. Telepítés után az új bináris átírja a már meglévő skilleket — oda, ahol nem volt, sosem tesz újat —, és ugyanezt teszi minden teljes `cam sync --repair` is. Kézzel: `cam install --refresh-skills`.

---

## Felügyelet nélkül

Ezt a hármat a `cam install` állítja be. Task Scheduler, launchd, systemd, cron: [`docs/operations.hu.md`](docs/operations.hu.md).

```bash
cam sync --quiet                # óránként
cam memory consolidate --quiet  # naponta
cam prune --quiet               # naponta
```

A megőrzés a régi keresési nyomot, a fölös futásnaplót és — csak ha kéred — az eltűnt forrású sessionöket viszi. **Élő promóció bizonyítéka nem törölhető.**

A `cam forget` az *indexből* töröl, nem a történelemből. A beszélgetésfájlokhoz nem nyúl; a következő sync újraindexeli őket, ha még megvannak.

---

<details>
<summary>Parancsjegyzék</summary>

```bash
cam sync [--repair] [--tool t] # források (inkrementális, vagy teljes)
cam projects [--unattributed]  # projektek, vagy a be nem sorolt sessionök
cam timeline <projekt>         # minden eszköz, időrendben
cam dossier <projekt>          # egy projekt teljes képe
cam recall "<kérdés>"          # teljes szövegű keresés
cam get <tool:id[#seqN-M]>     # hivatkozás mögötti szöveg
cam alias <mappa> <projekt>    # két mappa egy projektté
cam attribute <tool:id> <proj> # kézi hozzárendelés
cam reattribute                # újraszámolás tároló-olvasás nélkül
cam rebuild                    # szövegindex a forrásokból
cam memory <alparancs>         # hosszú távú memória
cam status                     # utolsó szinkron, tartalom
cam doctor                     # állapotjelentés
cam prune [--vacuum]           # megőrzés
cam forget --project <p>       # egy projekt vagy session
cam backup [<fájl>]            # ellenőrzött másolat
cam install [--dry-run]        # bekötés; cam uninstall visszavonja
```

Ha az adatbázis megsérül, a `cam doctor` megmondja, mi baja. A `cam rebuild` a **szövegindexet** építi újra a forrásokból — erre a `cam sync --repair` nem képes, mert a contentless FTS nem építhető újra magából az adatbázisból.

</details>

<details>
<summary>Mit tart az adatbázis</summary>

Hivatkozásokat, contentless FTS-indexet (invertált index, szöveg nélkül), metaadatot (cím, időbélyeg, munkakönyvtár), projekt-bizonyítékot (fájlútvonalak), a múlandó melléktermékek másolatát, és — mert a promóciónak meg kell mutatnia, milyen kérdések hozták elő — **a saját kereséseid szövegét** (`logQuery: false` csak a hasht tartja).

A beszélgetések szövegét **nem**. Semmi nem megy sehova. A `hub.sqlite` törlése az indexet viszi, a forrást nem.

</details>

---

## Docs

| | Magyar | English |
|---|---|---|
| Telepítés | [`docs/install.hu.md`](docs/install.hu.md) | [`docs/install.md`](docs/install.md) |
| MCP | [`docs/mcp.hu.md`](docs/mcp.hu.md) | [`docs/mcp.md`](docs/mcp.md) |
| Üzemeltetés | [`docs/operations.hu.md`](docs/operations.hu.md) | [`docs/operations.md`](docs/operations.md) |
| Memória | [`docs/memory.hu.md`](docs/memory.hu.md) | [`docs/memory.md`](docs/memory.md) |
| Források | [`docs/sources.hu.md`](docs/sources.hu.md) | [`docs/sources.md`](docs/sources.md) |
| Felépítés | [`docs/architecture.hu.md`](docs/architecture.hu.md) | [`docs/architecture.md`](docs/architecture.md) |
| Terv | [`docs/roadmap.hu.md`](docs/roadmap.hu.md) | [`docs/roadmap.md`](docs/roadmap.md) |
| Changelog | | [`CHANGELOG.md`](CHANGELOG.md) |

```bash
npm test          # vitest; valódi tárolót egy teszt sem olvas
npx tsc --noEmit  # típusellenőrzés
```

A tesztek a Cursor / Codex fixtúrákat futásidőben építik a valódi DDL-lel. Az útvonal-hajtás rögzített (`CAM_CASE_FOLD`); a CI Windowson, macOS-en és Linuxon fut.

MIT — [`LICENSE`](LICENSE).
