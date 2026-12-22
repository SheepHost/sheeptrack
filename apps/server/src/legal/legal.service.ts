import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { MailerService } from '../core/mailer.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { RefusedException } from '../core/refused.exception.js';
import type { Principal } from '../core/tenant-context.js';
import type { Tx } from '../core/prisma.service.js';
import { type LegalDocument, type LegalLanguage, readLegalDocuments } from './legal-documents.js';
import type { AcceptDpaDto, LegalSettingsDto } from './legal.dto.js';
import { acceptanceMail } from './legal-mail.js';

/** Everything but the text (20 KB each): the list of acceptances. */
const SUMMARY = {
  id: true, version: true, documentDate: true, language: true, textSha256: true, legalName: true, address: true, registrationNumber: true, country: true,
  signatoryName: true, signatoryTitle: true, userName: true, userEmail: true, userRole: true, organizationName: true, acceptedAt: true,
} as const;
const NEWEST = [{ acceptedAt: 'desc' as const }, { id: 'desc' as const }];
/** A restart waits this long for the copies still being sent. */
const DRAIN_MS = 10_000;
const day = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? null;

/** Does the acceptance cover the text published now, in the language it was accepted in? */
function covers(last: { version: string; language: string; textSha256: string } | undefined, documents: Record<LegalLanguage, LegalDocument | null>): boolean {
  const now = last && documents[last.language as LegalLanguage];
  return !!now && now.version === last.version && now.sha256 === last.textSha256;
}

/**
 * Data processing agreement between the operator of a hosted instance and its customers. It exists only on a multi-tenant instance
 * whose operator switched it on (Administration > Contracts): a self-hosted instance has no publisher to sign with.
 * The files are read on every call, so a new version is live as soon as it is written.
 */
@Injectable()
export class LegalService {
  private readonly log = new Logger('Legal');
  /** The last warning per file: a missing file is said once, not on every request. */
  private readonly warned = new Set<string>();

  /** Copies being sent: see {@link sendCopy}. */
  private readonly sending = new Set<Promise<void>>();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mailer: MailerService) {}

  /** Tests, and a restart: resolves once the copies are sent, or after DRAIN_MS. */
  async drain() {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.sending]), new Promise((r) => { timer = setTimeout(r, DRAIN_MS); })]);
    clearTimeout(timer);
  }
  async beforeApplicationShutdown() { await this.drain(); }

  read() {
    return readLegalDocuments(config.legalDir, (m) => { if (!this.warned.has(m)) { this.warned.add(m); this.log.warn(m); } });
  }

  private settings() {
    return this.prisma.legalSettings.findUnique({ where: { id: 'default' } });
  }

  async enabled(): Promise<boolean> {
    return config.tenancyMode === 'multi' && !!(await this.settings())?.dpaEnabled;
  }

  private async assertEnabled() {
    if (!(await this.enabled())) throw new NotFoundException('This instance offers no data processing agreement');
  }

  async publicDpa(language: LegalLanguage) {
    await this.assertEnabled();
    const { documents, problem } = await this.read();
    const doc = documents[language];
    if (!doc) throw new NotFoundException('The agreement is not published yet');
    return { ...doc, draft: problem === 'draft' };
  }

  async publicSubprocessors() {
    await this.assertEnabled();
    const { subprocessors } = await this.read();
    if (!subprocessors) throw new NotFoundException('The list is not published yet');
    return { items: subprocessors };
  }

  /**
   * What the organization settings show: the published version, and every acceptance of the organization, newest first. When the operator
   * switches the contract off, an organization that accepted one still finds its signed copies there.
   */
  async forOrganization(orgId: string) {
    if (!(await this.enabled())) {
      const acceptances = config.tenancyMode === 'multi' ? await this.acceptances(orgId) : [];
      if (!acceptances.length) return { available: false as const };
      return { available: true as const, problem: 'missing' as const, documents: { fr: null, en: null }, acceptances, upToDate: false };
    }
    const [{ documents, problem }, acceptances] = await Promise.all([this.read(), this.acceptances(orgId)]);
    return { available: true as const, problem, documents, acceptances, upToDate: covers(acceptances[0], documents) };
  }

  private acceptances(orgId: string) {
    return this.prisma.withOrg(orgId, (tx) => tx.dpaAcceptance.findMany({ where: { organizationId: orgId }, orderBy: NEWEST, select: SUMMARY, take: 100 }));
  }

  /**
   * What the organization has to do: `none` (no contract here, or its final text is not published), `accept` (nothing accepted yet),
   * `renew` (bound by an older version until an owner accepts the new one), `done`. `firstProject`: it must accept before its first project.
   */
  async statusOf(orgId: string) {
    const settings = config.tenancyMode === 'multi' ? await this.settings() : null;
    const none = { state: 'none' as 'none' | 'accept' | 'renew' | 'done', version: null as string | null, deadline: null as string | null, firstProject: false };
    if (!settings?.dpaEnabled) return { available: false, ...none };
    const { documents, problem } = await this.read();
    if (problem) return { available: true, ...none };
    const [last, projects] = await this.prisma.withOrg(orgId, async (tx) => [
      await tx.dpaAcceptance.findFirst({ where: { organizationId: orgId }, orderBy: NEWEST, select: { version: true, language: true, textSha256: true } }),
      await tx.project.count({ where: { organizationId: orgId } }),
    ] as const);
    const state = !last ? 'accept' as const : covers(last, documents) ? 'done' as const : 'renew' as const;
    return { available: true, state, version: documents.fr!.version, deadline: state === 'accept' ? day(settings.dpaDeadline) : null, firstProject: state === 'accept' && projects === 0 };
  }

  /**
   * Before an organization gets its first project key: the contract must be accepted when a final version is published (no visitor data
   * is collected without it). An organization that already has a project is never blocked. `tx` has set the organization.
   */
  async assertFirstProjectAllowed(tx: Tx, orgId: string) {
    if (!(await this.enabled()) || (await this.read()).problem) return;
    if (await tx.project.count({ where: { organizationId: orgId } })) return;
    if (await tx.dpaAcceptance.count({ where: { organizationId: orgId } })) return;
    throw new RefusedException(409, 'dpa_required', 'An owner of the organization must accept the data processing agreement before its first project (Organization > Contracts and privacy)');
  }

  /** One acceptance with its exact text. Kept readable when the operator switches the contract off: it stays the customer's proof. */
  async acceptance(orgId: string, id: string) {
    const row = await this.prisma.withOrg(orgId, (tx) => tx.dpaAcceptance.findFirst({ where: { id, organizationId: orgId }, select: { ...SUMMARY, text: true } }));
    if (!row) throw new NotFoundException();
    return row;
  }

  async accept(orgId: string, principal: Principal & { kind: 'user' }, role: string, dto: AcceptDpaDto) {
    await this.assertEnabled();
    const { documents, problem } = await this.read();
    if (problem) throw new RefusedException(409, problem === 'draft' ? 'dpa_draft' : 'dpa_unavailable', 'The agreement cannot be accepted yet: its final text is not published');
    const doc = documents[dto.language] as LegalDocument;
    if (doc.sha256 !== dto.sha256) throw new RefusedException(409, 'dpa_changed', 'The agreement changed since it was displayed: read the new text, then accept it');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.id }, select: { email: true, name: true } });
    const row = await this.prisma.withOrg(orgId, async (tx) => {
      // One acceptance at a time per organization, so that `previousId` is compared with the real last one; also refuses an organization being deleted.
      const [org] = await tx.$queryRaw<{ name: string }[]>`SELECT name FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
      if (!org) throw new NotFoundException();
      const last = await tx.dpaAcceptance.findFirst({ where: { organizationId: orgId }, orderBy: NEWEST, select: { id: true } });
      if ((last?.id ?? null) !== dto.previousId) throw new RefusedException(409, 'dpa_already_accepted', 'Another acceptance was recorded meanwhile: reload to see it');
      const created = await tx.dpaAcceptance.create({
        data: {
          organizationId: orgId, organizationName: org.name, userId: principal.id, userEmail: user.email, userName: user.name, userRole: role,
          version: doc.version, documentDate: doc.date, language: doc.language, text: doc.text, textSha256: doc.sha256,
          legalName: dto.legalName, address: dto.address, registrationNumber: dto.registrationNumber || null, country: dto.country,
          signatoryName: dto.signatoryName, signatoryTitle: dto.signatoryTitle,
        },
        select: { ...SUMMARY, text: true },
      });
      await this.audit.log(orgId, principal, 'dpa.accept', created.id, {
        version: doc.version, language: doc.language, sha256: doc.sha256, legalName: dto.legalName, address: dto.address, registrationNumber: dto.registrationNumber || null,
        country: dto.country, signatoryName: dto.signatoryName, signatoryTitle: dto.signatoryTitle,
      }, tx);
      return created;
    });
    this.sendCopy(orgId, row, doc);
    /** `mailedTo`: where the copy goes; null when this instance sends no mail. */
    return { id: row.id, mailedTo: this.mailer.configured ? row.userEmail : null };
  }

  /** After the answer: the acceptance stands whatever happens to the message (the copy stays in the organization settings). */
  private sendCopy(orgId: string, row: { id: string; userEmail: string; organizationName: string; acceptedAt: Date; legalName: string; address: string; registrationNumber: string | null; country: string; signatoryName: string; signatoryTitle: string }, doc: LegalDocument) {
    const mail = acceptanceMail({ ...row, language: doc.language, version: doc.version, documentDate: doc.date, sha256: doc.sha256, text: doc.text, organization: row.organizationName, url: `${config.publicUrl}/legal/signed/${orgId}/${row.id}` });
    const p: Promise<void> = Promise.resolve().then(() => this.mailer.send(row.userEmail, mail.subject, mail.text))
      .catch((e: Error) => { this.log.error(`copy of the contract acceptance ${row.id} not sent: ${e.message}`); })
      .finally(() => { this.sending.delete(p); });
    this.sending.add(p);
  }

  // ---- operator ----
  async status() {
    const [{ documents, subprocessors, problem }, settings] = await Promise.all([this.read(), this.settings()]);
    const brief = (d: LegalDocument | null) => d && { version: d.version, date: d.date, sha256: d.sha256 };
    return {
      /** The switch does nothing on a single-tenant instance: the page says so. */
      multiTenant: config.tenancyMode === 'multi', dpaEnabled: config.tenancyMode === 'multi' && !!settings?.dpaEnabled, deadline: day(settings?.dpaDeadline), problem,
      fr: brief(documents.fr), en: brief(documents.en), subprocessors: subprocessors?.length ?? null,
    };
  }

  async updateSettings(principal: Principal & { kind: 'user' }, dto: LegalSettingsDto) {
    if (config.tenancyMode !== 'multi') throw new ConflictException('The agreement exists only on a multi-tenant instance (TENANCY_MODE=multi)');
    const data = { dpaEnabled: dto.dpaEnabled, dpaDeadline: dto.deadline == null ? dto.deadline : new Date(`${dto.deadline}T00:00:00Z`) };
    await this.prisma.$transaction([
      this.prisma.legalSettings.upsert({ where: { id: 'default' }, create: data, update: { ...data, updatedAt: new Date() } }),
      this.prisma.operatorAudit.create({ data: { actor: `user:${principal.id}`, action: 'operator.legal.settings', target: null, metadata: { ...(dto.dpaEnabled === undefined ? {} : { dpaEnabled: dto.dpaEnabled }), ...(dto.deadline === undefined ? {} : { deadline: dto.deadline }) } } }),
    ]);
    return this.status();
  }
}
