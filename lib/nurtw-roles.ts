/**
 * Who may run NURTW verification checks.
 *
 * Not server-only, so the sidebar can share it. The page and the server action
 * both enforce it.
 */
import type { UserRole } from "@prisma/client";

export const NURTW_VERIFY_ROLES: UserRole[] = [
  "SYSTEM_ADMIN",
  "ADMIN",
  "FIELD_INSPECTOR",
  "VEHICLE_INSPECTION_OFFICER",
];
