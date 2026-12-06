import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { KeyObject } from 'node:crypto';
import { type LicenseClaims, type LicenseRejection, type LicenseTiming, graceEnd, licenseTiming, parseLicense, splitModules } from './license.js';
import type { ModuleKey } from './keys.js';

/** Injection tokens: Symbol.for, so a module built apart (ee/, billing) sees the same one. */
export const MODULE_GATE = Symbol.for('sheeptrack.module-gate');

/**
 * What the code asks before running a premium feature. The one place to look: guards, services and the MCP tools all call
 * this, so the day the source of truth changes (licence file, billing) nothing else moves.
 */
export interface ModuleGate {
  /** `orgId` is null outside an organization (instance-wide jobs): only the instance licence can grant then. */
  has(orgId: string | null, key: ModuleKey): Promise<boolean>;
  /** Throws ModuleRequiredException (402) when `has` is false. */
  assert(orgId: string | null, key: ModuleKey): Promise<void>;
}

/**
 * Hosted offer: modules are bought per organization with the Stripe subscription. Billing's EntitlementsService fits this shape;
 * the gate only knows the shape, never imports billing.
 */
export interface SubscriptionSource {
  /** True only for the hosted offer (multi-organization with Stripe). Elsewhere the licence alone decides. */
  readonly hosted: boolean;
  hasModule(orgId: string, key: ModuleKey): boolean | Promise<boolean>;
}

/** 402 with a stable body: the dashboard reads `error` and `module` to show an upgrade prompt rather than a plain refusal. */
export class ModuleRequiredException extends HttpException {
  constructor(readonly module: ModuleKey) {
    super({ statusCode: 402, error: 'module_required', module, message: `The "${module}" module is not part of this plan or licence` }, HttpStatus.PAYMENT_REQUIRED);
  }
}

export type LicenseView =
  | { status: 'absent' }
  | { status: 'invalid'; reason: LicenseRejection }
  | { status: LicenseTiming; licensee: string; instance: string; modules: ModuleKey[]; unknownModules: string[]; issuedAt: Date; expiresAt: Date; graceEndsAt: Date };

export interface LicenseOptions {
  /** Raw `SHEEPTRACK_LICENSE_KEY`; empty or missing means no licence. */
  token?: string;
  /** Host name of this instance (from PUBLIC_URL). */
  instance: string;
  publicKey?: string | KeyObject;
  /** Injectable for tests: expiry is judged on every call, not once at startup. */
  now?: () => Date;
}

/** Holds the instance licence: parsed once, judged against the clock at every question. */
export class LicenseService {
  private readonly log = new Logger('License');
  private readonly parsed: { ok: true; claims: LicenseClaims } | { ok: false; reason: LicenseRejection } | null;
  private logged: string | null = null;
  private readonly now: () => Date;

  constructor(private readonly opts: LicenseOptions) {
    this.now = opts.now ?? (() => new Date());
    const token = opts.token?.trim();
    this.parsed = token ? parseLicense(token, { publicKey: opts.publicKey, instance: opts.instance }) : null;
  }

  view(): LicenseView {
    if (!this.parsed) return { status: 'absent' };
    if (!this.parsed.ok) return { status: 'invalid', reason: this.parsed.reason };
    const c = this.parsed.claims;
    const { known, unknown } = splitModules(c.mods);
    return {
      status: licenseTiming(c, this.now()), licensee: c.lic, instance: c.inst, modules: known, unknownModules: unknown,
      issuedAt: new Date(c.iat * 1000), expiresAt: new Date(c.exp * 1000), graceEndsAt: new Date(graceEnd(c)),
    };
  }

  /** Modules the licence grants right now (none once expired and past the grace period). */
  granted(): ModuleKey[] {
    const v = this.view();
    const live = v.status === 'active' || v.status === 'grace';
    return live && 'modules' in v ? v.modules : [];
  }

  grants(key: ModuleKey): boolean {
    const g = this.granted();
    this.logTransition();
    return g.includes(key);
  }

  /** One line at startup, then one each time the state changes (active → grace → expired) without a restart. */
  logStartup(): void {
    this.logged = null;
    this.logTransition(true);
  }

  private logTransition(startup = false): void {
    const v = this.view();
    const mark = v.status === 'invalid' ? `invalid:${v.reason}` : v.status;
    if (this.logged === mark) return;
    this.logged = mark;
    const day = (d: Date) => d.toISOString().slice(0, 10);
    switch (v.status) {
      case 'absent':
        if (startup) this.log.log('No licence key (SHEEPTRACK_LICENSE_KEY): community edition, premium modules are off');
        break;
      case 'invalid':
        this.log.error(`Licence key refused (${v.reason}): premium modules stay off. Check SHEEPTRACK_LICENSE_KEY${v.reason === 'wrong_instance' ? ` (it is bound to another host than ${this.opts.instance})` : ''}`);
        break;
      case 'not_yet_valid':
        this.log.error(`Licence key issued in the future (${day(v.issuedAt)}): check this server's clock. Premium modules stay off`);
        break;
      case 'active':
        this.log.log(`Licence for ${v.licensee}: modules ${v.modules.join(', ') || '(none)'}, valid until ${day(v.expiresAt)}${v.unknownModules.length ? `; unknown to this version: ${v.unknownModules.join(', ')}` : ''}`);
        break;
      case 'grace':
        this.log.warn(`Licence for ${v.licensee} expired on ${day(v.expiresAt)}: modules keep working until ${day(v.graceEndsAt)}, then switch off. Renew the key`);
        break;
      case 'expired':
        this.log.error(`Licence for ${v.licensee} expired on ${day(v.expiresAt)} (grace period over): premium modules are off`);
        break;
    }
  }
}

/**
 * The gate of this server.
 *  - Self-hosted (and multi without Stripe): the instance licence decides, for every organization.
 *  - Hosted offer: the licence of the operator still grants what it lists; otherwise the organization's subscription answers.
 * An organization-less question (instance-wide jobs) can only be granted by the licence.
 */
export class DefaultModuleGate implements ModuleGate {
  constructor(private readonly license: LicenseService, private readonly subscription?: SubscriptionSource | null) {}

  /** Startup report: the state of the licence. */
  describe(): void { this.license.logStartup(); }

  async has(orgId: string | null, key: ModuleKey): Promise<boolean> {
    if (this.license.grants(key)) return true;
    if (!orgId || !this.subscription?.hosted) return false;
    return this.subscription.hasModule(orgId, key);
  }

  async assert(orgId: string | null, key: ModuleKey): Promise<void> {
    if (!(await this.has(orgId, key))) throw new ModuleRequiredException(key);
  }
}
