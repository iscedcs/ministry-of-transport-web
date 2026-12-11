import type { UserRole } from "@prisma/client";

/**
 * Who gets the staff search: every Ministry and TRACAS role. Applicants and
 * Special Enforcement members use the public verification page.
 *
 * What each of them finds is narrower — see lib/global-search.ts.
 */
export const SEARCH_ROLES: UserRole[] = [
  "COMMISSIONER",
  "PERMANENT_SECRETARY",
  "HOD_PARKS",
  "HOD_VIS",
  "HOD_TRANSPORT_OPS",
  "HOD_PARKS_REVALIDATION",
  "FIELD_INSPECTOR",
  "FINANCE_OFFICER",
  "VEHICLE_INSPECTION_OFFICER",
  "SYSTEM_ADMIN",
  "ADMIN",
  "ICT_OFFICER",
  "ICT_OFFICER_TRACAS",
  "ENUMERATOR",
  "TRACAS_MD",
];
