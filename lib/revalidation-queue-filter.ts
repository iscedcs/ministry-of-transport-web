import type { Prisma } from "@prisma/client";

/**
 * The revalidation queue's tabs and search, in one place so the page and its
 * Excel export always agree about what "the Approved tab, searched for Awka"
 * means.
 */

/** Groups the workflow's many statuses into the tabs staff actually think in. */
export const STATUS_TABS: { value: string; label: string; match: string[] }[] = [
  { value: "", label: "All", match: [] },
  { value: "MASS_TRANSIT", label: "Mass Transit", match: [] },
  { value: "SUBMITTED", label: "Awaiting review", match: ["SUBMITTED", "UNDER_REVIEW"] },
  {
    value: "INSPECTION",
    label: "Inspection",
    match: [
      "PENDING_PS_INSPECTION_APPROVAL",
      "INSPECTION_SCHEDULED",
      "INSPECTION_IN_PROGRESS",
    ],
  },
  {
    value: "APPROVALS",
    label: "In approval",
    match: [
      "INSPECTION_COMPLETED",
      "PENDING_HOD_APPROVAL",
      "PENDING_PS_APPROVAL",
      "PENDING_COMMISSIONER_APPROVAL",
    ],
  },
  { value: "APPROVED", label: "Approved", match: ["APPROVED"] },
  { value: "REJECTED", label: "Rejected", match: ["REJECTED", "REVOKED"] },
];

/** The tab named by `?status=`, or undefined for "All" / anything unknown. */
export function findStatusTab(status: string | undefined) {
  return STATUS_TABS.find((t) => t.value && t.value === status);
}

/**
 * The where clause for a tab + search + LGA. Does not add the inspector
 * scoping — that is about who is looking, not what they asked for.
 */
export function queueWhere(filters: {
  q?: string;
  status?: string;
  lga?: string;
}): Prisma.RevalidationApplicationWhereInput {
  const q = (filters.q ?? "").trim();
  const lga = (filters.lga ?? "").trim();
  const statusTab = findStatusTab(filters.status);

  return {
    ...(filters.status === "MASS_TRANSIT"
      ? { serviceCategory: "MASS_TRANSIT" }
      : statusTab && statusTab.match.length > 0
        ? { status: { in: statusTab.match as Prisma.EnumApplicationStatusFilter["in"] } }
        : {}),
    ...(lga ? { lga } : {}),
    ...(q
      ? {
          OR: [
            { parkName: { contains: q, mode: "insensitive" } },
            { ownerName: { contains: q, mode: "insensitive" } },
            { townCommunity: { contains: q, mode: "insensitive" } },
            { phoneNumber: { contains: q } },
            { asinNumber: { contains: q } },
            { revalidationNumber: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}
