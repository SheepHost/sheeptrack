# SheepTrack licenses

SheepTrack follows an "open core" model: the core is under open licenses, and the enterprise modules are under a commercial license.

Copyright (c) 2026 Romain Pinsolle. Each folder below has its own license.

This page is a plain-language summary. If it disagrees with a license text, the license text wins.

## Which license covers which code

- **Server, dashboard and replay player** (`apps/server`, `apps/dashboard`, `packages/player`): GNU Affero General Public License, version 3 only (SPDX `AGPL-3.0-only`). The full text is in `LICENSE`, unchanged from gnu.org.
- **SDKs and tools that run on your side** (`packages/sdk-web`, `packages/cli`, `packages/protocol`, `sdks/android`): MIT, with a `LICENSE` file in each folder.
  You can build them into closed-source sites and applications. The only condition is to keep the copyright and license notice in copies of their code.
- **`ee/` folder**: SheepTrack commercial license (`ee/LICENSE`). This code is not open source. Production use of the `ee/` code is reserved for subscribers, except for running the official image with its paid modules locked (`ee/LICENSE`, clause 3).

## Running the AGPL core

Anyone may use, change and run the core for free, including in production and for commercial purposes. What the AGPL asks depends on what you do with it:

- **You run it unchanged** (the official image, or your own build of a published version): you have nothing to publish. Keep the license and copyright notices in place.
- **You change the AGPL code and people use your changed version over a network** (for example colleagues or customers who sign in to your dashboard): section 13 asks you to offer those users the source code of your changed version, at no charge, for example through a link to a public repository.
- **You give copies to others** (an image, an archive, a fork): sections 4 to 6 apply. Pass on the license text and the corresponding source code.

The AGPL does not reach your data (events, replays, settings), your configuration and secrets, or the sites and applications that use the MIT SDKs. A program that only talks to SheepTrack through its HTTP API or its MCP server is a separate program and keeps its own license.

## The official Docker image

The official image contains:

1. the AGPL core (server, dashboard, player) and the MIT web SDK;
2. the commercial `ee/` code (package `@sheeptrack/ee-server`), under `ee/LICENSE`;
3. third-party dependencies under their own licenses. Among them is Anthropic's Claude Agent SDK with its native Claude Code binary, used for AI session summaries (`ai_replay`). It is not open source: Anthropic's terms apply to it.

Without a license key or a hosted subscription, the `ee/` modules stay locked: the AI summary routes and setting an organization's AI key answer 402 `module_required`, and the Claude Code binary is only started to write an AI summary, which needs the `ai_replay` module.

Clause 3 of `ee/LICENSE` lets you run the official image in production without a subscription, with the `ee/` code present but locked, as long as you do not modify that code and use it only as far as a key or subscription unlocks it. You may also copy the unmodified image to your own internal registries or mirrors.

`ee/` imports the core and runs in the same Node.js process as the core. The publisher ships them together, each under its own license, as the holder of the rights in the core and in `ee/` (this is also why outside contributions wait for a CLA). The Claude Code binary runs as a separate process.

What `ee/LICENSE` does not allow without the publisher's written agreement: distributing the `ee/` code on its own or giving the image to third parties, and bypassing or removing the license checks located in `ee/`. Checks located in AGPL code are not covered by this restriction.

For an instance or an image with no commercial code:

- set `SHEEPTRACK_EE=off`: the `ee/` code is not loaded and the core works fully;
- or build the image from source without the `ee/` folder (`deploy/Dockerfile` then builds the community edition). Such an image holds only AGPL and MIT code plus third-party dependencies, and you may redistribute it under the AGPL.

## Who pays for what

- *Free and open* (AGPL or MIT): the whole core, self-hosted or not. Analytics, replay, flags, experiments, cohorts, dashboards, API, MCP, SDKs. No license key is required to use any of it.
- *Paid*: the `ai_replay`, `extended_replay`, `s3_export`, `sso` and `audit_log_advanced` modules. On our hosted offer, a module is added to an organization's subscription. When self-hosted, it is enabled with a signed license key (`SHEEPTRACK_LICENSE_KEY`), verified offline (`docs/install.md`).
- The `ai_replay` code is in `ee/` (commercial license). The checks for the other modules are in the AGPL core, and that code is under the AGPL like the rest of the core. In the publisher's builds, a module is turned on by the subscription or the key; this does not add any term to the AGPL. The `extended_replay`, `s3_export` and `audit_log_advanced` modules have no functionality yet.
- Never behind a key: user sign-in (including through an SSO that is already configured), export of an organization's data (GDPR), and the basic audit log.

## Name and logo

"SheepTrack" and the SheepTrack logo are an unregistered trademark owned by Romain Pinsolle. They are not licensed under any of these licenses. A modified version that you distribute or run for others must use another name and logo. You may still say that it is based on SheepTrack.

## Third-party dependencies

Third-party dependencies remain under their own licenses. CI checks the production dependencies of the server, the dashboard and the web SDK against a list of permissive licenses. One exception was reviewed and accepted: `elkjs` (EPL-2.0, used unmodified). The dependencies of `ee/server`, including the Claude Agent SDK (Anthropic's terms), are outside this check.

## Contributions

External contributions will go through a contributor license agreement (CLA). It will allow the contributed code to be published under both the AGPL and the commercial license.
The text of the CLA has not been written yet: until then, external contributions are not accepted.
