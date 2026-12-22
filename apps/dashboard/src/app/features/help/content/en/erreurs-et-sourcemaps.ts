import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'erreurs-et-sourcemaps',
  category: 'replay',
  title: 'Errors and source maps',
  summary: 'Track errors grouped by issue, manage their status and read legible stacks thanks to source maps.',
  sections: [
    {
      id: 'grouping',
      title: 'How errors are grouped',
      body: `Each error captured by the SDK is a \`$error\` event. The server groups them into **issues** using a **fingerprint**:

- if the SDK sends one, it is used. The web SDK computes it from the error type, the message (digits neutralised) and the first lines of the stack; the Android SDK from the class and the first line of the stack;
- otherwise the server computes it from the type, the message and the first line of the stack (digits, memory addresses and URL parameters neutralised).

Result: "Cannot read properties of undefined" raised 400 times at identical places is a single issue with 400 occurrences. Grouping uses the stack **as captured**, before any de-obfuscation.

The web SDK captures unhandled errors and rejected promises, at most 20 per page load. The message is limited to 500 characters and the stack to 4,000.`,
    },
    {
      id: 'triage',
      title: 'Triage issues',
      body: `[Errors](/errors) lists issues, 25 per page. By default you see those to handle (Open and regressed).

- **Status**: Open (open + regressed), Resolved, Ignored, All.
- **Sort by**: Last seen, People affected, First seen, Occurrences (total).
- **Search**: text contained in the title (\`Type: message\`).
- The period at the top of the page keeps the issues alive during it: first seen before it ends, last seen after it starts. The number of occurrences stays the total since the first one; the "App version" filter keeps only issues seen on that version.

Open an issue to see its latest occurrences (30 at most: date, user, version, message, stack, page) and the sessions involved. "Watch replay" opens the session at the time of the error, for recorded sessions.

**People affected** counts different people over the selected period, not occurrences: a visitor who hits the same error six times counts once. Under the title, the list names the page where the error reaches the most people. The page of an issue gives the top five.

When it is certain, one sentence says what the visitor saw the last time: a button they clicked several times with no response, a request to the server that failed (with its code) just before the error, or an error right after a click. It never guesses a cause. On the issue page, **Copy to send it** puts the sentence, the page and the link in the clipboard. Repeated clicks and failed requests come from the web SDK; without them no sentence is shown.

Statuses:
- **Open**: to handle.
- **Resolved** ("Mark resolved" button): fixed. The issue remembers the fixed version, by default the latest version where the error was seen.
- **Regressed**: a resolved issue that happens again on a version newer than the fix. It goes back to the "Open" list.
- **Ignored**: of no interest. "Reopen" sets it back to Open.`,
    },
    {
      id: 'regression',
      title: 'Regression rule',
      body: `After "Mark resolved", a new occurrence reopens the issue (status **Regressed**) only if its version is **strictly greater** than the fix version. Versions are compared as number sequences (\`1.4.10\` is after \`1.4.9\`); anything after a dash is ignored.

- Users still on the old version: the issue stays resolved.
- Occurrence without a version, or resolved issue without a recorded version: the slightest occurrence reopens the issue.

For this to work, the SDK must send its version: the \`release\` option of the web SDK, \`versionName\` on Android.`,
    },
    {
      id: 'web',
      title: 'Legible stacks: web source maps',
      body: `A minified web app sends stacks like \`app-1a2b.js:1:48213\`. Upload the source maps of each version to read them.

1. Generate the \`.map\` files in your build.
2. In [Settings > Keys](/settings/keys), create a private key with the "Upload source maps" scope. It is tied to one project. Copy its secret: it is shown only once.
3. Initialise the SDK with the same version you upload: \`init('pk_...', { host, release: '1.4.2' })\`.
4. From the project root, run the CLI (\`@sheeptrack/cli\` on npm, Node 20 or later, nothing to install):

\`\`\`
export SHEEPTRACK_URL=https://your-server
export SHEEPTRACK_API_KEY=sk_...
npx @sheeptrack/cli sourcemaps upload --release 1.4.2 --dir dist
\`\`\`

\`--dir\` walks the folder and its subfolders looking for \`*.map\` (skipping \`node_modules\` and \`.git\`); names are kept relative to the folder. \`--url\` and \`--key\` override the environment variables. The command uploads 4 files in parallel, prints each uploaded file and returns an error if one fails.

When an issue loads, its stack is rewritten with the original files, lines and function names. The "Show raw stack" button shows the captured stack. If no source map exists for that version, a message says so.

De-obfuscation happens at display time: you can upload maps **after** the errors, and they apply to occurrences of that version already received. Uploading a file with the same name replaces it.

**In a GitHub workflow**, the SheepTrack action runs the same upload after your build, with the release set to the tag name (or the commit SHA when there is no tag):

\`\`\`
- uses: SheepHost/sheeptrack/packages/action@action-v1
  with:
    host: https://your-server
    api-key: \${{ secrets.SHEEPTRACK_API_KEY }}
    path: dist
\`\`\`

\`path\` takes a folder, a file or a pattern such as \`dist/**/*.map\`, one per line. If your SDK \`release\` is not the tag as is (no \`v\`, for example), set the \`release\` input to the same value. Store the key in a repository secret; workflows from forks do not receive it.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- Each file is 50 MB at most. Only \`*.map\` files (version 3 source maps) and \`mapping.txt\` are accepted.
- The upload \`release\` must be exactly the errors' release (the web SDK \`release\` option; otherwise the app version).
- For a JavaScript file, the map is chosen by path name: \`assets/app-1a2b.js.map\` for a stack that cites \`.../assets/app-1a2b.js\`. Keep the build's file names.
- Grouping does not use the de-obfuscated stack: on minified code, two different errors with the same type and message can end up in the same issue.
- The API (\`GET /api/v1/projects/:projectId/sourcemaps\`) lists the uploaded releases; the interface has no screen for it.
- Detailed occurrences come from \`$error\` events: they disappear with the project's event retention (395 days by default).`,
    },
  ],
  related: ['replays', 'projets-et-cles', 'installer-sdk-web', 'installer-android'],
};

export default guide;
