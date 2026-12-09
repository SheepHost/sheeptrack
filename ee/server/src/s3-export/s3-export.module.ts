import { Global, Module } from '@nestjs/common';
import { PERSON_ERASURE_HOOK } from '@sheeptrack/server/modules/person-erasure.js';
import { S3ExportController } from './s3-export.controller.js';
import { S3ExportService } from './s3-export.service.js';

/** Global: the core's erasure service finds the hook by its token without importing this module. */
@Global()
@Module({
  controllers: [S3ExportController],
  providers: [S3ExportService, { provide: PERSON_ERASURE_HOOK, useExisting: S3ExportService }],
  exports: [S3ExportService, PERSON_ERASURE_HOOK],
})
export class S3ExportModule {}
