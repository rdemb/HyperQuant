# Backend HyperQuant — skaner pozycji Hyperliquid

Mierzy **prawdziwą mapę likwidacji** BTC zamiast ją szacować: adresy portfeli pochodzą z publicznego strumienia transakcji
(pole `users`) i z publicznego rankingu kont Hyperliquid (zasiew 5000 największych kont co 6 h), a ich pozycje i ceny likwidacji
z publicznego `clearinghouseState`. Wykrywa też **zrealizowane likwidacje** śledzonych pozycji (potwierdzone fillami z polem `liquidation`)
i mierzy nimi precyzję mapy. Co minutę publikuje **wyłącznie agregaty i zdarzenia bez adresów**
(kubełki ceny likwidacji, pokrycie open interest, wiek danych, taśma likwidacji) — nigdy adresów ani identyfikatorów transakcji.

```
WebSocket trades + activeAssetCtx ──► książka adresów ──► harmonogram skanów ──► clearinghouseState (budżet wag)
          │ ceny (min/max na minutę)                                                 │ pozycja zmalała przy cenie likwidacji?
          └──────────────────────────────────────► kandydat ──► userFillsByTime (pole liquidation) ──► taśma likwidacji
                                                                                     │
       strona (przeglądarka) ◄── repo danych GitHub ◄── liq-map/BTC.json, liq-tape/BTC.json, status.json
```

- **Bez zależności npm.** Node ≥ 24 uruchamia TypeScript bezpośrednio (`node backend/scanner/main.ts`), `fetch` i `WebSocket` są wbudowane, podpis S3 (SigV4) jest własny i sprawdzony oficjalnym wektorem AWS.
- **Ostrożny wobec API.** Własne budżety wag, każdy z osobnym wiadrem i wycofaniem: odczyty pozycji `HQ_WEIGHT_PER_MIN` (domyślnie 240), potwierdzenia likwidacji `HQ_LIQ_WEIGHT_PER_MIN` (90) i prognozy dziennika, rynek HIP-4, archiwum świec i rejestr rynków `HQ_FORECAST_WEIGHT_PER_MIN` (120), kolejka rynków głównych dla map M1 `HQ_ALT_WEIGHT_PER_MIN` (120, ale najwyżej tyle, ile zostaje do 800); razem z wielorybami najwyżej 800 z limitu 1200/min na IP (IP bywa współdzielone z innymi usługami); przy wartościach domyślnych suma to 570 wag/min, z wielorybami (200) 770. Potwierdzenia mają własną pętlę, więc czekanie na ich budżet nie wstrzymuje skanu. Każdy kolejny błąd (429, 5xx, timeout) halvuje tempo aż do 1/8 budżetu, 429 dodatkowo wstrzymuje zapytania na 30 s; powrót stopniowy po minucie spokoju. Limitery są niezależne: wycofanie i pauza po 429 dotyczą tylko budżetu, w którym wystąpił błąd — pozostałe (np. odczyty pozycji przy 429 na potwierdzeniach) działają dalej we własnym tempie. Nieudany adres wraca do kolejki po minucie.
- **Harmonogram bez zagłodzenia.** Bez terminów: każda porcja wypełnia cały limit, a priorytet każdej kolejki rośnie z czasem czekania. Najpierw gwarancja: konta, które razem trzymają górną połowę skanowanego nominału (ok. 50), najpóźniej co 3 min (ok. 17 odczytów/min). Reszta: konta, które handlowały od ostatniego odczytu lub są nowe (60%), w kolejności (czas od ostatniego odczytu) × √wartość (nominał pozycji albo obrót; nowy adres: czas od transakcji + 1 min), a konto czekające od transakcji 15 min i dłużej na początek tej kolejki; pozycje bez transakcji (30%) w kolejności wiek × √nominał × bliskość ceny likwidacji (8× przy < 1% od ceny mark, 4× przy < 3%, od 25 tys. USD); bezpiecznik dla adresów bez pozycji raz na 24 h (10%); niewykorzystany udział przechodzi dalej w tej kolejności. Cele (model obciążenia `backend/scanner/readBudgetSim.ts`, rozkład wielkości z danych w `readBudgetPositions.json`, i pomiar po wdrożeniu): `ageNtlP50Min` w `status.json` poniżej 10 min w każdej minucie, mediana wieku wg liczby (`ageMin.p50` mapy) nie gorsza niż 1,5 × stan przed zmianą, `dirty.waitP90Min` (kolejka kont po transakcji bez odczytu: `dirty: { n, waitP50Min, waitP90Min }` w `status.json`) poniżej 30 min. Pozycja BTC zmienia się tylko przez transakcję BTC, więc adres bez pozycji wraca do kolejki, gdy znów pojawi się na taśmie. Przy ok. 350 kontach handlujących na minutę (model) budżet 120 odczytów/min nie nadąża z kolejką po transakcji — faktyczny wiek odczytów (mediana ważona nominałem) jest publikowany, a strona przy wieku > 15 min pokazuje „OPÓŹNIONE” zamiast LIVE.
- **Odporność.** WebSocket ze strażnikiem ciszy (90 s) i przerwą 1 → 60 s resetowaną dopiero po minucie stabilnego połączenia; błędy zadań (np. pełny dysk) są logowane, proces działa dalej; publikacja wstrzymana, gdy kontekst rynku (mark, OI) ma ponad 5 min.
- **Likwidacje bez zgadywania.** Hyperliquid nie publikuje strumienia likwidacji wszystkich kont (kanały likwidacji są per użytkownik, do 10 adresów). Kandydat powstaje, gdy ponowny odczyt pokazuje mniejszą pozycję, a cena z taśmy od poprzedniego odczytu weszła w pasmo jej ceny likwidacji (do 0.5% przed poziomem z mapy — likwidacja bywa wcześniejsza przy koncie cross — i dowolnie za nim); zdarzenie trafia na taśmę dopiero po potwierdzeniu fillem z polem `liquidation` (`userFillsByTime` od pierwszego dotknięcia pasma, tylko przy pełnym tempie API, faktyczna waga odpowiedzi doliczana do budżetu). Kolejka potwierdzeń: najpierw największe pozycje (nominał przy cenie likwidacji), tempo 3 zapytania/min rosnące z kolejką tak, by przerobić ją w ~10 min (najwyżej 12/min), kandydat ważny 24 h; przepełniona kolejka (500) odrzuca najmniejszą pozycję. Przy sumach taśma publikuje `unconfirmed` (czekający, ich wartość, nieudani, udział niepotwierdzonych, `h1Complete: false` przy niepustej kolejce — suma z ostatniej godziny może jeszcze wzrosnąć) i `delay` (mediana i p90 opóźnienia potwierdzenia od czasu likwidacji, min); oba pola opcjonalne dla czytelników starszego pliku. Od 13.11.2026 `checks.failedBy` rozbija nieudanych na przyczyny (przepełnienie kolejki, wygaśnięcie po 24 h, błąd API, obcięta odpowiedź; `unknown` — wpisy ze starego stanu), `checks.failedUsd` i `rejectedUsd` podają wartość pozycji, a `unconfirmed.shareUsd` górną granicę udziału wolumenu likwidacji, którego może brakować na taśmie: (czekający + nieudani) / (potwierdzeni + czekający + nieudani) w USD, bez odrzuconych; null z powodem w `shareUsdWhy`, dopóki w oknie 24 h są wpisy sprzed zmiany. Kwoty w `checks` zaokrąglone do 100 USD. Pola opcjonalne, `failed` i `share` bez zmian. Deduplikacja po identyfikatorach fillów — likwidacja w kilku krokach nie jest liczona podwójnie. Taśma (24 h), kolejka kandydatów do potwierdzenia i ceny na minutę przetrwają restart (stan tylko na serwerze); ciągłość obserwacji (`since`) tylko przy przerwie < 2 min — także w WebSocket — po dłuższej obserwacja zaczyna się od nowa. Publikowane zdarzenia: czas do minuty, rozmiar do 2 cyfr znaczących, bez adresów i identyfikatorów transakcji.
- **Przepływ kohort (tylko WebSocket).** Strony każdej transakcji (pole `users`, strona agresora `side`) trafiają do kohort: market makerzy (≥ 80% nominału jako maker i ≥ 1 mln USD, wygaszanie z połową po 7 dniach), poinformowani (markout biorcy po 5 min z ceny z sekundy t + 5 min; test jednostronny na adresach z n ≥ 30, Benjamini–Hochberg q = 10%, dodatnia średnia a posteriori w empirycznym Bayesie; klasyfikacja co 10 min; kohorta istnieje dopiero od 10 wybranych kont i przy rozrzucie umiejętności τ > 0, inaczej jest pusta, a konta zostają w kolejnych kohortach), wieloryby (pozycja ≥ 1 mln USD albo konto z rankingu ≥ 10 mln USD), reszta. Obserwacją testu jest blok 5 min adresu (jedno zlecenie zamiatające arkusz = jedna obserwacja), a wariancja jest konserwatywnie podwojona (horyzonty sąsiednich bloków się nakładają). Publikacja `cohorts/BTC.json`: tylko zamknięte kubełki 15 min z 24 h (kupno/sprzedaż wszystkich fillów i biorców), markouty 1/5/60 min wg kohorty z chwili transakcji (poza próbą) — tylko średnie z 24 ostatnich w pełni rozliczonych godzin, każda godzina z tą samą regułą ukrywania (bez liczności i nominału, które pozwalałyby odtwarzać ukryte godziny z publicznych sum taśmy). Prywatność: suma kohort w kubełku to publiczny wolumen, więc oprócz ukrycia komórki z < 5 uczestnikami albo z uczestnikiem > 50% obrotu ukrywane są kolejne (dla „poinformowanych” najpierw „reszta”, bo MM i wieloryby da się odtworzyć z danych publicznych; poza tym najmniejsze), aż suma ukrytych spełnia te warunki — osobno dla warstwy agresora; kwoty do 10 tys. USD, liczności do dziesiątek. Pole `tape` podaje dla okien 1 h i 24 h wolumen taśmy (mianownik udziału = 2 × wolumen) i ukryte komórki razem („pozostali razem”); obie liczby wynikają z publicznej taśmy, a rozbicia sumy ukrytych na kohorty nie da się odtworzyć. Transakcje deduplikowane po (czas, tid). Pomiar przed drabiną ziarnistości: `status.json` ma opcjonalne pole `whalePrivacy` (`m15`, `h1`, `h4`: `{ ok, n }`) — z ostatnich 7 dób liczba zamkniętych kubełków 15 min, 1 h i 4 h (wyrównanych do UTC, obserwowanych w całości) z aktywnością wielorybów (`n`) i tych, w których kohorta wielorybów przechodzi próg prywatności (`ok`: co najmniej 5 uczestników i nikt powyżej 50% obrotu, ta sama funkcja co ukrywanie komórek); same liczby, komórki 1 h i 4 h nie są publikowane. Stan pomiaru (obrót uczestników kwadransów do domknięcia okna 4 h i wyniki okien) przetrwa restart w stanie kohort. Statystyki per adres (z limitem 100 tys. adresów) zostają w `/var/lib/hyperquant`.
- **Rejestrator płynności arkusza.** Subskrypcja `l2Book` z agregacją dobieraną do ceny tak, by 20 poziomów pokrywało ±20 bp (4 albo 5 cyfr znaczących, mantysa 2/5; histereza, ~co 5 s): głębokość obu stron w ±10 i ±20 bp od środka, minutowe mediany w `HQ_STATE_DIR/liquidity-BTC.jsonl` (30 dni, ~130 KB/dzień, kompaktowanie przy starcie i co dobę); co 10 min profil `liquidity/BTC.json` (mediana wg godziny UTC, bieżąca vs norma, odporność). Publikowane tylko agregaty.
- **Weryfikowalny dziennik prognoz.** Co 15 min (slot UTC, bez wydawania wstecz) prognozy: kwantyle log-zwrotu na 1 h i 4 h z modelu zmienności (świece 1h/5m odświeżane co godzinę) z benchmarkiem i α ACI zapisanymi od razu oraz szanse dotknięcia PDH/PDL/D-EQ w 2 h, a także prognoza Schrödiego (szansa dużego ruchu i wzrostu w 1 h, szanse dotknięcia poziomów aukcji i stożek zasięgu godziny; rekord `kind: "cat"` z 22 cechami świecy 5m kończącej się z początkiem slotu i hashami modeli `public/schrodi/model-v1.json` i `public/schrodi/touch-v1.json`, świece 1m/5m/1h/1d pobierane raz na slot tuż przed wydaniem). Rozstrzygnięcia ze świec 1m z cenami źródłowymi (`c0`/`c1` zwrotu, `hi`/`lo` okna dotknięć — do niezależnej kontroli z rynkiem; brak danych 6 h po horyzoncie → jawne `void`). Początek horyzontu = pełna minuta po faktycznym wydaniu (bez podglądania); slot bez prognozy → jawny rekord `skip` (przerwa dłuższa niż doba → jeden rekord zakresowy `slot`…`until`). Gałąź `ledger` repo danych: pliki `BTC/RRRR-MM-DD.jsonl` z łańcuchem hashy (`prev`, `hash` = SHA-256 kanonicznego JSON), commit odrzucany, jeśli nie jest czystym dopisaniem, push bez `--force`; po każdym slocie pokwitowanie OpenTimestamps głowy łańcucha (`BTC/ots/slots/RRRR-MM-DD/<slot>.ots`, ponawiane do skutku z kolejki, także po restarcie — sloty bez pliku `.ots` wracają do kolejki przy starcie), po 00:10 UTC kotwice zakończonych dni (`BTC/ots/RRRR-MM-DD.jsonl.ots`). Model vs rynek: 5–10 min przed końcem slotu migawka aktywnego 15-minutowego rynku HIP-4 na BTC (`outcomeMeta` + `l2Book` strony „Tak” + `allMids`, ~24 wag; tylko w slocie z prognozami głównymi, notowanie ≤ 30 s) i p modelu — rekord `kind: "mkt"` z osobnym pokwitowaniem `BTC/ots/slots/RRRR-MM-DD/<slot>-m.ots`, rozstrzygany ze świecy 1m w terminie. Podsumowanie `ledger/BTC/summary.json` publikowane na `main`. Plan oceny zaufania kota (`schrodi-trust-v1`, `src/utils/schrodiTrust.ts`) prerejestrowany rekordem `k: "p"` przy pierwszym przebiegu z kotem; `cat.trust` w podsumowaniu liczone z rozstrzygniętych pełnych godzin kota z całego dziennika od rejestracji (wczytywanych przy starcie ze wszystkich plików dziennych). Godzina na żywo: o :15 i :30, w tej samej partii slotu, rekord `kind: "hour"` (szanse w bieżącej godzinie zegara z modelu `public/schrodi/hour-v1.json`, cechy z minut od początku godziny i rekordu kota z tego początku), rozstrzygany z godziny zegara; plan `schrodi-hour-v1` prerejestrowany jak plan zaufania, wynik `cat.hour` w podsumowaniu z zapisów z całego dziennika. Kalibracja szansy dużego ruchu `cat-cal-v1` (`src/utils/catCal.ts`): plan prerejestrowany raz przed pierwszym użyciem, potem rekord kota dostaje pole `cal` (`v`, `p`, `a`, `d`, `n`, `nT`) — przesunięcie logitu `pBig` dopasowane do par kota tego samego modelu rozstrzygniętych w dzienniku przed wydaniem (14 dni) z poprawką typu dnia (robocze albo weekend UTC), od 96 par; `pBig` bez zmian. Rozliczenie `cat.cal` w podsumowaniu (Brier wobec surowego `pBig`, typ dnia, decyle, ostatni zakończony blok 14 dni z przedziałem Neweya–Westa). Prognoza `hrel-v1` (`src/utils/hourRel.ts`, duży ruch jak na tę godzinę: zakres godziny UTC powyżej mediany tej godziny z 20 dni tego samego typu, baza 50%): plan prerejestrowany raz przed pierwszym rekordem, potem raz na godzinę w slocie o pełnej godzinie rekord `kind: "hrel"` (`t` = hs, cechy r1, r3, r24 ze świec 1h zamkniętych do hs, progi i szanse dla godzin hs … hs + 3 h; zapisany później niż hs + 15 min — nie powstaje), rozstrzygany po zamknięciu godziny hs + 3 h ze świec 1h (`rng`, `y`; brak świecy po 6 h — `null` w tej godzinie, brak wszystkich — `void`); świece 1h z odczytu modelu zmienności, dopełniane po pełnej godzinie. Rekordy z całego dziennika, osobno od prognoz co 15 min; wynik w polu `hrel` podsumowania (cztery wyprzedzenia, bloki 14 dni z planu). Zepsuty łańcuch albo klon w tyle za `origin` → dopisywanie wstrzymane. Jedyny wyjątek: niepełna ostatnia linia ostatniego pliku dziennego (awaria w trakcie dopisywania; taka linia nigdy nie trafia do commita) jest przy starcie obcinana do ostatniego pełnego wiersza, z wpisem w logu i rekordem `k: "n"` (`note: "repair-tail"`, plik, liczba usuniętych bajtów) w łańcuchu. Zalecane: ochrona gałęzi `ledger` na GitHubie (blokada force-push i usunięcia). Bez HQ_GIT_REMOTE dziennik działa lokalnie w HQ_STATE_DIR.
- **Rejestrator historii taśmy i arkusza (opcjonalnie, `HQ_HISTORY_MARKETS`).** API Hyperliquid nie daje historii transakcji ani arkusza, więc bez nagrania wykres na stronie liczy footprint, Deltę, CVD i mapę ciepła dopiero od otwarcia. Na rynek osobne połączenie WebSocket: `trades`, `activeAssetCtx` i `l2Book` w agregacji bliskiej (~2 pb ceny) i dalekiej (10 × większy krok) — tych samych co strona — a dla BTC także bez agregacji ceny (koszt zlecenia rynkowego na wykresie; ta sama kadencja ~5 s, więc o połowę więcej migawek arkusza BTC). Części 5-minutowe (10 s po końcu) i pliki godzinowe JSON w gzip w gałęzi `history` repo danych (`src/utils/tapeHistory.ts`); commit po każdym zapisie, push z `--force` (klon na serwerze jest źródłem prawdy), po 00:15 UTC usunięcie dni spoza okna `HQ_HISTORY_DAYS` (domyślnie 7) i spłaszczenie gałęzi do jednego commita. Pokrycie od najnowszej transakcji migawki po połączeniu do zamknięcia połączenia — luka zostaje luką. Bez adresów i hashy: zlecenie agresora, biorca i maker jako numery w obrębie doby UTC (pole `idScope: "day"`; nowa doba od 0, restart w ciągu doby kontynuuje numerację z jej plików; pliki bez pola — w obrębie godziny); z hasha zostaje tylko znacznik hasha zerowego (kolumna `z`, m.in. podzlecenia TWAP). Po zamknięciu doby UTC (gdy jej godziny są już połączone) profil doby `<RYNEK>/<RRRR-MM-DD>/profile.json.gz` (`src/utils/dayProfile.ts`, spis `days` w `index.json`): na każdej cenie kupno i sprzedaż oraz zmiana OI minut przypisana cenom według wolumenu, w czterech częściach, i wolumen taśmy minut; doby z okna bez profilu uzupełniane po jednej na takt (najcięższa doba BTC ok. 0,3 s, plik 15–65 KB). Strona koloruje nimi profil doby na wykresie dla 7 dób.
- **Gorący ogon na żywo (opcjonalnie, `HQ_LIVE_URL` i `HQ_LIVE_TOKEN`).** Część historii dociera do strony z opóźnieniem do ~11 min (część 5 min, publikacja ~90 s, pamięć CDN repo danych 5 min), więc tuż po otwarciu wykres nie miał ostatnich minut taśmy i arkusza. Rejestrator trzyma w pamięci ostatnie 15 min nagrania (`MarketRecorder.tail`, `HIST_TAIL_MS`) i co `HQ_LIVE_EVERY_S` (domyślnie 5 s) wysyła ogony wszystkich rynków jedną paczką (`liveTail.ts`: PUT `/v1/tails`, ramki `src/utils/tailFrames.ts`, każdy ogon to JSON w gzip, token w nagłówku) do przekaźnika `workers/live` (Cloudflare Worker + jeden Durable Object, w pamięci tylko ostatni ogon każdego rynku, wydawany najwyżej 5 min). Jedno żądanie na takt niezależnie od liczby rynków: 17 280 na dobę przy 5 s. Darmowy plan Cloudflare daje 100 000 żądań na dobę na konto, wspólne ze skrzynką alarmów (`workers/alerts`, synchronizacja serwera powiadomień co 3 s to 28 800), więc razem około 46 000 i zapas na odczyty przeglądarek. Strona pobiera ogon przy starcie wykresu (`VITE_LIVE_URL`) i odtwarza go jak części historii: ten sam format i ta sama numeracja kont doby, bez adresów; ogon starszy niż początek strumienia na żywo — ponowienie po kolejnej wysyłce. Serwer skanera łączy się z przekaźnikiem, nigdy odwrotnie.
- **Kanał na żywo (ten sam przekaźnik).** Paczka co `HQ_LIVE_EVERY_S` niesie też publiczne pliki skanera, które zmieniły się od ostatniej udanej wysyłki (`status.json`, `liq-map/`, `liq-tape/`, `cohorts/`, `whales.json` i mapy M1 z `liqMaps`; ramki `f:<ścieżka>`, wzorzec nazwy `LIVE_FILE_NAME` w `src/utils/tailFrames.ts`, plik spoza wzorca pomijany, żeby przekaźnik nie odrzucił paczki z ogonami). Co `FILES_FULL_EVERY` taktów (12, czyli minuta) idą wszystkie pliki, więc przekaźnik po restarcie odzyskuje je szybko. Przekaźnik trzyma ostatnią wersję każdego pliku i rozsyła zmienione jedną wiadomością do gniazd przeglądarek (GET `/v1/live`, WebSocket w trybie hibernacji: wysyłanie bezpłatne, połączenie to jedno żądanie, limit 2000 gniazd). Strona (`src/state/liveChannel.ts`, `usePublished`) otwiera jedno połączenie na kartę, nową kartę zasila migawką bieżących plików i przyjmuje plik tylko po strażniku formatu i z `asOf` nie starszym od posiadanego. Bez przekaźnika wszystko działa jak dotąd, z repo danych. Ten sam kanał niesie puls (`src/utils/presence.ts`, ramka `p:presence`): Worker przypisuje gniazdu znacznik z obiektu `cf` (komórka 2°, kraj) i z adresu połączenia (kategoria źródła, `anon=1` przy GPC), obiekt trzyma go w `serializeAttachment` (przetrwa hibernację), liczy obecność przy każdej paczce skanera i rozsyła ją tylko po zmianie. Adres IP nie jest zapisywany.
- **Warstwa wielorybów (opcjonalnie, `HQ_WHALE_TOP`).** Pozycje (`clearinghouseState`, co 5 min) `HQ_WHALE_TOP` największych kont z rankingu i dużych pozycji BTC z taśmy oraz zlecenia oczekujące z wyzwalanymi (`frontendOpenOrders`, co 5 min, 40 kont z największymi pozycjami) w BTC, ETH, SOL i HYPE, we własnym budżecie `HQ_WHALE_WEIGHT_PER_MIN` (razem z pozostałymi budżetami najwyżej 800 wag/min). Plik `whales.json` od progów rynku (`src/utils/whaleLayer.ts`): konto jako pseudonim ważny dobę UTC (HMAC adresu z sekretem doby w `HQ_STATE_DIR`), bez adresów; kwoty do 2 cyfr znaczących, ceny wejścia i likwidacji na siatce ~0,25% ceny, ceny zleceń ~0,05%, dźwignia całkowita.
- **Rejestr rynków `markets.json` (reguła `reg-v1`, `src/utils/marketRegistry.ts`).** Raz na godzinę, start tylko od 3. do 8. minuty 15-minutowego slotu dziennika: lista giełd perp (`perpDexs`; pierwszy element `null` to giełda główna) i jedno `metaAndAssetCtxs` na giełdę (dla HIP-3 z polem `dex`), z budżetu prognoz, z odstępem 20 s między giełdami: 20 wag na zapytanie, przy 11 giełdach 240 wag na godzinę. Najwyżej 19 zapytań `metaAndAssetCtxs` na przebieg (18 odstępów po 20 s, więc przebieg kończy się przed następnym slotem niezależnie od liczby giełd): giełda główna zawsze, pozostałe najpierw najdawniej pobrane, zapytania malejąco według ostatniego znanego OI giełdy (nowe na końcu); pominięte idą w kolejnych godzinach (wpis w logu). Twardy limit czasu: od 14. minuty slotu startu żadnych nowych zapytań, więc także przy wolnych odpowiedziach przebieg nie wchodzi w następny slot; niepobrane giełdy są pominięte i idą najpierw w następnej godzinie. Rynki wszystkich giełd (HIP-3 jako `dex:COIN`, np. `xyz:NVDA`) rangowane średnią otwartych pozycji w USD (openInterest × markPx) z 7 dni UTC (dzień bez danych rynku = 0); oceniane są tylko zamknięte dni UTC: rynek wchodzi po 3 kolejnych dniach w pierwszej 20 (`since` = dzień pojawienia się w pliku), wychodzi po 7 kolejnych dniach poza 30. miejscem; BTC, ETH, SOL i HYPE są zawsze. Przez histerezę (miejsca 21–30 zostają) i 4 stałe rynki plik może mieć więcej niż 20 rynków. Rynki wycofane (`isDelisted`) i z zerowym OI nie wchodzą, a członek wycofany wypada od razu. Rynek, którego nie ma w jednej godzinnej odpowiedzi, zostaje z parametrami i `since`; wypada dopiero, gdy nie było go w żadnej próbce zamkniętego dnia UTC, w którym jego giełda była pobrana (giełda niedostępna albo poza rotacją nie usuwa rynków). Rekord: `coin`, `dex`, `oiUsd7d`, `rank`, `szDecimals`, `maxLeverage`, `since`, `scanner` (`full` dla rynku `HQ_COIN`, inaczej `none`), na górze `asOf` i `rule`. Godzinne próbki OI z 10 dni, serie dni, członkowie i czasy pobrania giełd w `HQ_STATE_DIR/markets-state.json` (restart odtwarza stan i nie dokłada zapytań w ciągu godziny). Bez giełdy głównej albo listy giełd przebieg jest odrzucany, niedostępna giełda HIP-3 jest pomijana. Log skanera podaje wejścia i wyjścia rynków; strażnik danych alarmuje, gdy plik ma ponad 3 h. Strona bez pliku albo przy złym formacie pokazuje 4 dotychczasowe rynki (`marketsOrDefault`).
- **Pomiar rynków w cieniu, etap M0, i przepływ minutowy K2 (`HQ_MARKETS_SHADOW`, domyślnie 1, `0` wyłącza; `backend/scanner/marketShadow.ts`).** Bez nowych zapytań REST i bez zmian na stronie. Rynki z `markets.json` (brak albo zły plik: BTC, ETH, SOL, HYPE). Jedno dodatkowe połączenie WebSocket z samą subskrypcją `trades` dla każdego rynku rejestru (także BTC, żeby wszystkie rynki miały ten sam odcinek połączenia). Limit Hyperliquid na IP to 10 połączeń i 1000 subskrypcji; rejestr ma ok. 20–30 rynków. Budżet połączeń na tej maszynie: skaner 1, rejestratory historii po 1 na rynek z `HQ_HISTORY_MARKETS` (dziś 4), pomiar 1, serwer alarmów do 4, razem 10. Dlatego pomiar ustępuje: gdy główny strumień skanera jest rozłączony dłużej niż 30 s, połączenie pomiaru jest zamykane i wraca dopiero po 60 s stabilnego połączenia głównego (także po starcie skanera); K2 ma na ten czas lukę. Zmiana rejestru wypisuje i zapisuje subskrypcje na otwartym połączeniu. `status.json` dostaje pola opcjonalne: `markets[rynek] = { coverage, unseenShare, ageP50Min }`, `xyz = { accounts, inBook, unseenShare, share }` i `marketsHours` (godziny z danymi w oknie 7 dni, pełne okno to 168). `coverage` liczy się tą samą miarą co `coverage` BTC (suma \|rozmiar\| pozycji kont z księgi / 2 × OI, najwyżej 1). Dla rynku `HQ_COIN` to dokładnie pole statusu. Dla pozostałych rynków giełdy głównej pozycje pochodzą z tych samych odczytów `clearinghouseState`, a OI z `metaAndAssetCtxs` pobieranego przez rejestr. Gdy OI jest starszy niż 3 h, pole ma `null`; po restarcie może to trwać do godziny. Rynki HIP-3 mają `null`, bo ich pozycji się nie odczytuje. Etap M1 (mapy likwidacji innych rynków): te same odczyty dają pełne pozycje (znak, cena wejścia, cena likwidacji) we wszystkich rynkach giełdy głównej z rejestru, a ceną odniesienia jest ostatnia transakcja z taśmy pomiaru (najwyżej 5 min). Mapa powstaje tą samą funkcją co mapa BTC (`buildLiqMap`, `method` z sufiksem `+last-trade`) i jest publikowana jako `liq-map/<RYNEK>.json` tylko wtedy, gdy pokrycie OI wynosi co najmniej 30%, mediana wieku odczytów ważona nominałem najwyżej 30 min (próg alarmu mapy BTC), a pozycji jest co najmniej 50. O tym, który rynek ma mapę, decydują więc dane. Lista bieżących map trafia do `status.json` jako `liqMaps`, a repo danych publikuje tylko rynki z tej listy. Stan `markets-m0.json` jest w wersji 3. Wpisy z wersji 1 i 2 (same rozmiary) dają pokrycie, ale do mapy wchodzą dopiero po kolejnym odczycie konta. Harmonogram skanera układa odczyty pod `HQ_COIN`, więc konto z pozycjami tylko w innych rynkach głównych wracało do odczytu raz na dobę i mapa tych rynków miała 19–27% pokrycia przy 39–46% w M0 (`liqMapWhy`, 28.11.2026). Dlatego M1 ma własną kolejkę odczytów (`MarketShadow.due`, pętla `altLoop`, budżet `HQ_ALT_WEIGHT_PER_MIN`, domyślnie 120 wag/min, czyli ok. 60 kont na minutę): ważność konta to wiek odczytu × √(suma udziałów jego pozycji w nominale ich rynków, bez `HQ_COIN`), więc każdy rynek waży tyle samo, wpisy bez ceny wejścia liczą nominał po ostatniej cenie z taśmy i są czytane jako pierwsze, konto czytane w ostatnich 2 min czeka. Odczyt jest ten sam co w kolejce `HQ_COIN` (także pozycja `HQ_COIN` i kandydaci likwidacji), a kolejka `HQ_COIN` zostaje bez zmian. W symulacji (rozkład wielkości pozycji z modelu budżetu, wszystkie konta ze starym wpisem) mapa przechodzi progi po godzinie, a po 8 h ma pełne pokrycie i medianę wieku ok. 10 min. Minutowy wpis w dzienniku podaje liczbę odczytów tej kolejki, a `status.json` jej tempo (`altScansLastMin`). Pierwszy dzień na produkcji (28.11.2026): przy 40 wagach/min (20 odczytów, bo `HQ_LIQ_WEIGHT_PER_MIN=200` zostawiało do limitu tylko tyle) zaległość zniknęła w 10 min i wszystkie sześć map przeszło progi, ale po godzinie mediany wieku wynosiły 33–65 min i mapy wypadły. Model skalibrowany na tych liczbach (rozkład wielkości pozycji jak BTC spłaszczony wykładnikiem 0,75) daje przy 60 odczytach/min i ważności z udziału w rynku mediany 2–23 min na wszystkich sześciu rynkach, przy samej sumie nominału 13–26 min. Linia startowa ostrzega, gdy kolejka dostaje mniej niż 120 wag/min.

**Etap M2-0: pomiar pozycji HIP-3 (`HQ_XYZ_WEIGHT_PER_MIN`, domyślnie 0 = wyłączony).** Pozycje na giełdach HIP-3 zwraca dopiero `clearinghouseState` z polem `dex` (osobny odczyt na konto i giełdę), więc mapy likwidacji złota, S&P 500 czy NVDA wymagają własnych odczytów. Pomiar sprawdza na giełdzie `xyz` (150 rynków; największe OI 28.11: S&P 500 442 mln USD, XYZ100 364 mln, NVDA 364 mln, złoto 266 mln), czy da się osiągnąć progi map M1 (pokrycie ≥ 30%, mediana wieku ≤ 30 min). Kandydaci to konta z obrotem na taśmach `xyz` w 7 dniach (pomiar M0 widzi ok. 61 tys.), nie tylko księga skanera BTC. Kolejka (`MarketShadow.xyzDue`, pętla `xyzLoop`) ustawia je według wieku odczytu × √(udział pozycji konta w nominale jego rynków `xyz` + udział konta w obrocie na taśmach `xyz`, zanik 24 h): obrót prowadzi do kont jeszcze nieodczytanych, pozycje do odświeżania. Wynik trafia tylko do `status.json` jako `xyzProbe` (konta odczytane i z pozycjami, kandydaci, a dla 12 największych rynków `xyz` pokrycie, mediana wieku ważona nominałem i liczba pozycji) i `xyzScansLastMin`; strona się nie zmienia. OI rynków `xyz` pochodzi z rejestru (`metaAndAssetCtxs` z `dex: xyz`, raz na godzinę). Budżet liczy się w limicie 800 i pomniejsza domyślny budżet kolejki rynków głównych (np. 40 na pomiar zostawia jej 80, a mapy M1 mają dziś medianę wieku 2–6 min przy progu 30). Stan pomiaru (pozycje i czasy odczytów) zapisuje się w `markets-m0.json`. `ageP50Min` to mediana wieku odczytu pozycji w danym rynku, ważona \|rozmiarem\|, w minutach (`null`, gdy żadna pozycja nie ma znanego czasu odczytu). Pokazuje, czy mapa likwidacji tego rynku byłaby świeża przy harmonogramie odczytów ustawionym pod `HQ_COIN`. Dla `HQ_COIN` powinna być bliska `ageNtlP50Min` statusu. Stan zapisany przed tym polem nie ma czasu odczytu, więc wiek konta jest nieznany do jego kolejnego odczytu. `unseenShare` to udział obrotu kont spoza księgi w chwili transakcji, z obu stron transakcji, z 7 dni. Dla rynku `HQ_COIN` to pole ma zawsze `null`: księga dopisuje konta z taśmy tego rynku na głównym połączeniu, a pomiar widzi te same transakcje na swoim, więc wynik zależałby od tego, które połączenie obsłuży transakcję pierwsze. `xyz` to konta widziane na taśmach `xyz:` w 7 dniach, liczba tych z nich, które są teraz w księdze, udział obrotu `xyz` kont spoza księgi oraz udział `xyz` w obrocie wszystkich mierzonych rynków. Publikowane są same liczby. Pozycje kont, godzinne kubełki i ostatnie wystąpienia kont `xyz` zostają w `HQ_STATE_DIR/markets-m0.json` i przetrwają restart. K2 zapisuje sumę kupna i sprzedaży agresywnej (USD, strona `side` jak w kohortach) na minutę i rynek w `HQ_STATE_DIR/flow-1m/RRRR-MM-DD.jsonl`. Plik ma nagłówek `{"v":1,"coins":[…]}` (po starcie, na początku doby i przy zmianie rynków) i wiersze `[t, kupno₀, sprzedaż₀, …]`. Minuta jest zapisywana tylko wtedy, gdy połączenie trwało przez całą minutę. Minuta bez transakcji ma zera, a rynek dopisany w trakcie minuty ma `null`. Pliki są przycinane do 21 dób, bo test po K2 potrzebuje 14 pełnych dób (ok. 0,35 MB na dobę przy 20 rynkach, ok. 7,5 MB razem), i nie są publikowane.
- **Prywatność serwera.** Przeglądarki czytają publiczne repo danych, nigdy serwer skanera. Konfiguracja tylko ze zmiennych środowiskowych w pliku na serwerze.

Metodę mapy, taśmy i symulator kaskady opisują `src/utils/liqMap.ts`, `src/utils/liqTape.ts` i `src/utils/cascade.ts` (współdzielone ze stroną).

## Uruchomienie lokalne (test)

```bash
HQ_STATE_DIR=./.scanner/state HQ_OUT_DIR=./.scanner/out HQ_PUBLISH_EVERY_S=15 HQ_RUN_MINUTES=2 node backend/scanner/main.ts
```

Bez zmiennych `R2_*` pliki trafiają tylko do `HQ_OUT_DIR`. Katalog `.scanner/` jest w `.gitignore` — stan zawiera adresy portfeli i nie może trafić do repozytorium.

## Wdrożenie na serwerze (Ubuntu)

Jako root na serwerze:

```bash
curl -fsSL https://raw.githubusercontent.com/rdemb/HyperQuant/main/backend/deploy/install.sh | bash
```

albo z lokalnej kopii repo: `ssh <serwer> 'bash -s' < backend/deploy/install.sh` (stabilniej: z tagu wydania zamiast `main`). Skrypt jest idempotentny (tak samo aktualizuje):
tworzy użytkownika systemowego `hyperquant`, instaluje Node z nodejs.org (weryfikacja SHA-256), klonuje repo do `/opt/hyperquant/app`
i uruchamia usługę `hyperquant-scanner` (Nice 10, CPUQuota 50%, MemoryMax 512M, TasksMax 64, ProtectSystem=strict, filtr wywołań systemowych).
Node jest rozpakowywany jako `root:root` (`--no-same-owner`), plik z sekretami ma `0600 root:root` przy każdym uruchomieniu.
Suma SHA-256 wykrywa uszkodzenie archiwum; podpis GPG pliku sum nie jest sprawdzany.

Podgląd: `journalctl -u hyperquant-scanner -f`, wynik: `/var/lib/hyperquant/out/`.

**Aktualizacja automatyczna** (`hyperquant-update.timer`, instalowany przez `install.sh`): co 15 min, 3 min przed slotem dziennika
(po migawce rynku HIP-4), `git fetch` i porównanie z gałęzią zdalną; po zmianie `reset --hard`, a restart skanera tylko wtedy, gdy
zmiana dotyka jego kodu (`backend`, `src`, `public/schrodi`, `package.json`, `package-lock.json`), więc wpis bloga nie przerywa nagrania. Przy
zatrzymaniu skaner zapisuje bieżącą 5-minutową część taśmy, a po starcie dopisuje do niej dalsze nagranie. Polecenia
są w skrypcie [`deploy/hyperquant-update.sh`](deploy/hyperquant-update.sh), który `install.sh` kopiuje do `/opt/hyperquant/bin`
(poza katalog aktualizowany), więc kod z repo nie wykonuje się jako root. Zmiany plików usług systemd (`backend/deploy/*.service`,
`*.timer`), tego skryptu, strażnika i wersji Node wymagają ponownego `install.sh`. Wstrzymanie: `systemctl disable --now hyperquant-update.timer`,
dziennik: `journalctl -u hyperquant-update`.

**Tryb podpisanych tagów** (zalecany): gdy na serwerze jest `/etc/hyperquant/allowed_signers` (zaufane klucze ssh), aktualizacja
idzie tylko do najnowszego tagu `v*` z ważnym podpisem (`git verify-tag`) i tylko do przodu; push bez podpisu nie zmienia kodu
na serwerze. Włączenie, sprawdzenie i wycofanie: [`deploy/STRAZNIK.md`](deploy/STRAZNIK.md).

## Serwer powiadomień o alarmach (24/7)

Alarmy z widoku Wykresy przeglądarka sprawdza tylko przy otwartej stronie. Przełącznik „Powiadomienia 24/7” w panelu alarmów
przenosi pilnowanie na serwer, więc alarm przychodzi także przy zamkniętej stronie i zablokowanym telefonie:

```
przeglądarka ──► skrzynka (Cloudflare Worker + D1) ◄── serwer powiadomień (VPS, tylko połączenia wychodzące)
                                                              │ taśma Hyperliquid, ten sam silnik co strona
telefon ◄── usługa push przeglądarki (FCM, Mozilla, Apple, WNS) ◄──┘ Web Push przy uruchomieniu alarmu
```

- **Skrzynka** (`workers/alerts/`, wdrażana przez `.github/workflows/alerts-worker.yml` po ustawieniu sekretów `CLOUDFLARE_API_TOKEN`
  i `CLOUDFLARE_ACCOUNT_ID`; baza D1 i adres `*.workers.dev` tworzone przy pierwszym wdrożeniu): subskrypcja push urządzenia
  (adres usługi push i klucze szyfrowania), do 30 najnowszych alarmów (panel ostrzega, gdy jest ich więcej), język i zdarzenia z 7 dni. Urządzenie to losowy identyfikator z tokenem
  (w bazie tylko SHA-256 tokenu), bez konta, e-maila i adresu IP. Wyłączenie przełącznika usuwa urządzenie, nieużywane 30 dni znika
  samo (sprzątanie raz na dobę), a takie, które po rejestracji ani razu się nie zsynchronizowało (przeglądarka robi to od razu),
  po 7 dniach. Przyjmowane tylko adresy push FCM, Mozilli, Apple i WNS. Najwyżej 10 rejestracji na godzinę z jednego adresu
  (`CF-Connecting-IP`); licznik trzyma tylko skrót adresu z solą bazy i godziną, kasowany po 2 h.
- **Serwer powiadomień** (`backend/alerts/main.ts`, usługa `hyperquant-alerts`, CPUQuota 30%, MemoryMax 256M): co 3 s pobiera zmiany
  ze skrzynki i pilnuje alarmów wszystkich urządzeń jednym silnikiem `src/utils/alertRules.ts` na taśmie Hyperliquid (WebSocket tylko
  dla rynków z alarmem). Identyfikatory, pary i łańcuchy dostają przedrostek urządzenia, więc alarmy różnych osób nie wpływają na
  siebie. Przy uruchomieniu wysyła Web Push (szyfrowanie aes128gcm wg RFC 8291, podpis VAPID; sprawdzone wektorem z RFC, bez
  zależności npm); przy błędzie przejściowym usługi push ponawia po 5 s, 30 s, 2 min i 10 min (`Retry-After` przy 429 wydłuża odstęp).
  Tytuł powiadomienia to rynek i co się stało. Luka w taśmie (przerwa w WebSocket albo restart usługi) trwa od ostatniej
  przetworzonej transakcji do pierwszej po niej; transakcje z migawki po powrocie połączenia sprzed luki nie liczą się drugi raz.
  Lukę uzupełnia jedno zapytanie o świece 1m z API: dotknięcia ze szczytu i dołka (minuta w całości po ustawieniu alarmu i w jego
  oknie), uzbrojenie powrotów, skrajne ceny dla wyciskania i zamknięcia świec każdego interwału, które skończyły się w luce
  (zamknięcie = ostatnia świeca 1m przed końcem; przy filtrze delty dopisek, że delty nie dało się sprawdzić). Do tego czasu silnik
  wstrzymuje zamknięcia świec z taśmy po luce (seria zamknięć liczy się po kolei) i wygaśnięcia z końcem okna w luce; dotknięcia
  z taśmy działają bez czekania. Gdy API nie odpowie po 3 próbach, alarmy, którym luka mogła coś zakryć, wysyłają „krok”
  (powiadomienie, że luki nie sprawdzono; alarm pilnuje dalej, a seria zamknięć zaczyna się od nowa). Zdarzenia (uruchomione,
  wygasłe, anulowane, kroki, starty z łańcucha) wracają do skrzynki co 1 s, a z niej do przeglądarki przy następnej wizycie; do przyjęcia
  przez skrzynkę są od razu zapisane w `HQ_STATE_DIR/alerts-pending.json`, więc po twardej awarii alarm nie wraca ze skrzynki
  i nie uruchamia się drugi raz. Stan pilnowania (powrót uzbrojony, seria zamknięć) i ostatnia transakcja każdego rynku (po
  restarcie od niej liczy się luka) co 30 s i przy zatrzymaniu w `HQ_STATE_DIR/alerts-state.json`, a obok puls dla strażnika
  `alerts-pulse.json` (czas zapisu, ostatnia udana synchronizacja ze skrzynką, najstarszy ostatni komunikat Hyperliquid z rynków
  z alarmem). Co godzinę dziennik podaje opóźnienie od zdarzenia z taśmy (transakcja albo koniec świecy) do przyjęcia powiadomienia
  przez usługę push: p50, p95 i najwięcej. Rodzaj alarmu i pola z nowszej wersji strony skrzynka i serwer zachowują bez zmian,
  a silnik pomija nieznany rodzaj, więc nowe rodzaje można wdrażać stroną po skrzynce i serwerze.
- **Klucze bez wspólnego sekretu.** Przy pierwszym starcie serwer tworzy klucze VAPID i Ed25519 w `HQ_STATE_DIR/alerts-keys.json`
  (`0600`), a części publiczne zapisuje do `HQ_OUT_DIR/alerts/keys.json`, które skaner publikuje w repo danych. Zapytania serwera
  do skrzynki są podpisane Ed25519 (metoda, ścieżka, czas, treść; okno 60 s), skrzynka sprawdza je kluczem z repo danych. Nowe klucze
  (usunięty plik) oznaczają ponowne włączenie „24/7” na każdym urządzeniu.
- **Adres skrzynki** w `src/utils/alertsServer.ts` (`ALERTS_URL`), na serwerze opcjonalnie `HQ_ALERTS_URL` w `/etc/hyperquant/alerts.env`.
  Bez adresu przełącznika na stronie nie ma, a serwer tylko publikuje klucze.
- Instalacja przez `install.sh`; aktualizacja automatyczna restartuje usługę po zmianie jej kodu (`backend/alerts`, `src/utils`,
  wspólne moduły skanera). Podgląd: `journalctl -u hyperquant-alerts -f`, co godzinę liczba wysłanych powiadomień.

## Tematy publiczne 24/7 (ntfy)

Powiadomienia o stanie rynku BTC dla każdego, bez konta i bez danych u nas: usługa `hyperquant-tematy` (`backend/topics/`) co 30 s
pobiera świece BTC z publicznego API Hyperliquid i liczy jawny katalog warunków (`katalog.ts`): przecięcie PDH, przecięcie PDL,
otwarcia Londynu i Nowego Jorku, ruch ≥ 1% w 15 min (kalibracja z 60 dni: ok. 3,4 / 2,7 / 2 / 1,1 na dobę), przerwa 10 min
i najwyżej 8 zdarzeń na dobę na temat. Zdarzenia idą do tematów z przedrostkiem `HQ_TOPIC_PREFIX`
na naszym serwerze ntfy (nazwy podajemy publicznie po teście serwera); treść to opis stanu po polsku i angielsku, bez kierunku.

- **Serwer ntfy na VPS** (`backend/deploy/ntfy/`): ntfy z oficjalnego repozytorium apt na `127.0.0.1:2586`, przed nim Caddy
  (HTTPS, certyfikat Let's Encrypt) pod domeną z rekordem A na adres VPS. **Tylko rekord A, bez AAAA:** Caddy słucha
  wyłącznie na adresie IPv4 z rekordu A (`default_bind`, port 443 Tailscale zostaje wolny), więc klienci IPv6 i walidacja
  Let's Encrypt, która woli IPv6, trafiliby w adres bez serwera; skrypt instalacji przerywa pracę, gdy domena ma AAAA. Wszyscy tylko czytają (`auth-default-access: read-only`);
  publikuje użytkownik `hq-wydawca` tokenem (tylko zapis tematów `hq-*`). Token w `/etc/hyperquant/topics.env` (root 0600),
  nigdy w repo ani w dzienniku. Limity zapytań na adres klienta w pamięci ntfy (adres od Caddy w `X-Real-IP`).
- **Prywatność**: Caddy bez dyrektywy `log` (bez dziennika dostępu), ntfy z `log-level: error`, wiadomości najwyżej 1 h
  (`cache-duration`), bez `upstream-base-url` (nic nie trafia do ntfy.sh, na iOS powiadomienia przychodzą z opóźnieniem).
  Opis dla użytkowników: strona Prywatność (`prywatnosc/`, `en/privacy/`).
- **Instalacja** (root, po wdrożeniu kodu podpisanym tagiem i po rekordzie DNS A, bez AAAA):
  `bash /opt/hyperquant/app/backend/deploy/ntfy/instaluj-ntfy.sh ntfy.hyperquant.tech` — instaluje ntfy i Caddy, tworzy
  wydawcę i token, otwiera porty 80 i 443 w ufw (jeśli włączony), uruchamia usługę tematów z `HQ_TOPICS=0` (próba na sucho:
  liczy i pisze do dziennika, nic nie wysyła) i robi autotest (`test-ntfy.sh`: HTTPS, 403 bez tokenu, 403 tokenem poza `hq-*`,
  publikacja tokenem do tematu testowego `hq-test` i jej odczyt bez tokenu, brak dzienników dostępu, plik tokenu 0600).
- **Budżet wag API Hyperliquid na adresie IP VPS** (limit Hyperliquid: 1200 wag/min na IP): skaner do 800 wag/min (suma
  `HQ_WEIGHT_PER_MIN`, `HQ_LIQ_WEIGHT_PER_MIN`, `HQ_FORECAST_WEIGHT_PER_MIN`, `HQ_WHALE_WEIGHT_PER_MIN`, `HQ_ALT_WEIGHT_PER_MIN`, pilnowana w konfiguracji),
  tematy ok. 42 wagi/min przy publikacji (świece 1m co 30 s po ok. 20 wag, 1d z pamięci co 10 min), w próbie na sucho ok. 12;
  serwer alarmów głównie przez WebSocket (zapytania o świece tylko po luce w taśmie). Inne programy na tym samym adresie
  (np. HyperBot) liczą się do tego samego limitu: zapas ponad skaner i tematy to ok. 350 wag/min.
- **Włączenie**: `HQ_TOPICS=1` w `/etc/hyperquant/topics.env` i `systemctl restart hyperquant-tematy`. **Cofnięcie**:
  `HQ_TOPICS=0` (albo `systemctl disable --now hyperquant-tematy`), w razie potrzeby `systemctl disable --now ntfy caddy`.

## Publikacja do publicznego repo danych (zalecane, bez kosztów)

Skaner co 2 min wypycha jeden commit z bieżącymi plikami do publicznego repo [rdemb/hyperquant-data](https://github.com/rdemb/hyperquant-data)
(`--force`, więc repo zawsze ma tylko bieżący stan). Strona czyta `https://raw.githubusercontent.com/rdemb/hyperquant-data/main` (CORS otwarty, cache do 5 min).
Metadane commitów są neutralne (autor noreply, czas UTC) — bez nazwy hosta i strefy czasowej serwera.

1. Utwórz publiczne repo danych (np. `gh repo create <konto>/hyperquant-data --public`).
2. Na serwerze wygeneruj klucz wdrożeniowy (zostaje na serwerze):
   `sudo -u hyperquant ssh-keygen -t ed25519 -N "" -C hyperquant-data -f /var/lib/hyperquant/deploy_key`
3. Dodaj **publiczną** część jako deploy key z prawem zapisu: `gh repo deploy-key add deploy_key.pub --repo <konto>/hyperquant-data --allow-write`.
4. W `/etc/hyperquant/scanner.env`: `HQ_GIT_REMOTE=git@github.com:<konto>/hyperquant-data.git`, `HQ_GIT_SSH_KEY=/var/lib/hyperquant/deploy_key`, potem `systemctl restart hyperquant-scanner`.
5. W repozytorium strony: zmienna Actions `DATA_BASE_URL` = `https://raw.githubusercontent.com/<konto>/hyperquant-data/main` i ponowne wdrożenie.

**Archiwum świec i laboratorium folkloru:** co 10 min skaner dopisuje zamknięte świece BTC 1m / 1h / 1d i godzinowe
finansowanie do gałęzi `archive` repo danych (CSV, historia przyrostowa, ta sama kontrola „tylko dopisywanie” co `ledger`;
commit najwyżej co godzinę). Przy pierwszym uruchomieniu zasiew tym, co oddaje API (1h ≈ 208 dni, 1d — najstarsze świece
w API, 1m ≈ 3,5 doby; finansowanie stronami po 500 wpisów, 10 stron co 10 min — około godziny). Gdy dziennik jest gotowy,
skaner zapisuje w łańcuchu rekord prerejestracji katalogu laboratorium (`k: "p"`, pełny katalog i jego SHA-256), jeśli tego
katalogu jeszcze nie ma; co godzinę przelicza laboratorium z archiwum → `lab/BTC.json` (bez znanej rejestracji nic nie
publikuje). `node scripts/verify-ledger.mjs` sprawdza hash każdego zapisanego katalogu i kolejność jego czasu w łańcuchu.
Zmiana kodu laboratorium zmienia wektor kontrolny w katalogu (test go pilnuje), a więc wymaga nowej wersji i rejestracji.

**Nadzór (bez kosztów):** workflow [`data-health.yml`](../.github/workflows/data-health.yml) co 30 min sprawdza wiek `status.json` i mapy,
pokrycie open interest, opóźnienie odczytów pozycji oraz to, czy publikacja nie zawiera adresu portfela ani adresu IP
([scripts/check-data-health.mjs](../scripts/check-data-health.mjs)). Problem otwiera zgłoszenie z etykietą `alert-danych`
(GitHub wysyła powiadomienie), a powrót świeżych danych zamyka je automatycznie. Ręcznie: `node scripts/check-data-health.mjs`.
Kolejka rynków głównych (mapy M1): fakty `altScansLastMin` i `liqMaps` w raporcie, alarm przy mniej niż 30 odczytach/min
i mapie wypadającej przez wiek odczytów (`ALT_MIN_SCANS`). Harmonogram GitHuba jest „best-effort” i w praktyce gubi większość
przebiegów (28.11.2026: co 30 min w ustawieniu, co 4–5 h w praktyce), dlatego `data-health.yml` i `ledger-verify.yml`
uruchamia też **zegar w Cloudflare** (`workers/live/src/clock.ts`, wyzwalacze czasowe Workera przekaźnika, darmowe:
co 30 min i co 6 h, przez `workflow_dispatch`). Zegar stoi poza serwerem, więc nadzór działa i wtedy, gdy serwer padnie.
Potrzebuje sekretu repozytorium `GH_DISPATCH_TOKEN`: token GitHub typu fine-grained z dostępem tylko do tego repozytorium
i jednym uprawnieniem *Actions: Read and write*; workflow `live-worker.yml` wgrywa go do Workera przy wdrożeniu (bez
sekretu zegar milczy). Wynik ostatniego wywołania każdego workflow jest publiczny pod `GET /v1/clock` przekaźnika (status
i komunikat GitHub, bez tokenu); odmowa 4xx (token wygasł, bez uprawnienia Actions albo repozytorium) to problem w raporcie
nadzoru. Ta sama ocena działa też na serwerze:

**Strażnik skanera** ([scripts/watchdog.mjs](../scripts/watchdog.mjs), `hyperquant-watchdog.timer`, co 15 min, instalowany przez `install.sh`;
działa jako osobny użytkownik `hyperquant-watchdog`, nie root, z kopii kodu w `/opt/hyperquant/watchdog`, której push do repo
nie zmienia; restart tylko dwóch usług przez regułę polkit; szczegóły i wdrożenie: [`deploy/STRAZNIK.md`](deploy/STRAZNIK.md)):
- restartuje skaner, gdy usługa jest w stanie `failed`, lokalny `status.json` jest starszy niż 10 min albo — przy świeżych danych
  lokalnych i po 30 min działania — stoi publikacja, dziennik prognoz lub rejestrator płynności. Działającą usługę restartuje
  dopiero po godzinie jej działania, najwyżej 3 razy w epizodzie (potem tylko alarm „potrzebna interwencja”; epizod kończy godzina spokojnej pracy tej
  usługi, niezależnie od innych alarmów). Błędy sieci/GitHuba
  i problemy jakości (pokrycie open interest) restartu nie wywołują; ręcznie zatrzymanej usługi (`systemctl stop`) nie uruchamia;
- restartuje serwer powiadomień (`hyperquant-alerts`) na tych samych zasadach, gdy jest w stanie `failed` albo jego puls
  ma ponad 5 min, synchronizacja ze skrzynką ponad 10 min lub ostatni komunikat Hyperliquid (przy alarmach) ponad 5 min;
- wypycha kluczem wdrożeniowym skanera `alert.json` i `report.md` do gałęzi `health` repo danych: problem po potwierdzeniu
  w dwóch kolejnych przebiegach (wyciek prywatności — od razu), powrót do normy od razu, trwały problem — przypomnienie co 6 h.
  Push uruchamia tam workflow (wzorzec: [`deploy/health-alert.yml`](deploy/health-alert.yml)), który otwiera, komentuje
  albo zamyka zgłoszenie `alert-danych` w repo danych. Commity mają czas UTC i autora noreply, jak publikacja skanera.

Co 12 h (także przy „ok”) strażnik wysyła puls — zapis w gałęzi `health` potwierdza, że działa.

Jednorazowo: gałąź `health` w repo danych z plikiem `.github/workflows/health-alert.yml` (kopia wzorca). Podgląd na serwerze:
`systemctl list-timers hyperquant-watchdog.timer`, `journalctl -u hyperquant-watchdog`. Dłuższa przerwa serwisowa:
`systemctl stop hyperquant-watchdog.timer` (inaczej strażnik zgłosi zatrzymaną usługę).

### Niezależna weryfikacja dziennika

Workflow [`.github/workflows/ledger-verify.yml`](../.github/workflows/ledger-verify.yml) w tym repo, co 6 h (`cron: '23 */6 * * *'`,
uruchamiany też zegarem w Cloudflare, bo harmonogram GitHuba gubi przebiegi)
i ręcznie: weryfikator z `main` (`verify-ledger.mjs --dir ledger --market`) na pełnym klonie gałęzi `ledger` repo danych,
na infrastrukturze GitHuba, nie na serwerze desku. Zawsze cała historia git (sprawdzane tylko zmienione pliki, pamięć
stała). Kotwica `verify/anchor.json` to commit `ledger` z ostatniej udanej weryfikacji: w każdym przebiegu musi nadal być
w historii gałęzi (`--anchor`), inaczej historia została przepisana i wynik jest czerwony do wyjaśnienia (kotwicę zmienia
tylko przebieg zgodny; kotwica usunięta albo uszkodzona po zgodnym wyniku też daje czerwony wynik, a brak obu plików
`verify/` to prawdziwy pierwszy przebieg). Wynik trafia do gałęzi `weryfikacja-dziennika` tego repo (sierocej, tylko `badge/` i `verify/`;
pierwszy przebieg ją tworzy): `verify/latest.json` (strona, nadzór danych) i `badge/ledger.json` (znaczek shields.io
w README, zielony tylko przy zgodnym wyniku nie starszym niż 36 h; logika w `scripts/verify-status.mjs`). Adresy w jednym
miejscu: `src/utils/verifyFreshness.ts` (`VERIFY_BRANCH`, `VERIFY_LATEST_URL`, `VERIFY_BADGE_URL`). Wynik starszy niż 36 h
albo z problemem zgłasza nadzór danych (`check-data-health.mjs`: `data-health.yml` i strażnik).

Uprawnienia: tylko `contents: write` z wbudowanym tokenem (bez sekretów), akcje przypięte do hashy commitów, klon repo
danych bez zapisanych poświadczeń. Gałąź wyników jest pobierana bez tokenu; token trafia do jej klonu dopiero w kroku
publikacji, po przetworzeniu danych z repo danych. Push wbudowanym tokenem nie uruchamia innych workflow, a `static.yml` i
`alerts-worker.yml` reagują tylko na `main` (test `scripts/verify-workflow.test.mjs`).

Opcja (ustawienie GitHuba, robi właściciel repo): do gałęzi wyników mogą dziś pisać także klucze wdrożeniowe z zapisem do
całego repo (np. klucz, którym serwer publikuje wpisy bloga). Reguła (*Settings → Rules → Rulesets → New branch ruleset*): cel
`weryfikacja-dziennika`, reguły *Restrict updates*, *Restrict deletions* i *Block force pushes*, na liście pomijających
(*Bypass list*) tylko aplikacja **GitHub Actions** — wtedy gałąź zmienia wyłącznie ten workflow.

## Publikacja do Cloudflare R2 (opcjonalnie)

Wymaga konta Cloudflare z metodą płatności (darmowy limit: 10 GB, 1 mln zapisów, 10 mln odczytów miesięcznie).

1. Cloudflare → R2 → **Create bucket** (np. `hyperquant-data`).
2. Publiczny odczyt: **Settings → Custom Domains** (z CDN) albo **Public Development URL** (`*.r2.dev`, z limitami ruchu).
   **Prywatność serwera:** nie używaj domeny ze strefy Cloudflare, w której jest też serwer skanera — DNS mógłby powiązać stronę z serwerem. Bezpiecznie: `*.r2.dev` albo osobna domena.
3. **Settings → CORS Policy**:
   ```json
   [{ "AllowedOrigins": ["https://hyperquant.tech", "http://localhost:3000"], "AllowedMethods": ["GET"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 3600 }]
   ```
4. R2 → **Manage API Tokens → Create API Token**: uprawnienie *Object Read & Write*, tylko ten bucket.
5. Na serwerze uzupełnij `/etc/hyperquant/scanner.env` (`R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`) i `systemctl restart hyperquant-scanner`.
6. W repozytorium GitHub: **Settings → Secrets and variables → Actions → Variables** → `DATA_BASE_URL` = publiczny adres bucketu (bez `/` na końcu). Następny build strony zacznie czytać mapę.
