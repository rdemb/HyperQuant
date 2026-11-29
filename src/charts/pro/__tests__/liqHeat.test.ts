import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLiqMap } from '../../../utils/liqMap';
import { LIQ_INDEX_PATH, encodeLiqFile, liqFilePath, snapOf } from '../../../utils/liqHistory';
import { HlStream } from '../hl/stream';
import { LiqHeatHistory, columnOf } from '../store/liqHeat';
import { ProStore } from '../store/proStore';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const D = Date.UTC(2026, 11, 1);
const NOW = D + 2 * HOUR + 20 * MIN;
const BASE = 'https://data.example/history';

const map = (t: number, liqPx = 57_000) =>
  buildLiqMap([{ szi: 1, entryPx: 60_000, liqPx, scannedAt: t - MIN }], { coin: 'BTC', markPx: 60_000, oiBtc: 10, asOf: t, addresses: 1 });
const gz = (v: unknown) => new Response(new Uint8Array(gzipSync(JSON.stringify(v))));

describe('LiqHeatHistory — historia map likwidacji z gałęzi historii', () => {
  let store: ProStore;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    store = new ProStore(new HlStream({ wsFactory: () => ({}) as WebSocket }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('kolumna: środek kubełka i log10 nominału (skala logarytmiczna), bez liczności', () => {
    const m = map(D + MIN);
    const c = columnOf(snapOf(m));
    expect(c.t).toBe(D + MIN);
    expect([...c.longs.px]).toEqual([m.longs[0].px + m.stepUsd / 2]);
    expect([...c.longs.sz]).toEqual([Math.log10(57_000)]);
    expect(c.shorts.px.length).toBe(0);
  });

  it('doby z plików dobowych, dzisiejsze godziny z godzinowych; od `from`; otwarta godzina odświeżana po 5 min, zamknięta raz', async () => {
    const files = new Map<string, unknown>([
      [liqFilePath('BTC', 'day', D - 2 * DAY), encodeLiqFile('BTC', 'day', D - 2 * DAY, [snapOf(map(D - 2 * DAY + 5 * MIN))])],
      [liqFilePath('BTC', 'day', D - DAY), encodeLiqFile('BTC', 'day', D - DAY, [snapOf(map(D - DAY + 5 * MIN))])],
      [liqFilePath('BTC', 'hour', D + HOUR), encodeLiqFile('BTC', 'hour', D + HOUR, [snapOf(map(D + HOUR + MIN))])],
      [liqFilePath('BTC', 'hour', D + 2 * HOUR), encodeLiqFile('BTC', 'hour', D + 2 * HOUR, [snapOf(map(D + 2 * HOUR + MIN))])],
    ]);
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      const rel = url.slice(BASE.length + 1);
      calls.push(rel);
      if (rel === LIQ_INDEX_PATH) return new Response(JSON.stringify({ v: 1, asOf: NOW, keepDays: 7, snapMs: 5 * MIN, markets: { BTC: { hours: [D - DAY + HOUR, D + HOUR, D + 2 * HOUR], days: [D - 2 * DAY, D - DAY] } } }));
      const v = files.get(rel);
      return v ? gz(v) : new Response('', { status: 404 });
    };
    const h = new LiqHeatHistory(store, BASE, fetcher);
    const v0 = store.version;
    await h.ensure(D - DAY + 1);
    // Doba D − 2 kończy się przed `from`; godzina doby D − 1 jest już w pliku dobowym
    expect(calls).toEqual([LIQ_INDEX_PATH, liqFilePath('BTC', 'day', D - DAY), liqFilePath('BTC', 'hour', D + HOUR), liqFilePath('BTC', 'hour', D + 2 * HOUR)]);
    expect(store.version).toBeGreaterThan(v0);
    expect(h.columns().map((c) => c.t)).toEqual([D - DAY + 5 * MIN, D + HOUR + MIN, D + 2 * HOUR + MIN]);
    calls.length = 0;
    await h.ensure(D - DAY + 1);
    expect(calls).toEqual([]);
    vi.setSystemTime(NOW + 5 * MIN);
    files.set(liqFilePath('BTC', 'hour', D + 2 * HOUR), encodeLiqFile('BTC', 'hour', D + 2 * HOUR, [snapOf(map(D + 2 * HOUR + MIN)), snapOf(map(D + 2 * HOUR + 21 * MIN))]));
    await h.ensure(D - DAY + 1);
    expect(calls).toEqual([LIQ_INDEX_PATH, liqFilePath('BTC', 'hour', D + 2 * HOUR)]);
    expect(h.columns().at(-1)?.t).toBe(D + 2 * HOUR + 21 * MIN);
  });

  it('bieżąca mapa jako najnowsza kolumna; ta sama chwila co w pliku — raz; kolumny po zegarze magazynu niewidoczne', async () => {
    const t = D + 2 * HOUR + MIN;
    const fetcher = async (url: string) => {
      const rel = url.slice(BASE.length + 1);
      if (rel === LIQ_INDEX_PATH) return new Response(JSON.stringify({ v: 1, asOf: NOW, keepDays: 7, snapMs: 5 * MIN, markets: { BTC: { hours: [D + 2 * HOUR], days: [] } } }));
      return gz(encodeLiqFile('BTC', 'hour', D + 2 * HOUR, [snapOf(map(t))]));
    };
    const h = new LiqHeatHistory(store, BASE, fetcher);
    await h.ensure(D);
    const v = h.version;
    h.setLive(map(t));
    expect(h.columns().map((c) => c.t)).toEqual([t]);
    h.setLive(map(NOW - 10_000, 56_000));
    expect(h.version).toBeGreaterThan(v);
    expect(h.columns().map((c) => c.t)).toEqual([t, NOW - 10_000]);
    h.setLive(buildLiqMap([], { coin: 'ETH', markPx: 3000, oiBtc: 1, asOf: NOW, addresses: 0 }));
    expect(h.columns().map((c) => c.t)).toEqual([t]);
    vi.setSystemTime(t - 1);
    expect(h.columns()).toEqual([]);
  });

  it('brak spisu, zły spis albo zły plik: bez kolumn i bez wyjątku; nowy spis ponawia nieudane pliki', async () => {
    let good = false;
    const fetcher = async (url: string) => {
      const rel = url.slice(BASE.length + 1);
      if (rel === LIQ_INDEX_PATH) return new Response(JSON.stringify({ v: 1, asOf: NOW, keepDays: 7, snapMs: 5 * MIN, markets: { BTC: { hours: [D + HOUR], days: [] } } }));
      return good ? gz(encodeLiqFile('BTC', 'hour', D + HOUR, [snapOf(map(D + HOUR + MIN))])) : new Response('zły', { status: 200 });
    };
    const h = new LiqHeatHistory(store, BASE, fetcher);
    await h.ensure(D);
    expect(h.columns()).toEqual([]);
    good = true;
    await h.ensure(D);
    expect(h.columns()).toEqual([]); // porażka zapamiętana do nowego spisu
    vi.setSystemTime(NOW + 5 * MIN);
    await h.ensure(D);
    expect(h.columns().map((c) => c.t)).toEqual([D + HOUR + MIN]);
    const none = new LiqHeatHistory(store, BASE, async () => new Response('', { status: 404 }));
    await none.ensure(D);
    expect(none.columns()).toEqual([]);
  });
});
