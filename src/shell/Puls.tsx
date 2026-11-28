import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Radio, X } from 'lucide-react';
import { SESSION_LABEL, type SessionId, sessionAt } from '../charts/pro/core/sessions';
import { locale, tr } from '../i18n';
import { usePresence } from '../state/presence';
import { fmtNum } from '../ui';
import type { Presence, Source } from '../utils/presence';
import { COLS, LAND, MAP_H, MAP_W, hexCenter, hexLatLon, hexOf, hexPath, isNight, project, subsolar, terminatorPath } from '../utils/sessionMap';
import { useNow } from './dzien';
import './puls.css';

/**
 * Puls HyperQuant: otwarte karty strony teraz (kanał na żywo, `src/utils/presence.ts`) na mapie sesji — siatka heksów
 * lądu z dniem i nocą, giełdy trzech sesji dnia tradera i komórki (~200 km), w których ktoś ma otwartą stronę. Bez kont,
 * ciasteczek i identyfikatorów; liczba to karty, nie osoby. Pigułka w nagłówku tylko przy bieżącym pulsie.
 */

/** Puls starszy niż tyle ms nie jest pokazywany (przekaźnik rozsyła go co najmniej raz na minutę). */
const STALE_MS = 3 * 60_000;
const fresh = (p: Presence | null, now: number): p is Presence => !!p && now - p.asOf <= STALE_MS;

const SOURCE_LABEL: Record<Source, string> = {
  direct: tr('Bezpośrednio', 'Direct'),
  google: 'Google',
  bing: 'Bing',
  duckduckgo: 'DuckDuckGo',
  x: 'X',
  facebook: 'Facebook',
  youtube: 'YouTube',
  reddit: 'Reddit',
  github: 'GitHub',
  telegram: 'Telegram',
  ai: tr('Asystenci AI', 'AI assistants'),
  other: tr('Inne strony', 'Other sites'),
};

/**
 * Giełdy otwierające sesje dnia tradera (granice: `core/sessions`). Etykieta od strony oceanu: nie zasłania lądu, na którym
 * są karty (Londyn w lewo nad Atlantyk — po prawej jest kontynentalna Europa, Tokio w dół nad Pacyfik).
 */
const EXCHANGES: { id: SessionId; lat: number; lon: number; side: 'left' | 'right' | 'below' }[] = [
  { id: 'asia', lat: 35.68, lon: 139.69, side: 'below' },
  { id: 'london', lat: 51.51, lon: -0.13, side: 'left' },
  { id: 'ny', lat: 40.71, lon: -74.01, side: 'right' },
];
/** Najwięcej pulsujących pierścieni (największe komórki) — animacja nie rośnie z liczbą miejsc. */
const MAX_PINGS = 24;

let regionNames: Intl.DisplayNames | null = null;
function countryName(cc: string): string {
  if (cc === 'T1') return 'Tor';
  if (cc === 'XX') return tr('nieznany', 'unknown');
  try {
    regionNames ??= new Intl.DisplayNames([locale], { type: 'region' });
    return regionNames.of(cc) ?? cc;
  } catch {
    return cc;
  }
}

const hhmm = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
let landPaths: Map<number, string> | null = null;

/** Mapa sesji: ląd w dzień i w nocy, linia dnia i nocy, komórki z otwartymi kartami, giełdy sesji. */
const MapaSesji: React.FC<{ p: Presence; minute: number }> = ({ p, minute }) => {
  const now = minute * 60_000;
  const land = useMemo(() => {
    landPaths ??= new Map(LAND.map((h) => [h, hexPath(h)]));
    const sun = subsolar(now);
    let day = '';
    let night = '';
    for (const [h, d] of landPaths) {
      const [lat, lon] = hexLatLon(h % COLS, Math.floor(h / COLS));
      if (isNight(lat, lon, sun)) night += d;
      else day += d;
    }
    return { day, night, line: terminatorPath(sun) };
  }, [now]);
  const cells = useMemo(() => {
    const m = new Map<number, number>();
    for (const [lat, lon, n] of p.cells) {
      const h = hexOf(lat, lon);
      if (h !== null) m.set(h, (m.get(h) ?? 0) + n);
    }
    const max = Math.max(1, ...m.values());
    return [...m]
      .sort((a, b) => b[1] - a[1])
      .map(([h, n]) => ({ d: hexPath(h, 0.94), o: 0.5 + 0.5 * Math.sqrt(n / max), c: hexCenter(h % COLS, Math.floor(h / COLS)) }));
  }, [p]);
  const active = sessionAt(now).id;
  const places = new Set(p.cells.map(([lat, lon]) => `${lat},${lon}`)).size;

  return (
    <div className="hq-puls-mapa">
      <svg
        viewBox={`0 -1 ${MAP_W} ${MAP_H + 2}`}
        role="img"
        aria-label={tr(
          `Mapa sesji: ${p.online} otwartych kart, ${places} miejsc na mapie; trwa sesja ${SESSION_LABEL[active]}`,
          `Session map: ${p.online} open tabs, ${places} places on the map; ${SESSION_LABEL[active]} session in progress`
        )}
      >
        <path d={land.day} className="hq-puls-dzien" />
        <path d={land.night} className="hq-puls-noc" />
        <path d={land.line} className="hq-puls-terminator" />
        <g className="hq-puls-blask">
          {cells.map((c, i) => (
            <path key={i} d={c.d} />
          ))}
        </g>
        <g className="hq-puls-karty">
          {cells.map((c, i) => (
            <path key={i} d={c.d} fillOpacity={c.o} />
          ))}
        </g>
        {/* Pierścień rozchodzący się od komórki: ludzie na mapie odróżniają się od znaczników giełd */}
        <g className="hq-puls-pingi">
          {cells.slice(0, MAX_PINGS).map((c, i) => (
            <circle key={i} cx={c.c.x} cy={c.c.y} r={1.4} style={{ animationDelay: `${(i * 0.37) % 2.4}s` }} />
          ))}
        </g>
      </svg>
      {EXCHANGES.map((e) => {
        const { x, y } = project(e.lat, e.lon);
        return (
          <span
            key={e.id}
            className="hq-puls-gielda"
            data-aktywna={e.id === active || undefined}
            data-strona={e.side}
            style={{ left: `${(x / MAP_W) * 100}%`, top: `${((y + 1) / (MAP_H + 2)) * 100}%` }}
          >
            <span className="hq-puls-gielda-znak" aria-hidden="true" />
            <span className="hq-puls-gielda-nazwa">{SESSION_LABEL[e.id]}</span>
          </span>
        );
      })}
    </div>
  );
};

/** Legenda mapy: kropka ludzi i romb giełdy (te same kształty co na mapie). */
const Legenda: React.FC = () => (
  <p className="hq-puls-legenda">
    <span>
      <span className="hq-puls-kropka" aria-hidden="true" /> {tr('otwarte karty (okolica ok. 200 km)', 'open tabs (area of ~200 km)')}
    </span>
    <span>
      <span className="hq-puls-gielda-znak" aria-hidden="true" /> {tr('giełda sesji; podświetlona — sesja trwa', 'session exchange; highlighted — session in progress')}
    </span>
  </p>
);

/** Słupki: najwięcej otwartych kart w każdej z ostatnich 30 minut; minuta bez pomiaru — kreska. */
const Minuty: React.FC<{ spark: (number | null)[] }> = ({ spark }) => {
  const max = Math.max(1, ...spark.map((v) => v ?? 0));
  const w = 100 / spark.length;
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="hq-puls-minuty" aria-hidden="true">
      {spark.map((v, i) =>
        v === null ? (
          <rect key={i} x={i * w + w * 0.2} y={30.5} width={w * 0.6} height={1.5} className="hq-puls-minuta-brak" />
        ) : (
          <rect key={i} x={i * w + w * 0.2} y={32 - Math.max(1.5, (v / max) * 32)} width={w * 0.6} height={Math.max(1.5, (v / max) * 32)} className="hq-puls-minuta" />
        )
      )}
    </svg>
  );
};

/** Lista [nazwa, liczba] z paskiem udziału. */
const Lista: React.FC<{ title: string; rows: [string, number][]; total: number; rest?: number }> = ({ title, rows, total, rest }) => (
  <section>
    <h3 className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] text-ink-3">{title}</h3>
    {rows.length === 0 ? (
      <p className="mt-2 text-xs text-ink-3">{tr('Brak danych o lokalizacji.', 'No location data.')}</p>
    ) : (
      <ul className="mt-2 flex flex-col gap-1.5">
        {rows.map(([name, n]) => (
          <li key={name} className="hq-puls-wiersz">
            <span className="min-w-0 truncate text-[13px] text-ink-1">{name}</span>
            <span className="font-mono tabular-nums text-[12px] text-ink-2">{fmtNum(n)}</span>
            <span className="hq-puls-pasek" style={{ width: `${(n / Math.max(1, total)) * 100}%` }} aria-hidden="true" />
          </li>
        ))}
        {rest ? <li className="text-[11px] text-ink-3">{tr(`i ${rest} kolejnych`, `and ${rest} more`)}</li> : null}
      </ul>
    )}
  </section>
);

export const PulsOkno: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const p = usePresence();
  const now = useNow(15_000);
  const okno = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    okno.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      // Okno modalne: skróty aplikacji nie działają pod nim; fokus zostaje w oknie
      e.stopImmediatePropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        okno.current?.querySelector<HTMLElement>('button')?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      prev?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  const live = fresh(p, now) ? p : null;
  const session = sessionAt(now);
  const countries = live?.countries ?? [];
  const located = countries.reduce((s, [, n]) => s + n, 0);

  return (
    <div className="hq-nowosci-tlo" data-puls-okno onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={okno} role="dialog" aria-modal="true" aria-labelledby="hq-puls-tytul" tabIndex={-1} className="hq-nowosci hq-puls outline-none">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-ink-3">{tr('Na żywo · bez kont i ciasteczek', 'Live · no accounts, no cookies')}</p>
            <h2 id="hq-puls-tytul" className="mt-1 font-display text-[clamp(24px,3vw,32px)] font-extrabold leading-none tracking-tight [font-stretch:86%] text-ink-1">
              {tr('Puls HyperQuant', 'HyperQuant pulse')}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label={tr('Zamknij', 'Close')} className="shrink-0 inline-flex h-10 w-10 items-center justify-center rounded-full border border-line text-ink-2 hover:text-ink-1 hover:bg-surface-2">
            <X className="h-4 w-4" />
          </button>
        </div>
        {!live ? (
          <p className="mt-6 text-sm text-ink-2">{tr('Puls chwilowo niedostępny: brak połączenia z kanałem na żywo.', 'The pulse is unavailable: no connection to the live channel.')}</p>
        ) : (
          <>
            <div className="hq-puls-liczby">
              <div>
                <p className="hq-puls-etykieta">{tr('Otwarte karty teraz', 'Open tabs now')}</p>
                <p className="hq-puls-duza">
                  <span className="hq-puls-kropka" aria-hidden="true" />
                  {fmtNum(live.online)}
                </p>
              </div>
              <div>
                <p className="hq-puls-etykieta">{tr('Połączenia w 30 min', 'Connections in 30 min')}</p>
                <p className="hq-puls-srednia">{fmtNum(live.recent)}</p>
              </div>
              <div className="hq-puls-wykres">
                <p className="hq-puls-etykieta">{tr('Najwięcej kart w minucie', 'Peak tabs per minute')}</p>
                <Minuty spark={live.spark} />
                <p className="flex justify-between font-mono text-[10px] text-ink-3">
                  <span>{tr('30 min temu', '30 min ago')}</span>
                  <span>{tr('teraz', 'now')}</span>
                </p>
              </div>
            </div>
            <MapaSesji p={live} minute={Math.floor(now / 60_000)} />
            <Legenda />
            <p className="mt-2 text-[12px] text-ink-2">
              {tr('Trwa sesja', 'In session:')} <strong className="text-ink-1">{SESSION_LABEL[session.id]}</strong>
              {tr(` do ${hhmm.format(session.end)} (Twój czas).`, ` until ${hhmm.format(session.end)} (your time).`)}{' '}
              <span className="text-ink-3">{tr('Przygaszony ląd: noc. Linia: granica dnia i nocy.', 'Dimmed land: night. Line: the day–night boundary.')}</span>
            </p>
            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <Lista title={tr('Kraje', 'Countries')} rows={countries.slice(0, 6).map(([cc, n]) => [countryName(cc), n])} total={located} rest={Math.max(0, countries.length - 6)} />
              <Lista title={tr('Skąd wejścia', 'Where visits come from')} rows={live.sources.map(([s, n]) => [SOURCE_LABEL[s], n])} total={live.sources.reduce((s, [, n]) => s + n, 0)} />
            </div>
          </>
        )}
        <p className="mt-5 text-[11.5px] leading-snug text-ink-3 text-pretty">
          {tr(
            'Liczymy otwarte karty, nie osoby. Lokalizację przybliża Cloudflare z adresu IP przy połączeniu; zapamiętujemy tylko komórkę siatki ok. 200 km i kraj, do zamknięcia karty, bez ciasteczek i zapisu na dysku. VPN pokazuje kraj swojego serwera. Przeglądarka z Global Privacy Control liczy się tylko do liczby kart.',
            'We count open tabs, not people. Cloudflare approximates the location from the IP address when a tab connects; we keep only a ~200 km grid cell and the country, until the tab closes, with no cookies and nothing written to disk. A VPN shows its server’s country. A browser with Global Privacy Control only adds to the tab count.'
          )}
        </p>
      </div>
    </div>
  );
};

/** Pigułka w nagłówku: liczba otwartych kart; otwiera okno Pulsu. Bez bieżącego pulsu — nic. */
export const PulsPigulka: React.FC = () => {
  const p = usePresence();
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  const close = React.useCallback(() => setOpen(false), []);
  if (!fresh(p, now) && !open) return null;
  const n = p?.online ?? 0;
  return (
    <>
      <button
        type="button"
        data-puls
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tr(`Puls HyperQuant: ${n} otwartych kart teraz. Otwórz mapę`, `HyperQuant pulse: ${n} open tabs now. Open the map`)}
        title={tr('Puls HyperQuant: otwarte karty teraz', 'HyperQuant pulse: open tabs now')}
        className="inline-flex items-center gap-1.5 h-10 px-2 sm:px-2.5 rounded-lg border border-line bg-surface-1 text-xs text-ink-2 hover:text-ink-1 hover:border-line-strong transition-colors duration-150"
      >
        <Radio className="h-4 w-4 hidden md:block" aria-hidden="true" />
        <span className="hq-puls-kropka" aria-hidden="true" />
        <span className="font-mono tabular-nums text-[12px] text-ink-1">{fmtNum(n)}</span>
        <span className="hidden xl:inline">online</span>
      </button>
      {/* Okno w korzeniu powłoki: nagłówek z backdrop-filter przycinałby warstwę fixed; tokeny motywu zostają */}
      {open && createPortal(<PulsOkno onClose={close} />, document.querySelector('[data-app-shell]') ?? document.body)}
    </>
  );
};
