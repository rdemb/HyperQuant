/**
 * Puls HyperQuant: ile kart strony jest teraz otwartych i skąd, bez kont, ciasteczek i identyfikatorów. Każda karta ma
 * jedno połączenie z kanałem na żywo (`workers/live`, GET /v1/live). Przekaźnik przypisuje gniazdu tylko znacznik:
 * komórkę siatki 2° (ok. 200 km) z przybliżonej lokalizacji, którą Cloudflare podaje przy połączeniu, kod kraju i
 * kategorię źródła wejścia (z `document.referrer`, liczoną w przeglądarce). Adres IP nie jest zapisywany; znacznik znika
 * z zamknięciem karty, nic nie trafia na dysk. Przeglądarka z Global Privacy Control liczy się tylko do „online”.
 *
 * Wspólne dla przekaźnika i strony: format ramki `p:presence` (JSON w gzip, jak pliki skanera), strażnik i agregacja.
 */

/** Nazwa ramki z obecnością w wiadomościach kanału na żywo. */
export const PRESENCE_FRAME = 'p:presence';
/** Krok siatki lokalizacji w stopniach: komórka ok. 200 km, nie wskazuje osoby. */
export const PRESENCE_CELL_DEG = 2;
/** Okno „ostatnie 30 min” i liczba słupków wykresu minutowego. */
export const PRESENCE_WINDOW_MIN = 30;
/** Najwięcej komórek i krajów w ramce (ochrona rozmiaru wiadomości). */
const MAX_CELLS = 500;
const MAX_COUNTRIES = 40;

export const SOURCES = ['direct', 'google', 'bing', 'duckduckgo', 'x', 'facebook', 'youtube', 'reddit', 'github', 'telegram', 'ai', 'other'] as const;
export type Source = (typeof SOURCES)[number];

/** Znacznik gniazda: komórka [szer., dł.] i kraj (null przy GPC albo bez lokalizacji), kategoria źródła. */
export interface PresenceTag {
  cell: [number, number] | null;
  cc: string | null;
  src: Source;
}

export interface Presence {
  v: 1;
  asOf: number;
  /** Otwarte karty teraz */
  online: number;
  /** Połączenia otwarte w ostatnich 30 min (także te, które trwają) */
  recent: number;
  /** Najwięcej otwartych kart w każdej z ostatnich 30 minut (od najstarszej); null — minuta bez pomiaru */
  spark: (number | null)[];
  /** [szer., dł., karty] — środki komórek siatki 2° */
  cells: [number, number, number][];
  /** [kod kraju, karty] malejąco */
  countries: [string, number][];
  /** [źródło, karty] malejąco */
  sources: [Source, number][];
}

const isSource = (x: unknown): x is Source => typeof x === 'string' && (SOURCES as readonly string[]).includes(x);
const COUNTRY = /^[A-Z][A-Z0-9]$/;
const nonNeg = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;

/** Środek komórki siatki dla przybliżonej lokalizacji; poza zakresem albo nieliczbowa — null. */
export function presenceCell(lat: number, lon: number): [number, number] | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const s = PRESENCE_CELL_DEG;
  const cLon = Math.round(lon / s) * s;
  // −0 jako 0, 180° jako −180° (ta sama komórka na antypołudniku)
  return [Math.round(lat / s) * s + 0, cLon === 180 ? -180 : cLon + 0];
}

/**
 * Znacznik nowego gniazda: lokalizacja z obiektu `cf` Cloudflare (pola `country`, `latitude`, `longitude`), źródło
 * z adresu połączenia (`src`; nieznane — „other”). Przy `anon=1` (GPC) brak znacznika: karta liczy się tylko do „online”.
 */
export function presenceTag(cf: unknown, params: URLSearchParams): PresenceTag | null {
  if (params.get('anon') === '1') return null;
  const raw = params.get('src');
  const src: Source = raw === null ? 'direct' : isSource(raw) ? raw : 'other';
  const c = (cf ?? {}) as { country?: unknown; latitude?: unknown; longitude?: unknown };
  const cc = typeof c.country === 'string' && COUNTRY.test(c.country) ? c.country : null;
  const cell = c.latitude === undefined || c.longitude === undefined ? null : presenceCell(Number(c.latitude), Number(c.longitude));
  return { cell, cc, src };
}

/** Znacznik odczytany z gniazda (po hibernacji przekaźnika) — tylko poprawny. */
export function isPresenceTag(x: unknown): x is PresenceTag {
  if (!x || typeof x !== 'object') return false;
  const t = x as Partial<PresenceTag>;
  const cellOk = t.cell === null || (Array.isArray(t.cell) && t.cell.length === 2 && t.cell.every(Number.isFinite));
  return cellOk && (t.cc === null || (typeof t.cc === 'string' && COUNTRY.test(t.cc))) && isSource(t.src);
}

/** Pary [klucz, liczba] malejąco, przy remisie alfabetycznie (stała kolejność między wiadomościami). */
function ranked<K extends string>(m: Map<K, number>, max: number): [K, number][] {
  return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, max);
}

/**
 * Obecność z bieżących znaczników gniazd (null — gniazdo bez znacznika: liczy się tylko do „online”), liczby połączeń
 * z ostatnich 30 min i wykresu minutowego.
 */
export function aggregatePresence(tags: readonly (PresenceTag | null)[], asOf: number, recent: number, spark: (number | null)[]): Presence {
  const cells = new Map<string, number>();
  const countries = new Map<string, number>();
  const sources = new Map<Source, number>();
  for (const t of tags) {
    if (!t) continue;
    if (t.cell) cells.set(t.cell.join(','), (cells.get(t.cell.join(',')) ?? 0) + 1);
    if (t.cc) countries.set(t.cc, (countries.get(t.cc) ?? 0) + 1);
    sources.set(t.src, (sources.get(t.src) ?? 0) + 1);
  }
  return {
    v: 1,
    asOf,
    online: tags.length,
    recent: Math.max(recent, tags.length),
    spark,
    cells: ranked(cells, MAX_CELLS).map(([k, n]) => {
      const [lat, lon] = k.split(',').map(Number);
      return [lat, lon, n];
    }),
    countries: ranked(countries, MAX_COUNTRIES),
    sources: ranked(sources, SOURCES.length),
  };
}

export function isPresence(x: unknown): x is Presence {
  if (!x || typeof x !== 'object') return false;
  const p = x as Partial<Presence>;
  return (
    p.v === 1 &&
    typeof p.asOf === 'number' &&
    nonNeg(p.online) &&
    nonNeg(p.recent) &&
    Array.isArray(p.spark) &&
    p.spark.every((v) => v === null || nonNeg(v)) &&
    Array.isArray(p.cells) &&
    p.cells.every((c) => Array.isArray(c) && c.length === 3 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && nonNeg(c[2])) &&
    Array.isArray(p.countries) &&
    p.countries.every((c) => Array.isArray(c) && typeof c[0] === 'string' && COUNTRY.test(c[0]) && nonNeg(c[1])) &&
    Array.isArray(p.sources) &&
    p.sources.every((s) => Array.isArray(s) && isSource(s[0]) && nonNeg(s[1]))
  );
}

/** Domeny źródeł (końcówka nazwy hosta); kolejność ma znaczenie: asystent Google przed wyszukiwarką Google. */
const SOURCE_HOSTS: [Source, RegExp][] = [
  ['ai', /(^|\.)(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com|grok\.com|chat\.deepseek\.com)$/],
  ['google', /(^|\.)google\.[a-z.]+$/],
  ['bing', /(^|\.)bing\.com$/],
  ['duckduckgo', /(^|\.)duckduckgo\.com$/],
  ['x', /(^|\.)(x\.com|twitter\.com|t\.co)$/],
  ['facebook', /(^|\.)(facebook\.com|fb\.com|messenger\.com)$/],
  ['youtube', /(^|\.)(youtube\.com|youtu\.be)$/],
  ['reddit', /(^|\.)reddit\.com$/],
  ['github', /(^|\.)github\.(com|io)$/],
  ['telegram', /(^|\.)(t\.me|telegram\.org)$/],
];

/** Kategoria źródła wejścia z `document.referrer` (pusty albo ta sama strona — wejście bezpośrednie). */
export function sourceOf(referrer: string, selfHost: string): Source {
  let host: string;
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return 'direct';
  }
  if (!host || host === selfHost.toLowerCase()) return 'direct';
  return SOURCE_HOSTS.find(([, re]) => re.test(host))?.[0] ?? 'other';
}
