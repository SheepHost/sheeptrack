# SheepTrack source maps (GitHub Action)

Uploads the source maps of a build to a SheepTrack server with `@sheeptrack/cli`. The release defaults to the tag name, else the commit SHA.

```yaml
- uses: TuroYT/sheeptrack/packages/action@main
  with:
    host: https://sheeptrack.example.com
    api-key: ${{ secrets.SHEEPTRACK_API_KEY }}
    path: dist
```

Inputs, release rules, patterns and limits: [docs/github-action.md](../../docs/github-action.md). MIT licence.
