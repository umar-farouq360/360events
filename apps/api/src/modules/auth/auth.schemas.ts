import { z } from 'zod';
import { ADMIN_PERMISSIONS, ORGANIZER_STATUSES, USER_ROLES, type PublicUser } from '@360events/shared';

export const publicUserSchema: z.ZodType<PublicUser> = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  phone: z.string().optional(),
  roles: z.array(z.enum(USER_ROLES)),
  adminPermissions: z.array(z.enum(ADMIN_PERMISSIONS)),
  emailVerifiedAt: z.string().nullable(),
  totpEnabled: z.boolean(),
  organizerStatus: z.enum(ORGANIZER_STATUSES),
  anonymizedAt: z.string().nullable(),
  createdAt: z.string(),
});

export const userResponseSchema = z.object({ user: publicUserSchema });
export const okResponseSchema = z.object({ ok: z.literal(true) });
export const totpSetupResponseSchema = z.object({ secret: z.string(), otpauthUrl: z.string() });
