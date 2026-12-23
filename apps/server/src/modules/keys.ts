/**
 * Premium modules. The list is the contract between the licence (`mods` claim), the billing of the hosted offer and the guards:
 * a key that is not here is never granted, whatever a licence says.
 * One key per line: each module is added and switched on in its own change.
 */
export const MODULE_KEYS = [
  'ai_replay',
  'extended_replay',
  's3_export',
  'sso',
  'audit_log_advanced',
  'alerts',
  'scheduled_reports',
  'custom_domain',
  'custom_roles',
  'scim',
  'live_replay',
] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const isModuleKey = (v: unknown): v is ModuleKey => typeof v === 'string' && (MODULE_KEYS as readonly string[]).includes(v);

/**
 * What each module covers today. `implemented: false` = the key exists and a plan lists it, but there is no code behind it yet:
 * the hosted offer does not grant it (billing/catalog.ts filters it out) and the dashboard shows it as "coming soon".
 * The module's own change switches it to true.
 */
export const MODULE_INFO: Record<ModuleKey, { label: string; implemented: boolean }> = {
  ai_replay: { label: 'AI session summaries', implemented: true }, // code in ee/server/src/replay-ai (Anthropic API, instance key)
  extended_replay: { label: 'Extended replay retention', implemented: true },
  s3_export: { label: 'Export to your own S3 bucket', implemented: true },
  sso: { label: 'Single sign-on (OIDC) per organization', implemented: true }, // code in ee/server/src/sso
  audit_log_advanced: { label: 'Advanced audit log', implemented: true },
  alerts: { label: 'Alerts (e-mail, Slack, webhook)', implemented: true }, // code in ee/server/src/alerts
  scheduled_reports: { label: 'Scheduled e-mail reports', implemented: true }, // code in ee/server/src/scheduled-reports
  custom_domain: { label: 'Custom tracking domain', implemented: true }, // code in ee/server/src/custom-domain
  custom_roles: { label: 'Custom roles and per-project permissions', implemented: true }, // code in ee/server/src/custom-roles
  scim: { label: 'SCIM user provisioning', implemented: true }, // code in ee/server/src/scim
  live_replay: { label: 'Live session view', implemented: true }, // code in ee/server/src/live-replay
};

export const isImplemented = (k: ModuleKey) => MODULE_INFO[k].implemented;
