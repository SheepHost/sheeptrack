import { Controller } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

// Phase 2 stub. Routes under :projectId/:orgId get their tenant from AuthGuard; use prisma.tenant(tx => …).
@ApiTags('experiments')
@Controller('api/v1/projects/:projectId/experiments')
export class ExperimentsController {}
