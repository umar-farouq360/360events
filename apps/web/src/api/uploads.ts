import type { MediaUpload, PresignedUpload } from '@360events/shared';
import { api, ApiError } from './client';

/** The API enforces the same limits; checking here saves a round trip. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const IMAGE_TYPES = 'image/jpeg,image/png,image/webp';
export const DOCUMENT_TYPES = `application/pdf,${IMAGE_TYPES}`;

/** Sends the file straight to storage. No cookies go with it: the signed URL is the permission. */
async function put(upload: PresignedUpload, file: File): Promise<void> {
  const failed = new ApiError(0, 'UPLOAD_FAILED', 'The file could not be uploaded. Check your connection and try again.');
  const response = await fetch(upload.uploadUrl, { method: 'PUT', headers: upload.headers, body: file }).catch(() => {
    throw failed;
  });
  if (!response.ok) throw failed;
}

async function presign<T extends PresignedUpload>(path: string, file: File): Promise<T> {
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(0, 'FILE_TOO_LARGE', 'Choose a file of 5 MB or less.');
  return api<T>(path, { method: 'POST', body: { contentType: file.type, sizeBytes: file.size } });
}

/** Returns the public URL to save on the event. */
export async function uploadCoverImage(file: File): Promise<string> {
  const upload = await presign<MediaUpload>('/organizer/media/upload-url', file);
  await put(upload, file);
  return upload.publicUrl;
}

/** Returns the private object key to send with the organizer application. */
export async function uploadKycDocument(file: File): Promise<string> {
  const upload = await presign<PresignedUpload>('/organizer/kyc/upload-url', file);
  await put(upload, file);
  return upload.key;
}
