import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Presence } from '../../utils/presence';

const state: { p: Presence | null } = { p: null };
vi.mock('../../state/presence', () => ({ usePresence: () => state.p }));
const { PulsOkno, PulsPigulka } = await import('../Puls');

const pulse = (asOf: number): Presence => ({
  v: 1,
  asOf,
  online: 5,
  recent: 9,
  spark: [null, 2, 5],
  // Dwie komórki 2° w tym samym heksie mapy sesji (52°, 20–22°) i jedna w Nowym Jorku
  cells: [[52, 22, 2], [52, 21, 1], [40, -74, 1]],
  countries: [['PL', 3], ['US', 1]],
  sources: [['x', 2], ['direct', 1], ['ai', 1]],
});

describe('Puls: pigułka i okno', () => {
  beforeEach(() => {
    state.p = null;
  });

  it('pigułka: bez pulsu albo z nieaktualnym (> 3 min) — nic; z bieżącym — liczba kart', () => {
    expect(renderToStaticMarkup(<PulsPigulka />)).toBe('');
    state.p = pulse(Date.now() - 4 * 60_000);
    expect(renderToStaticMarkup(<PulsPigulka />)).toBe('');
    state.p = pulse(Date.now());
    const html = renderToStaticMarkup(<PulsPigulka />);
    expect(html).toContain('data-puls');
    expect(html).toContain('Puls HyperQuant: 5 otwartych kart teraz');
  });

  it('okno: liczby, mapa z komórkami w heksach, kraje i źródła po polsku, opis prywatności', () => {
    state.p = pulse(Date.now());
    const html = renderToStaticMarkup(<PulsOkno onClose={() => {}} />);
    expect(html).toContain('role="dialog"');
    expect(html).toMatch(/Otwarte karty teraz[\s\S]*>5</);
    expect(html).toMatch(/Połączenia w 30 min[\s\S]*>9</);
    const karty = html.match(/<g class="hq-puls-karty">([\s\S]*?)<\/g>/)![1];
    expect(karty.match(/<path/g)).toHaveLength(2);
    for (const s of ['Polska', 'Stany Zjednoczone', 'Bezpośrednio', 'Asystenci AI', 'X', 'Azja', 'Londyn', 'Nowy Jork', 'nie osoby', 'Global Privacy Control']) expect(html).toContain(s);
    expect(html).toContain('data-aktywna');
    // Każde miejsce z kartami ma pulsujący pierścień; giełdy to romby z etykietą od strony oceanu (Londyn w lewo)
    expect(html.match(/<g class="hq-puls-pingi">([\s\S]*?)<\/g>/)![1].match(/<circle/g)).toHaveLength(2);
    expect(html).toMatch(/data-strona="left"[^>]*>[\s\S]*?Londyn/);
    expect(html).toContain('otwarte karty (okolica ok. 200 km)');
  });

  it('okno bez pulsu: komunikat zamiast liczb', () => {
    expect(renderToStaticMarkup(<PulsOkno onClose={() => {}} />)).toContain('Puls chwilowo niedostępny');
  });
});
