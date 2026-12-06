# Contributing to SheepTrack

Thanks for your interest in SheepTrack.

## Contributions are not accepted yet

External contributions (code, documentation, translations) are not accepted for now. They will go through a contributor license agreement (CLA), which will allow contributed code to be published under both the AGPL and the commercial license. The text of the CLA has not been written yet: until it is, pull requests from outside the project cannot be merged. See [LICENSING.md](LICENSING.md) for the licensing model.

You are free to use, study and fork the code under the license of each folder (see [LICENSING.md](LICENSING.md)). A fork must change the name and the logo.

## Reporting bugs and asking for features

Bug reports and feature requests are welcome as GitHub issues, using the templates in `.github/ISSUE_TEMPLATE/`. Please include the version or commit, the steps to reproduce, and what you expected.

## Reporting a security issue

Please do not describe a vulnerability in a public issue. A private reporting channel has not been published yet; it will be documented here once it exists.

## Working on the code (maintainers)

Setup, tests and the monorepo layout are described in [README.md](README.md).

### Language

Everything the community reads is written in English: pull request titles and descriptions, issues, review comments, commit messages, code comments, logs, error messages and documentation. The dashboard stays bilingual (French and English): the French strings live in `apps/dashboard/src/app/i18n/fr.json` and in the French help guides, and every key must have an English equivalent.

### Commits and releases

Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `chore:`, and `feat!:` or a `BREAKING CHANGE:` footer for a breaking change.

Releases of the npm packages (`@sheeptrack/web`, `@sheeptrack/cli`) are automatic. [release-please](https://github.com/googleapis/release-please) (`.github/workflows/release.yml`) reads the commits merged into `main` and keeps a "release" pull request up to date with the version bump and the changelog. Merging that pull request creates the tag and the GitHub release, and the workflow then publishes the package to npm. It needs an `NPM_TOKEN` repository secret (an npm automation token).
