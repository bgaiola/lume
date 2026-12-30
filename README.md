# Lume

Remote support with the customer present. A technician opens a session and gets a link and a code of five characters. The customer opens the link, chooses what to show and answers each permission: use the mouse and keyboard, take pictures, record, share the clipboard, see another monitor. They also write, talk and send files to each other.

- The customer can show a screen, a window or a phone camera from the browser, with nothing installed. Letting somebody use the mouse and keyboard needs the Lume application (Windows, macOS, Linux).
- What is seen, written or sent travels encrypted between the two computers. The servers introduce them and keep who, when and what was allowed.
- A session survives a cut, a reload or a laptop that sleeps.
- Spanish, Portuguese and English.

## What is where

```
apps/
  api/           accounts, companies, sessions, history, API for other software (NestJS, PostgreSQL)
  web/           the technician's panel and room, app.lumeapp.es (React)
  client-web/    the public page and the customer's side, lumeapp.es (React). Also the inside of the application
  desktop/       the application: Rust engine, Tauri for Windows and macOS, Electron for Linux
services/
  signaling/     introduces the two sides and knows who is in (Socket.IO)
packages/
  protocol/      every message and every request, as Zod schemas
  webrtc/        the session itself, for both sides: connection, permissions, chat, files, voice
  ui/            shared pieces of screen, and the languages
  shared/        identifiers, session codes, styles and fonts
infrastructure/  the servers in containers, the backup and the local database
scripts/         ci/ checks, e2e/ whole sessions in real browsers, site/ what the two sites are built with
docs/            how it works, how it is run, and how other software opens sessions
```

- [How it works](docs/architecture.md)
- [How it is run](docs/operations.md): deploying, going back, backups, what to do when it is down
- [Sessions from other software](docs/connect.md)
- [The application](apps/desktop/README.md)

## Start it here

With Node 22, pnpm 10.33 and Docker:

```bash
pnpm local
```

It installs what is locked, writes a private `.env` with its own secrets, starts PostgreSQL, applies the migrations and leaves the panel at http://localhost:5173 and the customer's side at http://localhost:5174. With no mail service set up, the sign-in email appears in the terminal of the API. What was already there is kept.

## Work on it

| Command                                    | What it does                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `pnpm dev`                                 | Panel, customer's side, API and signaling, reloading                                          |
| `pnpm typecheck`, `pnpm lint`, `pnpm test` | Every project. `turbo` skips what has not changed                                             |
| `pnpm test:e2e`                            | Whole sessions in real browsers, with cuts, files, recordings and a pretend application       |
| `pnpm test:server`                         | Builds the image of the servers and starts it as in production, beside anything already there |
| `pnpm check:live [commit]`                 | Asks the public addresses what they are running and how they answer                           |
| `pnpm format`                              | Prettier                                                                                      |

The tests of the API and those in browsers have a PostgreSQL of their own, which can be thrown away afterwards. The browsers are installed once:

```bash
docker run -d --rm --name lume-test-db -p 127.0.0.1:55433:5432 -e POSTGRES_USER=lume -e POSTGRES_PASSWORD=lume postgres:16-alpine
pnpm exec playwright-core install --with-deps chromium firefox webkit
```

`LUME_E2E_ENGINE=firefox` or `webkit` changes the browser, and `LUME_TEST_CHROME=/usr/bin/google-chrome-stable` the Chrome. `scripts/site/browsers.mjs` has the oldest ones that the pages are built for.

A few rules:

- Code and comments in English. What people read, in Spanish from Spain, with its translation in `src/texts/{pt,en}.json`. A test fails if one is missing. No long dashes.
- Everything that crosses a border (HTTP, socket, data channel, native bridge) has its schema in `packages/protocol`.
- An installed application keeps its own copy of the screens for years. New messages are announced as a feature and never sent to somebody who has not announced it. See [Versions that meet](docs/architecture.md#versions-that-meet).
- A bug is first reproduced where the person meets it, usually in `scripts/e2e`, and the test stays.
- No rounded corners, shadows or gradients. Contrast of 7:1. Everything works with the keyboard.
- Conventional Commits.

UNLICENSED. All rights reserved.
