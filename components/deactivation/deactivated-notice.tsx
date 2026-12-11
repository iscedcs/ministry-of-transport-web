/**
 * Shown in place of every page of a deactivated motor park or company, so there
 * is nothing on it to action.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { fmtDateTimeShort } from "@/lib/utils/format";
import { DEACTIVATION_ROLES, type DeactivationKind } from "@/lib/deactivation-roles";
import { ReactivateButton } from "./deactivate-record";

export async function DeactivatedNotice({
  kind,
  record,
}: {
  kind: DeactivationKind;
  record: {
    id: string;
    name: string;
    contactUserId: string | null;
    deactivatedAt: Date;
    deactivatedByUserId: string | null;
    deactivationReason: string | null;
    deactivationSnapshot: unknown;
  };
}) {
  const session = await getSession();
  // An applicant may only see their own.
  const isApplicant = session?.role === "EXTERNAL_APPLICANT";
  if (!session || (isApplicant && record.contactUserId !== session.userId)) notFound();

  const canReactivate = DEACTIVATION_ROLES.includes(session.role);
  const by =
    !isApplicant && record.deactivatedByUserId
      ? await db.user.findUnique({
          where: { id: record.deactivatedByUserId },
          select: { firstName: true, lastName: true },
        })
      : null;

  const snapshot = (record.deactivationSnapshot ?? {}) as {
    anssidNumber?: string;
    asinNumber?: string | null;
    withCompanyId?: string;
  };
  const asin = snapshot.anssidNumber ?? snapshot.asinNumber;
  const list = kind === "park" ? "/motor-parks" : "/fleet-operators";

  return (
    <div className="flex flex-col gap-4 max-w-2xl">
      <Link href={list} className="text-xs text-muted-foreground hover:underline">
        ← Back to {kind === "park" ? "motor parks" : "mass transit"}
      </Link>
      <div className="rounded-2xl border border-destructive/40 bg-destructive/5 p-5 space-y-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-destructive">Deactivated</p>
          <h1 className="text-xl font-bold text-foreground mt-1">{record.name}</h1>
          {asin && <p className="text-sm text-muted-foreground font-mono mt-0.5">ASIN {asin}</p>}
        </div>
        <dl className="space-y-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Reason</dt>
            <dd className="text-foreground">{record.deactivationReason}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">When</dt>
            <dd className="text-foreground">
              {fmtDateTimeShort(record.deactivatedAt)}
              {by && ` by ${by.firstName} ${by.lastName}`}
            </dd>
          </div>
        </dl>
        <p className="text-sm text-muted-foreground">
          {isApplicant
            ? "This record is no longer in use. You can submit a new application."
            : "This record is not in use: it has no valid permit and cannot be processed."}
        </p>
        {canReactivate &&
          (snapshot.withCompanyId ? (
            <Link
              href={`/fleet-operators/${snapshot.withCompanyId}`}
              className="text-sm text-primary hover:underline">
              Deactivated with its mass transit company. Open the company to reactivate it.
            </Link>
          ) : (
            <ReactivateButton kind={kind} id={record.id} />
          ))}
      </div>
    </div>
  );
}
