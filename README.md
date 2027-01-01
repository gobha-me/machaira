<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.svg">
  <img src="docs/images/banner-light.svg" width="760" alt="Sword: warm, local-first Bible study, SWORD Project, self-hosted.">
</picture>

**A warm, local-first Bible study tool you host yourself.**

[![License: GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/gobha-me/machaira?label=latest%20release)](https://github.com/gobha-me/machaira/releases)

## What Sword is

**Sword** is a Bible study app. It pairs a paper-textured reading experience with real study tools. These include a module library, verse comparison, Strong's lookup, exact and "by meaning" search, a journal, and a bring-your-own-model study partner.

It is part of the [SWORD Project](https://www.crosswire.org/sword/) family, the open ecosystem behind [BibleTime](https://bibletime.info/) and [Xiphos](https://xiphos.org/). Content is **real, never mocked**. Modules are downloaded from official SWORD repositories on demand. Features without a backend show honest empty or disabled states.

The app is called **Sword**. The repo, container image and Helm chart are called `machaira` (Greek μάχαιρα, "sword").

## What you can do

- Read any installed translation, with highlights and read-aloud follow-along.
- Compare verses side by side and look up Strong's entries.
- Search by exact words, or by meaning once an embeddings provider is set up.
- Follow cross-references on the cross-link map.
- Keep a Markdown journal and explore a graph of linked passages.
- Ask a study partner, using the model provider you choose.
- Install modules from the official SWORD repositories, or import a SWORD ZIP.

## In action

![Sword Read view on desktop in the Paper theme: a left navigation rail, chapter and translation pickers, and Genesis 1 in a serif typeface with one highlighted verse and footnotes below.](docs/images/read-desktop.png)

<img src="docs/images/read-mobile.png" width="320" alt="Sword Read view on a phone in the Paper theme: Genesis 1 with one highlighted verse and footnotes, and a bottom bar with Read, Study, Search, Journal and More.">

*These screenshots come from a local build that uses the repo's sample fixture (three verses of World English Bible, Genesis 1). In a real install, Sword reads the real SWORD modules you download.*

## Screens

| Screen | What it does |
| --- | --- |
| **Read** | Read a chapter in any installed translation on phone, tablet or desktop. Highlights, passage tools and read-aloud follow-along. |
| **Study** | Compare verses side by side. Strong's glosses, commentary, cross-references and passage notes. |
| **Search** | Exact-word search, plus "by meaning" search when set up. Type or hold to talk. |
| **Map** | "The cross-link map" (`#/map`). An arc diagram of cross-references between books, chapters and verses, with an accessible list view. |
| **Library** | Browse the official SWORD repositories. Install modules or import a local SWORD ZIP. |
| **Journal** | Markdown notes with tags, and a graph of linked passages. |
| **Settings** | Accounts, providers, themes, text size and reading options. |

An opt-in **Plan** screen (a reading plan) appears in the navigation once you turn it on.

## Accessibility by design

Sword is built to be comfortable to read. Colour is never the only cue.

- **Reading fonts.** Scripture is set in Newsreader and the interface in Instrument Sans. Each reader can switch to Atkinson Hyperlegible, Lexend or OpenDyslexic. All five fonts are open (OFL 1.1) and self-hosted.
- **Themes.** Paper, Cream, Soft blue and Ink (dark). Cream and Soft blue are gentle reading tints.
- **Dyslexia-friendly preset.** One switch in Settings applies Atkinson Hyperlegible, extra spacing, taller lines and the Cream tint. Turn it off to restore your earlier choices.
- **Text size and motion.** Scripture text size is adjustable. Reduce motion can follow your device, or be always on or always off.
- **Keyboard and screen readers.** Open the study partner with Ctrl/⌘+Shift+Y. Escape closes it and returns focus. The Map has an accessible list view.
- **Not colour alone.** Highlighted verses keep an underline and selected verses a dashed outline, so they still read in greyscale.
- **Checked in CI.** The repo runs automated accessibility checks (axe-core with Playwright) and lints templates with `eslint-plugin-vuejs-accessibility`.

<img src="docs/images/accessibility-strip.png" width="620" alt="Sword Read view shown six ways, two per row: Paper, Cream, Soft blue, Ink (dark), the Dyslexia-friendly preset (Atkinson Hyperlegible with extra spacing, taller lines and a Cream tint), and a greyscale copy of Paper to check the screen without colour.">

## Quick start

You need Docker Compose 2.24 or newer. Copy the template, generate a key, and start Sword:

```sh
cp .env.example .env
sed -i "s|^MACHAIRA_SECRET_KEY=.*|MACHAIRA_SECRET_KEY=$(openssl rand -base64 32)|" .env
docker compose up -d
```

Open **http://localhost:5274**. On a new database, the login screen asks you to create the first administrator.

Set `MACHAIRA_VERSION` in `.env` to the release you want to run. Keep the same secret key and data volume across restarts. Losing the key makes saved provider credentials unrecoverable.

Other ways to run it:

- **Container image:** `ghcr.io/gobha-me/machaira:<version>` for `linux/amd64` and `linux/arm64`.
- **Helm chart:** `deploy/helm/machaira`, one replica.

  > [!WARNING]
  > Do not run a plain `helm upgrade` on machaira until the chart codifies the live probes and digest pin ([issue #499](https://github.com/gobha-me/machaira/issues/499)).

- **From source:** `npm install` then `npm run dev` (Node.js 20+, with a `MACHAIRA_SECRET_KEY` set).

Details for all of these are in [Self-Hosting](https://github.com/gobha-me/machaira/wiki/Self-Hosting).

### Read-aloud cache storage

The server caches generated read-aloud audio in `tts-audio-cache` beside the SQLite database.
The default path is `server/data/tts-audio-cache` when running from source and
`/app/server/data/tts-audio-cache` on the Compose `machaira-data` volume or the Helm persistent volume.

A cold Kokoro run with voice `af_heart` (MP3, 128 kb/s) produced 13,597,768 bytes across 182 verses
and 849.360 seconds of audio, averaging about 74,713 bytes per verse and 16,009 bytes per second.
At that mean, roughly 31,000 generated verses in one voice would take about 2,300 MB before applying
the configured cap. Actual usage varies with the translation, voice, and verses played.

The cache defaults to 512 MiB and evicts least recently used entries to stay within the cap.
That is one tenth of the Helm chart's default 5 GiB volume, leaving 4.5 GiB outside the cache
budget for SQLite, installed SWORD modules, and any model caches on that volume.
Set `MACHAIRA_TTS_CACHE_MAX_MIB` to a positive whole number or `MACHAIRA_TTS_CACHE_ENABLED=false`
to turn caching off. For Compose, set these in `.env` or the file selected by `MACHAIRA_ENV_FILE`.
For Helm, use `ttsCache.maxMiB` and `ttsCache.enabled`. Allow room on the data volume for the
cache cap, database, installed modules, and model caches. If the cap exceeds the available space,
the server logs a warning and continues starting. Administrators can also see the warning in Storage.

#### Read-aloud cache sizing

Suggested caps assume the rest of the volume is available for other data. Lower the cap if that
data needs more room. Counts are whole, fully voiced translations at one voice each. They use a
rounded-up budget of 2,400 MB for the measured MP3 setting and scale that budget by bitrate for the
alternatives. MB is decimal and the volume and cap sizes are binary.

| Data volume | Suggested cache cap | MP3 128 kb/s (measured basis, 2,400 MB budget) | MP3 64 kb/s (projection, 1,200 MB) | Opus at an illustrative 32 kb/s (projection, 600 MB) |
| --- | --- | ---: | ---: | ---: |
| 5 GiB | 512 MiB | 0 | 0 | 0 |
| 10 GiB | 2 GiB | 0 | 1 | 3 |
| 20 GiB | 5 GiB | 2 | 4 | 8 |

A zero means the cap can cache some verses and will evict older audio before retaining a whole
translation. [Issue #548](https://github.com/gobha-me/machaira/issues/548) keeps MP3 128 kb/s as the
default and considers MP3 64 kb/s and Opus, with the Opus bitrate and supported presets still to be
confirmed. The projections assume the measured audio duration. Codec and per-file overhead can
change actual sizes. MP3 128 kb/s is the basis for sizing a Kokoro deployment today.

Use **Settings → Administration → Storage** to clear cached audio for a translation or the whole
server. Uninstalling a translation removes files linked only to that translation. You can exclude
`tts-audio-cache` from backups because audio is regenerated on playback. Keep backing up the
SQLite database and its matching deployment secret key.

### Upgrading to the shared Study Partner provider

Before upgrading, stop the app and back up its SQLite database and
deployment secret key together using your existing backup process. Keep the
backup protected and verify it can be restored. On first startup, the saved
provider and key from the earliest-created administrator with a configuration
become shared. Other users' saved configurations and keys are retained in the
database. Chat history remains personal.

Check **Settings → Administration → Study Partner provider** after upgrading.
If no administrator had a saved configuration, set up a provider there. If
you need to roll back, restore the pre-upgrade database and its matching secret
key with the previous version of the app.

### Upgrading to shared semantic search

Before upgrading, follow the database and secret-key backup procedure above.
To roll back, restore the pre-upgrade database backup and use the same secret
key with the previous version of the app.

The upgrade uses the saved embedder from the earliest-created administrator
who configured one, and carries over their enabled, acknowledged opt-ins for
installed, eligible modules. Without a saved embedder, the earliest-created
administrator supplies the opt-ins. Existing per-user records are retained.

A compatible ready index may carry over after its cached text is checked
against the installed content. If the check cannot verify it or any indexed
module falls outside the shared eligible set, the whole index stays in the
legacy tables and an administrator must rebuild it. If a module's cached text
does not match the installed edition, an administrator must also confirm its
new consent. A compatible promoted subset can serve its existing modules. Rebuild to include any eligible modules it did not index.
Changes to the eligible set after promotion mark the index stale.

In **Settings → Administration**, verify the shared embeddings provider and
check the index status. Use the Library to review the shared indexing choices.
Enabling a review-required module still needs an explicit administrator
acknowledgement of the installed source and its license.

## Bring your own models (optional)

Reading, study, exact search and the library need no AI provider. The rest is opt-in and set up in **Settings**.

- **Study partner.** An administrator connects an OpenAI-compatible service, Anthropic, or a local server such as Ollama in **Settings → Administration**.
- **Semantic search.** An administrator configures a shared embeddings provider and rebuilds the index in **Settings → Administration**. Members search the shared index.
- **Voice.** Read-aloud and voice input use an order you set: browser, local (Speaches, Kokoro) or cloud. Cloud stays off until you add it.
- **Your keys.** Provider keys are encrypted and used only on the server.

Setup steps are in [Voice and Providers](https://github.com/gobha-me/machaira/wiki/Voice-and-Providers).

## Architecture at a glance

- **`client/`** is a Vue 3 single-page app (Vite, TypeScript, Pinia).
- **`server/`** is Fastify around `libsword`, with accounts and encrypted provider keys in SQLite.
- **`shared/`** holds the Scripture reference contracts.

![Sword architecture, top to bottom. The Sword web app in your browser (Vue 3, Vite, TypeScript, Pinia) calls the Sword server (Fastify) over /api. The server holds accounts and sessions, the SWORD engine (node-sword-interface over libsword, one request at a time), and provider calls with keys decrypted only on the server. Data lives under /app/server/data: a SQLite database, SWORD modules and a cross-references database. Outside the app, drawn dashed: SWORD repositories for module downloads and your own optional model providers.](docs/images/architecture.svg)

More in [Architecture and Data](https://github.com/gobha-me/machaira/wiki/Architecture-and-Data).

## Documentation (Wiki)

- [Home](https://github.com/gobha-me/machaira/wiki/Home): start here.
- [Self-Hosting](https://github.com/gobha-me/machaira/wiki/Self-Hosting): Compose, container image, Helm, local development, storage and configuration.
- [Voice and Providers](https://github.com/gobha-me/machaira/wiki/Voice-and-Providers): read-aloud, voice input, study-partner providers, semantic search and the module catalog.
- [Architecture and Data](https://github.com/gobha-me/machaira/wiki/Architecture-and-Data): workspaces, accounts, encryption and cross-reference data.
- [Roadmap](https://github.com/gobha-me/machaira/wiki/Roadmap): the latest release, finished milestones and open focus areas.
- [Model Survey](https://github.com/gobha-me/machaira/wiki/Model-Survey): the method for the study-partner model survey. No results yet.

Work is tracked as [GitHub issues](https://github.com/gobha-me/machaira/issues).

## Credits and license

- **Cross-references:** [OpenBible.info](https://www.openbible.info/labs/cross-references/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The bundled 2026-10-19 snapshot has 344,799 links.
- **SWORD engine and modules:** built on [CrossWire](https://www.crosswire.org/)'s `libsword` (GPL-2.0+). Bible texts and lexicons come from CrossWire and their copyright holders, under their own licenses. Installing a module accepts that module's terms.
- **Fonts:** Newsreader, Instrument Sans, Atkinson Hyperlegible, Lexend and OpenDyslexic, each under OFL 1.1. Notices ship in `client/public/fonts/`.
- **Sword itself:** [GPL-2.0-or-later](LICENSE).

<!-- Agent: Arete -->
