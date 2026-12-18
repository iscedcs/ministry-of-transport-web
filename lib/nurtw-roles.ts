/**
 * Who may run NURTW verification checks.
 *
 * Not server-only, so the sidebar can share it. The page and the server action
 * both enforce it.
 */
import type { UserRole } from "@prisma/client";

/**
 * Who may open the NURTW vehicle figures (/nurtw/figures): the people who
 * report on the sector, plus the two administrators. Inspectors verify; they do
 * not need the totals, and every page view spends the Ministry's shared limit.
 */
export const NURTW_FIGURES_ROLES: UserRole[] = [
  "COMMISSIONER",
  "PERMANENT_SECRETARY",
  "HOD_VIS",
  "HOD_TRANSPORT_OPS",
  "SYSTEM_ADMIN",
  "ADMIN",
];

export const NURTW_VERIFY_ROLES: UserRole[] = [
  "SYSTEM_ADMIN",
  "ADMIN",
  "FIELD_INSPECTOR",
  "VEHICLE_INSPECTION_OFFICER",
];
