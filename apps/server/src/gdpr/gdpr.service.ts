import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { AuditService } from '../core/audit.service.js';
import { sha256 } from '../core/crypto.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import { EXPORT_BATCH } from './org-export.js';
import { keysetPages } from './keyset.js';
import type { Principal } from '../core/tenant-context.js';
import { PERSON_ERASURE_HOOK, type PersonErasureHook } from '../modules/person-erasure.js';

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x));
/** Export and erasure read / delete a whole person: far beyond the 10 s default transaction timeout for a heavy user. */
const LONG = { timeout: 300_000 };

/** SEC-05 / UC5: right of access and erasure for one distinct_id and every identity linked to it. */
@Injectable()
export class GdprService {
  private readonly log = new Logger('Gdpr');

  constructor(
    private readonly prisma: PrismaService, private readonly s3: S3Service, private readonly audit: AuditService,
    @Optional() @Inject(PERSON_ERASURE_HOOK) private readonly erasureHook?: PersonErasureHook,
  ) {}

  /** The distinct_id plus transitive identity_links in both directions (anonymous ids merged into it, ids it was merged into), to the fixpoint. */
  private async identities(tx: Tx, projectId: string, distinctId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE ids(id) AS (
        SELECT ${distinctId}::text
        UNION -- not ALL: an id already reached adds no row, so the walk stops at the fixpoint
        SELECT CASE WHEN l.anonymous_id = ids.id THEN l.distinct_id ELSE l.anonymous_id END
        FROM identity_links l JOIN ids ON l.project_id = ${projectId}::uuid AND (l.anonymous_id = ids.id OR l.distinct_id = ids.id))
      SELECT id FROM ids`;
    return rows.map((r) => r.id);
  }

  /**
   * Finds persons of a project by part of the distinct_id or of an email-like trait (any trait whose name contains "mail").
   * `%`, `_` and `\` in the text are matched literally. Returns at most `limit` rows, most recently seen first.
   */
  async searchPersons(orgId: string, projectId: string, q: string, limit = 20) {
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    return this.prisma.withOrg(orgId, async (tx) => {
      const rows = await tx.$queryRaw<{ distinct_id: string; email: string | null; first_seen: Date; last_seen: Date }[]>`
        SELECT p.distinct_id, p.first_seen, p.last_seen,
          (SELECT e.value FROM jsonb_each_text(CASE WHEN jsonb_typeof(p.traits) = 'object' THEN p.traits ELSE '{}'::jsonb END) e WHERE e.key ILIKE '%mail%' ORDER BY e.key LIMIT 1) AS email
        FROM persons p
        WHERE p.project_id = ${projectId}::uuid AND (p.distinct_id ILIKE ${pattern}::text OR EXISTS (
          SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(p.traits) = 'object' THEN p.traits ELSE '{}'::jsonb END) e WHERE e.key ILIKE '%mail%' AND e.value ILIKE ${pattern}::text))
        ORDER BY p.last_seen DESC, p.distinct_id LIMIT ${limit + 1}`;
      return {
        items: rows.slice(0, limit).map((r) => ({ distinctId: r.distinct_id, email: r.email, firstSeen: r.first_seen, lastSeen: r.last_seen })),
        truncated: rows.length > limit,
      };
    });
  }

  /**
   * Right of access. The identities and the small tables are read here (one short transaction); the result is the rest of the JSON document,
   * produced lazily: sessions, replay chunks, AI summaries, comments and events are read page by page, each page in its own short transaction,
   * so memory stays at one page whatever the volume and nothing is held open while the client downloads. Not one snapshot: a row written
   * while the export runs may or may not be in it.
   * Everything held for the person: persons, identity links, sessions and what hangs on a session (replay chunks, AI summary, comments),
   * cohort memberships, events (page views are a projection of the events, not repeated). Consent receipts are keyed by a visitor's consent id,
   * which the server never links to a distinct_id, so they cannot be attributed to a person. Playlist items and replay views only point at a
   * session (the viewer is a user of the organization, not the person), so they carry nothing about the person.
   */
  async exportPerson(orgId: string, projectId: string, distinctId: string): Promise<AsyncGenerator<string>> {
    const head = await this.prisma.withOrg(orgId, async (tx) => {
      const ids = await this.identities(tx, projectId, distinctId);
      const [persons, identityLinks, cohorts] = await Promise.all([
        tx.person.findMany({ where: { projectId, distinctId: { in: ids } } }),
        tx.identityLink.findMany({ where: { projectId, OR: [{ distinctId: { in: ids } }, { anonymousId: { in: ids } }] } }),
        tx.cohortMember.findMany({ where: { distinctId: { in: ids }, cohort: { projectId } }, select: { cohort: { select: { id: true, name: true } } } }),
      ]);
      return { ids, persons, identityLinks, cohorts: cohorts.map((c) => c.cohort) };
    }, LONG);
    return this.personChunks(orgId, projectId, distinctId, head);
  }

  private async *personChunks(orgId: string, projectId: string, distinctId: string, head: { ids: string[]; persons: unknown[]; identityLinks: unknown[]; cohorts: unknown[] }): AsyncGenerator<string> {
    const { ids } = head;
    const mySessions = Prisma.sql`_r.project_id = ${projectId}::uuid AND s.distinct_id = ANY(${ids}::text[])`;
    const fromSession = (table: string) => Prisma.sql`${Prisma.raw(table)} _r JOIN sessions s ON s.project_id = _r.project_id AND s.id = _r.session_id`;
    const pages = (table: string, from: Prisma.Sql, key: string[], select: Prisma.Sql, where: Prisma.Sql) => keysetPages(this.prisma, orgId, { table, from, key, select, where }, EXPORT_BATCH);
    const section = async function* (name: string, pages: AsyncIterable<string[]>) {
      yield `,${JSON.stringify(name)}:[`;
      let first = true;
      for await (const batch of pages) {
        yield (first ? '' : ',') + batch.join(',');
        first = false;
      }
      yield ']';
    };
    const columns = (...names: string[]) => Prisma.sql`(SELECT row_to_json(x)::text FROM (SELECT ${Prisma.join(names.map((n) => Prisma.raw(`_r.${n}`)), ', ')}) x)`;

    yield `{"subject":${JSON.stringify(distinctId)},"distinctIds":${JSON.stringify(ids)},"exportedAt":${JSON.stringify(new Date().toISOString())}`;
    yield `,"persons":${json(head.persons)},"identityLinks":${json(head.identityLinks)}`;
    yield* section('sessions', this.sessionPages(orgId, projectId, ids));
    yield* section('replayChunks', pages('replay_chunks', fromSession('replay_chunks'), ['session_id', 'seq'],
      columns('session_id', 'seq', 'kind', 'bytes', 'first_ts', 'last_ts'), mySessions));
    yield `,"cohorts":${json(head.cohorts)}`;
    yield* section('replayAiSummaries', pages('replay_ai_summaries', fromSession('replay_ai_summaries'), ['session_id'],
      Prisma.sql`row_to_json(_r)::text`, mySessions));
    yield* section('sessionComments', pages('session_comments', fromSession('session_comments'), ['id'],
      columns('id', 'session_id', 'offset_ms', 'text', 'created_at'), mySessions));
    yield* section('events', pages('events', Prisma.sql`events _r`, ['ts', 'id'],
      columns('id', 'ts', 'name', 'distinct_id', 'session_id', 'environment', 'props'),
      Prisma.sql`_r.project_id = ${projectId}::uuid AND _r.distinct_id = ANY(${ids}::text[])`));
    yield ',"eventsTruncated":false}';
  }

  private async *sessionPages(orgId: string, projectId: string, ids: string[]): AsyncGenerator<string[]> {
    let after: string | undefined;
    for (;;) {
      const page = await this.prisma.withOrg(orgId, (tx) => tx.session.findMany({
        where: { projectId, distinctId: { in: ids } }, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }], take: EXPORT_BATCH,
        ...(after === undefined ? {} : { cursor: { projectId_id: { projectId, id: after } }, skip: 1 }),
      }));
      if (!page.length) return;
      yield page.map(json);
      if (page.length < EXPORT_BATCH) return;
      after = page[page.length - 1].id;
    }
  }

  /**
   * Blobs first, then events by batches, then the other rows and the identity links in one last transaction: until it commits,
   * a failed run leaves the links (so the same ids are found again) and the chunk rows (their already deleted blobs are deleted again,
   * which S3 accepts), and repeating the request finishes the job.
   */
  async erasePerson(orgId: string, projectId: string, distinctId: string, actor: Principal | undefined) {
    const { ids, keys } = await this.prisma.withOrg(orgId, async (tx) => {
      const ids = await this.identities(tx, projectId, distinctId);
      const rows = await tx.$queryRaw<{ s3_key: string }[]>`
        SELECT c.s3_key FROM replay_chunks c JOIN sessions s ON s.project_id = c.project_id AND s.id = c.session_id
        WHERE c.project_id = ${projectId}::uuid AND s.distinct_id = ANY(${ids}::text[])`;
      return { ids, keys: rows.map((r) => r.s3_key) };
    }, LONG);
    await this.s3.deleteKeys(keys);

    const ids2 = await this.prisma.withOrg(orgId, (tx) => this.identities(tx, projectId, distinctId)); // links added since the first pass
    const all = [...new Set([...ids, ...ids2])];
    const batched = await this.prisma.deleteBatched(orgId, 'events', 'project_id, ts, id', Prisma.sql`project_id = ${projectId}::uuid AND distinct_id = ANY(${all}::text[])`);
    const deleted = await this.prisma.withOrg(orgId, async (tx) => {
      const chunks = await tx.$executeRaw`DELETE FROM replay_chunks c USING sessions s WHERE c.project_id = s.project_id AND c.session_id = s.id
        AND c.project_id = ${projectId}::uuid AND s.distinct_id = ANY(${all}::text[])`;
      const events = await tx.$executeRaw`DELETE FROM events WHERE project_id = ${projectId}::uuid AND distinct_id = ANY(${all}::text[])`;
      await tx.$executeRaw`UPDATE share_links SET revoked_at = now() WHERE project_id = ${projectId}::uuid AND target_kind = 'replay' AND revoked_at IS NULL
        AND target_id IN (SELECT id FROM sessions WHERE project_id = ${projectId}::uuid AND distinct_id = ANY(${all}::text[]))`;
      const sessions = await tx.$executeRaw`DELETE FROM sessions WHERE project_id = ${projectId}::uuid AND distinct_id = ANY(${all}::text[])`;
      const persons = await tx.person.deleteMany({ where: { projectId, distinctId: { in: all } } });
      const links = await tx.identityLink.deleteMany({ where: { projectId, OR: [{ distinctId: { in: all } }, { anonymousId: { in: all } }] } });
      const cohorts = await tx.cohortMember.deleteMany({ where: { distinctId: { in: all }, cohort: { projectId } } });
      return { identities: all.length, events: batched + events, sessions, replayChunks: chunks, persons: persons.count, identityLinks: links.count, cohortMembers: cohorts.count };
    }, LONG);
    // Copies outside this instance (a module's export bucket) cannot be edited from here: the hook tells the module, and its failure never undoes the erasure.
    await this.erasureHook?.onErased(orgId, projectId, all).catch((e: Error) => this.log.warn(`erasure hook failed: ${e.message}`));
    // The audit trail records that an erasure happened, never the identifier itself.
    await this.audit.log(orgId, actor, 'person.erase', `${projectId}:${sha256(distinctId).slice(0, 16)}`, { ...deleted, blobs: keys.length } as Prisma.InputJsonValue);
    return { ...deleted, blobs: keys.length };
  }
}
