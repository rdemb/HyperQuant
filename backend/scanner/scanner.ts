import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type LiqMap, buildLiqMap } from '../../src/utils/liqMap.ts';
import { buildEntryMap } from '../../src/utils/entryMap.ts';
import { buildLiqTape } from '../../src/utils/liqTape.ts';
import type { AddressBook } from './addressBook.ts';
import type { CohortEngine } from './cohortEngine.ts';
import type { R2Config } from './config.ts';
import type { HlCtx, HlRest } from './hl.ts';
import { LiqConfirmer, PriceRange, isLiqCandidate } from './liqDetect.ts';
import { parseCoinPosition } from './positions.ts';
import { putObject } from './r2.ts';

/** Nazwa rynku w ścieżce pliku mapy (rynki giełdy głównej, np. ETH, kPEPE) — nic spoza liter i cyfr nie trafia do ścieżki */
export const MARKET_KEY = /^[A-Za-z0-9]{1,16}$/;

/**
 * Zapis atomowy: plik tymczasowy + rename (czytelnik nigdy nie widzi połowy JSON-a). Pliki publikacji (dane publiczne)
 * mają 0640 mimo UMask=0077 usługi: strażnik działa jako osobny użytkownik w grupie usługi i czyta status.json.
 */
function writeAtomic(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, body);
  chmodSync(tmp, 0o640);
  renameSync(tmp, path);
}

/** Kontekst rynku (mark, OI) starszy niż to blokuje publikację. */
const CTX_MAX_AGE_MS = 5 * 60_000;

export interface ScannerDeps {
  coin: string;
  book: AddressBook;
  rest: HlRest;
  /** Klient potwierdzeń likwidacji z własnym limiterem wag (domyślnie `rest`) */
  liqRest?: HlRest;
  outDir: string;
  r2: R2Config | null;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Kolejka potwierdzeń likwidacji (np. odczytana ze stanu); domyślnie nowa, 3 zapytania/min */
  confirmer?: LiqConfirmer;
  /** Od kiedy taśma likwidacji obserwuje bez przerwy; domyślnie czas utworzenia */
  tapeSince?: number;
  /** Ceny z taśmy odczytane ze stanu (ciągłość po krótkim restarcie) */
  prices?: PriceRange;
  /** Przepływ kohort (opcjonalny) — publikowany z tym samym okresem obserwacji co taśma */
  cohorts?: CohortEngine;
  /** Udany odczyt `clearinghouseState` konta (pomiar w cieniu M0: pozycje innych rynków z tego samego odczytu) */
  onScan?: (addr: string, state: unknown, t: number) => void;
  /** Dodatkowe pola opcjonalne `status.json` (M0: `markets`, `xyz`); `coverage` = pokrycie mapy tego rynku */
  extraStatus?: (asOf: number, coverage: number) => object;
  /** Mapy likwidacji innych rynków (etap M1, tylko spełniające progi publikacji); lista rynków trafia do `status.liqMaps` */
  extraMaps?: (asOf: number) => [string, LiqMap][];
  /** Diagnoza map M1 z ostatniego `extraMaps` (rynek → powód braku mapy i jej liczby) — do `status.liqMapWhy` */
  extraMapsWhy?: () => Record<string, unknown>;
  /** Mapy z udanej budowy publikacji (rynek skanera i M1) — rejestr historii map (heatmapa likwidacji w czasie) */
  onMaps?: (maps: LiqMap[]) => void;
  /**
   * Odczyty kont dla map rynków głównych (M1): własna kolejka (`MarketShadow.due`) i własny klient z budżetem wag —
   * harmonogram rynku skanera zostaje bez zmian
   */
  alt?: { rest: HlRest; due: (now: number, limit: number) => string[]; failed: (addr: string, now: number) => void };
  /**
   * Etap M2-0 (pomiar): odczyty pozycji HIP-3 jednej giełdy (`clearinghouseState` z `dex`) z własną kolejką i budżetem;
   * wynik trafia tylko do pomiaru (`onState`), księga i mapa rynku skanera bez zmian
   */
  xyz?: { dex: string; rest: HlRest; due: (now: number, limit: number) => string[]; onState: (addr: string, state: unknown, t: number) => void; failed: (addr: string, now: number) => void };
}

/**
 * Cykl skanera: odpytanie pozycji adresów, których termin minął, wykrywanie i potwierdzanie likwidacji śledzonych pozycji
 * oraz publikacja agregatów (mapa likwidacji, taśma likwidacji, status). Publikowane pliki nie zawierają adresów.
 */
export class Scanner {
  private readonly d: ScannerDeps;
  private ctx: HlCtx | null = null;
  private ctxAt = 0;
  private scanTimes: number[] = [];
  private altScans = 0;
  private altTimes: number[] = [];
  private xyzTimes: number[] = [];
  readonly prices: PriceRange;
  readonly confirmer: LiqConfirmer;
  private since: number;
  lastPublishOk: number | null = null;

  constructor(d: ScannerDeps) {
    this.d = d;
    this.prices = d.prices ?? new PriceRange();
    this.confirmer = d.confirmer ?? new LiqConfirmer({ coin: d.coin, maxPerMin: 3 });
    this.since = d.tapeSince ?? this.now();
    const dropped = this.confirmer.dropBefore(this.since);
    if (dropped) console.log(`[skaner] taśma likwidacji od ${new Date(this.since).toISOString()}: ${dropped} kandydatów sprzed przerwy usuniętych bez sprawdzania`);
  }

  /** Od kiedy taśma likwidacji obserwuje bez przerwy. */
  get tapeSince(): number {
    return this.since;
  }

  /**
   * Przerwa w danych (np. WebSocket milczał): likwidacje z tego okresu mogły umknąć, więc obserwacja zaczyna się od nowa,
   * a wcześniejsze zdarzenia nie udają ciągłości.
   */
  resetObservation(now: number): void {
    this.since = now;
    const dropped = this.confirmer.dropBefore(now);
    if (dropped) console.log(`[skaner] przerwa w danych: ${dropped} kandydatów sprzed ${new Date(now).toISOString()} usuniętych bez sprawdzania`);
  }

  /** Cena transakcji z taśmy (do sprawdzania, czy cena dotknęła ceny likwidacji między odczytami). */
  recordTrade(px: number, t: number): void {
    this.prices.record(px, t);
  }

  /**
   * Potwierdza kandydatów do likwidacji w ramach limitu zapytań (3/min, tylko przy zdrowym API) przez własny klient
   * z osobnym limiterem wag (`liqRest`), więc potwierdzenia nie zabierają budżetu odczytów pozycji; zwraca liczbę zapytań.
   */
  confirmLiquidations(): Promise<number> {
    return this.confirmer.process(this.d.liqRest ?? this.d.rest, this.now());
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  /** Cena mark z kontekstu nie starszego niż 5 min; inaczej null (stara cena nie może udawać aktualnej). */
  freshMarkPx(): number | null {
    const c = this.ctx;
    return c && c.markPx > 0 && this.now() - this.ctxAt <= CTX_MAX_AGE_MS ? c.markPx : null;
  }

  setCtx(c: HlCtx): void {
    this.ctx = c;
    this.ctxAt = this.now();
  }

  /** Odpytuje do `limit` adresów w kolejności harmonogramu (`AddressBook.due`); zwraca liczbę udanych odczytów. */
  async scanDue(limit: number): Promise<number> {
    const fresh = this.ctx && this.now() - this.ctxAt <= CTX_MAX_AGE_MS ? this.ctx.markPx : undefined;
    // Harmonogram zawsze wypełnia limit; tempo ogranicza limiter wag
    const due = this.d.book.due(this.now(), limit, fresh);
    let ok = 0;
    for (const addr of due) {
      const t = await this.scanOne(addr, this.d.rest);
      if (t === null) {
        this.d.book.markFailed(addr, this.now());
        continue;
      }
      this.scanTimes.push(t);
      ok++;
    }
    const cutoff = this.now() - 60_000;
    this.scanTimes = this.scanTimes.filter((t) => t >= cutoff);
    return ok;
  }

  /**
   * Odpytuje do `limit` kont z kolejki rynków głównych (`alt`) jej własnym budżetem wag; ten sam odczyt co `scanDue`
   * (pozycja rynku skanera, kandydaci likwidacji, pomiar M0), więc konto czytane tu ma też świeżą pozycję rynku skanera.
   * Zwraca liczbę udanych odczytów (bez `alt` — 0).
   */
  async scanAlt(limit: number): Promise<number> {
    const alt = this.d.alt;
    if (!alt) return 0;
    let ok = 0;
    for (const addr of alt.due(this.now(), limit)) {
      const t = await this.scanOne(addr, alt.rest);
      if (t === null) alt.failed(addr, this.now());
      else {
        this.altTimes.push(t);
        ok++;
      }
    }
    this.altScans += ok;
    const cutoff = this.now() - 60_000;
    this.altTimes = this.altTimes.filter((t) => t >= cutoff);
    return ok;
  }

  /** M2-0: odczytuje do `limit` kont z kolejki pozycji HIP-3 (`xyz`); zwraca liczbę udanych odczytów (bez `xyz` — 0). */
  async scanXyz(limit: number): Promise<number> {
    const x = this.d.xyz;
    if (!x) return 0;
    let ok = 0;
    for (const addr of x.due(this.now(), limit)) {
      const st = await x.rest.info({ type: 'clearinghouseState', user: addr, dex: x.dex }, 2);
      if (st === null) {
        x.failed(addr, this.now());
        continue;
      }
      const t = this.now();
      x.onState(addr, st, t);
      this.xyzTimes.push(t);
      ok++;
    }
    const cutoff = this.now() - 60_000;
    this.xyzTimes = this.xyzTimes.filter((t) => t >= cutoff);
    return ok;
  }

  /** Odczyty z kolejki rynków głównych od ostatniego wywołania (licznik do minutowego wpisu w dzienniku). */
  takeAltScans(): number {
    const n = this.altScans;
    this.altScans = 0;
    return n;
  }

  /** Jeden odczyt `clearinghouseState` konta i jego skutki; zwraca chwilę odczytu albo null przy błędzie API. */
  private async scanOne(addr: string, rest: HlRest): Promise<number | null> {
    const st = await rest.info({ type: 'clearinghouseState', user: addr }, 2);
    if (st === null) return null;
    const t = this.now();
    this.d.onScan?.(addr, st, t);
    const prev = this.d.book.positionOf(addr);
    const next = parseCoinPosition(st, this.d.coin, t);
    if (prev && isLiqCandidate(prev, next, this.prices.range(prev.scannedAt, t))) {
      const touch = this.prices.firstTouch(prev.scannedAt, t, prev.liqPx!, prev.szi > 0 ? 'long' : 'short') ?? prev.scannedAt;
      this.confirmer.enqueue({ addr, prev, from: Math.max(prev.scannedAt, touch - 60_000), to: t });
    }
    this.d.book.updatePosition(addr, next, t);
    return t;
  }

  /**
   * Buduje i zapisuje mapę oraz status (lokalnie i — gdy skonfigurowane — w R2).
   * Bez ceny mark i OI albo z kontekstem starszym niż 5 min: nic (stara cena nie może udawać aktualnej).
   */
  async publish(): Promise<boolean> {
    const c = this.ctx;
    const asOf = this.now();
    if (!c || !(c.markPx > 0) || !(c.oiBtc >= 0) || asOf - this.ctxAt > CTX_MAX_AGE_MS) return false;
    const positions = this.d.book.positions();
    const map = buildLiqMap(positions, { coin: this.d.coin, markPx: c.markPx, oiBtc: c.oiBtc, asOf, addresses: this.d.book.size, ctxAt: this.ctxAt });
    // Mapa uwięzionych pozycji z tych samych odczytów (ceny wejścia); błąd budowy nie wstrzymuje mapy likwidacji
    let entryJson: string | null = null;
    try {
      entryJson = JSON.stringify(buildEntryMap(positions, { coin: this.d.coin, markPx: c.markPx, oiBtc: c.oiBtc, asOf, addresses: this.d.book.size }));
    } catch (e) {
      console.error(`[skaner] błąd budowy mapy wejść: ${String(e)}`);
    }
    this.confirmer.prune(asOf);
    const tape = buildLiqTape(this.confirmer.events(), { coin: this.d.coin, asOf, since: this.since, checks: this.confirmer.checks(asOf), backlog: this.confirmer.backlog() });
    const status = {
      v: 1,
      coin: this.d.coin,
      asOf,
      addresses: this.d.book.size,
      positions: positions.length,
      seeded: this.d.book.seededCount,
      scansLastMin: this.scanTimes.length,
      coverage: map.coverage.share,
      ageNtlP50Min: map.ageMin.ntlP50,
      ctxAt: this.ctxAt,
      dayNtlVlm: Number.isFinite(c.dayNtlVlm) ? c.dayNtlVlm : null,
      apiErrors: this.d.rest.errors + (this.d.liqRest && this.d.liqRest !== this.d.rest ? this.d.liqRest.errors : 0),
      liq24h: tape.totals.h24.n,
      liqPending: this.confirmer.pending,
      // Konta po transakcji jeszcze bez odczytu: liczba i czekanie (p50, p90, min); pole opcjonalne dla czytelników
      dirty: this.d.book.dirtyStats(asOf),
    };
    if (this.d.extraStatus) {
      // Błąd pomiaru w cieniu nie może wstrzymać publikacji mapy i taśmy
      try {
        Object.assign(status, this.d.extraStatus(asOf, status.coverage));
      } catch (e) {
        console.error(`[skaner] błąd pomiaru rynków: ${String(e)}`);
      }
    }
    let extraMaps: [string, LiqMap][] = [];
    if (this.d.extraMaps) {
      // Błąd map innych rynków nie może wstrzymać mapy, taśmy i statusu rynku skanera
      try {
        extraMaps = this.d.extraMaps(asOf).filter(([c]) => c !== this.d.coin && MARKET_KEY.test(c));
      } catch (e) {
        console.error(`[skaner] błąd map likwidacji innych rynków: ${String(e)}`);
      }
      Object.assign(status, { liqMaps: extraMaps.map(([c]) => c) });
      if (this.d.extraMapsWhy) Object.assign(status, { liqMapWhy: this.d.extraMapsWhy() });
      // Tempo kolejki rynków głównych (odczyty w ostatniej minucie): budżet za mały na świeże mapy widać bez dziennika
      if (this.d.alt) Object.assign(status, { altScansLastMin: this.altTimes.filter((t) => t >= asOf - 60_000).length });
      if (this.d.xyz) Object.assign(status, { xyzScansLastMin: this.xyzTimes.filter((t) => t >= asOf - 60_000).length });
    }
    let cohortsJson: string | null = null;
    if (this.d.cohorts) {
      // Błąd kohort nie może wstrzymać publikacji mapy i taśmy
      try {
        this.d.cohorts.housekeep(asOf);
        cohortsJson = JSON.stringify(this.d.cohorts.build(asOf, this.since));
        // Pomiar prywatności wielorybów (pole opcjonalne status.json): same liczniki z 7 dób, bez komórek i adresów
        Object.assign(status, { whalePrivacy: this.d.cohorts.whalePrivacy(asOf) });
      } catch (e) {
        console.error(`[skaner] błąd budowy przepływu kohort: ${String(e)}`);
      }
    }
    const files: [string, string][] = [
      [`liq-map/${this.d.coin}.json`, JSON.stringify(map)],
      [`liq-tape/${this.d.coin}.json`, JSON.stringify(tape)],
      ...(cohortsJson ? ([[`cohorts/${this.d.coin}.json`, cohortsJson]] as [string, string][]) : []),
      ...(entryJson ? ([[`entry-map/${this.d.coin}.json`, entryJson]] as [string, string][]) : []),
      ...extraMaps.map(([c, m]) => [`liq-map/${c}.json`, JSON.stringify(m)] as [string, string]),
      ['status.json', JSON.stringify(status)],
    ];
    for (const [key, body] of files) writeAtomic(join(this.d.outDir, key), body);
    if (this.d.onMaps) {
      // Błąd rejestru historii nie może wstrzymać publikacji
      try {
        this.d.onMaps([map, ...extraMaps.map(([, m]) => m)]);
      } catch (e) {
        console.error(`[skaner] błąd rejestru historii map: ${String(e)}`);
      }
    }
    let ok = true;
    if (this.d.r2) {
      for (const [key, body] of files) ok = (await putObject(this.d.r2, key, body, { fetchFn: this.d.fetchFn })) && ok;
    }
    if (ok) this.lastPublishOk = asOf;
    return ok;
  }
}
