import { type ClockEnv, onCron } from './clock.ts';
import { type Env, LiveTail, handle } from './tail.ts';

/**
 * Wejście Workera: obsługa żądań i klasa obiektu przekaźnika (logika i testy: tail.ts) oraz zegar zadań GitHub Actions
 * z wyzwalaczy czasowych (clock.ts).
 */
export { LiveTail };
export default {
  fetch: (req: Request, env: Env): Promise<Response> => handle(req, env),
  scheduled: (event: { cron: string }, env: Env & ClockEnv, ctx: { waitUntil(p: Promise<unknown>): void }): void => ctx.waitUntil(onCron(event.cron, env)),
};
