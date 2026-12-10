import { describe, expect, it } from 'vitest';
import { ConsoleEmailProvider, EmailDeliveryError, ResendEmailProvider } from './email';
import { R2StorageProvider } from './r2';
import { createProviders } from './index';
import { loadConfig } from '../config';

describe('ResendEmailProvider', () => {
  const config = { resendApiKey: 're_test', from: '360Events <noreply@360events.ng>' };

  it('POSTs to Resend with bearer auth and the message fields', async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(url), init };
      return new Response('{"id":"1"}', { status: 200 });
    }) as typeof fetch;
    await new ResendEmailProvider(config, { fetchImpl }).send({ to: 'a@b.com', subject: 'Hi', text: 'Body', html: '<p>Body</p>' });
    expect(seen?.url).toBe('https://api.resend.com/emails');
    expect((seen?.init?.headers as Record<string, string>)['Authorization']).toBe('Bearer re_test');
    expect(JSON.parse(String(seen?.init?.body))).toEqual({ from: config.from, to: ['a@b.com'], subject: 'Hi', text: 'Body', html: '<p>Body</p>' });
  });

  it('throws EmailDeliveryError on a non-2xx response or a network failure', async () => {
    const rejecting = (async () => new Response('no', { status: 422 })) as typeof fetch;
    await expect(new ResendEmailProvider(config, { fetchImpl: rejecting }).send({ to: 'a@b.com', subject: 's', text: 't' })).rejects.toBeInstanceOf(EmailDeliveryError);
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(new ResendEmailProvider(config, { fetchImpl: offline }).send({ to: 'a@b.com', subject: 's', text: 't' })).rejects.toBeInstanceOf(EmailDeliveryError);
  });

  it('ConsoleEmailProvider logs instead of sending', async () => {
    const logged: unknown[] = [];
    await new ConsoleEmailProvider({ info: (obj) => logged.push(obj) }).send({ to: 'a@b.com', subject: 's', text: 'code 123456' });
    expect(logged).toHaveLength(1);
  });
});

describe('R2StorageProvider (presigning is offline, no network needed)', () => {
  const provider = new R2StorageProvider({
    accountId: 'acct123',
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'secretexample',
    kycBucket: 'kyc-vault',
    mediaBucket: 'public-media',
    mediaPublicUrl: 'https://media.360events.ng',
  });
  const userId = '11111111-1111-4111-8111-111111111111';

  it('signs a KYC upload URL for the private bucket, binding content type and exact length', async () => {
    const upload = await provider.createKycUploadUrl({ userId, contentType: 'application/pdf', sizeBytes: 123_456 });
    expect(upload.key).toMatch(new RegExp(`^kyc/${userId}/[0-9a-f-]{36}\\.pdf$`));
    const url = new URL(upload.uploadUrl);
    // Virtual-hosted style: the bucket is the first label of the hostname.
    expect(url.host).toBe('kyc-vault.acct123.r2.cloudflarestorage.com');
    expect(url.pathname).toBe(`/${upload.key}`);
    expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    const signedHeaders = url.searchParams.get('X-Amz-SignedHeaders') ?? '';
    expect(signedHeaders).toContain('content-type');
    expect(signedHeaders).toContain('content-length');
    expect(upload.headers).toEqual({ 'Content-Type': 'application/pdf' });
  });

  it('rejects unsupported types and sizes before signing anything', async () => {
    await expect(provider.createKycUploadUrl({ userId, contentType: 'text/html', sizeBytes: 100 })).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE_TYPE' });
    await expect(provider.createKycUploadUrl({ userId, contentType: 'image/png', sizeBytes: 6 * 1024 * 1024 })).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    await expect(provider.createKycUploadUrl({ userId, contentType: 'image/png', sizeBytes: 0 })).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    await expect(provider.createEventMediaUploadUrl({ organizerId: userId, contentType: 'application/pdf', sizeBytes: 100 })).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE_TYPE' });
  });

  it('issues a short-lived download URL only for well-formed KYC keys', async () => {
    const { key } = await provider.createKycUploadUrl({ userId, contentType: 'image/jpeg', sizeBytes: 1000 });
    const download = await provider.createKycDownloadUrl(key, { ttlSeconds: 9999 });
    expect(new URL(download.url).searchParams.get('X-Amz-Expires')).toBe('600');
    for (const bad of ['../etc/passwd', 'kyc/../../x.pdf', 'events/x/y.png', `kyc/${userId}/not-a-uuid.pdf`, '']) {
      await expect(provider.createKycDownloadUrl(bad)).rejects.toMatchObject({ code: 'INVALID_STORAGE_KEY' });
    }
  });

  it('returns a public URL for event media in the media bucket', async () => {
    const media = await provider.createEventMediaUploadUrl({ organizerId: userId, contentType: 'image/webp', sizeBytes: 2000 });
    expect(media.publicUrl).toBe(`https://media.360events.ng/${media.key}`);
    expect(new URL(media.uploadUrl).host).toBe('public-media.acct123.r2.cloudflarestorage.com');
  });
});

describe('createProviders', () => {
  it('answers 503 PROVIDER_NOT_CONFIGURED for Paystack and R2 when credentials are absent', async () => {
    const providers = createProviders(loadConfig({ NODE_ENV: 'development' }), { info: () => undefined });
    expect(() => providers.payments.verifyTransaction('x')).toThrowError(expect.objectContaining({ code: 'PROVIDER_NOT_CONFIGURED', statusCode: 503 }));
    expect(() => providers.storage.createKycDownloadUrl('x')).toThrowError(expect.objectContaining({ code: 'PROVIDER_NOT_CONFIGURED' }));
    await expect(providers.email.send({ to: 'a@b.com', subject: 's', text: 't' })).resolves.toBeUndefined();
  });
});
