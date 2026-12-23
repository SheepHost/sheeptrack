# Data processing agreement template (GDPR Article 28), SaaS mode

> This template does not replace a contract negotiated by lawyers.
> It must be adapted to each customer and signed before the SaaS service goes live (SEC-21).

## Between

**The controller**: [customer], [address], [representative].
**The processor**: [SheepTrack publisher], [address], [representative].

## Article 1: subject matter and duration

The processor hosts and operates the SheepTrack service on behalf of the controller, for the duration of the service contract.

## Article 2: nature and purposes of the processing

Collection, storage and return of usage events, masked session recordings, consent logs and feature flag data, solely for the purposes described in Annex 1.

## Article 3: instructions

The processor processes the data only on the controller's documented instructions, including for transfers outside the EU, unless required to do otherwise by law, in which case it informs the controller.

## Article 4: confidentiality

Persons authorized to process the data are bound by a confidentiality commitment.

## Article 5: security

The processor implements the measures in Annex 2 (encryption in transit, encryption of stored secrets, per-organization access control, logging of administration actions, daily database backups kept 14 days, masking of form fields in replay by default). Encryption at rest and restore tests: **[host: describe only what is actually in place, with its frequency]**.

## Article 6: sub-processors

The processor engages a sub-processor only after informing the controller in advance, who has [30] days to object. The current list is in Annex 3.

## Article 7: data subject rights

The processor assists the controller in responding to access and erasure requests, through the API and the interface, including replay blobs.

## Article 8: personal data breaches

The processor notifies the controller of any personal data breach without undue delay after becoming aware of it, and gives the information listed in Article 33(3) GDPR as it becomes available. **[Agreed maximum delay, if any, only if the processor can meet it at any time: for example on-call staff.]**

## Article 9: fate of the data

At the end of the contract, the processor returns and then deletes the data within [30] days, unless a legal retention obligation applies. Backups are purged according to their retention cycle (14 days).

## Article 10: audit

Once a year, the controller may request evidence of compliance with this agreement (security policy, results of the automated tests that check organizations cannot read each other's data, **[host: other reports you actually produce]**).

## Annex 1: description of the processing

See the record of processing activities (template `processing-register.md`).

## Annex 2: security measures

See the specification, section "Privacy, security and compliance" (SEC-01 to SEC-21).

## Annex 3: sub-processors

| Sub-processor | Role | Location |
|---|---|---|
| **[host: provider]** | servers and database | **[host: country]** |
| **[host: provider]** | object storage (replays, backups) | **[host: country]** |
| **[host: provider]** | e-mail sending | **[host: country]** |
| **[host: provider, if AI summaries are offered]** | AI summaries of sessions | **[host: country]** |

## Signatures

For the controller: [name, date, signature]
For the processor: [name, date, signature]
