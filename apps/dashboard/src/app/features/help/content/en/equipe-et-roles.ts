import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'equipe-et-roles',
  category: 'admin',
  title: 'Team and roles',
  summary: 'The four roles and their real rights, the per-project role, and invitations by link valid for 7 days.',
  sections: [
    {
      id: 'roles',
      title: 'The four roles',
      body: `Each member has a role in the organization. The rights below are the ones the server enforces.

**Viewer**
- Reads analytics, sessions and their replays, flags, experiments, cohorts and dashboards, and the organization usage.
- Cannot change anything. Does not see API keys, the Consent page, the members or the audit log.

**Member**: everything a viewer does, plus
- create and edit **dev** flags, experiments (create, start, delete), cohorts, dashboards and trends;
- create replay share links.

**Admin**: everything a member does, plus
- change **prod** flags and **stop** an experiment;
- create, edit and delete projects, manage API keys and rotate the public key;
- manage consent, export or erase a person's data, delete a session;
- invite, change the role of and remove members (except owners), see the audit log;
- rename the organization.

**Owner**: everything an admin does, plus
- grant or remove the owner role, invite an owner;
- configure the organization's SSO, export the organization, request its deletion, accept the data processing agreement;
- give the support team access for a limited time, and withdraw it ([Organization](/organization?tab=privacy), **Contracts and privacy** tab);
- subscribe to a plan and manage billing (when the instance offers it).

An organization always keeps at least one owner: the last one can be neither demoted nor removed.

A private API key acts as a **member** at most (if it has the "write" scope) or as a viewer. It never reaches admin-only actions.

The dashboard only shows the buttons your role allows on the selected project: a viewer does not see "New dashboard", "Share" or "Delete". The server enforces the same rules whatever tool is used.`,
    },
    {
      id: 'projet',
      title: 'Change the role on a single project',
      body: `In [Organization, Members](/organization), the **Role on this project** column (project selected at the top of the page) replaces a member's organization role for that project only. "Inherit" means they keep their organization role.

Example: a person who is a member of the organization can be an admin of the "Marketing site" project and a viewer on the other projects, or the reverse.

- The possible roles are viewer, member and admin. An owner's role cannot be overridden.
- The project role applies to the project's actions: flags, consent, keys, and so on.
- The [organization](/organization) screens (members, audit log) use the organization role.
- Removing a member from the organization also deletes their project roles.`,
    },
    {
      id: 'inviter',
      title: 'Invite someone',
      body: `Reserved for admins and owners. Open [Organization](/organization), **Members** tab, then **Invite someone**.

- 1. Enter the email address and pick the role.
- 2. Click **Send invitation**.

The person receives a **single-use link, valid for 7 days**. If the instance has no email server configured (\`SMTP_URL\`), nothing is sent: the dashboard shows the link once, right after you invite or resend. Copy it and pass it on yourself.

When the person opens the link, the page names the organization that invites them and the invited address:
- with no account, they choose a password (10 characters minimum) and join the organization;
- with an account, they sign in first, with **the same email address as the invitation**; otherwise the dashboard offers to sign out;
- if their organization enforces SSO, the page offers **Continue with SSO**, then comes back to the invitation.

Only an owner can invite an owner.`,
    },
    {
      id: 'suivre',
      title: 'Resend, revoke, remove',
      body: `The **Pending invitations** list shows the email, the role and the expiry date.

- **Resend** sends a new link and starts again from 7 days, even if the invitation has expired. The old link stops working. Resends are limited: 3 per hour for one invitation, 10 per hour for the organization.
- **Revoke** deletes the invitation: the link that was sent stops working.

In the members list:
- the **Role** selector changes the role; only an owner can touch the owner role;
- **Remove** removes the person: they lose access to the organization and its projects.

Every invitation, role change and removal is recorded in the organization's audit log.`,
    },
  ],
  related: ['projets-et-cles', 'feature-flags', 'sso-organisation', 'securite-compte'],
};

export default guide;
