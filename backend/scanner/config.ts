/**
 * Konfiguracja skanera wyłącznie ze zmiennych środowiskowych (plik env istnieje tylko na serwerze).
 * W repo jest jedynie szablon z miejscami do uzupełnienia — żadnych adresów, ścieżek właściciela ani kluczy.
 */

import { type LiveConfig, TAIL_PUSH_S } from './liveTail.ts';

/** Domyślny budżet kolejki rynków głównych (wag/min): ok. 60 odczytów kont na minutę. */
export const ALT_WEIGHT_DEFAULT = 120;

export interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface GitConfig {
  /** Publiczne repo danych (SSH) albo ścieżka lokalna */
  remote: string;
  /** Klucz wdrożeniowy — wymagany dla zdalnego repo SSH */
  sshKey: string | null;
  everyS: number;
}

export interface ScannerConfig {
  coin: string;
  /** Budżet wag API Hyperliquid na minutę dla odczytów pozycji (limit giełdy 1200/min/IP — reszta dla innych usług) */
  weightPerMin: number;
  /** Osobny budżet wag na potwierdzenia likwidacji (`userFillsByTime`) — nie zabierają odczytów pozycji */
  liqWeightPerMin: number;
  /** Osobny budżet wag na prognozy dziennika, rynek HIP-4, archiwum świec (świece, funding) i rejestr rynków (co godzinę) */
  forecastWeightPerMin: number;
  /**
   * Budżet wag kolejki rynków głównych (odczyty kont dla map M1 innych rynków; 0 = wyłączona): domyślnie 120, najwyżej
   * tyle, ile zostaje do 800 po pozostałych budżetach
   */
  altWeightPerMin: number;
  /** Etap M2-0: budżet wag pomiaru pozycji HIP-3 giełdy `xyz` (0 = wyłączony, domyślnie); liczony w limicie 800 */
  xyzWeightPerMin: number;
  stateDir: string;
  outDir: string;
  publishEveryS: number;
  maxAddresses: number;
  /** Ile największych kont z publicznego rankingu dosiewać co 6 h (0 = wyłączone) */
  seedTop: number;
  /** Minimalna wartość konta do zasiewu, USD */
  seedMinUsd: number;
  r2: R2Config | null;
  /** Publikacja do publicznego repo danych na GitHubie (darmowa); null = wyłączona */
  git: GitConfig | null;
  /** Rejestrator historii taśmy i arkusza (gałąź `history` repo danych); null = wyłączony */
  history: { markets: string[]; keepDays: number } | null;
  /** Warstwa wielorybów: liczba największych kont z rankingu i własny budżet wag; null = wyłączona */
  whales: { top: number; weightPerMin: number } | null;
  /** Pomiar w cieniu M0 i przepływ minutowy K2 (jedno połączenie `trades` dla rynków rejestru); HQ_MARKETS_SHADOW=0 wyłącza */
  marketsShadow: boolean;
  /** Przekaźnik na żywo (workers/live): gorący ogon rejestratorów co kilka sekund; null = wyłączony */
  live: LiveConfig | null;
}

type Env = Record<string, string | undefined>;

function intIn(env: Env, key: string, def: number, lo: number, hi: number, errors: string[]): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return def;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < lo || v > hi) errors.push(`${key} musi być liczbą całkowitą w zakresie ${lo}–${hi}`);
  return v;
}

export function loadConfig(env: Env): { ok: true; config: ScannerConfig } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const stateDir = env.HQ_STATE_DIR ?? '';
  const outDir = env.HQ_OUT_DIR ?? '';
  if (!stateDir) errors.push('brak HQ_STATE_DIR (katalog stanu skanera)');
  if (!outDir) errors.push('brak HQ_OUT_DIR (katalog publikowanych plików)');
  const weightPerMin = intIn(env, 'HQ_WEIGHT_PER_MIN', 240, 30, 600, errors);
  const liqWeightPerMin = intIn(env, 'HQ_LIQ_WEIGHT_PER_MIN', 90, 30, 300, errors);
  const forecastWeightPerMin = intIn(env, 'HQ_FORECAST_WEIGHT_PER_MIN', 120, 30, 600, errors);
  const publishEveryS = intIn(env, 'HQ_PUBLISH_EVERY_S', 60, 15, 3600, errors);
  const maxAddresses = intIn(env, 'HQ_MAX_ADDRESSES', 50_000, 100, 500_000, errors);
  const seedTop = intIn(env, 'HQ_SEED_TOP', 5000, 0, 20_000, errors);
  const seedMinUsd = intIn(env, 'HQ_SEED_MIN_USD', 100_000, 0, 1_000_000_000, errors);
  const coin = (env.HQ_COIN ?? 'BTC').trim();
  if (!/^[A-Z0-9]{2,10}$/.test(coin)) errors.push('HQ_COIN: niepoprawny symbol rynku');

  const r2Keys = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;
  const present = r2Keys.filter((k) => (env[k] ?? '') !== '');
  let r2: R2Config | null = null;
  if (present.length === r2Keys.length) {
    r2 = {
      accountId: env.R2_ACCOUNT_ID!,
      bucket: env.R2_BUCKET!,
      accessKeyId: env.R2_ACCESS_KEY_ID!,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    };
  } else if (present.length > 0) {
    errors.push(`R2: podaj wszystkie zmienne ${r2Keys.join(', ')} albo żadnej (tryb lokalny)`);
  }

  let git: GitConfig | null = null;
  const gitRemote = (env.HQ_GIT_REMOTE ?? '').trim();
  if (gitRemote) {
    const sshKey = (env.HQ_GIT_SSH_KEY ?? '').trim() || null;
    const viaSsh = gitRemote.startsWith('git@') || gitRemote.startsWith('ssh://');
    if (viaSsh && !sshKey) errors.push('HQ_GIT_REMOTE przez SSH wymaga HQ_GIT_SSH_KEY (ścieżka do klucza wdrożeniowego)');
    git = { remote: gitRemote, sshKey, everyS: intIn(env, 'HQ_GIT_EVERY_S', 120, 60, 3600, errors) };
  }

  const markets = (env.HQ_HISTORY_MARKETS ?? '').split(',').map((m) => m.trim()).filter(Boolean);
  if (markets.some((m) => !/^[A-Z0-9]{2,10}$/.test(m)) || new Set(markets).size !== markets.length) errors.push('HQ_HISTORY_MARKETS: lista symboli rynków po przecinku, bez powtórzeń');
  const keepDays = intIn(env, 'HQ_HISTORY_DAYS', 7, 1, 30, errors);
  const history = markets.length > 0 ? { markets, keepDays } : null;
  const whaleTop = intIn(env, 'HQ_WHALE_TOP', 0, 0, 1000, errors);
  const whaleWeight = intIn(env, 'HQ_WHALE_WEIGHT_PER_MIN', 200, 30, 600, errors);
  const whales = whaleTop > 0 ? { top: whaleTop, weightPerMin: whaleWeight } : null;
  // Razem najwyżej 2/3 limitu giełdy na IP — reszta dla innych usług na tym serwerze
  if (weightPerMin + liqWeightPerMin + forecastWeightPerMin + (whales?.weightPerMin ?? 0) > 800)
    errors.push('HQ_WEIGHT_PER_MIN + HQ_LIQ_WEIGHT_PER_MIN + HQ_FORECAST_WEIGHT_PER_MIN + HQ_WHALE_WEIGHT_PER_MIN: razem najwyżej 800 wag/min');

  const marketsShadow = intIn(env, 'HQ_MARKETS_SHADOW', 1, 0, 1, errors) === 1;
  // Kolejka rynków głównych (mapy M1): domyślnie 120 wag/min, ale najwyżej tyle, ile zostaje do 800 — istniejąca
  // konfiguracja z większymi budżetami nie przestaje działać; poniżej 30 albo bez pomiaru rynków — wyłączona
  const others = weightPerMin + liqWeightPerMin + forecastWeightPerMin + (whales?.weightPerMin ?? 0);
  // M2-0: pomiar HIP-3 tylko na jawne życzenie; jego budżet pomniejsza to, co zostaje kolejce rynków głównych
  const xyzWeightPerMin = marketsShadow ? intIn(env, 'HQ_XYZ_WEIGHT_PER_MIN', 0, 0, 300, errors) : 0;
  const altLeft = Math.min(ALT_WEIGHT_DEFAULT, Math.max(0, 800 - others - xyzWeightPerMin));
  const altWeightPerMin = marketsShadow ? intIn(env, 'HQ_ALT_WEIGHT_PER_MIN', altLeft >= 30 ? altLeft : 0, 0, 300, errors) : 0;
  if (others <= 800 && others + altWeightPerMin > 800) errors.push(`HQ_ALT_WEIGHT_PER_MIN: razem z pozostałymi budżetami najwyżej 800 wag/min (zostaje ${800 - others})`);
  else if (others <= 800 && others + altWeightPerMin + xyzWeightPerMin > 800)
    errors.push(`HQ_XYZ_WEIGHT_PER_MIN: razem z pozostałymi budżetami najwyżej 800 wag/min (zostaje ${Math.max(0, 800 - others - altWeightPerMin)})`);

  // Przekaźnik ogona: adres i token razem albo wcale; ogon pochodzi z rejestratorów historii
  const liveUrl = (env.HQ_LIVE_URL ?? '').trim().replace(/\/+$/, '');
  const liveToken = (env.HQ_LIVE_TOKEN ?? '').trim();
  // Najczęściej co 3 s: 28 800 żądań na dobę; z synchronizacją serwera powiadomień (co 3 s, też 28 800) zostaje zapas na
  // odczyty przeglądarek w darmowym limicie Cloudflare (100 000 na dobę na konto)
  const liveEveryS = intIn(env, 'HQ_LIVE_EVERY_S', TAIL_PUSH_S, 3, 60, errors);
  let live: LiveConfig | null = null;
  if (liveUrl || liveToken) {
    if (!/^https:\/\/[^\s/]+(\/\S*)?$/.test(liveUrl) || liveToken.length < 32) errors.push('HQ_LIVE_URL (https) i HQ_LIVE_TOKEN (co najmniej 32 znaki): podaj oba albo żadne');
    else if (!history) errors.push('HQ_LIVE_URL wymaga HQ_HISTORY_MARKETS (ogon pochodzi z rejestratora historii)');
    else live = { url: liveUrl, token: liveToken, everyS: liveEveryS };
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, config: { coin, weightPerMin, liqWeightPerMin, forecastWeightPerMin, altWeightPerMin, xyzWeightPerMin, stateDir, outDir, publishEveryS, maxAddresses, seedTop, seedMinUsd, r2, git, history, whales, marketsShadow, live } };
}
