import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { type LiqMap, buildLiqMap } from '../../../src/utils/liqMap.ts';
import { LIQ_SNAP_MS, decodeLiqFile, encodeLiqFile, isLiqHistoryIndex, liqFilePath, snapOf } from '../../../src/utils/liqHistory.ts';
import { LiqHistoryRecorder, consolidateLiqDays, liqHistoryIndex, pruneLiqHistory } from '../liqHistory.ts';

const H0 = Date.UTC(2026, 10, 29, 14, 0, 0);
const MIN = 60_000;

/** Mapa z trzech pozycji: dwa longi w jednym kubełku (nominał nieokrągły), short z jedną pozycją */
const map = (coin: string, asOf: number, markPx = 60_000): LiqMap =>
  buildLiqMap(
    [
      { szi: 1.234567, entryPx: markPx, liqPx: markPx * 0.95, scannedAt: asOf - MIN },
      { szi: 0.5, entryPx: markPx, liqPx: markPx * 0.95 + 1, scannedAt: asOf - 2 * MIN },
      { szi: -2, entryPx: markPx, liqPx: markPx * 1.05, scannedAt: asOf - 3 * MIN },
    ],
    { coin, markPx, oiBtc: 10, asOf, addresses: 3 }
  );

const readFile = (dir: string, coin: string, span: 'hour' | 'day', start: number) =>
  decodeLiqFile(JSON.parse(gunzipSync(readFileSync(join(dir, liqFilePath(coin, span, start)))).toString('utf8')));
const readHour = (dir: string, coin: string, hour: number) => readFile(dir, coin, 'hour', hour);
const hourPath = (coin: string, hour: number) => liqFilePath(coin, 'hour', hour);

describe('format historii map likwidacji', () => {
  it('migawka: kubełki z mapy, nominał do 2 cyfr znaczących, bez liczności; kodowanie w obie strony', () => {
    const m = map('BTC', H0 + 30_000);
    const s = snapOf(m);
    // Mediana wieku ważona nominałem: short 2 BTC (3 min) przeważa sumę longów (1,73 BTC)
    expect(s).toMatchObject({ t: H0 + 30_000, markPx: 60_000, step: m.stepUsd, share: 0.187, ageMin: 3 });
    expect(s.longs).toEqual(m.longs.map((b) => [b.px, Number(b.ntlUsd.toPrecision(2))]));
    expect(s.shorts).toEqual([[63_000, 130_000]]);
    const file = encodeLiqFile('BTC', 'hour', H0, [s]);
    expect(JSON.stringify(file)).not.toMatch(/"n"|0x/);
    expect(decodeLiqFile(JSON.parse(JSON.stringify(file)))).toEqual({ coin: 'BTC', span: 'hour', start: H0, snaps: [s] });
    expect(liqFilePath('BTC', 'hour', H0)).toBe('liq/BTC/2026-11-29/14.json.gz');
    expect(liqFilePath('BTC', 'day', H0 - 14 * 60 * MIN)).toBe('liq/BTC/2026-11-29/day.json.gz');
  });

  it('krok z ułamkiem (rynek za kilka dolarów): ceny kubełków bez szumu zmiennoprzecinkowego', () => {
    const m = map('NEAR', H0 + MIN, 2.945);
    const back = decodeLiqFile(JSON.parse(JSON.stringify(encodeLiqFile('NEAR', 'hour', H0, [snapOf(m)]))));
    expect(back?.snaps[0].longs.map(([px]) => px)).toEqual(m.longs.map((b) => b.px));
    expect(back?.snaps[0].shorts.map(([px]) => px)).toEqual(m.shorts.map((b) => b.px));
  });

  it('zły plik → null w całości: wersja, okres, początek, migawka spoza okresu, czasy i kubełki nierosnące, długości kolumn', () => {
    const ok = encodeLiqFile('BTC', 'hour', H0, [snapOf(map('BTC', H0 + MIN)), snapOf(map('BTC', H0 + 6 * MIN))]);
    const bad = (f: (x: ReturnType<typeof encodeLiqFile>) => void) => {
      const x = JSON.parse(JSON.stringify(ok));
      f(x);
      return decodeLiqFile(x);
    };
    expect(decodeLiqFile(JSON.parse(JSON.stringify(ok)))?.snaps).toHaveLength(2);
    expect(bad((x) => ((x as { span: string }).span = 'week'))).toBeNull();
    expect(bad((x) => (x.start = H0 + MIN))).toBeNull();
    expect(bad((x) => (x.span = 'day'))).toBeNull(); // 14:00 to nie początek doby
    expect(bad((x) => (x.v = 2))).toBeNull();
    expect(bad((x) => (x.snaps[1].t = H0 + 61 * MIN))).toBeNull();
    expect(bad((x) => (x.snaps[1].t = x.snaps[0].t))).toBeNull();
    expect(bad((x) => (x.snaps[0].lk = [5, 0]))).toBeNull();
    expect(bad((x) => (x.snaps[0].lv = [...x.snaps[0].lv, 1]))).toBeNull();
    expect(bad((x) => (x.snaps[0].sv = [0]))).toBeNull();
    expect(decodeLiqFile(null)).toBeNull();
  });
});

describe('LiqHistoryRecorder — migawki co 5 min w plikach godzin', () => {
  it('pierwsza mapa w slocie 5 min, plik tylko dla rynków z nową migawką, nowa godzina → nowy plik', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-liqh-'));
    const rec = new LiqHistoryRecorder(dir);
    rec.record([map('BTC', H0 + 10_000), map('ETH', H0 + 10_000)]);
    rec.record([map('BTC', H0 + 70_000)]); // ten sam slot — pominięta
    expect(rec.flush()).toBe(2);
    expect(rec.flush()).toBe(0);
    rec.record([map('BTC', H0 + LIQ_SNAP_MS + 5_000)]);
    expect(rec.flush()).toBe(1);
    expect(readHour(dir, 'BTC', H0)?.snaps.map((s) => s.t)).toEqual([H0 + 10_000, H0 + LIQ_SNAP_MS + 5_000]);
    expect(readHour(dir, 'ETH', H0)?.snaps).toHaveLength(1);
    rec.record([map('BTC', H0 + 60 * MIN + 1_000)]);
    rec.flush();
    expect(readHour(dir, 'BTC', H0 + 60 * MIN)?.snaps.map((s) => s.t)).toEqual([H0 + 60 * MIN + 1_000]);
    expect(readHour(dir, 'BTC', H0)?.snaps).toHaveLength(2);
  });

  it('restart w środku godziny: dopisuje do pliku z dysku, bez drugiej migawki w tym samym slocie', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-liqh-'));
    const a = new LiqHistoryRecorder(dir);
    a.record([map('BTC', H0 + 10_000)]);
    a.flush();
    const b = new LiqHistoryRecorder(dir);
    b.record([map('BTC', H0 + 2 * MIN)]);
    b.record([map('BTC', H0 + 7 * MIN)]);
    b.flush();
    expect(readHour(dir, 'BTC', H0)?.snaps.map((s) => s.t)).toEqual([H0 + 10_000, H0 + 7 * MIN]);
  });

  it('uszkodzony plik godziny przy wznowieniu: zaczyna godzinę od nowa zamiast przerwać zapis', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-liqh-'));
    const path = join(dir, hourPath('BTC', H0));
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, 'nie gzip');
    const rec = new LiqHistoryRecorder(dir);
    rec.record([map('BTC', H0 + 3 * MIN)]);
    expect(rec.flush()).toBe(1);
    expect(readHour(dir, 'BTC', H0)?.snaps.map((s) => s.t)).toEqual([H0 + 3 * MIN]);
  });
});

describe('sprzątanie i spis liq/', () => {
  it('dni sprzed okna usunięte, pliki tymczasowe też; spis godzin każdego rynku rosnąco, bez pliku spisu jako rynku', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-liqh-'));
    const rec = new LiqHistoryRecorder(dir);
    const old = H0 - 9 * 86_400_000;
    for (const t of [old, H0 + MIN, H0 - 60 * MIN + MIN]) {
      rec.record([map('BTC', t), map('SOL', t, 70)]);
      rec.flush();
    }
    const tmp = join(dir, hourPath('BTC', H0)) + '.tmp';
    writeFileSync(tmp, '');
    writeFileSync(join(dir, 'liq', 'index.json'), '{}');
    expect(pruneLiqHistory(dir, 7, H0)).toBe(2); // stary dzień BTC i SOL
    expect(existsSync(join(dir, hourPath('BTC', old)))).toBe(false);
    expect(existsSync(tmp)).toBe(false);
    const idx = liqHistoryIndex(dir, 7, H0);
    expect(isLiqHistoryIndex(idx)).toBe(true);
    expect(idx).toMatchObject({ keepDays: 7, snapMs: LIQ_SNAP_MS, markets: { BTC: { hours: [H0 - 60 * MIN, H0], days: [] }, SOL: { hours: [H0 - 60 * MIN, H0], days: [] } } });
    expect(Object.keys(idx.markets)).toEqual(['BTC', 'SOL']);
  });
});

describe('pliki dobowe zamkniętych dób', () => {
  it('doba przed dzisiejszą: migawki czytelnych godzin w jednym pliku, uszkodzona godzina pominięta; dzisiejsza i już scalona bez zmian', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-liqh-'));
    const D0 = Date.UTC(2026, 10, 28);
    const rec = new LiqHistoryRecorder(dir);
    for (const t of [D0 + 30_000, D0 + 23 * 60 * MIN + 55 * MIN, D0 + 5 * 60 * MIN, H0]) {
      rec.record([map('BTC', t)]);
      rec.flush();
    }
    writeFileSync(join(dir, hourPath('BTC', D0 + 5 * 60 * MIN)), 'uszkodzony');
    expect(consolidateLiqDays(dir, H0)).toBe(1);
    expect(readFile(dir, 'BTC', 'day', D0)?.snaps.map((s) => s.t)).toEqual([D0 + 30_000, D0 + 23 * 60 * MIN + 55 * MIN]);
    expect(existsSync(join(dir, liqFilePath('BTC', 'day', D0 + 86_400_000)))).toBe(false);
    expect(consolidateLiqDays(dir, H0)).toBe(0);
    expect(liqHistoryIndex(dir, 7, H0).markets.BTC.days).toEqual([D0]);
  });
});
