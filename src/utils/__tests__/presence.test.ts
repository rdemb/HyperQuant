import { describe, expect, it } from 'vitest';
import { type PresenceTag, aggregatePresence, isPresence, isPresenceTag, presenceCell, presenceTag, sourceOf } from '../presence';

const q = (s: string) => new URLSearchParams(s);

describe('puls: znacznik karty', () => {
  it('komórka 2°: zaokrąglenie do środka, bez −0, 180° jako −180°; poza zakresem — brak', () => {
    expect(presenceCell(52.2297, 21.0122)).toEqual([52, 22]);
    expect(presenceCell(-0.4, -0.9)).toEqual([0, 0]);
    expect(Object.is(presenceCell(-0.4, -0.9)![0], -0)).toBe(false);
    expect(presenceCell(10, 179.5)).toEqual([10, -180]);
    expect(presenceCell(91, 0)).toBeNull();
    expect(presenceCell(Number.NaN, 0)).toBeNull();
  });

  it('z obiektu cf: kraj i komórka; GPC (anon=1) — brak znacznika; nieznane źródło — other, brak — direct', () => {
    const cf = { country: 'PL', latitude: '50.06', longitude: '19.94', city: 'Kraków', postalCode: '30-001' };
    expect(presenceTag(cf, q('src=reddit'))).toEqual({ cell: [50, 20], cc: 'PL', src: 'reddit' });
    expect(presenceTag(cf, q('src=reddit&anon=1'))).toBeNull();
    expect(presenceTag(cf, q('src=evil.example'))).toMatchObject({ src: 'other' });
    expect(presenceTag(cf, q(''))).toMatchObject({ src: 'direct' });
    // Tor (T1) i nieznany kraj (XX) to dwuznakowe kody Cloudflare; śmieci — bez kraju; brak współrzędnych — bez komórki
    expect(presenceTag({ country: 'T1' }, q(''))).toEqual({ cell: null, cc: 'T1', src: 'direct' });
    expect(presenceTag({ country: 'pl<script>', latitude: 'x', longitude: '1' }, q(''))).toEqual({ cell: null, cc: null, src: 'direct' });
    expect(presenceTag(undefined, q('src=x'))).toEqual({ cell: null, cc: null, src: 'x' });
  });

  it('znacznik z gniazda przyjęty tylko w poprawnym kształcie', () => {
    expect(isPresenceTag({ cell: [52, 22], cc: 'PL', src: 'google' })).toBe(true);
    expect(isPresenceTag({ cell: null, cc: null, src: 'direct' })).toBe(true);
    expect(isPresenceTag({ cell: [52], cc: 'PL', src: 'google' })).toBe(false);
    expect(isPresenceTag({ cell: null, cc: 'POL', src: 'google' })).toBe(false);
    expect(isPresenceTag({ cell: null, cc: null, src: 'myspace' })).toBe(false);
    expect(isPresenceTag(null)).toBe(false);
  });
});

describe('puls: źródło wejścia z document.referrer', () => {
  it.each([
    ['', 'direct'],
    ['https://hyperquant.tech/#charts', 'direct'],
    ['https://www.google.com/', 'google'],
    ['https://www.google.co.uk/', 'google'],
    ['https://gemini.google.com/app', 'ai'],
    ['https://chatgpt.com/', 'ai'],
    ['https://t.co/abc', 'x'],
    ['https://x.com/someone/status/1', 'x'],
    ['https://l.facebook.com/l.php?u=x', 'facebook'],
    ['https://m.youtube.com/watch?v=1', 'youtube'],
    ['https://old.reddit.com/r/x', 'reddit'],
    ['https://github.com/rdemb/HyperQuant', 'github'],
    ['https://t.me/kanal', 'telegram'],
    ['https://duckduckgo.com/', 'duckduckgo'],
    ['https://www.bing.com/', 'bing'],
    ['https://notgoogle.com/', 'other'],
    ['https://forum.example.pl/watek', 'other'],
  ])('%s → %s', (ref, want) => {
    expect(sourceOf(ref, 'hyperquant.tech')).toBe(want);
  });
});

describe('puls: agregat', () => {
  const tag = (cell: [number, number] | null, cc: string | null, src: PresenceTag['src']): PresenceTag => ({ cell, cc, src });

  it('liczy karty, komórki, kraje i źródła; karta bez znacznika tylko w „online”; kolejność malejąco, remis alfabetycznie', () => {
    const p = aggregatePresence(
      [tag([52, 22], 'PL', 'google'), tag([52, 22], 'PL', 'x'), tag([40, -74], 'US', 'x'), tag(null, 'DE', 'direct'), null],
      1000,
      3,
      Array(30).fill(null)
    );
    expect(p).toMatchObject({ v: 1, asOf: 1000, online: 5, recent: 5 });
    expect(p.cells).toEqual([[52, 22, 2], [40, -74, 1]]);
    expect(p.countries).toEqual([['PL', 2], ['DE', 1], ['US', 1]]);
    expect(p.sources).toEqual([['x', 2], ['direct', 1], ['google', 1]]);
    expect(isPresence(p)).toBe(true);
  });

  it('strażnik odrzuca zły kształt', () => {
    const ok = aggregatePresence([], 1, 0, [null, 1]);
    expect(isPresence(ok)).toBe(true);
    expect(isPresence({ ...ok, online: -1 })).toBe(false);
    expect(isPresence({ ...ok, spark: [1.5] })).toBe(false);
    expect(isPresence({ ...ok, countries: [['pl', 1]] })).toBe(false);
    expect(isPresence({ ...ok, sources: [['myspace', 1]] })).toBe(false);
    expect(isPresence({ ...ok, cells: [[1, 2]] })).toBe(false);
    expect(isPresence({ ...ok, v: 2 })).toBe(false);
  });
});
