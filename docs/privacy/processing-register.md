# Record of processing activities template (GDPR Article 30)

> **TEMPLATE TO BE LEGALLY VALIDATED.** To be completed for each SheepTrack instance.
> A separate record is kept by the publisher (as processor) and by each customer (as controller).

## Processing record

| Field | Value (example to replace) |
|---|---|
| Name of the processing | Audience measurement and session replay [project name] |
| Controller | [customer or publisher], [contact] |
| Processor | [SheepTrack publisher], [contact] |
| Purposes | usage analysis, error diagnosis, replay, feature flags |
| Data subjects | visitors of the site or application [name] |
| Categories of data | usage events, anonymous identifier, masked session recording, identifier and traits (if consent), consent log, IP (geolocation then deletion) |
| Sensitive data | none collected deliberately; masking of inputs and sensitive content by default |
| Legal basis | consent (replay, identification); legitimate interest (anonymous measurement): to be confirmed |
| Retention period | [X] days for events, [Y] days for replay, 395 days for the consent log |
| Recipients | authorized staff of the controller; hosting processor |
| Transfers outside the EU | [none] |
| Security measures | TLS, encryption at rest, per-organization RLS, argon2id, audit log, non-root containers without the Docker socket |
| Data protection impact assessment (DPIA) | [to be assessed: replay is processing likely to result in a high risk] |

## History

| Date | Change | Author |
|---|---|---|
| [DD/MM/YYYY] | creation | [name] |
