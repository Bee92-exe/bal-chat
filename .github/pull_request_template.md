## What this PR does

<!-- One or two sentences. -->

## Area

- [ ] Server (matching, chat, protocol, moderation, storage)
- [ ] Web page (UI, styles, client logic)
- [ ] Tests
- [ ] Docs / config / CI

## How I tested it

<!-- Commands you ran, or what you clicked through. "Not tested" is fine — say so. -->

## Security notes

<!-- Does this change touch message parsing, rate limits, moderation rules, session tokens, reconnect, or the WebSocket upgrade path? What could go wrong? -->

## Risk

- [ ] Low — isolated change
- [ ] Medium — touches a shared module or the protocol
- [ ] High — touches moderation, session tokens, the WebSocket upgrade, or a release path

## Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
- [ ] `npm run build` passes
- [ ] No secrets, `.env` files, or database files in the diff
- [ ] Every review comment is answered, then resolved
