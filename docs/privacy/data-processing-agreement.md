# Data processing agreement template (GDPR Article 28), SaaS mode

> **TEMPLATE TO BE LEGALLY VALIDATED.** This template does not replace a contract negotiated by lawyers.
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

The processor implements the measures in Annex 2 (encryption in transit and at rest, per-organization access control, logging, daily backups, quarterly restore tests, replay masking by default).

## Article 6: sub-processors

The processor engages a sub-processor only after informing the controller in advance, who has [30] days to object. The current list is in Annex 3.

## Article 7: data subject rights

The processor assists the controller in responding to access and erasure requests, through the API and the interface, including replay blobs.

## Article 8: personal data breaches

The processor notifies the controller of any personal data breach within [48] hours of becoming aware of it.

## Article 9: fate of the data

At the end of the contract, the processor returns and then deletes the data within [30] days, unless a legal retention obligation applies. Backups are purged according to their retention cycle (14 days).

## Article 10: audit

Once a year, the controller may request evidence of compliance with this agreement (test reports, security policy, results of the cross-organization leak tests).

## Annex 1: description of the processing

See the record of processing activities (template `processing-register.md`).

## Annex 2: security measures

See the specification, section "Privacy, security and compliance" (SEC-01 to SEC-21).

## Annex 3: sub-processors

| Sub-processor | Role | Location |
|---|---|---|
| [Sheephost] | Dokploy hosting | [France] |
| [RustFS, Sheephost instance] | object storage | [France] |

## Signatures

For the controller: [name, date, signature]
For the processor: [name, date, signature]
