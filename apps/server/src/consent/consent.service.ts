import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { CATEGORY_KEYS, EXEMPT_MAX_EVENTS_DAYS, csvCell, defaultContent, exemptOn, mergeSettings, normalizeContent, readyTexts, type ConsentContent } from './consent.lib.js';
import type { ConsentConfig, Prisma } from '../generated/prisma/client.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { IngestService } from '../ingest/ingest.service.js';
import type { LogsQuery, UpdateConsentDto } from './dto.js';

const content = (r: Pick<ConsentConfig, 'categories' | 'texts' | 'settings'>) =>
  ({ categories: r.categories, texts: r.texts, settings: r.settings }) as unknown as ConsentContent;
const EXPORT_MAX = 100_000;

@Injectable()
export class ConsentService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly ingest: IngestService) {}

  /** Draft = the row with published_at null (at most one); published = latest row with a publication date. */
  async get(projectId: string) {
    const rows = await this.prisma.tenant((tx) => tx.consentConfig.findMany({ where: { projectId }, orderBy: { version: 'desc' }, take: 100 }));
    const draft = rows.find((r) => !r.publishedAt) ?? null;
    const published = rows.find((r) => r.publishedAt) ?? null;
    const base = draft ?? published;
    return {
      draft, published,
      /** What the editor starts from: the draft, else the published version, else the CNIL-aligned defaults. */
      working: { version: draft?.version ?? (rows[0]?.version ?? 0) + 1, ...(base ? content(base) : defaultContent()) },
      /** Ready-made texts by language, the editor's starting point when a language is added. */
      templates: readyTexts(),
      versions: rows.filter((r) => r.publishedAt).map((r) => ({ version: r.version, publishedAt: r.publishedAt, categories: content(r).categories.map((c) => c.key) })),
    };
  }

  async saveDraft(t: TenantStore, projectId: string, dto: UpdateConsentDto) {
    const { working, draft } = await this.get(projectId);
    const next = normalizeContent({ categories: dto.categories ?? working.categories, texts: dto.texts ?? working.texts, settings: mergeSettings(working.settings, dto.settings) }, working.settings.style);
    const data = { categories: next.categories as unknown as Prisma.InputJsonValue, texts: next.texts as unknown as Prisma.InputJsonValue, settings: next.settings as unknown as Prisma.InputJsonValue };
    const row = await this.prisma.tenant(async (tx) => {
      if (draft) {
        const { count } = await tx.consentConfig.updateMany({ where: { id: draft.id, publishedAt: null }, data });
        if (!count) throw new ConflictException('The draft was published meanwhile, reload');
        return tx.consentConfig.findUniqueOrThrow({ where: { id: draft.id } });
      }
      try {
        return await tx.consentConfig.create({ data: { projectId, organizationId: t.orgId!, version: working.version, ...data } });
      } catch (e) {
        // Only the unique (project, version) violation means another draft won the race: any other failure is a failure.
        if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Another draft was created concurrently, reload');
        throw e;
      }
    });
    await this.audit.log(t.orgId!, t.principal, 'consent.draft', row.id, { version: row.version });
    return row;
  }

  /** Publishes the draft: its version becomes the one served by /i/v1/config; clients re-ask consent (FR-CMP-06). */
  async publish(t: TenantStore, projectId: string) {
    const row = await this.prisma.tenant(async (tx) => {
      const draft = await tx.consentConfig.findFirst({ where: { projectId, publishedAt: null } });
      if (!draft) throw new ConflictException('No draft to publish: save the configuration first');
      normalizeContent(content(draft), content(draft).settings.style); // a stored draft stays publishable even if the rules tightened
      // Turning exempt measurement on: events are kept 760 days at most with it. Refused, not shortened behind the owner's back. A project
      // that already has it on can still edit its banner.
      if (exemptOn(draft)) {
        const before = await tx.consentConfig.findFirst({ where: { projectId, publishedAt: { not: null } }, orderBy: { version: 'desc' }, select: { settings: true } });
        const { retentionEventsDays: days } = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { retentionEventsDays: true } });
        if (days > EXEMPT_MAX_EVENTS_DAYS && !exemptOn(before)) {
          throw new BadRequestException(`This project keeps its events ${days} days, and exempt measurement allows ${EXEMPT_MAX_EVENTS_DAYS} at most: shorten the retention in the project settings first`);
        }
      }
      const { count } = await tx.consentConfig.updateMany({ where: { id: draft.id, publishedAt: null }, data: { publishedAt: new Date() } });
      if (!count) throw new ConflictException('Already published');
      return tx.consentConfig.findUniqueOrThrow({ where: { id: draft.id } });
    });
    this.ingest.invalidate(projectId);
    await this.audit.log(t.orgId!, t.principal, 'consent.publish', row.id, { version: row.version });
    return row;
  }

  // ---------- proof of consent (FR-CMP-05) ----------
  private where(projectId: string, q: LogsQuery): Prisma.ConsentLogWhereInput {
    return {
      projectId,
      ...(q.consentId ? { consentId: q.consentId } : {}),
      ...(q.source ? { source: q.source } : {}),
      ...(q.country ? { country: q.country.toUpperCase() } : {}),
      ...(q.policyVersion !== undefined ? { policyVersion: q.policyVersion } : {}),
      ...(q.from || q.to ? { ts: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
  }

  async logs(projectId: string, q: LogsQuery) {
    const limit = q.limit ?? 50;
    const rows = await this.prisma.tenant((tx) => tx.consentLog.findMany({
      where: this.where(projectId, q), orderBy: [{ ts: 'desc' }, { id: 'desc' }], take: limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    }));
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
  }

  /** `truncated`: more rows matched than EXPORT_MAX; the controller says so in a header (a CSV has no room for a note). */
  async exportCsv(t: TenantStore, projectId: string, q: LogsQuery): Promise<{ csv: string; truncated: boolean }> {
    const lines = [['id', 'ts', 'consent_id', 'policy_version', 'source', 'country', ...CATEGORY_KEYS].join(',')];
    let cursor: string | undefined;
    let truncated = false;
    for (;;) {
      const rows = await this.prisma.tenant((tx) => tx.consentLog.findMany({
        where: this.where(projectId, q), orderBy: [{ ts: 'desc' }, { id: 'desc' }], take: 5000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }));
      for (const r of rows) {
        const c = r.choices as Record<string, boolean>;
        lines.push([r.id, r.ts.toISOString(), r.consentId, r.policyVersion, r.source, r.country, ...CATEGORY_KEYS.map((k) => (k in c ? c[k] : ''))].map(csvCell).join(','));
      }
      if (rows.length < 5000) break;
      cursor = rows[rows.length - 1].id;
      if (lines.length > EXPORT_MAX) {
        // Cap reached on a full page: is there anything after it? (exactly EXPORT_MAX rows is not a truncation)
        truncated = (await this.prisma.tenant((tx) => tx.consentLog.findMany({ where: this.where(projectId, q), orderBy: [{ ts: 'desc' }, { id: 'desc' }], take: 1, cursor: { id: cursor! }, skip: 1, select: { id: true } }))).length > 0;
        break;
      }
    }
    await this.audit.log(t.orgId!, t.principal, 'consent.logs.export', projectId, { rows: lines.length - 1, ...(truncated ? { truncated } : {}) });
    return { csv: lines.join('\r\n') + '\r\n', truncated };
  }
}
