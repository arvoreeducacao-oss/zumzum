# Security

## Report a vulnerability

Do not open a public issue. Use "Report a vulnerability" in the Security tab of this repository. Tell us what is wrong, how to reproduce it and what someone could do with it.

We answer within 7 days. Please do not publish the problem before a fix is out.

## What we want to know about

- Reading, changing or deleting a meeting of someone else.
- Forging the login identity (`X-Auth-Request-*`) on the routes that skip the login proxy.
- A token showing up in a log, a response or a page.
- SQL injection, XSS, SSRF or code execution, including through the text of a meeting.
- The extension sending data anywhere but the configured ZumZum.
- The server learning the content of an end-to-end encrypted meeting.

How the app protects itself is in [docs/architecture.md](docs/architecture.md#identity) and [docs/encryption.md](docs/encryption.md).
