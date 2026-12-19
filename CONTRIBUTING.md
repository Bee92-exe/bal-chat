# Contributing to BAL-Chat

Thanks for wanting to help. BAL-Chat is a small, calm chat app, and the goal is to keep it easy to read, easy to self-host, and safe by default.

## Before you start

- Read the [README](README.md) for what BAL-Chat is and who it is for, and [DESIGN.md](DESIGN.md) for the visual direction of the reference client.
- Open an issue before starting a large change (new feature, protocol change, new dependency, schema change). Small fixes and docs can go straight to a PR.
- Security problems do **not** go in issues or PRs. Follow [SECURITY.md](SECURITY.md).
- This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ground rules

- Original work only. Do not copy code, text, logos, or images from other chat products. Safety rules and their wording are written for this project.
- Keep the stack small. Plain TypeScript on the page, no frontend framework, no runtime UI library. A new dependency needs a reason.
- No accounts, no profiles, no image uploads, no audience metrics. If a change needs one of those, it is probably a different project.
- Tests come with behavior changes. A bug fix gets a test that fails without the fix.
- Do not commit secrets, `.env` files, `data/`, SQLite files, `node_modules/`, or build output. The `.gitignore` covers them; check `git status` before you push.

## Development setup

Needs Node.js 22 or newer.

```bash
npm install
npm run dev        # page on http://127.0.0.1:5173, server on http://127.0.0.1:3000
```

Copy `.env.example` to `.env` to change settings locally. The Vite dev server proxies `/api` and `/ws` to the port in `PORT` (default `3000`), so the dev page follows a changed port.

To try a chat on one computer, open the page in two separate browser profiles, or in a normal window and a private window.

## Checks before you open a PR

Run all three, and paste the result in the PR:

```bash
npm run typecheck   # server, tests, and web type check
npm test            # integration tests against a real HTTP + WebSocket server
npm run build       # compiles the server and builds the page into web/dist
```

The tests use real sockets and a temporary SQLite database. Do not mock the chat service to make a test pass.

## Pull requests

1. Branch from `main` with a short name, for example `fix/reconnect-timeout` or `feat/theme-setting`.
2. Keep the PR focused. One topic per PR is easier to review and easier to revert.
3. Fill in the PR template, including the security notes and risk level.
4. Wait for CI, CodeQL, and the review bots. Required checks are `CI`, `CodeQL`, and `CodeRabbit`. CodeRabbit only auto-reviews repositories with 10 or more stars; on smaller ones the review workflow asks Devin Review to take over, and if Devin cannot review it asks CodeRabbit for a manual review. You can also ask directly with `/devin review` or `@coderabbitai review`.
5. Answer every review comment, then resolve the thread. Do not resolve a thread you have not addressed.
6. Merging needs the owner's review, and every thread resolved.

## Good places to help

- Tests for edge cases in matching, reconnect, retry, and moderation.
- Accessibility checks on the page with a keyboard and a screen reader.
- Bangla and Banglish wording for notices and safety copy.
- Documentation for self-hosting (TLS reverse proxy, backups, monitoring).
- Bug reports with clear reproduction steps.

## Make it your own

BAL-Chat is MIT licensed, so you can fork it, rename it, and run your own copy. If you change the product:

- Change the name and copy in `web/index.html`, `web/src/main.ts`, `web/src/styles.css`, and `package.json`.
- Adjust the rules in `src/moderation.ts`. Keep them original.
- Adjust defaults in `.env.example`, `docker-compose.yml`, and `src/config.ts`.
- Keep the MIT copyright notice in `LICENSE` for the code you inherited, and add your own line for your changes.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
