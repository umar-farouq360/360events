import type { AdminPermission, OrganizerStatus, UserRole } from '@360events/shared';

/** The authenticated caller, resolved from the session cookie on every request. */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  roles: UserRole[];
  adminPermissions: AdminPermission[];
  emailVerified: boolean;
  totpEnabled: boolean;
  organizerStatus: OrganizerStatus;
  sessionId: string;
}
