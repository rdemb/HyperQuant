import type {
  AutoscaleInfo,
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import { fmtCompact } from '../../../ui/format';
import { fmtLiqAge } from '../core/liqAge';
import { spreadTags } from '../../orderflow/renderer';
import type { Box } from './labelPlacement';
import { selectDays, selectSessions } from './levelsSelect';
import { PROFILE_FIELD_MAX, fullFrom, nearestNaked, rectShare } from './profileSelect';
import { type IbDraw, ibObjects, selectIbs } from './ibSelect';
import { baseTick } from '../core/footprintBar';
import {
  DayLevels,
  DevelopingLevels,
  IB_EXTENSIONS,
  IndicatorScope,
  InitialBalance,
  LiqLevel,
  VolumeProfile,
  VwapPoint,
  dayLevels,
  developingProfile,
  indicatorScope,
  initialBalances,
  nakedPocs,
  periodRanges,
  volumeProfile,
  vwapFrom,
} from '../core/indicators';
import { SESSION_LABEL, sessionsBetween } from '../core/sessions';
import { DAY } from '../core/time';
import { type WhaleLayer, groupWhaleOrders } from '../../../utils/whaleLayer';
import type { Candle } from '../hl/parse';
import type { ProBar } from '../store/proStore';
import type { ValueKind, ValueRef } from '../core/valueReference';
import { autoRowStep, fmtPx } from './layout';
import type { ChartSettings } from './settings';
import { MONO, PRO, rgba } from './theme';
import { lang, tr } from '../../../i18n';
import { type DeskMarket, deskMarketOf } from '../../../config/deskMarkets';
import { closedSpans } from '../../../utils/underlying';
import { shownLvn } from '../core/lvn';
import { type PeriodLvn, periodLvn } from '../core/periodLvn';
import { lvnLabel } from './lvnText';

/**
 * Warstwa wskaźników nad główną serią: VWAP z pasmami ±1σ i ±2σ, VWAP sesji, profil wolumenu widocznego
 * zakresu z POC i value area, profile sesji (albo dób) z nagimi POC, rozwijający się POC i value area, poziomy dnia (PDH, PDL, otwarcie),
 * otwarcia sesji, initial balance z rozszerzeniami, klastry likwidacji i wieloryby. Wypełnienia i profil leżą pod świecami, linie i etykiety nad nimi.
 * Geometria liczona w `updateAllViews` (współrzędne ekranu), rysowanie w pikselach urządzenia.
 */

export type IndicatorToggles = Pick<
  ChartSettings,
  | 'showVwap'
  | 'showVwapBands'
  | 'showSessionVwap'
  | 'showProfile'
  | 'showPeriodProfiles'
  | 'showDevPoc'
  | 'showLevels'
  | 'showSessions'
  | 'showIb'
  | 'showLiq'
  | 'showWhales'
>;

/** Wieloryby rynku z pliku skanera (pozycje i zlecenia od największych). */
export type WhaleView = Pick<WhaleLayer['markets'][string], 'positions' | 'orders'>;

/** Wartości wskaźników świecy pod krzyżem (legenda). */
export interface IndicatorValues {
  vwap: VwapPoint | null;
  svwap: VwapPoint | null;
  /** Okres głównego VWAP (doba albo tydzień). */
  anchor: IndicatorScope['vwapAnchor'];
}

/** Podpisy zacienienia okresów bez notowań rynku bazowego. */
const PLATFORM_CLOSED = tr('cena platformy: rynek bazowy zamknięty', 'platform price: underlying market closed');
const PLATFORM_BREAK = tr('cena platformy: przerwa', 'platform price: break');

const K = {
  platform: rgba(PRO.ink3, 0.14),
  platformText: rgba(PRO.ink3, 0.9),
  vwap: PRO.vwap,
  vwapBand1: rgba(PRO.vwap, 0.06),
  vwapBand2: rgba(PRO.vwap, 0.03),
  vwapEdge1: rgba(PRO.vwap, 0.32),
  vwapEdge2: rgba(PRO.vwap, 0.18),
  svwap: PRO.svwap,
  level: PRO.level,
  dayOpen: rgba(PRO.ink2, 0.6),
  // IB we własnym kolorze (zieleń): wcześniej series-1, prawie ten sam lazur co świece kupna
  ib: PRO.ib,
  ibFill: rgba(PRO.ib, 0.08),
  ibLine: rgba(PRO.ib, 0.75),
  ibExt: rgba(PRO.ib, 0.5),
  session: rgba(PRO.ink3, 0.38),
  sessionText: rgba(PRO.ink3, 0.9),
  vpOut: rgba(PRO.profileOut, 0.5),
  vpVa: rgba(PRO.profileVa, 0.7),
  vpPoc: rgba(PRO.profilePoc, 0.85),
  pocLine: rgba(PRO.profilePoc, 0.5),
  vaLine: rgba(PRO.ink2, 0.4),
  spOut: rgba(PRO.profileOut, 0.42),
  spVa: rgba(PRO.profileVa, 0.6),
  spPocLine: PRO.profilePoc,
  lvn: rgba(PRO.ink2, 0.7),
  lva: rgba(PRO.ink3, 0.12),
  lvnText: PRO.ink2,
  nPocLine: PRO.nakedPoc,
  devPoc: rgba(PRO.pocFrame, 0.85),
  devVa: rgba(PRO.pocFrame, 0.4),
  liqLong: PRO.sellInk,
  liqShort: PRO.buyInk,
  liqLongLine: rgba(PRO.sellInk, 0.55),
  liqShortLine: rgba(PRO.buyInk, 0.55),
  whaleLong: PRO.buyInk,
  whaleShort: PRO.sellInk,
  whaleLongLine: rgba(PRO.buyInk, 0.45),
  whaleShortLine: rgba(PRO.sellInk, 0.45),
  whaleLiq: PRO.warn,
  whaleLiqLine: rgba(PRO.warn, 0.45),
  // Migawka skanera starsza niż 2 min: te same kolory przygaszone (plan 59, E8)
  whaleLongOld: rgba(PRO.buyInk, 0.5),
  whaleShortOld: rgba(PRO.sellInk, 0.5),
  whaleLongLineOld: rgba(PRO.buyInk, 0.22),
  whaleShortLineOld: rgba(PRO.sellInk, 0.22),
  whaleLiqOld: rgba(PRO.warn, 0.5),
  whaleLiqLineOld: rgba(PRO.warn, 0.22),
  tagBg: rgba(PRO.bg, 0.88),
  axisText: PRO.page,
} as const;

const DASH = { none: [] as number[], level: [6, 4], dot: [2, 3], session: [3, 4], ext: [4, 4], liq: [1, 3], whale: [8, 3, 2, 3] };
/** Wieloryby: tyle największych pozycji i grup zleceń w widoku; zlecenie to kreska tej długości przy prawej krawędzi (px). */
const WHALE_POSITIONS = 4;
const WHALE_ORDERS = 6;
const WHALE_TICK_PX = 56;
/** Profil widocznego zakresu: szerokość jako ułamek panelu (z ograniczeniami w px) i minimalna wysokość wiersza. */
const PROFILE_WIDTH = 0.2;
const PROFILE_MIN_PX = 56;
const PROFILE_MAX_PX = 200;
const PROFILE_ROW_PX = 4;
/** Profil sesji: najwyżej taki ułamek szerokości okresu i tyle px (świece obok zostają czytelne); nagie POC — najwyżej tyle ostatnich. */
const PERIOD_PROFILE_WIDTH = 0.25;
const PERIOD_PROFILE_MAX_PX = 120;
/** Od tylu widocznych świec VWAP wchodzi do autoskali. */
const AUTOSCALE_MIN_BARS = 40;
/** VWAP wchodzi do autoskali, gdy rozciąga zakres świec najwyżej tyle razy (świece zachowują ≥ 2/3 wysokości panelu). */
const AUTOSCALE_MAX_STRETCH = 1.5;
/** Wysokość etykiety przy prawej krawędzi (px); etykiety rozsuwane co TAG_H + 1 w granicach [TAG_H / 2, H − TAG_H / 2]. */
export const TAG_H = 15;

/**
 * Zakres VWAP do autoskali widocznych świec [start, end] (pozycje logiczne). Przy zbliżeniu (mniej niż AUTOSCALE_MIN_BARS
 * świec) skala należy do ceny, żeby komórki footprintu nie malały. VWAP odległy od ceny (rozciągałby zakres świec ponad
 * AUTOSCALE_MAX_STRETCH razy) też zostaje poza skalą — świece zachowują wysokość, a etykieta VWAP stoi przy krawędzi osi.
 */
export function vwapAutoscale(
  bars: readonly ProBar[],
  lines: readonly (readonly (VwapPoint | null)[] | null)[],
  start: number,
  end: number
): { minValue: number; maxValue: number } | null {
  if (end - start < AUTOSCALE_MIN_BARS) return null;
  const a = Math.max(0, Math.ceil(start));
  let vMin = Number.POSITIVE_INFINITY;
  let vMax = Number.NEGATIVE_INFINITY;
  for (const line of lines) {
    if (!line) continue;
    for (let i = a, b = Math.min(line.length - 1, Math.floor(end)); i <= b; i++) {
      const p = line[i];
      if (!p) continue;
      if (p.vwap < vMin) vMin = p.vwap;
      if (p.vwap > vMax) vMax = p.vwap;
    }
  }
  if (!(vMin <= vMax)) return null;
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = a, b = Math.min(bars.length - 1, Math.floor(end)); i <= b; i++) {
    const c = bars[i].candle;
    if (c.l < lo) lo = c.l;
    if (c.h > hi) hi = c.h;
  }
  if (lo <= hi && Math.max(hi, vMax) - Math.min(lo, vMin) > AUTOSCALE_MAX_STRETCH * (hi - lo)) return null;
  return { minValue: vMin, maxValue: vMax };
}

/**
 * Współrzędna ceny poza panelem wysokości `H` (VWAP poza autoskalą): przypięta do krawędzi z odstępem `pad`
 * i strzałką w stronę ceny, żeby linia odniesienia nie znikała z oczu. W panelu bez zmian.
 */
export function pinnedEdge(y: number, H: number, pad: number): { y: number; arrow: '' | '↑' | '↓' } {
  if (y < 0) return { y: pad, arrow: '↑' };
  if (y > H) return { y: H - pad, arrow: '↓' };
  return { y, arrow: '' };
}

/** Pozycja logiczna chwili `t` na osi świec co `ms`: indeks świecy plus ułamek jej trwania (także przed i za danymi). */
export function logicalOfTime(bars: readonly { t: number }[], t: number, ms: number): number {
  const n = bars.length;
  if (n === 0) return Number.NaN;
  if (t < bars[0].t) return (t - bars[0].t) / ms;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  const into = t - bars[lo].t;
  return lo + (lo === n - 1 ? into : Math.min(into, ms)) / ms;
}

// ───────────────────────── scena ─────────────────────────

interface HLine {
  x0: number;
  x1: number;
  y: number;
  color: string;
  dash: number[];
}
interface VLine {
  x: number;
  color: string;
  dash: number[];
}
interface Poly {
  /** Pary x, y. */
  pts: number[];
  color: string;
  width: number;
  dash?: number[];
}
interface Fill {
  pts: number[];
  color: string;
}
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}
interface Text {
  x: number;
  y: number;
  text: string;
  color: string;
  align: CanvasTextAlign;
  /** Tło pod napisem (podpis na linii). */
  bg?: boolean;
}
/** Etykieta przy prawej krawędzi: y linii, tekst, kolor znacznika (pasek) i tekstu; `ink` — inny kolor tekstu. */
export interface Tag {
  y: number;
  text: string;
  color: string;
  ink?: string;
}

/**
 * Podpisy innej warstwy przy prawej krawędzi (mapa z bloga), rozsuwane razem z etykietami wskaźników: pasek w kolorze
 * `color`, tekst w kolorze tuszu poziomu, nad najwyższym widocznym — etykieta grupy `head`.
 */
export interface EdgeTags {
  color: string;
  head: string;
  headInk: string;
  items: readonly { price: number; text: string; ink: string }[];
}

/** Etykiety `e` dla poziomów w widoku (y z ceny przez `Y`); etykieta grupy pierwsza, tuż nad najwyższą (nie wyżej niż y = 0). */
export function edgeTagsIn(e: EdgeTags, Y: (p: number) => number, H: number): Tag[] {
  const out: Tag[] = [];
  let top = Number.POSITIVE_INFINITY;
  for (const it of e.items) {
    const y = Y(it.price);
    if (!(y >= 0 && y <= H)) continue;
    out.push({ y, text: it.text, color: e.color, ink: it.ink });
    if (y < top) top = y;
  }
  // Pierwsza w kolejności i nie niżej niż najwyższy poziom: po rozsunięciu zostaje nad nim
  if (out.length > 0) out.unshift({ y: Math.max(0, top - (TAG_H + 1)), text: e.head, color: e.color, ink: e.headInk });
  return out;
}

/** Etykiety w panelu wysokości `H`: tylko widoczne, po y, rozsunięte co TAG_H + 1 w granicach [TAG_H / 2, H − TAG_H / 2]. */
export function placeTags(tags: readonly Tag[], H: number): { tags: Tag[]; ys: number[] } {
  const shown = tags.filter((g) => g.y >= 0 && g.y <= H).sort((a, b) => a.y - b.y);
  return { tags: shown, ys: spreadTags(shown.map((g) => g.y), TAG_H + 1, TAG_H / 2, H - TAG_H / 2) };
}

interface Scene {
  fills: Fill[];
  rects: Rect[];
  vlines: VLine[];
  hlines: HLine[];
  polys: Poly[];
  texts: Text[];
  tags: Tag[];
  /** Przesunięte etykiety (po rozsunięciu). */
  tagYs: number[];
  /** Prawa krawędź wskaźników (px CSS); 0 = krawędź panelu. */
  right: number;
}

const emptyScene = (): Scene => ({ fills: [], rects: [], vlines: [], hlines: [], polys: [], texts: [], tags: [], tagYs: [], right: 0 });

class AxisLabel implements ISeriesPrimitiveAxisView {
  y = 0;
  label = '';
  on = false;
  constructor(private readonly bg: string) {}
  coordinate(): number {
    return this.y;
  }
  text(): string {
    return this.label;
  }
  textColor(): string {
    return K.axisText;
  }
  backColor(): string {
    return this.bg;
  }
  visible(): boolean {
    return this.on;
  }
}

interface ProfileCache {
  key: string;
  profile: VolumeProfile | null;
}

/** Profil okresu z pamięci: przeliczany tylko, gdy zmieni się krok albo któraś świeca okresu. */
interface PeriodCache {
  step: number;
  refs: readonly ProBar[];
  profile: VolumeProfile | null;
}

/** Rozwijający się POC okresu z pamięci (te same zasady co profil okresu). */
interface DevCache {
  step: number;
  refs: readonly ProBar[];
  levels: (DevelopingLevels | null)[];
}

const sameRefs = (refs: readonly ProBar[], bars: readonly ProBar[], from: number, to: number): boolean => {
  if (refs.length !== to - from + 1) return false;
  for (let k = 0; k < refs.length; k++) if (refs[k] !== bars[from + k]) return false;
  return true;
};

/** Kolory warstwy wielorybów; `old` (migawka starsza niż 2 min) — te same przygaszone (plan 59, E8). */
export function whaleInks(old: boolean): { long: string; short: string; longLine: string; shortLine: string; liq: string; liqLine: string } {
  return old
    ? { long: K.whaleLongOld, short: K.whaleShortOld, longLine: K.whaleLongLineOld, shortLine: K.whaleShortLineOld, liq: K.whaleLiqOld, liqLine: K.whaleLiqLineOld }
    : { long: K.whaleLong, short: K.whaleShort, longLine: K.whaleLongLine, shortLine: K.whaleShortLine, liq: K.whaleLiq, liqLine: K.whaleLiqLine };
}

export class IndicatorOverlay implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;

  private toggles: IndicatorToggles;
  private bars: readonly ProBar[] = [];
  private candles: Candle[] = [];
  // Liczba i ostatnia świeca źródła VWAP przy ostatnim przeliczeniu (tablica serii zmienia się w miejscu)
  private fineN = 0;
  private fineLast: Candle | undefined;
  private ms = 60_000;
  private scope: IndicatorScope = indicatorScope(60_000);
  private vwap: (VwapPoint | null)[] = [];
  private svwap: (VwapPoint | null)[] = [];
  private ibs: InitialBalance[] = [];
  /** Po każdej scenie profili okresów: liczba obiektów i udział pola pod słupkami (pomiar układu czyta je z wykresu). */
  onPeriods: ((c: { objects: number; area: number }) => void) | null = null;
  /**
   * POC i value area okresu z jednego źródła wartości (`valueReference`, jak pasek Rama dnia); null — okres poza zasięgiem
   * źródła (wtedy POC i value area z profilu świec wykresu).
   */
  valueOf: ((kind: ValueKind, start: number) => ValueRef | null) | null = null;
  /** Wartość ostatniego zamkniętego okresu z ostatniej sceny (plakietka warstwy: z taśmy LIVE, ze świec MODEL). */
  periodValue: ValueRef | null = null;
  /** Na ekranie są okresy z POC i value area z profilu świec wykresu (poza zasięgiem jednego źródła). */
  periodFallback = false;
  /** Zakresy początkowe do rysowania (bieżąca i poprzednia sesja, `selectIbs`). */
  private ibDraws: IbDraw[] = [];
  /** Po każdej scenie: liczba obiektów zakresu początkowego na ekranie (pomiar układu czyta ją z wykresu). */
  onIb: ((n: number) => void) | null = null;
  /** Po każdej scenie: linie poziomów dnia i linie otwarć sesji na ekranie oraz interwał (pomiar układu czyta je z wykresu). */
  onLevels: ((levels: number, sessions: number, intervalMs: number) => void) | null = null;
  private daily: readonly Candle[] = [];
  private days: DayLevels[] = [];
  private liq: LiqLevel[] = [];
  private whales: WhaleView | null = null;
  private whalesOld = false;
  private profileCache: ProfileCache = { key: '', profile: null };
  private profileBars: readonly ProBar[] | null = null;
  private periodCache = new Map<number, PeriodCache>();
  private devCache = new Map<number, DevCache>();
  /** LVN po testach profili okresów (bieżący i poprzedni): przeliczane tylko po zmianie zamkniętych świec okresu. */
  private lvnCache = new Map<number, { refs: readonly ProBar[]; res: PeriodLvn | null }>();
  /** Chwila danych (świeca w toku nie wchodzi do LVN okresu). */
  private now = Number.POSITIVE_INFINITY;
  private rightInset = 0;
  /** Telefon: podpisy wielorybów tylko dotkniętej linii (klucz linii), reszta bez podpisu. */
  private compact = false;
  private whaleSel = '';
  private whaleHits: { y: number; key: string }[] = [];
  private edge: (() => EdgeTags | null) | null = null;
  private scene: Scene = emptyScene();
  /** Rynek desku wykresu: na rynkach HIP-3 okresy bez notowań rynku bazowego są zacienione (cena platformy). */
  private market: DeskMarket | null = null;
  /** Prostokąty narysowanych podpisów (px CSS panelu) z ostatniej klatki: etykiety liczbowe innych warstw je omijają. */
  private drawn: Box[] = [];

  private readonly axisVwap = new AxisLabel(K.vwap);
  private readonly axisSvwap = new AxisLabel(K.svwap);
  private readonly axisPoc = new AxisLabel(rgba(PRO.ink2, 0.9));
  private readonly axisViews: readonly ISeriesPrimitiveAxisView[] = [this.axisPoc, this.axisSvwap, this.axisVwap];
  private readonly views: readonly IPrimitivePaneView[];
  /** Format ceny podpisów (VWAP, poziomy, IB, POC): tick rynku wykresu z szDecimals (ustawia kontroler). */
  fmtPx: (p: number) => string = fmtPx;
  /** Tick bazowy wierszy profili: z szDecimals rynku wykresu (ustawia kontroler). */
  tickOf: (px: number) => number = baseTick;

  constructor(toggles: IndicatorToggles) {
    this.toggles = toggles;
    const under: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => drawUnder(context, this.scene, hr, vr)),
    };
    const over: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) =>
          {
            this.drawn = drawOver(context, this.scene, hr, vr, bitmapSize.width, bitmapSize.height);
          }
        ),
    };
    this.views = [
      { zOrder: () => 'bottom', renderer: () => under },
      { zOrder: () => 'normal', renderer: () => over },
    ];
  }

  /** Środki etykiet wskaźników na osi ceny (VWAP, VWAP sesji, POC), które teraz widać. */
  axisYs(): number[] {
    return [this.axisVwap, this.axisSvwap, this.axisPoc].filter((a) => a.on).map((a) => a.y);
  }

  /** Podpisy poziomów i profilu narysowane w tej klatce (px CSS panelu). */
  occupied(): readonly Box[] {
    return this.drawn;
  }

  attached(p: SeriesAttachedParameter<Time>): void {
    this.chart = p.chart;
    this.series = p.series;
    this.requestUpdate = p.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axisViews;
  }

  setToggles(t: IndicatorToggles): void {
    this.toggles = t;
    this.requestUpdate?.();
  }

  /**
   * Świece wykresu i świece źródła VWAP (`fine`, zob. ProStore.vwapCandles); wskaźniki z historii liczone od nowa tylko
   * po zmianie którejś świecy z API. `now` — chwila danych: zakres początkowy wybija tylko świeca zamknięta.
   */
  setBars(bars: readonly ProBar[], intervalMs: number, fine: readonly Candle[] = [], now = Number.POSITIVE_INFINITY): void {
    this.bars = bars;
    this.now = now;
    let changed = intervalMs !== this.ms || bars.length !== this.candles.length || fine.length !== this.fineN || fine.at(-1) !== this.fineLast;
    for (let i = bars.length - 1; i >= 0 && !changed; i--) changed = bars[i].candle !== this.candles[i];
    if (changed) {
      this.ms = intervalMs;
      this.scope = indicatorScope(intervalMs);
      this.candles = bars.map((b) => b.candle);
      this.fineN = fine.length;
      this.fineLast = fine.at(-1);
      this.vwap = vwapFrom(bars, fine, intervalMs, this.scope.vwapAnchor);
      this.svwap = this.scope.sessionVwap ? vwapFrom(bars, fine, intervalMs, 'session') : [];
      this.ibs = this.scope.ib ? initialBalances(bars, intervalMs) : [];
    }
    this.ibDraws = selectIbs(this.ibs, bars, intervalMs, now);
    this.requestUpdate?.();
  }

  /** Rynek wykresu (nazwa Hyperliquid): z konfiguracji rynków desku; poza nią bez zacienienia. */
  setMarket(coin: string): void {
    const m = deskMarketOf(coin);
    if (m === this.market) return;
    this.market = m;
    this.requestUpdate?.();
  }

  setDaily(daily: readonly Candle[]): void {
    if (daily === this.daily) return;
    this.daily = daily;
    this.days = dayLevels(daily);
    this.requestUpdate?.();
  }

  /** Pas przy prawej krawędzi panelu zajęty przez drabinę DOM (px). */
  setRightInset(px: number): void {
    this.rightInset = px;
    this.requestUpdate?.();
  }

  setCompact(on: boolean): void {
    this.compact = on;
    this.whaleSel = '';
    this.requestUpdate?.();
  }

  /** Telefon: dotknięcie przy linii wieloryba (±`tol` px) pokazuje jej podpis, kolejne dotknięcie obok go chowa. */
  pickWhale(y: number, tol = 12): boolean {
    if (!this.compact) return false;
    let best: { y: number; key: string } | null = null;
    for (const h of this.whaleHits) if (Math.abs(h.y - y) <= tol && (!best || Math.abs(h.y - y) < Math.abs(best.y - y))) best = h;
    const key = best && best.key !== this.whaleSel ? best.key : '';
    const changed = key !== this.whaleSel;
    this.whaleSel = key;
    if (changed) this.requestUpdate?.();
    return best !== null;
  }

  setLiq(levels: LiqLevel[]): void {
    this.liq = levels;
    this.requestUpdate?.();
  }

  /** Źródło podpisów innej warstwy przy prawej krawędzi (mapa z bloga): rozsuwane razem z etykietami wskaźników. */
  setEdgeTags(src: (() => EdgeTags | null) | null): void {
    this.edge = src;
    this.requestUpdate?.();
  }

  /** `old` — migawka starsza niż 2 min: warstwa przygaszona (wiek w legendzie), ukryta po 20 min jak dotąd. */
  setWhales(w: WhaleView | null, old = false): void {
    this.whales = w;
    this.whalesOld = old;
    this.requestUpdate?.();
  }

  valuesAt(i: number): IndicatorValues {
    const t = this.toggles;
    return {
      vwap: t.showVwap ? (this.vwap[i] ?? null) : null,
      svwap: t.showSessionVwap ? (this.svwap[i] ?? null) : null,
      anchor: this.scope.vwapAnchor,
    };
  }

  /** VWAP blisko ceny mieści się w autoskali (`vwapAutoscale`); pasma nie — świece zachowują wysokość. */
  autoscaleInfo(start: Logical, end: Logical): AutoscaleInfo | null {
    const t = this.toggles;
    const range = vwapAutoscale(this.bars, [t.showVwap ? this.vwap : null, t.showSessionVwap ? this.svwap : null], start, end);
    return range ? { priceRange: range } : null;
  }

  updateAllViews(): void {
    this.scene = this.buildScene();
  }

  // ───────────────────────── geometria ─────────────────────────

  private buildScene(): Scene {
    const s = emptyScene();
    this.axisVwap.on = this.axisSvwap.on = this.axisPoc.on = false;
    const chart = this.chart;
    const series = this.series;
    const bars = this.bars;
    const n = bars.length;
    if (!chart || !series || n === 0) return s;
    const ts = chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    const xa = ts.logicalToCoordinate(0 as Logical);
    const xb = ts.logicalToCoordinate(1 as Logical);
    if (!range || xa === null || xb === null) return s;
    const sp = xb - xa;
    const pane = chart.paneSize(0);
    // Przy prawej krawędzi może stać drabina DOM — wskaźniki kończą się przed nią
    const W = pane.width - this.rightInset;
    const H = pane.height;
    if (!(W > 0) || !(H > 0) || !(sp > 0)) return s;
    s.right = W;
    const X = (logical: number) => xa + logical * sp;
    const Y = (p: number) => series.priceToCoordinate(p) ?? Number.NaN;
    const ms = this.ms;
    const edge = (t: number) => X(logicalOfTime(bars, t, ms)) - sp / 2;
    const vf = Math.max(0, Math.ceil(range.from));
    const vt = Math.min(n - 1, Math.floor(range.to));
    if (vt < vf) return s;
    const from = Math.max(0, vf - 1);
    const to = Math.min(n - 1, vt + 1);
    const visFrom = bars[vf].t;
    const visTo = bars[vt].t + ms;
    const lastT = bars[n - 1].t;
    const t = this.toggles;
    const sc = this.scope;

    // Cena platformy (projekt 60, Q2): na rynku HIP-3 okresy, gdy rynek bazowy nie notuje, zacienione pod wszystkim
    if (this.market && this.market.underlying.calendar !== 'crypto') {
      for (const c of closedSpans(this.market, visFrom, visTo)) {
        const x0 = Math.max(0, edge(c.from));
        const x1 = Math.min(W, edge(c.to));
        if (!(x1 - x0 >= 1)) continue;
        s.rects.push({ x: x0, y: 0, w: x1 - x0, h: H, color: K.platform });
        if (x1 - x0 >= 96) s.texts.push({ x: x0 + 6, y: H - 24, text: c.kind === 'break' ? PLATFORM_BREAK : PLATFORM_CLOSED, color: K.platformText, align: 'left' });
      }
    }

    // Profil widocznego zakresu (pod świecami, przy prawej krawędzi) i profile sesji od ich początku
    const step = this.rowStep(bars, vt, Y);
    const pw = Math.round(Math.min(PROFILE_MAX_PX, Math.max(PROFILE_MIN_PX, W * PROFILE_WIDTH)));
    if (t.showProfile && step > 0) this.sceneProfile(s, bars, vf, vt, W, pw, step, Y);
    if (t.showPeriodProfiles && sc.periodProfile && step > 0) {
      const r0 = s.rects.length;
      const objects = this.scenePeriods(s, bars, sc.periodProfile, step, visFrom, visTo, W, edge, Y);
      this.onPeriods?.({ objects, area: rectShare(s.rects.slice(r0), W, H) });
    } else {
      this.periodCache.clear();
      this.lvnCache.clear();
      this.periodValue = null;
      this.periodFallback = false;
      this.onPeriods?.({ objects: 0, area: 0 });
    }
    if (t.showDevPoc && sc.periodProfile && step > 0) this.sceneDeveloping(s, bars, sc.periodProfile, step, visFrom, visTo, X, Y);
    else this.devCache.clear();

    // VWAP sesji pod VWAP dnia (w sesji azjatyckiej oba zaczynają się o 00:00 UTC i się pokrywają)
    if (t.showSessionVwap && sc.sessionVwap) {
      const last = this.sceneVwap(s, this.svwap, from, to, X, Y, K.svwap, 1.2, false);
      if (last) {
        // Poza autoskalą (daleko od ceny) etykiety stoją przy krawędzi ze strzałką (`pinnedEdge`)
        const pin = pinnedEdge(Y(last.vwap), H, TAG_H / 2);
        const arrow = pin.arrow ? `${pin.arrow} ` : '';
        this.axisSvwap.on = true;
        this.axisSvwap.y = pin.y;
        this.axisSvwap.label = `${arrow}${this.fmtPx(last.vwap)}`;
        s.tags.push({ y: pin.y, text: `${arrow}VWAP S`, color: K.svwap });
      }
    }
    if (t.showVwap) {
      const last = this.sceneVwap(s, this.vwap, from, to, X, Y, K.vwap, 1.6, t.showVwapBands);
      if (last) {
        const pin = pinnedEdge(Y(last.vwap), H, TAG_H / 2);
        const arrow = pin.arrow ? `${pin.arrow} ` : '';
        this.axisVwap.on = true;
        this.axisVwap.y = pin.y;
        this.axisVwap.label = `${arrow}${this.fmtPx(last.vwap)}`;
        s.tags.push({ y: pin.y, text: `${arrow}${sc.vwapAnchor === 'week' ? tr('VWAP T', 'VWAP W') : 'VWAP'}`, color: K.vwap });
      }
    }

    // Otwarcia sesji (`selectSessions`): pionowe linie bieżącej i poprzedniej doby, nazwa przy trzech ostatnich
    let sessionLines = 0;
    if (t.showSessions && sc.sessions) {
      for (const { session: ses, label } of selectSessions(lastT)) {
        if (ses.start < visFrom || ses.start >= visTo) continue;
        const x = edge(ses.start);
        if (x < 0 || x > W) continue;
        sessionLines++;
        s.vlines.push({ x, color: K.session, dash: DASH.session });
        if (label) s.texts.push({ x: x + 4, y: H - 8, text: ses.id === 'ny' ? 'NY' : SESSION_LABEL[ses.id], color: K.sessionText, align: 'left' });
      }
    }

    // Poziomy dnia (`selectDays`): bieżący dzień do prawej krawędzi z etykietami, poprzedni (poniżej 4h) w swoich granicach
    let levelLines = 0;
    if (t.showLevels && sc.levels) {
      for (const { day: d, current } of selectDays(this.days, lastT, ms)) {
        if (d.t + DAY <= visFrom || d.t >= visTo) continue;
        const x0 = Math.max(0, edge(d.t));
        const x1 = current ? W : Math.min(W, edge(d.t + DAY));
        if (x1 <= x0) continue;
        const lv: [number, string, string, number[]][] = [
          [d.pdh, 'PDH', K.level, DASH.level],
          [d.pdl, 'PDL', K.level, DASH.level],
          [d.open, tr('Otwarcie dnia', 'Daily open'), K.dayOpen, DASH.dot],
        ];
        for (const [px, name, color, dash] of lv) {
          const y = Y(px);
          if (!Number.isFinite(y)) continue;
          levelLines++;
          s.hlines.push({ x0, x1, y, color, dash });
          if (current) s.tags.push({ y, text: `${name} ${this.fmtPx(px)}`, color: color === K.dayOpen ? PRO.ink2 : K.level });
        }
      }
    }
    this.onLevels?.(levelLines, sessionLines, ms);

    // Zakres początkowy (initial balance, `selectIbs`): bieżąca sesja — prostokąt pierwszej godziny, szczyt i dołek z
    // etykietami, rozszerzenia po stronie pierwszego zamknięcia poza zakresem; poprzednia — same linie szczytu i dołka
    let ibCount = 0;
    if (t.showIb && sc.ib) {
      for (const d of this.ibDraws) {
        const { ib, current } = d;
        const ses = ib.session;
        if (ses.end <= visFrom || ses.start >= visTo) continue;
        const x0 = edge(ses.start);
        const x1 = current ? W : edge(ses.end);
        const yh = Y(ib.hi);
        const yl = Y(ib.lo);
        if (!Number.isFinite(yh) || !Number.isFinite(yl)) continue;
        ibCount += ibObjects(d);
        s.hlines.push({ x0, x1, y: yh, color: K.ibLine, dash: DASH.none }, { x0, x1, y: yl, color: K.ibLine, dash: DASH.none });
        if (!current) continue;
        const xi = edge(Math.min(ib.end, lastT + ms));
        s.fills.push({ pts: [x0, yh, xi, yh, xi, yl, x0, yl], color: K.ibFill });
        s.tags.push({ y: yh, text: `IBH ${this.fmtPx(ib.hi)}`, color: K.ib }, { y: yl, text: `IBL ${this.fmtPx(ib.lo)}`, color: K.ib });
        if (!d.breakout) continue;
        const xb = edge(d.breakout.t);
        const r = ib.hi - ib.lo;
        for (const m of IB_EXTENSIONS) {
          const label = `IB ${lang === 'en' ? String(1 + m) : String(1 + m).replace('.', ',')}×`;
          const px = d.breakout.side === 1 ? ib.hi + m * r : ib.lo - m * r;
          const y = Y(px);
          s.hlines.push({ x0: xb, x1, y, color: K.ibExt, dash: DASH.ext });
          s.tags.push({ y, text: `${label} ${this.fmtPx(px)}`, color: K.ib });
        }
      }
    }
    this.onIb?.(ibCount);

    // Klastry likwidacji (stan bieżący ze skanera)
    if (t.showLiq) {
      for (const l of this.liq) {
        const y = Y(l.px);
        if (!(y >= 0 && y <= H)) continue;
        const long = l.side === 'long';
        s.hlines.push({ x0: 0, x1: W, y, color: long ? K.liqLongLine : K.liqShortLine, dash: DASH.liq });
        // Wiek skupiska z historii (warstwa Likwidacje z historią): stałe paliwo czy skupisko, które zaraz się przesunie
        const age = l.age ? ` · ${fmtLiqAge(l.age)}` : '';
        s.tags.push({ y, text: `${tr('Likw.', 'Liq.')} ${long ? 'L' : 'S'} ${fmtCompact(l.ntlUsd, '$')}${age}`, color: long ? K.liqLong : K.liqShort });
      }
    }

    // Wieloryby: cena wejścia i likwidacji największych pozycji przez cały wykres, duże zlecenia — kreska przy prawej krawędzi
    this.whaleHits = [];
    if (t.showWhales && this.whales) {
      const inView = (y: number) => y >= 0 && y <= H;
      const C = whaleInks(this.whalesOld);
      // Na telefonie podpis tylko dotkniętej linii — inaczej podpisy zasłaniają wąski wykres
      const tag = (key: string, y: number, text: string, color: string) => {
        this.whaleHits.push({ y, key });
        if (!this.compact || key === this.whaleSel) s.tags.push({ y, text, color });
      };
      const pos = this.whales.positions.filter((p) => inView(Y(p.entry)) || (p.liq !== null && inView(Y(p.liq)))).slice(0, WHALE_POSITIONS);
      for (const p of pos) {
        const long = p.side === 'long';
        const y = Y(p.entry);
        if (inView(y)) {
          s.hlines.push({ x0: 0, x1: W, y, color: long ? C.longLine : C.shortLine, dash: DASH.whale });
          tag(`p:${p.id}:${p.side}`, y, `${p.id} ${long ? 'L' : 'S'} ${fmtCompact(p.usd, '$')} ×${Math.round(p.lev)}`, long ? C.long : C.short);
        }
        const yl = p.liq === null ? Number.NaN : Y(p.liq);
        if (inView(yl)) {
          s.hlines.push({ x0: 0, x1: W, y: yl, color: C.liqLine, dash: DASH.liq });
          tag(`l:${p.id}:${p.side}`, yl, `${p.id} ${tr('likw.', 'liq.')} ${long ? 'L' : 'S'}`, C.liq);
        }
      }
      // Zlecenia konta po jednej stronie i jednego rodzaju (drabinka) — kreska na każdej cenie, łącznik i jeden podpis z liczbą i sumą
      const orders = this.whales.orders.filter((x) => inView(Y(x.px)));
      for (const g of groupWhaleOrders(orders).slice(0, WHALE_ORDERS)) {
        const bid = g.side === 'bid';
        const color = bid ? C.long : C.short;
        const dash = g.kind === 'limit' ? DASH.none : DASH.dot;
        for (const o of orders) {
          if (o.id === g.id && o.side === g.side && o.kind === g.kind) s.hlines.push({ x0: W - WHALE_TICK_PX, x1: W, y: Y(o.px), color, dash });
        }
        if (g.n > 1) s.polys.push({ pts: [W - WHALE_TICK_PX, Y(g.hi), W - WHALE_TICK_PX, Y(g.lo)], color, width: 1 });
        const what = g.kind === 'stop' ? 'stop' : g.kind === 'tp' ? 'TP' : bid ? tr('kupno', 'buy') : tr('sprzedaż', 'sell');
        tag(`o:${g.id}:${g.side}:${g.kind}`, Y((g.lo + g.hi) / 2), `${g.id} ${what} ${g.n > 1 ? `${g.n}× ` : ''}${fmtCompact(g.usd, '$')}`, color);
      }
    }

    // Podpisy innej warstwy przy prawej krawędzi (mapa z bloga) — rozsuwane razem z etykietami wskaźników
    const other = this.edge?.();
    if (other) for (const g of edgeTagsIn(other, Y, H)) s.tags.push(g);

    // Etykiety po prawej: tylko widoczne, rozsunięte, żeby się nie nakładały
    const placed = placeTags(s.tags, H);
    s.tags = placed.tags;
    s.tagYs = placed.ys;
    return s;
  }

  /** Linia VWAP (od nowa na początku okresu) i pasma ±1σ, ±2σ; zwraca ostatni punkt serii. */
  private sceneVwap(
    s: Scene,
    line: (VwapPoint | null)[],
    from: number,
    to: number,
    X: (l: number) => number,
    Y: (p: number) => number,
    color: string,
    width: number,
    bands: boolean
  ): VwapPoint | null {
    let seg: number[] = [];
    const segs: number[][] = [];
    for (let i = from; i <= to; i++) {
      const p = line[i];
      if (!p || p.start) {
        if (seg.length > 0) segs.push(seg);
        seg = [];
      }
      if (p) seg.push(i);
    }
    if (seg.length > 0) segs.push(seg);
    for (const idx of segs) {
      if (bands && idx.length > 1) {
        for (const [k, fill, edgeColor] of [
          [2, K.vwapBand2, K.vwapEdge2],
          [1, K.vwapBand1, K.vwapEdge1],
        ] as const) {
          const up: number[] = [];
          const dn: number[] = [];
          for (const i of idx) {
            const p = line[i]!;
            up.push(X(i), Y(p.vwap + k * p.sd));
            dn.push(X(i), Y(p.vwap - k * p.sd));
          }
          const back: number[] = [];
          for (let j = dn.length - 2; j >= 0; j -= 2) back.push(dn[j], dn[j + 1]);
          s.fills.push({ pts: [...up, ...back], color: fill });
          s.polys.push({ pts: up, color: edgeColor, width: 1 }, { pts: dn, color: edgeColor, width: 1 });
        }
      }
      const pts: number[] = [];
      for (const i of idx) pts.push(X(i), Y(line[i]!.vwap));
      s.polys.push({ pts, color, width });
    }
    return line[line.length - 1] ?? null;
  }

  /** Krok wiersza profili (USD): najmniejszy z drabiny o wysokości ≥ PROFILE_ROW_PX; 0 bez skali. */
  private rowStep(bars: readonly ProBar[], vt: number, Y: (p: number) => number): number {
    const ref = bars[vt].candle.c;
    const pxPerUsd = Math.abs(Y(ref) - Y(ref + 100)) / 100;
    return pxPerUsd > 0 ? autoRowStep(pxPerUsd, this.tickOf(ref), PROFILE_ROW_PX) : 0;
  }

  /**
   * Profile sesji (albo dób): wiersze od początku okresu w prawo, POC na całą szerokość okresu, a POC, którego cena
   * później nie dotknęła (nagi), przedłużony cienką linią do prawej krawędzi. Pełny profil dla bieżącego i poprzedniego
   * okresu, starsze — POC i pasek value area; nagie POC — 3 najbliższe cenie (`profileSelect.ts`). Zwraca liczbę obiektów.
   */
  private scenePeriods(
    s: Scene,
    bars: readonly ProBar[],
    mode: 'session' | 'day',
    step: number,
    visFrom: number,
    visTo: number,
    W: number,
    edge: (t: number) => number,
    Y: (p: number) => number
  ): number {
    const ms = this.ms;
    const cache = new Map<number, PeriodCache>();
    // `own` — POC i value area z profilu świec wykresu (okres poza zasięgiem jednego źródła wartości)
    const items: { start: number; from: number; to: number; complete: boolean; pocPx: number; val: number; vah: number; p: VolumeProfile; own: boolean }[] = [];
    let last: ValueRef | null = null;
    for (const r of periodRanges(bars, mode)) {
      const hit = this.periodCache.get(r.start);
      const entry =
        hit && hit.step === step && sameRefs(hit.refs, bars, r.from, r.to)
          ? hit
          : { step, refs: bars.slice(r.from, r.to + 1), profile: volumeProfile(bars, r.from, r.to, step) };
      cache.set(r.start, entry);
      const p = entry.profile;
      if (!p || !(p.max > 0)) continue;
      // POC i value area z jednego źródła wartości; słupki zostają z profilu świec wykresu (siatka wierszy z przybliżenia)
      const v = this.valueOf?.(mode, r.start) ?? null;
      if (v?.complete) last = v;
      items.push(
        v
          ? { start: r.start, from: r.from, to: r.to, complete: r.complete, pocPx: v.poc, val: v.val, vah: v.vah, p, own: false }
          : { start: r.start, from: r.from, to: r.to, complete: r.complete, pocPx: (p.lo + p.poc + 0.5) * p.step, val: (p.lo + p.vaLo) * p.step, vah: (p.lo + p.vaHi + 1) * p.step, p, own: true }
      );
    }
    this.periodCache = cache;
    this.periodValue = last;
    const lvnCache = new Map<number, { refs: readonly ProBar[]; res: PeriodLvn | null }>();
    // Pełny profil: bieżący i poprzedni okres (z danych); starsze — linia POC i pasek value area; nagie POC — 3 najbliższe cenie
    const full = fullFrom(items.length);
    const naked = nakedPocs(bars, items);
    const nearest = nearestNaked(
      items.map((it, k) => ({ px: it.pocPx, naked: naked[k] && edge(bars[it.to].t + ms) < W })),
      bars[bars.length - 1].candle.c
    );
    let objects = 0;
    let fallback = false;
    for (let k = items.length - 1; k >= 0; k--) {
      const { from, to, pocPx, val, vah, p, own } = items[k];
      const x0 = edge(bars[from].t);
      const x1 = edge(bars[to].t + ms);
      const yPoc = Y(pocPx);
      if (nearest.has(k)) {
        objects++;
        fallback ||= own;
        s.hlines.push({ x0: Math.max(0, x1), x1: W, y: yPoc, color: K.nPocLine, dash: DASH.none });
      }
      if (bars[to].t + ms <= visFrom || bars[from].t >= visTo) continue;
      fallback ||= own;
      s.hlines.push({ x0, x1, y: yPoc, color: K.spPocLine, dash: DASH.none });
      objects += 2;
      if (k < full) {
        const ya = Y(vah);
        const yb = Y(val);
        s.rects.push({ x: x0 - 3, y: ya, w: 2, h: Math.max(1, yb - ya), color: K.spVa });
        continue;
      }
      // LVN i LVA po testach (filtr położenia, p ≤ 0,05): węzeł linią, obszar pasmem przez szerokość okresu; okres w toku
      // tylko ze świec zamkniętych, z dopiskiem „profil w budowie”
      let toC = items[k].to;
      while (toC >= from && bars[toC].t + ms > this.now) toC--;
      const hitL = this.lvnCache.get(items[k].start);
      const lv = hitL && sameRefs(hitL.refs, bars, from, toC) ? hitL : { refs: bars.slice(from, toC + 1), res: periodLvn(bars, from, toC, ms, !items[k].complete) };
      lvnCache.set(items[k].start, lv);
      for (const l of shownLvn(lv.res?.lvn ?? [])) {
        const yl = Y(l.px);
        if (!Number.isFinite(yl)) continue;
        objects++;
        if (l.kind === 'area') {
          const ya = Y(l.pxHi);
          const yb = Y(l.pxLo);
          s.rects.push({ x: Math.max(0, x0), y: Math.min(ya, yb), w: Math.max(1, Math.min(W, x1) - Math.max(0, x0)), h: Math.max(1, Math.abs(yb - ya)), color: K.lva });
        } else s.hlines.push({ x0: Math.max(0, x0), x1: Math.min(W, x1), y: yl, color: K.lvn, dash: DASH.dot });
        s.texts.push({ x: Math.min(W, x1) - 4, y: yl, text: lvnLabel(l, lv.res!.building, this.compact, this.fmtPx), color: K.lvnText, align: 'right', bg: true });
      }
      const pw = Math.min(PERIOD_PROFILE_MAX_PX, (x1 - x0) * PERIOD_PROFILE_WIDTH, W * PROFILE_FIELD_MAX);
      const gap = Math.abs(Y(pocPx) - Y(pocPx + step)) >= 3 ? 1 : 0;
      for (let r = 0; r < p.vol.length; r++) {
        const v = p.vol[r];
        if (!(v > 0)) continue;
        const ya = Y((p.lo + r + 1) * p.step);
        const yb = Y((p.lo + r) * p.step);
        const mid = (p.lo + r + 0.5) * p.step;
        const color = mid >= val && mid <= vah ? K.spVa : K.spOut;
        s.rects.push({ x: x0, y: ya, w: Math.max(1, (v / p.max) * pw), h: Math.max(1, yb - ya - gap), color });
      }
    }
    this.periodFallback = fallback;
    this.lvnCache = lvnCache;
    return objects;
  }

  /** Rozwijający się POC (linia schodkowa) i value area (kropkowane) każdej widocznej sesji albo doby, świeca po świecy. */
  private sceneDeveloping(
    s: Scene,
    bars: readonly ProBar[],
    mode: 'session' | 'day',
    step: number,
    visFrom: number,
    visTo: number,
    X: (logical: number) => number,
    Y: (p: number) => number
  ): void {
    const ms = this.ms;
    const half = (X(1) - X(0)) / 2;
    const cache = new Map<number, DevCache>();
    for (const r of periodRanges(bars, mode)) {
      if (bars[r.to].t + ms <= visFrom || bars[r.from].t >= visTo) continue;
      const hit = this.devCache.get(r.start);
      const entry =
        hit && hit.step === step && sameRefs(hit.refs, bars, r.from, r.to)
          ? hit
          : { step, refs: bars.slice(r.from, r.to + 1), levels: developingProfile(bars, r.from, r.to, step) };
      cache.set(r.start, entry);
      const lines: [keyof DevelopingLevels, string, number, number[] | undefined][] = [
        ['vah', K.devVa, 1, DASH.dot],
        ['val', K.devVa, 1, DASH.dot],
        ['poc', K.devPoc, 1.5, undefined],
      ];
      for (const [key, color, width, dash] of lines) {
        let pts: number[] = [];
        const flush = () => {
          if (pts.length >= 4) s.polys.push({ pts, color, width, dash });
          pts = [];
        };
        entry.levels.forEach((lv, k) => {
          if (!lv) return flush();
          const x = X(r.from + k);
          const y = Y(lv[key]);
          pts.push(x - half, y, x + half, y);
        });
        flush();
      }
    }
    this.devCache = cache;
  }

  private sceneProfile(s: Scene, bars: readonly ProBar[], vf: number, vt: number, W: number, pw: number, step: number, Y: (p: number) => number): void {
    const ref = bars[vt].candle.c;
    const pxPerUsd = Math.abs(Y(ref) - Y(ref + 100)) / 100;
    const key = `${vf}|${vt}|${step}`;
    // Ta sama tablica świec i ten sam zakres → profil z pamięci (przeliczenie przy każdej zmianie danych)
    if (this.profileCache.key !== key || this.profileBars !== bars) {
      this.profileCache = { key, profile: volumeProfile(bars, vf, vt, step) };
      this.profileBars = bars;
    }
    const p = this.profileCache.profile;
    if (!p || !(p.max > 0)) return;
    const gap = step * pxPerUsd >= 3 ? 1 : 0;
    for (let k = 0; k < p.vol.length; k++) {
      const v = p.vol[k];
      if (!(v > 0)) continue;
      const y0 = Y((p.lo + k + 1) * p.step);
      const y1 = Y((p.lo + k) * p.step);
      const w = Math.max(1, (v / p.max) * pw);
      const color = k === p.poc ? K.vpPoc : k >= p.vaLo && k <= p.vaHi ? K.vpVa : K.vpOut;
      s.rects.push({ x: W - w, y: y0, w, h: Math.max(1, y1 - y0 - gap), color });
    }
    const pocPx = (p.lo + p.poc + 0.5) * p.step;
    const yPoc = Y(pocPx);
    s.hlines.push({ x0: 0, x1: W, y: yPoc, color: K.pocLine, dash: DASH.level });
    this.axisPoc.on = true;
    this.axisPoc.y = yPoc;
    this.axisPoc.label = this.fmtPx(pocPx);
    const vah = Y((p.lo + p.vaHi + 1) * p.step);
    const val = Y((p.lo + p.vaLo) * p.step);
    s.hlines.push({ x0: W - pw, x1: W, y: vah, color: K.vaLine, dash: DASH.dot }, { x0: W - pw, x1: W, y: val, color: K.vaLine, dash: DASH.dot });
    // Podpisy przy prawej krawędzi, na profilu: przed profilem zasłaniały komórki ostatnich świec
    s.texts.push(
      { x: W - 4, y: yPoc, text: 'POC', color: PRO.ink2, align: 'right', bg: true },
      { x: W - 4, y: vah, text: 'VAH', color: PRO.ink3, align: 'right', bg: true },
      { x: W - 4, y: val, text: 'VAL', color: PRO.ink3, align: 'right', bg: true }
    );
  }
}

// ───────────────────────── rysowanie ─────────────────────────

/** Linia pozioma ostra na granicy pikseli urządzenia. */
const crisp = (v: number, lw: number) => Math.round(v) + (lw % 2) / 2;

function drawUnder(ctx: CanvasRenderingContext2D, s: Scene, hr: number, vr: number): void {
  for (const r of s.rects) {
    ctx.fillStyle = r.color;
    const x = Math.round(r.x * hr);
    const y = Math.round(r.y * vr);
    ctx.fillRect(x, y, Math.max(1, Math.round((r.x + r.w) * hr) - x), Math.max(1, Math.round((r.y + r.h) * vr) - y));
  }
  for (const f of s.fills) {
    if (f.pts.length < 6) continue;
    ctx.beginPath();
    ctx.moveTo(f.pts[0] * hr, f.pts[1] * vr);
    for (let j = 2; j < f.pts.length; j += 2) ctx.lineTo(f.pts[j] * hr, f.pts[j + 1] * vr);
    ctx.closePath();
    ctx.fillStyle = f.color;
    ctx.fill();
  }
}

function drawOver(ctx: CanvasRenderingContext2D, s: Scene, hr: number, vr: number, bitmapW: number, bitmapH: number): Box[] {
  const lw = Math.max(1, Math.floor(hr));
  ctx.lineWidth = lw;
  for (const v of s.vlines) {
    ctx.strokeStyle = v.color;
    ctx.setLineDash(v.dash.map((d) => d * hr));
    ctx.beginPath();
    const x = crisp(v.x * hr, lw);
    ctx.moveTo(x, 0);
    ctx.lineTo(x, bitmapH);
    ctx.stroke();
  }
  for (const l of s.hlines) {
    if (!Number.isFinite(l.y)) continue;
    ctx.strokeStyle = l.color;
    ctx.setLineDash(l.dash.map((d) => d * hr));
    ctx.beginPath();
    const y = crisp(l.y * vr, lw);
    ctx.moveTo(Math.round(l.x0 * hr), y);
    ctx.lineTo(Math.round(l.x1 * hr), y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineJoin = 'round';
  for (const p of s.polys) {
    if (p.pts.length < 4) continue;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = Math.max(1, p.width * hr);
    ctx.setLineDash(p.dash ? p.dash.map((d) => d * hr) : []);
    ctx.beginPath();
    ctx.moveTo(p.pts[0] * hr, p.pts[1] * vr);
    for (let j = 2; j < p.pts.length; j += 2) ctx.lineTo(p.pts[j] * hr, p.pts[j + 1] * vr);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const font = Math.round(10 * vr);
  ctx.font = `${font}px ${MONO}`;
  ctx.textBaseline = 'middle';
  // Etykiety poziomów przy prawej krawędzi mają pierwszeństwo: ich miejsca liczone najpierw (px urządzenia)
  const padX = Math.round(4 * hr);
  const h = Math.round(TAG_H * vr);
  const tagBoxes = s.tags.map((g, i) => {
    const y = Math.round(s.tagYs[i] * vr);
    const w = Math.ceil(ctx.measureText(g.text).width) + 2 * padX;
    const x = (s.right > 0 ? Math.round(s.right * hr) : bitmapW) - w - Math.round(2 * hr);
    return { l: x, r: x + w, t: y - h / 2, b: y + h / 2 };
  });
  const taken: Box[] = [...tagBoxes];
  const hit = (q: Box) => taken.some((p) => q.l < p.r && q.r > p.l && q.t < p.b && q.b > p.t);
  // Podpisy na liniach (POC, VAH, VAL, sesje…): pominięte, gdy nachodzą na etykietę poziomu albo wcześniejszy podpis
  for (const t of s.texts) {
    if (!Number.isFinite(t.y)) continue;
    ctx.textAlign = t.align;
    const x = t.x * hr;
    const y = t.y * vr;
    const tw = ctx.measureText(t.text).width;
    const l = t.align === 'right' ? x - tw - 2 * hr : t.align === 'center' ? x - tw / 2 - 2 * hr : x - 2 * hr;
    const box = { l, r: l + tw + 4 * hr, t: y - font * 0.6, b: y + font * 0.6 };
    if (hit(box)) continue;
    taken.push(box);
    if (t.bg) {
      ctx.fillStyle = K.tagBg;
      ctx.fillRect(box.l, box.t, box.r - box.l, box.b - box.t);
    }
    ctx.fillStyle = t.color;
    ctx.fillText(t.text, x, y);
  }

  ctx.textAlign = 'right';
  s.tags.forEach((g, i) => {
    const b = tagBoxes[i];
    const y = Math.round(s.tagYs[i] * vr);
    ctx.fillStyle = K.tagBg;
    ctx.fillRect(b.l, b.t, b.r - b.l, h);
    ctx.fillStyle = g.color;
    ctx.fillRect(b.l, b.t, Math.max(1, Math.round(2 * hr)), h);
    if (g.ink) ctx.fillStyle = g.ink;
    ctx.fillText(g.text, b.r - padX, y + 0.5);
  });
  return taken.map((b) => ({ l: b.l / hr, r: b.r / hr, t: b.t / vr, b: b.b / vr }));
}
