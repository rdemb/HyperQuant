/**
 * Mapa likwidacji z pozycji on-chain Hyperliquid (`clearinghouseState` każdego portfela) — czysta funkcja współdzielona
 * przez skaner na serwerze i stronę. Bez importów zewnętrznych (uruchamiana także natywnie przez Node 24).
 * Publikowane są wyłącznie agregaty: kubełki ceny likwidacji, liczności i pokrycie open interest — nigdy adresy.
 */

export interface ScannedPosition {
  /** Rozmiar pozycji w BTC ze znakiem (+ long, − short) */
  szi: number;
  entryPx: number;
  /** Cena likwidacji z API; null = pozycja w pełni zabezpieczona (brak likwidacji) */
  liqPx: number | null;
  /** Czas odczytu pozycji, ms UTC */
  scannedAt: number;
}

export interface LiqBucket {
  /** Dolna krawędź kubełka ceny likwidacji, USD */
  px: number;
  /** Nominał likwidowany w kubełku: Σ |szi|·liqPx, USD */
  ntlUsd: number;
  /** Liczba pozycji */
  n: number;
}

export interface LiqMap {
  v: 1;
  coin: string;
  asOf: number;
  markPx: number;
  stepUsd: number;
  /** Likwidacje longów (sprzedaż przy spadku), rosnąco po cenie */
  longs: LiqBucket[];
  /** Likwidacje shortów (kupno przy wzroście), rosnąco po cenie */
  shorts: LiqBucket[];
  coverage: {
    positions: number;
    addresses: number;
    /** Σ |szi| zeskanowanych pozycji, BTC */
    scannedBtc: number;
    /** Σ szi longów i Σ |szi| shortów — samokontrola: przy pełnym pokryciu obie ≈ OI */
    longBtc: number;
    shortBtc: number;
    /** Pozycje z ceną likwidacji po złej stronie ceny mark (nieaktualny odczyt) — poza kubełkami */
    wrongSide: number;
    /** Open interest z API (jedna strona rynku), BTC */
    oiBtc: number;
    /** scannedBtc / (2·oiBtc), ≤ 1 */
    share: number;
  };
  /** Wiek odczytów pozycji w minutach; ntlP50 = mediana ważona nominałem (wiek tego, co waży na mapie) */
  ageMin: { p50: number; p90: number; ntlP50: number };
  /** Czas kontekstu rynku (mark, OI), ms UTC */
  ctxAt: number;
  method: string;
}

/** Mantysy „okrągłych” kroków w każdej dekadzie (dla BTC: 10, 20, 25, 50, 100, 200, 250, 500, 1000). */
const STEP_MANTISSAS = [1, 2, 2.5, 5];

/**
 * „Okrągły” krok kubełków najbliższy (w skali log) zadanej wartości, np. 0,1% ceny — w dowolnej dekadzie, więc mapa
 * rynku za kilka dolarów (NEAR, SOL) ma tę samą rozdzielczość względną co mapa BTC.
 */
export function niceStep(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const e = Math.floor(Math.log10(x));
  let best = 10 ** e;
  for (let k = e - 1; k <= e + 1; k++) {
    for (const m of STEP_MANTISSAS) {
      const s = Number((m * 10 ** k).toPrecision(3));
      if (Math.abs(Math.log(s / x)) < Math.abs(Math.log(best / x))) best = s;
    }
  }
  return best;
}

/** Dolna granica kubełka ceny `px` przy kroku `step`, bez szumu zmiennoprzecinkowego (krok 0,0025 → 4 miejsca). */
export function bucketFloor(px: number, step: number): number {
  const decimals = Math.max(0, Math.ceil(-Math.log10(step)) + 1);
  return Number((Math.floor(px / step + 1e-9) * step).toFixed(decimals));
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Kubełek z mniej niż tyloma pozycjami ma nominał zaokrąglony do 2 cyfr znaczących (prywatność pojedynczych pozycji). */
export const LIQ_MIN_N = 3;

function toBuckets(map: Map<number, LiqBucket>): LiqBucket[] {
  return [...map.values()].map((b) => (b.n < LIQ_MIN_N ? { ...b, ntlUsd: Number(b.ntlUsd.toPrecision(2)) } : b)).sort((a, b) => a.px - b.px);
}

/**
 * Domyślny zakres mapy: ceny likwidacji w ±15% od ceny mark (skaner nie podaje innego), więc poza tym zakresem mapa
 * nic nie mówi — brak kubełka to tam brak danych, nie zero.
 */
export const LIQ_MAP_RANGE = 0.15;

/**
 * Progi publikacji mapy rynku innego niż rynek skanera (etap M1, `backend/scanner/marketShadow.ts`): pokrycie OI co
 * najmniej 30%, mediana wieku odczytów ważona nominałem najwyżej 30 min (próg alarmu mapy BTC), co najmniej 50 pozycji.
 * Wspólne dla skanera i strony (opis, dlaczego rynek nie ma mapy).
 */
export const LIQ_MAP_PUBLISH = { minShare: 0.3, maxAgeMin: 30, minPositions: 50 } as const;

/**
 * Kubełki stałego kroku USD (~0.1% ceny), osobno longi i shorty, w zakresie ±rangePct od ceny mark; kubełek z mniej
 * niż `LIQ_MIN_N` pozycjami ma zaokrąglony nominał. Pokrycie: Σ|szi| / (2·OI) — OI z Hyperliquid liczy jedną stronę
 * rynku, a skan widzi obie.
 */
export function buildLiqMap(
  positions: ScannedPosition[],
  o: { coin: string; markPx: number; oiBtc: number; asOf: number; addresses: number; rangePct?: number; ctxAt?: number }
): LiqMap {
  const rangePct = o.rangePct ?? LIQ_MAP_RANGE;
  const step = niceStep(o.markPx * 0.001);
  const longs = new Map<number, LiqBucket>();
  const shorts = new Map<number, LiqBucket>();
  let scannedBtc = 0;
  let longBtc = 0;
  let shortBtc = 0;
  let wrongSide = 0;
  const ages: number[] = [];
  const weighted: [number, number][] = [];
  for (const p of positions) {
    scannedBtc += Math.abs(p.szi);
    if (p.szi > 0) longBtc += p.szi;
    else shortBtc -= p.szi;
    const age = (o.asOf - p.scannedAt) / 60_000;
    ages.push(age);
    weighted.push([age, Math.abs(p.szi) * p.entryPx]);
    if (p.liqPx === null || !(p.liqPx > 0) || p.szi === 0) continue;
    // Long z likwidacją nad ceną albo short pod ceną już by zniknął — odczyt jest nieaktualny, nie wchodzi do mapy
    if (p.szi > 0 ? p.liqPx >= o.markPx : p.liqPx <= o.markPx) {
      wrongSide++;
      continue;
    }
    if (Math.abs(p.liqPx / o.markPx - 1) > rangePct) continue;
    const px = bucketFloor(p.liqPx, step);
    const side = p.szi > 0 ? longs : shorts;
    const b = side.get(px) ?? { px, ntlUsd: 0, n: 0 };
    b.ntlUsd += Math.abs(p.szi) * p.liqPx;
    b.n++;
    side.set(px, b);
  }
  ages.sort((a, b) => a - b);
  weighted.sort((a, b) => a[0] - b[0]);
  const totalW = weighted.reduce((s, [, w]) => s + w, 0);
  let ntlP50 = 0;
  for (let i = 0, cum = 0; i < weighted.length; i++) {
    cum += weighted[i][1];
    if (cum >= totalW / 2) {
      ntlP50 = weighted[i][0];
      break;
    }
  }
  const share = o.oiBtc > 0 ? Math.min(1, scannedBtc / (2 * o.oiBtc)) : 0;
  return {
    v: 1,
    coin: o.coin,
    asOf: o.asOf,
    markPx: o.markPx,
    stepUsd: step,
    longs: toBuckets(longs),
    shorts: toBuckets(shorts),
    coverage: { positions: positions.length, addresses: o.addresses, scannedBtc, longBtc, shortBtc, wrongSide, oiBtc: o.oiBtc, share },
    ageMin: { p50: quantile(ages, 0.5), p90: quantile(ages, 0.9), ntlP50 },
    ctxAt: o.ctxAt ?? o.asOf,
    method: 'hl-clearinghouse-v1',
  };
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBuckets = (v: unknown): v is LiqBucket[] =>
  Array.isArray(v) && v.every((b) => b && fin((b as LiqBucket).px) && fin((b as LiqBucket).ntlUsd) && fin((b as LiqBucket).n));

/**
 * Plik mapy rynku w repo danych: `liq-map/BTC.json`, dla rynku HIP-3 `liq-map/xyz-GOLD.json` (giełda i nazwa bez dwukropka,
 * jak katalogi historii). null — symbol spoza wzorca (nie trafia do ścieżki).
 */
export function liqMapPath(coin: string): string | null {
  const m = /^(?:([a-z0-9]{1,8}):)?([A-Za-z0-9]{1,16})$/.exec(coin);
  return m ? `liq-map/${m[1] ? `${m[1]}-` : ''}${m[2]}.json` : null;
}

/** Walidacja mapy pobranej z sieci — zły kształt = brak danych, nigdy częściowo użyta mapa. */
export function isLiqMap(x: unknown): x is LiqMap {
  if (!x || typeof x !== 'object') return false;
  const m = x as Partial<LiqMap>;
  return (
    m.v === 1 &&
    typeof m.coin === 'string' &&
    fin(m.asOf) &&
    fin(m.ctxAt) &&
    fin(m.markPx) &&
    fin(m.stepUsd) &&
    isBuckets(m.longs) &&
    isBuckets(m.shorts) &&
    !!m.coverage &&
    fin(m.coverage.share) &&
    fin(m.coverage.scannedBtc) &&
    fin(m.coverage.oiBtc) &&
    fin(m.coverage.positions) &&
    fin(m.coverage.addresses) &&
    !!m.ageMin &&
    fin(m.ageMin.p50) &&
    fin(m.ageMin.p90) &&
    fin(m.ageMin.ntlP50)
  );
}
