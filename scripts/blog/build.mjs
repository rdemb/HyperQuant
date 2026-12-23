#!/usr/bin/env node
// Blog: budowanie stron do dist/blog (po `vite build`) albo sprawdzenie wpisów przed publikacją.
// Użycie:
//   node scripts/blog/build.mjs                       → dist/blog/**, strony serwisu (wykresy/, lekcje/, en/…, 404.html), dist/sitemap.xml
//   node scripts/blog/build.mjs --drafts              → to samo razem z wpisami `draft: true` (podgląd lokalny)
//   BLOG_INTAKE=<raport.json> node scripts/blog/build.mjs → wpisy z gałęzi blog repo danych już w content/blog (intake.mjs)
//   node scripts/blog/build.mjs --check [plik.md …]   → walidacja wszystkich albo wskazanych wpisów, bez zapisu; kod 1 przy błędach
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MEDIA_FILE } from './intake.mjs';
import { loadPostFile, loadPosts } from './posts.mjs';
import { feedXml, fmtDay, fmtTime, indexPage, monthKey, monthPage, postPage, productIndexPage, productPostPage, sitemapXml } from './render.mjs';
import { ogSvg, renderPng } from './og.mjs';
import { coverSvg } from './cover.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
export const CONTENT_DIR = path.join(ROOT, 'content', 'blog');

/** Adres strony i repozytorium z package.json (jedno źródło prawdy). */
export async function siteFromPackage() {
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  return { url: pkg.homepage.replace(/\/?$/, '/'), repo: pkg.repository.url.replace(/\.git$/, '') };
}

/** Problemy z wpisami jako czytelny tekst (plik + lista błędów). */
export function formatProblems(problems) {
  return problems.map((p) => `${p.file}\n${p.errors.map((e) => `  - ${e}`).join('\n')}`).join('\n');
}

/**
 * Strony serwisu (pages.mjs): HTML, zrzuty ekranu do `outDir/site` i karty podglądu linku. Import dynamiczny, bo pages.mjs
 * czyta treść lekcji z plików TypeScript, a samo sprawdzanie wpisów (`--check`) ma działać bez tego.
 * Zwraca wpisy mapy strony.
 */
export async function buildPages({ outDir, site, results = {}, news = {} }) {
  const { SHOTS, shotFile, sitePages, sitemapEntries } = await import('./pages.mjs');
  const shotDir = path.join(HERE, 'shots');
  await mkdir(path.join(outDir, 'site'), { recursive: true });
  const shots = new Map();
  for (const kind of Object.keys(SHOTS))
    for (const lang of ['pl', 'en']) {
      const file = shotFile(kind, lang);
      const buf = await readFile(path.join(shotDir, file));
      await writeFile(path.join(outDir, 'site', file), buf);
      shots.set(file, `data:image/jpeg;base64,${buf.toString('base64')}`);
    }
  const pages = sitePages(site, { results, news });
  for (const p of pages) {
    const file = path.join(outDir, p.path.endsWith('.html') ? p.path : path.join(p.path, 'index.html'));
    await mkdir(path.dirname(file), { recursive: true });
    if (p.html) await writeFile(file, p.html);
    if (p.card) {
      const { shot, ...card } = p.card;
      if (shot) card.shot = { ...SHOTS[shot.kind], href: shots.get(shotFile(shot.kind, shot.lang)) };
      await writeFile(path.join(outDir, p.path, 'og.png'), renderPng(ogSvg(card)));
    }
  }
  return sitemapEntries(site, pages);
}

/** Mapy z ostatnich 3 dni trafiają do maps.json (rozliczenie poziomów w aplikacji). */
const MAPS_DAYS = 3;

/** Rodzaj mapy z rubryki wpisu (albo tytułu): dzień, przed NY, otwarcie sesji, aktualizacja 4h, inne. */
export function mapKind(section, title) {
  const t = `${section} ${title}`.toLowerCase();
  const sec = section.toLowerCase();
  if (sec.startsWith('mapa dnia')) return 'dzien';
  if (sec.startsWith('mapa przed nowym jorkiem')) return 'ny';
  if (sec.startsWith('otwarcie')) return 'otwarcie';
  if (sec.startsWith('aktualizacja')) return 'aktualizacja';
  if (sec.startsWith('mapa') || sec.startsWith('rozliczenie') || sec.startsWith('podsumowanie')) return 'inne';
  if (t.includes('mapa dnia')) return 'dzien';
  if (t.includes('przed nowym jorkiem')) return 'ny';
  if (t.includes('otwarcie')) return 'otwarcie';
  if (t.includes('aktualizacja')) return 'aktualizacja';
  return 'inne';
}

/** Zawartość blog/maps.json: tylko wpisy z poziomami i ceną z ostatnich 3 dni (dziś i ostatnie zamknięte sesje), od najnowszego (bez treści wpisów). */
export function mapsJson(posts, now) {
  const since = now - MAPS_DAYS * 24 * 3600_000;
  const maps = posts
    .filter((p) => p.levels.length > 0 && p.price != null && p.ms >= since && p.ms <= now)
    .sort((a, b) => b.ms - a.ms)
    .map((p) => ({
      id: p.id,
      title: p.title,
      kind: mapKind(p.section, p.title),
      publishedAt: p.ms,
      price: p.price,
      levels: p.levels.map((l) => (l.note ? { label: l.label, price: l.price, note: l.note } : { label: l.label, price: l.price })),
      url: `blog/${p.id}/`,
    }));
  return { v: 1, asOf: now, maps };
}

const version = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 10);

/** Format hasha w rejestrze: 2 = .md i media wpisu (format 1, sam .md, był w pierwszej wersji rejestru). */
export const HASH_FORMAT = 2;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * Hash wpisu do rejestru (format 2): sha256 z linii „<sha256 pliku>  <nazwa>” dla `<id>.md` i każdego pliku mediów z listy
 * (te same pliki trafiają na stronę), media w kolejności nazw. Podmiana wykresu albo obrazu bez zmiany tekstu też zmienia hash.
 */
export async function postHash(contentDir, id) {
  const lines = [`${sha256(await readFile(path.join(contentDir, `${id}.md`)))}  ${id}.md`];
  const dir = path.join(contentDir, id);
  if (existsSync(dir) && (await lstat(dir)).isDirectory())
    for (const f of (await readdir(dir)).filter((f) => MEDIA_FILE.test(f)).sort())
      if ((await lstat(path.join(dir, f))).isFile()) lines.push(`${sha256(await readFile(path.join(dir, f)))}  ${f}`);
  return sha256(lines.join('\n'));
}

/**
 * Rejestr opublikowanych wpisów po tym buildzie (czas zaufany = chwile buildów): wpis spoza `previous` dostaje `seen` = teraz,
 * wpis z inną treścią niż w `previous` dostaje `changed` = teraz; wpisy, których w tym buildzie nie ma, zostają (powrót
 * starego identyfikatora nie robi z niego nowego wpisu). `hashes`: id → postHash. `migrate`: `previous` ma hashe w innym
 * formacie, więc nie da się ich porównać; hash jest przepisywany bez `changed` (jednorazowo, przy zmianie formatu).
 */
export function nextRegistry(previous, hashes, now, { migrate = false } = {}) {
  const at = new Date(now).toISOString();
  const next = { ...previous };
  for (const [id, hash] of hashes) {
    const prev = previous[id];
    if (!prev) next[id] = { hash, seen: at, changed: null };
    else if (migrate) next[id] = { ...prev, hash };
    else if (prev.hash !== hash) next[id] = { hash, seen: prev.seen, changed: at };
  }
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Buduje blog do `outDir/blog`, strony serwisu (bez `pages: false`) i `outDir/sitemap.xml`. Błędny wpis z main zatrzymuje
 * build (nic nie trafia na stronę po cichu). `intake` = raport filtra gałęzi blog repo danych (intake.mjs): wpis z niej,
 * który nie przechodzi walidatora, jest pomijany z powodem, a strona buduje się dalej; rejestr opublikowanych wpisów
 * (nextRegistry) liczony od rejestru z raportu, bez raportu od zera. `blog/source.json` = { sha gałęzi, sha main, chwila
 * buildu, rejestr (posts), rewritten, pominięte }. Zwraca liczbę opublikowanych wpisów.
 */
export async function buildBlog({ contentDir = CONTENT_DIR, outDir, site, drafts = false, pages = true, now = Date.now(), intake = null, main = null, results = {}, news = {}, productBlog = false }) {
  const { posts, problems } = loadPosts(contentDir);
  const fromBranch = new Set((intake?.posts ?? []).map((p) => p.id));
  const isBranch = (file) => fromBranch.has(file.replace(/\.md$/, ''));
  const own = problems.filter((p) => !isBranch(p.file));
  if (own.length) throw new Error(`Błędne wpisy bloga:\n${formatProblems(own)}`);
  const skipped = [...(intake?.skipped ?? []), ...problems.filter((p) => isBranch(p.file)).map((p) => ({ id: p.file.replace(/\.md$/, ''), reason: p.errors.join('; ') }))];
  const eligible = posts.filter((p) => drafts || !p.draft);
  const visible = productBlog ? eligible.filter((p) => p.product && !fromBranch.has(p.id)) : eligible;
  const hashes = new Map();
  for (const p of visible) hashes.set(p.id, await postHash(contentDir, p.id));
  const registry = nextRegistry(intake?.registry ?? {}, hashes, now, { migrate: Boolean(intake) && intake.hashFormat !== HASH_FORMAT });
  for (const post of visible) {
    const changed = registry[post.id].changed;
    post.origin = { history: fromBranch.has(post.id) ? `${intake.repo}/commits/${intake.branch}/${post.id}.md` : null, changedMs: changed ? Date.parse(changed) : null };
  }

  const blogDir = path.join(outDir, 'blog');
  await rm(blogDir, { recursive: true, force: true });
  await mkdir(blogDir, { recursive: true });
  const css = await readFile(path.join(HERE, 'blog.css'));
  const js = await readFile(path.join(HERE, 'blog.js'));
  const s = { ...site, cssVersion: version(css), jsVersion: version(js) };
  await writeFile(path.join(blogDir, 'blog.css'), css);
  await writeFile(path.join(blogDir, 'blog.js'), js);

  for (const [i, post] of visible.entries()) {
    const dir = path.join(blogDir, post.id);
    await mkdir(dir, { recursive: true });
    // Media wpisu: tylko zwykłe pliki z listy filtra (wykresy.json i obrazy), nie cały folder
    if (post.mediaDir)
      for (const f of await readdir(post.mediaDir))
        if (MEDIA_FILE.test(f) && (await lstat(path.join(post.mediaDir, f))).isFile()) await copyFile(path.join(post.mediaDir, f), path.join(dir, f));
    await writeFile(path.join(dir, 'index.html'), productBlog ? productPostPage(s, post) : postPage(s, post, { newer: visible[i - 1], older: visible[i + 1] }));
    const card = { section: post.section, title: post.title, dateLine: `${fmtDay(post.ms)}, ${fmtTime(post.ms)}`, price: post.price, levels: post.levels };
    await writeFile(path.join(dir, 'og.png'), renderPng(ogSvg(card)));
    await writeFile(path.join(dir, 'cover.svg'), coverSvg(post));
  }

  await writeFile(path.join(blogDir, 'index.html'), productBlog ? productIndexPage(s, visible) : indexPage(s, visible));
  const months = productBlog ? [] : [...new Set(visible.map((p) => monthKey(p.ms)))];
  for (const m of months) {
    const dir = path.join(blogDir, 'archiwum', m);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, 'index.html'),
      monthPage(
        s,
        m,
        visible.filter((p) => monthKey(p.ms) === m),
        months
      )
    );
  }
  await writeFile(path.join(blogDir, 'feed.xml'), feedXml(s, visible, productBlog));
  await writeFile(path.join(blogDir, 'maps.json'), JSON.stringify(mapsJson(eligible, now)));
  await writeFile(
    path.join(blogDir, 'source.json'),
    JSON.stringify({
      sha: intake?.sha ?? null,
      main,
      at: new Date(now).toISOString(),
      hashFormat: HASH_FORMAT,
      // Chwila ostatniego odtworzenia rejestru (ręcznego, przez właściciela repo); przenoszona, żeby zostawał ślad
      reseededAt: intake?.reseed ? new Date(now).toISOString() : (intake?.reseededAt ?? null),
      posts: registry,
      rewritten: intake?.rewritten ?? false,
      skipped,
    })
  );
  await writeFile(path.join(outDir, 'sitemap.xml'), sitemapXml(s, visible, pages ? await buildPages({ outDir, site: s, results, news }) : [], { archive: !productBlog }));
  await writeFile(
    path.join(blogDir, 'og.png'),
    renderPng(ogSvg(productBlog
      ? { section: 'Blog', title: 'HyperQuant Blog', subtitle: 'Product updates and guides' }
      : { section: 'Blog', title: 'Analizy BTC na Hyperliquid', subtitle: 'Mapa dnia, mapa przed Nowym Jorkiem, podsumowanie dnia' }))
  );
  return visible.length;
}

/** Walidacja wpisów (wszystkich albo wskazanych plików) przed publikacją, czyli przed commitem wpisu. */
export function checkPosts(files, contentDir = CONTENT_DIR) {
  if (!files.length) return loadPosts(contentDir).problems;
  return files.map((f) => ({ file: f, ...loadPostFile(path.resolve(f)) })).filter((r) => r.errors.length);
}

/** Commit main, z którego jest build (GitHub Actions: GITHUB_SHA; lokalnie HEAD), albo null. */
function mainHead() {
  if (/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA ?? '')) return process.env.GITHUB_SHA;
  try {
    const sha = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

async function main(argv) {
  if (argv.includes('--check')) {
    const files = argv.filter((a) => !a.startsWith('--'));
    const problems = checkPosts(files);
    if (problems.length) {
      console.error(formatProblems(problems));
      process.exit(1);
    }
    console.log(files.length ? `Wpisy poprawne: ${files.length}` : 'Wszystkie wpisy poprawne');
    return;
  }
  // BLOG_INTAKE: raport filtra gałęzi blog (static.yml, krok Blog Intake); bez niego tylko wpisy z content/blog
  const intake = process.env.BLOG_INTAKE ? JSON.parse(await readFile(process.env.BLOG_INTAKE, 'utf8')) : null;
  // Strona wyników: podsumowanie dziennika, wynik weryfikacji i raport laboratorium z chwili budowania (adres danych jak
  // w aplikacji, VITE_DATA_BASE_URL); RESULTS_OFFLINE=1 buduje bez sieci (strona z „—” i powodem)
  const { fetchResults } = await import('./results.mjs');
  const results = process.env.RESULTS_OFFLINE === '1' ? {} : await fetchResults({ base: process.env.VITE_DATA_BASE_URL || undefined });
  // Strona „Co nowego”: CHANGELOG.md i tagi wersji z lokalnego gita (bez tagów kamienie milowe z nagłówków wersji CHANGELOG)
  const { gitTags, whatsNewFeed } = await import('./whatsnew.mjs');
  const news = { changelog: await readFile(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), tags: gitTags(ROOT) };
  const n = await buildBlog({ outDir: path.join(ROOT, 'dist'), site: await siteFromPackage(), drafts: argv.includes('--drafts'), intake, main: mainHead(), results, news, productBlog: true });
  // Okno „Co nowego” w aplikacji (src/shell/Efekty.tsx): najnowsze zmiany z tego samego CHANGELOG
  await writeFile(path.join(ROOT, 'dist', 'whats-new.json'), JSON.stringify(whatsNewFeed(news.changelog)));
  // Pauza dotyczy tylko publikacji tej instancji. Aby wznowić działanie, usuń ten blok i wdróż ponownie.
  if (process.env.GITHUB_REPOSITORY === 'rdemb/HyperQuant' && process.env.GITHUB_WORKFLOW === 'Deploy static content to Pages') {
    const notice = `<!doctype html>
<html lang="pl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#0c0d0f">
  <title>HyperQuant jest wyłączony do odwołania</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <style>
    * { box-sizing: border-box }
    body { margin: 0; min-height: 100vh; min-height: 100svh; display: grid; place-items: center;
      background: radial-gradient(ellipse at 32% 0%, #1b2022, #0c0d0f 68%); color: #edeef0; font: 1rem/1.55 system-ui,sans-serif }
    main { width: min(41rem, 100%); padding: clamp(1.25rem,5vw,3rem) }
    header { display: flex; align-items: center; gap: .75rem; font-size: 1.25rem; font-weight: 650; letter-spacing: -.03em }
    h1 { margin: 2.3rem 0 1.2rem; font-size: clamp(1.8rem,6.6vw,3.55rem); letter-spacing: -.045em; line-height: 1.1; text-wrap: balance }
    p { max-width: 32rem; margin: .6rem 0; color: #c2c6cd; font-size: 1.08rem }
    footer { border-top: 1px solid #373b41; padding-top: 1.2rem; margin-top: 2rem; color: #adb3bd }
    strong { color: #cfea5b; font-weight: 650 }
  </style>
</head>
<body>
  <main>
    <header><img src="/favicon.svg" width="44" height="44" alt="">HyperQuant</header>
    <h1>HyperQuant jest wyłączony <strong>do odwołania.</strong></h1>
    <p>Skaner nie aktualizuje danych. Alarmy cenowe i powiadomienia są wstrzymane.</p>
    <p>Nie ustaliliśmy jeszcze daty powrotu.</p>
    <footer lang="en">HyperQuant is offline until further notice. Scanner updates, price alerts and notifications are paused.</footer>
  </main>
</body>
</html>
`;
    for (const entry of ['index.html', 'stanowisko/index.html', 'nowy/index.html']) {
      const file = path.join(ROOT, 'dist', entry);
      if (existsSync(file)) await writeFile(file, notice);
    }
    console.log('HyperQuant: komunikat o przerwie na stronie i w terminalu');
  }
  const got = ['summary', 'verify', 'lab'].filter((k) => results[k]);
  console.log(`Blog: ${n} wpisów → dist/blog; wyniki prognoz z plików: ${got.join(', ') || 'brak (strona z „—”)'}; co nowego: ${news.tags.length} tagów wersji`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
