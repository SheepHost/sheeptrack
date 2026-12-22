// Creates S3_BUCKET if missing: dev, tests and deploy/selfhost (on Dokploy the operator provisions the bucket).
import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';

const e = process.env;
const s3 = new S3Client({ endpoint: e.S3_ENDPOINT, region: e.S3_REGION ?? 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: e.S3_ACCESS_KEY, secretAccessKey: e.S3_SECRET_KEY } });
const Bucket = e.S3_BUCKET ?? 'sheeptrack';
try {
  await s3.send(new HeadBucketCommand({ Bucket }));
} catch {
  await s3.send(new CreateBucketCommand({ Bucket }));
  console.log(`created bucket ${Bucket}`);
}
