import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { LiqMap } from '../../src/utils/liqMap.ts';
import {
  LIQ_DAY_MS,
  LIQ_HISTORY_VERSION,
  LIQ_HOUR_MS,
  LIQ_SNAP_MS,
  type LiqHistoryIndex,
  type LiqSnap,
  decodeLiqFile,
  encodeLiqFile,
  liqFilePath,
  liqHourOf,
  snapOf,
} from '../../src/utils/liqHistory.ts';
import { readGz, writeGz } from './history.ts';

const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_FILE = /^(\d{2})\.json\.gz$/;
const DAY_FILE = 'day.json.gz';

/**
 * Rejestr migawek map likwidacji (heatmapa likwidacji w czasie): z każdej publikacji skanera bierze pierwszą mapę rynku
 * w każdym 5-minutowym slocie, trzyma w pamięci tylko bieżącą godzinę rynku i zapisuje jej plik przy `flush` (takt
 * historii, ten sam commit co taśma). Po restarcie w środku godziny czyta jej plik z dysku i dopisuje dalej.
 * Format i odczyt: src/utils/liqHistory.ts.
 */
export class LiqHistoryRecorder {
  private readonly dir: string;
  private readonly hours = new Map<string, { hour: number; snaps: LiqSnap[] }>();
  private readonly dirty = new Set<string>();

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Mapy z jednej publikacji (rynek skanera i rynki M1 po progach). */
  record(maps: readonly LiqMap[]): void {
    for (const m of maps) {
      const hour = liqHourOf(m.asOf);
      let h = this.hours.get(m.coin);
      if (!h || h.hour !== hour) {
        const prev = decodeLiqFile(readGz(join(this.dir, liqFilePath(m.coin, 'hour', hour))));
        h = { hour, snaps: prev && prev.coin === m.coin && prev.span === 'hour' && prev.start === hour ? prev.snaps : [] };
        this.hours.set(m.coin, h);
      }
      const last = h.snaps[h.snaps.length - 1];
      if (last && Math.floor(last.t / LIQ_SNAP_MS) >= Math.floor(m.asOf / LIQ_SNAP_MS)) continue;
      h.snaps.push(snapOf(m));
      this.dirty.add(m.coin);
    }
  }

  /** Zapis plików godzin z nowymi migawkami; liczba zapisanych plików. */
  flush(): number {
    let n = 0;
    for (const coin of this.dirty) {
      const h = this.hours.get(coin);
      if (!h) continue;
      writeGz(join(this.dir, liqFilePath(coin, 'hour', h.hour)), encodeLiqFile(coin, 'hour', h.hour, h.snaps));
      n++;
    }
    this.dirty.clear();
    return n;
  }
}

/** Rynki z katalogiem w `liq/` (także te, które dziś nie mają mapy: ich historia zostaje do końca okna). */
function liqMarkets(dir: string): string[] {
  const root = join(dir, 'liq');
  return existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
}

const dayDirs = (root: string) => readdirSync(root).filter((d) => DAY_DIR.test(d)).sort();

/**
 * Pliki dobowe zamkniętych dób (przed dzisiejszą dobą UTC) bez pliku `day.json.gz`: migawki wszystkich czytelnych plików
 * godzin doby w jednym pliku (uszkodzona godzina — pominięta, nie cała doba). Raz na dobę w takcie historii; po przerwie
 * nadrabia każdą zamkniętą dobę okna. Liczba zapisanych plików.
 */
export function consolidateLiqDays(dir: string, now: number): number {
  const today = Math.floor(now / LIQ_DAY_MS) * LIQ_DAY_MS;
  let n = 0;
  for (const market of liqMarkets(dir)) {
    const root = join(dir, 'liq', market);
    for (const day of dayDirs(root)) {
      const start = Date.parse(`${day}T00:00:00Z`);
      if (!(start < today) || existsSync(join(root, day, DAY_FILE))) continue;
      let coin: string | null = null;
      const snaps: LiqSnap[] = [];
      for (const f of readdirSync(join(root, day)).filter((x) => HOUR_FILE.test(x)).sort()) {
        const h = decodeLiqFile(readGz(join(root, day, f)));
        if (!h || h.span !== 'hour' || h.start < start || h.start >= start + LIQ_DAY_MS || (coin !== null && h.coin !== coin)) continue;
        coin = h.coin;
        snaps.push(...h.snaps);
      }
      if (coin === null || snaps.length === 0) continue;
      writeGz(join(dir, liqFilePath(coin, 'day', start)), encodeLiqFile(coin, 'day', start, snaps));
      n++;
    }
  }
  return n;
}

/** Usuwa dni starsze niż `keepDays` (pełne dni UTC przed dzisiejszym) i pliki tymczasowe; liczba usuniętych dni. */
export function pruneLiqHistory(dir: string, keepDays: number, now: number): number {
  const cut = new Date(Math.floor(now / LIQ_DAY_MS) * LIQ_DAY_MS - keepDays * LIQ_DAY_MS).toISOString().slice(0, 10);
  let removed = 0;
  for (const market of liqMarkets(dir)) {
    const root = join(dir, 'liq', market);
    for (const day of dayDirs(root)) {
      if (day < cut) {
        rmSync(join(root, day), { recursive: true, force: true });
        removed++;
        continue;
      }
      for (const f of readdirSync(join(root, day))) if (f.endsWith('.tmp')) rmSync(join(root, day, f), { force: true });
    }
  }
  return removed;
}

/** Spis `liq/index.json` z plików na dysku: początki godzin i dób z plikiem każdego rynku (rosnąco). */
export function liqHistoryIndex(dir: string, keepDays: number, now: number): LiqHistoryIndex {
  const markets: LiqHistoryIndex['markets'] = {};
  for (const market of liqMarkets(dir)) {
    const root = join(dir, 'liq', market);
    const hours: number[] = [];
    const days: number[] = [];
    for (const day of dayDirs(root)) {
      const start = Date.parse(`${day}T00:00:00Z`);
      if (!Number.isFinite(start)) continue;
      for (const f of readdirSync(join(root, day)).sort()) {
        if (f === DAY_FILE) days.push(start);
        const m = HOUR_FILE.exec(f);
        if (m) hours.push(start + Number(m[1]) * LIQ_HOUR_MS);
      }
    }
    if (hours.length > 0 || days.length > 0) markets[market] = { hours, days };
  }
  return { v: LIQ_HISTORY_VERSION, asOf: now, keepDays, snapMs: LIQ_SNAP_MS, markets };
}
