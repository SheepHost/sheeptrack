# Privacy policy template (SheepTrack, SaaS mode)

> This document is a starting point; it is not legal advice.
> Items in square brackets [ ] are to be completed by the service publisher.

## 1. Who processes your data

The controller is [company name], [address], [DPO or GDPR contact: email].
When the service is hosted for a customer, the customer is the controller and [publisher] acts as processor (see the data processing agreement).

## 2. Data collected

On behalf of its customers, SheepTrack collects the following data on the sites and applications that integrate it:

- usage events (page views, clicks, errors, performance metrics);
- a non-tracking anonymous identifier, generated in the browser (no cookie by default);
- session recordings (replay): form fields are masked by default; other page content is recorded unless the site owner masks or blocks it;
- identification data (user ID, traits) only if the visitor has given consent;
- consent log (choices, timestamp, banner version);
- IP address, used for country-level geolocation and then deleted or truncated.

No request body, no authentication header and no sensitive URL parameter is recorded.

## 3. Purposes and legal bases

| Purpose | Legal basis (to be confirmed) |
|---|---|
| Anonymous audience and usage measurement | legitimate interest, or consent depending on the configuration |
| Session replay and error analysis | visitor's consent |
| Identification and personalization | visitor's consent |
| Feature flags and experiments | legitimate interest (no sensitive data, rules without identifier lists) |
| Security and audit log | legitimate interest |

## 4. Retention periods

Each project sets its own retention. By default: events and replay are purged automatically when they expire; consent log [395] days.

## 5. Recipients and processors

Hosting: [Hosting provider], [country]. Object storage: [RustFS instance]. The up-to-date list of sub-processors is provided to the customer (SEC-21).

## 6. Transfers outside the European Union

[No transfer outside the EU]: to be confirmed against the actual infrastructure.

## 7. Your rights

Access, rectification, erasure, restriction, objection and portability. The visitor can withdraw consent at any time through the banner. Requests are made to the controller named above. SheepTrack gives administrators the API and interface for access and erasure by user ID, including replay blobs.

## 8. Security

Masking by default, encryption in transit (TLS) and at rest, isolation of organizations through row-level security (RLS), logging of administration actions.

## 9. Complaints

You can lodge a complaint with the CNIL (www.cnil.fr) or with the supervisory authority of your country.
