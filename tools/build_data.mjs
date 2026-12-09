#!/usr/bin/env node
// Builds the per-language cloze decks in web/data from Tatoeba sentence pairs.
//
//   node build_data.mjs pairs <dir> [--freq <dir>]
//       <dir> holds Tatoeba Challenge test sets named "<a>-<b>.txt" (one of a/b is eng),
//       tab-separated: lang1, lang2, sentence1, sentence2.
//
//   node build_data.mjs exports <lang> <sentences.tsv> <links.tsv> [sentences_with_audio.tsv] [--freq <dir>]
//       Official Tatoeba exports (downloads.tatoeba.org): sentences = id, lang, text;
//       links = id, translation id; audio = sentence id, audio id, ...
//       Records then carry real Tatoeba sentence ids and audio ids for native recordings.
//
//   --freq <dir> holds hermitdave/FrequencyWords lists ("<code>.txt", one "word count" per line, most
//   common first). A list is used when it covers the deck's tokenisation; otherwise words are ranked
//   by their frequency within the given sentences.
import { createReadStream, readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../web/data');
const CAP = 5000, FAST_TRACK = 3000, MIN_COVERAGE = 0.7;
// code: [English name, native name, speech locale, FrequencyWords code, corpus language tag if it differs]
const LANGS = {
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

const lines = (path) => createInterface({ input: createReadStream(path), crlfDelay: Infinity });

const fnv1a = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

function readFreq(dir, lang) {
  const path = dir && LANGS[lang][3] && join(dir, `${LANGS[lang][3]}.txt`);
  if (!path || !existsSync(path)) return null;
  return new Map(readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line, i) => [line.slice(0, line.indexOf(' ')), i + 1]));
}

/**
 * pairs: iterable of {id?, text, en, audio?}; freq: Map word → rank from a frequency list, or null.
 * Returns deck records [id, text, en, start, len, rank, audio?] and where the ranks came from.
 */
function buildDeck(lang, pairs, freq) {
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
    if (size < (unspaced ? 6 : 3) || size > (unspaced ? 40 : 12) || s.text.length > 80 || s.en.length > 100) continue;
    let best;
    for (const t of s.tokens) {
      const r = rank.get(t.key);
      if (!r || (!listed && count.get(t.key) < 2) || proper(t.key) || (t.len < 2 && !HAN.test(t.key))) continue;
      if (!best || r > best.r || (r === best.r && t.len > best.len)) best = { ...t, r };
    }
    if (!best) continue;
    const g = groups.get(best.key) ?? groups.set(best.key, []).get(best.key);
    g.push([s.id ?? fnv1a(s.text), s.text, s.en, best.index, best.len, best.r, ...(s.audio ? [s.audio] : [])]);
  }

  // Round-robin over words in frequency order: round 0 (one sentence per word) is the Fast Track,
  // later rounds add further sentences for the same words until the deck is full.
  const ordered = [...groups.values()].sort((a, b) => a[0][5] - b[0][5]);
  for (const g of ordered) g.sort((a, b) => a[1].length - b[1].length);
  const deck = [], seen = new Set();
  let ft = 0;
  for (let round = 0; deck.length < CAP && ordered.some((g) => g.length > round); round++) {
    for (const g of ordered) {
      if (deck.length >= (round ? CAP : FAST_TRACK)) break;
      const rec = g[round];
      if (!rec || seen.has(rec[0])) continue;
      seen.add(rec[0]);
      deck.push(rec);
    }
    if (round === 0) ft = deck.length;
  }
  return { deck, ft, ranks: listed ? 'list' : 'deck' };
}

function write(lang, { deck, ft, ranks }, ids) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${lang}.json`), `[\n${deck.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
  const manifestPath = join(OUT, 'langs.json');
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
  const [name, native, tts] = LANGS[lang];
  const entry = { code: lang, name, native, tts, n: deck.length, ft, ids, ranks };
  const at = manifest.findIndex((m) => m.code === lang);
  if (at < 0) manifest.push(entry); else manifest[at] = entry;
  manifest.sort((a, b) => a.name.localeCompare(b.name));
  writeFileSync(manifestPath, `[\n${manifest.map((m) => JSON.stringify(m)).join(',\n')}\n]\n`);
  console.log(`${lang}: ${deck.length} sentences, ${ft} fast-track words, ranks from ${ranks}`);
}

async function fromPairs(freqDir, dir) {
  for (const file of readdirSync(dir).filter((f) => /^[a-z]{3}-[a-z]{3}\.txt$/.test(f))) {
    const codes = basename(file, '.txt').split('-');
    const col = codes.findIndex((c) => c !== 'eng');
    const lang = codes[col];
    if (!LANGS[lang]) continue;
    const pairs = [];
    for await (const line of lines(join(dir, file))) {
      const f = line.split('\t');
      if (f.length === 4 && f[col] === (LANGS[lang][4] ?? lang)) pairs.push({ text: f[2 + col].trim(), en: f[3 - col].trim() });
    }
    write(lang, buildDeck(lang, pairs, readFreq(freqDir, lang)), false);
  }
}

async function fromExports(freqDir, lang, sentencesPath, linksPath, audioPath) {
  if (!LANGS[lang]) throw new Error(`Unknown language "${lang}". Known: ${Object.keys(LANGS).join(', ')}`);
  const target = new Map(), eng = new Map(), audio = new Map(), pairs = [], linked = new Set();
  for await (const line of lines(sentencesPath)) {
    const [id, l, text] = line.split('\t');
    if (l === lang) target.set(+id, text); else if (l === 'eng') eng.set(+id, text);
  }
  if (audioPath) for await (const line of lines(audioPath)) {
    const [sid, aid] = line.split('\t');
    if (target.has(+sid) && !audio.has(+sid)) audio.set(+sid, +aid);
  }
  for await (const line of lines(linksPath)) {
    const [a, b] = line.split('\t').map(Number);
    if (!target.has(a) || !eng.has(b) || linked.has(a)) continue;
    linked.add(a);
    pairs.push({ id: a, text: target.get(a), en: eng.get(b), audio: audio.get(a) });
  }
  // Stable sort: among equally long sentences for a word, one with a native recording is picked first.
  pairs.sort((x, y) => !!y.audio - !!x.audio);
  write(lang, buildDeck(lang, pairs, readFreq(freqDir, lang)), true);
}

const argv = process.argv.slice(2), flag = argv.indexOf('--freq');
const freqDir = flag < 0 ? null : argv.splice(flag, 2)[1];
const [mode, ...args] = argv;
if (mode === 'pairs' && args.length === 1) await fromPairs(freqDir, args[0]);
else if (mode === 'exports' && args.length >= 3 && args.length <= 4) await fromExports(freqDir, ...args);
else {
  console.error('usage: build_data.mjs pairs <dir> [--freq <dir>] | exports <lang> <sentences.tsv> <links.tsv> [audio.tsv] [--freq <dir>]');
  process.exit(1);
}
