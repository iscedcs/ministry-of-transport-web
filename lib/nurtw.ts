/**
 * Client for the NURTW Verification API (National Union of Road Transport
 * Workers, Anambra State Council). Verification and vehicle totals only: we hold
 * the scope to add vehicles to their register, and deliberately do not use it.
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
 *  - The API is not a directory. No route lists vehicles or members, and none
 *    names a driver. The vehicle totals below are counts and nothing else.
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

type Failure = { ok: false; error: string; reference?: string };

/** What the failing request was, so the message can say something useful. */
type Context = { membership?: boolean; sticker?: boolean; figures?: boolean };

function failureText(status: number, retryAfter: string | null, ctx: Context): string {
  if (status === 400) {
    if (ctx.figures) return "NURTW did not accept those filters. Choose them again.";
    return ctx.membership
      ? "NURTW did not accept that number. Check it against the card, it may be mistyped."
      : "NURTW did not accept what was entered. Check it and try again.";
  }
  if (status === 401) {
    return "NURTW refused our access. The token may have expired. Please tell the System Admin.";
  }
  if (status === 403) {
    return ctx.figures
      ? "Our NURTW access does not include vehicle totals. The Union has to add them to our access."
      : "Our NURTW access does not include this kind of check.";
  }
  if (status === 429) {
    return `The NURTW checking limit has been reached. Try again ${waitText(retryAfter)}.`;
  }
  if (status === 503 && ctx.sticker) {
    return "NURTW cannot check this sticker at the moment. Try the plate number instead.";
  }
  return "NURTW could not complete the request. Please try again later.";
}

/**
 * One call to the API: the answer, or the failure to show the officer. The one
 * place the token is used, and the one place nothing about the request or the
 * answer is logged.
 */
async function send(
  method: "GET" | "POST",
  path: string,
  what: string,
  ctx: Context,
  body?: Record<string, string>,
): Promise<{ ok: true; res: Response; data: Record<string, unknown> } | Failure> {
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

  let res: Response;
  let data: Record<string, unknown>;
  try {
    res = await fetch(root + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Request-ID": `mot-${randomUUID()}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        Accept: "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    data = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  } catch (err: unknown) {
    console.error(`[nurtw] ${what} did not complete:`, (err as Error)?.name);
    return { ok: false, error: "Could not reach NURTW. Please try again shortly." };
  }

  if (res.ok) return { ok: true, res, data };

  const failure = (data.error ?? {}) as { requestId?: string };
  const reference = failure.requestId || res.headers.get("x-server-request-id") || undefined;
  console.error(`[nurtw] ${what} failed: HTTP ${res.status}, reference ${reference ?? "none"}`);
  return {
    ok: false,
    error: failureText(res.status, res.headers.get("retry-after"), ctx),
    reference,
  };
}

export async function askNurtw(check: NurtwCheck): Promise<NurtwResult> {
  const { path, body } = buildRequest(check);
  const sent = await send(
    "POST",
    path,
    `${check.type} check`,
    {
      membership: check.type === "membership",
      sticker: check.type === "sticker" || check.type === "combined",
    },
    body,
  );
  if (!sent.ok) return sent;

  const { res, data } = sent;
  if (data.result === "MATCH_FOUND" || data.result === "NO_MATCH_FOUND") {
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

  // A 200 that is not an answer we know. Say so rather than guess.
  console.error(`[nurtw] ${check.type} check: unrecognised answer`);
  return { ok: false, error: "NURTW sent an answer we could not read. Please try again later." };
}

// ── Vehicle totals ──────────────────────────────────────────────────────────
// Counts only: no vehicle, plate, driver or member is ever named. They are the
// Union's own figure (vehicles it admits to an external total), not ours.

export interface NurtwFilters {
  /** A zone or a branch, never both. */
  zoneId?: string;
  branchId?: string;
  /** A vehicle category's code. */
  vehicleCategory?: string;
  /** "2026", "2026-Q3" or "2026-09". */
  period?: string;
}

export interface NurtwTotal {
  /** "SUPPRESSED" when NURTW holds back a total too small to publish. */
  count: number | "SUPPRESSED";
  /** A filtered total is rounded to this. Null for the exact total. */
  roundedTo: number | null;
  asOf: string | null;
  requestId: string;
  limitation: string;
}

export type NurtwTotalResult = { ok: true; total: NurtwTotal } | Failure;

function toCount(v: unknown): number | "SUPPRESSED" | null {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  if (typeof v === "string" && v.trim().toUpperCase() === "SUPPRESSED") return "SUPPRESSED";
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v);
  return null;
}

/**
 * The number of vehicles NURTW holds. With no filters, the exact total; with
 * any, a filtered total (rounded, or suppressed when small). Each is a request
 * against the Union's shared limit, so callers ask only what an officer chose.
 */
export async function askNurtwTotal(filters: NurtwFilters = {}): Promise<NurtwTotalResult> {
  const query = new URLSearchParams();
  if (filters.zoneId) query.set("zone_id", filters.zoneId);
  if (filters.branchId) query.set("branch_id", filters.branchId);
  if (filters.vehicleCategory) query.set("vehicle_category", filters.vehicleCategory);
  if (filters.period) query.set("period", filters.period);
  const filtered = query.size > 0;

  // The exact total refuses any parameter at all, so it has its own route.
  const path = filtered
    ? `/api/v1/aggregates/vehicles?${query.toString()}`
    : "/api/v1/aggregates/vehicles/total";
  const sent = await send("GET", path, "vehicle total", { figures: true });
  if (!sent.ok) return sent;

  const { res, data } = sent;
  const totals = (data.totals ?? {}) as Record<string, unknown>;
  const count = toCount(totals.vehicle_count ?? data.vehicle_count);
  if (count === null) {
    console.error("[nurtw] vehicle total: unrecognised answer");
    return { ok: false, error: "NURTW sent a figure we could not read. Please try again later." };
  }
  const rounded = Number(data.rounded_to_nearest);
  return {
    ok: true,
    total: {
      count,
      roundedTo: filtered && Number.isFinite(rounded) && rounded > 0 ? rounded : null,
      asOf: describe(data.data_as_of) || null,
      requestId: describe(data.request_id) || res.headers.get("x-server-request-id") || "",
      limitation: describe(data.limitation),
    },
  };
}

export interface NurtwOption {
  value: string;
  label: string;
}

export interface NurtwMetadata {
  zones: NurtwOption[];
  branches: NurtwOption[];
  categories: NurtwOption[];
}

export type NurtwMetadataResult = { ok: true; metadata: NurtwMetadata } | Failure;

/** Reads a list of { id | code, name | label } entries, whatever the API calls them. */
function options(list: unknown, key: "id" | "code"): NurtwOption[] {
  if (!Array.isArray(list)) return [];
  const out: NurtwOption[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      out.push({ value: item, label: item });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const value = describe(key === "code" ? (o.code ?? o.id) : (o.id ?? o.code));
    const label = describe(o.name ?? o.label ?? o.title) || value;
    if (value) out.push({ value, label });
  }
  return out;
}

/** The zones, branches and vehicle categories the totals can be filtered by. */
export async function askNurtwMetadata(): Promise<NurtwMetadataResult> {
  const sent = await send("GET", "/api/v1/metadata/organisation", "organisation metadata", {
    figures: true,
  });
  if (!sent.ok) return sent;

  // Accept the lists whether or not the API wraps them.
  const raw = sent.data;
  const root = (raw.metadata && typeof raw.metadata === "object" ? raw.metadata : raw) as Record<
    string,
    unknown
  >;
  return {
    ok: true,
    metadata: {
      zones: options(root.zones, "id"),
      branches: options(root.branches, "id"),
      categories: options(root.vehicle_categories ?? root.categories, "code"),
    },
  };
}
