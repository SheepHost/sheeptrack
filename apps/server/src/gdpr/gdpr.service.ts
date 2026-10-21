import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { AuditService } from '../core/audit.service.js';
import { sha256 } from '../core/crypto.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import type { Principal } from '../core/tenant-context.js';

const MAX_EXPORT_EVENTS = 100_000;

/** SEC-05 / UC5: right of access and erasure for one distinct_id and every identity linked to it. */
@Injectable()
export class GdprService {
  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service, private readonly audit: AuditService) {}

  /** The distinct_id plus transitive identity_links in both directions (anonymous ids merged into it, ids it was merged into). */
  private async identities(tx: Tx, projectId: string, distinctId: string): Promise<string[]> {
    const ids = new Set([distinctId]);
    for (let round = 0; round < 5; round++) {
      const links = await tx.identityLink.findMany({
        where: { projectId, OR: [{ distinctId: { in: [...ids] } }, { anonymousId: { in: [...ids] } }] }, select: { anonymousId: true, distinctId: true },
      });
      const before = ids.size;
      for (const l of links) { ids.add(l.anonymousId); ids.add(l.distinctId); }
      if (ids.size === before) break;
    }
    return [...ids];
  }

  async exportPerson(orgId: string, projectId: string, distinctId: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const ids = await this.identities(tx, projectId, distinctId);
      const [persons, identityLinks, sessions, chunks, cohorts, events] = await Promise.all([
        tx.person.findMany({ where: { projectId, distinctId: { in: ids } } }),
        tx.identityLink.findMany({ where: { projectId, OR: [{ distinctId: { in: ids } }, { anonymousId: { in: ids } }] } }),
        tx.session.findMany({ where: { projectId, distinctId: { in: ids } }, orderBy: { startedAt: 'asc' } }),
        tx.$queryRaw<{ session_id: string; seq: number; kind: string; bytes: number; first_ts: Date; last_ts: Date }[]>`
          SELECT c.session_id, c.seq, c.kind, c.bytes, c.first_ts, c.last_ts FROM replay_chunks c JOIN sessions s ON s.project_id = c.project_id AND s.id = c.session_id
          WHERE c.project_id = ${projectId}::uuid AND s.distinct_id = ANY(${ids}::text[]) ORDER BY c.session_id, c.seq`,
        tx.cohortMember.findMany({ where: { distinctId: { in: ids }, cohort: { projectId } }, select: { cohort: { select: { id: true, name: true } } } }),
        tx.$queryRaw<{ id: string; ts: Date; name: string; distinct_id: string; session_id: string | null; environment: string; props: unknown }[]>`
          SELECT id, ts, name, distinct_id, session_id, environment, props FROM events
          WHERE project_id = ${projectId}::uuid AND distinct_id = ANY(${ids}::text[]) ORDER BY ts LIMIT ${MAX_EXPORT_EVENTS + 1}`,
      ]);
      return {
        subject: distinctId, distinctIds: ids, exportedAt: new Date().toISOString(),
        persons, identityLinks, sessions, replayChunks: chunks, cohorts: cohorts.map((c) => c.cohort),
        events: events.slice(0, MAX_EXPORT_EVENTS), eventsTruncated: events.length > MAX_EXPORT_EVENTS,
      };
    });
  }

  /** Blobs first (a failure leaves every row in place so the request can simply be repeated), then rows in one transaction. */
  async erasePerson(orgId: string, projectId: string, distinctId: string, actor: Principal | undefined) {
    const { ids, keys } = await this.prisma.withOrg(orgId, async (tx) => {
      const ids = await this.identities(tx, projectId, distinctId);
      const rows = await tx.$queryRaw<{ s3_key: string }[]>`
        SELECT c.s3_key FROM replay_chunks c JOIN sessions s ON s.project_id = c.project_id AND s.id = c.session_id
        WHERE c.project_id = ${projectId}::uuid AND s.distinct_id = ANY(${ids}::text[])`;
      return { ids, keys: rows.map((r) => r.s3_key) };
    });
    await this.s3.deleteKeys(keys);

    const deleted = await this.prisma.withOrg(orgId, async (tx) => {
      const ids2 = await this.identities(tx, projectId, distinctId); // links added since the first pass
      const all = [...new Set([...ids, ...ids2])];
      const chunks = await tx.$executeRaw`DELETE FROM replay_chunks c USING sessions s WHERE c.project_id = s.project_id AND c.session_id = s.id
        AND c.project_id = ${projectId}::uuid AND s.distinct_id = ANY(${all}::text[])`;
      const events = await tx.$executeRaw`DELETE FROM events WHERE project_id = ${projectId}::uuid AND distinct_id = ANY(${all}::text[])`;
      const sessions = await tx.$executeRaw`DELETE FROM sessions WHERE project_id = ${projectId}::uuid AND distinct_id = ANY(${all}::text[])`;
      const persons = await tx.person.deleteMany({ where: { projectId, distinctId: { in: all } } });
      const links = await tx.identityLink.deleteMany({ where: { projectId, OR: [{ distinctId: { in: all } }, { anonymousId: { in: all } }] } });
      const cohorts = await tx.cohortMember.deleteMany({ where: { distinctId: { in: all }, cohort: { projectId } } });
      return { identities: all.length, events, sessions, replayChunks: chunks, persons: persons.count, identityLinks: links.count, cohortMembers: cohorts.count };
    }, );
    // The audit trail records that an erasure happened, never the identifier itself.
    await this.audit.log(orgId, actor, 'person.erase', `${projectId}:${sha256(distinctId).slice(0, 16)}`, { ...deleted, blobs: keys.length } as Prisma.InputJsonValue);
    return { ...deleted, blobs: keys.length };
  }
}
