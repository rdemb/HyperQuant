/**
 * Generator maski lądu mapy sesji Pulsu (`src/utils/landHex.ts`): heks siatki `src/utils/sessionMap.ts` jest lądem, gdy
 * lądem jest jego środek albo którykolwiek z 6 punktów w 0,6 promienia (wyspy i wybrzeża nie znikają). Kontury: Natural
 * Earth 110m (domena publiczna) z pakietu world-atlas. Uruchamiać tylko po zmianie siatki:
 *
 *   npx tsx scripts/geo/land-hex.ts [plik land-110m.json]
 *
 * Bez argumentu pobiera plik z jsDelivr (world-atlas@2.0.2).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { geoContains } from 'd3-geo';
import { COLS, GRID, HEX_R, ROWS, hexCenter } from '../../src/utils/sessionMap.ts';

const SOURCE = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-110m.json';

type Pt = [number, number];
interface Topology {
  transform: { scale: Pt; translate: Pt };
  arcs: Pt[][];
  objects: { land: { geometries: { type: string; arcs: number[][][] }[] } };
}

/** TopoJSON (kwantyzowany, łuki delta) → wielokąty GeoJSON. */
function landFeature(topo: Topology) {
  const { scale, translate } = topo.transform;
  const arcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]): Pt => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
  const arc = (i: number) => (i >= 0 ? arcs[i] : arcs[~i].slice().reverse());
  const ring = (ids: number[]) => ids.flatMap((i, k) => (k ? arc(i).slice(1) : arc(i)));
  const polygons = topo.objects.land.geometries.flatMap((g) => (g.type === 'MultiPolygon' ? g.arcs.map((poly) => poly.map((r) => ring(r as unknown as number[]))) : []));
  return { type: 'Feature' as const, properties: {}, geometry: { type: 'MultiPolygon' as const, coordinates: polygons } };
}

const text = process.argv[2] ? readFileSync(process.argv[2], 'utf8') : await (await fetch(SOURCE)).text();
const land = landFeature(JSON.parse(text) as Topology);
const bits = new Uint8Array(Math.ceil((ROWS * COLS) / 8));
let n = 0;
for (let row = 0; row < ROWS; row++) {
  for (let col = 0; col < COLS; col++) {
    const { x, y } = hexCenter(col, row);
    const samples: Pt[] = [[x, y]];
    for (let k = 0; k < 6; k++) {
      const a = ((60 * k - 30) * Math.PI) / 180;
      samples.push([x + 0.6 * HEX_R * Math.cos(a), y + 0.6 * HEX_R * Math.sin(a)]);
    }
    if (samples.some(([sx, sy]) => geoContains(land, [Math.min(180, sx - 180), GRID.latTop - sy]))) {
      const i = row * COLS + col;
      bits[i >> 3] |= 1 << (i & 7);
      n++;
    }
  }
}
const out = `// Wygenerowane przez scripts/geo/land-hex.ts — nie edytuj ręcznie.
/**
 * Maska lądu siatki mapy sesji (bit i = heks i = rząd · ${COLS} + kolumna, rzędy od ${GRID.latTop}° N): ${n} heksów lądu
 * z ${ROWS * COLS}. Kontury: Natural Earth 110m (domena publiczna) przez world-atlas 2.0.2.
 */
export const LAND_HEX =
  '${Buffer.from(bits).toString('base64')}';
`;
writeFileSync(new URL('../../src/utils/landHex.ts', import.meta.url), out);
console.log(`landHex.ts: ${n} heksów lądu z ${ROWS * COLS} (${ROWS} rzędów × ${COLS} kolumn)`);
