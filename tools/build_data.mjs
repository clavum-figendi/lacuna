#!/usr/bin/env node
// Builds the cloze decks in web/data from Tatoeba sentence pairs: one deck per (language learned, language spoken).
//
//   node build_data.mjs pairs <dir> [--freq <dir>]
//       <dir> holds one folder per language pair, "<a>-<b>/", with any number of Tatoeba Challenge
//       dev and test sets inside (.txt or .txt.gz), tab-separated: lang1, lang2, sentence1, sentence2.
//       Their sentences are pooled and every folder yields two decks, one per direction.
//
//   node build_data.mjs exports <learn> <speak> <sentences.tsv> <links.tsv> [sentences_with_audio.tsv] [--freq <dir>]
//       Official Tatoeba exports (downloads.tatoeba.org): sentences = id, lang, text;
//       links = id, translation id; audio = sentence id, audio id, ...
//       Records then carry real Tatoeba sentence ids and audio ids for native recordings.
//
//   --freq <dir> holds hermitdave/FrequencyWords lists ("<code>.txt", one "word count" per line, most
//   common first). A list is used when it covers the deck's tokenisation; otherwise words are ranked
//   by their frequency within the given sentences.
import { createReadStream, readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createGunzip } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const SELF = fileURLToPath(import.meta.url);
const OUT = resolve(dirname(SELF), '../web/data');
const MIN_DECK = 300, MIN_COVERAGE = 0.7;
// Decks taught from English are the large ones; every other pair gets one sentence per word.
const sizeFor = (base) => (base === 'eng' ? { cap: 15000, fastTrack: 10000 } : { cap: 3000, fastTrack: 3000 });
// code: [English name, native name, speech locale, FrequencyWords code, corpus language tag if it differs]
const LANGS = {
  eng: ['English', 'English', 'en-US', 'en'],
  spa: ['Spanish', 'Español', 'es-ES', 'es'], fra: ['French', 'Français', 'fr-FR', 'fr'], deu: ['German', 'Deutsch', 'de-DE', 'de'],
  ita: ['Italian', 'Italiano', 'it-IT', 'it'], por: ['Portuguese', 'Português', 'pt-BR', 'pt_br'], nld: ['Dutch', 'Nederlands', 'nl-NL', 'nl'],
  swe: ['Swedish', 'Svenska', 'sv-SE', 'sv'], dan: ['Danish', 'Dansk', 'da-DK', 'da'], nor: ['Norwegian', 'Norsk', 'nb-NO', 'no', 'nob'],
  pol: ['Polish', 'Polski', 'pl-PL', 'pl'], ces: ['Czech', 'Čeština', 'cs-CZ', 'cs'], fin: ['Finnish', 'Suomi', 'fi-FI', 'fi'],
  hun: ['Hungarian', 'Magyar', 'hu-HU', 'hu'], ron: ['Romanian', 'Română', 'ro-RO', 'ro'], tur: ['Turkish', 'Türkçe', 'tr-TR', 'tr'],
  ell: ['Greek', 'Ελληνικά', 'el-GR', 'el'], rus: ['Russian', 'Русский', 'ru-RU', 'ru'], ukr: ['Ukrainian', 'Українська', 'uk-UA', 'uk'],
  bul: ['Bulgarian', 'Български', 'bg-BG', 'bg'], jpn: ['Japanese', '日本語', 'ja-JP'], zho: ['Chinese', '中文', 'zh-CN', 'zh_cn', 'cmn_Hans'],
  kor: ['Korean', '한국어', 'ko-KR', 'ko'], vie: ['Vietnamese', 'Tiếng Việt', 'vi-VN', 'vi'], ara: ['Arabic', 'العربية', 'ar-SA', 'ar'],
  heb: ['Hebrew', 'עברית', 'he-IL', 'he'],
};
const NAMES = new Set(['tom', 'toms', 'mary', 'marys', 'maria', 'maría', 'marie', 'john', 'sami', 'layla', 'ziri', 'yanni',
  'トム', 'メアリー', '톰', '메리', 'توم', 'ماري', 'سامي', 'ليلى', 'زيري', 'ياني', 'يانّي', 'תום', 'טום', 'מרי', '汤姆', '玛丽']);
const WORD = /^[\p{L}\p{M}'’-]+$/u;
const HAN = /\p{Script=Han}/u;
const UNSPACED = new Set(['jpn', 'zho']);
const tagOf = (lang) => LANGS[lang][4] ?? lang;

const lines = (path) => createInterface({
  input: path.endsWith('.gz') ? createReadStream(path).pipe(createGunzip()) : createReadStream(path),
  crlfDelay: Infinity,
});

const fnv1a = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

const freqCache = new Map();
function readFreq(dir, lang) {
  if (freqCache.has(lang)) return freqCache.get(lang);
  const path = dir && LANGS[lang][3] && join(dir, `${LANGS[lang][3]}.txt`);
  const freq = path && existsSync(path)
    ? new Map(readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line, i) => [line.slice(0, line.indexOf(' ')), i + 1]))
    : null;
  freqCache.set(lang, freq);
  return freq;
}

/**
 * pairs: iterable of {id?, text, tr, audio?} (sentence in the language learned, its translation);
 * freq: Map word → rank from a frequency list, or null.
 * Returns deck records [id, text, translation, start, len, rank, audio?] and where the ranks came from.
 */
function buildDeck(lang, pairs, freq, { cap, fastTrack }) {
  const seg = new Intl.Segmenter(LANGS[lang][2], { granularity: 'word' });
  const unspaced = UNSPACED.has(lang);
  const count = new Map(), capMid = new Map(), lower = new Map(), sentences = new Map();
  const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);

  for (const p of pairs) {
    if (sentences.has(p.text)) continue;
    const tokens = [];
    for (const { segment, index, isWordLike } of seg.segment(p.text)) {
      if (!isWordLike || !WORD.test(segment)) continue;
      const key = segment.toLowerCase();
      bump(count, key);
      if (segment !== key) { if (tokens.length) bump(capMid, key); } else bump(lower, key);
      tokens.push({ key, index, len: segment.length });
    }
    sentences.set(p.text, { ...p, tokens });
  }

  let total = 0, covered = 0;
  for (const [w, n] of count) { total += n; if (freq?.has(w)) covered += n; }
  const listed = !!freq && covered / total >= MIN_COVERAGE;
  const rank = listed ? freq : new Map([...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w], i) => [w, i + 1]));
  const proper = (k) => NAMES.has(k) || (lang !== 'deu' && (capMid.get(k) ?? 0) > (lower.get(k) ?? 0));
  const groups = new Map();

  for (const s of sentences.values()) {
    const size = unspaced ? s.text.length : s.tokens.length;
    if (size < (unspaced ? 6 : 3) || size > (unspaced ? 40 : 12) || s.text.length > 80 || s.tr.length > 100) continue;
    let best;
    for (const t of s.tokens) {
      const r = rank.get(t.key);
      if (!r || (!listed && count.get(t.key) < 2) || proper(t.key) || (t.len < 2 && !HAN.test(t.key))) continue;
      if (!best || r > best.r || (r === best.r && t.len > best.len)) best = { ...t, r };
    }
    if (!best) continue;
    const g = groups.get(best.key) ?? groups.set(best.key, []).get(best.key);
    // A v1.1 Bulgarian sentence already used this hash for a different prompt.
    const id = s.id ?? (lang === 'bul' && s.text === 'Фамилното ми име е Джоунс.' ? 0xffffffff : fnv1a(s.text));
    g.push([id, s.text, s.tr, best.index, best.len, best.r, ...(s.audio ? [s.audio] : [])]);
  }

  // The Fast Track comes first: one sentence (the shortest) for each of the most common words. The rest
  // of the deck is filled round-robin, every word giving its next unused sentence, most common words first.
  const ordered = [...groups.values()].sort((a, b) => a[0][5] - b[0][5]);
  for (const g of ordered) g.sort((a, b) => a[1].length - b[1].length);
  const deck = [], seen = new Set(), cursor = new Uint32Array(ordered.length);
  const take = (limit) => {
    let added = false;
    for (let i = 0; i < ordered.length && deck.length < limit; i++) {
      const rec = ordered[i][cursor[i]];
      if (!rec) continue;
      cursor[i]++;
      added = true;
      if (seen.has(rec[0])) continue;
      seen.add(rec[0]);
      deck.push(rec);
    }
    return added;
  };
  take(fastTrack);
  const ft = deck.length;
  while (deck.length < cap && take(cap));
  return { deck, ft, ranks: listed ? 'list' : 'deck' };
}

/** Writes one deck file and returns its manifest entry. */
function writeDeck(lang, base, pairs, freqDir, ids) {
  const { deck, ft, ranks } = buildDeck(lang, pairs, readFreq(freqDir, lang), sizeFor(base));
  if (!ids && deck.length < MIN_DECK) return null;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${lang}-${base}.json`), `[\n${deck.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
  return { t: lang, b: base, n: deck.length, ft, ids, ranks };
}

/** Merges deck entries into web/data/langs.json: { langs: {code: [name, native, speech locale]}, pairs: [...] }. */
function writeManifest(entries, replaceAll) {
  const path = join(OUT, 'langs.json');
  const old = !replaceAll && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).pairs : [];
  const pairs = new Map([...old, ...entries].map((e) => [`${e.t}-${e.b}`, e]));
  const sorted = [...pairs.values()].sort((x, y) => LANGS[x.t][0].localeCompare(LANGS[y.t][0]) || LANGS[x.b][0].localeCompare(LANGS[y.b][0]));
  const langs = Object.fromEntries(Object.entries(LANGS).map(([code, [name, native, tts]]) => [code, [name, native, tts]]));
  writeFileSync(path, `{"langs":${JSON.stringify(langs)},\n"pairs":[\n${sorted.map((e) => JSON.stringify(e)).join(',\n')}\n]}\n`);
  console.log(`${sorted.length} decks, ${fmtMb(sorted)} sentences in total`);
}
const fmtMb = (pairs) => pairs.reduce((sum, e) => sum + e.n, 0).toLocaleString('en');

/** Builds both directions of each given language-pair folder. Runs inside a worker thread. */
async function buildFolders({ dir, folders, freqDir }) {
  const entries = [];
  for (const folder of folders) {
    const [a, b] = folder.split('-'), forward = new Map(), backward = new Map();
    for (const file of readdirSync(join(dir, folder))) {
      for await (const line of lines(join(dir, folder, file))) {
        const f = line.split('\t');
        if (f.length !== 4 || f[0] !== tagOf(a) || f[1] !== tagOf(b)) continue;
        const first = f[2].trim(), second = f[3].trim();
        if (!forward.has(first)) forward.set(first, { text: first, tr: second });
        if (!backward.has(second)) backward.set(second, { text: second, tr: first });
      }
    }
    entries.push(writeDeck(a, b, forward.values(), freqDir, false), writeDeck(b, a, backward.values(), freqDir, false));
  }
  return entries.filter(Boolean);
}

async function fromPairs(freqDir, dir) {
  const folders = readdirSync(dir, { withFileTypes: true }).filter((d) => {
    const [a, b] = d.name.split('-');
    return d.isDirectory() && LANGS[a] && LANGS[b] && a !== b;
  }).map((d) => d.name);
  const workers = Math.min(availableParallelism(), folders.length);
  const shares = Array.from({ length: workers }, (_, k) => folders.filter((_, i) => i % workers === k));
  const results = await Promise.all(shares.map((share) => new Promise((done, fail) => {
    new Worker(SELF, { workerData: { dir, folders: share, freqDir } }).once('message', done).once('error', fail);
  })));
  writeManifest(results.flat(), true);
}

async function fromExports(freqDir, lang, base, sentencesPath, linksPath, audioPath) {
  for (const code of [lang, base]) if (!LANGS[code]) throw new Error(`Unknown language "${code}". Known: ${Object.keys(LANGS).join(', ')}`);
  const target = new Map(), source = new Map(), audio = new Map(), pairs = [], linked = new Set();
  for await (const line of lines(sentencesPath)) {
    const [id, l, text] = line.split('\t');
    if (l === lang) target.set(+id, text); else if (l === base) source.set(+id, text);
  }
  if (audioPath) for await (const line of lines(audioPath)) {
    const [sid, aid] = line.split('\t');
    if (target.has(+sid) && !audio.has(+sid)) audio.set(+sid, +aid);
  }
  for await (const line of lines(linksPath)) {
    const [a, b] = line.split('\t').map(Number);
    if (!target.has(a) || !source.has(b) || linked.has(a)) continue;
    linked.add(a);
    pairs.push({ id: a, text: target.get(a), tr: source.get(b), audio: audio.get(a) });
  }
  // Stable sort: among equally long sentences for a word, one with a native recording is picked first.
  pairs.sort((x, y) => !!y.audio - !!x.audio);
  writeManifest([writeDeck(lang, base, pairs, freqDir, true)], false);
}

if (!isMainThread) parentPort.postMessage(await buildFolders(workerData));
else {
  const argv = process.argv.slice(2), flag = argv.indexOf('--freq');
  const freqDir = flag < 0 ? null : argv.splice(flag, 2)[1];
  const [mode, ...args] = argv;
  if (mode === 'pairs' && args.length === 1) await fromPairs(freqDir, args[0]);
  else if (mode === 'exports' && args.length >= 4 && args.length <= 5) await fromExports(freqDir, ...args);
  else {
    console.error('usage: build_data.mjs pairs <dir> [--freq <dir>] | exports <learn> <speak> <sentences.tsv> <links.tsv> [audio.tsv] [--freq <dir>]');
    process.exit(1);
  }
}
