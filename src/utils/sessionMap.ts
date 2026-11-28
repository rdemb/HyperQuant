import { LAND_HEX } from './landHex';

/**
 * Mapa sesji Pulsu: świat jako siatka heksów (odwzorowanie walcowe równoodległościowe, stopnie = jednostki rysunku),
 * maska lądu z Natural Earth 110m (`scripts/geo/land-hex.ts` → `landHex.ts`), dzień i noc z punktu podsłonecznego.
 * Same funkcje czyste — rysuje `shell/Puls.tsx`.
 */

/** Górna i dolna szerokość mapy (bez Antarktydy i dalekiej Arktyki) oraz szerokość heksu w stopniach długości. */
export const GRID = { latTop: 76, latBottom: -56, hexW: 2.4 } as const;
/** Promień heksu (środek → wierzchołek) i odstęp rzędów: heksy „ostrym czubkiem do góry”, rzędy nieparzyste przesunięte. */
export const HEX_R = GRID.hexW / Math.sqrt(3);
export const ROW_H = 1.5 * HEX_R;
export const COLS = Math.round(360 / GRID.hexW);
export const ROWS = Math.floor((GRID.latTop - GRID.latBottom - HEX_R) / ROW_H) + 1;
/** Wymiary rysunku (viewBox): 360° i pół heksu przesunięcia rzędów nieparzystych × wysokość pasa szerokości. */
export const MAP_W = 360 + GRID.hexW / 2;
export const MAP_H = GRID.latTop - GRID.latBottom;

/** Środek heksu w jednostkach rysunku. */
export function hexCenter(col: number, row: number): { x: number; y: number } {
  return { x: GRID.hexW * (col + 0.5 + (row % 2) * 0.5), y: HEX_R + row * ROW_H };
}

/** Punkt geograficzny → jednostki rysunku. */
export const project = (lat: number, lon: number): { x: number; y: number } => ({ x: lon + 180, y: GRID.latTop - lat });

/** Środek heksu jako [szer., dł.]. */
export function hexLatLon(col: number, row: number): [number, number] {
  const { x, y } = hexCenter(col, row);
  return [GRID.latTop - y, x - 180];
}

/** Indeks heksu (rząd · COLS + kolumna) najbliższego punktowi — tego, który go zawiera; poza pasem mapy — null. */
export function hexOf(lat: number, lon: number): number | null {
  const { x, y } = project(lat, lon);
  if (!Number.isFinite(x) || !Number.isFinite(y) || y < -HEX_R || y > MAP_H + HEX_R || x < 0 || x > 360) return null;
  const r0 = Math.round((y - HEX_R) / ROW_H);
  let best: number | null = null;
  let bestD = Infinity;
  for (let row = Math.max(0, r0 - 1); row <= Math.min(ROWS - 1, r0 + 1); row++) {
    // Siatka zawija się na antypołudniku: kolumna −1 rzędu nieparzystego to ostatnia kolumna
    const col = (((Math.round(x / GRID.hexW - 0.5 - (row % 2) * 0.5) % COLS) + COLS) % COLS);
    const c = hexCenter(col, row);
    const dx = Math.abs(c.x - x);
    const d = Math.min(dx, 360 - dx) ** 2 + (c.y - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = row * COLS + col;
    }
  }
  return best;
}

/** Bajty maski (bit i = heks i) → indeksy heksów lądu. */
export function decodeMask(base64: string): number[] {
  const bin = atob(base64);
  const out: number[] = [];
  for (let i = 0; i < bin.length; i++) {
    const b = bin.charCodeAt(i);
    for (let k = 0; k < 8; k++) if (b & (1 << k)) out.push(i * 8 + k);
  }
  return out.filter((i) => i < ROWS * COLS);
}

/** Indeksy heksów lądu (raz na moduł). */
export const LAND: readonly number[] = decodeMask(LAND_HEX);

/** Kontur heksu (ścieżka SVG) o promieniu `scale · HEX_R` — odstęp między heksami daje wygląd siatki terminala. */
export function hexPath(index: number, scale = 0.86): string {
  const { x, y } = hexCenter(index % COLS, Math.floor(index / COLS));
  const r = HEX_R * scale;
  let d = '';
  for (let i = 0; i < 6; i++) {
    const a = ((60 * i - 30) * Math.PI) / 180;
    d += `${i ? 'L' : 'M'}${(x + r * Math.cos(a)).toFixed(2)},${(y + r * Math.sin(a)).toFixed(2)}`;
  }
  return `${d}Z`;
}

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const wrap180 = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

/**
 * Punkt podsłoneczny w chwili `t` (algorytm przybliżony U.S. Naval Observatory, dokładność ułamka stopnia — wystarcza do
 * linii dnia i nocy): deklinacja Słońca i długość, na której jest teraz prawdziwe południe słoneczne.
 */
export function subsolar(t: number): { lat: number; lon: number } {
  const d = (t - Date.UTC(2000, 0, 1, 12)) / DAY_MS;
  const g = (357.529 + 0.98560028 * d) * RAD;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(L)) / RAD;
  // Równanie czasu w stopniach (średnia długość − rektascensja); południe prawdziwe: 15° na godzinę od 12:00 UTC
  const eqTime = wrap180(q - ra);
  const hUtc = (((t % DAY_MS) + DAY_MS) % DAY_MS) / 3_600_000;
  return { lat: dec, lon: wrap180(15 * (12 - hUtc) - eqTime) };
}

/** Czy w punkcie jest noc (Słońce pod horyzontem). */
export function isNight(lat: number, lon: number, sun: { lat: number; lon: number }): boolean {
  return Math.sin(lat * RAD) * Math.sin(sun.lat * RAD) + Math.cos(lat * RAD) * Math.cos(sun.lat * RAD) * Math.cos((lon - sun.lon) * RAD) < 0;
}

/** Linia dnia i nocy (ścieżka SVG, co 2° długości) przycięta do pasa mapy. */
export function terminatorPath(sun: { lat: number; lon: number }): string {
  // Przy równonocy tan(dek.) → 0: linia staje się pionowa; mały kąt zachowuje kształt bez dzielenia przez zero
  const dec = Math.abs(sun.lat) < 0.05 ? (sun.lat < 0 ? -0.05 : 0.05) : sun.lat;
  let d = '';
  for (let lon = -180; lon <= 180; lon += 2) {
    const lat = Math.atan(-Math.cos((lon - sun.lon) * RAD) / Math.tan(dec * RAD)) / RAD;
    const { x, y } = project(Math.max(GRID.latBottom, Math.min(GRID.latTop, lat)), lon);
    d += `${lon === -180 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
  }
  return d;
}
