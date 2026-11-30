import { describe, expect, it } from 'vitest';
import { type BookFrame, type LargeLot, LOT_GAP_MS, largeLots, lotEnd, lotThreshold } from '../core/book';

/** Migawka: poziomy [cena, wielkość, liczba zleceń], najpierw bidy. */
const frame = (t: number, bids: [number, number, number][], asks: [number, number, number][]): BookFrame => {
  const all = [...bids, ...asks];
  return {
    t,
    step: 10,
    px: Float64Array.from(all.map((l) => l[0])),
    sz: Float64Array.from(all.map((l) => l[1])),
    n: Float64Array.from(all.map((l) => l[2])),
    nBids: bids.length,
  };
};

describe('largeLots', () => {
  it('poziom z dużym średnim zleceniem trwa od pojawienia się, aż poziom straci jego wartość', () => {
    const frames = [
      frame(0, [[100, 10, 20]], [[110, 1, 1]]), // bid: 1000 USD / 20 = 50 — tłum; ask: 110 USD w 1 zleceniu
      frame(5, [[100, 10, 1]], [[110, 1, 1]]), // bid: 1000 USD w 1 zleceniu
      frame(10, [[100, 12, 2]], []), // bid: 1200 / 2 = 600 — nadal duże
      frame(15, [[100, 13, 40]], []), // dołączyły drobne: średnia spada, ale poziom wciąż mieści duże zlecenie
      frame(20, [[100, 4, 39]], []), // poziom stracił wartość dużego zlecenia — zdjęte albo wypełnione
      frame(25, [[100, 4, 39]], []), // druga migawka z rzędu bez niego (LOT_MISS = 1): koniec
    ];
    const lots = largeLots(frames, 500);
    expect(lots).toEqual([{ px: 100, bid: true, from: 5, to: 20, open: false, usd: 1000, orders: 1, lastAt: 15, lastUsd: 1300, lastBest: 100, end: 'gone' }]);
    // Jedna migawka bez zlecenia to jeszcze nie koniec (chwilowy spadek poziomu): trwa, wynik nieznany
    expect(largeLots(frames.slice(0, 5), 500)[0]).toMatchObject({ to: 15, open: false, end: null });
  });

  it('znika z arkusza w zasięgu widocznych poziomów — koniec; poza zasięgiem czeka na powrót ceny', () => {
    const base = (t: number) => frame(t, [[100, 10, 1], [99, 1, 1]], [[101, 1, 1]]);
    // Bidy kończą się na 99,5 (zlecenie na 100 zniknęło w zasięgu)
    const without = (t: number) => frame(t, [[100.5, 1, 1], [99.5, 1, 1]], [[101, 1, 1]]);
    expect(largeLots([base(0), without(5), without(10)], 500)[0]).toMatchObject({ to: 5, open: false, end: 'gone', lastAt: 0 });
    // Wraca po jednej migawce — to samo zlecenie, linia ciągła
    expect(largeLots([base(0), without(5), base(10)], 500)).toEqual([expect.objectContaining({ from: 0, to: 10, open: true, end: null })]);
    // Cena poszła w górę: najgłębszy bid 100,5 — zlecenie na 100 poza zasięgiem, potem znów widoczne
    const up = (t: number) => frame(t, [[102, 1, 1], [100.5, 1, 1]], [[103, 1, 1]]);
    const back = largeLots([base(0), up(5), up(30), base(55)], 500);
    expect(back).toEqual([{ px: 100, bid: true, from: 0, to: 55, open: true, usd: 1000, orders: 1, lastAt: 55, lastUsd: 1000, lastBest: 100, end: null }]);
    // Poza zasięgiem dłużej niż LOT_GAP_MS — koniec w ostatniej migawce, w której było widać zlecenie
    const gone = largeLots([base(0), up(5), up(LOT_GAP_MS + 1)], 500);
    expect(gone[0]).toMatchObject({ to: 0, open: false, end: 'far' });
    // Ostatnia migawka bez zlecenia (poza zasięgiem) — nie jest otwarte
    expect(largeLots([base(0), up(5)], 500)[0]).toMatchObject({ to: 0, open: false });
  });

  it('poziom w najnowszej migawce jest otwarty; strony liczone osobno', () => {
    const frames = [frame(0, [[100, 10, 1]], [[100.5, 10, 1]]), frame(5, [[100, 10, 1]], [[100.5, 10, 1]])];
    const lots = largeLots(frames, 500);
    expect(lots.map((l) => [l.bid, l.open, l.to])).toEqual([
      [true, true, 5],
      [false, true, 5],
    ]);
  });

  it('pomija poziomy bez liczby zleceń', () => {
    expect(largeLots([frame(0, [[100, 10, Number.NaN]], [])], 1)).toEqual([]);
  });
});

describe('lotThreshold', () => {
  it('kwantyl średniego zlecenia poziomu, nie niżej niż próg minimalny', () => {
    // 100 poziomów: średnie zlecenie 1…100 USD (cena 1, wielkość k, 1 zlecenie)
    const levels: [number, number, number][] = Array.from({ length: 100 }, (_, k) => [1, k + 1, 1]);
    const f = frame(0, levels.slice(0, 50), levels.slice(50));
    expect(lotThreshold([f], 10)).toBe(100);
    expect(lotThreshold([f], 10, 0.5)).toBe(51);
    expect(lotThreshold([f], 80, 0.5)).toBe(80);
  });

  it('bez migawek albo bez liczby zleceń — próg minimalny', () => {
    expect(lotThreshold([], 500)).toBe(500);
    expect(lotThreshold([frame(0, [[100, 1, Number.NaN]], [])], 500)).toBe(500);
  });
});

describe('lotEnd — jak skończyło się duże zlecenie (taśma w oknie zniknięcia)', () => {
  const lot = (o: Partial<LargeLot> = {}): LargeLot => ({ px: 100, bid: true, from: 0, to: 20, open: false, usd: 1000, orders: 1, lastAt: 10, lastUsd: 1000, lastBest: 100.05, end: 'gone', ...o });
  type T = [number, number, number, 1 | -1];
  const tape = (xs: T[]) => (from: number, to: number, fn: (t: number, px: number, sz: number, side: 1 | -1) => void) => {
    for (const [t, px, sz, side] of xs) if (t >= from && t < to) fn(t, px, sz, side);
  };
  const all = () => true;

  it('zjedzone: sprzedaż agresorów po cenie bidu lub niżej ≥ 50% wartości; kupno i sprzedaż powyżej kubełka się nie liczą', () => {
    expect(lotEnd(lot(), 1, tape([[15, 100.5, 3, -1], [16, 99.8, 3, -1]]), all)).toBe('eaten');
    expect(lotEnd(lot(), 1, tape([[15, 100, 9, 1], [16, 101.5, 9, -1]]), all)).toBe('pulledNear');
    // Ask: kupno po cenie poziomu lub wyżej
    expect(lotEnd(lot({ bid: false, px: 101, lastBest: 100.95 }), 1, tape([[15, 100.2, 6, 1]]), all)).toBe('eaten');
  });

  it('okno (ostatnia migawka ze zleceniem, pierwsza bez niego]: transakcje przed nim i po nim się nie liczą', () => {
    expect(lotEnd(lot(), 1, tape([[10, 100, 9, -1], [21, 100, 9, -1]]), all)).toBe('pulledNear');
  });

  it('częściowo (10–50%) niejednoznaczne; bez obrotu — zdjęte przy cenie (≤ 0,1%) albo dalej', () => {
    expect(lotEnd(lot(), 1, tape([[15, 100, 2, -1]]), all)).toBe('unclear');
    expect(lotEnd(lot({ lastBest: 100.3 }), 1, tape([]), all)).toBe('pulled');
  });

  it('bez pełnej taśmy w oknie — niejednoznaczne; poza zasięgiem — „far”; trwające — null', () => {
    expect(lotEnd(lot(), 1, tape([]), () => false)).toBe('unclear');
    expect(lotEnd(lot({ end: 'far' }), 1, tape([]), all)).toBe('far');
    expect(lotEnd(lot({ end: null }), 1, tape([]), all)).toBeNull();
  });
});
