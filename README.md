# Lacuna

A cloze (fill-in-the-blank) language trainer in the style of Clozemaster, built on Tatoeba sentences.
One codebase: a static web app in `web/`, wrapped unchanged by the Android app in `android/`.

## What it does

- 26 languages in 393 pairs: choose the language you speak and the one you learn. Decks taught from
  English hold up to 15,000 Tatoeba sentence pairs, every other pair up to 3,000 (1.1 million in all).
  Menus are in English.
- Starting levels (Beginner to Expert, by word rank) skip the most common words in Fast Track and Random;
  an unscored placement test suggests one.
- The missing word is the rarest word of each sentence, ranked by film and TV subtitle frequency
  (FrequencyWords). Collections: Fluency Fast Track, 100 / 500 / 1,000 / 2,000 / 3,000 / 5,000 Most Common
  Words, Random, Favorites.
- Multiple choice (4 points) or typing (8 points), with live right/wrong colouring, special-letter keys,
  a hint, and an option to accept answers typed without accents.
- Vocabulary and Listening skills. Audio is a Tatoeba recording when the deck lists one, otherwise
  text-to-speech (Android engine in the app, browser voices on the web with a voice picker).
- Spaced repetition: 25% mastery per correct answer on a due sentence, reviews after 1, 10, 30 and 180 days,
  reset to 0% on a miss. Points = base × (mastery ÷ 25), halved for a hint or an early review.
- Levels, badges, day streak, daily goal, 14-day history, review forecast, a searchable sentence list
  with per-sentence reset, per-language progress, backup and restore.
- Installable and usable offline: a service worker caches the app and every deck you have opened.

- Trouble Spots collects sentences missed twice or more. Typing rounds offer “Show answer,” which counts as a miss.
- An opt-in weekly and all-time leaderboard is available only on a Claude-hosted copy that provides shared storage and viewer identity. GitHub Pages and Android have no leaderboard, accounts, or sync.

## Install

- **Web app:** <https://clavum-figendi.github.io/lacuna/> — installable, works offline after the first load.
- **Android:** download `lacuna-1.0.0.apk` from the
  [latest release](https://github.com/clavum-figendi/lacuna/releases/latest) (minSdk 26, arm64/x86 agnostic, no
  dependencies).

## Web app

No build step. GitHub Actions publishes `web/` to GitHub Pages when web files change on `main`.
To preview locally, serve `web/` from any static host:

    npx serve web

## Android app

`android/` is a Gradle project (minSdk 26, no dependencies). It packages `web/` as assets, serves it to a
WebView from a private https origin, and bridges Android text-to-speech to the page.

    cd android && ./gradlew assembleDebug     # needs the Android SDK; APK lands in app/build/outputs/apk/debug

`.github/workflows/android.yml` builds the same APK on GitHub Actions and attaches it to the run.

## Sentence data

`web/data/<learn>-<speak>.json` holds records `[id, sentence, translation, gapStart, gapLength, wordRank, audioId?]`.
The bundled decks were built from the Tatoeba Translation Challenge dev and test sets (all releases), which carry no sentence ids,
so they have no native recordings and use text-to-speech:

    node tools/build_data.mjs pairs <dir with eng-spa/, deu-eng/, ... folders of dev and test sets> --freq <dir with es.txt, de.txt, ...>

To get real Tatoeba ids, links back to each sentence, and native audio, rebuild a language from the official
exports at https://downloads.tatoeba.org/exports/ :

    node tools/build_data.mjs exports spa eng sentences.csv links.csv sentences_with_audio.csv --freq <dir>

`--freq` points at the 50k lists from https://github.com/hermitdave/FrequencyWords (saved as `<code>.txt`).
Without a usable list (Japanese here) words are ranked by their frequency within the deck.

## Licences

Sentences: Tatoeba, CC BY 2.0 FR. Word ranks: FrequencyWords (OpenSubtitles), CC BY-SA 4.0. Fonts: Bricolage Grotesque and Atkinson Hyperlegible, SIL OFL 1.1.
