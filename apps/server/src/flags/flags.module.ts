import { Module } from '@nestjs/common';
import { IngestModule } from '../ingest/ingest.module.js';
import { COHORT_LOOKUP, CohortMembersFallback } from './cohort-lookup.js';
import { FlagsController } from './flags.controller.js';
import { FlagsService } from './flags.service.js';

// Rebind COHORT_LOOKUP to CohortsService (useExisting) once the cohorts module exports one with isMember(cohortId, distinctId).
@Module({
  imports: [IngestModule],
  controllers: [FlagsController],
  providers: [FlagsService, { provide: COHORT_LOOKUP, useClass: CohortMembersFallback }],
  exports: [FlagsService],
})
export class FlagsModule {}
