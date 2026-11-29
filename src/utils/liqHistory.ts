import { type LiqMap, bucketFloor } from './liqMap.ts';
import { historyMarketDir } from './tapeHistory.ts';

/**
 * Historia map likwidacji (heatmapa likwidacji w czasie) — format wspólny dla skanera i strony, bez importów zewnętrznych
 * (uruchamiany także natywnie przez Node 24 w skanerze).
 *
 * Skaner co 5 min zapisuje jedną migawkę każdej opublikowanej mapy (rynek skanera i rynki z `liqMaps`, czyli tylko mapy
 * po progach pokrycia i świeżości) w gałęzi historii: `liq/<RYNEK>/<RRRR-MM-DD>/<GG>.json.gz` (plik bieżącej godziny
 * nadpisywany przy każdej migawce), po zamknięciu doby także `liq/<RYNEK>/<RRRR-MM-DD>/day.json.gz` (wszystkie migawki doby
 * w jednym pliku: 7 dni to 7 zapytań zamiast 168) i spis `liq/index.json`. Migawka to agregaty kubełków mapy: indeksy kubełków (cena / krok)
 * różnicowo i nominał zaokrąglony do 2 cyfr znaczących — bez liczności pozycji i adresów — oraz pokrycie OI i wiek
 * odczytów, z których strona ocenia każdą kolumnę.
 */

export const LIQ_HISTORY_VERSION = 1;
/** Odstęp migawek (pierwsza mapa w każdym 5-minutowym slocie) */
export const LIQ_SNAP_MS = 5 * 60_000;
/** Kolumna obowiązuje do następnej migawki, najwyżej tyle: dłuższa przerwa (restart, mapa poniżej progów) to luka */
export const LIQ_SNAP_MAX_MS = 15 * 60_000;
export const LIQ_HOUR_MS = 60 * 60_000;
export const LIQ_DAY_MS = 86_400_000;
export const LIQ_INDEX_PATH = 'liq/index.json';
/** Okres pliku: godzina (bieżąca i dzisiejsze) albo zamknięta doba UTC */
export type LiqSpan = 'hour' | 'day';
const SPAN_MS: Record<LiqSpan, number> = { hour: LIQ_HOUR_MS, day: LIQ_DAY_MS };
/** Najwięcej migawek w pliku (najwyżej jedna na minutę) i kubełków na stronę migawki (ochrona przed zepsutym plikiem) */
const MAX_SNAPS: Record<LiqSpan, number> = { hour: 60, day: 1440 };
const MAX_BUCKETS = 5000;

/** Migawka mapy: kubełki [dolna krawędź ceny, nominał USD], rosnąco po cenie */
export interface LiqSnap {
  /** Czas mapy (asOf), ms UTC */
  t: number;
  markPx: number;
  step: number;
  /** Pokrycie OI mapy (0–1) */
  share: number;
  /** Mediana wieku odczytów ważona nominałem, min */
  ageMin: number;
  longs: [number, number][];
  shorts: [number, number][];
}

/** Migawka w pliku: `lk`/`sk` — indeksy kubełków (cena / krok) różnicowo, `lv`/`sv` — nominały USD */
interface SnapRow {
  t: number;
  m: number;
  s: number;
  c: number;
  a: number;
  lk: number[];
  lv: number[];
  sk: number[];
  sv: number[];
}

export interface LiqFile {
  v: number;
  coin: string;
  span: LiqSpan;
  /** Początek godziny albo doby UTC */
  start: number;
  snaps: SnapRow[];
}

/**
 * Spis: dla każdego rynku (klucz = katalog rynku, `historyMarketDir`) początki godzin z plikiem godzinowym i dób z plikiem
 * dobowym (rosnąco)
 */
export interface LiqHistoryIndex {
  v: number;
  asOf: number;
  keepDays: number;
  snapMs: number;
  markets: Record<string, { hours: number[]; days: number[] }>;
}

const pad = (n: number) => String(n).padStart(2, '0');
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const ints = (x: unknown, max: number): x is number[] => Array.isArray(x) && x.length <= max && x.every((v) => Number.isSafeInteger(v));
const positives = (x: unknown, n: number): x is number[] => Array.isArray(x) && x.length === n && x.every((v) => fin(v) && v > 0);
const sig2 = (v: number) => Number(v.toPrecision(2));

export const liqHourOf = (t: number): number => Math.floor(t / LIQ_HOUR_MS) * LIQ_HOUR_MS;

/** Katalog doby rynku w gałęzi historii, np. `liq/BTC/2026-11-29` */
export function liqDayDir(coin: string, t: number): string {
  const d = new Date(t);
  return `liq/${historyMarketDir(coin)}/${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Plik godziny (`liq/BTC/2026-11-29/14.json.gz`) albo zamkniętej doby (`liq/BTC/2026-11-29/day.json.gz`) */
export function liqFilePath(coin: string, span: LiqSpan, start: number): string {
  return `${liqDayDir(coin, start)}/${span === 'day' ? 'day' : pad(new Date(start).getUTCHours())}.json.gz`;
}

/** Migawka z opublikowanej mapy: nominał do 2 cyfr znaczących, kubełki z zerowym nominałem pominięte */
export function snapOf(m: LiqMap): LiqSnap {
  const side = (bs: LiqMap['longs']) => bs.filter((b) => b.ntlUsd > 0).map((b): [number, number] => [b.px, sig2(b.ntlUsd)]);
  return {
    t: m.asOf,
    markPx: m.markPx,
    step: m.stepUsd,
    share: Math.round(m.coverage.share * 1000) / 1000,
    ageMin: Math.round(m.ageMin.ntlP50 * 10) / 10,
    longs: side(m.longs),
    shorts: side(m.shorts),
  };
}

function encodeSide(bs: readonly [number, number][], step: number): [number[], number[]] {
  const k: number[] = [];
  const v: number[] = [];
  let prev = 0;
  for (const [px, usd] of bs) {
    const i = Math.round(px / step);
    k.push(i - prev);
    v.push(usd);
    prev = i;
  }
  return [k, v];
}

function decodeSide(k: number[], v: number[], step: number): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  for (let j = 0; j < k.length; j++) {
    i += k[j];
    out.push([bucketFloor(i * step, step), v[j]]);
  }
  return out;
}

export function encodeLiqFile(coin: string, span: LiqSpan, start: number, snaps: readonly LiqSnap[]): LiqFile {
  return {
    v: LIQ_HISTORY_VERSION,
    coin,
    span,
    start,
    snaps: snaps.map((s) => {
      const [lk, lv] = encodeSide(s.longs, s.step);
      const [sk, sv] = encodeSide(s.shorts, s.step);
      return { t: s.t, m: s.markPx, s: s.step, c: s.share, a: s.ageMin, lk, lv, sk, sv };
    }),
  };
}

/** Plik godziny albo doby z sieci lub dysku; zły kształt, migawka spoza okresu, nierosnące ceny lub czasy → null (całość). */
export function decodeLiqFile(raw: unknown): { coin: string; span: LiqSpan; start: number; snaps: LiqSnap[] } | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Partial<LiqFile>;
  if (f.v !== LIQ_HISTORY_VERSION || typeof f.coin !== 'string' || (f.span !== 'hour' && f.span !== 'day') || !fin(f.start)) return null;
  const span = f.span;
  const start = f.start;
  if (start % SPAN_MS[span] !== 0 || !Array.isArray(f.snaps) || f.snaps.length > MAX_SNAPS[span]) return null;
  const snaps: LiqSnap[] = [];
  for (const r of f.snaps as unknown[]) {
    const s = r as Partial<SnapRow>;
    if (!s || !fin(s.t) || !fin(s.m) || !fin(s.s) || !(s.s > 0) || !fin(s.c) || !fin(s.a)) return null;
    if (s.t < start || s.t >= start + SPAN_MS[span] || (snaps.length > 0 && s.t <= snaps[snaps.length - 1].t)) return null;
    if (!ints(s.lk, MAX_BUCKETS) || !ints(s.sk, MAX_BUCKETS) || !positives(s.lv, s.lk.length) || !positives(s.sv, s.sk.length)) return null;
    if (s.lk.some((d, j) => j > 0 && d <= 0) || s.sk.some((d, j) => j > 0 && d <= 0)) return null;
    snaps.push({ t: s.t, markPx: s.m, step: s.s, share: s.c, ageMin: s.a, longs: decodeSide(s.lk, s.lv, s.s), shorts: decodeSide(s.sk, s.sv, s.s) });
  }
  return { coin: f.coin, span, start, snaps };
}

export function isLiqHistoryIndex(x: unknown): x is LiqHistoryIndex {
  if (!x || typeof x !== 'object') return false;
  const i = x as Partial<LiqHistoryIndex>;
  return (
    i.v === LIQ_HISTORY_VERSION &&
    fin(i.asOf) &&
    fin(i.keepDays) &&
    fin(i.snapMs) &&
    !!i.markets &&
    typeof i.markets === 'object' &&
    Object.values(i.markets).every((m) => !!m && Array.isArray(m.hours) && m.hours.every(fin) && Array.isArray(m.days) && m.days.every(fin))
  );
}
