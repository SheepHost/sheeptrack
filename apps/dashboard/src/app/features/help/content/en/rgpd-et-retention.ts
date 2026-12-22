import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'rgpd-et-retention',
  category: 'privacy',
  title: 'GDPR and data retention',
  summary: 'Export or erase a person\'s data, set the retention period per project, and know what SheepTrack deletes, when, and what stays in backups.',
  sections: [
    {
      id: 'personne',
      title: 'Export or erase a person\'s data',
      body: `Open [Settings, Personal data](/settings/persons) (**admin** or **owner** role). Search for the person by part of their id or email. The id is their \`distinct_id\`, the one you pass to \`identify\`. A person known only from their events is not in the list: enter their exact id, then **Use exact ID**.

- **Export** (right of access) downloads, as JSON, the person's record, identity links, sessions, the index of their replay chunks, their cohorts and their events (100,000 at most; \`eventsTruncated\` is \`true\` when the export is cut).
- **Erase** (right to erasure) asks you to type ERASE, then permanently deletes their events, sessions, replay chunks (object storage files included), record, identity links and cohort memberships.

The same actions exist in the API, with a dashboard **session** (a private API key cannot call them): \`GET /api/v1/projects/PROJECT_ID/persons/ID/export\` and \`DELETE /api/v1/projects/PROJECT_ID/persons/ID\`.

Both actions also cover the identifiers linked to that person: the anonymous id merged during an \`identify\`, and those merged with it. After an erasure, a message gives the number of events, sessions and replay files deleted. The audit log of the [organization](/organization) records that an erasure happened, without writing the identifier.

What erasure does not touch: the **consent journal**. It is attached to an anonymous consent id, not to the \`distinct_id\`, and it serves as proof. It is deleted when its own retention period ends (see below).

To delete a single replay session, an admin can also call \`DELETE /api/v1/projects/PROJECT_ID/sessions/SESSION_ID\`: it removes the chunks, the events and the session.

A visitor who withdraws consent erases nothing on the server: the SDK deletes their local data and stops sending, but what was already received stays until the retention period ends or until an erasure.`,
    },
    {
      id: 'retention',
      title: 'Set retention per project',
      body: `Open [Settings, Project](/settings/project), **Data retention** section (owner or admin).

- **Events retention (days)**: 395 by default.
- **Replay retention (days)**: 30 by default.
- Values from 1 to 3650 days. Older data is deleted automatically. Shortening a duration asks for confirmation: what is older than the new one is lost.

The setting is specific to each project. The consent journal has a separate period that applies to the whole instance: 395 days by default, set by the operator (variable \`CONSENT_LOG_RETENTION_DAYS\`).

Example: a demo project with 30 days of events and 7 days of replay, a production project with 395 days and 30 days.`,
    },
    {
      id: 'suppression',
      title: 'What is deleted, and when',
      body: `A daily task runs at **02:30** (server time). In order:

- 1. Creation of the event partitions for the coming months.
- 2. Deletion of monthly event partitions older than the longest retention of all projects on the instance.
- 3. Deletion, project by project, of events older than the project's retention.
- 4. Deletion of replay chunks older than the replay retention: the object storage file first, then the database row. A session with no chunk left is no longer marked as having a replay.
- 5. Deletion of consent journal lines older than \`CONSENT_LOG_RETENTION_DAYS\`.
- 6. Deletion of organizations whose grace period has ended (see below).

Session records (metadata) stay until the longer of the two retentions, events or replays, has passed.

At 03:00, a reconciliation task deletes replay files that have no database row and rows that have no file (objects younger than 24 hours are ignored).

The IP address is never stored: only the country is derived from it.`,
    },
    {
      id: 'projet-orga',
      title: 'Delete a project or an organization, and backups',
      body: `**Project.** [Settings, Project](/settings/project), danger zone: "Delete project". The project's events, related rows and replay files are deleted, irreversibly. If the object storage cleanup fails, the 03:00 reconciliation finishes it.

**Organization.** [Organization](/organization?tab=data), **Data** tab (owner): **Delete the organization**, then type its name to confirm.

- A grace period applies: 14 days by default (variable \`ORG_DELETION_GRACE_DAYS\`). Until it ends, every member sees the deletion date at the top of the Organization page, and an owner can cancel it in the same tab.
- A subscription that is still active blocks the deletion: cancel it first from the **Plan** tab.
- The operator of the instance can also schedule or cancel a deletion in Administration, Organizations. On a single-organization instance, the tab does not offer the deletion.
- After it, the 02:30 task deletes the files, the events and everything else in the organization, export archives included. Only the proof that a data processing agreement was accepted stays, for five years.

**Export the whole organization.** In the same tab, **Create an export** prepares a compressed JSON archive: members, projects, sessions, events (1 million at most) and the rest of the data. Replay files are not in it, the archive lists them. A large organization takes several minutes; the archive then appears in the list, ready to download. Do it before deleting the organization. An archive is a copy: erasing a person later does not change it.

The API routes (\`/api/v1/organizations/ORG_ID/deletion\` and \`/export\`) only accept the session of a signed-in owner. An API key is refused (403).

**Backups.** The database is backed up every day at 04:15 into object storage (\`backups/\`) and kept for 14 days. Erased or expired data therefore stays in backups for up to 14 days, and comes back if you restore a backup older than the erasure. Replay files are not in the database backup: they live in object storage. See the guide "Self-hosting".`,
    },
    {
      id: 'contrat',
      title: 'Sign the data processing agreement',
      body: `When SheepTrack hosts your data, a data processing agreement (GDPR article 28) covers it. If you host SheepTrack yourself, you have nothing to sign and this tab is not there.

Open [Organization](/organization?tab=privacy), **Contracts and privacy** tab. Admins can read the agreement, and only an **owner** can accept it.

- 1. Choose the language and read the text. The sub-processors are listed below it.
- 2. Fill in the legal name, the address and the country of your company, then the name and position of the person who signs. The registration number is optional.
- 3. Tick the box, then **Accept the agreement**. A copy of the text goes to your e-mail address.

**Signed copy** opens a page to print or save as a PDF. **Exact text** downloads the file you accepted, even after a newer version is published.

A new organization accepts the agreement before it creates its first project. An older one sees a banner, and nothing stops working. When a new version comes out, you stay bound by the one you accepted until an owner accepts the new one.

If the text is marked as a draft, you can read it but nobody can accept it yet.`,
    },
    {
      id: 'modeles',
      title: 'Document templates',
      body: `The repository contains three templates in \`docs/privacy\`. Each has bracketed fields to fill in.

- \`privacy-policy.md\`: privacy policy template for SaaS mode (data controller, data collected, purposes, retention, recipients, rights, security).
- \`data-processing-agreement.md\`: data processing agreement template (GDPR article 28) between the customer and the vendor, with its annexes. The delays (objection to sub-processors, breach notification, return of data) are values for you to set.
- \`processing-register.md\`: record-of-processing sheet template (article 30).

These templates reflect the behaviour described above. If you change retention or consent, update them before signing or publishing them. Have a lawyer review them: SheepTrack does not guarantee they fit your situation.`,
    },
  ],
  related: ['consentement', 'partage-securise', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
