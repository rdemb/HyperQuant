import type { ResetMode } from '../core/sessions';
import { STAT_GROUPS, type StatGroup } from '../core/stats';
import { DEFAULT_INTERVAL, INTERVALS } from '../core/time';
import { COIN, Market } from '../store/proStore';
import { isCoinName } from '../../../utils/marketRegistry';
import { isMapId } from '../../../utils/mapSettlement';
import { IndicatorInstance, indicatorDef, indicatorsFromLink, indicatorsLink, parseIndicators, REMOVED_INDICATORS } from '../indicators/registry';
import type { ChartView } from './footprintSeries';
import type { FootprintStyle } from './layout';
import { type LabelDensity, parseDensity } from './labelPlacement';

/** Ustawienia wykresu Pro zapamiętywane w przeglądarce (tylko wygoda użytkownika — brak danych osobowych). */
export interface ChartSettings {
  /** Rynek perp Hyperliquid. */
  coin: Market;
  interval: string;
  view: ChartView;
  fpStyle: FootprintStyle;
  /** Wysokość wiersza footprintu (USD); 0 = automatycznie. */
  rowStep: number;
  imbalanceRatio: number;
  /** Najmniejsza wartość strony przewagi w wierszu nierównowagi (USD; przeliczana na jednostki rynku po cenie). */
  imbalanceMinUsd: number;
  stackedMin: number;
  showVolume: boolean;
  showDelta: boolean;
  showCvd: boolean;
  cvdReset: ResetMode;
  /**
   * Panele giełd: CVD Hyperliquid, Binance (perp i spot) i Bybit oraz zmiana OI z finansowaniem. Dane CEX pobiera
   * przeglądarka czytelnika, domyślnie wyłączone (regulaminy giełd).
   */
  showVenueCvd: boolean;
  showVenueOi: boolean;
  /** Tablica liczb pod wykresem i jej grupy wierszy (Binance i Bybit — połączenia przeglądarki czytelnika). */
  showStats: boolean;
  statGroups: StatGroup[];
  /** Pasek „Stan rynku” nad wykresem: zdanie z faktów i „skąd?”. */
  showState: boolean;
  /**
   * Zdanie „Stan rynku” rozwinięte w linii pod paskiem; brak (także w zapisie sprzed tego pola) — zwinięte do przycisku
   * „Stan”. Pole tylko dopisywane: zapis bez niego czyta się bez zmian.
   */
  stateOpen?: boolean;
  /** Strefy nierównowagi i aukcje w trybie „Historia” (wszystkie obrysami); brak — wyłączony. Pole tylko dopisywane. */
  zonesHistory?: true;
  /** Gęstość etykiet liczbowych na wykresie (0, 3, 5, wszystkie); brak — 5 na komputerze, 3 na telefonie. */
  labelDensity?: LabelDensity;
  /** Kontrast mapy ciepła arkusza (`liquidity.HEAT_CONTRAST`); brak — średni. Pole tylko dopisywane. */
  heatContrast?: HeatContrast;
  /** Wskaźniki na wykresie ceny. */
  showVwap: boolean;
  showVwapBands: boolean;
  showSessionVwap: boolean;
  showProfile: boolean;
  /** Profile sesji (na 1–4 h dób) z nagimi POC. */
  showPeriodProfiles: boolean;
  /** Rozwijający się POC i value area sesji (na 1–4 h doby), świeca po świecy. */
  showDevPoc: boolean;
  /** Profil każdej doby (wolumen, agresja z taśmy, czas TPO); zastępuje profile sesji. */
  showTpo: boolean;
  /** Kolor profilu doby ze zmiany OI na cenach (nowe i zamykane pozycje) zamiast agresji. */
  showTpoOi: boolean;
  tpoVolumeValue?: boolean;
  showLevels: boolean;
  /** Poziomy mapy z bloga HyperQuant (tekst autora, tylko BTC) i wybrana mapa; bez wyboru — najnowsza Mapa dnia z bieżącej doby UTC. */
  showBlogMap: boolean;
  blogMapId?: string;
  showSessions: boolean;
  showIb: boolean;
  showLiq: boolean;
  /**
   * Warstwa „Likwidacje” (`showLiq`): bez historii w czasie — same klastry bieżącej mapy. Domyślnie z historią (heatmapa
   * z migawek mapy skanera co 5 min, 7 dni); pole w zapisie tylko po wyłączeniu historii.
   */
  liqHistory?: false;
  /** Pozycje i duże zlecenia oczekujące największych kont (plik skanera, bez adresów). */
  showWhales: boolean;
  /** Strefy nierównowagi i niedokończone aukcje z footprintu. */
  showZones: boolean;
  showAuctions: boolean;
  /** Warstwy na żywo: mapa ciepła arkusza i bąble zleceń agresora. */
  showHeatmap: boolean;
  showBubbles: boolean;
  /** Serie małych zleceń i ściany makerów (z adresów w transakcjach). */
  showClashes: boolean;
  /** Duże zlecenia oczekujące w arkuszu (średnie zlecenie poziomu od progu). */
  showLots: boolean;
  /** Próg dużego zlecenia (USD); 0 = automatycznie z rynku. */
  bigTradeUsd: number;
  /** Panel taśmy zleceń (Time & Sales), jego filtr (USD) i dźwięk dużych zleceń. */
  showTape: boolean;
  tapeMinUsd: number;
  tapeSound: boolean;
  /** Klasyczne wskaźniki (EMA, RSI, ATR, Bollinger): instancje z parametrami i kolorem, w kolejności dodania. */
  indicators: IndicatorInstance[];
  /** Włączony zestaw paneli układu z zestawami (np. Absorpcja w Aukcji i otwarciu); brak — pierwszy zestaw układu. */
  panelSet?: string;
  /**
   * Instancje wskaźników (iid), które dodał zestaw paneli przy ostatnim przełączeniu: kolejne przełączenie zdejmuje tylko je,
   * więc własny wskaźnik użytkownika z tym samym iid zostaje. Brak — zapis ze wzorca zestawu (zestaw dodał swoje wskaźniki).
   */
  panelSetIids?: string[];
}

/**
 * Identyfikatory zestawów paneli układów (`panelSets` w stations.ts) do walidacji zapisu. Lista jest tutaj, bo
 * stations.ts importuje ten moduł; test pilnuje, że obie listy są równe.
 */
export const PANEL_SET_IDS = ['auction', 'absorption'] as const;

/**
 * Ustawienia startowe: świece mają być czytelne od pierwszej sekundy, więc na wykresie ceny tylko lekkie warstwy
 * (VWAP dnia, profil widocznego zakresu, poziomy dnia, otwarcia sesji). Mapa ciepła, bąble, wieloryby, ściany, duże
 * zlecenia w arkuszu, strefy, IB i profile sesji włącza się w „Wskaźnikach” albo w układach faz dnia
 * (z historią ostatniej doby bąble i mapa ciepła zakrywają świece całego widoku).
 */
export const DEFAULT_SETTINGS: ChartSettings = {
  coin: COIN,
  interval: DEFAULT_INTERVAL,
  view: 'footprint',
  fpStyle: 'bidask',
  rowStep: 0,
  imbalanceRatio: 3,
  imbalanceMinUsd: 2500,
  stackedMin: 3,
  showVolume: true,
  showDelta: true,
  showCvd: true,
  cvdReset: 'session',
  showVenueCvd: false,
  showVenueOi: false,
  showStats: false,
  statGroups: ['hl', 'tape'],
  showState: true,
  showVwap: true,
  showVwapBands: false,
  showSessionVwap: false,
  showProfile: true,
  showPeriodProfiles: false,
  showDevPoc: false,
  showTpo: false,
  showTpoOi: false,
  showLevels: true,
  showBlogMap: false,
  showSessions: true,
  showIb: false,
  showLiq: false,
  showWhales: false,
  showZones: false,
  showAuctions: false,
  showHeatmap: false,
  showBubbles: false,
  showClashes: false,
  showLots: false,
  bigTradeUsd: 0,
  showTape: false,
  tapeMinUsd: 10_000,
  tapeSound: false,
  indicators: [],
};

/**
 * Telefon (do 639 px): kilkadziesiąt świec na wąskim ekranie, więc tylko świece z VWAP, wolumen i CVD — bez panelu
 * delty, profilu, poziomów dnia i otwarć sesji.
 */
export const NARROW_PATCH = {
  showDelta: false,
  showProfile: false,
  showLevels: false,
  showSessions: false,
} satisfies Partial<ChartSettings>;

/** Panele pod wykresem ceny na telefonie w kolejności pierwszeństwa: widać najwyżej jeden, pierwszy włączony. */
export const PHONE_PANES = ['showCvd', 'showDelta', 'showVenueCvd', 'showVenueOi'] as const;
export type PhonePane = (typeof PHONE_PANES)[number];

/**
 * Ustawienia w użyciu na telefonie, niezależnie od zapisu: wykres ceny ma co najmniej 60% wysokości, więc pod nim
 * najwyżej jeden panel (pierwszy włączony z PHONE_PANES) i najwyżej jeden panel wskaźnika (pierwszy widoczny), bez
 * Tablicy liczb (jest karta „Liczby”). Wolumen rysuje się na dole wykresu ceny. Zapis zostaje bez zmian — na szerszym
 * ekranie wracają wszystkie panele.
 */
export function phoneSettings(s: ChartSettings): ChartSettings {
  const keep = PHONE_PANES.find((k) => s[k]) ?? null;
  const own = s.indicators.find((x) => x.visible && indicatorDef(x.id).pane === 'own');
  return {
    ...s,
    showStats: false,
    showCvd: keep === 'showCvd',
    showDelta: keep === 'showDelta',
    showVenueCvd: keep === 'showVenueCvd',
    showVenueOi: keep === 'showVenueOi',
    indicators: s.indicators.map((x) => (x !== own && x.visible && indicatorDef(x.id).pane === 'own' ? { ...x, visible: false } : x)),
  };
}

const KEY = 'hq.charts.v1';

const oneOf = <T>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
const numIn = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && v >= lo && v <= hi ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
/** Grupy Tablicy liczb w stałej kolejności, bez powtórzeń; pusta lub błędna lista → `fallback`. */
const groups = (v: unknown, fallback: StatGroup[]): StatGroup[] => {
  const g = Array.isArray(v) ? STAT_GROUPS.filter((x) => v.includes(x)) : [];
  return g.length > 0 ? g : fallback;
};

/**
 * Lista instancji zestawu paneli tylko z wskaźnikami, które jeszcze są na liście: usunięty wskaźnik zestawu nie zabiera
 * przy przełączeniu własnego, dodanego później z tym samym iid. Bez zmiany — ten sam obiekt.
 */
export function keepPanelSetIids(s: ChartSettings): ChartSettings {
  const ids = s.panelSetIids;
  if (!ids) return s;
  const kept = ids.filter((iid) => s.indicators.some((x) => x.iid === iid));
  return kept.length === ids.length ? s : { ...s, panelSetIids: kept };
}

/** Odczyt z walidacją każdego pola (stary lub uszkodzony zapis → wartości domyślne `d`). */
/** Kontrast mapy ciepła: miękki (tylko ściany), mocny (dawna skala, gęsta mapa); średni to brak pola. */
export type HeatContrast = 'soft' | 'strong';
const isHeatContrast = (v: unknown): v is HeatContrast => v === 'soft' || v === 'strong';

export function parseSettings(raw: unknown, d: ChartSettings = DEFAULT_SETTINGS): ChartSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const panelSet = oneOf<string | undefined>(r.panelSet, PANEL_SET_IDS, d.panelSet);
  // Mapa spoza pliku map (np. starsza niż 3 dni) to przy rysowaniu wybór domyślny; tu tylko format identyfikatora wpisu
  const blogMapId = isMapId(r.blogMapId) ? r.blogMapId : d.blogMapId;
  // Zapis sprzed warstwy „Mapa z bloga” (bez jej klucza) w panelu, którego wzorzec ma mapę zamiast poziomów dnia: oba pola
  // z wzorca — inaczej szósta warstwa i PDL dwa razy. Zapis z kluczem zostaje, jak go zapisał użytkownik; reszta pól bez zmian.
  const blogSwap = r.showBlogMap === undefined && d.showBlogMap && !d.showLevels;
  const indicators = Array.isArray(r.indicators) ? readIndicators(r.indicators) : d.indicators;
  // Instancje zestawu: teksty bez powtórzeń, tylko obecne na liście wskaźników; bez listy w zapisie — z `d`
  const iids = Array.isArray(r.panelSetIids) ? r.panelSetIids : d.panelSetIids;
  const panelSetIids = iids && [...new Set(iids.filter((x): x is string => typeof x === 'string' && indicators.some((i) => i.iid === x)))];
  return {
    coin: isCoinName(r.coin) ? r.coin : d.coin,
    interval: oneOf(r.interval, INTERVALS.map((i) => i.id), d.interval),
    view: oneOf(r.view, ['candles', 'footprint'] as const, d.view),
    fpStyle: oneOf(r.fpStyle, ['bidask', 'delta', 'volume'] as const, d.fpStyle),
    rowStep: numIn(r.rowStep, 0, 10_000, d.rowStep),
    imbalanceRatio: numIn(r.imbalanceRatio, 1.1, 10, d.imbalanceRatio),
    imbalanceMinUsd: numIn(r.imbalanceMinUsd, 0, 10_000_000, d.imbalanceMinUsd),
    stackedMin: numIn(r.stackedMin, 0, 10, d.stackedMin),
    showVolume: bool(r.showVolume, d.showVolume),
    showDelta: bool(r.showDelta, d.showDelta),
    showCvd: bool(r.showCvd, d.showCvd),
    cvdReset: oneOf(r.cvdReset, ['none', 'session', 'day', 'week'] as const, d.cvdReset),
    showVenueCvd: bool(r.showVenueCvd, d.showVenueCvd),
    showVenueOi: bool(r.showVenueOi, d.showVenueOi),
    showStats: bool(r.showStats, d.showStats),
    statGroups: groups(r.statGroups, d.statGroups),
    showState: bool(r.showState, d.showState),
    showVwap: bool(r.showVwap, d.showVwap),
    showVwapBands: bool(r.showVwapBands, d.showVwapBands),
    showSessionVwap: bool(r.showSessionVwap, d.showSessionVwap),
    showProfile: bool(r.showProfile, d.showProfile),
    showPeriodProfiles: bool(r.showPeriodProfiles, d.showPeriodProfiles),
    showDevPoc: bool(r.showDevPoc, d.showDevPoc),
    showTpo: bool(r.showTpo, d.showTpo),
    showTpoOi: bool(r.showTpoOi, d.showTpoOi),
    ...(typeof r.tpoVolumeValue === 'boolean' ? { tpoVolumeValue: r.tpoVolumeValue } : {}),
    showLevels: blogSwap ? d.showLevels : bool(r.showLevels, d.showLevels),
    showBlogMap: bool(r.showBlogMap, d.showBlogMap),
    showSessions: bool(r.showSessions, d.showSessions),
    showIb: bool(r.showIb, d.showIb),
    // Heatmapa likwidacji była osobną warstwą (`showLiqHeat`, 29.11.2026): włączona przenosi się na warstwę Likwidacje
    showLiq: bool(r.showLiq, d.showLiq) || r.showLiqHeat === true,
    showWhales: bool(r.showWhales, d.showWhales),
    showZones: bool(r.showZones, d.showZones),
    showAuctions: bool(r.showAuctions, d.showAuctions),
    showHeatmap: bool(r.showHeatmap, d.showHeatmap),
    showBubbles: bool(r.showBubbles, d.showBubbles),
    showClashes: bool(r.showClashes, d.showClashes),
    showLots: bool(r.showLots, d.showLots),
    bigTradeUsd: numIn(r.bigTradeUsd, 0, 100_000_000, d.bigTradeUsd),
    showTape: bool(r.showTape, d.showTape),
    tapeMinUsd: numIn(r.tapeMinUsd, 0, 100_000_000, d.tapeMinUsd),
    tapeSound: bool(r.tapeSound, d.tapeSound),
    indicators,
    // Bez zestawu i bez wybranej mapy pól nie ma (zapis i porównania ze wzorcem bez pustego klucza)
    ...(panelSet !== undefined ? { panelSet } : {}),
    ...(panelSetIids ? { panelSetIids } : {}),
    ...(blogMapId !== undefined ? { blogMapId } : {}),
    ...(parseDensity(r.labelDensity) !== undefined ? { labelDensity: parseDensity(r.labelDensity) } : d.labelDensity !== undefined ? { labelDensity: d.labelDensity } : {}),
    ...(isHeatContrast(r.heatContrast) ? { heatContrast: r.heatContrast } : d.heatContrast !== undefined ? { heatContrast: d.heatContrast } : {}),
    ...(r.zonesHistory === true ? { zonesHistory: true as const } : {}),
    ...(r.liqHistory === false ? { liqHistory: false as const } : {}),
    ...(typeof r.stateOpen === 'boolean' ? { stateOpen: r.stateOpen } : d.stateOpen !== undefined ? { stateOpen: d.stateOpen } : {}),
  };
}

/** Jednorazowa informacja o usuniętych wskaźnikach: 'pending' po wykryciu w zapisie, 'done' po zamknięciu. */
export const DROPPED_NOTICE_KEY = 'hq.charts.droppedNotice.v1';
export function noteDropped(dropped: readonly string[]): void {
  if (!dropped.some((id) => REMOVED_INDICATORS.includes(id))) return;
  try {
    if (localStorage.getItem(DROPPED_NOTICE_KEY) !== 'done') localStorage.setItem(DROPPED_NOTICE_KEY, 'pending');
  } catch {
    // Zablokowana pamięć — bez informacji
  }
}
function readIndicators(raw: unknown[]): IndicatorInstance[] {
  const { list, dropped } = parseIndicators(raw);
  noteDropped(dropped);
  return list;
}

/** Telefon: ekran do 639 px, także obrócony poziomo (niski ekran dotykowy). */
export const NARROW_QUERY = '(max-width: 639px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
export const isNarrow = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches;

/** Ustawienia startowe dla tego ekranu (na telefonie z `NARROW_PATCH`). */
export function startSettings(): ChartSettings {
  return isNarrow() ? { ...DEFAULT_SETTINGS, ...NARROW_PATCH } : DEFAULT_SETTINGS;
}

/**
 * Wersja zestawu warstw startowych. W wersji 2 część warstw przestała być włączona na starcie (na telefonie także
 * profil); zapis sprzed tej zmiany ma je zwykle włączone tylko dlatego, że takie były wartości
 * startowe, więc wracają do nowych wartości. Warstwy, których wartość startowa się nie zmieniła, i reszta ustawień
 * zostają z zapisu.
 */
const LAYERS_V = 2;
const RESET_IN_V2 = [
  'showStats',
  'showDelta',
  'showVwapBands',
  'showSessionVwap',
  'showProfile',
  'showPeriodProfiles',
  'showLevels',
  'showSessions',
  'showIb',
  'showLiq',
  'showWhales',
  'showZones',
  'showAuctions',
  'showHeatmap',
  'showBubbles',
  'showClashes',
  'showLots',
] as const;

/** Zapis ustawień sprzed wersji `LAYERS_V` bez pól warstw, których wartość startowa się zmieniła. */
export function migrateSaved(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || (raw as { layersV?: unknown }).layersV === LAYERS_V) return raw;
  const r = { ...(raw as Record<string, unknown>) };
  for (const k of RESET_IN_V2) delete r[k];
  return r;
}

/** Link do widoku: #charts?m=ETH&i=5m&v=footprint (rynek, interwał, rodzaj wykresu) i widoczne wskaźniki (&ind=ema(21);rsi(14)). */
export function hashFor(s: ChartSettings): string {
  const ind = indicatorsLink(s.indicators);
  return `#charts?m=${s.coin}&i=${s.interval}&v=${s.view}${ind ? `&ind=${ind}` : ''}`;
}

/** Ustawienia z linku do widoku; pola spoza listy dozwolonych wartości są pomijane. */
export function settingsFromHash(hash: string): Partial<ChartSettings> {
  const q = new URLSearchParams(hash.split('?')[1] ?? '');
  const out: Partial<ChartSettings> = {};
  const m = q.get('m');
  const i = q.get('i');
  const v = q.get('v');
  if (isCoinName(m)) out.coin = m;
  if (i && INTERVALS.some((x) => x.id === i)) out.interval = i;
  if (v === 'candles' || v === 'footprint') out.view = v;
  const ind = indicatorsFromLink(q.get('ind') ?? '');
  if (ind.length > 0) out.indicators = ind;
  return out;
}

/** Klucz zapisu panelu sprzed układów faz (dawna stacja Start): dziś tylko do odczytu przy migracji kart. */
export const panelKey = (panel: number) => (panel === 0 ? KEY : `${KEY}.p${panel}`);

/** Ustawienia panelu; bez zapisu — `fallback` (domyślnie wartości startowe). */
export function loadSettings(key = KEY, fallback: ChartSettings = startSettings()): ChartSettings {
  try {
    const s = localStorage.getItem(key);
    return parseSettings(s ? migrateSaved(JSON.parse(s)) : null, fallback);
  } catch {
    return fallback;
  }
}

/** Zapis ustawień jako tekst (z wersją zestawu warstw, więc odczyt nie zdejmuje warstw jak w zapisie sprzed wersji 2). */
export const settingsJson = (s: ChartSettings): string => JSON.stringify({ ...s, layersV: LAYERS_V });

export function saveSettings(s: ChartSettings, key = KEY): void {
  try {
    localStorage.setItem(key, settingsJson(s));
  } catch {
    // Prywatne okno albo zablokowana pamięć — ustawienia działają do końca sesji
  }
}

// ───────────────────────── układ ─────────────────────────

/** Liczba wykresów obok siebie: 1, 2 (obok siebie) albo 4 (2 × 2). */
export type ChartLayout = 1 | 2 | 4;

export const parseLayout = (v: unknown): ChartLayout => (v === 2 || v === 4 ? v : 1);
