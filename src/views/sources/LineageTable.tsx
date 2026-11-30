import React from 'react';
import { tr } from '../../i18n';
import { Badge, BadgeTone, Panel } from '../../ui';
import type { ModelCardId } from '../../ui/modelCard';

export type Kind = 'LIVE' | 'MODEL' | 'SIM';
const KIND_TONE: Record<Kind, BadgeTone> = { LIVE: 'live', MODEL: 'model', SIM: 'sim' };
const KIND_TITLE: Record<Kind, string> = {
  LIVE: tr('Realne dane ze źródła', 'Real data from the source'),
  MODEL: tr('Wynik modelu liczony z realnych danych — metoda w kolumnie obok', 'Model output computed from real data — method in the column next to it'),
  SIM: tr('Symulacja — tylko w trybie modelu, zawsze oznaczona', 'Simulation — only in model mode, always labelled'),
};

export interface Row {
  /** Karta modelu przy plakietkach MODEL tej liczby (shell/KartaModelu) */
  card?: ModelCardId;
  metric: string;
  source: string;
  method: string;
  kinds: Kind[];
  refresh: string;
  /** Zastrzeżenie metodologiczne (literatura, ograniczenia) */
  caveat?: string;
}

export const GROUPS: { title: string; rows: Row[] }[] = [
  {
    title: tr('Hyperliquid — rdzeń desku', 'Hyperliquid — the desk core'),
    rows: [
      {
        metric: tr('Świece OHLCV BTC-PERP', 'BTC-PERP OHLCV candles'),
        source: 'Hyperliquid API: candleSnapshot (REST) + WS trades',
        method: tr(
          'OHLC i wolumen z REST; bieżąca świeca domykana transakcjami z WS (rollover po czasie transakcji)',
          'OHLC and volume from REST; the current candle is completed with WS trades (rollover by trade time)'
        ),
        kinds: ['LIVE'],
        refresh: tr('REST 15 s (10 s bez WS) · WS na żywo', 'REST 15 s (10 s without WS) · WS live'),
      },
      {
        metric: tr('Księga L2', 'L2 book'),
        source: tr('Hyperliquid WS l2Book (REST, gdy WS niedostępny)', 'Hyperliquid WS l2Book (REST when WS is unavailable)'),
        method: tr('Poziomy i wielkości wprost z API, bez mnożników', 'Levels and sizes straight from the API, no multipliers'),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
      },
      {
        metric: tr('Order Flow · pamięć arkusza i delty według nominału', 'Order Flow · book memory and deltas by notional'),
        source: 'Hyperliquid WebSocket · l2Book + trades',
        method: tr(
          'Arkusz pokazuje do czterech kolejnych migawek na tej samej cenie. Delta wykonań to kupno minus sprzedaż w USD. Klasa opisuje wartość pojedynczego wykonania. Komórka klasy obejmuje jedną milisekundę, ślad cztery odcinki po 5 s, a delta rynku 120 s.',
          'The book shows up to four successive snapshots at each price. Trade delta is buyer-initiated minus seller-initiated notional in USD. Each trade is classified by its own notional. A band cell covers one millisecond, the trace covers four 5 s intervals, and market delta spans 120 s.'
        ),
        kinds: ['LIVE'],
        refresh: tr('według czasu giełdy przy kursorze', 'at the cursor in exchange time'),
        caveat: tr('Przy luce panel podaje pokrycie. Powtórka z 20.11.2026 korzysta z publicznego nagrania.',
          'The panel reports coverage across gaps. The 20 Nov 2026 replay uses a public-market recording.'),
      },
      {
        metric: tr('Taśma transakcji', 'Trade tape'),
        source: 'Hyperliquid WS trades',
        method: tr('Strona agresora z pola side; rozmiar = cena·ilość, bez podłóg', 'Aggressor side from the side field; size = price·quantity, no floors'),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
      },
      {
        metric: tr('Footprint, świece delty, CVD (W sesji)', 'Footprint, delta candles, CVD (In session)'),
        source: tr(
          'Hyperliquid WS trades nagrywane od otwarcia widoku (zapis w przeglądarce do 24 h)',
          'Hyperliquid WS trades recorded since the view opened (stored in the browser for up to 24 h)'
        ),
        method: tr(
          'Wolumen agresywnego kupna i sprzedaży na każdym ticku ceny (strona agresora z pola side); POC i value area 70% świecy, nierównowaga diagonalna (próg i minimalna wartość w USD w ustawieniach, przeliczana na jednostki rynku po cenie), delta z maksimum i minimum w trakcie świecy, CVD zerowane wg sesji, doby UTC lub tygodnia',
          'Aggressive buy and sell volume at every price tick (aggressor side from the side field); POC and 70% value area of the candle, diagonal imbalance (ratio and minimum USD value in the settings, converted to market units at the price), delta with its maximum and minimum during the candle, CVD reset per session, UTC day or week'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'API nie udostępnia historii transakcji: świece sprzed nagrania nie mają footprintu, a świeca bez pełnego pokrycia nagraniem (start, zerwane połączenie) jest oznaczona jako częściowa — bez uzupełniania szacunkiem.',
          'The API has no trade history: candles from before the recording have no footprint, and a candle not fully covered by the recording (start, dropped connection) is marked as partial — never filled in with an estimate.'
        ),
      },
      {
        metric: tr(
          'Wskaźniki na wykresie (W sesji): VWAP ±σ, profil wolumenu, PDH/PDL, IB, IVB, klastry likwidacji',
          'Chart indicators (In session): VWAP ±σ, volume profile, PDH/PDL, IB, IVB, liquidation clusters'
        ),
        source: tr(
          'Hyperliquid API: candleSnapshot (świece interwału i dzienne), taśma WS trades; mapa likwidacji skanera HyperQuant',
          'Hyperliquid API: candleSnapshot (timeframe and daily candles), WS trades tape; the HyperQuant scanner liquidation map'
        ),
        method: tr(
          'VWAP = Σ v·(H+L+C)/3 / Σ v ze świec 1m od 00:00 UTC lub od otwarcia sesji (na świecach dziennych ze świec 5m od poniedziałku), więc ta sama wartość na każdym interwale; dzień sprzed historii świec 1m ze świec wykresu; σ ważone wolumenem; profil widocznego zakresu: świeca z pełnej taśmy po cenach transakcji, pozostałe równomiernie na zakres H–L, value area 70% wokół POC; PDH, PDL i otwarcie dnia ze świec dziennych; IB = zakres pierwszej godziny sesji, rozszerzenia 1,5× i 2×; IVB = zakres pierwszych 30 albo 60 min od otwarcia NY (09:30 czasu nowojorskiego według kalendarza) z zamkniętych świec; klastry = kubełki mapy łączone w przedziały ~0,25% ceny, 3 największe ≥ 1 mln USD po każdej stronie ceny',
          'VWAP = Σ v·(H+L+C)/3 / Σ v from 1m candles from 00:00 UTC or from the session open (on daily candles from 5m candles from Monday), so the same value on every timeframe; a day older than the 1m candle history from the chart candles; volume-weighted σ; visible-range profile: a candle with the full tape at trade prices, others spread evenly over the H–L range, 70% value area around the POC; PDH, PDL and daily open from daily candles; IB = range of the first hour of the session, 1.5× and 2× extensions; IVB = range of the first 30 or 60 min from the NY open (09:30 New York time by the calendar) from closed candles; clusters = map buckets merged into ~0.25% price bands, the 3 largest ≥ USD 1M on each side of the price'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('na żywo (świece) · mapa likwidacji co minutę', 'live (candles) · liquidation map every minute'),
        caveat: tr(
          'Rozkład wolumenu świecy bez taśmy jest przybliżeniem (MODEL). Klastry likwidacji to bieżący stan mapy; jej historię ta sama warstwa (Likwidacje) rysuje jako heatmapę (wiersz niżej). Mapa nieaktualna wg reguł panelu likwidacji jest ukryta.',
          'The volume distribution of a candle without tape is an approximation (MODEL). Liquidation clusters are the current state of the map; the same layer (Liquidations) draws its history as a heatmap (next row). A map that is stale under the liquidation panel rules is hidden.'
        ),
      },
      {
        metric: tr('Duże zlecenia w arkuszu: zjedzone czy zdjęte (W sesji)', 'Large orders in the book: eaten or pulled (In session)'),
        source: tr(
          'Hyperliquid l2Book (bliska agregacja, migawka co ~12 s w zapisie serwera) i taśma transakcji WS trades, na żywo i z historii serwera',
          'Hyperliquid l2Book (near aggregation, a snapshot every ~12 s in the server recording) and the WS trades tape, live and from the server history'
        ),
        method: tr(
          'Duże zlecenie kończy się, gdy poziom przez dwie migawki z rzędu nie mieści jego wartości. Zjedzone: w oknie od ostatniej migawki ze zleceniem do pierwszej bez niego agresorzy przehandlowali przez poziom co najmniej 50% jego wartości; zdjęte: poniżej 10% (przy cenie: do 0,1% od najlepszej ceny swojej strony); 10–50% albo okno bez pełnej taśmy — niejednoznaczne; cena poza 20 widocznymi poziomami — wynik nieznany',
          'A large order ends when the level fails to hold its value for two snapshots in a row. Eaten: between the last snapshot with the order and the first without it, aggressors traded through the level for at least 50% of its value; pulled: under 10% (near the price: within 0.1% of the best price on its side); 10–50% or a window without the full tape — unclear; price beyond the 20 visible levels — unknown'
        ),
        kinds: ['LIVE'],
        refresh: tr('co migawkę arkusza', 'every book snapshot'),
        caveat: tr(
          'Migawki co ~12 s: zlecenie postawione i zdjęte między migawkami nie jest widoczne. Pomiar BTC 28–29.11 (24 h, 610 zakończeń w zasięgu): zjedzone 2,3%, zdjęte przy cenie 4,1%, zdjęte dalej 91,5%. Zdjęcie to nie dowód manipulacji: animatorzy rynku przesuwają kwotowania.',
          'Snapshots every ~12 s: an order placed and pulled between snapshots is not seen. BTC measurement 28–29 Nov (24 h, 610 endings within range): eaten 2.3%, pulled near the price 4.1%, pulled further away 91.5%. A pull is not proof of manipulation: market makers move their quotes.'
        ),
      },
      {
        metric: tr('Likwidacje: historia w czasie, heatmapa (W sesji)', 'Liquidations: history over time, heatmap (In session)'),
        source: tr(
          'Mapy likwidacji skanera HyperQuant (pozycje kont odczytane z Hyperliquid clearinghouseState): migawka co 5 min w gałęzi historii repo danych, najnowsza kolumna z bieżącej mapy',
          'HyperQuant scanner liquidation maps (account positions read from Hyperliquid clearinghouseState): a snapshot every 5 min in the history branch of the data repository, the newest column from the current map'
        ),
        method: tr(
          'Kolumna = migawka mapy: kubełki ceny likwidacji (~0,1% ceny) z nominałem w USD zaokrąglonym do 2 cyfr znaczących, longi i shorty osobno; kolumna trwa do następnej migawki, najwyżej 15 min; kolor w skali logarytmicznej względem widoku (od 75. do 99,5. percentyla nominału kubełków w widocznych kolumnach)',
          'Column = a map snapshot: liquidation-price buckets (~0.1% of the price) with notional in USD rounded to 2 significant figures, longs and shorts separately; a column lasts until the next snapshot, at most 15 min; colour on a logarithmic scale relative to the view (from the 75th to the 99.5th percentile of bucket notional in the visible columns)'
        ),
        kinds: ['LIVE'],
        refresh: tr('co 5 min (historia) · co minutę (bieżąca kolumna)', 'every 5 min (history) · every minute (current column)'),
        caveat: tr(
          'Tylko konta odczytane przez skaner (pokrycie ok. 40–50% otwartych pozycji) i tylko mapy, które przeszły progi pokrycia i świeżości; bez mapy kolumny nie ma. Historia od 29.11.2026, okno 7 dni. Wiek skupiska przy etykiecie klastra: od kiedy pasmo ±0,25% mieściło bez przerwy połowę jego nominału; pomiar 29–30.11: mediana ETH 7,5 h, BTC 4,2 h, HYPE 55 min, ZEC 35 min, NEAR 5 min. Z 311 zniknięć skupisk ≥ 10 mln USD cena dotknęła 1 — reszta przesunęła się albo zniknęła wcześniej.',
          'Only accounts read by the scanner (about 40–50% of open interest) and only maps that passed the coverage and freshness thresholds; with no map there is no column. History since 29 Nov 2026, a 7-day window. Cluster age next to a cluster label: how long the ±0.25% band held half of its notional without a break; measured 29–30 Nov: median ETH 7.5 h, BTC 4.2 h, HYPE 55 min, ZEC 35 min, NEAR 5 min. Of 311 disappearances of clusters ≥ USD 10M the price touched 1 — the rest moved or vanished first.'
        ),
      },
      {
        metric: tr(
          'Struktura i płynność (SMC+HL, W sesji): swingi HH, HL, LH, LL, BOS i CHoCH, sweepy, FVG z CE, EQH i EQL, premium i discount',
          'Structure & Liquidity (SMC+HL, In session): HH, HL, LH, LL swings, BOS and CHoCH, sweeps, FVG with CE, EQH and EQL, premium and discount'
        ),
        source: tr('Hyperliquid API: candleSnapshot (zamknięte świece interwału wykresu)', 'Hyperliquid API: candleSnapshot (closed candles of the chart timeframe)'),
        method: tr(
          'Nasze reguły na zamkniętych świecach, ATR(14) Wildera: pivoty dwóch skal (domyślnie 3 i 10 świec, ściśle z lewej, nieściśle z prawej) z filtrem 1 ATR, przełamanie zamknięciem za swingiem (BOS zgodne ze stanem, CHoCH przeciwne), sweep (knot ≥ 0,05 ATR i powrót zamknięciem w ≤ 2 świecach), FVG z 3 świec (≥ 0,1 ATR, wypełnienie i środek luki, 24 h), EQH i EQL (≤ 0,1 ATR, ≥ 5 świec), równowaga 47,5–52,5% zakresu swingowego; każdy element z chwilą „znany od”',
          'Our rules on closed candles, Wilder ATR(14): two-scale pivots (3 and 10 candles by default, strict on the left, non-strict on the right) with a 1 ATR filter, a break as a close beyond a swing (BOS with the state, CHoCH against it), sweep (wick ≥ 0.05 ATR and a close back within ≤ 2 candles), FVG from 3 candles (≥ 0.1 ATR, fill and gap midpoint, 24 h), EQH and EQL (≤ 0.1 ATR, ≥ 5 candles), equilibrium 47.5–52.5% of the swing range; every element with a “known from” time'
        ),
        kinds: ['MODEL'],
        refresh: tr('po każdej zamkniętej świecy', 'after every closed candle'),
        caveat: tr(
          'Eksperymentalny: częstości bazowe z historii (wiersz niżej) prawie nie różnią się od losowych poziomów, więc elementy opisują kształt ceny i niczego nie przewidują.',
          'Experimental: the historical base rates (next row) barely differ from random levels, so the elements describe the price shape and predict nothing.'
        ),
      },
      {
        metric: tr('Taśma 30 s w profilu SMC BTC', '30 s tape in the BTC SMC profile'),
        source: tr('Publiczne wykonania Hyperliquid ze strumienia i archiwum HyperQuant', 'Public Hyperliquid trades from the stream and the HyperQuant archive'),
        method: tr('W każdym przedziale ceny trzy kolejne okna po 10 s pokazują sumy cena × ilość osobno dla agresywnego kupna i sprzedaży. Wszystkie komórki mają jedną skalę względem największej sumy jednej strony.',
          'At each price band, three successive 10 s windows show separate price × size sums for aggressive buys and sells. Every cell shares one scale based on the largest single-side sum.'),
        kinds: ['LIVE', 'SIM'],
        refresh: tr('co sekundę na żywo, według kursora w powtórce', 'once a second live, following the cursor in replay'),
        caveat: tr('Pokrycie okna pochodzi z zapisu połączenia i archiwum. Pusta komórka w pełnym oknie oznacza brak wykonań na poziomie.',
          'Window coverage comes from the connection record and archive. An empty cell in a fully covered window means there were no trades at that level.'),
      },
      {
        metric: tr('Profil SMC BTC: obrót, delta, suma wizyt i zmiana po 30 s',
          'BTC SMC profile: turnover, delta, total for recent visits and the move after 30 s'),
        source: tr('Publiczna taśma i dokładny arkusz Hyperliquid: strumień oraz archiwum HyperQuant',
          'Public Hyperliquid trades and exact order book: stream and HyperQuant archive'),
        method: tr(
          'Obrót to suma cena × ilość z wykonań. Delta odejmuje nominał sprzedaży od kupna. Wizyta to kolejne wykonania w jednym przedziale ceny. Dla przedziału ostatniego wykonania pod wykresem sumujemy delty maksymalnie trzech ostatnich wizyt. Zmiana to średnia ważona nominałem różnica między ceną wykonania a środkiem pierwszej poprawnej migawki dokładnego arkusza od 30 do 35 s później, osobno po kupnie i sprzedaży.',
          'Turnover sums price × size for each trade. Delta subtracts sell from buy notional. A visit is a sequence of consecutive trades in one price band. The strip below the chart sums the deltas of up to three recent visits to the last trade’s band. The move is the notional-weighted change from trade price to the first valid exact book midpoint 30 to 35 s later, separately for buys and sells.'),
        kinds: ['MODEL', 'SIM'],
        refresh: tr('w granicach widoku lub powtórki', 'within the visible range or replay'),
        caveat: tr('Suma może zawierać fragment wizyty na skraju zapisu lub przy luce. Pokrycie zmiany liczone według nominału strony. Przerwa arkusza wyklucza dopasowanie.',
          'The total can include a partial visit at a recording boundary or gap. Move coverage uses each side’s notional. An order book gap prevents a match.'),
      },
      {
        metric: tr(
          'Częstości bazowe SMC+HL (legenda i krzyż nad elementem, W sesji): co działo się po FVG, BOS, CHoCH, sweepach, EQH i EQL wobec losowej kontroli',
          'SMC+HL base rates (legend and crosshair over an element, In session): what followed FVG, BOS, CHoCH, sweeps, EQH and EQL against a random control'
        ),
        source: tr(
          'Świece Binance BTCUSDT perp 5m od 2020 r. (wyższe interwały składane w UTC), kolejność dotknięć w świecy ze świec 1m Binance; plik statyczny w aplikacji',
          'Binance BTCUSDT perp 5m candles since 2020 (higher intervals built in UTC), the order of touches within the candle from Binance 1m candles; a static file in the app'
        ),
        method: tr(
          'Plan miar i kontroli zapisany przed liczeniem. Elementy liczone tym samym kodem co wskaźnik (domyślne parametry) na 5m, 15m, 1h, 4H i 1D; miary w 24 i 72 świecach od chwili, od której element był znany: dotknięcie środka luki (CE) i wypełnienie, dalszy ruch w ATR i powrót za poziom po przełamaniu, ponowne wyjście za poziom po sweepie, zebranie albo przełamanie EQH i EQL. Każde zdarzenie ma losową kontrolę w tej samej odległości (przedział tej samej szerokości, losowy poziom, losowy knot, pojedynczy szczyt), przy BOS na skali swingowej i sweepie dopasowaną do zmienności i pędu. Przedział 95% z bootstrapu klastrowego (2000 losowań); pokazany tylko sprawdzian 2024–2026 poza próbą; przedział obejmujący 0 to „bez wyraźnej różnicy”, n < 100 to „za mało przypadków”. Przypadki niejednoznaczne na 1m wypadają z n.',
          'The plan of measures and controls was written down before computing. Elements computed with the same code as the indicator (default parameters) on 5m, 15m, 1h, 4H and 1D; measures within 24 and 72 candles from the moment the element became known: gap midpoint (CE) touch and fill, further move in ATR and return beyond the level after a break, going beyond the level again after a sweep, sweep or break of EQH and EQL. Every event has a random control at the same distance (a range of the same width, a random level, a random wick, a single high), for swing-scale BOS and sweeps matched for volatility and momentum. 95% interval from a cluster bootstrap (2000 draws); only the out-of-sample check 2024–2026 is shown; an interval containing 0 is “no clear difference”, n < 100 is “too few cases”. Cases ambiguous on 1m drop out of n.'
        ),
        kinds: ['MODEL'],
        refresh: tr('raz, z badania (16.11.2026); nowa wersja tylko z nowym plikiem', 'once, from the study (16 Nov 2026); a new version only with a new file'),
        caveat: tr(
          'Historia BTC z Binance, nie taśma Hyperliquid; pokazywane tylko na wykresie BTC (na innych rynkach „—: policzone tylko dla BTC”). Wynik: elementy prawie nie różnią się od kontroli; po BOS na skali swingowej dalszy ruch ok. 0,3 ATR większy (5m i 15m), po sweepie ok. 2 pp rzadziej ponownie za poziomem, na 1D za mało przypadków. Wiele miar naraz, więc pojedyncza różnica tuż przy zerze może być przypadkiem. Opis przeszłości, nie prognoza.',
          'BTC history from Binance, not the Hyperliquid tape; shown only on the BTC chart (other markets: “—: computed for BTC only”). Result: the elements barely differ from the control; after a swing-scale BOS the further move is about 0.3 ATR larger (5m and 15m), after a sweep about 2 pp less often beyond the level again, too few cases on 1D. Many measures at once, so a single difference right next to zero may be chance. A description of the past, not a forecast.'
        ),
      },
      {
        metric: tr(
          'Pasek „Rama dnia” (W sesji, przy Strefach Effort albo IVB): wartość dziś wobec wczoraj, stan aukcji, status i szerokość IVB',
          'The “Day frame” bar (In session, with the Effort zones or the IVB): today’s value against yesterday’s, auction state, IVB status and width'
        ),
        source: tr(
          'Hyperliquid API: candleSnapshot (świece 5m od wczoraj i 30m z 76 dób); taśma transakcji Hyperliquid (strumień i profile dób rejestratora)',
          'Hyperliquid API: candleSnapshot (5m candles since yesterday and 30m candles over 76 days); the Hyperliquid trade tape (stream and the recorder’s day profiles)'
        ),
        method: tr(
          'VA wczoraj z jednego źródła wartości, jak panel „Najbliższe poziomy”, nagłówek Mapy dnia, poziomy doby P/b i Profile okresów: profil z taśmy przy ≥ 90% wolumenu doby (LIVE), inaczej ze świec 5m (MODEL „przybliżenie ze świec”), 70%, koszyki 5 pb; przyjęcie poza wartością według Daltona z progami HyperQuant (≥ 2 zamknięcia 30m i ≥ 30% wolumenu od otwarcia po tej samej stronie), liczniki od otwarcia sesji Londynu albo NY (poza sesjami od 00:00 UTC), częstość stanu w tej samej minucie od otwarcia w 60 dobach; IVB z okna od otwarcia NY, szerokość w ATR doby z percentylem wobec 20 sesji NY tego samego typu.',
          'Yesterday’s VA from the single value source shared with the “Nearest levels” panel, the Day map header, the P/b day levels and Period profiles: a profile from the tape at ≥ 90% of the day’s volume (LIVE), otherwise from 5m candles (MODEL “approximation from candles”), 70%, 5 bp bins; acceptance outside value after Dalton with HyperQuant thresholds (≥ 2 30m closes and ≥ 30% of the volume since the open on the same side), counters from the London or NY session open (outside the sessions from 00:00 UTC), the state frequency at the same minute after the open over 60 days; IVB from the window after the NY open, width in daily ATR with a percentile against 20 NY sessions of the same type.'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co 5 s', 'every 5 s'),
        caveat: tr(
          'Historia stanów i VA dób w niej ze świec 30m (przybliżenie); przy krótszej historii liczba bez częstości albo percentyla. Rynek bez sesji regularnej NYSE: IVB „—” z powodem.',
          'The state history and the VA of its days come from 30m candles (an approximation); with a shorter history the number has no frequency or percentile. A market without a regular NYSE session: IVB “—” with the reason.'
        ),
      },
      {
        metric: tr(
          'Narzędzia rysowania (W sesji): pomiar, profil zakresu, VWAP zakotwiczony, pozycja',
          'Drawing tools (In session): measure, range profile, anchored VWAP, position'
        ),
        source: tr(
          'Hyperliquid API: candleSnapshot; taśma WS trades nagrywana od otwarcia widoku',
          'Hyperliquid API: candleSnapshot; WS trades tape recorded since the view opened'
        ),
        method: tr(
          'Pomiar: zmiana ceny, liczba świec i czas między punktami, wolumen świec z API, delta agresorów tylko ze świec z taśmą (z udziałem takich świec); profil zakresu jak profil widocznego zakresu; VWAP zakotwiczony = Σ v·(H+L+C)/3 / Σ v od wskazanej świecy z pasmami ±1σ; pozycja: cel, stop, procent od wejścia i stosunek zysku do ryzyka, bez składania zleceń',
          'Measure: price change, number of candles and time between the points, candle volume from the API, aggressor delta only from candles with tape (with the share of such candles); range profile like the visible-range profile; anchored VWAP = Σ v·(H+L+C)/3 / Σ v from the chosen candle with ±1σ bands; position: target, stop, percent from entry and reward-to-risk ratio, no order placement'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'Rysunki zapisują się tylko w tej przeglądarce. Delta pomiaru bez taśmy jest pokazana jako brak, nie jako zero.',
          'Drawings are saved only in this browser. Measure delta without tape is shown as missing, not as zero.'
        ),
      },
      {
        metric: tr(
          'Zderzenia z adresów (W sesji): duże zlecenie, bitwa, seria, ściana, góra lodowa; taśma zleceń; podsumowanie adresu',
          'Address-level clashes (In session): large order, battle, burst, wall, iceberg; order tape; address summary'
        ),
        source: tr(
          'Hyperliquid WS trades (adresy kupującego i sprzedającego, hash transakcji) i dokładny arkusz l2Book, nagrywane od otwarcia widoku',
          'Hyperliquid WS trades (buyer and seller addresses, transaction hash) and the exact l2Book, recorded since the view opened'
        ),
        method: tr(
          'Zlecenie agresora = wypełnienia tego samego biorcy i transakcji; duże od progu (ręczny albo kwantyl 98,5% wartości zleceń z ostatniej godziny zaokrąglony w górę do 1, 2 lub 5 × 10^k, w granicach 25 tys.–5 mln USD); bitwa = duże zlecenie, w którym jeden maker dał co najmniej połowę progu; seria = drobne zlecenia (każde poniżej ¼ progu) co najmniej 4 różnych biorców po jednej stronie w oknie 2 s, razem od progu; ściana = wypełnienia jednego makera na jednej cenie po jednej stronie z przerwami do 30 s, od progu i z co najmniej 3 zleceń agresora; podsumowanie adresu = zlecenia agresora tego biorcy na nagranej taśmie',
          'Aggressor order = fills of the same taker and transaction; large from the threshold (manual, or the 98.5% quantile of order values over the last hour rounded up to 1, 2 or 5 × 10^k, within USD 25k–5M); battle = a large order in which one maker supplied at least half the threshold; burst = small orders (each below ¼ of the threshold) from at least 4 different takers on one side within a 2 s window, together reaching the threshold; wall = fills of one maker at one price on one side with gaps of up to 30 s, from the threshold and from at least 3 aggressor orders; address summary = this taker’s aggressor orders on the recorded tape'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'Tylko od otwarcia strony. Po kliknięciu widać pseudonim konta biorcy, nigdy adres; adres nie jest zapisywany. Ściana obejmuje tylko to, co maker oddał w transakcjach, bez zleceń zdjętych z arkusza. Góra lodowa = ściana, która wchłonęła co najmniej 2 × więcej niż największa wielkość całego poziomu w migawkach dokładnego arkusza (co ok. 5 s) i przyjmowała wypełnienia jeszcze po migawce, która w trakcie pokazywała poziom (jedno przemiecenie przed kolejną migawką się nie liczy): Hyperliquid nie ma ukrytych zleceń, więc to zlecenie odnawiane po wypełnieniach; odnowienie szybsze niż migawka może zawyżyć krotność.',
          'Only since the page opened. A click shows the taker’s account pseudonym, never the address; the address is not stored. A wall covers only what the maker gave up in trades, without orders pulled from the book. Iceberg = a wall that absorbed at least 2 × more than the largest size of the whole level in snapshots of the exact book (every ~5 s) and kept taking fills after a snapshot that showed the level in the meantime (a single sweep before the next snapshot does not count): Hyperliquid has no hidden orders, so this is an order replenished after fills; replenishment faster than the snapshot can overstate the multiple.'
        ),
      },
      {
        metric: tr('Duże zlecenia w arkuszu (W sesji)', 'Large resting orders in the book (In session)'),
        source: tr(
          'Hyperliquid WS l2Book w bliskiej agregacji (20 poziomów na stronę: cena, wielkość, liczba zleceń), nagrywany od otwarcia widoku',
          'Hyperliquid WS l2Book at near aggregation (20 levels per side: price, size, order count), recorded since the view opened'
        ),
        method: tr(
          'Poziom, na którym średnie zlecenie (wielkość × cena / liczba zleceń) jest w 1% największych średnich zleceń poziomów z ostatnich 30 min tego rynku (próg względny, bo stały próg w USD nie przenosi się między rynkami), nie niżej niż ¼ progu dużego zlecenia agresora; trwa, dopóki poziom mieści ¾ wartości tego zlecenia i nie traci tyle między migawkami (dołączenie drobnych zleceń nie kończy linii), a cena poza 20 widocznymi poziomami — do minuty bez przedłużania linii. Podpis po 30 s w arkuszu: liczba zleceń × średnia wartość zlecenia (największa w czasie trwania)',
          'A level where the average order (size × price / order count) is in the top 1% of average level orders over the last 30 min of this market (a relative threshold, because a fixed USD threshold does not carry over between markets), no lower than ¼ of the large aggressor order threshold; it lasts while the level holds ¾ of that order’s value and does not lose that much between snapshots (small orders joining do not end the line), and with price beyond the 20 visible levels — up to a minute without extending the line. Label after 30 s in the book: order count × average order value (the largest during its life)'
        ),
        kinds: ['LIVE'],
        refresh: tr('co migawkę arkusza (ok. 5 s)', 'every book snapshot (~5 s)'),
        caveat: tr(
          'Liczba zleceń jest na poziomie agregacji (kubełek kilku ticków), więc duże zlecenie może dzielić poziom z drobnymi. Migawka co kilka sekund: krótsze zlecenia mogą nie zostać zauważone, a koniec linii nie mówi, czy zlecenie wypełniono, czy zdjęto.',
          'The order count is per aggregation level (a bucket of several ticks), so a large order can share a level with small ones. A snapshot every few seconds: shorter-lived orders may go unnoticed, and the end of a line does not tell whether the order was filled or pulled.'
        ),
      },
      {
        metric: tr(
          'Historia ostatniej doby (W sesji): taśma, zlecenia agresora, serie, ściany, ΔOI i arkusz sprzed otwarcia strony',
          'Last 24 hours of history (In session): tape, aggressor orders, bursts, walls, ΔOI and the book from before the page opened'
        ),
        source: tr(
          'Rejestrator skanera na serwerze: Hyperliquid WS trades, activeAssetCtx i l2Book (agregacja bliska i daleka jak na stronie) dla BTC, ETH, SOL i HYPE; gałąź history publicznego repo danych',
          'The scanner’s recorder on the server: Hyperliquid WS trades, activeAssetCtx and l2Book (near and far aggregation as on the page) for BTC, ETH, SOL and HYPE; the history branch of the public data repository'
        ),
        method: tr(
          'Części 5-minutowe bieżącej godziny i pliki godzinowe (JSON w gzip) z odcinkami ciągłego nagrania; biorca, maker i zlecenie agresora jako numery zamiast adresów i hashy, ważne w obrębie doby UTC w nowszych plikach (numeracja dobowa), a w starszych plikach — w obrębie godziny. Strona wczytuje pliki od lewej krawędzi widoku (taśma do doby, arkusz do 12 h), co 2 min dociąga brakujące części i przerwy połączenia, a taśma odrzuca duplikaty po tid',
          '5-minute parts of the current hour and hourly files (gzipped JSON) with spans of continuous recording; taker, maker and aggressor order as numbers instead of addresses and hashes, valid within a UTC day in newer files (daily numbering) and within the hour in older files. The page loads files from the left edge of the view (tape up to a day, book up to 12 h), fetches missing parts and connection gaps every 2 min, and the tape drops duplicates by tid'
        ),
        kinds: ['LIVE'],
        refresh: tr('część co 5 min (publikacja ok. 1–2 min po jej końcu)', 'a part every 5 min (published ~1–2 min after it ends)'),
        caveat: tr(
          'Z zapisu serwera nie ma adresów (podsumowanie portfela tylko dla zleceń od otwarcia strony) ani gór lodowych (rejestrator nie nagrywa dokładnego arkusza). Numery to nie anonimizacja: wiersz ma tid, a publiczny strumień Hyperliquid podaje przy tid adresy, więc każdą transakcję z pliku da się dopasować do jej kont — pliki tylko nie przedrukowują adresów. Przerwa w nagraniu serwera jest jawną luką. Ostatnie minuty przed otwarciem strony dochodzą z kilkuminutowym opóźnieniem.',
          'The server record has no addresses (wallet summary only for orders since the page opened) and no icebergs (the recorder does not record the exact book). The numbers are not anonymisation: each row has a tid, and the public Hyperliquid stream gives addresses with the tid, so any trade in a file can be matched to its accounts — the files just do not reprint addresses. A gap in the server recording is an explicit gap. The last minutes before the page opened arrive with a delay of a few minutes.'
        ),
      },
      {
        metric: tr(
          'Wieloryby (W sesji): pozycje i duże zlecenia oczekujące największych kont',
          'Whales (In session): positions and large resting orders of the largest accounts'
        ),
        source: tr(
          'Hyperliquid API: clearinghouseState i frontendOpenOrders kont z publicznego rankingu (największe wartości kont) i dużych pozycji BTC z taśmy, odczytywane przez skaner',
          'Hyperliquid API: clearinghouseState and frontendOpenOrders of accounts from the public leaderboard (largest account values) and large BTC positions from the tape, read by the scanner'
        ),
        method: tr(
          'Pozycje od 1 mln USD (BTC), 500 tys. (ETH), 250 tys. (SOL, HYPE): cena wejścia, wartość po cenie mark, dźwignia, cena likwidacji; zlecenia od 250 tys. (BTC), 150 tys. (ETH), 50 tys. (SOL, HYPE), także stop i take profit po cenie wyzwolenia; na wykresie 4 największe pozycje i 6 zleceń w widoku. Konto ma pseudonim ważny jedną dobę UTC (skrót adresu z sekretem serwera), więc pozycję da się połączyć z jej zleceniami. Dla prywatności wartości mają 2 cyfry znaczące, ceny wejścia i likwidacji leżą na siatce ~0,25% ceny, ceny zleceń ~0,05%, a dźwignia jest całkowita',
          'Positions from USD 1M (BTC), 500k (ETH), 250k (SOL, HYPE): entry price, value at the mark price, leverage, liquidation price; orders from 250k (BTC), 150k (ETH), 50k (SOL, HYPE), including stops and take-profits at the trigger price; the chart shows the 4 largest positions and 6 orders in view. Each account has a pseudonym valid for one UTC day (a hash of the address with a server secret), so a position can be linked to its orders. For privacy, values have 2 significant digits, entry and liquidation prices sit on a ~0.25% price grid, order prices on ~0.05%, and leverage is a whole number'
        ),
        kinds: ['LIVE'],
        refresh: tr('pozycje i zlecenia co ok. 5 min', 'positions and orders every ~5 min'),
        caveat: tr(
          'Tylko konta, które skaner obserwuje (ranking i duże pozycje BTC), więc to nie wszyscy duzi gracze. Odczyt sprzed kilku minut: zlecenie mogło zostać zdjęte. Plik starszy niż 20 min jest ukryty.',
          'Only accounts the scanner tracks (leaderboard and large BTC positions), so not all large players. The reading is a few minutes old: an order may have been pulled. A file older than 20 min is hidden.'
        ),
      },
      {
        metric: tr(
          'Tablica liczb (W sesji): wolumen, delta, delta %, max i min delty, transakcje, tempo taśmy, ΔOI, finansowanie',
          'Numbers table (In session): volume, delta, delta %, delta max and min, trades, tape pace, ΔOI, funding'
        ),
        source: tr(
          'Hyperliquid API: candleSnapshot, fundingHistory; WS trades i activeAssetCtx nagrywane od otwarcia widoku',
          'Hyperliquid API: candleSnapshot, fundingHistory; WS trades and activeAssetCtx recorded since the view opened'
        ),
        method: tr(
          'Wolumen ze świec API; delta, jej ekstrema, transakcje i tempo (transakcje na sekundę świecy) z taśmy; ΔOI = otwarte pozycje na końcu świecy − na początku (ostatnie próbki activeAssetCtx nie późniejsze niż te chwile); finansowanie = średnia stawek godzin świecy z historii API w % na 8 h (stawka godzinowa × 8), bieżąca godzina — stawka prognozowana',
          'Volume from API candles; delta, its extremes, trades and pace (trades per second of the candle) from the tape; ΔOI = open interest at the candle end − at its start (the last activeAssetCtx samples no later than those moments); funding = mean of the candle’s hourly rates from the API history in % per 8 h (hourly rate × 8), current hour — the predicted rate'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'Delta, transakcje, tempo i ΔOI tylko dla świec nagranych od otwarcia strony; brak danych to „—”, nie zero.',
          'Delta, trades, pace and ΔOI only for candles recorded since the page opened; missing data is “—”, not zero.'
        ),
      },
      {
        metric: tr(
          'Kto handluje (Tablica liczb, W sesji): delta dużych graczy i reszty, udział dużych w wartości wejść',
          'Who is trading (Numbers table, In session): delta of large players and the rest, large players’ share of entry value'
        ),
        source: tr(
          'Hyperliquid: WS trades (adres biorcy przy każdej transakcji) nagrywane od otwarcia widoku i historia taśmy ostatniej doby z repo danych (konta jako numery: w obrębie doby UTC w nowszych plikach z numeracją dobową, a w starszych plikach — w obrębie godziny)',
          'Hyperliquid: WS trades (taker address on every trade) recorded since the view opened and the last 24 h of tape history from the data repository (accounts as numbers: within a UTC day in newer files with daily numbering and within the hour in older files)'
        ),
        method: tr(
          'Wypełnienia składane w zlecenia agresora; wartość wejść każdego konta biorcy sumowana w 60 minutach do zamknięcia świecy (świeca dłuższa niż godzina — w każdej jej godzinie UTC). Konto, które w tym oknie weszło za co najmniej 1 mln USD (BTC), 500 tys. (ETH) albo 250 tys. (SOL, HYPE), jest w świecy dużym graczem — także gdy tnie zlecenie na wiele małych. Okno nie sięga za zamknięcie świecy, więc zamknięta świeca się nie zmienia. Delta dużych i reszty = kupno − sprzedaż ich zleceń w świecy (jednostki rynku); udział dużych = ich wartość wejść / wartość wszystkich wejść świecy. Pokazujemy tylko sumy, bez kont',
          'Fills assembled into aggressor orders; the entry value of each taker account summed over the 60 minutes up to the candle close (a candle longer than an hour — in each of its UTC hours). An account that entered for at least USD 1M (BTC), 500k (ETH) or 250k (SOL, HYPE) in that window is a large player in the candle — also when it splits an order into many small ones. The window never reaches past the candle close, so a closed candle does not change. Delta of large players and the rest = buys − sells of their orders in the candle (market units); large players’ share = their entry value / the value of all entries in the candle. Only sums are shown, never accounts'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'W bieżącej świecy konto staje się dużym graczem dopiero po przekroczeniu progu, a wtedy jego wcześniejsze wejścia z tej świecy też przechodzą do dużych. Okno przez chwilę otwarcia strony liczy wejścia konta sprzed otwarcia (historia) i po nim (na żywo) osobno, podobnie okno przez przełom doby UTC (w starszych plikach — godziny), więc dużych może wyjść mniej. Zapis taśmy w przeglądarce nie ma kont, więc świece tylko z niego są bez wartości („—”).',
          'In the current candle an account becomes a large player only after crossing the threshold, and then its earlier entries from that candle also move to the large players. A window across the moment the page opened counts an account’s entries before the opening (history) and after it (live) separately, and so does a window across the turn of the UTC day (in older files, of the hour), so fewer large players may come out. The tape stored in the browser has no accounts, so candles only from it have no value (“—”).'
        ),
      },
      {
        metric: tr('Stan rynku (zdanie nad wykresem, W sesji)', 'Market state (sentence above the chart, In session)'),
        source: tr(
          'Te same dane co wykres: świece i taśma Hyperliquid, VWAP dnia, otwarte pozycje (activeAssetCtx), Kto handluje, bliski arkusz l2Book; Binance i Bybit tylko, gdy wykres już je pobiera',
          'The same data as the chart: Hyperliquid candles and tape, daily VWAP, open interest (activeAssetCtx), Who is trading, near l2Book; Binance and Bybit only when the chart already fetches them'
        ),
        method: tr(
          'Stałe reguły na ostatnich 10 świecach wykresu, przeliczane co 5 s: cena względem VWAP dnia w σ (do 0,5σ „przy”, do 2σ „nad/pod”, dalej „daleko”); kierunek CVD z delty okna (poniżej 5% wolumenu z taśmy — bez kierunku) i czas od początku ciągu świec z deltą w tę stronę; Binance i Bybit — znak ich delty w tych samych świecach z taśmy Hyperliquid (giełda bez delty w którejś z nich, np. Bybit tuż po otwarciu strony, jest pominięta); zmiana otwartych pozycji od początku okna (poniżej 0,1% — bez zmiany); strona dużych graczy i reszty z delty × cena / wartość wejść grupy (poniżej 10% — bez przewagi); arkusz — udział bidów w bliskim arkuszu (od 60% po jednej stronie — przewaga). „Skąd?” pokazuje liczby każdego faktu',
          'Fixed rules on the last 10 chart candles, recomputed every 5 s: price vs daily VWAP in σ (up to 0.5σ “at”, up to 2σ “above/below”, beyond that “far”); CVD direction from the window delta (below 5% of tape volume — no direction) and the time since the start of the run of candles with delta that way; Binance and Bybit — the sign of their delta in the same candles with Hyperliquid tape (an exchange without delta in any of them, e.g. Bybit right after the page opens, is left out); open-interest change since the window start (below 0.1% — no change); the side of large players and the rest from delta × price / the group’s entry value (below 10% — no edge); book — bid share of the near book (from 60% on one side — an edge). “Why?” shows the numbers behind each fact'
        ),
        kinds: ['LIVE'],
        refresh: tr('co 5 s', 'every 5 s'),
        caveat: tr(
          'Opis bieżącego stanu, nie rekomendacja ani prognoza. Fakt bez danych (np. przed nagraniem taśmy) jest pominięty, a nie zgadywany.',
          'A description of the current state, not a recommendation or forecast. A fact without data (e.g. before the tape is recorded) is left out, not guessed.'
        ),
      },
      {
        metric: tr('Powtórka nagranej doby (W sesji)', 'Replay of the recorded day (In session)'),
        source: tr(
          'Gałąź history publicznego repo danych (ten sam zapis rejestratora co historia ostatniej doby) albo kopia jej plików przy lekcjach; świece z API Hyperliquid (candleSnapshot) do końca nagrania, a tam, gdzie API ich już nie ma, z taśmy nagrania',
          'The history branch of the public data repository (the same recorder output as the last-24-hours history) or a copy of its files next to the lessons; candles from the Hyperliquid API (candleSnapshot) up to the end of the recording, and from the recorded tape where the API no longer has them'
        ),
        method: tr(
          'Pliki godzin (a bez pliku godzinowego jej części 5-minutowe) z zakresu linku, najwyżej doba, sklejone w jedną taśmę, migawki arkusza i otwarte pozycje. Wykres dostaje je po kolei do chwili odtwarzania (1×, 5×, 15× albo 60× czasu rzeczywistego) i liczy wszystko tak jak na żywo; świece po tej chwili są ukryte, a bieżąca świeca jest złożona z taśmy do tej chwili. Przewinięcie wstecz buduje wykres od nowa od początku nagrania. API trzyma ok. 5000 świec na interwał (1m — ok. 3,5 dnia), więc w starszym nagraniu brakującą świecę składamy z transakcji taśmy (otwarcie, maksimum, minimum, zamknięcie, wolumen).',
          'Hour files (or, without an hour file, its 5-minute parts) from the link range, at most one day, joined into one tape, book snapshots and open interest. The chart receives them in order up to the playback moment (1×, 5×, 15× or 60× real time) and computes everything as it does live; candles after that moment are hidden and the current candle is built from the tape up to that moment. Seeking backwards rebuilds the chart from the start of the recording. The API keeps about 5000 candles per interval (1m: about 3.5 days), so in an older recording a missing candle is built from the tape trades (open, high, low, close, volume).'
        ),
        kinds: ['LIVE'],
        refresh: tr('nagranie z przeszłości (bez odświeżania)', 'a past recording (no refresh)'),
        caveat: tr(
          'Bez Binance i Bybit, wielorybów, mapy likwidacji i alertów (to stan na teraz, nie z nagrania). Jak w historii ostatniej doby: bez adresów i gór lodowych. Przerwa w nagraniu serwera jest jawną luką w taśmie.',
          'Without Binance and Bybit, whales, the liquidation map and alerts (those are the current state, not part of the recording). As in the last-24-hours history: no addresses and no icebergs. A gap in the server recording is an explicit gap in the tape.'
        ),
      },
      {
        metric: tr('Strefy nierównowagi i niedokończone aukcje (W sesji)', 'Imbalance zones and unfinished auctions (In session)'),
        source: tr('Taśma WS trades nagrywana od otwarcia widoku', 'WS trades tape recorded since the view opened'),
        method: tr(
          'Siatka stała dla wszystkich świec: wysokość wiersza z ustawień albo 1/12 mediany zakresu ostatnich świec z taśmą (1, 2 lub 5 × 10^k USD). Strefa = co najmniej N kolejnych wierszy z nierównowagą diagonalną po jednej stronie; kończy się na świecy, która przechodzi przez strefę (dołek poniżej wsparcia, szczyt powyżej oporu). Niedokończona aukcja = skrajny wiersz zamkniętej, w całości nagranej świecy z kupnem i sprzedażą agresorów; kończy się na świecy, która wraca do tej ceny',
          'A fixed grid for all candles: row height from the settings or 1/12 of the median range of recent candles with tape (1, 2 or 5 × 10^k USD). Zone = at least N consecutive rows with diagonal imbalance on one side; it ends at the candle that trades through the zone (a low below support, a high above resistance). Unfinished auction = the extreme row of a closed, fully recorded candle with both aggressor buys and sells; it ends at the candle that returns to that price'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'Kontekst, nie rekomendacja: strefy i aukcje nie mają potwierdzonej skuteczności prognostycznej.',
          'Context, not a recommendation: zones and auctions have no confirmed predictive power.'
        ),
      },
      {
        metric: tr('Rynki, alerty cenowe i link do widoku (W sesji)', 'Markets, price alerts and view link (In session)'),
        source: tr(
          'Hyperliquid WS i API dla rynków z rejestru markets.json skanera (reguła reg-v1: 20 największych według średnich otwartych pozycji z 7 dni, razem z HIP-3; bez pliku BTC, ETH, SOL i HYPE; każdy rynek osobnym połączeniem); alerty w pamięci przeglądarki',
          'Hyperliquid WS and API for the markets in the scanner’s markets.json registry (rule reg-v1: the 20 largest by 7-day average open interest, HIP-3 included; without the file BTC, ETH, SOL and HYPE; a separate connection per market); alerts in browser storage'
        ),
        method: tr(
          'Tick ceny = 5 cyfr znaczących ceny, najwyżej 1 (cena całkowita zawsze dozwolona) i nie mniej niż 10^−(6 − szDecimals) rynku z rejestru; arkusz bliski w kroku najbliższym 2 pb ceny, daleki w 10 × większym; alert = jednorazowy poziom z kierunkiem wg położenia względem ceny przy ustawianiu, sprawdzany co sekundę na cenie bieżącej świecy rynku; link = rynek, interwał i rodzaj wykresu w adresie strony (rynek HIP-3 z giełdą: m=xyz:NVDA; rynek spoza rejestru otwiera BTC)',
          'Price tick = 5 significant digits of the price, at most 1 (an integer price is always allowed) and no less than 10^−(6 − szDecimals) of the market from the registry; near book in the step closest to 2 bp of the price, far book in a 10 × larger one; alert = a one-off level with a direction from its position relative to the price when set, checked every second against the price of the market’s current candle; link = market, timeframe and chart type in the page address (a HIP-3 market with its exchange: m=xyz:NVDA; a market outside the registry opens BTC)'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo · alerty co 1 s', 'live · alerts every 1 s'),
        caveat: tr(
          'Alerty działają tylko przy otwartej stronie i zapisują się tylko w tej przeglądarce. Klastry likwidacji tylko na rynkach z pełnym skanerem w rejestrze (dziś BTC). Taśma każdego rynku nagrywana od otwarcia strony.',
          'Alerts work only while the page is open and are saved only in this browser. Liquidation clusters only on markets with the full scanner in the registry (today BTC). Each market’s tape is recorded since the page opened.'
        ),
      },
      {
        metric: tr('Profil doby: wolumen, agresja, czas TPO (W sesji)', 'Day profile: volume, aggression, TPO time (In session)'),
        source: tr(
          'Świece Hyperliquid (API i WS) interwału wykresu do 30m; taśma transakcji (strumień na żywo i zapis serwera z ostatniej doby); profile zamkniętych dób z rejestratora serwera (7 dób); otwarte pozycje z kanału activeAssetCtx (odczyt na koniec każdej minuty)',
          'Hyperliquid candles (API and WS) at chart timeframes up to 30m; the trade tape (live stream and the server recording of the last day); closed-day profiles from the server recorder (7 days); open interest from the activeAssetCtx channel (reading at the end of every minute)'
        ),
        method: tr(
          'Wolumen wiersza ceny: transakcje z taśmy dokładnie na swoich cenach, z podziałem na agresywne kupno i sprzedaż; wolumen świecy z API poza taśmą (świece sprzed nagrania, luki) rozłożony równo na jej zakres H–L, bez podziału na strony. Kolor wiersza: |kupno − sprzedaż| / (kupno + sprzedaż) z taśmy, progi 10, 20, 35 i 55%; poniżej 10% albo w wierszu, w którym taśma ma mniej niż połowę wolumenu, szary. Czas: doba UTC dzielona na 48 okresów po 30 min, okres = H i L jego świec, wiersz liczy okresy, które go dotknęły; obrys czasu ma to samo pole co wolumen doby. POC = wiersz z największym wolumenem, value area = 70% wolumenu od POC w stronę większego sąsiada, zakres pierwszej godziny = dwa pierwsze okresy, pojedynczy wydruk = wiersz z jednym okresem wewnątrz profilu, ogon = co najmniej dwa takie wiersze na skraju; nagi POC = POC zamkniętej doby, którego cena potem nie dotknęła; delta doby = kupno − sprzedaż z taśmy z udziałem taśmy w wolumenie doby. Doba zamknięta z profilem serwera: kupno i sprzedaż na cenach z pliku profilu (cała nagrana doba), reszta wolumenu świecy z wolumenu minut pliku. Kolor pozycji (opcja): zmiana OI minuty dzielona na ceny w proporcji do wolumenu minuty na każdej z nich, w czterech częściach według znaku zmiany OI i strony z przewagą agresji w minucie; wiersz: OI netto = rosnące − malejące, pełny słupek przy netto dodatnim (nowe longi, gdy przeważa część przy kupnie, nowe shorty — przy sprzedaży), obrys przy ujemnym (zamykanie shortów, zamykanie longów), odcień z |OI netto| / wolumen taśmy wiersza, progi 7, 14, 25 i 40% (kwartyle i 90. centyl na taśmie BTC z 7 dób); szary poniżej 7%, bez taśmy albo gdy mniej niż połowa taśmy doby ma odczyt OI. Wysokość wiersza z zakresu ceny na ekranie',
          'Volume of a price row: tape trades exactly at their prices, split into aggressive buying and selling; candle volume from the API outside the tape (candles before the recording, gaps) spread evenly across its H–L range, without sides. Row colour: |buy − sell| / (buy + sell) from the tape, thresholds 10, 20, 35 and 55%; below 10%, or in a row where the tape holds less than half of the volume, grey. Time: the UTC day split into 48 periods of 30 min, period = H and L of its candles, a row counts the periods that touched it; the time outline has the same area as the day volume. POC = the row with the most volume, value area = 70% of volume from the POC towards the larger neighbour, first-hour range = the first two periods, single print = a row with one period inside the profile, tail = at least two such rows at the edge; naked POC = POC of a closed day that price has not touched since; day delta = buy − sell from the tape with the tape share of the day volume. A closed day with a server profile: buy and sell at prices from the profile file (the whole recorded day), the rest of candle volume from the per-minute volume of the file. Positions colour (option): the minute OI change split across prices in proportion to the volume of the minute at each, in four parts by the sign of the OI change and the side leading the aggression in the minute; a row: net OI = rising − falling, a solid bar for positive net (new longs when the part on buying leads, new shorts on selling), an outline for negative (shorts closing, longs closing), shade from |net OI| / the tape volume of the row, thresholds 7, 14, 25 and 40% (quartiles and the 90th percentile on 7 days of BTC tape); grey below 7%, without tape or when less than half of the day tape has an OI reading. Row height from the price range on screen'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'Kontekst aukcji, nie rekomendacja. Profil zależy od wysokości wiersza, więc POC i value area mogą się nieznacznie przesuwać przy zmianie zbliżenia. Doby starsze niż okno nagrania (7 dób) nie mają taśmy: wolumen bez stron i rozłożony równo w świecach, więc dokładny kształt i kolor tylko tam, gdzie była taśma. Kolor pozycji jest umowny: w każdej transakcji są dwie strony, a agresor mówi tylko, kto pchał cenę; OI jest minutowe, więc w obrębie minuty cena dostaje część zmiany według wolumenu, nie według pojedynczych transakcji (zmiana OI minuty zgadza się w czasie z jej taśmą: korelacja |zmiana OI| z wolumenem 0,74 w tej samej minucie, 0,25 minutę obok). Hyperliquid liczy OI obu stron, więc zmiana w minucie sięga dwukrotności wolumenu. Na wierszach z dużym obrotem netto to zwykle mała różnica dużych przepływów w obie strony.',
          'Auction context, not a recommendation. The profile depends on row height, so the POC and value area can shift slightly when zooming. Days older than the recording window (7 days) have no tape: volume without sides, spread evenly within candles, so the exact shape and colour only where the tape was. The positions colour is a convention: every trade has two sides and the aggressor only says who pushed the price; OI is per minute, so within a minute a price gets its share of the change by volume, not by individual trades (the minute OI change lines up in time with its tape: correlation of |OI change| with volume 0.74 in the same minute, 0.25 one minute off). Hyperliquid counts OI on both sides, so a minute change reaches twice the volume. On rows with heavy turnover the net is usually a small difference of large flows both ways.'
        ),
      },
      {
        metric: tr('Karta uczciwości szablonu (W sesji)', 'Template honesty card (In session)'),
        source: tr(
          'Hyperliquid API: candleSnapshot rynku wykresu, ok. 5000 ostatnich świec 30m (Market Profile, Otwarcie sesji) albo interwału karty (Ściśnięcie)',
          'Hyperliquid API: candleSnapshot of the chart market, about the last 5000 candles of 30m (Market Profile, Session open) or of the tab timeframe (Squeeze)'
        ),
        method: tr(
          'Market Profile: TPO doby UTC z okresów 30 min, value area 70% liter (wiersz = najmniejszy krok drabiny ticków ≥ 0,04% ceny); otwarcie doby poza VA poprzedniej doby, potem dwa kolejne zamknięcia okresów w tej VA, i czy cena doszła do drugiej krawędzi VA przed 00:00 UTC, licząc od okresu po potwierdzeniu. Otwarcie sesji: IB = pierwsza godzina od 9:30 czasu NY w dni robocze; reszta sesji do 00:00 UTC poza IB tylko w górę, tylko w dół, w obie strony albo wcale; mediana większego wyjścia w zakresach IB. Ściśnięcie: BB(20, 2) w całości w KC(20, 1,5, ATR 10), wzory jak wskaźniki; wyjście = pierwsza świeca poza ściśnięciem, zakres 8 kolejnych świec / zamknięcie wobec mediany tego zakresu po każdej świecy, okna po wyjściach bez nakładania. Odsetek z 95% przedziałem Wilsona; tylko pełne doby i sesje bez luk, bez bieżącej świecy',
          'Market Profile: UTC-day TPO from 30 min periods, 70% value area of letters (row = the smallest tick-ladder step ≥ 0.04% of price); the day opens outside the previous day’s VA, then two consecutive period closes in that VA, and whether price reached the other VA edge before 00:00 UTC, counted from the period after the confirmation. Session open: IB = the first hour from 9:30 NY time on weekdays; the rest of the session until 00:00 UTC outside the IB only up, only down, both ways or not at all; median of the larger exit in IB ranges. Squeeze: BB(20, 2) fully inside KC(20, 1.5, ATR 10), formulas as the indicators; release = the first candle out of the squeeze, range of the next 8 candles / close against the median of that range after every candle, windows after releases without overlap. Rate with the 95% Wilson interval; only full days and sessions without gaps, no current candle'
        ),
        kinds: ['LIVE'],
        refresh: tr('raz na rynek, interwał i dobę UTC', 'once per market, timeframe and UTC day'),
        caveat: tr(
          'Opis historii, nie test strategii: bez kosztów, wykonania i kierunku. Około 100 dób to mała próba; poniżej 20 przypadków karta nie podaje odsetka. Przedział zakłada niezależne przypadki.',
          'A description of history, not a strategy test: no costs, execution or direction. About 100 days is a small sample; below 20 cases the card gives no percentage. The interval assumes independent cases.'
        ),
      },
      {
        metric: tr('Pasek pokrycia danych (W sesji)', 'Data coverage strip (In session)'),
        source: tr(
          'Pamięć wykresu w przeglądarce: odcinki nagrania taśmy (strumień na żywo i zapis serwera), taśmy z kontami i ze znacznikiem hasha zerowego, chwile migawek arkusza i odczytów OI',
          'The chart memory in the browser: spans of the tape recording (live stream and server recording), of the tape with accounts and with the zero-hash mark, times of book snapshots and OI readings'
        ),
        method: tr(
          'Źródła potrzebne włączonym warstwom, panelom i widocznym wskaźnikom; odcinki taśmy wprost z nagrania, odcinki arkusza i OI z chwil próbek, z luką po przerwie dłuższej niż 12 s (arkusz) i 3 min (OI); na telefonie przy kilku źródłach ich część wspólna',
          'Sources needed by the enabled layers, panes and visible indicators; tape spans straight from the recording, book and OI spans from the sample times, with a gap after a pause longer than 12 s (book) and 3 min (OI); on a phone with several sources their intersection'
        ),
        kinds: ['LIVE'],
        refresh: tr('najwyżej raz na sekundę', 'at most once per second'),
        caveat: tr(
          'Pokazuje, czy dane są, a nie ich jakość. Brak danych w odcinku to brak wartości wskaźnika, a nie zero.',
          'Shows whether data is there, not its quality. No data in a span means no indicator value, not zero.'
        ),
      },
      {
        metric: tr('DOM i taśma: drabina, mapa 15 min, los ścian, taśma z pamięcią', 'DOM & tape: ladder, 15 min map, wall fates, tape with memory'),
        source: tr(
          'Hyperliquid WS l2Book (krok 1, 10 i 100 USD, po 20 poziomów na stronę) i trades, z zapisem serwera z ostatniej godziny; whales.json (wieloryby, pseudonimy dnia)',
          'Hyperliquid WS l2Book (1, 10 and 100 USD steps, 20 levels per side) and trades, with the server recording of the last hour; whales.json (whales, daily pseudonyms)'
        ),
        method: tr(
          'Drabina: stała siatka od najlepszych cen (środek i spread zawsze z dokładnego arkusza), wielkość i liczba zleceń wprost z arkusza, średnie zlecenie = wartość / liczba (żółte od progu dużego zlecenia w arkuszu z 30 min), obrót z taśmy z 15 min w kubełku poziomu (bid [b, b + krok), ask (a − krok, a]). Mapa: migawka obowiązująca w środku kolumny, kolor do 99. percentyla. Los ściany (poziom od 95. percentyla wartości poziomów z godziny, nie mniej niż 100 tys. USD): w każdej parze migawek ubytek pokryty transakcjami na jej cenie = zjedzona, reszta pokryta netto przyrostem w ±3 poziomach = przesunięta, reszta = zdjęta; koniec poniżej 25% szczytu, werdykt = największa z trzech części. Taśma: zlecenia agresora z wypełnień, plasterki z hashem zerowym jednego konta i strony z przerwą do 75 s sklejone w TWAP, licznik zleceń konta z 15 min, tempo = ostatnia minuta wobec mediany pełnych minut z godziny',
          'Ladder: a fixed grid from the best prices (mid and spread always from the exact book), size and order count straight from the book, average order = value / count (yellow from the large resting order threshold of 30 min), traded value from 15 min of tape in the level bucket (bid [b, b + step), ask (a − step, a]). Map: the snapshot valid at the middle of the column, colour up to the 99th percentile. Wall fate (a level from the 95th percentile of level values over the hour, at least 100k USD): in every pair of snapshots the drop covered by trades at its price = eaten, the rest covered by net growth within ±3 levels = moved, the rest = pulled; the end below 25% of the peak, verdict = the largest of the three parts. Tape: aggressor orders from fills, zero-hash slices of one account and side with gaps up to 75 s glued into a TWAP, an account order count over 15 min, pace = the last minute against the median full minute of the hour'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('arkusz co ok. 5 s · taśma na żywo', 'book about every 5 s · tape live'),
        caveat: tr(
          'Arkusz Hyperliquid to migawki co ok. 5 s, więc zmiany między nimi są niewidoczne, a przypisanie ubytku do transakcji, przesunięcia albo zdjęcia jest przybliżeniem, nie wykrywaniem spoofingu. Pseudonimy kont tylko na tę sesję strony, bez adresów.',
          'The Hyperliquid book is snapshots about every 5 s, so changes between them are invisible, and attributing a drop to trades, a move or a pull is an approximation, not spoofing detection. Account pseudonyms for this page session only, no addresses.'
        ),
      },
      {
        metric: tr('DOM i taśma: dystans zniknięcia ściany, końce ścian na mapie', 'DOM & tape: wall vanishing distance, wall ends on the map'),
        source: tr('Te same migawki Hyperliquid l2Book i werdykty losu ścian z ostatniej godziny', 'The same Hyperliquid l2Book snapshots and wall fate verdicts from the last hour'),
        method: tr(
          'Dystans = liczba poziomów kroku arkusza między ceną ściany a najlepszą ceną jej strony w migawce, w której ściana spadła poniżej 25% szczytu (0, gdy cena przeszła przez ścianę). Przedziały: przy cenie, 1 poziom, 2–4 i 5+ poziomów, w każdym liczba ścian i podział na zjedzone, przesunięte i zdjęte. Przy ścianie stojącej teraz najwyżej 1 poziom od najlepszej ceny drabina podaje, ile ścian zakończonych przy cenie w ostatniej godzinie zjedzono (od 3 takich ścian). Na mapie 15 min ikona werdyktu w chwili końca ściany i w wierszu jej ceny',
          'Distance = the number of book-step levels between the wall price and the best price of its side in the snapshot where the wall fell below 25% of its peak (0 when the price went through the wall). Bins: at the price, 1 level, 2–4 and 5+ levels, each with the wall count split into eaten, moved and pulled. Next to a wall standing now at most 1 level from the best price, the ladder shows how many walls that ended at the price in the last hour were eaten (from 3 such walls). On the 15 min map a verdict icon at the moment the wall ended, in the row of its price'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('arkusz co ok. 5 s', 'book about every 5 s'),
        caveat: tr(
          'Bilans opisuje inne ściany z ostatniej godziny, nie przewiduje losu ściany, która stoi teraz. Pomiar na zapisie z 1.11 (krok 10 USD, 1684 ściany): zjedzono 7, zdjęte znikały w połowie przypadków najwyżej 1,3 pb od ceny.',
          'The tally describes other walls from the last hour and does not forecast the wall standing now. Measured on the 1 Nov recording (10 USD step, 1684 walls): 7 eaten, half of the pulled ones vanished at most 1.3 bp from the price.'
        ),
      },
      {
        metric: tr('DOM i taśma: TWAP-y w drodze', 'DOM & tape: TWAPs en route'),
        source: tr(
          'Hyperliquid WS trades (plasterki z hashem zerowym) i info twapHistory konta, pytane z przeglądarki widza po jednym zapytaniu naraz: samo dla 6 największych kont (telefon 3), reszta po kliknięciu',
          'Hyperliquid WS trades (zero-hash slices) and the account’s info twapHistory, queried from the viewer’s browser one request at a time: automatically for the 6 largest accounts (phone 3), the rest on click'
        ),
        method: tr(
          'Ciąg = plasterki jednego konta i strony w tej samej fazie taktu 30 s (±2,5 s) z 10 min, trwający, gdy ostatni najwyżej 75 s temu. Plan w toku = wpis „activated” bez wpisu końcowego (finished, terminated, stopped, error); dopasowanie po stronie i fazie startu + 1,5 s (pomiar 1.11). Postęp = czas od startu / czas trwania (Hyperliquid wykonuje TWAP równo w czasie), reszta i 15 min po średniej cenie plasterków. Ciągi poniżej 100 USD/min zwinięte w jeden wiersz. Udział TWAP-ów = wartość plasterków z hashem zerowym / wartość całej taśmy z 10 min',
          'Stream = slices of one account and side in the same phase of the 30 s cycle (±2.5 s) over 10 min, running when the last one is at most 75 s old. Running plan = an “activated” entry without a terminal entry (finished, terminated, stopped, error); matched by side and start phase + 1.5 s (measured 1 Nov). Progress = time since start / duration (Hyperliquid executes a TWAP evenly in time), the remainder and 15 min at the average slice price. Streams below 100 USD/min are folded into one row. TWAP share = the value of zero-hash slices / the value of the whole tape over 10 min'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('taśma na żywo · plan raz na konto (ponownie po 3 min, gdy ciąg nie pasuje)', 'tape live · plan once per account (again after 3 min when a stream does not match)'),
        caveat: tr(
          'Plan to zamiar: konto może przerwać TWAP w każdej chwili, a plasterek może się nie wykonać. Bez planu widać tylko tempo z plasterków. Adres konta służy tylko do zapytania i zostaje w pamięci strony; na ekranie pseudonimy jak na taśmie.',
          'A plan is an intention: the account can stop the TWAP at any time and a slice may not execute. Without a plan only the pace from slices is shown. The account address is used only for the query and stays in page memory; the screen shows pseudonyms as on the tape.'
        ),
      },
      {
        metric: tr('DOM i taśma: czoło kolejki', 'DOM & tape: head of the queue'),
        source: tr('Hyperliquid WS bbo (najlepszy bid i ask z wielkością i liczbą zleceń, kilka razy na sekundę) i WS trades; kanał bbo tylko przy otwartym widoku', 'Hyperliquid WS bbo (best bid and ask with size and order count, several times a second) and WS trades; the bbo channel only while the view is open'),
        method: tr(
          'Między kolejnymi aktualizacjami bbo ubytek czoła = wielkość przed minus wielkość po (cała, gdy cena czoła cofnęła się dalej od środka). Zjedzone = transakcje agresora na cenie czoła w tym odstępie (sprzedający dla bidu, kupujący dla asku), anulowane = ubytek ponad transakcje, dolane = transakcje ponad ubytek. Rozliczenie 2 s po aktualizacji (transakcje z tej chwili są już na taśmie); odstęp dłuższy niż 10 s albo zerwane połączenie nie jest rozliczany. „Stoi” = czas od chwili, gdy ta cena stała się najlepsza (najwyżej od otwarcia strony). W drabinie bilans z 5 min',
          'Between consecutive bbo updates the head depletion = size before minus size after (all of it when the head price moved away from the mid). Eaten = aggressor trades at the head price in that gap (sellers for the bid, buyers for the ask), cancelled = depletion beyond trades, added = trades beyond depletion. Settled 2 s after the update (trades from that moment are on the tape); a gap longer than 10 s or a dropped connection is not settled. “Stands” = time since this price became the best (at most since the page opened). The ladder shows the last 5 min'
        ),
        kinds: ['LIVE'],
        refresh: tr('kilka razy na sekundę, od otwarcia widoku', 'several times a second, since the view opened'),
        caveat: tr(
          'Bilans netto między aktualizacjami: zlecenie dołożone i zdjęte w jednym odstępie jest niewidoczne, więc to nie jest wykrywanie spoofingu. Bez historii serwera: liczy się od otwarcia widoku.',
          'Net balance between updates: an order added and removed within one gap is invisible, so this is not spoofing detection. No server history: it counts from when the view opened.'
        ),
      },
      {
        metric: tr('DOM i taśma: kto przyjmuje uderzenia', 'DOM & tape: who absorbs the hits'),
        source: tr('Hyperliquid WS trades (konto makera i biorcy przy każdej transakcji) i zapis serwera z ostatniej godziny', 'Hyperliquid WS trades (maker and taker account of every trade) and the server recording of the last hour'),
        method: tr(
          'Z 15 min: wartość po stronie makera każdego konta osobno dla bidów (przyjmują sprzedaż agresorów) i asków (przyjmują kupno), dla biorców wartość zleceń agresora konta. Udział 3 największych kont w wartości strony; „zwykle” = mediana z 10 okien 15 min kończących się co 5 min w ostatniej godzinie (tylko okna z co najmniej 90% nagrania kont), żółte od 1,25× zwykłego. W powiększeniu 20 największych kont z udziałem reszty i przebieg udziału z godziny',
          'Over 15 min: the maker-side value of each account separately for bids (absorbing aggressor selling) and asks (absorbing buying); for takers the value of the account’s aggressor orders. Share of the 3 largest accounts in the side’s value; “usually” = the median of 10 windows of 15 min ending every 5 min in the last hour (only windows with at least 90% of the account recording), yellow from 1.25× usual. Enlarged: the 20 largest accounts with the rest’s share and the share over the hour'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co 5 s', 'every 5 s'),
        caveat: tr(
          'Na ekranie pseudonimy jak na taśmie, nigdy adresy. W zapisie serwera konto ma numer na dobę UTC w nowszych plikach (numeracja dobowa), a w starszych plikach — na godzinę UTC, więc okno przez przełom doby (w starszych plikach — godziny) może liczyć jedno konto jako dwa (udział zaniżony). Opis, kto daje płynność, bez kierunku ceny.',
          'The screen shows pseudonyms as on the tape, never addresses. In the server recording an account has a number per UTC day in newer files (daily numbering) and per UTC hour in older files, so a window across the turn of the day (in older files, of the hour) can count one account as two (share understated). A description of who provides liquidity, with no price direction.'
        ),
      },
      {
        metric: 'Open interest, funding, mark/oracle',
        source: 'Hyperliquid API: metaAndAssetCtxs',
        method: tr('Wartości wprost z API; basis = (mark − oracle) / oracle', 'Values straight from the API; basis = (mark − oracle) / oracle'),
        kinds: ['LIVE'],
        refresh: '10–15 s',
      },
      {
        metric: tr('Premia HL wobec spotu (wskaźnik, W sesji)', 'HL premium over spot (indicator, In session)'),
        source: tr('Hyperliquid WS activeAssetCtx (premium, markPx, oraclePx) od otwarcia strony', 'Hyperliquid WS activeAssetCtx (premium, markPx, oraclePx) since the page opened'),
        method: tr(
          'Premia = pole premium Hyperliquid w pb, według dokumentacji HL (max(impact_bid − oracle, 0) − max(oracle − impact_ask, 0)) / oracle przy cenach wpływu 20 000 USDC na BTC (6 000 na innych rynkach); pomocniczo (mark − oracle) / oracle; świeca = średnia odczytów ważona czasem (odczyt ważny najwyżej 60 s); pasmo zwykłości p10–p90 z ostatnich zamkniętych świec; zmiana nie większa niż szum odczytu (p90 zmian minutowych w spokojniejszej połowie godzin, nie mniej niż krok ceny) to „bez zmian”',
          'Premium = the Hyperliquid premium field in bp, per the HL documentation (max(impact_bid − oracle, 0) − max(oracle − impact_ask, 0)) / oracle at impact prices for 20,000 USDC on BTC (6,000 on other markets); auxiliary (mark − oracle) / oracle; candle = time-weighted mean of readings (a reading is valid for at most 60 s); usual band p10–p90 from recent closed candles; a change no larger than the read noise (p90 of minute changes in the calmer half of the hours, at least one price step) is “no change”'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo', 'live'),
        caveat: tr(
          'Serwer nagrywa w historii taśmy mark i OI, ale nie premii ani oracle, więc premia jest tylko od otwarcia strony, bez powtórki. Na rynkach HIP-3 oracle to cena instrumentu bazowego od wydawcy rynku, nie spot z giełd; poza notowaniami rynku bazowego świece rynków desku nie mają wartości („—”). Kolejność cen w polu impactPxs nie jest opisana w dokumentacji, więc wskaźnik z niej nie korzysta.',
          'The server records the mark price and OI in the tape history but neither the premium nor the oracle, so the premium exists only since the page opened, with no replay. On HIP-3 markets the oracle is the underlying’s price from the market deployer, not exchange spot; outside the underlying’s trading hours desk market candles have no value (“—”). The order of prices in the impactPxs field is not documented, so the indicator does not use it.'
        ),
      },
      {
        metric: tr('Funding Binance / Bybit', 'Binance / Bybit funding'),
        source: 'Hyperliquid API: predictedFundings',
        method: tr(
          'Przewidywane stawki innych giełd publikowane przez HL (bez łączenia z CEX); APR = stawka·(24/interwał)·365',
          'Predicted rates of other exchanges published by HL (no connection to the CEXs); APR = rate·(24/interval)·365'
        ),
        kinds: ['LIVE'],
        refresh: '60 s',
      },
      {
        card: 'macro',
        metric: tr('Proxy makro (HIP-3)', 'Macro proxies (HIP-3)'),
        source: tr('Hyperliquid HIP-3 (dex xyz): indeksy, złoto, ropa, FX', 'Hyperliquid HIP-3 (xyz dex): indices, gold, oil, FX'),
        method: tr(
          'Ceny mark rynków HIP-3; β i R² do BTC z dopasowanych zwrotów logarytmicznych',
          'Mark prices of HIP-3 markets; β and R² to BTC from aligned log returns'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('60 s · świece 5 min', '60 s · 5-min candles'),
        caveat: tr('Lista rynków HIP-3 rozwiązywana w runtime — rynek może zniknąć.', 'The HIP-3 market list is resolved at runtime — a market can disappear.'),
      },
    ],
  },
  {
    title: tr('Modele liczone z danych', 'Models computed from data'),
    rows: [
      {
        card: 'schrodi',
        metric: tr('Schrödi: duży ruch i kierunek BTC na 1 h (W sesji)', 'Schrödi: BTC big move and direction for 1 h (In session)'),
        source: tr('Świece HL 1m, 5m, 1h, 1d + kalendarz makro desku', 'HL 1m, 5m, 1h, 1d candles + the desk macro calendar'),
        method: tr(
          '22 cechy (ruch, zmienność, aukcja, zegar); średnia regresji logistycznej i 300 drzew LightGBM z public/schrodi/model-v1.json, uczonych na minutówkach BTCUSDT 2022 do 10.2026; walidacja krocząca kwartałami (docs/SCHRODI.md)',
          '22 features (move, volatility, auction, clock); average of a logistic regression and 300 LightGBM trees from public/schrodi/model-v1.json, trained on BTCUSDT 1m candles 2022 to 10.2026; quarterly walk-forward validation (docs/SCHRODI.md)'
        ),
        kinds: ['MODEL'],
        refresh: tr(
          'na żywo: przy każdej zmianie świecy 1m z WebSocket Hyperliquid, najwyżej raz na sekundę (świece 5m kończące się teraz); do dziennika co 15 min',
          'live: on every change of the 1m candle from the Hyperliquid WebSocket, at most once a second (5m candles ending now); to the ledger every 15 min'
        ),
        caveat: tr(
          'Kierunek tylko trochę lepszy niż rzut monetą (AUC 0,54, trafność 53%); po kosztach sam kierunek nie daje przewagi. Wielkość ruchu AUC 0,83.',
          'Direction only slightly better than a coin flip (AUC 0.54, accuracy 53%); after costs direction alone is no edge. Move size AUC 0.83.'
        ),
      },
      {
        metric: tr('Schrödi: dowód przewagi, alarm dryfu, kalibracja (Po sesji, dymek kota)', 'Schrödi: proof of edge, drift alarm, calibration (Post-session, cat panel)'),
        source: tr('Weryfikowalny dziennik prognoz: pełne godziny kota od rejestracji planu schrodi-trust-v1', 'Verifiable forecast ledger: full-hour cat forecasts since the schrodi-trust-v1 plan was recorded'),
        method: tr(
          'E-proces wobec prostej reguły na różnicy wyników Briera (Henzi i Ziegel 2022), e-detektor dryfu CUSUM (Shin, Ramdas, Rinaldo 2022), rozkład CORP (Dimitriadis, Gneiting, Jordan 2021), pasma Wilsona 90%, test Spiegelhaltera (1986); src/utils/schrodiTrust.ts',
          'E-process against a simple rule on the Brier score difference (Henzi and Ziegel 2022), CUSUM e-detector for drift (Shin, Ramdas, Rinaldo 2022), CORP decomposition (Dimitriadis, Gneiting, Jordan 2021), 90% Wilson bands, Spiegelhalter test (1986); src/utils/schrodiTrust.ts'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co godzinę, po rozstrzygnięciu', 'hourly, after resolution'),
        caveat: tr(
          'Brak dowodu to nie dowód braku przewagi: dla kierunku dowód może nie przyjść nawet przez rok. Alarm dryfu znaczy, że ostatnio kot był gorszy od reguły.',
          'No proof is not proof of no edge: for direction it may not come within a year. A drift alarm means the cat was recently worse than the rule.'
        ),
      },
      {
        metric: tr('Schrödi: godzina na żywo (dymek kota, Plan)', 'Schrödi: live hour (cat panel, Plan)'),
        source: tr(
          'Świece 1m BTC Hyperliquid od początku bieżącej godziny i prognoza kota z tej chwili; w dzienniku zapisy o :15 i :30 od rejestracji planu schrodi-hour-v1',
          'Hyperliquid BTC 1m candles since the start of the current hour and the cat forecast from that moment; in the ledger, records at :15 and :30 since the schrodi-hour-v1 plan was recorded'
        ),
        method: tr(
          'Trzy głowy LightGBM z ograniczeniami monotonicznymi i kalibracją Platta (public/schrodi/hour-v1.json, src/utils/schrodiHour.ts); e-proces wobec tej samej metody z samej drogi ceny',
          'Three LightGBM heads with monotone constraints and Platt calibration (public/schrodi/hour-v1.json, src/utils/schrodiHour.ts); e-process against the same method from the price path alone'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co minutę w dymku, zapis co 15 min o :15 i :30', 'every minute in the panel, recorded at :15 and :30'),
        caveat: tr(
          'Wynik dotyczy godziny zegara, a nie 60 minut od teraz. Kierunek tylko z drogi ceny, bez przewagi kota. Dowód w dzienniku na historii przychodził po ok. 34 dniach.',
          'The result is for the clock hour, not the next 60 minutes. Direction from the price path only, with no edge from the cat. On history the ledger proof came after about 34 days.'
        ),
      },
      {
        metric: 'CVD (spot / perp)',
        source: tr('Świece HL + transakcje WS (+ CEX, jeśli włączone)', 'HL candles + WS trades (+ CEX, if enabled)'),
        method: tr(
          'Świece obserwowane przez WS: realna strona agresora; pozostałe: BVC V_B = V·Φ(ΔP/σ) (Easley, López de Prado, O’Hara 2012)',
          'Candles observed over WS: the real aggressor side; others: BVC V_B = V·Φ(ΔP/σ) (Easley, López de Prado, O’Hara 2012)'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('z każdą świecą', 'every candle'),
      },
      {
        card: 'vpin',
        metric: 'VPIN',
        source: tr('Świece HL (podział WS lub BVC)', 'HL candles (WS or BVC split)'),
        method: tr('50 kubełków o równym wolumenie; VPIN = średnia |V_B − V_S| / V', '50 equal-volume buckets; VPIN = mean |V_B − V_S| / V'),
        kinds: ['MODEL'],
        refresh: tr('z każdą świecą', 'every candle'),
        caveat: tr(
          'Kontrowersyjny — Andersen & Bondarenko (2014): słaba moc prognostyczna, zależność od klasyfikacji wolumenu.',
          'Contested — Andersen & Bondarenko (2014): weak predictive power, dependence on volume classification.'
        ),
      },
      {
        card: 'kyle',
        metric: tr('λ Kyle’a', 'Kyle’s λ'),
        source: tr('Świece z realnym przepływem agresora (WS)', 'Candles with real aggressor flow (WS)'),
        method: tr(
          'OLS ΔP = λ·Q + ε; na świecach BVC brak wyniku (regresja byłaby kołowa)',
          'OLS ΔP = λ·Q + ε; no result on BVC candles (the regression would be circular)'
        ),
        kinds: ['MODEL'],
        refresh: tr('z każdą świecą', 'every candle'),
      },
      {
        card: 'hurst',
        metric: tr('Wykładnik Hursta', 'Hurst exponent'),
        source: tr('Zwroty z zamknięć świec HL', 'Returns from HL candle closes'),
        method: tr(
          'R/S z korektą Anis-Lloyd (Peters); próg trendu z symulacji szumu',
          'R/S with the Anis-Lloyd correction (Peters); trend threshold from noise simulation'
        ),
        kinds: ['MODEL'],
        refresh: tr('z każdą świecą', 'every candle'),
        caveat: tr('Lo (1991): klasyczne R/S myli krótką pamięć z długą.', 'Lo (1991): classic R/S mistakes short memory for long memory.'),
      },
      {
        card: 'ou',
        metric: 'Ornstein-Uhlenbeck',
        source: tr('Zamknięcia świec HL', 'HL candle closes'),
        method: tr(
          'OLS ΔX na X (dyskretny AR(1)); półokres = ln 2 / θ; brak wartości zastępczej',
          'OLS of ΔX on X (discrete AR(1)); half-life = ln 2 / θ; no fallback value'
        ),
        kinds: ['MODEL'],
        refresh: tr('z każdą świecą', 'every candle'),
      },
      {
        card: 'vol',
        metric: tr('Model zmienności', 'Volatility model'),
        source: tr(
          'Hyperliquid API: candleSnapshot BTC 1h (~5000 ≈ 208 dni) i 5m (~5000 ≈ 17 dni)',
          'Hyperliquid API: candleSnapshot BTC 1h (~5000 ≈ 208 days) and 5m (~5000 ≈ 17 days)'
        ),
        method: tr(
          'Sezonowy log-HAR (Corsi 2009) na godzinowych wariancjach Garman–Klass z profilem godzin UTC i korektą Duana; innowacje FHS ze standaryzowanych zwrotów 5m; udział skoków (wariancja dwupotęgowa) i test Lee–Mykland jako diagnostyka; trafność: QLIKE poza próbą vs średnia 24 h',
          'Seasonal log-HAR (Corsi 2009) on hourly Garman–Klass variances with a UTC hour-of-day profile and Duan correction; FHS innovations from standardised 5m returns; jump share (bipower variation) and the Lee–Mykland test as diagnostics; accuracy: out-of-sample QLIKE vs the 24 h mean'
        ),
        kinds: ['MODEL'],
        refresh: tr('co 60 min', 'every 60 min'),
        caveat: tr(
          'Brak danych → σ Parkinsona z bieżących świec, oznaczona jako zapas.',
          'Missing data → Parkinson σ from the current candles, labelled as a fallback.'
        ),
      },
      {
        card: 'mc2h',
        metric: tr('Monte Carlo — zasięg 2 h', 'Monte Carlo — 2 h range'),
        source: tr('Model zmienności, świece HL, poziomy PDH/PDL/D-EQ, arkusz L2', 'Volatility model, HL candles, PDH/PDL/D-EQ levels, L2 book'),
        method: tr(
          '2000 ścieżek, krok 5 min (σ z HAR, innowacje FHS), korekta mostu Browna. Wspólne liczby losowe w obrębie minuty — w tej minucie wynik zmienia się płynnie z ceną; co minutę nowe ścieżki (błąd standardowy ≤ 1,1 pp)',
          '2000 paths, 5-min step (σ from HAR, FHS innovations), Brownian-bridge correction. Common random numbers within a minute — within that minute the result changes smoothly with price; new paths every minute (standard error ≤ 1.1 pp)'
        ),
        kinds: ['MODEL'],
        refresh: tr('z każdą synchronizacją', 'every sync'),
        caveat: tr(
          'Bez modelu zmienności: Merton z założonym udziałem skoków 20%, krok 1 min (oznaczone w pasku).',
          'Without the volatility model: Merton with an assumed 20% jump share, 1-min step (labelled in the strip).'
        ),
      },
      {
        metric: tr('Mapa likwidacji (pozycje on-chain)', 'Liquidation map (on-chain positions)'),
        source: tr(
          'Skaner HyperQuant: adresy z WS trades (pole users) i z publicznego rankingu kont Hyperliquid → clearinghouseState każdego portfela; publikacja przez publiczne repo danych na GitHubie (rdemb/hyperquant-data)',
          'HyperQuant scanner: addresses from WS trades (users field) and from Hyperliquid’s public account leaderboard → clearinghouseState of each wallet; published through the public data repository on GitHub (rdemb/hyperquant-data)'
        ),
        method: tr(
          'Kubełki ceny likwidacji (krok ~0,1% ceny) dla longów i shortów, nominał |szi|·cena likwidacji (w kubełku z mniej niż 3 pozycjami do 2 cyfr znaczących); pokrycie = Σ|szi| / (2·OI); tylko agregaty, bez adresów',
          'Liquidation-price buckets (step ~0.1% of price) for longs and shorts, notional |szi|·liquidation price (to 2 significant digits in a bucket with fewer than 3 positions); coverage = Σ|szi| / (2·OI); aggregates only, no addresses'
        ),
        kinds: ['LIVE'],
        refresh: tr(
          'mapa co 2 min (repo danych + cache GitHuba do 5 min); cel odczytu: konta z górną połową nominału najpóźniej co 3 min, konto po transakcji zwykle w kilka minut, pozostałe pozycje częściej przy cenie likwidacji blisko ceny — faktyczny wiek (mediana ważona nominałem) w panelu',
          'map every 2 min (data repository + GitHub cache up to 5 min); read target: accounts holding the top half of notional at least every 3 min, an account that traded usually within minutes, other positions more often when the liquidation price is near the price — actual age (notional-weighted median) in the panel'
        ),
        caveat: tr(
          'Portfele nieaktywne od startu skanera nie są na mapie; cena likwidacji pozycji cross zmienia się z całym kontem. Rynki HIP-3 giełdy xyz (np. złoto): osobna kolejka odczytów (clearinghouseState z polem dex) kont z obrotem na taśmach xyz w 7 dniach, mapa tylko dla największych rynków xyz i po tych samych progach pokrycia i świeżości.',
          'Wallets inactive since the scanner started are not on the map; the liquidation price of a cross position changes with the whole account. HIP-3 markets of the xyz exchange (e.g. gold): a separate read queue (clearinghouseState with the dex field) of accounts that traded on the xyz tapes in the last 7 days, a map only for the largest xyz markets and under the same coverage and freshness bar.'
        ),
      },
      {
        metric: tr('Zrealizowane likwidacje (taśma 24 h)', 'Realised liquidations (24 h tape)'),
        source: tr(
          'Skaner HyperQuant: śledzone pozycje → userFillsByTime konta (pole liquidation: markPx, metoda market/backstop)',
          'HyperQuant scanner: tracked positions → the account’s userFillsByTime (liquidation field: markPx, market/backstop method)'
        ),
        method: tr(
          'Kandydat: pozycja zmalała, a cena z taśmy od poprzedniego odczytu weszła w pasmo ceny likwidacji (do 0,5% przed poziomem z mapy); zdarzenie tylko po potwierdzeniu fillem likwidacyjnym; błąd mapy = mark przy likwidacji vs cena likwidacji z ostatniego odczytu',
          'Candidate: the position shrank and the tape price since the previous read entered the liquidation-price band (up to 0.5% before the map level); an event only after confirmation by a liquidation fill; map error = mark at liquidation vs the liquidation price from the last read'
        ),
        kinds: ['LIVE'],
        refresh: tr(
          'co 2 min z mapą; potwierdzenia do 3 zapytań/min (tylko przy pełnym tempie API)',
          'every 2 min with the map; confirmations up to 3 requests/min (only at full API rate)'
        ),
        caveat: tr(
          'Hyperliquid nie publikuje likwidacji wszystkich kont — tylko zmierzona część open interest; bez adresów, czas do minuty, rozmiar zaokrąglony. Zdarzenie dochodzi po ponownym odczycie pozycji: małe pozycje nawet po kilku godzinach, z czasem samej likwidacji.',
          'Hyperliquid does not publish liquidations for all accounts — only the measured part of open interest; no addresses, time to the minute, rounded size. An event arrives after the position is read again: for small positions up to several hours later, with the time of the liquidation itself.'
        ),
      },
      {
        card: 'ledger',
        metric: tr('Weryfikowalny dziennik desku', 'Verifiable desk ledger'),
        source: tr(
          'Skaner HyperQuant: model zmienności ze świec 1h/5m, PDH/PDL ze świec 1d, rozstrzygnięcia ze świec 1m (publiczne API Hyperliquid); gałąź ledger repo danych',
          'HyperQuant scanner: volatility model from 1h/5m candles, PDH/PDL from 1d candles, settlement from 1m candles (public Hyperliquid API); the ledger branch of the data repository'
        ),
        method: tr(
          'Co 15 min przed faktem (horyzont od pełnej minuty po wydaniu): 13 kwantyli log-zwrotu 1 h / 4 h (HAR + FHS, MC 4000 ścieżek) z benchmarkiem normalnym i α ACI; P(dotknięcia PDH/PDL/D-EQ w 2 h); 5–10 min przed końcem slotu p modelu, notowanie 15-minutowego rynku HIP-4 i p ensemble (pooling logarytmiczny z wagami z wcześniej rozstrzygniętych pytań; Brier wszystkich trzech, różnice z bootstrapem). Wyniki: CRPS(S), PIT, Kupiec (podpróba rozłączna), ACI, Brier/BSS (wobec odległości: wzór odbicia ze stałą σ godzinową z 30 dni, i wobec klimatologii poziomów), Venn–Abers; łańcuch SHA-256 tylko dopisywany, pokwitowanie OpenTimestamps po każdym slocie',
          'Every 15 min before the fact (horizon from the full minute after issue): 13 quantiles of the 1 h / 4 h log return (HAR + FHS, MC 4000 paths) with a normal benchmark and ACI α; P(touch of PDH/PDL/D-EQ within 2 h); 5–10 min before the slot ends, the model’s p, the price of the 15-minute HIP-4 market and the ensemble p (logarithmic pooling with weights from previously settled questions; Brier of all three, differences with a bootstrap). Scores: CRPS(S), PIT, Kupiec (disjoint subsample), ACI, Brier/BSS (against distance: the reflection formula with a constant 30-day hourly σ, and against level climatology), Venn–Abers; an append-only SHA-256 chain, an OpenTimestamps receipt after every slot'
        ),
        kinds: ['MODEL'],
        refresh: tr(
          'prognozy co 15 min; podsumowanie przy każdej zmianie (najwyżej co 15 min bez zmian)',
          'forecasts every 15 min; summary on every change (no more than 15 min apart when nothing changes)'
        ),
        caveat: tr(
          'Wyniki od 20 rozstrzygnięć; prognozy nakładają się (wyniki skorelowane); brak danych 6 h po horyzoncie = jawne unieważnienie; pominięte sloty jawne; znaczniki czasu potwierdzają istnienie zapisu, nie poprawność modelu.',
          'Scores from 20 settlements; forecasts overlap (scores are correlated); no data 6 h after the horizon = explicit voiding; skipped slots are explicit; timestamps prove that a record existed, not that the model is right.'
        ),
      },
      {
        metric: tr('Płynność arkusza w ciągu doby (Przed sesją)', 'Book liquidity across the day (Pre-session)'),
        source: tr(
          'Skaner HyperQuant: WS l2Book Hyperliquid zagregowany w koszyki dobierane do ceny (~10–20 USD), co ~5 s; plik liquidity/BTC.json w repo danych',
          'HyperQuant scanner: Hyperliquid WS l2Book aggregated into price-scaled buckets (~USD 10–20), every ~5 s; the liquidity/BTC.json file in the data repository'
        ),
        method: tr(
          'Głębokość obu stron w ±10 i ±20 bp od środka z każdej migawki, minutowe mediany (30 dni na serwerze); mediana wg godziny UTC (sumy i strony osobno, 25. percentyl); bieżąca minuta / mediana jej godziny; odporność: po minucie z ruchem środka ≥ 15 bp — minuty do powrotu głębokości ±10 bp do 80% mediany z poprzedniej godziny; koszt wykonania: średni poślizg z krzywej głębokości strony (liniowo do ±20 bp, dalej prawo pierwiastka kwadratowego Tóth i in. 2011) + opłata takera',
          'Depth of both sides within ±10 and ±20 bp of the mid from every snapshot, per-minute medians (30 days on the server); median by UTC hour (totals and sides separately, 25th percentile); current minute / the median of its hour; resilience: after a minute with a mid move ≥ 15 bp — minutes until ±10 bp depth returns to 80% of the previous hour’s median; execution cost: average slippage from the side’s depth curve (linear up to ±20 bp, beyond that the square-root law, Tóth et al. 2011) + taker fee'
        ),
        kinds: ['LIVE'],
        refresh: tr('profil co 10 min', 'profile every 10 min'),
        caveat: tr(
          'Historia od uruchomienia rejestratora (rośnie do 30 dni); godzina z mniej niż 30 min danych wyszarzona; widoczne zlecenia — bez ukrytych i szybko anulowanych.',
          'History since the recorder started (grows to 30 days); an hour with less than 30 min of data is greyed out; visible orders only — no hidden or quickly cancelled ones.'
        ),
      },
      {
        metric: tr('Laboratorium folkloru (Lekcje)', 'Folklore lab (Lessons)'),
        source: tr(
          'Skaner HyperQuant: archiwum świec BTC 1h/1d i godzinowego finansowania z candleSnapshot / fundingHistory Hyperliquid (gałąź archive repo danych); katalog reguł zapisany w gałęzi ledger; plik lab/BTC.json',
          'HyperQuant scanner: archive of BTC 1h/1d candles and hourly funding from Hyperliquid candleSnapshot / fundingHistory (archive branch of the data repository); the rule catalogue recorded on the ledger branch; the lab/BTC.json file'
        ),
        method: tr(
          'Zdarzenie z dwiema barierami startujące na zamknięciu świecy 1h; p0 z twierdzenia o opcjonalnym zatrzymaniu (cena = martyngał), reguły kalendarzowe p0 = 0,5 z symetrii; limit czasu → wynik ułamkowy (E = p0 pod H0); historia: p z wariancją pod H0, q Benjaminiego–Hochberga; do przodu (≥ 24 h po prerejestracji): proces zakładów aGRAPA, e-BH 5% osobno dla potwierdzeń i obaleń, sekwencja ufności 90%',
          'An event with two barriers starting at a 1h candle close; p0 from the optional stopping theorem (price = martingale), calendar rules p0 = 0.5 from symmetry; time limit → fractional outcome (E = p0 under H0); history: p with variance under H0, Benjamini–Hochberg q; forward (≥ 24 h after pre-registration): aGRAPA betting process, e-BH 5% separately for confirmations and refutations, 90% confidence sequence'
        ),
        kinds: ['LIVE'],
        refresh: tr('archiwum co 10 min, ocena co godzinę', 'archive every 10 min, scoring every hour'),
        caveat: tr(
          'Historia to eksploracja (definicje znane po fakcie); rozstrzyga ocena do przodu, która rośnie powoli (reguły tygodniowe — lata). Świeca dotykająca obu barier odrzucana; pomiar statystyczny, nie rekomendacja — efekt ≠ zysk po kosztach.',
          'History is exploration (definitions known after the fact); the forward score decides, and it grows slowly (weekly rules — years). A candle touching both barriers is discarded; a statistical measurement, not a recommendation — effect ≠ profit after costs.'
        ),
      },
      {
        metric: tr('Lekcje: wycinki rynku i symulator ryzyka', 'Lessons: market slices and risk simulator'),
        source: tr(
          'Świece BTC z archiwum desku (gałąź archive repo danych; 1m do VWAP), nagrana taśma transakcji i arkusza (gałąź history) oraz taśma likwidacji; wycinki zapisane przy budowie strony w lessons/*.json, a kopia nagrania z wieczoru 24.10 (16:00–22:00 UTC) do powtórki na wykresie W sesji w lessons/replay/',
          'BTC candles from the desk archive (archive branch of the data repository; 1m for VWAP), the recorded trade and book tape (history branch) and the liquidation tape; slices saved at site build time in lessons/*.json, and a copy of the 24 Oct evening recording (16:00–22:00 UTC) for the replay on the In session chart in lessons/replay/'
        ),
        method: tr(
          'Ryciny: VWAP, profil wolumenu, initial balance i footprint liczone tymi samymi funkcjami co wykresy W sesji, tylko ze świec zamkniętych przed chwilą zatrzymania (także zakres osi ceny). Symulator: 1000 serii transakcji o stałym ułamku ryzyka i kosztach w R, stałe ziarno (wspólne liczby losowe)',
          'Figures: VWAP, volume profile, initial balance and footprint computed with the same functions as the In session charts, only from candles closed before the pause point (the price axis range too). Simulator: 1000 series of trades with a fixed risk fraction and costs in R, fixed seed (common random numbers)'
        ),
        kinds: ['LIVE', 'SIM'],
        refresh: tr('wycinki stałe · symulacja przy zmianie parametrów', 'fixed slices · simulation on parameter change'),
        caveat: tr(
          'Przykłady do nauki czytania wykresu, nie statystyka skuteczności; symulator zakłada niezależne transakcje o stałych parametrach.',
          'Examples for learning to read a chart, not hit-rate statistics; the simulator assumes independent trades with fixed parameters.'
        ),
      },
      {
        metric: tr('Dziennik zagrań i playbook (Po sesji)', 'Trade journal and playbook (Post-session)'),
        source: tr(
          'Twoje wpisy w tej przeglądarce (localStorage, nic nie jest wysyłane) + świece BTC 1m i 1h z candleSnapshot Hyperliquid',
          'Your entries in this browser (localStorage, nothing is sent) + BTC 1m and 1h candles from Hyperliquid candleSnapshot'
        ),
        method: tr(
          'Wynik w R od stopu początkowego; MAE/MFE w R z minimum/maksimum świec 1m w oknie zagrania; kontekst aukcji przy wejściu tą samą metodą co panel „Kontekst aukcji”; per setup: trafność z przedziałem Wilsona 95%, średnie R z bootstrapem 90% (2000 losowań, stałe ziarno), profit factor, mediany MAE wygranych i MFE przegranych',
          'Result in R from the initial stop; MAE/MFE in R from the min/max of 1m candles within the trade window; auction context at entry with the same method as the “Auction context” panel; per setup: hit rate with a 95% Wilson interval, mean R with a 90% bootstrap (2000 draws, fixed seed), profit factor, median MAE of winners and MFE of losers'
        ),
        kinds: ['LIVE'],
        refresh: tr('przy zapisie zagrania', 'when a trade is saved'),
        caveat: tr(
          'Świeca minuty wejścia może zawierać ceny sprzed wejścia (przybliżenie do minuty); MAE/MFE i kontekst tylko dla zagrań z ostatnich ~3,5 doby (limit API); poniżej 20 zagrań — anegdota, nie statystyka.',
          'The candle of the entry minute can include prices from before the entry (minute approximation); MAE/MFE and context only for trades from the last ~3.5 days (API limit); below 20 trades — an anecdote, not statistics.'
        ),
      },
      {
        card: 'modelVsMarket',
        metric: tr('Model vs rynek (HIP-4, Badania)', 'Model vs market (HIP-4, Research)'),
        source: tr(
          'outcomeMeta i l2Book rynków wynikowych Hyperliquid (strona „Tak” = arkusz #<10·outcome>); model zmienności desku (świece 1h/5m)',
          'outcomeMeta and l2Book of Hyperliquid outcome markets (the “Yes” side = book #<10·outcome>); the desk volatility model (1h/5m candles)'
        ),
        method: tr(
          'Rynki BTC: cena powyżej progu w terminie (dzienny Recurring — mark HyperCore o 06:00 UTC; binaryPrice — mark, transakcja HL albo Pyth) i dotknięcie poziomu do terminu (priceTouch). Rynek: bid/ask/środek, płynny przy spreadzie ≤ 5 pp i ≥ 50 USDC w zleceniach do ±5 pp od środka po obu stronach. Model: 2000 ścieżek log-ceny (σ sezonowego log-HAR, innowacje FHS, krok 5/15/60 min, cena jako martyngał), dotknięcie z dokładnym ekstremum mostu Browna; Web Worker',
          'BTC markets: price above a strike at expiry (daily Recurring — HyperCore mark at 06:00 UTC; binaryPrice — mark, HL trade or Pyth) and touching a level before expiry (priceTouch). Market: bid/ask/mid, liquid with a spread ≤ 5 pp and ≥ 50 USDC in orders within ±5 pp of the mid on both sides. Model: 2000 log-price paths (seasonal log-HAR σ, FHS innovations, 5/15/60-min step, price as a martingale), touch from the exact Brownian-bridge extreme; Web Worker'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('lista rynków co 10 min; arkusze i model co minutę', 'market list every 10 min; books and model every minute'),
        caveat: tr(
          'Cena rynku to nie czyste prawdopodobieństwo (premia za ryzyko, płynność); źródła cen rozliczenia różnią się od świec modelu; powyżej 14 dni brak wartości modelu. Porównanie kalibracji, nie rekomendacja.',
          'A market price is not a pure probability (risk premium, liquidity); settlement price sources differ from the model’s candles; beyond 14 days there is no model value. A calibration comparison, not a recommendation.'
        ),
      },
      {
        metric: tr('Kontekst aukcji (Przed sesją)', 'Auction context (Pre-session)'),
        source: tr(
          'Świece BTC 1m (bieżąca sesja i poprzednia sesja tego samego typu) i 1h (~5000 ≈ 208 dni) z candleSnapshot Hyperliquid',
          'BTC 1m candles (current session and the previous session of the same kind) and 1h (~5000 ≈ 208 days) from Hyperliquid candleSnapshot'
        ),
        method: tr(
          'Sesja = Londyn (08:00 czasu londyńskiego do otwarcia NY) albo NY (09:30 czasu nowojorskiego do 00:00 UTC), każda osobno; w Azji ostatnia zamknięta sesja NY; poprzednia sesja = ta sama sesja wczoraj. VWAP z ceny typowej ważonej wolumenem i pasma ±1σ/±2σ; Initial Balance = pierwsza godzina sesji z rozszerzeniami 1,5×/2×; profil poprzedniej sesji z jednego źródła wartości (świece 5m złożone ze świec 1m, wolumen świecy rozłożony w jej zakresie, koszyki 5 pb, VA (wolumen) 70%; MODEL „przybliżenie ze świec”); słaby szczyt/dno = ekstremum w ≥ 2 oknach 30 min (≤ 0,02%). Częstości z pełnych sesji 1h tego samego typu (IB NY = świeca 10:00–11:00 czasu NY): wybicia IB, reguła 80%, przebicie słabych vs mocnych ekstremów (różnica Newcombe’a), dotknięcie szczytu/dna poprzedniej sesji wg otwarcia; przedziały Wilsona 95%',
          'Session = London (08:00 London time to the NY open) or NY (09:30 New York time to 00:00 UTC), each separately; during Asia the last closed NY session; previous session = the same session yesterday. VWAP from the volume-weighted typical price and ±1σ/±2σ bands; Initial Balance = the first session hour with 1.5×/2× extensions; previous session profile from the single value source (5m candles built from 1m candles, candle volume spread over its range, 5 bp bins, 70% VA (volume); MODEL “approximation from candles”); weak high/low = an extreme in ≥ 2 30-min windows (≤ 0.02%). Frequencies from full 1h sessions of the same kind (NY IB = the 10:00–11:00 New York candle): IB breakouts, the 80% rule, weak vs strong extremes taken out (Newcombe difference), previous session high/low touch by open; 95% Wilson intervals'
        ),
        kinds: ['LIVE'],
        refresh: tr('świece 1m co minutę, 1h co 30 min', '1m candles every minute, 1h every 30 min'),
        caveat: tr(
          'Cena typowa przybliża ceny transakcji; w statystyce z 1h profil i słabość ekstremów są przybliżone; poniżej 30 sesji „—”. Opis przeszłości, nie prognoza ani rekomendacja.',
          'The typical price approximates trade prices; in the 1h statistics the profile and weakness of extremes are approximate; below 30 sessions “—”. A description of the past, not a forecast or recommendation.'
        ),
      },
      {
        card: 'book',
        metric: tr('Mechanika arkusza (Badania)', 'Book mechanics (Research)'),
        source: tr(
          'WS bbo (najlepsze kwotowania, ~co 150 ms), l2Book (~co 5 s) i trades Hyperliquid w przeglądarce — od otwarcia strony, maks. 30 min',
          'Hyperliquid WS bbo (best quotes, every ~150 ms), l2Book (every ~5 s) and trades in the browser — since the page opened, max 30 min'
        ),
        method: tr(
          'OFI Cont–Kukanov–Stoikov w interwałach 10 s i regresja ΔP = α + β·OFI; Hawkes z jądrem wykładniczym (MLE, zdarzenie = blok z transakcjami), współczynnik rozgałęzienia n = α/β; mikrocena: średnia ważona i korekta wg nierównowagi (zmiana mid po 5 s); dodane/anulowane/wykonane z bilansu migawek ±10 bp; absorpcja = reszta odpornej regresji ΔP na wolumenie agresora',
          'Cont–Kukanov–Stoikov OFI in 10 s intervals and the regression ΔP = α + β·OFI; Hawkes with an exponential kernel (MLE, event = a block with trades), branching ratio n = α/β; microprice: weighted mid and an imbalance correction (mid change after 5 s); added/cancelled/executed from the balance of ±10 bp snapshots; absorption = residual of a robust regression of ΔP on aggressor volume'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co 5 s; Hawkes co ~30 s', 'every 5 s; Hawkes every ~30 s'),
        caveat: tr(
          'Brak historii arkusza w publicznym API — estymatory dojrzewają po kilku minutach; dodania i anulowania to bilans netto między migawkami.',
          'The public API has no book history — the estimators mature after a few minutes; additions and cancellations are the net balance between snapshots.'
        ),
      },
      {
        metric: tr('Przepływ agresora per poziom (DOM) i detektor wyczerpania', 'Aggressor flow per level (DOM) and exhaustion detector'),
        source: tr('Ostatnia migawka arkusza i transakcje HL z 60 s', 'The latest book snapshot and HL trades from the last 60 s'),
        method: tr(
          'Wolumen agresora przypisany do poziomu wg odległości ceny; stany absorpcji/wyczerpania z ręcznie dobranych progów (B/S, rozmiar ściany)',
          'Aggressor volume assigned to a level by price distance; absorption/exhaustion states from hand-picked thresholds (B/S, wall size)'
        ),
        kinds: ['MODEL'],
        refresh: tr('z każdą migawką arkusza', 'every book snapshot'),
        caveat: tr(
          'Heurystyka bez walidacji statystycznej — obok pokazywana jest absorpcja z regresji (mechanika arkusza).',
          'A heuristic without statistical validation — absorption from the regression (book mechanics) is shown alongside.'
        ),
      },
      {
        card: 'cohort',
        metric: tr('Przepływ kohort', 'Cohort flow'),
        source: tr(
          'Skaner HyperQuant: WS trades BTC (pole users = [kupujący, sprzedający], side = strona agresora); pozycje i ranking kont z książki adresów',
          'HyperQuant scanner: BTC WS trades (users field = [buyer, seller], side = aggressor side); positions and account leaderboard from the address book'
        ),
        method: tr(
          'Kohorty: market makerzy (≥ 80% nominału jako maker, ≥ 1 mln USD), poinformowani (markout 5 min istotnie > 0: test jednostronny, n ≥ 30, FDR Benjamini–Hochberg q = 10%, empiryczny Bayes), wieloryby (pozycja ≥ 1 mln USD lub konto ≥ 10 mln USD), reszta; netto = kupno − sprzedaż wszystkich fillów (suma po kohortach = 0), agresor = fille biorcy; markouty 1/5/60 min poza próbą',
          'Cohorts: market makers (≥ 80% of notional as maker, ≥ USD 1M), informed (5-min markout significantly > 0: one-sided test, n ≥ 30, Benjamini–Hochberg FDR q = 10%, empirical Bayes), whales (position ≥ USD 1M or account ≥ USD 10M), everyone else; net = buys − sells of all fills (sum over cohorts = 0), aggressor = taker fills; 1/5/60-min markouts out of sample'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co 2 min z mapą; kubełki 15 min; klasyfikacja co 10 min', 'every 2 min with the map; 15-min buckets; classification every 10 min'),
        caveat: tr(
          'Wyłącznie agregaty z zamkniętych kubełków; komórki z < 5 uczestnikami lub z jednym > 50% obrotu ukryte wraz z kolejnymi (ukrywanie wtórne), kwoty do 10 tys. USD; „poinformowani” to wynik statystyczny z przeszłości, nie rekomendacja.',
          'Aggregates from closed buckets only; cells with < 5 participants or with one > 50% of turnover are hidden along with others (secondary suppression), amounts rounded to USD 10k; “informed” is a statistical result from the past, not a recommendation.'
        ),
      },
      {
        card: 'cascade',
        metric: tr('Kaskada likwidacji', 'Liquidation cascade'),
        source: tr(
          'Mapa likwidacji, dzienna zmienność (model zmienności), obrót 24 h z API',
          'Liquidation map, daily volatility (volatility model), 24 h turnover from the API'
        ),
        method: tr(
          'Punkt stały: szok → likwidacje z mapy → wpływ Δp/p = Y·σ·√(Q/V) (Tóth i in. 2011) → kolejne likwidacje; Y = 1, pasmo 0,5–1,5',
          'Fixed point: shock → liquidations from the map → impact Δp/p = Y·σ·√(Q/V) (Tóth et al. 2011) → further liquidations; Y = 1, band 0.5–1.5'
        ),
        kinds: ['MODEL'],
        refresh: tr('z każdą mapą', 'every map'),
        caveat: tr(
          'Wpływ szczytowy i pełne trafienie w arkusz — górna granica; tylko zmierzona część OI.',
          'Peak impact and the full hit on the book — an upper bound; only the measured part of OI.'
        ),
      },
      {
        card: 'uwiezieni',
        metric: tr('Uwięzieni: ceny wejścia pozycji (Przed sesją)', 'Trapped positions: position entry prices (Pre-session)'),
        source: tr(
          'Skaner HyperQuant: te same odczyty pozycji co mapa likwidacji (clearinghouseState, entryPx i liquidationPx); plik entry-map/BTC.json w repo danych',
          'HyperQuant scanner: the same position reads as the liquidation map (clearinghouseState, entryPx and liquidationPx); the entry-map/BTC.json file in the data repository'
        ),
        method: tr(
          'Kubełki cen wejścia ~0,25% ceny, longi i shorty osobno, ważone wartością wejścia |szi|·entryPx; „pod wodą”: long z wejściem nad ceną mark, short pod nią (udział wartości strony); odległość do likwidacji: kwartyle ważone wartością; kubełek z mniej niż 3 pozycjami zaokrąglony do 2 cyfr znaczących; bez adresów',
          'Entry-price buckets of ~0.25% of price, longs and shorts separately, weighted by entry value |szi|·entryPx; “under water”: a long entered above the mark price, a short below it (share of the side’s value); distance to liquidation: value-weighted quartiles; a bucket with fewer than 3 positions rounded to 2 significant digits; no addresses'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co 2 min z mapą likwidacji', 'every 2 min with the liquidation map'),
        caveat: tr(
          'Tylko zmierzona część open interest (pokrycie na plakietce). Opis pozycji, bez twierdzenia, jak cena zachowa się przy tych poziomach: takiego związku nie sprawdzono w rejestrze prognoz.',
          'Only the measured part of open interest (coverage on the badge). A description of positions with no claim about how price behaves at these levels: no such link has been tested in the forecast ledger.'
        ),
      },
      {
        metric: tr('Najbliższe poziomy (W sesji, Przed sesją)', 'Nearest levels (In session, Pre-session)'),
        source: tr(
          'Świece Hyperliquid rynku wykresu (1d, 5m, 1m) i taśma transakcji, mapa likwidacji i mapa wejść skanera, dziennik prognoz',
          'Hyperliquid candles of the chart market (1d, 5m, 1m) and the trade tape, the scanner liquidation and entry maps, the forecast ledger'
        ),
        method: tr(
          'Poziomy z tych samych funkcji co linie wykresu: PDH i PDL, VWAP doby z pasmami ±1σ i ±2σ, IB bieżącej sesji, największy klaster likwidacji po każdej stronie, granice przedziału 90% stożka 1 h; value area wczoraj z jednego źródła wartości jak pasek „Rama dnia” i nagłówek Mapy dnia (taśma przy ≥ 90% wolumenu doby — LIVE, inaczej świece 5m — MODEL „przybliżenie ze świec”); zakres sesji azjatyckiej ze świec 1m; mediana cen wejścia Uwięzionych ważona wartością. Odległość w % od ceny i w ATR(14) zamkniętych świec 5m; paliwo: USD kubełków mapy likwidacji między ceną a poziomem',
          'Levels from the same functions as the chart lines: PDH and PDL, day VWAP with ±1σ and ±2σ bands, current-session IB, the largest liquidation cluster on each side, 90% bounds of the 1 h cone; yesterday’s value area from the single value source like the “Day frame” bar and the Day map header (the tape at ≥ 90% of the day’s volume — LIVE, otherwise 5m candles — MODEL “approximation from candles”); the Asian session range from 1m candles; the value-weighted median entry price of trapped positions. Distance in % of the price and in ATR(14) of closed 5m candles; fuel: USD of liquidation-map buckets between the price and the level'
        ),
        kinds: ['LIVE', 'MODEL'],
        refresh: tr('co 2 s przy zmianach świec, migawki skanera co 2 min', 'every 2 s on candle changes, scanner snapshots every 2 min'),
        caveat: tr(
          'Klastry, Uwięzieni i paliwo tylko ze zmierzonej części open interest i tylko na rynkach ze skanerem; mapa starsza niż 10 min daje „—” z wiekiem. Opis poziomów, bez twierdzenia, jak cena przy nich się zachowa.',
          'Clusters, trapped positions and fuel cover only the measured part of open interest and only markets with the scanner; a map older than 10 min gives “—” with its age. A description of levels with no claim about how price behaves at them.'
        ),
      },
      {
        metric: 'Order blocks',
        source: tr('Świece HL', 'HL candles'),
        method: tr('Świeca impulsu > k·ATR(14), strefa świeża / zmitygowana (Shaakuni)', 'Impulse candle > k·ATR(14), fresh / mitigated zone (Shaakuni)'),
        kinds: ['MODEL'],
        refresh: tr('z każdą świecą', 'every candle'),
        caveat: tr('Heurystyka bez walidacji statystycznej.', 'A heuristic without statistical validation.'),
      },
    ],
  },
  {
    title: tr('Dane publiczne', 'Public data'),
    rows: [
      {
        metric: tr('Kalendarz makro', 'Macro calendar'),
        source: tr('Fed (FOMC), BLS (CPI, NFP, PPI), BEA (PKB, PCE)', 'Fed (FOMC), BLS (CPI, NFP, PPI), BEA (GDP, PCE)'),
        method: tr('Oficjalne harmonogramy publikacji; czas ET → UTC z regułą DST', 'Official release schedules; ET → UTC with the DST rule'),
        kinds: ['LIVE'],
        refresh: tr('harmonogram w kodzie · BEA z potoku', 'schedule in code · BEA from the pipeline'),
      },
      {
        metric: tr('Wiadomości', 'News'),
        source: 'RSS: CoinDesk, Cointelegraph, Decrypt, The Block, Bitcoin Magazine, Fed, BLS, SEC',
        method: tr(
          'Tylko nagłówek, czas i link do wydawcy; kategoria ze słów kluczowych',
          'Headline, time and link to the publisher only; category from keywords'
        ),
        kinds: ['LIVE'],
        refresh: tr('potok · co 10 min', 'pipeline · every 10 min'),
      },
      {
        metric: tr('Makro i płynność USD', 'Macro and USD liquidity'),
        source: tr(
          'U.S. Treasury (rentowności, TGA przez FiscalData), NY Fed (reverse repo), CFTC (COT, BTC CME)',
          'U.S. Treasury (yields, TGA via FiscalData), NY Fed (reverse repo), CFTC (COT, CME BTC)'
        ),
        method: tr('Wartości wprost ze źródeł; COT: pozycje netto long − short', 'Values straight from the sources; COT: net positions long − short'),
        kinds: ['LIVE'],
        refresh: tr('dziennie (COT tyg.) · co 10 min', 'daily (COT weekly) · every 10 min'),
      },
      {
        metric: tr('Fear & Greed, ton mediów', 'Fear & Greed, media tone'),
        source: 'alternative.me; GDELT DOC 2.0 (Timeline Tone)',
        method: tr('Indeks i ton wprost ze źródeł', 'Index and tone straight from the sources'),
        kinds: ['LIVE'],
        refresh: tr('dziennie · co 10 min', 'daily · every 10 min'),
      },
      {
        metric: tr('On-chain (opłaty, trudność, hashrate)', 'On-chain (fees, difficulty, hashrate)'),
        source: 'mempool.space REST API',
        method: tr('Wartości wprost z API', 'Values straight from the API'),
        kinds: ['LIVE'],
        refresh: tr('potok · co 10 min', 'pipeline · every 10 min'),
      },
      {
        metric: tr('Puls HyperQuant: otwarte karty, kraje, źródła wejść', 'HyperQuant pulse: open tabs, countries, visit sources'),
        source: tr(
          'Przekaźnik na żywo (Cloudflare Worker): gniazda kanału na żywo; przybliżona lokalizacja z obiektu cf Cloudflare; document.referrer w przeglądarce',
          'Live relay (Cloudflare Worker): live-channel sockets; approximate location from the Cloudflare cf object; document.referrer in the browser'
        ),
        method: tr(
          'Jedno gniazdo = jedna otwarta karta (nie osoba). Znacznik gniazda: komórka siatki 2° (~200 km), kod kraju, kategoria źródła; bez adresu IP i identyfikatorów, do zamknięcia karty. Global Privacy Control: tylko liczba kart. „30 min”: połączenia otwarte w oknie; wykres: najwięcej kart w każdej minucie z pomiarów przy paczkach skanera (co 5 s)',
          'One socket = one open tab (not a person). Socket tag: 2° grid cell (~200 km), country code, source category; no IP address or identifiers, until the tab closes. Global Privacy Control: tab count only. “30 min”: connections opened in the window; chart: peak tabs in each minute from samples taken with scanner bundles (every 5 s)'
        ),
        kinds: ['LIVE'],
        refresh: tr('przy zmianie, najwyżej co 5 s', 'on change, at most every 5 s'),
        caveat: tr(
          'VPN i sieci firmowe pokazują lokalizację swojego serwera; licznik 30 min i wykres zerują się po restarcie przekaźnika',
          'VPNs and corporate networks show their server’s location; the 30-min count and chart reset when the relay restarts'
        ),
      },
    ],
  },
  {
    title: tr('Opcjonalne (opt-in w tej przeglądarce)', 'Optional (opt-in in this browser)'),
    rows: [
      {
        metric: tr('Transakcje i likwidacje CEX', 'CEX trades and liquidations'),
        source: tr(
          'Binance Futures (USDT-M) i Spot, Bybit Linear, OKX Swap, Coinbase — publiczne WebSockety',
          'Binance Futures (USDT-M) and Spot, Bybit Linear, OKX Swap, Coinbase — public WebSockets'
        ),
        method: tr(
          'Strona agresora wg dokumentacji giełdy; OKX: kontrakty × 0,01 BTC; drobne transakcje sumowane w paczkach 250 ms',
          'Aggressor side per the exchange docs; OKX: contracts × 0.01 BTC; small trades summed in 250 ms batches'
        ),
        kinds: ['LIVE'],
        refresh: tr('na żywo (domyślnie wyłączone)', 'live (off by default)'),
      },
      {
        metric: tr(
          'CVD, ΔOI i funding giełd, grupy Binance i Bybit Tablicy liczb (W sesji)',
          'Exchange CVD, ΔOI and funding, Binance and Bybit groups of the Numbers table (In session)'
        ),
        source: tr(
          'Binance USDT-M (świece, openInterestHist, openInterest, premiumIndex, fundingInfo, fundingRate), Binance Spot (świece), Bybit Linear (open-interest, publicTrade, tickers) — publiczne API pobierane przez przeglądarkę',
          'Binance USDT-M (candles, openInterestHist, openInterest, premiumIndex, fundingInfo, fundingRate), Binance Spot (candles), Bybit Linear (open-interest, publicTrade, tickers) — public APIs fetched by the browser'
        ),
        method: tr(
          'Delta świecy = 2 × kupno biorców − wolumen (Binance, z historią); Bybit z transakcji od otwarcia strony (pierwsza świeca od tej chwili, świeca z przerwą połączenia bez wartości); ΔOI w panelu w monetach od początku okresu CVD, w Tablicy liczb — zmiana w świecy; funding przeliczony na 8 h (Hyperliquid co godzinę, Binance i Bybit wg okresu rynku); w Tablicy liczb funding Binance z historii rozliczeń (okres nierozliczony — stawka prognozowana)',
          'Candle delta = 2 × taker buys − volume (Binance, with history); Bybit from trades since the page opened (the first candle from that moment, a candle with a connection gap has no value); ΔOI in the panel in coins from the start of the CVD period, in the Numbers table — the change within the candle; funding converted to 8 h (Hyperliquid hourly, Binance and Bybit per the market’s period); in the Numbers table Binance funding from the settlement history (unsettled period — the predicted rate)'
        ),
        caveat: tr(
          'Bybit bez historii delty; historia OI Binance najwyżej 30 dni i co 5 min; funding w panelu to bieżąca stawka, historia fundingu Binance do ok. 166 dni wstecz (jedno zapytanie)',
          'Bybit has no delta history; Binance OI history at most 30 days and every 5 min; funding in the panel is the current rate, Binance funding history up to ~166 days back (one request)'
        ),
        kinds: ['LIVE'],
        refresh: tr(
          'na żywo, OI i funding Binance co 30 s, nowe rozliczenie Binance po końcu okresu (panele i grupy domyślnie wyłączone)',
          'live, Binance OI and funding every 30 s, a new Binance settlement after the period ends (panels and groups off by default)'
        ),
      },
    ],
  },
];

/** Rodowód liczb: skąd pochodzi każda metryka, jak jest liczona i czy to dane, model czy symulacja. */
export const LineageTable: React.FC = () => (
  <Panel eyebrow={tr('Rodowód liczb', 'Data lineage')} title={tr('Skąd pochodzi każda liczba', 'Where every number comes from')} bodyClassName="flex flex-col">
    <p className="px-4 pt-3 text-xs text-ink-3 leading-relaxed max-w-prose">
      {tr(
        'LIVE — realne dane; MODEL — wynik modelu z realnych danych (metoda obok); SIM — symulacja. Brak danych zawsze jako „—”, nigdy liczba zastępcza.',
        'LIVE — real data; MODEL — model output from real data (method alongside); SIM — simulation. Missing data is always “—”, never a placeholder number.'
      )}
    </p>
    {/* relative: ukryte etykiety (sr-only, absolute) w tabeli liczą się do przewijanego pola, a nie poszerzają strony na telefonie */}
    <div className="relative m-4 mt-3 overflow-x-auto hq-scroll-cue border border-line rounded-lg" tabIndex={0} role="region" aria-label={tr('Tabela rodowodu danych (przewijana)', 'Data lineage table (scrollable)')}>
      <table className="w-full min-w-[820px] text-left text-xs">
        <thead className="bg-surface-2 text-[11px] uppercase tracking-[0.08em] text-ink-3">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium w-[17%] sticky left-0 z-10 bg-surface-2">{tr('Metryka', 'Metric')}</th>
            <th scope="col" className="px-3 py-2 font-medium w-[24%]">{tr('Źródło', 'Source')}</th>
            <th scope="col" className="px-3 py-2 font-medium">{tr('Metoda', 'Method')}</th>
            <th scope="col" className="px-3 py-2 font-medium w-[9%]">{tr('Typ', 'Type')}</th>
            <th scope="col" className="px-3 py-2 font-medium w-[13%]">{tr('Odświeżanie', 'Refresh')}</th>
          </tr>
        </thead>
        {GROUPS.map((g) => (
          <tbody key={g.title} className="divide-y divide-line border-t border-line">
            <tr>
              <th scope="colgroup" colSpan={5} className="px-3 pt-3 pb-1.5 text-[11px] uppercase tracking-[0.08em] text-ink-2 font-semibold bg-surface-1">
                <span className="sticky left-3">{g.title}</span>
              </th>
            </tr>
            {g.rows.map((r) => (
              <tr key={r.metric} id={r.card ? `model-${r.card}` : undefined} className="scroll-mt-28 align-top hover:bg-surface-2/60 transition-colors duration-150">
                <th scope="row" className="px-3 py-2 font-medium text-ink-1 sticky left-0 z-10 bg-surface-1 max-lg:shadow-[1px_0_0_var(--color-line)]">{r.metric}</th>
                <td className="px-3 py-2 text-ink-2">{r.source}</td>
                <td className="px-3 py-2 text-ink-2 leading-relaxed">
                  {r.method}
                  {r.caveat && (
                    <span className="block mt-1 text-ink-3">
                      <span className="text-warn" aria-hidden="true">⚠ </span>
                      <span className="sr-only">{tr('Zastrzeżenie: ', 'Caveat: ')}</span>
                      {r.caveat}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">
                  <span className="flex flex-wrap gap-1">
                    {r.kinds.map((k) => (
                      <Badge key={k} tone={KIND_TONE[k]} title={KIND_TITLE[k]}>
                        {k}
                      </Badge>
                    ))}
                  </span>
                </td>
                <td className="px-3 py-2 text-ink-2">{r.refresh}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  </Panel>
);
