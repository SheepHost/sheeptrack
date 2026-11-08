import { Injectable } from '@nestjs/common';
import { BillingService } from '../billing/billing.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service, exportKey, objectKey, orgPrefix } from '../core/s3.service.js';

/** Shared deletion primitives: blobs first (a failure keeps the rows so the operation can be retried), then rows. */
@Injectable()
export class PurgeService {
  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service, private readonly billing: BillingService) {}

  /** Project deletion (FR-ORG-04 layout): replay chunks, sourcemaps, everything under the project prefix. */
  deleteProjectBlobs(orgId: string, projectId: string) {
    return this.s3.deletePrefix(objectKey(orgId, projectId));
  }

  /** Organization deletion (FR-ORG-12): all blobs of the org, exports included. Rows follow in deleteOrganizationRows(). */
  async deleteOrganization(orgId: string) {
    await this.billing.cancelSubscription(orgId); // first: a Stripe failure keeps the org, retried at the next run
    await this.s3.deletePrefix(orgPrefix(orgId));
    await this.s3.deletePrefix(exportKey(orgId));
    await this.prisma.withOrg(orgId, (tx) => tx.$executeRaw`DELETE FROM events WHERE organization_id = ${orgId}::uuid`, { timeout: 300_000 });
    // Everything else hangs off projects/organizations by FK cascade (events have no FK).
    await this.prisma.organization.delete({ where: { id: orgId } });
  }
}
