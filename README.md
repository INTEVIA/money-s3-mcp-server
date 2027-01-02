# Money S3 MCP Server

MCP server pro propojeni AI asistentu s ucetnim systemem **Money S3** pres jeho GraphQL API.

Umoznuje Claudovi (a dalsim AI agentum) pres standardni [Model Context Protocol](https://modelcontextprotocol.io) cist a zapisovat data v Money S3 — faktury, pokladni doklady, bankovni vypisy, sklad, objednavky, ucetnictvi, mzdy a dalsich 15 ciselniku.

## Predpoklady

- **Node.js** >= 20
- **Money S3** s aktivovanym GraphQL API
- API pristupove udaje (Client ID, Client Secret, App ID)

### Predpoklady v Money S3

1. **Klic API** (Client ID + Client Secret) — *Nastaveni > API > Klice API*.
2. **App ID** — ID aplikace z registrace na money.cz.
3. **Uloha S3 Automatic „S3Api – fronta XML importu“ — povinna pro vsechny zapisy.**
   V Money S3: *Nastroje > S3 Automatic > Pridat ulohu*. Vsechny zapisy (`create_*`, `update_*`,
   `delete_*`) se pres API jen zaradi do fronty importu; zpracuje je teprve tato uloha.
   **Bez ni zustane kazdy zapis navzdy ve stavu `UNPROCESSED`.** Jedna uloha obsluhuje vsechny
   agendy a spousti se sama, kdyz ma fronta praci. Cteni (`list_*`, `get_*`) ji nepotrebuje.

## Instalace

```bash
git clone <url-repozitare> money-s3-mcp-server
cd money-s3-mcp-server
npm install
```

## Konfigurace

Zkopiruj `.env.example` a doplnte sve udaje:

```bash
cp .env.example .env
```

Obsah `.env`:

```env
# Povinne
MONEY_S3_DOMAIN=nazev-domeny              # Domena API (bez .api.moneys3.eu)
MONEY_S3_CLIENT_ID=xxxxxxxx               # Client ID z Klice API v Money S3
MONEY_S3_CLIENT_SECRET=xxxxxxxx           # Client Secret
MONEY_S3_APP_ID=xxxxxxxx                  # ID aplikace (z money.cz, pouziva se v token URL)

# Volitelne — agenda (pokud nenastavite, pouzijte nastroj switch_agenda)
MONEY_S3_AGENDA_GUID=                     # Vychozi agenda GUID (pro pouziti s jednou agendou)
MONEY_S3_LEGISLATION=                     # CZ nebo SK (auto-detekce pokud nenastavite)

# Volitelne — pro Resource Owner Password Credentials flow
MONEY_S3_USERNAME=                         # Uzivatelske jmeno (bez mezer!)
MONEY_S3_PASSWORD=                         # Heslo

# Volitelne — lokalni pristup
MONEY_S3_LOCAL=false                       # true = localhost:85

# Volitelne — paginace
MAX_PAGE_SIZE=50                           # Max zaznamu na stranku (vychozi 50, zvyste pro vykonnejsi modely)
MCP_MAX_OUTPUT_CHARS=100000                # Max znaku jednoho vystupu nastroje (vychozi 100000); delsi vystup se zkrati s upozornenim

# Volitelne — osobni udaje zamestnancu (rodne cislo, datum a misto narozeni), GDPR
MCP_PERSONAL_DATA=omit                     # omit (vychozi, vubec se nectou) | mask (85****/1234, jen rok narozeni) | show

# Volitelne — import polling
IMPORT_POLL_TIMEOUT_MS=45000               # Max cekani na async import (ms)
IMPORT_POLL_INTERVAL_MS=1000               # Interval pollingu (ms)

# Volitelne — transport (Docker / HTTP)
MCP_TRANSPORT=stdio                        # "stdio" (vychozi) nebo "http" (Docker)
MCP_PORT=3000                              # Port pro HTTP rezim
MCP_HOST=127.0.0.1                         # Adresa pro naslouchani (vychozi 127.0.0.1; Docker obraz 0.0.0.0)
MCP_AUTH_TOKEN=                            # Bearer token pro HTTP auth — POVINNY, pokud MCP_HOST neni loopback
MCP_SESSION_TTL_MINUTES=30                 # Neaktivni HTTP session se po teto dobe uzavrou (vychozi 30)
MCP_MAX_SESSIONS=100                       # Max soubeznych HTTP session (nad limit vraci 503, vychozi 100)
# MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES=120 # Strop necinnosti session i s otevrenym SSE streamem (vychozi 4× TTL, >= TTL)
```

### Kde najdu pristupove udaje?

1. **MONEY_S3_DOMAIN** — domena vaseho Money S3 cloudu (cast pred `.api.moneys3.eu`)
2. **Client ID / Secret** — v Money S3 jdete do *Nastaveni > API > Klice API*, vytvorte novy klic
3. **App ID** — vyplnte formular na money.cz, ID aplikace vam prijde emailem
4. **Agenda GUID** (volitelne) — v Money S3 jdete do *Nastaveni > Agendy*, kliknete na agendu, GUID je v detailu. Pokud nenastavite, pouzijte nastroj `list_agendas` a `switch_agenda` za behu.

## Sestaveni a spusteni

```bash
# Sestaveni TypeScriptu
npm run build

# Spusteni (produkce, stdio — vychozi)
npm start

# Spusteni HTTP rezimu (jen lokalne na 127.0.0.1, bez tokenu)
MCP_TRANSPORT=http MCP_PORT=3000 npm start

# Spusteni HTTP rezimu pro sitovy pristup (token je povinny)
MCP_TRANSPORT=http MCP_HOST=0.0.0.0 MCP_AUTH_TOKEN=$(openssl rand -hex 32) npm start

# Vyvoj s automatickym reloadem
npm run dev
```

## Pouziti s Claude Desktop

Pridejte do `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "money-s3": {
      "command": "node",
      "args": ["/absolutni/cesta/k/money-s3-mcp-server/dist/index.js"],
      "env": {
        "MONEY_S3_DOMAIN": "moje-domena",
        "MONEY_S3_CLIENT_ID": "vas-client-id",
        "MONEY_S3_CLIENT_SECRET": "vas-client-secret",
        "MONEY_S3_APP_ID": "vase-app-id"
      }
    }
  }
}
```

> **Poznamka:** `MONEY_S3_AGENDA_GUID` je volitelny. Pokud ho nenastavite, pouzijte `list_agendas` a `switch_agenda` pro vyber agendy za behu. Pro jednoagendove nasazeni ho muzete pridat do `env`.

Umisteni konfiguracniho souboru:
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

Po restartu Claude Desktop se server automaticky spusti a zpristupni 203 nastroju.

## Pouziti s Claude Code

### Pres CLI (doporuceno)

```bash
# Stdio (lokalni vyvoj)
claude mcp add money-s3 node /cesta/k/money-s3-mcp-server/dist/index.js \
  --transport stdio \
  --env MONEY_S3_DOMAIN=moje-domena \
  --env MONEY_S3_CLIENT_ID=vas-client-id \
  --env MONEY_S3_CLIENT_SECRET=vas-client-secret \
  --env MONEY_S3_APP_ID=vase-app-id

# HTTP (Docker / remote server)
claude mcp add money-s3 https://vas-server.example.com/mcp \
  --transport http \
  --header "Authorization: Bearer VAS_MCP_AUTH_TOKEN"
```

### Rucne pres settings.json

Pridejte do `.claude/settings.json` v projektu nebo globalne:

```json
{
  "mcpServers": {
    "money-s3": {
      "command": "node",
      "args": ["dist/index.js"],
      "cwd": "/cesta/k/money-s3-mcp-server",
      "env": {
        "MONEY_S3_DOMAIN": "moje-domena",
        "MONEY_S3_CLIENT_ID": "vas-client-id",
        "MONEY_S3_CLIENT_SECRET": "vas-client-secret",
        "MONEY_S3_APP_ID": "vase-app-id"
      }
    }
  }
}
```

## Spusteni v Dockeru

Server podporuje HTTP transport pomoci `StreamableHTTPServerTransport` z MCP SDK — moderni protokol pro kontejnerizovane nasazeni.

### Rychly start s Docker Compose

1. Zkopirujte `.env.example` na `.env` a doplnte pristupove udaje
2. Nastavte bezpecnostni token (povinne — bez nej Docker Compose ani kontejner nenastartuje):

```bash
cp .env.example .env
# Doplnte MONEY_S3_DOMAIN, CLIENT_ID, CLIENT_SECRET, APP_ID
# Nastavte MCP_AUTH_TOKEN (povinny):
echo "MCP_AUTH_TOKEN=$(openssl rand -hex 32)" >> .env
```

3. Spustte:

```bash
docker compose up --build -d
```

4. Overeni:

```bash
# Health check (verejny, bez tokenu)
curl http://localhost:3000/health
# → {"status":"ok"}

# MCP endpoint (vyzaduje token)
curl -X POST http://localhost:3000/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer VAS_TOKEN" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0.0"}}}'
```

### Rucni Docker build

```bash
docker build -t money-s3-mcp .
docker run -d -p 3000:3000 --env-file .env money-s3-mcp
```

### Automaticky start po rebootu

Kontejner ma `restart: always`, takze se automaticky spusti po restartu. Predpoklad: Docker daemon musi byt zapnuty pri startu systemu.

```bash
# Overeni, ze Docker startuje pri bootu (systemd)
sudo systemctl enable docker

# Overeni, ze kontejner bezi a ma restart policy "always"
docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' money-s3-mcp-server-money-s3-mcp-1
# → always
```

Pokud pouzivate `docker run` misto Compose, pridejte `--restart always`:

```bash
docker run -d --restart always -p 3000:3000 --env-file .env money-s3-mcp
```

### Vlastnosti Docker obrazu

- **Multi-stage build** — prvni faze kompiluje TypeScript, druha obsahuje jen produkci
- **node:22-alpine** — minimalni obraz (~50 MB)
- **Non-root uzivatel** — bezi pod `mcpuser` (UID 1001)
- **HEALTHCHECK** — Docker automaticky kontroluje `/health` kazdych 30s
- **Graceful shutdown** — reaguje na SIGTERM (Docker stop)
- **restart: always** — kontejner se automaticky spusti po rebootu i po padu

## Transporty

Server podporuje dva transportni rezimy, vyber pres env promennou `MCP_TRANSPORT`:

| Rezim | Popis | Pouziti |
|-------|-------|---------|
| `stdio` (vychozi) | stdin/stdout, MCP pres podproces | Claude Desktop, Claude Code, lokalni vyvoj |
| `http` | Streamable HTTP na portu `MCP_PORT` | Docker, sitove nasazeni, vice klientu |

### Agenda v HTTP rezimu

Kazda MCP session (kazdy pripojeny klient) ma **vlastni aktivni agendu**. `switch_agenda` prepne agendu jen
pro session, ktera ho zavolala — ostatni klienti pripojeni ke stejnemu serveru si drzi svou agendu. Nova
session zacina s agendou z `MONEY_S3_AGENDA_GUID` (pokud neni nastavena, je agenda prazdna a je treba zavolat
`switch_agenda`). Po uzavreni session (odpojeni, `DELETE /mcp`, neaktivita delsi nez `MCP_SESSION_TTL_MINUTES`, vychozi 30 min) se jeji stav uvolni.

### HTTP transport — endpointy

| Endpoint | Metoda | Popis |
|----------|--------|-------|
| `/health` | GET | Health check — vzdy verejny (pro Docker HEALTHCHECK / load balancer) |
| `/mcp` | POST | MCP zpravy (klient → server) — chraneny tokenem |
| `/mcp` | GET | SSE notifikace (server → klient) — chraneny tokenem |
| `/mcp` | DELETE | Ukonceni MCP session — chraneny tokenem |

### Zivotni cyklus HTTP session

- Kazdy klient dostane vlastni MCP session (vlastni `McpServer` + transport), session vznika jen pozadavkem `initialize`.
- Session se **plne uvolni** (`McpServer.close()` → transport → zaznam v mape) pri `DELETE /mcp`, po `MCP_SESSION_TTL_MINUTES` neaktivity, pri uzavreni transportu a pri ukonceni serveru.
- Otevreny pozadavek session — hlavne dlouhy `GET /mcp` SSE stream — se pocita jako aktivita: session s otevrenym streamem se po TTL neuzavre, doba neaktivity se pocita az od uzavreni posledniho otevreneho pozadavku.
- I s otevrenym streamem ma session horni strop necinnosti `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES` (vychozi 4× `MCP_SESSION_TTL_MINUTES`, tj. 2 h; nesmi byt kratsi nez TTL): kdyz po tuto dobu neprijde zadny novy pozadavek, server session i stream uzavre — napul otevreny klient nedrzi pamet donekonecna.
- Otevrene SSE streamy dostavaji kazdych 25 s keepalive komentar (`: keepalive`). Stream, jehoz zapis selze, se uzavre. Zpetny tlak (klient nestiha cist) se projevi az po zaplneni socketoveho bufferu jadra a bufferu Node — 13 B keepalive za 25 s je zaplni az za desitky minut, u napul otevreneho klienta casto vubec. Spolehlivym stropem pro takovy stream je `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES`.
- Server ma `requestTimeout` 30 s a `headersTimeout` 15 s na prijeti pozadavku (pomaly klient nezablokuje slot `initialize`); na dobu trvani odpovedi — SSE streamu — se nevztahuji.
- Pozadavek s neznamou / expirovanou `Mcp-Session-Id` dostane `404` (klient se znovu inicializuje), pozadavek bez session, ktery neni `initialize`, dostane `400` a nezanecha po sobe zadny server.
- Nad limit `MCP_MAX_SESSIONS` server odpovi `503` misto neomezeneho rustu pameti. Limit je prisny: do nej se pocitaji i rozpracovane `initialize` pozadavky, takze ho neprekroci ani soubezne inicializace.

## Zabezpeceni HTTP transportu

HTTP rezim je **fail-closed**: server ve vychozim stavu nasloucha jen na `127.0.0.1` a do site se bez tokenu nevystavi.

### Konfigurace

```bash
# Generovani nahodneho tokenu
export MCP_AUTH_TOKEN=$(openssl rand -hex 32)
```

### Jak to funguje

- `MCP_HOST` urcuje adresu pro naslouchani — vychozi `127.0.0.1`, Docker obraz nastavuje `0.0.0.0`
- Nastaven `MCP_AUTH_TOKEN` → kazdý pozadavek na `/mcp` musi obsahovat hlavicku `Authorization: Bearer <token>`
- Nenastaven `MCP_AUTH_TOKEN` a `MCP_HOST` je loopback (`127.0.0.1`, `localhost`, `::1`) → `/mcp` je bez tokenu, ale prijima jen pozadavky s lokalnim `Host` / `Origin` (ochrana proti DNS rebinding utokum z prohlizece)
- Nenastaven `MCP_AUTH_TOKEN` a `MCP_HOST` neni loopback (napr. `0.0.0.0`) → **server odmitne nastartovat**
- `/health` je **vzdy verejny** — neni chraneny tokenem (pro Docker HEALTHCHECK, load balancery)

### HTTP odpovedi pri chybe autentizace

| Situace | HTTP kod | Odpoved |
|---------|----------|---------|
| Chybi hlavicka `Authorization` | 401 | `{"error":"Missing Authorization header"}` |
| Spatny format (ne `Bearer <token>`) | 401 | `{"error":"Invalid Authorization header format"}` |
| Neplatny token | 403 | `{"error":"Invalid token"}` |

Token je porovnavan pomoci `crypto.timingSafeEqual()` — odolny vuci timing attackum.

### Pripojeni AI klienta pres HTTP

AI klient (napr. Claude Desktop Remote, vlastni agent) se pripojuje takto:

```json
{
  "mcpServers": {
    "money-s3": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer VAS_TOKEN"
      }
    }
  }
}
```

## Priklady pouziti v Claude

```
"Vypis vsechny vydane faktury z ledna 2025"

"Kolik mame neuhrazenych pohledavek?"

"Najdi firmu s ICO 12345678 a ukaž jeji kontaktni udaje"

"Vytvor vydanou fakturu pro firmu ABC s.r.o. na 10 000 Kc za konzultacni sluzby"

"Jake zbozi mame na sklade s mnozstvim pod 5 kusu?"

"Ukaž pokladni doklady za posledni tyden"

"Kolik zamestnancu mame a jake maji pracovni pomery?"

"Ukaz mi dostupne agendy a prepni na firmu ABC"

"Prepni na agendu XYZ a vypis vydane faktury za brezen"
```

## Mazani zaznamu (delete_*)

Mazani je nevratne, proto kazdy `delete_*` nastroj (krome `delete_wage`) nejdriv
nacte mazany zaznam a mutaci posle, jen kdyz klic ukazuje na prave jeden zivy zaznam:

- **Rocni ciselniky a doklady** (strediska, cinnosti, zakazky, uctovy rozvrh, ucetni
  pohyby, predkontace, uctovani DPH, bankovni ucty/pokladny, faktury, pokladni
  a bankovni doklady, interni doklady, zavazky, pohledavky, objednavky, nabidky,
  poptavky, skladove a inventurni doklady) se mazou z roku `year`; bez nej
  z **aktualniho ucetniho roku agendy** (posledni rok z `list_years`). Rok se do
  Money posila vzdy explicitne. Zaznam z jineho roku se odmitne a chyba vypise,
  ve kterych letech klic existuje (napr. „existuje jen v roce 2025 – pro smazani
  zadej year: 2025“). Ostatni roky se overuji kazdy zvlast; rok, ktery nejde
  overit (prilis mnoho zaznamu, chyba cteni), chyba vypise jako neovereny.
- **Bez `year` se nesmaze nic, co by mohlo patrit do jineho roku:** ID a zkratky jsou
  jednoznacne jen v ramci roku, takze kdyz stejny klic existuje i v jinem roce (napr.
  nove otevreny rok s prevzatymi ciselniky), nastroj odmitne a vypise roky
  s identifikaci zaznamu – je nutne zadat `year`. Totez plati, kdyz jiny rok nejde overit.
- Zaznam, ktery neexistuje, je uz oznaceny jako smazany nebo klic neni jednoznacny,
  se nesmaze a nastroj vrati chybu „Nic se nesmazalo“.
- Nacteni zaznamu, mazani i overeni importu jdou vzdy do stejne agendy — te, ktera
  byla aktivni na zacatku volani.
- Uspesna odpoved obsahuje `deleted` (ID, rok, zkratka / cislo uctu / cislo dokladu,
  nazev nebo popis) a `message`, aby slo overit, ze se smazal spravny zaznam.
- `delete_wage` se pred smazanim neoveruje (API nema dotaz na mzdy).
- Money smazanou fakturu, pokladni a bankovni doklad, interni doklad, zavazek, pohledavku
  a zaznam deniku nemaze, jen ji oznaci `isDeleted: true` a API ji dal vraci. Seznamy
  techto dokladu (`list_issued_invoices`, …, `list_journal_accs`, `list_journal_trs`) smazane
  zaznamy ze stranky vyradi (`deletedOnPage`); `totalCount` a strankovani je ale pocitaji,
  protoze Money je neumi odfiltrovat. `includeDeleted: true` je vrati, `get_*` smazaneho
  zaznamu na to upozorni.

## Dostupne nastroje (203)

Kazdy nastroj je registrovany pres `registerTool()` z MCP SDK a ma `title` a MCP anotace,
podle kterych klient rozlisi cteni od zapisu (napr. automaticky povoli `list_*`, ale u `delete_*` se zepta):

| Prefix | `readOnlyHint` | `destructiveHint` | `idempotentHint` |
|--------|----------------|-------------------|------------------|
| `list_*`, `get_*`, `check_*` | ano | ne | ano |
| `create_*` | ne | ne | ne |
| `update_*` | ne | ano | ne |
| `delete_*` | ne | ano | ne |
| `switch_agenda` | ne | ne | ano |

`openWorldHint` je vsude `false` (Money S3 je uzavreny system). Verze serveru hlasena klientum se bere z `package.json`.

**Detail dokladu (`get_*`) a ucetni roky.** ID ani cisla dokladu nejsou unikatni napric ucetnimi roky. Detail faktur
a ucetnich dokladu (`get_issued_invoice`, `get_received_invoice`, `get_cash_voucher`, `get_bank_statement`,
`get_internal_document`, `get_liability`, `get_receivable`) hleda podle `id` a volitelneho `year`; kdyz ID bez `year`
odpovida dokladum ve vice letech, nastroj **nevrati nahodny z nich**, ale odmitne s vypisem nalezenych dokladu
(id, rok, cislo, datum) a vyzvou zadat `year` (#56). Stejne se chovaji detaily objednavkovych, skladovych
a inventurnich dokladu (#20). Kopie spatneho dokladu do `update_*` by jinak upravila doklad z jineho roku.
Totez plati pro `get_job_order` (#58): zakazky se vedou po ucetnich letech a zkratka se mezi roky opakuje, proto
ma volitelny `year` a zkratku z vice let bez `year` odmitne. Klic zadany s `year`, ktery v tom roce neexistuje,
nastroj dohleda v ostatnich letech a v chybe uvede, ve kterem roce existuje. `get_company`, `get_article`,
`get_warehouse_stock` a `get_employee` hledaji podle ID jedinecneho v agende; vic shod (pojistka) odmitnou.
Zkracene polozky faktur (limit vystupu) nesou v `outputTruncated` varovani, ze nepatri do `update_*`.
Seznamy dokladu (`list_*` faktur, ucetnich, objednavkovych, skladovych a inventurnich dokladu a zurnalu)
proto vraceji `year` u kazdeho radku a strankovani radi podle zvoleneho pole, pak `id` a `year` – samotne `id`
neni unikatni, bez filtru roku by se dva doklady se stejnym `id` a stejnou hodnotou razeni na strankach mohly
opakovat nebo chybet (#62). `list_numerical_series` take vraci `year`.

### Faktury (10 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_issued_invoices` | Vydane faktury s filtrovanim dle data, firmy, neuhrazene castky |
| `get_issued_invoice` | Detail vydane faktury vcetne polozek, uhrad (`payments`: doklad uhrady, zpusob uhrady, castky, kurzy, kurzovy rozdil), DPH souhrnu |
| `create_issued_invoice` | Vytvori vydanou fakturu s polozkami |
| `update_issued_invoice` | Aktualizuje vydanou fakturu (identifikace pres GUID); polozky nahradi existujici a kazda musi mit `vatRate` + `priceType` |
| `delete_issued_invoice` | Smaze vydanou fakturu |
| `list_received_invoices` | Prijate faktury s filtrovanim dle data, firmy, neuhrazene castky |
| `get_received_invoice` | Detail prijate faktury vcetne uhrad |
| `create_received_invoice` | Vytvori prijatou fakturu |
| `update_received_invoice` | Aktualizuje prijatou fakturu; polozky nahradi existujici a kazda musi mit `vatRate` + `priceType` |
| `delete_received_invoice` | Smaze prijatou fakturu |

> **Upravy dokladu nemeni nic, co agent nezadal.** `update_*` nastroje nemaji zadne vychozi
> hodnoty (ani u vnorenych polozek) a u faktur, skladovych dokladu a objednavek/nabidek/poptavek
> neprijimaji `numericalSeriePrefix` — ciselnou radu lze zvolit jen pri vytvoreni dokladu, uprava
> by ho mohla preciselovat. U `create_issued_invoice` / `create_received_invoice` plati pro
> polozky vychozi sazba 21 % a typ ceny `WITHOUT_VAT`; u `update_*` se musi uvest vzdy.
> Stejne tak `update_warehouse_stock` vyzaduje u kazde prodejni ceny `isWithVat`, `roundingSystem`
> a `roundingMode`.
>
> **Money pri uprave dokladu nahrazuje bloky dokladu cele** (#72): polozky, souhrn DPH, ucetni polozky.
> Co import nenese, Money smaze (overeno: zmena popisu faktury smazala vsechny polozky, zmena poznamky
> zavazku vynulovala castku). Server proto bloky, ktere agent neposlal, posle zpet z ulozeneho dokladu
> a po zapisu je overi (`preserved`, `preservedVerified` v odpovedi). Doklad s castmi, ktere nejde poslat
> zpet beze ztraty (skladove polozky, odpocet zalohy, Intrastat, rozuctovani bankovniho dokladu, ...), se
> bez nich upravit neda — update se odmitne a nic se neodesle. Objednavky, nabidky, poptavky a inventurni
> doklady s polozkami vyzaduji vzdy kompletni `items` (zachovani u nich zatim neni overene). Odmitne se
> i zmena predkontace / cleneni DPH u dokladu s rozuctovanim, zmena meny u faktury s polozkami, doklad
> s uzivatelskymi poli nebo platebnimi prostredky (prilohy a uhrady zustavaji) a jine cislo dokladu nez ma nalezeny doklad
> (Money paruje upravu podle cisla a zalozilo by kopii).

### Adresaŕ firem (5 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_companies` | Firmy z adresare s filtrovanim dle ICO, nazvu, kodu |
| `get_company` | Detail firmy vcetne kontaktnich osob, pobocek |
| `create_company` | Vytvori novou firmu v adresari |
| `update_company` | Aktualizuje firmu |
| `delete_company` | Smaze firmu |

### Pokladna, banka, interni doklady (26 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_cash_vouchers` | Pokladni doklady s filtrovanim dle data, pokladny, popisu |
| `get_cash_voucher` | Detail pokladniho dokladu |
| `create_cash_voucher` | Vytvori pokladni doklad |
| `update_cash_voucher` | Aktualizuje pokladni doklad |
| `delete_cash_voucher` | Smaze pokladni doklad |
| `list_bank_statements` | Bankovni vypisy s filtrovanim dle data, bankovniho uctu, popisu |
| `get_bank_statement` | Detail bankovniho vypisu |
| `create_bank_statement` | Vytvori bankovni vypis |
| `update_bank_statement` | Aktualizuje bankovni vypis |
| `delete_bank_statement` | Smaze bankovni vypis |
| `list_internal_documents` | Interni doklady |
| `get_internal_document` | Detail interniho dokladu |
| `create_internal_document` | Vytvori interni doklad |
| `update_internal_document` | Aktualizuje interni doklad |
| `delete_internal_document` | Smaze interni doklad |
| `list_liabilities` | Zavazky |
| `get_liability` | Detail zavazku vcetne uhrad |
| `create_liability` | Vytvori zavazek |
| `update_liability` | Aktualizuje zavazek |
| `delete_liability` | Smaze zavazek |
| `list_receivables` | Pohledavky |
| `get_receivable` | Detail pohledavky vcetne uhrad |
| `create_receivable` | Vytvori pohledavku |
| `update_receivable` | Aktualizuje pohledavku |
| `delete_receivable` | Smaze pohledavku |
| `list_registered_sales` | Registrovane trzby (EET) — jen cteni; filtr dle typu a roku dokladu, data uskutecneni trzby, posledni zmeny (`lastChangeFrom`/`lastChangeTo`, inkrementalni cteni), stavu evidence, storna, provozovny, pokladniho zarizeni, cisla uctenky, DIC a DIC poverujiciho poplatnika |

> **Registrovana trzba (EET) a uhrady jsou zatim jen ke cteni** (#43, rozhodnuti 14).
> `list_registered_sales` vraci odkaz na doklad (`documentType` + `documentYear` + `documentId`),
> FIK (`acknowledgementCode`), castky a historii odesilani (stav, chyby, varovani; bez surove
> XML odpovedi a certifikatu). Podle ID dokladu Money API filtrovat neumi — zuzte vypis typem
> a rokem dokladu, pripadne radte podle `documentId`. `dateFrom` / `dateTo` ve tvaru
> `YYYY-MM-DD` pokryvaji cely den ceskeho casu (letni/zimni cas), presnejsi hranice lze zadat
> jako datum a cas ISO 8601 s casovou zonou (bez sekund se doplni `:00`; neexistujici datum
> jako `2026-02-30` se odmitne bez dotazu). Stejne funguji `lastChangeFrom` / `lastChangeTo`.
> Uhrady (`payments`) se stejnym podrobnym vyberem vraci `get_issued_invoice`,
> `get_received_invoice`, `get_liability` i `get_receivable`. Zapis (`registeredSale` na dokladech, `payments`
> v `create/update_issued_invoice`) server zatim nenabizi — vyzaduje overeni v testovaci agende.

### Sklad (49 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_articles` | Skladove karty (artikly) s filtrovanim dle nazvu, kodu |
| `get_article` | Detail artiklu |
| `create_article` | Vytvori artikl (skladovou kartu) |
| `update_article` | Aktualizuje artikl |
| `delete_article` | Smaze artikl |
| `list_warehouse_stocks` | Skladove zasoby s aktualnim mnozstvim |
| `get_warehouse_stock` | Detail zasoby |
| `create_warehouse_stock` | Vytvori skladovou zasobu |
| `update_warehouse_stock` | Aktualizuje skladovou zasobu |
| `delete_warehouse_stock` | Smaze skladovou zasobu |
| `list_warehouses` | Seznam skladu |
| `list_received_slips` | Prijemky |
| `get_received_slip` | Detail prijemky vcetne polozek |
| `create_received_slip` | Vytvori prijemku |
| `update_received_slip` | Aktualizuje popis a nadpis prijemky (polozky Money pri oprave nemeni) |
| `delete_received_slip` | Smaze prijemku |
| `list_issued_slips` | Vydejky |
| `get_issued_slip` | Detail vydejky vcetne polozek (pred `update_issued_slip`) |
| `create_issued_slip` | Vytvori vydejku |
| `update_issued_slip` | Aktualizuje vydejku |
| `delete_issued_slip` | Smaze vydejku |
| `list_sale_slips` | Prodejky |
| `get_sale_slip` | Detail prodejky vcetne polozek (pred `update_sale_slip`) |
| `create_sale_slip` | Vytvori prodejku |
| `update_sale_slip` | Aktualizuje prodejku |
| `delete_sale_slip` | Smaze prodejku |
| `list_transfer_notes` | Prevodky |
| `get_transfer_note` | Detail prevodky vcetne polozek (pred `update_transfer_note`) |
| `create_transfer_note` | Vytvori prevodku |
| `update_transfer_note` | Aktualizuje prevodku |
| `delete_transfer_note` | Smaze prevodku |
| `list_received_delivery_notes` | Prijate dodaci listy |
| `get_received_delivery_note` | Detail prijateho dodaciho listu vcetne polozek |
| `create_received_delivery_note` | Vytvori prijaty dodaci list |
| `update_received_delivery_note` | Aktualizuje prijaty dodaci list |
| `delete_received_delivery_note` | Smaze prijaty dodaci list |
| `list_issued_delivery_notes` | Vydane dodaci listy |
| `get_issued_delivery_note` | Detail vydaneho dodaciho listu vcetne polozek |
| `create_issued_delivery_note` | Vytvori vydany dodaci list |
| `update_issued_delivery_note` | Aktualizuje vydany dodaci list |
| `delete_issued_delivery_note` | Smaze vydany dodaci list |
| `list_production_notes` | Vyrobni listy (jen cteni – API pro ne nema zapis) |
| `list_stock_takings` | Inventury |
| `list_stock_taking_documents` | Inventurni doklady |
| `get_stock_taking_document` | Detail inventurniho dokladu vcetne spocitanych polozek |
| `create_stock_taking_document` | Vytvori inventurni doklad |
| `update_stock_taking_document` | Aktualizuje inventurni doklad |
| `delete_stock_taking_document` | Smaze inventurni doklad |
| `list_stock_taking_types` | Typy inventur |

### Objednavky, nabidky, poptavky (32 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_received_orders` | Prijate objednavky |
| `get_received_order` | Detail prijate objednavky vcetne polozek (pred `update_received_order`) |
| `create_received_order` | Vytvori prijatou objednavku |
| `update_received_order` | Aktualizuje prijatou objednavku |
| `delete_received_order` | Smaze prijatou objednavku |
| `list_issued_orders` | Vydane objednavky |
| `get_issued_order` | Detail vydane objednavky vcetne polozek (pred `update_issued_order`) |
| `create_issued_order` | Vytvori vydanou objednavku |
| `update_issued_order` | Aktualizuje vydanou objednavku |
| `delete_issued_order` | Smaze vydanou objednavku |
| `list_received_offers` | Prijate nabidky |
| `get_received_offer` | Detail prijate nabidky vcetne polozek |
| `create_received_offer` | Vytvori prijatou nabidku |
| `update_received_offer` | Aktualizuje prijatou nabidku |
| `delete_received_offer` | Smaze prijatou nabidku |
| `list_issued_offers` | Vydane nabidky |
| `get_issued_offer` | Detail vydane nabidky vcetne polozek |
| `create_issued_offer` | Vytvori vydanou nabidku |
| `update_issued_offer` | Aktualizuje vydanou nabidku |
| `delete_issued_offer` | Smaze vydanou nabidku |
| `list_received_inquiries` | Prijate poptavky |
| `get_received_inquiry` | Detail prijate poptavky vcetne polozek |
| `create_received_inquiry` | Vytvori prijatou poptavku |
| `update_received_inquiry` | Aktualizuje prijatou poptavku |
| `delete_received_inquiry` | Smaze prijatou poptavku |
| `list_issued_inquiries` | Vydane poptavky |
| `get_issued_inquiry` | Detail vydane poptavky vcetne polozek |
| `create_issued_inquiry` | Vytvori vydanou poptavku |
| `update_issued_inquiry` | Aktualizuje vydanou poptavku |
| `delete_issued_inquiry` | Smaze vydanou poptavku |
| `list_services` | Servisni doklady |
| `list_repairs` | Opravy |

**Filtr podle partnera u objednavkovych dokladu** (vsech osm `list_*` vyse): Money API u techto dokladu neumi filtrovat primo podle IC.
- `partnerIco` — server nejdriv dohleda firmu s timto IC v adresari a vrati doklady navazane na ni (`partnerAddress.company.id`). Mezery v IC se ignoruji; IC kratsi nez 8 cislic, ktere nic nenajde, se zkusi i s doplnenymi uvodnimi nulami (odpoved to uvede v `message`). Firma v adresari neni → prazdny seznam s hlaskou.
- `partnerName` — **cast nazvu** partnera (bez ohledu na velikost pismen a diakritiku). API neumi hledat cast nazvu ani v adresari, proto server projde adresar firem po strankach (nejvyse 20 000 firem), najde firmy, jejichz nazev text obsahuje (nejvyse 20, jinak chyba s ukazkou), a vrati doklady navazane na ne. Pouzite firmy jsou v odpovedi v `partnerCompanies`, pri vice firmach je vyjmenuje `message`. Tecky, carky a mezery se sjednoti („s.r.o.“ = „s. r. o.“). Sken adresare si server pamatuje 60 s pro relaci a agendu, takze dalsi stranky dokladu adresar nectou znovu (zmeny firem z jine relace se projevi az po teto dobe). S `partnerIco` se nazev hleda jen mezi firmami s timto ICO a limit 20 plati az pro prunik.
- **Omezeni:** oba filtry hledaji pres adresar firem — doklady s partnerem zapsanym jen na dokladu (bez vazby na adresar) nenajdou; ty dohledej jinymi filtry (cislo dokladu, datum).
- Oba parametry lze kombinovat (mnoziny firem se protnou). Dohledani firem i vypis dokladu jdou vzdy do stejne agendy.

### Ciselniky (53 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_currencies` | Meny (ISO kody, kurzy) |
| `list_centres` | Strediska |
| `create_centre` | Vytvori stredisko |
| `update_centre` | Aktualizuje stredisko |
| `delete_centre` | Smaze stredisko |
| `list_operations` | Cinnosti |
| `create_operation` | Vytvori cinnost |
| `update_operation` | Aktualizuje cinnost |
| `delete_operation` | Smaze cinnost |
| `list_numerical_series` | Ciselne rady |
| `list_bank_account_cash_boxes` | Bankovni ucty a pokladny |
| `create_bank_account_cash_box` | Vytvori bankovni ucet/pokladnu |
| `update_bank_account_cash_box` | Aktualizuje bankovni ucet/pokladnu |
| `delete_bank_account_cash_box` | Smaze bankovni ucet/pokladnu |
| `list_vat_classifications` | Klasifikace DPH |
| `create_vat_classification` | Vytvori klasifikaci DPH |
| `update_vat_classification` | Aktualizuje klasifikaci DPH |
| `delete_vat_classification` | Smaze klasifikaci DPH |
| `list_account_charts` | Uctovy rozvrh (uctova osnova) |
| `create_account_chart` | Vytvori ucet v rozvrhu |
| `update_account_chart` | Aktualizuje ucet v rozvrhu |
| `delete_account_chart` | Smaze ucet z rozvrhu |
| `list_countries` | Staty (ISO kody) |
| `list_constant_symbols` | Konstantni symboly |
| `list_exchange_lists` | Kurzovni listky |
| `list_price_levels` | Cenove hladiny |
| `list_vat_purposes` | Ucely DPH (jen SK agendy) |
| `list_address_keys` | Klice adres |
| `list_shippings` | Dopravci |
| `list_parameters` | Parametry (pro zasoby) |
| `create_parameter` | Vytvori parametr |
| `update_parameter` | Aktualizuje parametr |
| `delete_parameter` | Smaze parametr |
| `list_banks` | Banky (ciselnik) |
| `list_combined_nomenclatures` | Kombinovana nomenklatura (celni kody) |
| `list_municipality_postal_codes` | Obce a PSC |
| `create_vat_accounting_acc` | Vytvori uctovani DPH (podvojne) |
| `update_vat_accounting_acc` | Aktualizuje uctovani DPH (podvojne) |
| `delete_vat_accounting_acc` | Smaze uctovani DPH (podvojne) |
| `create_vat_accounting_tr` | Vytvori uctovani DPH (danova evidence) |
| `update_vat_accounting_tr` | Aktualizuje uctovani DPH (danova evidence) |
| `delete_vat_accounting_tr` | Smaze uctovani DPH (danova evidence) |
| `create_account_assignment_acc` | Vytvori predkontaci (podvojne) |
| `update_account_assignment_acc` | Aktualizuje predkontaci (podvojne) |
| `delete_account_assignment_acc` | Smaze predkontaci (podvojne) |
| `create_account_assignment_tr` | Vytvori predkontaci (danova evidence) |
| `update_account_assignment_tr` | Aktualizuje predkontaci (danova evidence) |
| `delete_account_assignment_tr` | Smaze predkontaci (danova evidence) |
| `create_account_movement` | Vytvori ucetni pohyb |
| `update_account_movement` | Aktualizuje ucetni pohyb |
| `delete_account_movement` | Smaze ucetni pohyb |
| `list_xml_transfer_definitions` | Definice XML prenosu agendy (zkratka, popis, IMPORT/EXPORT) |
| `check_xml_transfer_definitions` | Overi, ze agenda ma vychozi importni definice vsech zapisovych nastroju (jen cte) |

**Rocni ciselniky** (strediska, cinnosti, bankovni ucty/pokladny, uctovy rozvrh, predkontace,
ucetni pohyby, uctovani DPH) se v Money vedou zvlast pro kazdy ucetni rok; stejna zkratka muze
byt v nekolika letech s ruznym ID. Jejich `list_*` nastroje maji volitelny parametr `year`
(1990–2100): bez nej vraci zaznamy **vsech ucetnich let**, s nim jen zaznamy daneho roku.
Pred `update_*`/`delete_*` s `year` si tak lze vypsat prave zaznamy ciloveho roku (#29).

### Ucetnictvi (8 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_journal_accs` | Ucetni zurnal (podvojne ucetnictvi) |
| `list_journal_trs` | Penezni zurnal (danova evidence) |
| `list_account_assignments_acc` | Predkontace (podvojne ucetnictvi) |
| `list_account_assignments_tr` | Predkontace (danova evidence) |
| `list_account_movements` | Ucetni pohyby |
| `list_vat_accounting_accs` | Uctovani DPH (podvojne ucetnictvi) |
| `list_vat_accounting_trs` | Uctovani DPH (danova evidence) |
| `list_non_monetary_payments` | Nepenezni platidla (stravenky, poukazky) |

### Zamestnanci a mzdy (7 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_employees` | Zamestnanci s filtrovanim dle jmena, osobniho cisla (rodne cislo / narozeni podle `MCP_PERSONAL_DATA`) |
| `get_employee` | Detail zamestnance vcetne pracovnich pomeru (rodne cislo / narozeni podle `MCP_PERSONAL_DATA`) |
| `list_employment_types` | Typy pracovnich pomeru |
| `list_employment_codes` | Kody pracovnich pomeru (CSSZ) |
| `create_wage` | Vytvori mzdu zamestnanci za mesic/rok |
| `update_wage` | Aktualizuje mzdu |
| `delete_wage` | Smaze mzdu |

### Agendy a zakazky (12 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_agendas` | Dostupne agendy (firmy) v systemu — funguje i bez nastavene agendy |
| `switch_agenda` | Prepne aktivni agendu teto MCP session (ostatni pripojeni klienti si drzi svou agendu) |
| `get_current_agenda` | Zobrazi agendu (GUID) nastavenou v teto MCP session |
| `list_years` | Ucetni roky aktualni agendy |
| `list_job_orders` | Zakazky s filtrovanim |
| `get_job_order` | Detail zakazky |
| `create_job_order` | Vytvori zakazku |
| `update_job_order` | Aktualizuje zakazku |
| `delete_job_order` | Smaze zakazku |
| `list_job_order_types` | Typy zakazek |
| `list_eshops` | E-shopy pripojene k agende |
| `list_activities` | Aktivity |

### Import status (1 nastroj)

| Nastroj | Popis |
|---------|-------|
| `check_import_status` | Zkontroluje stav asynchronniho importu podle GUID (volitelne `agendaGuid` = agenda zapisu) |

## Architektura

```
src/
├── index.ts                     # Vstupni bod — vyber stdio/HTTP transportu
├── server.ts                    # McpServer s nastroji; createSessionServer = server + klient na session
├── http.ts                      # Streamable HTTP transport, sessions, TTL, bearer auth
├── version.ts                   # Nazev a verze serveru (z package.json)
├── config.ts                    # Zod-validovana konfigurace z env promennych
├── auth/oauth.ts                # OAuth 2.0 (Client Credentials + ROPC flow)
├── graphql/
│   ├── client.ts                # GraphQL klient s automatickou autentizaci a timeouty
│   ├── selections.ts            # Sdilene vybery poli (napr. uhrady payments) pro dotazy
│   ├── queries/ (13 souboru)    # GraphQL dotazy dle domeny
│   └── mutations/ (8 souboru)   # GraphQL mutace dle domeny
├── tools/ (10 souboru)          # 203 MCP nastroju
├── helpers/
│   ├── types.ts                 # Sdilene typy, rozhrani a Zod schemata
│   ├── response.ts              # Standardizovane odpovedi, limit velikosti vystupu + withErrorHandler
│   ├── mutation.ts              # Sdileny vzor mutace s kontrolou isSuccess
│   ├── cancellation.ts          # Zrusene volani zapis neodesle (#47)
│   ├── import-poller.ts         # Polling stavu asynchronniho importu
│   ├── pagination.ts            # Prevod page/pageSize na skip/take
│   ├── filters.ts               # Sestaveni GraphQL filtru z jednoduchych parametru
│   ├── partner.ts               # Filtr partnera objednavkovych dokladu (IC → ID firmy, nazev partnera)
│   ├── document-detail.ts       # get_* dokladu: polozky (#20), nejednoznacne ID/cislo napric roky odmitnuto (#56)
│   ├── definition-xml-transfer.ts # Definice XML prenosu: vychozi zkratky, parametr definitionShortcut, kontrola agendy
│   ├── input-limits.ts          # Strop delky vstupu: seznamy max 1000 polozek, retezce max 10 000 znaku (#65)
│   ├── unknown-keys.ts          # Striktni vstup zapisu: nezname klice odmitnout, odkazy z get_* prevest (#46, #50)
│   ├── write-inputs.generated.ts # GENEROVANO ze schematu: vstupni typy mutaci (pole jen ke cteni, #50)
│   └── legislation.ts           # Auto-detekce CZ/SK legislativy a filtrace poli
```

### Limit delky vstupu

Kazdy seznam v argumentech kazdeho nastroje (napr. `items` dokladu) smi mit nejvys 1 000 polozek a kazdy
retezec nejvys 10 000 znaku (parametr s vlastnim mensim limitem, napr. `definitionShortcut`, si ho ponechava).
Limity jsou v `inputSchema` (`maxItems` / `maxLength`); delsi vstup se odmitne a nic se neodesle. Vznikly jako
zmirneni zranitelnosti zod 3 (GHSA-mrhx-c7xc-m3w5, #65); od prechodu na zod 4 (#66) zustavaji jako dalsi pojistka.

### Limit velikosti vystupu

Vystup jednoho nastroje je omezen na `MCP_MAX_OUTPUT_CHARS` znaku (vychozi 100 000 ≈ 25–30 tis. tokenu),
aby klient (Claude Desktop/Code) velke odpovedi neorizl bez vysvetleni. JSON se posila kompaktne (bez odsazeni).

- **`list_*`** — kdyz by stranka limit prekrocila, vrati se jen tolik uvodnich zaznamu, kolik se vejde, a odpoved
  obsahuje `truncated: true`, `returnedCount`, `hasNextPage: true`, `nextPage: {page, pageSize}` a `message`.
  `nextPage` navazuje presne za posledni vraceny zaznam, takze se zadny zaznam nepreskoci; alternativne staci
  zmensit `pageSize` nebo zpresnit filtr. Kdyz `nextPage` vyjde s malym `pageSize` (pod 5, napr. po offsetu 47
  jen `pageSize: 1`), `message` navic radi zacit znovu od `page=1` s mensim `pageSize` nebo zpresnit filtr.
  Jediny zaznam, ktery se nevejde ani sam, se vrati se zkracenymi poli (jako u `get_*`), a to proti cele
  odpovedi vcetne strankovani a upozorneni.
- **`get_*`** — u detailu nad limit se zkrati pole zaznamu (napr. `items` dokladu, nejvetsi pole prvni) a pribude
  `outputTruncated` s `message` a poctem vracenych/vsech polozek kazdeho zkraceneho pole.
- Limit se pocita z cele odpovedi vcetne pole `warning` (napr. upozorneni na neuplna data); odpoved se kvuli nemu
  pripadne zkrati o neco vic.
- **Vyjimka:** zaznam bez pole, ktere jde zkratit (napr. jeden zaznam s obrim textem), se vrati cely, i kdyz limit
  prekroci — texty se nezkracuji a nevraci se chyba (rozhodnuti v #39).

### Jak funguje zapis dat

Vsechny zapisy (create/update/delete) v Money S3 API jsou **asynchronni**. Mutace vraci `ImportPromise` s GUID a server automaticky polluje vysledek pres `importStatus`, nez vrati odpoved AI agentovi.

```
1. Tool zavola GraphQL mutaci
2. API vrati ImportPromise { guid, isSuccess }
3. Server polluje importStatus(guid) kazdou sekundu
4. Az state = OK/WARNING/ERROR, vrati vysledek agentovi
```

Jakmile je zapis prijat do fronty (`isSuccess = true`), server uz nikdy nevrati holou chybu:
jednotlive selhani dotazu na stav (sit, timeout, 5xx) i `importStatus: null` (GUID jeste
nezaregistrovany) toleruje a zkousi znovu. Trvala chyba dotazu na stav (validace GraphQL,
HTTP 4xx vcetne 401 po obnoveni tokenu) polling ukonci hned, bez cekani na timeout. Po
`IMPORT_POLL_TIMEOUT_MS` se uz zadny dalsi dotaz na stav neposle. Pokud se stav nepodari
overit, odpoved obsahuje GUID a varovani **NEPOSILEJ zapis znovu** (stav `UNKNOWN`,
pripadne `TIMEOUT` s poslednim znamym stavem a posledni zpravou Money `lastStateInfo`)
a JSON s identifikaci zapisu (`guid`, `agendaGuid`, u `delete_*` i `deleted`) — vysledek overte pres `check_import_status`
s `guid` a `agendaGuid` z hlasky. Stejny JSON (`guid`, `state`, `stateInfo`, `agendaGuid`, u `delete_*`
i `deleted` a `message`) nasleduje i za hlaskou `Import selhal (ERROR)`. Import je videt jen v agende,
do ktere zapis sel; uspesna odpoved zapisu proto nese i `agendaGuid`. Kazde volani nastroje si agendu precte jednou na
zacatku a drzi ji pro vsechny sve dotazy, takze ho soubezny `switch_agenda` nerozdeli.

**Mutace se nikdy automaticky neopakuji**, pokud mohly dorazit do Money (timeout,
sitova chyba, HTTP 5xx) — vysledek je pak neznamy a opakovani by mohlo zalozit
duplicitni zaznam. Nastroj vrati chybu „Vysledek zapisu je neznamy" a agent ma stav
nejdriv overit prislusnym `list_*`/`get_*` nastrojem (GUID importu se po selhani prenosu
nevratil, `check_import_status` tu proto obvykle nepomuze).
Jediny opakovany zapis je po HTTP 401 (obnoveni tokenu) — Money ho prokazatelne
nezpracovalo. Chyba legislativy (SK/CZ-only pole) se u zapisu **neopakuje**: Money ji
mohlo ohlasit az pri zpracovani, kdy uz byl zapis proveden. Nastroj vrati ceskou hlasku
„Money odmitlo zapis…“ s radou overit stav pres `list_*`/`get_*`. Zname legislativni
omezeni agendy se na zapis aplikuje predem.

**Zrusene volani zapis neodesle** (#47). Kdyz klient volani zrusi (`notifications/cancelled`) nebo se zavre
session (DELETE /mcp, TTL, limit necinnosti, vypnuti serveru), zapisovaci nastroj mutaci uz neodesle — kontroly
a cteni pred zapisem (vcetne prochazeni ucetnich let u `delete_*`) se ukonci a nic se do Money neposle.
Mutace, ktera uz odesla, se nerusi: dokonci se vcetne kontroly importu a server zaloguje jeji GUID a agendu
(stderr), aby sel stav dohledat pres `check_import_status`.

**Nezname klice se u zapisu odmitnou** (#46). Argument `create_*` / `update_*`, ktery nastroj nezna
(preklep jako `discount` misto `discountPercentage`, kdekoli — na nejvyssi urovni, ve vnorenem objektu
i v polozce `items[]`), skonci chybou „Nezname pole items[0].discount — nic se neodeslalo." se seznamem
povolenych poli; do Money se nic neodesle. Klice, ktere vraci odpovidajici cteci nastroj
(`get_*`, u ciselniku bez `get_*` jejich `list_*`), se resi jen na urovni, kde je `get_*` vraci (#50, rozhodnuti 16):

- **Pole jen ke cteni** – nemaji protejsek ve vstupnim typu mutace (`id`, vypoctene castky, `lastChange…`,
  `__typename`, …) – se tise vynechaji. Seznam se odvozuje ze schematu (`src/helpers/write-inputs.generated.ts`,
  `npm run generate:write-inputs -- docs/schema.graphql`, test hlida aktualnost).
- **Odkazy se prevedou na parametry**: `centre { shortCut }` → `centreShortCut`, `jobOrder`, `operation`,
  `warehouse { code }` → `warehouseCode`, `article { guid }` → `articleGuid`, `priceLevel { shortCut }` →
  `priceLevelShortCut`, `accountAssignment { accountAssignmentAcc { shortCut } }` → `accountAssignmentShortCut`,
  `vatClassification`, `currency { code }` → `currencyCode`, `payOn` / `payFrom` → `paymentAccountShortCut`, …
  Nazev, popis a ID odkazovaneho zaznamu se nezapisuji. Odkaz a parametr s ruznou hodnotou → chyba, nic se neodesle.
  Stejne se prevedou zplostele adresy (#57): `partnerAddress { businessAddress { name street … } company { guid } }`
  faktur → `partnerAddress.name` / `street` / `municipality` / `postalCode` / `countryName` / `guid`,
  `businessAddress` z `get_company` → `name` / `street` / `municipality` / `countryName`, `partnerAddress` objednavek,
  skladovych a ucetnich dokladu → `partnerName` / `partnerIdentificationNumber` / `partnerIco`, `email` / `phoneNumber`
  faktury → `partnerAddress.email` / `phoneNumber`.
- Pole lisici se od parametru jen velikosti pismen (`shortcut` z `get_article` → `shortCut`, #51) se prevede stejne.
- **Prazdne hodnoty** (`null`, `[]`, objekt samych `null`) z `get_*` se vynechaji; parametr zadany jako `null`
  se bere jako nezadany – pole se nezmeni (#53). Prazdne retezce `update_*` dal odmita (#28), z `get_*` je vynech.
- **Zapisovatelna data, pro ktera nastroj nema parametr** (napr. neprazdne `vatRateSummary`, `numericalSerie`
  u `update_*`, `constantSymbol`, `plu` nebo `serialNumber` polozky). Patri sem i pole, ktera Money zapisuje jinou
  cestou nez svym nazvem (#57): kurz dokladu bez parametru kurzu (→ `currency.exchangeRate`), `email` / `phoneNumber`
  dokladu (→ `partnerAddress.*`), `userField1–3` objednavek (→ `userFields`), PSC a zeme adresy. Hlaska uvede
  cestu, kterou je Money zapisuje, pripadne parametr, ktery hodnotu zapisuje v jine podobe (`definitionSalePrices`
  → `salePrices`):
  - `update_*` (#54, rozhodnuti 17): update je zmenit neumi, proto se porovnaji s ulozenym zaznamem (cteni pred
    zapisem je nacte spolu s klicem). **Shoda → tise se vynechaji**, rozdil → chyba „Pole X (ulozeno …, zadano …)
    nejde pres update_* zmenit — nic se neodeslalo". Zaznam z `get_*` tak lze predat do `update_*` beze zmeny.
    Objekt se porovnava jen v zadanych polich, cisla ciselne, seznamy po prvcich.
    Polozky nemaji v API identifikator (`id` / `guid`), proto se s ulozenymi paruji podle poradi (#55): kazda
    zadana polozka s takovymi poli se hleda mezi dalsimi ulozenymi polozkami v poradi, takze smazana nebo vlozena
    polozka uprostred ani nova polozka (bez techto poli) porovnani neposune; prehazene poradi skonci chybou.
    V chybe u nesparovane polozky je „ulozeno" hodnota ulozene polozky **na stejnem indexu** (ne sparovane).
    **Zname omezeni:** bez identifikatoru nejde poznat, ktera polozka se smazala. Ulozeno `[P1, P2, P3]`, zadano
    `[P2, P3]` se sparuje (P2 a P3 se najdou dal v poradi), projde jen s upozornenim a P1 se nahrazenim polozek
    smaze; zda to byl zamer, nastroj neoveri. Pri mazani polozek proto zkontroluj vysledek pres `get_*`.
    Shodna pole polozek se neodeslou; protoze se polozky pri uprave nahrazuji cele, odpoved obsahuje upozorneni,
    ze je Money u novych polozek nemusi zachovat. Update, ktery krome klice nese jen takova pole, se nejdriv
    porovna (lisici se pole → „nejde pres update_* zmenit"), teprve pak se odmitne jako update bez zmeny (#55).
  - `create_*`: odmitnou se s napovedou (jinak by se tise ztratila); kurz domaci meny 0 / 1 dokladu bez parametru
    kurzu se vynecha. Vyjimkou je identifikator `guid` zaznamu
    i prvku jeho seznamu (napr. pobocky firmy, #55): kopie zaznamu je novy zaznam, `guid` z `get_*` se proto tise
    vynecha (nesmi se sparovat s originalem).
- **Identifikatory zaznamu z kopie** (`id`, `year`, `guid` na nejvyssi urovni, pro ktere `update_*` nema parametr,
  #61): `update_*` hleda zaznam jen podle klice (cislo dokladu, zkratka, …), identifikatory nezapisuje, ale porovna
  je se zaznamem nalezenym klicem. Shoda → vynechaji se, rozdil → chyba „Kopie patri k jinemu zaznamu – klic se
  zmenit neda … nic se neodeslalo" (kopie jineho dokladu se zmenenym cislem by jinak prepsala hlavicku i polozky
  toho dokladu). Klic existujiciho zaznamu pres update zmenit nejde.
- **Cislo dokladu v `create_*`** (#64, rozhodnuti 19): `create_*` dokladu s parametrem `documentNumber`
  (faktury, pokladni, bankovni a interni doklady, ostatni zavazky a pohledavky, objednavky, nabidky, poptavky
  a skladove doklady) pred zapisem prectenim overi, zda doklad s timto cislem v cilovem ucetnim roce uz existuje.
  Cilovy rok = parametr `year`, jinak ucetni rok data dokladu (`dateOfIssue`, `dateOfAccountingEvent`, `dateOfTaxing`,
  `dateOfStockMovement` – kazdy zadany rok zvlast, podle obdobi z `list_years`, jinak kalendarni rok), jinak
  aktualni ucetni rok agendy. Doklad se do Money vzdy zapise do roku `year`, jinak do ucetniho roku data ucetniho
  pripadu / vystaveni / DUZP, jinak do aktualniho roku – posila se jako `definitionXMLTransfer.year` (#70, #73), i bez
  `documentNumber`. Bez nej Money zapise kazdy novy doklad do aktualniho roku agendy bez ohledu na datum (overeno:
  FV s datem 2025 skoncila v 2026 a prepsala tamni FV se stejnym cislem). Kdyz Money presto zapis sparuje
  s existujicim zaznamem (vystupni zprava importu hlasi `Update`), je odpoved chyba „PREPSALO existujici …“. Existuje → chyba „Doklad (…) s cislem X v roce Y uz existuje … — nic se do Money
  neodeslalo. Cislo vynech (Money prideli nove z ciselne rady), nebo zadej jine" (kopie z `get_*` by mohla prepsat
  original nebo zalozit duplicitu; cislo dokladu je parovaci klic XML importu). Smazane doklady se nepocitaji.
  Kdyz kontrola neprobehne (chyba cteni, neznamy rok), zapis se take odmitne. Bez `documentNumber` se nic necte.
- **Parovaci klic v ostatnich `create_*`** (#68, #69, rozhodnuti 21): kazdy dalsi `create_*`, jehoz argumenty nesou
  parovaci klic XML importu, pred zapisem prectenim overi, ze zaznam s timto klicem neexistuje: rocni ciselniky
  (stredisko, cinnost, zakazka, uctovani DPH, predkontace, ucetni pohyb, bankovni ucet / pokladna podle zkratky,
  ucet podle cisla) a inventurni doklady v cilovem ucetnim roce (`year`, jinak aktualni rok agendy); cleneni DPH
  (zkratka + platnost od), parametr (nazev), firma (ICO, kod), artikl (GUID, carovy kod, katalog, PLU; zkratka ne – neni zarucene unikatni)
  a skladova zasoba (artikl + sklad) bez roku. Existuje → chyba „<zaznam> uz existuje — nic se do Money
  neodeslalo. Pro zmenu existujiciho zaznamu pouzij update_*, nebo zvol jiny klic"; chyba cteni → „Zkus to znovu."
  Prazdny retezec (i jen z mezer) v nepovinnem klici (ICO, kod firmy, GUID / carovy kod / katalog / PLU artiklu) se
  bere jako nezadany klic (kopie firmy bez ICO projde). Prazdny povinny klic (zkratka / cislo uctu rocniho ciselniku,
  nazev parametru, artikl a sklad zasoby, zadane `documentNumber`) a jakykoli klic s mezerou na zacatku nebo na konci
  se odmitnou, nic se neodesle (#71): kontrola porovnava presnou hodnotu, kdezto `update_*`/`delete_*` paruji klice
  bez okrajovych mezer. Rocni `create_*` zapise vzdy do zadaneho `year` (jinak aktualniho roku agendy). Klic s vice
  shodami, nez kontrola nacte, nebo nejednoznacny artikl / sklad u zasoby → trvala chyba „klic neni jednoznacny
  (nalezeno N) — nic se neodeslalo" (bez rady zkusit znovu).
  Vyjimka: `create_wage` – API nema dotaz na mzdy (#23), existenci mzdy za mesic nejde overit (popis nastroje
  na to upozornuje).
- **`null` nic nemaze**: pole zadane jako `null` je pro `update_*` nezadane, hodnota v Money zustane (#53).
  Mazani hodnot update nepodporuje; prazdne retezce odmita (#28).
- Neznamy klic uvnitr jakehokoli odkazu (`centre: { shortCut: "S1", foo: "x" }`, i ve zplostele adrese) se
  odmitne „Nezname pole centre.foo — nic se neodeslalo"; z odkazu se tise vynechaji jen pole, ktera `get_*` na te
  urovni vraci (nazev, ID odkazovaneho zaznamu). Odkaz bez klice (`partnerAddress.company` bez `guid`) se odmitne
  s parametrem celou cestou (`partnerAddress.guid`). Vazbu dokladu na firmu (`partnerAddress.company { id }`
  objednavek, nabidek a poptavek) `update_*` porovna s ulozenou (jina firma → chyba), `create_*` ji vynecha.
- Odkaz zadany samotnou hodnotou (`items[0].centre: "S1"`) se odmitne s radou zadat parametr (`centreShortCut`)
  nebo objekt `{ shortCut: … }`, jak ho vraci `get_*`. Predkontace z `get_*` muze byt `accountAssignmentAcc`
  (podvojne ucetnictvi) i `accountAssignmentTr` (danova evidence); obe se prevedou na `accountAssignmentShortCut`.
- Kurz (`exchangeRate`, `exchangeRateAmount`) faktur, objednavek, nabidek a poptavek (#57) se zapisuje jen spolu
  s `currencyCode` (`CurrencyRefInput`).
  Kurz bez `currencyCode` se nikdy tise nezahodi (#55): u `create_*` se odmitne, nic se neodesle; hodnoty domaci
  meny 0 a 1, ktere `get_*` vraci u faktury bez cizi meny (`currency` prazdne), se vynechaji. U `update_*` se kurz
  bez `currencyCode` porovna s ulozenym zaznamem (rozhodnuti 17): shoda → vynecha se, rozdil (napr. 100 → 1 u
  faktury v cizi mene) → chyba „… se zapisuje jen spolu s currencyCode — nic se neodeslalo". Kopie faktury
  v cizi mene nese `currency.code` → `currencyCode`, takze projde.

Pole polozky zapsane na nejvyssi urovni (napr. `discountPercentage` u faktury) nebo pole
hlavicky v polozce skonci chybou „Nezname pole", ne tichym zahozenim.

Stejne se neznamy klic odmitne i u `delete_*` (#52): preklep v `year` (`yaer`, `rok`, …) by se jinak zahodil
a mazani by sahlo na zaznam z vychoziho aktualniho ucetniho roku. Z `get_*` se do mazani nic nekopiruje,
takze se tu zadne klice tise nevynechavaji. `year: null` u `delete_*` znamena „bez year" (vychozi aktualni
ucetni rok s kontrolou ostatnich let), stejne jako vynechany `year`.

`create_*` rocnich ciselniku (`create_centre`, `create_operation`, `create_vat_accounting_acc/tr`,
`create_bank_account_cash_box`, `create_job_order`, od #69 i `create_stock_taking_document`) maji volitelny
parametr `year`: jejich vstupni typ rok nema, posle se proto v definici XML prenosu (`definitionXMLTransfer:
{ shortCut, year }`, stejne jako u `update_*`, #11). Bez `year` se pouzije aktualni ucetni rok agendy (posledni
z `list_years`) – v nem se overi klic a do nej se zapise (#69); ucetni rozvrh, predkontace a ucetni pohyby poslou
rok primo v zaznamu.

### Definice XML prenosu

Money S3 kazdy zapis (create/update) importuje pres **definici XML prenosu**. Schema API
urcuje pro kazdou mutaci vychozi zkratku (napr. `_FP+FV` faktury, `_ADR` adresar, `_PH+ZV`
zavazky/pohledavky, `_S` skladove doklady, `_O+P+N` objednavky/nabidky/poptavky, `_MZDY` mzdy);
vychozi zkratka je uvedena v popisu kazdeho zapisoveho nastroje.

- Kazdy zapisovy nastroj `create_*` / `update_*` prijima volitelny parametr `definitionShortcut`
  (napr. kdyz agenda vychozi definici nema nebo ma byt pouzita jina — treba kopie definice
  s „nove zaznamy → chyba" pro update, viz nize). Posle se jako `definitionXMLTransfer: { shortCut }`.
- Bez parametru se definice u vetsiny nastroju neposila a Money pouzije vychozi zkratku ze
  schematu. Vyjimkou jsou updaty ciselniku vedenych po ucetnich letech (#11) a updaty dokladu
  (#67): ty posilaji vzdy `{ shortCut, year }` — se zadanou zkratkou, bez parametru s vychozi — viz nize.
- Zkratka se predem neoveruje (jen orez mezer, 1–50 znaku) — neexistujici odmitne Money pri
  importu; existujici, ale nevhodna definice (napr. exportni nebo pro jiny typ zaznamu) se nezachyti.
- `list_xml_transfer_definitions` vypise definice aktivni agendy, `check_xml_transfer_definitions`
  (jen cte) porovna vychozi zkratky vsech mutaci s agendou (stav `OK` / `MISSING` / `EXPORT_ONLY`).
- Totez z prikazove radky (jen cteni, stejne `MONEY_S3_*` promenne jako server). Jde o zivou
  kontrolu proti Money S3 (neni soucasti CI): bez prihlasovacich udaju `MONEY_S3_DOMAIN`,
  `MONEY_S3_CLIENT_ID`, `MONEY_S3_CLIENT_SECRET` a `MONEY_S3_APP_ID` skonci chybou konfigurace:

```bash
npm run check:definitions                       # agenda z MONEY_S3_AGENDA_GUID
npm run check:definitions -- --agenda <GUID>    # konkretni agenda (lze opakovat)
npm run check:definitions -- --all              # vsechny agendy dostupne pro API klic
npm run -s check:definitions -- --json          # strojove citelny vystup (-s: bez hlavicek npm)
```

Navratovy kod: `0` vse nalezeno, `1` nektera vychozi definice chybi, `2` chyba spojeni/pouziti.
Kontrola proti agende INTEVIA zatim neprobehla (vysledek se zapise do #3).

### Bezpecne aktualizace (update_*)

Update mutace Money S3 hledaji zaznam podle klice (zkratka, cislo dokladu, GUID,
artikl + sklad…). Kdyz klic nic nenajde, muze XML definice prenosu **zalozit novy
zaznam**. Proto kazdy `update_*` nastroj pred zapisem:

1. **Odmitne prazdne hodnoty** — prazdny retezec nebo prazdny seznam kdekoli v
   argumentech. Pole, ktere nechcete menit, vynechte; mazani hodnot update nepodporuje.
2. **Odmitne update bez zmeny** — kdyz by se kromě klice nic neposlalo.
3. **Nacte zaznam podle klice** a pokracuje jen kdyz existuje prave jeden (smazane
   doklady se nepocitaji). Ciselniky vedene po ucetnich letech (strediska, cinnosti,
   zakazky, ucty, predkontace, ucty DPH, bankovni ucty/pokladny, ucetni pohyby) smi
   existovat ve vice letech, ale nejvys jednou v kazdem roce.
4. U ciselniku vedenych po letech **overi cilovy ucetni rok** (viz nize), u dokladu
   **posle zapis do roku nalezeneho dokladu** (viz nize).
5. Teprve pak posle mutaci. Nacteni zaznamu i zapis (vcetne overeni importu) jdou
   vzdy do stejne agendy — te, ktera byla aktivni na zacatku volani.

#### Ciselniky vedene po ucetnich letech (#11)

Tyka se nastroju `update_centre`, `update_operation`, `update_job_order`,
`update_account_chart`, `update_account_movement`, `update_account_assignment_acc/tr`,
`update_vat_accounting_acc/tr` a `update_bank_account_cash_box`. Jejich update vstupy
rok nemaji, zaznam se v Money paruje jen podle zkratky (u uctu podle cisla uctu).

- Nastroje maji volitelny parametr `year` (cele cislo). Bez nej se pouzije **aktualni
  ucetni rok agendy** = posledni rok, ktery vraci `list_years` (ne kalendarni rok).
- Zaznam musi v cilovem roce existovat. Kdyz zkratka existuje jen v jinem roce, update
  se **odmitne** a nic se neodesle, napr. „Zkratka "STR1" existuje jen v roce 2025;
  v roce 2026 by Money zalozil novy zaznam." Pro upravu zaznamu ve starsim roce zadejte
  `year`.
- Cilovy rok se posila i do Money v `definitionXMLTransfer: { shortCut, year }`
  (`DefinitionXMLTransferRefInput.year` ze schematu), aby Money importoval do stejneho
  roku, ktery server overil. Zkratka = hodnota parametru `definitionShortcut`, pokud ji
  zadate, jinak vychozi definice mutace.

#### Doklady vedene po ucetnich letech (#67)

Tyka se `update_issued_invoice`, `update_received_invoice`, `update_cash_voucher`,
`update_bank_statement`, `update_internal_document`, `update_liability`, `update_receivable`,
sesti `update_*` objednavek, nabidek a poptavek, sesti `update_*` skladovych dokladu
a `update_stock_taking_document`. Vstupy vetsiny techto mutaci rok nemaji a lookup hleda
doklad ve vsech letech; bez roku by Money import smeroval do vychoziho roku, kde doklad
z jineho roku neexistuje — mohl by tam zalozit novy doklad se stejnym cislem/GUIDem
a puvodni nechat beze zmeny (obdoba #11).

- Zapis se proto posila vzdy do **ucetniho roku nalezeneho dokladu**:
  `definitionXMLTransfer: { shortCut, year }` (zkratka = `definitionShortcut`, jinak vychozi
  definice mutace). Doklad z roku 2025 se tak upravi v roce 2025, i kdyz je aktualni rok 2026.
- Kdyz cteni rok dokladu nevrati, update se odmitne a nic se neodesle.
- `update_internal_document`, `update_liability` a `update_receivable` maji navic parametr
  `year`, ktery omezi hledani na dany rok (a posila se i ve vstupu).

**Doporuceni pro agendu:** zalozte si v Money S3 (Seznam XML prenosu) kopie
standardnich definic pro import techto ciselniku s nastavenim **„nove zaznamy →
chyba"** a pouzivejte je pro update (parametr `definitionShortcut`, #3). Money pak
neexistujici zaznam nezalozi ani v pripade, ktery kontrola pred zapisem nepokryje
(napr. zaznam smazany mezi kontrolou a importem).

U updatu identifikovanych GUIDem (faktury, pokladni doklady, firmy, artikly) musi
zaznam s timto GUIDem existovat. Pokud update posila i dalsi pole, podle kterych muze
Money zaznam parovat (u firmy IČO a kod, u faktur a pokladnich dokladu cislo dokladu,
u artiklu carovy kod, katalog a PLU), nesmi ukazovat na jiny zaznam — jinak se update
odmitne. V kazdem odmitnutem pripade se do Money nic neodesle.

Omezeni:

- `update_wage` overi jen existenci zamestnance, ne mzdy za zadany rok a mesic (API
  nema dotaz na mzdy). Neexistujici mesic muze Money podle definice prenosu zalozit.
- Ciselniky vedene po letech: jak Money nalozi s rokem v `definitionXMLTransfer`,
  urcuje Money/definice; plnou jistotu da az definice s „nove zaznamy → chyba" (vyse).
- Update skladovych dokladu meni jen popis (`description`) a nadpis (`documentTitle`): Money pri
  oprave skladoveho dokladu polozky, skladove pohyby ani ostatni udaje hlavicky nemeni (overeno
  v testovaci agende, #24). Nastroj proto polozky neprijima a posila `items: []`.
- Objednavka/nabidka/poptavka se skladovou polozkou: Money pri oprave polozky nemeni a z hlavicky
  prevezme jen popis, poznamku a texty pred a za polozkami — ostatni udaje i `items` se odmitnou (#24).
- Artikl Money paruje podle katalogoveho cisla, caroveho kodu nebo PLU, ne podle GUID: server
  k `articleGuid` doplni klice artiklu; artikl bez nich zapsat nejde (#24).
- Faktura se skladovou polozkou: Money pri oprave polozky ani skladove pohyby nemeni a z hlavicky prevezme
  jen popis a texty pred a za polozkami (vydana) / popis a poznamku (prijata) — ostatni udaje i `items`
  se odmitnou, nic se neodesle (overeno v testovaci agende, #24).
- Polozky v uprave faktur a objednavek/nabidek/poptavek (bez skladovych polozek) se NAHRAZUJI cele: posli kompletni
  polozky (faktury: `amount`, `unitPriceHc`, `vatRate`, `priceType`; objednavky totez), `items: []`
  je chyba. Kdyz menis jen hlavicku, `items` vynech. U objednavek/nabidek/poptavek je
  `dateOfIssue` v uprave volitelne a posila se jen kdyz je zadane.
- Doklad, jehoz cislo se opakuje ve vice ucetnich letech, update odmitne jako
  nejednoznacny: rok se bere z nalezeneho dokladu a z klice nejde urcit, ktery z nich je
  spravny (u interniho dokladu, zavazku a pohledavky staci zadat `year`).

### Povinna pole dokladu (ucet uhrady, ciselna rada, predkontace)

Kdyz parametr vynechate, Money S3 pouzije prednastaveni XML definice prenosu. Standardni definice nove agendy ale casto nic neprednastavuji a Money pak import **odmitne**. Proto nastroje dokladu nabizeji:

| Parametr | GraphQL pole | Nastroje | Ciselnik |
|----------|--------------|----------|----------|
| `paymentAccountShortCut` | `payOn` (vydana faktura), `payFrom` (prijata faktura, zavazek) | create/update faktur a zavazku | `list_bank_account_cash_boxes` |
| `cashBoxShortCut` / `bankAccountShortCut` | `cashBox` / `bankAccount` | create/update pokladnich a bankovnich dokladu | `list_bank_account_cash_boxes` |
| `numericalSeriePrefix` | `numericalSerie.prefix` | vsechny create nastroje dokladu (faktury, zavazky, pohledavky, interni, banka, pokladna, sklad, objednavky) | `list_numerical_series` |
| `accountAssignmentShortCut` | `accountAssignment` | create/update faktur, zavazku, pohledavek, internich, bankovnich a pokladnich dokladu | `list_account_assignments_acc` / `_tr` |
| `vatClassificationShortCut` | `vatClassification` | dtto | `list_vat_classifications` |
| `dateOfTaxing` (DUZP) | `dateOfTaxing` | create/update faktur, zavazku, pohledavek, internich, bankovnich a pokladnich dokladu | — |

- `create_issued_invoice` s predkontaci bez cleneni DPH server odmitne jeste pred odeslanim (Money by vratil chybu -37094).
- Pohledavky ucet uhrady nemaji — schema Money S3 ho u `ReceivableInput` nenabizi.
- Pri odmitnutem importu s chybou -37120 / -35500 (chybi ucet), -50001 (chybi ciselna rada) nebo -37094 (chybi cleneni DPH) prida server k chybe napovedu, ktery parametr doplnit. Napoveda je i v `check_import_status` (pole `napoveda`). Paruje se jen podle kodu chyby a presne hlasky „musite uvest zkratku uctu nebo pokladny“, ne podle obecnych slov.
- Prazdne zkratky (`""`) schema nastroju odmitne. `numericalSeriePrefix` update nastroje nenabizeji — ciselna rada se voli jen pri vytvoreni, zmena by mohla doklad preciselovat (#10).

### CZ/SK legislativa

Money S3 podporuje ceskou (CZ) i slovenskou (SK) legislativu. Nektera pole v GraphQL API jsou dostupna **pouze pro slovenskou legislativu** (napr. `vatPurpose`, `vatIdentificationNumberSk`) a nektera **pouze pro ceskou** (ciselnik `employmentCode` = nastroj `list_employment_codes`, pole `idReport`). Na agende druhe legislativy API vrati chybu `"Member is available only for 'Sk' legislation"` (resp. `'Cz'`).

Server tuto situaci resi automaticky:

1. Prvni dotaz na agendu odesle vsechna pole (predpoklada SK)
2. Pokud API vrati chybu SK-only pole, SK pole se z dotazu odstrani a pozadavek se zopakuje. Odstranuji se jen pole, ktera jsou SK-only **na danem typu** (podle schematu produkcniho Money S3 v `docs/schema.graphql`) – napr. priznak `isSimplifiedTaxReceipt` u pokladnich dokladu a vydanych faktur nebo `vatIdentificationNumberSk` u adres internich dokladu a pohledavek/zavazku zustava i na CZ agende
3. Agenda se oznaci jako CZ az kdyz opakovany dotaz uspeje; dalsi dotazy uz SK pole neobsahuji
4. Chyba CZ-only pole agendu nikdy neprepise: `list_employment_codes` na SK agende vrati srozumitelnou hlasku, vnorena CZ-only pole se z dotazu vynechaji
5. Jine chyby obsahujici slovo „legislation“ detekci neovlivni
6. Zapisy (mutace) se kvuli chybe legislativy nikdy neopakuji — vrati se ceska hlaska a agent stav overi pres `list_*`/`get_*`
7. Kdyz Money odmitne i pole, ktere mapa SK poli povazuje za platne na CZ (zastarala mapa), dotaz se jeste jednou zopakuje bez vsech poli se SK nazvem a odpoved nastroje dostane pole `warning` — data mohou byt neuplna, mapu je treba pregenerovat
8. Nastroj `list_vat_purposes` (ciselnik ucelu DPH) je jen pro SK agendy; na agende zname jako CZ vrati ceskou hlasku bez volani API

Seznam SK/CZ-only poli je generovany soubor `src/helpers/sk-fields.generated.ts` (`npm run generate:sk-fields -- <schema.graphql>`).

Legislativu lze vynutit pres env promennou `MONEY_S3_LEGISLATION=CZ` (nebo `SK`). Pokud neni nastavena, detekuje se automaticky.

Automaticka detekce si ale pamatuje jen CZ — agenda „znama jako SK" vznikne jen pres `MONEY_S3_LEGISLATION=SK`. Bez ni se CZ-only dotazy (napr. `list_employment_codes`) na SK agende neodmitnou predem, ale odeslou se a srozumitelna hlaska (resp. vynechani vnorenych CZ-only poli) prijde az po odpovedi Money (bod 4).

Aktualni legislativu agendy zjistite nastrojem `get_current_agenda`.

## Reseni potizi

### "Chyba autentizace"
- Overite spravnost `MONEY_S3_CLIENT_ID` a `MONEY_S3_CLIENT_SECRET`
- Overite, ze API klic je aktivni v Money S3
- Pro ROPC flow: uzivatelske jmeno nesmi obsahovat mezery

### "Agenda neni nastavena"
- Nastavte `MONEY_S3_AGENDA_GUID` v env, nebo pouzijte nastroj `list_agendas` a nasledne `switch_agenda`
- V HTTP rezimu je agenda vazana na MCP session — po restartu serveru nebo vyprseni session (`MCP_SESSION_TTL_MINUTES`, vychozi 30 min) zacina
  nova session znovu s `MONEY_S3_AGENDA_GUID`, a `switch_agenda` je treba zavolat znovu

### "GraphQL chyba"
- Skontrolujte, ze aktivni agenda je platny GUID existujici agendy
- Overite, ze API klic ma opravneni k dane agende

### "API_VERSIONING_MISSMATCH" nebo "Uzivatel nebyl prihlasen"
- Restartujte Windows sluzbu **S3Api** (v Task Manager / Services) — resi 99% pripadu
- V extremnim pripade: odhlaste vsechny uzivatele Money S3, vypnete Money, restartujte sluzbu
- Zkontrolujte stav v Money S3: Nastroje > S3api

### "Import nebyl dokoncen" / "stav se nepodarilo overit"
Zapis neselhal — je ve fronte importu a provede se pozdeji. **Neposilejte ho znovu**, vznikl by dvakrat.
Hlaska rozlisuje posledni stav importu:
- **`UNPROCESSED`** — frontu nikdo nezpracovava. Zkontrolujte, ze v Money S3 bezi uloha
  S3 Automatic „S3Api – fronta XML importu“ (*Nastroje > S3 Automatic*), viz [Predpoklady v Money S3](#predpoklady-v-money-s3).
  Jakmile se uloha rozbehne, zapis se provede sam.
- **`IN_PROCESS`** — Money S3 import prave zpracovava, jen pomalu.
- V obou pripadech overte vysledek nastrojem `check_import_status` s GUID z hlasky
  (u nedokonceneho importu vraci i pole `hint` s vysvetlenim).
- **`UNKNOWN`** ("stav se nepodarilo overit") — zapis byl prijat do fronty, ale dotazy na stav
  selhavaly (sit, timeout, 5xx) nebo Money S3 GUID jeste neznalo. Zapis se muze provest — take ho neposilejte znovu.
- Pri pomalem zpracovani lze zvysit `IMPORT_POLL_TIMEOUT_MS` (vychozi 45 s).
- "Import s GUID ... neexistuje nebo uz vyprsel" (`check_import_status`) — Money S3 GUID nezna
  (neplatny, expirovany, nebo tesne po zapisu jeste nezaregistrovany), nebo se ptate jine
  agendy, nez do ktere zapis sel — zadejte `agendaGuid` z odpovedi zapisu.

### Server se nespusti
- Overite, ze mate Node.js >= 20 (`node --version`)
- Overite, ze jsou nainstalovane zavislosti (`npm install`)
- Overite, ze projekt je sestaven (`npm run build`)

## Skripty

| Skript | Popis |
|--------|-------|
| `npm run build` | Sestavi TypeScript do `dist/` |
| `npm start` | Spusti server (produkce) |
| `npm run dev` | Spusti server s automatickym reloadem (vyvoj) |
| `npm run typecheck` | Zkontroluje typy bez sestaveni |
| `npm run lint` | Spusti ESLint (`src/`, `scripts/`, `test/`) |
| `npm test` | Sestavi projekt a spusti testy (`node:test`, `--expose-gc`) proti falesnemu Money S3 |
| `npm run build:assets` | Zkopiruje `src/assets` do `dist/assets` (soucast `build`) |
| `npm run check:build-twice` | Sestavi projekt dvakrat a overi, ze se `dist/assets/assets` nevnori a `dist/assets` odpovida `src/assets` (#13) |
| `npm run check:contract` | Overi vsechny GraphQL dokumenty a pozadavky vsech nastroju (vcetne promennych a enumu) proti `docs/schema.graphql`, na SK i CZ agende |
| `npm run check:audit` | `npm audit --omit=dev` nad `package-lock.json`: selze na kazde zname zranitelnosti produkcnich zavislosti mimo vyjimky v `scripts/check-audit.mjs` (#63) |
| `npm run introspect` | Obnovi `docs/schema.graphql` z ziveho API (`MONEY_S3_DOMAIN=... npm run introspect`, rucne) |

## Testy a kontraktni kontrola

Testy ani kontraktni kontrola **nekomunikuji s realnym Money S3**. `scripts/fake-money.mjs`
nahradi `fetch`, odpovida na OAuth i GraphQL endpoint syntetickymi daty a kazdy pozadavek
vykona proti `docs/schema.graphql` s mock resolvery — odpoved ma tedy presne tvar podle
schematu a neplatny dotaz nebo promenna skonci chybou GraphQL jako v produkci.

- `npm run check:contract` zavola kazdy nastroj (vsechny argumenty, jen povinne a kazdou
  hodnotu kazdeho enum argumentu) a overi odeslany dokument **i promenne** (vstupni typy,
  enumy, skalary `UUID`/`Date`/`Decimal`) proti schematu. Druhy beh simuluje ceskou agendu:
  falesne API odmitne kazde SK-only pole a nastroj musi uspet po automatickem odstraneni.
- `npm test` overuje chovani klienta a nastroju (import polling, chyby, 401 + obnova tokenu,
  prepinani agendy, CZ/SK legislativa) a regrese nalezene kontrolou.
- `test/agenda-sessions.test.mjs` pousti skutecny HTTP transport s nekolika soubeznymi
  session na ruznych agendach a overuje, ze se agendy nikdy nekrizi (#1).
- `test/update-defaults.test.mjs` hlida, ze zadne `update_*` schema nema vychozi hodnoty
  (`.default()`) a ze update nikdy neposle `numericalSerie` (#10).
- `test/tools.test.mjs` porovnava nazvy a titulky vsech nastroju se snapshotem
  `test/tool-titles.snapshot.json` (jedine misto s presnym poctem nastroju). Po pridani
  nastroje nebo zmene popisu: `UPDATE_SNAPSHOTS=1 npm test` a zkontrolovat diff.
- `test/readme-counts.test.mjs` hlida pocty nastroju v tomto README (celkem i v nadpisech
  sekci katalogu) proti snapshotu — po pridani nastroje upravte i tabulku a cisla zde (#35).
- Testy nikdy necekaji pevny cas: `test/support/timing.mjs` ma `waitFor()` (cekani na
  podminku) a `virtualClock()` pro `waitForImport({ clock })` (#31).
- CI (`.gitlab-ci.yml`) spousti typecheck, lint, test (+ `check:build-twice`), check:contract, audit a docker build.
- Job `audit` (`npm run check:audit`, #63) hlida zname zranitelnosti produkcnich zavislosti.
  Vetsinou je opravi obnova lockfilu (`npm audit fix --omit=dev`); vyjimka smi byt jen
  s ticketem v `ALLOWED` (`scripts/check-audit.mjs`) – dnes zadna (zod 3 s GHSA-mrhx-c7xc-m3w5
  odstranil prechod na zod 4, #66). Strop delky vstupu (#65) zustava: kazdy seznam
  v argumentech kazdeho nastroje ma nejvys 1 000 polozek a kazdy retezec nejvys 10 000 znaku
  (`src/helpers/input-limits.ts`, v `inputSchema` jako `maxItems` / `maxLength`); delsi seznam se odmitne
  driv, nez se validuji jeho prvky. Audit potrebuje pristup k npm registry, takze novou advisory
  muze ohlasit i v MR, ktery zavislosti nemeni.

Po upgradu Money S3 obnovte schema (`npm run introspect`) a spustte `npm run check:contract`.

## Technicky stack

| Vrstva | Technologie |
|--------|-------------|
| Runtime | Node.js >= 20 |
| Testy | `node:test`, kontraktni kontrola pres `graphql` proti `docs/schema.graphql` |
| Jazyk | TypeScript 5.x (strict mode) |
| MCP SDK | `@modelcontextprotocol/sdk` |
| GraphQL klient | `graphql-request` |
| Validace | `zod` |
| Transport | stdio (Claude Desktop / CLI) nebo HTTP (Docker / sit) |
| Kontejnerizace | Docker (multi-stage Alpine build) |
| HTTP auth | Bearer token (`MCP_AUTH_TOKEN`, timing-safe porovnani) |

## Licence

MIT
