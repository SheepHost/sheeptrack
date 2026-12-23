# Changelog

## [0.5.0](https://github.com/SheepHost/sheeptrack/compare/cli-v0.4.0...cli-v0.5.0) (2026-12-23)


### Features

* get the app ready for launch, with organization export and deletion, password change and Android releases ([#188](https://github.com/SheepHost/sheeptrack/issues/188)) ([8f3fcf0](https://github.com/SheepHost/sheeptrack/commit/8f3fcf0f374cf58349d00c41fbd30f01e9a67290))

## [0.4.0](https://github.com/SheepHost/sheeptrack/compare/cli-v0.3.2...cli-v0.4.0) (2026-12-15)


### Features

* **cli:** setup command that installs the web SDK, clearer SDK error messages ([#126](https://github.com/SheepHost/sheeptrack/issues/126)) ([c4e205b](https://github.com/SheepHost/sheeptrack/commit/c4e205b490e4c41ce51bcc10431f77ca9a6bb495))

## [0.3.2](https://github.com/TuroYT/sheeptrack/compare/cli-v0.3.1...cli-v0.3.2) (2026-12-07)


### Bug Fixes

* address SonarQube bugs and mechanical code smells ([af34285](https://github.com/TuroYT/sheeptrack/commit/af3428553988ba5aeb99062a6750188d4d94d019))
* address SonarQube bugs and mechanical code smells ([13440ee](https://github.com/TuroYT/sheeptrack/commit/13440ee9e4747bcb50d2b0e12d565c0ba28fb5e0))

## [0.3.1](https://github.com/TuroYT/sheeptrack/compare/cli-v0.3.0...cli-v0.3.1) (2026-12-07)


### Bug Fixes

* **cli:** refuse redirects, stricter args, keep walking past an unreadable folder ([a9bdb70](https://github.com/TuroYT/sheeptrack/commit/a9bdb70d2649170b2c667663c47d511b4ebe2c63))
* **cli:** run when invoked through the npm .bin symlink ([e589251](https://github.com/TuroYT/sheeptrack/commit/e5892519fe752f3fe0ff44b62f70261a8538639f))
* **sdk-web,android,cli,player:** never break the host, honour a withdrawal everywhere, keep the offline queue ([c4022a0](https://github.com/TuroYT/sheeptrack/commit/c4022a013e0d6f7f606f73eeb9c8fbc1447a2922))
* **sdk-web,cli,player:** chunk numbering, scroll depth, signed URLs, retries ([3692758](https://github.com/TuroYT/sheeptrack/commit/369275883a582fb5e0205032758ee78e694e9282))
* **sdk-web,cli,player:** chunk numbering, scroll depth, signed URLs, retries ([29f2f78](https://github.com/TuroYT/sheeptrack/commit/29f2f781f861fad5a122574ef427e470d364cd73))
* **sdk-web,cli,player:** review follow-up (counter rewind, data-srcset leak, quadratic fingerprint) ([d628d2e](https://github.com/TuroYT/sheeptrack/commit/d628d2e9fc8eaf51e43e4bf13637dc9d382ec29e))

## 0.3.0 - 2026-12-01

- Exit code: running `sheeptrack` with no argument, or with anything but `sourcemaps upload`, now exits with code 2 (it exited with 0 for no argument, so a CI step that called the wrong command passed). A missing option value (`--key` as the last argument, or `--key --release 1`) is also a usage error with code 2. `--help` and `-h` print the usage and exit with 0.
- Redirects: the upload no longer follows a redirect (`redirect: 'error'`). The private key travels in the `Authorization` header, so an answer that redirects is reported (`FAILED <file>: the server answered with a redirect, refused`) and not retried. If your server URL redirects (http to https, a trailing-slash rule), give the final URL.
- An option that expects a value no longer takes the next option as its value.
- `--file` must be a `.map` file or an R8 `mapping*.txt`; anything else is refused with code 2 instead of being uploaded as `mapping.txt`.
- A sub-folder that cannot be read (EACCES) is reported and skipped; the rest of `--dir` is still searched.

## 0.2.0

Earlier releases have no entry here.
