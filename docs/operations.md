# Running Lume

## Where everything is

| What                           | Where                                                                              | How a new version gets there                                         |
| ------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `lumeapp.es`, `app.lumeapp.es` | static sites in Render (`render.yaml`)                                             | by themselves, when a commit reaches `main` with its checks passed   |
| `api.lumeapp.es`               | container `lume-production-api-1` on our server                                    | `infrastructure/docker/deploy.sh`                                    |
| `signaling.lumeapp.es`         | container `lume-production-signaling-1`                                            | the same command, the same image                                     |
| the way in from the internet   | container `lume-production-tunnel-1` (Cloudflare Tunnel). The server opens no port | when `LUME_TUNNEL_IMAGE` changes in `compose.env`                    |
| database                       | container `lume-production-db`, PostgreSQL 16, on a volume                         | the API applies the migrations when it starts                        |
| configuration and secrets      | `~/.local/share/lume-production`, readable only by its owner                       | by hand. [`.env.example`](../.env.example) says what each one is for |
| installers                     | GitHub releases. The API sends each person to the newest one for their system      | [the application's page](../apps/desktop/README.md)                  |
| daily copies                   | the private repository `lume-backups`, encrypted                                   | `lume-backup.timer`, every hour until there is one of the day        |
| relay                          | Cloudflare TURN                                                                    | nothing to install                                                   |

## Put a version in production

The server goes first. The sites of today ask for things that the server of yesterday does not have, and not the other way round.

1. The commit is on GitHub with every check passed.
2. `infrastructure/docker/deploy.sh <commit>` builds it from what is in the commit, copies the database, starts it, asks both addresses from outside which version they are, and goes back by itself if anything is wrong.
3. The same commit goes to `main`. Render publishes the two sites.
4. `node scripts/ci/live-check.mjs <commit>` says whether everything is that version, with its headers and permissions. It only reads.
5. Open a session with two devices, one of them outside our network, and share a screen.

Sessions in progress go on during step 2: picture and voice do not pass through the server, and both sides come back to signaling on their own within seconds.

When the application changes too, its installers go between the server and the sites: they need what the server of today knows, and the front page talks about what they can do. They come from the same commit, by its tag, before it is in `main`.

### The first version of 2027

Its installers go last. Trying them on real computers takes the panel of today too, and until they are published people receive the ones of 2026, which go on working with everything new.

It gives every person a new number (`20261229200700`), so everybody signs in once more and a session in progress has to be opened again. Do it when nobody is in one. This says how many there are:

```bash
docker exec lume-production-db psql -U lume -d lume -tc "SELECT count(*) FROM \"Session\" WHERE status = 'ACTIVE'"
```

Afterwards the volume `lume-production_waitlist` is used by nobody and can be deleted.

### Go back

`infrastructure/docker/deploy.sh --back` starts the version that was there before. The database stays as it is: migrations only add, so the earlier version works with the newer schema. If data has to go back too, use the copy made before the deployment (below).

The version of 2026 does not know about the second step. While it runs, the code in the message is enough to sign in.

For a site: Render, the service, **Events**, **Rollback** on the deploy that worked. When the server goes back and the sites have already been published, take them back too: the new ones ask for things that the earlier server does not have.

## What is watched

- `.github/workflows/uptime.yml` opens both sites, the API with its database, signaling as a browser does, and the three downloads, every 15 minutes from outside. When something is down it opens an issue and assigns it, which sends a message, and closes it when it is over. GitHub stops schedules in a public repository after 60 days without commits, and warns before.
- `/health` in the API and in signaling says `release`, and in the API whether the database answers.
- Each container restarts alone, and Docker knows whether it is healthy.
- Whatever cleans up that machine by itself has to leave `lume-production-*` alone. A day without sessions, signaling sends almost nothing and looks like something that nobody uses.

## When something is down

| What is seen                          | Look at                                                                | Do                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Nobody can connect, the sites open    | `docker ps -a --filter name=lume-production`                           | start whatever is missing, as in the next section                     |
| `api` keeps restarting                | `docker logs --tail 50 lume-production-api-1`                          | the first line that is an error names the variable or the migration   |
| Everything of ours answers 502 or 530 | `docker logs --tail 50 lume-production-tunnel-1`                       | restart the tunnel. If it goes on, Cloudflare's status page           |
| Some people connect and others do not | `TURN` variables in `api.env`, and the relay in **Datos** of a session | without a relay, two closed networks cannot reach each other          |
| Codes do not arrive by mail           | Resend's dashboard, the domain and its limits                          | the API writes `could not send a message` in its log, with the reason |
| A site shows an earlier version       | Render, **Events** of the service                                      | a check that failed stops the deploy. Fix it, or deploy by hand       |

Start what is missing, without touching the rest:

```bash
cd infrastructure/docker && docker compose --env-file ~/.local/share/lume-production/compose.env -f production.yml up -d --no-recreate
```

## Somebody who cannot sign in

With the second step on, signing in takes a code from their phone or one of their recovery codes. Whoever runs their company turns it off in **Equipo**. When there is nobody else, it is done here, and only after making sure of who is asking: call the number that the company already had, never the one in the message.

```bash
docker exec lume-production-db psql -U lume -d lume -c "DELETE FROM \"SecondStep\" WHERE \"userId\" = (SELECT \"id\" FROM \"User\" WHERE \"email\" = 'person@company.com')"
```

Then write to them, at the address of the account, that it has been done.

## The database

Copies:

- one a day, encrypted with a key whose private half is **not** on the server, kept for 35 days;
- one before each deployment, on the server, the last three and never more than 35 days.

Bring one back. With the daily one, first decrypt it where the private key is: `gpg --decrypt 2027-01-11.dump.gpg > lume.dump`.

```bash
docker exec lume-production-db createdb -U lume lume_back
```

```bash
docker exec -i lume-production-db pg_restore -U lume -d lume_back --no-owner --exit-on-error < lume.dump
```

```bash
docker exec lume-production-db psql -U lume -d lume_back -c 'SELECT count(*), max("createdAt") FROM "Session"'
```

If it is what was expected, change one for the other. Nobody can come in for these seconds.

```bash
docker stop lume-production-api-1 lume-production-signaling-1
```

```bash
docker exec lume-production-db psql -U lume -d postgres -c 'ALTER DATABASE lume RENAME TO lume_wrong' -c 'ALTER DATABASE lume_back RENAME TO lume'
```

```bash
docker start lume-production-api-1 lume-production-signaling-1
```

Delete `lume_wrong` when nothing in it is needed. Do this with a copy of yesterday twice a year, up to the count, and write down that it worked: a copy that has never been opened is not a copy.

## Secrets

| Variable                              | Who has it        | Changing it                                                                                    |
| ------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------- |
| `JWT_SECRET`                          | API and signaling | in both at once. Everybody signs in again and the sessions in progress have to be opened again |
| `SIGNALING_WEBHOOK_SECRET`            | API and signaling | in both at once. Nobody notices                                                                |
| `MAGIC_LINK_SECRET`                   | API               | codes and links already sent stop working, and so does the second step of everybody: see below |
| `RESEND_API_KEY`, Cloudflare's tokens | API               | make the new one, change it, restart, delete the old one                                       |
| `lume_...` keys of other programs     | whoever made them | each company deletes and makes its own in **Ajustes**                                          |

After a change: `docker compose ... up -d --force-recreate api signaling`. The API refuses to start in production with a secret from the examples.

`MAGIC_LINK_SECRET` also encrypts what the phones of the second step share with the API. With another one, whoever has it on cannot sign in, not even with their recovery codes. Empty it at the same time, and tell them to turn it on again:

```bash
docker exec lume-production-db psql -U lume -d lume -c 'TRUNCATE "SecondStep"'
```

## Render, once

`render.yaml` is only obeyed by services created from it, or linked to it later (**Blueprints**, **New Blueprint Instance**, choose the existing ones). Until then the headers and the rule of publishing only with the checks passed have to be written in each service by hand. `live-check.mjs` says if any is missing.

## Checks on GitHub

They run on GitHub's machines, which cost nothing for a public repository. If this one stops being public, set the variable `CI_RUNNER` to a runner of our own. Never before: in a public repository anybody can propose a change that runs there. The alarm then spends about 2,900 minutes a month, so give it a longer interval.

On Mondays `ci` also runs the sessions with the Chrome that comes out a month later (`chrome-beta`). If it fails, GitHub writes to whoever last touched its schedule: there are some weeks left to fix it. `playwright-core` brings the browsers of every other run, so keep it up to date.
