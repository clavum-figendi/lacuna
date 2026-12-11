'use strict';
(() => {
  const DAY = 864e5, INTERVALS = [1, 10, 30, 180], TIERS = [100, 500, 1000, 2000, 3000, 5000, 10000, 20000];
  // Starting levels: [name, word rank below which new sentences are skipped]
  const LEVELS = [['Beginner', 0], ['Elementary', 500], ['Intermediate', 1500], ['Upper intermediate', 3000], ['Advanced', 6000], ['Expert', 12000]];
  const PLACEMENT_PER_LEVEL = 3;
  const KEY = 'lacuna.v1', TATOEBA = 'https://tatoeba.org', LIST_LIMIT = 60, BOARD_LIMIT = 50, TROUBLE = 2;
  const WIKTIONARY = { nor: 'no' }; // edition per spoken language where it is not the speech locale's first two letters
  const EMPTY = { fav: 'Star a sentence after answering to add it here.', hard: 'No trouble spots yet. Sentences you miss twice land here.' };
  const defaults = () => ({
    lang: 'spa', base: 'eng', mode: 'mc', skill: 'vocab', round: 10, goal: 100, autoplay: true, rate: 1, theme: 'auto',
    translation: 'always', lenient: false, sfx: true, intro: true, board: false, voices: {}, last: {}, floors: {}, langs: {},
  });
  const TYPES = defaults();
  const BADGES = [
    ['first', 'First gap filled', 'Answer one sentence correctly', (P) => P.right >= 1],
    ['goal', 'Goal getter', 'Reach 100 points in one day', (P) => Math.max(0, ...Object.values(P.days)) >= 100],
    ['streak3', 'Three in a row', 'Play 3 days running', (P) => streak(P.days) >= 3],
    ['streak7', 'Full week', 'Play 7 days running', (P) => streak(P.days) >= 7],
    ['streak30', 'Habit formed', 'Play 30 days running', (P) => streak(P.days) >= 30],
    ['perfect', 'Clean sheet', 'Finish a round of 10 or more without a miss', (P) => P.perfect >= 1],
    ['typist', 'Typist', 'Type 50 correct answers', (P) => P.typed >= 50],
    ['seen100', 'Collector', 'Play 100 different sentences', (P) => Object.keys(P.p).length >= 100],
    ['seen1000', 'Librarian', 'Play 1,000 different sentences', (P) => Object.keys(P.p).length >= 1000],
    ['master10', 'Sticking', 'Master 10 sentences', (P) => masteredCount(P) >= 10],
    ['master100', 'Deep roots', 'Master 100 sentences', (P) => masteredCount(P) >= 100],
    ['level5', 'Level 5', 'Reach level 5', (P) => levelOf(P.score) >= 5],
    ['level10', 'Level 10', 'Reach level 10', (P) => levelOf(P.score) >= 10],
  ];
  const native = window.LacunaNative, synth = window.speechSynthesis, hostTheme = document.documentElement.dataset.theme;
  const view = document.getElementById('view'), toastEl = document.getElementById('toast'), player = new Audio();

  let state = load(), catalog, pickBase, meta, deck, byId, byWord, words, wordAt, accents, levelSizes, collections, round = null, q = null;
  let cloud = null, board = null, boardTab = 'week', published = '', boardRequest = 0, boardLeaving = false;
  let boardWrite = Promise.resolve(), audioCtx, toastTimer, browse = { text: '', filter: 'played' };

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const fmt = (n) => n.toLocaleString('en');
  const pct = (a, b) => (b ? Math.min(100, (100 * a) / b) : 0);
  const plural = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;
  const norm = (s) => s.normalize('NFC').toLocaleLowerCase().replace(/[’`´]/g, "'").trim();
  const fold = (s) => norm(s).normalize('NFD').replace(/\p{M}/gu, '');
  const key = (s) => (state.lenient ? fold(s) : norm(s));
  const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 6e4) / DAY);
  const weekOf = (day) => Math.floor((day + 3) / 7); // weeks run Monday to Sunday
  const levelOf = (score) => Math.floor(Math.sqrt(score / 100)) + 1;
  const levelFloor = (level) => 100 * (level - 1) ** 2;
  const wordOf = (r) => r[1].substr(r[3], r[4]);
  /** The chosen starting level, lowered to the nearest one this deck still has Fast Track sentences for. */
  const levelAt = () => {
    const saved = state.floors?.[state.lang];
    let i = Number.isInteger(saved) && LEVELS[saved] ? saved : 0;
    while (i && !levelSizes[i]) i--;
    return i;
  };
  const floor = () => LEVELS[levelAt()][1];
  const canSpeak = () => !!(native || synth || cloud);
  const prog = () => {
    const P = (state.langs[state.lang] ??= {});
    return Object.assign(P, { p: {}, fav: {}, score: 0, days: {}, seen: 0, right: 0, typed: 0, perfect: 0, badges: [], ...P });
  };

  function load() {
    try { return { ...defaults(), ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return defaults(); }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage unavailable: progress lasts for this visit */ }
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function streak(days) {
    let d = today(), n = 0;
    if (!days[d]) d--;
    while (days[d--]) n++;
    return n;
  }
  function masteredCount(P) {
    let n = 0;
    for (const id in P.p) n += P.p[id][0] === 4;
    return n;
  }
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200);
  }
  function applyTheme() {
    const theme = state.theme === 'auto' ? hostTheme : state.theme;
    if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme;
  }

  function celebrate() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = document.body.appendChild(document.createElement('canvas')), ctx = canvas.getContext('2d');
    const w = (canvas.width = innerWidth), h = (canvas.height = innerHeight), colors = ['#ffb81f', '#3538cd', '#8f95ff', '#0f7a52', '#ffffff'];
    const bits = Array.from({ length: 110 }, (_, i) => ({
      x: w / 2, y: h * 0.35, vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 14 - 4, size: 4 + Math.random() * 6, color: colors[i % colors.length],
    }));
    const born = performance.now(), life = 1800;
    canvas.className = 'confetti';
    (function frame(now) {
      const age = now - born;
      if (age > life) return canvas.remove();
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = Math.min(1, (life - age) / 500);
      for (const b of bits) {
        b.x += b.vx;
        b.y += b.vy;
        b.vy += 0.45;
        ctx.fillStyle = b.color;
        ctx.fillRect(b.x, b.y, b.size, b.size * 0.6);
      }
      requestAnimationFrame(frame);
    })(born);
  }

  // ---------- audio ----------
  function blip(ok) {
    if (!state.sfx) return;
    try {
      audioCtx ??= new AudioContext();
      const t = audioCtx.currentTime, osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(ok ? 660 : 220, t);
      osc.frequency.setValueAtTime(ok ? 990 : 165, t + 0.09);
      gain.gain.setValueAtTime(0.1, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 0.25);
    } catch { /* no Web Audio here: play silently */ }
  }
  /** Browser voices for the current language, best first: chosen voice, exact locale, then higher-quality engines. */
  function voices() {
    const prefix = meta.tts.slice(0, 2), chosen = state.voices[meta.code];
    const score = (v) => (v.voiceURI === chosen ? 8 : 0) + (v.lang.replace('_', '-') === meta.tts ? 2 : 0) + (/natural|neural|enhanced|premium|google|siri/i.test(v.name) ? 1 : 0);
    return (synth?.getVoices() ?? []).filter((v) => v.lang.toLowerCase().startsWith(prefix)).sort((a, b) => score(b) - score(a));
  }
  function tts(text) {
    if (native) {
      if (native.speak(text, meta.tts, state.rate) === false) toast(`No ${meta.name} voice on this device. Add one in Android Settings, Text-to-speech.`);
      return;
    }
    const [voice] = voices();
    if (cloud && !voice) return void cloud.speak(text, { language: meta.tts, rate: Math.max(0.7, state.rate) }).catch(() => {});
    if (!synth) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = meta.tts;
    u.rate = state.rate;
    u.voice = voice ?? null;
    synth.speak(u);
  }
  function stopAudio() {
    player.pause();
    if (native) native.stop(); else { synth?.cancel(); cloud?.stop(); }
  }
  /** Plays the native Tatoeba recording when the deck has one and it can be loaded, else speaks the sentence. */
  function speak(rec) {
    stopAudio();
    if (!rec[6]) return tts(rec[1]);
    player.src = `${TATOEBA}/audio/download/${rec[6]}`;
    player.playbackRate = state.rate;
    player.play().catch((err) => err.name !== 'AbortError' && tts(rec[1]));
  }

  // ---------- deck ----------
  /** Language details by code, from the catalog: { code, name, native, tts }. */
  const langOf = (code) => { const [name, native, tts] = catalog.langs[code]; return { code, name, native, tts }; };
  /** Loads the deck for learning `code` from `base`, falling back to the closest deck that exists. */
  async function setLang(code, base) {
    const { pairs } = catalog, forLang = pairs.filter((x) => x.t === code);
    const pair = forLang.find((x) => x.b === base) ?? forLang.find((x) => x.b === 'eng') ?? forLang[0] ?? pairs.find((x) => x.b === base) ?? pairs[0];
    deck = await (await fetch(`data/${pair.t}-${pair.b}.json`)).json();
    meta = { ...pair, ...langOf(pair.t), base: langOf(pair.b) };
    state.lang = meta.code;
    state.base = pickBase = pair.b;
    save();
    // The deck lists one sentence per word in frequency order first; words that only appear later are rarer still.
    const surface = new Map(), letters = new Set();
    byId = new Map();
    byWord = new Map();
    levelSizes = LEVELS.map(() => 0); // Fast Track sentences left at each starting level
    deck.forEach((r, at) => {
      const w = wordOf(r), k = w.toLowerCase();
      byId.set(r[0], r);
      (byWord.get(k) ?? byWord.set(k, []).get(k)).push(r);
      if (at < meta.ft) for (let i = 0; i < LEVELS.length && r[5] > LEVELS[i][1]; i++) levelSizes[i]++;
      if (!surface.has(k) || r[3]) surface.set(k, w); // prefer the mid-sentence spelling
    });
    words = [...surface.values()];
    wordAt = new Map([...surface.keys()].map((k, i) => [k, i]));
    for (const k of surface.keys()) for (const ch of k) if (ch > '\x7f' && /\p{Script=Latin}/u.test(ch)) letters.add(ch);
    accents = [...letters].sort((a, b) => a.localeCompare(b, meta.tts));
    const fastTrack = deck.slice(0, meta.ft), above = (list) => {
      const min = floor(), { p } = prog();
      return min ? list.filter((r) => r[5] > min || p[r[0]]) : list;
    };
    collections = [
      { id: 'ft', name: 'Fluency Fast Track', get note() { return `One sentence per word, ${floor() ? `from word ${fmt(floor() + 1)} on` : 'most common first'}`; }, get items() { return above(fastTrack); } },
      ...[...TIERS, Infinity].map((hi, i, all) => ({
        id: `t${hi}`,
        name: hi === Infinity ? `Beyond ${fmt(TIERS.at(-1))}` : `${fmt(hi)} Most Common Words`,
        note: `Missing word ranks ${fmt((all[i - 1] ?? 0) + 1)}${hi === Infinity ? ' and rarer' : `–${fmt(hi)}`}`,
        items: deck.filter((r) => r[5] <= hi && r[5] > (all[i - 1] ?? 0)),
      })).filter((c) => c.items.length),
      { id: 'all', name: 'Random', get note() { return floor() ? `Sentences from word ${fmt(floor() + 1)} on, shuffled` : 'Every sentence, shuffled'; }, get items() { return above(deck); }, shuffle: true },
      { id: 'hard', name: 'Trouble Spots', note: 'Sentences you have missed twice or more', personal: true, get items() { const { p } = prog(); return deck.filter((r) => p[r[0]]?.[2] >= TROUBLE); } },
      { id: 'fav', name: 'Favorites', note: 'Flat 2 points per answer', personal: true, get items() { const { fav } = prog(); return deck.filter((r) => fav[r[0]]); } },
    ];
    browse.text = '';
    document.getElementById('lang-pill').textContent = meta.base.code === 'eng' ? meta.name : `${meta.name} · ${meta.base.name}`;
  }

  function buildRound(col, review) {
    const { p } = prog(), t = today(), size = state.round, items = review && col.id === 'all' ? deck : col.items;
    const due = shuffle(items.filter((r) => p[r[0]]?.[1] <= t));
    if (review) return due.slice(0, size);
    const fresh = items.filter((r) => !p[r[0]]);
    const reviews = due.slice(0, fresh.length ? size >> 1 : size);
    const picked = [...reviews, ...(col.shuffle ? shuffle(fresh) : fresh).slice(0, size - reviews.length)];
    if (picked.length < size) {
      const taken = new Set(picked);
      picked.push(...shuffle(items.filter((r) => !taken.has(r))).slice(0, size - picked.length));
    }
    return shuffle(picked);
  }

  /** The answer plus three distractors of similar frequency that are not accent or case variants of it. */
  function choices(rec) {
    const answer = wordOf(rec), at = wordAt.get(answer.toLowerCase()), target = fold(answer), pool = [];
    const lo = Math.max(0, Math.min(at - 30, words.length - 61)), hi = Math.min(words.length, lo + 61);
    for (let i = lo; i < hi; i++) if (fold(words[i]) !== target) pool.push(words[i]);
    const cap = rec[3] === 0 && answer[0] !== answer[0].toLowerCase();
    return shuffle([answer, ...shuffle(pool).slice(0, 3).map((w) => (cap ? w[0].toUpperCase() + w.slice(1) : w))]);
  }

  // ---------- game ----------
  function start(id, review) {
    const col = collections.find((c) => c.id === id) ?? collections[0], items = buildRound(col, review);
    if (!items.length) return toast(EMPTY[col.id] ?? 'Nothing to play here yet.');
    if (!review && !col.personal) state.last[state.lang] = col.id;
    round = { col, items, i: 0, score: 0, right: 0, combo: 0, log: [], earned: [], mode: state.mode, skill: canSpeak() ? state.skill : 'vocab', level: levelOf(prog().score) };
    ask();
    if (location.hash === '#round') route(); else location.hash = 'round';
  }
  /** A short unscored test: a few sentences per starting level, easiest first, stopping at the first level failed. */
  function startPlacement() {
    const items = [], bands = [];
    LEVELS.forEach(([, lo], i) => {
      const hi = LEVELS[i + 1]?.[1] ?? Infinity;
      if (!levelSizes[i]) return;
      for (const rec of shuffle(deck.filter((r) => r[5] > lo && r[5] <= hi)).slice(0, PLACEMENT_PER_LEVEL)) { items.push(rec); bands.push(i); }
    });
    if (!items.length) return toast('This deck is too small for a placement test.');
    round = { col: { id: 'placement', name: 'Placement test' }, placement: true, bands, passed: bands[0], items, i: 0, score: 0, right: 0, combo: 0, log: [], earned: [], mode: state.mode, skill: 'vocab', level: levelOf(prog().score) };
    ask();
    if (location.hash === '#round') route(); else location.hash = 'round';
  }
  /** After an answer in a placement test: true when the test is over. Passing a level takes two thirds right. */
  function placementOver() {
    const { bands, log, i, items } = round, band = bands[i - 1];
    if (i < items.length && bands[i] === band) return false;
    let size = 0, right = 0;
    log.forEach((entry, k) => { if (bands[k] === band) { size++; right += entry.ok; } });
    if (right * 3 < size * 2) return true;
    let next = band + 1;
    while (next > band && !levelSizes[next]) next--;
    round.passed = next;
    return i >= items.length;
  }
  function ask() {
    const rec = round.items[round.i];
    q = { rec, answer: wordOf(rec), options: round.mode === 'mc' ? choices(rec) : null, hinted: false, done: false };
    if (round.skill === 'listen') speak(rec); else stopAudio();
  }
  function answer(given) {
    if (q.done) return;
    const P = prog(), t = today(), id = q.rec[0], e = P.p[id], misses = e?.[2] ?? 0, before = P.days[t] ?? 0;
    const exact = norm(given) === norm(q.answer), ok = exact || (round.mode === 'text' && key(given) === key(q.answer));
    let pts = 0, note;
    if (round.placement) {
      round.right += ok;
      round.log.push({ rec: q.rec, ok });
      Object.assign(q, { done: true, ok, given, pts, note: 'Placement question: no points, and nothing is saved.' });
      blip(ok);
      return route();
    }
    if (round.col.id === 'fav') {
      pts = ok * 2;
      note = 'Favorites score a flat 2 points and leave mastery untouched.';
    } else if (ok) {
      const dueNow = !e || e[1] <= t, m = dueNow ? Math.min(4, (e?.[0] ?? 0) + 1) : e[0];
      pts = (round.mode === 'text' ? 8 : 4) * m;
      if (q.hinted || !dueNow) pts = Math.ceil(pts / 2);
      if (dueNow) P.p[id] = [m, t + INTERVALS[m - 1], misses];
      note = `${m * 25}% mastered. ${dueNow ? `Next review in ${plural(INTERVALS[m - 1], 'day')}.` : 'Reviewed early, so half points.'}${q.hinted ? ' Hint used, so half points.' : ''}`;
    } else {
      P.p[id] = [0, t, misses + 1];
      note = `Back to 0% mastered. It is ready for review right away.${misses + 1 === TROUBLE ? ' Added to Trouble Spots.' : ''}`;
    }
    if (ok && !exact) note = `Mind the accents: ${q.answer}. ${note}`;
    P.score += pts;
    if (before + pts) P.days[t] = before + pts;
    P.seen++;
    P.right += ok;
    P.typed += ok && round.mode === 'text';
    round.score += pts;
    round.right += ok;
    round.combo = ok ? round.combo + 1 : 0;
    round.log.push({ rec: q.rec, ok });
    Object.assign(q, { done: true, ok, given, pts, note });
    save();
    blip(ok);
    if (before < state.goal && before + pts >= state.goal) toast(`Daily goal reached: ${fmt(state.goal)} points`);
    if (state.autoplay && canSpeak()) speak(q.rec);
    route();
  }
  function next() {
    round.i++;
    if (round.placement) {
      if (placementOver()) { round.items.length = round.i; stopAudio(); } else ask();
    } else if (round.i < round.items.length) ask();
    else {
      stopAudio();
      const P = prog(), level = levelOf(P.score);
      if (round.right === round.items.length && round.right >= 10) P.perfect++;
      round.earned = BADGES.filter(([id, , , test]) => !P.badges.includes(id) && test(P));
      P.badges.push(...round.earned.map(([id]) => id));
      save();
      publishScore();
      if (level > round.level) toast(`Level up! You reached level ${level}.`);
      if (level > round.level || round.earned.length || round.right === round.items.length) celebrate();
    }
    route();
  }
  function markInput(input) {
    const good = key(q.answer).startsWith(key(input.value));
    input.classList.toggle('ok', good && !!input.value);
    input.classList.toggle('bad', !good);
  }

  // ---------- views ----------
  const seg = (name, label, opts) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([v, text, off]) =>
    `<button type="button" data-do="set" data-arg="${name}" data-val="${v}" aria-pressed="${state[name] === v}"${off ? ' disabled' : ''}>${text}</button>`).join('')}</div>`;
  const field = (label, control) => `<div class="field"><span>${label}</span>${control}</div>`;
  const tile = (label, value, alert, extra = '') => `<div class="tile${alert ? ' alert' : ''}"><span class="num">${value}</span><small>${label}</small>${extra}</div>`;
  const marked = ([, text, , s, n], cls) => `${esc(text.slice(0, s))}<b class="gap ${cls}">${esc(text.substr(s, n))}</b>${esc(text.slice(s + n))}`;
  const lookup = (rec) => (meta.ids
    ? `<a href="${TATOEBA}/sentences/show/${rec[0]}" target="_blank" rel="noopener">Tatoeba #${rec[0]}</a>`
    : `<a href="${TATOEBA}/en/sentences/search?query=${encodeURIComponent(`"${rec[1]}"`)}" target="_blank" rel="noopener">Find on Tatoeba</a>`);

  /** Up to two other deck sentences that use the same missing word. */
  const examples = (rec) => byWord.get(wordOf(rec).toLowerCase()).filter((r) => r !== rec).slice(0, 2).map((r) =>
    `<li><span dir="auto" lang="${meta.tts}">${marked(r, '')}</span><small dir="auto" lang="${meta.base.tts}">${esc(r[2])}</small></li>`).join('');

  function collectionRow(c) {
    const { p } = prog(), t = today(), items = c.items, n = items.length;
    let played = 0, mastered = 0, due = 0;
    for (const r of items) {
      const e = p[r[0]];
      if (e) { played++; mastered += e[0] === 4; due += e[1] <= t; }
    }
    return `<article class="col">
      <div><h3>${c.name}</h3><small>${c.note}. ${fmt(played)} of ${fmt(n)} played, ${fmt(mastered)} mastered.</small></div>
      <div class="row">
        ${due ? `<button class="btn small" data-do="start" data-arg="${c.id}" data-val="review">Review ${fmt(due)}</button>` : ''}
        <button class="btn go small" data-do="start" data-arg="${c.id}" aria-label="Play ${c.name}">Play</button>
      </div>
      <div class="meter thin" role="img" aria-label="${fmt(played)} of ${fmt(n)} played"><i class="gold" style="width:${pct(mastered, n)}%"></i><i style="width:${pct(played - mastered, n)}%"></i></div>
    </article>`;
  }

  function home() {
    const P = prog(), t = today(), level = levelOf(P.score), lo = levelFloor(level), hi = levelFloor(level + 1), pts = P.days[t] ?? 0;
    const current = collections.find((c) => c.id === state.last[state.lang]) ?? collections[0];
    let due = 0, mastered = 0;
    for (const r of deck) {
      const e = P.p[r[0]];
      if (e) { due += e[1] <= t; mastered += e[0] === 4; }
    }
    return `${state.intro ? `<section class="card stack intro">
        <h2>How Lacuna works</h2>
        <p>Each sentence has one word missing. Pick it or type it, hear the sentence, and earn points. Sentences you get right come back after 1, 10, 30 and 180 days until they stick.</p>
        <div class="row"><button class="btn small" data-do="set" data-arg="intro" data-val="false">Got it</button></div>
      </section>` : ''}
      <section class="card hero">
        <div class="ring" style="--p:${pct(P.score - lo, hi - lo)}" role="img" aria-label="Level ${level}"><div><span class="num">${level}</span><small>level</small></div></div>
        <div class="stack">
          <div><h1>${meta.name}</h1><small>${meta.base.code === 'eng' ? '' : `from ${meta.base.name} · `}<span class="num">${fmt(P.score)}</span> points, ${fmt(hi - P.score)} to level ${level + 1}</small></div>
          <div class="row">
            <button class="btn go" data-do="start" data-arg="${current.id}">Play ${current.name}</button>
            ${due ? `<button class="btn" data-do="start" data-arg="all" data-val="review">Review ${fmt(due)} due</button>` : ''}
          </div>
        </div>
      </section>
      <section class="tiles">
        ${tile('Day streak', streak(P.days), false)}
        ${tile(`of ${fmt(state.goal)} points today`, fmt(pts), false, `<div class="meter thin"><i class="${pts >= state.goal ? 'gold' : ''}" style="width:${pct(pts, state.goal)}%"></i></div>`)}
        ${tile('Ready for review', fmt(due), due)}
        ${tile('Sentences mastered', fmt(mastered))}
      </section>
      <section class="card stack">
        ${field('Answer by', seg('mode', 'Answer by', [['mc', 'Multiple choice · 4 pts'], ['text', 'Typing · 8 pts']]))}
        ${field('Skill', seg('skill', 'Skill', [['vocab', 'Vocabulary'], ['listen', 'Listening', !canSpeak()]]))}
        ${field('Start new words at', `<select id="level" aria-label="Starting level">${LEVELS.map(([name, lo], i) =>
          `<option value="${i}"${i === levelAt() ? ' selected' : ''}${levelSizes[i] ? '' : ' disabled'}>${name} · word ${fmt(lo + 1)}+</option>`).join('')}</select>`)}
        <div class="row spread"><small>Higher levels skip the most common words in Fast Track and Random.</small><button class="btn small" data-do="placement">Find my level</button></div>
      </section>
      <section class="card stack"><h2>Collections</h2>${collections.map(collectionRow).join('')}</section>
      <small>Sentences and translations come from <a href="${TATOEBA}" target="_blank" rel="noopener">Tatoeba</a> (CC BY 2.0 FR). ${meta.ranks === 'list'
        ? 'Word ranks follow film and TV subtitle frequency (FrequencyWords, from OpenSubtitles).' : 'Word ranks are counted within this deck.'}</small>`;
  }

  function placementSummary() {
    const [name, lo] = LEVELS[round.passed];
    return `<section class="card stack pop">
        <h1>Your level: ${name}</h1>
        <p>${round.passed ? `You handled the words up to rank ${fmt(lo)}. Starting at ${name} skips them in Fast Track and Random.` : 'Start with the most common words. Retake the test whenever they feel easy.'} You answered ${round.right} of ${round.log.length} correctly; nothing from this test was saved.</p>
        <div class="row">
          <button class="btn go" data-do="level" data-arg="${round.passed}" data-focus>Start at ${name}</button>
          <button class="btn" data-do="quit">Keep ${LEVELS[levelAt()][0]}</button>
        </div>
      </section>
      <ul class="results">${round.log.map(({ rec, ok }) =>
        `<li class="${ok ? '' : 'bad'}"><p dir="auto" lang="${meta.tts}">${marked(rec, ok ? 'ok' : 'bad')}</p><small dir="auto" lang="${meta.base.tts}">${esc(rec[2])}</small></li>`).join('')}</ul>`;
  }
  function summary() {
    if (round.placement) return placementSummary();
    const n = round.log.length, P = prog(), level = levelOf(P.score), pts = P.days[today()] ?? 0;
    return `<section class="card stack pop">
        <h1>${round.right === n ? 'Perfect round' : round.right >= n * 0.7 ? 'Round complete' : 'Round done, more to learn'}</h1>
        <div class="tiles">${tile('Points', `+${fmt(round.score)}`)}${tile('Correct', `${round.right} / ${n}`)}${tile(level > round.level ? 'New level' : 'Level', level, level > round.level)}</div>
        <div><div class="meter"><i class="${pts >= state.goal ? 'gold' : ''}" style="width:${pct(pts, state.goal)}%"></i></div><small>${fmt(pts)} of ${fmt(state.goal)} points today</small></div>
        ${round.earned.map(([, name, how]) => `<div class="verdict ok"><strong>Badge earned: ${name}</strong><div>${how}</div></div>`).join('')}
        <div class="row">
          <button class="btn go" data-do="start" data-arg="${round.col.id}" data-focus>Play again</button>
          <button class="btn" data-do="quit">Back to collections</button>
        </div>
      </section>
      <ul class="results">${round.log.map(({ rec, ok }) =>
        `<li class="${ok ? '' : 'bad'}"><p dir="auto" lang="${meta.tts}">${marked(rec, ok ? 'ok' : 'bad')}</p><small dir="auto" lang="${meta.base.tts}">${esc(rec[2])}</small></li>`).join('')}</ul>`;
  }

  function playView() {
    if (round.i >= round.items.length) return summary();
    const { rec } = q, [id, text, en, s, n, rank] = rec, listen = round.skill === 'listen', P = prog(), speech = canSpeak();
    const gap = round.mode === 'text'
      ? `<input id="answer" class="gap" style="width:${Math.max(2.5, n * 0.75)}em" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-label="Missing word" data-focus>`
      : `<span class="gap" style="width:${Math.max(2.5, n * 0.7)}em"></span>`;
    const sentence = q.done ? marked(rec, q.ok ? 'ok' : 'bad') : `${esc(text.slice(0, s))}${gap}${esc(text.slice(s + n))}`;
    const shown = q.done || (!listen && state.translation === 'always'), translation = shown ? esc(en)
      : listen ? 'Listen, then fill the gap.' : 'The translation appears after you answer.';
    const options = q.options && `<div class="choices">${q.options.map((o, i) => {
      const cls = !q.done ? '' : norm(o) === norm(q.answer) ? ' ok' : o === q.given ? ' bad' : '';
      return `<button type="button" class="btn${cls}" data-do="pick" data-arg="${i}" dir="auto"${q.done ? ' disabled' : ''}><kbd>${i + 1}</kbd>${esc(o)}</button>`;
    }).join('')}</div>`;
    const replay = listen && !q.done ? `<button type="button" class="btn" data-do="say" data-arg="${id}">Replay</button>` : '';
    const controls = q.done
      ? `${options || ''}
         <div class="verdict ${q.ok ? 'ok' : 'bad'} pop" role="status">
           <strong>${!q.ok ? 'Not quite' : round.placement ? 'Correct' : `Correct, +${q.pts}`}</strong>
           ${q.ok || q.options || !q.given ? '' : `<span>You typed <s>${esc(q.given)}</s>.</span>`}
           <div>${esc(q.note)}</div>
           <small><b lang="${meta.tts}">${esc(q.answer)}</b> is word ${fmt(rank)} by frequency.
             <a href="https://${WIKTIONARY[meta.base.code] ?? meta.base.tts.slice(0, 2)}.wiktionary.org/wiki/${encodeURIComponent(q.answer.toLowerCase())}" target="_blank" rel="noopener">Look it up</a> · ${lookup(rec)}</small>
         </div>
         ${examples(rec) && `<ul class="results more"><li class="new"><small>More with <b lang="${meta.tts}">${esc(q.answer.toLowerCase())}</b></small></li>${examples(rec)}</ul>`}
         <div class="row">
           ${speech ? `<button type="button" class="btn small" data-do="say" data-arg="${id}">Listen</button>` : ''}
           ${round.placement ? '' : `<button type="button" class="btn small${P.fav[id] ? ' on' : ''}" data-do="fav" data-arg="${id}" aria-pressed="${!!P.fav[id]}">${P.fav[id] ? '★ Favorite' : '☆ Favorite'}</button>`}
           ${round.placement ? '' : `<button type="button" class="btn small" data-do="known" data-arg="${id}"${P.p[id]?.[0] === 4 ? ' disabled' : ''}>I know this</button>`}
         </div>
         <div class="dock"><button type="button" class="btn go" data-do="next" data-focus>${round.i + 1 < round.items.length ? 'Next sentence' : 'Finish round'}</button></div>`
      : round.mode === 'text'
        ? `${accents.length ? `<div class="keys" aria-label="Special letters">${accents.map((ch) => `<button type="button" class="btn" data-do="key" data-arg="${ch}">${ch}</button>`).join('')}</div>` : ''}
           <div class="dock row"><button class="btn go">Check</button><button type="button" class="btn" data-do="hint">Hint, half points</button><button type="button" class="btn" data-do="reveal">Show answer</button>${replay}</div>`
        : `${options}${replay && `<div class="row">${replay}</div>`}`;
    return `<div class="play-top">
        <button class="btn small" data-do="quit" aria-label="Quit round">✕</button>
        <div class="meter" role="img" aria-label="Sentence ${round.i + 1} of ${round.items.length}"><i style="width:${pct(round.i + q.done, round.items.length)}%"></i></div>
        ${round.combo > 1 ? `<span class="chip">${round.combo} in a row</span>` : ''}
        <span class="num">${fmt(round.score)} pts</span>
      </div>
      <form id="question" class="stack">
        <section class="card stack stage${q.done ? (q.ok ? ' right' : ' wrong') : ''}">
          <small>${round.col.name} · ${P.p[id] ? `${P.p[id][0] * 25}% mastered` : 'new sentence'}</small>
          <p class="sentence" dir="auto" lang="${meta.tts}">${sentence}</p>
          <p class="muted" dir="auto"${shown ? ` lang="${meta.base.tts}"` : ''}>${translation}</p>
        </section>
        ${controls}
      </form>`;
  }

  function listHTML() {
    const { p, fav } = prog(), t = today(), needle = norm(browse.text);
    const keep = {
      played: (r) => p[r[0]], due: (r) => p[r[0]]?.[1] <= t, mastered: (r) => p[r[0]]?.[0] === 4, fav: (r) => fav[r[0]], all: () => true,
    }[browse.filter];
    const hits = deck.filter((r) => keep(r) && (!needle || norm(r[1]).includes(needle) || norm(r[2]).includes(needle)));
    if (!hits.length) return `<p class="muted">${needle ? 'No sentence matches that search.' : 'Nothing here yet. Play a round and your sentences will show up.'}</p>`;
    return `<small>${plural(hits.length, 'sentence')}${hits.length > LIST_LIMIT ? `, showing the first ${LIST_LIMIT}` : ''}</small>
      <ul class="results">${hits.slice(0, LIST_LIMIT).map((r) => {
        const e = p[r[0]];
        return `<li class="${e ? (e[0] === 4 ? 'gold' : '') : 'new'}">
          <p dir="auto" lang="${meta.tts}">${marked(r, '')}</p><small dir="auto" lang="${meta.base.tts}">${esc(r[2])}</small>
          <div class="row">
            <span class="chip">${e ? `${e[0] * 25}%${e[1] <= t ? ', due' : `, due in ${plural(e[1] - t, 'day')}`}` : 'new'}</span>
            ${canSpeak() ? `<button class="btn small" data-do="say" data-arg="${r[0]}">Listen</button>` : ''}
            <button class="btn small${fav[r[0]] ? ' on' : ''}" data-do="fav" data-arg="${r[0]}" aria-pressed="${!!fav[r[0]]}" aria-label="Favorite">${fav[r[0]] ? '★' : '☆'}</button>
            ${e ? `<button class="btn small" data-do="forget" data-arg="${r[0]}">Reset</button>` : ''}
          </div></li>`;
      }).join('')}</ul>`;
  }
  function sentences() {
    const filters = [['played', 'Played'], ['due', 'Due'], ['mastered', 'Mastered'], ['fav', 'Favorites'], ['all', 'Whole deck']];
    return `<section class="stack"><h1>${meta.name} sentences</h1>
      <input id="search" type="search" placeholder="Search in ${meta.name} or ${meta.base.name}" value="${esc(browse.text)}" aria-label="Search sentences">
      <div class="seg" role="group" aria-label="Show">${filters.map(([v, text]) => `<button type="button" data-do="filter" data-arg="${v}" aria-pressed="${browse.filter === v}">${text}</button>`).join('')}</div>
      <div id="list" class="stack">${listHTML()}</div></section>`;
  }

  function stats() {
    const P = prog(), t = today(), buckets = [0, 0, 0, 0, 0], soon = [0, 0, 0, 0];
    const learned = new Set();
    for (const r of deck) {
      const e = P.p[r[0]];
      if (!e) continue;
      const [m, due] = e;
      buckets[m]++;
      soon[due <= t ? 0 : due === t + 1 ? 1 : due <= t + 7 ? 2 : 3]++;
      if (m >= 2) learned.add(wordOf(r).toLowerCase());
    }
    const played = buckets.reduce((a, b) => a + b), level = levelOf(P.score);
    const days = Array.from({ length: 14 }, (_, i) => t - 13 + i), points = days.map((d) => P.days[d] ?? 0);
    const top = Math.max(state.goal, ...points), shade = (i) => (i === 4 ? 'var(--gap)' : `color-mix(in srgb, var(--primary) ${25 + 25 * i}%, var(--bg))`);
    return `<section class="card stack"><h1>${meta.name} stats</h1>
        <div class="tiles">
          ${tile('Total points', fmt(P.score))}${tile('Level', level)}${tile('Day streak', streak(P.days))}
          ${tile('Best day', fmt(Math.max(0, ...Object.values(P.days))))}${tile('Sentences played', fmt(played))}
          ${tile('Answers correct', P.seen ? `${Math.round(pct(P.right, P.seen))}%` : '–')}
          ${tile('Words at 50% or more', fmt(learned.size))}${tile('Starting level', LEVELS[levelAt()][0])}
        </div></section>
      <section class="card stack"><h2>Points per day</h2>
        <div class="days" role="img" aria-label="Points per day for the last 14 days">${points.map((v) =>
          `<div>${v ? fmt(v) : ''}<i class="${v >= state.goal ? 'hit' : ''}" style="height:${pct(v, top) * 0.85}%"></i></div>`).join('')}</div>
        <div class="day-labels">${days.map((d) => `<span>${new Date(d * DAY).toLocaleDateString('en', { weekday: 'narrow', timeZone: 'UTC' })}</span>`).join('')}</div>
        <small>Last 14 days, today on the right. Marigold bars reached the daily goal of ${fmt(state.goal)} points.</small></section>
      <section class="card stack"><h2>Mastery</h2>
        <div class="meter" role="img" aria-label="Sentences by mastery">${buckets.map((b, i) => `<i style="width:${pct(b, played)}%;background:${shade(i)}"></i>`).join('')}</div>
        <div class="legend">${buckets.map((b, i) => `<span><i style="background:${shade(i)}"></i>${i * 25}%: ${fmt(b)}</span>`).join('')}</div>
        <small>Each correct answer on a due sentence adds 25% and schedules the next review in 1, 10, 30, then 180 days. A wrong answer resets it to 0%.</small></section>
      <section class="card stack"><h2>Reviews coming up</h2>
        <div class="tiles">${tile('Due now', fmt(soon[0]), soon[0])}${tile('Tomorrow', fmt(soon[1]))}${tile('Within a week', fmt(soon[2]))}${tile('Later', fmt(soon[3]))}</div></section>
      <section class="card stack"><h2>Badges</h2>
        <div class="badges">${BADGES.map(([id, name, how, test]) => `<div class="badge${P.badges.includes(id) || test(P) ? ' got' : ''}"><strong>${name}</strong><small>${how}</small></div>`).join('')}</div></section>`;
  }

  // ---------- leaderboard (only where the host offers shared storage and viewer identity) ----------
  function standing() {
    const week = weekOf(today());
    let total = 0, weekPts = 0;
    for (const P of Object.values(state.langs)) {
      total += P.score ?? 0;
      for (const d in P.days ?? {}) if (weekOf(+d) === week) weekPts += P.days[d];
    }
    return { uid: board.id, total, week, weekPts, lang: meta.name };
  }
  function publishScore() {
    if (!meta || !board || state.board !== true || boardLeaving) return;
    const row = standing(), key = JSON.stringify(row);
    if (key === published) return;
    published = key;
    boardWrite = boardWrite.then(() => board.db.doc(`scores/${board.id}`).set(row)).catch(() => {
      if (published === key) published = '';
    });
  }
  async function loadBoard() {
    const request = ++boardRequest;
    let html;
    try {
      const snap = await Promise.race([board.db.collection('scores').limit(200).get(), new Promise((_, fail) => setTimeout(fail, 10000))]);
      const mine = standing(), field = boardTab === 'week' ? 'weekPts' : 'total';
      const rows = [mine, ...snap.docs.map((d) => d.data()).filter((r) => typeof r?.uid === 'string' && r.uid !== mine.uid)]
        .filter((r) => Number.isFinite(r[field]) && r[field] > 0 && (boardTab === 'all' || r.week === mine.week))
        .sort((a, b) => b[field] - a[field]).slice(0, BOARD_LIMIT);
      const names = rows.length ? await board.user.profiles(rows.map((r) => r.uid)) : {};
      html = rows.map((r) => `<li class="${r.uid === mine.uid ? 'me' : ''}"><span>${esc(names[r.uid]?.name || 'Someone')}</span><small>${esc(String(r.lang ?? '').slice(0, 24))}</small><span class="num">${fmt(r[field])}</span></li>`).join('')
        || `<li class="muted">No points ${boardTab === 'week' ? 'this week ' : ''}yet. Finish a round to post yours.</li>`;
    } catch {
      html = '<li class="muted">The scores did not load. Check your connection and open this page again.</li>';
    }
    const list = document.getElementById('board');
    if (list && request === boardRequest) list.innerHTML = html;
  }
  function leaderboard() {
    if (!board) return '<section class="card stack"><h1>Leaderboard</h1><p>The leaderboard runs on the copy of Lacuna hosted on claude.ai, among the people that page is shared with. It is not available in this copy.</p></section>';
    if (!state.board) return `<section class="card stack"><h1>Leaderboard</h1>
      <p>Joining shows your name, your total points and this week’s points to everyone this page is shared with. Your sentences and answers stay on this device.</p>
      <div class="row"><button class="btn go" data-do="join">Join the leaderboard</button></div></section>`;
    loadBoard();
    return `<section class="card stack"><h1>Leaderboard</h1>
      <div class="seg" role="group" aria-label="Period">${[['week', 'This week'], ['all', 'All time']].map(([v, text]) => `<button type="button" data-do="board" data-arg="${v}" aria-pressed="${boardTab === v}">${text}</button>`).join('')}</div>
      <ol id="board" class="board"><li class="muted">Loading scores…</li></ol>
      <small>Everyone this page is shared with can see these names and points. Points count across all your languages, weeks run Monday to Sunday, and your row updates when you finish a round.</small>
      <div class="row"><button class="btn small" data-do="leave">Leave and remove my score</button></div></section>`;
  }

  function languages() {
    const { pairs } = catalog, bases = [...new Set(pairs.map((x) => x.b))].map(langOf).sort((x, y) => x.name.localeCompare(y.name));
    return `<section class="stack"><h1>Choose your languages</h1>
      ${field('I speak', `<select id="base" aria-label="I speak">${bases.map((l) => `<option value="${l.code}"${l.code === pickBase ? ' selected' : ''}>${l.name}${l.name === l.native ? '' : ` · ${l.native}`}</option>`).join('')}</select>`)}
      <h2>I want to learn</h2>
      <div class="langs">${pairs.filter((x) => x.b === pickBase).map((x) => {
        const l = langOf(x.t), score = state.langs[x.t]?.score;
        return `<button class="btn${x.t === state.lang && x.b === state.base ? ' on' : ''}" data-do="lang" data-arg="${x.t}">
          <span>${l.name}</span><small lang="${l.tts}">${l.native}</small><small>${fmt(x.n)} sentences${score ? `, ${fmt(score)} pts` : ''}</small></button>`;
      }).join('')}</div>
      <small>${fmt(pairs.length)} language pairs in all. Progress is kept per language you learn and carries over when you change the language you speak. Menus stay in English.</small></section>`;
  }

  function options() {
    const list = native ? [] : voices();
    const engine = native ? 'this device’s text-to-speech engine'
      : list.length ? 'the browser voice chosen above'
        : cloud ? 'a Claude voice, because this browser has no voice for the language'
          : synth ? 'your browser’s default voice; it has none listed for this language, so it may sound off or stay silent'
            : 'nothing: no speech engine is available here, so audio and Listening are off';
    return `<section class="card stack"><h1>Options</h1>
        ${field('Sentences per round', seg('round', 'Sentences per round', [5, 10, 20, 40].map((v) => [v, v])))}
        ${field('Daily goal, points', seg('goal', 'Daily goal', [50, 100, 200, 500].map((v) => [v, v])))}
        ${field('Show the translation', seg('translation', 'Show the translation', [['always', 'Always'], ['after', 'After answering']]))}
        ${field('Accept answers without accents', seg('lenient', 'Accept answers without accents', [[true, 'Yes'], [false, 'No']]))}
        ${field('Theme', seg('theme', 'Theme', [['auto', 'Match device'], ['light', 'Light'], ['dark', 'Dark']]))}
      </section>
      <section class="card stack"><h2>Sound</h2>
        ${field('Play the sentence after answering', seg('autoplay', 'Autoplay', [[true, 'On', !canSpeak()], [false, 'Off']]))}
        ${field('Speech speed', seg('rate', 'Speech speed', [[0.7, 'Slow'], [0.85, 'Relaxed'], [1, 'Normal']]))}
        ${list.length ? field(`${meta.name} voice`, `<select id="voice" aria-label="${meta.name} voice">${list.map((v, i) => `<option value="${esc(v.voiceURI)}"${i ? '' : ' selected'}>${esc(v.name)}</option>`).join('')}</select>`) : ''}
        ${field('Right and wrong chimes', seg('sfx', 'Chimes', [[true, 'On'], [false, 'Off']]))}
        <small>Audio uses a Tatoeba recording when the deck lists one, otherwise ${engine}.</small>
        ${canSpeak() ? '<div class="row"><button class="btn small" data-do="test">Play a sample sentence</button></div>' : ''}
      </section>
      <section class="card stack"><h2>Back up or move progress</h2>
        <small>Progress lives only in this browser or app. Copy the text below to keep a backup, or paste a backup and choose Restore.</small>
        <textarea id="backup" aria-label="Progress backup" spellcheck="false">${esc(JSON.stringify({ ...state, board: undefined }))}</textarea>
        <div class="row">
          <button class="btn" data-do="copy">Copy backup</button>
          <button class="btn" data-do="restore">Restore from text</button>
          <button class="btn" data-do="reset">Erase all progress</button>
        </div>
      </section>`;
  }

  const routes = { home, sentences, stats, leaderboard, options, languages, round: playView };
  function route() {
    const name = location.hash.slice(1), at = routes[name] && (name !== 'round' || round) ? name : 'home';
    if (at !== 'round') stopAudio();
    document.body.classList.toggle('playing', at === 'round' && round.i < round.items.length);
    for (const a of document.querySelectorAll('.bar nav a')) a.toggleAttribute('aria-current', a.hash === `#${at}`);
    view.innerHTML = routes[at]();
    view.querySelector('[data-focus]')?.focus();
  }
  /** Re-renders after a change to one sentence: only the list when browsing, so the search box keeps focus. */
  function refresh() {
    const list = document.getElementById('list');
    if (list) list.innerHTML = listHTML(); else route();
  }

  // ---------- events ----------
  const actions = {
    set(name, el) {
      const v = el.dataset.val;
      state[name] = typeof TYPES[name] === 'number' ? +v : typeof TYPES[name] === 'boolean' ? v === 'true' : v;
      save();
      applyTheme();
      route();
    },
    start: (id, el) => start(id, el.dataset.val === 'review'),
    pick: (i) => answer(q.options[i]),
    next,
    say: (id) => speak(byId.get(+id)),
    test: () => speak(deck[0]),
    quit() { round = q = null; if (location.hash === '#home') route(); else location.hash = 'home'; },
    filter(v) { browse.filter = v; route(); },
    reveal: () => answer(''),
    placement: startPlacement,
    level(i) {
      state.floors = { ...state.floors, [state.lang]: +i };
      round = q = null;
      save();
      if (location.hash === '#home') route(); else location.hash = 'home';
    },
    board(v) { boardTab = v; route(); },
    join() { state.board = true; save(); publishScore(); route(); },
    async leave() {
      if (boardLeaving) return;
      boardLeaving = true;
      try {
        await boardWrite;
        await board.db.doc(`scores/${board.id}`).delete();
        state.board = false;
        published = '';
        save();
        route();
      } catch {
        toast('Could not remove your score. Please try again.');
      } finally {
        boardLeaving = false;
      }
    },
    hint() {
      const input = document.getElementById('answer'), a = q.answer, v = input.value;
      let i = 0;
      while (i < v.length && i < a.length && key(v[i]) === key(a[i])) i++;
      input.value = a.slice(0, i + 1);
      q.hinted = true;
      markInput(input);
      input.focus();
    },
    key(ch) {
      const input = document.getElementById('answer');
      input.setRangeText(ch, input.selectionStart, input.selectionEnd, 'end');
      markInput(input);
      input.focus();
    },
    fav(id) {
      const { fav } = prog();
      if (fav[id]) delete fav[id]; else fav[id] = 1;
      save();
      refresh();
    },
    known(id) {
      const { p } = prog();
      p[id] = [4, today() + INTERVALS[3], p[id]?.[2] ?? 0];
      q.note = 'Marked 100% mastered. Next review in 180 days.';
      save();
      route();
    },
    forget(id) {
      delete prog().p[id];
      save();
      refresh();
    },
    async lang(code) {
      round = q = null;
      try { await setLang(code, pickBase); } catch { return toast('That deck did not load. Check your connection and try again.'); }
      if (location.hash === '#home') route(); else location.hash = 'home';
    },
    copy() {
      const box = document.getElementById('backup');
      box.select();
      navigator.clipboard.writeText(box.value).then(() => toast('Backup copied'), () => toast('Copy blocked here. Select the text and copy it by hand.'));
    },
    async restore() {
      try {
        const data = JSON.parse(document.getElementById('backup').value);
        if (typeof data?.langs !== 'object' || !data.langs) throw new Error('missing progress');
        state = { ...defaults(), ...data, board: state.board };
        round = q = null;
        applyTheme();
        await setLang(state.lang, state.base);
        route();
        toast('Progress restored');
      } catch {
        toast('That text is not a Lacuna backup. Paste the full copied text and try again.');
      }
    },
    reset(_, el) {
      if (!el.dataset.armed) { el.dataset.armed = 1; el.textContent = 'Tap again to erase everything'; return; }
      state = { ...defaults(), lang: state.lang, base: state.base, theme: state.theme, intro: false };
      round = q = null;
      save();
      route();
      toast('Progress erased');
    },
  };

  view.addEventListener('click', (e) => {
    const el = e.target.closest('[data-do]');
    if (el && !el.disabled) actions[el.dataset.do](el.dataset.arg, el);
  });
  view.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('answer');
    if (input?.value.trim()) answer(input.value);
  });
  view.addEventListener('input', (e) => {
    if (e.target.id === 'answer') markInput(e.target);
    else if (e.target.id === 'search') { browse.text = e.target.value; refresh(); }
  });
  view.addEventListener('change', (e) => {
    if (e.target.id === 'base') { pickBase = e.target.value; route(); }
    if (e.target.id === 'level') actions.level(e.target.value);
    if (e.target.id !== 'voice') return;
    state.voices[meta.code] = e.target.value;
    save();
    speak(deck[0]);
  });
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || location.hash !== '#round' || !q || q.done || !q.options) return;
    if (e.key >= '1' && e.key <= String(q.options.length)) answer(q.options[e.key - 1]);
  });
  addEventListener('hashchange', route);
  synth?.addEventListener?.('voiceschanged', () => meta && location.hash === '#options' && document.activeElement?.id !== 'backup' && route());

  // Hosted on claude.ai the page may be offered extras: a Claude voice for browsers without speech
  // synthesis, and shared storage plus viewer identity for the leaderboard. Elsewhere these resolve to nothing.
  const use = (name) => window.claude?.use(name) ?? Promise.resolve(null);
  use('tts').then((voice) => {
    if (!voice) return;
    cloud = voice;
    if (meta && !round) route();
  }, () => {});
  Promise.all([use('db'), use('user')]).then(async ([db, user]) => {
    if (!db || !user) return;
    board = { db, user, id: await user.id() };
    document.getElementById('nav-board').hidden = false;
    publishScore();
    if (meta && location.hash === '#leaderboard') route();
  }).catch(() => {});
  try {
    if (!native) navigator.serviceWorker?.register('sw.js').catch(() => {});
  } catch { /* service workers are refused in this frame: the app simply stays online-only */ }

  (async () => {
    applyTheme();
    catalog = await (await fetch('data/langs.json')).json();
    await setLang(state.lang, state.base);
    publishScore();
    route();
  })().catch(() => {
    view.innerHTML = '<section class="card stack"><h1>The sentence decks did not load</h1><p>Lacuna reads its decks from the <code>data</code> folder next to this page. Serve the folder over HTTP (for example <code>npx serve web</code>) instead of opening the file directly, then reload.</p></section>';
  });
})();
