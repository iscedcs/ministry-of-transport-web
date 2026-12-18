import type { UserRole } from "@prisma/client";

/**
 * Who may download the registers as Excel files. The files hold owners' names
 * and phone numbers for the whole register, so this is the staff who oversee
 * or approve parks, the Finance Officer, and the two administrators —
 * not the field and data-entry roles (inspectors, enumerators, printing).
 *
 * To let another role export, add it here; the pages and routes all read this
 * one list.
 */
export const REGISTER_EXPORT_ROLES: UserRole[] = [
  "COMMISSIONER",
  "PERMANENT_SECRETARY",
  "HOD_PARKS",
  "HOD_PARKS_REVALIDATION",
  "HOD_TRANSPORT_OPS",
  "HOD_VIS",
  "FINANCE_OFFICER",
  "SYSTEM_ADMIN",
  "ADMIN",
];
