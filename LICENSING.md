# SheepTrack licenses

SheepTrack follows an "open core" model: the core is under open licenses, and the enterprise modules are under a commercial license.

- **Server, dashboard and replay player** (`apps/server`, `apps/dashboard`, `packages/player`): GNU AGPL v3 (`LICENSE`, the official text from gnu.org).
  A modified instance that is open to users over the network must give them access to its source code.
- **SDKs and tools installed on customers' side** (`packages/sdk-web`, `packages/cli`, `packages/action`, `packages/protocol`, `sdks/android`): MIT.
  They can be built into closed-source sites and applications with no license constraint.
- **`ee/` folder**: SheepTrack commercial license (`ee/LICENSE`). Production use is reserved for subscribers.
- **Who pays for what.**
  - *Free and open* (AGPL or MIT): the whole core, self-hosted or not. Analytics, replay, flags, experiments, cohorts, dashboards, API, MCP, SDKs. No license key is required to use any of it.
  - *Paid*: the `ai_replay`, `extended_replay`, `s3_export`, `sso` and `audit_log_advanced` modules. On our hosted offer, a module is added to an organization's subscription. When self-hosted, it is enabled with a signed license key (`SHEEPTRACK_LICENSE_KEY`), verified offline (`docs/install.md`).
  - The guards for the paid modules are in the AGPL core: the code stays readable and modifiable, but using the paid modules in production requires the subscription or the key. The `ai_replay` module is coming soon (a future version will call the Anthropic API directly); the `extended_replay`, `s3_export` and `audit_log_advanced` modules are planned too (coming soon) and have no functionality yet. `ee/` is the home of any commercial code and holds none for now.
  - Never behind a key: user sign-in (including through an SSO that is already configured), export of an organization's data (GDPR), and the basic audit log.
- **Name and logo**: "SheepTrack" and the logo are not covered by these licenses. A fork must change the name and the logo.

Third-party dependencies remain under their own licenses. CI checks that they are permissive (the "permissive licenses only" job).

## Contributions

External contributions will go through a contributor license agreement (CLA). It will allow the contributed code to be published under both the AGPL and the commercial license.
The text of the CLA has not been written yet: until then, external contributions are not accepted.
