<p align="center">
  <img src="public/logo.svg" width="72" alt="">
</p>

<h1 align="center">ZumZum</h1>

<p align="center"><b>A meeting recorder and notebook for your team, on your own server.</b></p>

<p align="center">
  <a href="../../releases/download/demo/demo.mp4"><img src="assets/cover.webp" width="720" alt="Watch the ZumZum video"></a>
</p>

- Records any meeting from a desktop app (macOS, Windows, Linux), the browser or the phone. No bot joins the call.
- Separates the voices, and puts the right name on each one in Google Meet.
- Writes the notes and the tasks from your own templates, and answers questions about past meetings.
- Shares only with who you choose, with optional end-to-end encryption.
- Lets Claude and other assistants read your meetings through MCP.

The interface and the notes are in Brazilian Portuguese.

## Run it

You need Node 22 and Docker.

```bash
docker compose -f docker-compose.dev.yml up -d
export DATABASE_URL=postgres://aveia:aveia@localhost:5544/aveia ALLOWED_DOMAINS=example.com AVEIA_DEV_EMAIL=you@example.com
npm ci
npm run seed:dev
npm run dev
```

Open http://localhost:3000. The seed creates a fictional team with a few meetings. Add an `AI_GATEWAY_API_KEY` to get notes from your own recordings.

[Self-hosting](docs/self-hosting.md) · [Configuration](docs/configuration.md) · [Desktop app](docs/desktop.md) · [Extension](docs/extension.md) · [Encryption](docs/encryption.md) · [Architecture](docs/architecture.md) · [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). The desktop app is [made with Slint](https://slint.dev), used under the Slint Royalty-free license.
