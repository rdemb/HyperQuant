import { describe, expect, it } from 'vitest';
import { CLOCK, onCron } from '../src/clock.ts';

function recorder(status = 204, fail = false) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (fail) throw new Error('sieć');
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { calls, fn };
}
const env = { GH_DISPATCH_TOKEN: 'github_pat_test', GH_REPO: 'rdemb/HyperQuant' };

describe('zegar zadań GitHub Actions', () => {
  it('wyzwalacz co 30 min uruchamia nadzór danych, co 6 h weryfikację dziennika: workflow_dispatch na main z tokenem', async () => {
    const r = recorder();
    expect(await onCron('*/30 * * * *', env, r.fn)).toBe(204);
    expect(await onCron('23 */6 * * *', env, r.fn)).toBe(204);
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

  it('bez tokenu, z nieznanym wyzwalaczem albo złym repozytorium — nic; błąd GitHub albo sieci — status bez wyjątku', async () => {
    const r = recorder();
    expect(await onCron('*/30 * * * *', { GH_REPO: 'rdemb/HyperQuant' }, r.fn)).toBeNull();
    expect(await onCron('0 0 * * *', env, r.fn)).toBeNull();
    expect(await onCron('*/30 * * * *', { ...env, GH_REPO: 'zły/../adres' }, r.fn)).toBeNull();
    expect(r.calls).toHaveLength(0);
    expect(await onCron('*/30 * * * *', env, recorder(401).fn)).toBe(401);
    expect(await onCron('*/30 * * * *', env, recorder(204, true).fn)).toBe(0);
  });

  it('wyzwalacze w wrangler.toml to dokładnie klucze CLOCK', async () => {
    const { readFileSync } = await import('node:fs');
    const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    const crons = JSON.parse(/crons = (\[.*\])/.exec(toml)![1]) as string[];
    expect(crons.sort()).toEqual(Object.keys(CLOCK).sort());
  });
});
