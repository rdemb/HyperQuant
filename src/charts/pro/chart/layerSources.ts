import type { BadgeTone } from '../../../ui/Badge';
import type { BlogMap, BlogMapsState } from '../../../state/useBlogMaps';
import type { Coverage } from '../core/coverage';
import { indicatorScope } from '../core/indicators';
import { fmtDayTime, fmtHm, fromDaily } from '../core/time';
import { tpoInterval } from '../core/tpo';
import { CANDLE_METHOD, type ValueRef, valueBadge, valueMethodText, valuePeriodName } from '../core/valueReference';
import { NAKED_VALUE_DAYS } from '../core/nakedPoc';
import { type HqIndicatorId, indicatorDef } from '../indicators/registry';
import type { ChartSettings } from './settings';
import { LAYERS_OFF } from './templates';
import { tr } from '../../../i18n';
import { PERIOD_LVN } from './lvnText';
import { SCANNER_FRESH_MS, type ScanState, liqScan, scannerAge, whalesScan } from '../../../utils/scanState';
import { WAIT_TEXT } from '../../../utils/sessionText';
import { BLOG_ONLY_WHY, BTC_ONLY_BADGE, NO_CEX_BADGE, NO_FORECASTS_BADGE, NO_LIQMAP_BADGE, NO_SCANNER_BADGE, OUTCOMES_ONLY_WHY, noCexWhy } from '../../../utils/marketCaps';
import { capsOf, noLiqMapWhyOf, noScannerWhyOf } from '../../../state/markets';

/**
 * Plakietki danych przy warstwach legendy (spec §7.4): skąd pochodzi warstwa — LIVE (dane Hyperliquid i skanera),
 * MODEL (wynik modelu na tych danych) albo SIM (symulacja, np. wejścia metody na historii). Warstwy ze skanera zamiast
 * LIVE pokazują wiek migawki, gdy jest starsza niż 2 min; warstwa, której rynek nie ma (zdolności rynku z rejestru) —
 * „—, bez skanera” (mapa likwidacji), „—, bez prognoz” (stożek) albo „—, tylko BTC” (mapy z bloga, rynki HIP-4).
 */

export type LayerSource = 'LIVE' | 'MODEL' | 'SIM';

/** Każdy przełącznik `show*` ustawień wykresu (warstwy ceny, panele pod nim, taśma, Stan rynku). */
type ShowKey = Extract<keyof ChartSettings, `show${string}`>;
/** Klucz plakietki: brak wpisu dla nowej warstwy albo nowego wskaźnika front/second to błąd kompilacji. */
export type SourceKey = ShowKey | HqIndicatorId;

const SOURCES = {
  // Warstwy na wykresie ceny
  showVwap: 'LIVE',
  showVwapBands: 'LIVE',
  showSessionVwap: 'LIVE',
  showProfile: 'LIVE',
  showPeriodProfiles: 'LIVE',
  showDevPoc: 'LIVE',
  showTpo: 'LIVE',
  // Zmiana OI minuty rozdzielona na ceny według wolumenu — przybliżenie, nie odczyt
  showTpoOi: 'MODEL',
  showLevels: 'LIVE',
  // Tekst opublikowanego wpisu (poziomy autora), nie wynik modelu
  showBlogMap: 'LIVE',
  showSessions: 'LIVE',
  showIb: 'LIVE',
  showLiq: 'LIVE',
  showWhales: 'LIVE',
  showZones: 'LIVE',
  showAuctions: 'LIVE',
  showHeatmap: 'LIVE',
  showBubbles: 'LIVE',
  showClashes: 'LIVE',
  showLots: 'LIVE',
  // Panele pod wykresem
  showVolume: 'LIVE',
  showDelta: 'LIVE',
  showCvd: 'LIVE',
  showVenueCvd: 'LIVE',
  showVenueOi: 'LIVE',
  showStats: 'LIVE',
  // Taśma obok wykresu i Stan rynku (zdanie ze stałych reguł na tych samych danych)
  showTape: 'LIVE',
  showState: 'LIVE',
  // Wskaźniki „Tylko w HyperQuant”
  oiflow: 'LIVE',
  // Ruch ceny wobec zwykłego przy takiej delcie (regresja z ostatnich świec)
  absorption: 'MODEL',
  breadth: 'LIVE',
  repeat: 'LIVE',
  makers: 'LIVE',
  twap: 'LIVE',
  slippage: 'LIVE',
  rvol: 'MODEL',
  ofi: 'LIVE',
  kyle: 'MODEL',
  effres: 'MODEL',
  ordersize: 'LIVE',
  // Pole premium (i pomocniczo mark wobec oracle) wprost z kanału activeAssetCtx (średnia świecy, bez modelu)
  premium: 'LIVE',
  // „Więcej z HyperQuant”
  cone: 'MODEL',
  outcomes: 'MODEL',
  regime: 'MODEL',
  hawkes: 'MODEL',
  // Wejścia metody Nilla i ich wynik na historii
  pbrange: 'MODEL',
  // Strefy i pudełka z reguł modelu na świecach i delcie taśmy (opis rynku, nie sygnały)
  effort: 'MODEL',
  // Zakres otwarcia NY wprost ze świec Hyperliquid (okno z kalendarza, bez modelu)
  ivb: 'LIVE',
  // Swingi, przełamania, sweepy, FVG i EQ z naszych reguł na świecach (eksperymentalny, bez częstości bazowych)
  smc: 'MODEL',
} as const satisfies Record<SourceKey, LayerSource>;

/** Źródło każdej warstwy `show*` (na wykresie ceny i panele pod nim) i każdego wskaźnika z warstw menu front i second. */
export const LAYER_SOURCE: Readonly<Record<string, LayerSource>> = SOURCES;

/** Klucze z wynikiem modelu albo symulacji: każdy ma metodę w podpowiedzi plakietki (brak to błąd kompilacji). */
type ModelKey = { [K in keyof typeof SOURCES]: (typeof SOURCES)[K] extends 'LIVE' ? never : K }[keyof typeof SOURCES];

/** Podpowiedź plakietki MODEL i SIM: „MODEL · metoda: …”. */
const METHOD_HINT: Record<ModelKey, string> = {
  showTpoOi: tr(
    'MODEL · podział OI według wolumenu: zmiana otwartych pozycji minuty rozłożona na ceny według jej wolumenu, nie odczyt OI na cenie',
    "MODEL · OI split by volume: a minute's open-interest change spread across prices by its volume, not an OI reading at the price"
  ),
  absorption: tr(
    'MODEL · Theil–Sen: zwykły ruch ceny przy takiej delcie z prostej Theila–Sena na poprzednich świecach, odchylenie w jednostkach MAD',
    'MODEL · Theil–Sen: the usual price move for such a delta from a Theil–Sen line over previous candles, the deviation in MAD units'
  ),
  effres: tr(
    'MODEL · reszta OLS: ruch świecy minus ruch oczekiwany z prostej λ Kyle’a przy jej przepływie, w odchyleniach reszt; tylko gdy λ jest ponad progiem szumu',
    'MODEL · OLS residual: the candle move minus the move expected from the Kyle’s λ line for its flow, in residual deviations; only when λ is above the noise floor'
  ),
  kyle: tr(
    'MODEL · OLS z progiem szumu: nachylenie zwrotu świecy na podpisany przepływ agresora (pb na 1 mln USD), pokazane tylko powyżej progu R² dla liczby świec',
    'MODEL · OLS with a noise floor: the slope of the candle return on signed aggressor flow (bp per 1 M USD), shown only above the R² floor for the number of candles'
  ),
  rvol: tr('MODEL · mediana 20 dni: wolumen wobec mediany tej samej godziny UTC z 20 dni', 'MODEL · 20-day median: volume against the median of the same UTC hour over 20 days'),
  cone: tr(
    'MODEL · HAR: przedziały z modelu zmienności log-HAR z FHS, prognozy z dziennika desku (Po sesji)',
    'MODEL · HAR: intervals from the log-HAR volatility model with FHS, forecasts from the desk ledger (Post-session)'
  ),
  outcomes: tr(
    'MODEL · HAR: prawdopodobieństwo z modelu zmienności desku (log-HAR z FHS) obok ceny udziału na rynku HIP-4',
    'MODEL · HAR: the probability from the desk volatility model (log-HAR with FHS) next to the share price on the HIP-4 market'
  ),
  regime: tr('MODEL · BOCPD: bayesowskie wykrywanie punktów zmiany na zwrotach świec', 'MODEL · BOCPD: Bayesian change-point detection on candle returns'),
  hawkes: tr('MODEL · Hawkes: proces z jądrem wykładniczym dopasowany metodą największej wiarygodności', 'MODEL · Hawkes: a process with an exponential kernel fitted by maximum likelihood'),
  pbrange: tr(
    'MODEL · reguły metody Nilla na świecach 5m: strefy P/b i poziomy profilu tygodnia i doby, LVN i LVA tylko z p ≤ 0,05 wobec szumu pomiaru (SIM); opis struktury, bez miejsc wejścia',
    "MODEL · Nill's method rules on 5m candles: P/b zones and weekly and daily profile levels, LVN and LVA only with p ≤ 0.05 against measurement noise (SIM); a description of structure, without entry places"
  ),
  effort: tr(
    'MODEL · reguły modelu intraday Valentiniego: strefy absorpcji i pudełka Effort tylko z delty taśmy (bez taśmy brak wartości z powodem), strefy dyskonta z profilu swingu z taśmy (ze świec tylko jako przybliżenie), LVN swingu z głębokością i p wobec szumu pomiaru; to nie wskazania wejścia',
    "MODEL · Valentini's intraday model rules: absorption zones and effort boxes from the tape delta only (no value with a reason without the tape), swing discount zones from the swing profile of the tape (from candles only as an approximation), swing LVN with depth and p against measurement noise; not entry cues"
  ),
  smc: tr(
    'MODEL · reguły struktury na zamkniętych świecach: pivoty dwóch skal z filtrem 1 ATR, BOS i CHoCH zamknięciem, sweepy, FVG, EQH i EQL, OB z filtrem impulsu 1,5 ATR (delta świecy OB z taśmy LIVE), każdy z chwilą „znany od”; eksperymentalny, częstości bazowe z historii BTC (Binance 5m, sprawdzian 2024–2026) prawie bez różnicy wobec losowych poziomów; OB jeszcze bez częstości',
    'MODEL · structure rules on closed candles: two-scale pivots with a 1 ATR filter, closing BOS and CHoCH, sweeps, FVG, EQH and EQL, OB with a 1.5 ATR impulse filter (OB candle delta from the tape LIVE), each with a “known from” time; experimental, base rates from BTC history (Binance 5m, 2024–2026 check) barely differ from random levels; OB has no base rates yet'
  ),
};

/** Tekst brakującej, jeszcze wczytywanej liczby (nagłówek, legenda, Rozliczenie) — wspólny z utils/sessionText. */
export { WAIT_TEXT };
// Wiek i stan migawek skanera bez modułów wykresu (utils/scanState; też serwer MCP) — dawne miejsce eksportu
export { SCANNER_FRESH_MS, type ScanState, liqScan, scannerAge, whalesScan };

/**
 * Stan mapy z bloga (`useBlogMaps` i mapa wybrana przez `pickMap`): chwila wpisu albo powód, czemu poziomów nie ma —
 * ten sam w legendzie i w ustawieniach wykresu.
 */
export function blogMapScan(st: BlogMapsState, picked: Pick<BlogMap, 'publishedAt'> | null): ScanState {
  if (st.status === 'loading') return { why: WAIT_TEXT };
  if (st.status === 'missing') return { why: tr('Brak map z bloga', 'No maps from the blog') };
  if (!picked)
    return {
      why: tr(
        'Brak Mapy dnia z bieżącej doby UTC — inną mapę z bloga (ostatnie 3 dni) wybierzesz w Ustawieniach wykresu',
        'No Day map from the current UTC day yet — pick another blog map (last 3 days) in Chart settings'
      ),
    };
  return { asOf: picked.publishedAt };
}

/** Stałe progi i skale warstw LIVE dopisywane do podpowiedzi plakietki (plan 59, E3 i E6). */
export const LIVE_NOTE: Record<string, string> = {
  showPeriodProfiles: tr(PERIOD_LVN.pl, PERIOD_LVN.en),
  showHeatmap: tr(
    ' Skala względna widoku: kolory od 60. do 99,5. percentyla wielkości poziomów w widocznych migawkach, więc przy przewijaniu kolor tego samego poziomu może się zmienić.',
    ' A view-relative scale: colours run from the 60th to the 99.5th percentile of level sizes in the visible snapshots, so the same level can change colour when you scroll.'
  ),
  showLiq: tr(
    ' Klastry: 3 największe przedziały około 0,25% ceny z każdej strony, od 1 mln USD. Historia (heatmapa, opcja w ustawieniach wykresu): kolumny co 5 min z map skanera (7 dni), najnowsza z bieżącej mapy; przerwa ponad 15 min zostaje pusta; skala logarytmiczna względem widoku, kolor od 75. do 99,5. percentyla nominału kubełków w widocznych kolumnach (np. od ok. 1 do ok. 70 mln USD na BTC). Wiek skupiska przy etykiecie: od kiedy pasmo ±0,25% wokół niego mieściło bez przerwy co najmniej połowę jego nominału (migotanie do 10 min nie przerywa).',
    ' Clusters: the 3 largest bins of about 0.25% of the price on each side, from USD 1M. History (heatmap, an option in chart settings): columns every 5 min from scanner maps (7 days), the newest from the current map; a gap over 15 min stays empty; a logarithmic, view-relative scale, colour from the 75th to the 99.5th percentile of bucket notional in the visible columns (e.g. from about USD 1M to about 70M on BTC). Cluster age next to the label: how long the ±0.25% band around it has held at least half of its notional without a break (flicker up to 10 min does not break it).'
  ),
  showLots: tr(
    ' Koniec linii z taśmy w oknie zniknięcia (~12 s między migawkami): kropka — zjedzone (obrót agresorów przez poziom ≥ 50% jego wartości), przerywana — zdjęte bez transakcji, × — zdjęte do 0,1% od najlepszej ceny.',
    ' Line ends from the tape in the disappearance window (~12 s between snapshots): a dot — eaten (aggressor turnover through the level ≥ 50% of its value), dashed — pulled with no trades, × — pulled within 0.1% of the best price.'
  ),
  premium: tr(
    ' Pole premium kanału activeAssetCtx od otwarcia strony (serwer nie nagrywa premii ani oracle); na rynkach HIP-3 oracle to cena instrumentu bazowego od wydawcy rynku, a poza notowaniami rynku bazowego świece desku nie mają wartości.',
    ' The premium field of the activeAssetCtx channel since the page opened (the server records neither the premium nor the oracle); on HIP-3 markets the oracle is the underlying’s price from the market deployer, and outside the underlying’s trading hours desk candles have no value.'
  ),
  ivb: tr(
    ' Okno od otwarcia NY (09:30 czasu nowojorskiego według kalendarza) z zamkniętych świec wykresu.',
    ' The window from the NY open (09:30 New York time by the calendar) from closed chart candles.'
  ),
};

/** Warstwy z migawek skanera (plik z `asOf`): po 2 min wiek zamiast LIVE. */
const SCANNER = new Set(['showLiq', 'showWhales']);
/** Plakietka „—” warstwy, której danych rynek nie ma (`marketCaps`); null — rynek ma te dane. */
function missingOn(key: string, coin: string): LayerBadge | null {
  const caps = capsOf(coin);
  if (key === 'showLiq' && !caps.liqMap) return { tone: 'neutral', text: NO_LIQMAP_BADGE, hint: noLiqMapWhyOf(coin) };
  if (key === 'cone' && !caps.forecasts) return { tone: 'neutral', text: NO_FORECASTS_BADGE, hint: noScannerWhyOf(coin) };
  if (key === 'showBlogMap' && !caps.blog) return { tone: 'neutral', text: BTC_ONLY_BADGE, hint: BLOG_ONLY_WHY };
  if (key === 'outcomes' && !caps.outcomes) return { tone: 'neutral', text: BTC_ONLY_BADGE, hint: OUTCOMES_ONLY_WHY };
  if ((key === 'showVenueCvd' || key === 'showVenueOi') && !caps.cex) return { tone: 'neutral', text: NO_CEX_BADGE, hint: noCexWhy(coin) };
  return null;
}

/** Pokrycie taśmą przedziału [from, to): ułamek 0–1 (pokryty czas / długość); pusty przedział — NaN. */
export function tapeCoveragePct(cov: Pick<Coverage, 'coveredMs'>, from: number, to: number): number {
  if (!(to > from)) return Number.NaN;
  return cov.coveredMs(from, to) / (to - from);
}

const TONE: Record<LayerSource, BadgeTone> = { LIVE: 'live', MODEL: 'model', SIM: 'sim' };
const SOURCE_HINT: Record<LayerSource, string> = {
  LIVE: tr('LIVE: dane Hyperliquid (świece, taśma, arkusz) albo skanera, bez modelu', 'LIVE: Hyperliquid data (candles, tape, book) or scanner data, no model'),
  MODEL: tr('MODEL: wynik modelu na tych danych, nie odczyt', 'MODEL: the output of a model on this data, not a reading'),
  SIM: tr('SIM: symulacja na historii (np. wejścia metody), nie transakcje', 'SIM: a simulation on history (e.g. method entries), not trades'),
};

export interface LayerBadge {
  tone: BadgeTone;
  text: string;
  hint: string;
}

/**
 * Źródło warstwy „Profile okresów”: wartość ostatniego zamkniętego okresu z jednego źródła i interwał świec wykresu, gdy na
 * ekranie są okresy z profilu świec wykresu (sprzed zasięgu świec 5m); null — wszystkie z jednego źródła.
 */
export interface PeriodSource {
  last: ValueRef | null;
  fallbackMs: number | null;
}

/** Interwał świec w podpisie: 1m, 15m, 1h, 4h. */
const ivName = (ms: number) => (ms >= 3_600_000 ? `${ms / 3_600_000}h` : `${Math.round(ms / 60_000)}m`);

/**
 * Plakietka „Profile okresów”: okresy z profilu świec wykresu na ekranie — MODEL „profil ze świec 1h, przybliżenie” (inne
 * źródło niż jedno źródło wartości); inaczej z wartości ostatniego zamkniętego okresu: POC i VA (wolumen) z taśmy LIVE, ze
 * świec MODEL „przybliżenie ze świec”; bez wartości (świece 5m w drodze) — MODEL.
 */
function periodValueBadge(x: PeriodSource): LayerBadge {
  const v = x.last;
  const rest = v ? tr(` Nowsze okresy z jednego źródła wartości (ostatni zamknięty: ${valuePeriodName(v)}). ${valueMethodText(v)}`, ` Newer periods from the single value source (last closed: ${valuePeriodName(v)}). ${valueMethodText(v)}`) : '';
  if (x.fallbackMs !== null) {
    const iv = ivName(x.fallbackMs);
    return {
      tone: 'model',
      text: 'MODEL',
      hint: tr(
        `MODEL · profil ze świec ${iv}, przybliżenie: okresy sprzed zasięgu świec 5m (${NAKED_VALUE_DAYS} dób) mają POC i VA (wolumen) z profilu świec wykresu ${iv} — inne źródło niż pasek Rama dnia i panel Najbliższe poziomy.${rest}`,
        `MODEL · profile from ${iv} candles, approximation: periods beyond the reach of the 5m candles (${NAKED_VALUE_DAYS} days) take their POC and VA (volume) from the chart's ${iv} candle profile — a different source than the Day frame bar and the Nearest levels panel.${rest}`
      ),
    };
  }
  if (v && valueBadge(v) === 'LIVE') {
    return { tone: 'live', text: 'LIVE', hint: tr(`LIVE: POC i VA (wolumen) okresów z taśmy (ostatni zamknięty: ${valuePeriodName(v)}). ${valueMethodText(v)}`, `LIVE: the periods' POC and VA (volume) from the tape (last closed: ${valuePeriodName(v)}). ${valueMethodText(v)}`) };
  }
  const why = v
    ? tr(`ostatni zamknięty okres (${valuePeriodName(v)}). ${valueMethodText(v)}`, `the last closed period (${valuePeriodName(v)}). ${valueMethodText(v)}`)
    : tr('POC i VA (wolumen) z profilu świec wykresu (świece 5m jeszcze w drodze).', 'POC and VA (volume) from the chart candle profile (5m candles still loading).');
  return { tone: 'model', text: 'MODEL', hint: `MODEL · ${CANDLE_METHOD}: ${why}` };
}

/**
 * Plakietka warstwy albo wskaźnika `key` na rynku `coin`; `scan` — migawka skanera albo powód jej braku (warstwy skanera);
 * `value` — wartość ostatniego zamkniętego okresu „Profili okresów” (brak pola — plakietka stała). MODEL i SIM z nazwą
 * metody w podpowiedzi.
 */
export function layerBadge(key: string, ctx: { coin: string; now: number; scan?: ScanState; value?: PeriodSource }): LayerBadge {
  const missing = missingOn(key, ctx.coin);
  if (missing) return missing;
  if (key === 'showPeriodProfiles' && ctx.value !== undefined) return periodValueBadge(ctx.value);
  const src = LAYER_SOURCE[key] ?? 'LIVE';
  if (SCANNER.has(key)) {
    const scan = ctx.scan ?? { why: WAIT_TEXT };
    if ('why' in scan) return { tone: 'stale', text: '—', hint: scan.why };
    const age = scannerAge(scan.asOf, ctx.now);
    if (age) return { tone: 'stale', text: age, hint: tr(`Migawka skanera sprzed ${age} (stan z ${fmtHm(scan.asOf)})`, `Scanner snapshot from ${age} ago (as of ${fmtHm(scan.asOf)})`) };
    return { tone: 'live', text: 'LIVE', hint: tr(`LIVE: migawka skanera z ${fmtHm(scan.asOf)}`, `LIVE: scanner snapshot as of ${fmtHm(scan.asOf)}`) + (LIVE_NOTE[key] ?? '') };
  }
  if (key === 'showBlogMap') {
    const scan = ctx.scan ?? { why: WAIT_TEXT };
    if ('why' in scan) return { tone: 'stale', text: '—', hint: scan.why };
    const when = fmtDayTime(scan.asOf, ctx.now);
    return {
      tone: 'live',
      text: 'LIVE',
      hint: tr(
        `LIVE: mapa autora z bloga HyperQuant opublikowana ${when} — poziomy z tekstu wpisu, nie model HyperQuant`,
        `LIVE: the author's map from the HyperQuant blog published ${when} — levels from the post text, not a HyperQuant model`
      ),
    };
  }
  const method = (METHOD_HINT as Readonly<Record<string, string>>)[key];
  return { tone: TONE[src], text: src, hint: method ?? SOURCE_HINT[src] + (LIVE_NOTE[key] ?? '') };
}

/** Krótkie nazwy warstw w legendzie. */
const LAYER_LABEL: Record<keyof typeof LAYERS_OFF, string> = {
  showVwap: 'VWAP',
  showVwapBands: tr('Pasma VWAP', 'VWAP bands'),
  showSessionVwap: tr('VWAP sesji', 'Session VWAP'),
  showProfile: tr('Profil', 'Profile'),
  showPeriodProfiles: tr('Profile okresów', 'Period profiles'),
  showDevPoc: tr('Rozw. POC', 'Dev. POC'),
  showTpo: 'TPO',
  showTpoOi: 'TPO OI',
  showLevels: tr('Poziomy dnia', 'Daily levels'),
  showBlogMap: tr('Mapa z bloga', 'Blog map'),
  showSessions: tr('Sesje', 'Sessions'),
  showIb: 'IB',
  showLiq: tr('Likwidacje', 'Liquidations'),
  showWhales: tr('Wieloryby', 'Whales'),
  showZones: tr('Strefy', 'Zones'),
  showAuctions: tr('Niedok. aukcje', 'Unfinished auctions'),
  showHeatmap: tr('Mapa ciepła', 'Heatmap'),
  showBubbles: tr('Bąble', 'Bubbles'),
  showClashes: tr('Serie i ściany', 'Bursts & walls'),
  showLots: tr('Duże zlecenia', 'Large orders'),
};

/** Nazwa warstwy wykresu ceny w liście „Warstwy”. */
export const layerLabel = (key: keyof typeof LAYERS_OFF): string => LAYER_LABEL[key];

/** Czy włączona warstwa jest rysowana na tym interwale (te same warunki co opisy „off” w oknie wskaźników). */
function drawn(s: Pick<ChartSettings, 'showTpo' | 'showBubbles' | 'stackedMin'>, key: keyof typeof LAYERS_OFF, ms: number): boolean {
  const scope = indicatorScope(ms);
  switch (key) {
    case 'showVwap':
    case 'showVwapBands':
      return !fromDaily(ms);
    case 'showSessionVwap':
      return scope.sessionVwap;
    case 'showPeriodProfiles':
    case 'showDevPoc':
      return scope.periodProfile !== null;
    case 'showTpo':
      return tpoInterval(ms);
    case 'showTpoOi':
      return tpoInterval(ms) && s.showTpo;
    case 'showLevels':
    case 'showBlogMap':
      return scope.levels;
    case 'showSessions':
      return scope.sessions;
    case 'showIb':
      return scope.ib;
    case 'showClashes':
      return s.showBubbles;
    case 'showZones':
      return s.stackedMin > 1;
    default:
      return true;
  }
}

export interface LayerChip extends LayerBadge {
  key: string;
  label: string;
}

/**
 * Plakietki legendy: włączone warstwy wykresu ceny rysowane na interwale `intervalMs` (w kolejności warstw) i widoczne
 * wskaźniki z warstw menu front i second (każdy typ raz). `scan` — migawki skanera (albo powody braku) warstw skanera.
 */
export function legendChips(
  s: Pick<ChartSettings, keyof typeof LAYERS_OFF | 'indicators' | 'stackedMin'> & Partial<Pick<ChartSettings, 'view' | 'showDelta' | 'showCvd'>>,
  x: { coin: string; now: number; intervalMs: number; scan: Partial<Record<string, ScanState>>; value?: Partial<Record<string, PeriodSource>> }
): LayerChip[] {
  const out: LayerChip[] = [];
  for (const key of Object.keys(LAYERS_OFF) as (keyof typeof LAYERS_OFF)[]) {
    if (s[key] !== true || !drawn(s, key, x.intervalMs)) continue;
    const value = x.value && key in x.value ? x.value[key] : undefined;
    out.push({ key, label: LAYER_LABEL[key], ...layerBadge(key, { coin: x.coin, now: x.now, scan: x.scan[key], value }) });
  }
  // Źródło świec i paneli przepływu (plan 59, E5): footprint, Delta i CVD liczone z taśmy Hyperliquid na żywo
  if (s.view === 'footprint') out.push({ key: 'footprint', label: 'Footprint', ...layerBadge('footprint', { coin: x.coin, now: x.now }) });
  if (s.showDelta) out.push({ key: 'showDelta', label: tr('Delta', 'Delta'), ...layerBadge('showDelta', { coin: x.coin, now: x.now }) });
  if (s.showCvd) out.push({ key: 'showCvd', label: 'CVD', ...layerBadge('showCvd', { coin: x.coin, now: x.now }) });
  const seen = new Set<string>();
  for (const ind of s.indicators) {
    const def = indicatorDef(ind.id);
    if (!ind.visible || (def.tier !== 'front' && def.tier !== 'second') || seen.has(ind.id)) continue;
    seen.add(ind.id);
    out.push({ key: ind.id, label: def.short, ...layerBadge(ind.id, { coin: x.coin, now: x.now }) });
  }
  return foldMissing(out, x.coin);
}

const MISSING = new Set([NO_SCANNER_BADGE, NO_LIQMAP_BADGE, NO_FORECASTS_BADGE, BTC_ONLY_BADGE, NO_CEX_BADGE]);

/**
 * Warstwy bez danych na tym rynku (bez skanera, prognoz, map z bloga, HIP-4 albo giełd) — od dwóch zwinięte do jednej
 * plakietki z jednym zdaniem zamiast kilku „—” (projekt 60, W1): rynek HIP-3 nie udaje danych, których nie ma.
 */
function foldMissing(chips: LayerChip[], coin: string): LayerChip[] {
  const missing = chips.filter((c) => MISSING.has(c.text));
  if (missing.length < 2) return chips;
  const at = chips.indexOf(missing[0]);
  const rest = chips.filter((c) => !MISSING.has(c.text));
  const names = missing.map((c) => c.label).join(', ');
  const summary: LayerChip = {
    key: 'missing',
    label: tr('Bez danych', 'No data'),
    tone: 'neutral',
    text: tr(`—, ${missing.length} warstwy`, `—, ${missing.length} layers`),
    hint: tr(
      `Na rynku ${coin} brak: ${names}. Hyperliquid nie udostępnia pozycji rynków HIP-3, a prognozy, mapy z bloga i rynki HIP-4 są dla BTC.`,
      `No ${names} on ${coin}. Hyperliquid does not expose positions on HIP-3 markets, and forecasts, blog maps and HIP-4 markets are for BTC.`
    ),
  };
  return [...rest.slice(0, at), summary, ...rest.slice(at)];
}

/**
 * Plakietki do pokazania w danej postaci legendy: pełna — wszystkie; telefon — najpierw nie-LIVE (MODEL, SIM, wiek migawki,
 * „—, bez skanera”, „—, tylko BTC”), potem LIVE; zwinięta — tylko nie-LIVE (to, co odbiega od danych na żywo, widać zawsze).
 */
export function chipsFor(chips: readonly LayerChip[], mode: 'full' | 'compact' | 'folded'): LayerChip[] {
  const other = chips.filter((c) => c.tone !== 'live');
  if (mode === 'folded') return other;
  return mode === 'compact' ? [...other, ...chips.filter((c) => c.tone === 'live')] : [...chips];
}
