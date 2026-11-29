#!/usr/bin/env python3
"""
ARIMA i ARIMA–GARCH jako rywale modelu prognoz z dziennika HyperQuant (plan testu: README.md, ustalony przed wynikami).

Model w dzienniku (sezonowy log-HAR + FHS) wydał prognozy przed rozstrzygnięciem; rywale są liczeni teraz, ale tylko ze
świec godzinowych zamkniętych przed chwilą prognozy. Ocena: CRPS z tej samej siatki 13 kwantyli i tą samą formułą co
`crpsQuantiles` (src/utils/forecastScore.ts), test Diebolda–Mariano z wariancją Neweya–Westa.

Użycie: python run.py [--cutoff 2026-11-29T12:00:00Z] [--from 2026-09-01] [--hours N] [--workers 4]
Wynik: results.json (i wykres skill.png) w katalogu skryptu; pobrane dane w .cache/ (poza repozytorium).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import time
import urllib.error
import urllib.request
import warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from scipy import stats

HERE = Path(__file__).resolve().parent
CACHE = HERE / '.cache'
LEDGER_BASE = 'https://raw.githubusercontent.com/rdemb/hyperquant-data/ledger'
HL_INFO = 'https://api.hyperliquid.xyz/info'
MODEL = 'ledger-har-fhs-v1'
HOUR = 3_600_000
SLOT_MIN = 15
WINDOW = 720  # zwroty godzinowe w oknie dopasowania (30 dni)
ORDERS = [(p, q) for p in range(3) for q in range(3)]
SIMS = 4000
TAUS = np.array([0.025, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.975])
MODELS = ['har', 'bench', 'arima', 'garch']


# --- dane -------------------------------------------------------------------------------------------------------------

def http(url: str, body: dict | None = None) -> bytes | None:
    """GET/POST; 404 → None; limit zapytań (429) i błędy serwera — do 5 ponowień z rosnącą przerwą."""
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers={'content-type': 'application/json', 'user-agent': 'hyperquant-research'})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code != 429 and e.code < 500 or attempt == 5:
                raise
        time.sleep(15 * (attempt + 1))
    return None


def ledger_records(first: dt.date, last: dt.date) -> list[dict]:
    """Rekordy dziennika z plików dziennych (kopia w .cache; dzień ostatni zawsze pobierany od nowa)."""
    out = []
    d = first
    while d <= last:
        f = CACHE / 'ledger' / f'{d.isoformat()}.jsonl'
        if f.exists() and d < last:
            text = f.read_text()
        else:
            raw = http(f'{LEDGER_BASE}/BTC/{d.isoformat()}.jsonl')
            text = '' if raw is None else raw.decode()
            if raw is not None:
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_text(text)
        out += [json.loads(line) for line in text.splitlines() if line.strip()]
        d += dt.timedelta(days=1)
    return out


def hourly_closes(start_ms: int, end_ms: int) -> dict[int, float]:
    """Zamknięcia świec 1h BTC z Hyperliquid: czas otwarcia (ms) → zamknięcie."""
    f = CACHE / f'candles-1h-{start_ms}-{end_ms}.json'
    if f.exists():
        raw = json.loads(f.read_text())
    else:
        raw = json.loads(http(HL_INFO, {'type': 'candleSnapshot', 'req': {'coin': 'BTC', 'interval': '1h', 'startTime': start_ms, 'endTime': end_ms}}))
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(raw))
    return {int(c['t']): float(c['c']) for c in raw}


# --- rywale -----------------------------------------------------------------------------------------------------------

def fit_hour(args: tuple[int, list[float]]) -> tuple[int, dict]:
    """
    Dopasowanie obu rywali na 720 zwrotach kończących się w chwili `end` (koniec ostatniej zamkniętej świecy) i ich kwantyle
    log-zwrotu na 1 h i 4 h. Ostrzeżenia bibliotek (zbieżność) są liczone, nie ukrywane.
    """
    from arch import arch_model
    from statsmodels.tsa.arima.model import ARIMA

    end, closes = args
    logp = 100 * np.log(np.asarray(closes))
    out: dict = {'warn': 0}
    # R1: ARIMA(p,1,q) z dryfem, rząd wg AIC
    best = None
    for p, q in ORDERS:
        with warnings.catch_warnings(record=True) as w:
            warnings.simplefilter('always')
            try:
                res = ARIMA(logp, order=(p, 1, q), trend='t').fit()
            except Exception:
                continue
        if best is None or res.aic < best[0].aic:
            best = (res, (p, q), len(w))
    if best is None:
        return end, {'error': 'arima'}
    res, order, nwarn = best
    out['warn'] += nwarn
    fc = res.get_forecast(4)
    pm, var = np.asarray(fc.predicted_mean), np.asarray(fc.var_pred_mean)
    z = stats.norm.ppf(TAUS)
    out['arima'] = {'order': order, 60: ((pm[0] - logp[-1]) + math.sqrt(var[0]) * z) / 100, 240: ((pm[3] - logp[-1]) + math.sqrt(var[3]) * z) / 100}
    # R2: AR(1)–GARCH(1,1), t-Student
    r = np.diff(logp)
    with warnings.catch_warnings(record=True) as w:
        warnings.simplefilter('always')
        try:
            g = arch_model(r, mean='AR', lags=1, vol='GARCH', p=1, q=1, dist='t').fit(disp='off')
        except Exception:
            return end, {'error': 'garch'}
    out['warn'] += len(w)
    nu = float(g.params['nu'])
    f1 = g.forecast(horizon=1, reindex=False)
    m1, v1 = float(f1.mean.values[-1, 0]), float(f1.variance.values[-1, 0])
    q60 = (m1 + math.sqrt(v1) * stats.t.ppf(TAUS, nu) * math.sqrt((nu - 2) / nu)) / 100
    f4 = g.forecast(horizon=4, method='simulation', simulations=SIMS, random_state=np.random.RandomState(end // HOUR % 2**32), reindex=False)
    cum = f4.simulations.values[-1].sum(axis=1) / 100
    out['garch'] = {'nu': nu, 60: q60, 240: np.quantile(cum, TAUS)}
    return end, out


# --- ocena ------------------------------------------------------------------------------------------------------------

def pinball(q: float, y: float, tau: float) -> float:
    return tau * (y - q) if y >= q else (1 - tau) * (q - y)


def crps(qs, y: float) -> float:
    """Ta sama formuła co crpsQuantiles: 2 × trapezy strat kwantylowych po siatce τ."""
    s = 0.0
    for i in range(1, len(TAUS)):
        a, b = pinball(qs[i - 1], y, TAUS[i - 1]), pinball(qs[i], y, TAUS[i])
        s += (a + b) / 2 * (TAUS[i] - TAUS[i - 1])
    return 2 * s


def pit(qs, y: float) -> float:
    """Ta sama formuła co pitFromQuantiles."""
    if y < qs[0]:
        return TAUS[0] / 2
    if y > qs[-1]:
        return 1 - (1 - TAUS[-1]) / 2
    for i in range(1, len(qs)):
        if y <= qs[i]:
            span = qs[i] - qs[i - 1]
            return TAUS[i - 1] + (y - qs[i - 1]) / span * (TAUS[i] - TAUS[i - 1]) if span > 0 else TAUS[i]
    return TAUS[-1]


def diebold_mariano(d: np.ndarray, lag: int) -> dict:
    """Średnia różnica strat, 95% przedział i p dwustronne; wariancja Neweya–Westa (wagi Bartletta)."""
    n = len(d)
    m = float(d.mean())
    e = d - m
    v = float(e @ e) / n
    for k in range(1, lag + 1):
        v += 2 * (1 - k / (lag + 1)) * float(e[k:] @ e[:-k]) / n
    se = math.sqrt(max(v, 0) / n)
    zs = m / se if se > 0 else 0.0
    return {'mean': m, 'lo': m - 1.96 * se, 'hi': m + 1.96 * se, 'p': float(2 * stats.norm.sf(abs(zs)))}


def verdict(dm: dict) -> str:
    """Reguła planu: niższy średni CRPS i p < 0,05 — wygrana; symetrycznie przegrana; inaczej remis."""
    if dm['p'] < 0.05:
        return 'wins' if dm['mean'] < 0 else 'loses'
    return 'tie'


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--cutoff', default='2026-11-29T12:00:00Z')
    ap.add_argument('--from', dest='first', default='2026-10-22', help='pierwszy dzień dziennika')
    ap.add_argument('--hours', type=int, default=0, help='tylko pierwsze N godzin (próba)')
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--out', default=str(HERE / 'results.json'))
    a = ap.parse_args()
    cutoff = int(dt.datetime.fromisoformat(a.cutoff.replace('Z', '+00:00')).timestamp() * 1000)

    recs = ledger_records(dt.date.fromisoformat(a.first), dt.datetime.fromtimestamp(cutoff / 1000, dt.UTC).date())
    ys = {r['id']: r['y'] for r in recs if r.get('k') == 'r' and isinstance(r.get('y'), (int, float))}
    fs = [r for r in recs if r.get('k') == 'f' and r.get('kind') == 'ret' and 'variant' not in r and r.get('model') == MODEL and r['t'] + r['h'] * 60_000 <= cutoff and r['id'] in ys]
    fs.sort(key=lambda r: (r['h'], r['t']))
    if not fs:
        raise SystemExit('brak prognoz w zakresie')
    ends = sorted({r['t'] // HOUR * HOUR for r in fs})
    if a.hours:
        ends = ends[: a.hours]
    closes = hourly_closes(ends[0] - (WINDOW + 2) * HOUR, cutoff)
    jobs, gaps = [], 0
    for end in ends:
        opens = [end - (WINDOW + 1 - i) * HOUR for i in range(WINDOW + 1)]
        if all(o in closes for o in opens):
            jobs.append((end, [closes[o] for o in opens]))
        else:
            gaps += 1
    with ProcessPoolExecutor(a.workers) as ex:
        fits = dict(ex.map(fit_hour, jobs, chunksize=4))

    report: dict = {
        'plan': 'scripts/research/arima/README.md',
        'cutoff': a.cutoff,
        'model': MODEL,
        'window': WINDOW,
        'hoursFitted': len(fits),
        'hoursMissingCandles': gaps,
        'fitErrors': sum(1 for f in fits.values() if 'error' in f),
        'fitWarnings': sum(f.get('warn', 0) for f in fits.values()),
        'arimaOrders': {},
        'garchNuMedian': None,
        'horizons': {},
    }
    orders: dict[str, int] = {}
    for f in fits.values():
        if 'arima' in f:
            k = 'ARIMA(%d,1,%d)' % f['arima']['order']
            orders[k] = orders.get(k, 0) + 1
    report['arimaOrders'] = dict(sorted(orders.items(), key=lambda kv: -kv[1]))
    report['garchNuMedian'] = float(np.median([f['garch']['nu'] for f in fits.values() if 'garch' in f]))

    for h in (60, 240):
        rows = []
        for r in fs:
            if r['h'] != h:
                continue
            fit = fits.get(r['t'] // HOUR * HOUR)
            if not fit or 'error' in fit:
                continue
            q = {'har': np.asarray(r['q']), 'bench': np.asarray(r['bq']), 'arima': fit['arima'][h], 'garch': fit['garch'][h]}
            rows.append((r['t'], ys[r['id']], q))
        n = len(rows)
        lag = h // SLOT_MIN
        loss = {m: np.array([crps(q[m], y) for _, y, q in rows]) for m in MODELS}
        hz: dict = {'n': n, 'first': rows[0][0], 'last': rows[-1][0], 'nwLag': lag, 'models': {}, 'tests': {}}
        for m in MODELS:
            p = np.array([pit(q[m], y) for _, y, q in rows])
            i80 = np.array([q[m][2] <= y <= q[m][10] for _, y, q in rows])
            i95 = np.array([q[m][0] <= y <= q[m][12] for _, y, q in rows])
            hz['models'][m] = {
                'crps': float(loss[m].mean()),
                'skillVsBench': float(1 - loss[m].mean() / loss['bench'].mean()),
                'cov80': float(i80.mean()),
                'cov95': float(i95.mean()),
                'pitHist': np.histogram(p, bins=10, range=(0, 1))[0].tolist(),
            }
        for a_, b_ in (('arima', 'har'), ('garch', 'har'), ('arima', 'bench'), ('garch', 'bench'), ('har', 'bench')):
            dm = diebold_mariano(loss[a_] - loss[b_], lag)
            dm['verdict'] = verdict(dm)
            hz['tests'][f'{a_}-{b_}'] = dm
        report['horizons'][str(h)] = hz
    Path(a.out).write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({h: {m: round(v['crps'] * 1e4, 3) for m, v in hz['models'].items()} | {'n': hz['n']} for h, hz in report['horizons'].items()}))
    for h, hz in report['horizons'].items():
        for k, t in hz['tests'].items():
            print(h, k, t['verdict'], 'Δ=%.3g p=%.3g' % (t['mean'], t['p']))


if __name__ == '__main__':
    main()
