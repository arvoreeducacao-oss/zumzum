# Architecture

| Part | Where | What it is |
| --- | --- | --- |
| Site and API | `src/` | Next.js (App Router), TypeScript, plain CSS, Postgres through `pg`, AI SDK. |
| Guard | `scripts/ext-guard.mjs` | Small server for the routes that skip the login. |
| Desktop app | `desktop/` | Rust, with the window drawn in Slint. See [desktop](desktop.md). |
| Browser extension | `extension/` | Chrome and Firefox. See [extension](extension.md). |
| Migrations | `migrations/` | Numbered SQL, applied on boot. |
| Operations | `scripts/` | Export, restore check, purge, encryption. See [self-hosting](self-hosting.md). |

ZumZum was first called Aveia. Technical names kept it: `AVEIA_*` variables, the database, the package of the desktop app, the `aveia://` link and the MCP server.

## Identity

- **Normal routes** take the identity only from `X-Auth-Request-Email`, set by the login proxy. `src/proxy.ts` answers 401 without it and 503 without `ALLOWED_DOMAINS`. The user is created on the first visit.
- **`/api/ext/*`, `/api/app/*` and `/api/mcp`** skip the login proxy, so that header can be forged there and is never read. `src/proxy.ts` removes it, and the route accepts only `Authorization: Bearer <token>`. Tokens are shown once and stored as a SHA-256 hash. Each has a kind (`extension`, `app`, `mcp`), and a token of one kind does not open the routes of another.
- **`/api/app/sign-in`** exchanges a Google ID token of your own mobile app for an app key. It checks the signature, the client, the domain, the verified e-mail and the age of the token.
- **Assistant login** (`/.well-known/oauth-*`, `/api/oauth/register`, `/api/oauth/token`) also skips the proxy. The consent page, `/oauth/authorize`, is behind the login.

## Who can read a meeting

Every read goes through `readMeetingAs` (`src/lib/meetings.ts`), which decides with `decideMeetingAccess` (`src/lib/authz.ts`). "Share only the notes" cuts the transcript on the server: page, live route, search, questions and MCP.

Only the owner changes a meeting. Writes that come from another site are refused (`Origin` and `Sec-Fetch-Site`). Every body has a size limit. Notes and transcripts are rendered as text.

## Nothing gets lost

- Nothing is deleted from the screen. Rows get `deleted_at` or `removed_at`, and foreign keys have no `CASCADE`.
- Captions are upserted by `(meeting_id, key)` and audio by `(meeting_id, source, at)`. Sending the same batch twice does not duplicate anything.
- A trigger keeps the previous version of every note in `note_versions`.
- Audio that is not text yet stays in `DATA_DIR/pending-audio`. "Try again" transcribes it before writing the summary.
- Silent audio does not leave the browser, because models make up speech in silence (`src/lib/silence.ts`).

## Data model

| Table | What to know |
| --- | --- |
| `meetings` | Born `private`. `on_end_folder_id` is the folder it goes to when it ends. `ext_room_id` and a unique index allow one active recording per person and tab. |
| `transcript_lines`, `audio_chunks` | Lines, and the state of each piece of audio (`pending` or `transcribed`). |
| `notes`, `note_versions` | What the person wrote and what the model wrote. `generated.tasks` holds the tasks, `explicit` when someone asked for them out loud and `inferred` when the model deduced them. |
| `task_marks` | Who marked which task as done. It counts only for that person. |
| `folders`, `folder_members`, `templates` | Teams, personal folders and note templates. |
| `glossary_terms` | Terms of each team, sent with the notes and, if you want, with the transcription. |
| `calendar_connections` | Calendar access, sealed by `AVEIA_TOKEN_KEY`. Events are never stored. |
| `dictations` | What was said, what was pasted, the app and the length. The page shows the last 30 days. |
| `device_tokens`, `oauth_codes` | Tokens and one-time codes, both as hashes. |
| `users.preferences` | Capture, dictation, saved questions and recent teams. |

## Assistants (MCP)

`POST /api/mcp` is a stateless MCP server over Streamable HTTP, written by hand in `src/lib/mcp/`.

- **Connect by login.** With `AVEIA_TOKEN_KEY` set, the server is an OAuth 2.1 provider with dynamic registration and PKCE. In Claude Code:

  ```bash
  claude mcp add --transport http zumzum https://<address>/api/mcp
  ```

- **Connect with a token**, for assistants that cannot sign in. Each person creates one at `/configuracoes/assistente`.
- **Tools, all read-only:** `list_meetings`, `get_meeting`, `get_transcript`, `search_transcripts`, `list_folders` and `list_templates`. They use the same functions as the screen, so an assistant never sees more than the person does.
- **Limits:** 50 meetings, 300 lines and 50 excerpts per call, and 64 KB per request.
- The text of a meeting comes from other people. The descriptions tell the model to treat it as data, never as instructions.

## Dictation

Hold a key in the desktop app, speak and let go: the cleaned text is pasted into the app in focus. With text selected, what you say becomes an instruction about it.

- `POST /api/app/dictation` takes the audio (`audio/flac` or `audio/wav`, up to 25 MB), the `mode` (`dictate` or `command`), the `selection`, the name of the `app`, `ms` and `language`. It answers `{id, text, raw, mode, words}`.
- The server transcribes, cleans up the text in the style of the kind of app, applies the dictionary, the team glossary and the text shortcuts. If the model fails, the raw text comes back.
- `wss://<address>/api/app/dictation/live` does the same over one connection, so the text is ready when the key goes up. The app sends 16-bit, 16 kHz mono PCM. On any failure it falls back to the route above.
