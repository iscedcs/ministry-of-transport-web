/** Who may deactivate or reactivate a motor park or mass transit company. */
import type { UserRole } from "@prisma/client";

export const DEACTIVATION_ROLES: UserRole[] = ["ADMIN", "SYSTEM_ADMIN"];

export type DeactivationKind = "park" | "company";
