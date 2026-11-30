/**
 * Nadzór publicznych danych skanera (repo rdemb/hyperquant-data): świeżość, pokrycie open interest, strażnik prywatności
 * i świeżość niezależnej weryfikacji dziennika (gałąź wyników w repo HyperQuant, próg 36 h).
 * Uruchamiany przez .github/workflows/data-health.yml (harmonogram GitHuba — best-effort) oraz przez strażnika na serwerze
 * skanera (scripts/watchdog.mjs, co 15 min, niezależnie od GitHuba); wynik trafia do zgłoszenia z etykietą „alert-danych”.
 * Czyta wyłącznie publiczne pliki — nie potrzebuje żadnych kluczy ani dostępu do serwera.
 *
 * Wyjście: plik raportu (HEALTH_REPORT_FILE) i `ok=true|false` w GITHUB_OUTPUT; kod wyjścia ≠ 0 tylko przy błędzie skryptu.
 */
import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { verifyProblem } from './verify-status.mjs';
import { VERIFY_BRANCH, VERIFY_LATEST_URL } from '../src/utils/verifyFreshness.ts';

export const DATA_BASE = 'https://raw.githubusercontent.com/rdemb/hyperquant-data/main';
export const FILES = ['status.json', 'liq-map/BTC.json', 'liq-tape/BTC.json', 'cohorts/BTC.json', 'ledger/BTC/summary.json', 'liquidity/BTC.json', 'lab/BTC.json', 'whales.json', 'markets.json', 'README.md'];
/** Pliki, których brak nie jest alarmem (nowsze niż część wdrożeń skanera) — gdy są, przechodzą strażnika prywatności */
/** Wynik niezależnej weryfikacji dziennika (GitHub Actions w repo HyperQuant) — adres `VERIFY_LATEST_URL` */
export const VERIFY_FILE = `verify/latest.json (gałąź ${VERIFY_BRANCH} repo HyperQuant)`;
/** Spis historii map likwidacji (gałąź history repo danych): migawki co 5 min, spis przepisywany przy każdej */
export const LIQ_HISTORY_FILE = 'liq/index.json (gałąź history)';
/**
 * Adres gałęzi history z adresu danych (jak `historyBaseOf` w src/utils/tapeHistory.ts — bez importu, bo ten moduł ciągnie
 * konfigurację rynków, a kopia strażnika na serwerze ma tylko swoje pliki).
 */
const historyBaseOf = (base) => base.replace(/\/main$/, '/history');
export const LIQ_HISTORY_MAX_AGE_MIN = 20;
export const OPTIONAL = new Set(['liq-tape/BTC.json', 'cohorts/BTC.json', 'ledger/BTC/summary.json', 'liquidity/BTC.json', 'lab/BTC.json', 'whales.json', 'markets.json', VERIFY_FILE, LIQ_HISTORY_FILE]);
/** Profil płynności arkusza (publikowany co 10 min) */
export const LIQUIDITY_MAX_AGE_MIN = 30;
/** Laboratorium folkloru (przeliczane co godzinę) */
export const LAB_MAX_AGE_MIN = 180;
/** Podsumowanie dziennika prognoz (prognozy co 15 min; pliki dziennika — gałąź `ledger`) */
export const LEDGER_MAX_AGE_MIN = 60;
/** Warstwa wielorybów (publikowana z mapą co 2 min; strona ukrywa plik starszy niż 20 min) */
export const WHALES_MAX_AGE_MIN = 30;
/** Rejestr rynków (przeliczany co godzinę) */
export const MARKETS_MAX_AGE_MIN = 180;
/**
 * Gorący ogon w przekaźniku na żywo (workers/live, adres w LIVE_URL): skaner wysyła go co kilka sekund, więc 2 min ciszy
 * to awaria wysyłki, odrzucony token albo wyczerpany darmowy dobowy limit Cloudflare (inne alarmy tego nie widzą).
 */
export const LIVE_MAX_AGE_S = 120;
/**
 * Kolejka rynków głównych (mapy likwidacji M1, `altScansLastMin` w status.json): przy domyślnym budżecie 60 odczytów/min.
 * Alarm, gdy jest ich mniej niż tyle i jednocześnie któryś rynek traci mapę przez wiek odczytów (`liqMapWhy` = age) —
 * sam niski licznik bywa chwilowy (pierwsza minuta po restarcie skanera).
 */
export const ALT_MIN_SCANS = 30;
export const LIVE_FILE = 'ogon na żywo (przekaźnik, BTC)';
/**
 * Zegar zadań w przekaźniku (workers/live/src/clock.ts, GET /v1/clock): ostatnia odpowiedź GitHub na uruchomienie
 * każdego workflow. Alarm tylko przy 4xx — błędzie konfiguracji (token wygasł, bez uprawnienia Actions albo repozytorium);
 * błąd sieci i 5xx GitHub mijają same przy następnym wyzwalaczu.
 */
export const CLOCK_FIXES = 'popraw token GH_DISPATCH_TOKEN (Actions: Read and write, repozytorium HyperQuant, data ważności) i uruchom „Deploy live relay”';
export const LIMITS = {
  /** Publikacja co 2 min (+ do 5 min pamięci podręcznej CDN) — 30 min to jednoznaczna awaria */
  maxAgeMin: 30,
  /** Mediana wieku odczytów pozycji ważona nominałem */
  maxNtlAgeMin: 30,
  /** Histereza strażnika: alarm opóźnienia kończy się dopiero poniżej tej mediany (między progami stan bez zmian) */
  ntlClearAgeMin: 25,
  /** Udział open interest widziany przez skaner (typowo 25–35%) */
  minCoverage: 0.05,
};

/** Przebiegi strażnika z rzędu po tej samej stronie progu, po których alarm opóźnienia zaczyna się albo kończy */
export const NTL_RUNS = 2;

const MIN = 60_000;
const LEAKS = [
  { name: 'adres portfela (0x…)', re: /0x[0-9a-fA-F]{40}/ },
  { name: 'adres IPv4', re: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/ },
];

/** Nazwy wykrytych rodzajów wycieku — nigdy same wartości (raport jest publiczny). */
export function findLeaks(text) {
  return LEAKS.filter((l) => l.re.test(text)).map((l) => l.name);
}

const fmtMin = (m) => `${Math.round(m)} min`;
const fmtPct = (x) => `${(x * 100).toFixed(1)}%`;

function ageOf(file, json, nowMs) {
  const asOf = json && typeof json === 'object' ? json.asOf : undefined;
  if (typeof asOf !== 'number' || !Number.isFinite(asOf)) return { ok: false, problem: `${file}: brak poprawnego pola asOf` };
  return { ok: true, ageMin: (nowMs - asOf) / MIN };
}

const runs = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

/**
 * Histereza opóźnienia odczytów pozycji dla strażnika (mediana ważona oscyluje wokół 30 min — bez niej alarm migał
 * kilkadziesiąt razy na dobę): alarm po 2 przebiegach z rzędu powyżej `maxNtlAgeMin`, koniec po 2 przebiegach z rzędu
 * poniżej `ntlClearAgeMin`, pomiędzy stan bez zmian. `prev` — stan z pliku strażnika; brak albo uszkodzony = start bez
 * alarmu. Brak odczytu (`ageMin` nie jest liczbą) nie zmienia stanu.
 * @returns {{lag: boolean, above: number, below: number}}
 */
export function ntlLag(prev, ageMin, limits = LIMITS) {
  const p = { lag: prev?.lag === true, above: runs(prev?.above), below: runs(prev?.below) };
  if (typeof ageMin !== 'number' || !Number.isFinite(ageMin)) return p;
  const above = ageMin > limits.maxNtlAgeMin ? p.above + 1 : 0;
  const below = ageMin < limits.ntlClearAgeMin ? p.below + 1 : 0;
  return { lag: p.lag ? below < NTL_RUNS : above >= NTL_RUNS, above, below };
}

/**
 * @param {{status: object|null, liqMap: object|null, raw: Record<string,string>, errors: Record<string,string>}} input
 * @param {boolean} [ntlLagOn] stan histerezy strażnika (`ntlLag(...).lag`); brak = ocena bez stanu (GitHub Actions)
 * @returns {{ok: boolean, problems: string[], facts: {label: string, value: string}[]}}
 */
export function assessHealth(input, nowMs, limits = LIMITS, ntlLagOn) {
  const problems = [];
  const facts = [];
  for (const [file, err] of Object.entries(input.errors ?? {})) {
    if (OPTIONAL.has(file) && /HTTP 404/.test(err)) continue;
    problems.push(`${file}: nie udało się pobrać (${err})`);
  }

  for (const [file, json] of [
    ['status.json', input.status],
    ['liq-map/BTC.json', input.liqMap],
  ]) {
    if (json == null) continue; // błąd pobrania już zgłoszony
    const a = ageOf(file, json, nowMs);
    if (!a.ok) {
      problems.push(a.problem);
      continue;
    }
    facts.push({ label: `Wiek ${file}`, value: fmtMin(a.ageMin) });
    if (a.ageMin > limits.maxAgeMin) problems.push(`${file}: dane sprzed ${fmtMin(a.ageMin)} (próg ${limits.maxAgeMin} min) — skaner nie publikuje`);
  }

  if (input.ledger && typeof input.ledger === 'object') {
    const a = ageOf('dziennik (ledger/BTC/summary.json)', input.ledger, nowMs);
    if (!a.ok) problems.push(a.problem);
    else {
      facts.push({ label: 'Wiek dziennika prognoz', value: fmtMin(a.ageMin) });
      if (a.ageMin > LEDGER_MAX_AGE_MIN) problems.push(`dziennik prognoz: ostatnia aktualizacja ${fmtMin(a.ageMin)} temu (próg ${LEDGER_MAX_AGE_MIN} min)`);
    }
  }

  if (input.liquidity && typeof input.liquidity === 'object') {
    const a = ageOf('płynność (liquidity/BTC.json)', input.liquidity, nowMs);
    if (!a.ok) problems.push(a.problem);
    else {
      facts.push({ label: 'Wiek profilu płynności', value: fmtMin(a.ageMin) });
      if (a.ageMin > LIQUIDITY_MAX_AGE_MIN) problems.push(`profil płynności: ostatnia aktualizacja ${fmtMin(a.ageMin)} temu (próg ${LIQUIDITY_MAX_AGE_MIN} min)`);
      const last = input.liquidity.last;
      if (typeof last === 'number' && input.liquidity.asOf - last > 15 * MIN)
        problems.push(`rejestrator płynności nie zapisuje minut od ${fmtMin((input.liquidity.asOf - last) / MIN)} (brak arkusza z WebSocket?)`);
    }
  }

  if (input.lab && typeof input.lab === 'object') {
    const a = ageOf('laboratorium (lab/BTC.json)', input.lab, nowMs);
    if (!a.ok) problems.push(a.problem);
    else {
      facts.push({ label: 'Wiek laboratorium folkloru', value: fmtMin(a.ageMin) });
      if (a.ageMin > LAB_MAX_AGE_MIN) problems.push(`laboratorium folkloru: ostatnia aktualizacja ${fmtMin(a.ageMin)} temu (próg ${LAB_MAX_AGE_MIN} min)`);
    }
  }

  if (input.whales && typeof input.whales === 'object') {
    const a = ageOf('wieloryby (whales.json)', input.whales, nowMs);
    if (!a.ok) problems.push(a.problem);
    else {
      facts.push({ label: 'Wiek warstwy wielorybów', value: fmtMin(a.ageMin) });
      if (a.ageMin > WHALES_MAX_AGE_MIN) problems.push(`warstwa wielorybów: ostatnia aktualizacja ${fmtMin(a.ageMin)} temu (próg ${WHALES_MAX_AGE_MIN} min)`);
    }
  }

  if (input.liqHistory && typeof input.liqHistory === 'object') {
    const a = ageOf(LIQ_HISTORY_FILE, input.liqHistory, nowMs);
    if (!a.ok) problems.push(a.problem);
    else {
      facts.push({ label: 'Wiek historii map likwidacji', value: fmtMin(a.ageMin) });
      if (a.ageMin > LIQ_HISTORY_MAX_AGE_MIN)
        problems.push(`historia map likwidacji: ostatni zapis ${fmtMin(a.ageMin)} temu (próg ${LIQ_HISTORY_MAX_AGE_MIN} min) — heatmapa likwidacji ma lukę (rejestr historii albo push gałęzi history)`);
    }
  }

  if (input.markets && typeof input.markets === 'object') {
    const a = ageOf('rejestr rynków (markets.json)', input.markets, nowMs);
    if (!a.ok) problems.push(a.problem);
    else {
      facts.push({ label: 'Wiek rejestru rynków', value: fmtMin(a.ageMin) });
      if (a.ageMin > MARKETS_MAX_AGE_MIN) problems.push(`rejestr rynków: ostatnia aktualizacja ${fmtMin(a.ageMin)} temu (próg ${MARKETS_MAX_AGE_MIN} min)`);
    }
  }

  const live = input.live;
  if (live && typeof live === 'object') {
    if (live.missing) problems.push(`${LIVE_FILE}: brak ogona — skaner nie wysyła albo przekaźnik odrzuca zapis (token, darmowy limit Cloudflare)`);
    else if (typeof live.asOf !== 'number' || !Number.isFinite(live.asOf)) problems.push(`${LIVE_FILE}: brak poprawnego pola asOf`);
    else {
      const ageS = Math.round((nowMs - live.asOf) / 1000);
      facts.push({ label: 'Wiek ogona na żywo', value: `${ageS} s` });
      if (ageS > LIVE_MAX_AGE_S) problems.push(`${LIVE_FILE}: dane sprzed ${ageS} s (próg ${LIVE_MAX_AGE_S} s) — skaner nie wysyła ogona`);
    }
  }

  if (Array.isArray(input.clock) && input.clock.length > 0) {
    facts.push({ label: 'Zegar zadań (Cloudflare)', value: input.clock.map((r) => `${r.workflow} ${r.status ?? 'bez tokenu'}`).join(', ') });
    for (const r of input.clock) {
      if (typeof r.status === 'number' && r.status >= 400 && r.status < 500)
        problems.push(`zegar zadań: GitHub odrzucił uruchomienie ${r.workflow} (${r.status}${r.note ? `: ${r.note}` : ''}) — ${CLOCK_FIXES}`);
    }
  }

  if (input.verify && typeof input.verify === 'object') {
    // Weryfikacja stoi (limit czasu, brak przebiegów) albo wykryła niezgodność — znaczek wtedy też jest czerwony
    if (typeof input.verify.at === 'number') facts.push({ label: 'Wiek niezależnej weryfikacji dziennika', value: `${Math.round((nowMs - input.verify.at) / (60 * MIN))} h` });
    const p = verifyProblem(input.verify, nowMs);
    if (p) problems.push(p);
  }

  const s = input.status;
  if (s && typeof s === 'object') {
    if (typeof s.coverage === 'number') {
      facts.push({ label: 'Pokrycie OI', value: fmtPct(s.coverage) });
      if (s.coverage < limits.minCoverage) problems.push(`pokrycie open interest ${fmtPct(s.coverage)} < ${fmtPct(limits.minCoverage)} — skanowanie pozycji nie nadąża`);
    }
    if (typeof s.ageNtlP50Min === 'number') {
      facts.push({ label: 'Mediana wieku pozycji (ważona)', value: fmtMin(s.ageNtlP50Min) });
      const late = `odczyty pozycji opóźnione: mediana ważona ${fmtMin(s.ageNtlP50Min)}`;
      if (ntlLagOn === undefined) {
        if (s.ageNtlP50Min > limits.maxNtlAgeMin) problems.push(`${late} (próg ${limits.maxNtlAgeMin} min)`);
      } else if (ntlLagOn || s.ageNtlP50Min > limits.maxNtlAgeMin) {
        // Strażnik: problem widoczny od pierwszego przebiegu powyżej progu (wysyłka i tak czeka na drugi) i przez cały
        // alarm; jeden komunikat w obu przypadkach — ten sam klucz stanu, bez dodatkowych wysyłek
        problems.push(`${late} (alarm powyżej ${limits.maxNtlAgeMin} min, koniec po ${NTL_RUNS} przebiegach poniżej ${limits.ntlClearAgeMin} min)`);
      }
    }
    const d = s.dirty;
    // Pole opcjonalne (od 2026-11-12): sam fakt w raporcie, bez alarmu
    if (d && typeof d === 'object' && typeof d.n === 'number' && typeof d.waitP50Min === 'number' && typeof d.waitP90Min === 'number')
      facts.push({ label: 'Konta po transakcji bez odczytu', value: `${d.n}, czekanie p50 ${fmtMin(d.waitP50Min)}, p90 ${fmtMin(d.waitP90Min)}` });
    if (typeof s.positions === 'number') facts.push({ label: 'Pozycje / adresy', value: `${s.positions} / ${s.addresses ?? '—'}` });
    if (typeof s.apiErrors === 'number') facts.push({ label: 'Błędy API (od startu procesu)', value: String(s.apiErrors) });
    if (Array.isArray(s.liqMaps)) facts.push({ label: 'Mapy likwidacji innych rynków (M1)', value: s.liqMaps.length ? s.liqMaps.join(', ') : '—' });
    if (typeof s.altScansLastMin === 'number') {
      facts.push({ label: 'Kolejka rynków głównych (odczyty/min)', value: String(s.altScansLastMin) });
      const why = s.liqMapWhy && typeof s.liqMapWhy === 'object' ? s.liqMapWhy : {};
      // Rynki HIP-3 (`xyz:…`) mają osobną kolejkę odczytów (`xyzScansLastMin`) — nie świadczą o kolejce rynków głównych
      const aged = Object.entries(why).filter(([c, w]) => !c.includes(':') && w && w.why === 'age').map(([c]) => c);
      if (s.altScansLastMin < ALT_MIN_SCANS && aged.length > 0)
        problems.push(`kolejka rynków głównych: ${s.altScansLastMin} odczytów/min (próg ${ALT_MIN_SCANS}), mapy ${aged.join(', ')} wypadają przez wiek odczytów — sprawdź HQ_ALT_WEIGHT_PER_MIN (linia startowa skanera) i błędy API`);
    }
  }

  for (const [file, text] of Object.entries(input.raw ?? {})) {
    const leaks = findLeaks(text);
    if (leaks.length) problems.push(`PRYWATNOŚĆ: ${file} zawiera ${leaks.join(' i ')} — natychmiast wstrzymaj publikację i sprawdź skaner`);
  }

  return { ok: problems.length === 0, problems, facts };
}

const utc = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Raport Markdown do zgłoszenia (publiczny: bez adresów, ścieżek i danych serwera). */
export function renderReport(result, nowMs) {
  const lines = [result.ok ? `✅ **Dane skanera świeże** — sprawdzono ${utc(nowMs)}` : `⚠️ **Problem z danymi skanera** — sprawdzono ${utc(nowMs)}`, ''];
  if (!result.ok) {
    lines.push('**Wykryte problemy:**', ...result.problems.map((p) => `- ${p}`), '');
  }
  if (result.facts.length) {
    lines.push('| Miara | Wartość |', '|---|---|', ...result.facts.map((f) => `| ${f.label} | ${f.value} |`), '');
  }
  lines.push(`Źródło: ${DATA_BASE}`);
  if (!result.ok) {
    lines.push('', 'Diagnostyka: stan usługi `hyperquant-scanner` i jej dziennik (`journalctl -u hyperquant-scanner`) na serwerze skanera. Zgłoszenie zamknie się samo, gdy dane znów będą świeże.');
  }
  return `${lines.join('\n')}\n`;
}

async function fetchText(url, timeoutMs = 20_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'cache-control': 'no-cache' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** Ogon BTC z przekaźnika (gzip JSON); 404 = brak świeżego ogona (przekaźnik nie wydaje starszego niż 5 min). */
async function fetchLive(live, raw) {
  const res = await fetch(`${live.replace(/\/+$/, '')}/v1/tail/BTC`, { signal: AbortSignal.timeout(20_000), headers: { 'cache-control': 'no-cache' } });
  if (res.status === 404) return { missing: true };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8');
  raw[LIVE_FILE] = text;
  return JSON.parse(text);
}

/** Wyniki zegara zadań z przekaźnika; stary przekaźnik bez tej trasy albo błąd — null (bez oceny, to tylko podgląd). */
async function fetchClock(live) {
  try {
    const res = await fetch(`${live.replace(/\/+$/, '')}/v1/clock`, { signal: AbortSignal.timeout(20_000), headers: { 'cache-control': 'no-cache' } });
    if (!res.ok) return null;
    const runs = await res.json();
    return Array.isArray(runs) ? runs.filter((r) => r && typeof r.workflow === 'string') : null;
  } catch {
    return null;
  }
}

/**
 * Pobiera publiczne pliki skanera i składa wejście dla `assessHealth` (także strażnik na serwerze — scripts/watchdog.mjs).
 * `live` — adres przekaźnika na żywo (zmienna LIVE_URL); pusty = bez sprawdzania ogona.
 */
export async function fetchInput(base = DATA_BASE, live = process.env.LIVE_URL ?? '') {
  const raw = {};
  const errors = {};
  const json = {};
  let liveTail = null;
  let clock = null;
  await Promise.all([
    ...(live
      ? [
          fetchLive(live, raw).then(
            (v) => (liveTail = v),
            (e) => (errors[LIVE_FILE] = e instanceof Error ? e.message : String(e))
          ),
          fetchClock(live).then((v) => (clock = v)),
        ]
      : []),
    ...[...FILES.map((f) => [f, `${base}/${f}`]), [VERIFY_FILE, VERIFY_LATEST_URL], [LIQ_HISTORY_FILE, `${historyBaseOf(base)}/liq/index.json`]].map(async ([file, url]) => {
      try {
        const text = await fetchText(url);
        // Wynik weryfikacji to nie publikacja skanera — poza strażnikiem prywatności (linie raportu weryfikatora)
        if (file !== VERIFY_FILE) raw[file] = text;
        if (file.endsWith('.json') || file === VERIFY_FILE || file === LIQ_HISTORY_FILE) json[file] = JSON.parse(text);
      } catch (e) {
        errors[file] = e instanceof Error ? e.message : String(e);
      }
    }),
  ]);
  return {
    status: json['status.json'] ?? null,
    liqMap: json['liq-map/BTC.json'] ?? null,
    ledger: json['ledger/BTC/summary.json'] ?? null,
    liquidity: json['liquidity/BTC.json'] ?? null,
    lab: json['lab/BTC.json'] ?? null,
    whales: json['whales.json'] ?? null,
    markets: json['markets.json'] ?? null,
    liqHistory: json[LIQ_HISTORY_FILE] ?? null,
    verify: json[VERIFY_FILE] ?? null,
    live: liveTail,
    clock,
    raw,
    errors,
  };
}

async function main() {
  const now = Date.now();
  const result = assessHealth(await fetchInput(), now);
  const report = renderReport(result, now);
  console.log(report);
  if (process.env.HEALTH_REPORT_FILE) await writeFile(process.env.HEALTH_REPORT_FILE, report, 'utf8');
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `ok=${result.ok}\n`, 'utf8');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
