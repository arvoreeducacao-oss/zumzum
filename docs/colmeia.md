# Colmeia

ZumZum can send the transcript of each meeting to Colmeia, a people management system that reads conversations and keeps only what it finds in them. It is optional and off by default: without `AVEIA_COLMEIA=on`, nothing leaves ZumZum.

Before you turn it on, tell people that their meetings are read by another system.

## Variables

| Variable | What it does |
| --- | --- |
| `AVEIA_COLMEIA` | `on` sends each transcript as soon as it is ready. |
| `COLMEIA_HOOK_URL` | `https://` address that receives conversations, such as `https://colmeia.example.com/hooks/conversations`. `http://` only on `localhost`. |
| `COLMEIA_INBOUND_TOKEN` | Inbound token of Colmeia, 32 characters or more. It never reaches the app or the browser. |
| `COLMEIA_ACCESS_CLIENT_ID`, `COLMEIA_ACCESS_CLIENT_SECRET` | Cloudflare Access service token, if one guards that address. |
| `COLMEIA_RESEND_RUN` | Sends old meetings again. `<name>:<days>` queues the ready meetings of the last days, `<name>:<days>:retry` only the ones that failed, and `<name>:ids:<id>,<id>` the listed ones, up to 50. Each name runs once. |
| `COLMEIA_RESEND_BATCH` | How many queued meetings go out every 10 seconds. Default 5, at most 20. |
| `AVEIA_COLMEIA_AUDIO` | `on` keeps the sealed audio of desktop recordings for up to 72 hours and delivers what Colmeia asks for. |
| `COLMEIA_VAULT_URL` | `https://` base of the audio routes of the vault, without the final slash. |
| `COLMEIA_VAULT_FINGERPRINT` | Fingerprint of the vault channel key, such as `abcd-ef01-2345-6789-abcd`. If the vault presents another key, audio is turned off. |
| `COLMEIA_AUDIO_BUCKET` | S3 bucket for the sealed audio, which must expire everything in 3 days. Required in production. |

## Transcripts

ZumZum calls `POST COLMEIA_HOOK_URL` with `source: "zumzum"`, the meeting id in `externalId`, the start, the length, the e-mails, the link, the text, and the lines (`speaker`, `at`, `text` and, when the speaker is known, `email`). Long meetings are cut at 200,000 characters and 1 MB.

- **Who is in it:** the owner, guests, added people and known speakers, only from `ALLOWED_DOMAINS`. With fewer than two e-mails, the meeting is not sent.
- **End-to-end meetings:** the server does not have the text. The desktop app asks which ones are pending and sends each transcript through the server, which passes it along in memory and stores nothing.
- **Once only:** `colmeia_deliveries` keeps the state of each delivery and the attempts, never the text. Network failures are tried up to 8 times. A 400 or 413 is final.

## Audio for the vault

- The desktop app joins microphone and call into one stereo file and seals it for the vault key (AES-256-GCM, with the key sealed by HPKE X25519). The server stores it as it came and cannot open it.
- When Colmeia answers `"keepAudio": true`, or later calls `POST /api/colmeia/meetings/<externalId>/audio`, the server delivers the file and deletes its copy.
- Audio disappears after 72 hours, after the delivery, or when the meeting goes to the trash.
