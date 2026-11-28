import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AddressBook } from '../addressBook.ts';
import { ALT_WEIGHT_DEFAULT, loadConfig } from '../config.ts';
import { HlRest } from '../hl.ts';
import { ALT_MIN_AGE_MS, M1_MAX_AGE_MIN, M1_MIN_SHARE, MarketShadow, publishableMap } from '../marketShadow.ts';
import { WeightLimiter } from '../rateLimiter.ts';
import { loadPositionsFixture, simWorld } from '../readBudgetSim.ts';
import { Scanner } from '../scanner.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 10, 28, 19, 0, 0);
const trade = (coin: string, px: number, time: number) => ({ coin, users: ['0xm1', '0xm2'] as [string, string], px: String(px), sz: '1', time, side: 'B' });
const lp = (coin: string, szi: number, entryPx: number, liq: number | null = null) => ({ position: { coin, szi: String(szi), entryPx: String(entryPx), liquidationPx: liq === null ? null : String(liq) } });

describe('kolejka rynków głównych: budżet wag', () => {
  const base = { HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o' };
  const alt = (env: Record<string, string>) => {
    const r = loadConfig({ ...base, ...env });
    return r.ok ? r.config.altWeightPerMin : r.errors.join(' ');
  };

  it(`domyślnie ${ALT_WEIGHT_DEFAULT} wag/min, ale najwyżej tyle, ile zostaje do 800 — istniejąca konfiguracja dalej startuje`, () => {
    expect(alt({})).toBe(120); // 240 + 90 + 120 = 450
    expect(alt({ HQ_WHALE_TOP: '200' })).toBe(120); // z wielorybami (200): 650 + 120 = 770
    expect(alt({ HQ_WHALE_TOP: '200', HQ_WEIGHT_PER_MIN: '350' })).toBe(40); // 760 → zostaje 40
    expect(alt({ HQ_WHALE_TOP: '200', HQ_WEIGHT_PER_MIN: '370' })).toBe(0); // zostaje 20 < 30 → wyłączona
    expect(alt({ HQ_MARKETS_SHADOW: '0' })).toBe(0); // bez pomiaru rynków nie ma kolejki
  });

  it('jawna wartość: 0 wyłącza, ponad limit 800 razem z resztą — błąd konfiguracji', () => {
    expect(alt({ HQ_ALT_WEIGHT_PER_MIN: '0' })).toBe(0);
    expect(alt({ HQ_ALT_WEIGHT_PER_MIN: '300' })).toBe(300); // 450 + 300
    expect(alt({ HQ_WHALE_TOP: '200', HQ_ALT_WEIGHT_PER_MIN: '300' })).toMatch(/HQ_ALT_WEIGHT_PER_MIN: razem z pozostałymi budżetami najwyżej 800 wag\/min \(zostaje 150\)/);
  });
});

describe('kolejka rynków głównych: kolejność odczytów', () => {
  function shadow() {
    const s = new MarketShadow();
    s.setCoins(['BTC', 'ETH', 'SOL', 'xyz:GOLD']);
    s.onTrade(trade('ETH', 3000, T0 - MIN), () => true);
    s.onTrade(trade('SOL', 150, T0 - MIN), () => true);
    return s;
  }
  const all = { inBook: () => true, exclude: 'BTC' };

  it('ważność = wiek odczytu × √udział pozycji w nominale rynku (bez rynku skanera); świeżo czytane, spoza księgi i bez pozycji — poza kolejką', () => {
    const s = shadow();
    s.onScan('0xbig', { assetPositions: [lp('ETH', 100, 3000)] }, T0 - 10 * MIN); // 300 000 USD, 10 min
    s.onScan('0xold', { assetPositions: [lp('SOL', 100, 150)] }, T0 - 60 * MIN); // 15 000 USD, 60 min
    s.onScan('0xfresh', { assetPositions: [lp('ETH', 1000, 3000)] }, T0 - ALT_MIN_AGE_MS + 1);
    s.onScan('0xbtc', { assetPositions: [lp('BTC', 10, 90_000)] }, T0 - 5 * HOUR); // tylko rynek skanera
    s.onScan('0xout', { assetPositions: [lp('ETH', 100, 3000)] }, T0 - 5 * HOUR);
    const due = s.due(T0, 10, { ...all, inBook: (a) => a !== '0xout' });
    // 0xold to cały nominał SOL w księdze (udział 1), 0xbig — 300 000 z 3,3 mln ETH (0xfresh też się liczy do rynku)
    expect(due).toEqual(['0xold', '0xbig']);
    expect(s.due(T0, 1, all)).toEqual(['0xout']);
    expect(s.due(T0, 0, all)).toEqual([]);
  });

  it('każdy rynek waży tyle samo: mała pozycja z dużym udziałem w małym rynku przed dużą pozycją w dużym rynku', () => {
    const s = shadow();
    s.setCoins(['BTC', 'ETH', 'NEAR']);
    s.onTrade(trade('ETH', 3000, T0 - MIN), () => true);
    s.onTrade(trade('NEAR', 2, T0 - MIN), () => true);
    s.onScan('0xethWhale', { assetPositions: [lp('ETH', 1000, 3000)] }, T0 - 20 * MIN); // 3 mln z 300 mln ETH: 1%
    s.onScan('0xethRest', { assetPositions: [lp('ETH', 99_000, 3000)] }, T0 - MIN);
    s.onScan('0xnear', { assetPositions: [lp('NEAR', 50_000, 2)] }, T0 - 20 * MIN); // 100 000 z 1 mln NEAR: 10%
    s.onScan('0xnearRest', { assetPositions: [lp('NEAR', 450_000, 2)] }, T0 - MIN);
    expect(s.due(T0, 2, all)).toEqual(['0xnear', '0xethWhale']);
  });

  it('pozycja sprzed ceny wejścia (stan v2): nominał po ostatniej cenie z taśmy, stary czas — na początek kolejki; v1 bez czasu też', () => {
    const v2 = { v: 2, pos: [['0xlegacy', { t: T0 - 6 * HOUR, s: { ETH: 10 } }], ['0xnew', { t: T0 - 5 * MIN, s: {} }]], hours: [], xyz: [], oi: null };
    const s = MarketShadow.fromJSON(v2, T0);
    s.setCoins(['BTC', 'ETH']);
    s.onScan('0xnew', { assetPositions: [lp('ETH', 1000, 3000)] }, T0 - 5 * MIN);
    // Bez ceny z taśmy nominał nieznany — konto czeka; z ceną — 6 h × √30 000 wyprzedza 5 min × √3 mln
    expect(s.due(T0, 5, all)).toEqual(['0xnew']);
    s.onTrade(trade('ETH', 3000, T0 - MIN), () => true);
    expect(s.due(T0, 5, all)).toEqual(['0xlegacy', '0xnew']);
    const v1 = MarketShadow.fromJSON({ v: 1, pos: [['0xv1', { ETH: 1 }]], hours: [], xyz: [], oi: null }, T0);
    v1.setCoins(['BTC', 'ETH']);
    v1.onTrade(trade('ETH', 3000, T0 - MIN), () => true);
    expect(v1.due(T0, 5, all)).toEqual(['0xv1']);
  });

  it('nieudany odczyt: konto poza kolejką przez minutę, potem wraca', () => {
    const s = shadow();
    s.onScan('0xa', { assetPositions: [lp('ETH', 1, 3000)] }, T0 - HOUR);
    s.markFailed('0xa', T0);
    expect(s.due(T0 + 30_000, 5, all)).toEqual([]);
    expect(s.due(T0 + MIN, 5, all)).toEqual(['0xa']);
  });
});

describe('kolejka rynków głównych: skaner', () => {
  it('scanAlt czyta konta z kolejki własnym klientem: pozycja rynku skanera i pomiar M0 uaktualnione, błąd do `failed`, licznik osobno od scansLastMin', async () => {
    const book = new AddressBook();
    book.recordTrade(['0xok', '0xbad'], 1e6, 0);
    const seen: string[] = [];
    const failed: string[] = [];
    const states: Record<string, unknown> = { '0xok': { assetPositions: [lp('BTC', 2, 90_000, 80_000), lp('ETH', 5, 3000)] } };
    const altFetch = async (_u: string, init?: RequestInit) => {
      const user = JSON.parse(String(init?.body)).user as string;
      return user in states ? new Response(JSON.stringify(states[user]), { status: 200 }) : new Response('', { status: 503 });
    };
    const mainFetch = async () => new Response('', { status: 503 });
    const scanner = new Scanner({
      coin: 'BTC',
      book,
      rest: new HlRest(new WeightLimiter(240), mainFetch as unknown as typeof fetch, () => 0, async () => {}),
      outDir: '/nie-używany',
      r2: null,
      now: () => 120_000,
      onScan: (addr) => seen.push(addr),
      alt: {
        rest: new HlRest(new WeightLimiter(120), altFetch as unknown as typeof fetch, () => 0, async () => {}),
        due: () => ['0xok', '0xbad'],
        failed: (addr) => failed.push(addr),
      },
    });
    expect(await scanner.scanAlt(10)).toBe(1);
    expect(seen).toEqual(['0xok']);
    expect(failed).toEqual(['0xbad']);
    expect(book.positionOf('0xok')).toMatchObject({ szi: 2, liqPx: 80_000 });
    expect(scanner.takeAltScans()).toBe(1);
    expect(scanner.takeAltScans()).toBe(0);
    // Tempo kolejki w status.json (odczyty w ostatniej minucie) — widać bez dziennika serwera
    const out = mkdtempSync(join(tmpdir(), 'hq-alt-'));
    const withStatus = new Scanner({
      coin: 'BTC',
      book,
      rest: new HlRest(new WeightLimiter(240), mainFetch as unknown as typeof fetch, () => 0, async () => {}),
      outDir: out,
      r2: null,
      now: () => 120_000,
      extraMaps: () => [],
      alt: { rest: new HlRest(new WeightLimiter(120), altFetch as unknown as typeof fetch, () => 0, async () => {}), due: () => ['0xok'], failed: () => {} },
    });
    withStatus.setCtx({ markPx: 90_000, oiBtc: 10, dayNtlVlm: 1e9 });
    await withStatus.scanAlt(10);
    expect(await withStatus.publish()).toBe(true);
    expect(JSON.parse(readFileSync(join(out, 'status.json'), 'utf8')).altScansLastMin).toBe(1);
    expect(await new Scanner({ coin: 'BTC', book, rest: new HlRest(new WeightLimiter(240)), outDir: '/x', r2: null }).scanAlt(10)).toBe(0);
  });
});

describe('kolejka rynków głównych: symulacja (rozkład wielkości pozycji z modelu budżetu, skala 1/5)', () => {
  it('przy 60 odczytach/min mapa przechodzi progi M1 po godzinie, potem pokrycie ≈ pełne, mediana wieku ok. 10–13 min', () => {
    const SCALE = 5;
    const READS = 60 / SCALE;
    const world = simWorld(loadPositionsFixture(), SCALE, 7);
    const PX = 3000;
    const sz = new Map(world.map((w, i) => [w.a, (i % 2 ? 1 : -1) * (w.ntl / PX)]));
    const liq = new Map(world.map((w) => [w.a, w.dist === Infinity ? null : sz.get(w.a)! > 0 ? PX * (1 - w.dist) : PX * (1 + w.dist)]));
    const total = world.reduce((s, w) => s + Math.abs(sz.get(w.a)!), 0);
    // Najgorszy przypadek: wszystkie konta ze stanu sprzed ceny wejścia (v2: sama wielkość bez znaku), odczyty sprzed
    // 6–24 h; pokrycie po nadrobieniu ≈ 42% (jak M0)
    let seed = 11;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const v2 = { v: 2, pos: world.map((w) => [w.a, { t: T0 - 6 * HOUR - rand() * 18 * HOUR, s: { ETH: Math.abs(sz.get(w.a)!) } }]), hours: [], xyz: [], oi: { at: T0, byCoin: { ETH: total / 0.84 } } };
    const s = MarketShadow.fromJSON(v2, T0);
    s.setCoins(['BTC', 'ETH']);
    const o = { inBook: () => true, addresses: world.length };
    const at: Record<number, { share: number; ageMin: number; ok: boolean }> = {};
    for (let m = 0; m <= 8 * 60; m++) {
      const now = T0 + m * MIN;
      s.onTrade(trade('ETH', PX, now - 1000), () => true);
      if (m % 60 === 0) s.setOi({ ETH: total / 0.84 }, now);
      for (const a of s.due(now, READS, { inBook: () => true, exclude: 'BTC' })) {
        s.onScan(a, { assetPositions: [lp('ETH', sz.get(a)!, PX, liq.get(a)!)] }, now);
      }
      if (m % 60 === 0) {
        const map = s.liqMap('ETH', now, o)!;
        at[m / 60] = { share: map?.coverage.share ?? 0, ageMin: map?.ageMin.ntlP50 ?? Infinity, ok: !!map && publishableMap(map) };
      }
    }
    // Przebieg (ziarno 7): 1 h 37,6% / 20 min, 2 h 39,3% / 16, 4 h 40,8% / 13, 8 h 41,7% / 10 — bez pomocy kolejki BTC
    expect(at[1].share).toBeGreaterThanOrEqual(M1_MIN_SHARE);
    expect(at[1].ok).toBe(true);
    for (const h of [4, 6, 8]) {
      expect(at[h].share, `${h} h`).toBeGreaterThan(0.4);
      expect(at[h].ageMin, `${h} h`).toBeLessThan(M1_MAX_AGE_MIN / 2);
      expect(at[h].ok).toBe(true);
    }
  });
});
