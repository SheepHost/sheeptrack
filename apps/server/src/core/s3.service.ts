import { Injectable } from '@nestjs/common';
import { HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config.js';

/** Object key partitioned by organization then project (FR-ORG-04). */
export const objectKey = (orgId: string, projectId: string, path: string) => `o/${orgId}/p/${projectId}/${path}`;

@Injectable()
export class S3Service {
  readonly bucket = config.s3.bucket;
  readonly client = new S3Client({
    endpoint: config.s3.endpoint,
    region: config.s3.region,
    forcePathStyle: true, // RustFS / MinIO
    credentials: { accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey },
  });

  put(key: string, body: Buffer, contentType: string, contentEncoding?: string) {
    return this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, ContentEncoding: contentEncoding }));
  }

  async ready(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }
}
