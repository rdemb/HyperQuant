import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AddressBook } from '../addressBook.ts';
import { loadConfig } from '../config.ts';
import { HlRest } from '../hl.ts';
import { buildLiqMap } from '../../../src/utils/liqMap.ts';
import { MarketShadow, OI_MAX_AGE_MS, XYZ_DEX, XYZ_METHOD } from '../marketShadow.ts';
import { parseCoinPosition } from '../positions.ts';
import { WeightLimiter } from '../rateLimiter.ts';
import { Scanner } from '../scanner.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 10, 29, 9, 0, 0);
const lp = (coin: string, szi: number, entryPx: number, liq: number | null = null) => ({ position: { coin, szi: String(szi), entryPx: String(entryPx), liquidationPx: liq === null ? null : String(liq) } });
const trade = (coin: string, users: [string, string], px: number, sz: number, time: number) => ({ coin, users, px: String(px), sz: String(sz), time, side: 'B' });

function shadow() {
  const s = new MarketShadow();
  s.setCoins(['BTC', 'ETH', 'xyz:GOLD', 'xyz:SP500', 'xyz:NVDA']);
  return s;
}

describe('M2-0: pomiar pozycji HIP-3 giełdy xyz', () => {
  it('odczyt z dex: tylko rynki xyz; konto bez pozycji też liczy się jako odczytane; pokrycie, wiek i pozycje jak w M1', () => {
    const s = shadow();
    s.setXyzOi({ 'xyz:GOLD': 100, 'xyz:SP500': 50, 'xyz:NVDA': 0, 'xyz:MU': 10 }, T0);
    s.onXyzScan('0xa', { assetPositions: [lp('xyz:GOLD', 30, 3600, 2000), lp('BTC', 1, 90_000)] }, T0 - 10 * MIN);
    s.onXyzScan('0xb', { assetPositions: [lp('xyz:GOLD', -10, 3700, 5000), lp('xyz:SP500', 5, 7300)] }, T0 - 2 * MIN);
    s.onXyzScan('0xc', { assetPositions: [] }, T0 - MIN);
    s.onXyzScan('0xd', { zly: true }, T0);
    const p = s.xyzProbe(T0)!;
    expect(p).toMatchObject({ read: 3, withPositions: 2 });
    // xyz:GOLD: (30 + 10) / (2 × 100) = 20%; mediana ważona nominałem: 0xa (108 000 USD, 10 min) przeważa 0xb (37 000 USD)
    expect(p.markets['xyz:GOLD']).toEqual({ coverage: 0.2, ageNtlP50Min: 10, positions: 2 });
    expect(p.markets['xyz:SP500']).toEqual({ coverage: 0.05, ageNtlP50Min: 2, positions: 1 });
    // Rynek spoza rejestru i rynek bez OI nie trafiają do podsumowania
    expect(Object.keys(p.markets).sort()).toEqual(['xyz:GOLD', 'xyz:SP500']);
    expect(new MarketShadow().xyzProbe(T0)).toBeNull();
  });

  it('kolejka: najpierw nieodczytane konta z największym obrotem na taśmach xyz; świeżo czytane czekają; pozycje odświeżane', () => {
    const s = shadow();
    s.onTrade(trade('xyz:GOLD', ['0xbig', '0xsmall'], 3600, 100, T0 - HOUR), () => true); // 360 000 USD obu stron
    s.onTrade(trade('xyz:SP500', ['0xbig', '0xmid'], 7300, 20, T0 - HOUR), () => true);
    s.onTrade(trade('BTC', ['0xbtc', '0xbtc2'], 90_000, 10, T0 - HOUR), () => true); // giełda główna — nie kandydat
    expect(s.xyzDue(T0, 10)).toEqual(['0xbig', '0xsmall', '0xmid']);
    s.onXyzScan('0xbig', { assetPositions: [lp('xyz:GOLD', 50, 3600)] }, T0 - MIN);
    expect(s.xyzDue(T0, 10)).toEqual(['0xsmall', '0xmid']);
    // Po godzinie konto z pozycją (cały nominał GOLD) wraca przed konta bez pozycji odczytane równie dawno
    s.onXyzScan('0xsmall', { assetPositions: [] }, T0 - MIN);
    s.onXyzScan('0xmid', { assetPositions: [] }, T0 - MIN);
    expect(s.xyzDue(T0 + HOUR, 1)).toEqual(['0xbig']);
    s.markXyzFailed('0xbig', T0 + HOUR);
    expect(s.xyzDue(T0 + HOUR + 30_000, 3)).not.toContain('0xbig');
  });

  it('stan sprzed v2.8.15 (bez obrotu) — kandydaci z kont widzianych na taśmach xyz: najświeżej widziane pierwsze, po kontach z obrotem', () => {
    const before = shadow();
    before.onTrade(trade('xyz:GOLD', ['0xold', '0xold2'], 3600, 1, T0 - 3 * 24 * HOUR), () => true);
    before.onTrade(trade('xyz:GOLD', ['0xrecent', '0xrecent2'], 3600, 1, T0 - HOUR), () => true);
    const { xflow: _, ...legacy } = JSON.parse(JSON.stringify(before.toJSON())) as Record<string, unknown>;
    const s = MarketShadow.fromJSON(legacy, T0);
    s.setCoins(['BTC', 'ETH', 'xyz:GOLD', 'xyz:SP500', 'xyz:NVDA']);
    expect(s.xyzDue(T0, 3)).toEqual(['0xrecent', '0xrecent2', '0xold']);
    // Nowa transakcja po restarcie (obrót) wyprzedza konta znane tylko z pomiaru M0
    s.onTrade(trade('xyz:SP500', ['0xnew', '0xnew2'], 7300, 1, T0), () => true);
    expect(s.xyzDue(T0, 2)).toEqual(['0xnew', '0xnew2']);
  });

  it('obrót na taśmach xyz przetrwa restart: kolejka dalej od największych nieodczytanych kont, nie od widzianych najświeżej', () => {
    const before = shadow();
    // Duży obrót dwa dni temu, mały godzinę temu: po restarcie duży (wygaszony ×¼) nadal wyprzedza mały
    before.onTrade(trade('xyz:SP500', ['0xwhale', '0xwhale2'], 7300, 1000, T0 - 2 * 24 * HOUR), () => true);
    before.onTrade(trade('xyz:GOLD', ['0xfresh', '0xfresh2'], 3600, 1, T0 - HOUR), () => true);
    const json = JSON.parse(JSON.stringify(before.toJSON()));
    expect(json.xflow).toContainEqual(['0xwhale', [7_300_000, T0 - 2 * 24 * HOUR]]);
    const s = MarketShadow.fromJSON(json, T0);
    s.setCoins(['BTC', 'ETH', 'xyz:GOLD', 'xyz:SP500', 'xyz:NVDA']);
    expect(s.xyzDue(T0, 4)).toEqual(['0xwhale', '0xwhale2', '0xfresh', '0xfresh2']);
    // Kandydaci: obrót, pozycje i konta widziane na taśmach xyz (wspólna pula kolejki)
    s.onXyzScan('0xpos', { assetPositions: [lp('xyz:GOLD', 1, 3600)] }, T0);
    s.setXyzOi({ 'xyz:GOLD': 100 }, T0);
    expect(s.xyzProbe(T0)?.candidates).toBe(5);
    // Zły wpis obrotu pomijany; obrót starszy niż 7 dni wypada
    const bad = MarketShadow.fromJSON({ ...json, xflow: [['0xa', [-1, T0]], ['0xb', 'x'], ['0xc', [5, T0 - 8 * 24 * HOUR]]] }, T0);
    expect(bad.toJSON().xflow).toEqual([]);
  });

  it('status: pole xyzProbe dopiero po odczytach; stan (pozycje, odczyty, OI) przetrwa zapis i odczyt', () => {
    const s = shadow();
    expect(s.status(T0, { inBook: () => true })).not.toHaveProperty('xyzProbe');
    s.setXyzOi({ 'xyz:GOLD': 100 }, T0);
    s.onXyzScan('0xa', { assetPositions: [lp('xyz:GOLD', 30, 3600, 2000)] }, T0 - 5 * MIN);
    const st = s.status(T0, { inBook: () => true });
    expect(st.xyzProbe).toMatchObject({ read: 1, withPositions: 1, markets: { 'xyz:GOLD': { coverage: 0.15, positions: 1 } } });
    const back = MarketShadow.fromJSON(JSON.parse(JSON.stringify(s.toJSON())), T0);
    back.setCoins(['BTC', 'ETH', 'xyz:GOLD', 'xyz:SP500', 'xyz:NVDA']);
    expect(back.xyzProbe(T0)).toEqual(s.xyzProbe(T0));
    // Odczyty starsze niż 7 dni wypadają
    expect(MarketShadow.fromJSON(JSON.parse(JSON.stringify(s.toJSON())), T0 + 8 * 24 * HOUR).xyzProbe(T0 + 8 * 24 * HOUR)).toBeNull();
  });

  it('budżet: domyślnie wyłączony; jawny bierze z puli kolejki rynków głównych, limit 800 pilnowany', () => {
    const base = { HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o' };
    const cfg = (env: Record<string, string>) => {
      const r = loadConfig({ ...base, ...env });
      return r.ok ? [r.config.altWeightPerMin, r.config.xyzWeightPerMin] : r.errors.join(' ');
    };
    expect(cfg({})).toEqual([120, 0]);
    // Jak na serwerze: 240 + 120 + 120 + 200 = 680; 40 na pomiar HIP-3 → kolejce rynków głównych zostaje 80
    const vps = { HQ_LIQ_WEIGHT_PER_MIN: '120', HQ_WHALE_TOP: '150', HQ_WHALE_WEIGHT_PER_MIN: '200' };
    expect(cfg(vps)).toEqual([120, 0]);
    expect(cfg({ ...vps, HQ_XYZ_WEIGHT_PER_MIN: '40' })).toEqual([80, 40]);
    expect(cfg({ ...vps, HQ_ALT_WEIGHT_PER_MIN: '120', HQ_XYZ_WEIGHT_PER_MIN: '40' })).toMatch(/HQ_XYZ_WEIGHT_PER_MIN: razem z pozostałymi budżetami najwyżej 800 wag\/min \(zostaje 0\)/);
    expect(cfg({ HQ_MARKETS_SHADOW: '0', HQ_XYZ_WEIGHT_PER_MIN: '40' })).toEqual([0, 0]);
  });

  it('skaner: odczyt z dex xyz własnym klientem, wynik tylko do pomiaru, błąd do `failed`, tempo w status.json', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      return body.user === '0xbad' ? new Response('', { status: 503 }) : new Response(JSON.stringify({ assetPositions: [lp('xyz:GOLD', 1, 3600)] }), { status: 200 });
    };
    const got: string[] = [];
    const failed: string[] = [];
    const book = new AddressBook();
    const out = mkdtempSync(join(tmpdir(), 'hq-xyz-'));
    const scanner = new Scanner({
      coin: 'BTC',
      book,
      rest: new HlRest(new WeightLimiter(240), (async () => new Response('', { status: 503 })) as unknown as typeof fetch, () => 0, async () => {}),
      outDir: out,
      r2: null,
      now: () => 120_000,
      extraMaps: () => [],
      xyz: {
        dex: XYZ_DEX,
        rest: new HlRest(new WeightLimiter(40), fetchFn as unknown as typeof fetch, () => 0, async () => {}),
        due: () => ['0xok', '0xbad'],
        onState: (addr) => got.push(addr),
        failed: (addr) => failed.push(addr),
      },
    });
    expect(await scanner.scanXyz(10)).toBe(1);
    expect(bodies.map((b) => [b.type, b.user, b.dex])).toEqual([['clearinghouseState', '0xok', 'xyz'], ['clearinghouseState', '0xbad', 'xyz']]);
    expect(got).toEqual(['0xok']);
    expect(failed).toEqual(['0xbad']);
    expect(book.size).toBe(0);
    scanner.setCtx({ markPx: 90_000, oiBtc: 10, dayNtlVlm: 1e9 });
    expect(await scanner.publish()).toBe(true);
    expect(JSON.parse(readFileSync(join(out, 'status.json'), 'utf8')).xyzScansLastMin).toBe(1);
  });
});

describe('M2-1: mapy likwidacji rynków HIP-3 giełdy xyz', () => {
  const none = { share: null, ageMin: null, positions: 0 };
  /** `n` kont odczytanych kolejką xyz z pozycją w `coin` (naprzemiennie long 2 i short 3 wokół 3600), co sekundę starsze */
  function scanXyz(s: MarketShadow, coin: string, n: number, ageMs = 0) {
    const states = Array.from({ length: n }, (_, i) => ({ assetPositions: [lp(coin, i % 2 ? 2 : -3, 3600, i % 2 ? 3200 - i : 4000 + i)] }));
    states.forEach((st, i) => s.onXyzScan(`${coin}-${i}`, st, T0 - ageMs - i * 1000));
    return states;
  }
  // Konta z kolejki xyz zwykle są spoza księgi skanera BTC: mapa HIP-3 nie filtruje po księdze
  const opts = { inBook: () => false, addresses: 1000, exclude: 'BTC' };

  it('ta sama mapa co droga BTC z odczytów dex xyz (bez filtra księgi); progi M1; diagnoza pod symbolem z dwukropkiem', () => {
    const s = shadow();
    s.setXyzOi({ 'xyz:GOLD': 100, 'xyz:SP500': 1000, 'xyz:NVDA': 100, 'xyz:MU': 100 }, T0);
    const gold = scanXyz(s, 'xyz:GOLD', 60); // pokrycie (30 × 2 + 30 × 3) / (2 × 100) = 75%
    scanXyz(s, 'xyz:SP500', 60); // 150 / 2000 = 7,5%
    scanXyz(s, 'xyz:NVDA', 60, 40 * MIN); // odczyty sprzed 40 min
    s.onTrade(trade('xyz:GOLD', ['x', 'y'], 3605, 1, T0 - 9000), () => true);
    s.onTrade(trade('xyz:GOLD', ['x', 'y'], 3610, 1, T0 - 2000), () => true);
    for (const c of ['xyz:SP500', 'xyz:NVDA', 'xyz:MU']) s.onTrade(trade(c, ['x', 'y'], 3600, 1, T0 - MIN), () => true);
    const ref = buildLiqMap(gold.map((st, i) => parseCoinPosition(st, 'xyz:GOLD', T0 - i * 1000)).filter((p) => p !== null), {
      coin: 'xyz:GOLD',
      markPx: 3610,
      oiBtc: 100,
      asOf: T0,
      addresses: 180, // konta odczytane kolejką xyz
      ctxAt: T0 - 2000,
    });
    expect(s.maps(T0, opts)).toEqual([['xyz:GOLD', { ...ref, method: XYZ_METHOD }]]);
    // xyz:MU spoza rejestru rynków nie dostaje ani mapy, ani diagnozy
    expect(s.lastMapDiag).toEqual({
      ETH: { why: 'price', ...none },
      'xyz:GOLD': { why: null, share: 0.75, ageMin: expect.any(Number), positions: 60 },
      'xyz:SP500': { why: 'coverage', share: 0.075, ageMin: expect.any(Number), positions: 60 },
      'xyz:NVDA': { why: 'age', share: 0.75, ageMin: expect.any(Number), positions: 60 },
    });
  });

  it('bez odczytów kolejki xyz — bez rynków HIP-3; bez transakcji w 5 min — price; za mało pozycji — positions; OI starszy niż 3 h — bez rynków', () => {
    const s = shadow();
    s.setXyzOi({ 'xyz:GOLD': 100 }, T0);
    expect(s.maps(T0, opts)).toEqual([]);
    expect(Object.keys(s.lastMapDiag)).toEqual(['ETH']);
    scanXyz(s, 'xyz:GOLD', 49);
    expect(s.maps(T0, opts)).toEqual([]);
    expect(s.lastMapDiag['xyz:GOLD']).toEqual({ why: 'price', ...none });
    s.onTrade(trade('xyz:GOLD', ['x', 'y'], 3610, 1, T0 - 2000), () => true);
    expect(s.maps(T0, opts)).toEqual([]);
    expect(s.lastMapDiag['xyz:GOLD']).toMatchObject({ why: 'positions', positions: 49 });
    expect(s.maps(T0 + OI_MAX_AGE_MS + 1, opts)).toEqual([]);
    expect(s.lastMapDiag).not.toHaveProperty('xyz:GOLD');
  });
});
