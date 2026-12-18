"use server";

/**
 * NURTW verification. See lib/nurtw.ts for the API and its terms of use.
 */

import { authorize } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { askNurtw, type NurtwCheck, type NurtwResult } from "@/lib/nurtw";
import { NURTW_VERIFY_ROLES } from "@/lib/nurtw-roles";
import { globalSearch, SEARCH_MIN_LENGTH, type SearchSection } from "@/lib/global-search";

const CHECK_NAMES: Record<NurtwCheck["type"], string> = {
  plate: "plate",
  sticker: "sticker",
  combined: "plate and sticker",
  membership: "membership",
};

const clean = (value: unknown, max: number) => {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= max ? text : "";
};

/**
 * What the Ministry's own registers hold under a plate number, to show beside
 * a NURTW plate check. NURTW's answer carries no owner or driver; ours may.
 *
 * Nothing is sent to NURTW here, and this is the Ministry's own data, shown as
 * such. It is the same plate search every officer already has, so it never
 * shows a role a record it could not otherwise reach.
 */
export async function findMinistryRecordsForPlate(
  plateNumber: string,
): Promise<{ ok: true; sections: SearchSection[] } | { ok: false; error: string }> {
  const authz = await authorize(NURTW_VERIFY_ROLES);
  if (!authz.ok) return { ok: false, error: authz.error };

  const plate = clean(plateNumber, 30);
  if (plate.length < SEARCH_MIN_LENGTH) return { ok: true, sections: [] };

  const { results } = await globalSearch(plate, authz.session.role, { plateOnly: true });
  return { ok: true, sections: results };
}

export async function verifyWithNurtw(input: {
  type: NurtwCheck["type"];
  plateNumber?: string;
  stickerCode?: string;
  number?: string;
}): Promise<NurtwResult> {
  const authz = await authorize(NURTW_VERIFY_ROLES);
  if (!authz.ok) return { ok: false, error: authz.error };

  // Sent as written: NURTW normalises plates and reads codes out of QR links.
  const plateNumber = clean(input?.plateNumber, 30);
  const stickerCode = clean(input?.stickerCode, 1000);
  const number = clean(input?.number, 60);

  let check: NurtwCheck;
  switch (input?.type) {
    case "plate":
      if (!plateNumber) return { ok: false, error: "Enter the plate number." };
      check = { type: "plate", plateNumber };
      break;
    case "sticker":
      if (!stickerCode) return { ok: false, error: "Scan or enter the sticker code." };
      check = { type: "sticker", stickerCode };
      break;
    case "combined":
      if (!plateNumber || !stickerCode) {
        return { ok: false, error: "Enter both the plate number and the sticker code." };
      }
      check = { type: "combined", plateNumber, stickerCode };
      break;
    case "membership":
      if (!number) return { ok: false, error: "Enter the membership or card number." };
      check = { type: "membership", number };
      break;
    default:
      return { ok: false, error: "Choose what to check." };
  }

  const result = await askNurtw(check);

  // Who checked, when, and the outcome. Deliberately NOT what was looked up or
  // what came back: NURTW's terms forbid logging it. Their request id is enough
  // to trace a particular check with them.
  if (result.ok) {
    await recordAudit({
      action: "NURTW_VERIFICATION",
      entityType: "NURTW_CHECK",
      entityId: result.answer.requestId || "unknown",
      changeDescription: `NURTW ${CHECK_NAMES[check.type]} check: ${
        result.answer.found ? "match found" : "no match"
      }`,
    });
  }

  return result;
}
