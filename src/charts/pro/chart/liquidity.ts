import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import { fmtVol } from '../../orderflow/footprint';
import { buildHeatLut } from '../../orderflow/heatColor';
import { fmtCompact } from '../../../ui/format';
import { type BookFrame, type BookHistory, type LargeLot, type LotEnd, largeLots, lotEnd, lotThreshold } from '../core/book';
import { Burst, DEFAULT_THRESHOLD_USD, OrderClass, Wall, bursts, classify } from '../core/clashes';
import { RANK_WINDOW_MS, type ClashSelection, selectClashes, thresholdAt } from './clashSelect';
import { BUBBLES_BARS, selectBubbles } from './bubbleSelect';
import type { AggressorOrder } from '../core/orders';
import type { ProBar } from '../store/proStore';
import { logicalOfTime } from './overlay';
import type { HeatContrast } from './settings';
import { DOM_W_PX, LIQ_RAMP, MONO, PRO, rgba } from './theme';
import { type Box, LAST_CANDLES, type LabelCandidate, lastCandleBoxes, placeLabels } from './labelPlacement';

/**
 * Warstwa płynności pod świecami i nad nimi: mapa ciepła arkusza zleceń w czasie (migawki l2Book,
 * każda obowiązuje do następnej; agregacja daleka (10 × większy krok) pod bliską), bąble zleceń
 * agresora (pole ∝ wartość USD; bitwa z jednym dużym makerem w podwójnym pierścieniu), serie małych
 * zleceń (przerywany pierścień), ściany makerów (pozioma belka na cenie), duże zlecenia oczekujące w arkuszu
 * (cienka linia przez czas ich trwania) i drabina DOM z bieżącym arkuszem przy prawej krawędzi. Wszystko powstaje
 * z danych na żywo od otwarcia strony.
 */

export interface LiquidityToggles {
  showHeatmap: boolean;
  showBubbles: boolean;
  showClashes: boolean;
  showLots: boolean;
}

/** Źródła danych warstwy (magazyn wykresu). */
export interface LiquiditySource {
  near: BookHistory | null;
  far: BookHistory | null;
  orders: (from: number, to: number) => AggressorOrder[];
  walls: (from: number, to: number, t: number) => Wall[];
  /**
   * Czy taśma zleceń z kontami biorców pokrywa [from, to) (`ProStore.addressed`, z tolerancją krótkich przerw —
   * `tapeCovered`): bąble, ściany i serie są rysowane tylko przy taśmie z całego okna porównania przed nimi.
   */
  covers: (from: number, to: number) => boolean;
  /** Wersja danych magazynu (rośnie z każdą zmianą zleceń i ścian); bez niej scenę odświeża tylko setData. */
  version?: () => number;
  /** Wersja historii (rośnie po doczytaniu zleceń z historii): progi zamkniętych godzin liczone są wtedy od nowa. */
  history?: () => number;
  /** Skala progów w USD rynku wobec BTC (`usdScale`); brak = 1 (BTC). */
  usdScale?: () => number;
  /** Transakcje taśmy z [from, to) (`Tape.forEach`): wynik końca dużych zleceń (zjedzone czy zdjęte); brak — wynik nieznany. */
  trades?: (from: number, to: number, fn: (t: number, px: number, sz: number, side: 1 | -1) => void) => void;
}

/** Liczby dużych zleceń w widoku według wyniku końca (`lotEnd`); `open` — trwające albo jeszcze bez wyniku. */
export type LotStats = Record<LotEnd | 'open', number>;
const NO_TRADES = () => undefined;

/**
 * Okno porównania reguły przyczynowej przed widokiem (ms): 20 świec dla bąbli, z seriami i ścianami co najmniej
 * 60 min. O tyle wcześniej warstwa pobiera zlecenia, a wykres prosi o historię z serwera.
 */
export function liquidityLookbackMs(intervalMs: number, t: { showBubbles: boolean; showClashes: boolean }): number {
  if (!t.showBubbles) return 0;
  return Math.max(BUBBLES_BARS * intervalMs, t.showClashes ? RANK_WINDOW_MS : 0);
}

/**
 * Dopuszczalny udział przerw taśmy w oknie porównania. Zapis serwera ma krótkie przerwy przy wznowieniu połączenia
 * (4–11.11: 87 przerw w 8 dobach, zwykle 1–4 s, najdłuższa 52 s); bez tolerancji każda wyłączałaby bąble na 20 świec
 * (na 5m 100 min, na 1h prawie zawsze). Początek taśmy i dłuższa luka nadal wyłączają rysowanie.
 */
export const TAPE_GAP_SHARE = 0.01;

/** Taśma pokrywa [from, to) poza przerwami łącznie najwyżej `TAPE_GAP_SHARE` okna (`cov` — `ProStore.addressed`). */
export function tapeCovered(cov: { coveredMs(from: number, to: number): number }, from: number, to: number): boolean {
  return to > from && cov.coveredMs(from, to) >= (to - from) * (1 - TAPE_GAP_SHARE);
}

/** Obiekt pod kliknięciem: zlecenie agresora (z klasą), seria albo ściana. */
export type LiquidityPick =
  | { kind: 'order'; order: AggressorOrder; cls: OrderClass | null }
  | { kind: 'burst'; burst: Burst }
  | { kind: 'wall'; wall: Wall };

/**
 * Bąble: wybór w `bubbleSelect.ts` (2 największe z 20 świec w chwili wykonania, najwyżej 40 na ekran); zlecenia podświetlonego
 * adresu są zawsze widoczne, także poniżej progu.
 */
const BUBBLE_R_MIN = 3;
const BUBBLE_R_MAX = 22;
/** Podpis (wielkość w jednostkach rynku) od tego promienia (px). */
const BUBBLE_LABEL_R = 13;
/** Zasięg kliknięcia poza obrysem bąbla i od belki ściany (px). */
const PICK_PX = 3;
/**
 * Duże zlecenie w arkuszu: średnie zlecenie poziomu w 1% największych z ostatnich LOT_WINDOW_MS bliskiego arkusza
 * (próg względny dla każdego rynku), nie niżej niż LOT_FLOOR × próg dużego zlecenia agresora (cienki arkusz nie
 * zapala się w całości); w widoku najwyżej LOT_MAX największych.
 */
export const LOT_FLOOR = 0.25;
const LOT_WINDOW_MS = 30 * 60_000;
const LOT_MAX = 40;
/**
 * Podpis od takiego czasu w arkuszu (ms): zlecenie, które postało, a nie mignęło w jednej–dwóch migawkach; świeże linie
 * przy prawej krawędzi nie zasłaniają poziomów. Linia ma co najmniej LOT_MIN_W_PX, żeby nie ginęła między bąblami.
 */
const LOT_LABEL_MIN_MS = 30_000;
const LOT_MIN_W_PX = 6;
/** Ściana: grubość belki i najmniejsza długość (px). */
const WALL_H_PX = 3;
const WALL_MIN_W_PX = 8;
/**
 * Drabina DOM: najdłuższy słupek (px) przy percentylu DOM_Q wielkości migawki (większe ściany mają pełny słupek,
 * a wielkość mówi liczba; skala pierwiastkowa, żeby jedna ściana nie spłaszczała reszty), wiek migawki,
 * po którym znika (ms), i najmniejsza wysokość wiersza z liczbą (px).
 */
const DOM_BAR_PX = DOM_W_PX - 22;
const DOM_Q = 0.95;
const DOM_STALE_MS = 30_000;
const DOM_LABEL_ROW_PX = 9;
/** Najmniejszy odstęp między liczbami drabiny (px). */
const DOM_LABEL_GAP_PX = 11;
/**
 * Skala mapy ciepła, osobno dla każdej agregacji arkusza: od percentylu `loQ` kontrastu (próg dolny — poziomy poniżej
 * są przezroczyste, świece zostają widoczne) do percentylu HEAT_Q wielkości w widocznych migawkach (pełne nasycenie),
 * potem krzywa jasności t^gamma (gamma > 1 przygasza typowe poziomy, ściany z górnych kilku procent zostają jasne).
 * „Mocny” to dawna skala liniowa od 60. percentylu — gęsta mapa, która przy średnich interwałach zasłaniała świece.
 */
export const HEAT_CONTRAST: Record<'soft' | 'med' | 'strong', { loQ: number; gamma: number }> = {
  soft: { loQ: 0.85, gamma: 2.2 },
  med: { loQ: 0.75, gamma: 1.6 },
  strong: { loQ: 0.6, gamma: 1 },
};
const HEAT_Q = 0.995;
const HEAT_SAMPLE = 12_000;
/** Migawka arkusza obowiązuje do następnej, najwyżej tyle ms (luka w nagraniu nie jest zamalowana starą migawką). */
const FRAME_MAX_MS = 60_000;
/** Krycie dalekiej agregacji względem bliskiej. */
const FAR_ALPHA = 0.6;

/**
 * Kule z cieniowaniem: jaśniejszy środek przesunięty ku górze, ciemniejszy brzeg i jasny obrys 1 px
 * (kolory stron z palety wykresu). Półprzezroczyste, żeby liczby footprintu pod nimi dało się odczytać.
 */
const K = {
  buyCore: rgba(PRO.bubbleBuy[0], 0.7),
  buyEdge: rgba(PRO.bubbleBuy[1], 0.55),
  buyRim: rgba(PRO.bubbleBuy[2], 0.9),
  sellCore: rgba(PRO.bubbleSell[0], 0.7),
  sellEdge: rgba(PRO.bubbleSell[1], 0.55),
  sellRim: rgba(PRO.bubbleSell[2], 0.9),
  label: PRO.white,
  mark: PRO.warn,
  selected: PRO.white,
  domBid: rgba(PRO.domBid, 0.92),
  domAsk: rgba(PRO.domAsk, 0.92),
  domText: PRO.domText,
  labelBg: rgba(PRO.bg, 0.85),
  /** Góra lodowa: romb na końcu belki i podpis „ICE”. */
  ice: PRO.ice,
  lotBid: PRO.buyInk,
  lotAsk: PRO.sellInk,
  /** Koniec „zdjęte przy cenie” (×): kolor ostrzeżenia, inny niż strony arkusza. */
  lotPulledNear: PRO.warn,
};

interface Bubble {
  x: number;
  y: number;
  r: number;
  buy: boolean;
  label: string;
  /** Wartość (USD): o podpisie decyduje miejsce wśród największych obiektów w widoku. */
  usd: number;
  /** Bitwa (podwójny pierścień), seria (przerywany obrys), zlecenie podświetlonego adresu, zaznaczenie. */
  clash: boolean;
  burst: boolean;
  mark: boolean;
  dim: boolean;
  selected: boolean;
  pick: LiquidityPick;
}

/** Wartość przy belce ściany albo linii dużego zlecenia [x0, x1] (`ink` — kolor tekstu). */
interface ValueLabel {
  x0: number;
  x1: number;
  y: number;
  bid: boolean;
  usd: number;
  label: string;
  ink: string;
  /**
   * Pierwszeństwo podpisu: 2 — góra lodowa (pierwsza i nad bąblami, z definicji leży pod wieloma zleceniami agresora),
   * 1 — duże zlecenie stojące co najmniej 30 s (nad bąblami, gdy przy linii nie ma wolnego miejsca; stoi tam, gdzie
   * handlują agresorzy), 0 — ściana (ustępuje bąblom, wartość pokazuje karta po kliknięciu belki).
   */
  rank: 0 | 1 | 2;
}

/** Ściana makera: belka od pierwszego do ostatniego wchłoniętego wypełnienia. */
interface WallMark extends ValueLabel {
  iceberg: boolean;
  selected: boolean;
  pick: LiquidityPick;
}

/** Duże zlecenie w arkuszu: linia od pojawienia się do zniknięcia (do teraz, gdy nadal jest). */
interface LotMark extends ValueLabel {
  open: boolean;
  /** Jak się skończyło (null — trwa albo jeszcze nie wiadomo): przerywana linia — zdjęte, ×  — zdjęte przy cenie, kropka — zjedzone. */
  end: LotEnd | null;
}

/** Poziom arkusza w drabinie (px CSS panelu): górna krawędź, wysokość, długość słupka. */
interface DomRow {
  y: number;
  h: number;
  w: number;
  bid: boolean;
  label: string;
}

export interface Geometry {
  /** x środka świecy 0 i odstęp świec (px). */
  xa: number;
  sp: number;
  /** Cena → y: y = a + b·cena (skala liniowa). */
  a: number;
  b: number;
  tFrom: number;
  tTo: number;
}

export class LiquidityLayer implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;

  private toggles: LiquidityToggles;
  private bars: readonly ProBar[] = [];
  private ms = 60_000;
  private src: LiquiditySource = { near: null, far: null, orders: () => [], walls: () => [], covers: () => false };
  private now = 0;
  private threshold = DEFAULT_THRESHOLD_USD;
  /** Próg ręczny z ustawień (0 — automatyczny z chwili zdarzenia). */
  private manual = 0;
  /** Po każdej nowej scenie: liczba ścian i serii na ekranie (pomiar układu czyta ją z wykresu). */
  onClashes: ((n: number) => void) | null = null;
  /** Po każdej nowej scenie: liczba bąbli zleceń na ekranie, bez serii (pomiar układu). */
  onBubbles: ((n: number) => void) | null = null;
  /**
   * Progi zamkniętych godzin serii i ścian (początek godziny → próg) wspólne dla kolejnych scen. Ważne dla jednego
   * źródła i wersji historii (`memoOf`).
   */
  private hourThr = new Map<number, number>();
  private memoOf: readonly unknown[] = [];
  /** Telefon: bąbel tylko dla największego zlecenia z 20 świec (K = 1). */
  private phone = false;
  private highlight = '';
  private selected: LiquidityPick | null = null;
  private geo: Geometry | null = null;
  private bubbles: Bubble[] = [];
  private walls: WallMark[] = [];
  private lots: LotMark[] = [];
  private lotCache: { key: string; lots: LargeLot[] } = { key: '', lots: [] };
  /** Duże zlecenia w widoku według wyniku końca (ostatnia scena; opis warstwy „Duże zlecenia”). */
  private lotCounts: LotStats | null = null;
  private dom: DomRow[] = [];
  /** Drabina DOM przy prawej krawędzi (na telefonie jest osobną kartą). */
  private domOn = true;
  /** Najwięcej podpisów liczbowych w widoku (gęstość etykiet), obiekt pod kursorem i zajęte miejsca innych warstw. */
  private labelLimit = 5;
  private contrast: keyof typeof HEAT_CONTRAST = 'med';
  private hover: LiquidityPick | null = null;
  private blocked: () => readonly Box[] = () => [];
  /** 10 ostatnich świec (px CSS panelu): podpisy na nie nie wchodzą. */
  private lastBoxes: Box[] = [];
  /** Licznik wywołań setData (nowe świece, źródło, zegar albo próg). */
  private dataVersion = 0;
  /** Wejścia ostatnio złożonej sceny bąbli, ścian, dużych zleceń i drabiny (null — scena do złożenia). */
  private sceneKey: readonly unknown[] | null = null;

  private readonly lut = buildHeatLut(LIQ_RAMP);
  /** Daleka agregacja przygaszona: tło dla szerszego widoku, bez ostrej granicy z dokładnym arkuszem przy cenie. */
  private readonly lutFar = buildHeatLut(LIQ_RAMP.map((s) => ({ ...s, alpha: s.alpha * FAR_ALPHA })));
  private readonly tex = document.createElement('canvas');
  private texKey = '';
  /** Piksele tekstury i ostatnie migawki warstw z pełnego malowania — upływ czasu domalowuje tylko nowe kolumny. */
  private texImg: ImageData | null = null;
  private tail: HeatTail[] = [];
  /** Historie arkusza z pełnego malowania (nowa historia, np. po przewinięciu powtórki, zaczyna wersje od zera). */
  private texSrc: readonly (BookHistory | null)[] = [];
  private readonly views: readonly IPrimitivePaneView[];
  private readonly axisViews: readonly IPrimitivePaneView[];

  constructor(toggles: LiquidityToggles) {
    this.toggles = toggles;
    const heat: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          if (!this.toggles.showHeatmap || !this.renderHeat(Math.ceil(mediaSize.width), Math.ceil(mediaSize.height))) return;
          context.imageSmoothingEnabled = false;
          context.drawImage(this.tex, 0, 0);
        }),
    };
    const bubbles: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
          drawLots(context, this.lots, hr, vr);
          drawWalls(context, this.walls, hr, vr);
          drawBubbles(context, this.bubbles, hr, vr);
        }),
    };
    // Podpisy na wierzchu, po etykietach poziomów wskaźników (IB, VWAP…), które omijają
    const labels: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) =>
          drawLabels(context, [...this.walls, ...this.lots], this.bubbles, bitmapSize.width, hr, vr, {
            limit: this.labelLimit,
            barPx: this.geo?.sp ?? 0,
            blocked: [...this.lastBoxes, ...this.blocked()],
            forced: (x) => this.isForced(x),
          })
        ),
    };
    const dom: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) =>
          drawDom(context, this.dom, bitmapSize.width / hr, hr, vr)
        ),
    };
    this.axisViews = [{ zOrder: () => 'normal', renderer: () => dom }];
    this.views = [
      { zOrder: () => 'bottom', renderer: () => heat },
      { zOrder: () => 'normal', renderer: () => bubbles },
      { zOrder: () => 'top', renderer: () => labels },
    ];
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

  /** Drabina DOM w marginesie osi ceny (oś jest o nią szersza, applyDomInset w sterowniku). */
  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.axisViews;
  }

  setToggles(t: LiquidityToggles): void {
    this.toggles = t;
    this.requestUpdate?.();
  }

  /** Kontrast mapy ciepła (ustawienie wykresu; brak — średni): nowa skala przy następnym malowaniu. */
  setContrast(c: HeatContrast | undefined): void {
    const next = c ?? 'med';
    if (next === this.contrast) return;
    this.contrast = next;
    this.requestUpdate?.();
  }

  /** Duże zlecenia w widoku według wyniku końca z ostatniej sceny; null — warstwa wyłączona albo bez sceny. */
  lotStats(): LotStats | null {
    return this.toggles.showLots ? this.lotCounts : null;
  }

  /** Gęstość etykiet: najwięcej podpisów w widoku (pozostałe po najechaniu). */
  setLabelLimit(n: number): void {
    if (n === this.labelLimit) return;
    this.labelLimit = n;
    this.requestUpdate?.();
  }

  /** Bąbel, seria albo ściana pod kursorem: jej podpis także poza limitem. */
  setHover(p: LiquidityPick | null): void {
    if (samePick(p, this.hover)) return;
    this.hover = p;
    this.requestUpdate?.();
  }

  /** Źródło zajętych miejsc (etykiety poziomów nakładki), liczone przy rysowaniu. */
  setBlocked(src: () => readonly Box[]): void {
    this.blocked = src;
  }

  private isForced(x: { pick?: LiquidityPick; selected?: boolean }): boolean {
    return !!x.selected || (!!x.pick && samePick(x.pick, this.hover));
  }

  setDom(on: boolean): void {
    this.domOn = on;
    this.requestUpdate?.();
  }

  /** Telefon (wąski ekran): bąble tylko dla największego zlecenia z 20 świec. */
  setPhone(on: boolean): void {
    this.phone = on;
    this.requestUpdate?.();
  }

  /**
   * `threshold` — próg bieżący (bąble, duże zlecenia); `manual` — próg ręczny z ustawień (0 — automatyczny): ściany
   * i serie mierzone są progiem z chwili zdarzenia (`thresholdAt`).
   */
  setData(bars: readonly ProBar[], intervalMs: number, src: LiquiditySource, now: number, threshold: number, manual = 0): void {
    this.bars = bars;
    this.ms = intervalMs;
    this.src = src;
    this.now = now;
    this.threshold = threshold;
    this.manual = manual;
    this.dataVersion++;
    this.requestUpdate?.();
  }

  /** Podświetla wszystkie zlecenia agresora adresu ('' = bez podświetlenia); adres zostaje tylko w pamięci. */
  setHighlight(address: string): void {
    this.highlight = address;
    this.requestUpdate?.();
  }

  setSelected(p: LiquidityPick | null): void {
    this.selected = p;
    this.requestUpdate?.();
  }

  /**
   * Lightweight Charts woła updateAllViews przy każdym odświeżeniu (kilka razy na klatkę, także przy ruchu kursora),
   * więc scena powstaje od nowa tylko po zmianie wejść: widoku, danych albo przełączników.
   */
  updateAllViews(): void {
    const g = this.geometry();
    this.geo = g;
    this.lastBoxes = g
      ? lastCandleBoxes(
          this.bars.slice(-LAST_CANDLES).map((b) => ({ x: this.x(b.t, g), hi: b.candle.h, lo: b.candle.l })),
          LAST_CANDLES,
          (p) => g.a + g.b * p
        )
      : [];
    const key = g ? this.sceneInputs(g) : null;
    if (key && this.sceneKey && sameInputs(key, this.sceneKey)) return;
    this.sceneKey = key;
    const memo = [this.src, this.src.history?.()];
    if (!sameInputs(memo, this.memoOf)) {
      this.memoOf = memo;
      this.hourThr = new Map();
    }
    // Zlecenia pobierane raz na scenę: widoczny czas i okno porównania reguły przyczynowej przed nim
    const clashesOn = this.toggles.showBubbles && this.toggles.showClashes;
    const span = this.toggles.showBubbles && g ? this.src.orders(g.tFrom - liquidityLookbackMs(this.ms, this.toggles), g.tTo) : [];
    const thrAt = thresholdAt(this.src.orders, this.manual, this.hourThr, this.src.usdScale?.() ?? 1);
    const clashes = clashesOn && g ? this.sceneClashes(g, span, thrAt) : { walls: [], bursts: [] };
    const bubbles = this.toggles.showBubbles && g ? this.sceneBubbles(g, span, clashes.bursts, thrAt) : { list: [], orders: 0 };
    this.bubbles = bubbles.list;
    this.walls = clashes.walls.length > 0 && g ? this.sceneWalls(g, clashes.walls) : [];
    this.onClashes?.(clashes.walls.length + clashes.bursts.length);
    this.onBubbles?.(bubbles.orders);
    this.lots = this.toggles.showLots && g ? this.sceneLots(g) : [];
    this.dom = this.toggles.showHeatmap && this.domOn && g ? this.sceneDom(g) : [];
  }

  /** Wszystko, od czego zależy scena (porównanie po wartościach i referencjach). */
  private sceneInputs(g: Geometry): unknown[] {
    const t = this.toggles;
    const near = this.src.near;
    // Szerokość panelu przycina duże zlecenia i ustawia drabinę — tylko gdy któreś z nich jest włączone
    const width = t.showLots || (t.showHeatmap && this.domOn) ? this.chart?.paneSize(0).width : 0;
    return [
      g.xa,
      g.sp,
      g.a,
      g.b,
      g.tFrom,
      g.tTo,
      width,
      this.dataVersion,
      this.src.version?.(),
      this.src.history?.(),
      near,
      near?.version,
      t.showHeatmap,
      t.showBubbles,
      t.showClashes,
      t.showLots,
      this.threshold,
      this.manual,
      this.highlight,
      this.selected,
      this.domOn,
      this.phone,
      this.now,
    ];
  }

  /** Bąbel, seria albo ściana pod punktem (px CSS panelu); najpierw to, co narysowane na wierzchu. */
  pick(x: number, y: number): LiquidityPick | null {
    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const b = this.bubbles[i];
      if (Math.hypot(x - b.x, y - b.y) <= b.r + PICK_PX) return b.pick;
    }
    for (const w of this.walls) if (Math.abs(y - w.y) <= WALL_H_PX / 2 + PICK_PX && x >= w.x0 - PICK_PX && x <= w.x1 + PICK_PX) return w.pick;
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    return this.pick(x, y) ? { externalId: 'liquidity', zOrder: 'normal', cursorStyle: 'pointer', hitTestPriority: 2 } : null;
  }

  private geometry(): Geometry | null {
    return paneGeometry(this.chart, this.series, this.bars, this.now);
  }

  private x(t: number, g: Geometry): number {
    return xOfTime(this.bars, this.ms, t, g);
  }

  // ───────────────────────── mapa ciepła ─────────────────────────

  /**
   * Tekstura mapy ciepła w pikselach CSS panelu. Pełne malowanie tylko po zmianie widoku albo nowej migawce; między
   * migawkami upływ czasu wydłuża tylko ostatnią migawkę każdej warstwy, więc domalowane są same nowe kolumny
   * (z normą z pełnego malowania).
   */
  private renderHeat(W: number, H: number): boolean {
    const g = this.geo;
    const { near, far } = this.src;
    if (!g || !(W > 0) || !(H > 0) || (!near && !far)) return false;
    const ctx = this.tex.getContext('2d');
    if (!ctx) return false;
    // Daleka agregacja najpierw; bliska (dokładniejsza) zastępuje ją w całym swoim zakresie cen, także tam,
    // gdzie jej poziomy są przezroczyste — inaczej przez słabe poziomy prześwitywałyby grube pasy dalekiej
    const layers = [far, near].map((h) => (h ? h.range(g.tFrom, g.tTo) : []));
    // Ostatnia migawka w zakresie w kluczu: migawka z czasem giełdy chwilę przed zegarem strony wchodzi, gdy czas ją dogoni
    const key = `${this.contrast}|${W}|${H}|${g.xa.toFixed(2)}|${g.sp.toFixed(4)}|${g.a.toFixed(3)}|${g.b.toFixed(6)}|${near?.version}|${far?.version}|${layers.map((l) => l.at(-1)?.t).join('|')}`;
    if (key === this.texKey && this.texImg && this.texSrc[0] === near && this.texSrc[1] === far) {
      this.paintTail(ctx, this.texImg, W, H, g);
      return true;
    }
    this.texKey = key;
    this.texSrc = [near, far];
    this.tail = [];
    if (this.tex.width !== W || this.tex.height !== H) {
      this.tex.width = W;
      this.tex.height = H;
    }
    const img = ctx.createImageData(W, H);
    this.texImg = img;
    const px = new Uint32Array(img.data.buffer);
    for (let li = 0; li < 2; li++) {
      const frames = layers[li];
      if (frames.length === 0) continue;
      const isNear = li === 1;
      const norm = heatNorm(frames, HEAT_CONTRAST[this.contrast].loQ);
      const lut = isNear ? this.lut : this.lutFar;
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const x0 = Math.max(0, Math.round(this.x(f.t, g)));
        const x1 = Math.min(W, Math.max(x0 + 1, Math.round(this.x(Math.min(frames[i + 1]?.t ?? this.now, f.t + FRAME_MAX_MS), g))));
        if (i === frames.length - 1) this.tail.push({ f, x0, x1, norm, lut, clear: isNear });
        if (x1 <= 0 || x0 >= W) continue;
        if (isNear) clearSpan(px, W, H, f, x0, x1, g);
        paintFrame(px, W, H, f, x0, x1, g, norm, lut, HEAT_CONTRAST[this.contrast].gamma);
      }
    }
    ctx.putImageData(img, 0, 0);
    return true;
  }

  /** Domalowanie kolumn od poprzedniej prawej krawędzi ostatniej migawki do bieżącej chwili (w tej samej kolejności warstw). */
  private paintTail(ctx: CanvasRenderingContext2D, img: ImageData, W: number, H: number, g: Geometry): void {
    const px = new Uint32Array(img.data.buffer);
    let lo = W;
    let hi = 0;
    for (const s of this.tail) {
      const x1 = Math.min(W, Math.max(s.x0 + 1, Math.round(this.x(Math.min(this.now, s.f.t + FRAME_MAX_MS), g))));
      const x0 = Math.max(0, s.x1);
      s.x1 = Math.max(s.x1, x1);
      if (x1 <= x0) continue;
      if (s.clear) clearSpan(px, W, H, s.f, x0, x1, g);
      paintFrame(px, W, H, s.f, x0, x1, g, s.norm, s.lut, HEAT_CONTRAST[this.contrast].gamma);
      lo = Math.min(lo, x0);
      hi = Math.max(hi, x1);
    }
    if (hi > lo) ctx.putImageData(img, 0, 0, lo, 0, hi - lo, H);
  }

  // ───────────────────────── bąble ─────────────────────────

  /** Serie i ściany: próg z chwili zdarzenia, reguła przyczynowa (obiekty z godziny przed widokiem do porównania) i limity. */
  private sceneClashes(g: Geometry, span: readonly AggressorOrder[], thrAt: (t: number) => number): ClashSelection {
    return selectClashes(this.src.walls(g.tFrom - RANK_WINDOW_MS, g.tTo, 0), bursts(span, thrAt), this.now, thrAt, g.tFrom, this.src.covers);
  }

  /**
   * Bąble: reguła przyczynowa albo próg ręczny (`selectBubbles`; `span` — zlecenia od 20 świec przed widokiem), do tego
   * zlecenia podświetlonego adresu i serie. Klasa zlecenia (bitwa) — progiem z chwili zdarzenia.
   */
  private sceneBubbles(
    g: Geometry,
    span: readonly AggressorOrder[],
    series: readonly Burst[],
    thrAt: (t: number) => number
  ): { list: Bubble[]; orders: number } {
    const list = selectBubbles(span, { from: g.tFrom, intervalMs: this.ms, phone: this.phone, manual: this.manual, covers: this.src.covers });
    const orders = list.length;
    const hl = this.highlight;
    if (hl) {
      const shown = new Set(list);
      for (const o of span) if (o.time >= g.tFrom && o.taker === hl && !shown.has(o)) list.push(o);
    }
    if (list.length === 0 && series.length === 0) return { list: [], orders };
    let max = 0;
    for (const o of list) if (o.notional > max) max = o.notional;
    for (const b of series) if (b.usd > max) max = b.usd;
    // Pole koła proporcjonalne do wartości (USD)
    const radius = (usd: number) => Math.max(BUBBLE_R_MIN, BUBBLE_R_MAX * Math.sqrt(usd / max));
    const sel = this.selected;
    const out: Bubble[] = [];
    for (const o of list) {
      const r = radius(o.notional);
      const cls = classify(o, thrAt(o.time));
      const mark = hl !== '' && o.taker === hl;
      out.push({
        x: this.x(o.time, g),
        y: g.a + g.b * o.vwap,
        r,
        buy: o.side === 1,
        label: r >= BUBBLE_LABEL_R ? fmtVol(o.sz) : '',
        usd: o.notional,
        clash: cls === 'clash',
        burst: false,
        mark,
        dim: hl !== '' && !mark,
        selected: sel?.kind === 'order' && sel.order === o,
        pick: { kind: 'order', order: o, cls },
      });
    }
    for (const b of series) {
      const r = radius(b.usd);
      out.push({
        x: this.x((b.from + b.to) / 2, g),
        y: g.a + g.b * b.vwap,
        r,
        buy: b.side === 1,
        label: r >= BUBBLE_LABEL_R ? fmtVol(b.sz) : '',
        usd: b.usd,
        clash: false,
        burst: true,
        mark: false,
        dim: hl !== '',
        selected: sel?.kind === 'burst' && sel.burst.from === b.from && sel.burst.side === b.side,
        pick: { kind: 'burst', burst: b },
      });
    }
    // Mniejsze na wierzchu — nie giną pod dużymi
    return { list: out.sort((p, q) => q.r - p.r), orders };
  }

  private sceneWalls(g: Geometry, walls: readonly Wall[]): WallMark[] {
    const sel = this.selected;
    return walls.map((w) => {
      const x0 = this.x(w.from, g);
      return {
        x0,
        x1: Math.max(x0 + WALL_MIN_W_PX, this.x(w.to, g)),
        y: g.a + g.b * w.px,
        bid: w.side === 1,
        usd: w.usd,
        label: w.iceberg ? `ICE ${fmtCompact(w.usd)}` : fmtCompact(w.usd),
        ink: w.iceberg ? K.ice : K.domText,
        rank: w.iceberg ? 2 : 0,
        iceberg: w.iceberg,
        selected: sel?.kind === 'wall' && sel.wall.from === w.from && sel.wall.px === w.px && sel.wall.side === w.side,
        pick: { kind: 'wall', wall: w },
      };
    });
  }

  /** Duże zlecenia bliskiego arkusza w widocznym czasie (przeliczane po nowej migawce, zmianie zakresu albo progu). */
  private sceneLots(g: Geometry): LotMark[] {
    const near = this.src.near;
    if (!near) return [];
    const floor = this.threshold * LOT_FLOOR;
    const key = `${near.step}|${near.version}|${g.tFrom}|${floor}`;
    if (this.lotCache.key !== key) {
      const minUsd = lotThreshold(near.range(this.now - LOT_WINDOW_MS, this.now), floor);
      this.lotCache = { key, lots: largeLots(near.range(g.tFrom, g.tTo), minUsd) };
    }
    const W = this.chart?.paneSize(0).width ?? 0;
    const out: LotMark[] = [];
    const stats: LotStats = { eaten: 0, pulledNear: 0, pulled: 0, unclear: 0, far: 0, open: 0 };
    for (const l of this.lotCache.lots) {
      const x0 = this.x(l.from, g);
      const x1 = this.x(l.open ? this.now : l.to, g);
      if (x1 < 0 || x0 > W) continue;
      const end = lotEnd(l, near.step, this.src.trades ?? NO_TRADES, this.src.covers);
      stats[end ?? 'open']++;
      out.push({
        x0,
        x1: Math.max(x0 + LOT_MIN_W_PX, x1),
        y: g.a + g.b * l.px,
        bid: l.bid,
        usd: l.usd,
        label: (l.open ? this.now : l.to) - l.from >= LOT_LABEL_MIN_MS ? `${l.orders}× ${fmtCompact(l.usd / l.orders)}` : '',
        ink: l.bid ? K.lotBid : K.lotAsk,
        rank: 1,
        open: l.open,
        end,
      });
    }
    this.lotCounts = stats;
    return out.length > LOT_MAX ? out.sort((p, q) => q.usd - p.usd).slice(0, LOT_MAX) : out;
  }

  // ───────────────────────── drabina DOM ─────────────────────────

  /** Bieżący bliski arkusz: słupki od prawej krawędzi panelu w lewo, długość ∝ wielkość poziomu. */
  private sceneDom(g: Geometry): DomRow[] {
    const f = this.src.near?.latest();
    const W = this.chart?.paneSize(0).width ?? 0;
    if (!f || f.sz.length === 0 || this.now - f.t > DOM_STALE_MS || !(W > DOM_W_PX)) return [];
    const sorted = Array.from(f.sz).sort((p, q) => p - q);
    const norm = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * DOM_Q))];
    if (!(norm > 0)) return [];
    const half = f.step / 2;
    const out: DomRow[] = [];
    for (let i = 0; i < f.px.length; i++) {
      const ya = g.a + g.b * (f.px[i] + half);
      const yb = g.a + g.b * (f.px[i] - half);
      out.push({ y: Math.min(ya, yb), h: Math.abs(yb - ya), w: DOM_BAR_PX * Math.sqrt(Math.min(1, f.sz[i] / norm)), bid: i < f.nBids, label: fmtVol(f.sz[i]) });
    }
    return out;
  }
}

function sameInputs(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/**
 * Geometria panelu świec: x świecy 0 i odstęp świec, liniowa skala ceny (y = a + b·cena) i widoczny zakres czasu
 * [pierwsza widoczna świeca, `now` + 1). Null bez wykresu, świec albo widocznego zakresu.
 */
export function paneGeometry(chart: IChartApiBase<Time> | null, series: ISeriesApi<SeriesType, Time> | null, bars: readonly ProBar[], now: number): Geometry | null {
  if (!chart || !series || bars.length === 0) return null;
  const ts = chart.timeScale();
  const range = ts.getVisibleLogicalRange();
  const xa = ts.logicalToCoordinate(0 as Logical);
  const xb = ts.logicalToCoordinate(1 as Logical);
  if (!range || xa === null || xb === null || !(xb > xa)) return null;
  const p0 = bars[bars.length - 1].candle.c;
  const y0 = series.priceToCoordinate(p0);
  const y1 = series.priceToCoordinate(p0 + 1000);
  if (y0 === null || y1 === null) return null;
  const b = (y1 - y0) / 1000;
  const vf = Math.max(0, Math.floor(range.from));
  const tFrom = vf < bars.length ? bars[vf].t : bars[bars.length - 1].t;
  return { xa, sp: xb - xa, a: y0 - b * p0, b, tFrom, tTo: now + 1 };
}

/** x chwili `t` (px CSS panelu) na osi świec (`logicalOfTime`; środek świecy 0 w `g.xa`). */
export function xOfTime(bars: readonly ProBar[], ms: number, t: number, g: Geometry): number {
  return g.xa + (logicalOfTime(bars, t, ms) - 0.5) * g.sp;
}

/** Wielkości (jednostki rynku) przy percentylach `loQ` i HEAT_Q z próbki poziomów widocznych migawek. */
export function heatNorm(frames: readonly BookFrame[], loQ: number): HeatScale {
  let total = 0;
  for (const f of frames) total += f.sz.length;
  const stride = Math.max(1, Math.ceil(total / HEAT_SAMPLE));
  const sample: number[] = [];
  let k = 0;
  for (const f of frames) {
    for (let i = 0; i < f.sz.length; i++, k++) if (k % stride === 0) sample.push(f.sz[i]);
  }
  if (sample.length === 0) return { lo: 0, span: 0 };
  sample.sort((p, q) => p - q);
  const at = (q: number) => sample[Math.min(sample.length - 1, Math.floor(sample.length * q))];
  const lo = at(loQ);
  return { lo, span: at(HEAT_Q) - lo };
}

/** Pozycja poziomu wielkości `sz` na rampie 0..1: liniowo między progami skali, potem krzywa kontrastu t^gamma. */
export function heatT(sz: number, norm: HeatScale, gamma: number): number {
  if (!(norm.span > 0)) return 0;
  const t = Math.min(1, Math.max(0, (sz - norm.lo) / norm.span));
  return gamma === 1 ? t : t ** gamma;
}

export interface HeatScale {
  lo: number;
  span: number;
}

/** Ostatnia migawka warstwy z pełnego malowania: kolumny [x0, x1) i to, czym je domalować. */
interface HeatTail {
  f: BookFrame;
  x0: number;
  x1: number;
  norm: HeatScale;
  lut: Uint32Array;
  /** Bliska agregacja czyści swój zakres cen (zastępuje daleką). */
  clear: boolean;
}

/** Czyści teksturę w zakresie cen migawki (od najniższego do najwyższego poziomu) i jej kolumnach. */
function clearSpan(px: Uint32Array, W: number, H: number, f: BookFrame, x0: number, x1: number, g: Geometry): void {
  if (f.px.length === 0) return;
  let lo = f.px[0];
  let hi = f.px[0];
  for (let i = 1; i < f.px.length; i++) {
    if (f.px[i] < lo) lo = f.px[i];
    else if (f.px[i] > hi) hi = f.px[i];
  }
  const half = f.step / 2;
  let ya = Math.round(g.a + g.b * (hi + half));
  let yb = Math.round(g.a + g.b * (lo - half));
  if (ya > yb) [ya, yb] = [yb, ya];
  ya = Math.max(0, ya);
  yb = Math.min(H, yb);
  for (let y = ya; y < yb; y++) px.fill(0, y * W + x0, y * W + x1);
}

export function paintFrame(px: Uint32Array, W: number, H: number, f: BookFrame, x0: number, x1: number, g: Geometry, norm: HeatScale, lut: Uint32Array, gamma: number): void {
  const half = f.step / 2;
  for (let i = 0; i < f.px.length; i++) {
    const t = heatT(f.sz[i], norm, gamma);
    if (t <= 0.02) continue;
    const c = lut[Math.min(255, Math.round(t * 255))];
    let ya = Math.round(g.a + g.b * (f.px[i] + half));
    let yb = Math.round(g.a + g.b * (f.px[i] - half));
    if (ya > yb) [ya, yb] = [yb, ya];
    ya = Math.max(0, ya);
    yb = Math.min(H, Math.max(ya + 1, yb));
    for (let y = ya; y < yb; y++) px.fill(c, y * W + x0, y * W + x1);
  }
}

function drawBubbles(ctx: CanvasRenderingContext2D, list: readonly Bubble[], hr: number, vr: number): void {
  if (list.length === 0) return;
  const k = Math.min(hr, vr);
  const lw = Math.max(1, Math.round(k));
  for (const b of list) {
    const x = b.x * hr;
    const y = b.y * vr;
    const r = b.r * k;
    ctx.globalAlpha = b.dim ? 0.3 : 1;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    if (b.burst) {
      // Seria: pusty środek, przerywany obrys
      ctx.fillStyle = b.buy ? K.buyEdge : K.sellEdge;
      ctx.globalAlpha *= 0.45;
      ctx.fill();
      ctx.globalAlpha = b.dim ? 0.3 : 1;
      ctx.setLineDash([3 * k, 2.5 * k]);
      ctx.lineWidth = 1.5 * k;
    } else {
      const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r);
      grad.addColorStop(0, b.buy ? K.buyCore : K.sellCore);
      grad.addColorStop(1, b.buy ? K.buyEdge : K.sellEdge);
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.strokeStyle = b.buy ? K.buyRim : K.sellRim;
    ctx.stroke();
    ctx.setLineDash([]);
    if (b.clash) {
      // Bitwa: drugi pierścień
      ctx.beginPath();
      ctx.arc(x, y, r + 3 * k, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (b.mark || b.selected) {
      ctx.beginPath();
      ctx.arc(x, y, r + (b.clash ? 6 : 3) * k, 0, Math.PI * 2);
      ctx.strokeStyle = b.selected ? K.selected : K.mark;
      ctx.lineWidth = 2 * k;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

/** Linie dużych zleceń: pełne, gdy zlecenie nadal jest w arkuszu, przygaszone po zniknięciu. */
function drawLots(ctx: CanvasRenderingContext2D, list: readonly LotMark[], hr: number, vr: number): void {
  const h = Math.max(1, Math.round(1.5 * vr));
  for (const l of list) {
    ctx.globalAlpha = l.open ? 1 : 0.55;
    ctx.fillStyle = l.bid ? K.lotBid : K.lotAsk;
    const x0 = Math.round(l.x0 * hr);
    const x1 = Math.round(l.x1 * hr);
    const y = Math.round(l.y * vr - h / 2);
    if (l.end === 'pulled' || l.end === 'pulledNear') {
      // Zdjęte bez transakcji: linia przerywana
      const dash = Math.round(4 * hr);
      for (let x = x0; x < x1; x += 2 * dash) ctx.fillRect(x, y, Math.min(dash, x1 - x), h);
    } else ctx.fillRect(x0, y, x1 - x0, h);
    ctx.globalAlpha = 1;
    const r = Math.round(3 * vr);
    const cy = y + h / 2;
    if (l.end === 'eaten') {
      // Zjedzone: pełna kropka na końcu
      ctx.beginPath();
      ctx.arc(x1, cy, r, 0, Math.PI * 2);
      ctx.fill();
    } else if (l.end === 'pulledNear') {
      // Zdjęte przy cenie: ×
      ctx.strokeStyle = K.lotPulledNear;
      ctx.lineWidth = Math.max(1, Math.round(1.5 * hr));
      ctx.beginPath();
      ctx.moveTo(x1 - r, cy - r);
      ctx.lineTo(x1 + r, cy + r);
      ctx.moveTo(x1 + r, cy - r);
      ctx.lineTo(x1 - r, cy + r);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawWalls(ctx: CanvasRenderingContext2D, list: readonly WallMark[], hr: number, vr: number): void {
  if (list.length === 0) return;
  const h = Math.max(2, Math.round(WALL_H_PX * vr));
  for (const w of list) {
    const x0 = Math.round(w.x0 * hr);
    const x1 = Math.round(w.x1 * hr);
    const y = Math.round(w.y * vr - h / 2);
    if (w.selected) {
      ctx.fillStyle = K.selected;
      ctx.fillRect(x0 - 2, y - 2, x1 - x0 + 4, h + 4);
    }
    ctx.fillStyle = w.bid ? K.domBid : K.domAsk;
    ctx.fillRect(x0, y, x1 - x0, h);
    if (w.iceberg) {
      const r = Math.round(4 * vr);
      const cy = y + h / 2;
      ctx.fillStyle = K.ice;
      ctx.beginPath();
      ctx.moveTo(x1 + r, cy - r);
      ctx.lineTo(x1 + 2 * r, cy);
      ctx.lineTo(x1 + r, cy + r);
      ctx.lineTo(x1, cy);
      ctx.closePath();
      ctx.fill();
    }
  }
}

/**
 * Podpisy liczbowe: wartość w bąblu (na środku), a ściany i dużego zlecenia na tle przed jego początkiem (przy lewej
 * krawędzi, gdy początek jest poza widokiem), a gdy tam zajęte — za końcem belki. Podpis dostaje najwyżej `limit`
 * największych obiektów w widoku (najpierw góry lodowe, potem duże zlecenia stojące, w każdej grupie większe), obiekt
 * pod kursorem i zaznaczony zawsze; podpis nie nachodzi na inny podpis, na etykiety poziomów, na 10 ostatnich świec ani
 * (ściana) na bąbel. Przy świecach węższych niż 4 px podpisów nie ma (labelPlacement.ts).
 */
function drawLabels(
  ctx: CanvasRenderingContext2D,
  list: readonly (ValueLabel & { pick?: LiquidityPick; selected?: boolean })[],
  bubbles: readonly Bubble[],
  width: number,
  hr: number,
  vr: number,
  o: { limit: number; barPx: number; blocked: readonly Box[]; forced: (x: { pick?: LiquidityPick; selected?: boolean }) => boolean }
): void {
  if (list.length === 0 && bubbles.length === 0) return;
  ctx.font = `600 ${Math.round(10 * vr)}px ${MONO}`;
  ctx.textBaseline = 'middle';
  const pad = Math.round(3 * hr);
  const gap = Math.round(4 * hr);
  const th = Math.round(13 * vr);
  const cands: LabelCandidate[] = [];
  const draws = new Map<string, (spot: number) => void>();
  bubbles.forEach((b, i) => {
    if (!b.label || b.dim) return;
    const tw = ctx.measureText(b.label).width / hr;
    const key = `b${i}`;
    cands.push({ key, usd: b.usd, rank: 0, overBubbles: true, forced: o.forced(b), spots: [{ l: b.x - tw / 2, r: b.x + tw / 2, t: b.y - 6, b: b.y + 6 }] });
    draws.set(key, () => {
      ctx.textAlign = 'center';
      ctx.fillStyle = K.label;
      ctx.fillText(b.label, b.x * hr, b.y * vr);
    });
  });
  list.forEach((w, i) => {
    if (!w.label) return;
    const tw = Math.ceil(ctx.measureText(w.label).width);
    const y = Math.round(w.y * vr);
    // Prawa krawędź tekstu: przed belką albo za nią; prostokąt etykiety w px CSS (bąble też są w px CSS)
    const before = Math.max(tw + 2 * pad, Math.round(w.x0 * hr) - gap);
    const after = Math.round(w.x1 * hr) + gap + pad + tw;
    const rect = (xr: number): Box => ({ l: (xr - tw - pad) / hr, r: (xr + pad) / hr, t: (y - th / 2) / vr, b: (y + th / 2) / vr });
    const xs = after + pad <= width ? [before, after] : [before];
    const key = `v${i}`;
    cands.push({ key, usd: w.usd, rank: w.rank, overBubbles: w.rank >= 1, forced: o.forced(w), spots: xs.map(rect) });
    draws.set(key, (spot) => {
      const xr = xs[spot];
      ctx.textAlign = 'right';
      ctx.fillStyle = K.labelBg;
      ctx.fillRect(xr - tw - pad, y - th / 2, tw + 2 * pad, th);
      // Znacznik strony od strony belki
      const edge = Math.max(1, Math.round(hr));
      ctx.fillStyle = w.bid ? K.domBid : K.domAsk;
      ctx.fillRect(xr === before ? xr + pad - edge : xr - tw - pad, y - th / 2, edge, th);
      ctx.fillStyle = w.ink;
      ctx.fillText(w.label, xr, y);
    });
  });
  const placed = placeLabels(cands, { limit: o.limit, barPx: o.barPx, blocked: o.blocked, circles: bubbles });
  for (const [key, spot] of placed) draws.get(key)?.(spot);
}

/** Ten sam obiekt (bąbel, seria albo ściana) w dwóch wyborach. */
function samePick(a: LiquidityPick | null, b: LiquidityPick | null): boolean {
  if (!a || !b || a.kind !== b.kind) return a === b;
  if (a.kind === 'order' && b.kind === 'order') return a.order === b.order;
  if (a.kind === 'burst' && b.kind === 'burst') return a.burst.from === b.burst.from && a.burst.side === b.burst.side;
  if (a.kind === 'wall' && b.kind === 'wall') return a.wall.from === b.wall.from && a.wall.px === b.wall.px && a.wall.side === b.wall.side;
  return false;
}

function drawDom(ctx: CanvasRenderingContext2D, rows: readonly DomRow[], right: number, hr: number, vr: number): void {
  if (rows.length === 0) return;
  const xr = Math.round(right * hr);
  const gap = Math.max(1, Math.round(vr));
  ctx.font = `500 ${Math.round(10 * vr)}px ${MONO}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  // Liczba tylko wtedy, gdy nie nachodzi na poprzednią (gęsta drabina przy oddaleniu)
  let lastY = Number.NEGATIVE_INFINITY;
  const minGap = DOM_LABEL_GAP_PX * vr;
  for (const r of rows) {
    const y = Math.round(r.y * vr);
    const h = Math.max(1, Math.round(r.h * vr) - (r.h >= 4 ? gap : 0));
    const w = Math.max(1, Math.round(r.w * hr));
    ctx.fillStyle = r.bid ? K.domBid : K.domAsk;
    ctx.fillRect(xr - w, y, w, h);
    const ty = y + h / 2;
    if (r.h >= DOM_LABEL_ROW_PX && Math.abs(ty - lastY) >= minGap) {
      ctx.fillStyle = K.domText;
      ctx.fillText(r.label, xr - w - Math.round(3 * hr), ty);
      lastY = ty;
    }
  }
}
