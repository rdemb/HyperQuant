import type { IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';
import { LIQ_SNAP_MAX_MS } from '../../../utils/liqHistory';
import { buildHeatLut } from '../../orderflow/heatColor';
import type { LiqColumn } from '../store/liqHeat';
import type { ProBar } from '../store/proStore';
import { type Geometry, HEAT_CONTRAST, heatNorm, paintFrame, paneGeometry, xOfTime } from './liquidity';
import type { HeatContrast } from './settings';
import { PRO } from './theme';

/**
 * Heatmapa likwidacji w czasie pod świecami: kolumny z migawek map skanera (co 5 min, najnowsza z bieżącej mapy),
 * w każdej kubełki ceny likwidacji z nominałem w USD. Longi (przymusowa sprzedaż) w kolorze sprzedaży, shorty
 * (przymusowe kupno) w kolorze kupna, natężenie z jednej skali dla obu stron w widocznym zakresie. Kolumna trwa do
 * następnej migawki, najwyżej LIQ_SNAP_MAX_MS: dłuższa przerwa (restart skanera, mapa poniżej progów) zostaje pusta.
 */

/** Rampa jednej strony: przezroczysty dół, potem kolor strony coraz mocniej kryjący. */
const sideRamp = (color: string) => [
  { t: 0, color, alpha: 0 },
  { t: 0.15, color, alpha: 0.18 },
  { t: 1, color, alpha: 0.85 },
];

export class LiqHeatLayer implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private on = false;
  private bars: readonly ProBar[] = [];
  private ms = 60_000;
  private now = 0;
  private cols: readonly LiqColumn[] = [];
  private version = -1;
  private contrast: keyof typeof HEAT_CONTRAST = 'med';
  private geo: Geometry | null = null;
  private readonly tex = document.createElement('canvas');
  private texKey = '';
  private luts: { key: string; long: Uint32Array; short: Uint32Array } = { key: '', long: new Uint32Array(256), short: new Uint32Array(256) };
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const heat: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          if (!this.on || !this.render(Math.ceil(mediaSize.width), Math.ceil(mediaSize.height))) return;
          context.imageSmoothingEnabled = false;
          context.drawImage(this.tex, 0, 0);
        }),
    };
    this.views = [{ zOrder: () => 'bottom', renderer: () => heat }];
  }

  attached(p: SeriesAttachedParameter<Time>): void {
    this.chart = p.chart;
    this.series = p.series;
    this.requestUpdate = p.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {
    this.geo = this.on ? paneGeometry(this.chart, this.series, this.bars, this.now) : null;
  }

  setOn(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.requestUpdate?.();
  }

  setContrast(c: HeatContrast | undefined): void {
    const next = c ?? 'med';
    if (next === this.contrast) return;
    this.contrast = next;
    this.requestUpdate?.();
  }

  /** Świece wykresu, zegar i kolumny z wersją historii (nowa wersja — pełne przemalowanie). */
  setData(bars: readonly ProBar[], intervalMs: number, now: number, cols: readonly LiqColumn[], version: number): void {
    this.bars = bars;
    this.ms = intervalMs;
    this.now = now;
    this.cols = cols;
    this.version = version;
    this.requestUpdate?.();
  }

  /** Kolumny w zakresie widoku: ostatnia sprzed lewej krawędzi (sięga w widok) i wszystkie do prawej. */
  private visible(g: Geometry): readonly LiqColumn[] {
    const c = this.cols;
    let i = 0;
    while (i < c.length && c[i].t < g.tFrom) i++;
    return c.slice(Math.max(0, i - 1)).filter((x) => x.t < g.tTo);
  }

  private render(W: number, H: number): boolean {
    const g = this.geo;
    if (!g || !(W > 0) || !(H > 0) || this.cols.length === 0) return false;
    const ctx = this.tex.getContext('2d');
    if (!ctx) return false;
    const lutKey = `${PRO.sellInk}|${PRO.buyInk}`;
    if (lutKey !== this.luts.key) this.luts = { key: lutKey, long: buildHeatLut(sideRamp(PRO.sellInk)), short: buildHeatLut(sideRamp(PRO.buyInk)) };
    // Zegar w kluczu z dokładnością do minuty: ostatnia kolumna rośnie razem z czasem
    const key = `${this.contrast}|${W}|${H}|${g.xa.toFixed(2)}|${g.sp.toFixed(4)}|${g.a.toFixed(3)}|${g.b.toFixed(6)}|${this.version}|${Math.floor(this.now / 60_000)}|${lutKey}`;
    if (key === this.texKey) return true;
    this.texKey = key;
    if (this.tex.width !== W || this.tex.height !== H) {
      this.tex.width = W;
      this.tex.height = H;
    }
    const img = ctx.createImageData(W, H);
    const px = new Uint32Array(img.data.buffer);
    const cols = this.visible(g);
    const { loQ, gamma } = HEAT_CONTRAST[this.contrast];
    const norm = heatNorm(cols.flatMap((c) => [c.longs, c.shorts]), loQ);
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const end = Math.min(cols[i + 1]?.t ?? this.now, c.t + LIQ_SNAP_MAX_MS, this.now);
      if (!(end > c.t)) continue;
      // Co najmniej 1 px: przy oddalonym widoku (5 min węższe niż piksel) kolumna nie znika, późniejsza zastępuje wcześniejszą
      const x0 = Math.max(0, Math.round(xOfTime(this.bars, this.ms, c.t, g)));
      const x1 = Math.min(W, Math.max(x0 + 1, Math.round(xOfTime(this.bars, this.ms, end, g))));
      if (x1 <= x0) continue;
      paintFrame(px, W, H, c.longs, x0, x1, g, norm, this.luts.long, gamma);
      paintFrame(px, W, H, c.shorts, x0, x1, g, norm, this.luts.short, gamma);
    }
    ctx.putImageData(img, 0, 0);
    return true;
  }
}
