/**
 * Premium modules. The list is the contract between the licence (`mods` claim), the billing of the hosted offer and the guards:
 * a key that is not here is never granted, whatever a licence says.
 */
export const MODULE_KEYS = ['ai_replay', 'extended_replay', 's3_export', 'sso', 'audit_log_advanced'] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const isModuleKey = (v: unknown): v is ModuleKey => typeof v === 'string' && (MODULE_KEYS as readonly string[]).includes(v);

/** What each module covers today (docs/TODO.md says which ones only have their hook so far). */
export const MODULE_INFO: Record<ModuleKey, { label: string; implemented: boolean }> = {
  // The summaries are being rebuilt on the Anthropic API; the key stays so licences already issued remain valid.
  ai_replay: { label: 'AI session summaries (coming soon)', implemented: false },
  extended_replay: { label: 'Extended replay retention', implemented: true },
  s3_export: { label: 'Export to your own S3 bucket', implemented: true },
  sso: { label: 'Single sign-on (OIDC) per organization', implemented: true }, // code in ee/server/src/sso
  audit_log_advanced: { label: 'Advanced audit log', implemented: true },
};
