import { mkdtempSync, readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.ts';
import { putObject } from '../r2.ts';
import { HlRest, HlStream, HlTradesStream } from '../hl.ts';
import { WeightLimiter } from '../rateLimiter.ts';
import { AddressBook } from '../addressBook.ts';
import { Scanner, type ScannerDeps } from '../scanner.ts';
import { MarketShadow } from '../marketShadow.ts';
import { buildLiqMap } from '../../../src/utils/liqMap.ts';
import { LiqConfirmer } from '../liqDetect.ts';
import { isLiqMap } from '../../../src/utils/liqMap.ts';
import { isLiqTape } from '../../../src/utils/liqTape.ts';
import { isCohortFlow } from '../../../src/utils/cohorts.ts';
import { CohortEngine } from '../cohortEngine.ts';

const R2 = { R2_ACCOUNT_ID: 'acc', R2_BUCKET: 'bkt', R2_ACCESS_KEY_ID: 'kid', R2_SECRET_ACCESS_KEY: 'sec' };

describe('loadConfig — wyłącznie zmienne środowiskowe', () => {
  it('wymaga katalogów stanu i wyjścia; wartości domyślne dla reszty', () => {
    expect(loadConfig({}).ok).toBe(false);
    const r = loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o' });
    expect(r.ok && r.config).toMatchObject({ coin: 'BTC', weightPerMin: 240, publishEveryS: 60, maxAddresses: 50000, seedTop: 5000, seedMinUsd: 100000, r2: null });
    expect(loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', HQ_SEED_TOP: '0' }).ok).toBe(true);
    expect(loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', HQ_SEED_TOP: '99999' }).ok).toBe(false);
  });

  it('przekaźnik ogona: adres https i token (≥ 32 znaki) razem albo wcale; wymaga rejestratora historii', () => {
    const base = { HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', HQ_HISTORY_MARKETS: 'BTC' };
    const token = 'x'.repeat(32);
    const off = loadConfig(base);
    expect(off.ok && off.config.live).toBeNull();
    const on = loadConfig({ ...base, HQ_LIVE_URL: 'https://hq-live.example.workers.dev/', HQ_LIVE_TOKEN: token });
    expect(on.ok && on.config.live).toEqual({ url: 'https://hq-live.example.workers.dev', token, everyS: 5 });
    const every = loadConfig({ ...base, HQ_LIVE_URL: 'https://hq-live.example.workers.dev', HQ_LIVE_TOKEN: token, HQ_LIVE_EVERY_S: '10' });
    expect(every.ok && every.config.live?.everyS).toBe(10);
    // Częściej niż co 3 s — bez zapasu w darmowym dobowym limicie żądań Cloudflare (wspólnym z serwerem powiadomień)
    expect(loadConfig({ ...base, HQ_LIVE_URL: 'https://hq-live.example.workers.dev', HQ_LIVE_TOKEN: token, HQ_LIVE_EVERY_S: '2' }).ok).toBe(false);
    expect(loadConfig({ ...base, HQ_LIVE_URL: 'https://hq-live.example.workers.dev' }).ok).toBe(false);
    expect(loadConfig({ ...base, HQ_LIVE_URL: 'http://hq-live.example.workers.dev', HQ_LIVE_TOKEN: token }).ok).toBe(false);
    expect(loadConfig({ ...base, HQ_LIVE_URL: 'https://hq-live.example.workers.dev', HQ_LIVE_TOKEN: 'krótki' }).ok).toBe(false);
    expect(loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', HQ_LIVE_URL: 'https://hq-live.example.workers.dev', HQ_LIVE_TOKEN: token }).ok).toBe(false);
  });

  it('R2 tylko komplet czterech zmiennych; budżet i okres w bezpiecznym zakresie', () => {
    expect(loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', R2_BUCKET: 'b' }).ok).toBe(false);
    const ok = loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', ...R2 });
    expect(ok.ok && ok.config.r2).toEqual({ accountId: 'acc', bucket: 'bkt', accessKeyId: 'kid', secretAccessKey: 'sec' });
    expect(loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', HQ_WEIGHT_PER_MIN: '900' }).ok).toBe(false);
    expect(loadConfig({ HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o', HQ_PUBLISH_EVERY_S: '5' }).ok).toBe(false);
  });

  it('publikacja przez git: zdalne repo SSH wymaga klucza; okres ≥ 60 s; repo lokalne bez klucza', () => {
    const base = { HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o' };
    expect(loadConfig({ ...base, HQ_GIT_REMOTE: 'git@github.com:x/y.git' }).ok).toBe(false);
    const ok = loadConfig({ ...base, HQ_GIT_REMOTE: 'git@github.com:x/y.git', HQ_GIT_SSH_KEY: '/k' });
    expect(ok.ok && ok.config.git).toEqual({ remote: 'git@github.com:x/y.git', sshKey: '/k', everyS: 120 });
    expect(loadConfig({ ...base, HQ_GIT_REMOTE: '/tmp/bare', HQ_GIT_EVERY_S: '30' }).ok).toBe(false);
    const r = loadConfig(base);
    expect(r.ok && r.config.git).toBeNull();
  });

  it('rejestrator historii i warstwa wielorybów domyślnie wyłączone; łączny budżet wag najwyżej 800/min', () => {
    const base = { HQ_STATE_DIR: '/s', HQ_OUT_DIR: '/o' };
    const off = loadConfig(base);
    expect(off.ok && [off.config.history, off.config.whales]).toEqual([null, null]);
    const on = loadConfig({ ...base, HQ_HISTORY_MARKETS: 'BTC, ETH,SOL,HYPE', HQ_WHALE_TOP: '150' });
    expect(on.ok && [on.config.history, on.config.whales]).toEqual([
      { markets: ['BTC', 'ETH', 'SOL', 'HYPE'], keepDays: 7 },
      { top: 150, weightPerMin: 200 },
    ]);
    expect(loadConfig({ ...base, HQ_HISTORY_MARKETS: 'BTC,btc' }).ok).toBe(false);
    expect(loadConfig({ ...base, HQ_HISTORY_MARKETS: 'BTC,BTC' }).ok).toBe(false);
    expect(loadConfig({ ...base, HQ_HISTORY_DAYS: '60' }).ok).toBe(false);
    expect(loadConfig({ ...base, HQ_WEIGHT_PER_MIN: '600', HQ_WHALE_TOP: '10', HQ_WHALE_WEIGHT_PER_MIN: '300' }).ok).toBe(false);
  });
});

describe('putObject — zapis do R2', () => {
  it('PUT na <konto>.r2.cloudflarestorage.com/<bucket>/<klucz> z podpisem, hashem treści i Cache-Control', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 200 }));
    const ok = await putObject(
      { accountId: 'acc', bucket: 'bkt', accessKeyId: 'kid', secretAccessKey: 'sec' },
      'liq-map/BTC.json',
      '{"a":1}',
      { contentType: 'application/json', cacheControl: 'public, max-age=30', now: Date.UTC(2026, 9, 22), fetchFn }
    );
    expect(ok).toBe(true);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://acc.r2.cloudflarestorage.com/bkt/liq-map/BTC.json');
    const h = init.headers as Record<string, string>;
    expect(init.method).toBe('PUT');
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=kid\/20261022\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(h['x-amz-content-sha256']).toBe('015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862');
    expect(h['cache-control']).toBe('public, max-age=30');
  });

  it('odpowiedź inna niż 2xx albo błąd sieci → false', async () => {
    const cfg = { accountId: 'a', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' };
    expect(await putObject(cfg, 'k', 'x', { fetchFn: vi.fn(async () => new Response(null, { status: 403 })) })).toBe(false);
    expect(await putObject(cfg, 'k', 'x', { fetchFn: vi.fn(async () => Promise.reject(new Error('net'))) })).toBe(false);
  });
});

describe('HlRest — zapytania info z budżetem', () => {
  it('200 → JSON; 429 → null i kara w limiterze', async () => {
    const limiter = new WeightLimiter(240);
    const ok = new HlRest(limiter, vi.fn(async () => new Response('{"x":1}', { status: 200 })), () => 0, async () => {});
    expect(await ok.info({ type: 'clearinghouseState', user: '0x1' }, 2)).toEqual({ x: 1 });
    const busy = new HlRest(limiter, vi.fn(async () => new Response('', { status: 429 })), () => 1000, async () => {});
    expect(await busy.info({ type: 'clearinghouseState', user: '0x1' }, 2)).toBeNull();
    expect(limiter.perMinAt(2000)).toBe(120);
    expect(limiter.reserve(2, 2000)).toBeGreaterThanOrEqual(29_000);
  });
});

describe('Scanner — cykl skanu i publikacji', () => {
  function setup(r2 = false, nowFn: () => number = () => 120_000, fail = false, extra: Partial<ScannerDeps> = {}) {
    const failing = { calls: 0 };
    const out = mkdtempSync(join(tmpdir(), 'hq-'));
    const book = new AddressBook();
    book.recordTrade(['0xaaa', '0xbbb'], 1e6, 0);
    const states: Record<string, unknown> = {
      '0xaaa': { assetPositions: [{ position: { coin: 'BTC', szi: '10', entryPx: '83000', liquidationPx: '75000' } }] },
      '0xbbb': { assetPositions: [{ position: { coin: 'BTC', szi: '-4', entryPx: '83000', liquidationPx: '90000' } }] },
    };
    const calls: string[] = [];
    const fills: Record<string, unknown[]> = {};
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.includes('r2.cloudflarestorage.com')) return new Response(null, { status: 200 });
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (fail) {
        failing.calls++;
        return new Response('', { status: 503 });
      }
      if (body.type === 'userFillsByTime') return new Response(JSON.stringify(fills[body.user] ?? []), { status: 200 });
      return new Response(JSON.stringify(states[body.user]), { status: 200 });
    });
    const scanner = new Scanner({
      coin: 'BTC',
      book,
      rest: new HlRest(new WeightLimiter(240), fetchFn as unknown as typeof fetch, () => 0, async () => {}),
      outDir: out,
      r2: r2 ? { accountId: 'a', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' } : null,
      fetchFn: fetchFn as unknown as typeof fetch,
      now: nowFn,
      ...extra,
    });
    scanner.setCtx({ markPx: 83000, oiBtc: 20, dayNtlVlm: 2e9 });
    return { scanner, out, calls, failing, states, fills, book, bodies };
  }

  it('skanuje adresy z taśmy i zapisuje mapę oraz status bez adresów', async () => {
    const { scanner, out } = setup();
    expect(await scanner.scanDue(10)).toBe(2);
    expect(await scanner.publish()).toBe(true);
    const map = JSON.parse(readFileSync(join(out, 'liq-map', 'BTC.json'), 'utf8'));
    expect(isLiqMap(map)).toBe(true);
    expect(map.coverage.share).toBeCloseTo(14 / 40, 12);
    expect(map.longs[0].px).toBe(75000);
    const statusTxt = readFileSync(join(out, 'status.json'), 'utf8');
    expect(statusTxt).not.toMatch(/0x/);
    expect(JSON.parse(statusTxt)).toMatchObject({ coin: 'BTC', addresses: 2, positions: 2, seeded: 0 });
    // Bez silnika kohort status bez pola pomiaru (stary kształt)
    expect(JSON.parse(statusTxt)).not.toHaveProperty('whalePrivacy');
  });

  it('status.json: pomiar M0 (`markets`, `xyz`) z tych samych odczytów pozycji, stare pola bez zmian, bez adresów', async () => {
    const shadow = new MarketShadow();
    shadow.setCoins(['BTC', 'ETH', 'xyz:NVDA']);
    shadow.setOi({ ETH: 100 }, 120_000);
    const { scanner, out, states, book, calls } = setup(false, () => 120_000, false, {
      onScan: (a, st, t) => shadow.onScan(a, st, t),
      extraStatus: (asOf, coverage) => shadow.status(asOf, { inBook: (a) => book.has(a), btc: { coin: 'BTC', coverage } }),
    });
    states['0xaaa'] = {
      assetPositions: [
        { position: { coin: 'BTC', szi: '10', entryPx: '83000', liquidationPx: '75000' } },
        { position: { coin: 'ETH', szi: '-20', entryPx: '3000', liquidationPx: '3500' } },
      ],
    };
    shadow.onTrade({ coin: 'xyz:NVDA', side: 'B', px: '10', sz: '1', time: 100_000, users: ['0xaaa', '0xddd'] }, (a) => book.has(a));
    expect(await scanner.scanDue(10)).toBe(2);
    const reads = calls.length;
    expect(await scanner.publish()).toBe(true);
    expect(calls.length).toBe(reads); // publikacja bez zapytań
    const txt = readFileSync(join(out, 'status.json'), 'utf8');
    expect(txt).not.toMatch(/0x/);
    const status = JSON.parse(txt);
    expect(status).toMatchObject({ coin: 'BTC', addresses: 2, positions: 2 });
    expect(status.coverage).toBeCloseTo(14 / 40, 12);
    expect(status.markets).toEqual({
      // Odczyt i publikacja w tej samej chwili zegara testu: wiek 0 min; HIP-3 bez odczytu pozycji — null
      BTC: { coverage: 0.35, unseenShare: null, ageP50Min: 0 },
      ETH: { coverage: 0.1, unseenShare: null, ageP50Min: 0 },
      'xyz:NVDA': { coverage: null, unseenShare: 0.5, ageP50Min: null },
    });
    expect(status.xyz).toEqual({ accounts: 2, inBook: 1, unseenShare: 0.5, share: 1 });
  });

  it('mapy innych rynków (M1, HIP-3 M2-1): pliki liq-map/<rynek>.json (xyz:GOLD → xyz-GOLD.json) i lista w status.liqMaps; bez rynku skanera i symboli spoza wzorca', async () => {
    const eth = buildLiqMap([{ szi: 2, entryPx: 3000, liqPx: 2700, scannedAt: 100_000 }], { coin: 'ETH', markPx: 3000, oiBtc: 10, asOf: 120_000, addresses: 2 });
    const gold = buildLiqMap([{ szi: 2, entryPx: 4000, liqPx: 3600, scannedAt: 100_000 }], { coin: 'xyz:GOLD', markPx: 4000, oiBtc: 10, asOf: 120_000, addresses: 2 });
    const { scanner, out } = setup(false, () => 120_000, false, {
      extraMaps: () => [
        ['ETH', eth],
        ['BTC', eth],
        ['../x', eth],
        ['xyz:GOLD', gold],
        ['xyz:../x', gold],
      ],
      extraMapsWhy: () => ({ ETH: { why: null }, SOL: { why: 'coverage', share: 0.2 } }),
    });
    await scanner.scanDue(10);
    expect(await scanner.publish()).toBe(true);
    expect(JSON.parse(readFileSync(join(out, 'liq-map/ETH.json'), 'utf8'))).toEqual(eth);
    expect(JSON.parse(readFileSync(join(out, 'liq-map/BTC.json'), 'utf8')).coin).toBe('BTC'); // mapa skanera nienadpisana
    expect(JSON.parse(readFileSync(join(out, 'liq-map/xyz-GOLD.json'), 'utf8'))).toEqual(gold);
    expect(readdirSync(out)).not.toContain('x.json');
    expect(readdirSync(join(out, 'liq-map')).sort()).toEqual(['BTC.json', 'ETH.json', 'xyz-GOLD.json']);
    expect(JSON.parse(readFileSync(join(out, 'status.json'), 'utf8')).liqMaps).toEqual(['ETH', 'xyz:GOLD']);
    expect(JSON.parse(readFileSync(join(out, 'status.json'), 'utf8')).liqMapWhy).toEqual({ ETH: { why: null }, SOL: { why: 'coverage', share: 0.2 } });
  });

  it('hak onMaps (historia map): mapa rynku skanera i mapy M1 z tej samej publikacji; błąd haka nie wstrzymuje publikacji', async () => {
    const eth = buildLiqMap([{ szi: 2, entryPx: 3000, liqPx: 2700, scannedAt: 100_000 }], { coin: 'ETH', markPx: 3000, oiBtc: 10, asOf: 120_000, addresses: 2 });
    const got: string[][] = [];
    const { scanner, out } = setup(false, () => 120_000, false, { extraMaps: () => [['ETH', eth]], onMaps: (maps) => got.push(maps.map((m) => m.coin)) });
    await scanner.scanDue(10);
    expect(await scanner.publish()).toBe(true);
    expect(got).toEqual([['BTC', 'ETH']]);
    const broken = setup(false, () => 120_000, false, {
      onMaps: () => {
        throw new Error('awaria');
      },
    });
    await broken.scanner.scanDue(10);
    expect(await broken.scanner.publish()).toBe(true);
    expect(JSON.parse(readFileSync(join(broken.out, 'status.json'), 'utf8')).coin).toBe('BTC');
    expect(JSON.parse(readFileSync(join(out, 'liq-map/ETH.json'), 'utf8'))).toEqual(eth);
  });

  it('błąd map innych rynków nie wstrzymuje publikacji; bez haka status bez pola liqMaps', async () => {
    const broken = setup(false, () => 120_000, false, {
      extraMaps: () => {
        throw new Error('awaria');
      },
    });
    await broken.scanner.scanDue(10);
    expect(await broken.scanner.publish()).toBe(true);
    expect(JSON.parse(readFileSync(join(broken.out, 'status.json'), 'utf8')).liqMaps).toEqual([]);
    const plain = setup();
    await plain.scanner.scanDue(10);
    await plain.scanner.publish();
    expect(JSON.parse(readFileSync(join(plain.out, 'status.json'), 'utf8'))).not.toHaveProperty('liqMaps');
  });

  it('status.json: kolejka kont po transakcji bez odczytu (`dirty`: liczba, czekanie p50 i p90 w min)', async () => {
    let now = 120_000;
    const { scanner, out, book } = setup(false, () => now);
    await scanner.scanDue(10);
    book.recordTrade(['0xaaa', '0xccc'], 5000, 150_000);
    now = 240_000;
    expect(await scanner.publish()).toBe(true);
    const status = JSON.parse(readFileSync(join(out, 'status.json'), 'utf8'));
    expect(status.dirty).toEqual({ n: 2, waitP50Min: 1.5, waitP90Min: 1.5 });
  });

  // Prawa plików nie mają znaczenia na Windows (chmod zmienia tam tylko „tylko do odczytu”)
  it.skipIf(process.platform === 'win32')('pliki publikacji 0640: strażnik (osobny użytkownik w grupie usługi) czyta status.json', async () => {
    const { scanner, out } = setup();
    await scanner.scanDue(10);
    expect(await scanner.publish()).toBe(true);
    expect(statSync(join(out, 'status.json')).mode & 0o777).toBe(0o640);
  });

  it('kontekst rynku starszy niż 5 min: brak publikacji (stara cena nie udaje aktualnej)', async () => {
    let now = 120_000;
    const { scanner } = setup(false, () => now);
    now += 6 * 60_000;
    expect(await scanner.publish()).toBe(false);
  });

  it('nieudany odczyt oznacza adres jako wstrzymany na minutę', async () => {
    const { scanner, failing } = setup(false, () => 120_000, true);
    expect(await scanner.scanDue(10)).toBe(0);
    expect(failing.calls).toBe(2);
    expect(await scanner.scanDue(10)).toBe(0);
    expect(failing.calls).toBe(2);
  });

  it('bez ceny mark i OI nic nie publikuje (brak danych ≠ zero)', async () => {
    const { scanner, out } = setup();
    scanner.setCtx({ markPx: Number.NaN, oiBtc: 20, dayNtlVlm: 1 });
    expect(await scanner.publish()).toBe(false);
    expect(existsSync(join(out, 'liq-map', 'BTC.json'))).toBe(false);
  });

  it('z konfiguracją R2 wysyła mapę i status do bucketu', async () => {
    const { scanner, calls } = setup(true);
    await scanner.scanDue(10);
    await scanner.publish();
    expect(calls.filter((c) => c.includes('r2.cloudflarestorage.com'))).toEqual([
      'https://a.r2.cloudflarestorage.com/b/liq-map/BTC.json',
      'https://a.r2.cloudflarestorage.com/b/liq-tape/BTC.json',
      'https://a.r2.cloudflarestorage.com/b/entry-map/BTC.json',
      'https://a.r2.cloudflarestorage.com/b/status.json',
    ]);
  });

  it('z silnikiem kohort publikuje cohorts/BTC.json (agregaty bez adresów, tylko kubełki obserwowane w całości)', async () => {
    const out = mkdtempSync(join(tmpdir(), 'hq-'));
    const book = new AddressBook();
    const cohorts = new CohortEngine({ coin: 'BTC', isWhale: (a) => book.isWhale(a) });
    for (let i = 0; i < 6; i++) cohorts.onTrade({ users: [`0x${'a'.repeat(39)}${i}`, `0x${'b'.repeat(39)}${i}`], side: 'B', px: 83_000, sz: 1, time: i });
    // publikowane są tylko kubełki zamknięte (15 min) — publikacja po zamknięciu pierwszego
    const scanner = new Scanner({
      coin: 'BTC',
      book,
      rest: new HlRest(new WeightLimiter(240), (async () => new Response('null')) as unknown as typeof fetch, () => 0, async () => {}),
      outDir: out,
      r2: null,
      now: () => 16 * 60_000,
      tapeSince: 0,
      cohorts,
    });
    scanner.setCtx({ markPx: 83000, oiBtc: 20, dayNtlVlm: 2e9 });
    expect(await scanner.publish()).toBe(true);
    const txt = readFileSync(join(out, 'cohorts', 'BTC.json'), 'utf8');
    expect(txt).not.toMatch(/0x[0-9a-f]{40}/i);
    const flow = JSON.parse(txt);
    expect(isCohortFlow(flow)).toBe(true);
    expect(flow.since).toBe(0);
    expect(flow.totals.h24.rest.buy).toBe(500_000); // 6 × 83 000 zaokrąglone do 10 tys.
    // Pomiar prywatności wielorybów w status.json: same liczniki (tu kubełek bez wielorybów), bez adresów
    const status = readFileSync(join(out, 'status.json'), 'utf8');
    expect(status).not.toMatch(/0x/);
    expect(JSON.parse(status).whalePrivacy).toEqual({ m15: { ok: 0, n: 0, obs: 1 }, h1: { ok: 0, n: 0, obs: 0 }, h4: { ok: 0, n: 0, obs: 0 } });
  });

  it('likwidacja śledzonej pozycji: kandydat po zniknięciu pozycji przy cenie likwidacji, potwierdzenie fillem, taśma bez adresów', async () => {
    let now = 120_000;
    const { scanner, out, states, fills, book, bodies } = setup(false, () => now);
    await scanner.scanDue(10);
    // Cena spada do ceny likwidacji longa 0xaaa (75 000); pozycja znika, adres handlował
    now = 4 * 60_000;
    scanner.recordTrade(74_990, now - 30_000);
    states['0xaaa'] = { assetPositions: [] };
    fills['0xaaa'] = [
      { coin: 'BTC', px: '74980', sz: '10', side: 'A', time: now - 30_000, tid: 42, liquidation: { markPx: 74_995, method: 'market' } },
    ];
    book.recordTrade(['0xaaa', '0xccc'], 1, now - 30_000);
    states['0xccc'] = { assetPositions: [] };
    await scanner.scanDue(10);
    expect(await scanner.confirmLiquidations()).toBe(1);
    scanner.setCtx({ markPx: 75_000, oiBtc: 20, dayNtlVlm: 2e9 });
    expect(await scanner.publish()).toBe(true);
    const txt = readFileSync(join(out, 'liq-tape', 'BTC.json'), 'utf8');
    expect(txt).not.toMatch(/0x[0-9a-f]{3}/i);
    const tape = JSON.parse(txt);
    expect(isLiqTape(tape)).toBe(true);
    expect(tape.events).toHaveLength(1);
    expect(tape.events[0]).toMatchObject({ side: 'long', sz: 10, method: 'market', mapLiqPx: 75000 });
    expect(tape.checks).toMatchObject({ candidates: 1, confirmed: 1, rejected: 0, failed: 0 });
    const status = JSON.parse(readFileSync(join(out, 'status.json'), 'utf8'));
    expect(status).toMatchObject({ liq24h: 1, liqPending: 0 });
    // Okno fillów od minuty pierwszego dotknięcia ceny likwidacji (minus minuta), nie wcześniej niż poprzedni odczyt
    const fillsCall = bodies.find((b) => b.type === 'userFillsByTime');
    expect(fillsCall).toMatchObject({ user: '0xaaa', startTime: 120_000 - 1000, endTime: 240_000 + 1000 });
    // Przerwa w danych: obserwacja od nowa, starsze zdarzenia nie udają ciągłości
    now = 10 * 60_000;
    scanner.resetObservation(now);
    scanner.setCtx({ markPx: 75_000, oiBtc: 20, dayNtlVlm: 2e9 });
    await scanner.publish();
    const after = JSON.parse(readFileSync(join(out, 'liq-tape', 'BTC.json'), 'utf8'));
    expect(after.since).toBe(now);
    expect(after.events).toEqual([]);
    // Licznik potwierdzonych nie udaje likwidacji, której taśma już nie pokazuje
    expect(after.checks.confirmed).toBe(after.totals.h24.n);
  });

  it('likwidacja wykryta po godzinach (stary odczyt pozycji): po wyjściu zdarzenia z okna 24 h checks.confirmed zgodne z taśmą i liq24h (objaw z 8.11.2026)', async () => {
    const T0 = 120_000;
    const H = 3_600_000;
    let now = T0;
    const { scanner, out, states, fills } = setup(false, () => now);
    await scanner.scanDue(10); // odczyt obu pozycji w T0
    scanner.recordTrade(74_990, T0 + 9 * 60_000); // cena dotyka ceny likwidacji longa 0xaaa (75 000)
    // Ponowny odczyt dopiero po 5 h (przy ~29 tys. pozycji i ~120 odczytach/min mediana wieku odczytu to ~4 h)
    now = T0 + 5 * H;
    states['0xaaa'] = { assetPositions: [] };
    fills['0xaaa'] = [{ coin: 'BTC', px: '74980', sz: '10', side: 'A', time: T0 + 10 * 60_000, tid: 42, liquidation: { markPx: '74995', method: 'market' } }];
    await scanner.scanDue(10);
    expect(await scanner.confirmLiquidations()).toBe(1);
    // 24 h i 30 min po likwidacji: zdarzenie poza oknem, potwierdzenie (T0 + 5 h) w oknie
    now = T0 + 24 * H + 30 * 60_000;
    scanner.setCtx({ markPx: 75_000, oiBtc: 20, dayNtlVlm: 2e9 });
    expect(await scanner.publish()).toBe(true);
    const tape = JSON.parse(readFileSync(join(out, 'liq-tape', 'BTC.json'), 'utf8'));
    const status = JSON.parse(readFileSync(join(out, 'status.json'), 'utf8'));
    expect(tape.events).toEqual([]);
    expect(status.liq24h).toBe(0);
    expect(tape.checks.confirmed).toBe(tape.totals.h24.n);
  });

  it('restart po przerwie ≥ 2 min (stan z dysku, nowy okres obserwacji): zdarzenia sprzed niego wypadają razem z licznikiem potwierdzonych', async () => {
    const old = new LiqConfirmer({ coin: 'BTC', maxPerMin: 3 });
    old.enqueue({ addr: '0xaaa', prev: { szi: 10, entryPx: 83_000, liqPx: 75_000, scannedAt: 60_000 }, from: 60_000, to: 120_000 });
    const liqFill = { coin: 'BTC', px: '74980', sz: '10', side: 'A', time: 90_000, tid: 42, liquidation: { markPx: '74995', method: 'market' } };
    await old.process({ info: async () => [liqFill] }, 130_000);
    expect(old.checks(130_000).confirmed).toBe(1);
    // main.ts: odczyt stanu, przerwa ≥ MAX_GAP_MS → tapeSince = teraz
    const now = 10 * 60_000;
    const confirmer = LiqConfirmer.fromJSON(JSON.parse(JSON.stringify(old.toJSON())), { coin: 'BTC', maxPerMin: 3 });
    const out = mkdtempSync(join(tmpdir(), 'hq-'));
    const rest = new HlRest(new WeightLimiter(240), (async () => new Response('null')) as unknown as typeof fetch, () => 0, async () => {});
    const scanner = new Scanner({ coin: 'BTC', book: new AddressBook(), rest, outDir: out, r2: null, now: () => now, confirmer, tapeSince: now });
    scanner.setCtx({ markPx: 75_000, oiBtc: 20, dayNtlVlm: 2e9 });
    expect(await scanner.publish()).toBe(true);
    const tape = JSON.parse(readFileSync(join(out, 'liq-tape', 'BTC.json'), 'utf8'));
    expect(tape.events).toEqual([]);
    expect(tape.checks.confirmed).toBe(tape.totals.h24.n);
  });
});

describe('HlStream — odporność połączenia', () => {
  class FakeWs {
    static OPEN = 1;
    static instances: FakeWs[] = [];
    readyState = 0;
    sent: string[] = [];
    closed = false;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) {
      FakeWs.instances.push(this);
    }
    send(s: string) {
      this.sent.push(s);
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = 3;
      this.onclose?.();
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
  }

  it('połączenie zrywane zaraz po otwarciu: przerwy rosną 1 s → 2 s → 4 s (bez resetu przy samym otwarciu)', () => {
    vi.useFakeTimers();
    FakeWs.instances = [];
    const s = new HlStream('BTC', () => {}, () => {}, FakeWs as unknown as typeof WebSocket);
    s.start();
    const delays: number[] = [];
    for (let k = 0; k < 3; k++) {
      const ws = FakeWs.instances[FakeWs.instances.length - 1];
      ws.open();
      ws.close();
      const before = FakeWs.instances.length;
      let waited = 0;
      while (FakeWs.instances.length === before && waited < 120_000) {
        vi.advanceTimersByTime(500);
        waited += 500;
      }
      delays.push(waited);
    }
    s.stop();
    vi.useRealTimers();
    expect(delays).toEqual([1000, 2000, 4000]);
  });

  it('transakcje powtórzone po ponownym połączeniu (ten sam czas i tid) są pomijane', () => {
    FakeWs.instances = [];
    const got: number[] = [];
    const s = new HlStream('BTC', (ts) => got.push(...ts.map((t) => t.tid as number)), () => {}, FakeWs as unknown as typeof WebSocket);
    s.start();
    const ws = FakeWs.instances[0];
    ws.open();
    const msg = (tids: number[]) => ({ data: JSON.stringify({ channel: 'trades', data: tids.map((tid) => ({ coin: 'BTC', side: 'B', px: '1', sz: '1', time: 1000, tid })) }) });
    ws.onmessage?.(msg([1, 2]));
    ws.onmessage?.(msg([2, 3])); // np. migawka po ponownej subskrypcji
    s.stop();
    expect(got).toEqual([1, 2, 3]);
  });

  it('HlTradesStream: jedno połączenie, trades dla każdego rynku, zmiana listy bez ponownego łączenia, deduplikacja z rynkiem', () => {
    FakeWs.instances = [];
    const got: string[] = [];
    const states: boolean[] = [];
    const s = new HlTradesStream((ts) => got.push(...ts.map((t) => `${t.coin}:${t.tid}`)), (up) => states.push(up), FakeWs as unknown as typeof WebSocket);
    s.setCoins(['BTC', 'ETH', 'xyz:NVDA']);
    s.start();
    const ws = FakeWs.instances[0];
    ws.open();
    expect(ws.sent.map((x) => JSON.parse(x))).toEqual(['BTC', 'ETH', 'xyz:NVDA'].map((coin) => ({ method: 'subscribe', subscription: { type: 'trades', coin } })));
    ws.sent = [];
    s.setCoins(['BTC', 'xyz:NVDA', 'SOL']);
    expect(ws.sent.map((x) => JSON.parse(x))).toEqual([
      { method: 'unsubscribe', subscription: { type: 'trades', coin: 'ETH' } },
      { method: 'subscribe', subscription: { type: 'trades', coin: 'SOL' } },
    ]);
    expect(s.subscriptions).toBe(3);
    const msg = (coin: string, tids: number[]) => ({ data: JSON.stringify({ channel: 'trades', data: tids.map((tid) => ({ coin, side: 'B', px: '1', sz: '1', time: 1000, tid })) }) });
    ws.onmessage?.(msg('BTC', [1, 2]));
    ws.onmessage?.(msg('SOL', [1]));
    ws.onmessage?.(msg('BTC', [2]));
    s.stop();
    expect(got).toEqual(['BTC:1', 'BTC:2', 'SOL:1']);
    expect(FakeWs.instances.length).toBe(1);
    expect(states).toEqual([true, false]);
  });

  it('HlTradesStream: stop() kończy odcinek od razu; ponowny start() otwiera jedno nowe połączenie, spóźnione zamknięcie starego nic nie psuje', () => {
    vi.useFakeTimers();
    FakeWs.instances = [];
    const states: boolean[] = [];
    const s = new HlTradesStream(() => {}, (up) => states.push(up), FakeWs as unknown as typeof WebSocket);
    s.setCoins(['BTC']);
    s.start();
    const old = FakeWs.instances[0];
    old.open();
    const close = old.close.bind(old);
    old.close = () => {}; // gniazdo zamyka się z opóźnieniem
    s.stop();
    expect(states).toEqual([true, false]);
    s.start();
    FakeWs.instances[1].open();
    close(); // spóźnione zamknięcie starego gniazda
    vi.advanceTimersByTime(5_000); // dłużej niż wycofanie (1 s): bez drugiego połączenia
    expect(FakeWs.instances.length).toBe(2);
    expect(states).toEqual([true, false, true]);
    expect(s.connected).toBe(true);
    s.stop();
    vi.useRealTimers();
  });

  it('opcjonalny arkusz: subskrypcja l2Book zagregowanego do 4 cyfr znaczących i przekazanie migawek (czas, poziomy)', () => {
    FakeWs.instances = [];
    const got: { t: number; levels: unknown }[] = [];
    const s = new HlStream('BTC', () => {}, () => {}, FakeWs as unknown as typeof WebSocket, (t, levels) => got.push({ t, levels }));
    s.start();
    const ws = FakeWs.instances[0];
    ws.open();
    const subs = ws.sent.map((x) => JSON.parse(x).subscription).filter(Boolean);
    expect(subs).toContainEqual({ type: 'l2Book', coin: 'BTC', nSigFigs: 4 });
    ws.onmessage?.({ data: JSON.stringify({ channel: 'l2Book', data: { coin: 'BTC', time: 1234, levels: [[{ px: '1', sz: '1', n: 1 }], []] } }) });
    s.stop();
    expect(got).toEqual([{ t: 1234, levels: [[{ px: '1', sz: '1', n: 1 }], []] }]);
    // zmiana agregacji (cena przekroczyła próg): wypisanie starej subskrypcji i zapis nowej
    const s3 = new HlStream('BTC', () => {}, () => {}, FakeWs as unknown as typeof WebSocket, () => {});
    s3.start();
    const ws3 = FakeWs.instances[FakeWs.instances.length - 1];
    ws3.open();
    ws3.sent.length = 0;
    s3.setBookAgg({ nSigFigs: 5, mantissa: 2 });
    expect(ws3.sent.map((x) => JSON.parse(x))).toEqual([
      { method: 'unsubscribe', subscription: { type: 'l2Book', coin: 'BTC', nSigFigs: 4 } },
      { method: 'subscribe', subscription: { type: 'l2Book', coin: 'BTC', nSigFigs: 5, mantissa: 2 } },
    ]);
    s3.setBookAgg({ nSigFigs: 5, mantissa: 2 }); // bez zmian — bez wiadomości
    expect(ws3.sent).toHaveLength(2);
    // arkusz dokładny: subskrypcja bez nSigFigs, także po ponownym połączeniu; wyłączenie — wypisanie
    s3.setBookAggs([{ nSigFigs: 5, mantissa: 2 }], true);
    expect(JSON.parse(ws3.sent[2])).toEqual({ method: 'subscribe', subscription: { type: 'l2Book', coin: 'BTC' } });
    s3.setBookAggs([{ nSigFigs: 5, mantissa: 2 }], true);
    expect(ws3.sent).toHaveLength(3);
    s3.stop();
    const s4 = new HlStream('BTC', () => {}, () => {}, FakeWs as unknown as typeof WebSocket, () => {});
    s4.setBookAggs([{ nSigFigs: 4 }], true);
    s4.start();
    const ws4 = FakeWs.instances[FakeWs.instances.length - 1];
    ws4.open();
    expect(ws4.sent.map((x) => JSON.parse(x).subscription).filter(Boolean)).toContainEqual({ type: 'l2Book', coin: 'BTC' });
    ws4.sent.length = 0;
    s4.setBookAggs([{ nSigFigs: 4 }], false);
    expect(ws4.sent.map((x) => JSON.parse(x))).toEqual([{ method: 'unsubscribe', subscription: { type: 'l2Book', coin: 'BTC' } }]);
    s4.stop();
    // bez callbacku — bez subskrypcji arkusza
    FakeWs.instances = [];
    const s2 = new HlStream('BTC', () => {}, () => {}, FakeWs as unknown as typeof WebSocket);
    s2.start();
    FakeWs.instances[0].open();
    expect(FakeWs.instances[0].sent.some((x) => x.includes('l2Book'))).toBe(false);
    s2.stop();
  });

  it('strażnik: brak wiadomości przez 90 s zamyka połączenie (zawieszony socket nie udaje „ok”)', () => {
    vi.useFakeTimers();
    FakeWs.instances = [];
    const s = new HlStream('BTC', () => {}, () => {}, FakeWs as unknown as typeof WebSocket);
    s.start();
    const ws = FakeWs.instances[0];
    ws.open();
    expect(s.connected).toBe(true);
    vi.advanceTimersByTime(60_000);
    ws.onmessage?.({ data: '{"channel":"pong"}' });
    vi.advanceTimersByTime(80_000);
    expect(ws.closed).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(ws.closed).toBe(true);
    expect(s.connected).toBe(false);
    s.stop();
    vi.useRealTimers();
  });

  it('zerwanie po ciszy: koniec odcinka w chwili ostatniej wiadomości, nie wykrycia (z taśmy 31.10: cisza 28 s)', () => {
    vi.useFakeTimers();
    FakeWs.instances = [];
    const states: [boolean, number][] = [];
    const s = new HlStream('BTC', () => {}, () => {}, FakeWs as unknown as typeof WebSocket, () => {}, (up, at) => states.push([up, at]));
    s.start();
    const ws = FakeWs.instances[0];
    ws.open();
    vi.advanceTimersByTime(5_000);
    ws.onmessage?.({ data: '{"channel":"pong"}' });
    const last = Date.now();
    vi.advanceTimersByTime(28_000);
    ws.close(); // zamknięcie wykryte dopiero po ciszy
    expect(states.map(([up]) => up)).toEqual([true, false]);
    expect(states[1][1]).toBe(last);
    s.stop();
    vi.useRealTimers();
  });
});
