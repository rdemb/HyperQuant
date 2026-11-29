import { describe, expect, it } from 'vitest';
import { CLOCK, onCron } from '../src/clock.ts';

function recorder(status = 204, fail: string | null = null, body: string | null = null) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (fail) throw new Error(fail);
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { calls, fn };
}
const env = { GH_DISPATCH_TOKEN: 'github_pat_test', GH_REPO: 'rdemb/HyperQuant' };
const AT = Date.UTC(2026, 10, 29, 9, 0, 0);
const now = () => AT;

describe('zegar zadań GitHub Actions', () => {
  it('wyzwalacz co 30 min uruchamia nadzór danych, co 6 h weryfikację dziennika: workflow_dispatch na main z tokenem', async () => {
    const r = recorder();
    expect(await onCron('*/30 * * * *', env, r.fn, now)).toEqual({ workflow: 'data-health.yml', at: AT, status: 204, note: null });
    expect((await onCron('23 */6 * * *', env, r.fn, now))?.status).toBe(204);
    expect(r.calls.map((c) => c.url)).toEqual([
      'https://api.github.com/repos/rdemb/HyperQuant/actions/workflows/data-health.yml/dispatches',
      'https://api.github.com/repos/rdemb/HyperQuant/actions/workflows/ledger-verify.yml/dispatches',
    ]);
    const h = r.calls[0].init.headers as Record<string, string>;
    expect(r.calls[0].init.method).toBe('POST');
    expect(h.authorization).toBe('Bearer github_pat_test');
    expect(h['user-agent']).toBe('hyperquant-clock');
    expect(JSON.parse(String(r.calls[0].init.body))).toEqual({ ref: 'main' });
    expect(Object.values(CLOCK).sort()).toEqual(['data-health.yml', 'ledger-verify.yml']);
  });

  it('nieznany wyzwalacz — nic; bez tokenu albo ze złym repozytorium — bez wywołania, wynik ze statusem null', async () => {
    const r = recorder();
    expect(await onCron('0 0 * * *', env, r.fn)).toBeNull();
    expect((await onCron('*/30 * * * *', { GH_REPO: 'rdemb/HyperQuant' }, r.fn, now))?.status).toBeNull();
    expect(await onCron('*/30 * * * *', { ...env, GH_REPO: 'zły/../adres' }, r.fn, now)).toMatchObject({ workflow: 'data-health.yml', status: null });
    expect(r.calls).toHaveLength(0);
  });

  it('odmowa GitHub: status i komunikat do podglądu; błąd sieci — status 0; token nigdy w komunikacie', async () => {
    const denied = JSON.stringify({ message: 'Resource not accessible by personal access token', status: '403' });
    expect(await onCron('*/30 * * * *', env, recorder(403, null, denied).fn, now)).toEqual({
      workflow: 'data-health.yml',
      at: AT,
      status: 403,
      note: 'Resource not accessible by personal access token',
    });
    expect(await onCron('*/30 * * * *', env, recorder(502, null, '<html>bad gateway</html>').fn, now)).toMatchObject({ status: 502, note: null });
    const net = await onCron('*/30 * * * *', env, recorder(204, 'odmowa dla github_pat_test\n przy połączeniu').fn, now);
    expect(net).toMatchObject({ status: 0, note: 'Error: odmowa dla *** przy połączeniu' });
    expect(JSON.stringify(net)).not.toContain('github_pat_test');
    const long = await onCron('*/30 * * * *', env, recorder(422, null, JSON.stringify({ message: 'x'.repeat(500) })).fn, now);
    expect(long?.note).toHaveLength(200);
  });

  it('wyzwalacze w wrangler.toml to dokładnie klucze CLOCK', async () => {
    const { readFileSync } = await import('node:fs');
    const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    const crons = JSON.parse(/crons = (\[.*\])/.exec(toml)![1]) as string[];
    expect(crons.sort()).toEqual(Object.keys(CLOCK).sort());
  });
});
