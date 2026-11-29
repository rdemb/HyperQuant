# ARIMA jako rywal modelu prognoz

Pytanie z komentarza pod postem o HyperQuant (29.11.2026): czy klasyczny model ARIMA nie prognozowałby lepiej niż model
desku? Test porównuje prognozy zapisane w [dzienniku prognoz](https://hyperquant.tech/en/results/) z dwoma rywalami policzonymi na tych samych
chwilach i tych samych wynikach.

## Plan testu (ustalony i zapisany w git przed policzeniem wyników)

- **Zbiór.** Wszystkie rozstrzygnięte prognozy `ret` (log-zwrot BTC na 1 h i 4 h) wersji głównej (bez pola `variant`)
  modelu `ledger-har-fhs-v1` z gałęzi `ledger` repozytorium danych, od pierwszego dnia dziennika (22.10.2026) do
  29.11.2026 12:00 UTC (prognoza wchodzi, gdy t + h ≤ granica i ma rozstrzygnięcie). Prognozy `void` są poza zbiorem.
- **Model desku i benchmark.** Kwantyle `q` (sezonowy log-HAR + innowacje FHS) i `bq` (rozkład normalny, σ z 30 dni)
  oraz wynik `y` dokładnie z dziennika, czyli zapisane przed rozstrzygnięciem i zakotwiczone w OpenTimestamps.
- **Informacja rywali w chwili t.** Świece 1h BTC z Hyperliquid zamknięte do t (czas otwarcia + 1 h ≤ t), log-zwroty
  zamknięcie–zamknięcie, okno 720 zwrotów (30 dni), dopasowanie od nowa co godzinę. Godzina bez pełnego okna świec
  wypada z porównania dla wszystkich modeli.
- **Rywale** (biblioteki standardowe, wersje w `requirements.txt`):
  - **ARIMA**: ARIMA(p,1,q) na log-cenie z dryfem, (p,q) ∈ {0,1,2}² wybierane według AIC przy każdym dopasowaniu,
    rozkład normalny; 1 h to 1 krok prognozy, 4 h to 4 kroki z wariancją prognozy statsmodels.
  - **ARIMA–GARCH**: AR(1)–GARCH(1,1) z rozkładem t-Studenta na zwrotach godzinowych (pakiet arch); 1 h analitycznie,
    4 h z 4000 symulowanych ścieżek (ziarno = numer godziny, wynik powtarzalny).
- **Ocena.** Te same 13 poziomów kwantyli co w dzienniku i ten sam CRPS z siatki kwantyli co na stronie wyników
  (`crpsQuantiles` w `src/utils/forecastScore.ts`); dodatkowo pokrycie przedziałów 80% i 95% oraz histogram PIT.
- **Istotność.** Test Diebolda–Mariano na różnicach CRPS z wariancją Neweya–Westa, opóźnienie h / 15 min (prognozy co
  15 min nakładają się: 4 dla 1 h, 16 dla 4 h); 95% przedział średniej różnicy.
- **Reguła rozstrzygnięcia.** Rywal wygrywa, gdy ma niższy średni CRPS i p < 0,05; przegrywa symetrycznie; inaczej remis.
  Żadnych zmian rywali ani zbioru po zobaczeniu wyników.
- **Znane ograniczenie.** Rywale widzą tylko zamknięte świece godzinowe. Model desku dostaje świece 1h i 5m odświeżane
  co godzinę i profil sezonowy dnia. Obie strony korzystają wyłącznie z danych Hyperliquid.

## Wynik (29.11.2026, `results.json`)

912 dopasowań godzinowych, bez braków świec i bez błędów dopasowania. CRPS w punktach bazowych log-zwrotu, umiejętność
to poprawa CRPS wobec benchmarku, pokrycie to odsetek wyników w przedziale 80% (kwantyle 0,1–0,9) i 95% (0,025–0,975).

| Model | CRPS 1 h | Umiejętność 1 h | Pokrycie 1 h | CRPS 4 h | Umiejętność 4 h | Pokrycie 4 h |
| --- | --- | --- | --- | --- | --- | --- |
| Model desku (log-HAR + FHS) | 25,65 | +1,7% | 84,4% / 94,5% | 52,97 | +1,3% | 84,4% / 93,8% |
| AR(1)–GARCH(1,1), t | 25,74 | +1,4% | 77,2% / 93,2% | 52,86 | +1,5% | 76,6% / 91,4% |
| ARIMA(p,1,q) | 26,08 | +0,04% | 81,8% / 91,5% | 53,48 | +0,3% | 80,0% / 89,4% |
| Benchmark (normalny, σ z 30 dni) | 26,09 | 0 | 81,8% / 91,4% | 53,65 | 0 | 80,7% / 90,0% |

Rozstrzygnięcia według reguły z planu (n = 3640 na 1 h, 3628 na 4 h):

| Porównanie | 1 h | 4 h |
| --- | --- | --- |
| ARIMA wobec modelu desku | przegrywa, p = 0,0002 | remis, p = 0,33 |
| GARCH wobec modelu desku | remis, p = 0,47 | remis, p = 0,82 |
| ARIMA wobec benchmarku | remis, p = 0,87 | remis, p = 0,67 |
| GARCH wobec benchmarku | wygrywa, p = 0,004 | remis, p = 0,060 |
| Model desku wobec benchmarku | wygrywa, p = 0,00001 | remis, p = 0,078 |

- AIC wybrał ARIMA(0,1,0) z dryfem w 414 z 912 dopasowań, ARIMA(1,1,1) w 297, ARIMA(2,1,2) w 182. Prognoza ARIMA prawie
  pokrywa się z benchmarkiem.
- Mediana stopni swobody rozkładu t w GARCH to 2,95 (bardzo grube ogony).
- Histogram PIT modelu desku na 1 h ma garb: w górnych dwóch decylach 13% wyników zamiast 20%. GARCH ma płaski środek
  i nadmiar w dolnym decylu (13% zamiast 10%).
- Biblioteki zgłosiły 512 ostrzeżeń na 912 dopasowań. W próbie 30 godzin wszystkie pochodziły z ARIMA (głównie brak pełnej
  zbieżności największej wiarygodności). Zgodnie z planem dopasowania zostały w wyniku.
- Okno to 38 dni spadków BTC (ok. 81,7 tys. do ok. 59 tys. USD). Na 4 h to ok. 230 rozłącznych okien, za mało na różnice
  rzędu 1–2%.

Omówienie po angielsku: [Does ARIMA forecast Bitcoin better?](https://hyperquant.tech/blog/2026-11-29-arima-garch-bitcoin-forecast-test/)
Wykres do wpisu: `python plot.py results.json ../../../content/blog/2026-11-29-arima-garch-bitcoin-forecast-test/crps-skill-arima-garch.png`.

## Odtworzenie

```bash
cd scripts/research/arima
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python run.py            # pełny zbiór, ok. 1,5 h na 4 rdzeniach
.venv/bin/python run.py --hours 8  # krótka próba
```

Skrypt pobiera pliki dziennika z `raw.githubusercontent.com/rdemb/hyperquant-data/ledger/BTC/` i świece z publicznego
API Hyperliquid (`candleSnapshot`), zapisuje je w `.cache/` i tworzy `results.json`.
