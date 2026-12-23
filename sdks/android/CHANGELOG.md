# Changelog

## [0.2.0](https://github.com/SheepHost/sheeptrack/compare/android-v0.1.0...android-v0.2.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* when the project turns on exempt measurement and the visitor has not accepted analytics, the SDK no longer sends custom events (track(), data-pt-event), errors, console, network, web vitals, rage, dead and error clicks, flag exposures or utm_* and ad click ids, and sends the referrer as its site only. Flags return their default in that case. optOut() now stops the exempt measurement when a banner is published, and GPC or Do Not Track now stop the measurement without a banner. Serve strict.js next to sheeptrack.js.

### Features

* revenue, cohorts, client reports and a simpler start for first-time users ([#204](https://github.com/SheepHost/sheeptrack/issues/204)) ([ed9b38d](https://github.com/SheepHost/sheeptrack/commit/ed9b38d55e925f4a70be3823810500d3bcfa8a66))

## 0.1.0 (2026-12-22)


### Features

* **android:** publish the SDK through JitPack ([e6727d9](https://github.com/SheepHost/sheeptrack/commit/e6727d92be52c2857372967672ab41c55d1260b8))
* **android:** publish the SDK through JitPack ([bc77ab5](https://github.com/SheepHost/sheeptrack/commit/bc77ab5eefbfe987196662cfab3f103c58822b38))
* get the app ready for launch, with organization export and deletion, password change and Android releases ([#188](https://github.com/SheepHost/sheeptrack/issues/188)) ([8f3fcf0](https://github.com/SheepHost/sheeptrack/commit/8f3fcf0f374cf58349d00c41fbd30f01e9a67290))
* **mcp:** let agents create dashboards, funnel widgets, cohorts and development flags ([#165](https://github.com/SheepHost/sheeptrack/issues/165)) ([1402ade](https://github.com/SheepHost/sheeptrack/commit/1402adea5840539812e7844441a8d5de35188bf0))
* **replay:** say why a session has no replay or only part of it ([#160](https://github.com/SheepHost/sheeptrack/issues/160)) ([8601ff2](https://github.com/SheepHost/sheeptrack/commit/8601ff2ecc180cbe4aeec531265243802a7af713))


### Bug Fixes

* address SonarQube bugs and mechanical code smells ([af34285](https://github.com/SheepHost/sheeptrack/commit/af3428553988ba5aeb99062a6750188d4d94d019))
* address SonarQube bugs and mechanical code smells ([13440ee](https://github.com/SheepHost/sheeptrack/commit/13440ee9e4747bcb50d2b0e12d565c0ba28fb5e0))
* **android,protocol:** review follow-up (ASCII trim, show() failure, encoder errors, queue header) ([2d82890](https://github.com/SheepHost/sheeptrack/commit/2d82890a0afec7b341a37fb7966b063f1bff9e76))
* **android,protocol:** semver comparison, consent receipt eviction, replay memory ([ddc3aad](https://github.com/SheepHost/sheeptrack/commit/ddc3aad87980d0c26b2a64208eaa8357e3c7409c))
* **android,protocol:** semver comparison, consent receipt eviction, replay memory ([2ef54f5](https://github.com/SheepHost/sheeptrack/commit/2ef54f551de2b5eab0ba18bdf9063f89559ff19c))
* **android:** background failures, consent edges and retries in Client ([91e7bb1](https://github.com/SheepHost/sheeptrack/commit/91e7bb1c32491005636cd001de36e0ada473cbd4))
* **android:** cap the retries of a queued request answered 401 or 404 ([6a7aae0](https://github.com/SheepHost/sheeptrack/commit/6a7aae0543da7e1eea05cfe1cb0237b7fefa49f6))
* **android:** keep a pre-config consent choice valid, drop data of a lapsed choice, redact errors ([#102](https://github.com/SheepHost/sheeptrack/issues/102)) ([f9be34f](https://github.com/SheepHost/sheeptrack/commit/f9be34f96e69ffe35a8b6f2375b9de7814f0eb7b))
* **android:** offline queue, flags and replay edge cases ([41ecfd6](https://github.com/SheepHost/sheeptrack/commit/41ecfd6cc619115284c80c42aed2c903f25de04d))
* **consent:** record every withdrawal receipt the SDKs send ([#87](https://github.com/SheepHost/sheeptrack/issues/87)) ([0a2229f](https://github.com/SheepHost/sheeptrack/commit/0a2229f6926ab2e6b2971994fbc8ccf93165ceed))
* e2e sign-up rate limit and Semgrep alerts ([15f13bb](https://github.com/SheepHost/sheeptrack/commit/15f13bbb89d78c77b9caceb111638c8b59d8ced5))
* more SonarQube fixes (void operator, includes, findLast, Android constants) ([334d816](https://github.com/SheepHost/sheeptrack/commit/334d81613592e9a87c2d6afd58425b6a3ef4f0f8))
* **sdk-web,android,cli,player:** never break the host, honour a withdrawal everywhere, keep the offline queue ([c4022a0](https://github.com/SheepHost/sheeptrack/commit/c4022a013e0d6f7f606f73eeb9c8fbc1447a2922))
* **sdk-web,android:** address review of the exempt measurement ([71c9923](https://github.com/SheepHost/sheeptrack/commit/71c992388d329f8248da309206fe4cf9dee7650a))
* **sdk-web,android:** keep exempt measurement going after a refusal ([fd9942e](https://github.com/SheepHost/sheeptrack/commit/fd9942e665f53553ec5f09e1d565b288f0e55c1e))
* **sdk-web,android:** keep exempt measurement going after a refusal ([33bb25a](https://github.com/SheepHost/sheeptrack/commit/33bb25a73bdb1e4d6e9161153513126a2d77b182))
* **sdk-web,android:** review of the audit fixes ([2691325](https://github.com/SheepHost/sheeptrack/commit/26913256eb038ad8b470b2e663e87c4d5ebebcf6))
* **sdk:** align the web and Android SDKs, load Android state off the main thread ([#159](https://github.com/SheepHost/sheeptrack/issues/159)) ([39759a1](https://github.com/SheepHost/sheeptrack/commit/39759a1687e5b967893e5273b8694c3c95fe40bf))
