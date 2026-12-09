# GitHub Action: upload source maps

`packages/action` is a composite GitHub Action (MIT, like the CLI). It runs `@sheeptrack/cli sourcemaps upload` after your build, with the release set to the tag or the commit SHA, so the stacks of that build are readable in SheepTrack. See [the CLI](../packages/cli) and the in-app guide "Errors and source maps" for what source maps do.

## Use it

1. In *Settings > Keys*, create a private key with the "Upload source maps" scope and store it as a repository secret (for example `SHEEPTRACK_API_KEY`).
2. Add the step after your build:

```yaml
- uses: actions/checkout@v4
- run: npm ci && npm run build
- uses: SheepHost/sheeptrack/packages/action@action-v1
  with:
    host: https://sheeptrack.example.com
    api-key: ${{ secrets.SHEEPTRACK_API_KEY }}
    path: dist
```

The `action-v1` tag will be created by the maintainer; until it exists, use a commit SHA. Pin the action to a tag or a commit SHA once you have chosen a version, as for any third-party action.

## Inputs

| Input | Required | Default | Meaning |
|---|---|---|---|
| `host` | yes | | Base URL of your SheepTrack server. https only; http is accepted for localhost. |
| `api-key` | yes | | Private `sk_...` key with the `sourcemaps` scope. Always pass a secret. |
| `path` | no | `dist` | What to upload, one entry per line: a folder (searched recursively for `*.map`), a single `.map` or `mapping*.txt` (Android R8) file, or a pattern (`dist/**/*.map`). |
| `release` | no | tag name, else commit SHA | Release the files belong to. |
| `cli-version` | no | `latest` | Version of `@sheeptrack/cli` to run (an npm version or tag). Pin it for reproducible builds. |

Output: `release`, the release the files were uploaded under.

## Release

The release has to be exactly what your SDK sends (the `release` option of the web SDK, `versionName` on Android), because errors are matched to maps by release. By default the action uses the tag name on a tag build (`v1.4.2`, with its `v`) and the commit SHA otherwise. If your SDK is built with another value (for example `1.4.2` without the `v`), set `release` yourself:

```yaml
release: ${{ github.ref_name }}      # the tag as is
# or, from package.json:
# release: ${{ fromJSON(steps.pkg.outputs.json).version }}
```

SheepTrack accepts 1 to 100 characters among `A-Z a-z 0-9 _ . + @ -`. A tag such as `release/1.0` is refused before any upload: set `release` explicitly.

## Paths and patterns

- Names are stored relative to the folder, or relative to the fixed part of a pattern: with `dist/**/*.map`, `dist/assets/app.js.map` is sent as `assets/app.js.map`. Keep the build's file names: the server picks a map by the path of the script in the stack.
- `*` stays inside one folder, `**` crosses folders, `?` is one character, `{a,b}` lists alternatives. `node_modules` and `.git` are skipped.
- A pattern that matches nothing, or a missing path, fails the step (exit 2) instead of uploading nothing.
- Several entries can be mixed. Two entries that produce the same file name overwrite each other on the server.

## Behaviour and limits

- The key is given to the CLI through its environment, not its arguments, and is masked in the log.
- Secrets are not available to workflows triggered by pull requests from forks: the step fails with a message saying the key is empty. Skip it there with `if: github.event.pull_request.head.repo.fork != true` or run it only on `push` and tags.
- Upload retries, the 50 MB per file limit and the server rate limits are those of the CLI (`docs/api.md`).
- The server stores source maps per project and release only. There is no per-environment input: use a distinct release if staging and production build different files.
- Exit codes: 0 all files uploaded, 1 at least one upload failed (or the CLI could not start), 2 invalid input (missing host or key, bad release, no matching file).

## Test it locally

```bash
pnpm --filter @sheeptrack/action test
```

The tests run the action logic with a stand-in CLI. To try it on a dev server, call `run()` from `packages/action/run.mjs` with the `INPUT_*` variables of `action.yml` set.
