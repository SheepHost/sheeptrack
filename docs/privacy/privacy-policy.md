# Privacy policy template (SheepTrack, SaaS mode)

> This document is a starting point; it is not legal advice.
> Items in square brackets [ ] are to be completed by the service publisher. Items marked **[host: ...]** depend on the hosting and
> on how the instance is run: write them only once you can prove them (contract, provider documentation, your own procedures).

## 1. Who processes your data

The controller is [company name], [address], [DPO or GDPR contact: email].
When the service is hosted for a customer, the customer is the controller and [publisher] acts as processor (see the data processing agreement).

## 2. Data collected

On behalf of its customers, SheepTrack collects the following data on the sites and applications that integrate it:

- usage events (page views, clicks, errors, performance metrics);
- a random identifier generated in the browser. It is kept in the browser's storage only once the visitor accepts audience measurement; otherwise it lives in memory for the page and is lost when the visitor leaves. It is a pseudonymous identifier, not anonymous data;
- session recordings (replay): form fields are masked by default; other page content is recorded unless the site owner masks or blocks it. Authorized staff can watch a recording while the visit is still in progress, unless the site owner switched the live view off (nothing more is recorded);
- identification data (user ID, traits) only if the visitor has given consent;
- consent log (choices, timestamp, banner version);
- IP address, used to find the country when the request arrives; the address itself is not stored.

No request body and no authentication header is recorded. URL parameters that commonly carry secrets (tokens, passwords) are removed by the SDK; others are recorded unless the site owner lists them.

**When exempt measurement is on**, a visitor who has not accepted audience measurement is measured in a strict way: page views, clicks and scroll depth only, no campaign parameters (utm_*, ad click ids), the referrer cut to its site, the major browser and system version only, nothing written in the browser, no session recording and no identification. The visitor can refuse it too, from the banner or from a link of the site.

## 3. Purposes and legal bases

| Purpose | Legal basis (to be confirmed) |
|---|---|
| Strict audience measurement (exempt measurement on, before or without consent) | legitimate interest, within the conditions of the CNIL audience measurement exemption: to be checked for your use |
| Full audience and usage measurement | visitor's consent |
| Session replay and error analysis | visitor's consent |
| Identification and personalization | visitor's consent |
| Feature flags and experiments | legitimate interest (no sensitive data, rules without identifier lists) |
| Security and audit log | legitimate interest |

## 4. Retention periods

Each project sets its own retention, and data is deleted automatically when it expires:

- events: [X] days (1 to 3650, 760 days at most when exempt measurement is on);
- session recordings: [Y] days (90 days at most, longer only with the extended replay module);
- consent log: [395] days (set by the operator, `CONSENT_LOG_RETENTION_DAYS`);
- audit log of the organization: [365] days (`AUDIT_LOG_RETENTION_DAYS`; [1825] days with the advanced audit log module);
- database backups: 14 days.

## 5. Recipients and processors

Hosting: **[host: provider, country]**. Object storage: **[host: provider, country]**. E-mail sending: **[host: SMTP provider, country]**. AI summaries of sessions, if the customer uses them: **[host: model provider, country]**, which receives automatically cleaned events of the session. The up-to-date list of sub-processors is provided to the customer (SEC-21).

## 6. Transfers outside the European Union

[No transfer outside the EU]: to be confirmed against the actual infrastructure.

## 7. Your rights

Access, rectification, erasure, restriction, objection and portability. The visitor can withdraw consent at any time through the banner. Requests are made to the controller named above. SheepTrack gives administrators the API and interface for access and erasure by user ID, including replay blobs.

## 8. Security

Masking of form fields by default in session recordings, encryption in transit (TLS), encryption of stored secrets (two-factor keys, integration tokens), isolation of organizations through row-level security (RLS) in the database, logging of administration actions. Encryption of the disks and of the backups: **[host: describe it only if the provider or your setup does it]**.

## 9. Complaints

You can lodge a complaint with the CNIL (www.cnil.fr) or with the supervisory authority of your country.
