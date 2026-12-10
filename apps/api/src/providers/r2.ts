import { randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { R2Config } from '../config';
import { AppError, badRequest } from '../lib/errors';
import type { MediaUpload, PresignedUpload, StorageProvider } from './types';

const MAX_BYTES = 5 * 1024 * 1024;
const UPLOAD_URL_TTL_SECONDS = 300;
const DEFAULT_DOWNLOAD_TTL_SECONDS = 120;
const MAX_DOWNLOAD_TTL_SECONDS = 600;

const KYC_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MEDIA_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** `kyc/<user uuid>/<object uuid>.<ext>`: the only shape a download URL will ever be signed for. */
const KYC_KEY = /^kyc\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(pdf|jpg|png|webp)$/;

function validateUpload(
  allowed: Record<string, string>,
  contentType: string,
  sizeBytes: number,
): string {
  const extension = allowed[contentType];
  if (extension === undefined) {
    throw badRequest('UNSUPPORTED_FILE_TYPE', `Unsupported file type. Allowed: ${Object.keys(allowed).join(', ')}.`);
  }
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_BYTES) {
    throw badRequest('FILE_TOO_LARGE', `Files must be between 1 byte and ${MAX_BYTES / 1024 / 1024} MB.`);
  }
  return extension;
}

/**
 * Cloudflare R2 through its S3-compatible API.
 *  - KYC bucket: PRIVATE. Uploads and downloads only ever happen through short-lived presigned URLs.
 *  - Media bucket: public reads via R2_MEDIA_PUBLIC_URL; writes via presigned PUT.
 * The content type and exact byte length are signed into the upload URL, so a client cannot swap in
 * a different file type or a larger file than it declared.
 */
export class R2StorageProvider implements StorageProvider {
  private readonly client: S3Client;

  constructor(private readonly config: R2Config) {
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      // R2 rejects the CRC32 checksum parameters the SDK adds by default to presigned PUTs.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  private async presignPut(bucket: string, key: string, contentType: string, sizeBytes: number): Promise<PresignedUpload> {
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ContentLength: sizeBytes }),
      { expiresIn: UPLOAD_URL_TTL_SECONDS, signableHeaders: new Set(['content-type', 'content-length']) },
    );
    return {
      key,
      uploadUrl: url,
      headers: { 'Content-Type': contentType },
      expiresAt: new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
    };
  }

  async createKycUploadUrl(input: { userId: string; contentType: string; sizeBytes: number }): Promise<PresignedUpload> {
    const extension = validateUpload(KYC_TYPES, input.contentType, input.sizeBytes);
    const key = `kyc/${input.userId}/${randomUUID()}.${extension}`;
    return await this.presignPut(this.config.kycBucket, key, input.contentType, input.sizeBytes);
  }

  async createKycDownloadUrl(key: string, options: { ttlSeconds?: number } = {}): Promise<{ url: string; expiresAt: string }> {
    if (!KYC_KEY.test(key)) throw new AppError('INVALID_STORAGE_KEY', 'Invalid document reference.', 400);
    const ttl = Math.min(Math.max(options.ttlSeconds ?? DEFAULT_DOWNLOAD_TTL_SECONDS, 1), MAX_DOWNLOAD_TTL_SECONDS);
    const url = await getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.config.kycBucket, Key: key }), {
      expiresIn: ttl,
    });
    return { url, expiresAt: new Date(Date.now() + ttl * 1000).toISOString() };
  }

  async createEventMediaUploadUrl(input: { organizerId: string; contentType: string; sizeBytes: number }): Promise<MediaUpload> {
    const extension = validateUpload(MEDIA_TYPES, input.contentType, input.sizeBytes);
    const key = `events/${input.organizerId}/${randomUUID()}.${extension}`;
    const upload = await this.presignPut(this.config.mediaBucket, key, input.contentType, input.sizeBytes);
    return { ...upload, publicUrl: `${this.config.mediaPublicUrl}/${key}` };
  }
}
