# Instructions for coding agents

Read [CLAUDE.md](CLAUDE.md) first: it holds the repository layout, commands, conventions and the pull request flow. The rules below apply to every agent, whatever its tool.

- **Language**: write in English everything the community reads: commit messages, PR titles and descriptions, issues, review comments, code comments, logs, error messages and documentation. The dashboard is bilingual (`fr.json` and `en.json` must keep the same keys).
- **Commits and PR titles**: [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `chore:`, `refactor:`, `perf:`, `ci:`, and `feat!:` or a `BREAKING CHANGE:` footer for a breaking change.
- **Releases**: automatic with release-please (`.github/workflows/release.yml`) for `@sheeptrack/web` and `@sheeptrack/cli`. Do not bump versions, edit those changelogs or run `npm publish` by hand; merge the release PR instead.
- **No AI attribution** in commits, PRs or issues.
- **No secrets** or private URLs in the repository.
- **Tests**: run build and unit tests before pushing, the server e2e suite for server changes, and test the edge cases yourself.
