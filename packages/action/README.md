# SheepTrack source maps (GitHub Action)

Uploads the source maps of a build to a SheepTrack server with `@sheeptrack/cli`. The release defaults to the tag name, else the commit SHA.

```yaml
- uses: SheepHost/sheeptrack/packages/action@action-v1
  with:
    host: https://sheeptrack.example.com
    api-key: ${{ secrets.SHEEPTRACK_API_KEY }}
    path: dist
```

The `action-v1` tag will be created by the maintainer.

Inputs, release rules, patterns and limits: [docs/github-action.md](../../docs/github-action.md). MIT licence.
