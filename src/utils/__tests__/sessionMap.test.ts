import { describe, expect, it } from 'vitest';
import { COLS, HEX_R, LAND, MAP_H, ROWS, hexCenter, hexOf, hexPath, isNight, project, subsolar, terminatorPath } from '../sessionMap';

const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

describe('mapa sesji: siatka heksów', () => {
  it('punkt trafia do heksu, którego środek jest najbliżej (najwyżej promień heksu); poza pasem mapy — brak', () => {
    for (let i = 0; i < 2000; i++) {
      // Pas w całości pokryty heksami (brzegi górny i dolny mają szczeliny między czubkami heksów)
      const lat = -54 + ((i * 37) % 128) + (i % 7) / 7;
      const lon = -180 + ((i * 53) % 360) + (i % 11) / 11;
      const h = hexOf(lat, lon)!;
      const c = hexCenter(h % COLS, Math.floor(h / COLS));
      const p = project(lat, lon);
      const dx = Math.abs(c.x - p.x);
      expect(Math.hypot(Math.min(dx, 360 - dx), c.y - p.y), `${lat},${lon}`).toBeLessThanOrEqual(HEX_R + 1e-9);
    }
    expect(hexOf(85, 0)).toBeNull();
    expect(hexOf(-70, 0)).toBeNull();
    expect(hexOf(Number.NaN, 0)).toBeNull();
  });

  it('maska lądu: miasta na lądzie, środek oceanów pusty; heks ma 6 wierzchołków', () => {
    const land = new Set(LAND);
    for (const [lat, lon] of [[52.23, 21.01], [40.71, -74.01], [35.68, 139.69], [51.51, -0.13], [-33.87, 151.21], [-23.55, -46.63], [1.35, 103.82]]) expect(land.has(hexOf(lat, lon)!), `${lat},${lon}`).toBe(true);
    for (const [lat, lon] of [[30, -40], [0, -150], [-30, 80], [10, -30]]) expect(land.has(hexOf(lat, lon)!), `${lat},${lon}`).toBe(false);
    expect(LAND.length).toBeGreaterThan(0.25 * ROWS * COLS);
    expect(LAND.length).toBeLessThan(0.45 * ROWS * COLS);
    expect(hexPath(0).match(/[ML]/g)).toHaveLength(6);
  });
});

describe('mapa sesji: dzień i noc', () => {
  it('punkt podsłoneczny: deklinacja przy przesileniach i równonocy, długość z równaniem czasu (±0,5°)', () => {
    const eq = subsolar(Date.UTC(2026, 2, 20, 12));
    near(eq.lat, 0, 0.6);
    near(eq.lon, 1.9, 0.5); // marzec: zegar słoneczny spóźnia się ~7,5 min — Słońce jeszcze na wschód od Greenwich
    const june = subsolar(Date.UTC(2026, 5, 21, 12));
    near(june.lat, 23.43, 0.1);
    near(june.lon, 0.4, 0.5);
    near(subsolar(Date.UTC(2026, 11, 21, 12)).lat, -23.43, 0.1);
    near(subsolar(Date.UTC(2026, 10, 3, 12)).lon, -4.1, 0.5); // listopad: zegar słoneczny śpieszy się ~16 min
    near(subsolar(Date.UTC(2026, 5, 21, 0)).lon, 180.4 - 360, 0.5);
  });

  it('noc: 21 czerwca 12:00 UTC w Londynie dzień, w Tokio i Sydney noc; linia dnia i nocy w pasie mapy', () => {
    const sun = subsolar(Date.UTC(2026, 5, 21, 12));
    expect(isNight(51.5, -0.1, sun)).toBe(false);
    expect(isNight(35.7, 139.7, sun)).toBe(true);
    expect(isNight(-33.9, 151.2, sun)).toBe(true);
    const d = terminatorPath(sun);
    const pts = [...d.matchAll(/[ML]([\d.-]+),([\d.-]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(pts).toHaveLength(181);
    expect(pts.every(([x, y]) => x >= 0 && x <= 360 && y >= 0 && y <= MAP_H)).toBe(true);
    expect(terminatorPath(subsolar(Date.UTC(2026, 2, 20, 14, 46)))).not.toContain('NaN');
  });
});
