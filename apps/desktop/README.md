# The application

What a customer installs to let the technician see the computer and, with permission, use its mouse and its keyboard. It is the customer's page (`apps/client-web`), carried whole inside a window that can do more than a browser.

| System                           | Window                          | Installer                      |
| -------------------------------- | ------------------------------- | ------------------------------ |
| Windows 10 and 11, 64 bits       | Tauri, with WebView2            | `Lume_<version>_x64_es-ES.msi` |
| macOS 13 or later, Apple silicon | Tauri, with WKWebView           | `Lume_<version>_aarch64.dmg`   |
| Linux, 64 bits, X11 session      | Electron, with its own Chromium | `Lume_<version>_amd64.deb`     |

The web view that Tauri would use on Linux has no WebRTC, which is why the window there is another one. In a Wayland session nothing can be shared.

WebView2 is part of Windows 11, and of any Windows 10 that is up to date. The installer adds it when it is missing. If it is missing later, or for another person of the same computer, Lume offers to add it when it opens: `MicrosoftEdgeWebview2Setup.exe`, from Microsoft, is installed next to it.

## How it is split

```
apps/client-web/src/lib/desktop-share.ts      the bridge: what the page can ask for
        |                         |
        | Tauri commands          | Electron, and a pipe with one message after another
        v                         v
apps/desktop/src-tauri/src    apps/desktop/linux, with src-tauri/linux-helper
        |                         |
        +-----------+-------------+
                    v
apps/desktop/src-tauri/engine                 one library, three systems
```

- **The engine** (`lume-engine`) knows nothing about windows or pages. It lists monitors and windows, takes their pictures, carries out what the technician does, and handles the clipboard and the files. What depends on the system is behind the trait `Desktop` (`engine/src/desktop.rs`), with a folder for each one. What is shared, and who has permission, is decided once in `share.rs`.
- **The window for Windows and macOS** (`src-tauri/src`) answers its own page and nobody else. It keeps itself out of the pictures.
- **The window for Linux** (`linux/*.cjs`) does not touch the computer. It passes each request to `lume-window-helper`, which is the engine as a program of its own and ends when the window does.
- **The page** is built by `scripts/desktop-web.mjs` and left in `apps/desktop/dist`. Nothing that arrives from the network can bring code.

While something is shown, the screen stays on although nobody touches the computer. The engine asks for it on Windows and macOS, and the window on Linux.

`engine/tests/commands.json` has every request. The bridge, the engine and the window for Windows and macOS are tested against it, so none of them can change alone.

The version is written once, in `src-tauri/Cargo.toml`.

## Work on it

Besides Node and pnpm it needs [rustup](https://rustup.rs), which brings the version of Rust in `src-tauri/rust-toolchain.toml`. On Windows, also the C++ build tools of Visual Studio. On a Mac, the command line tools of Xcode.

| Command, from the root                        | What it does                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------- |
| `pnpm desktop:dev`                            | Windows and macOS: opens the application against the servers of `pnpm dev`        |
| `pnpm desktop:bundle`                         | Windows and macOS: the installer, in `src-tauri/target/release/bundle`            |
| `pnpm -w desktop:web`                         | Only the page. With `--local`, for the servers of this computer                   |
| `bash apps/desktop/linux/package.sh`          | Linux: the package, after `desktop:web`. With `--local`, set `LUME_LOCAL_BUILD=1` |
| `node --test 'apps/desktop/linux/*.test.cjs'` | The window for Linux, without a screen                                            |

In `apps/desktop/src-tauri`:

```bash
cargo fmt --check --all
cargo clippy --all-targets -p lume-engine -- -D warnings
cargo test -p lume-engine
```

`cargo test` really shares the screen, moves the mouse and types, and reads back what arrived.

- **On Linux** each test starts a computer of its own with two monitors that nobody sees, so nothing happens to yours. It needs `dbus-daemon i3lock openbox picom x11-xkb-utils xclip xsecurelock xterm xvfb`.
- **On Windows and macOS** it takes the mouse and the keyboard while it lasts. On a Mac, the terminal needs permission for screen recording and accessibility.
- What cannot run says that it was skipped, and why. `LUME_REQUIRE_DISPLAY=1` makes it fail instead.
- `LUME_TEST_MONITOR` is the program that plugs a second monitor, which does not exist, while a test needs it: `test/monitor.m` on a Mac and `test/monitor.cpp` on Windows. The one of Windows needs a driver, and the computer has to trust it, so it is only for computers that are thrown away: see `test/monitor.ps1`.
- `cargo test --release -p lume-engine -- --ignored --exact --nocapture measure` says how many pictures a second it sends, and how much processor it takes.

### The whole application

Two tests open the application once it is installed, and use the real mouse and the real keyboard.

| Test                    | What it does                                                                                                                                                                                             | What has to be inside                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `test/window.test.mjs`  | The window: its links, its sizes, who can see it, what it leaves when it ends, and Windows without WebView2                                                                                              | A page that uses everything and writes down what it saw    |
| `test/session.test.mjs` | A whole session with a technician: the screen, which stays on, the chat, the control, another monitor on Linux and Windows, what Windows asks in the middle, the clipboard, files both ways, and goodbye | The page of the customer, for the servers of this computer |

What is inside goes in when it is built:

```bash
# Windows and macOS. For a session, test/local.conf.json
pnpm --filter @lume/desktop exec tauri build --config test/tauri.conf.json
# Linux
pnpm --filter @lume/client-web exec vite build --config ../desktop/test/page/vite.config.mjs
bash apps/desktop/linux/package.sh
# Linux, for a session
pnpm -w desktop:web --local
LUME_LOCAL_BUILD=1 bash apps/desktop/linux/package.sh
```

Install it as anybody would, and say where the program is:

```bash
LUME_APPLICATION=/Applications/Lume.app/Contents/MacOS/lume-desktop node --test apps/desktop/test/window.test.mjs
```

The one that holds a session starts the servers, so it also needs what `scripts/e2e/stack.mjs` asks for. With `apps/desktop/test/attended.sh` before `node`, both run where there is nobody: on Linux it gives them two monitors that nobody sees, and on a Mac it answers what the system asks.

### In GitHub

`desktop-check` does all of that on Ubuntu 24.04, Windows Server 2022 and 2025 and macOS 15, 26 and 27 when something here changes. On Linux and Windows it installs it over the version that is published. On the Macs it also signs the image, with a certificate that only that computer knows. It keeps what the screen showed for three days, and writes in its log how fast each system goes. Started by hand, it also leaves the installers, without a signature.

## What has been run, and where

Version 0.4.0, on 30 December 2026. "Run" means that it happened there and what arrived was read back.

|                                                                                       | Windows                               | macOS                                             | Linux                            |
| ------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------- | -------------------------------- |
| Which one                                                                             | Server 2022 and 2025. 11, with ARM    | 15, 26 and 27, Apple silicon                      | Ubuntu 24.04, X11 with Openbox   |
| Pictures of monitors and windows, and the pointer                                     | Run                                   | Run                                               | Run                              |
| Mouse, keyboard, combinations, dragging, text of any language                         | Run                                   | Run                                               | Run                              |
| Clipboard, and files with their mark of where they came from                          | Run                                   | Run                                               | Run, there is no mark            |
| The installed application: links, small window, its own window out of reach, its ends | Run                                   | Run                                               | Run                              |
| A whole session with the servers and a technician                                     | Run                                   | Run                                               | Run                              |
| The screen stays on while it is shown                                                 | Run                                   | Run                                               | Run                              |
| More than one monitor                                                                 | Run, by hand                          | Run                                               | Run                              |
| Screens that show everything larger, and old programs in them                         | Run, by hand                          | Run, with twice the pixels                        | Not yet                          |
| Lock screen                                                                           | Run with another desktop in its place | Compiled                                          | Run, with i3lock and xsecurelock |
| What the system asks the person                                                       | Run, in the middle of a session       | Local network. The rest was already allowed there | It asks nothing                  |
| A program opened as administrator, and Lume opened again as one                       | Run, without the question             | Does not apply                                    | Does not apply                   |
| Voice with a real microphone                                                          | Not yet                               | Not yet                                           | Not yet                          |
| Put over the version that is published                                                | Run, also while that one is open      | Not yet                                           | Run                              |
| Signed installer                                                                      | Not yet                               | Not yet                                           | It is not signed                 |

Windows 11 was tried by hand and not in `desktop-check`, on a computer with ARM, where the application is translated while it runs. There, and in Server 2022 and 2025, a monitor that does not exist was plugged and unplugged, with each one showing things in a different size, from 100 to 175 %.

On Linux, in the window that asks which file to send, only its button chooses: the Enter key cancels and a double click does nothing. It is what Electron 45 does with GTK, also without Lume.

## What the person is asked, and when

Lume asks in its own window, which has to be in front, before showing anything, before showing another monitor, and before giving the mouse and the keyboard or the clipboard.

The system asks too, the first time, and always after something the person did:

| System  | Permission                                                   | When                                      |
| ------- | ------------------------------------------------------------ | ----------------------------------------- |
| macOS   | Screen recording                                             | Sharing                                   |
| macOS   | Accessibility. From 27.3, "System & App Protection Override" | Giving the mouse and the keyboard         |
| macOS   | Local network                                                | Connecting with the technician            |
| macOS   | Microphone                                                   | Turning on the voice                      |
| macOS   | Downloads folder                                             | Receiving the first file                  |
| Windows | Administrator                                                | Only to open Lume again with those rights |
| Linux   | Nothing                                                      |                                           |

What it says about the microphone, the folder and the local network is in `src-tauri/Info.plist`.

## Errors

These messages do not change. The page looks for them inside whatever arrives.

| Message                                | What happened                                                        | What is left                |
| -------------------------------------- | -------------------------------------------------------------------- | --------------------------- |
| `Local approval required`              | Lume's window was not in front                                       | Everything as it was        |
| `Session ended`                        | What was shared does not exist any more, or sharing stopped          | Nothing is shared           |
| `Permission ended`                     | The permission of that action was taken back                         | It has to be asked again    |
| `Screen recording permission required` | macOS                                                                | Nothing is shared           |
| `Accessibility permission required`    | macOS before 27.3                                                    | No permission               |
| `App control permission required`      | macOS 27.3 and later                                                 | No permission               |
| `Input permission required`            | macOS gives the previous one, but not yet the mouse and the keyboard | No permission               |
| `Application not allowed`              | macOS lets Lume use some programs, and this is not one of them       | The permission goes on      |
| `Elevated window`                      | Windows: a program that was opened as administrator                  | The permission goes on      |
| `Lume in front`                        | Lume's window has the keyboard, and what was typed went nowhere      | The permission goes on      |
| `No text in clipboard`                 | It is empty, or it has a picture or files                            | The permission goes on      |
| `Text too long`                        | More than 64,000 characters. It is never cut                         | The permission goes on      |
| `Clipboard unavailable`                | The program that has the text does not answer                        | The permission goes on      |
| `File too large`, `Disk error`         | The file cannot be received                                          | What had arrived is deleted |

What cannot be done where it was aimed, such as a click on Lume's own window, is dropped without a message.

When the customer allows control, or the clipboard or another monitor while there is control, Windows puts back in front the program they were using. macOS and Linux do not, and there whoever types is told.

## What others wrote

- `licencias.txt` (the page) and `licencias-nativas.txt` (Rust, and what the crates bring) are in every installer. The one for Linux also has those of Electron and Chromium. A licence that nobody has accepted stops the build: `scripts/desktop/native-licenses.mjs`.
- `<installer>.cdx.json` is the list of its components, in the format of CycloneDX. The build stops if one that has to be there is missing: `scripts/desktop/components.mjs`.

## Publish a version

1. Change the version in `src-tauri/Cargo.toml`, and run `cargo check` there to take it to `Cargo.lock`.
2. When that commit has its checks passed: `git tag desktop-v0.4.0 && git push origin desktop-v0.4.0`. It does not have to be in `main`, which is what publishes the pages.
3. `desktop-release` leaves the three installers in the draft of a release, with their lists of components and `SHA256SUMS`.
4. With the servers of that version already in production, install each one on a real computer and hold a session.
5. Publish the draft. In ten minutes every download button gives it, and the application says that there is a newer one when somebody opens it. Marking it as a pre-release, or deleting it, brings back the one before.

Started by hand on a branch it builds the same, without a signature and without a release.

### What has to be set up in GitHub, once

- **Environments**: `desktop-signing`, only for the branch `main` and the tags `desktop-v*`, with the secrets in it and nowhere else.
- **Rules**: a ruleset for the tags `desktop-v*` that says who can create them.

| Secret                                                                         | What it is                                                                          |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`                              | "Developer ID Application" certificate: a `.p12` in base64, and its password        |
| `APPLE_SIGNING_IDENTITY`                                                       | The name of that certificate                                                        |
| `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_CONTENT`                   | Key of App Store Connect to notarise: issuer, identifier, and the text of the `.p8` |
| `APPLE_PROVISIONING_PROFILE`                                                   | Optional, in base64. See below                                                      |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`                    | The application that can sign in Azure Artifact Signing                             |
| `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE` | Where it signs, and with which certificate                                          |

While those of a system do not exist, its installer comes out without a signature and the system warns whoever opens it.

The image for macOS can also be signed by hand, in the Mac that has the certificate. Put it in a folder with its `SHA256SUMS` and `scripts/macos/Firmar-Lume.command`, and open that one with a double click. It leaves the signed image in "Aprobado por Apple". Then replace the one in the draft, whose sum changes too:

```bash
gh release upload desktop-v0.4.0 --clobber Lume_0.4.0_aarch64.dmg SHA256SUMS
```

macOS asks again from time to time whether a program can go on seeing the screen. Apple can exempt those of remote support that apply for it (`com.apple.developer.persistent-content-capture`), and gives them a profile. With that profile in `APPLE_PROVISIONING_PROFILE`, the build adds `src-tauri/persistent-capture.conf.json`. It is apart because the system refuses to open an application that claims it without one.
