import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpException, Inject, Logger, Optional, Param, Post, Put, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { MinRole, SkipRateLimit, Public, Resource, Scope, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import { ANY_RESOURCE } from '../auth/scopes.js';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import type { TenantStore } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { CohortsService } from '../cohorts/cohorts.service.js';
import { DashboardsService } from '../dashboards/dashboards.service.js';
import { ExperimentsService } from '../experiments/experiments.service.js';
import { FlagsService } from '../flags/flags.service.js';
import { HeatmapsService } from '../heatmaps/heatmaps.service.js';
import { IngestService } from '../ingest/ingest.service.js';
import { IssuesService } from '../issues/issues.service.js';
import { MODULE_GATE, type ModuleGate } from '../modules/gate.js';
import { SESSION_SUMMARIZER, type SessionSummarizer } from '../modules/session-summarizer.js';
import { UpdateMcpSettingsDto } from './dto.js';
import { registerGuide } from './guide.js';
import { allowedTools, TOOLS, type ToolCtx } from './tools.js';

const MCP_RPS = 5; // per key, burst 20: an agent loop, not a crawler
const MCP_BURST = 20;

/** What one HTTP request costs: one token per JSON-RPC message (a batch of 10 tool calls costs 10), at least 1. */
export const mcpCost = (body: unknown): number => (Array.isArray(body) ? Math.max(1, body.length) : 1);
const mcpSelect = { mcpEnabled: true, mcpTools: true, mcpWrite: true } as const;

/**
 * Hosted MCP server, stateless Streamable HTTP (one McpServer per request). Authenticated by a private project key
 * (Authorization: Bearer sk_…) through the global AuthGuard, so tenant isolation is the REST API's.
 */
@ApiTags('mcp')
@Controller('mcp')
export class McpController {
  private readonly log = new Logger('Mcp');
  // Keyed by API key id, which only exists for authenticated keys: bounded, no sweep needed.
  private readonly limiter = new RateLimiter();

  constructor(
    private readonly prisma: PrismaService, private readonly analytics: AnalyticsService, private readonly flags: FlagsService,
    private readonly experiments: ExperimentsService, private readonly issues: IssuesService, private readonly ingest: IngestService,
    private readonly cohorts: CohortsService, private readonly dashboards: DashboardsService,
    private readonly heatmaps: HeatmapsService,
    @Inject(MODULE_GATE) private readonly gate: ModuleGate,
    @Optional() @Inject(SESSION_SUMMARIZER) private readonly summarizer: SessionSummarizer | undefined,
  ) {}

  @NoCapability()
  @Post()
  @MinRole('viewer')
  @Scope('read') @Resource(ANY_RESOURCE) @SkipRateLimit() // any read scope gets in; each tool then checks its own resource scope
  async handle(@Tenant() t: TenantStore, @Req() req: Request, @Res() res: Response) {
    const p = t.principal!;
    if (p.kind !== 'api_key' || !t.projectId) throw new ForbiddenException('The MCP endpoint accepts private project API keys only (Authorization: Bearer sk_…)');
    const cost = mcpCost(req.body);
    if (cost > MCP_BURST) throw new BadRequestException(`Too many calls in one request (${cost}): send at most ${MCP_BURST} JSON-RPC messages per request`);
    const wait = this.limiter.take(`mcp:${p.id}`, MCP_RPS, MCP_BURST, Date.now(), cost);
    if (wait) throw new TooManyRequestsException(wait);
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: t.projectId }, select: { ...mcpSelect, publicKey: true } });
    if (!project.mcpEnabled) throw new ForbiddenException('MCP is disabled for this project: an admin can enable it in Settings > AI agents (MCP)');

    const ctx: ToolCtx = {
      t: { ...t, orgId: t.orgId!, projectId: t.projectId }, publicKey: project.publicKey, req,
      analytics: this.analytics, flags: this.flags, experiments: this.experiments, issues: this.issues, ingest: this.ingest,
      cohorts: this.cohorts, dashboards: this.dashboards, heatmaps: this.heatmaps, gate: this.gate, summarizer: this.summarizer,
    };
    const server = new McpServer({ name: 'sheeptrack', version: '1.0.0' });
    const tools = allowedTools(project, p.scopes, { role: t.role, restriction: t.restriction }).filter((x) => x.name !== 'summarize_session' || this.summarizer); // ai_replay lives in the commercial edition
    registerGuide(server, ctx, p.scopes ?? [], tools);
    for (const tool of tools) {
      server.registerTool(tool.name, { description: tool.description, inputSchema: tool.input, annotations: { readOnlyHint: !tool.write && !tool.sideEffects } }, async (args: unknown) => {
        try {
          const out = await tool.run(ctx, args); // runs inside the request's TenantContext (set by AuthGuard)
          return { content: [{ type: 'text' as const, text: JSON.stringify(out) }] };
        } catch (e) {
          if (!(e instanceof HttpException)) this.log.error(`Tool ${tool.name} failed: ${(e as Error).message}`);
          return { isError: true, content: [{ type: 'text' as const, text: e instanceof HttpException ? e.message : 'Internal error' }] };
        }
      });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  /** Stateless server: no SSE stream to open, no session to end (MCP spec: 405). */
  @Get() @Public() @ApiExcludeEndpoint()
  get(@Res() res: Response) { this.notAllowed(res); }

  @Delete() @Public() @ApiExcludeEndpoint()
  delete(@Res() res: Response) { this.notAllowed(res); }

  private notAllowed(res: Response) {
    res.status(405).setHeader('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this MCP server is stateless, use POST' }, id: null });
  }
}

/** MCP settings of a project: everyone reads them, admins change them. */
@ApiTags('mcp')
@Controller('api/v1/projects/:projectId/mcp')
export class McpSettingsController {
  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService,
    @Optional() @Inject(SESSION_SUMMARIZER) private readonly summarizer: SessionSummarizer | undefined,
  ) {}

  @NoCapability()
  @Get()
  async get(@Param('projectId') id: string) {
    return this.view(await this.prisma.project.findUniqueOrThrow({ where: { id }, select: mcpSelect }));
  }

  @MinRole('admin')
  @Capability('manage_project')
  @Put()
  async update(@Tenant() t: TenantStore, @Param('projectId') id: string, @Body() dto: UpdateMcpSettingsDto) {
    const row = await this.prisma.project.update({ where: { id }, data: dto, select: mcpSelect });
    await this.audit.log(t.orgId!, t.principal, 'project.mcp.update', id, { ...dto });
    return this.view(row);
  }

  private view(p: { mcpEnabled: boolean; mcpTools: string[]; mcpWrite: boolean }) {
    // summarize_session needs the commercial edition: not offered when its code is absent.
    const catalog = TOOLS.filter((x) => x.name !== 'summarize_session' || this.summarizer).map((x) => ({ name: x.name, write: x.write, optIn: !!x.optIn }));
    return { ...p, url: `${config.publicUrl}/mcp`, catalog };
  }
}
