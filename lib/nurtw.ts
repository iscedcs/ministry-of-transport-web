/**
 * Client for the NURTW Verification API (National Union of Road Transport
 * Workers, Anambra State Council). Verification only: we hold the scope to add
 * vehicles to their register, and deliberately do not use it.
 *
 * Configuration (server environment):
 *   NURTW_API_URL  the API address the Union issued with the token
 *   NURTW_TOKEN    bearer token. Expires after 90 days; replace it in the
 *                  Union's organisation portal.
 *
 * Terms of use that shape this file:
 *  - Answers are never cached or stored, and nothing looked up (plate, sticker,
 *    membership number) or returned is written to our logs.
 *  - A match only means an NURTW record exists. It is not proof of ownership,
 *    roadworthiness, licensing or insurance, and must not be shown as such.
 *  - Limits apply to the whole Ministry, and unusual checking patterns pause our
 *    access. Only check what an officer actually asked about; never loop.
 */
import "server-only";
import { randomUUID } from "node:crypto";

export type NurtwCheck =
  | { type: "plate"; plateNumber: string }
  | { type: "sticker"; stickerCode: string }
  | { type: "combined"; plateNumber: string; stickerCode: string }
  | { type: "membership"; number: string };

export interface NurtwAnswer {
  found: boolean;
  /** NURTW's own wording of what was (or was not) found. */
  statement: string;
  /** NURTW's wording of what a match does not establish. */
  limitation: string;
  requestId: string;
  verifiedAt: string | null;
  fields: { label: string; value: string }[];
}

export type NurtwResult =
  | { ok: true; answer: NurtwAnswer }
  | { ok: false; error: string; reference?: string };

const TIMEOUT_MS = 15_000;

/** Only these are shown. The API may add fields; unknown ones are ignored. */
const FIELD_LABELS: [key: string, label: string][] = [
  ["plate_number", "Plate number"],
  ["vehicle_category", "Vehicle category"],
  ["plate_matches_sticker", "Plate matches sticker"],
  ["sticker_status", "Sticker status"],
  ["attached_at", "Sticker issue date"],
  ["membership_status", "Membership status"],
  ["card_status", "Card status"],
  ["designation", "Designation"],
  ["organizational_unit", "Branch or unit"],
];

const STATUS_FIELDS = new Set(["sticker_status", "membership_status", "card_status"]);

function describe(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value && typeof value === "object") {
    // e.g. a unit given as { name, branch: { name } }. Ids mean nothing to us.
    return Object.entries(value)
      .filter(([key]) => !/(^|_)(id|code)$/i.test(key))
      .map(([, v]) => describe(v))
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

function formatField(key: string, value: unknown): string {
  const text = describe(value);
  if (!text) return "";
  if (key === "attached_at") {
    const date = new Date(text);
    return Number.isNaN(date.getTime())
      ? text
      : date.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "Africa/Lagos",
        });
  }
  if (STATUS_FIELDS.has(key)) {
    const words = text.replace(/_/g, " ").toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return text;
}

function buildRequest(check: NurtwCheck): { path: string; body: Record<string, string> } {
  switch (check.type) {
    case "plate":
      return {
        path: "/api/v1/verification/vehicle/plate",
        body: { plate_number: check.plateNumber },
      };
    case "sticker":
      return {
        path: "/api/v1/verification/sticker/qr",
        body: { sticker_qr_id: check.stickerCode },
      };
    case "combined":
      return {
        path: "/api/v1/verification/vehicle/combined",
        body: { plate_number: check.plateNumber, sticker_qr_id: check.stickerCode },
      };
    case "membership":
      return {
        path: "/api/v1/verification/membership",
        body: { number: check.number },
      };
  }
}

/** The API root, or null when unset or unsafe to send a token to. */
function apiRoot(): string | null {
  const raw = process.env.NURTW_API_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) return null;
    return raw.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  } catch {
    return null;
  }
}

function waitText(retryAfter: string | null): string {
  const seconds = Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return "later";
  if (seconds < 90) return `in ${Math.ceil(seconds)} seconds`;
  if (seconds < 5400) return `in ${Math.ceil(seconds / 60)} minutes`;
  return `in ${Math.ceil(seconds / 3600)} hours`;
}

export async function askNurtw(check: NurtwCheck): Promise<NurtwResult> {
  const token = process.env.NURTW_TOKEN?.trim();
  const root = apiRoot();
  if (!token || !root) {
    console.error(
      `[nurtw] not configured: ${!token ? "NURTW_TOKEN is missing" : "NURTW_API_URL is missing or not https"}`,
    );
    return {
      ok: false,
      error: "NURTW verification is not set up yet. Please tell the System Admin.",
    };
  }

  const { path, body } = buildRequest(check);

  let res: Response;
  let data: Record<string, unknown>;
  try {
    res = await fetch(root + path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Request-ID": `mot-${randomUUID()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    data = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  } catch (err: unknown) {
    console.error(`[nurtw] ${check.type} check did not complete:`, (err as Error)?.name);
    return { ok: false, error: "Could not reach NURTW. Please try again shortly." };
  }

  if (res.ok && (data.result === "MATCH_FOUND" || data.result === "NO_MATCH_FOUND")) {
    const found = data.result === "MATCH_FOUND";
    return {
      ok: true,
      answer: {
        found,
        statement: describe(data.statement),
        limitation: describe(data.limitation),
        requestId: describe(data.request_id) || res.headers.get("x-server-request-id") || "",
        verifiedAt: describe(data.verified_at) || null,
        fields: found
          ? FIELD_LABELS.map(([key, label]) => ({ label, value: formatField(key, data[key]) })).filter(
              (f) => f.value,
            )
          : [],
      },
    };
  }

  const failure = (data.error ?? {}) as { requestId?: string };
  const reference = failure.requestId || res.headers.get("x-server-request-id") || undefined;
  console.error(`[nurtw] ${check.type} check failed: HTTP ${res.status}, reference ${reference ?? "none"}`);

  const usesSticker = check.type === "sticker" || check.type === "combined";
  const error =
    res.status === 400
      ? check.type === "membership"
        ? "NURTW did not accept that number. Check it against the card, it may be mistyped."
        : "NURTW did not accept what was entered. Check it and try again."
      : res.status === 401
        ? "NURTW refused our access. The token may have expired. Please tell the System Admin."
        : res.status === 403
          ? "Our NURTW access does not include this kind of check."
          : res.status === 429
            ? `The NURTW checking limit has been reached. Try again ${waitText(res.headers.get("retry-after"))}.`
            : res.status === 503 && usesSticker
              ? "NURTW cannot check this sticker at the moment. Try the plate number instead."
              : "NURTW could not complete the check. Please try again later.";

  return { ok: false, error, reference };
}
