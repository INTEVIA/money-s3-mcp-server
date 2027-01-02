# Changelog

Všechny podstatné změny projektu jsou zaznamenány v tomto souboru.
Formát vychází z [Keep a Changelog](https://keepachangelog.com/cs/1.1.0/).

## [Unreleased]

### Přidáno

- **Živé nahrávky skutečného Money S3 API a replay test** (#78): `scripts/live/record.mjs` pustí skutečné nástroje
  (`dist/`) proti skutečnému API testovací agendy a nahraje každý GraphQL požadavek s odpovědí Money (scénáře
  `scripts/live/scenarios/`: všechna čtení, číselníky, doklady). Pojistky: nakonfigurovaná agenda musí být testovací,
  `switch_agenda` se odmítne a každý HTTP požadavek se před odesláním zkontroluje (jiná agenda nebo zápis bez
  `AgendaId` = výjimka). `scripts/live/anonymize.mjs` z nahrávky udělá `test/recordings/*.json`: struktura zůstane
  přesně jako od Money (klíče, typy, `null`, prázdné řetězce, formáty dat, tvary GUID, výčty, hlášky Money), data se
  deterministicky nahradí (stejná hodnota všude stejně, takže nahrávka drží pohromadě) a kontrola úniku odmítne výstup
  se skutečným GUID. `test/recordings.test.mjs` každé nahrané volání přehraje: nástroj musí poslat stejné operace ve
  stejném pořadí, stejné proměnné zápisů a dát stejný výstup jako proti skutečnému API. `startFake({ recorded: true })`
  odpovídá nahranými daty místo zástupných hodnot (`test/recorded-fake.test.mjs`). `npm run record:live -- <scénář>`,
  `npm run record:anonymize -- <název>`.
- **`includeDeleted` u seznamů dokladů a deníků** (#78): viz Opraveno.
- **Předkontace mají účty a DPH** (#78): `create_/update_account_assignment_acc` nově `accountDebits`,
  `accountCredits`, `vatAccountingShortCut`, `vatClassificationShortCut`; `..._tr` `accountMovementShortCut`,
  `vatAccountingShortCut`, `vatClassificationShortCut`. Bez účtu MD Money předkontaci odmítlo
  („[-37632] Zadán neplatný účet MD pro základ daně“) a nástroj ho neuměl zadat.
- **Přepínač osobních údajů zaměstnanců `MCP_PERSONAL_DATA`** (#22, GDPR): `list_employees` a `get_employee`
  vracely rodné číslo, datum a místo narození – výstup jde do konverzace s AI a zůstává v její historii.
  `omit` (výchozí) je z Money vůbec nečte, `mask` vrací rodné číslo zkrácené na `85****/1234`, jen rok narození
  a místo narození `***`, `show` je vrací beze změny (dosavadní chování). Neplatná hodnota zastaví start serveru.
- **Hlášky Money z výstupní zprávy importu** (#75): po každém dokončeném zápisu se načte
  `importStatus.ReportXmlString` a odpověď zápisu i `check_import_status` nese `moneyMessages` (např.
  `[-35500] Před uložením musíte uvést zkratku pokladny.`) a `moneyReport` (co Money se záznamem udělalo:
  `Add` / `Update`). Chyba importu místo „podrobnosti – viz výstupní zpráva importu“ vypíše skutečné hlášky.
  Nové nápovědy (`napoveda`, i u úspěšného zápisu s varováním): doklad vytvářející úhrady nelze importem opravit
  (-37069), chybějící sklad, přeúčtování opraveného dokladu, doklad bez předkontace není zaúčtovaný, uzavřené
  období DPH (30048/30050), Money doplnilo chybějící datum.
- **Každý `create_*` s párovacím klíčem ověří před zápisem, že klíč ještě neexistuje** (#69, rozhodnutí 21,
  rozšíření #64): kopie z `get_*`/`list_*` poslaná do `create_*` nesla párovací klíč XML importu originálu
  a přes stejnou definici přenosu jako `update_*` mohla přepsat existující záznam. Nově před zápisem čtou
  (`CreateKeyCheck_<root>`, `src/graphql/queries/create-lookups.ts`, `executeKeyedCreate()`
  v `src/helpers/document-number-check.ts`): roční číselníky – středisko, činnost, zakázka, účtování DPH
  (acc/tr), předkontace (acc/tr), účetní pohyb, bankovní účet / pokladna podle zkratky, účtový rozvrh podle
  čísla účtu – v cílovém účetním roce; členění DPH podle zkratky + platnosti od, parametr podle názvu, firma podle
  IČO a kódu, artikl podle GUID, čárového kódu, katalogu a PLU (podle nich páruje `update_article` i XML import;
  zkratka ne – není zaručeně unikátní), skladová zásoba podle artiklu + skladu (artikl a sklad se nejdřív převedou
  na ID; když v agendě nejsou, zásoba existovat nemůže). Prázdný řetězec (i jen z mezer) v klíči se bere jako
  nezadaný klíč a nic se pro něj nečte – kopie `get_company` firmy bez IČO tak není falešně odmítnuta. Klíč s více
  shodami, než kontrola načte, a nejednoznačný artikl / sklad u zásoby se odmítnou trvalou hláškou „… klíč není
  jednoznačný (nalezeno N) — nic se neodeslalo.“ bez rady zkusit znovu či měnit klíč. Existuje → „Středisko
  se zkratkou "S1" v roce 2026 už existuje — nic se do Money neodeslalo. Pro změnu existujícího záznamu použij
  update_centre, nebo zvol jinou zkratku.“; nedokončená kontrola se také odmítne, zrušené volání zůstane zrušením.
  Popisy nástrojů to uvádějí (`createKeyNote()`). Výjimka: `create_wage` – API nemá dotaz na mzdy (#23), klíč
  (osobní číslo + rok + měsíc) nejde přečíst; popis nástroje na to upozorňuje. Test
  `test/create-key-check.test.mjs` zařadí každý `create_*` z `tools/list` (kontrola čísla dokladu, kontrola klíče,
  nebo výjimka s odůvodněním) a pro každý klíč ověří odmítnutí, odeslání volného klíče, rok, chybu čtení a zrušení.
- **`create_stock_taking_document` má parametr `year`** (#69): cílový účetní rok, pošle se jako
  `definitionXMLTransfer.year`; `year` z kopie `get_stock_taking_document` se na něj převede.
- **`create_*` s `documentNumber` ověří, že číslo v cílovém roce ještě neexistuje** (#64, rozhodnutí 19): kopie
  z `get_*` posílala do `create_*` původní číslo dokladu bez kontroly – číslo je párovací klíč XML importu, takže
  zápis mohl přepsat originál nebo založit duplicitu. Všech 19 `create_*` dokladů s parametrem `documentNumber`
  (faktury, pokladní, bankovní a interní doklady, ostatní závazky a pohledávky, objednávky, nabídky, poptávky,
  skladové doklady) před zápisem přečte (`CreateNumberCheck_<root>`, `src/graphql/queries/create-lookups.ts`,
  `executeDocumentCreate()` v `src/helpers/document-number-check.ts`), zda živý doklad s tímto číslem v cílovém roce
  existuje. Cílový rok = `year` z argumentů, jinak účetní rok každého zadaného data (`dateOfIssue`,
  `dateOfAccountingEvent`, `dateOfTaxing`, `dateOfStockMovement`; období z `years`, jinak kalendářní rok), jinak
  aktuální účetní rok agendy. Existuje → „Doklad (…) s číslem X v roce Y už existuje — nic se do Money neodeslalo.
  Číslo vynech (Money přidělí nové z číselné řady), nebo zadej jiné“; nedokončená kontrola se také odmítne, zrušené
  volání zůstane zrušením (#47). Bez `documentNumber` se nic nečte. Popisy nástrojů to uvádějí (`CREATE_NUMBER_NOTE`),
  falešné Money kontraktní kontroly odpovídá prázdnou kolekcí. Test `test/create-document-number.test.mjs`
  (sada nástrojů odvozená z `tools/list`, každý nástroj: existuje → odmítnuto, volné → odesláno, rok, smazané,
  chyba čtení, zrušení).
- **Kopie záznamu z `get_*` do `update_*` projde** (#54, rozhodnutí 17): pole, která `update_*` nezapisuje
  (nemá pro ně parametr – `numericalSerie`, `vatRateSummary`, `constantSymbol`, `plu` položky, …), se porovnají
  s uloženým záznamem. Čtení před zápisem je načte spolu s klíčem (`withStoredFields()` rozšíří výběr lookupu
  o podstrom, který vrací `get_*`); shoda → pole se tiše vynechá, rozdíl → chyba „Pole X (uloženo …, zadáno …)
  nejde přes update_* změnit — nic se neodeslalo“ (ochrana z #10 zůstává). Objekty se porovnávají v zadaných
  polích, čísla číselně, položky podle pořadí; u ročních číselníků záznam cílového roku. Shodná pole položek se
  neodešlou a odpověď upozorní, že je Money při nahrazení položek nemusí zachovat. `executeMutationWithCheck()`
  mutaci s neověřenými takovými poli neodešle. Test `test/update-unchangeable-fields.test.mjs` (všechny
  `update_*`: rozšířený lookup platný proti schématu, shoda projde, rozdíl odmítnut).
- **Předkontace daňové evidence v `get_*`** (#54): výběry `accountAssignment` dokladů a faktur (hlavička
  i položky) vrací kromě `accountAssignmentAcc` i `accountAssignmentTr`; obě se při kopii do zápisu převedou
  na `accountAssignmentShortCut`.
- **Rok u `create_*` ročních číselníků** (#50, rozhodnutí 16): `create_centre`, `create_operation`,
  `create_vat_accounting_acc` / `_tr`, `create_bank_account_cash_box` a `create_job_order` mají volitelný
  parametr `year`. Vstupní typy těchto mutací rok nemají, proto se posílá v definici XML přenosu
  (`definitionXMLTransfer: { shortCut: <výchozí nebo definitionShortcut>, year }`, `withCreateYear()`),
  stejně jako u `update_*` (#11); schéma `DefinitionXMLTransferRefInput.year` to dovoluje. Bez `year` je
  požadavek beze změny. Dosud se `year` zkopírovaný z `list_*` / `get_*` tiše zahodil a záznam vznikl
  v roce, který zvolilo Money. Chování Money s rokem u založení je třeba ověřit v testovací agendě.
- **Cenová hladina položek objednávkových a skladových dokladů** (#50): položky `create_*` / `update_*`
  objednávek, nabídek, poptávek a skladových dokladů mají parametr `priceLevelShortCut` (`priceLevel`
  v `OrderDocumentItemInput` / `StockItemInput`); `get_*` ji vrací jako `priceLevel.shortCut` a při
  nahrazení položek se už neztratí.
- **Generovaná mapa vstupních typů mutací** (#50): `src/helpers/write-inputs.generated.ts`
  (`npm run generate:write-inputs -- docs/schema.graphql`, `scripts/generate-write-inputs.mjs`) – pro každou
  create/update mutaci vstupní typ záznamu a pole všech dosažitelných vstupních typů. `npm test` hlídá,
  že odpovídá `docs/schema.graphql`.
- **Regresní testy pro tichá selhání** (#42): test výběru polí položek `get_*` odvozuje seznam polí
  z `inputSchema` položek odpovídajícího `update_*` (`tools/list`; `warehouseCode` → `warehouse.code`,
  `articleGuid` → `article.guid`, `…ShortCut` → `….shortCut`; výjimka `purchasePrice`), takže nové pole
  update schématu bez výběru v `get_*` test shodí. Watchdog SSE streamu je vyčleněný do
  `watchSseStream()` / `destroyOnWriteError()` (`src/http.ts`, chování beze změny) a má vlastní testy:
  nevyčtený zápis ve dvou po sobě jdoucích kontrolách zavře stream (i na skutečné `ServerResponse`
  s klientem, který nečte), klient, který mezi kontrolami čte, zavřen není, chyba zápisu odpověď zničí.
  `test/int-params.test.mjs` už parametr bez použitelné značkovací hodnoty tiše nepřeskočí – test ho
  vyjmenuje a selže. `agendaGuid` v úspěšné odpovědi ověřuje i `update_issued_invoice`
  (`executeGuardedUpdate`) a `delete_issued_invoice` / `delete_company` (delete guard) při jiné než
  výchozí aktivní agendě.
- **Registrovaná tržba (EET) a úhrady faktur – jen čtení** (#43, rozhodnutí 14): nový nástroj
  `list_registered_sales` (root dotaz `registeredSales` produkčního schématu) s filtry podle
  `IRegisteredSaleFilterInput` (ID, typ a rok dokladu, datum uskutečnění tržby, stav evidence,
  storno, verze, provozovna, označení provozovny a pokladního zařízení, pořadové číslo účtenky,
  DIČ) a řazením podle `IRegisteredSaleSortInput` (výchozí nejnovější tržby, dořazení podle `id`).
  Vrací odkaz na doklad, FIK, částky a historii odesílání (bez certifikátu a surové XML odpovědi).
  `dateFrom` / `dateTo` jako `YYYY-MM-DD` pokrývají celý den českého času včetně přechodu
  letní/zimní čas (`dateTimeRangeFilter()`), přesnější hranice jde zadat jako ISO 8601 s časovou
  zónou. `get_issued_invoice` vrací úhrady (`payments`) podrobně: způsob úhrady (`paymentMethod`
  včetně `PAYMENT_GATEWAY` a `REGISTERED_SALE_TRANSFER`), částky v měně faktury, kurzy, měny,
  kurzový rozdíl, nepeněžní platidlo a poznámku; stejný výběr úhrad (`PAYMENT_DETAIL_FIELDS`) vrací
  i `get_received_invoice`, `get_liability` a `get_receivable`. `list_registered_sales` filtruje také
  podle poslední změny (`lastChangeFrom` / `lastChangeTo`, inkrementální čtení) a DIČ pověřujícího
  poplatníka (`registeredNumberAuthTaxPayer`) a řadí i podle DIČ, DIČ pověřujícího poplatníka a verze.
  Neexistující datum (např. `2026-02-30`) se odmítne bez dotazu, datum a čas bez sekund dostane `:00`
  (DateTime podle RFC 3339 sekundy vyžaduje). Zápis (`registeredSale` na dokladech, `payments`
  v `create/update_issued_invoice`) zatím ne – vyžaduje ověření v testovací agendě.
- **Detail objednávkových a skladových dokladů s položkami** (#20): nové čtecí nástroje
  `get_{received,issued}_{order,offer,inquiry}`, `get_received_slip`, `get_issued_slip`,
  `get_sale_slip`, `get_transfer_note`, `get_{received,issued}_delivery_note` a
  `get_stock_taking_document` vracejí hlavičku i všechny položky (u skladových dokladů
  `stockItems`, u inventury spočítaná množství). Doklad se dohledá podle `id` nebo čísla
  dokladu (`documentNumber`, stejný klíč jako `update_*`), volitelně s `year`; neexistující
  nebo nejednoznačný doklad (stejné číslo/ID ve více letech) se odmítne s výpisem kandidátů.
  Popisy `update_*` (i parametru `items`) odkazují na příslušný `get_*` — agent už nemusí
  položky před nahrazením vymýšlet. Nad `MCP_MAX_OUTPUT_CHARS` se položky zkrátí a
  `outputTruncated` výslovně zakazuje použít je jako kompletní seznam pro `update_*`
  (`toolSuccess(data, { truncationHint })`). Nepoužitý dotaz `GET_IN_STORE_DOCUMENT` nahradily
  dotazy pro jednotlivé typy skladových dokladů.
- **Limit velikosti výstupu nástrojů** (#27): `MCP_MAX_OUTPUT_CHARS` (výchozí 100 000 znaků,
  `.env.example`, README, docker-compose). `list_*` nad limit vrátí jen úvodní záznamy, které
  se vejdou, s `truncated: true`, `returnedCount`, `nextPage` (page/pageSize navazující přesně
  za posledním vráceným záznamem), `hasNextPage: true` a `message` s radou zmenšit `pageSize`
  nebo zpřesnit filtr. `get_*` nad limit zkrátí pole detailu (`items` dokladu apod.) a doplní
  `outputTruncated` s počtem vynechaných položek. Dříve klient velký výstup bez vysvětlení
  ořízl nebo odmítl.
- **Filtr `year` u `list_*` ročních číselníků** (#29): `list_centres`, `list_operations`,
  `list_bank_account_cash_boxes`, `list_account_charts`, `list_account_assignments_acc/tr`,
  `list_account_movements` a `list_vat_accounting_accs/trs` mají volitelný parametr `year`
  (`where.year.eq`). Bez něj vracejí záznamy všech účetních let, což popis nástroje nově
  výslovně uvádí. `list_bank_account_cash_boxes` a `list_account_charts` nově vracejí i pole
  `year`, aby šlo poznat, do kterého roku záznam patří.
- Položky objednávek/nabídek/poptávek přijímají `centreShortCut`, `jobOrderShortCut`,
  `operationShortCut`; položky skladových dokladů také a navíc `discountPercentage`.
  `priceType` u objednávek a skladových dokladů nově i `ONLY_BASE` (`OrderPriceType` /
  `StockPriceType`). Update skladových dokladů nově mění i `documentTitle`, `textBeforePrices`
  a `textBehindPrices` (#17).
- **Definice XML přenosu** (#3, nápad převzat z hlebtkachenko/moneys3-mcp, MIT):
  - Všech 72 nástrojů `create_*` / `update_*` přijímá volitelný parametr `definitionShortcut`;
    pošle se jako `definitionXMLTransfer: { shortCut }`. Bez parametru se definice neposílá
    a Money použije výchozí zkratku ze schématu (chování beze změny). Výchozí zkratka je
    nově uvedena v popisu každého zápisového nástroje. Parametr přidává `defineTool()`
    (helper `withDefinitionShortcut`), žádná další vrstva registrace.
  - Update ročních číselníků (#11) pošle `definitionXMLTransfer: { shortCut, year }` se
    zkratkou zadanou v `definitionShortcut` (výchozí ze schématu jen bez parametru).
  - Nový nástroj `list_xml_transfer_definitions` — definice XML přenosu aktivní agendy.
  - Nový nástroj `check_xml_transfer_definitions` (jen čte) — porovná výchozí zkratky všech
    mutací s agendou a vrátí chybějící (`MISSING`) nebo jen exportní (`EXPORT_ONLY`).
  - Skript `npm run check:definitions` (jen čte) — totéž z příkazové řádky pro aktivní
    agendu, `--agenda <GUID>` nebo `--all`; strojově čitelný výstup
    `npm run -s check:definitions -- --json`.
- **Srozumitelné hlášky u zápisů, které visí ve frontě importu** (#2). Když import
  nedoběhne do `IMPORT_POLL_TIMEOUT_MS`, chyba nově rozlišuje stav:
  - `UNPROCESSED` — frontu nikdo nezpracovává; hláška vysvětlí, že zápisy zpracovává
    úloha S3 Automatic „S3Api – fronta XML importu“, že se zápis provede, jakmile úloha
    poběží, a výslovně řekne **neposílat zápis znovu** (vrací GUID).
  - `IN_PROCESS` — import se zpracovává, výsledek ověř přes `check_import_status`.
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
- Kontraktní kontrola vede seznam známých odchylek (`KNOWN_CONTRACT_GAPS`). Jediný záznam
  (filtr `partnerIco` u objednávek/nabídek/poptávek/servisu/oprav) opravil #15 a seznam je
  teď prázdný.
- **Filtr `partnerName` u objednávkových dokladů** (#15, z #6; hledání části názvu #33): osm
  `list_*` nástrojů objednávek, nabídek, poptávek, servisu a oprav má volitelný parametr
  `partnerName` — **část názvu** partnera bez ohledu na velikost písmen a diakritiku. Money API
  hledání části názvu nenabízí ani u dokladů, ani v adresáři (`businessAddress.name` je
  `EqualNonEqualStringOperationFilterInput`, jen `eq`/`neq`), proto server projde adresář firem
  po stránkách (500, nejvýše 20 000 firem, nad tím chyba s radou použít `partnerIco`), najde
  firmy, jejichž název hledaný text obsahuje, a doklady filtruje přes `partnerAddress.company.id`
  (`or`). Použité firmy vrací v `partnerCompanies`, při více firmách je vyjmenuje v `message`;
  víc než 20 shod → chyba s ukázkou firem a radou zpřesnit název. Žádná shoda → prázdný seznam
  s nápovědou, bez dotazu na doklady. S `partnerIco` se název hledá jen mezi firmami s tím IČO
  a limit 20 firem platí až pro tento průnik (hláška pak neradí `partnerIco`, které už je
  zadané). Tečky, čárky a mezery se při porovnání sjednotí („s.r.o.“ = „s. r. o.“, „a.s.“ =
  „a. s.“). Sken adresáře si server pamatuje 60 s pro relaci (klienta) a agendu, takže další
  stránky dokladů adresář nečtou znovu; `create_company` / `update_company` / `delete_company`
  tuto paměť relace vymažou. **Omezení:** partner zapsaný jen na dokladu (bez vazby na adresář)
  se nenajde. Prázdný `partnerName` (i po normalizaci, např. „.“) je chyba. (Dříve přesná shoda
  celého názvu na dokladu, #33.)
- **`partnerIco` u objednávkových dokladů doplní úvodní nuly** (#33): číselné IČO kratší než
  8 číslic, které v adresáři nic nenajde, se zkusí ještě doplněné nulami zleva („177041“ →
  „00177041“); odpověď to uvede v `message`. Hláška o nenalezeném IČO jmenuje obě podoby.
- **MCP anotace a titulky u všech nástrojů** (#7). Nástroje se registrují přes
  `registerTool()` (helper `defineTool()`), každý má `title` a anotace `readOnlyHint`,
  `destructiveHint`, `idempotentHint`, `openWorldHint` odvozené z prefixu názvu —
  klient tak rozliší čtení (`list_*`, `get_*`, `check_*`) od zápisu a mazání.
- Proměnné `MCP_SESSION_TTL_MINUTES` (výchozí 30) a `MCP_MAX_SESSIONS` (výchozí 100,
  nad limit odpověď `503`) pro HTTP transport.
- `test/sdk.test.mjs`: anotace a titulky všech nástrojů, verze serveru a životní cyklus
  HTTP session včetně kontroly, že se heap po uzavření session vrátí na základ.
- **Povinná pole dokladů** (issue #4, nalezeno v [hlebtkachenko/moneys3-mcp](https://github.com/hlebtkachenko/moneys3-mcp),
  MIT). Money S3 odmítne import dokladu, kterému chybí účet úhrady, číselná řada nebo
  členění DPH a XML definice je nepřednastavuje. Nově:
  - `paymentAccountShortCut` na create/update vydaných faktur (→ `payOn`), přijatých faktur
    a závazků (→ `payFrom`); `cashBoxShortCut` na pokladních a `bankAccountShortCut` na
    bankovních dokladech (→ `cashBox` / `bankAccount`).
  - `numericalSeriePrefix` na create závazků, pohledávek, interních, bankovních a pokladních
    dokladů (faktury, sklad a objednávky ho už měly; popis teď odkazuje na `list_numerical_series`).
  - `accountAssignmentShortCut` (předkontace) a `vatClassificationShortCut` (členění DPH) na
    create/update závazků, pohledávek, interních, bankovních a pokladních dokladů.
  - `dateOfTaxing` (DUZP) i na update závazků, pohledávek, bankovních a pokladních dokladů.
  - Prázdné zkratky (`""`) těchto parametrů schéma nástroje odmítne. Týká se i
    `numericalSeriePrefix` na create objednávek/nabídek/poptávek, skladových dokladů a faktur
    (sdílené pole `numericalSeriePrefixField` s `.min(1)`), kde prázdný řetězec dřív prošel.
- `test/document-fields.test.mjs` — testy nástrojů dokladů: odeslané mutace včetně proměnných
  se ověřují proti `docs/schema.graphql` s falešným klientem.
- `test/update-defaults.test.mjs` — skutečné MCP handlery s falešným Money klientem; rekurzivní
  kontrola, že žádné `update_*` schéma (ani vnořené položky) nemá Zod `.default()` a že update
  nikdy nepošle `numericalSerie` (#10).
- `test/int-params.test.mjs` (#14) — nad publikovaným `inputSchema` všech nástrojů (přes
  falešné Money) i nad jejich Zod schématy ověří, že žádný parametr mapovaný na GraphQL
  `Int` (dle vstupních typů v `docs/schema.graphql`, plus `*Id`) nepřijme desetinné číslo,
  že každý `year` je 2000–2100 a každé `id` kladné. Nový nástroj je pokrytý automaticky.
- **Prodejní ceny skladových zásob.** `update_warehouse_stock` a `create_warehouse_stock`
  přijímají `salePrices` (cenová hladina, cena, s/bez DPH, množstevní limit, měna,
  zaokrouhlení) a `salePricesOverrate`; mapuje se na `definitionSalePrices` v Money API.
- `get_warehouse_stock` vrací `definitionBasicSalePrice` a `definitionSalePrices`
  (hladiny, ceny, způsob výpočtu), aby šlo nastavené ceny ověřit.
- `update_warehouse_stock` umí identifikovat sklad i přes `warehouseGuid` — sklady
  bez vyplněného kódu nešlo dosud přes `warehouseCode` vůbec adresovat.

### Změněno

- **Nápověda k -37120 i pro neexistující zkratku účtu** (#79): živě ověřeno v testovací agendě, že Money stejným kódem
  odmítne i zkratku účtu úhrady, která v agendě není („[-37120] Uvedli jste neplatnou zkratku účtu nebo pokladny“);
  nápověda dřív radila jen doplnit chybějící účet. Prázdnou zkratku by Money tiše nahradilo účtem z definice — nástroje
  ji odmítají už předem. Částečně vyřízená položka objednávky (`remainAmount`) ověřena: Money ji při úpravě hlavičky
  zachová a znovu poslané položky ignoruje jako u každé objednávky se skladovou položkou (scénář
  `scripts/live/scenarios/api-setup.mjs`, nahrávka `test/recordings/api-setup.json`).
- **Úprava faktury se skladovou položkou jde provést** (#24): dřív ji `update_issued_invoice` / `update_received_invoice`
  odmítly celou (vazbu na zásobu nejde poslat zpět). Živě ověřeno v testovací agendě: Money u takové faktury položky
  ani skladové pohyby při opravě nemění („obsahuje skladové položky … aktualizace pouze vybraných údajů na hlavičce“)
  a z hlavičky převezme jen popis a texty před a za položkami (vydaná) / popis a poznámku (přijatá). Nástroj teď tato
  pole pošle bez položek; položky a ostatní údaje (data, symboly, partner, …), které by Money tiše ignorovalo,
  odmítne a nic neodešle.
- **Ukončení čekání na import u chybného GUID** (#23): skutečná odpověď Money na neplatný UUID v dotazu
  `importStatus` („UUID cannot parse the given literal …“, HTTP 500 bez `extensions`) se teď bere jako trvalá chyba
  a čekání skončí hned, ne až po limitu.
- **Výchozí `IMPORT_POLL_TIMEOUT_MS` je 45 s místo 30 s** (#78): v živém běhu v testovací agendě trval zápis přes
  frontu S3 Automatic v mediánu 20 s, p90 22,5 s a nejdelší přes 30 s – při 30 s tak zhruba každý stý zápis skončil
  „Import nebyl dokončen … NEPOSÍLEJ zápis znovu“, ač ho Money vzápětí provedlo. 45 s je pod obvyklým 60s limitem
  volání MCP klienta.
- **`create_account_chart` vyžaduje `type`, `create_transfer_note` `transferWarehouseCode`** (#78): Money účet bez
  druhu odmítne („[-37612]“, ale neúplný účet založí), převodku bez cílového skladu nebo na stejný sklad, jako je sklad
  položky („[-30122]“), také – nově se odmítne předem, nic se neodešle. Nápověda u „Nenalezen sklad“ / „Nenalezena
  skladová zásoba“ nově říká, že objednávky, nabídky a poptávky v agendě se skladem Money s neskladovou položkou
  může odmítnout (ověřeno u všech šesti typů).
- **`MONEY_S3_MCP_SERVER_SPEC.md` popisuje cestu zápisu z #43–#68** (#68): §3 struktura projektu doplněná
  o helpery (`unknown-keys.ts`, `input-limits.ts`, `document-number-check.ts`, `cancellation.ts`, `document-detail.ts`,
  `exchange-rate.ts`, `warnings.ts`, `write-inputs.generated.ts`), skripty `check-audit`, `check-build-twice`,
  `generate-write-inputs` a CI job `audit`; §8 kroky před mutací (zrušené volání, neověřená pole kopie, nová sekce
  8c kontrol před `create_*`), §8a rok dokladu (#67), porovnání nezapisovaných polí (#54/#55/#57) a identita kopie
  (#61); §12 odmítání neznámých klíčů (#46/#52) a strop délek vstupů (#65). V `CLAUDE.md` doplněné skripty
  `check-audit` a `check-build-twice`; hlavička `definition-xml-transfer.ts` uvádí výjimky (#11, #50, #67)
  z „beze změny požadavku“. Test `test/document-update-year.test.mjs` nově ověřuje u `update_liability`,
  `update_internal_document` a `update_receivable` se zadaným `year`, že rok vstupu = filtr lookupu =
  `definitionXMLTransfer.year`.
- **`create_*` s kopií z `get_*` vynechá `guid` záznamu** (#54): kopie je nový záznam a nesmí se spárovat
  s originálem; dosud se `guid` odmítl jako pole, které nástroj nezapisuje.
- **Popisy `update_*`** (#53, #54) končí větou, že záznam z `get_*` lze předat celý a že `null` znamená
  „nezadáno“ (pole nesmaže); README to rozvádí. Parametry kurzu faktur (`exchangeRate`, `exchangeRateAmount`)
  uvádějí, že se zapisují jen spolu s `currencyCode`.
- **Hláška pro odkaz zadaný hodnotou** (`items[0].centre: "S1"`, #54) už netvrdí, že nástroj pole nezapisuje:
  radí parametr (`centreShortCut`) nebo objekt `{ shortCut: … }`, jak ho vrací `get_*`.
- `delete_*` předávají `rejectUnknownKeys()` název nástroje; `NO_READ_TREE` v `src/helpers/tool.ts` už neleží
  mezi JSDoc a `ToolKind`; CLAUDE.md popisuje `delete_*` jako `KnownKeysObject` a `year: null` = bez year (#54).
- **Dokumentace a hlášky opravené proti aktuálnímu `main`** (#40): README a CHANGELOG už
  nepřeceňují uzavírání SSE streamu keepalivem (spolehlivým stropem je
  `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES`); CLAUDE.md uvádí, že `API_VERSIONING_MISSMATCH`
  je u `isPermanentRequestError()` přechodná chyba bez ohledu na HTTP status; tvrzení o schématu
  26.900 ve specifikaci a komentářích přepsána na produkční `docs/schema.graphql` (2026-12-12)
  a znovu ověřena; varování o neúplných datech radí
  `npm run generate:sk-fields -- docs/schema.graphql`; popisy `get_*` / `update_*` skladových
  dokladů a CLAUDE.md upozorňují, že nákupní cenu položek (`purchasePrice`) `get_*` nevrací
  a při nahrazení položek se nevyplněná může změnit; specifikace §13.3 uvádí, že filtry
  `description` a zkratky pokladny/účtu jsou přesná shoda (`eq`). `npm run check:contract`
  nově opravdu hlásí i `@deprecated` hodnotu enumu ve vstupních proměnných (`deprecatedInputs()`
  v `scripts/contract-lib.mjs`), jak sliboval CLAUDE.md.
- **Množství položek skladových dokladů se posílá jako `amount`** (#21). Položky
  `create_*` / `update_*` příjemek, výdejek, prodejek, převodek a dodacích listů mají nový
  parametr `amount`; dosavadní `unitOfMeasure` (v Money S3 `@deprecated`, „Please use
  'Amount'") se do Money nikdy neposílá a jako parametr byl odebrán (viz Nekompatibilní
  změny, #41).
- `docs/schema.graphql` je obnovené z produkčního Money S3 (čtecí introspekce
  `GET /graphql/?sdl`, 12. 12. 2026) — novější než 26.900 (18. 10. 2026): nově mj.
  `StockItemInput.amount`, registrovaná tržba (`registeredSale` / `registeredSales`,
  typy `IRegisteredSale*`), `payments` u vydaných faktur, `PaymentMethod`
  `PAYMENT_GATEWAY` a `REGISTERED_SALE_TRANSFER`; odebráno `ArticleInput.priceLookupCode`,
  `UpdateArticle.priceLookupCode` a `StockItemInput.name` (kód je nepoužíval).
  `src/helpers/sk-fields.generated.ts` přegenerováno (#21).
- `npm run check:contract` nově hlásí jako chybu i **použití `@deprecated` pole**, argumentu
  nebo hodnoty enumu v dokumentu i ve vstupních proměnných (`NoDeprecatedCustomRule` +
  procházení proměnných v `scripts/contract-lib.mjs`, #21).
- `npm run introspect` ukládá schéma s konci řádků LF (API vrací směs CRLF/LF) (#21).
- Výstup nástrojů je kompaktní JSON bez odsazení (#27) — u seznamů o desítky procent menší.
- `pageSize` v odpovědi `list_*` odpovídá skutečně použité velikosti stránky (oříznuté na
  `MAX_PAGE_SIZE`), takže `totalPages`/`hasNextPage` nejsou zavádějící (#27).
- Rozsah parametru `year` je jednotně **1990–2100** (dříve 2000–2100) pro čtení i zápis
  (`yearSchema`, `updateYearField`, `deleteYearField`), aby šly obsloužit i staré agendy (#29).
- `@modelcontextprotocol/sdk` povýšeno z `^1.12.1` (instalováno 1.29.0) na `^1.32.2`,
  minimální `zod` je `3.25` (požadavek SDK). Přechod na zod 4 je samostatný krok.
- `src/index.ts` rozdělen na `server.ts` (továrna `McpServer`), `http.ts` (HTTP
  transport, auth, session) a `version.ts`.
- Timeout importu se už nehlásí jako „Import selhal“ (#2): hláška rozlišuje `UNPROCESSED` /
  `IN_PROCESS` (viz Přidáno).
- `CHANGELOG.md` `[Unreleased]` sjednocen po integraci MR (#34): jedna sekce `Bezpečnost`
  (sloučeno s „Bezpečnost dat“), pořadí sekcí dle Keep a Changelog, bez prázdných řádků uvnitř
  seznamů, opravené reference. `test/changelog.test.mjs` hlídá duplicitní a neznámé sekce,
  jejich pořadí a prázdné řádky uvnitř seznamů v `[Unreleased]`.

### Nekompatibilní změny

- **`update_*` skladových dokladů už nepřijímají položky, poznámku, data ani texty u cen** (#24, ověřeno
  v testovací agendě 019 na příjemce): Money při opravě skladového dokladu položky ani skladové pohyby nemění –
  prázdný i změněný seznam položek nechal doklad beze změny („došlo k aktualizaci pouze vybraných údajů na
  hlavičce“) – a z hlavičky převezme jen popis a nadpis; poznámka, datum vystavení i pohybu, texty před a za
  položkami, symboly, čísla dokladů a partner zůstaly. `update_received_slip`, `update_issued_slip`,
  `update_sale_slip`, `update_transfer_note`, `update_received_delivery_note` a `update_issued_delivery_note`
  proto nabízejí jen `description` a `documentTitle` a posílají `items: []`. Kopie z `get_*` s jinými údaji se
  porovná s uloženým dokladem (shodné se vynechá, jiné se odmítne). Popisy `get_*` skladových dokladů už
  neodkazují na úpravu položek.
- **Objednávky, nabídky a poptávky se skladovou položkou: úprava položek a údajů, které Money ignoruje, se
  odmítne** (#24, ověřeno na přijaté objednávce): Money u takového dokladu položky při opravě nemění a z hlavičky
  převezme jen popis, poznámku a texty před a za položkami (data, variabilní symbol, číslo dokladu odběratele ani
  partner se nezměnily). `items` a ostatní údaje se proto odmítnou dřív, než se cokoli odešle; úprava jen těchto
  polí projde bez položek (Money je zachová). Doklad bez skladové položky se chová jako dosud (neověřeno).
- **`create_*` ročních číselníků bez `year` zapisují do aktuálního účetního roku agendy** (#69): dosud request bez
  `year` rok nenesl a rok zvolil Money. Teď se klíč ověří v aktuálním účetním roce agendy (poslední z `list_years`,
  stejný výpočet jako `update_*`) a právě ten rok se pošle (`definitionXMLTransfer.year` u středisek, činností,
  zakázek, účtování DPH, bankovních účtů / pokladen a inventurních dokladů, `year` záznamu u účtového rozvrhu,
  předkontací a účetních pohybů), aby záznam vznikl v roce, který se kontroloval. Když rok agendy nejde zjistit,
  zápis se odmítne s radou zadat `year`.
- **Data z `get_*` v zápisech: odkazy se převedou na parametry, tiše se vynechají jen pole ke čtení,
  zbytek se odmítne** (#50, rozhodnutí 16, upřesňuje rozhodnutí 15 / #46). Dosud se na každé úrovni tiše
  zahodilo všechno, co vrací `get_*`. Nově: pole čistě ke čtení (bez protějšku ve vstupním typu mutace –
  `id`, vypočtené částky, `lastChange…`, `__typename`; odvozeno ze schématu) a prázdné hodnoty se vynechají;
  odkazy (`centre { shortCut }`, `jobOrder`, `operation`, `warehouse { code }`, `article { guid }`,
  `priceLevel { shortCut }`, `accountAssignment { accountAssignmentAcc { shortCut } }`, `vatClassification`,
  `currency { code, exchangeRateAmount }`, `numericalSerie { prefix }` u `create_*`, `cashBox`, `bankAccount`,
  `payOn` / `payFrom` → `paymentAccountShortCut`, …) se převedou na odpovídající parametr (`centreShortCut`,
  `warehouseCode`, `articleGuid`, …) a odešlou; název, popis a ID odkazovaného záznamu se nezapisují. Odkaz
  a parametr s různou hodnotou → chyba, nic se neodešle; odkaz bez klíče (jen `name`) → chyba s názvem
  parametru. **Zapisovatelná data, pro která nástroj nemá parametr** (neprázdné `vatRateSummary`,
  `numericalSerie` u `update_*`, `plu` / `serialNumber` / `stockItem` položky, `partnerAddress.billingAddress`,
  …), se nově **odmítnou** s hláškou „Pole X vrací get_*, ale … ho nezapisuje — nic se neodeslalo" (u položek
  `update_*` s upozorněním, že se položky nahrazují celé). Záznam z `get_*` tak lze předat beze změny jen
  tehdy, když taková data neobsahuje.
- **Neznámé nebo překlepnuté klíče v argumentech `create_*` / `update_*` se odmítnou** (#46,
  rozhodnutí 15). Dosud je Zod potichu zahodil a zápis proběhl bez nich (např. `discount` místo
  `discountPercentage` v položce faktury → faktura bez slevy, s jinou částkou). Nově volání skončí
  chybou validace „Neznámé pole items[0].discount — nic se neodeslalo." s nejbližší shodou
  („nejspíš items[0].discount → discountPercentage") a seznamem povolených polí na dané úrovni
  (nejvýš 15 názvů, zbytek v `inputSchema`); nic se nenačte ani neodešle. Platí rekurzivně: nejvyšší úroveň, vnořené objekty
  i objekty v seznamech (`items[]`, `employmentRelationships[]`, …). Výjimka: klíče, které vrací
  odpovídající čtecí nástroj (`get_*`, u číselníků bez `get_*` jejich `list_*`), se tiše ignorují,
  aby šlo záznam nebo položky z `get_*` předat do `update_*` beze změny (`id`, vypočtené částky,
  `warehouse { code }`, `__typename`, …; výjimkou jsou prázdné řetězce, které `update_*` odmítá –
  `nonBlankStrings()`, #28 – prázdná pole z `get_*` je třeba vynechat) — ale **jen na úrovni, kde je `get_*` vrací**: nejvyšší
  úroveň ignoruje pole hlavičky záznamu, `items[]` pole výběru položek (u skladových dokladů
  `stockItems`), vnořený objekt pole vybraná pod stejným názvem. Pole položky zapsané o úroveň výš
  (`discountPercentage`, `vatRate`, `priceType` na nejvyšší úrovni faktury) nebo pole hlavičky
  v položce (`variableSymbol` v `items[0]`) skončí chybou „Neznámé pole", ne tichým zahozením.
  Výběr se odvozuje z dotazu čtecího nástroje (`WRITE_READ_SOURCES` + `recordFieldTree()`
  v `src/helpers/unknown-keys.ts`), takže nové pole v `get_*` update nerozbije;
  `test/unknown-keys.test.mjs` hlídá, že každý zápisový nástroj má zdroj, každý objekt jeho schématu
  je striktní, každý vnořený objekt má protějšek ve čtení a že parametr jiné úrovně se u žádného
  zápisového nástroje s `items[]` potichu nezahodí. Čtecí
  nástroje (`list_*`, `get_*`, `check_*`) se nemění. `inputSchema` v `tools/list` zůstává stejné
  (`additionalProperties: false` hlásilo už dřív). Klienti, kteří posílali do zápisů nadbytečné
  klíče (např. `numericalSeriePrefix` do `update_*`), musí tyto klíče vynechat.
- **Odebrán zastaralý parametr `unitOfMeasure` u položek skladových dokladů** (#41).
  `create_*` / `update_*` příjemek, výdejek, prodejek, převodek a dodacích listů přijímají
  množství položky jen v `amount`. Volání, které ještě pošle `unitOfMeasure` (samotné
  i spolu s `amount`), skončí chybou „Parametr unitOfMeasure byl odebrán – množství položky
  zadej v parametru amount." a do Money se nic neodešle — množství se tak nikdy potichu
  neztratí. `unitOfMeasure` zmizel i z `inputSchema` nástrojů.
- `delete_*` ročních číselníků a dokladů bez `year` mažou z **aktuálního účetního
  roku agendy** (dříve rozhodoval Money). Pro mazání záznamu z jiného roku je nutné
  zadat `year`; bez `year` se mazání odmítne i tehdy, když stejný klíč existuje
  i v jiném roce (#16).
- Parametry nástrojů opravené kontraktní kontrolou (viz Opraveno): `id`/`year` →
  `documentNumber` u aktualizace objednávek/nabídek/poptávek,
  povinné `items` u aktualizace skladových dokladů, enumy místo textu u číselníků.
- `update_issued_invoice` / `update_received_invoice`: každá položka v `items` musí mít
  `vatRate` a `priceType` (#10).
- `update_warehouse_stock`: každá položka `salePrices` musí mít `isWithVat`, `roundingSystem`
  a `roundingMode` (#10).
- `items: []` v úpravě faktur a objednávek/nabídek/poptávek je chyba; položky v úpravě
  objednávek/nabídek/poptávek musí mít `amount`, `unitPriceHc`, `vatRate` a `priceType`,
  položky v úpravě skladových dokladů `vatRate` a `priceType` (#17).
- Parametr `numericalSeriePrefix` zmizel z `update_issued_invoice`, `update_received_invoice`
  a `update_{received,issued}_{order,offer,inquiry}`; číselná řada se volí jen při vytvoření (#10).
- Docker obraz a `docker-compose.yml` nastavují `MCP_HOST=0.0.0.0` a vyžadují
  `MCP_AUTH_TOKEN` — bez něj kontejner nenastartuje (Compose skončí chybou už při
  `docker compose up`). Token vygenerujete příkazem `openssl rand -hex 32`.
- Lokální spuštění `MCP_TRANSPORT=http npm start` nově naslouchá jen na `127.0.0.1`;
  pro síťový přístup nastavte `MCP_HOST=0.0.0.0` spolu s `MCP_AUTH_TOKEN`.
- Prázdný řetězec už nelze použít k vymazání hodnoty — update ho odmítne. (#5)
- Prázdný `numericalSeriePrefix` (`""`) na create objednávek/nabídek/poptávek, skladových dokladů
  a faktur je validační chyba — dřív prošel (`numericalSeriePrefixField` s `.min(1)`, #4).

### Odebráno

- **Zastaralý `docs/TODO-implementation.md`** (#48): popisoval stav před tickety #1–#44
  (187 nástrojů místo dnešních 203, `definitionXMLTransfers` a detaily objednávkových dokladů
  jako chybějící, nepoužitý fragment `ORDER_DOCUMENT_DETAIL_FIELDS`) a nic na něj neodkazovalo.
  Aktuální katalog a počty nástrojů jsou v README (počty hlídá `test/readme-counts.test.mjs`);
  jediná platná informace z něj – výrobní listy jsou jen pro čtení, API pro ně nemá mutace –
  je teď u `list_production_notes` v README.

### Opraveno

- **`update_account_chart` bez druhu / typu účtu selhal** (#78, ověřeno): Money chce druh, typ i podtyp účtu v každém
  importu – úprava jen názvu skončila „[-37612] Není zadaný druh účtu“ / „[-37614] Není zadaný příznak Ovlivňující daň
  z příjmů“. Nově se vynechané `type`, `subtype1`, `subtype2` pošlou s uloženou hodnotou (`resendStored` v update
  guardu). `create_/update_account_chart` mají nové `subtype1` (aktivní / pasivní / nákladový / výnosový – Money ho
  vyžaduje, jinak „[-37613] Není zadaný správný typ účtu“) a `subtype2`; `list_account_charts` vrací i `subtype2`.
- **Import, který nic nezapsal, hlásil úspěch** (#78, ověřeno 2026-12-17 v testovací agendě): když definice XML
  importu nemá druh záznamu zaškrtnutý ve filtru (v agendě 019 `create_vat_accounting_tr` a
  `create_account_assignment_tr`), Money import ukončí stavem WARNING s `isSuccess`, ale nezapíše nic – jediná hláška
  „[99999] Nebyl proveden import žádného záznamu …“ je v bloku `<Control>` výstupní zprávy, který se nečetl. Nástroj
  vracel `success: true`. Nově se `<Control>` čte (`moneyMessages`) a takový zápis je chyba „Money S3 NIC NEZAPSALO“
  s názvem definice.
- **Import se stavem ERROR může záznam číselníku přesto založit** (#78, ověřeno): `create_account_chart` bez druhu účtu
  skončil „[-37612] Není zadaný druh účtu“ a účet v Money byl (bez druhu, nečitelný), stejně předkontace s neplatným
  účtem. Nástroj hlásil jen „Import selhal“. Nově `create_*` s kontrolou klíče po chybě klíč znovu přečte a když záznam
  existuje, odpověď začíná „POZOR: … záznam PŘESTO ZALOŽILO (neúplný) … Create NEOPAKUJ“. `create_account_chart`
  má `type` povinný (Money ho vyžaduje).
- **Seznamy vracely smazané doklady** (#78, ověřeno): Money smazanou fakturu, pokladní a bankovní doklad, interní
  doklad, závazek, pohledávku a záznam deníku eviduje dál s `isDeleted: true` a API je vrací spolu s platnými (i
  v `totalCount`); filtr `isDeleted` nemá. `list_issued_invoices` / `list_received_invoices` navíc `isDeleted`
  nevybíraly vůbec – smazaná faktura se tak např. v `remainingAmountGt: 0` tvářila jako neuhrazená. Nově ji těchto
  9 seznamů ze stránky vyřadí (`deletedOnPage`, varování, že `totalCount` je zahrnuje), `includeDeleted: true` je vrátí;
  `get_*` smazaného záznamu varuje „Záznam je SMAZANÝ“.
- **Jeden nečitelný záznam shodil celý seznam** (#78, ověřeno): účet bez druhu (viz výše) vrací při čtení
  „Unexpected Execution Error“ a `list_account_charts` celé selhalo. Nově čtení, jehož chyby míří jen do položek
  stránky, vrátí ostatní záznamy a varování, který záznam Money nevrátilo.
- **Artikl se v zápisech páruje podle katalogového čísla, čárového kódu nebo PLU** (#24, ověřeno v testovací
  agendě 019): Money S3 artikl podle GUID ani zkratky nespáruje – `create_warehouse_stock`, skladová položka
  dokladu i objednávky s `articleGuid` končily „[-20002] Pro záznamy bez klíče …“, resp. „Nenalezena skladová
  zásoba!!!“, a `update_article` podle GUID chybou. Server teď před zápisem načte artikly podle GUID
  (`ArticlePairingKeys`, `src/helpers/article-keys.ts`) a ke každému odkazu doplní jejich katalogové číslo, čárový kód
  a PLU; artikl bez nich (nebo neznámý GUID) se odmítne, nic se neodešle. `update_article` pošle uložené klíče, které
  volající nezměnil (Money páruje podle kteréhokoli shodného), a odmítne úpravu, která by změnila všechny.
- **`update_wage` za měsíc bez mzdy mzdu založí** (#23, ověřeno v testovací agendě: 10/2026 a 12/2026 → `Add`).
  API mzdy číst neumí, takže to nejde zjistit předem; odpověď je nově chyba „ZALOŽILO NOVÝ … Mzda_ID N“ (pojistka
  z #74) a popis nástroje to uvádí. `delete_wage` a `update_wage` vrací vždy `moneyReport` – smazaná mzda
  (OsCislo, Mesic, Rok) a `Mzda_ID` upravené mzdy, jediné ověření, které API u mezd nabízí.
- **HTTP 500 s chybou validace mutace nebyl „neznámý výsledek“** (#23 bod 3): Hot Chocolate vrací chybu dotazu
  (neznámé pole vstupu …) jako HTTP 500 s `errors` a bez `data` – požadavek se nikdy neprovedl. Taková odpověď je
  teď běžná chyba, ne „Výsledek zápisu je neznámý“; jiné 5xx (502/503/504, `data: null`) zůstávají neznámé.
- **Datum v jiném formátu než YYYY-MM-DD a tiché oříznutí `pageSize`** (#77): každý parametr s formátem
  `YYYY-MM-DD` v popisu (i vnořený, např. v položkách) přijme jen tento formát (případně s časem, jak ho vrací
  `get_*`); „15.12.2026“ se odmítne českou hláškou „Datum musí být ve formátu YYYY-MM-DD …“ místo GraphQL chyby
  „Date cannot parse the given literal …“, nic se neodešle (`src/helpers/date-format.ts`, JSON schéma nese `pattern`).
  Filtry `dateFrom` / `dateTo` posílají z data s časem jen den. `pageSize` nad `MAX_PAGE_SIZE` se dál omezí, ale
  odpověď nese varování.
- **Částečná `partnerAddress` v `update_*_invoice` mazala IČO, DIČ, adresu i adresu příjemce** (#76): Money bere
  partnera dokladu jako celek (ověřeno v testovací agendě: samotný nový název smazal IČO, DIČ, ulici, obec, PSČ,
  fakturační i dodací adresu). Server nově doplní z uloženého dokladu IČO, DIČ a nezadané části obchodní adresy,
  pošle zpět adresu konečného příjemce (`deliveryAddress.deliveryAddress`) a po zápisu ověří, že zůstaly; zkontroluje
  i to, že se požadovaná změna opravdu zapsala (`notApplied` + varování). Nové IČO nebo `guid` = jiný partner, nic se
  nedoplňuje. Odmítne se (nic se neodešle): přejmenování / změna adresy partnera, který je firmou z adresáře se
  stejným IČO (Money údaje převezme z adresáře a změnu ignoruje), doklad s kontaktní osobou nebo vlastní fakturační
  adresou (API je neumí zapsat zpět). Stejně u objednávek, nabídek a poptávek (tam zatím neověřeno – agenda nemá sklad).
- **`update_company` jen podle GUID končil chybou a změna IČO / kódu zakládala druhou firmu** (#74): Money páruje
  úpravu adresáře podle IČO a kódu partnera (ověřeno v testovací agendě: samotné GUID → „Pro záznamy bez klíče …“,
  jiný kód při stejném IČO založil novou firmu). Server nově doplní IČO a kód z uložené firmy; jinou hodnotu,
  než má uložená firma, odmítne (nic se neodešle), firmu bez IČO i kódu také. Pojistka: když výstupní zpráva
  u `update_*` hlásí `Add` (Money záznam nespárovalo a založilo nový), odpověď je chyba „ZALOŽILO NOVÝ …“.
- **`create_*` dokladu s datem v jiném roce přepsal existující doklad** (#73, kritické): Money bez
  `definitionXMLTransfer.year` zapíše každý nový doklad do aktuálního roku agendy bez ohledu na jeho datum
  (ověřeno v testovací agendě: FV s datem 2025-12-16 skončila v roce 2026 a přepsala tamní FV se stejným číslem),
  kontrola čísla přitom hledala v roce 2025. Nově se cílový rok (`year`, jinak rok data účetního případu /
  vystavení / DUZP / skladového pohybu, jinak aktuální rok) posílá vždy – i bez `documentNumber`. Ověřeno živě:
  FV a závazek s datem 2025 se založí do 2025. Pojistka navíc: když výstupní zpráva importu u `create_*` hlásí
  `Update` (Money záznam spárovalo s existujícím), odpověď je chyba „PŘEPSALO existující …“, ne úspěch.
- **Úprava dokladu už nemaže položky, souhrn DPH ani rozúčtování** (#72): Money S3 při `update_*` dokladu slučuje
  hlavičku (co se nepošle, zůstane), ale bloky dokladu nahrazuje celé – co import nenese, smaže. Ověřeno
  v testovací agendě 2026-12-15: změna jen popisu smazala všechny položky vydané i přijaté faktury (0 Kč), změna
  poznámky závazku vynulovala částku a doklad přepnula na „nezaúčtovat“ (37111). Update guard teď s kontrolním
  čtením načte i tyto bloky a ty, které volající neposlal, pošle zpět z uloženého dokladu
  (`src/helpers/replaced-blocks.ts`, `GuardedUpdateSpec.replacedBlocks`): faktury – položky, u faktury bez položek
  souhrn DPH; závazky, pohledávky, interní doklady – souhrn DPH, účetní položky (`accountingItemsAcc`) a
  `isNotAccounting`; pokladní doklady – položky, souhrn DPH, účetní položky obou evidencí; bankovní doklady – souhrn
  DPH. Co nejde poslat zpět beze ztráty (skladová položka, odpočet zálohy, kurzový rozdíl zálohy, Intrastat, země
  původu, příznak nákladu, zálohové proforma položky, položky / rozúčtování, které vstup updatu nemá), update
  odmítne – nic se neodešle. Objednávky, nabídky, poptávky a inventurní doklady (zachování nejde v testovací agendě
  ověřit – chybí sklad) se s položkami bez `items` odmítnou. Po importu se doklad znovu načte a zachované bloky
  porovnají; rozdíl je chyba s GUID importu a původním stavem („Zápis NEOPAKUJ“), nenačtený doklad varování.
  Odpověď uvádí `preserved` (co se poslalo zpět) a `preservedVerified`. Odmítne se i úprava, která mění to, z čeho
  Money zachovávaný blok odvozuje (předkontace nebo členění DPH u dokladu s rozúčtováním, měna či kurz u faktury
  s položkami / souhrnem DPH), a úprava dokladu s uživatelskými poli nebo platebními prostředky (jejich
  zachování zatím není ověřené; přílohy, úhrady, příznaky a vazby na jiné doklady úpravu přežijí – ověřeno). Převodníky vypisují pole vstupního typu
  výslovně; `test/replaced-blocks.test.mjs` hlídá, že zapisují každé pole vstupního typu kromě zdokumentovaných.
- **`update_*` faktury a pokladního dokladu jen podle GUID už nekončí chybou importu** (#74): Money páruje import
  podle čísla dokladu; když ho volající nezadal, pošle se číslo nalezeného dokladu (`GuardedUpdateSpec.pairBy`).
  Jiné číslo než má nalezený doklad se odmítne – Money by místo změny založilo kopii (přečíslování přes update nejde).
- **`create_*`: prázdný povinný klíč už tiše nezahodí `year` a klíč s okrajovými mezerami neobejde kontrolu
  existence** (#71, navazuje na #64/#69): prázdná (nebo jen z mezer) zkratka / číslo účtu ročního číselníku se
  brala jako nezadaný klíč – kontrola skončila dřív, než určila rok, a záznam se poslal s prázdnou zkratkou a bez
  zadaného `year` (do výchozího roku Money). Nově se prázdný povinný klíč odmítne („Parametr shortCut je prázdný —
  nic se do Money neodeslalo.“): zkratka / číslo účtu ročních číselníků, název parametru, zkratka členění DPH, artikl
  a sklad zásoby i zadané `documentNumber` (rada: číslo vynech, Money přidělí nové z řady). Pravidlo „prázdný =
  nezadaný“ z #69 zůstává jen pro nepovinné klíče (IČO a kód firmy, GUID / čárový kód / katalog / PLU artiklu).
  Klíč s mezerou na začátku nebo na konci (`" FV2026001"`, `"S1 "`) se u každého `create_*` odmítne, nic se
  nečte ani neodešle – kontrola filtrovala přesnou hodnotu, kdežto `update_*`/`delete_*` párují klíče ořezané,
  takže by kopie s mezerou prošla vedle existujícího záznamu a import ho mohl přepsat nebo zdvojit. Roční
  `create_*` (`scope` `agendaYear`) určí cílový rok i bez klíče ke čtení. Testy v `test/create-key-check.test.mjs`
  a `test/create-document-number.test.mjs`.
- **`create_*` dokladu s `documentNumber` bez `year` a bez data zapíše doklad do roku, ve kterém číslo ověřil** (#70,
  navazuje na #64): kontrola čísla v takovém případě četla aktuální účetní rok agendy (poslední z `list_years`), ale
  zápis rok nenesl – Money mohl doklad bez data založit do jiného roku (např. podle dnešního data), kde se číslo
  neověřilo, a hrozil přepis originálu nebo duplicita. Týká se hlavně `create_cash_voucher` a `create_bank_statement`
  (všechna data volitelná, vstup nemá `year`), u `create_internal_document`, `create_liability` a `create_receivable`
  bez `year` i data. `executeDocumentCreate()` teď ověřený rok pošle jako `definitionXMLTransfer: { shortCut, year }`
  (`withCreateYear()`, stejně jako roční `create_*`; zadaný `definitionShortcut` rok zachová). S `year` nese rok záznam
  sám, se zadaným datem Money zařadí doklad podle něj (ověřené jsou všechny roky, do kterých data patří); bez
  `documentNumber` zůstává požadavek beze změny. Test pro každý z 19 `create_*` s `documentNumber`: rok kontroly =
  rok v zápisu.
- **Hlášky kontroly klíče před `create_*` podle typu klíče** (#69, z review !65): klíč, který není číslem dokladu,
  má vlastní znění („Inventurní doklad 12 v inventuře 3 v roce 2026 už existuje“ místo „Doklad (inventurní doklad)
  inventura 3, inventurní doklad 12 …“); při chybě čtení hláška radí jen „Zkus to znovu.“, ne měnit klíč; rozsah
  kontrolovaných let je explicitní (`CreateKeyYears`: doklad / rok agendy / bez roku) místo prázdných parametrů.
- **`create_stock_taking_document` ověří, že inventurní doklad ještě neexistuje** (#68, obdoba #64): kopie
  z `get_stock_taking_document` s existujícím `stockTakingId` + `stockTakingDocumentId` (párovací klíč XML importu,
  podle něj hledá záznam i `update_stock_taking_document`) se odeslala bez čtení – Money mohl přepsat originál nebo
  založit duplicitu. Nástroj teď před zápisem přečte (`CreateNumberCheck_stockTakingDocuments`,
  `executeKeyedCreate()` v `src/helpers/document-number-check.ts`, od #69 společně s ostatními `create_*`)
  inventurní doklady s tímto klíčem v cílovém účetním roce (`year`, jinak aktuální rok agendy); živá shoda
  → „Inventurní doklad Y v inventuře X v roce Z už existuje — nic se do Money neodeslalo. Pro změnu existujícího
  záznamu použij update_stock_taking_document, nebo zvol jiné číslo inventurního dokladu“. Nedokončená kontrola se
  také odmítne. Popis nástroje to uvádí. Testy v `test/create-document-number.test.mjs`.
- **`update_*` dokladů odmítne rok záznamu mimo 1990–2100** (#68, z review !64): rok, který Money vrátí u nalezeného
  dokladu, se dosud kontroloval jen jako celé číslo, takže `0` nebo záporný rok by odešel v `definitionXMLTransfer.year`;
  teď platí stejný rozsah jako u parametru `year` (`MIN_ACCOUNTING_YEAR` / `MAX_ACCOUNTING_YEAR`).
- **`update_*` dokladu bez výchozí definice XML přenosu dostane vlastní hlášku** (#68, z review !64): místo
  zavádějícího „Záznam se nepodařilo před zápisem načíst“ se ještě před čtením odmítne s radou zadat
  `definitionShortcut` (dnes to žádný nástroj nepostihuje, jde o pojistku pro nové nástroje).
- **`update_*` dokladů zapisuje do účetního roku nalezeného dokladu** (#67, obdoba #11): lookup dokladů hledá
  ve všech letech, ale mutace se posílala bez roku, takže Money import směroval do výchozího roku – doklad, který
  existuje jen v jiném roce, tam nenašel a mohl založit nový se stejným číslem nebo GUIDem, zatímco původní zůstal
  beze změny. `update_issued_invoice`, `update_received_invoice`, `update_cash_voucher`, `update_bank_statement`,
  `update_internal_document`, `update_liability`, `update_receivable`, šest `update_*` objednávek, nabídek
  a poptávek, šest `update_*` skladových dokladů a `update_stock_taking_document` teď posílají
  `definitionXMLTransfer: { shortCut, year }` s rokem záznamu, který lookup našel (`GuardedUpdateSpec.documentYear`
  v `executeGuardedUpdate()`; zkratka = `definitionShortcut`, jinak výchozí definice mutace). Lookupy dokladů
  vybírají `year`; záznam bez čitelného roku se odmítne a nic se neodešle. Hláška nejednoznačného čísla ve více
  letech už netvrdí, že update rok neposílá. Test `test/document-update-year.test.mjs` (všech 20 nástrojů:
  rok záznamu, `definitionShortcut`, chybějící rok, mutace platná proti schématu; každý `update_*` musí být
  zařazen jako doklad, roční číselník nebo záznam bez roku).
- **Seznamy dokladů vracejí `year` a řadí stabilně i napříč roky** (#62): `list_*` objednávek, nabídek,
  poptávek, servisů, oprav (`ORDER_DOCUMENT_LIST_FIELDS`) a skladových dokladů (`IN_STORE_DOCUMENT_LIST_FIELDS`)
  a `list_numerical_series` nevybíraly `year`, ačkoli `get_*`/`delete_*` týchž dokladů ho při ID nebo čísle
  opakovaném mezi roky vyžadují – dva řádky se stejným `id` nešly rozlišit. ID dokladů se mezi účetními roky
  opakují, takže tie-breaker `id` (#44) nebyl unikátní klíč: seznamy, jejichž `…SortInput` má `id` i `year`
  (faktury, pokladní, bankovní a interní doklady, závazky, pohledávky, žurnály, objednávkové, skladové
  a inventurní doklady), teď řadí podle zvoleného pole, pak `id` a `year` (`DOCUMENT_TIE_BREAKERS`
  v `src/helpers/filters.ts`). Testy v `test/list-order.test.mjs` odvozují sadu ze schématu: každý seznam
  s `id` + `year` v řazení je musí mít jako tie-breakery a každý seznam, jehož záznamy mají `year`, ho musí vybírat.
- **Drobnosti z review !59** (#64): `test/update-record-identity.test.mjs` ověřuje, že `UPDATE_TOOLS` pokrývá všechny
  registrované `update_*`; když uložený záznam vrátí identifikátor (`id` / `year` / `guid`) jako `null`, `update_*`
  už nehlásí „Kopie patří k jinému záznamu … uloženo null“, ale srozumitelně, že identifikátor nejde ověřit a má se
  z kopie vynechat (nic se neodešle; lišící se jiný identifikátor má přednost); nápověda let v hlášce
  o nejednoznačném dokladu vynechá i rok `null` (`y != null`).
- **`update_*` z kopie `get_*` už nepřepíše jiný záznam** (#61): identifikátory záznamu z kopie (`id`, `year`, `guid`
  na nejvyšší úrovni), pro které `update_*` nemá parametr, se dosud tiše zahodily a s záznamem nalezeným klíčem
  (číslo dokladu, zkratka, `articleGuid` + `warehouseCode`, …) se neporovnaly. Kopie objednávky ID 42 se změněným
  číslem dokladu tak přepsala hlavičku i všechny položky jiné objednávky. Nyní je čtení před zápisem načte
  (`withStoredFields()`) a porovná se záznamem nalezeným klíčem (u ročních číselníků se záznamem cílového roku):
  shoda → vynechají se, rozdíl → chyba „Kopie patří k jinému záznamu – klíč se změnit nedá … nic se neodeslalo“.
  GUID se porovnává bez ohledu na velikost písmen. Týká se objednávek, nabídek, poptávek, `update_bank_statement`,
  `update_stock_taking_document`, všech skladových dokladů, `update_centre` / `_operation` / `_vat_accounting_*` /
  `_job_order` / `_warehouse_stock` a dalších `update_*` s klíčem jiným než `id`. Regresní test
  `test/update-record-identity.test.mjs` (všechny `update_*`: rozšířený lookup platný proti schématu, shoda projde,
  každý jiný identifikátor odmítnut).
- **`get_stock_taking_document` při nejednoznačném klíči neradí neexistující `id`** (#61): hláška
  `fetchDocumentDetail()` nabízí `id` jen nástrojům, které ho mají (`DocumentDetailConfig.acceptsId`);
  `get_stock_taking_document` radí jen `year` s nalezenými roky. Dřív agent podle nápovědy poslal `id`, to se tiše
  zahodilo a vrátilo se stejné odmítnutí.
- **Odvozený dotaz „ve kterých letech záznam existuje“ je pod kontraktní kontrolou u všech `get_*` s `year`** (#60,
  review !57): `npm run check:contract` (SK i CZ agenda) a nový test `test/other-years-contract.test.mjs` volají každý
  `get_*` s parametrem `year` s klíčem, který v daném roce chybí, a ověří, že se pošle právě jeden dotaz
  `OtherYears_<root>` platný proti `docs/schema.graphql`. Chyba tohoto dotazu se tiše převádí na
  „Ostatní účetní roky se nepodařilo ověřit“, takže rozbité odvození by nápovědu trvale vypnulo bez pádu testu
  (dosud ji test hlídal jen u 5 nástrojů). Zrušené čtení `get_*` vrací neutrální hlášku
  `CALL_CANCELLED_READ_MESSAGE` („… dřív, než se čtení dokončilo — nic se nezapisovalo. Dotaz lze bezpečně
  zopakovat.“) místo hlášky o neodeslaném zápisu. Hlášky „nebyl(a) nalezen(a)“ faktur, účetních dokladů, firem
  a zaměstnanců končí tečkou, takže připojená nápověda začíná novou větou (`fetchSingleRecord()` tečku
  doplní i jinde). Komentář u cache `otherYearsQueries` vysvětluje, proč není omezená (klíče jsou jen statické
  detailní dotazy).
- **Nápověda „existuje v jiném roce“ u `get_*` už nepřepíše hlášku a nečte celé doklady** (#59, review !56):
  - Když selže dotaz na ostatní roky (síť, chyba API), odpověď zůstane „… nebyl(a) nalezen(a)“ a doplní větu,
    že ostatní účetní roky se nepodařilo ověřit (`OTHER_YEARS_UNCHECKED_HINT`, obdobně jako u ochrany mazání).
    Zrušené volání zůstává zrušené (`CallCancelledError` se propaguje, dotaz se po zrušení už nepošle).
  - Ostatní roky se čtou lehkým dotazem jen s `totalCount items { id year }`, odvozeným z detailního dotazu
    (`otherYearsQuery()`) – dřív se načítalo až 10 celých dokladů včetně položek.
  - `get_job_order` vypisuje kandidáty nejednoznačné zkratky společnou funkcí `candidate()`.
  - Test porovnání `partnerAddress.company` z kopie `get_*` pokrývá všech 6 objednávkových `update_*`;
    CLAUDE.md upřesňuje, že skladové doklady porovnávají `partnerAddress` jako celek.
- **Nestabilní test `requestTimeout` (#32) v CI** (#59): test používal `requestTimeout` 300 ms, takže na vytíženém
  runneru občas dostal i běžný `initialize` 408. Nově má běžný požadavek rezervu (1,5 s / 1 s), první session
  vznikne dřív, než se otevře pomalý požadavek, a obsazení slotu se synchronizuje na událost `request` serveru
  místo časování. Přerušený pomalý požadavek po skončení testu už nevyvolá `unhandledRejection`.
- **Zbývající `get_*` s `take: 1` kontrolují nejednoznačnost, faktury upozorní na zkrácené položky** (#58):
  - `get_job_order` má volitelný parametr `year` (1990–2100). Zakázky se vedou po účetních letech a zkratka se
    mezi roky opakuje; bez `year` nástroj vracel první shodu (třeba zakázku z roku 2025). Nově čte 2 záznamy
    s `totalCount` a zkratku nalezenou ve více letech odmítne s výpisem zakázek (id, rok, zkratka, název)
    a výzvou zadat `year`.
  - `get_company`, `get_article`, `get_warehouse_stock` a `get_employee` hledají podle ID, které je podle schématu
    v agendě jedinečné (typy nemají `year`); jako pojistka čtou 2 záznamy s `totalCount` a víc shod odmítnou
    místo vrácení libovolné.
  - Společné jádro všech těchto `get_*` je `fetchSingleRecord()` v `helpers/document-detail.ts` (používají ho
    i `fetchDocumentById()` z #56 a `fetchDocumentDetail()` z #20). Klíč zadaný s `year`, který v tom roce
    neexistuje, se dohledá ve všech letech a hláška uvede, ve kterém roce existuje („V roce 2026 neexistuje,
    existuje ale v roce 2025 – zadej správný year (2025), nebo year vynech.“) – u zakázek, faktur, účetních,
    objednávkových, skladových i inventurních dokladů.
  - `get_issued_invoice` / `get_received_invoice` předávají `DETAIL_ITEMS_TRUNCATED_HINT`: při zkrácení odpovědi
    (`MCP_MAX_OUTPUT_CHARS`) `outputTruncated` výslovně varuje, že položky jsou neúplné a nepatří do `update_*`.
  - Doplněk z review !55: `update_*` objednávek, nabídek a poptávek porovná `partnerAddress.company` z kopie
    `get_*` s uloženou vazbou na firmu (rozhodnutí 17) – shoda se vynechá, jiná firma skončí chybou „… nejde přes
    update_* změnit — nic se neodeslalo. … Vazbu dokladu na firmu z adresáře (company) přes update změnit nejde.“;
    dřív se tiše zahodila. `create_*` ji z kopie dál vynechá (nový doklad).
  - Hláška k odkazu bez klíče uvádí parametr celou cestou: `partnerAddress.company` bez `guid` → „Odkaz zadej
    parametrem partnerAddress.guid“ (dřív jen `guid`), odkaz v položce → `items[0].centreShortCut`.
  - Pole zploštělé adresy z kopie `get_*`, pro která nástroj nemá parametr (`street` / `municipality`
    v `partnerAddress.businessAddress` skladových a objednávkových dokladů), se u `create_*` odmítnou s cestou,
    kterou je Money zapisuje („Money ho zapisuje jako partnerAddress.businessAddress.street, pro to ale nástroj
    nemá parametr“); u účetních dokladů se cesta přepočte na vstupní (`partnerAddress.address.street` →
    `partnerAddress.businessAddress.street`).
  - Neznámý klíč uvnitř jakéhokoli odkazu z `get_*` (`centre: { shortCut, foo }`, nejen ve zploštělých adresách)
    se odmítne „Neznámé pole centre.foo — nic se neodeslalo“; regresní test na obyčejný odkaz.
  - Testy `test/get-ambiguity.test.mjs` a rozšířený `test/written-through.test.mjs`.
- **Kopie z `get_*`: pole zapisovatelná jinou cestou se už tiše nezahodí, zploštělé adresy se mapují** (#57):
  - `create_*` / `update_*` přijatých a vydaných objednávek, nabídek a poptávek mají nové parametry
    `exchangeRate` / `exchangeRateAmount`, zapisované do `currency` spolu s `currencyCode` (jako u faktur, včetně
    pravidla z #55: bez `currencyCode` je `create_*` odmítne – domácí 0 / 1 vynechá –, `update_*` je porovná
    s uloženým kurzem). Dřív se kurz z kopie i zadaný ručně tiše ztratil. Sdílené funkce jsou nově
    v `helpers/exchange-rate.ts`.
  - Pole, která vstupní typ zapisuje jinou cestou než svým názvem, se už neberou jako „jen ke čtení“
    (`WRITTEN_THROUGH` v `helpers/unknown-keys.ts`): `exchangeRate` / `exchangeRateAmount` dokladů
    (→ `currency.*`, např. pokladní a bankovní doklady, interní doklady, závazky, pohledávky), `email` /
    `phoneNumber` dokladů (→ `partnerAddress.*`), `userField1–3` objednávkových dokladů (→ `userFields`),
    `postalCode` / `country` adres (→ `municipalityPostalCode.postalCode` / `countryName`),
    `partnerAddress.company.guid` (→ `partnerAddress.guid`) a `partnerAddress.address` účetních dokladů
    (→ `businessAddress`). Kde nástroj parametr nemá, `create_*` je odmítne s cestou, kterou je Money zapisuje
    (kurz domácí měny 0 / 1 vynechá), `update_*` je porovná s uloženým záznamem.
  - Na parametry se mapuje: `partnerAddress.company.guid` faktur → `partnerAddress.guid` (vazba na firmu v adresáři
    se neztratí, jiný GUID přepojí firmu, rozpor s `partnerAddress.guid` → chyba);
    `partnerAddress.businessAddress.{name, street, municipality, postalCode, country}` faktur → ploché
    `partnerAddress.*`; `businessAddress.{name, street, municipality, countryName}` z `get_company` →
    `name` / `street` / `municipality` / `countryName` (`create_company` / `update_company` mají nový parametr
    `countryName`); `partnerAddress.businessAddress.name` (u účetních dokladů `partnerAddress.address.name`) →
    `partnerName` a `partnerAddress.identificationNumber` → `partnerIdentificationNumber` / `partnerIco`;
    `email` / `phoneNumber` faktury → `partnerAddress.email` / `phoneNumber`. Změna názvu partnera nebo firmy
    z kopie se tak zapíše místo nepravdivé hlášky „nejde přes update změnit … změň přímo v Money“.
  - Hlášky radí parametr, kterým hodnotu zapsat: `definitionSalePrices` z `get_warehouse_stock` → „Hodnotu zadej
    parametrem salePrices“ (u `create_*` i v porovnání `update_*`); pole bez parametru uvedou cestu, kterou je
    Money zapisuje.
  - Ve zploštělých adresách (`businessAddress` z `get_company`, `partnerAddress.businessAddress` faktur,
    `partnerAddress` objednávkových dokladů) se jako část „jen ke čtení“ přeskočí jen pole, které `get_*` na té
    úrovni opravdu vrací. Jiný klíč (překlep, nebo třeba `postalCode` v `businessAddress` firmy, který
    `get_company` nevrací) skončí chybou „Neznámé pole … — nic se neodeslalo“ a už se tiše nezahodí (review !55).
  - `create_issued_invoice` s `partnerAddress.company` bez `guid` (jen `{ id }`) nově skončí chybou „nemá
    vyplněný klíč (guid)“ s radou zadat `partnerAddress.guid`; dřív se pole tiše zahodilo.
  - Při kopii z `get_*` do `update_*` se `partnerAddress` posílá jen s namapovanými poli (u objednávek
    `identificationNumber` a `businessAddress.name`, u faktur např. jen `email`), stejně jako při zadání
    parametrů ručně. Vazbu dokladu na firmu (`partnerAddress.company.id` z kopie) nástroje objednávek nemění
    (od #58 ji `update_*` porovná s uloženou vazbou).
  - Regresní test prochází každé pole „jen ke čtení“ na každé úrovni proti polím vnořených vstupních typů;
    zbylé shody (čárový kód dokladu vs. položek, údaje karty artiklu u zásoby a skladových položek, …) jsou
    jednotlivě zkontrolované. Hledá jen stejný název o jednu úroveň hlouběji; přejmenovaná pole (`address` →
    `businessAddress`) a hlubší cesty jsou v `WRITTEN_THROUGH` ručně. Testy `test/written-through.test.mjs`.
- **`get_*` faktur a účetních dokladů nevrátí doklad z jiného roku** (#56): `get_issued_invoice`,
  `get_received_invoice`, `get_cash_voucher`, `get_bank_statement`, `get_internal_document`, `get_liability`
  a `get_receivable` hledaly podle `id` s `take: 1` bez `totalCount` a vracely první shodu. ID dokladů se mezi
  účetními roky opakují, takže bez `year` mohl přijít libovolný doklad se stejným ID (třeba z roku 2025) a jeho
  kopie do `update_*` (klíčem je `guid`) by upravila doklad jiného roku. Nově čtou 2 záznamy s `totalCount`
  (`fetchDocumentById()` v `helpers/document-detail.ts`, stejně jako detaily objednávkových a skladových dokladů,
  #20) a nejednoznačné ID odmítnou s výpisem nalezených dokladů (id, rok, číslo, datum) a výzvou zadat `year`.
  Popis nástrojů i parametru `year` to uvádí. Test `test/document-by-id.test.mjs`.
- **Kopie z `get_*` do `update_*` a `create_*`** (#55, review !52):
  - Pole položek, která update nemění (`plu`, `serialNumber`, …), se už neporovnávají podle indexu: položky
    nemají v API identifikátor, takže se s uloženými párují podle pořadí – každá zadaná položka s takovými poli
    se hledá mezi dalšími uloženými položkami. Smazaná nebo vložená položka uprostřed ani nová položka (bez
    těchto polí) už nekončí chybou; přeházené pořadí nebo hodnota, kterou žádná uložená položka nemá, dál ano.
    Test hlídá, že `get_*` u seznamů `update_*` (v libovolné hloubce) nevrací `id` / `guid` (jinak párovat podle něj).
  - `exchangeRate` / `exchangeRateAmount` bez `currencyCode` se u `create_*` / `update_*` faktur tiše zahodily;
    teď se u `create_*` odmítnou lokálně („… se zapisuje jen spolu s currencyCode — nic se neodeslalo“); hodnoty
    domácí měny 0 a 1 (kopie faktury v CZK, kde `currency` je prázdné) se tam dál vynechají. U `update_*` se kurz
    bez `currencyCode` porovná s uloženým záznamem: shoda → vynechá se, rozdíl (např. 100 → 1 u faktury v cizí
    měně) → stejná chyba, takže se změna kurzu tiše neztratí.
  - Hláška nespárované položky uvádí, že „uloženo“ je uložená položka na stejném indexu. Známé omezení: smazanou
    položku nejde bez identifikátoru poznat (uloženo `[P1, P2, P3]`, zadáno `[P2, P3]` projde jen s upozorněním).
  - `create_*` vynechá `guid` i u prvků seznamů (např. pobočky firmy `branches[].guid`), nejen u záznamu;
    `guid` vnořený hlouběji (ne identifikátor prvku) se dál odmítne.
  - Update jen s klíčem a poli, která update nemění, vracel obecné „Update obsahuje jen identifikaci záznamu“
    i tehdy, když se pole lišila; teď se nejdřív porovnají s uloženým záznamem („Pole X nejde přes update
    změnit“) a teprve shoda vrátí chybu update bez změny. Update jen s klíčem se dál odmítne bez čtení.
- **`delete_*` tiše zahazovaly neznámé klíče** (#52): překlep v `year` (`yaer`, `Year`, `rok`,
  `accountingYear`) zod odstranil, kontrola mazání pak bez roku vzala výchozí aktuální účetní rok
  a smazala jiný záznam (např. `delete_centre { id: 1, yaer: 2025 }` smazalo středisko ID 1 z roku 2026).
  Všechny `delete_*` teď neznámé klíče odmítnou ve validaci vstupu („Neznámé pole yaer — nic se
  neodeslalo… nejspíš yaer → year"), nic se nenačte ani nesmaže; striktní schéma (`rejectUnknownKeys`
  s prázdným čtecím stromem, z `get_*` se do mazání nic nekopíruje) odpovídá `additionalProperties: false`
  v `tools/list`. Test ověřuje všechny `delete_*`.
- **Položky zkopírované z `get_*` do `update_*` / `create_*` ztrácely vazby** (#50): sklad, artikl,
  středisko, zakázka, činnost, předkontace, členění DPH a cenová hladina položek (a středisko, zakázka,
  činnost, měna, předkontace … hlavičky) se tiše zahodily, protože se parametry jmenují jinak
  (`warehouseCode`, `centreShortCut`, …); položky se přitom nahrazují celé, takže vazby z dokladu zmizely.
  Teď se převedou na parametry a odešlou; regresní test ověřuje obsah odeslané mutace u všech `update_*`
  s položkami.
- **`shortcut` z `get_article` se tiše zahodil** (#51): `create_article` / `update_article` s polem
  `shortcut` (tak ho vrací `get_article`) založily artikl bez zkratky, resp. přejmenování ztratily. Pole
  lišící se od parametru jen velikostí písmen se teď převede na parametr (`shortcut` → `shortCut`),
  různé hodnoty obou se odmítnou.
- **`null` z `get_*` validace odmítla** (#53): parametr zadaný jako `null` (nevyplněné pole z `get_*`,
  např. `specificSymbol: null`) skončil „Expected string, received null". Teď se bere jako nezadaný a pole
  se nezmění; prázdné hodnoty polí, která nejsou parametry, se vynechají. Dokumentace (README, JSDoc)
  popisuje, co z `get_*` projde (prázdné řetězce `update_*` dál odmítá, #28).
- **Zahazování ignorovaných klíčů ve vnořené úrovni** (#49): `KnownKeysObject._parse` předával
  zodu vstup jako `{ ...input, data }`; ve vnořené úrovni (položky `items[]`, vnořený objekt) je
  vstupem `ParseInputLazyPath`, jehož `path` je getter na prototypu, takže se při spreadu ztratil.
  Kdykoli pak dítě četlo cestu (doplnění výchozí hodnoty, validační chyba, neznámý klíč), volání
  spadlo na `undefined is not iterable` / `path is not iterable` místo zápisu nebo srozumitelné
  hlášky. Teď se předává `{ data, path, parent }`, takže položky zkopírované z `get_*` projdou
  i bez polí s výchozí hodnotou (např. `priceType`) a chyby v nich hlásí správnou cestu
  (`Neznámé pole items[0].bogus`). Regresní testy pokrývají `items[]` i vnořený objekt.
- **Dočištění po review !46/!47** (#48): zrušení volání během čtení dalšího účetního roku
  v guardu mazání (`yearsWithKey()` v `src/helpers/delete-guard.ts`) se už nezmění na „rok se
  nepodařilo ověřit“ – `CallCancelledError` se znovu vyhodí a agent dostane hlášku o zrušeném
  volání (dřív odmítnutí s „nepodařilo se ověřit“, zápis se ani tak neodeslal). Zápis odeslaný
  po zrušení volání se loguje jednou (`logWriteAfterCancel()`); stav importu po dokončení
  kontroly přijde jen jako doplnění se stejným GUID (`logCancelledWriteState()`), dřív se
  zapsal dvakrát celý. Hláška „Neznámé pole“ skloňuje počet dalších polí („a 1 další“,
  „a 2–4 další“, „a 5 dalších“). Komentář `CallCancelledError` uvádí, že ji na chybu nástroje
  převádějí guardy; JSDoc `KnownKeysObject` a CLAUDE.md varují, že schéma odvozené přes
  `.extend()` / `.partial()` / `.pick()` výjimku pro klíče z `get_*` ztratí (test to hlídá).
- **Zrušené volání už zápis neodešle** (#47): `defineTool()` předává `extra.signal` volání
  (klient poslal `notifications/cancelled`, nebo se zavřela session – DELETE /mcp, TTL, limit
  nečinnosti, vypnutí serveru) přes `AsyncLocalStorage` (`src/helpers/cancellation.ts`)
  až k zápisu. `executeMutationWithCheck()` těsně před odesláním mutace zrušené volání odmítne
  („Volání bylo zrušeno … nic se do Money neodeslalo“), guard mazání přestane po zrušení
  stránkovat a číst další účetní roky. Dřív guardy (`executeGuardedUpdate`,
  `executeGuardedDelete`) i `create_*` po zrušení dál četly a mutaci odeslaly, zatímco agent
  dostal jen `AbortError` bez GUID – a zápis poslal znovu (u `create_*` duplikát). Odeslaná
  mutace se nikdy neruší: dokončí se včetně kontroly importu a její GUID s agendou se zaloguje
  (`console.error`), aby šel dohledat přes `check_import_status`.
- **Guard mazání stránkuje s deterministickým řazením** (#45): čtení před smazáním
  (`readAll` v `src/helpers/delete-guard.ts`) posílá u každé stránky pevné `order`
  (dotazy `LookupDelete_*` v `src/graphql/queries/delete-lookups.ts` nově deklarují
  `$order: [<Typ>SortInput!]`). Doklady se řadí podle `year` + `id`, parametry, firmy a artikly
  podle `id`, roční číselníky bez `id` v řazení podle zkratky a roku (předkontace DPH i podle
  typu), účtový rozvrh podle účtu a roku, členění DPH podle zkratky, typu a poslední změny,
  skladové zásoby podle zkratky a `warehouse.id`.
  Dřív se stránkovalo bez řazení: u klíčů, podle kterých API neumí filtrovat (ID středisek,
  činností, zakázek a předkontací DPH), mohlo nestabilní pořadí záznam ze stránek vynechat
  a mazání bez `year` pak prošlo, i když stejné ID v jiném roce označovalo živý záznam.
- **Limit výstupu platí pro celou odpověď** (#39): jediný nadlimitní záznam v `list_*` se zkracuje
  proti celé obálce (stránkování, `message`, upozornění o zkrácení), ne jen proti samotnému záznamu,
  a pole `warning` (např. o neúplných datech) přidané po zkrácení už odpověď nad
  `MCP_MAX_OUTPUT_CHARS` nevytlačí — odpověď z `toolSuccess` / `toolListResponse` se v takovém
  případě sestaví znovu s rezervou pro varování. Když `nextPage` vyjde s malým `pageSize` (pod 5,
  např. `page: 48, pageSize: 1` po offsetu 47), `message` navíc radí začít znovu od `page=1`
  s menším `pageSize` nebo zpřesnit filtr. Záznam bez pole, které jde zkrátit (např. jeden obří
  text), se dál vrací celý — zdokumentovaná výjimka z limitu (rozhodnutí v #39).
- **Deterministické pořadí seznamů dokladů** (#44): faktury, skladové doklady, objednávky,
  nabídky, poptávky, servis/opravy, adresář, pokladna, banka, interní doklady, závazky,
  pohledávky, artikly, sklady, inventury a `list_xml_transfer_definitions` řadily jen podle
  zvoleného pole, takže se při shodných hodnotách (např. stejné datum vystavení) záznamy mezi
  stránkami (`page`/`pageSize`) opakovaly nebo vypadávaly. Nově se vždy dořazuje podle `id`.
  `list_warehouse_stocks` (bez `id`) dořazuje podle zkratky a skladu (`warehouse.id`),
  `list_numerical_series` podle prefixu, roku, čísla a názvu, `list_exchange_lists` i při
  řazení podle pořadí (`sequence`) podle data. `list_activities` jednoznačný
  klíč nemá — dořazuje podle data a času začátku, čísla dokladu, roku (`yearFolder`) a poslední změny,
  což uvádí i popis nástroje. `buildOrder()` nově přijímá tečkovaný tie-breaker pro pole
  vnořeného řazení (`warehouse.id` → `{ warehouse: { id: ASC } }`).
- **Stabilní stránkování všech `list_*`** (#37): `list_bank_account_cash_boxes`, `list_account_charts`
  a dalších 20 číselníkových nástrojů (`list_currencies`, `list_numerical_series`,
  `list_vat_classifications`, `list_countries`, `list_constant_symbols`, `list_exchange_lists`,
  `list_price_levels`, `list_vat_purposes`, `list_address_keys`, `list_shippings`, `list_parameters`,
  `list_banks`, `list_combined_nomenclatures`, `list_municipality_postal_codes`, `list_agendas`,
  `list_job_order_types`, `list_eshops`, `list_activities`, `list_employment_types`,
  `list_employment_codes`) posílalo dotaz bez `order`, takže se záznamy mezi stránkami (`skip/take`)
  mohly opakovat nebo vypadávat. Všechny nově mají `sortBy` / `sortDirection` (pole z `…SortInput`
  schématu, číselníky výchozí ASC, kurzovní lístky a aktivity od nejnovějších) a vždy posílají
  `order`; `list_centres` a `list_operations` dostaly `sortBy` / `sortDirection` místo pevného řazení.
  `buildOrder()` přidává druhotné řazení (ASC): roční číselníky (`list_centres`, `list_operations`,
  `list_bank_account_cash_boxes`, `list_account_charts`, `list_numerical_series`, `list_job_orders`,
  předkontace, účetní pohyby, účtování DPH) podle klíče a `year`, takže je pořadí let u stejné
  zkratky dané; žurnály a zaměstnanci podle `id`. Text o ročním číselníku je funkce
  `yearlyListHint()` místo křehkého `replace()` u `list_account_charts`. Výjimkou zůstává jen
  `list_years` (vrací pole, ne stránkovanou kolekci). Test `test/list-order.test.mjs` hlídá, že
  žádný `list_*` nepošle dotaz bez řazení a že každá hodnota `sortBy` projde schématem.
- **Odpovědi zápisů vždy identifikují zápis** (#36): odpověď se stavem `ERROR` nově za řádkem
  `Import selhal (ERROR): …` nese JSON s `guid`, `state`, `stateInfo`, `agendaGuid` a u `delete_*`
  i `deleted` + `message` („Mazání se nepovedlo – …“, dříve mrtvý kód) — neúspěšné mazání tak
  řekne, který záznam a z jakého roku se smazat nepodařilo. Vlastní pole odpovědi (`guid`,
  `state`, `agendaGuid`, …) se skládají až za `extra`, takže je kolidující klíč nemůže tiše
  přepsat. `extraKeys` v delete guardu mají povinné `fromRecord` (hodnota ze záznamu se nikdy
  nepošle nepřevedená). `check_import_status` bez agendy už nepíše „v agendě undefined“.
- **docker-compose předává nastavení HTTP session** (#38): `MCP_SESSION_TTL_MINUTES`
  (výchozí 30), `MCP_MAX_SESSIONS` (výchozí 100) a `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES`
  (prázdná hodnota = nenastaveno, tj. 4× TTL) jdou v Dockeru nastavit přes `.env`; dříve
  nasazení vždy běželo s výchozími hodnotami. Test hlídá, že každou proměnnou z `.env.example`
  předává i `docker-compose.yml`. V README je `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES`
  zakomentovaná jako v `.env.example` — zkopírovaný blok se zvýšeným TTL nad 120 už
  nezastaví start serveru. Kontrola „strop ≥ TTL“ se hlásí v `loadConfig()` spolu s ostatními
  chybami konfigurace (kontrola v `startHttpTransport` zůstává jako pojistka). Spec doplněna
  o strop nečinnosti, `MCP_MAX_OUTPUT_CHARS` a pevné HTTP timeouty.
- **Limit `MCP_MAX_SESSIONS` je přísný** (#32): do limitu se počítají i rozpracované
  `initialize` požadavky (rezervace slotu hned při kontrole, uvolnění po vzniku session nebo
  po skončení požadavku i při chybě). Souběžné inicializace už limit nepřekročí — N+1
  souběžných `initialize` při limitu N dostane právě jednu odpověď `503`.
- **Otevřený SSE stream je aktivita** (#32): session s otevřeným `GET /mcp` streamem (nebo
  jiným dosud otevřeným požadavkem) se po `MCP_SESSION_TTL_MINUTES` neuzavře; doba
  neaktivity se počítá až od uzavření posledního otevřeného požadavku. Dříve byl klient,
  který jen poslouchal na streamu, po 30 minutách odpojen.
- **Horní strop nečinnosti i s otevřeným streamem** (#32): session, která má otevřený stream,
  ale déle než `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES` (výchozí 4× `MCP_SESSION_TTL_MINUTES`,
  tj. 2 h) nepřišel žádný nový požadavek, se uzavře i se streamem (socket se zničí). Napůl
  otevřený klient tak nemůže držet session — a paměť — donekonečna (dřívější OOM v produkci).
- **SSE keepalive** (#32): otevřené `GET /mcp` streamy dostávají každých 25 s SSE komentář
  (keepalive transportu SDK, `keepAliveMs`). Stream, jehož zápis selže, server uzavře; stream,
  jehož klient nestíhá číst, až když zápis narazí na zpětný tlak — to nastane teprve po zaplnění
  socketového bufferu jádra a bufferu Node, což 13 B keepalive za 25 s trvá desítky minut
  (u napůl otevřeného klienta se to nemusí stát vůbec). Spolehlivým stropem je
  `MCP_SESSION_MAX_IDLE_WITH_STREAM_MINUTES`.
- **Kratší `requestTimeout` / `headersTimeout`** (#32): 30 s / 15 s na přijetí celého
  požadavku / hlaviček (kontrola každých ≤ 5 s) — pomalý klient (slowloris) už nedrží slot
  rozpracovaného `initialize`. Týká se jen přijetí požadavku, ne odpovědi, takže dlouhé SSE
  streamy běží dál.
- **Stabilní testy bez pevných časů (#31).**
  - Testy HTTP session (`test/sdk.test.mjs`, `test/agenda-sessions.test.mjs`) místo pevného
    `tick()` (20 ms) čekají na podmínku (`waitFor()` v `test/support/timing.mjs`, timeout 5 s).
    Test uvolnění klientů je rozdělený: DELETE (40 session, výchozí TTL) a idle TTL izolovaně
    s jednou opuštěnou session.
  - `waitForImport()` přijímá volitelné hodiny (`clock: { now, sleep }`); testy pollingu běží
    na virtuálních hodinách, takže počet dotazů do deadlinu je přesný a nezávisí na rychlosti
    runneru (dřív 10–300 ms okna, červené pipeline 22870, 22876, 22939). Produkce beze změny.
  - Test „HTTP entry point“ už nečte text `src/index.ts`: `index.ts` používá novou
    `createHttpSessionFactory()` (`src/server.ts`) a test ji volá přímo (dvě session, různé agendy).
  - Počet nástrojů určuje jen snapshot `test/tool-titles.snapshot.json` (název → titulek všech
    nástrojů; aktualizace `UPDATE_SNAPSHOTS=1 npm test`); ostatní testy jen ověřují `> 150`.
    Snapshot odhalil titulek „Ověří“ u `check_xml_transfer_definitions` — nově
    „Ověří importní definice XML přenosu v agendě“.
  - Testy paměti použijí `global.gc` (`npm test` spouští `node --expose-gc`), jinak zkusí
    zapnout GC za běhu; když to nejde, test se přeskočí s jasnou hláškou místo pádu.
  - Nové pokrytí: dvojí build nevnoří `dist/assets/assets` (`test/build-assets.test.mjs`
    + `npm run check:build-twice` v CI, akceptační kritérium #13; oba ověřují, že `dist/assets`
    přesně odpovídá `src/assets`). Kopírování assetů je vlastní skript `build:assets`, který
    `build` volá a test spouští přímo; žádný `update_*` nástroj
    nenabízí `numericalSeriePrefix` ani neposílá `numericalSerie` (obecně pro všechny, ne jen
    14 vyjmenovaných); `test/int-params.test.mjs` navíc sleduje, kam se číselný parametr
    skutečně dostane v odeslaných proměnných, takže pokryje i parametr pojmenovaný jinak než
    GraphQL pole.
- **Odstraňování SK/CZ polí nechává dotaz platný a neúplná data hlásí (#30).**
  - Po odstranění pole se z operace vyřadí i proměnné, které už nic nepoužívá (a jejich
    hodnoty z `variables`) — opakovaný dotaz dřív mohl spadnout na „Variable $x is never used“.
  - Fragment, kterému po odstranění nezbude žádné pole, se odstraní i se svými spready
    (kaskádově); odstraní se i fragment, na který už žádná operace nedosáhne. Dotazy
    v `src/graphql` dnes pojmenované fragmenty nepoužívají (hlídá test).
  - Když odstranění vyprázdní celou operaci, chyba opouští klienta stejně jako ostatní:
    česká hláška + `Detail:` z `formatError()` a původní chyba Money jako `cause`.
  - Záložní opakování bez všech polí se SK názvem (zastaralá mapa SK polí) přidá do odpovědi
    nástroje viditelné varování `warning` („data mohou být neúplná, přegenerujte mapu SK
    polí“) — dřív jen `console.error`. Varování sbírá `defineTool()` pro každé volání zvlášť
    (`helpers/warnings.ts`).
  - Hlášky o legislativě už netvrdí „aktivní agenda“ (požadavek jde často do připnuté agendy).
  - Odstraněna exportovaná funkce `isLegislationError()` (nahradila ji `classifyLegislationError()`).
- `list_account_assignments_acc/tr`, `list_account_movements`, `list_vat_accounting_accs/trs`
  a `list_non_monetary_payments` ignorovaly `sortBy`/`sortDirection` — dotazy nedeklarovaly
  `$order` (ani `$where`). Nově se řazení posílá a nabídka `sortBy` odpovídá
  `…SortInput` ze schématu (`shortCut`, `year`, `description`; u účtování DPH i `type`;
  u nepeněžních platidel `code`, `description`, `type`, výchozí `code`) (#29).
- `list_agendas` (`queryWithoutAgenda`) už neposílá hlavičku `AgendaId` aktivní agendy —
  dotaz je opravdu bez agendy, jak slibuje název (#25).
- **Filtr `partnerIco` u objednávkových dokladů nefungoval vůbec** (#15). `list_received_orders`,
  `list_issued_orders`, `list_received_offers`, `list_issued_offers`, `list_received_inquiries`,
  `list_issued_inquiries`, `list_services` a `list_repairs` posílaly
  `partnerAddress.identificationNumber`, které filtr objednávkových dokladů ve schématu nemá —
  každé volání s `partnerIco` skončilo chybou validace GraphQL. Server teď IČO nejdřív dohledá
  v adresáři firem a filtruje přes `partnerAddress.company.id` (více firem se stejným IČO se
  spojí přes `or`, nejvýše 50, nad tím chyba místo ořezaného výsledku). Neexistující IČO vrátí
  prázdný seznam s hláškou „Firma s IČO … v adresáři není“ a odkazem na `partnerName`, bez
  dalšího dotazu. Doklady s partnerem bez vazby na adresář tento filtr nenajde. Mezery v IČO
  se ignorují („123 45 678“), prázdné `partnerIco` skončí chybou místo nefiltrovaného výpisu.
  Dohledání firmy i výpis dokladů jdou do agendy aktivní na začátku volání (souběžný
  `switch_agenda` je nerozdělí). Skladové doklady (`IInStoreDocumentFilterInput`) filtrují
  dál přímo podle IČO.
- **Mazání už neprobíhá naslepo (#16).** Všechny `delete_*` nástroje (kromě
  `delete_wage`, pro mzdy API nemá dotaz) před odesláním mutace načtou mazaný záznam
  a když neexistuje, je už označený jako smazaný, patří do jiného účetního roku nebo
  klíč není jednoznačný, nic neodešlou („Nic se nesmazalo“).
  - Roční číselníky (střediska, činnosti, zakázky, účtový rozvrh, účetní pohyby,
    předkontace, účtování DPH, bankovní účty/pokladny) a doklady (faktury, pokladna,
    banka, interní doklady, závazky, pohledávky, objednávky/nabídky/poptávky,
    skladové doklady, inventurní doklady): `year` je nepovinný celočíselný parametr
    (`yearSchema`, 2000–2100), výchozí je **aktuální účetní rok agendy** (poslední rok
    z `list_years`, stejně jako u `update_*`, #11), a mutace ho vždy obsahuje
    explicitně — o roku už nerozhoduje Money.
  - Odpověď úspěšného mazání obsahuje `deleted` (ID, rok, zkratka / číslo účtu / číslo
    dokladu, název nebo popis) a `message`, ze kterého roku se mazalo.
  - Když klíč v cílovém roce neexistuje, nástroj dohledá, ve kterých jiných účetních
    letech existuje, a vypíše je („existuje jen v roce 2025 – pro smazání zadej
    year: 2025“). Každý rok z `list_years` se čte zvlášť s filtrem roku, takže i u
    klíčů, podle kterých API neumí filtrovat (ID zakázek, středisek, činností,
    účtování DPH), zůstává každé čtení v limitu 2000 záznamů. Rok, který nejde
    přečíst nebo je moc velký, se v odmítnutí uvede jako neověřený místo
    nepravdivého „neexistuje v žádném roce“.
  - **Bez `year` se mazání odmítne, když stejný klíč ukazuje na živý záznam i v jiném
    účetním roce.** ID a zkratky jsou jednoznačné jen v rámci roku (nový rok otevřený
    s předstihem má převzaté číselníky i vlastní řadu ID dokladů), takže nástroj
    vypíše všechny roky s identifikací („ID 5 existuje ve více účetních letech:
    2026 (FV2026005), 2027 (FV2027005) … zadej year“). Rok, který nejde ověřit,
    také vyžaduje explicitní `year`. Se zadaným `year` se jiné roky nečtou.
  - Načtení záznamu, mazání i ověření importu jdou do stejné agendy — té, která byla
    v session aktivní na začátku volání (agenda pinning jako u `update_*`, #1/#5).
  - Selhání čtení (síť, GraphQL) před mutací vrací „Nepodařilo se ověřit mazaný
    záznam … Nic se nesmazalo“; stránkování pokračuje i bez `totalCount` a posouvá
    se o skutečně vrácený počet záznamů.
  - Když Money import skončí stavem `WARNING`, `message` zní „Smazáno s varováním –
    … Varování Money: …“, ne prosté „Smazáno“.
  - `delete_wage` zůstává bez ověření a popis na to upozorňuje.
  - Mutace posílá klíč přesně tak, jak je uložený u ověřeného záznamu (shoda zkratek
    se porovnává bez ohledu na velikost písmen a mezery).
  - `delete_vat_classification` ověřuje zkratku i `dateFrom` (formát `YYYY-MM-DD`).
- **Celočíselné parametry odmítají desetinná čísla (#14).** Rok (`year`) má sdílené
  schéma `yearSchema` = celé číslo 2000–2100, ID záznamů (`id`) `idSchema` = kladné
  celé číslo; `.int()` doplněno i u `bankStatementNumber` a pracovních dnů/hodin ve
  mzdách (ty navíc nesmí být záporné). Hodnota typu `2026.5` se odmítne už při
  validaci srozumitelnou chybou místo GraphQL chyby z Money. Stejný rozsah má i
  `updateYearField` u ročních číselníků (#11; dosud 1900–9999).
- **Úprava faktury už tiše nemění sazbu DPH položek.** `update_issued_invoice` a
  `update_received_invoice` nahrazují položky celé, ale položka bez `vatRate` / `priceType`
  se dosud zapsala jako 21 % bez DPH (Zod `.default()`) — položka s 12 % / 0 % nebo s cenou
  s DPH se tak potichu změnila. U úpravy jsou teď `vatRate` a `priceType` povinné; chybějící
  hodnota je validační chyba a nic se neodešle. Vytvoření faktury výchozí 21 % / `WITHOUT_VAT`
  zachovává (#10).
- **Položky v úpravě dokladů (#17).**
  - `items: []` u `update_issued_invoice`, `update_received_invoice` a
    `update_{received,issued}_{order,offer,inquiry}` je validační chyba s českou hláškou
    (smazání všech položek nástroj nepodporuje); dříve u faktur tiše prošlo bez změny.
  - Položky v úpravě objednávek/nabídek/poptávek vyžadují `amount`, `unitPriceHc`, `vatRate`
    a `priceType` (stejně jako faktury); položky v úpravě skladových dokladů vyžadují `vatRate`
    a `priceType`. Nahrazení položek tak nemůže tiše přepnout sazbu, množství ani cenu na výchozí
    hodnotu Money. Vytvoření dokladů výchozí hodnoty zachovává.
  - Úprava objednávek/nabídek/poptávek má vlastní schéma (ne odvozené z create):
    `dateOfIssue` je volitelné a posílá se jen když je zadané.
  - Popisy `items` u úprav faktur a objednávek uvádějí, že položky se NAHRAZUJÍ celé a co se
    ztratí (včetně údajů, které nástroj neumí poslat).
  - Update skladových dokladů dál vyžaduje **kompletní seznam položek** (schéma
    `UpdateInStoreDocument.items: [StockItemInput]!`); update bez položek do ověření v testovací
    agendě nejde. Varianta „vždy posílat `items: []`" (jen hlavička, dle manuálu XML přenosů
    a hlebtkachenko/moneys3-mcp) čeká na ověření v #24.
- **Úprava dokladu ho už nemůže přečíslovat.** `update_issued_invoice`, `update_received_invoice`,
  `update_{received,issued}_{order,offer,inquiry}` nepřijímají `numericalSeriePrefix` a nikdy
  neposílají `numericalSerie` (skladové doklady ho neposílaly už dříve, teď to hlídá test) (#10).
- `update_warehouse_stock`: prodejní cena bez `isWithVat` / zaokrouhlení se dosud zapsala jako
  cena bez DPH zaokrouhlená matematicky na haléře. U úpravy jsou `isWithVat`, `roundingSystem`
  a `roundingMode` povinné (zaokrouhlení je v `DefinitionSalePriceInput` stejně povinné);
  `create_warehouse_stock` výchozí hodnoty zachovává (#10).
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
- **Chyby nalezené kontraktní kontrolou (#6)** — všechny by v produkci skončily chybou GraphQL:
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
- `npm run build` při opakovaném běhu vytvářel `dist/assets/assets/` (#13). Assety se
  kopírují obsahem do `dist/assets/` (`mkdir -p` + `cp -R src/assets/.`, funguje s BSD i GNU
  `cp`). Stávající vnořený adresář z dřívějších buildů smažte ručně (`rm -rf dist`).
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
- **Odmítnuté importy dokladů bez povinných polí** (issue #4):
  - `create_issued_invoice` odmítne předkontaci bez členění DPH ještě před odesláním (-37094).
  - Odmítnutý import s chybou -37120 / -35500 / -50001 / -37094 nese nápovědu, který parametr
    doplnit a ve kterém číselníku zkratku najít — v odpovědi zápisového nástroje i v
    `check_import_status` (pole `napoveda`). Nápověda se páruje jen podle kódu chyby (celé číslo)
    a přesné hlášky „musíte uvést zkratku účtu nebo pokladny“, aby se nepřilepila k jiným chybám
    (duplicitní číslo, neznámý prefix, neznámé členění DPH).
- Docker `HEALTHCHECK` volal `http://localhost:3000`, což se v Alpine překládá na `::1`,
  zatímco server poslouchá na IPv4 `0.0.0.0` — kontejner byl trvale `unhealthy`.
  Healthcheck teď volá `http://127.0.0.1:3000/health`.
- `.dockerignore` vylučoval neexistující `schema.graphql` (schéma je v `docs/`), takže
  celý adresář `docs/` včetně velkého `docs/schema.graphql` šel zbytečně do Docker
  build kontextu. Pravidlo nahrazeno vyloučením `docs/`, `scripts/` a `test/`
  (při buildu se nepoužívají); obsah obrazu se nemění.
- **Dokumentace (`MONEY_S3_MCP_SERVER_SPEC.md`, `CLAUDE.md`)** odpovídá stavu kódu (#12):
  schéma je v `docs/schema.graphql` (ne v kořeni), dokumentace neuvádí pevné počty
  nástrojů (aktuální katalog je v README), filtr partnera je popsán podle typu dokladu
  (faktury a skladové doklady `identificationNumber` přímo; objednávkové doklady
  `partnerIco` přes dohledání firmy a `partnerName` jako přesná shoda), dále per-session
  agenda, `definitionShortcut`, guardy `update_*`/`delete_*`, odstraňování SK polí podle
  typu a fronta importu / úloha S3 Automatic. Při rozporu má přednost
  `docs/schema.graphql` a `npm run check:contract`.
- **Dokumentace a komentáře odpovídají kódu** (#35): komentář anotace `update_*` už netvrdí,
  že se položky přidávají (nahrazují se celé); hlavička `sk-fields.generated.ts` uvádí jen
  skutečný zdroj — `docs/schema.graphql` a jeho první řádek (generátor upraven, soubor
  přegenerován); CLAUDE.md a README bez pevného „72“ u `definitionShortcut`; počty nástrojů
  v README (celkem, po sekcích i ve stromu architektury) hlídá nový `test/readme-counts.test.mjs`
  proti snapshotu katalogu a počty souborů ve stromu proti adresářům `src/` (opraven zastaralý
  počet `queries/` 10 → 12); spec §7 bez `any` v příkladu a §13.3 doplňuje filtry `cashBoxShortCut` /
  `bankAccountShortCut` + `description` a chybějící filtr partnera; CLAUDE.md/README
  vysvětlují, že agenda „známá jako SK“ vzniká jen s `MONEY_S3_LEGISLATION=SK`, a že zapisovací
  nástroj se pro `definitionShortcut` pozná jen podle konvence názvu. Popis
  `numericalSeriePrefix` už nezmiňuje úpravu (parametr je jen na create), `workingHours` /
  `workedHours` u mezd uvádějí „celé hodiny“; řazení importů v `update-guard.ts`.

### Bezpečnost

- **Aktualizace závislostí (nahrazuje !74):** `@modelcontextprotocol/sdk` 1.32.3, `graphql` 16.15.0, `tsx` 4.23.16,
  ESLint 10.17 (+ `@eslint/js` 10), `@types/node` 22.20.8; zod zůstává na nejnovější 4.6.7 (z !75). Nová pravidla
  ESLint 10: chyby vyhozené v `catch` nesou původní chybu jako `cause`. Ponecháno: `graphql` 17 (`graphql-request` 7.4 podporuje
  jen 14–16), TypeScript 7 (`typescript-eslint` jen < 6.1), `@types/node` 26 (běží se na Node 22). `npm audit`: 0 zranitelností.
- **Přechod na zod 4.6.7** (#66): odstraňuje zranitelnost zod 3 GHSA-mrhx-c7xc-m3w5 (výjimka v
  `scripts/check-audit.mjs` je pryč, `ALLOWED` je prázdné). Úpravy schémat (formát dat, neprázdné řetězce, stropy
  délek, striktní objekty) jdou přes `src/helpers/zod-tree.ts` (`_zod.def`, klon se zachovaným popisem a háčky
  parsování). `KnownKeysObject` už nedědí z vnitřností zod 3: je to striktní objekt s pravidly úrovně a nejvyšší
  parsovaná úroveň připraví celý strom argumentů najednou s plnými cestami (zod 4 vnořenému schématu cestu nedává).
  Chybějící povinná hodnota má dál hlášku „Required“, ostatní validační hlášky jsou ve znění zod 4 (např.
  „Invalid input: expected number, received string“). Stropy délek vstupů (#65) zůstávají jako další pojistka.
  V `tools/list` mají celočíselné parametry navíc meze bezpečného celého čísla a čtecí nástroje (`list_*`, `get_*`,
  `check_*`, `switch_agenda`) už neuvádějí `additionalProperties: false` – neznámé klíče dál jen zahazují, zapisovací
  nástroje zůstávají striktní. GUID parametry (`switch_agenda`, `check_import_status`, `MONEY_S3_AGENDA_GUID`)
  přijímají jako dosud jakýkoli GUID (`z.guid()`, ne přísné RFC `z.uuid()` zod 4).
- **Zmírnění zranitelnosti zod 3 (GHSA-mrhx-c7xc-m3w5) stropem délky vstupů** (#65, rozhodnutí 20): `defineTool()`
  omezí u všech nástrojů (čtecích i zapisovacích) každý seznam na nejvýš 1 000 položek (`MAX_INPUT_LIST_ITEMS`)
  a každý řetězec na nejvýš 10 000 znaků (`MAX_INPUT_STRING_LENGTH`), rekurzivně včetně položek dokladů a vnořených
  objektů (`boundedInputLengths()`, `src/helpers/input-limits.ts`); vlastní `.max()` parametru zůstává (např.
  `definitionShortcut` 50 znaků). Agent vidí `maxItems` / `maxLength` v `inputSchema`. Delší seznam se odmítne
  jedinou chybou „Seznam smí mít nejvýš 1000 položek — nic se neodeslalo“ **dřív, než se validuje kterýkoli jeho
  prvek** (`BoundedArray`) – samotné `.max()` v zod 3 by dál validovalo všechny prvky, což je právě růst paměti
  z advisory; podobně řetězec nad strop (`BoundedString`) neprojde dalšími kontrolami. Schéma Money S3 délky
  nedeklaruje, stropy jsou výrazně nad reálnými doklady a číselníky. Advisory zůstává v `ALLOWED`
  (`scripts/check-audit.mjs`) s odkazem na přechod na zod 4 (#66). Test `test/input-limits.test.mjs` (každý seznam
  a řetězec v `inputSchema` každého nástroje má `maxItems` / `maxLength`, nadlimitní seznam se odmítne bez validace
  prvků a nic se neodešle).
- **Produkční závislosti bez známých zranitelností** (#63): obnovený `package-lock.json` (`npm audit fix`,
  `package.json` beze změny rozsahů) odstraňuje 9 z 10 advisories, které hlásil `npm audit --omit=dev`, všechny
  tranzitivní přes `@modelcontextprotocol/sdk` 1.32.2: `cross-spawn` 7.1.2, `proxy-addr` 2.0.8 (critical),
  `body-parser` 2.4.0, `fast-uri` 3.1.9, `hono` 4.13.27, `ip-address` 10.7.7 (high), `@hono/node-server` 2.1.12,
  `express-rate-limit` 8.7.6, `qs` 6.17.2 (moderate); obnoveny i vývojové závislosti (`npm audit` bez nálezu mimo
  zod). Zbývá přímá závislost zod 3.25.76 (GHSA-mrhx-c7xc-m3w5, high): oprava je jen v zod 4, což je nekompatibilní
  změna (`KnownKeysObject` dědí z vnitřností zod 3) – samostatně v #65.
- **Nový CI job `audit`** (`npm run check:audit`, `scripts/check-audit.mjs`): `npm audit --omit=dev --json` nad
  lockfilem selže na každé advisory mimo seznam `ALLOWED` (každá výjimka s ticketem; výjimka, kterou audit už
  nehlásí, se vypíše k odebrání). Dříve CI instalovalo s `--no-audit` a nic zranitelnosti nehlásilo. Test
  `test/dependency-audit.test.mjs` (vyhodnocení reportu, bez sítě).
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
- **Update odmítne i prázdný objekt** (#28): objekt bez jediného vyplněného pole (např.
  `update_wage` s `employmentRelationships: [{}]`) se hlásí jako prázdné pole a nic se
  neodešle — dříve prošel a Money mohlo založit prázdný pracovní poměr.
- Řetězcové parametry všech `update_*` nástrojů mají v `inputSchema` `minLength: 1`
  (`nonBlankStrings()` v `defineTool()`), takže agent omezení vidí předem; prázdný řetězec
  odmítne už validace vstupu. Kontrola za běhu (`findBlank`) zůstává jako pojistka. (#28)
- Odmítnutí nejednoznačného čísla dokladu (stejné číslo ve více účetních letech) radí,
  že update mutace rok neposílá, takže doklad je nutné upravit přímo v Money. (#28)
- `delete_vat_classification` posílá `dateFrom` z ověřeného záznamu (jako u klíče), ne
  z parametru. (#28)
- Mutace se po timeoutu, síťové chybě nebo HTTP 5xx už nikdy neopakuje; nástroj vrátí
  „Výsledek zápisu je neznámý" s radou ověřit stav přes `list_*`/`get_*`. Opakuje se
  jen požadavek, který Money prokazatelně odmítlo (401; u čtení i chyba legislativy, u zápisu od #26 už ne). (#5)
- Načtení záznamu před zápisem, samotný zápis i ověření importu jdou vždy do stejné
  agendy — té, která byla v session aktivní na začátku volání; souběžný `switch_agenda`
  je nerozdělí. (#5)
- **Celé volání nástroje běží v jedné agendě** (#25). Agenda se přečte jednou na začátku
  volání a platí pro všechny jeho dotazy, i u vícekrokových nástrojů (dohledání firmy →
  výpis dokladů apod.); souběžný `switch_agenda` ve stejné session je nerozdělí. Řeší to
  `defineTool()` obecně (`AsyncLocalStorage` v klientovi), `switch_agenda` se nepinuje.
- **`check_import_status` má volitelný parametr `agendaGuid`** (#25) — dotaz jde do agendy,
  do které šel zápis, ne do aktuální agendy session (po `switch_agenda` by Money GUID
  nenašlo a agent mohl zápis poslat znovu). Bez parametru se použije aktivní agenda;
  odpověď i hláška „neexistuje“ agendu uvádějí.
- Úspěšná odpověď zápisu nese `agendaGuid`; hlášky timeoutu a neověřeného stavu radí
  „ověř přes check_import_status s guid … a agendaGuid …“. (#25)
- Update skladových dokladů dál vyžaduje kompletní seznam položek (rozhodnutí 4, MR !4);
  guard je kontroluje stejně jako ostatní pole. (#5)
- **Update ročních číselníků ověřuje účetní rok.** `update_centre`, `update_operation`,
  `update_job_order`, `update_account_chart`, `update_account_movement`,
  `update_account_assignment_acc/tr`, `update_vat_accounting_acc/tr` a
  `update_bank_account_cash_box` mají volitelný parametr `year` (výchozí = aktuální
  účetní rok agendy, poslední z `list_years`). Zkratka, která existuje jen v jiném roce,
  se odmítne („Zkratka X existuje jen v roce Y; v roce Z by Money založil nový záznam.")
  a nic se neodešle. Cílový rok se posílá i v `definitionXMLTransfer.year`. README
  doporučuje definice s „nové záznamy → chyba". (#11)
- **Zápis se po chybě legislativy nikdy neopakuje** (#26). Mutace, kterou Money odmítne kvůli
  SK-only nebo CZ-only poli, se už neposílá znovu bez těchto polí (Money mohlo chybu ohlásit
  až při zpracování, kdy byl zápis proveden). Nástroj vrátí českou hlášku „Money odmítlo
  zápis…“ s radou ověřit stav přes `list_*`/`get_*`; známá legislativa agendy se na zápis
  aplikuje předem jako dosud. Jediný opakovaný zápis je po HTTP 401 (obnovení tokenu).
- **Timeout a neověřený stav zápisu neztratí identifikaci záznamu** (#26). Odpověď `TIMEOUT` /
  `UNKNOWN` za hláškou „NEPOSÍLEJ zápis znovu“ obsahuje JSON s `guid`, `state`, `lastState`,
  poslední zprávou Money `lastStateInfo` a polemi nástroje (`agendaGuid`, u `delete_*`
  `deleted` a `message` „Mazání je ve frontě importu, ale není ověřené – …“ místo „Smazáno“).
- **Polling stavu importu nepřetahuje deadline** (#26): deadline se kontroluje před každým
  dalším dotazem, po `IMPORT_POLL_TIMEOUT_MS` se už žádný dotaz neposílá. Trvalá chyba dotazu
  na stav (validace GraphQL, HTTP 4xx kromě 408/429, 401 i po obnovení tokenu) polling ukončí
  hned se stavem `UNKNOWN`, GUIDem a „NEPOSÍLEJ“. Chyba verzování API („Uzivatel nebyl
  prihlasen“, `API_VERSIONING_MISSMATCH`) je přechodná i se statusem 4xx; obecné fráze
  validace („is required“, „cannot be found“, „invalid value“) se počítají jen u identifikátoru
  v obrácených apostrofech. Před uspáním polling končí až po uplynutí deadline, ne už interval
  před ním; testy pollingu nezávisí na rychlosti runneru.
- `check_import_status` při selhání dotazu (síť, timeout, chyba API) vrací hlášku s GUIDem,
  agendou a „NEPOSÍLEJ zápis znovu“, ne obecné „Chyba: …“. (#26)
- **HTTP transport je nově fail-closed.** Server dříve v HTTP režimu vždy naslouchal
  na `0.0.0.0` a bez nastaveného `MCP_AUTH_TOKEN` vystavil endpoint `/mcp` (všechny
  nástroje — faktury, mzdy, banka, sklad, účetnictví) komukoliv v síti bez ověření.
  - Nová proměnná `MCP_HOST` (výchozí `127.0.0.1`) určuje adresu pro naslouchání.
  - Bez `MCP_AUTH_TOKEN` na jiné než loopback adrese server odmítne nastartovat.
  - Bez tokenu na loopback adrese přijímá `/mcp` jen požadavky s lokální hlavičkou
    `Host` / `Origin` (ochrana proti DNS rebinding útokům z prohlížeče).
  - Děkujeme **Anasovi** (syedanasmohiuddinsyed@gmail.com) za nahlášení této zranitelnosti.
- Opraven pád serveru při požadavku s neplatnou hlavičkou `Host`.
