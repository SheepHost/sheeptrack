import { Controller } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

// Phase 2 stub. Routes under :projectId/:orgId get their tenant from AuthGuard; use prisma.tenant(tx => …).
@ApiTags('live')
@Controller('api/v1/projects/:projectId/live')
export class LiveController {}
