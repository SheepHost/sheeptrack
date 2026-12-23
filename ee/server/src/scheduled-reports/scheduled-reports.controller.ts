import { Body, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { Capability, MinRole, ROLE_RANK, Resource, Tenant } from '@sheeptrack/server/auth/decorators.js';
import { IsTimeZone } from '@sheeptrack/server/core/timezone.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { MAX_EXTERNAL_PER_SCHEDULE } from './external.js';
import { MAX_RECIPIENTS, ScheduledReportsService, type Viewer } from './scheduled-reports.service.js';

const FREQUENCIES = ['weekly', 'monthly'] as const;

export class CreateScheduleDto {
  @ApiProperty({ enum: FREQUENCIES }) @IsIn(FREQUENCIES) frequency: 'weekly' | 'monthly';
  @ApiPropertyOptional({ minimum: 1, maximum: 7, description: 'Weekly only: 1 = Monday ... 7 = Sunday. Monthly reports go out on the 1st.' }) @IsOptional() @IsInt() @Min(1) @Max(7) weekday?: number;
  @ApiProperty({ minimum: 0, maximum: 23, description: 'Hour of the day, in `timeZone`' }) @IsInt() @Min(0) @Max(23) hour: number;
  @ApiProperty({ example: 'Europe/Paris', description: 'IANA time zone the day and hour are read in' }) @IsTimeZone() timeZone: string;
  @ApiProperty({ type: [String], description: `User ids of members of the organization (at most ${MAX_RECIPIENTS}). May be empty when externalRecipients is not.` })
  @IsArray() @ArrayMaxSize(MAX_RECIPIENTS) @ArrayUnique() @IsUUID('all', { each: true }) recipients: string[];
  @ApiPropertyOptional({ type: [String], description: `Administrators only: e-mail addresses outside the organization (at most ${MAX_EXTERNAL_PER_SCHEDULE}). Each one gets a confirmation e-mail; nothing else is sent before the owner confirms.` })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_EXTERNAL_PER_SCHEDULE) @IsString({ each: true }) @MaxLength(254, { each: true }) externalRecipients?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}

export class UpdateScheduleDto {
  @ApiPropertyOptional({ enum: FREQUENCIES }) @IsOptional() @IsIn(FREQUENCIES) frequency?: 'weekly' | 'monthly';
  @ApiPropertyOptional({ minimum: 1, maximum: 7 }) @IsOptional() @IsInt() @Min(1) @Max(7) weekday?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 23 }) @IsOptional() @IsInt() @Min(0) @Max(23) hour?: number;
  @ApiPropertyOptional() @IsOptional() @IsTimeZone() timeZone?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(MAX_RECIPIENTS) @ArrayUnique() @IsUUID('all', { each: true }) recipients?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Administrators only: the full new list of outside addresses (left out ones are removed, new ones invited)' })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_EXTERNAL_PER_SCHEDULE) @IsString({ each: true }) @MaxLength(254, { each: true }) externalRecipients?: string[];
  @ApiPropertyOptional({ description: 'false pauses the schedule (allowed without the module); true resumes it from the next slot' }) @IsOptional() @IsBoolean() enabled?: boolean;
}

export class TestReportDto {
  @ApiPropertyOptional({ enum: FREQUENCIES, description: 'Period to show: the last 7 whole days (weekly) or the last whole month (monthly)' }) @IsOptional() @IsIn(FREQUENCIES) frequency?: 'weekly' | 'monthly';
  @ApiPropertyOptional() @IsOptional() @IsTimeZone() timeZone?: string;
}

/**
 * A dashboard sent by e-mail. Members and above manage the schedules (the list shows the recipients' addresses). Listing, pausing and deleting
 * stay open to an organization that lost the module; creating, changing, resuming and testing need it. People outside the organization
 * are added, invited again and removed by administrators only.
 */
@ApiTags('dashboards')
@Resource('dashboards')
@Capability('edit_dashboards') // sending a dashboard by e-mail is part of editing it (the dashboard page hides the button without it)
@Controller('api/v1/projects/:projectId/dashboards/:dashboardId/report-schedules')
export class ScheduledReportsController {
  constructor(private readonly svc: ScheduledReportsService) {}

  /** These routes show and choose people (their e-mail addresses): a signed-in person's business, not an API key's. They are left out of the public API document. */
  private session(t: TenantStore): Viewer {
    if (t.principal?.kind !== 'user') throw new ForbiddenException('Report schedules are managed by signed-in people, not by an API key');
    // Other members' addresses are for administrators, like the organization's member list; everyone else sees them masked.
    const admin = ROLE_RANK[t.role ?? 'viewer'] >= ROLE_RANK.admin;
    return { id: t.principal.id, seeEmails: admin, admin };
  }

  @MinRole('member')
  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('dashboardId') did: string) { return this.svc.list(t.orgId!, pid, did, this.session(t)); }

  /** Members of the organization a report can be sent to. */
  @MinRole('member')
  @Get('candidates')
  @Header('Cache-Control', 'no-store')
  candidates(@Tenant() t: TenantStore) { return this.svc.candidates(t.orgId!, this.session(t)); }

  @MinRole('member')
  @RequireModule('scheduled_reports')
  @Post()
  create(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('dashboardId') did: string, @Body() dto: CreateScheduleDto) {
    return this.svc.create(t.orgId!, pid, did, t.principal, dto, this.session(t));
  }

  /** Sends the report to the signed-in person only, for the period a schedule of that kind would cover now. Changes nothing. */
  @MinRole('member')
  @RequireModule('scheduled_reports')
  @Post('test')
  @HttpCode(200)
  test(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('dashboardId') did: string, @Body() dto: TestReportDto) {
    // The requester's own custom role, as the guard resolved it for this project: the test mail shows them only what they may see.
    return this.svc.sendTest(t.orgId!, pid, did, t.principal, dto, t.restriction ?? null);
  }

  // No RequireModule here: pausing a schedule works without the module, the service asks for it for any other change.
  @MinRole('member')
  @Patch(':id')
  update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('dashboardId') did: string, @Param('id') id: string, @Body() dto: UpdateScheduleDto) {
    return this.svc.update(t.orgId!, pid, did, id, t.principal, dto, this.session(t));
  }

  /** Sends the confirmation e-mail of an outside address again, with a new link. Administrators only, once an hour at most. */
  @MinRole('admin')
  @RequireModule('scheduled_reports')
  @Post(':id/external-recipients/:recipientId/resend')
  @HttpCode(200)
  resend(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('dashboardId') did: string, @Param('id') id: string, @Param('recipientId') rid: string) {
    return this.svc.resendExternal(t.orgId!, pid, did, id, rid, t.principal, this.session(t));
  }

  /** Removes an outside address from the schedule. Administrators only; works without the module, like deleting a schedule. */
  @MinRole('admin')
  @Delete(':id/external-recipients/:recipientId')
  @HttpCode(204)
  async removeExternal(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('dashboardId') did: string, @Param('id') id: string, @Param('recipientId') rid: string) {
    await this.svc.removeExternal(t.orgId!, pid, did, id, rid, t.principal, this.session(t));
  }

  @MinRole('member')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('dashboardId') did: string, @Param('id') id: string) {
    this.session(t);
    await this.svc.remove(t.orgId!, pid, did, id, t.principal);
  }
}
