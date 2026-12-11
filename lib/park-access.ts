import "server-only";

import { db } from "@/lib/db";
import type { SessionPayload } from "@/lib/session";

/**
 * Whether this person may see or change a park's staff.
 *
 * An applicant may only do so for their own park: one registered to them, one
 * they captured, or a terminal of their mass transit company. Other roles are
 * not restricted to particular parks; each action still checks the role.
 */
export async function canAccessParkStaff(
  session: SessionPayload,
  parkId: string,
): Promise<boolean> {
  if (session.role !== "EXTERNAL_APPLICANT") return true;

  const park = await db.motorPark.findUnique({
    where: { id: parkId },
    select: {
      contactUserId: true,
      capturedByUserId: true,
      terminal: { select: { company: { select: { contactUserId: true } } } },
    },
  });

  return [
    park?.contactUserId,
    park?.capturedByUserId,
    park?.terminal?.company.contactUserId,
  ].includes(session.userId);
}
