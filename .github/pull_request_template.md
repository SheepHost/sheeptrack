## What changes and why

## How it was tested

- [ ] `pnpm lint`, `pnpm -r build` and `pnpm -r test` pass
- [ ] Server e2e (`pnpm --filter @sheeptrack/server test:e2e`) for server changes
- [ ] New dashboard text is in both `fr.json` and `en.json`
- [ ] Nothing outside `ee/` imports from `ee/`; no secrets added
