import { describe, expect, it } from 'vitest';
import type { LiqLevel } from '../core/indicators';
import { type AgeColumn, clusterAge, fmtLiqAge } from '../core/liqAge';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 30, 6, 0, 0);
/** Kolumna z longami: [cena, USD] (sz jak w historii: log10 nominału) */
const col = (t: number, longs: [number, number][], shorts: [number, number][] = []): AgeColumn => ({
  t,
  longs: { px: longs.map(([p]) => p), sz: longs.map(([, u]) => Math.log10(u)) },
  shorts: { px: shorts.map(([p]) => p), sz: shorts.map(([, u]) => Math.log10(u)) },
});
const level: LiqLevel = { px: 59_350, ntlUsd: 100e6, side: 'long' };
const BIN = 100; // pasmo 59 200–59 500
const at = (i: number) => T0 + i * 5 * MIN;

describe('clusterAge — od kiedy skupisko stoi w tym miejscu', () => {
  it('ciągły odcinek: wiek od pierwszej kolumny z ≥ połową nominału; sąsiedni przedział też należy do pasma', () => {
    const cols = [col(at(0), [[58_000, 90e6]]), col(at(1), [[59_210, 60e6]]), col(at(2), [[59_400, 55e6]]), col(at(3), [[59_350, 100e6]])];
    expect(clusterAge(level, BIN, cols)).toEqual({ minutes: 10, atLeast: false });
  });

  it('do 2 kolumn bez skupiska to migotanie; 3 z rzędu kończą odcinek', () => {
    const on = (i: number) => col(at(i), [[59_350, 80e6]]);
    const off = (i: number) => col(at(i), [[58_000, 80e6]]);
    expect(clusterAge(level, BIN, [off(0), on(1), off(2), off(3), on(4)])).toEqual({ minutes: 15, atLeast: false });
    expect(clusterAge(level, BIN, [on(0), off(1), off(2), off(3), on(4)])).toEqual({ minutes: 0, atLeast: false });
  });

  it('początek pobranej historii albo przerwa w zapisie dłuższa niż 15 min — wiek co najmniej', () => {
    const on = (t: number) => col(t, [[59_350, 80e6]]);
    expect(clusterAge(level, BIN, [on(at(0)), on(at(1))])).toEqual({ minutes: 5, atLeast: true });
    expect(clusterAge(level, BIN, [on(at(0)), on(at(0) + 40 * MIN), on(at(0) + 45 * MIN)])).toEqual({ minutes: 5, atLeast: true });
    // Sama najnowsza kolumna (rynek, którego historia dopiero się zaczyna, albo przerwa tuż przed nią) — bez wieku zamiast „≥ 0 min”
    expect(clusterAge(level, BIN, [on(at(0))])).toBeNull();
    expect(clusterAge(level, BIN, [on(at(0)), on(at(0) + 40 * MIN)])).toBeNull();
  });

  it('bez kolumn albo bez skupiska w najnowszej kolumnie — null; strona ma znaczenie', () => {
    expect(clusterAge(level, BIN, [])).toBeNull();
    expect(clusterAge(level, BIN, [col(at(0), [[59_350, 80e6]]), col(at(1), [[58_000, 80e6]])])).toBeNull();
    expect(clusterAge({ ...level, side: 'short' }, BIN, [col(at(0), [[59_350, 80e6]])])).toBeNull();
  });

  it('podpis: minuty do godziny, potem godziny; „≥” przy wieku co najmniej', () => {
    expect(fmtLiqAge({ minutes: 15, atLeast: false })).toBe('15 min');
    expect(fmtLiqAge({ minutes: 545, atLeast: false })).toBe('9 h');
    expect(fmtLiqAge({ minutes: 360, atLeast: true })).toBe('≥ 6 h');
  });
});
