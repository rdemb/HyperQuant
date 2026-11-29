import type { BookQuality, BookSnapshot, Side } from '../hl/parse';

/**
 * Historia arkusza zleceń z kanału `l2Book`: migawki 20 poziomów na stronę w jednej agregacji ceny
 * (krok kubełka). Hyperliquid nie udostępnia historii arkusza, więc zapis zaczyna się od otwarcia strony.
 * Migawka obowiązuje do następnej — z tego powstaje mapa ciepła płynności w czasie.
 */

export interface BookFrame {
  /** Czas migawki (ms, zegar giełdy). */
  t: number;
  /** Krok kubełka ceny (USD). */
  step: number;
  /** Ceny poziomów: najpierw bidy (malejąco), potem aski (rosnąco). */
  px: Float64Array;
  /** Wielkości (jednostki rynku) w tej samej kolejności. */
  sz: Float64Array;
  /** Liczba zleceń na poziomie (NaN, gdy API jej nie podało). */
  n: Float64Array;
  nBids: number;
  /** Migawka arkusza bez agregacji ceny z historii serwera (na żywo osobny kanał rozpoznaje sklep). */
  exact?: true;
  /** Brak w starszym archiwum oznacza nieustaloną kompletność stron. */
  quality?: BookQuality;
}

/** Krok agregacji migawki: najmniejsza różnica sąsiednich cen po jednej stronie, zaokrąglona do potęgi 10. */
export function bookStep(snap: BookSnapshot): number {
  let min = Number.POSITIVE_INFINITY;
  for (const side of [snap.bids, snap.asks]) {
    for (let i = 1; i < side.length; i++) {
      const d = Math.abs(side[i].px - side[i - 1].px);
      if (d > 0 && d < min) min = d;
    }
  }
  if (!Number.isFinite(min)) return Number.NaN;
  return 10 ** Math.round(Math.log10(min));
}

export function toFrame(snap: BookSnapshot, step: number): BookFrame {
  const n = snap.bids.length + snap.asks.length;
  const px = new Float64Array(n);
  const sz = new Float64Array(n);
  const cnt = new Float64Array(n);
  let k = 0;
  for (const l of [...snap.bids, ...snap.asks]) {
    px[k] = l.px;
    sz[k] = l.sz;
    cnt[k++] = l.n;
  }
  return { t: snap.time, step, px, sz, n: cnt, nBids: snap.bids.length, ...(snap.quality && { quality: snap.quality }) };
}

export type BookLevelReading =
  | { kind: 'observed'; size: number }
  | { kind: 'empty'; size: 0 }
  | { kind: 'missing'; reason: 'side' | 'invalid' | 'outside-range' | 'incomplete' };

/** Odczyt jednej strony w jej faktycznej głębokości. Brak wiersza to zero tylko z potwierdzeniem kompletności. */
export function readBookLevel(frame: BookFrame, side: 'bid' | 'ask', price: number): BookLevelReading {
  const from = side === 'bid' ? 0 : frame.nBids;
  const to = side === 'bid' ? frame.nBids : frame.px.length;
  const quality = frame.quality?.[side];
  if (quality?.kind === 'missing') return { kind: 'missing', reason: 'side' };
  if (from >= to) return { kind: 'missing', reason: quality?.rejectedRows ? 'incomplete' : 'side' };
  if (quality?.strictlyOrdered === false || !Number.isFinite(price) || price <= 0) return { kind: 'missing', reason: 'invalid' };
  let size: number | null = null;
  for (let i = from; i < to; i++) {
    const px = frame.px[i];
    const qty = frame.sz[i];
    if (!Number.isFinite(px) || px <= 0 || !Number.isFinite(qty) || qty < 0
      || (i > from && (side === 'bid' ? px >= frame.px[i - 1] : px <= frame.px[i - 1]))) {
      return { kind: 'missing', reason: 'invalid' };
    }
    if (px === price) size = qty;
  }
  if (size !== null) return { kind: 'observed', size };
  const low = side === 'bid' ? frame.px[to - 1] : frame.px[from];
  const high = side === 'bid' ? frame.px[from] : frame.px[to - 1];
  if (price < low || price > high) return { kind: 'missing', reason: 'outside-range' };
  return quality?.rejectedRows === 0 ? { kind: 'empty', size: 0 } : { kind: 'missing', reason: 'incomplete' };
}

/**
 * Duże zlecenie w arkuszu: poziom, na którym średnie zlecenie (wartość poziomu / liczba zleceń) jest od progu —
 * jedno albo kilka dużych zleceń, a nie tłum drobnych. Trwa, dopóki poziom może je mieścić (patrz `largeLots`);
 * `open` — jest w najnowszej migawce.
 */
export interface LargeLot {
  px: number;
  bid: boolean;
  from: number;
  to: number;
  open: boolean;
  /** Wartość poziomu (USD) i liczba zleceń w migawce z największym średnim zleceniem. */
  usd: number;
  orders: number;
  /** Ostatnia migawka ze zleceniem: czas, wartość poziomu (USD) i najlepsza cena strony zlecenia. */
  lastAt: number;
  lastUsd: number;
  lastBest: number;
  /**
   * Koniec: 'gone' — zniknęło w zasięgu widocznych poziomów (`to` = pierwsza migawka bez niego), 'far' — cena odjechała
   * poza zasięg na dłużej niż LOT_GAP_MS; null — trwa albo jeszcze nie wiadomo (czeka na migawkę albo na powrót ceny).
   */
  end: 'gone' | 'far' | null;
}

/**
 * Próg dużego zlecenia w arkuszu z samego arkusza: kwantyl `q` średniego zlecenia poziomu (wartość / liczba zleceń)
 * ze wszystkich poziomów migawek, nie niżej niż `floorUsd`. Stały próg w USD nie przenosi się między rynkami
 * (pomiar 24.10: mediana średniego zlecenia BTC i ETH ok. 49 tys. USD, HYPE ok. 6 tys.). Bez migawek — `floorUsd`.
 */
export function lotThreshold(frames: readonly BookFrame[], floorUsd: number, q = 0.99): number {
  const xs: number[] = [];
  for (const f of frames) {
    for (let i = 0; i < f.px.length; i++) if (f.n[i] >= 1) xs.push((f.sz[i] * f.px[i]) / f.n[i]);
  }
  if (xs.length === 0) return floorUsd;
  xs.sort((a, b) => a - b);
  return Math.max(floorUsd, xs[Math.min(xs.length - 1, Math.floor(q * xs.length))]);
}

/** Ciągłość dużego zlecenia: poziom mieści co najmniej tyle jego wartości i nie traci tyle między migawkami. */
const LOT_HOLD = 0.75;
/** Cena poza widocznymi poziomami migawki (20 na stronę): zlecenie czeka najwyżej tyle ms na powrót ceny w zasięg. */
export const LOT_GAP_MS = 60_000;
/**
 * Tyle migawek z rzędu poziom może nie mieścić zlecenia, zanim zlecenie się kończy: chwilowy spadek wielkości poziomu
 * (odświeżenie kwotowania między migawkami co ~12 s) nie tnie linii. Pomiar 28–29.11 (BTC, 24 h): bez tolerancji 33%
 * „zniknięć” wracało na tę samą cenę w następnej migawce, z tolerancją jednej migawki — 2,5%.
 */
export const LOT_MISS = 1;

/** Cena głębiej niż najdalszy widoczny poziom strony zlecenia (bidy malejąco, aski rosnąco). */
function beyond(f: BookFrame, l: LargeLot): boolean {
  if (l.bid) return f.nBids === 0 || l.px < f.px[f.nBids - 1];
  return f.px.length === f.nBids || l.px > f.px[f.px.length - 1];
}

/**
 * Duże zlecenia z kolejnych migawek jednej agregacji (rosnąco po czasie), w kolejności pojawienia się. Start: średnie
 * zlecenie poziomu od `minUsd`. Dołączenie drobnych zleceń obniża średnią, ale duże zlecenie nadal stoi, więc koniec
 * dopiero, gdy poziom nie mieści LOT_HOLD jego wartości, stracił tyle od poprzedniej migawki (zdjęte albo wypełnione)
 * albo zniknął z arkusza przez więcej niż LOT_MISS migawek z rzędu. Poza widocznymi poziomami zlecenie trwa bez
 * przedłużania linii, najwyżej LOT_GAP_MS. Jak się skończyło (zjedzone czy zdjęte), mówi `lotEnd` z taśmy.
 */
export function largeLots(frames: readonly BookFrame[], minUsd: number): LargeLot[] {
  const live = new Map<string, { lot: LargeLot; size: number; prev: number; miss: number; missAt: number }>();
  const out: LargeLot[] = [];
  for (const f of frames) {
    const seen = new Set<string>();
    const bestBid = f.nBids > 0 ? f.px[0] : Number.NaN;
    const bestAsk = f.px.length > f.nBids ? f.px[f.nBids] : Number.NaN;
    for (let i = 0; i < f.px.length; i++) {
      const orders = f.n[i];
      const usd = f.sz[i] * f.px[i];
      const bid = i < f.nBids;
      const key = `${bid ? 'b' : 'a'}${f.px[i]}`;
      const cur = live.get(key);
      if (cur) {
        if (usd < LOT_HOLD * cur.size || usd < cur.prev - LOT_HOLD * cur.size) continue;
        seen.add(key);
        cur.lot.to = f.t;
        cur.prev = usd;
        cur.miss = 0;
        cur.lot.lastAt = f.t;
        cur.lot.lastUsd = usd;
        cur.lot.lastBest = bid ? bestBid : bestAsk;
        if (orders >= 1 && usd / orders > cur.lot.usd / cur.lot.orders) {
          cur.lot.usd = usd;
          cur.lot.orders = orders;
        }
        continue;
      }
      if (!(orders >= 1) || usd / orders < minUsd) continue;
      seen.add(key);
      const lot: LargeLot = { px: f.px[i], bid, from: f.t, to: f.t, open: true, usd, orders, lastAt: f.t, lastUsd: usd, lastBest: bid ? bestBid : bestAsk, end: null };
      live.set(key, { lot, size: usd / orders, prev: usd, miss: 0, missAt: 0 });
      out.push(lot);
    }
    for (const [key, e] of live) {
      if (seen.has(key)) continue;
      const lot = e.lot;
      const far = beyond(f, lot);
      if (far && f.t - lot.to <= LOT_GAP_MS) continue;
      if (!far && e.miss < LOT_MISS) {
        if (e.miss === 0) e.missAt = f.t;
        e.miss++;
        continue;
      }
      if (!far) lot.to = e.miss > 0 ? e.missAt : f.t;
      lot.open = false;
      lot.end = far ? 'far' : 'gone';
      live.delete(key);
    }
  }
  // Czekające poza zasięgiem nie są w najnowszej migawce
  const last = frames[frames.length - 1];
  for (const { lot } of live.values()) if (lot.to < last.t) lot.open = false;
  return out;
}

/**
 * Wynik końca dużego zlecenia z taśmy (Uczciwość płynności): 'eaten' — zjedzone, 'pulledNear' — zdjęte przy cenie,
 * 'pulled' — zdjęte dalej od ceny, 'unclear' — niejednoznaczne (częściowo zjedzone albo okno bez pełnej taśmy),
 * 'far' — cena odjechała poza zasięg arkusza, więc nie wiadomo.
 */
export type LotEnd = 'eaten' | 'pulledNear' | 'pulled' | 'unclear' | 'far';
/** Zjedzone: obrót agresorów po cenie poziomu lub przez nią w oknie zniknięcia ≥ tyle wartości poziomu przy ostatnim widoku. */
export const LOT_EATEN = 0.5;
/** Poniżej tego udziału obrotu zlecenie jest zdjęte; między nim a LOT_EATEN — niejednoznaczne. */
export const LOT_PULLED = 0.1;
/** Zdjęte „przy cenie”: w ostatniej migawce najwyżej tyle (udział ceny) od najlepszej ceny swojej strony. */
export const LOT_NEAR = 0.001;

/**
 * Jak skończyło się duże zlecenie: obrót agresorów w oknie (ostatnia migawka ze zleceniem, pierwsza bez niego] po cenie
 * poziomu lub przez nią — sprzedaż na bid w kubełku poziomu albo niżej, kupno na ask w kubełku albo wyżej (`step` —
 * krok agregacji). Pomiar 28–29.11 (BTC, bliska agregacja, 24 h, 610 zniknięć w zasięgu): zjedzone 2,3%, częściowo 2,1%,
 * zdjęte przy cenie 4,1%, zdjęte dalej 91,5% (mediana 0,29% od najlepszej ceny, ok. 25 s życia). `covered` — czy taśma
 * pokrywa okno; bez pełnej taśmy wynik niejednoznaczny. null — zlecenie trwa albo jeszcze nie wiadomo.
 */
export function lotEnd(
  l: LargeLot,
  step: number,
  trades: (from: number, to: number, fn: (t: number, px: number, sz: number, side: Side) => void) => void,
  covered: (from: number, to: number) => boolean
): LotEnd | null {
  if (l.end === null) return null;
  if (l.end === 'far') return 'far';
  if (!covered(l.lastAt, l.to + 1)) return 'unclear';
  let usd = 0;
  trades(l.lastAt + 1, l.to + 1, (_t, px, sz, side) => {
    if (l.bid ? side === -1 && px < l.px + step : side === 1 && px > l.px - step) usd += px * sz;
  });
  const share = l.lastUsd > 0 ? usd / l.lastUsd : 0;
  if (share >= LOT_EATEN) return 'eaten';
  if (share >= LOT_PULLED) return 'unclear';
  return Math.abs(l.lastBest - l.px) / l.px <= LOT_NEAR ? 'pulledNear' : 'pulled';
}

/** Migawki jednej agregacji, rosnąco po czasie. */
export class BookHistory {
  private frames: BookFrame[] = [];
  /** Zmienia się z każdą nową migawką (klucz pamięci podręcznej rysowania). */
  version = 0;

  constructor(readonly step: number) {}

  get length(): number {
    return this.frames.length;
  }

  add(f: BookFrame): void {
    const arr = this.frames;
    const last = arr[arr.length - 1];
    if (last && f.t <= last.t) {
      if (f.t === last.t) arr[arr.length - 1] = f;
      else return; // starsza migawka po ponownym połączeniu — kolejność czasu zostaje
    } else arr.push(f);
    this.version++;
  }

  /** Migawki z historii serwera, scalone po czasie (ta sama chwila — zostaje istniejąca). */
  restore(list: readonly BookFrame[]): void {
    const have = new Set(this.frames.map((f) => f.t));
    const add = list.filter((f) => !have.has(f.t));
    if (add.length === 0) return;
    this.frames = [...this.frames, ...add].sort((a, b) => a.t - b.t);
    this.version++;
  }

  /** Wszystkie migawki, rosnąco po czasie (bez kopii). */
  list(): readonly BookFrame[] {
    return this.frames;
  }

  latest(): BookFrame | null {
    return this.frames[this.frames.length - 1] ?? null;
  }

  /** Migawki obowiązujące w [from, to): także ostatnia sprzed `from`. */
  range(from: number, to: number): BookFrame[] {
    const arr = this.frames;
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].t < from) lo = mid + 1;
      else hi = mid;
    }
    const start = Math.max(0, lo - 1);
    let end = lo;
    while (end < arr.length && arr[end].t < to) end++;
    return arr.slice(start, end);
  }

  prune(before: number): void {
    let i = 0;
    while (i < this.frames.length - 1 && this.frames[i + 1].t <= before) i++;
    if (i > 0) {
      this.frames = this.frames.slice(i);
      this.version++;
    }
  }
}

/** Cyfry znaczące l2Book (wspólne z rejestratorem historii na serwerze). */
export { bookSigFigs } from '../../../utils/tapeHistory';
