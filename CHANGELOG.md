# Changelog

Všechny podstatné změny projektu jsou zaznamenány v tomto souboru.
Formát vychází z [Keep a Changelog](https://keepachangelog.com/cs/1.1.0/).

## [Unreleased]

### Bezpečnost dat

- **Update nástroje nikdy nezaloží nový záznam.** Každý `update_*` nástroj si před
  zápisem načte záznam podle klíče: neexistující nebo smazaný záznam → chyba, nejednoznačný
  klíč (víc záznamů, u číselníků víc záznamů v jednom účetním roce) → chyba; v obou
  případech se nic neodešle. U updatů identifikovaných GUIDem (faktury, pokladní
  doklady, firmy, artikly) musí záznam s tímto GUIDem existovat; další párovací pole,
  která update posílá (IČO a kód firmy, číslo dokladu, čárový kód / katalog / PLU
  artiklu), nesmí ukazovat na jiný záznam. Kód a GUID skladu u `update_warehouse_stock`
  musí patřit témuž skladu. (#5)
- Update nástroje odmítají prázdné řetězce a prázdné seznamy (dříve mohly v Money
  smazat hodnotu) a update, který kromě klíče nic nemění. (#5)
- Mutace se po timeoutu, síťové chybě nebo HTTP 5xx už nikdy neopakuje; nástroj vrátí
  „Výsledek zápisu je neznámý" s radou ověřit stav přes `list_*`/`get_*`. Opakuje se
  jen požadavek, který Money prokazatelně odmítlo (401, chyba legislativy). (#5)
- Načtení záznamu před zápisem, samotný zápis i ověření importu jdou vždy do stejné
  agendy — té, která byla v session aktivní na začátku volání; souběžný `switch_agenda`
  je nerozdělí. (#5)
- Update skladových dokladů dál vyžaduje kompletní seznam položek (rozhodnutí z #6);
  guard je kontroluje stejně jako ostatní pole. (#5)
- **Update ročních číselníků ověřuje účetní rok.** `update_centre`, `update_operation`,
  `update_job_order`, `update_account_chart`, `update_account_movement`,
  `update_account_assignment_acc/tr`, `update_vat_accounting_acc/tr` a
  `update_bank_account_cash_box` mají volitelný parametr `year` (výchozí = aktuální
  účetní rok agendy, poslední z `list_years`). Zkratka, která existuje jen v jiném roce,
  se odmítne („Zkratka X existuje jen v roce Y; v roce Z by Money založil nový záznam.")
  a nic se neodešle. Cílový rok se posílá i v `definitionXMLTransfer.year`. README
  doporučuje definice s „nové záznamy → chyba". (#11)

### Přidáno

- **Srozumitelné hlášky u zápisů, které visí ve frontě importu** (#2). Když import
  nedoběhne do `IMPORT_POLL_TIMEOUT_MS`, chyba nově rozlišuje stav:
  - `UNPROCESSED` — frontu nikdo nezpracovává; hláška vysvětlí, že zápisy zpracovává
    úloha S3 Automatic „S3Api – fronta XML importu“, že se zápis provede, jakmile úloha
    poběží, a výslovně řekne **neposílat zápis znovu** (vrací GUID).
  - `IN_PROCESS` — import se zpracovává, výsledek ověř přes `check_import_status`.
  - Timeout se už nehlásí jako „Import selhal“.
- `check_import_status` u stavů `UNPROCESSED` / `IN_PROCESS` vrací pole `hint` se stejnou nápovědou.
- README: sekce „Předpoklady v Money S3“ — úloha S3 Automatic je povinným předpokladem zápisů.
- **Kontraktní kontrola a testy bez produkčních dat** (#6). `npm run check:contract`
  ověří všech 186 GraphQL dokumentů a požadavky všech 187 nástrojů — dokument i proměnné
  (vstupní typy, hodnoty enumů, skaláry `UUID`/`Date`/`Decimal`) — proti
  `docs/schema.graphql`, a to na SK i simulované CZ agendě. `npm test` (`node:test`) běží
  proti falešnému Money S3 (`scripts/fake-money.mjs`), nikdy proti reálnému API.
  Převzato a upraveno z [hlebtkachenko/moneys3-mcp](https://github.com/hlebtkachenko/moneys3-mcp) (MIT).
- `npm run introspect` obnoví `docs/schema.graphql` ze živého API (ručně, jen `MONEY_S3_DOMAIN`).
- `eslint.config.js` (flat config) — `npm run lint` dosud padal; lintuje i `scripts/` a `test/`.
- GitLab CI (`.gitlab-ci.yml`): typecheck, lint, test, check:contract a docker build.
  `npm test` spouští `node --test test/*.test.mjs` (funguje i na Node 20/22 v CI; holý
  adresář `test/` umí až Node 23+). `.nvmrc` sjednocuje lokální Node s CI (22), docker job
  používá `docker:27-dind`.
- `update_*_order|offer|inquiry` upozorňují, že překlep v čísle dokladu může v Money založit
  nový doklad; `update_*` skladových dokladů upozorňují, že je nutné poslat kompletní položky.
- Kontraktní kontrola vede seznam známých odchylek (`KNOWN_CONTRACT_GAPS`): filtr
  `partnerIco` u objednávek/nabídek/poptávek/servisu/oprav posílá pole, které Money API
  nemá; zatím ponechán beze změny a opraví ho #15 (vyhledání firmy podle IČO).
- **MCP anotace a titulky u všech nástrojů** (#7). Nástroje se registrují přes
  `registerTool()` (helper `defineTool()`), každý má `title` a anotace `readOnlyHint`,
  `destructiveHint`, `idempotentHint`, `openWorldHint` odvozené z prefixu názvu —
  klient tak rozliší čtení (`list_*`, `get_*`, `check_*`) od zápisu a mazání.
- Proměnné `MCP_SESSION_TTL_MINUTES` (výchozí 30) a `MCP_MAX_SESSIONS` (výchozí 100,
  nad limit odpověď `503`) pro HTTP transport.
- `test/sdk.test.mjs`: anotace a titulky všech nástrojů, verze serveru a životní cyklus
  HTTP session včetně kontroly, že se heap po uzavření session vrátí na základ.

- **Prodejní ceny skladových zásob.** `update_warehouse_stock` a `create_warehouse_stock`
  přijímají `salePrices` (cenová hladina, cena, s/bez DPH, množstevní limit, měna,
  zaokrouhlení) a `salePricesOverrate`; mapuje se na `definitionSalePrices` v Money API.
- `get_warehouse_stock` vrací `definitionBasicSalePrice` a `definitionSalePrices`
  (hladiny, ceny, způsob výpočtu), aby šlo nastavené ceny ověřit.
- `update_warehouse_stock` umí identifikovat sklad i přes `warehouseGuid` — sklady
  bez vyplněného kódu nešlo dosud přes `warehouseCode` vůbec adresovat.

### Bezpečnost

- **HTTP transport je nově fail-closed.** Server dříve v HTTP režimu vždy naslouchal
  na `0.0.0.0` a bez nastaveného `MCP_AUTH_TOKEN` vystavil endpoint `/mcp` (všechny
  nástroje — faktury, mzdy, banka, sklad, účetnictví) komukoliv v síti bez ověření.
  - Nová proměnná `MCP_HOST` (výchozí `127.0.0.1`) určuje adresu pro naslouchání.
  - Bez `MCP_AUTH_TOKEN` na jiné než loopback adrese server odmítne nastartovat.
  - Bez tokenu na loopback adrese přijímá `/mcp` jen požadavky s lokální hlavičkou
    `Host` / `Origin` (ochrana proti DNS rebinding útokům z prohlížeče).
  - Děkujeme **Anasovi** (syedanasmohiuddinsyed@gmail.com) za nahlášení této zranitelnosti.
- Opraven pád serveru při požadavku s neplatnou hlavičkou `Host`.

### Opraveno

- **Detekce legislativy CZ/SK (#8).** CZ-only chyba na slovenské agendě (např.
  `list_employment_codes`) dřív agendu natrvalo označila jako CZ a všechny další dotazy
  pak tiše přicházely o SK pole (`vatIdentificationNumberSk`, `vatPurpose`…).
  - Rozpoznává se jen přesná hláška Money „available only for 'Sk' / 'Cz' legislation“
    (`classifyLegislationError()`); jiné chyby se slovem „legislation“ cache nemění.
  - Agenda se uloží jako CZ až po **úspěšném** opakování dotazu bez SK polí.
  - CZ-only chyba cache nemění: kořenový dotaz (`employmentCode`) vrátí českou hlášku,
    vnořené CZ-only pole (`idReport`) se ze selekce vynechá a dotaz se zopakuje.
    Na agendě známé jako SK se CZ-only kořenový dotaz vůbec neodešle.
  - Opakování po 401 prochází stejnou logikou (401 → nový token → SK chyba → CZ detekce),
    každý druh opakování nejvýš jednou; chyby z opakování jdou vždy přes `formatError()`.
  - Detekce i cache jsou vázané na agendu, na kterou požadavek skutečně šel (připnutou
    na začátku volání), ne na aktuálně aktivní agendu session.
  - Mutace se kvůli legislativě neopakují (odstranění SK polí z výstupní selekce je nezmění).
  - `test/legislation-detection.test.mjs`; seznamy SK/CZ-only polí se kontrolují proti
    `@legislationDirective` v `docs/schema.graphql`.
- **Polling importu už neztratí GUID zápisu (#9).** Když Money přijalo zápis do fronty
  (`isSuccess = true`), ale následné dotazy na stav importu selhaly (síť, timeout, 5xx)
  nebo `importStatus` vrátil `null`, agent dostal jen „Chyba: fetch failed“ nebo
  `TypeError` — bez GUID a bez varování, a zápis typicky zopakoval (duplicitní doklad).
  - Jednotlivé selhání dotazu na stav se toleruje a zkouší se znovu v dalším intervalu;
    `importStatus: null` (GUID ještě nezaregistrovaný) se bere jako „čeká“.
  - Po vyčerpání `IMPORT_POLL_TIMEOUT_MS` odpověď vždy obsahuje GUID, důvod a
    „NEPOSÍLEJ zápis znovu“ s odkazem na `check_import_status` (stav `UNKNOWN`, resp.
    `TIMEOUT` s posledním známým stavem). Polling navíc respektuje celkový timeout,
    i když je jednotlivý dotaz pomalý.
  - `check_import_status` s neznámým / expirovaným GUID vrací českou hlášku
    „Import s GUID … neexistuje nebo už vypršel.“ místo `TypeError`.
  - `ImportStatusResponse.importStatus` je typován jako nullable (dle schématu).
  - Testy s falešným Money: `test/import-poll-resilience.test.mjs`.
- **Aktivní agenda je nově vázaná na MCP session** (#1). V HTTP režimu sdílely všechny
  session jednu instanci `MoneyS3Client`, takže `switch_agenda` v jedné session přepnul
  agendu všem připojeným klientům — čtení i zápisy (faktury, skladové karty…) jiné session
  pak mohly skončit v cizí agendě. Každá session má teď vlastního klienta s vlastní agendou
  (`createSessionServer()`); nová session začíná s `MONEY_S3_AGENDA_GUID` (nebo bez agendy).
  Sdílený zůstává jen OAuth token a cache legislativy. Klient se uvolní spolu se session.
- Hlavičky `Authorization` / `AgendaId` se posílají s každým požadavkem zvlášť
  (`requestHeaders`, dříve sdílené `setHeaders()`), takže si je souběžné požadavky nemohou
  přepsat. Mutace a následné dotazování na stav importu běží vždy ve stejné agendě, i když
  se mezitím zavolá `switch_agenda`.
- `test/agenda-sessions.test.mjs`: souběžné session na různých agendách přes skutečný HTTP
  transport (čtení, zápisy i dotazování na stav importu), připnutí agendy během zápisu a
  uvolnění klientů po zavření session.

Chyby nalezené kontraktní kontrolou (#6) — všechny by v produkci skončily chybou GraphQL:

- **CZ agendy:** `stripSkFields()` odstraňovala jen 3 z 20 SK-only polí, takže
  `get_company`, `get_cash_voucher`, `get_internal_document`, `get_liability`,
  `get_receivable` a `list_shippings` na české agendě selhaly i po opakování. Nově se
  pole odstraňují přes AST podle úplného seznamu ze schématu; `list_vat_purposes`
  na CZ agendě vrátí srozumitelnou hlášku. Chyba opakovaného dotazu je nově čitelná.
- `update_issued/received_order|offer|inquiry` posílaly `id`/`year`, které vstup
  neobsahuje — doklad se nově identifikuje povinným `documentNumber`.
- `update_received/issued_slip`, `update_sale_slip`, `update_transfer_note`,
  `update_received/issued_delivery_note`: Money API vyžaduje `items` — parametr je povinný.
- `update_bank_statement` posílal `year`, které `UpdateBankStatement` nemá — parametr odstraněn.
- `update_wage` posílal `year`/`month` jako čísla, `UpdateWage` je vyžaduje jako text.
- `create/update_stock_taking_document`: `stockTakingDocumentId` je číslo, ne text.
- `create_parameter` posílal `note`, které `ParameterInput` nemá — parametr odstraněn.
- Číselníky (`*_vat_classification`, `*_vat_accounting_acc|tr`, `*_account_assignment_acc|tr`,
  `*_account_chart`, `*_account_movement`, `*_bank_account_cash_box`, `*_parameter`):
  `type`/`column` přijímaly libovolný text, Money API ale chce hodnotu enumu — nástroje
  nově nabízejí výčet platných hodnot.
- `update_vat_classification` (`shortCut`, `dateFrom`), `update_vat_accounting_acc|tr`
  a `update_bank_account_cash_box` (`shortCut`): klíčová pole jsou ve schématu povinná,
  nástroje je teď také vyžadují.
- `docs/schema.graphql` (2. 4. 2026) nešlo vůbec naparsovat — nahrazeno živým SDL
  Money S3 26.900 (z hlebtkachenko/moneys3-mcp, MIT) včetně `@legislationDirective`.
- `npm run build` při opakovaném běhu vytvářel `dist/assets/assets/`.
- **Životní cyklus HTTP session** (#7): session se při `DELETE`, po TTL, při zavření
  transportu i při ukončení serveru plně uvolní přes `McpServer.close()`. Požadavek,
  který neinicializuje session (stará session po restartu, chybějící `initialize`),
  už nevytváří nový `McpServer` — neznámá session dostane `404` (klient se znovu
  inicializuje), požadavek bez session `400`. Test ověřuje, že heap se po uzavření
  60 session vrátí na základ.
- Chyba při zpracování požadavku na `/mcp` už nemůže skončit neošetřeným odmítnutím
  promise (pád procesu) — klient dostane JSON-RPC chybu `500`.
- Verze serveru hlášená klientům se bere z `package.json` místo natvrdo `1.0.0`.
- **SK pole se odstraňují podle typu, ne podle jména (#18).** Na CZ agendě se dřív
  zahazovala i pole, která jsou na daném typu platná – `get_cash_voucher` a
  `get_issued_invoice` přicházely o příznak `isSimplifiedTaxReceipt`, `get_internal_document`,
  `get_receivable` a `get_liability` o DIČ (SK) partnera (`vatIdentificationNumberSk`).
  - Odstraňují se jen dvojice (typ, pole) s direktivou `@legislationDirective(SK)` ze
    schématu Money S3 26.900 (`docs/schema.graphql`), vygenerované do
    `src/helpers/sk-fields.generated.ts` (`npm run generate:sk-fields -- docs/schema.graphql`).
    Jmenný seznam `SK_ONLY_FIELDS` je zrušen; `npm test` a `npm run check:contract`
    hlídají, že vygenerovaná mapa odpovídá schématu a že na CZ agendě nezmizí žádné CZ pole.
  - U polí neznámých tomuto schématu se použije původní odstranění podle jména; když
    Money i tak odmítne SK pole, dotaz se jednou zopakuje bez všech polí se SK názvem.
  - `list_vat_purposes` v popisu uvádí, že je jen pro SK agendy; na agendě známé jako CZ
    vrátí českou hlášku „Číselník účelů DPH existuje jen v SK legislativě…“ bez volání API.

- Docker `HEALTHCHECK` volal `http://localhost:3000`, což se v Alpine překládá na `::1`,
  zatímco server poslouchá na IPv4 `0.0.0.0` — kontejner byl trvale `unhealthy`.
  Healthcheck teď volá `http://127.0.0.1:3000/health`.
- `.dockerignore` vylučoval neexistující `schema.graphql` (schéma je v `docs/`), takže
  celý adresář `docs/` včetně velkého `docs/schema.graphql` šel zbytečně do Docker
  build kontextu. Pravidlo nahrazeno vyloučením `docs/`, `scripts/` a `test/`
  (při buildu se nepoužívají); obsah obrazu se nemění.

### Změněno

- `@modelcontextprotocol/sdk` povýšeno z `^1.12.1` (instalováno 1.29.0) na `^1.32.2`,
  minimální `zod` je `3.25` (požadavek SDK). Přechod na zod 4 je samostatný krok.
- `src/index.ts` rozdělen na `server.ts` (továrna `McpServer`), `http.ts` (HTTP
  transport, auth, session) a `version.ts`.

### Nekompatibilní změny

- Parametry nástrojů opravené kontraktní kontrolou (viz Opraveno): `id`/`year` →
  `documentNumber` u aktualizace objednávek/nabídek/poptávek,
  povinné `items` u aktualizace skladových dokladů, enumy místo textu u číselníků.

- Docker obraz a `docker-compose.yml` nastavují `MCP_HOST=0.0.0.0` a vyžadují
  `MCP_AUTH_TOKEN` — bez něj kontejner nenastartuje (Compose skončí chybou už při
  `docker compose up`). Token vygenerujete příkazem `openssl rand -hex 32`.
- Lokální spuštění `MCP_TRANSPORT=http npm start` nově naslouchá jen na `127.0.0.1`;
  pro síťový přístup nastavte `MCP_HOST=0.0.0.0` spolu s `MCP_AUTH_TOKEN`.
- Prázdný řetězec už nelze použít k vymazání hodnoty — update ho odmítne. (#5)
