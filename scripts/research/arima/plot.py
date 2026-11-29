#!/usr/bin/env python3
"""
Wykres do wpisu: umiejętność CRPS względem benchmarku (rozkład normalny, σ z 30 dni) z 95% przedziałem z testu
Diebolda–Mariano, osobno dla 1 h i 4 h. Kolory z ciemnego motywu aplikacji (src/index.css); model desku wyróżniony
akcentem, rywale w kolorze tekstu — tożsamość niosą etykiety wierszy, nie kolor.

Użycie: python plot.py [results.json] [wyjście.png]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402

HERE = Path(__file__).resolve().parent
PAGE, SURFACE, LINE, INK1, INK3, ACCENT = '#0c0d0f', '#1a1d21', '#24282e', '#edeef0', '#8c929a', '#cfea5b'
ROWS = [('har', 'HyperQuant model\n(seasonal log-HAR + FHS)'), ('arima', 'ARIMA(p,1,q)'), ('garch', 'AR(1)–GARCH(1,1), t')]


def skill_interval(hz: dict, m: str) -> tuple[float, float, float]:
    """Umiejętność 1 − CRPS_m / CRPS_bench i jej 95% przedział z przedziału średniej różnicy CRPS (m − bench)."""
    b = hz['models']['bench']['crps']
    t = hz['tests'][f'{m}-bench']
    return -t['mean'] / b, -t['hi'] / b, -t['lo'] / b


def main() -> None:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / 'results.json'
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / 'skill.png'
    r = json.loads(src.read_text())
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10.5, 'text.color': INK1, 'axes.labelcolor': INK3, 'xtick.color': INK3, 'ytick.color': INK1})
    fig, axes = plt.subplots(1, 2, figsize=(7.28, 3.1), dpi=200, sharey=True, facecolor=SURFACE)
    lim = max(abs(v) for h in ('60', '240') for m, _ in ROWS for v in skill_interval(r['horizons'][h], m)[1:]) * 1.25 * 100
    for ax, h, title in zip(axes, ('60', '240'), ('1-hour return', '4-hour return')):
        hz = r['horizons'][h]
        ax.set_facecolor(SURFACE)
        ax.axvline(0, color=INK3, lw=1, ls=(0, (3, 3)))
        for i, (m, _) in enumerate(ROWS):
            s, lo, hi = (v * 100 for v in skill_interval(hz, m))
            c = ACCENT if m == 'har' else INK1
            ax.plot([lo, hi], [i, i], color=c, lw=2, solid_capstyle='round')
            ax.plot([s], [i], 'o', ms=8, color=c, mec=SURFACE, mew=2)
            ax.annotate(f'{s:+.1f}%', (s, i), xytext=(0, 9), textcoords='offset points', ha='center', fontsize=9.5, color=INK1, bbox={'boxstyle': 'square,pad=0.15', 'fc': SURFACE, 'ec': 'none'})
        ax.set_xlim(-lim, lim)
        ax.set_ylim(len(ROWS) - 0.4, -0.7)
        ax.set_title(f'{title}  ·  n = {hz["n"]:,}', fontsize=10.5, color=INK1, loc='left', pad=8)
        ax.grid(axis='x', color=LINE, lw=0.8)
        ax.set_axisbelow(True)
        for sp in ax.spines.values():
            sp.set_visible(False)
        ax.tick_params(length=0)
        ax.text(0, len(ROWS) - 0.45, 'benchmark', ha='center', va='bottom', fontsize=8.5, color=INK3)
    axes[0].set_yticks(range(len(ROWS)), [lbl for _, lbl in ROWS])
    fig.supxlabel('CRPS skill vs the normal benchmark, %', fontsize=10, color=INK3, y=0.09)
    fig.text(0.01, 0.015, 'Right of zero = better than the benchmark. Bars: 95% interval (Diebold–Mariano, Newey–West).', fontsize=8.5, color=INK3)
    fig.tight_layout(rect=(0, 0.06, 1, 1))
    fig.savefig(out, facecolor=SURFACE)
    print(out)


if __name__ == '__main__':
    main()
