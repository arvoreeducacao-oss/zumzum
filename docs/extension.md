# Browser extension

One source in `extension/src` for Chrome (MV3, `manifest.chrome.json`) and Firefox (MV2, `manifest.firefox.json`). While ZumZum records, the extension sees in Google Meet who is speaking and sends the name and the time, and ZumZum puts the name on each line. It does not record audio.

## The address of your ZumZum

The code has no address. Two marks are replaced when it is packaged:

- `__AVEIA_ORIGIN__` becomes the `https://` address of the app (`AVEIA_EXTENSION_ORIGIN`, `AVEIA_PUBLIC_URL` or `--aveia`).
- `__AVEIA_ADDON_ID__` becomes the Firefox id: `--addon-id`, or `AMO_ADDON_ID`, or `aveia@<host>`. It must be the id already registered in the store, or Mozilla refuses the upload.

## Package

The app packages the extension by itself on boot and serves it at `/extensao/aveia-chrome.zip` and `/extensao/aveia-firefox.xpi`. By hand:

```bash
node extension/pack.mjs --aveia https://zumzum.example.com --out /tmp/zumzum-extension
npx -y web-ext lint -s /tmp/zumzum-extension/firefox/
```

To test against ZumZum on your machine, load that folder in the browser and use "Permitir localhost" in the popup.

For each version, raise `version` in both manifests and in `extension/package.json`, and run `npm run test:extension`.

## Chrome

The manifest has no `key`, so each manual install gets its own id. Nothing depends on it. Until the store approves the extension, the app explains how to load the zip. After that, put the store link in `AVEIA_EXTENSION_URL`.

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
| `https://meet.google.com/*` | See who is speaking, turn on the hidden captions and read them while recording, read the chat, and post the consent notice if the person asked for it. |
| The address of your ZumZum | Receive the token when the person connects, and send names, times, captions and chat. |
| `http://localhost/*`, `http://127.0.0.1/*` (optional) | Development only, asked for on click. |
| `scripting` (optional, Chrome) | Goes with localhost. |

There is no `tabs`, `webRequest`, `cookies` or `nativeMessaging`, and no remote code. **Single purpose:** give the name of who speaks to the Google Meet meetings that the person records in ZumZum.

## What it collects

- **Collected:** the name of who spoke, their id in the call, when they started and stopped, the meeting code, the caption text, and the author, time and text of chat messages. Only while the account is recording.
- **When:** every 4 seconds it asks ZumZum whether the account is recording. If not, it sends nothing and forgets what is older than 2 minutes.
- **Where to:** only the ZumZum of your organization, over HTTPS. The timeline is kept for 30 days.
- **Never:** audio, video, screen, history, other sites or passwords. Nothing is sold or used for ads or analytics.

In the Chrome Web Store form, declare "Personal communications" and "Website content". Firefox reads the same from `data_collection_permissions` in the manifest.

The stores ask for a public privacy policy. Fill in `__AVEIA_HOST__`, `__ORG_NAME__`, `__CONTACT_EMAIL__` and `__UPDATED_AT__` in `extension/privacy.template.html` and save it as `DATA_DIR/privacy.html`. It is served at `/privacidade`.

## Contract with the server

- `GET /api/ext/me` with `Authorization: Bearer <token>` answers `{email, name}` or 401.
- `POST /api/ext/speakers` takes `{room, turns: [{key, speaker, participant, from, to}]}` and answers `{recording, meetingId, startedAt, now, kept}`. Times are milliseconds since 1970. Without a recording, nothing is stored. The same `key` only extends the turn.
- `GET /api/ext/preferences` answers `{consent: {message, autoPostMeet}}`.
- Without a network, or on 5xx, 408 and 429, turns wait in the browser. On 401 the token is dropped.
- `POST /api/ext/captions` stays for versions 3.x.
- To connect, `/conectar-extensao` posts `{type: "aveia-extension-token", token, email, baseUrl}` to its own window. The extension accepts it only from the origin of ZumZum.

## Store listing

The extension speaks Portuguese, and English when the browser is not in Portuguese. This is the listing text, in Portuguese:

**Nome:** ZumZum

**Resumo (até 132 caracteres):** Dá nome a quem fala nas reuniões do Google Meet que o ZumZum grava.

**Descrição:**

O ZumZum grava suas reuniões pelo app no computador ou pela Nova gravação do site, e a transcrição separa as vozes. Esta extensão põe o nome certo em cada voz quando a reunião é no Google Meet.

Como funciona:

1. Entre no ZumZum e clique em conectar a extensão. Não há token para copiar.
2. Grave a reunião pelo app do ZumZum no computador ou pela Nova gravação do site.
3. Durante a gravação, a extensão vê no Meet quem está falando e manda o nome e o horário para a sua conta no ZumZum (o endereço do ZumZum configurado, sem o `https://`).
4. Durante a gravação, a extensão liga a legenda do Meet escondida e manda o texto da legenda para a sua conta no ZumZum. A legenda desliga quando a gravação para. Se a legenda já estava ligada por você, ela continua como está.
5. Durante a gravação, as mensagens do chat do Meet também vão para a transcrição, com o autor e o horário, como "Fulano no chat".
6. No fim, o ZumZum junta essa linha do tempo com as vozes da transcrição, e cada fala sai com o nome de quem falou.

Na chamada, a extensão só liga a legenda e a esconde, enquanto a conta grava. Ela não põe botão, não esconde câmera e não grava áudio. Quando nada está sendo gravado, ela não manda nenhum nome nem texto ao ZumZum.

Se você ligou o aviso de consentimento no ZumZum, a extensão escreve esse aviso no chat da reunião uma vez por gravação.

**Categoria:** Produtividade (Chrome), Produtividade/Ferramentas de trabalho (Firefox).

**Idioma:** Português (Brasil). A interface também responde em inglês quando o navegador não está em português.
