import type { LiqMap } from '../../../utils/liqMap';
import { LIQ_DAY_MS, LIQ_HOUR_MS, LIQ_INDEX_PATH, type LiqSnap, type LiqSpan, decodeLiqFile, isLiqHistoryIndex, liqFilePath, snapOf } from '../../../utils/liqHistory';
import { historyMarketDir } from '../../../utils/tapeHistory';
import type { BookFrame } from '../core/book';
import type { ProStore } from './proStore';
import { type Fetcher, HISTORY_BASE, gzJson } from './serverHistory';

/**
 * Historia map likwidacji dla warstwy „Heatmapa likwidacji” (pliki skanera w `liq/` gałęzi historii, format
 * src/utils/liqHistory.ts): zamknięte doby z plików dobowych, dzisiejsze godziny z plików godzinowych, a najnowsza kolumna
 * z bieżącej mapy (`setLive`). Pliki od lewej krawędzi widoku; zamknięty plik pobieramy raz, plik bieżącej godziny
 * (skaner nadpisuje go co 5 min) najwyżej co OPEN_TTL_MS. Migawki trzymane jako kolumny w tablicach typowanych.
 */

const INDEX_TTL_MS = 5 * 60_000;
const OPEN_TTL_MS = 5 * 60_000;

/**
 * Kolumna heatmapy: migawka mapy, strony jako migawki arkusza (`px` — środek kubełka, `sz` — log10 nominału USD).
 * Skala logarytmiczna, bo nominały kubełków mają długi ogon: na mapie BTC z 29.11 mediana 0,43 mln USD, 99,5. percentyl
 * 71 mln — przy skali liniowej (jak mapa ciepła arkusza) widać było 2,9% kubełków, przy logarytmicznej 18,4%.
 */
export interface LiqColumn {
  t: number;
  share: number;
  ageMin: number;
  longs: BookFrame;
  shorts: BookFrame;
}

/** Część magazynu rynku, której potrzebuje historia (rynek, zegar, powiadomienie o nowych danych). */
export type LiqHeatStore = Pick<ProStore, 'coin' | 'serverNow' | 'bump'>;
const defaultFetch: Fetcher = (url) => fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(20_000) });

/** Liczności kubełków nie są publikowane: wspólna pusta tablica zamiast NaN na każdy kubełek (pamięć przy 7 dniach). */
const NO_COUNTS = new Float64Array(0);

function side(bs: readonly [number, number][], t: number, step: number): BookFrame {
  const px = new Float64Array(bs.length);
  const sz = new Float64Array(bs.length);
  for (let i = 0; i < bs.length; i++) {
    px[i] = bs[i][0] + step / 2;
    sz[i] = Math.log10(bs[i][1]);
  }
  return { t, step, px, sz, n: NO_COUNTS, nBids: 0 };
}

export function columnOf(s: LiqSnap): LiqColumn {
  return { t: s.t, share: s.share, ageMin: s.ageMin, longs: side(s.longs, s.t, s.step), shorts: side(s.shorts, s.t, s.step) };
}

export class LiqHeatHistory {
  private readonly files = new Map<string, LiqColumn[]>();
  private readonly loadedAt = new Map<string, number>();
  private readonly failed = new Set<string>();
  private index: { hours: number[]; days: number[] } | null = null;
  private indexAt = Number.NEGATIVE_INFINITY;
  private from = Number.POSITIVE_INFINITY;
  private busy = false;
  private live: LiqColumn | null = null;
  private merged: LiqColumn[] | null = null;
  /** Rośnie z każdą zmianą kolumn (klucz przerysowania warstwy). */
  version = 0;

  constructor(
    private readonly store: LiqHeatStore,
    private readonly base: string,
    private readonly fetcher: Fetcher = defaultFetch
  ) {}

  /** Bieżąca mapa rynku jako najnowsza kolumna (null — bez kolumny na żywo, np. mapa nieaktualna albo powtórka). */
  setLive(m: LiqMap | null): void {
    const next = m && m.coin === this.store.coin ? m : null;
    if ((next?.asOf ?? null) === (this.live?.t ?? null)) return;
    this.live = next ? columnOf(snapOf(next)) : null;
    this.merged = null;
    this.version++;
  }

  /** Kolumny rosnąco po czasie, do chwili zegara magazynu (powtórka nie widzi przyszłości). */
  columns(): readonly LiqColumn[] {
    if (!this.merged) {
      const all = [...this.files.values()].flat();
      if (this.live) all.push(this.live);
      all.sort((a, b) => a.t - b.t);
      // Godzina i doba z tymi samymi migawkami (doba scalona po pobraniu godzin) — każda chwila raz
      this.merged = all.filter((c, i) => i === 0 || c.t !== all[i - 1].t);
    }
    const now = this.store.serverNow();
    const m = this.merged;
    let n = m.length;
    while (n > 0 && m[n - 1].t > now) n--;
    return n === m.length ? m : m.slice(0, n);
  }

  /** Pliki od chwili `from`; po pobraniu nowych kolumn — powiadomienie magazynu (przerysowanie). */
  async ensure(from: number): Promise<void> {
    this.from = Math.min(this.from, from);
    if (this.busy) return;
    this.busy = true;
    try {
      const now = this.store.serverNow();
      if (now - this.indexAt >= INDEX_TTL_MS) await this.loadIndex(now);
      const idx = this.index;
      if (!idx) return;
      const days = new Set(idx.days);
      const want: [LiqSpan, number][] = [];
      for (const d of idx.days) if (d + LIQ_DAY_MS > this.from && this.due('day', d, now)) want.push(['day', d]);
      for (const h of idx.hours) {
        if (h + LIQ_HOUR_MS <= this.from || days.has(Math.floor(h / LIQ_DAY_MS) * LIQ_DAY_MS)) continue;
        if (this.due('hour', h, now)) want.push(['hour', h]);
      }
      const got = await Promise.all(want.map(([span, start]) => this.load(span, start, now)));
      if (got.some(Boolean)) {
        this.merged = null;
        this.version++;
        this.store.bump();
      }
    } finally {
      this.busy = false;
    }
  }

  /** Plik do pobrania: jeszcze nie pobrany (i bez porażki przy tym spisie) albo otwarta godzina starsza niż OPEN_TTL_MS. */
  private due(span: LiqSpan, start: number, now: number): boolean {
    const k = `${span}${start}`;
    if (this.failed.has(k)) return false;
    if (!this.files.has(k)) return true;
    return span === 'hour' && start + LIQ_HOUR_MS > now && now - (this.loadedAt.get(k) ?? 0) >= OPEN_TTL_MS;
  }

  private async loadIndex(now: number): Promise<void> {
    try {
      const res = await this.fetcher(`${this.base}/${LIQ_INDEX_PATH}`);
      const j: unknown = res.ok ? await res.json() : null;
      if (!isLiqHistoryIndex(j)) return;
      this.index = j.markets[historyMarketDir(this.store.coin)] ?? { hours: [], days: [] };
      this.indexAt = now;
      // Nowy spis — pliki, które się nie udały, próbujemy jeszcze raz
      this.failed.clear();
    } catch {
      // Następne wywołanie spróbuje ponownie
    }
  }

  private async load(span: LiqSpan, start: number, now: number): Promise<boolean> {
    const k = `${span}${start}`;
    try {
      const res = await this.fetcher(`${this.base}/${liqFilePath(this.store.coin, span, start)}`);
      const f = res.ok ? decodeLiqFile(await gzJson(res)) : null;
      if (f && f.coin === this.store.coin && f.span === span && f.start === start) {
        this.files.set(k, f.snaps.map(columnOf));
        this.loadedAt.set(k, now);
        return true;
      }
    } catch {
      // Jak niżej
    }
    this.failed.add(k);
    return false;
  }
}

const loaders = new Map<LiqHeatStore, LiqHeatHistory>();

/** Historia map likwidacji rynku magazynu (tworzona przy pierwszym użyciu); bez adresu danych albo dekompresji — null. */
export function liqHeatOf(store: LiqHeatStore): LiqHeatHistory | null {
  if (!HISTORY_BASE || typeof DecompressionStream === 'undefined') return null;
  let h = loaders.get(store);
  if (!h) loaders.set(store, (h = new LiqHeatHistory(store, HISTORY_BASE)));
  return h;
}
