# Configuration

Everything is an environment variable. Only three are required. Technical names still start with `AVEIA_`, the first name of the product.

No secret goes into the repository. `.env` is ignored by git: create one with the variables from the tables below. `npm run dev` reads it; the scripts, such as `npm run seed:dev`, read only the variables of the shell.

## Required

| Variable | What it does |
| --- | --- |
| `DATABASE_URL` | Postgres. Migrations run on boot. |
| `ALLOWED_DOMAINS` | E-mail domains that may use the app, separated by commas (`example.com,other.com`). Without it, every route behind the login answers 503. |
| `AVEIA_PUBLIC_URL` | Public `https://` address of the app. It goes into the browser extension, which only talks to this address. Without `https://` the extension is not packaged. |

## Your organization

| Variable | What it does |
| --- | --- |
| `AVEIA_ORG_NAME` | Name of your organization in the texts of the site and the desktop app. Default: the neutral word "empresa". |
| `AVEIA_PHONE_APP_NAME` | Name of the phone app that opens the site inside it, if you have one. Default: the neutral word "app". |
| `AVEIA_ADMIN_EMAILS` | Who manages teams, separated by commas. Without it nobody can create or change a team. |
| `AVEIA_USAGE_EMAILS` | Who sees the usage and cost page (`/uso`). Without it nobody does. |
| `AVEIA_LOGOUT_URL` | Address of the sign-out button. Default `/oauth2/sign_out`, from oauth2-proxy. Accepts a path or an `https://` address. |
| `NEXT_PUBLIC_AVEIA_TIMEZONE` | Time zone of the dates on screen, read at build time. Default `America/Sao_Paulo`. |

## Database and files

| Variable | What it does |
| --- | --- |
| `DATABASE_IAM_AUTH` | `true` signs in to RDS Postgres without a password: each new connection gets a 15-minute IAM token, over TLS, with the certificate checked. The database user needs the `rds_iam` role, and the IAM role needs `rds-db:connect`. Also applies to migrations and scripts. |
| `DATABASE_IAM_REGION` | Region that signs the token. Default `AWS_REGION`. |
| `DATA_DIR` | Where pending audio (`pending-audio`), the extension packages (`extension`) and, if you host them yourself, the desktop releases (`app`) live. Default `./data`, `/data` in the image. Needs a persistent volume. |
| `MIGRATIONS_DIR` | Folder of the migrations. Default `./migrations`. |
| `TEST_DATABASE_URL` | Tests only: a Postgres where the user can create databases. |

## Notes and transcription

| Variable | What it does |
| --- | --- |
| `AI_GATEWAY_API_KEY` | Vercel AI Gateway key. Without it nothing breaks: meetings stay without a summary, with a "try again" button. |
| `AVEIA_NOTES_MODEL` | Model for notes and questions. Default `anthropic/claude-sonnet-5.5`. |
| `AVEIA_TRANSCRIBE_MODEL` | Model that turns audio into text through the gateway chat. Default `google/gemini-2.5-flash-lite`. It must accept audio as a file. |
| `AVEIA_TRANSCRIBE_BASE_URL` | Base of the OpenAI-compatible endpoint. Default `https://ai-gateway.vercel.sh/v1`. |
| `ELEVENLABS_API_KEY` | ElevenLabs key of the server. With it, ElevenLabs transcribes and separates the voices of a call, and is on for everyone who did not pick the other option in Settings. |
| `ELEVENLABS_MODEL` | ElevenLabs model. Default `scribe_v3`. |
| `ELEVENLABS_KEYTERMS` | `1` sends up to 100 glossary terms with each piece of audio. ElevenLabs charges 20% more for it. |
| `AVEIA_LIVE_TRANSCRIPTION` | `on` transcribes while recording and handles each recording on its own. By default audio is transcribed at the end, with voices separated, and a call recorded by several people is transcribed once. |
| `AVEIA_ONE_MEETING_PER_CALL` | `on` turns the recordings of one call into one meeting, shared with whoever recorded it. By default each person keeps their own. |
| `AVEIA_MEET_CAPTIONS` | `off` stops the extension from turning on and reading the Google Meet captions, within 4 seconds and without a new version. |
| `AI_GATEWAY_API_KEY_DITADO` | Gateway key used only by dictation, so its cost stays apart. Without it dictation pastes the raw text and command mode is off. |
| `AVEIA_DICTATION_MODEL` | Model that cleans up dictated text. Default `deepseek/deepseek-v4.1-flash-fast`. |
| `AVEIA_GATEWAY_KEY_NAMES`, `AVEIA_ELEVENLABS_KEY_NAMES` | Names of the keys whose spend the usage page adds up, separated by commas. |

## Calendar and assistants

| Variable | What it does |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth credential (type "Web application") to read the calendar. Redirect URI: `<AVEIA_PUBLIC_URL>/api/calendar/callback`. Scopes: `calendar.events.readonly`, `calendar.calendarlist.readonly` and `profile`. |
| `AVEIA_TOKEN_KEY` | 32 bytes in base64 (`openssl rand -base64 32`). Seals the calendar access of each person and signs the registration of assistants that connect by login. Without it both are off. To change it, run `scripts/reseal-token-key.mjs` with the old key in `AVEIA_TOKEN_KEY_PREVIOUS`; otherwise everyone is disconnected. |
| `AVEIA_POLEN_ORIGINS` | Addresses of Pólen, an AI workspace, that may ask for a connector to encrypted meetings, separated by commas. Without it, none. |

## Desktop app and extension

| Variable | What it does |
| --- | --- |
| `AVEIA_APP_RELEASES` | GitHub repository (`owner/repo`) whose releases the server offers. Without it the server never asks GitHub. `DATA_DIR/app` with a `latest.json` comes first. |
| `AVEIA_APP_RELEASES_TOKEN` | GitHub token for a private repository. With it the server passes the files along; without it, it redirects to GitHub. |
| `AVEIA_MIN_RECORDING_VERSION` | Oldest desktop version that may start a recording, such as `0.5.0`. Older apps are asked to update. Only plain versions; an invalid value stops every recording, so the mistake shows at once. |
| `AVEIA_APP_URL` | Second address of the server, for the site inside the desktop app. See [self-hosting](self-hosting.md#the-app-door). |
| `AVEIA_APP_SESSION_KEY` | Secret of 32 characters or more that signs that session. By default it is derived from `AVEIA_TOKEN_KEY`. |
| `APP_DOOR_PORT`, `EXT_GUARD_PORT` | Ports of the app door and of the guard. Default `3002` and `3001`. |
| `GOOGLE_APP_CLIENT_IDS` | OAuth clients of your own mobile app, separated by commas. Turns on `POST /api/app/sign-in`. |
| `AVEIA_PHONE_NOTICE_URL` | `https://` address of a push service. The owner gets a fixed text and the link when a summary is ready, with no title, name or content. Before a meeting of the calendar starts, the person gets a fixed text with the hour and the link, and the request also has a `card` with the name of the meeting, its start, its end and the hour to take it off the screen. The service must seal that name for the phone before it goes through Apple or Google. The request is signed with the AWS credentials of the process. |
| `AVEIA_EXTENSION_ORIGIN` | Address that goes into the packages this server builds, for Firefox and for the Chrome zip, when it differs from `AVEIA_PUBLIC_URL`. A new address asks for a new permission and disables the installed package. The Chrome Web Store version has no address in it: each person types the one they use. |
| `AVEIA_EXTENSION_URL` | Link to the extension in the Chrome Web Store. Without it the app offers the zip. |
| `AMO_JWT_ISSUER`, `AMO_JWT_SECRET`, `AMO_ADDON_ID` | Firefox Add-ons API credential, to serve the version signed by Mozilla. `AMO_ADDON_ID` defaults to `aveia@<host>`. |

## Moving to another address

| Variable | What it does |
| --- | --- |
| `AVEIA_PUBLIC_ALIASES` | Old `https://` addresses that stay up, separated by commas. Login, assistants, calendar and Granola keep working on them. |
| `AVEIA_ALIAS_REDIRECT` | `on` sends pages opened on an old address to the new one, with a 302. API, login, extension and static paths stay. |

## Encryption

See [encryption](encryption.md).

| Variable | What it does |
| --- | --- |
| `AVEIA_CONTENT_ENCRYPTION` | `on` encrypts new content before it reaches the database, with one key per meeting and one per person. Default `off`. Turning it off does not decrypt anything. |
| `AVEIA_CONTENT_KEY_PROVIDER` | Who keeps the master key: `kms` in production, `local` only in development and tests. |
| `AVEIA_CONTENT_KMS_KEY_ID`, `AVEIA_CONTENT_KMS_REGION` | ARN and region of the symmetric KMS key. |
| `AVEIA_CONTENT_LOCAL_KEY` | 32 bytes in base64, for `local`. Refused with `NODE_ENV=production`. |
| `AVEIA_CONTENT_KEY_CACHE_SECONDS` | How long an open key stays in memory. Default `300`. |
| `AVEIA_E2E` | `on` opens end-to-end encryption to everyone. The server never receives a private key or a recovery code. Default `off`. |
| `AVEIA_E2E_EMAILS` | Accounts that get it while `AVEIA_E2E` is off. They also receive desktop prereleases. |
| `AVEIA_E2E_CONVERT`, `AVEIA_E2E_CONVERT_EMAILS` | Let the desktop app convert old meetings to end-to-end, for everyone or for some accounts. |
| `AVEIA_E2E_CONVERT_SCOPE` | `private` limits the conversion to meetings only the owner can open. Default `all`. |
| `ELEVENLABS_APP_API_KEY`, `AI_GATEWAY_API_KEY_NOTES_APP` | Keys the desktop app uses for end-to-end meetings, so the server never sees the text. Whoever has the app can read them: restrict each one to its task and give it a monthly limit. |

## Colmeia

Optional, off by default. The variables are in [colmeia.md](colmeia.md).

## Development

| Variable | What it does |
| --- | --- |
| `AVEIA_DEV_EMAIL` | Who you are on your machine, without a login proxy. Ignored with `NODE_ENV=production`. |
