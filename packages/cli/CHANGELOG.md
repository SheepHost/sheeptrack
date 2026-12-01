# Changelog

## 0.3.0 - 2026-12-01

- Exit code: running `sheeptrack` with no argument, or with anything but `sourcemaps upload`, now exits with code 2 (it exited with 0 for no argument, so a CI step that called the wrong command passed). A missing option value (`--key` as the last argument, or `--key --release 1`) is also a usage error with code 2. `--help` and `-h` print the usage and exit with 0.
- Redirects: the upload no longer follows a redirect (`redirect: 'error'`). The private key travels in the `Authorization` header, so an answer that redirects is reported (`FAILED <file>: the server answered with a redirect, refused`) and not retried. If your server URL redirects (http to https, a trailing-slash rule), give the final URL.
- An option that expects a value no longer takes the next option as its value.
- `--file` must be a `.map` file or an R8 `mapping*.txt`; anything else is refused with code 2 instead of being uploaded as `mapping.txt`.
- A sub-folder that cannot be read (EACCES) is reported and skipped; the rest of `--dir` is still searched.

## 0.2.0

Earlier releases have no entry here.
