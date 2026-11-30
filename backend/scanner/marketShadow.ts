/**
 * Pomiar w cieniu dla rynków rejestru (etap M0) i przepływ minutowy (K2). Bez nowych zapytań REST: pozycje z odczytów
 * `clearinghouseState`, które skaner i tak robi dla mapy BTC, OI z kontekstów giełdy głównej pobieranych przez rejestr,
 * transakcje z jednej subskrypcji `trades` dla rynków rejestru.
 *
 * Publikowane są same liczby (`status.json`: `markets`, `xyz`, `marketsHours`); adresy zostają w stanie serwera.
 * Przepływ minutowy K2 (kupno i sprzedaż agresywna na rynek, USD) trafia wyłącznie do plików w `HQ_STATE_DIR`.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { LIQ_MAP_PUBLISH, type LiqMap, type ScannedPosition, buildLiqMap } from '../../src/utils/liqMap.ts';

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Okno pomiaru M0 (udział nieznanych kont, konta `xyz`) */
export const M0_WINDOW_MS = 7 * DAY_MS;
/** Ile dób UTC trzymają pliki przepływu minutowego K2 (test po K2 potrzebuje 14 pełnych dób; zapas na luki i analizę) */
export const K2_KEEP_DAYS = 21;
/** Główny strumień skanera rozłączony dłużej niż to: pomiar w cieniu zwalnia połączenie (limit 10 połączeń na IP) */
export const SHADOW_YIELD_MS = 30_000;
/** Pomiar wraca dopiero po tylu ms stabilnego połączenia głównego strumienia */
export const SHADOW_RESUME_MS = 60_000;
/** Minuta zamykana tyle po swoim końcu (transakcje z WebSocket mogą przyjść z opóźnieniem) */
export const FLOW_SETTLE_MS = 30_000;
/** OI z rejestru (pobierany co godzinę) starszy niż to nie daje pokrycia */
export const OI_MAX_AGE_MS = 3 * HOUR_MS;
/** Giełda HIP-3 mierzona osobno (konta widziane na jej taśmach) */
export const XYZ_PREFIX = 'xyz:';
/** Cena z taśmy rynku starsza niż to nie buduje mapy (jak kontekst mapy BTC: stara cena nie może udawać aktualnej) */
export const PRICE_MAX_AGE_MS = 5 * MIN_MS;
/** Kolejka rynków głównych: konto czytane najwyżej raz na tyle ms (budżet idzie na dawniej czytane). */
export const ALT_MIN_AGE_MS = 2 * MIN_MS;
/** Konto bez czasu odczytu (stan sprzed pola czasu) liczy się jak czytane tyle ms temu — na początek kolejki. */
const ALT_UNKNOWN_AGE_MS = 7 * DAY_MS;
/** Nieudany odczyt z kolejki rynków głównych: konto wraca do niej po tylu ms. */
const ALT_RETRY_MS = MIN_MS;
/** Etap M2-0 (pomiar): giełda HIP-3, której pozycje czyta osobna kolejka (`clearinghouseState` z `dex`). */
export const XYZ_DEX = 'xyz';
/** Połowiczny zanik obrotu konta na taśmach `xyz` (ważność konta jeszcze nieodczytanego albo bez pozycji). */
const XYZ_FLOW_HALF_LIFE_MS = DAY_MS;
/** Najwięcej rynków `xyz` (wg OI) w podsumowaniu pomiaru w status.json. */
export const XYZ_PROBE_TOP = 12;
/**
 * Progi publikacji mapy likwidacji rynku innego niż HQ_COIN (etap M1): pokrycie OI co najmniej 30%, mediana wieku
 * odczytów ważona nominałem najwyżej 30 min (próg alarmu mapy BTC) i co najmniej 50 pozycji. Rynek, który ich nie
 * spełnia, nie dostaje mapy — dane decydują same, który rynek ją ma.
 */
export const M1_MIN_SHARE = LIQ_MAP_PUBLISH.minShare;
export const M1_MAX_AGE_MIN = LIQ_MAP_PUBLISH.maxAgeMin;
export const M1_MIN_POSITIONS = LIQ_MAP_PUBLISH.minPositions;
/** Metoda mapy M1: te same odczyty `clearinghouseState` co mapa BTC, cena odniesienia z ostatniej transakcji taśmy */
export const M1_METHOD = 'hl-clearinghouse-v1+last-trade';
/** Metoda mapy HIP-3 (etap M2-1): odczyty `clearinghouseState` z `dex: xyz` (kolejka pomiaru M2-0), cena z taśmy */
export const XYZ_METHOD = 'hl-clearinghouse-dex-v1+last-trade';

export interface ShadowTrade {
  coin: string;
  /** Strona agresora: B = kupujący (users[0]) jest biorcą, A = sprzedający (users[1]) */
  side?: string;
  px: string | number;
  sz: string | number;
  time: number;
  users?: [string, string];
}

export interface MarketStat {
  /** Pokrycie OI odczytanymi pozycjami (jak `coverage` BTC); null = rynek HIP-3 albo brak świeżego OI */
  coverage: number | null;
  /** Udział obrotu kont spoza księgi adresów (7 dni); null = brak transakcji */
  unseenShare: number | null;
  /**
   * Mediana wieku odczytu pozycji w tym rynku ważona |rozmiarem| (min) — czy mapa likwidacji tego rynku byłaby świeża
   * przy harmonogramie skanera ustawionym pod BTC; null = brak pozycji ze znanym czasem odczytu
   */
  ageP50Min: number | null;
}

export interface XyzStat {
  /** Różne konta widziane na taśmach `xyz` w 7 dniach */
  accounts: number;
  /** Z nich obecne teraz w księdze adresów */
  inBook: number;
  /** Udział obrotu `xyz` kont spoza księgi (7 dni) */
  unseenShare: number | null;
  /** Udział `xyz` w obrocie wszystkich mierzonych rynków (7 dni) */
  share: number | null;
}

export interface ShadowStatus {
  markets: Record<string, MarketStat>;
  xyz: XyzStat;
  /** Godziny z danymi w oknie 7 dni (pełny pomiar = 168) */
  marketsHours: number;
  /** Etap M2-0: pomiar pozycji HIP-3 giełdy `xyz` (tylko gdy kolejka coś odczytała) */
  xyzProbe?: XyzProbe;
}

/** Pomiar M2-0 jednego rynku `xyz`: ta sama miara pokrycia i wieku co mapy M1 (pozycje z odczytów z `dex`). */
export interface XyzProbeMarket {
  coverage: number;
  ageNtlP50Min: number | null;
  positions: number;
}

export interface XyzProbe {
  /** Konta odczytane z `dex: xyz` w oknie 7 dni */
  read: number;
  /** Z nich konta z pozycją w rynkach `xyz` */
  withPositions: number;
  /** Kandydaci kolejki: konta z obrotem albo widziane na taśmach `xyz` w 7 dniach i konta ze znaną pozycją `xyz` */
  candidates: number;
  /** Największe rynki `xyz` według OI (najwyżej XYZ_PROBE_TOP) */
  markets: Record<string, XyzProbeMarket>;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : Number.NaN);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMain = (coin: string) => !coin.includes(':');
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;
const ratio = (a: number, b: number) => (b > 0 ? round4(a / b) : null);

/** Mediana ważona par [wartość, waga] (pierwsza wartość, przy której skumulowana waga sięga połowy), 0,1 min; brak → null. */
function weightedMedian(xs: readonly [number, number][] | undefined): number | null {
  if (!xs || xs.length === 0) return null;
  const sorted = [...xs].sort((p, q) => p[0] - q[0]);
  const half = sorted.reduce((n, [, w]) => n + w, 0) / 2;
  let cum = 0;
  for (const [v, w] of sorted) {
    cum += w;
    if (cum >= half) return Math.round(v * 10) / 10;
  }
  return Math.round(sorted[sorted.length - 1][0] * 10) / 10;
}
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Ta sama miara co `coverage.share` mapy likwidacji: suma |rozmiar| odczytanych pozycji / (2 × OI), najwyżej 1. */
export function coverageShare(absSz: number, oi: number): number {
  return oi > 0 ? Math.min(1, absSz / (2 * oi)) : 0;
}

/** Czy mapę M1 można opublikować (progi `M1_*`: pokrycie, świeżość ważona nominałem, liczba pozycji). */
export function publishableMap(m: LiqMap): boolean {
  return m.coverage.share >= M1_MIN_SHARE && m.ageMin.ntlP50 <= M1_MAX_AGE_MIN && m.coverage.positions >= M1_MIN_POSITIONS;
}

/**
 * Dlaczego rynek główny nie ma mapy M1 (null — ma): `price` — brak transakcji z taśmy w ostatnich 5 min, `oi` — brak
 * świeżego OI z rejestru, `positions` — za mało pozycji ze znanym czasem odczytu i ceną wejścia, `coverage` / `age` —
 * próg pokrycia albo świeżości. Liczby samej mapy (nie pomiaru M0): pokrycie, mediana wieku ważona nominałem, pozycje.
 */
export interface M1Diag {
  why: 'price' | 'oi' | 'positions' | 'coverage' | 'age' | null;
  share: number | null;
  ageMin: number | null;
  positions: number;
}

/** Pozycja konta w rynku: [szi ze znakiem, cena wejścia, cena likwidacji albo null]; cena wejścia 0 = stan sprzed tego pola */
export type PosTuple = [number, number, number | null];

/**
 * Pozycje w podanych rynkach z odpowiedzi `clearinghouseState`, z tymi samymi regułami co `parseCoinPosition` (mapa BTC):
 * bez zerowego rozmiaru i bez ceny wejścia; cena likwidacji ≤ 0 albo brak → null. Zły kształt → null (nieudany odczyt
 * nie kasuje poprzedniego).
 */
export function parsePositions(state: unknown, coins: ReadonlySet<string>): Record<string, PosTuple> | null {
  const list = (state as { assetPositions?: unknown } | null)?.assetPositions;
  if (!Array.isArray(list)) return null;
  const out: Record<string, PosTuple> = {};
  for (const ap of list) {
    const p = (ap as { position?: Record<string, unknown> } | null)?.position;
    if (!p || typeof p.coin !== 'string' || !coins.has(p.coin)) continue;
    const szi = num(p.szi);
    const entryPx = num(p.entryPx);
    if (!Number.isFinite(szi) || szi === 0 || !(entryPx > 0)) continue;
    const liq = p.liquidationPx === null || p.liquidationPx === undefined ? Number.NaN : num(p.liquidationPx);
    out[p.coin] = [szi, entryPx, liq > 0 ? liq : null];
  }
  return out;
}

/** `metaAndAssetCtxs` giełdy głównej → rynek → OI w jednostkach rynku (universe[i] ↔ ctxs[i]); śmieci → null. */
export function parseOpenInterest(raw: unknown): Record<string, number> | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const [meta, ctxs] = raw;
  if (!isRecord(meta) || !Array.isArray(meta.universe) || !Array.isArray(ctxs)) return null;
  const out: Record<string, number> = {};
  for (let i = 0; i < Math.min(meta.universe.length, ctxs.length); i++) {
    const u = meta.universe[i];
    const c = ctxs[i];
    if (!isRecord(u) || !isRecord(c) || typeof u.name !== 'string') continue;
    const oi = num(c.openInterest);
    if (Number.isFinite(oi) && oi >= 0) out[u.name] = oi;
  }
  return out;
}

interface ShadowJson {
  v: 3;
  pos: [string, { t: number | null; p: Record<string, PosTuple> }][];
  hours: [number, Record<string, [number, number]>][];
  xyz: [string, number][];
  oi: { at: number; byCoin: Record<string, number> } | null;
  /** M2-0 (pola opcjonalne w wersji 3): pozycje i odczyty z `dex: xyz`, OI rynków `xyz` */
  xpos?: [string, { t: number; p: Record<string, PosTuple> }][];
  xread?: [string, number][];
  xoi?: { at: number; byCoin: Record<string, number> } | null;
  /** Obrót kont na taśmach `xyz`: [USD z wygaszaniem, chwila ostatniej transakcji] (pole opcjonalne od v2.8.15) */
  xflow?: [string, [number, number]][];
}

/**
 * Stan pomiaru M0: pozycje kont księgi w rynkach głównych rejestru, godzinne kubełki obrotu (nieznani, razem) na rynek
 * i ostatnie wystąpienie kont na taśmach `xyz`. Czysta logika (czas z argumentów), stan przetrwa restart (`toJSON`).
 */
export class MarketShadow {
  private coins: string[] = [];
  private mainSet = new Set<string>();
  /** Konto → czas odczytu i pozycje w rynkach głównych rejestru (t = null: stan zapisany przed polem czasu) */
  private readonly pos = new Map<string, { t: number | null; p: Record<string, PosTuple> }>();
  /** Rynek → ostatnia cena z taśmy i jej czas (cena odniesienia map M1) */
  private readonly lastPx = new Map<string, { px: number; t: number }>();
  /** Początek godziny → rynek → [obrót kont spoza księgi, obrót razem] (obie strony transakcji) */
  private readonly hours = new Map<number, Record<string, [number, number]>>();
  private readonly xyz = new Map<string, number>();
  private oi: { at: number; byCoin: Record<string, number> } | null = null;
  /** M2-0: rynki giełdy `xyz` z rejestru */
  private xyzSet = new Set<string>();
  /** M2-0: konto → czas odczytu z `dex: xyz` i pozycje w rynkach `xyz` */
  private readonly xpos = new Map<string, { t: number; p: Record<string, PosTuple> }>();
  /** M2-0: konto → ostatni odczyt z `dex: xyz` (także bez pozycji — nie czytamy go od nowa co chwilę) */
  private readonly xread = new Map<string, number>();
  /** M2-0: konto → obrót na taśmach `xyz` (USD, zanik połowiczny 24 h) i czas ostatniej aktualizacji */
  private readonly xflow = new Map<string, { usd: number; at: number }>();
  /** M2-0: OI rynków `xyz` z rejestru (metaAndAssetCtxs z `dex: xyz`) */
  private xoi: { at: number; byCoin: Record<string, number> } | null = null;
  private readonly xretry = new Map<string, number>();

  setCoins(coins: readonly string[]): void {
    this.coins = [...new Set(coins)];
    this.mainSet = new Set(this.coins.filter(isMain));
    this.xyzSet = new Set(this.coins.filter((c) => c.startsWith(XYZ_PREFIX)));
  }

  get markets(): readonly string[] {
    return this.coins;
  }

  /** Odczyt `clearinghouseState` konta (ten sam, który skaner robi dla BTC) w chwili `t`: pozycje w rynkach głównych rejestru. */
  onScan(addr: string, state: unknown, t: number): void {
    const p = parsePositions(state, this.mainSet);
    if (p === null) return;
    if (Object.keys(p).length > 0) this.pos.set(addr, { t, p });
    else this.pos.delete(addr);
  }

  setOi(byCoin: Record<string, number>, at: number): void {
    this.oi = { at, byCoin: { ...byCoin } };
  }

  /** Transakcja z taśmy: obrót kupującego i sprzedającego do kubełka godziny; `inBook` — stan księgi w chwili transakcji. */
  onTrade(t: ShadowTrade, inBook: (addr: string) => boolean): void {
    const px = num(t.px);
    const ntl = px * num(t.sz);
    if (px > 0 && Number.isFinite(t.time) && t.time >= (this.lastPx.get(t.coin)?.t ?? 0)) this.lastPx.set(t.coin, { px, t: t.time });
    const users = t.users;
    if (!(ntl > 0) || !Array.isArray(users) || typeof users[0] !== 'string' || typeof users[1] !== 'string' || !Number.isFinite(t.time)) return;
    const h = Math.floor(t.time / HOUR_MS) * HOUR_MS;
    let bucket = this.hours.get(h);
    if (!bucket) this.hours.set(h, (bucket = {}));
    const cell = (bucket[t.coin] ??= [0, 0]);
    const isXyz = t.coin.startsWith(XYZ_PREFIX);
    for (const a of users) {
      cell[1] += ntl;
      if (!inBook(a)) cell[0] += ntl;
      if (isXyz) {
        this.xyz.set(a, Math.max(this.xyz.get(a) ?? 0, t.time));
        const f = this.xflow.get(a);
        const decayed = f ? f.usd * Math.pow(0.5, Math.max(0, t.time - f.at) / XYZ_FLOW_HALF_LIFE_MS) : 0;
        this.xflow.set(a, { usd: decayed + ntl, at: Math.max(f?.at ?? 0, t.time) });
      }
    }
  }

  /** Kubełki i konta `xyz` spoza okna 7 dni; pozycje kont, które wypadły z księgi. */
  prune(now: number, inBook?: (addr: string) => boolean): void {
    const cutoff = now - M0_WINDOW_MS;
    for (const h of [...this.hours.keys()]) if (h + HOUR_MS <= cutoff) this.hours.delete(h);
    for (const [a, last] of [...this.xyz]) if (last < cutoff) this.xyz.delete(a);
    if (inBook) for (const a of [...this.pos.keys()]) if (!inBook(a)) this.pos.delete(a);
    for (const [a, f] of [...this.xflow]) if (f.at < cutoff) this.xflow.delete(a);
    for (const [a, t] of [...this.xread]) if (t < cutoff) this.xread.delete(a);
    for (const [a, rec] of [...this.xpos]) if (rec.t < cutoff) this.xpos.delete(a);
  }

  /**
   * Pola `status.json`. Pokrycie rynku głównego: konta obecne w księdze, OI z ostatniego pobrania rejestru (nie starszy niż
   * 3 h); dla `btc.coin` dokładnie `coverage` statusu (ta sama mapa). Rynki HIP-3: pokrycie null (pozycje HIP-3 nie są odczytywane).
   */
  status(now: number, o: { inBook: (addr: string) => boolean; btc?: { coin: string; coverage: number } }): ShadowStatus {
    const cutoff = now - M0_WINDOW_MS;
    const sums = new Map<string, number>();
    const ages = new Map<string, [number, number][]>(); // rynek → [wiek odczytu (min), |rozmiar|]
    for (const [a, rec] of this.pos) {
      if (!o.inBook(a)) continue;
      for (const [c, [szi]] of Object.entries(rec.p)) {
        const sz = Math.abs(szi);
        sums.set(c, (sums.get(c) ?? 0) + sz);
        if (rec.t !== null) (ages.get(c) ?? ages.set(c, []).get(c)!).push([(now - rec.t) / MIN_MS, sz]);
      }
    }
    const flow = new Map<string, [number, number]>();
    let hoursN = 0;
    for (const [h, bucket] of this.hours) {
      if (h + HOUR_MS <= cutoff || h > now) continue;
      hoursN++;
      for (const [c, [u, t]] of Object.entries(bucket)) {
        const acc = flow.get(c) ?? [0, 0];
        acc[0] += u;
        acc[1] += t;
        flow.set(c, acc);
      }
    }
    const oiFresh = this.oi && now - this.oi.at <= OI_MAX_AGE_MS ? this.oi.byCoin : null;
    const markets: Record<string, MarketStat> = {};
    for (const c of this.coins) {
      let coverage: number | null = null;
      if (o.btc && c === o.btc.coin) coverage = round4(o.btc.coverage);
      else if (isMain(c) && oiFresh && oiFresh[c] > 0) coverage = round4(coverageShare(sums.get(c) ?? 0, oiFresh[c]));
      // Rynek skanera: księga dopisuje konta z jego taśmy na innym połączeniu, więc wynik zależałby od kolejności obsługi — null
      const f = o.btc && c === o.btc.coin ? undefined : flow.get(c);
      markets[c] = { coverage, unseenShare: f ? ratio(f[0], f[1]) : null, ageP50Min: weightedMedian(ages.get(c)) };
    }
    let xu = 0;
    let xt = 0;
    let all = 0;
    for (const [c, [u, t]] of flow) {
      all += t;
      if (c.startsWith(XYZ_PREFIX)) {
        xu += u;
        xt += t;
      }
    }
    let accounts = 0;
    let inBook = 0;
    for (const [a, last] of this.xyz) {
      if (last < cutoff) continue;
      accounts++;
      if (o.inBook(a)) inBook++;
    }
    const probe = this.xyzProbe(now);
    return { markets, xyz: { accounts, inBook, unseenShare: ratio(xu, xt), share: ratio(xt, all) }, marketsHours: hoursN, ...(probe ? { xyzProbe: probe } : {}) };
  }

  /** M2-0: OI rynków giełdy `xyz` (z rejestru, jak `setOi` dla giełdy głównej). */
  setXyzOi(byCoin: Record<string, number>, at: number): void {
    this.xoi = { at, byCoin: { ...byCoin } };
  }

  /** M2-0: odczyt `clearinghouseState` konta z `dex: xyz` w chwili `t` — pozycje w rynkach `xyz` z rejestru. */
  onXyzScan(addr: string, state: unknown, t: number): void {
    const p = parsePositions(state, this.xyzSet);
    if (p === null) return;
    this.xread.set(addr, t);
    if (Object.keys(p).length > 0) this.xpos.set(addr, { t, p });
    else this.xpos.delete(addr);
  }

  markXyzFailed(addr: string, now: number): void {
    this.xretry.set(addr, now + ALT_RETRY_MS);
  }

  /**
   * M2-0: kolejka odczytów pozycji HIP-3. Kandydaci to konta z obrotem na taśmach `xyz` w 7 dniach i konta ze znaną
   * pozycją `xyz` (nie tylko księga skanera BTC). Ważność = wiek odczytu × √(udział pozycji konta w nominale ich rynków
   * + udział konta w obrocie na taśmach `xyz`): obrót prowadzi do kont jeszcze nieodczytanych (konto nigdy nieczytane ma
   * wiek 7 dni), pozycje — do odświeżania tych, które je mają. Obrót jest w stanie skanera, więc restart nie cofa kolejki do
   * kont widzianych najświeżej: bez niego (symulacja 29.11) odkrywanie stawało po wyczerpaniu kont z obrotem od startu, a
   * pula z pomiaru M0 nie dostawała odczytów. Konta widziane na taśmach `xyz` w 7 dniach bez zapisanego obrotu (stan sprzed
   * v2.8.15) są kandydatami z minimalną wagą: po kontach z obrotem, najpierw widziane najświeżej. Bez kont czytanych w
   * ostatnich 2 min i po błędzie.
   */
  xyzDue(now: number, limit: number): string[] {
    if (limit <= 0 || this.xyzSet.size === 0) return [];
    for (const [a, at] of this.xretry) if (at <= now) this.xretry.delete(a);
    const ntlOf = (c: string, [szi, entryPx]: PosTuple) => Math.abs(szi) * (entryPx > 0 ? entryPx : (this.lastPx.get(c)?.px ?? 0));
    const totals = new Map<string, number>();
    for (const rec of this.xpos.values()) for (const [c, q] of Object.entries(rec.p)) totals.set(c, (totals.get(c) ?? 0) + ntlOf(c, q));
    const flowOf = (a: string) => {
      const f = this.xflow.get(a);
      return f ? f.usd * Math.pow(0.5, Math.max(0, now - f.at) / XYZ_FLOW_HALF_LIFE_MS) : 0;
    };
    let flowTotal = 0;
    for (const a of this.xflow.keys()) flowTotal += flowOf(a);
    const scored: [string, number][] = [];
    for (const a of new Set([...this.xflow.keys(), ...this.xpos.keys(), ...this.xyz.keys()])) {
      const age = now - (this.xread.get(a) ?? now - M0_WINDOW_MS);
      if (age < ALT_MIN_AGE_MS || this.xretry.has(a)) continue;
      // Minimalna waga konta widzianego na taśmach xyz (rośnie ze świeżością, poniżej wagi każdego realnego obrotu)
      const seen = this.xyz.get(a);
      let share = seen === undefined ? 0 : 1e-9 * Math.max(0, 1 - (now - seen) / M0_WINDOW_MS);
      if (flowTotal > 0) share += flowOf(a) / flowTotal;
      for (const [c, q] of Object.entries(this.xpos.get(a)?.p ?? {})) {
        const total = totals.get(c) ?? 0;
        if (total > 0) share += ntlOf(c, q) / total;
      }
      if (share > 0) scored.push([a, age * Math.sqrt(share)]);
    }
    return scored
      .sort((x, y) => y[1] - x[1])
      .slice(0, limit)
      .map(([a]) => a);
  }

  /**
   * M2-0: podsumowanie pomiaru — konta odczytane, z pozycjami, kandydaci i dla największych rynków `xyz` (wg OI, ze świeżym
   * OI z rejestru) pokrycie (Σ|rozmiar| / 2 × OI, jak mapy M1), mediana wieku ważona nominałem i liczba pozycji.
   * Bez odczytów — null (pole nie trafia do status.json).
   */
  xyzProbe(now: number): XyzProbe | null {
    if (this.xread.size === 0) return null;
    const oi = this.xoi && now - this.xoi.at <= OI_MAX_AGE_MS ? this.xoi.byCoin : {};
    const markets: Record<string, XyzProbeMarket> = {};
    for (const c of this.xyzTop(oi)) {
      const o = oi[c];
      let sz = 0;
      let n = 0;
      const ages: [number, number][] = [];
      for (const rec of this.xpos.values()) {
        const q = rec.p[c];
        if (!q) continue;
        sz += Math.abs(q[0]);
        n++;
        ages.push([(now - rec.t) / MIN_MS, Math.abs(q[0]) * q[1]]);
      }
      const med = weightedMedian(ages);
      markets[c] = { coverage: round4(coverageShare(sz, o)), ageNtlP50Min: med === null ? null : Math.round(med * 10) / 10, positions: n };
    }
    const candidates = new Set([...this.xflow.keys(), ...this.xpos.keys(), ...this.xyz.keys()]).size;
    return { read: this.xread.size, withPositions: this.xpos.size, candidates, markets };
  }

  /**
   * Mapa likwidacji rynku głównego (etap M1) z pozycji kont księgi ze znanym czasem odczytu — te same odczyty i ta sama
   * budowa co mapa BTC (`buildLiqMap`). Cena odniesienia: ostatnia transakcja z taśmy (najwyżej 5 min, jej czas to
   * `ctxAt`), OI z rejestru (najwyżej 3 h). Brak ceny, OI albo pozycji → null.
   */
  liqMap(coin: string, now: number, o: { inBook: (addr: string) => boolean; addresses: number }): LiqMap | null {
    if (!this.mainSet.has(coin)) return null;
    const last = this.lastPx.get(coin);
    const oi = this.oi && now - this.oi.at <= OI_MAX_AGE_MS ? this.oi.byCoin[coin] : undefined;
    if (!last || now - last.t > PRICE_MAX_AGE_MS || !(oi !== undefined && oi > 0)) return null;
    const positions: ScannedPosition[] = [];
    for (const [a, rec] of this.pos) {
      if (rec.t === null || !o.inBook(a)) continue;
      const q = rec.p[coin];
      if (q && q[1] > 0) positions.push({ szi: q[0], entryPx: q[1], liqPx: q[2], scannedAt: rec.t });
    }
    if (positions.length === 0) return null;
    return { ...buildLiqMap(positions, { coin, markPx: last.px, oiBtc: oi, asOf: now, addresses: o.addresses, ctxAt: last.t }), method: M1_METHOD };
  }

  /**
   * Mapy M1 rynków głównych spełniających progi publikacji (bez `exclude` — rynek skanera ma własną mapę), w kolejności
   * rynków; diagnoza każdego rynku głównego trafia do `lastMapDiag` (status: `liqMapWhy`).
   */
  maps(now: number, o: { inBook: (addr: string) => boolean; addresses: number; exclude: string }): [string, LiqMap][] {
    const out: [string, LiqMap][] = [];
    const diag: Record<string, M1Diag> = {};
    const none = { share: null, ageMin: null, positions: 0 };
    /** Diagnoza mapy i publikacja po progach (wspólne dla rynków głównych i HIP-3) */
    const judge = (c: string, m: LiqMap) => {
      const d = { share: round4(m.coverage.share), ageMin: Math.round(m.ageMin.ntlP50 * 10) / 10, positions: m.coverage.positions };
      const why =
        m.coverage.positions < M1_MIN_POSITIONS ? 'positions' : m.coverage.share < M1_MIN_SHARE ? 'coverage' : m.ageMin.ntlP50 > M1_MAX_AGE_MIN ? 'age' : null;
      diag[c] = { why, ...d };
      if (publishableMap(m)) out.push([c, m]);
    };
    for (const c of this.coins) {
      if (c === o.exclude || !this.mainSet.has(c)) continue;
      const last = this.lastPx.get(c);
      if (!last || now - last.t > PRICE_MAX_AGE_MS) {
        diag[c] = { why: 'price', ...none };
        continue;
      }
      if (!(this.oi && now - this.oi.at <= OI_MAX_AGE_MS && this.oi.byCoin[c] > 0)) {
        diag[c] = { why: 'oi', ...none };
        continue;
      }
      const m = this.liqMap(c, now, o);
      if (!m) {
        diag[c] = { why: 'positions', ...none };
        continue;
      }
      judge(c, m);
    }
    // Etap M2-1: największe rynki HIP-3 giełdy `xyz` (jak pomiar M2-0), tylko gdy kolejka pomiaru czyta konta
    if (this.xread.size > 0) {
      const xoi = this.xoi && now - this.xoi.at <= OI_MAX_AGE_MS ? this.xoi.byCoin : {};
      for (const c of this.xyzTop(xoi)) {
        const last = this.lastPx.get(c);
        if (!last || now - last.t > PRICE_MAX_AGE_MS) {
          diag[c] = { why: 'price', ...none };
          continue;
        }
        const m = this.xyzMap(c, now, last, xoi[c]);
        if (!m) diag[c] = { why: 'positions', ...none };
        else judge(c, m);
      }
    }
    this.lastMapDiag = diag;
    return out;
  }

  /** Największe rynki `xyz` z rejestru wg OI w USD (OI × ostatnia cena), jak pomiar `xyzProbe`. */
  private xyzTop(oi: Record<string, number>): string[] {
    const usd = (c: string) => (oi[c] ?? 0) * (this.lastPx.get(c)?.px ?? 1);
    return Object.keys(oi)
      .filter((c) => this.xyzSet.has(c) && oi[c] > 0)
      .sort((a, b) => usd(b) - usd(a))
      .slice(0, XYZ_PROBE_TOP);
  }

  /**
   * Mapa likwidacji rynku HIP-3 (etap M2-1) z pozycji odczytanych z `dex: xyz` (kolejka M2-0) — ta sama budowa co mapy M1
   * (`buildLiqMap`), cena odniesienia z ostatniej transakcji, OI z rejestru. Bez pozycji → null.
   */
  private xyzMap(coin: string, now: number, last: { px: number; t: number }, oi: number): LiqMap | null {
    const positions: ScannedPosition[] = [];
    for (const rec of this.xpos.values()) {
      const q = rec.p[coin];
      if (q && q[1] > 0) positions.push({ szi: q[0], entryPx: q[1], liqPx: q[2], scannedAt: rec.t });
    }
    if (positions.length === 0) return null;
    return { ...buildLiqMap(positions, { coin, markPx: last.px, oiBtc: oi, asOf: now, addresses: this.xread.size, ctxAt: last.t }), method: XYZ_METHOD };
  }

  /** Diagnoza map M1 z ostatniego wywołania `maps` (rynek → powód i liczby mapy). */
  lastMapDiag: Record<string, M1Diag> = {};

  /**
   * Kolejka odczytów dla map rynków głównych (M1, osobny budżet wag): harmonogram skanera układa odczyty pod rynek
   * `exclude` (BTC), więc konto z pozycjami tylko w innych rynkach głównych wraca do odczytu raz na dobę — za rzadko
   * na mapę ze świeżych odczytów. Tu ważność konta = wiek odczytu × √(suma udziałów jego pozycji w nominale ich rynków,
   * bez `exclude`): duże pozycje czytane często, pył rzadko, a każdy rynek waży tyle samo — próg świeżości mapy jest na
   * rynek, więc pozycje w NEAR czy ZEC nie przegrywają z wielorybami ETH (przy samej sumie nominału na produkcji mniejsze
   * rynki miały medianę wieku 52–65 min przy 33–36 min ETH i SOL). Pozycja ze stanu sprzed ceny wejścia (v1/v2) liczy
   * nominał po ostatniej cenie z taśmy i ma stary albo nieznany czas, więc jest czytana jako pierwsza. Bez kont spoza
   * księgi, czytanych w ostatnich 2 min i po nieudanym odczycie (minuta przerwy).
   */
  due(now: number, limit: number, o: { inBook: (addr: string) => boolean; exclude: string }): string[] {
    if (limit <= 0) return [];
    for (const [a, at] of this.retryAt) if (at <= now) this.retryAt.delete(a);
    const ntlOf = (c: string, [szi, entryPx]: PosTuple) => Math.abs(szi) * (entryPx > 0 ? entryPx : (this.lastPx.get(c)?.px ?? 0));
    // Nominał każdego rynku z kont księgi (mianownik udziału)
    const totals = new Map<string, number>();
    for (const [a, rec] of this.pos) {
      if (!o.inBook(a)) continue;
      for (const [c, q] of Object.entries(rec.p)) if (c !== o.exclude) totals.set(c, (totals.get(c) ?? 0) + ntlOf(c, q));
    }
    const scored: [string, number][] = [];
    for (const [a, rec] of this.pos) {
      const age = rec.t === null ? ALT_UNKNOWN_AGE_MS : now - rec.t;
      if (age < ALT_MIN_AGE_MS || this.retryAt.has(a) || !o.inBook(a)) continue;
      let share = 0;
      for (const [c, q] of Object.entries(rec.p)) {
        const total = c === o.exclude ? 0 : (totals.get(c) ?? 0);
        if (total > 0) share += ntlOf(c, q) / total;
      }
      if (share > 0) scored.push([a, age * Math.sqrt(share)]);
    }
    return scored
      .sort((x, y) => y[1] - x[1])
      .slice(0, limit)
      .map(([a]) => a);
  }

  /** Nieudany odczyt konta z kolejki rynków głównych: wraca do niej po minucie. */
  markFailed(addr: string, now: number): void {
    this.retryAt.set(addr, now + ALT_RETRY_MS);
  }

  /** Konto → najwcześniejszy kolejny odczyt z kolejki rynków głównych po błędzie API */
  private readonly retryAt = new Map<string, number>();

  toJSON(): ShadowJson {
    return { v: 3, pos: [...this.pos], hours: [...this.hours], xyz: [...this.xyz], oi: this.oi, xpos: [...this.xpos], xread: [...this.xread], xoi: this.xoi, xflow: [...this.xflow].map(([a, f]) => [a, [Math.round(f.usd), f.at]]) };
  }

  /** Odczyt stanu z dysku (nieczytelne wpisy pomijane); od razu przycięty do okna. */
  static fromJSON(x: unknown, now: number): MarketShadow {
    const s = new MarketShadow();
    if (!isRecord(x) || (x.v !== 1 && x.v !== 2 && x.v !== 3)) return s;
    const pairs = (v: unknown): [unknown, unknown][] => (Array.isArray(v) ? v.filter((e): e is [unknown, unknown] => Array.isArray(e) && e.length === 2) : []);
    for (const [a, entry] of pairs(x.pos)) {
      if (typeof a !== 'string' || !isRecord(entry)) continue;
      // v1: same rozmiary bez czasu odczytu; v2: { t, s } z rozmiarami; v3: { t, p } z pozycjami. Sam rozmiar (v1, v2)
      // daje pokrycie, ale nie mapę: cena wejścia 0 do kolejnego odczytu konta
      const rec = x.v === 1 ? entry : x.v === 2 ? entry.s : entry.p;
      const t = x.v !== 1 && typeof entry.t === 'number' && Number.isFinite(entry.t) ? entry.t : null;
      if (!isRecord(rec)) continue;
      const clean: Record<string, PosTuple> = {};
      for (const [c, v] of Object.entries(rec)) {
        if (typeof v === 'number' && v > 0) clean[c] = [v, 0, null];
        else if (Array.isArray(v) && v.length === 3 && typeof v[0] === 'number' && Number.isFinite(v[0]) && v[0] !== 0 && typeof v[1] === 'number' && v[1] >= 0 && (v[2] === null || (typeof v[2] === 'number' && v[2] > 0)))
          clean[c] = [v[0], v[1], v[2]];
      }
      if (Object.keys(clean).length) s.pos.set(a, { t, p: clean });
    }
    for (const [h, rec] of pairs(x.hours)) {
      if (typeof h !== 'number' || !isRecord(rec)) continue;
      const clean: Record<string, [number, number]> = {};
      for (const [c, cell] of Object.entries(rec)) {
        if (Array.isArray(cell) && cell.length === 2 && cell.every((v) => typeof v === 'number' && v >= 0)) clean[c] = [cell[0], cell[1]];
      }
      s.hours.set(h, clean);
    }
    for (const [a, t] of pairs(x.xyz)) if (typeof a === 'string' && typeof t === 'number') s.xyz.set(a, t);
    const oi = x.oi;
    if (isRecord(oi) && typeof oi.at === 'number' && isRecord(oi.byCoin)) {
      const byCoin: Record<string, number> = {};
      for (const [c, v] of Object.entries(oi.byCoin)) if (typeof v === 'number' && v >= 0) byCoin[c] = v;
      s.oi = { at: oi.at, byCoin };
    }
    // M2-0: pola opcjonalne (stan sprzed pomiaru ich nie ma)
    for (const [a, entry] of pairs(x.xpos)) {
      if (typeof a !== 'string' || !isRecord(entry) || typeof entry.t !== 'number' || !isRecord(entry.p)) continue;
      const clean: Record<string, PosTuple> = {};
      for (const [c, v] of Object.entries(entry.p))
        if (Array.isArray(v) && v.length === 3 && typeof v[0] === 'number' && v[0] !== 0 && typeof v[1] === 'number' && v[1] > 0 && (v[2] === null || (typeof v[2] === 'number' && v[2] > 0)))
          clean[c] = [v[0], v[1], v[2]];
      if (Object.keys(clean).length) s.xpos.set(a, { t: entry.t, p: clean });
    }
    for (const [a, t] of pairs(x.xread)) if (typeof a === 'string' && typeof t === 'number' && Number.isFinite(t)) s.xread.set(a, t);
    for (const [a, f] of pairs(x.xflow))
      if (typeof a === 'string' && Array.isArray(f) && f.length === 2 && typeof f[0] === 'number' && f[0] > 0 && typeof f[1] === 'number' && Number.isFinite(f[1])) s.xflow.set(a, { usd: f[0], at: f[1] });
    const xoi = x.xoi;
    if (isRecord(xoi) && typeof xoi.at === 'number' && isRecord(xoi.byCoin)) {
      const byCoin: Record<string, number> = {};
      for (const [c, v] of Object.entries(xoi.byCoin)) if (typeof v === 'number' && v >= 0) byCoin[c] = v;
      s.xoi = { at: xoi.at, byCoin };
    }
    s.prune(now);
    return s;
  }
}

/**
 * Ustępowanie pomiaru w cieniu: połączenie pomiaru działa tylko przy zdrowym głównym strumieniu skanera. Główny
 * rozłączony dłużej niż 30 s → `stop`; ponowny `start` dopiero po 60 s nieprzerwanego połączenia głównego (także po starcie
 * procesu). Krótsze przerwy niczego nie zmieniają; K2 ma na czas zatrzymania lukę. Czysta logika — czas z argumentu.
 */
export class ShadowGate {
  private running = false;
  private mainUp: boolean | null = null;
  private since = 0;

  get active(): boolean {
    return this.running;
  }

  /** Stan głównego strumienia w chwili `now`; zwraca akcję dla połączenia pomiaru albo null. */
  update(mainUp: boolean, now: number): 'start' | 'stop' | null {
    if (mainUp !== this.mainUp) {
      this.mainUp = mainUp;
      this.since = now;
    }
    const held = now - this.since;
    if (this.running && !mainUp && held > SHADOW_YIELD_MS) {
      this.running = false;
      return 'stop';
    }
    if (!this.running && mainUp && held >= SHADOW_RESUME_MS) {
      this.running = true;
      return 'start';
    }
    return null;
  }
}

/** Zamknięta minuta przepływu: `v` = [kupno₀, sprzedaż₀, kupno₁, …] w USD w kolejności `coins`; null = rynek nieobserwowany. */
export interface FlowRow {
  t: number;
  coins: readonly string[];
  v: (number | null)[];
}

/**
 * Przepływ minutowy K2: suma kupna i sprzedaży agresywnej (USD) na minutę dla rynków subskrypcji. Minuta trafia do
 * wyniku tylko wtedy, gdy połączenie było otwarte przez całą minutę (a przy otwartym — po niej przyszła już jakakolwiek
 * transakcja); minuta bez obserwacji nie ma wiersza, minuta bez transakcji ma zera. Rynek dopisany do subskrypcji
 * w trakcie minuty ma w niej null.
 */
export class FlowMinutes {
  private coins: string[] = [];
  private readonly since = new Map<string, number>();
  private readonly open = new Map<number, Map<string, [number, number]>>();
  private spans: [number, number | null][] = [];
  /** Minuty wcześniejsze są już wydane albo porzucone */
  private done = 0;
  private lastTradeTime = 0;

  setCoins(coins: readonly string[], now: number): void {
    const next = [...new Set(coins)];
    for (const c of next) if (!this.since.has(c)) this.since.set(c, now);
    for (const c of [...this.since.keys()]) if (!next.includes(c)) this.since.delete(c);
    this.coins = next;
  }

  /** Połączenie otwarte albo zamknięte (koniec = ostatnia wiadomość przed zerwaniem). */
  onState(up: boolean, at: number): void {
    const last = this.spans[this.spans.length - 1];
    if (up) {
      if (last && last[1] === null) last[1] = at;
      this.spans.push([at, null]);
    } else if (last && last[1] === null) last[1] = at;
  }

  onTrade(coin: string, side: string | undefined, ntlUsd: number, time: number): void {
    if (!Number.isFinite(time)) return;
    this.lastTradeTime = Math.max(this.lastTradeTime, time);
    if (!this.since.has(coin) || !(ntlUsd > 0) || (side !== 'B' && side !== 'A')) return;
    const m = Math.floor(time / MIN_MS) * MIN_MS;
    if (m < this.done) return;
    let byCoin = this.open.get(m);
    if (!byCoin) this.open.set(m, (byCoin = new Map()));
    const cell = byCoin.get(coin) ?? [0, 0];
    cell[side === 'B' ? 0 : 1] += ntlUsd;
    byCoin.set(coin, cell);
  }

  private covered(m: number): boolean | 'wait' {
    for (const [from, to] of this.spans) {
      if (from > m) continue;
      if (to !== null) {
        if (to >= m + MIN_MS) return true;
        continue;
      }
      return this.lastTradeTime >= m + MIN_MS ? true : 'wait';
    }
    return false;
  }

  /** Minuty zamknięte do `now − 30 s`, w kolejności czasu. */
  flush(now: number): FlowRow[] {
    const out: FlowRow[] = [];
    const first = this.spans[0];
    if (!first) return out;
    let m = Math.max(this.done, Math.ceil(first[0] / MIN_MS) * MIN_MS);
    for (; m + MIN_MS + FLOW_SETTLE_MS <= now; m += MIN_MS) {
      const cov = this.covered(m);
      if (cov === 'wait') break;
      if (!cov) continue;
      const byCoin = this.open.get(m);
      const v: (number | null)[] = [];
      for (const c of this.coins) {
        if ((this.since.get(c) ?? Infinity) > m) v.push(null, null);
        else {
          const cell = byCoin?.get(c) ?? [0, 0];
          v.push(Math.round(cell[0]), Math.round(cell[1]));
        }
      }
      out.push({ t: m, coins: this.coins, v });
    }
    this.done = Math.max(this.done, m);
    for (const k of [...this.open.keys()]) if (k < this.done) this.open.delete(k);
    this.spans = this.spans.filter(([, to], i) => to === null || to >= this.done || i === this.spans.length - 1);
    return out;
  }
}

const FLOW_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

/**
 * Pliki przepływu K2 w stanie serwera: jeden plik JSONL na dobę UTC. Wiersz nagłówka `{"v":1,"coins":[…]}` (po starcie,
 * na początku doby i przy zmianie rynków), dalej wiersze `[t, kupno₀, sprzedaż₀, …]`. Pliki starsze niż 21 dób usuwane.
 */
export class FlowFile {
  private readonly dir: string;
  /** Doba → ostatnio zapisany nagłówek w tym procesie */
  private readonly header = new Map<string, string>();

  constructor(dir: string) {
    this.dir = dir;
  }

  append(rows: readonly FlowRow[]): void {
    if (rows.length === 0) return;
    mkdirSync(this.dir, { recursive: true });
    const byDay = new Map<string, string[]>();
    for (const r of rows) {
      const day = utcDay(r.t);
      let lines = byDay.get(day);
      if (!lines) {
        lines = [];
        // Pierwszy zapis doby w tym procesie: po przerwanym zapisie (brak końca linii) nowy wiersz od nowej linii
        const path = join(this.dir, `${day}.jsonl`);
        if (!this.header.has(day) && existsSync(path)) {
          const text = readFileSync(path, 'utf8');
          if (text.length > 0 && !text.endsWith('\n')) lines.push('');
        }
        byDay.set(day, lines);
      }
      const key = JSON.stringify(r.coins);
      if (this.header.get(day) !== key) {
        lines.push(JSON.stringify({ v: 1, coins: r.coins }));
        this.header.set(day, key);
      }
      lines.push(JSON.stringify([r.t, ...r.v]));
    }
    for (const [day, lines] of byDay) appendFileSync(join(this.dir, `${day}.jsonl`), lines.join('\n') + '\n');
  }

  /** Usuwa doby, które całe są starsze niż `keepDays` dób przed `now`; zwraca liczbę usuniętych plików. */
  prune(now: number, keepDays = K2_KEEP_DAYS): number {
    if (!existsSync(this.dir)) return 0;
    let n = 0;
    for (const name of readdirSync(this.dir)) {
      const m = FLOW_FILE.exec(name);
      if (!m) continue;
      const start = Date.parse(`${m[1]}T00:00:00Z`);
      if (start + DAY_MS <= now - keepDays * DAY_MS) {
        unlinkSync(join(this.dir, name));
        n++;
      }
    }
    return n;
  }
}

/** Odczyt pliku doby (analiza offline i testy): minuta → rynek → [kupno, sprzedaż] albo null; złe linie pomijane. */
export function readFlowDay(text: string): { t: number; m: Record<string, [number, number] | null> }[] {
  const out: { t: number; m: Record<string, [number, number] | null> }[] = [];
  let coins: string[] | null = null;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let x: unknown;
    try {
      x = JSON.parse(line);
    } catch {
      continue;
    }
    if (isRecord(x) && Array.isArray(x.coins)) {
      coins = x.coins.filter((c): c is string => typeof c === 'string');
      continue;
    }
    if (!coins || !Array.isArray(x) || typeof x[0] !== 'number' || x.length !== 1 + 2 * coins.length) continue;
    const m: Record<string, [number, number] | null> = {};
    coins.forEach((c, i) => {
      const b = x[1 + 2 * i];
      const s = x[2 + 2 * i];
      m[c] = typeof b === 'number' && typeof s === 'number' ? [b, s] : null;
    });
    out.push({ t: x[0], m });
  }
  return out;
}
