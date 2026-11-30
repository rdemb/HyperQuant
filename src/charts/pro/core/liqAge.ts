import { LIQ_SNAP_MAX_MS } from '../../../utils/liqHistory';
import type { LiqLevel } from './indicators';

/**
 * Wiek skupiska likwidacji z historii mapy (warstwa Likwidacje): od kiedy pasmo skupiska bez przerwy mieściło co najmniej
 * połowę jego obecnego nominału. Pomiar 29–30.11 (14 h historii, 3 największe skupiska z każdej strony): mediana wieku
 * ETH 7,5 h, BTC 4,2 h, SOL 2,4 h, HYPE 55 min, ZEC 35 min, NEAR 5 min — trwałość mówi, czy skupisko to stałe paliwo,
 * czy zaraz się przesunie (cena likwidacji konta cross zmienia się z wyceną konta, właściciel dokłada depozyt albo
 * zamyka część pozycji).
 */

/** Kolumna historii: strony z cenami (środek kubełka) i log10 nominału USD (jak `LiqColumn` w store/liqHeat). */
export interface AgeColumn {
  t: number;
  longs: { px: ArrayLike<number>; sz: ArrayLike<number> };
  shorts: { px: ArrayLike<number>; sz: ArrayLike<number> };
}

export interface LiqAge {
  /** Minuty od pierwszej kolumny ciągłego odcinka do najnowszej */
  minutes: number;
  /** Odcinek sięga początku pobranej historii albo przerwy w zapisie: wiek co najmniej tyle */
  atLeast: boolean;
}

/** Brak skupiska w tylu kolejnych kolumnach (5 min każda) kończy odcinek; mniej — chwilowe migotanie. */
export const AGE_MISS = 2;
/** Skupisko jest w kolumnie, gdy pasmo mieści co najmniej taki udział jego obecnego nominału. */
export const AGE_HOLD = 0.5;

function bandUsd(side: AgeColumn['longs'], lo: number, hi: number): number {
  let usd = 0;
  for (let i = 0; i < side.px.length; i++) if (side.px[i] >= lo && side.px[i] < hi) usd += 10 ** side.sz[i];
  return usd;
}

/**
 * Wiek skupiska `level` (pasmo: przedział klastra ± jeden przedział, czyli ok. ±0,25% ceny wokół niego) z kolumn rosnąco
 * po czasie. Od najnowszej kolumny wstecz: kolumna z ≥ AGE_HOLD nominału przedłuża odcinek, do AGE_MISS kolumn z rzędu bez
 * niego to migotanie, więcej — koniec. Przerwa w zapisie dłuższa niż LIQ_SNAP_MAX_MS kończy odcinek z `atLeast`, a początek
 * historii — z `atLeast` tylko, gdy skupisko jest w pierwszej kolumnie. null — bez kolumn, skupiska nie ma w najnowszej kolumnie
 * albo odcinek to sama najnowsza kolumna z `atLeast` („≥ 0 min” nic nie mówi: rynek, którego historia dopiero się zaczyna).
 */
export function clusterAge(level: LiqLevel, bin: number, cols: readonly AgeColumn[]): LiqAge | null {
  if (cols.length === 0) return null;
  const lo = level.px - 1.5 * bin;
  const hi = level.px + 1.5 * bin;
  const need = AGE_HOLD * level.ntlUsd;
  const has = (c: AgeColumn) => bandUsd(level.side === 'long' ? c.longs : c.shorts, lo, hi) >= need;
  const last = cols.length - 1;
  if (!has(cols[last])) return null;
  let first = last;
  let miss = 0;
  const run = (atLeast: boolean): LiqAge | null => (atLeast && first === last ? null : { minutes: (cols[last].t - cols[first].t) / 60_000, atLeast });
  for (let i = last - 1; i >= 0; i--) {
    if (cols[i + 1].t - cols[i].t > LIQ_SNAP_MAX_MS) return run(true);
    if (has(cols[i])) {
      first = i;
      miss = 0;
    } else if (++miss > AGE_MISS) return run(false);
  }
  // Początek pobranej historii: „co najmniej” tylko, gdy skupisko jest już w pierwszej kolumnie
  return run(first === 0);
}

/** Wiek na etykiecie: „15 min”, „9 h”, „≥ 6 h”. */
export function fmtLiqAge(a: LiqAge): string {
  const m = Math.round(a.minutes);
  const v = m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
  return a.atLeast ? `≥ ${v}` : v;
}
