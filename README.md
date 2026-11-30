# Lume

Lume connects a technician and a customer for attended remote support. Customers can share their screen in a browser. The installed desktop client also allows mouse and keyboard input in a window they select. Each screenshot, recording and control session needs separate customer consent. Image and video downloads stay on the technician's computer. Supported browsers can summarise the technician's own notes locally.

---

## Repository layout

```
apps/
  api/             NestJS 10 backend (auth, users, organizations, sessions)
  web/             React + Vite technician panel
  client-web/      React + Vite end-customer screen-share UI
  desktop/         Desktop customer and technician apps (Tauri / Electron for Linux X11)
packages/
  protocol/        Shared message contracts (Zod schemas + types)
  shared/          Shared utils, validators, common types
  ui/              Shared design system (shadcn/ui based)
  webrtc/          Browser WebRTC SDK (LumeHost / LumeClient)
services/
  signaling/       Socket.io signaling server (SDP/ICE relay, control events)
infrastructure/
  docker/          docker-compose (Postgres, Redis, MinIO, coturn)
  coturn/          coturn server config
docs/
  architecture/    Architectural decision records and overviews
  planning/        Strategy, mockups, original prompts (non-code)
```

---

## Prerequisites

- **Node.js** ≥ 20 (use `nvm use` to honor `.nvmrc`)
- **pnpm** ≥ 9 (`npm i -g pnpm` or via `corepack enable`)
- **Docker Desktop** (for Postgres, Redis, MinIO and coturn locally)
- A **Resend** sending domain for public sign-in emails. Local development prints links in the terminal.
- **Rust** ≥ 1.77 only if you work on the desktop client (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`)

---

## Start Lume locally

With Node 20.17 or newer, pnpm 10.33 and Docker running, from this folder:

```bash
pnpm local
```

This installs the locked dependencies, creates a private local configuration, starts PostgreSQL, applies migrations and opens the services for the technician panel (http://localhost:5173) and customer (http://localhost:5174). Open the panel in your browser. For a first local sign-in, request the email and open the link printed in the API terminal. Existing configuration and database volumes are preserved. Stop the applications with Ctrl+C. Start again with the same command.

Desktop development uses `pnpm desktop:dev` and requires Rust and the Tauri system dependencies. For two computers on separate networks, use the public HTTPS services and configure a TURN relay. The local quickstart is for one computer.

## Top-level scripts

| Command           | What it does                                |
| ----------------- | ------------------------------------------- |
| `pnpm dev`        | Run panel, customer, API and signaling in development |
| `pnpm build`      | Production build for every app and package  |
| `pnpm lint`       | Run ESLint across the monorepo              |
| `pnpm typecheck`  | TypeScript project-wide typecheck           |
| `pnpm test`       | Run unit tests for every package            |
| `pnpm format`     | Prettier write across the repo              |
| `pnpm db:migrate` | Apply Prisma migrations                     |
| `pnpm db:seed`    | Seed development data                       |
| `pnpm db:studio`  | Open Prisma Studio                          |
| `pnpm desktop:dev`    | Run the Tauri desktop client in dev mode |
| `pnpm desktop:bundle` | Build a `.app` / `.dmg` / `.msi` of the desktop client |
| `pnpm infra:up`   | Start the docker-compose stack              |
| `pnpm infra:down` | Stop the docker-compose stack               |
| `pnpm infra:logs` | Tail docker-compose logs                    |

---

## Conventions

- **Code and code comments**: English.
- **User-facing documentation**: Spanish, English, Portuguese (in that priority order).
- **No em-dashes / en-dashes** in user-facing text. Use commas, periods, parentheses, colons.
- **Conventional Commits** for every commit message.
- **TypeScript strict** everywhere. No `any`. Use `unknown` plus type narrowing.
- **Zod** for runtime validation on every system boundary.
- **Accessibility**: AAA contrast minimum, full keyboard navigation, aria-labels.
- **Performance**: initial frontend bundles below 200 kB gzipped.

---

## Phase plan

- **Phase 1**: monorepo, API, signaling, web panel, client-web, WebRTC SDK, browser-to-browser smoke test.
- **Phase 2**: Tauri 2 desktop client (native screen capture, input control, multi-monitor).
- **Phase 3**: AI Copilot, indexed recordings, Whisper mode.
- **Phase 4**: payments, self-hosted edition, automation marketplace.

See [`docs/architecture/01-overview.md`](docs/architecture/01-overview.md) for the architectural overview.

---

## Strategic context

The product strategy, UI mockups, and original implementation prompt live under [`docs/planning/`](docs/planning/). They are intentionally kept inside the repo as durable references, not as code.

---

## License

UNLICENSED. All rights reserved.
