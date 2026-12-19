import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Req, UploadedFile, UseGuards, UseInterceptors, type CanActivate } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { IsOptional, IsString, Length } from 'class-validator';
import { MinRole, Scope, RateTier, Tenant, NoCapability } from '../auth/decorators.js';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { TenantContext, type TenantStore } from '../core/tenant-context.js';
import { SourcemapsService } from './sourcemaps.service.js';
import { UploadGate } from './upload-gate.js';

export class UploadSourcemapDto {
  @ApiProperty({ description: 'Release / app version the file belongs to (matches the SDK `release` option or app_version)' })
  @IsString() @Length(1, 100) release: string;
  @ApiPropertyOptional({ description: 'Logical file name, e.g. assets/app-1a2b.js.map or mapping.txt; defaults to the uploaded file name' })
  @IsOptional() @IsString() @Length(1, 300) name?: string;
}

const MAX_BYTES = 50 * 1_048_576;

/** Upload by a project key only: a dashboard session is refused before the body is read or validated (it has no project to upload to). */
class ProjectKeyOnly implements CanActivate {
  canActivate(): boolean {
    const t = TenantContext.get();
    if (t.principal?.kind !== 'api_key' || !t.projectId) throw new ForbiddenException('Use a project API key with the "sourcemaps" scope');
    return true;
  }
}

/** Cancels the S3 write when the client is gone or the write alone takes longer than the upload timeout (the body read has its own timer, see UploadGate). */
export function writeSignal(req: Request, timeoutMs: number): AbortSignal {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('Source map write timed out')), timeoutMs);
  timer.unref?.();
  const res = req.res;
  const onClose = () => { if (!res?.writableFinished) ctl.abort(new Error('Client closed the connection')); };
  res?.once('close', onClose);
  ctl.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  res?.once('finish', () => { clearTimeout(timer); res.off('close', onClose); });
  return ctl.signal;
}

/** FR-DBG-03. Private key with the "sourcemaps" scope (one project per key); used by the CLI. */
@ApiTags('sourcemaps')
@Controller('api/v1/sourcemaps')
export class SourcemapsController {
  constructor(private readonly maps: SourcemapsService, private readonly audit: AuditService) {}

  @NoCapability()
  @ApiOperation({ summary: 'Uploads one source map (*.map) or Android mapping.txt for a release: { id, release, file, createdAt }' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['release', 'file'], properties: { release: { type: 'string' }, name: { type: 'string' }, file: { type: 'string', format: 'binary' } } } })
  @Scope('sourcemaps') @RateTier('uploads') // a CI uploads hundreds of files at once: its own, larger bucket (API_UPLOAD_RATE_*); the 50 MB cap and the audit log stay
  @MinRole('viewer') // the key's scope is the permission; keys without "write" resolve to viewer
  @Post()
  @HttpCode(201)
  @UseGuards(ProjectKeyOnly)
  @UseInterceptors(UploadGate, FileInterceptor('file', { limits: { fileSize: MAX_BYTES, files: 1 } }))
  async upload(@Req() req: Request, @Tenant() t: TenantStore, @UploadedFile() file: Express.Multer.File | undefined, @Body() dto: UploadSourcemapDto) {
    if (!t.projectId) throw new ForbiddenException('Use a project API key with the "sourcemaps" scope');
    if (!file) throw new BadRequestException('Multipart field "file" is required');
    const row = await this.maps.upload(t.orgId!, t.projectId, dto.release, dto.name ?? file.originalname, file.buffer, writeSignal(req, config.sourcemapUpload.timeoutMs));
    await this.audit.log(t.orgId!, t.principal, 'sourcemap.upload', row.id, { release: row.release, file: row.file });
    return row;
  }
}

@ApiTags('sourcemaps')
@Controller('api/v1/projects/:projectId/sourcemaps')
export class ProjectSourcemapsController {
  constructor(private readonly maps: SourcemapsService) {}

  @NoCapability()
  @ApiOperation({ summary: 'Uploaded releases: [{ release, files, uploadedAt }]' })
  @Get()
  releases(@Param('projectId') projectId: string) {
    return this.maps.releases(projectId);
  }
}
