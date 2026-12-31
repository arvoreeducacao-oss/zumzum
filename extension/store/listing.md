# Publishing the ZumZum extension to the Chrome Web Store

The item is `ocekllahcpdjidbemkbjalmeggjcodad`. Everything the Developer Dashboard asks for, in the order it asks for it.

## 0. Build the package

```bash
node extension/pack.mjs --store --out /tmp/zumzum-extension
```

It writes `zumzum-chrome-store.zip`, with no address of any server in it, and the same files in `chrome-store/`, to load in a separate browser profile. The `extension` workflow keeps the zip of each pull request as an artifact.

The store refuses a version it has already seen, so raise `version` first. Read "A new warning turns the extension off for everyone" in [docs/extension.md](../../docs/extension.md) before touching `permissions`.

## 1. Store listing

| Field | Value |
| --- | --- |
| Name and summary | from `src/_locales/*/messages.json` |
| Category | Workflow and planning |
| Languages | English (default), Portuguese (Brazil) |
| Homepage URL | `https://github.com/arvoreeducacao-oss/zumzum` |
| Support URL | `https://github.com/arvoreeducacao-oss/zumzum/issues` |

**Description, English:**

```
ZumZum is a meeting recorder and notebook that your team runs on its own server. It records the meeting, writes the transcript, the notes and the tasks, and shares them only with who you choose. This extension puts the right name on each line when the meeting is on Google Meet.

HOW IT WORKS

1. Type the address of your team's ZumZum. Your browser asks you to allow that one address, and no other.
2. Sign in to ZumZum. The extension connects by itself, with no code to copy.
3. Record the meeting with the ZumZum desktop app or on the site. Each line of the transcript comes out with the name of who said it, and the messages in the call chat go in too.

NOTHING ON THE CALL CHANGES

No bot joins the meeting and no button appears on it. While you record, the extension reads the Meet captions and keeps them hidden. When the recording stops, it turns them off. If you had turned them on yourself, they stay as they were.

YOUR SERVER, YOUR DATA

• Names, captions and chat go only to the address you typed, and only while you record.
• The extension never collects audio, video, your screen, your browsing history or passwords.
• No analytics and no ads.
• You can change the address or disconnect at any time, in the options.

WHAT YOU NEED

A ZumZum running on your team's server, and an account on it. ZumZum is free and open source, and so is this extension: https://github.com/arvoreeducacao-oss/zumzum

If you turn on the consent notice in ZumZum, the extension writes it in the call chat once per recording. Without it, please tell the people in the call that you are recording.

ZumZum is not affiliated with Google. Google Meet is a trademark of Google LLC.
```

**Description, Portuguese (Brazil):**

```
O ZumZum é um gravador e caderno de reuniões que a sua equipe instala no próprio servidor. Ele grava a reunião, escreve a transcrição, as notas e as tarefas, e mostra tudo só a quem você escolher. Esta extensão põe o nome certo em cada fala quando a reunião é no Google Meet.

COMO FUNCIONA

1. Informe o endereço do ZumZum da sua equipe. O navegador pede a sua permissão para esse endereço, e para nenhum outro.
2. Entre no ZumZum. A extensão se conecta sozinha, sem código para copiar.
3. Grave a reunião pelo app do ZumZum no computador ou pelo site. Cada fala da transcrição sai com o nome de quem falou, e as mensagens do chat da reunião entram junto.

NADA MUDA NA REUNIÃO

Nenhum robô entra na sala e nenhum botão aparece nela. Enquanto você grava, a extensão lê a legenda do Meet e a deixa escondida. Quando a gravação para, ela desliga a legenda. Se você já tinha ligado a legenda, ela fica como estava.

O SEU SERVIDOR, OS SEUS DADOS

• Nomes, legenda e chat vão só para o endereço que você informou, e só enquanto você grava.
• A extensão nunca coleta áudio, vídeo, a sua tela, o histórico de navegação nem senhas.
• Sem análise de uso e sem anúncios.
• Você pode trocar o endereço ou desconectar quando quiser, nas opções.

DO QUE VOCÊ PRECISA

Um ZumZum no servidor da sua equipe e uma conta nele. O ZumZum é gratuito e de código aberto, e esta extensão também: https://github.com/arvoreeducacao-oss/zumzum

Se você liga o aviso de consentimento no ZumZum, a extensão escreve esse aviso no chat da reunião uma vez por gravação. Sem ele, avise as pessoas da reunião que você está gravando.

O ZumZum não tem vínculo com o Google. Google Meet é uma marca da Google LLC.
```

**Graphic assets**, one set per language in `en/` and `pt_BR/`:

| Asset | File | Size |
| --- | --- | --- |
| Store icon | `../src/icons/icon-128.png` | 128×128 |
| Screenshot 1 | `screen-1.png` | 1280×800 |
| Screenshot 2 | `screen-2.png` | 1280×800 |
| Screenshot 3 | `screen-3.png` | 1280×800 |
| Small promo tile | `tile.png` | 440×280 |

`node extension/store/render.mjs images` draws them from `store/art.html`, with invented people and the fictional company Northwind. The `extension` workflow keeps the ones of each pull request in the `store-images` artifact.

## 2. Privacy

**Single purpose**

```
ZumZum puts the name of who spoke on each line of the Google Meet meetings that the user records with their own ZumZum server.
```

**`storage`**

```
Keeps the address of the ZumZum server the user typed, the device key that server gave when the user connected the extension, and whether the consent notice was already posted in the current meeting.
```

**`scripting`**

```
ZumZum is self-hosted, so the address of the user's server is not known when the extension is published. After the user types the address and grants access to it, the extension registers one packaged content script (aveia-connect.js) for that host with chrome.scripting.registerContentScripts. The script receives the device key when the user connects their account, and does nothing on a page whose address is not exactly the one the user typed. It is unregistered when the address changes. No code is injected into any other host and none comes from the network.
```

**Host permission `https://meet.google.com/*`**

```
While the user is recording the meeting with ZumZum, the extension reads in the Google Meet page who is speaking, the captions and the call chat, so each line of the transcript gets the right name. It turns the captions on, keeps them hidden, and turns them off when the recording stops. If the user turned on the consent notice in ZumZum, it posts that notice in the call chat once per recording. It does not access audio or video. When nothing is being recorded, only the meeting code is sent, to ask the user's server whether there is a recording.
```

**Optional host permissions (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`)**

```
ZumZum is self-hosted, so the address of the user's server is not known in advance. Nothing is granted at install. When the user types the address of their server in the options, the extension requests access to that one host. If the address does not answer as a ZumZum, or when the user changes it, the extension gives the access back. The localhost patterns are for people who run the server on their own computer.
```

**Remote code:** No, I am not using remote code.

**Data usage:** tick **Personally identifiable information** (the names of the people in the call and the user's e-mail on their server), **Authentication information** (the device key), **Personal communications** (captions and chat) and **Website content**. Sign the three certifications.

**Privacy policy URL**

```
https://github.com/arvoreeducacao-oss/zumzum/blob/main/extension/store/privacy.md
```

## 3. Distribution

Public, all regions, free.

## 4. Test instructions

```
The extension works with a ZumZum server, which is self-hosted and open source. To test it with no account, run the small stand-in server from the source code. It needs only Node 22:

1. Download https://github.com/arvoreeducacao-oss/zumzum and run: node extension/store/demo-server.mjs
2. Install the extension. Its options open by themselves.
3. Type http://localhost:4680 and press "Use this address". Allow the access when the browser asks.
4. Press "Sign in to ZumZum to connect". The page that opens connects the extension.
5. Start a call at https://meet.google.com/new and speak, or let another participant speak. http://localhost:4680 shows each name, caption and chat message that arrives.
6. On that page, "Stop recording" makes the names, the captions and the chat stop. Only the meeting code still arrives.
```
