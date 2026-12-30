# How Lume works

## The parts

```
  technician                                                      customer
  apps/web  <================ WebRTC, encrypted ================>  apps/client-web
      |        picture, voice, permissions, chat, files                |     \
      |                                                                |      engine (in the application)
      |  HTTPS                                                  HTTPS  |
      +---------------------> apps/api <-------------------------------+
      |                          |  ^                                  |
      |  WebSocket               v  | who came, who left   WebSocket   |
      +----------------> services/signaling <--------------------------+
```

The API decides who may enter and keeps the history. Signaling introduces the two sides, remembers their seats and tells each one whether the other is there. After that they talk directly. When two networks do not let them, a relay (Cloudflare TURN, or coturn at home) carries what it cannot read.

## A session

1. The technician asks the API for a session. It answers with a code, a link and a `session-host` token. The code can be used for 15 minutes.
2. The customer opens the link and sees who is going to help them. When they accept, the API gives them a `session-join` token. The first customer keeps the seat: their browser stores a secret, and nobody else can use the code while the session lasts.
3. Both go to signaling with their token. The customer always makes the WebRTC offer.
4. The first time both are in, signaling tells the API and the session becomes active. It lasts at most four hours.
5. Whoever closes the page, or the whole browser, leaves at once. If somebody disappears without a word, as when Safari is quit without closing its windows first, their seat waits for 90 seconds as "away" and the session goes on without them. A session with nobody in it waits 10 minutes for either of them, whether they left or were cut off, and then closes.
6. The technician can hand it over to somebody else of their company (`POST /v1/sessions/:key/hand-over`), and so can whoever runs it. The API changes who attends and tells signaling, which frees the seat at once and no longer accepts the old token. Each handover has a number, and the tokens to enter carry it: if that word gets lost, the seat goes to whoever arrives with the latest one, because the API only gives a token to whoever attends. The customer stays in, reads the new name, and every permission starts again.
7. The technician ends it, or nobody comes back, or the time runs out. The API writes the end once, tells signaling, and signaling closes both sides. If signaling is down at that moment, the API tells it again until it answers.

A session is `PENDING` until the customer comes in, `ACTIVE` from then on and `ENDED` afterwards. When nobody used the code it is `CANCELLED`: it is in the history only for whoever looks for it, and in none of the figures.

The room remembers what happened (`EventJournal` in the technician's browser, sent to `POST /v1/sessions/:key/events`) and the API adds what it knows. An event is never changed: a trigger in the database refuses it.

### Tokens

| Token                                                               | Who                                                   | For                                                       |
| ------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- |
| access (8 h) and a cookie to renew it (30 days unused, 180 at most) | whoever signed in                                     | the panel. Each sign-in can be closed from another device |
| `second-step` (10 min)                                              | whoever wrote the code of the message                 | to come back with the code of their phone                 |
| `session-host`                                                      | the technician                                        | the room of one session                                   |
| `session-technician`                                                | a technician who came with a link from other software | that session and nothing else                             |
| `session-join`                                                      | the customer                                          | their seat                                                |
| `session-feedback`                                                  | the customer                                          | the rating, also after the end                            |
| `lume_...` key                                                      | another program                                       | `/v1/connect`, for one company                            |

### The second step

Whoever turns it on in **Ajustes** needs, after the code of the message, the one that an application on their phone shows (RFC 6238). The secret is stored encrypted with a key that is not in the database, the ten recovery codes only as digests, and none of them works twice. After five wrong codes in a row it waits 15 minutes, and twice as long each time; the recovery codes never wait. The sign-ins that were open go on. Turning it on or off, and signing in with a recovery code, is told to the person by mail. Whoever runs their company can turn it off for them, which is told too.

## The connection

`packages/webrtc` has no screens. `LumeHost` is the technician, `LumeClient` the customer. Both rest on `SignalingLink`, which looks after the socket, and `PeerSession`, which looks after one `RTCPeerConnection`.

- A cut is never the end. The link comes back by itself, checks that the server still knows it, and the customer makes a new offer. Each connection carries a `visit`, so a late message from the previous one is ignored.
- Only an explicit reason ends a session: `user`, `ended`, `expired`, `host-left`, `replaced`, `busy`, `handed-over`, `refused`.
- Whoever comes back from a cut hears what they missed: that the other one left, or that somebody else attends now.
- Two data channels: `lume.assistance.v1` for permissions, chat and actions, `lume.files.v1` for files, so a large file does not delay a click.
- The picture adapts its bitrate to the losses and the delay that the other side reports.
- Signaling accepts so many messages from each connection and so many connections from each address, and counts the real size of what it passes on. Each side also closes a data channel that talks more than a person can.

## Permissions

`CustomerDesk` is the one that counts. `TechnicianDesk` only asks.

- Each permission has its own question and its own name (`id`). An answer is for that one, and is used once.
- Control, capture, recording, clipboard and another monitor are separate.
- All of them end when the customer withdraws them, stops showing, shows something else or loses the connection. After a cut they are asked for again.
- While a question waits, the technician's actions go nowhere. Only the customer can answer.
- A question cannot be answered in its first instant, so nobody says yes to something that has just appeared under their finger.
- Actions that arrive late are dropped, except letting go of a button.
- The engine checks the permission again on the customer's computer, and never acts on Lume's own windows.

The clipboard travels with the action that uses it. Pasting takes the technician's text there first, and presses only when it is in place. Copying looks at the clipboard before and after, and brings the text once it has changed. If it does not change, or it is longer than 64,000 characters, it says so: nobody pastes something from before believing it is new.

## Files

`FileExchange` on both sides. Nothing is written until the other person accepts. The technician takes small files without a question, never a program. In the browser, pieces go to disk as they arrive where the browser allows it. In the application, the engine writes them to the downloads folder under a safe name, marked as coming from the internet. Up to 1 GiB each. An unfinished file is deleted.

## Recording and captures

They are made in the technician's browser and stay on their computer. The recording is written to disk in sections of 8 MB as it is made, so an hour of it does not fill the memory. When the disk is full, it ends there with all that there was. MP4 does not admit a change of size, so when the monitor changes it goes on in a second file. In Chrome and Edge each picture goes through the page before it reaches the recorder, so none of another size gets into the first one.

Until they are saved, recordings and received files are in the browser's own space, and the next page that opens deletes what a closed one left. So the room asks before somebody leaves with something unsaved, and offers to save it.

## The application

The same customer pages, inside a window that can do more. `apps/client-web/src/lib/desktop-share.ts` is the only bridge: it lists monitors and windows, takes their pictures, delivers actions, files and clipboard. On the other side, `apps/desktop/src-tauri/engine` is one Rust library with three systems behind the same `Desktop` trait. Tauri carries it in Windows and macOS. Linux uses Electron, because the system browser there has no WebRTC, with the engine as a process of its own. Details in [its own page](../apps/desktop/README.md).

## Versions that meet

The panel is always today's. The application may be from last year. So:

- Unknown messages and fields are ignored on both sides.
- Each side says what it understands (`features` in `ready` and `hello`). Whatever is new is only sent to somebody who announced it.
- An application from before (0.3) announces nothing: it gets the first kinds of action, no chat and no files, and the room says so.
- `packages/webrtc/test/desks.test.ts` and `apps/api/test/compatibility.test.cjs` speak like an old version.
- The addresses of `/v1/downloads/desktop/:platform`, `lumeapp.es/<code>` and `app.lumeapp.es/session/new` are used by other software and do not change.

## Companies

A person belongs to one company at most, as owner, administrator or support. Support sees the sessions of the company and its own; the other two also look after people and keys. Every query on sessions goes through `visibleTo(user)`. Entering a company takes an invitation accepted by hand. Being removed closes every sign-in. Whoever leaves goes on signed in, on their own.

What is kept and for how long is in the privacy page (`apps/client-web/src/legal/privacidad.ts`), and tests compare that text with the retention job and with the backup.

## Languages

Spanish is the source and the key: `t('Escribe a {peer}', { peer })`. `src/texts/pt.json` and `en.json` have the rest. `scripts/ci/texts.test.mjs` reads the code and fails if a sentence has no translation, if a gap is missing or if one is no longer used. The public page is in Spanish unless its address says `?lang=pt` or `?lang=en`. A session opens in the language of the browser. The legal texts are only in Spanish.
