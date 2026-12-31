# Browser extension

One source in `extension/src` for Chrome (MV3, `manifest.chrome.json`) and Firefox (MV2, `manifest.firefox.json`). While ZumZum records, the extension sees in Google Meet who is speaking and sends the name and the time, and ZumZum puts the name on each line. It does not record audio.

## The address of your ZumZum

The person chooses it. On the first run the extension opens its options, asks for the address of the team's ZumZum, asks the browser for permission to reach that one address, and keeps it only if `GET /api/ext/me` answers like a ZumZum. Only `https://` is accepted, and `http://localhost` or `http://127.0.0.1` for development. The address can change later in the options: the old login, the old permission and the script on the old page go away with it.

A package can also come with an address, so nobody has to type it. Two marks are replaced when it is built:

- `__AVEIA_ORIGIN__` becomes the `https://` address of the app (`AVEIA_EXTENSION_ORIGIN`, `AVEIA_PUBLIC_URL` or `--aveia`), or nothing in the store package.
- `__AVEIA_ADDON_ID__` becomes the Firefox id: `--addon-id`, or `AMO_ADDON_ID`, or `aveia@<host>`. It must be the id already registered in the store, or Mozilla refuses the upload.

## Package

```bash
node extension/pack.mjs --store --out /tmp/zumzum-extension
node extension/pack.mjs --aveia https://zumzum.example.com --out /tmp/zumzum-extension
npx -y web-ext lint -s /tmp/zumzum-extension/firefox/
```

The first line builds the Chrome Web Store package, with no address, as a zip and as a folder to load in the browser. The second builds the two packages that carry an address. The app runs it by itself on boot and serves them at `/extensao/aveia-chrome.zip` and `/extensao/aveia-firefox.xpi`.

For each version, raise `version` in both manifests and in `extension/package.json`, and run `npm run test:extension`.

## Chrome

The store texts, the images, the permission justifications and the steps to publish are in `extension/store/listing.md`. The manifest has no `key`, because the store refuses it.

**A new warning turns the extension off for everyone** until each person accepts it. The `extension` workflow installs the published version in Chrome, updates it to the one in the pull request, and fails if the update adds a warning, loses the address or loses the login. After a version goes live, point `PUBLISHED_COMMIT` in `.github/workflows/extension.yml` at its commit.

Until 4.5.1 the store package carried the address of one company. Who had it installed keeps that address: it comes from the login the extension already had or, for who never signed in, from the site permission Chrome had already given.

## Firefox

Firefox installs only what Mozilla signed.

1. Send the `.xpi` to Firefox Add-ons, listed or not.
2. Create an [API key](https://addons.mozilla.org/developers/addon/api/key/) and set `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`.
3. The app downloads the newest approved version every 10 minutes and serves it.

An unlisted add-on updates through `/extensao/firefox-updates.json`, which the app answers in the format of Mozilla. Only signed versions appear there. The path has to be open without a login.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | The address of ZumZum, the device token, and whether the notice was already posted in this meeting. |
| `scripting` | Put the script that receives the token on the pages of the address the person chose, and on no other site. |
| `https://meet.google.com/*` | See who is speaking, turn on the hidden captions and read them while recording, read the chat, and post the consent notice if the person asked for it. |
| `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` (optional) | Nothing is granted on install. The browser asks for the one address the person typed. |

There is no `tabs`, `webRequest`, `cookies` or `nativeMessaging`, and no remote code. **Single purpose:** give the name of who speaks to the Google Meet meetings that the person records in ZumZum.

## What it collects

- **Collected:** the name of who spoke, their id in the call, when they started and stopped, the meeting code, the caption text, and the author, time and text of chat messages. Only while the account is recording.
- **When:** during a call it asks ZumZum every 4 seconds, with the meeting code, whether the account is recording. Names, captions and chat go only after the answer is yes. What is older than 2 minutes is forgotten.
- **Where to:** only the ZumZum the person chose, over HTTPS. The timeline is kept for 30 days.
- **Never:** audio, video, screen, history, other sites or passwords. Nothing is sold or used for ads or analytics.

In the Chrome Web Store form, declare "Personal communications" and "Website content". Firefox reads the same from `data_collection_permissions` in the manifest.

The policy of the extension is `extension/store/privacy.md`. A company that publishes its own package can start from the template: fill in `__AVEIA_HOST__`, `__ORG_NAME__`, `__CONTACT_EMAIL__` and `__UPDATED_AT__` in `extension/privacy.template.html` and save it as `DATA_DIR/privacy.html`. It is served at `/privacidade`.

## Contract with the server

- `GET /api/ext/me` with `Authorization: Bearer <token>` answers `{email, name}` or 401.
- `POST /api/ext/speakers` takes `{room, turns: [{key, speaker, participant, from, to}]}` and answers `{recording, meetingId, startedAt, now, kept}`. Times are milliseconds since 1970. Without a recording, nothing is stored. The same `key` only extends the turn.
- `GET /api/ext/preferences` answers `{consent: {message, autoPostMeet}}`.
- Without a network, or on 5xx, 408 and 429, turns wait in the browser. On 401 the token is dropped.
- `POST /api/ext/captions` stays for versions 3.x.
- To connect, `/conectar-extensao` posts `{type: "aveia-extension-token", token, email, baseUrl}` to its own window. The extension accepts it only from the origin the person chose.
