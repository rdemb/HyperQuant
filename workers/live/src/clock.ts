/**
 * Zegar zadań GitHub Actions: harmonogram GitHub jest „best-effort” i w praktyce gubi większość przebiegów (28.11.2026:
 * nadzór danych ustawiony co 30 min szedł co 4–5 h, niezależna weryfikacja dziennika ustawiona co 6 h — co 11–12 h).
 * Wyzwalacze czasowe Cloudflare (darmowe, w tym samym Workerze co przekaźnik) uruchamiają te zadania przez
 * `workflow_dispatch`. Zegar stoi poza serwerem skanera, więc nadzór działa także wtedy, gdy serwer padnie.
 *
 * Token (sekret Workera GH_DISPATCH_TOKEN) to token GitHub z jednym uprawnieniem: Actions (odczyt i zapis) w jednym
 * repozytorium. Bez tokenu albo repozytorium zegar nic nie robi — zostaje harmonogram GitHub.
 */

/** Wyrażenie cron wyzwalacza (wrangler.toml) → plik workflow uruchamiany o tej porze. */
export const CLOCK: Readonly<Record<string, string>> = {
  '*/30 * * * *': 'data-health.yml',
  '23 */6 * * *': 'ledger-verify.yml',
};

export interface ClockEnv {
  /** Sekret Workera: token GitHub z uprawnieniem Actions (odczyt i zapis) do repozytorium GH_REPO */
  GH_DISPATCH_TOKEN?: string;
  /** Repozytorium „właściciel/nazwa” (zmienna w wrangler.toml) */
  GH_REPO?: string;
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Ostatnie uruchomienie zegara dla jednego workflow — publicznie pod GET /v1/clock (bez tokenu: sama odpowiedź GitHub),
 * żeby odrzucone wywołanie było widać bez dziennika Cloudflare.
 */
export interface ClockRun {
  workflow: string;
  /** Chwila wywołania (ms) */
  at: number;
  /** Status odpowiedzi GitHub (204 — przyjęte), 0 — błąd sieci, null — brak tokenu albo repozytorium */
  status: number | null;
  /** Komunikat GitHub (pole `message`, np. „Bad credentials”) albo błąd sieci, do 200 znaków; przy 204 — null */
  note: string | null;
}

const MAX_NOTE = 200;

/** Komunikat do publicznego podglądu: jeden wiersz, przycięty, bez tokenu (gdyby trafił do treści błędu). */
function clip(text: string, token: string): string {
  return text.split(token).join('***').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
}

/**
 * Uruchamia workflow przypisany do wyzwalacza `cron` na gałęzi main. Zwraca wynik do podglądu albo null przy nieznanym
 * wyzwalaczu; bez tokenu albo repozytorium — wynik ze statusem null (zegar milczy, zostaje harmonogram GitHub).
 */
export async function onCron(cron: string, env: ClockEnv, fetchFn: typeof fetch = fetch, now: () => number = Date.now): Promise<ClockRun | null> {
  const workflow = CLOCK[cron];
  if (!workflow) return null;
  const at = now();
  const token = env.GH_DISPATCH_TOKEN ?? '';
  if (!token || !env.GH_REPO || !REPO.test(env.GH_REPO)) return { workflow, at, status: null, note: 'brak sekretu GH_DISPATCH_TOKEN albo zmiennej GH_REPO' };
  try {
    const res = await fetchFn(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/${workflow}/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        // GitHub odrzuca żądania bez User-Agent
        'user-agent': 'hyperquant-clock',
      },
      body: JSON.stringify({ ref: 'main' }),
    });
    if (res.status === 204) return { workflow, at, status: 204, note: null };
    let message: unknown = null;
    try {
      message = ((await res.json()) as { message?: unknown }).message;
    } catch {
      // treść bez JSON
    }
    const note = typeof message === 'string' ? clip(message, token) : null;
    console.error(`[zegar] ${workflow}: GitHub odpowiedział ${res.status}${note ? ` (${note})` : ''}`);
    return { workflow, at, status: res.status, note };
  } catch (e) {
    const note = clip(String(e), token);
    console.error(`[zegar] ${workflow}: ${note}`);
    return { workflow, at, status: 0, note };
  }
}
