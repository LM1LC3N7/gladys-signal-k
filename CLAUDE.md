# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM, no
build step) that runs in its own sandboxed Docker container and talks to Gladys
through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It reads a Signal K server (a boat) over HTTP on the
local network. Never tested on a real boat. The decisions are in `TODO.md`.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner
node --test test/switches.test.js         # one file
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
node scripts/mutants.mjs                  # each guard removed in turn: a test must fail
npx github:GladysAssistant/integration-store .   # store admission checks
```

## Architecture

```
index.js            SDK wiring only: handlers registered before connect()
src/handlers.js     manifest actions and device commands -> the app
src/app.js          pace, statuses, badges, publications
src/client.js       the Signal K routes; src/http.js: one bounded exchange, certificate
src/catalog.js      vessel tree -> things and readings (pure); src/convert.js: units
src/devices.js      things -> Gladys devices and states (pure)
src/switches.js     one PUT and its reading back; src/access.js: the access request
src/identity.js     the key of a boat, kept when its identifiers change (pure)
src/memory.js       /data (src/store.js): client id, refused token, boats (marks)
src/config.js       configuration; src/i18n.js: texts; src/constants.js: limits
test/               helpers (scripted client, virtual clock), kit (HTTP(S) servers)
```

## Specific to Signal K

- A value is published only if its date is recent on the clock of the **server**.
  Unknown is `null`, never 0. An unexpected unit is unknown.
- The token goes out only after the certificate check, never through a redirect.
  Never log it, nor the position, nor the identifiers of the boat.
- For HTTPS, `agent: false` must stay out of the request: with it Node ignores
  `createConnection` and opens a connection of its own, in clear.
- A command is one PUT, never sent again. A 401/403 on it never discards the token.
- "Off" never waits: it replaces an "on" under way and goes out even if the last reading
  failed. A failure is said; it is never kept to be sent later. Exception: refused while
  the boat is in doubt (`formerBoat()`, `target.doubt`), with a text of its own.
- Two boats are never merged on a guess: see `src/identity.js`.
- Decisions on delays use the monotonic clock; the wall clock is for dates only.
- Never read GPL/AGPL code for this module; copy no text of the specification
  (CC BY-SA).

## Rules

- **External ids are forever.** Build them with
  `gladys.externalIds(type, platformId)`, `platformId` being the unique id the
  platform gives the device (serial, cloud id, MAC), never a label. Gladys keys
  devices, their history, scenes and dashboards on them: changing one creates a
  new device and orphans the old one. The same goes for every key users store:
  manifest `config_schema`, `actions`, widget and scene keys, feature keys.
- **Every feature carries `name`, `min`, `max`, `read_only` and
  `has_feedback`**, even where they mean nothing: Gladys stores them NOT NULL.
  `min`/`max` are `0`/`1` for a binary feature, the real range for a numeric
  one, `0`/`0` for a feature without a range (text, image...). A missing one
  can pass the publication on a core that does not check it, then fail when
  the user clicks "Add" (HTTP 422 `t_device_feature.min cannot be null`). The
  SDK's fake Gladys refuses it on publication, and `test/devices.test.js`
  checks them.
- **The container rootfs is read-only.** Write only under `/data`, the one
  writable volume. Never log tokens, passwords or API keys.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except on the README's hand-pushed tag path, which bumps all three
  together before tagging. `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network.
