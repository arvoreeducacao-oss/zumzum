# Encryption

There are two layers. Both are off by default.

## Content encryption on the server

With `AVEIA_CONTENT_ENCRYPTION=on`, the app encrypts content before writing it. The database and its backups hold only ciphertext.

- Each meeting has its own data key (AES-256-GCM), wrapped by the master key with the context `{meetingId}` and kept in `meetings.content_key`. Content that belongs to a person and not to a meeting uses a key of that person.
- Ciphertext starts with `enc:v1:`. Text without the prefix is read as it is, so old meetings stay readable before the backfill.
- The name of a speaker uses deterministic encryption inside the meeting, so the database can group lines without seeing the name.
- Search filters by what stays in the clear and then opens only the meetings the person can read.

What is encrypted:

| Where | Fields | Key |
| --- | --- | --- |
| `meetings` | `title` | meeting |
| `transcript_lines` | `speaker` (deterministic), `text` | meeting |
| `meeting_speakers` | `speaker`, `original_label` (deterministic) | meeting |
| `notes`, `note_versions` | `my_notes`, `generated` (except `templateName` and `taskCount`) | meeting |
| `ask_messages` | `question`, `answer` | meeting, or person when there is no meeting |
| `meeting_screenshots` | `image`, `app_name`, `window_title` | meeting |
| `DATA_DIR/pending-audio` | pending audio | meeting |
| `speaker_turns` | `speaker` | person |
| `meeting_preparations` | `title`, `my_notes` | person |
| `dictations` | `raw`, `text` | person |

In the clear: ids, dates, state, source, visibility, owner, folders, sharing, duration, e-mails of guests and participants, and the type and size of audio and screenshots.

To encrypt what already exists:

```bash
node scripts/encrypt-content.mjs
node scripts/encrypt-content.mjs --apply
node scripts/encrypt-content.mjs --apply --meeting <id>
```

Without `--apply` it only counts. It can run again without harm. Run it with the app stopped, or run it twice: a write that began before the meeting had a key may still land in the clear.

On AWS, the role of the app needs `kms:GenerateDataKey` and `kms:Decrypt` on the key, with a condition on `kms:EncryptionContextKeys`.

## End-to-end encryption

With `AVEIA_E2E`, meetings recorded on the desktop app are encrypted there, and the server cannot open them.

- Each person has a key pair. The server keeps the public key and the private key wrapped by recovery codes; it never receives the codes.
- The desktop app transcribes and writes the summary itself, with the two keys the server gives it (`ELEVENLABS_APP_API_KEY` and `AI_GATEWAY_API_KEY_NOTES_APP`).
- The browser opens these meetings after the desktop app approves it, with a code shown on both screens.
- A team has its own key. Someone who already has it lets a new member in.
- An assistant reads these meetings only while the desktop app is open: the server passes the question to the app and the answer back, without storing it.

The code is in `desktop/e2e`, a crate without I/O.
