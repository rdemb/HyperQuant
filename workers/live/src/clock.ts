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
 * Uruchamia workflow przypisany do wyzwalacza `cron` na gałęzi main. Zwraca status odpowiedzi GitHub (204 = przyjęte)
 * albo null, gdy nie ma czego uruchomić (nieznany wyzwalacz, brak tokenu albo repozytorium).
 */
export async function onCron(cron: string, env: ClockEnv, fetchFn: typeof fetch = fetch): Promise<number | null> {
  const workflow = CLOCK[cron];
  if (!workflow || !env.GH_DISPATCH_TOKEN || !env.GH_REPO || !REPO.test(env.GH_REPO)) return null;
  try {
    const res = await fetchFn(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/${workflow}/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        // GitHub odrzuca żądania bez User-Agent
        'user-agent': 'hyperquant-clock',
      },
      body: JSON.stringify({ ref: 'main' }),
    });
    if (res.status !== 204) console.error(`[zegar] ${workflow}: GitHub odpowiedział ${res.status}`);
    return res.status;
  } catch (e) {
    console.error(`[zegar] ${workflow}: ${String(e)}`);
    return 0;
  }
}
