import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import type { CommentDto, CreatePlaylistDto, UpdatePlaylistDto } from './dto.js';
import { sanitizeFilters } from './replay-workflow.lib.js';

const MAX_PLAYLISTS = 200;
const MAX_COMMENTS = 500;
const AUTHOR = { select: { id: true, name: true, email: true } } as const;

/** Replay workflow: playlists (saved filters / collections), timestamped comments and the per-user seen state. */
@Injectable()
export class ReplayWorkflowService {
  constructor(private readonly prisma: PrismaService) {}

  private async session(tx: Tx, projectId: string, id: string) {
    if (!(await tx.session.findUnique({ where: { projectId_id: { projectId, id } }, select: { id: true } }))) throw new NotFoundException('Session not found');
  }

  // ---- seen state ----
  markViewed(orgId: string, projectId: string, sessionId: string, userId: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      await this.session(tx, projectId, sessionId);
      await tx.sessionView.upsert({
        where: { projectId_userId_sessionId: { projectId, userId, sessionId } },
        create: { projectId, organizationId: orgId, sessionId, userId }, update: { viewedAt: new Date() },
      });
    });
  }

  // ---- comments ----
  comments(orgId: string, projectId: string, sessionId: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      await this.session(tx, projectId, sessionId);
      const rows = await tx.sessionComment.findMany({ where: { projectId, sessionId }, orderBy: [{ offsetMs: 'asc' }, { createdAt: 'asc' }], take: MAX_COMMENTS, include: { author: AUTHOR } });
      return rows.map(toComment);
    });
  }

  addComment(orgId: string, projectId: string, sessionId: string, authorId: string | undefined, d: CommentDto) {
    return this.prisma.withOrg(orgId, async (tx) => {
      await this.session(tx, projectId, sessionId);
      const text = d.text.trim();
      if (!text) throw new BadRequestException('Empty comment');
      // Count and insert under a per-session lock: two requests at MAX_COMMENTS - 1 cannot both pass.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.comments:${projectId}:${sessionId}`}))`;
      if ((await tx.sessionComment.count({ where: { projectId, sessionId } })) >= MAX_COMMENTS) throw new BadRequestException('Too many comments on this session');
      return toComment(await tx.sessionComment.create({ data: { projectId, organizationId: orgId, sessionId, authorId, offsetMs: d.offsetMs, text }, include: { author: AUTHOR } }));
    });
  }

  /** The author, or an admin, may delete a comment. */
  removeComment(orgId: string, projectId: string, sessionId: string, id: string, by: { userId?: string; admin: boolean }) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const c = await tx.sessionComment.findFirst({ where: { id, projectId, sessionId }, select: { authorId: true } });
      if (!c) throw new NotFoundException('Comment not found');
      if (!by.admin && (!by.userId || c.authorId !== by.userId)) throw new ForbiddenException('Only the author or an admin can delete this comment');
      await tx.sessionComment.delete({ where: { id } });
    });
  }

  // ---- playlists ----
  playlists(orgId: string, projectId: string, sessionId?: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const rows = await tx.sessionPlaylist.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: MAX_PLAYLISTS, include: { _count: { select: { items: true } } } });
      const inside = sessionId
        ? new Set((await tx.sessionPlaylistItem.findMany({ where: { projectId, sessionId }, select: { playlistId: true } })).map((i) => i.playlistId))
        : null;
      return rows.map((p) => ({ ...toPlaylist(p), ...(inside ? { contains: inside.has(p.id) } : {}) }));
    });
  }

  createPlaylist(orgId: string, projectId: string, createdBy: string | undefined, d: CreatePlaylistDto) {
    const name = d.name.trim();
    if (!name) throw new BadRequestException('Empty playlist name');
    return this.prisma.withOrg(orgId, async (tx) => {
      // Count and insert under a per-project lock: two requests at MAX_PLAYLISTS - 1 cannot both pass.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.playlists:${projectId}`}))`;
      if ((await tx.sessionPlaylist.count({ where: { projectId } })) >= MAX_PLAYLISTS) throw new BadRequestException(`At most ${MAX_PLAYLISTS} playlists per project`);
      const filters = d.kind === 'filters' ? sanitizeFilters(d.filters) : {};
      const p = await tx.sessionPlaylist.create({ data: { projectId, organizationId: orgId, name, kind: d.kind, filters, createdBy }, include: { _count: { select: { items: true } } } });
      return toPlaylist(p);
    });
  }

  updatePlaylist(orgId: string, projectId: string, id: string, d: UpdatePlaylistDto) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const cur = await tx.sessionPlaylist.findFirst({ where: { id, projectId }, select: { kind: true } });
      if (!cur) throw new NotFoundException('Playlist not found');
      if (d.filters !== undefined && cur.kind !== 'filters') throw new BadRequestException('Only a filters playlist has filters');
      const p = await tx.sessionPlaylist.update({
        where: { id }, data: { name: d.name?.trim() || undefined, filters: d.filters === undefined ? undefined : (sanitizeFilters(d.filters) as Prisma.InputJsonValue) },
        include: { _count: { select: { items: true } } },
      });
      return toPlaylist(p);
    });
  }

  async removePlaylist(orgId: string, projectId: string, id: string) {
    const n = await this.prisma.withOrg(orgId, (tx) => tx.sessionPlaylist.deleteMany({ where: { id, projectId } }));
    if (!n.count) throw new NotFoundException('Playlist not found');
  }

  addItem(orgId: string, projectId: string, playlistId: string, sessionId: string, addedBy: string | undefined) {
    return this.prisma.withOrg(orgId, async (tx) => {
      await this.collection(tx, projectId, playlistId);
      await this.session(tx, projectId, sessionId);
      // ON CONFLICT DO NOTHING: an empty-update upsert is a read then an insert in Prisma, which a concurrent first add can break.
      await tx.sessionPlaylistItem.createMany({ data: [{ playlistId, projectId, organizationId: orgId, sessionId, addedBy }], skipDuplicates: true });
      await tx.sessionPlaylist.update({ where: { id: playlistId }, data: { updatedAt: new Date() } });
    });
  }

  removeItem(orgId: string, projectId: string, playlistId: string, sessionId: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      await this.collection(tx, projectId, playlistId);
      const n = await tx.sessionPlaylistItem.deleteMany({ where: { playlistId, projectId, sessionId } });
      if (!n.count) throw new NotFoundException('Session not in this playlist');
    });
  }

  private async collection(tx: Tx, projectId: string, id: string) {
    const p = await tx.sessionPlaylist.findFirst({ where: { id, projectId }, select: { kind: true } });
    if (!p) throw new NotFoundException('Playlist not found');
    if (p.kind !== 'collection') throw new BadRequestException('Sessions can only be added to a collection');
  }
}

type CommentRow = { id: string; sessionId: string; offsetMs: number; text: string; createdAt: Date; authorId: string | null; author: { id: string; name: string | null; email: string } | null };
const toComment = (c: CommentRow) => ({
  id: c.id, sessionId: c.sessionId, offsetMs: c.offsetMs, text: c.text, createdAt: c.createdAt,
  author: c.author ? { id: c.author.id, name: c.author.name ?? c.author.email } : null,
});

type PlaylistRow = { id: string; name: string; kind: string; filters: unknown; createdBy: string | null; createdAt: Date; updatedAt: Date; _count: { items: number } };
const toPlaylist = (p: PlaylistRow) => ({
  id: p.id, name: p.name, kind: p.kind, filters: p.kind === 'filters' ? sanitizeFilters(p.filters) : {}, createdBy: p.createdBy, createdAt: p.createdAt, updatedAt: p.updatedAt,
  sessionCount: p.kind === 'collection' ? p._count.items : null,
});
