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

# Volitelne — import polling
IMPORT_POLL_TIMEOUT_MS=30000               # Max cekani na async import (ms)
IMPORT_POLL_INTERVAL_MS=1000               # Interval pollingu (ms)

# Volitelne — transport (Docker / HTTP)
MCP_TRANSPORT=stdio                        # "stdio" (vychozi) nebo "http" (Docker)
MCP_PORT=3000                              # Port pro HTTP rezim
MCP_HOST=127.0.0.1                         # Adresa pro naslouchani (vychozi 127.0.0.1; Docker obraz 0.0.0.0)
MCP_AUTH_TOKEN=                            # Bearer token pro HTTP auth — POVINNY, pokud MCP_HOST neni loopback
MCP_SESSION_TTL_MINUTES=30                 # Neaktivni HTTP session se po teto dobe uzavrou (vychozi 30)
MCP_MAX_SESSIONS=100                       # Max soubeznych HTTP session (nad limit vraci 503, vychozi 100)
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

Po restartu Claude Desktop se server automaticky spusti a zpristupni 187 nastroju.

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
- Pozadavek s neznamou / expirovanou `Mcp-Session-Id` dostane `404` (klient se znovu inicializuje), pozadavek bez session, ktery neni `initialize`, dostane `400` a nezanecha po sobe zadny server.
- Nad limit `MCP_MAX_SESSIONS` server odpovi `503` misto neomezeneho rustu pameti.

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

## Dostupne nastroje (187)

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

### Faktury (10 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_issued_invoices` | Vydane faktury s filtrovanim dle data, firmy, neuhrazene castky |
| `get_issued_invoice` | Detail vydane faktury vcetne polozek, plateb, DPH souhrnu |
| `create_issued_invoice` | Vytvori vydanou fakturu s polozkami |
| `update_issued_invoice` | Aktualizuje vydanou fakturu (identifikace pres GUID) |
| `delete_issued_invoice` | Smaze vydanou fakturu |
| `list_received_invoices` | Prijate faktury s filtrovanim dle data, firmy, neuhrazene castky |
| `get_received_invoice` | Detail prijate faktury |
| `create_received_invoice` | Vytvori prijatou fakturu |
| `update_received_invoice` | Aktualizuje prijatou fakturu |
| `delete_received_invoice` | Smaze prijatou fakturu |

### Adresaŕ firem (5 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_companies` | Firmy z adresare s filtrovanim dle ICO, nazvu, kodu |
| `get_company` | Detail firmy vcetne kontaktnich osob, pobocek |
| `create_company` | Vytvori novou firmu v adresari |
| `update_company` | Aktualizuje firmu |
| `delete_company` | Smaze firmu |

### Pokladna, banka, interni doklady (25 nastroju)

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
| `get_liability` | Detail zavazku |
| `create_liability` | Vytvori zavazek |
| `update_liability` | Aktualizuje zavazek |
| `delete_liability` | Smaze zavazek |
| `list_receivables` | Pohledavky |
| `get_receivable` | Detail pohledavky |
| `create_receivable` | Vytvori pohledavku |
| `update_receivable` | Aktualizuje pohledavku |
| `delete_receivable` | Smaze pohledavku |

### Sklad (42 nastroju)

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
| `create_received_slip` | Vytvori prijemku |
| `update_received_slip` | Aktualizuje prijemku |
| `delete_received_slip` | Smaze prijemku |
| `list_issued_slips` | Vydejky |
| `create_issued_slip` | Vytvori vydejku |
| `update_issued_slip` | Aktualizuje vydejku |
| `delete_issued_slip` | Smaze vydejku |
| `list_sale_slips` | Prodejky |
| `create_sale_slip` | Vytvori prodejku |
| `update_sale_slip` | Aktualizuje prodejku |
| `delete_sale_slip` | Smaze prodejku |
| `list_transfer_notes` | Prevodky |
| `create_transfer_note` | Vytvori prevodku |
| `update_transfer_note` | Aktualizuje prevodku |
| `delete_transfer_note` | Smaze prevodku |
| `list_received_delivery_notes` | Prijate dodaci listy |
| `create_received_delivery_note` | Vytvori prijaty dodaci list |
| `update_received_delivery_note` | Aktualizuje prijaty dodaci list |
| `delete_received_delivery_note` | Smaze prijaty dodaci list |
| `list_issued_delivery_notes` | Vydane dodaci listy |
| `create_issued_delivery_note` | Vytvori vydany dodaci list |
| `update_issued_delivery_note` | Aktualizuje vydany dodaci list |
| `delete_issued_delivery_note` | Smaze vydany dodaci list |
| `list_production_notes` | Vyrobni listy |
| `list_stock_takings` | Inventury |
| `list_stock_taking_documents` | Inventurni doklady |
| `create_stock_taking_document` | Vytvori inventurni doklad |
| `update_stock_taking_document` | Aktualizuje inventurni doklad |
| `delete_stock_taking_document` | Smaze inventurni doklad |
| `list_stock_taking_types` | Typy inventur |

### Objednavky, nabidky, poptavky (26 nastroju)

| Nastroj | Popis |
|---------|-------|
| `list_received_orders` | Prijate objednavky |
| `create_received_order` | Vytvori prijatou objednavku |
| `update_received_order` | Aktualizuje prijatou objednavku |
| `delete_received_order` | Smaze prijatou objednavku |
| `list_issued_orders` | Vydane objednavky |
| `create_issued_order` | Vytvori vydanou objednavku |
| `update_issued_order` | Aktualizuje vydanou objednavku |
| `delete_issued_order` | Smaze vydanou objednavku |
| `list_received_offers` | Prijate nabidky |
| `create_received_offer` | Vytvori prijatou nabidku |
| `update_received_offer` | Aktualizuje prijatou nabidku |
| `delete_received_offer` | Smaze prijatou nabidku |
| `list_issued_offers` | Vydane nabidky |
| `create_issued_offer` | Vytvori vydanou nabidku |
| `update_issued_offer` | Aktualizuje vydanou nabidku |
| `delete_issued_offer` | Smaze vydanou nabidku |
| `list_received_inquiries` | Prijate poptavky |
| `create_received_inquiry` | Vytvori prijatou poptavku |
| `update_received_inquiry` | Aktualizuje prijatou poptavku |
| `delete_received_inquiry` | Smaze prijatou poptavku |
| `list_issued_inquiries` | Vydane poptavky |
| `create_issued_inquiry` | Vytvori vydanou poptavku |
| `update_issued_inquiry` | Aktualizuje vydanou poptavku |
| `delete_issued_inquiry` | Smaze vydanou poptavku |
| `list_services` | Servisni doklady |
| `list_repairs` | Opravy |

### Ciselniky (51 nastroju)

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
| `list_employees` | Zamestnanci s filtrovanim dle jmena, osobniho cisla |
| `get_employee` | Detail zamestnance vcetne pracovnich pomeru |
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
| `check_import_status` | Zkontroluje stav asynchronniho importu podle GUID |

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
│   ├── queries/ (10 souboru)    # GraphQL dotazy dle domeny
│   └── mutations/ (8 souboru)   # GraphQL mutace dle domeny
├── tools/ (10 souboru)          # 187 MCP nastroju
├── helpers/
│   ├── types.ts                 # Sdilene typy, rozhrani a Zod schemata
│   ├── response.ts              # Standardizovane odpovedi + withErrorHandler
│   ├── mutation.ts              # Sdileny vzor mutace s kontrolou isSuccess
│   ├── import-poller.ts         # Polling stavu asynchronniho importu
│   ├── pagination.ts            # Prevod page/pageSize na skip/take
│   ├── filters.ts               # Sestaveni GraphQL filtru z jednoduchych parametru
│   └── legislation.ts           # Auto-detekce CZ/SK legislativy a filtrace poli
```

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
nezaregistrovany) toleruje a zkousi znovu. Pokud se stav do `IMPORT_POLL_TIMEOUT_MS`
nepodari overit, odpoved obsahuje GUID a varovani **NEPOSILEJ zapis znovu** (stav `UNKNOWN`,
pripadne `TIMEOUT` s poslednim znamym stavem) — vysledek overte pres `check_import_status`.

**Mutace se nikdy automaticky neopakuji**, pokud mohly dorazit do Money (timeout,
sitova chyba, HTTP 5xx) — vysledek je pak neznamy a opakovani by mohlo zalozit
duplicitni zaznam. Nastroj vrati chybu „Vysledek zapisu je neznamy" a agent ma stav
nejdriv overit prislusnym `list_*`/`get_*` nastrojem (GUID importu se po selhani prenosu
nevratil, `check_import_status` tu proto obvykle nepomuze).
Opakuje se jen pozadavek, ktery Money prokazatelne odmitlo (HTTP 401 po obnoveni
tokenu, chyba legislativy).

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
4. U ciselniku vedenych po letech **overi cilovy ucetni rok** (viz nize).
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
  (`DefinitionXMLTransferRefInput.year` ze schematu, zkratka = vychozi definice
  mutace), aby Money importoval do stejneho roku, ktery server overil.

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
- Update skladovych dokladu vyzaduje kompletni seznam polozek (`items`, viz vyse) — overeni
  chovani Money v testovaci agende je otevrene.
- Doklad, jehoz cislo se opakuje ve vice ucetnich letech, update odmitne jako
  nejednoznacny (vstupy update mutaci rok nemaji).

### CZ/SK legislativa

Money S3 podporuje ceskou (CZ) i slovenskou (SK) legislativu. Nektera pole v GraphQL API jsou dostupna **pouze pro slovenskou legislativu** (napr. `vatPurpose`, `vatIdentificationNumberSk`) a nektera **pouze pro ceskou** (ciselnik `employmentCode` = nastroj `list_employment_codes`, pole `idReport`). Na agende druhe legislativy API vrati chybu `"Member is available only for 'Sk' legislation"` (resp. `'Cz'`).

Server tuto situaci resi automaticky:

1. Prvni dotaz na agendu odesle vsechna pole (predpoklada SK)
2. Pokud API vrati chybu SK-only pole, SK pole se z dotazu odstrani a pozadavek se zopakuje. Odstranuji se jen pole, ktera jsou SK-only **na danem typu** (podle schematu Money S3 26.900) – napr. priznak `isSimplifiedTaxReceipt` u pokladnich dokladu a vydanych faktur nebo `vatIdentificationNumberSk` u adres internich dokladu a pohledavek/zavazku zustava i na CZ agende
3. Agenda se oznaci jako CZ az kdyz opakovany dotaz uspeje; dalsi dotazy uz SK pole neobsahuji
4. Chyba CZ-only pole agendu nikdy neprepise: `list_employment_codes` na SK agende vrati srozumitelnou hlasku, vnorena CZ-only pole se z dotazu vynechaji
5. Jine chyby obsahujici slovo „legislation“ detekci neovlivni
6. Nastroj `list_vat_purposes` (ciselnik ucelu DPH) je jen pro SK agendy; na agende zname jako CZ vrati ceskou hlasku bez volani API

Seznam SK/CZ-only poli je generovany soubor `src/helpers/sk-fields.generated.ts` (`npm run generate:sk-fields -- <schema.graphql>`).

Legislativu lze vynutit pres env promennou `MONEY_S3_LEGISLATION=CZ` (nebo `SK`). Pokud neni nastavena, detekuje se automaticky.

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
- Pri pomalem zpracovani lze zvysit `IMPORT_POLL_TIMEOUT_MS` (vychozi 30 s).
- "Import s GUID ... neexistuje nebo uz vyprsel" (`check_import_status`) — Money S3 GUID nezna
  (neplatny, expirovany, nebo tesne po zapisu jeste nezaregistrovany).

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
| `npm test` | Sestavi projekt a spusti testy (`node:test`) proti falesnemu Money S3 |
| `npm run check:contract` | Overi vsechny GraphQL dokumenty a pozadavky vsech nastroju (vcetne promennych a enumu) proti `docs/schema.graphql`, na SK i CZ agende |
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
- CI (`.gitlab-ci.yml`) spousti typecheck, lint, test, check:contract a docker build.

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
