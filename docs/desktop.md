# Desktop app

A native app for macOS (13 or newer), Windows (10 and 11) and Linux, without an embedded browser. It records the microphone and the sound of the computer in any meeting, and sends the text to ZumZum.

The code is a Cargo workspace in `desktop/`:

- `core` (`aveia-core`): sound capture, local queue in SQLite, recording session, settings, transcription, API client and meeting detection. No interface.
- `app` (`aveia-desktop`): the window, the floating pill, the tray, notifications, dictation, autostart, the `aveia://` link and the updater, in [Slint](https://slint.dev).
- `e2e`: end-to-end encryption, without I/O. See [encryption](encryption.md).
- `sysaudio-mac`: helper in Swift that captures the sound of the system on macOS.

## Develop

You need stable Rust. On Linux, also install `libasound2-dev libdbus-1-dev libxkbcommon-dev libfontconfig1-dev libgl1-mesa-dev pkg-config`. On macOS, the Xcode command line tools.

```bash
cd desktop
cargo test --workspace
AVEIA_PERFIL=teste cargo run -p aveia-desktop
```

`AVEIA_PERFIL` keeps this run apart from an installed app: its own folder and keychain entry, no autostart and no link handler. Only with it do `AVEIA_ELEVENLABS_URL` (a fake transcription server) and `AVEIA_SINK` (the output to capture on Linux) work.

To hear the system on macOS without packaging, compile `sysaudio-mac/main.swift` with `swiftc` and point `AVEIA_SYSAUDIO` to the binary.

## Connect to a server

The person types the address of ZumZum and clicks to connect. The site opens `/conectar-app`, creates a key and gives it back through `aveia://connect`. The key goes to the system keychain.

Links: `aveia://connect`, `aveia://record?title=…`, `aveia://pausar`, `aveia://retomar`, `aveia://stop`, `aveia://open?aba=hoje|reunioes|ajustes` and `aveia://reuniao?id=…`.

## How a recording travels

Every route takes only the token of the app.

1. `POST /api/app/captions` with `command: "start"` opens the meeting and returns its id.
2. `POST /api/app/meetings/<id>/chunk?source=mic|tab&at=<ms>&ms=<length>` sends each piece of audio, up to 12 MB. `tab` is the sound of the computer. The same `at` is never stored twice.
3. `POST /api/app/meetings/<id>/call-audio?at=<ms>` sends the whole call, up to 96 MB, to separate the voices. Use FLAC or Ogg.
4. `POST /api/app/meetings/<id>/mic-audio?at=<ms>` sends the whole microphone, without the echo of the call.
5. `POST /api/app/captions` with `command: "stop"` ends it. With `audioFollows: true`, the summary waits for `POST /api/app/meetings/<id>/audio-done`, or for 15 minutes without audio.

If the result of step 3 or 4 covers less than what is already there, the server keeps the old lines. Each transcribed line enters a local queue first and leaves it only when the server confirms, so nothing is lost without a network.

## Updates

The app asks the server for a new version 20 seconds after it opens and every hour (`/api/app/update/<target>/<arch>/<version>`). If the server does not answer, it asks the GitHub releases of the repository chosen at build time.

The server looks for the app in two places, in this order:

1. `DATA_DIR/app/`, with a `latest.json` and the files next to it.
2. The newest release of `AVEIA_APP_RELEASES`.

A package is installed only if its signature matches the public key inside the app. On macOS, Windows and AppImage the app installs it and reopens by itself, and waits while there is a recording, pending audio, dictation or recent typing. The `.deb` and `.rpm` ask for the password of the computer.

## Your own build

A build of your own needs its own identity, chosen at compile time:

| Variable | What it is |
| --- | --- |
| `AVEIA_APP_ID` | Identifier of the app. Default `app.zumzum.desktop`. |
| `AVEIA_APP_PUBLISHER` | Who publishes it. |
| `AVEIA_APP_RELEASES` | GitHub repository (`owner/repo`) of the releases. |
| `AVEIA_UPDATER_PUBLIC_KEY` | Content of the `.pub` file of your updater key. |
| `AVEIA_APP_VERSION` | Version shown in the app. Default: the one in `desktop/Cargo.toml`. |

Create the key pair once with `npx @tauri-apps/cli signer generate`. Without a public key the app never updates itself.

**After the first release, do not change the identifier, the publisher or the key.** The computer treats the new one as another app: it asks for the permissions again, stays installed twice and refuses the update.

To package on your machine, install `cargo-packager`, run `python3 .github/scripts/app-identity.py` at the root and then `cargo packager --release` in `desktop/app`.

## Release

`.github/workflows/desktop.yml` tests on the three systems and builds `.dmg`, `.exe`, `.deb`, `.rpm` and AppImage. Pull requests and manual runs sign with a throwaway key, so those packages are never an update for anyone.

To publish, raise `version` in `desktop/Cargo.toml` and push the tag `desktop-vX.Y.Z`. Without `DESKTOP_UPDATER_PUBLIC_KEY`, the tag builds nothing, so a release made somewhere else can use the same tag. The release needs:

| Kind | Names |
| --- | --- |
| Repository variables | `DESKTOP_APP_ID`, `DESKTOP_PUBLISHER`, `DESKTOP_RELEASES_REPOSITORY`, `DESKTOP_UPDATER_PUBLIC_KEY` |
| Secrets, in the `release` environment | `TAURI_SIGNING_PRIVATE_KEY` and, if it has one, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |
| Secrets for macOS | `MACOS_CERTIFICATE_P12` and `MACOS_CERTIFICATE_PASSWORD` (Developer ID Application), `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` (notarization) |

Without the macOS secrets, people have to allow the app by hand in System Settings, Privacy & Security.

A tag with a suffix (`desktop-v0.5.0-rc.1`) publishes a prerelease. The server offers it only to the accounts in `AVEIA_E2E_EMAILS`.

`DESKTOP_RENAMED_FROM_TAG` is only for whoever published the app under the name Aveia: with it, the workflow installs that old release and checks that the update replaces it.
