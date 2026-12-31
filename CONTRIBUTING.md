# Contributing

Thank you for helping. Run the project with the steps in the [README](README.md).

## Before you open a pull request

CI runs the same commands:

```bash
npm run lint
npm run typecheck
TEST_DATABASE_URL=postgres://aveia:aveia@localhost:5544/postgres npm test
npm run test:extension
```

Without `TEST_DATABASE_URL`, the tests that need a database are skipped. If you changed `desktop/`, also run `cargo test --workspace` there.

## What a change needs

- **Site and app together.** A change on a page that exists on both goes to both, in the same pull request. The app follows the site. The map is in [AGENTS.md](AGENTS.md).
- **Migrations only add.** Never edit one that exists; create `migrations/NNN_name.sql`. The boot refuses an edited migration.
- **No secrets** in code, tests, examples or logs. New variables go into [docs/configuration.md](docs/configuration.md).
- **Nothing about your organization in the code.** Name, domain and addresses are configuration. In examples, use the fictional company Northwind and invented people.
- **Never use a real meeting** in a test, a screenshot or an example.
- **Text on screen in Brazilian Portuguese**, short and direct. The extension also speaks English; keep both.
- **No comments in the code.** A good name is enough.

Say what changes for who uses it and for who runs it (a new variable, a migration, a deploy step). If a screen changes, add a picture of it.
