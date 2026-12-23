# Record of processing activities template (GDPR Article 30)

> To be completed for each SheepTrack instance.
> A separate record is kept by the publisher (as processor) and by each customer (as controller).

## Processing record

| Field | Value (example to replace) |
|---|---|
| Name of the processing | Audience measurement and session replay [project name] |
| Controller | [customer or publisher], [contact] |
| Processor | [SheepTrack publisher], [contact] |
| Purposes | usage analysis, error diagnosis, replay (including while the visit is in progress, if the live view is on), feature flags |
| Data subjects | visitors of the site or application [name] |
| Categories of data | usage events, random browser identifier (pseudonymous), session recording with form fields masked, user identifier and traits (if consent), consent log; the IP address is used for the country and not stored |
| Sensitive data | none collected deliberately; masking of inputs and sensitive content by default |
| Legal basis | consent (full measurement, replay, identification); legitimate interest for the strict exempt measurement (page views, clicks, scroll depth, nothing stored in the browser), if your use meets the CNIL exemption: to be confirmed |
| Retention period | [X] days for events (760 at most with exempt measurement), [Y] days for replay, [395] days for the consent log, [365] days for the audit log, 14 days for backups |
| Recipients | authorized staff of the controller; hosting processor |
| Transfers outside the EU | **[host: none, or the provider and the safeguard]** |
| Security measures | TLS, encryption of stored secrets, per-organization RLS, argon2id password hashing, audit log, non-root containers without the Docker socket; **[host: disk encryption, restore tests, only if in place]** |
| Data protection impact assessment (DPIA) | [to be assessed: replay is processing likely to result in a high risk] |

## History

| Date | Change | Author |
|---|---|---|
| [DD/MM/YYYY] | creation | [name] |
