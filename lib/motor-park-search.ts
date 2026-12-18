import type { Prisma } from "@prisma/client";

/**
 * The motor park search, shared by the Motor Parks list and its Excel export
 * so "search for Awka, Approved" returns the same parks in both.
 *
 * Matched by WORD, not by letter. Each word the officer types must appear
 * somewhere in the record, so "abba awka" finds Abba Park in Awka South and
 * not every park containing an "a".
 *
 * Two guards keep this off the database's back: a single character is
 * ignored (it would scan the table to return everything), and the number of
 * words is capped, since each one adds an OR group to the query.
 */
export function motorParkSearchFilter(
  search: string | undefined,
): Prisma.MotorParkWhereInput[] | null {
  const terms = (search ?? "")
    .trim()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 5);

  if (terms.length === 0) return null;

  // AND across words, OR across the columns each word may live in.
  return terms.map((term) => ({
    OR: [
      { businessName: { contains: term, mode: "insensitive" } },
      { transportCompanyName: { contains: term, mode: "insensitive" } },
      { cacRegistrationNumber: { contains: term, mode: "insensitive" } },
      { anssidNumber: { contains: term, mode: "insensitive" } },
      { parkId: { contains: term, mode: "insensitive" } },
      { permitNumber: { contains: term, mode: "insensitive" } },
      { townCity: { contains: term, mode: "insensitive" } },
      { lga: { contains: term, mode: "insensitive" } },
      { contactPerson: { contains: term, mode: "insensitive" } },
      { contactPhone: { contains: term } },
    ],
  }));
}
