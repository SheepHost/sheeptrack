
Specification — SheepTrack, a self-hosted
analytics, session replay and feature
flag platform for web and mobile
  Oct 20, 2026        · @Romain Pinsolle

Context and objectives
Objective: SheepTrack, a free, lightweight, self-hosted, multi-project session replay
and product analytics platform covering web and mobile, hosted on
SheepTrack (analytics.example.com).

Finding. No existing tool meets all four constraints of the requirement (free, lightweight,
multi-project, web + mobile):

     Open-source self-hosted PostHog: unlimited multi-project is among the features lost
     (PostHog docs), and the Dokploy template deploys about twenty services and
     recommends at least 8 GB of free RAM (Dokploy template).
     OpenReplay: a stated baseline of 2 vCPU and 8 GB of RAM (docs), with 17 microservices
     plus Kafka, ClickHouse, Postgres and MinIO (Zeabur template). Multi-tenancy is
     listed in the Enterprise edition (OpenReplay).
     Rybbit: unlimited multi-site and replay included when self-hosted, but web only (Railway).

Measurable objectives. The figures are proposals, to be confirmed by the
milestone 0 prototype.

  ID          Objective                             Target

  O1          Multi-project with no limit or license   20 projects or more, at no extra cost

  O2          Web and mobile coverage               Sites (Astro, Angular, React), Android apps
                                                    in Kotlin, then Capacitor, Flutter or iOS
                                                    as extensions

  O3          Lightness                             2 containers (application and database) plus the
                                                    existing object storage; RAM not
                                                    constrained, frugality sought

  O4          Faithful and safe replay              Correct playback on a corpus of reference
                                                    pages; no sensitive data
                                                    in clear text

SheepTrack, specification

  ID          Objective                                     Target

  O5          Operable by one person                        Installation in under 15 minutes on
                                                            Dokploy; updates without manual
                                                            migration

  O6          One tool for analytics, replay                Feature flags, experiments and advanced analytics
              and flags                                     in the same instance, with no additional
                                                            service

  O7          SaaS-ready                                    Multi-organization model, metering and
                                                            isolation from v1, with no rewrite to plan for

Scope, assumptions and framing decisions
v1 covers the web and Android apps in Kotlin, with feature flags, advanced analytics and
consent management; the other platforms (Capacitor, Flutter, iOS, React Native)
are added afterwards as extensions, without touching the server, behind a decision
gate.

Mobile (decision Q6). v1 delivers a native Kotlin Android app; Capacitor, Flutter and iOS
are added afterwards as extensions, since the protocol and the server are shared (FR-COL-
19).

Priorities. M = mandatory in v1, S = should have in v1, C = if time allows, W = out of
v1.

  Priority          Content

  M                 Multi-project and multi-organization foundations
                    (isolation, metering, limits); web and Android
                    Kotlin SDKs; consent banner with proof and
                    server-side enforcement; event and replay
                    ingestion; web and Android replay;
                    session list and player; funnels and retention;
                    boolean feature flags with progressive
                    rollout and targeting; unified web and
                    mobile identity; JS and Kotlin errors; masking by default;
                    GDPR deletion

SheepTrack, specification

  Priority          Content

  S                 OIDC SSO and 2FA; dashboards; cookieless web
                    analytics; source maps; quotas and retention per
                    project; share link; multivariate flags,
                    history and A/B experiments; advanced analytics
                    (cohorts, advanced funnels, paths, lifecycle,
                    stickiness, correlation); heatmaps and
                    frustration signals; consent by region, GPC and
                    automatic blocking of third-party scripts; SaaS
                    organization features (plans, invitations, per-organization SSO,
                    audit, open sign-up, export and
                    deletion of an organization, support access)

  C                 Alerts and anomaly detection; CSV export,
                    session export and scheduled export to S3; read-only
                    client access; read-only SQL
                    query; group analysis; scheduled and
                    dependent flags; Bayesian results; history
                    import; annotations; billing; custom
                    collection domain and white labeling; cookie
                    scanner, cookie policy generation and
                    Google Consent Mode

  W                 iOS, React Native, Capacitor and Flutter replay
                    (planned extensions); Flutter web; co-browsing;
                    data warehouse; IAB TCF framework

Framing assumptions. Each one is to be confirmed; the first two change the effort
significantly.

 1. H1. The mobile apps targeted for v1 are native Kotlin Android apps. Ionic/Capacitor,
    Flutter, iOS or React Native apps are added afterwards through new SDKs
      on the same protocol, each representing several weeks of effort.
 2. H2. Reference volume: 100,000 events and 5,000 replay sessions per day, across all
      projects combined. This is a sizing assumption, not a measurement.
 3. H3. A single operator in v1, but a multi-organization model from the start so as to
      move to SaaS without a rewrite; end customers do not access the dashboard in v1.
 4. H4. Deployment on Dokploy behind Traefik, with the S3 object storage (RustFS) already
      in place on the operator's platform.
 5. H5. The usual development stack: TypeScript, NestJS, Angular, PostgreSQL, starting
      from Armature (NestJS boilerplate, Prisma, JWT, RBAC, i18n).

SheepTrack, specification

Users and use cases
The tool serves a single operator who instruments their own projects and those of their customers
; seven use cases guide the requirements that follow.

  Actor                          Role                                    Main need

  Operator                       Administers the instance, creates       Multi-project overview,
                                 projects, reads all replays             simple operation

  Integrator                     Installs the SDKs in a site or          Ready-to-paste snippet,
                                 an app                                  documentation, installation
                                                                         validation

  Viewer                         Views a project read-only               Access limited to one project, shareable
  (priority C)                   (collaborator or customer)              link

  ID            Use case                                            Expected result

  UC1           Create a project for a new customer                 Public key and snippet available in
                site                                                under 2 minutes; first
                                                                    events visible live

  UC2           Understand a drop-off in a user journey             Funnel, then list of the sessions
                                                                    that dropped off, then replay at the faulty step

  UC3           Reproduce a mobile bug                              Session from an Android app with JS
                                                                    errors, failed requests and device
                                                                    context

  UC4           Compare two versions of an app                      Filter by app version on
                                                                    events, errors and replays

  UC5           Erase a user's data                                 Complete deletion (events,
                                                                    sessions, S3 blobs) on request

  UC6           Measure a showcase site without cookies             Page views, sources and devices without
                                                                    a consent banner

  UC7           Share a replay                                      Temporary read-only link to
                                                                    a session

  UC8           Progressively enable a                              Flag at 10%, 50% then 100%, with immediate
                feature                                             rollback, on web and Android

SheepTrack, specification

  ID            Use case                                        Expected result

  UC9           Measure the effect of a variant                 Experiment on a flag, with an
                                                                objective event and a
                                                                statistical result

  UC10          Reproduce a bug in an Android                   Session replayed as frames, with Dart
                app                                             errors, navigation and device context

  UC11          Spot frustration on a page or                   Rage clicks, dead clicks and heatmaps
                a screen                                        aggregated by page or by screen

Projects, organizations and access
Each project is isolated from the others by its ingestion key and by a systematic filter on
its identifier; this table sets out what guarantees it. PostHog excludes unlimited projects from
its open-source self-host; OpenReplay puts multi-tenancy in its Enterprise
edition, without documenting the project limit of the free edition. This
feature is therefore mandatory here.

  ID                     Requirement                                             Priority

  FR-PRJ-01              An organization contains an unlimited number of        M
                         projects; a project has a name, allowed origins
                         (domains, app identifiers), a write-only public
                         ingestion key and a time zone

  FR-PRJ-02              An environment field (prod, dev) filters the            M
                         data within a project, with no separate project

  FR-PRJ-03              Every read query is filtered by project_id;             M
                         an automated test verifies there is no leakage between
                         projects on every endpoint

  FR-PRJ-04              Local authentication by email and password              M
                         (argon2id)

  FR-PRJ-05              Two-factor authentication (TOTP)                        S

  FR-PRJ-06              OIDC SSO, with the operator's Pocket ID as the             S
                         reference provider

  FR-PRJ-07              Owner, administrator, member and viewer roles,          S
                         assigned per organization and
                         overridable per project

SheepTrack, specification

  ID                     Requirement                                            Priority

  FR-PRJ-08              Private API keys for reading and export, with          S
                         scopes and rotation

  FR-PRJ-09              Quotas and retention per project: replay sessions      S
                         per month, days of event and replay
                         retention, sampling rate

  FR-PRJ-10              Read-only share link to a replay or                    C
                         a project, with expiration

  FR-PRJ-11              Export and import of a project's configuration         C

Multi-organization and SaaS mode
The model is multi-organization from v1: each piece of data carries an organization
identifier and each query is filtered by it, which makes a move to SaaS
possible without a rewrite; commercial features (open sign-up, billing) remain
out of v1.

The requirements fall into three phases. The structural foundations (M) are cheap
to lay early and very expensive to add afterwards. The organization features (S) arrive
with a SaaS launch. The commercial features (C) come after that.

  ID                       Requirement                                           Priority

  FR-ORG-01                All business tables carry organization_id             M
                           (or derive it from a project_id attached to a
                           single organization); no application query
                           is written without an organization filter

  FR-ORG-02                Configurable instance mode ( TENANCY_MODE ):          M
                            single (one organization, account creation
                           closed) or multi (several organizations); the
                           same code and the same migrations serve
                           both

  FR-ORG-03                Defense-in-depth isolation: PostgreSQL Row-Level      M
                           Security on the event,
                           session and configuration tables, with an
                           organization context set on each request; automated
                           test for leakage between organizations (extends FR-
                           PRJ-03)

SheepTrack, specification

  ID                       Requirement                                               Priority

  FR-ORG-04                Object storage partitioned by organization and by         M
                           project
                           ( o/{organization_id}/p/{project_id}/… ), to
                           apply retention, export and deletion of an
                           organization without traversing the others

  FR-ORG-05                Usage counters per organization and per period            M
                           (events, replay sessions, GB of replay,
                           flag evaluations), fed at ingestion and
                           visible in the interface

  FR-ORG-06                Per-organization limits (ingestion rate, number           M
                           of projects, replay sessions) enforced at
                           ingestion, with global default values;
                           a noisy organization does not degrade the
                           others

  FR-ORG-07                Plans: a plan (name, limits, enabled                      S
                           features) attached to each organization, changeable
                           without downtime

  FR-ORG-08                Invitations by email (single-use token,                   S
                           expiration); owner, administrator,
                           member and viewer roles; a user can belong to
                           several organizations and switch from one to
                           another

  FR-ORG-09                Per-organization SSO (OIDC, verified domains),            S
                           with an option to enforce SSO for all members

  FR-ORG-10                Audit log per organization, viewable and                  S
                           exportable by its administrators (extends SEC-11)

  FR-ORG-11                Open sign-up in multi mode: creation of an                S
                           organization and a first project, email
                           verification, abuse protection (rate limiting,
                           disposable emails rejected)

  FR-ORG-12                Full export and deletion of an organization               S
                           (data, S3 blobs, keys) on request, with a
                           configurable grace period

  FR-ORG-13                Support access: the operator logs in "as"                 S
                           a member to troubleshoot, with the organization's
                           consent, for a limited time and with
                           a trace in the audit log

SheepTrack, specification

  ID                       Requirement                                          Priority

  FR-ORG-14                Billing: payment provider, per-plan subscription,    C
                           overages, invoices

  FR-ORG-15                Custom collection domain per organization            C
                           (CNAME) and white labeling (logo, colors)

  FR-ORG-16                Organization-level webhooks and API keys             C

  FR-ORG-17                Choice of storage region per organization            C
                           (data residency)

Consequences to be aware of.

     Retention, export and deletion are done per organization: this is the reason for the
     S3 prefix (FR-ORG-04).
     Backups remain global; restoring a single organization requires a targeted
     export tool, out of v1.
     Moving to SaaS in principle makes the operator a processor under the GDPR for
     its customers' data: a data processing agreement, a list of sub-processors
     and a record of processing activities become necessary (SEC-14). Since the project is
     private, the move to SaaS does not depend on choosing any open license.

Collection: web and mobile SDKs
A TypeScript SDK covers sites and a Kotlin SDK covers Android, on the same HTTP
API; Capacitor and Flutter are added as extensions; the replay module is loaded
on demand so as not to weigh down pages that do not need it. The replay engine
is heavy: Amplitude's rrweb fork weighs about 77 KB gzipped (DepScope), whereas
the SDK core must stay under 11.5 KB (10 KB originally, raised in 0.6.0: see NFR-06).

  ID                      Requirement                                           Priority

  FR-COL-01               Web SDK (ESM and UMD script) with                     M
                          init(publicKey, options) , track(event,
                          props) , identify(userId, traits) and reset()

  FR-COL-02               Autocapture of page views, including in SPAs          M
                          (History API), and of clicks on marked
                          elements

SheepTrack, specification

  ID                      Requirement                                              Priority

  FR-COL-03               Automatic properties: URL, referrer, UTM,                M
                          language, viewport, system, browser, app
                          version

  FR-COL-04               Batched sending (interval or number                      M
                          of events), sendBeacon on close,
                          gzip compression

  FR-COL-05               Persistent offline queue, with resumption and a          M
                          size cap; essential on mobile

  FR-COL-06               Cookieless mode by default; explicit consent             M
                          ( optIn , optOut ) for identify and for
                          replay

  FR-COL-07               Idempotence: each event carries a                        M
                          unique identifier (UUIDv7) to deduplicate
                          retries

  FR-COL-08               Replay module loaded on demand (dynamic                  M
                          import), enabled by the project's remote
                          configuration

  FR-COL-09               Capacitor extension: minimal plugin for the              M
                          native context: app version and build, OS,
                          model, network, move to the background and return

  FR-COL-10               Remote project configuration (sampling,                  S
                          masking rules, replay enabled), fetched at
                          startup and cached

  FR-COL-11               npm package and <script> snippet, with                   S
                          integration examples for Astro, Angular and React

  FR-COL-12               Client-side sampling of events and sessions              S
                          (client side)

  FR-COL-13               Documented, stable HTTP collection interface,            S
                          to allow native SDKs later

  FR-COL-14               Flutter extension: SDK (published Dart package, iOS      M
                          and Android) with init, track, identify, reset and
                          screen

  FR-COL-15               Flutter extension: automatic navigation tracking         M
                          through a NavigatorObserver; taps and
                          gestures optional

SheepTrack, specification

  ID                      Requirement                                              Priority

  FR-COL-16               Flutter extension: persistent offline queue,             M
                          compressed batches with resumption, foreground and
                          background handling

  FR-COL-17               Flutter extension: device context (platform,             M
                          OS, model, app version and build, network,
                          language, orientation)

  FR-COL-18               Feature flag evaluation in each SDK                      M
                          (web, Android, then Capacitor and Flutter):
                          isEnabled, getVariant, getPayload, reload and
                          offline cache

  FR-COL-19               Extensibility: a single ingestion protocol, a single     M
                          chunk format (dom or frames) and a single
                          player for all platforms; adding
                          Capacitor, Flutter or iOS requires no
                          server-side change

Consent and cookie banners
The SDK ships its own consent banner: it blocks everything that requires
agreement (persistent identifier, replay, identification) until the user makes a choice,
keeps proof of that choice and makes it changeable at any time, on the web and Android,
then on the Capacitor and Flutter extensions.

Reference rules. The CNIL rules serve as the basis. Refusing must be as simple
as accepting, with a "Reject all" button at the same level as "Accept all"
(Journal des entreprises, Osborne Clarke). Continuing to browse is not
consent, the choice is kept for six months per the recommendation, the publisher must
be able to prove consent and the user must be able to withdraw it at any time
(Boursorama). Some audience measurement trackers may be exempt from
consent, with durations capped at 13 months for the tracker and 25 months for
the data (Legiscope). The tool provides the mechanisms; legal validation of a
configuration remains to be done for each project.

SheepTrack, specification

  ID                       Requirement                                             Priority

  FR-CMP-01                Consent banner built into the web SDK,                  M
                           enabled per project, with no external dependency,
                           displayed as an overlay so as not to shift the page
                           layout

  FR-CMP-02                Categories configurable per project: strictly           M
                           necessary, audience measurement, replay,
                           personalization (identification and user-linked
                           flags), marketing; each SDK feature
                           is attached to a category and only starts
                           with the matching consent

  FR-CMP-03                "Accept all", "Reject all" and                          M
                           "Customize" buttons of the same visual level (size,
                           color, position); silence and continued
                           browsing count as refusal

  FR-CMP-04                Consent-free mode for audience                          M
                           measurement without a persistent identifier, enabled
                           per project only if the configuration meets
                           the exemption conditions (capped durations,
                           limited purpose); the exact conditions are to be
                           verified before use

  FR-CMP-05                Proof of consent: timestamped log                       M
                           (anonymous consent identifier, text version,
                           choice per category, country, source),
                           exportable, kept for a configurable duration

  FR-CMP-06                Choice valid for 6 months by default, configurable;     M
                           new prompt when the version of the text
                           or categories changes; a refusal is remembered
                           as long as an acceptance

  FR-CMP-07                Withdrawal and change at any time: "Manage my           M
                           cookies" button or link ( consent.open() ) on
                           every page; a withdrawal deletes the persistent
                           identifier and empties the offline send queues

  FR-CMP-08                Server-side enforcement: the ingestion API rejects      M
                           replay chunks and identified events
                           that do not carry a valid consent
                           state for their category

SheepTrack, specification

  ID                       Requirement                                               Priority

  FR-CMP-09                Regional adaptation: display based on                     S
                           geolocation (EU and EEA, United Kingdom, other)
                           or always; language detected from the browser;
                           texts per language (French and English at minimum)

  FR-CMP-10                Respect for the Global Privacy Control and Do             S
                           Not Track signals, configurable per project

  FR-CMP-11                Equivalent mobile consent: native sheet on                S
                           Android (then Capacitor and Flutter), same category
                           model, choice stored persistently
                           in the app

  FR-CMP-12                Automatic blocking of third-party scripts until           S
                           consent: tags marked with a category
                           ( type="text/plain" and data-pt-category )
                           activated at the right time

  FR-CMP-13                Visual customization (colors, font,                       S
                           position, logo, texts); accessibility (keyboard, ARIA,
                           WCAG AA contrast); banner weight measured
                           and published (NFR-06, NFR-18)

  FR-CMP-14                Cookie scanner: automatic detection of the                C
                           cookies and storage used by a site, sorted
                           by category

  FR-CMP-15                Automatic generation of the cookie policy                 C
                           (purposes, durations, recipients) from the
                           configuration and the scan

  FR-CMP-16                Google Consent Mode v2 signals for sites that             C
                           also load Google tags

  FR-CMP-17                IAB TCF framework                                         W

Web session replay
Web replay relies on rrweb (MIT) as a pinned fork, with client-side masking by default,
storage in compressed chunks and a sandboxed player written on @rrweb/replay .

rrweb is the replay foundation of most products on the market (SaaSHub), but its
maintenance is fragmented: Amplitude and Mixpanel publish their own forks,
 @rrweb/replay remains at alpha 2.0 and rrweb-player is classified as inactive (Snyk). Hence the fork

SheepTrack, specification

pinned by commit and an in-house player. A session weighs megabytes of raw DOM and CSS
(Tinybird), so compression, deduplication and sampling are part of the requirement.

  ID                       Requirement                                            Priority

  FR-RPW-01                DOM recording via an rrweb fork pinned by              M
                           commit, with a per-project session sampling rate
                           and conditional triggers (error,
                           event, page)

  FR-RPW-02                Masking by default on the client, before anything      M
                           is sent: input fields masked, text maskable by
                           selector or class, blockable elements ( data-
                           pt-block ), sensitive attributes removed

  FR-RPW-03                Sending in chunks of at most 5 s or 512 KB,            M
                           compressed, with resumption after a drop and
                           sendBeacon on close

  FR-RPW-04                Deduplication of inlined stylesheets and resources,    M
                           by fingerprint (hash) on the server side

  FR-RPW-05                Player on @rrweb/replay in a sandboxed                 M
                           iframe: play, pause, speeds from 0.5x to 8x,
                           skipping inactivity, full screen, adapted viewport

  FR-RPW-06                Player timeline with markers: clicks, errors,          M
                           failed requests, custom events

  FR-RPW-07                Filterable session list (period, duration, country,    M
                           device, browser, URL, event, error,
                           user identifier, app version), with sorting and
                           pagination

  FR-RPW-08                Two-way correlation: event, funnel                     M
                           or error to the sessions concerned; session
                           to its events

  FR-RPW-09                Rendering of same-origin iframes, Shadow               S
                           DOM and canvas

  FR-RPW-10                Network and console in the player: requests            S
                           (method, URL without sensitive parameters, status,
                           duration) and logs; request bodies not recorded

  FR-RPW-11                Scheduled purge according to retention (30 days by     S
                           default for replay), deletion per session or
                           per user

SheepTrack, specification

  ID                       Requirement                                            Priority

  FR-RPW-12                Session export (compressed JSON, or video              C
                           via rrvideo)

  FR-RPW-13                Cross-origin iframes                                   C

  FR-RPW-14                Detection of frustration signals (rage clicks,         S
                           dead clicks, clicks on an area that causes an
                           error), with timeline markers and list
                           filters

  FR-RPW-15                Click and scroll depth heatmaps per                    S
                           page, computed from events and
                           displayed on a recent DOM snapshot taken from a
                           replay, without a headless browser

  FR-RPW-16                Session search by behavior: visited a                  S
                           URL, clicked an element, had an error, was
                           served a flag value

  FR-RPW-17                Timestamped notes and tags in the player, to           C
                           annotate a moment in a session

Mobile session replay: Android Kotlin first, other platforms
afterwards
Decision Q6. For v1, mobile is limited to a native Kotlin Android app, without a
framework. The FR-RPM (Capacitor) and FR-RPF (Flutter) requirements and the Flutter
SDK requirements FR-COL-14 to 17 stay in the document as planned extensions: they
reuse the same protocol and the same player as FR-RPK. The FR-RPK requirements
below make up v1.

Mobile replay in v1 covers Android in Kotlin, through screenshots. The planned
extensions are Capacitor (WebView, with the same engine as the web), Flutter (captures)
and iOS or React Native, each requiring its own SDK.

What the WebView covers. The whole HTML interface of the app is captured. Native
content is not: camera, system dialogs, keyboard, plugins with a native
interface. This is a working assumption (H1): the milestone 0 prototype must measure the overhead
and the fidelity of the engine in an Android and iOS WebView on an entry-level
device.

SheepTrack, specification

What native would cost. PostHog's approach captures the native view hierarchy and
renders it as a wireframe, or takes screenshots (PostHog). This implies one SDK per
platform (iOS, Android) plus React Native, with fixes at every OS
update. This work is not part of v1.

Flutter extension (replay). Flutter draws its widgets on its own canvas, not in
a DOM: rrweb does not apply. The Flutter SDK therefore records a series of
screenshots, with touches, navigation, logs and errors, and the player replays them
like a keyframe video. OpenReplay documents a Flutter SDK that records
the screen, touches, navigation, logs, crashes, performance and network
(OpenReplay), and PostHog lists Flutter among its mobile replay platforms
(PostHog). The cost lies in data volume (images, not JSON) and in performance
(on-device encoding): a dedicated budget is therefore required (FR-RPF-05) and measured from
milestone 0.

  ID                       Requirement                                           Priority

  FR-RPM-01                Capture of the WebView with the web replay engine,    M
                           on Android (WebView) and iOS (WKWebView),
                           with rendering of touch points

  FR-RPM-02                Device context per session: platform, OS version,     M
                           model, app version and build, network type,
                           orientation, language

  FR-RPM-03                Lifecycle segmentation: new session                   M
                           after a configurable inactivity (30 min by
                           default), resumption after the app is stopped

  FR-RPM-04                Persistent offline queue in the                       M
                           app storage, capped at 50 MB by default,
                           replayed on reconnection; purge of the
                           oldest chunks beyond that

  FR-RPM-05                Performance budget measured at milestone 0 on an      M
                           entry-level Android; initial targets of 5%
                           CPU on average and 150 ms startup, to be
                           confirmed

  FR-RPM-06                Masking identical to the web, plus programmatic       M
                           pause and resume ( replay.pause() ,
                           replay.resume() ) for sensitive screens

  FR-RPM-07                Data saving mode: replay sent                         S
                           only on Wi-Fi or on error;
                           sampling per app version

SheepTrack, specification

  ID                       Requirement                                            Priority

  FR-RPM-08                Reporting of WebView JS errors with the                S
                           device context

  FR-RPM-09                Native replay (view hierarchy as wireframe or          W
                           screenshots) for iOS, Android and React
                           Native

  FR-RPF-01                Screen capture as frames of the root widget            M
                           (RepaintBoundary), at an adaptive rate (1 to 2
                           frames per second during interaction, stopping on
                           inactivity), encoded as WebP or JPEG with
                           adjustable quality and scale

  FR-RPF-02                Masking by default applied to the image before         M
                           encoding: input fields, text marked as
                           sensitive and images; PtMask widget to mask
                           an area, PtNoCapture to exclude an entire
                           screen

  FR-RPF-03                Events replayed with the frames: touches               M
                           (position and type), navigation (screen name),
                           orientation, Dart logs and errors, on the same
                           timeline as the web replay

  FR-RPF-04                Frames sent in compressed chunks (at most 5 s or       M
                           1 MB), idempotent on (session, seq); offline queue
                           capped at 100 MB by default, with
                           purge of the oldest chunks

  FR-RPF-05                Performance budget measured at milestones J0 and J4    M
                           on an entry-level Android and an iPhone:
                           CPU, memory, dropped frames, battery; numeric
                           targets to be set by the prototype

  FR-RPF-06                Two-mode player (DOM and frames), with the             M
                           same timeline, the same playback speeds and the
                           same search

  FR-RPF-07                Data saving mode: send on Wi-Fi or on                  S
                           error, reduced quality on mobile network

  FR-RPF-08                Flutter errors: FlutterError.onError,                  S
                           PlatformDispatcher.onError and Dart zones, with
                           stack traces symbolicated from the symbol
                           files of each version

SheepTrack, specification

  ID                       Requirement                                           Priority

  FR-RPF-09                Wireframe mode (widget tree without images),          C
                           lighter, as an alternative to captures

Android Kotlin requirements. The numeric thresholds are set at the J0 prototype.

  ID                      Requirement                                            Priority

  FR-RPK-01               Android SDK in Kotlin, one-line initialization,        M
                          persistent offline queue, no framework
                          dependency

  FR-RPK-02               Device context (model, Android version,                M
                          network, application) and identity unified with the web

  FR-RPK-03               Replay by captures of the visible screen, WebP         M
                          or JPEG at an adaptive rate, sent in chunks
                          of 5 s or 1 MB

  FR-RPK-04               Masking before encoding: input fields and              M
                          marked views masked by default; API to
                          mask or exclude a view, including in Jetpack
                          Compose

  FR-RPK-05               Overhead measured in CPU, battery, memory and          M
                          data, under thresholds set at the prototype; sending
                          on Wi-Fi only as an option

  FR-RPK-06               Consent: native sheet, same categories and             M
                          same proof as the web, collection stopped without
                          valid consent

  FR-RPK-07               Flags: local evaluation and                            M
                          $feature_flag_called event, as on the web

  FR-RPK-08               Player: the player's frames mode reads these chunks    M

  FR-RPK-09               Errors: crashes and unhandled exceptions,              S
                          symbolication through the R8 mapping file

Product analytics
This foundation covers the core of the product need (events, funnels, retention, paths);
feature flags and advanced analytics each have their own section afterwards. The response times
of these views are set by NFR-05.

SheepTrack, specification

  ID                       Requirement                                           Priority

  FR-ANA-01                Event storage: name, timestamp,                       M
                           user identifier, session, JSON properties,
                           device, geolocation

  FR-ANA-02                Live event stream (latest                             M
                           events, refreshed continuously)

  FR-ANA-03                Trends: time series, comparison with the previous     M
                           period, breakdown by property

  FR-ANA-04                Ordered funnels of 2 to 10 steps, configurable        M
                           conversion window, drop-off rate per step,
                           link to the sessions of users who dropped off

  FR-ANA-05                Cohort retention (day or week), with the start        M
                           and return events of your choice

  FR-ANA-06                Simple paths: entry pages, exit pages, most           S
                           frequent sequences

  FR-ANA-07                Classic cookieless web analytics: page views,         S
                           unique visitors, sources (UTM, referrer), country,
                           devices, duration

  FR-ANA-08                User properties, segments and saved                   S
                           filters

  FR-ANA-09                Per-project dashboards, with saved and shareable      S
                           widgets

  FR-ANA-10                Conversion goals, threshold alerts (email,            C
                           webhook), weekly report

  FR-ANA-11                Read-only SQL queries on the data of a                C
                           project

Feature flags and experimentation
Feature flags turn a feature on or off without a redeploy, on web,
Ionic and Flutter; evaluation happens locally in the SDK, so that displaying a screen does not
depend on the network.

Local evaluation exposes the rules to clients: they must contain neither identifier lists
nor sensitive data (SEC-16), and flags that need either stay evaluated
on the server side.

SheepTrack, specification

  ID                     Requirement                                             Priority

  FR-FLG-01              Boolean flag with a key unique per project,             M
                         description, active or inactive state and environment
                         (prod, dev); toggle in the interface,
                         effective within a few seconds

  FR-FLG-02              Gradual rollout by percentage (0 to 100                 M
                         %), stable per user: the same identifier
                         always gets the same value (hash of the flag
                         key and the identifier)

  FR-FLG-03              Targeting by properties (user, device,                  M
                         platform, app version, country), by cohort and by
                         identifier list; combinable conditions (AND,
                         OR) evaluated in order

  FR-FLG-04              Local evaluation in the SDKs from the downloaded        M
                         rules, plus a server-side evaluation
                         endpoint; offline cache and declared default value
                         on failure

  FR-FLG-05              Web and mobile consistency: an anonymous then           M
                         identified identifier keeps its flag values after
                         identify (identity merge, FR-ADV-01)

  FR-FLG-06              Automatic $feature_flag_called event on                 S
                         the first evaluation of a flag in a session,
                         to filter analytics and replays by flag value

  FR-FLG-07              Multivariate flags (variants with weights) and a        S
                         JSON payload per variant, for remote
                         configuration

  FR-FLG-08              History of a flag's changes (who, when,                 S
                         value before and after) and rollback to a
                         previous version

  FR-FLG-09              Permissions: only owners and administrators             S
                         modify a flag in production; every
                         change goes into the audit log (SEC-11)

  FR-FLG-10              A/B experiments: a multivariate flag, a goal event      S
                         (or a funnel), a variant split and a duration;
                         result with confidence interval and
                         significance threshold

SheepTrack, specification

  ID                     Requirement                                             Priority

  FR-FLG-11              Stopping an experiment: choice of the winning           S
                         variant, flag switched and results frozen

  FR-FLG-12              Bayesian results (probability of being the best         S
                         variant) in addition to the frequentist method

  FR-FLG-13              Scheduled flags (activation and deactivation at a       C
                         date) and dependent flags (active only if
                         another one is)

Advanced analytics
Advanced analytics covers the analyses used for product steering; it is also the
part that may force a move from PostgreSQL to ClickHouse, a decision made by measuring
NFR-05 at gates G2 and G5. Read-only SQL queries stay in FR-ANA-
11.

  ID                      Requirement                                            Priority

  FR-ADV-01               Unified identity: merge of the anonymous and           M
                          identified identifiers of the same person across web,
                          Capacitor and Flutter after identify, with
                          documented merge rules

  FR-ADV-02               Dynamic cohorts (recomputed rules) and                 S
                          static cohorts (lists), usable in funnels, retention,
                          flags and session search

  FR-ADV-03               Advanced funnels: strict or loose order, optional      S
                          steps, breakdown by property, median
                          conversion time, period comparison

  FR-ADV-04               Correlation analysis: properties and events            S
                          associated with the success or abandonment of a funnel

  FR-ADV-05               User paths (flow diagram) with a chosen                S
                          start or end step, filters and
                          grouping of URLs by pattern

  FR-ADV-06               Lifecycle: new, returning, resurrected                 S
                          and dormant users, by day or by week

  FR-ADV-07               Stickiness: number of active days per user             S
                          over a period

SheepTrack, specification

  ID                      Requirement                                          Priority

  FR-ADV-08               Advanced trends: formulas across series (ratio,      S
                          sum, difference), aggregations on a numeric
                          property (sum, average, percentiles)

  FR-ADV-09               Attribution: first and last touch (UTM,              S
                          referrer), conversion by source and by campaign

  FR-ADV-10               Annotations on charts (deployments,                  C
                          campaigns), with date and text

  FR-ADV-11               Group analytics (account, company, team):            C
                          events attached to a group, trends and
                          retention at the group level

  FR-ADV-12               Anomaly detection on a trend, with                   C
                          alert (email, webhook)

  FR-ADV-13               Data export: export API, event webhooks,             C
                          scheduled export to S3

  FR-ADV-14               Batch import of historical events (JSON,             C
                          CSV) via the ingestion API, with their original
                          timestamp

Debugging: errors, network, performance
Every error must lead to the session that produced it; network, console and Web
Vitals enrich the player timeline.

  ID                      Requirement                                          Priority

  FR-DBG-01               Capture of JS errors ( window.onerror ,              M
                           unhandledrejection ) with stack trace, URL and
                          linked session

  FR-DBG-02               Grouping by fingerprint into issues:                 S
                          counter, first and last
                          occurrence, affected versions, resolved or
                          ignored status

  FR-DBG-03               Source map upload per version via a CLI, and         S
                          deobfuscation of stack traces

SheepTrack, specification

  ID                      Requirement                                              Priority

  FR-DBG-04               fetch and XHR requests: method, normalized URL,          S
                          status, duration; failures become
                          timeline markers

  FR-DBG-05               Console logs (level, truncated message) in the           S
                          timeline

  FR-DBG-06               Web Vitals (LCP, INP, CLS) per page and per version      S

  FR-DBG-07               Errors from native Capacitor plugins reported via        C
                          the context plugin

Interface and reports
The interface is a single dashboard, project by project, that reuses the Neo-Basque Tech
design system (light and dark) already used on the operator's platform; the next section sets
the visual language and motion.

  ID                  Requirement                                              Priority

  FR-UI-01            Persistent project selector; Overview,                   M
                      Sessions, Events, Funnels, Retention,
                      Paths, Cohorts, Heatmaps, Feature flags,
                      Experiments, Consent, Errors, Dashboards
                      and Settings views (project, keys, team, retention)

  FR-UI-02            Neo-Basque Tech theme: Summit Green (#004D40)            M
                      as the primary color in light mode, its lightened
                      variant in dark mode, Chili Red
                      (#FC4F47) for errors and destructive
                      actions; Inter or DM Sans for the interface,
                      JetBrains Mono reserved for code and badges

  FR-UI-03            Global filters (period, environment, app                 M
                      version) kept in the URL, so that an exact link
                      can be shared

  FR-UI-04            Interface in French and English                          M

  FR-UI-05            Readable on mobile for viewing; WCAG AA                  M
                      contrast; player usable with the keyboard

  FR-UI-06            Command palette (Ctrl+K) to switch                       S
                      project and view

SheepTrack, specification

  ID                  Requirement                                            Priority

  FR-UI-07            CSV export of tables                                   C

  FR-UI-08            Flag toggle with confirmation in                       M
                      production; flag list filterable by state,
                      environment and last modification date

  FR-UI-09            Consent banner editor with live preview:               M
                      categories, texts per language, colors,
                      display regions, published version

  FR-UI-10            Organization selector for users who                    S
                      belong to several organizations; Organization page
                      (members, usage, plan, SSO)

Design and motion
The interface aims for a clean, uncluttered look in the spirit of Apple, dressed in the
SheepTrack theme: content comes before decoration, animations serve to inform, and every
load has an animated state designed to feel short.

Principles.

     Clarity and deference. The interface helps users understand and manipulate data without
     ever competing with it; these are the principles of clarity, deference and
     depth from the iOS 7 guidelines (UX Collective).
     Purposeful motion. Apple's guidelines call for adding motion with a
     purpose, making it optional, preferring brief and precise animations, and avoiding
     motion on frequent interactions (Apple HIG).
     Measured glass. Liquid Glass-style translucency (Create with Swift) applies to
     navigation layers (sidebar, toolbar, sheets), never behind data
     text: critics see a readability risk in it (Prototypr).
     SheepTrack identity. Colors and typography come from the Neo-Basque
     Tech design system; we take neither the font nor the icons from Apple.

Theme. The values already decided come from the existing design system; those marked "to
be defined" are derived from this palette at milestone J1.

  Token                           Light                 Dark                     Usage

  Background                      Iraty Mist, 210       Rock Slate, 200          Page background
                                  20% 98%               18% 16%

SheepTrack, specification

  Token                          Light                   Dark                   Usage

  Text                           Rock Slate,             to be defined (AA      Main text
                                 200 18% 20%             contrast on the
                                                         dark background)

  Primary                        Summit Green,           Lightened Summit       Primary actions,
                                 #004D40 ( 162           Green, 162 65%         active toggles, main
                                 100% 15% )              42%                    curve

  Destructive                    Chili Red,              to be confirmed,       Errors, deletion
                                 #FC4F47                 contrast verified

  Elevated surface               to be defined           to be defined          Cards, sheets,
                                                                                popovers

  Separators                     to be defined, thin     to be defined          Tables, cards
                                 lines with low
                                 contrast

  Secondary text                 to be defined           to be defined          Captions,
                                                                                metadata

  Success,                       to be defined           to be defined          Flag states, alerts
  warning,
  information

  Chart                          to be derived from      to be derived from     Multiple series,
  ramp                           the primary             the primary            contrast of at least 3:1

Shapes, typography and layout. The values are starting points to be refined
in the mockups.

  Element                                    Rule

  Typography                                 Inter or DM Sans for the interface; JetBrains Mono
                                             reserved for code and badges; tabular figures
                                             ( font-variant-numeric: tabular-
                                             nums ) in tables and counters; scale
                                             of 12, 13, 15, 17, 22, 28 and 34 px

  Grid and spacing                           4 px base, 8 px rhythm; generous margins;
                                             a single main content column

SheepTrack, specification

  Element                            Rule

  Shapes                             Radii of 8 px (controls), 12 px (cards) and 20 px
                                     (sheets), concentric with their container;
                                     continuous corners (squircle) when the browser
                                     supports them

  Depth                              Three levels: flat (page), card (soft shadow and
                                     thin border), floating (sheet, popover, background
                                     blur)

  Sidebar and toolbar                Translucent material (background blur and tint)
                                     with an opaque fallback; the toolbar holds the
                                     project selector, the period and the search

  Icons                              Thin-stroke library under a permissive license
                                     (Lucide or Phosphor), 1.5 px stroke; neither SF Symbols
                                     nor SF Pro

  Data                               Airy tables without heavy gridlines, thin-line
                                     charts, one accent color per view

  Pointer targets                    44 px minimum on touch screens, 32 px with a
                                     pointer

Motion tokens. Starting values, to be refined by the prototype.

SheepTrack, specification

  Token                          Value                                Usage

  Instant                        100 ms                               Button press, hover

  Fast                           150 ms                               Fade-ins, markers,
                                                                      tooltips

  Standard                       250 ms                               View transitions, banner, toasts

  Slow                           400 ms at most                       Sheets, drawing of a curve on its
                                                                      first appearance

  Signature                      900 ms at most                       Logo drawing at launch, once
                                                                      per session

  Standard                       cubic-bezier(0.2, 0, 0, 1)           Entrances and exits, soft
  curve                                                               deceleration

  Spring                         stiffness 300, damping 30            Toggles and drag and drop

  Reduced                        120 ms fade or instant change        When reduced motion
  motion                                                              is active

Animations per component. No motion on very frequent gestures: scrolling,
row hover, player speed changes.

  Element                                   Motion

  Flag toggle                               The thumb slides with the spring, the tint changes to
                                            Summit Green; a change in production first opens
                                            a confirmation sheet

  Navigation between views                  8 px fade and slide in 250 ms; the sidebar
                                            and the toolbar stay fixed

  Session list                              Staggered arrival (20 ms offset, 8 rows at
                                            most), then no animation while scrolling

  Live event stream                         New row sliding in from the top in 150 ms
                                            with a highlight that fades out in 1.2 s; beyond
                                            5 insertions per second or if the tab is
                                            hidden, rows are added without animation

  Charts                                    Curve drawn in 400 ms on first appearance
                                            only; period change by
                                            250 ms interpolation; tooltip fading in over 100
                                            ms

SheepTrack, specification

  Element                        Motion

  Counters                       Animated count-up in 400 ms on first
                                 appearance, with tabular figures

  Replay player                  No decorative effect; the playhead follows the
                                 pointer with no latency; markers fade in over 150
                                 ms

  Consent banner                 Enters from the bottom (16 px and fade, 250 ms), exits in
                                 150 ms; no layout shift

  Buttons                        Press at 0.98 scale in 100 ms; visible focus
                                 ring

  Sheets and modals              Slide up in 400 ms at most, backdrop
                                 dimmed in 150 ms

  Toasts                         Enter in 250 ms, disappear after 4 s, pause on
                                 hover

  Errors                         No shake: Chili Red border and
                                 message fading in over 150 ms

Animated loading. Two thresholds apply: nothing appears before 150 ms, and a
displayed skeleton stays at least 300 ms to avoid flickering.

  Situation                                       Motion design

  App launch                                      If loading exceeds 400 ms: brand screen with
                                                  animated logo drawing (900 ms at
                                                  most) on the theme background, then a fade into
                                                  the app in 250 ms; only once per session

  List or table                                   Skeleton of the final structure with a
                                                  slow shimmer (1.6 s), replaced by a fade of
                                                  150 ms; with reduced motion, a muted
                                                  static skeleton

  Chart being computed                            Frame and axes visible immediately, thin
                                                  progress bar at the top of the card,
                                                  curve drawn as the data arrives

  Replay player                                   Preview image and determinate progress ring
                                                  (chunks loaded out of total);
                                                  discreet ring in the center if a chunk is
                                                  missing, never a full-screen spinner

SheepTrack, specification

  Situation                                       Motion design

  Long operations (export, source map             Determinate progress bar when the size is
  upload, organization deletion)                  known, estimated time remaining, final toast,
                                                  cancellation possible

  Short actions (toggle, save)                    Optimistic interface with a discreet
                                                  intermediate state (opacity 0.7); animated
                                                  rollback and message on failure

  Empty state                                     Light SVG illustration and one primary
                                                  action; 250 ms entrance, only once

  Offline or network error                        Discreet banner at the top with a Retry
                                                  button; skeleton frozen

Implementation and accessibility.

     Animate only transform and opacity , aim for 60 frames per second, and never
     shift the layout.
     Use the browser's native APIs (CSS, Web Animations, View Transitions) rather than
     an animation library; Lottie is excluded for its weight, the animated logo is an
     SVG path.
     Respect prefers-reduced-motion , prefers-color-scheme and, where it exists,
      prefers-reduced-transparency ; "Reduce animations" and "Reduce
     transparency" settings in the interface take precedence over the system's.
     WCAG AA contrast, 2 px focus ring, full keyboard navigation.

Design deliverables.

     Token file (CSS variables) for light and dark.
     Documented component kit: button, toggle, segmented control, sidebar,
     toolbar, table, chart card, player, consent banner, toast,
     sheet, command palette, skeleton, empty state.
     Mockups of the key screens: Sessions and player, Funnels, Feature flags, Consent,
     Organization.
     Motion guide: tokens, examples and "reduced motion" cases.

Non-functional requirements
The criterion that got PostHog and OpenReplay ruled out, heaviness, becomes a measured
goal of frugality: few containers and PostgreSQL alone, with no RAM cap since
The operator does not impose one. All the targets below are proposals, to be

SheepTrack, specification

confirmed by the prototype (milestone 0) and the MVP (milestone 1).

  ID             Requirement            Target                        Measurement

  NFR-           Footprint              2 containers (application     docker stats at milestone 0
  01                                    with dashboard, database)
                                        plus the existing object
                                        storage; frugality targeted
                                        with no RAM cap
                                        (the operator does not limit
                                        it), with PostgreSQL
                                        alone; moving to
                                        ClickHouse remains allowed

  NFR-           Reference volume       100,000 events and 5,000      Load test
  02                                    replay sessions per
                                        day, all projects
                                        combined, without
                                        degradation

  NFR-           Ingestion latency      202 response in under         k6
  03                                    200 ms (p95)

  NFR-           Freshness              Events visible in             End-to-end test
  04                                    under 10 s; replay
                                        visible in under 60 s
                                        after the end of a chunk

  NFR-           Analytics queries      Funnels, retention and        Milestone 1 benchmark
  05                                    trends over 30 days in
                                        under 2 s (p95) at the
                                        reference volume

  NFR-           SDK weight             Core of 11.5 KB gzip at most  CI, failure when
  06                                    ; replay module and consent   exceeded
                                        banner loaded
                                        separately, weights measured
                                        and published

  NFR-           Impact on the page     INP and LCP degradation       Lighthouse
  07                                    of 2% at most on a
                                        test page

  NFR-           Fault tolerance        Backend unavailable           Outage test
  08                                    for 1 h: under 0.1
                                        % of events lost
                                        thanks to the SDK queue

SheepTrack, specification

  ID             Requirement            Target                         Measurement

  NFR-           Replay storage         Median compressed size        Sample of 100 sessions
  09                                    per session measured at
                                        milestone 0; disk budget and
                                        purge per project

  NFR-           Backup                 Postgres daily,                Restore tested every
  10                                    S3 blobs backed up;            quarter
                                        RPO of 24 h, RTO of 2 h

  NFR-           Compatibility          Versioned API ( /v1 );         Contract tests
  11                                    SDK compatible across two
                                        minor versions

  NFR-           Observability          JSON logs, Prometheus          Test alert
  12                                    metrics ( /metrics ),
                                         /healthz and /readyz ,
                                        monitoring by Uptime
                                        Kuma

  NFR-           Portability            Multi-architecture images      CI build
  13                                    (amd64, arm64), no
                                        cloud dependency

  NFR-           Dependency licenses    Permissive (MIT, Apache-       CI scan
  14                                    2.0, BSD)

  NFR-           Feature flags          Local evaluation in under      Benchmark and end-to-end
  15                                    5 ms; evaluation endpoint      test
                                        in under 100 ms (p95);
                                        flag change propagated
                                        in under
                                        30 s

  NFR-           Flutter SDK weight     Published app size             Measured on a release build
  16                                    overhead (KB, release build);  in CI
                                        no heavy
                                        native dependency

  NFR-           Flutter replay         Median size per minute         Sample of 100 sessions
  17             storage                of session measured at         on 2 devices
                                        milestone 0; disk budget and
                                        purge per project

SheepTrack, specification

  ID             Requirement               Target                       Measurement

  NFR-           Consent banner            Weight measured and          Lighthouse and CI measurement
  18                                       published, module loaded
                                           separately; no layout
                                           shift caused by the
                                           banner; displayed in
                                           under 300 ms after the
                                           SDK has loaded

  NFR-           Isolation and fairness    Zero leaks between           Load test with two
  19             between organizations     organizations; an            organizations
                                           organization that exceeds
                                           its limit receives 429s
                                           without the ingestion
                                           latency of the others
                                           moving by more than 10%

  NFR-           Metering                  Usage counters accurate      Automatic daily
  20                                       to within 1% of the          reconciliation
                                           stored data

  NFR-           Interface smoothness      60 frames per second         Browser performance profile
  21                                       during animations on a       and Lighthouse
                                           standard laptop; only
                                           transform and opacity
                                           animated; skeleton after
                                           150 ms and displayed for
                                           at least 300 ms; no layout
                                           shift caused by an
                                           animation

Privacy, security and compliance
Replay records what users see: protecting personal data
is a design requirement, verified by automated tests, not an
option.

  ID                Requirement                                         Priority

  SEC-01            Cookieless collection by default; non-tracking      M
                    anonymous identifier; explicit consent
                    for identification and replay

SheepTrack, specification

  ID                Requirement                                              Priority

  SEC-02            Masking by default on the client; automated test         M
                    that scans recorded chunks for
                    sensitive values (password, email, card)

  SEC-03            No request or response body or authentication            M
                    header recorded; sensitive URL
                    parameters removed (configurable list)

  SEC-04            IP address used for geolocation then                     M
                    deleted or truncated, depending on the project

  SEC-05            Right of access and erasure by user                      M
                    identifier (API and interface), including S3 blobs

  SEC-06            Retention limited per project, with automatic            M
                    purge of events and replay

  SEC-07            Player run in a sandboxed iframe, without                M
                    scripts, with a strict CSP, so that the recorded
                    content cannot execute (stored XSS)

  SEC-08            Public ingestion keys, write-only, with origin           M
                    validation and rate limiting per key
                    and per IP

  SEC-09            Passwords with argon2id, sessions in httpOnly and        M
                    SameSite cookies, CSRF protection, login attempt
                    limiting

  SEC-10            TLS in transit via Traefik; encryption at rest of        S
                    object storage (SSE with RustFS's local KMS)
                    and of the disk

  SEC-11            Audit log of administration actions                      S
                    (key creation, deletion, export)

  SEC-12            Containers without a Docker socket mount,                M
                    run as a non-root user on an internal network; secrets
                    in Dokploy variables, never
                    in the repository

  SEC-13            Semgrep and dependency audit in CI; images               S
                    pinned by digest

  SEC-14            Template privacy policy and GDPR                         C
                    record of processing provided with the tool

SheepTrack, specification

  ID                Requirement                                               Priority

  SEC-15            Flutter replay: masking of input fields                   M
                    and images by default before encoding; PtMask
                    for sensitive areas, PtNoCapture for
                    entire screens (payment, identity); automated test
                    on reference captures

  SEC-16            Flag rules downloaded by the SDKs without identifier      M
                    lists or sensitive properties; flags that
                    need them are evaluated on the server side

  SEC-17            Heatmaps and frustration signals computed without         S
                    storing page content; the displayed DOM snapshot
                    is masked like the replay

  SEC-18            Consent verified on the server side (FR-CMP-08);          M
                    append-only proof of consent, with
                    server timestamp

  SEC-19            Row-Level Security and cross-organization leak test       M
                    in CI; no read query
                    without an organization context (FR-ORG-03)

  SEC-20            SSO secrets encrypted at rest; support access             S
                    time-limited and logged (FR-ORG-13)

  SEC-21            Before any SaaS launch: standard data processing          S
                    agreement, list of subprocessors and
                    record of processing activities

Technical architecture
A NestJS monolith receives ingestion and serves the API and the dashboard; PostgreSQL holds
the events and the indexes, S3 holds the replay chunks. That makes two containers plus
the existing object storage, against about twenty services for the PostHog template and
17 microservices plus six components (Postgres, ClickHouse, Valkey, MinIO, Kafka, Nginx)
for OpenReplay.

SheepTrack, specification

architecture · 2 containers and an object storage

SDK and dashboard traffic comes in through Traefik; the application writes events to the
database and replay chunks to S3, and these are the only two stores to
back up.

Technical choices and rejected alternatives.

  Choice                                  Rejected alternative       Reason

  NestJS monolith (ingestion,             Microservices, like the    A single operator and a
  API, jobs modules)                      17 services of OpenReplay  target of 2 GB of RAM; splitting
                                                                     by module
                                                                     remains possible later

  PostgreSQL alone in v1, behind          ClickHouse from the start  ClickHouse adds a
  an EventStore interface                                            service and memory to
                                                                     monitor; the switch is
                                                                     planned if NFR-05 is not
                                                                     met at the reference
                                                                     volume, which becomes
                                                                     plausible with advanced
                                                                     analytics

SheepTrack, specification

  Choice                            Rejected alternative           Reason

  Replay chunks in S3,              Replay in Postgres or          Sessions weigh several MB and
  index in the database             in Kafka                       Kafka limits message size
                                                                   (Tinybird);
                                                                   PostHog also stores its
                                                                   snapshots in object
                                                                   storage (doc)

  Batched inserts into the database Kafka or Redis as a            One service fewer and
  before the 202 response, no       buffer                         no loss on
  external queue                                                   receipt; if NFR-03 is
                                                                   not met, in-memory
                                                                   buffer with a risk of
                                                                   loss to document

  Pinned rrweb fork                 Rewriting the DOM recorder     DOM serialization
                                                                   is a project of
                                                                   several months for an
                                                                   equivalent result
                                                                   (unsourced estimate)

  Prisma for CRUD, raw SQL          Everything in an ORM           Funnels and retention
  for analytics                                                    require controlled, tested
                                                                   SQL

  Angular dashboard, player in      React or Next.js               Consistency with the usual
  a sandboxed iframe                                               stack; the sandbox is
                                                                   a security requirement
                                                                   (SEC-07)

  Flutter replay by screen          Wireframe built from           Screenshots give a faithful
  captures, stored as                the widget tree                rendering without rebuilding a
  S3 chunks of frames type                                         rendering engine; the
                                                                   wireframe remains a
                                                                   lightweight option (FR-RPF-
                                                                   09)

  Local flag evaluation             Server-side-only evaluation    No network dependency at
  in the SDK, rules served by                                      startup and zero latency;
                                                                   sensitive
  /i/v1/flags/definitions                                          cases stay evaluated
                                                                   on the server side (SEC-16)

SheepTrack, specification

  Choice                                    Rejected alternative            Reason

  Heatmaps computed from                    Headless browser to             One less service to run; the
  events, displayed on                      capture pages                   snapshot comes from an
  a DOM snapshot taken                                                      already masked
  from a replay                                                             replay (SEC-17)

  organization_id everywhere and            Application-level filtering     A query mistake can no longer
  PostgreSQL Row-Level Security             alone                           leak data between
                                                                            organizations; cost: an
                                                                            organization context
                                                                            to set on
                                                                            every query
                                                                            (FR-ORG-03)

  Consent banner                            Integrate a third-party         A single script, the proof in
  in the SDK                                consent platform                the same database,
                                                                            enforcement on the server side;
                                                                            cost: maintaining the texts
                                                                            and rules ourselves

Data model
The model fits in fewer than thirty Postgres tables, all attached to an organization:
events are partitioned by month, so retention is done by dropping a partition, and replay
chunks live in S3, indexed in the database.

  Table                          Key columns                             Notes

  organizations                  id, name                                Root of projects and
                                                                         members; holds the plan, status
                                                                         and settings (plan_id,
                                                                         status, settings)

  users                          id, email, password_hash,               Password hashed with argon2id
                                 totp_secret

  memberships                    user_id, organization_id, role          Role per organization,
                                                                         per-project override possible
                                                                         (priority S)

SheepTrack, specification

  Table                          Key columns                            Notes

  projects                       id, organization_id, name,             One row per site or app
                                 public_key, allowed_origins,
                                 timezone, replay_sample_rate,
                                 retention_events_days,
                                 retention_replay_days

  api_keys                       id, project_id, key_hash, scopes,      Private keys; only the
                                 last_used_at                           hash is stored

  persons                        project_id, distinct_id, traits        Profile per user
                                 (jsonb), first_seen, last_seen         identifier

  events                         id (UUIDv7), project_id, ts, name,     Monthly partitions; indexes
                                 distinct_id, session_id, props         on (project_id, ts),
                                 (jsonb), environment                   (project_id, name, ts) and
                                                                        (project_id, distinct_id, ts)

  sessions                       id, project_id, distinct_id,           Populated at ingestion; serves
                                 started_at, ended_at,                  the session list
                                 duration_ms, entry_url, platform,
                                 os, app_version, country,
                                 error_count, has_replay, bytes

  replay_chunks                  session_id, seq, kind (dom or          Unique on (session_id, seq)
                                 frames), s3_key, bytes, first_ts,      for idempotence
                                 last_ts, sha256

  issues                         id, project_id, fingerprint, title,    Grouped errors; occurrences
                                 status, first_seen, last_seen, count   are
                                                                        $error events

  sourcemaps                     project_id, release, file, s3_key      Files stored in S3

  dashboards                     id, project_id, name, widgets          Widgets saved per
                                 (jsonb)                                project

  audit_log                      id, organization_id, actor, action,    Administration actions
                                 target, ts

  feature_flags                  id, project_id, key, environment,      Unique on (project_id, key,
                                 name, description, active, filters     environment); version
                                 (jsonb), rollout_percent, variants     incremented on every
                                 (jsonb), payloads (jsonb), version,    change
                                 updated_by, updated_at

SheepTrack, specification

  Table                          Key columns                            Notes

  feature_flag_history           id, flag_id, version, changed_by,      Feeds the history and
                                 changed_at, before (jsonb), after      rollback
                                 (jsonb)

  experiments                    id, project_id, flag_id, name, goal    Results recomputed on
                                 (jsonb), status, started_at,           demand, frozen when stopped
                                 ended_at, results (jsonb)

  cohorts                        id, project_id, name, kind (dynamic    Used by flags, funnels,
                                 or static), definition (jsonb),        retention and session
                                 last_computed_at                       search

  cohort_members                 cohort_id, distinct_id                 Materialized members of a
                                                                        cohort

  identity_links                 project_id, anonymous_id,              Merges anonymous and
                                 distinct_id, linked_at                 identified identities across
                                                                        platforms (FR-ADV-01)

  heatmap_aggregates             project_id, url_pattern, day, kind     Daily aggregates, never raw
                                 (click or scroll), x, y, count         events

  annotations                    id, project_id, ts, text, created_by   Markers on charts
                                                                        (priority C)

  plans                          id, name, limits (jsonb), features     Attached to organizations
                                 (jsonb)                                in multi mode

  org_usage                      organization_id, period, metric,       Usage counters:
                                 value                                  events, replay sessions,
                                                                        replay GB,
                                                                        flag evaluations

  invitations                    id, organization_id, email, role,      Single-use token, stored
                                 token_hash, expires_at,                as a hash
                                 accepted_at

  org_domains                    organization_id, domain,               Verified domains for SSO
                                 verified_at, sso_enforced              and custom collection

  sso_connections                organization_id, issuer, client_id,    Secret encrypted at rest
                                 client_secret_enc, enabled

  consent_configs                project_id, version, categories        One row per published version;
                                 (jsonb), texts (jsonb), settings       the history proves which text
                                 (jsonb), published_at                  was displayed

SheepTrack, specification

  Table                          Key columns                          Notes

  consent_logs                   id, project_id, consent_id, ts,      Proof of consent, append-only;
                                 policy_version, choices (jsonb),     retention period per project
                                 country, source

Replay blob lifecycle.

     Write. A chunk gets the S3 key
      p/{project_id}/s/{session_id}/{seq}.json.gz , then a replay_chunks row. A chunk
     already present (same session, same seq ) is ignored.
     Purge. A daily task deletes the chunks beyond the project's retention, then their
     rows; events go away by dropping a partition.
     GDPR erasure. Deletion of the events, sessions and chunks of a user
     identifier, then a daily reconciliation (blobs without a row, rows without a
     blob).

Ingestion and administration API
Ingestion is public but write-only (project key, verified origin, rate limited); administration
goes through a session cookie or a private key.

  Method and path                                             Authentication      Role

   POST /i/v1/events                                          Public key and      Batch of JSON
                                                              origin              events (gzip);
                                                                                  responds 202

   POST /i/v1/replay/{session_id}/chunks                      Public key and      One compressed
                                                              origin              DOM replay
                                                                                  chunk, with
                                                                                  the X-Seq header;
                                                                                  idempotent on
                                                                                  (session, seq)

   POST /i/v1/replay/{session_id}/frames                      Public key and      One compressed
                                                              origin              chunk of Flutter
                                                                                  replay frames,
                                                                                  with
                                                                                   X-Seq ;
                                                                                  idempotent on
                                                                                  (session, seq)

SheepTrack, specification

  Method and path                            Authentication     Role

   GET /i/v1/config                          Public key         Remote
                                                                configuration:
                                                                sampling,
                                                                masking
                                                                rules, replay
                                                                enabled

   POST /i/v1/flags                          Public key and     Evaluates the flags
                                             origin             for an identifier and
                                                                its properties
                                                                ; returns values,
                                                                variants and
                                                                payloads

   GET /i/v1/flags/definitions               Public key and     Flag rules
                                             origin             for local evaluation,
                                                                without identifier
                                                                lists or sensitive
                                                                properties

   POST /api/v1/sourcemaps                   Private key        Upload of source
                                                                maps and
                                                                Flutter symbol
                                                                files
                                                                per release, via
                                                                the CLI

   GET /api/v1/projects                      Session or         List and manage
                                             private key        projects

   GET /api/v1/projects/{id}/events          Session or         Event
                                             private key        queries:
                                                                filters, trends,
                                                                breakdowns

   GET /api/v1/projects/{id}/funnels and     Session or         Analysis
   /retention                                private key        computations

   GET /api/v1/projects/{id}/paths ,         Session or         Advanced
   /lifecycle , /stickiness , /correlation   private key        analyses

   GET /api/v1/projects/{id}/sessions        Session or         Filterable list of
                                             private key        sessions

SheepTrack, specification

  Method and path                                 Authentication           Role

   GET /api/v1/sessions/{id}/replay               Session or               Replay chunks
                                                  private key              (DOM or frames),
                                                                           via signed URLs or
                                                                           a stream relayed
                                                                           by the API

   GET /api/v1/projects/{id}/issues               Session or               Grouped
                                                  private key              errors

   GET /api/v1/projects/{id}/heatmaps             Session or               Click and
                                                  private key              scroll aggregates
                                                                           per page or screen

   GET /api/v1/projects/{id}/live                 Session or               SSE stream of the
                                                  private key              latest
                                                                           events

   GET , POST , PATCH                             Session                  Flag management,
  /api/v1/projects/{id}/flags                     (administrator           history and
                                                  for                      rollback
                                                  production)

   GET , POST                                     Session or               Experiments and
  /api/v1/projects/{id}/experiments               private key              results

   GET , POST /api/v1/projects/{id}/cohorts       Session or               Dynamic and
                                                  private key              static
                                                                           cohorts

   DELETE                                         Session                  Full GDPR
  /api/v1/projects/{id}/persons/{distinct_id}     (administrator)          erasure

Organization and consent. The banner configuration is also served by GET
/i/v1/config .

  Method and path                          Authentication           Role

   POST /i/v1/consent                      Public key and           Records a consent
                                           origin                   choice:
                                                                    consent
                                                                    ID,
                                                                    version, choices
                                                                    per category

SheepTrack, specification

  Method and path                        Authentication          Role

   GET , PUT                             Session                 Banner configuration
  /api/v1/projects/{id}/consent          (administrator)         (categories,
                                                                 texts, regions) and
                                                                 publishing a
                                                                 version

   GET                                   Session                 Consent
  /api/v1/projects/{id}/consent/logs     (administrator)         log,
                                                                 exportable

   GET , POST /api/v1/organizations      Session                 List and create
                                                                 organizations (multi
                                                                 mode)

   GET , PATCH                           Session                 Settings, plan and
  /api/v1/organizations/{id}             (owner,                 status
                                         administrator)

   GET , POST , DELETE                   Session                 Members and
  /api/v1/organizations/{id}/members     (administrator)         invitations
  and /invitations

   GET                                   Session or private key  Usage counters and
  /api/v1/organizations/{id}/usage                               limits

   GET                                   Session                 Audit log
  /api/v1/organizations/{id}/audit       (administrator)

   GET , PUT                             Session                 SSO connection and
  /api/v1/organizations/{id}/sso         (owner)                 verified domains

   POST                                  Session                 Full export and
  /api/v1/organizations/{id}/export and  (owner)                 deletion
   DELETE /api/v1/organizations/{id}

Example event batch.

SheepTrack, specification

   {
       "api_key": "pk_live_xxx",
       "batch": [
         {
           "id": "0192f1c2-7b1e-7c3a-9a55-3f1d2c0e8b11",
               "event": "$pageview",
               "ts": "2026-10-20T10:12:03.120Z",
               "distinct_id": "anon_9f3c1a",
         "session_id": "ses_41d7e0",
         "props": { "url": "/menu", "platform": "android", "app_version":
   "1.4.2" }
           }
       ]
   }

Limits and response codes. Defaults, configurable: event batch of at most 1 MB, replay
chunk of at most 2 MB, 100 requests per second per key. The responses are 202 (accepted),
400 (invalid), 401 or 403 (key or origin rejected), 413 (too large) and 429 (rate limit
exceeded, with Retry-After ). The SDK retries with increasing delays on 429 and 5xx, and
never on other 4xx.

Deployment and operations
A single Dokploy compose file deploys the application and its database; object storage is
the operator's own, with a dedicated bucket and credentials.

  Topic                          Decision

  Services                       app (NestJS API, Angular dashboard served as
                                 static files) and db (PostgreSQL); external S3 (RustFS)

  Domain                         analytics.example.com, TLS by Traefik; CORS limited
                                 to the projects' origins

  Object storage                 Dedicated bucket, credentials limited to that bucket,
                                 server-side encryption enabled

  Health                         /healthz (process) and /readyz (database and S3)

  Backups                        Daily pg_dump to S3, kept 14 days; restore test
                                 every quarter

SheepTrack, specification

  Topic                          Decision

  Updates                        Image tagged with semver; Prisma migrations at
                                 startup, with a lock; additive
                                 migrations only, so the previous image
                                 can be restored

  Monitoring                     Uptime Kuma on /readyz; metrics on /metrics;
                                 alert on disk space of the Postgres volume and of
                                 the bucket

  CI/CD                          GitHub Actions: lint, tests, Semgrep, multi-
                                 architecture build, publishing to GHCR, Dokploy
                                 deployment via webhook

  Environments                   Staging on a Dokploy subdomain, to test
                                 the SDKs before release

  Visitor IP                     X-Forwarded-For read only from trusted proxies
                                 (Traefik)

Environment variables.

  Variable                                                       Role

   DATABASE_URL                                                  PostgreSQL connection

   S3_ENDPOINT , S3_BUCKET , S3_ACCESS_KEY ,                     Object storage
   S3_SECRET_KEY

   JWT_SECRET , ENCRYPTION_KEY                                   Sessions and encryption of secrets
                                                                 (TOTP)

   PUBLIC_URL                                                    Public URL of the instance

   TRUST_PROXY                                                   List of trusted proxies for the client
                                                                 IP

   GEOIP_DB_PATH                                                 Local GeoIP database (provider to be chosen)

   OIDC_ISSUER , OIDC_CLIENT_ID ,                                SSO (priority S)
   OIDC_CLIENT_SECRET

  TENANCY_MODE                                                   single or multi (FR-ORG-02)

  SIGNUP_ENABLED                                                 Open sign-up, in multi mode only

  SMTP_URL                                                       Outgoing email (invitations, verification)

SheepTrack, specification

  Variable                                                   Role

  CONSENT_LOG_RETENTION_DAYS                                 Default retention period of the
                                                             consent log

Tests and acceptance criteria
A mandatory (M) requirement is done when its test exists in CI, passes, and its
measurement is recorded; the table sets out the tests that matter most.

  Area                           Test                                 Acceptance criterion

  Project isolation              Two projects, crossed keys, all      No leak; test run in
                                 read endpoints                       CI (FR-PRJ-03)

  Ingestion                      k6 load test at 10 times the         202 in under 200 ms (p95),
                                 reference volume                     no loss, no duplicate,
                                                                      idempotence verified (NFR-02,
                                                                      NFR-03)

  Web replay                     Corpus of 10 pages: Astro,           Visually identical rendering;
  fidelity                       Angular, SPA, iframe, Shadow         differences documented (FR-RPW)
                                 DOM, fonts, canvas

  Masking                        Pages with password, email and       No sensitive value in
                                 card fields; scan of the            the blobs (SEC-02)
                                 recorded chunks

  Mobile                         Kotlin prototype on an entry-level   Overhead within FR-RPM-
                                 Android, 30 minutes                  05; readable replay; offline queue
                                 of session                           replayed after a switch to
                                                                      airplane mode

  Funnels and retention          Synthetic dataset with results       Identical results (FR-ANA-
                                 computed by hand                     04, FR-ANA-05)

  GDPR                           Deletion of a user                   No event, session, S3 chunk
                                 identifier                           or profile left after the
                                                                      task (SEC-05)

  Security                       Semgrep, dependency audit,           No critical alert; injected
                                 stored XSS test                      script not executed (SEC-07,
                                 in the player                        SEC-13)

  View                           Reference volume over 30 days        p95 below 2 s (NFR-05)
  performance

SheepTrack, specification

  Area                           Test                                  Acceptance criterion

  Backup                         Full restore on a                     24 h RPO and 2 h RTO
                                 blank environment                     met (NFR-10)

  SDK size                       Measured on every build               Budget respected, otherwise CI
                                                                       fails (NFR-06)

  Flutter replay                 Entry-level Android test app,         Overhead within FR-RPF-05
                                 30 minutes                            ; readable replay; masked areas
                                 of session                            never visible in the frames;
                                                                       offline queue replayed

  Feature flags                  Reference rule sets                   Identical results;
                                 evaluated by the server and by        percentage rollout stable per
                                 each SDK (web, Capacitor,             identifier and matching the target
                                 Flutter)                              over 100,000
                                                                       identifiers (tolerance to be set)

  Experiments                    Synthetic dataset                     Statistical result matching
                                 with a known effect                   the reference computation (FR-
                                                                       FLG-10)

  Frustration and                Test page with repeated clicks and    Rage clicks and dead clicks
  heatmaps                       clicks with no effect                 detected; heatmap aligned with
                                                                       the snapshot (FR-RPW-14, FR-
                                                                       RPW-15)

  Advanced analytics             Synthetic dataset                     Results identical to
                                 for paths, lifecycle,                 manual calculations (FR-ADV)
                                 stickiness and correlation

  Consent                        Test flows (refusal,                  No identifier written and no
                                 acceptance, customization,            replay request before
                                 withdrawal) on web, Capacitor and     agreement; withdrawal erases
                                 Flutter, with inspection of           the identifier and empties the queues;
                                 storage and network                   proof is recorded (FR-
                                                                       CMP-03 to FR-CMP-07)

  Banner                         Automated and manual accessibility    Buttons of equal visual weight
                                 audit (keyboard, screen               ; WCAG AA; no layout
                                 reader); visual comparison             shift (FR-CMP-13,
                                 of the accept and                     NFR-18)
                                 refuse buttons

  Server-side consent            Sending replay and identified events  Rejected by the
                                 without valid consent                 ingestion API (FR-
                                                                       CMP-08, SEC-18)

SheepTrack, specification

  Area                           Test                                Acceptance criterion

  Multi-organization             Two organizations, crossed requests No leak; test run in
                                 on all endpoints                    CI (FR-ORG-03, SEC-19)
                                 and on object storage, with
                                 Row-Level Security active

  Metering and limits            Injection of a known volume into    Counters accurate to 1%; 429
                                 two organizations                   for the organization that exceeds
                                                                     its limit, with no impact on
                                                                     the other (NFR-19, NFR-20)

  Organization                   Export then deletion of a           Complete export; no row or blob
  deletion                       test organization                   left after the grace period
                                                                     (FR-ORG-12)

  Design and motion              Reference screenshots of the        No unapproved visual regression;
                                 key screens in light and dark       with reduced motion,
                                 ; flows with reduced motion and     nothing but a short fade;
                                 transparency reduction enabled;     AA contrast; 60 frames
                                 animation                           per second (NFR-21)
                                 performance profile

Roadmap
The project advances through milestones separated by decision gates; the first one (G0) may
conclude that nothing should be built, which counts as a valid outcome.

SheepTrack, specification

roadmap · 9 milestones, 6 gates and a double decision

Each diamond is a gate: you move on to the next milestone only if its criteria
are met, and G0 can stop the build in favor of an alternative.

SheepTrack, specification

  Milestone                      Content                          Exit criterion

  M0 Prototype and               Kotlin prototype for Android     G0: Android mobile overhead
  measurements                   screen capture (volume,          within the FR-RPK-05 target,
                                 CPU, battery); median            session size compatible
                                 session size;                    with the disk budget, and
                                 Postgres load; testing of        no alternative covers the
                                 alternatives (Rybbit,            need within the resource
                                 OpenReplay)                      budget. Otherwise, adopt an
                                                                  alternative and reduce the
                                                                  scope

  M1 Web MVP                     Projects and multi-              G1: two real sites
                                 organization foundations         instrumented on
                                 (organization_id,                analytics.example.com; masking
                                 isolation, metering), keys,      scan green; consent flow
                                 authentication, web consent      tested; cross-organization
                                 banner with                      leak test green
                                 proof, design
                                 system foundations (tokens,
                                 components, motion), event
                                 and replay ingestion,
                                 session list, player, deployment

  M2 Analytics, errors and       Funnels, retention,              G2: NFR-05 and NFR-15 met at
  flags                          trends, dashboards,              the reference volume; flag results
                                 errors, source maps; boolean     identical between
                                 flags with progressive           server and SDK
                                 rollout and targeting,
                                 local evaluation; unified
                                 identity

  M3 Android Kotlin              Kotlin SDK, offline queue,       G3: an Android app in
                                 lifecycle, data                  production with replay, FR-RPK-
                                 saving, replay by captures       05 met, no masked area
                                 with masking, errors,            visible in the frames
                                 consent sheet

  M4 Mobile extensions           After v1: one SDK per            G4: to be defined when an
  (optional)                     platform (Capacitor,             extension is launched
                                 Flutter, iOS) on the
                                 common protocol, as
                                 needed; FR-RPM
                                 and FR-RPF are the basis

SheepTrack, specification

  Milestone                        Content                              Exit criterion

  M5 Advanced analytics,           Cohorts, advanced funnels,           G5: results verified on the
  experiments, heatmaps            paths, lifecycle,                    reference datasets; NFR-05 met,
                                   stickiness, correlation; flags       otherwise switch to ClickHouse
                                   multivariate and experiments;
                                   frustration signals and
                                   heatmaps

  M6 Polish and GDPR               GDPR deletion, quotas,               D1: must an iOS, React Native,
                                   audit log, tested                    Capacitor or Flutter app
                                   backups, documentation               be covered? D2: launch the
                                                                        SaaS? (foundations validated,
                                                                        processor agreement ready)

  M7 Native replay (optional)      iOS and React Native SDK             Estimate to be made at the
                                   depending on confirmed need          time of decision D1

  M8 SaaS mode (optional)          Plans, invitations, SSO per          Estimate at the time of
                                   organization, audit per              decision D2; starting estimate
                                   organization, open sign-up,          of 8 to 12 weeks
                                   export and deletion of an
                                   organization, support access;
                                   billing (priority C)

Risks, alternatives and open questions
The biggest risk is the breadth of the scope for a solo operator (Android, flags,
advanced analytics); gate G0 checks, before any development, that no alternative
is enough.

  ID          Risk                         Impact                            Mitigation

  R1          A target app is in           Native replay required:           Confirm H1 before milestone
              React Native or native       several months of effort          1; start native replay
              iOS/Android                                                    only on decision D1

  R2          Replay engine overhead       Slowed-down apps                  Prototype at milestone 0;
              too high on an                                                 sampling; replay
              entry-level Android                                            on error only;
                                                                             pause on heavy
                                                                             screens

SheepTrack, specification

  ID          Risk                       Impact                        Mitigation

  R3          Sensitive data             Personal data                 Masking by default;
              recorded by mistake        leak                          automated scan of the blobs
                                                                       ; blocklist; review
                                                                       before every new
                                                                       project

  R4          Fragmented rrweb           Rendering regressions         Fork pinned by commit;
              maintenance                                              fidelity corpus in CI

  R5          Replay storage volume      Disk full                     Sampling;
              higher than                                              compression;
              forecast                                                 deduplication; per-project
                                                                       purge; disk alert

  R6          PostgreSQL insufficient    Views too slow                Abstract EventStore
              for funnels and                                          interface; switch
              advanced analytics at                                    to ClickHouse possible
              real volume                                              if NFR-05 is not met

  R7          Solo maintenance           Project neglected             Strict v1 scope;
              load                                                     C priorities deferred;
                                                                       gates G0 to G5 that
                                                                       allow stopping

  R8          Stored XSS via the         Compromise of                 Sandboxed iframe, strict CSP,
              replayed content           the administration            dedicated test (SEC-
                                                                       07)

  R9          Mobile replay by           Slowed-down apps, storage     Prototype from M0;
              frames (Android, then      full                          adaptive frame rate;
              Flutter) costs too much                                  reduced quality on mobile
              (data volume, CPU,                                       network; upload on Wi-Fi;
              battery)                                                 wireframe mode as fallback
                                                                       (FR-RPF-09)

  R10         The scope (Android,        Unfinished project            Gates G0 to G5; milestone order
              flags, advanced analytics)                               reversible; G0 can
              exceeds what a solo                                      conclude with adopting
              operator can maintain                                    an
                                                                       alternative

  R11         Flag rules exposed         Leak of targeting logic       Rules without identifier lists
              by local evaluation        or identifiers                or sensitive properties;
                                                                       sensitive flags
                                                                       evaluated server-side (SEC-
                                                                       16)

SheepTrack, specification

  ID          Risk                             Impact                          Mitigation

  R12         Statistical reliability of       Bad product decisions           Minimum sample size
              experiments (sample                                              displayed; results tested on
              size, premature                                                  reference datasets (FR-FLG-10)
              stopping)

  R13         Banner or configuration          Formal notice or                Buttons of equal weight
              judged non-compliant at a        penalty for the site            by default; interface tests;
              customer                         publisher, reputation of the    texts reviewed;
                                               tool                            legal validation per
                                                                               project; proof of
                                                                               consent

  R14         Move to SaaS: the                Legal and security              Standard contract, list of
              operator becomes a               burden                          subprocessors, register
              processor and takes on                                           (SEC-21); launch
              new obligations                                                  decided at gate D2, after
                                                                               M6

  R15         Data leak between                Serious incident                Row-Level Security, leak test
              organizations in                                                 in CI, S3 prefixes,
              multi mode                                                       targeted code reviews
                                                                               (FR-ORG-03, SEC-19)

  R16         A noisy organization             Slow ingestion for everyone     Per-organization limits and 429
              degrades the                                                     responses; separate queues if
              others                                                           needed (FR-
                                                                               ORG-06, NFR-19)

  R17         Visual effects                   Less readable or                Glass limited to navigation
              (translucency,                   slower interface, users         layers with opaque fallback;
              animations) harm                 bothered                        reduction settings; fluidity
              readability, accessibility                                       budget tested (NFR-21)
              or performance

Alternatives to test before building.

  Option                                  What it covers                     Known limits

  Rybbit, AGPL-3.0 (Railway,              Web: multiple sites and            Web only according to these
  openapps.pro)                           organizations, replay,             sources (rrweb-based replay);
                                          funnels, retention, no             behavior in a WebView not verified; neither
                                          license key                        Flutter SDK nor feature
                                                                             flags
                                                                             in these sources

SheepTrack, specification

  Option                         What it covers                  Known limits

  OpenReplay, ELv2 (docs,        Web and mobile replay (iOS,     8 GB of RAM announced, 17
  open source edition)           React Native and Flutter        microservices; multi-tenancy
                                 documented), developer          reserved for Enterprise; project limit
                                 tools                           of the free edition
                                                                 not documented; feature flags
                                                                 not mentioned
                                                                 in my sources

  PostHog, MIT with ee           Analytics, web and mobile       Unlimited projects excluded from
  folder (docs)                  replay, feature flags           open source self-hosting; about
                                                                 twenty services

Open questions.

     Q1. Mobile apps: a mix of Ionic/Capacitor and Flutter; neither React Native nor native.
     Replaced by Q6.
     Q2. Volume: unimportant, no constraint.
     Q3. Customer access to the dashboard: not for now.
     Q4. License: private.
     Q5. Replay retention: 30 days.
     Q6. Mobile: native Kotlin Android only for now, with no framework;
     Capacitor, Flutter and iOS will follow as extensions.
     Q7. A/B: Bayesian is wanted in addition to frequentist.
     Q8. Vision replay: scope as understood is validated.
     Q9. Flags: rules evaluated locally for the interface and trials; flags affecting
     entitlements, plans or billing evaluated server-side.
     Q10. RAM not constrained; PostgreSQL alone in v1, switch to ClickHouse possible at
     gate G2.
     Q11. Name: SheepTrack.
     Q12. SaaS: out of scope for now.
     Q13. Consent: France and the EU.
     Q14. Audience measurement: consent always required.
     Q15. Collection domain under the customer's name: no.

