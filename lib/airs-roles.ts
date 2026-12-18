import type { UserRole } from "@prisma/client";

/**
 * AIRS — the Anambra Internal Revenue Service — is an outside agency, not
 * Ministry staff. Its officers get one read-only page (/airs) listing the
 * approved motor parks with the details a revenue office needs: who runs the
 * park, its ASIN, where it is and what it pays. They can download that list as
 * an Excel file. Nothing else.
 *
 * That is enforced in three places, because hiding a link is not a permission:
 *  - proxy.ts       allows an AIRS officer onto /airs and nothing else
 *  - lib/auth.ts    requireAuth() turns an AIRS officer away, so every server
 *                   action and page that only asks "is someone logged in?"
 *                   refuses them; only the AIRS page itself reads the session
 *                   directly
 *  - the sidebar    shows them their own entry only
 */
export const AIRS_ROLE: UserRole = "AIRS_OFFICER";

/**
 * Who may open the AIRS page and download its file. The two administrators
 * can see exactly what AIRS sees, to check it before an account is handed out
 * and to answer "what does AIRS have?".
 */
export const AIRS_PAGE_ROLES: UserRole[] = ["AIRS_OFFICER", "SYSTEM_ADMIN", "ADMIN"];

/** Where an AIRS officer lands, and the only place they may go. */
export const AIRS_HOME = "/airs";

export const isAirsOfficer = (role: UserRole | undefined | null): boolean =>
  role === AIRS_ROLE;
