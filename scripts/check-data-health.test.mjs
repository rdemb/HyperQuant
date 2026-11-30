// Testy nadzoru publicznych danych skanera (świeżość, pokrycie, strażnik prywatności).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { ALT_MIN_SCANS, CLOCK_FIXES, FILES, LIMITS, LIQ_HISTORY_FILE, LIVE_FILE, LIVE_MAX_AGE_S, MARKETS_MAX_AGE_MIN, OPTIONAL, VERIFY_FILE, assessHealth, fetchInput, findLeaks, ntlLag, renderReport } from './check-data-health.mjs';
import { VERIFY_LATEST_URL } from '../src/utils/verifyFreshness.ts';

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
const MIN = 60_000;

function status(over = {}) {
  return { v: 1, coin: 'BTC', asOf: NOW - 3 * MIN, addresses: 7600, positions: 260, coverage: 0.3, ageNtlP50Min: 1.5, ctxAt: NOW - 3 * MIN, apiErrors: 0, ...over };
}
function liqMap(over = {}) {
  return { v: 1, coin: 'BTC', asOf: NOW - 3 * MIN, markPx: 100000, longs: [], shorts: [], coverage: { share: 0.3 }, ageMin: { p50: 2, p90: 9, ntlP50: 1.5 }, ...over };
}
function input(over = {}) {
  const s = over.status ?? status();
  const m = over.liqMap ?? liqMap();
  return { status: s, liqMap: m, raw: { 'status.json': JSON.stringify(s), 'liq-map/BTC.json': JSON.stringify(m), 'README.md': '# dane' }, errors: {}, ...over };
}

describe('assessHealth', () => {
  it('świeże dane bez problemów → ok', () => {
    const r = assessHealth(input(), NOW);
    expect(r.ok).toBe(true);
    expect(r.problems).toEqual([]);
  });

  it('status.json starszy niż 30 min → problem z wiekiem w minutach', () => {
    const r = assessHealth(input({ status: status({ asOf: NOW - 45 * MIN }) }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/status\.json.*45 min/);
  });

  it('mapa likwidacji starsza niż 30 min → problem', () => {
    const r = assessHealth(input({ liqMap: liqMap({ asOf: NOW - 31 * MIN }) }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/liq-map\/BTC\.json/);
  });

  it('próg dokładnie 30 min nie jest jeszcze alarmem', () => {
    const r = assessHealth(input({ status: status({ asOf: NOW - LIMITS.maxAgeMin * MIN }) }), NOW);
    expect(r.ok).toBe(true);
  });

  it('błąd pobrania pliku → problem z treścią błędu', () => {
    const r = assessHealth(input({ status: null, errors: { 'status.json': 'HTTP 404' } }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/status\.json.*HTTP 404/);
  });

  it('plik bez poprawnego asOf → problem (nie NaN w raporcie)', () => {
    const r = assessHealth(input({ status: { v: 1 } }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).not.toMatch(/NaN/);
  });

  it('kolejka rynków głównych: alarm dopiero przy niskim tempie i mapie wypadającej przez wiek; same fakty w raporcie', () => {
    const fresh = { ETH: { why: null, share: 0.42, ageMin: 4 }, HYPE: { why: null, share: 0.37, ageMin: 6 } };
    const aged = { ETH: { why: 'age', share: 0.42, ageMin: 36 }, HYPE: { why: 'age', share: 0.37, ageMin: 65 }, SOL: { why: null, share: 0.4, ageMin: 20 } };
    const ok = assessHealth(input({ status: status({ altScansLastMin: 60, liqMaps: ['ETH', 'HYPE'], liqMapWhy: fresh }) }), NOW);
    expect(ok.ok).toBe(true);
    expect(ok.facts).toEqual(expect.arrayContaining([{ label: 'Kolejka rynków głównych (odczyty/min)', value: '60' }, { label: 'Mapy likwidacji innych rynków (M1)', value: 'ETH, HYPE' }]));
    // Pierwsza minuta po restarcie: mało odczytów, ale mapy świeże — bez alarmu
    expect(assessHealth(input({ status: status({ altScansLastMin: 20, liqMaps: ['ETH', 'HYPE'], liqMapWhy: fresh }) }), NOW).ok).toBe(true);
    // Mapy wypadają przez wiek przy wystarczającym tempie (np. chwilowo HYPE) — też bez alarmu
    expect(assessHealth(input({ status: status({ altScansLastMin: ALT_MIN_SCANS, liqMaps: ['SOL'], liqMapWhy: aged }) }), NOW).ok).toBe(true);
    // 28.11: budżet 40 wag/min → 20 odczytów, mapy wypadły przez wiek
    const bad = assessHealth(input({ status: status({ altScansLastMin: 20, liqMaps: ['SOL'], liqMapWhy: aged }) }), NOW);
    expect(bad.problems).toEqual(['kolejka rynków głównych: 20 odczytów/min (próg 30), mapy ETH, HYPE wypadają przez wiek odczytów — sprawdź HQ_ALT_WEIGHT_PER_MIN (linia startowa skanera) i błędy API']);
    // Rynki HIP-3 (M2-1) mają własną kolejkę: ich wiek nie świadczy o kolejce rynków głównych
    const xyzAged = { ...fresh, 'xyz:NVDA': { why: 'age', share: 0.31, ageMin: 40 } };
    expect(assessHealth(input({ status: status({ altScansLastMin: 20, liqMaps: ['ETH', 'HYPE'], liqMapWhy: xyzAged }) }), NOW).ok).toBe(true);
  });

  it('opóźnione odczyty pozycji (mediana ważona > 30 min) → problem', () => {
    const r = assessHealth(input({ status: status({ ageNtlP50Min: 42 }) }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/42 min/);
  });

  it('bez stanu histerezy (nadzór w GitHub Actions) komunikat opóźnienia jak dawniej', () => {
    const r = assessHealth(input({ status: status({ ageNtlP50Min: 42 }) }), NOW);
    expect(r.problems).toEqual(['odczyty pozycji opóźnione: mediana ważona 42 min (próg 30 min)']);
    expect(assessHealth(input({ status: status({ ageNtlP50Min: 27 }) }), NOW).ok).toBe(true);
  });

  it('z histerezą strażnika: trwający alarm przy 27 min zostaje, ten sam komunikat (bez liczb) co powyżej progu', () => {
    const held = assessHealth(input({ status: status({ ageNtlP50Min: 27 }) }), NOW, LIMITS, true);
    const above = assessHealth(input({ status: status({ ageNtlP50Min: 33 }) }), NOW, LIMITS, false);
    expect(held.ok).toBe(false);
    expect(held.problems).toEqual(['odczyty pozycji opóźnione: mediana ważona 27 min (alarm powyżej 30 min, koniec po 2 przebiegach poniżej 25 min)']);
    const bare = (r) => r.problems.map((p) => p.replace(/\d+/g, '#'));
    expect(bare(held)).toEqual(bare(above));
    expect(assessHealth(input({ status: status({ ageNtlP50Min: 27 }) }), NOW, LIMITS, false).ok).toBe(true);
  });

  it('kolejka kont po transakcji bez odczytu (`dirty`, opcjonalne): fakt w raporcie bez alarmu; status bez pola jak dawniej', () => {
    const r = assessHealth(input({ status: status({ dirty: { n: 140, waitP50Min: 2.2, waitP90Min: 41 } }) }), NOW);
    expect(r.ok).toBe(true);
    expect(r.facts).toContainEqual({ label: 'Konta po transakcji bez odczytu', value: '140, czekanie p50 2 min, p90 41 min' });
    expect(assessHealth(input(), NOW).facts.map((f) => f.label)).not.toContain('Konta po transakcji bez odczytu');
  });

  it('pokrycie open interest poniżej 5% → problem', () => {
    const r = assessHealth(input({ status: status({ coverage: 0.02 }) }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/2(,|\.)0 ?%/);
  });

  it('adres portfela w publikacji → alarm prywatności', () => {
    const inp = input();
    inp.raw['status.json'] = JSON.stringify({ ...status(), leak: '0x' + 'ab'.repeat(20) });
    const r = assessHealth(inp, NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/prywatno/i);
  });
});

describe('taśma likwidacji (plik opcjonalny)', () => {
  it('brak pliku taśmy (np. przed wdrożeniem skanera) nie jest alarmem', () => {
    const r = assessHealth(input({ errors: { 'liq-tape/BTC.json': 'HTTP 404' } }), NOW);
    expect(r.ok).toBe(true);
  });
  it('brak pliku kohort przed wdrożeniem nie jest alarmem; obecny jest skanowany', () => {
    expect(assessHealth(input({ errors: { 'cohorts/BTC.json': 'HTTP 404' } }), NOW).ok).toBe(true);
    const inp = input();
    inp.raw['cohorts/BTC.json'] = '{"m":"0x' + '12'.repeat(20) + '"}';
    expect(assessHealth(inp, NOW).problems.join(' ')).toMatch(/cohorts\/BTC\.json/);
  });
  it('taśma jest skanowana strażnikiem prywatności', () => {
    const inp = input();
    inp.raw['liq-tape/BTC.json'] = JSON.stringify({ events: [{ who: '0x' + 'ef'.repeat(20) }] });
    const r = assessHealth(inp, NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/liq-tape\/BTC\.json/);
  });
});

describe('dziennik prognoz (gałąź ledger)', () => {
  it('podsumowanie starsze niż 60 min → problem; brak pliku (przed wdrożeniem) → nie', () => {
    const inp = input();
    inp.ledger = { asOf: NOW - 75 * MIN };
    expect(assessHealth(inp, NOW).problems.join(' ')).toMatch(/dziennik.*75 min/);
    const ok = input();
    ok.ledger = { asOf: NOW - 20 * MIN };
    expect(assessHealth(ok, NOW).ok).toBe(true);
    expect(assessHealth(input({ errors: { 'ledger/BTC/summary.json': 'HTTP 404' } }), NOW).ok).toBe(true);
  });
});

describe('findLeaks', () => {
  it('wykrywa adres EVM i IPv4, nie myli ich z liczbami JSON', () => {
    expect(findLeaks('{"px":107234.5,"asOf":1792657671870,"share":0.3016068073177374}')).toEqual([]);
    expect(findLeaks('x 0x' + '1f'.repeat(20) + ' y')).toEqual(['adres portfela (0x…)']);
    expect(findLeaks('host 10.20.30.40 ok')).toEqual(['adres IPv4']);
  });

  it('raport nie powtarza wykrytej wartości (nie utrwala wycieku w zgłoszeniu)', () => {
    const addr = '0x' + 'cd'.repeat(20);
    const inp = input();
    inp.raw['README.md'] = `kontakt ${addr}`;
    const report = renderReport(assessHealth(inp, NOW), NOW);
    expect(report).not.toContain(addr);
    expect(report).toMatch(/README\.md/);
  });
});

describe('renderReport', () => {
  it('zawiera stan, wiek danych i znacznik czasu UTC', () => {
    const report = renderReport(assessHealth(input(), NOW), NOW);
    expect(report).toMatch(/✅/);
    expect(report).toMatch(/2026-10-22 12:00 UTC/);
    expect(report).toMatch(/3 min/);
  });

  it('przy problemach wylicza je i daje wskazówkę diagnostyczną bez danych serwera', () => {
    const report = renderReport(assessHealth(input({ status: status({ asOf: NOW - 90 * MIN }) }), NOW), NOW);
    expect(report).toMatch(/⚠️/);
    expect(report).toMatch(/- .*status\.json/);
    expect(report).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
  });
});

describe('histereza opóźnienia odczytów pozycji (ntlLag)', () => {
  /** Kolejne przebiegi strażnika od stanu `start`; zwraca flagę alarmu po każdym */
  const run = (ages, start) => {
    let st = start;
    return ages.map((a) => (st = ntlLag(st, a)).lag);
  };

  it('alarm dopiero po 2 przebiegach z rzędu powyżej 30 min', () => {
    expect(run([33, 33])).toEqual([false, true]);
    expect(run([33, 27, 33, 30, 33])).toEqual([false, false, false, false, false]);
    expect(run([30, 30, 30])).toEqual([false, false, false]); // dokładnie 30 min nie jest powyżej progu
  });

  it('koniec alarmu dopiero po 2 przebiegach z rzędu poniżej 25 min', () => {
    const on = ntlLag(ntlLag(undefined, 40), 40);
    expect(run([24, 24], on)).toEqual([true, false]);
    expect(run([24, 33, 24, 26, 24, 24], on)).toEqual([true, true, true, true, true, false]);
    expect(run([25, 25, 25], on)).toEqual([true, true, true]); // dokładnie 25 min nie jest poniżej progu
  });

  it('między 25 a 30 min stan się nie zmienia (ani alarm, ani jego brak)', () => {
    const on = ntlLag(ntlLag(undefined, 40), 40);
    expect(run([27, 29, 26, 28, 30, 25], on)).toEqual(Array(6).fill(true));
    expect(run([27, 29, 26, 28, 30, 25])).toEqual(Array(6).fill(false));
  });

  it('brak odczytu (błąd pobrania) nie zmienia stanu; stary plik stanu bez pola = start bez alarmu', () => {
    const on = ntlLag(ntlLag(undefined, 40), 40);
    expect(ntlLag(on, undefined)).toEqual(on);
    expect(ntlLag(on, null)).toEqual(on);
    expect(ntlLag(undefined, 27)).toEqual({ lag: false, above: 0, below: 0 });
    expect(ntlLag(null, 33)).toEqual({ lag: false, above: 1, below: 0 });
    // uszkodzony stan → jak brak
    expect(ntlLag({ lag: 'x', above: 'y', below: -3 }, 33)).toEqual({ lag: false, above: 1, below: 0 });
  });
});

describe('profil płynności (plik opcjonalny)', () => {
  it('brak pliku nie jest alarmem; świeży — fakt w raporcie; nieaktualny > 30 min — problem', () => {
    expect(assessHealth(input({ errors: { 'liquidity/BTC.json': 'HTTP 404' } }), NOW).ok).toBe(true);
    const fresh = assessHealth(input({ liquidity: { v: 1, asOf: NOW - 5 * MIN } }), NOW);
    expect(fresh.ok).toBe(true);
    expect(fresh.facts.map((f) => f.label)).toContain('Wiek profilu płynności');
    const stale = assessHealth(input({ liquidity: { v: 1, asOf: NOW - 45 * MIN } }), NOW);
    expect(stale.ok).toBe(false);
    expect(stale.problems.join(' ')).toMatch(/płynności/);
    // profil świeży, ale rejestrator nie zapisuje minut (np. brak arkusza z WebSocket)
    const stuck = assessHealth(input({ liquidity: { v: 1, asOf: NOW - 5 * MIN, last: NOW - 40 * MIN } }), NOW);
    expect(stuck.ok).toBe(false);
    expect(stuck.problems.join(' ')).toMatch(/nie zapisuje/);
  });
});

describe('laboratorium folkloru (plik opcjonalny, przeliczane co godzinę)', () => {
  it('brak pliku nie jest alarmem; świeży — fakt; starszy niż 3 h — problem (alarm bez restartu skanera)', () => {
    expect(assessHealth(input({ errors: { 'lab/BTC.json': 'HTTP 404' } }), NOW).ok).toBe(true);
    const fresh = assessHealth(input({ lab: { v: 1, asOf: NOW - 50 * MIN } }), NOW);
    expect(fresh.ok).toBe(true);
    expect(fresh.facts.map((f) => f.label)).toContain('Wiek laboratorium folkloru');
    const stale = assessHealth(input({ lab: { v: 1, asOf: NOW - 200 * MIN } }), NOW);
    expect(stale.ok).toBe(false);
    expect(stale.problems.join(' ')).toMatch(/laboratorium folkloru: ostatnia aktualizacja/);
  });
});

describe('historia map likwidacji (gałąź history, plik opcjonalny)', () => {
  it('brak spisu nie jest alarmem; świeży — fakt; ostatni zapis starszy niż 20 min — problem (luka heatmapy)', () => {
    expect(assessHealth(input({ errors: { [LIQ_HISTORY_FILE]: 'HTTP 404' } }), NOW).ok).toBe(true);
    const fresh = assessHealth(input({ liqHistory: { v: 1, asOf: NOW - 6 * MIN, markets: {} } }), NOW);
    expect(fresh.ok).toBe(true);
    expect(fresh.facts.map((f) => f.label)).toContain('Wiek historii map likwidacji');
    const stale = assessHealth(input({ liqHistory: { v: 1, asOf: NOW - 35 * MIN, markets: {} } }), NOW);
    expect(stale.ok).toBe(false);
    expect(stale.problems.join(' ')).toMatch(/historia map likwidacji: ostatni zapis 35 min temu/);
    expect(assessHealth(input({ errors: { [LIQ_HISTORY_FILE]: 'HTTP 500' } }), NOW).ok).toBe(false);
  });
});

describe('warstwa wielorybów (plik opcjonalny)', () => {
  it('brak pliku nie jest alarmem; świeży — fakt; starszy niż 30 min — problem; adres w pliku — alarm prywatności', () => {
    expect(assessHealth(input({ errors: { 'whales.json': 'HTTP 404' } }), NOW).ok).toBe(true);
    const fresh = assessHealth(input({ whales: { v: 2, asOf: NOW - 4 * MIN } }), NOW);
    expect(fresh.ok).toBe(true);
    expect(fresh.facts.map((f) => f.label)).toContain('Wiek warstwy wielorybów');
    const stale = assessHealth(input({ whales: { v: 2, asOf: NOW - 45 * MIN } }), NOW);
    expect(stale.ok).toBe(false);
    expect(stale.problems.join(' ')).toMatch(/warstwa wielorybów: ostatnia aktualizacja 45 min/);
    const inp = input();
    inp.raw['whales.json'] = JSON.stringify({ markets: { BTC: { positions: [{ id: '0x' + 'ab'.repeat(20) }] } } });
    expect(assessHealth(inp, NOW).problems.join(' ')).toMatch(/PRYWATNOŚĆ: whales\.json/);
  });

  it('strażnik pobiera whales.json', () => {
    expect(FILES).toContain('whales.json');
    expect(OPTIONAL.has('whales.json')).toBe(true);
  });

  it('rejestr rynków: brak pliku nie jest alarmem, adres w pliku jest', () => {
    expect(FILES).toContain('markets.json');
    expect(OPTIONAL.has('markets.json')).toBe(true);
    const inp = input();
    inp.raw['markets.json'] = JSON.stringify({ asOf: NOW, rule: 'reg-v1', markets: [{ coin: 'BTC', deployer: '0x' + 'cd'.repeat(20) }] });
    expect(assessHealth(inp, NOW).problems.join(' ')).toMatch(/PRYWATNOŚĆ: markets\.json/);
  });

  it('rejestr rynków: alarm, gdy plik ma ponad 3 h (przeliczany co godzinę)', () => {
    expect(MARKETS_MAX_AGE_MIN).toBe(180);
    const fresh = assessHealth(input({ markets: { asOf: NOW - 70 * MIN, rule: 'reg-v1', markets: [] } }), NOW);
    expect(fresh.ok).toBe(true);
    expect(fresh.facts.map((f) => f.label)).toContain('Wiek rejestru rynków');
    const stale = assessHealth(input({ markets: { asOf: NOW - 200 * MIN, rule: 'reg-v1', markets: [] } }), NOW);
    expect(stale.ok).toBe(false);
    expect(stale.problems).toContain('rejestr rynków: ostatnia aktualizacja 200 min temu (próg 180 min)');
    expect(assessHealth(input({ markets: { rule: 'reg-v1' } }), NOW).problems.join(' ')).toMatch(/markets\.json.*asOf/);
  });

  it('fetchInput przekazuje markets.json', async () => {
    vi.stubGlobal('fetch', async (url) => new Response(String(url).endsWith('/markets.json') ? JSON.stringify({ asOf: NOW, rule: 'reg-v1', markets: [] }) : '{}'));
    try {
      const inp = await fetchInput('https://example.test/main');
      expect(inp.markets).toEqual({ asOf: NOW, rule: 'reg-v1', markets: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('niezależna weryfikacja dziennika (gałąź wyników w repo HyperQuant, verify/latest.json)', () => {
  const H = 60 * MIN;
  const verify = (over = {}) => ({ v: 1, ok: true, at: NOW - 5 * H, run: 'https://github.com/rdemb/hyperquant-data/actions/runs/1', lines: [], ...over });

  it('verify.at starsze niż 36 h → nadzór danych zgłasza problem (stan z 9.11: weryfikacja stoi, znaczek zielony)', () => {
    const r = assessHealth(input({ verify: verify({ at: NOW - 49 * H }) }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems).toContain('niezależna weryfikacja dziennika: ostatnia 49 h temu (próg 36 h) — przebieg nie kończy się albo nie startuje');
  });

  it('świeża i zgodna → ok z faktem w raporcie; wykryty problem → alarm', () => {
    const fresh = assessHealth(input({ verify: verify() }), NOW);
    expect(fresh.ok).toBe(true);
    expect(fresh.facts).toContainEqual({ label: 'Wiek niezależnej weryfikacji dziennika', value: '5 h' });
    expect(assessHealth(input({ verify: verify({ ok: false }) }), NOW).problems.join(' ')).toMatch(/weryfikacja dziennika wykryła problem/);
  });

  it('brak pliku (gałąź wyników jeszcze nieutworzona) nie jest alarmem; problem nie restartuje skanera (inna treść niż stojący dziennik)', () => {
    expect(assessHealth(input({ errors: { [VERIFY_FILE]: 'HTTP 404' } }), NOW).ok).toBe(true);
    const p = assessHealth(input({ verify: verify({ at: NOW - 49 * H }) }), NOW).problems[0];
    expect(p).not.toMatch(/dziennik prognoz: ostatnia aktualizacja/);
  });

  it('verify.at z przyszłości (ponad 10 min) → problem, nie wieczna świeżość', () => {
    const r = assessHealth(input({ verify: verify({ at: NOW + 30 * 24 * H }) }), NOW);
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/czas wyniku z przyszłości/);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('strażnik i nadzór pobierają wynik weryfikacji z jednego adresu (stała), nie z gałęzi health repo danych', async () => {
    expect(VERIFY_FILE).toBe('verify/latest.json (gałąź weryfikacja-dziennika repo HyperQuant)');
    expect(OPTIONAL.has(VERIFY_FILE)).toBe(true);
    const urls = [];
    vi.stubGlobal('fetch', async (url) => {
      urls.push(String(url));
      return new Response(String(url) === VERIFY_LATEST_URL ? JSON.stringify(verify()) : '{}', { status: 200 });
    });
    const inp = await fetchInput('https://raw.githubusercontent.com/rdemb/hyperquant-data/main');
    expect(urls).toContain(VERIFY_LATEST_URL);
    expect(urls.filter((u) => /\/health\//.test(u))).toEqual([]);
    expect(inp.verify).toEqual(verify());
  });
});

describe('ogon na żywo w przekaźniku (LIVE_URL)', () => {
  const tail = (asOf) => ({ v: 1, coin: 'BTC', asOf, parts: [] });

  it('świeży ogon — fakt w sekundach; starszy niż 2 min, brak (404) albo bez asOf — problem; bez LIVE_URL — bez oceny', () => {
    expect(LIVE_MAX_AGE_S).toBe(120);
    const fresh = assessHealth(input({ live: tail(NOW - 5000) }), NOW);
    expect(fresh.ok).toBe(true);
    expect(fresh.facts).toContainEqual({ label: 'Wiek ogona na żywo', value: '5 s' });
    expect(assessHealth(input({ live: tail(NOW - LIVE_MAX_AGE_S * 1000) }), NOW).ok).toBe(true);
    const stale = assessHealth(input({ live: tail(NOW - 121_000) }), NOW);
    expect(stale.problems).toContain(`${LIVE_FILE}: dane sprzed 121 s (próg 120 s) — skaner nie wysyła ogona`);
    expect(assessHealth(input({ live: { missing: true } }), NOW).problems.join(' ')).toMatch(/brak ogona.*darmowy limit Cloudflare/);
    expect(assessHealth(input({ live: { v: 1 } }), NOW).problems.join(' ')).toMatch(/ogon na żywo.*asOf/);
    const none = assessHealth(input(), NOW);
    expect(none.ok).toBe(true);
    expect(none.facts.map((f) => f.label)).not.toContain('Wiek ogona na żywo');
  });

  it('błąd przekaźnika (np. 429 po wyczerpaniu limitu) — problem z kodem; adres portfela w ogonie — alarm prywatności', () => {
    const inp = input({ live: null });
    inp.errors[LIVE_FILE] = 'HTTP 429';
    expect(assessHealth(inp, NOW).problems).toContain(`${LIVE_FILE}: nie udało się pobrać (HTTP 429)`);
    const leak = input({ live: tail(NOW) });
    leak.raw[LIVE_FILE] = JSON.stringify({ trades: '0x' + 'ab'.repeat(20) });
    expect(assessHealth(leak, NOW).problems.join(' ')).toMatch(/PRYWATNOŚĆ: ogon na żywo/);
  });

  it('zegar zadań: wyniki jako fakt; odmowa GitHub 4xx — problem z komunikatem; sieć, 5xx i brak tokenu — bez alarmu', () => {
    const run = (workflow, status, note = null) => ({ workflow, at: NOW, status, note });
    const ok = assessHealth(input({ clock: [run('data-health.yml', 204), run('ledger-verify.yml', null, 'brak sekretu')] }), NOW);
    expect(ok.ok).toBe(true);
    expect(ok.facts).toContainEqual({ label: 'Zegar zadań (Cloudflare)', value: 'data-health.yml 204, ledger-verify.yml bez tokenu' });
    const denied = assessHealth(input({ clock: [run('data-health.yml', 403, 'Resource not accessible by personal access token')] }), NOW);
    expect(denied.problems).toEqual([`zegar zadań: GitHub odrzucił uruchomienie data-health.yml (403: Resource not accessible by personal access token) — ${CLOCK_FIXES}`]);
    expect(assessHealth(input({ clock: [run('data-health.yml', 0, 'Error: timeout'), run('ledger-verify.yml', 502)] }), NOW).ok).toBe(true);
    expect(assessHealth(input({ clock: [] }), NOW).facts.map((f) => f.label)).not.toContain('Zegar zadań (Cloudflare)');
  });

  it('fetchInput: ogon z przekaźnika rozpakowany z gzip; 404 → brak; bez adresu przekaźnika — bez zapytania', async () => {
    const urls = [];
    const stub = (tailStatus) =>
      vi.stubGlobal('fetch', async (url) => {
        urls.push(String(url));
        if (String(url).endsWith('/v1/tail/BTC')) return tailStatus === 200 ? new Response(gzipSync(JSON.stringify(tail(NOW)))) : new Response(null, { status: tailStatus });
        if (String(url).endsWith('/v1/clock')) return tailStatus === 200 ? new Response(JSON.stringify([{ workflow: 'data-health.yml', at: NOW, status: 204, note: null }, null])) : new Response(null, { status: 404 });
        return new Response('{}');
      });
    try {
      stub(200);
      const inp = await fetchInput('https://example.test/main', 'https://live.example.test/');
      expect(urls).toContain('https://live.example.test/v1/tail/BTC');
      expect(inp.live).toEqual(tail(NOW));
      expect(inp.raw[LIVE_FILE]).toBe(JSON.stringify(tail(NOW)));
      expect(urls).toContain('https://live.example.test/v1/clock');
      expect(inp.clock).toEqual([{ workflow: 'data-health.yml', at: NOW, status: 204, note: null }]);
      stub(404);
      const old = await fetchInput('https://example.test/main', 'https://live.example.test');
      expect(old.live).toEqual({ missing: true });
      // Przekaźnik sprzed podglądu zegara (404) — bez oceny i bez błędu pobrania
      expect(old.clock).toBeNull();
      expect(Object.keys(old.errors)).not.toContain('/v1/clock');
      urls.length = 0;
      stub(200);
      const off = await fetchInput('https://example.test/main', '');
      expect(off.live).toBeNull();
      expect(off.clock).toBeNull();
      expect(urls.some((u) => u.includes('/v1/tail/'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
