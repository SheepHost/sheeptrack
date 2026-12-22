import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MinRole, Resource, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { CreateExperimentDto, EstimateExperimentDto, StopExperimentDto, UpdateExperimentDto } from './dto.js';
import { ExperimentsService } from './experiments.service.js';

@ApiTags('experiments')
@Capability('manage_experiments', 'write')
@Resource('experiments')
@Controller('api/v1/projects/:projectId/experiments')
export class ExperimentsController {
  constructor(private readonly svc: ExperimentsService) {}

  @NoCapability()
  @Get() list(@Tenant() t: TenantStore, @Param('projectId') pid: string) { return this.svc.list(t.orgId!, pid); }
  @Post() create(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: CreateExperimentDto) { return this.svc.create(t.orgId!, pid, d, t.principal); }
  /** Before creating: sample per variant and days at the current traffic. Reads only; POST because the goal can be a funnel. */
  @Post('estimate') @HttpCode(200)
  estimate(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: EstimateExperimentDto) { return this.svc.estimate(t.orgId!, pid, d); }
  @NoCapability()
  @Get(':id') get(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.get(t.orgId!, pid, id); }
  @Patch(':id') update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: UpdateExperimentDto) { return this.svc.update(t.orgId!, pid, id, d, t.principal); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { await this.svc.remove(t.orgId!, pid, id, t.principal); }

  @Post(':id/start') start(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.start(t.orgId!, pid, id, t.principal); }

  /** Frequentist (z-test, chi-square, 95 % CI, minimum sample size) and Bayesian (P(best)) results; frozen after stop. */
  @NoCapability()
  @Get(':id/results') results(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.results(t.orgId!, pid, id); }

  /** Changes a production flag when a winner is shipped: owners and admins only (FR-FLG-09). */
  @MinRole('admin') @Post(':id/stop')
  stop(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: StopExperimentDto) { return this.svc.stop(t.orgId!, pid, id, d, t.principal); }
}
