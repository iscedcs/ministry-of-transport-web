/**
 * Motor Park Detail Page — Ministry of Transport Platform
 * STORY-023 (partial) | FR-011 through FR-019
 *
 * Hub page for a single motor park application.
 * Shows: full application details, inspection history, fee history,
 *        and role-based action buttons that advance the workflow.
 *
 * Role matrix:
 *  EXTERNAL_APPLICANT   — view own park + "Request Re-Inspection" (after PTB issued)
 *  HOD_PARKS / HOD_VIS  — view all + "Schedule Inspection" button
 *  FIELD_INSPECTOR      — view assigned + "Submit Inspection Report"
 *  COMMISSIONER / PS    — view all + "Issue Permit to Build" / "Issue Final Approval"
 *  FINANCE_OFFICER      — view all
 */

import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { DeactivateRecord } from "@/components/deactivation/deactivate-record";
import { DEACTIVATION_ROLES } from "@/lib/deactivation-roles";
import { getRevalidationForPark } from "@/lib/park-approval-origin";
import { OwnerCompletionPanel } from "@/components/field-capture/owner-completion-panel";
import {
  getMotorPark,
  verifyDocument,
  type MotorParkDetail,
} from "@/app/actions/motor-park";
import { StatusPill } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { RowGrid as Row } from "@/components/ui/row";
import { fmtDateShort as fmt, formatNaira as naira } from "@/lib/utils/format";
import {
  FileText,
  Download,
  Eye,
  ExternalLink,
  ShieldCheck,
  Users,
} from "lucide-react";
import { MotorParkWorkflowActions } from "./motor-park-workflow-actions";
import { MotorParkInspectionTeam } from "@/components/motor-park/inspection-team";
import { ScheduleInspectionInline } from "@/components/motor-park/schedule-inspection-inline";
import { canSchedule as canScheduleInspectionRole } from "@/lib/workflow-roles";
import {
  parseTerminalChecklist,
  TERMINAL_SECTION_TITLES,
} from "@/lib/terminal-checklist";

// ── Status-based workflow actions ──────────────────────────────────────────────

function ActionBar({
  park,
  role,
  currentUserId,
  revalidationId,
}: {
  park: MotorParkDetail;
  role: string;
  currentUserId: string;
  /** Set when this park's approval came from the revalidation chain. */
  revalidationId?: string | null;
}) {
  const status = park.applicationStatus;

  const pendingApplicationFee = park.fees?.find(
    (f) => f.feeType === "APPLICATION" && f.status === "PENDING",
  );
  // INSPECTION_COMPLETED used to be schedulable too, which is why HOD
  // Operations kept seeing "Schedule Inspection" instead of the
  // recommendation form once a report was filed — this is the lead's job to
  // report on, not a stage to reschedule. REJECTED is still here so a
  // returned application can go round again, matching mass transit.
  const canSchedule =
    canScheduleInspectionRole(role) &&
    ["SUBMITTED", "UNDER_REVIEW", "REJECTED"].includes(status) &&
    !pendingApplicationFee;

  // Only the lead files the report — the rest of the team leaves a comment.
  // This used to check only the role and the status, so any field inspector
  // could open and file a report that was not theirs to file.
  const canInspect =
    role === "FIELD_INSPECTOR" &&
    status === "INSPECTION_SCHEDULED" &&
    park.inspections.some((i) => i.status === "SCHEDULED") &&
    park.inspectorTeam.some((m) => m.userId === currentUserId && m.isLead);

  // Matches issuePermitToBuild's own gate (PENDING_COMMISSIONER_APPROVAL,
  // Commissioner only) — this used to show at INSPECTION_COMPLETED, before
  // HOD Operations, HOD Parks Revalidation or the PS had even seen it, and
  // to the PS too, who the action itself does not allow.
  const canIssuePTB =
    role === "COMMISSIONER" && status === "PENDING_COMMISSIONER_APPROVAL";

  const canIssueFinal =
    ["COMMISSIONER", "PERMANENT_SECRETARY"].includes(role) &&
    status === "PENDING_APPROVAL";

  const canRequestReinspection =
    role === "EXTERNAL_APPLICANT" &&
    status === "APPROVED" &&
    park.permitStatus === "ACTIVE";

  const canUploadDocuments =
    role === "EXTERNAL_APPLICANT" &&
    ["SUBMITTED", "UNDER_REVIEW"].includes(status) &&
    !(park.cacDocumentId || park.landOwnershipDocId);

  const canInitiateRevalidation =
    ["HOD_PARKS", "COMMISSIONER", "PERMANENT_SECRETARY"].includes(role) &&
    park.permitStatus === "ACTIVE";

  const pendingFee = park.fees?.find((f) => f.status === "PENDING");

  const canAssessFees =
    [
      "FINANCE_OFFICER",
      "COMMISSIONER",
      "PERMANENT_SECRETARY",
      "HOD_PARKS",
    ].includes(role) &&
    !["REVOKED", "REJECTED"].includes(status) &&
    !pendingFee;
  const canPayFee = role === "EXTERNAL_APPLICANT" && !!pendingFee;

  // Matches issueTemporalApproval's own gate — Commissioner only, and only
  // once the full chain has run.
  const canIssueTemporal =
    role === "COMMISSIONER" && status === "PENDING_COMMISSIONER_APPROVAL";

  const canDownloadTemporal = status === "TEMPORAL_APPROVAL";

  const canRevoke =
    ["COMMISSIONER", "PERMANENT_SECRETARY"].includes(role) &&
    park.permitStatus === "ACTIVE";

  const isApprovedPark =
    status === "APPROVED" ||
    status === "TEMPORAL_APPROVAL" ||
    park.permitStatus === "ACTIVE" ||
    !!park.approvedAt;

  const canManageStaff =
    isApprovedPark &&
    [
      "EXTERNAL_APPLICANT",
      "HOD_PARKS",
      "HOD_TRANSPORT_OPS",
      "HOD_PARKS_REVALIDATION",
      "COMMISSIONER",
      "PERMANENT_SECRETARY",
      "SYSTEM_ADMIN",
      "ADMIN",
      "ENUMERATOR",
    ].includes(role);

  const pendingInspection = park.inspections.find(
    (i) => i.status === "SCHEDULED",
  );

  const canEdit = [
    "ADMIN",
    "SYSTEM_ADMIN",
    "HOD_PARKS",
    "HOD_TRANSPORT_OPS",
    "HOD_PARKS_REVALIDATION",
    "COMMISSIONER",
    "PERMANENT_SECRETARY",
    "ENUMERATOR",
  ].includes(role);

  if (
    !canEdit &&
    !canSchedule &&
    !canInspect &&
    !canIssuePTB &&
    !canIssueFinal &&
    !canRequestReinspection &&
    !canUploadDocuments &&
    !canInitiateRevalidation &&
    !canAssessFees &&
    !canPayFee &&
    !canRevoke &&
    !canIssueTemporal &&
    !canDownloadTemporal &&
    !canManageStaff
  ) {
    return null;
  }

  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm text-primary">
          Available Actions
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-3">
        {canSchedule && (
          <ScheduleInspectionInline parkId={park.id} currentUserId={currentUserId} />
        )}
        {canInspect && pendingInspection && (
          <Button asChild size="sm">
            <Link
              href={`/motor-parks/${park.id}/inspect/${pendingInspection.id}`}>
              Submit Inspection Report
            </Link>
          </Button>
        )}
        {canIssuePTB && (
          <Button asChild size="sm">
            <Link href={`/motor-parks/${park.id}/issue-permit`}>
              Issue Permit to Build
            </Link>
          </Button>
        )}
        {canIssueTemporal && (
          <Button asChild size="sm">
            <Link href={`/motor-parks/${park.id}/issue-temporal-approval`}>
              Issue Temporary Approval
            </Link>
          </Button>
        )}
        {canDownloadTemporal && !revalidationId && (
          <Button
            asChild
            size="sm"
            variant="outline"
            className="border-primary text-primary hover:bg-primary/10">
            <Link
              href={`/motor-parks/${park.id}/temporal-certificate`}
              target="_blank">
              <Download className="w-4 h-4 mr-2" /> Download Temporary
              Certificate
            </Link>
          </Button>
        )}
        {revalidationId && (
          <Button
            asChild
            size="sm"
            variant="outline"
            className="border-primary text-primary hover:bg-primary/10">
            <Link
              href={`/revalidation/${revalidationId}/certificate`}
              target="_blank">
              <Download className="w-4 h-4 mr-2" /> Approval letter
            </Link>
          </Button>
        )}
        {revalidationId && (
          <Button
            asChild
            size="sm"
            variant="outline"
            className="border-primary text-primary hover:bg-primary/10">
            <Link
              href={`/revalidation/${revalidationId}/park-certificate`}
              target="_blank">
              <Download className="w-4 h-4 mr-2" /> Park Revalidation Certificate
            </Link>
          </Button>
        )}
        {!revalidationId && (status === "APPROVED" || status === "TEMPORAL_APPROVAL") && (
          <>
            <Button
              asChild
              size="sm"
              variant="outline"
              className="border-primary text-primary hover:bg-primary/10">
              <Link href={`/motor-parks/${park.id}/approval-letter`} target="_blank">
                <Download className="w-4 h-4 mr-2" /> Approval letter
              </Link>
            </Button>
            <Button
              asChild
              size="sm"
              variant="outline"
              className="border-primary text-primary hover:bg-primary/10">
              <Link href={`/motor-parks/${park.id}/park-certificate`} target="_blank">
                <Download className="w-4 h-4 mr-2" /> Park Registration Certificate
              </Link>
            </Button>
          </>
        )}
        {canIssueFinal && !revalidationId && (
          <Button asChild size="sm">
            <Link href={`/motor-parks/${park.id}/issue-final-approval`}>
              Issue Final Approval
            </Link>
          </Button>
        )}
        {canUploadDocuments && (
          <Button asChild size="sm" variant="outline">
            <Link href={`/motor-parks/${park.id}/upload-documents`}>
              Upload Documents
            </Link>
          </Button>
        )}
        {canManageStaff && (
          <Button
            asChild
            size="sm"
            variant="outline"
            className="border-primary text-primary hover:bg-primary/10">
            <Link href={`/motor-parks/${park.id}/staff`}>
              <Users className="w-4 h-4 mr-2" />
              Manage Park Staff
            </Link>
          </Button>
        )}
        {canInitiateRevalidation && (
          <Button asChild size="sm" variant="outline">
            <Link href={`/motor-parks/${park.id}/initiate-revalidation`}>
              Initiate Revalidation
            </Link>
          </Button>
        )}
        {canRequestReinspection && (
          <Button asChild size="sm" variant="outline">
            <Link href={`/motor-parks/${park.id}/request-reinspection`}>
              Request Re-Inspection
            </Link>
          </Button>
        )}
        {canAssessFees && (
          <Button asChild size="sm" variant="outline">
            <Link href={`/motor-parks/${park.id}/assess-fees`}>
              Record Fee / Levy
            </Link>
          </Button>
        )}
        {canPayFee && pendingFee && (
          <Button asChild size="sm">
            <Link href={`/motor-parks/${park.id}/pay?feeId=${pendingFee.id}`}>
              Pay Fee
            </Link>
          </Button>
        )}
        {canEdit && (
          <Button asChild size="sm" variant="outline" className="border-border">
            <Link href={`/motor-parks/${park.id}/edit`}>
              <FileText className="w-3.5 h-3.5 mr-1.5" />
              Edit Application
            </Link>
          </Button>
        )}
        {canRevoke && (
          <Button asChild size="sm" variant="destructive">
            <Link href={`/motor-parks/${park.id}/revoke`}>Revoke Permit</Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

// ── Inspection history ─────────────────────────────────────────────────────────

function InspectionHistory({
  inspections,
  proximity,
}: {
  inspections: MotorParkDetail["inspections"];
  proximity?: {
    nearPublicPark: boolean | null;
    publicParkDistanceM: number | null;
    nearMajorRoad: boolean | null;
    majorRoadDistanceM: number | null;
    nearIntersection: boolean | null;
    intersectionDistanceM: number | null;
    proximityVerdict: string | null;
    proximityNotes: string | null;
  };
}) {
  if (inspections.length === 0) {
    return (
      <p className="text-sm text-muted-foreground py-2">
        No inspections recorded yet.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {inspections.map((ins) => {
        const checklist = parseTerminalChecklist(ins.inspectionChecklist);
        const evidence = Array.isArray(ins.evidenceUrls)
          ? (ins.evidenceUrls as { url?: string; caption?: string }[])
          : [];
        return (
        <div
          key={ins.id}
          className="flex flex-col gap-1 p-3 rounded-lg border border-border/50 bg-secondary/30">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-sm font-medium">
              {ins.inspectionType.replace(/_/g, " ")} Inspection
            </span>
            <StatusPill status={ins.status} />
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 mt-1">
            <span className="text-xs text-muted-foreground">
              Scheduled: {fmt(ins.scheduledDate)}
            </span>
            {ins.completedAt && (
              <span className="text-xs text-muted-foreground">
                Completed: {fmt(ins.completedAt)}
              </span>
            )}
            <span className="text-xs text-muted-foreground col-span-2">
              Inspector: {ins.assignedTo.firstName} {ins.assignedTo.lastName}
            </span>
            {ins.recommendedAction && (
              <span className="text-xs text-muted-foreground col-span-2">
                Recommendation:{" "}
                <span className="text-foreground font-medium">
                  {ins.recommendedAction}
                </span>
              </span>
            )}
            {ins.overallAssessment && (
              <p className="text-xs text-muted-foreground col-span-2 mt-1 italic">
                &ldquo;{ins.overallAssessment}&rdquo;
              </p>
            )}

            {(checklist.length > 0 || evidence.length > 0) && (
              <div className="col-span-2 mt-3 pt-3 border-t border-border/30">
                <details className="group">
                  <summary className="flex items-center justify-between text-xs font-semibold text-primary cursor-pointer hover:underline list-none select-none">
                    <span>
                      View Checklist & Evidence
                      {checklist.length > 0 ? ` (${checklist.length} items)` : ""}
                    </span>
                    <span className="transition-transform duration-200 group-open:rotate-180">
                      ▼
                    </span>
                  </summary>
                  <div className="mt-3 flex flex-col gap-3 pl-2 border-l-2 border-primary/20">
                    {Object.entries(TERMINAL_SECTION_TITLES).map(
                      ([section, title]) => {
                        const items = checklist.filter(
                          (i) => i.section === section,
                        );
                        if (items.length === 0) return null;
                        return (
                          <div key={section} className="flex flex-col gap-1.5">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                              {title}
                            </p>
                            {items.map((item) => (
                              <div
                                key={item.key}
                                className="flex flex-col gap-1 p-2.5 rounded bg-background border border-border/40 text-xs">
                                <div className="flex items-start justify-between gap-4">
                                  <span className="font-medium text-foreground">
                                    {item.label}
                                  </span>
                                  <VerdictBadge verified={item.verified} />
                                </div>
                                <span className="text-[11px] text-muted-foreground">
                                  Declared: {item.declared}
                                </span>
                                {item.note && (
                                  <div className="bg-secondary/20 p-2 rounded text-[11px] border-l-2 border-border italic text-muted-foreground">
                                    <strong>Inspector note:</strong> &quot;
                                    {item.note}&quot;
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        );
                      },
                    )}

                    {evidence.length > 0 && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Evidence
                        </p>
                        <div className="mt-2 grid grid-cols-3 gap-2">
                          {evidence.map((e, i) =>
                            e.url ? (
                              <div
                                key={i}
                                className="relative aspect-[4/3] rounded border border-border overflow-hidden bg-muted group/img">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={e.url}
                                  alt={e.caption ?? `Evidence ${i + 1}`}
                                  className="object-cover w-full h-full"
                                />
                                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                  <a
                                    href={e.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="p-1 rounded-full bg-white/20 hover:bg-white/40 text-white transition-colors"
                                    title="Open photo in new tab">
                                    <Eye className="w-3.5 h-3.5" />
                                  </a>
                                </div>
                              </div>
                            ) : null,
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </details>
              </div>
            )}
          </div>
        </div>
        );
      })}
      {proximity && proximity.proximityVerdict && (
        <div className="flex flex-col gap-2 p-3 rounded-lg border border-border/50 bg-secondary/30">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-sm font-medium">Proximity Evaluation</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                proximity.proximityVerdict === "PASS"
                  ? "bg-green-500/10 text-green-700 dark:text-green-400 border border-green-500/20"
                  : proximity.proximityVerdict === "FAIL"
                    ? "bg-destructive/10 text-destructive border border-destructive/20"
                    : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20"
              }`}>
              {proximity.proximityVerdict}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-muted-foreground">
            <span>
              Near public park: {proximity.nearPublicPark ? "Yes" : "No"}
              {proximity.nearPublicPark && proximity.publicParkDistanceM != null
                ? ` (${proximity.publicParkDistanceM}m)`
                : ""}
            </span>
            <span>
              Near major road: {proximity.nearMajorRoad ? "Yes" : "No"}
              {proximity.nearMajorRoad && proximity.majorRoadDistanceM != null
                ? ` (${proximity.majorRoadDistanceM}m)`
                : ""}
            </span>
            <span>
              Near intersection: {proximity.nearIntersection ? "Yes" : "No"}
              {proximity.nearIntersection &&
              proximity.intersectionDistanceM != null
                ? ` (${proximity.intersectionDistanceM}m)`
                : ""}
            </span>
          </div>
          {proximity.proximityNotes && (
            <p className="text-xs text-muted-foreground italic">
              &ldquo;{proximity.proximityNotes}&rdquo;
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function VerdictBadge({ verified }: { verified: string | null }) {
  const tone: Record<string, string> = {
    YES: "bg-green-500/10 text-green-700 dark:text-green-400 border border-green-500/20",
    PARTIAL:
      "bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20",
    NO: "bg-destructive/10 text-destructive border border-destructive/20",
    N_A: "bg-muted text-muted-foreground border border-border",
  };
  const label = verified === "N_A" ? "N/A" : verified ?? "—";
  return (
    <span
      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
        tone[verified ?? ""] ?? "bg-muted text-muted-foreground border border-border"
      }`}>
      {label}
    </span>
  );
}

// ── Fee history ────────────────────────────────────────────────────────────────

function FeeHistory({ fees }: { fees: MotorParkDetail["fees"] }) {
  if (fees.length === 0) {
    return (
      <p className="text-sm text-muted-foreground py-2">
        No fee assessments recorded yet.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {fees.map((fee) => (
        <div
          key={fee.id}
          className="flex items-center justify-between gap-3 py-2 border-b border-border/50 last:border-0">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              {fee.feeType.replace(/_/g, " ")}
            </span>
            <span className="text-xs text-muted-foreground">
              Due: {fmt(fee.dueDate)}
              {fee.paidAt ? ` · Paid: ${fmt(fee.paidAt)}` : ""}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">{naira(fee.amount)}</span>
            <StatusPill status={fee.status} />
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────────

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function MotorParkDetailPage({ params }: PageProps) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { id } = await params;
  const result = await getMotorPark(id);

  if (!result.success) {
    if (result.error === "Access denied") redirect("/motor-parks");
    notFound();
  }

  const park = result.data!;

  // A record an Enumerator captured has no owner yet. Only the officers who
  // complete it need to see the panel.
  // A park whose approval came from revalidation is offered its certificate,
  // not a motor park letter it never received.
  const revalidationOrigin = await getRevalidationForPark(id);

  const capture = await db.motorPark.findUnique({
    where: { id },
    select: {
      capturedByUserId: true,
      contactUserId: true,
      contactPerson: true,
      contactPhone: true,
      contactEmail: true,
      managerResidentialAddress: true,
      applicationStatus: true,
    },
  });
  const capturer = capture?.capturedByUserId
    ? await db.user.findUnique({
        where: { id: capture.capturedByUserId },
        select: { firstName: true, lastName: true },
      })
    : null;
  const showCompletion =
    !!capture &&
    (capture.applicationStatus === "DRAFT" || !!capture.capturedByUserId) &&
    [
      "HOD_TRANSPORT_OPS",
      "HOD_PARKS_REVALIDATION",
      "HOD_PARKS",
      "SYSTEM_ADMIN",
      "ADMIN",
      "ENUMERATOR",
    ].includes(session.role);

  const canApproveDocs = [
    "HOD_PARKS",
    "HOD_PARKS_REVALIDATION",
    "HOD_VIS",
    "HOD_TRANSPORT_OPS",
    "SYSTEM_ADMIN",
  ].includes(session.role);

  const isApprovedPark =
    park.applicationStatus === "APPROVED" ||
    park.applicationStatus === "TEMPORAL_APPROVAL" ||
    park.permitStatus === "ACTIVE" ||
    !!park.approvedAt;

  const canManageParkStaffRole = [
    "EXTERNAL_APPLICANT",
    "HOD_PARKS",
    "HOD_TRANSPORT_OPS",
    "HOD_PARKS_REVALIDATION",
    "COMMISSIONER",
    "PERMANENT_SECRETARY",
    "SYSTEM_ADMIN",
    "ADMIN",
    "ENUMERATOR",
  ].includes(session.role);

  const staffCount = isApprovedPark
    ? await db.parkStaff.count({ where: { motorParkId: id } })
    : 0;

  return (
    <div className="flex flex-col gap-6 max-w-4xl">
      {/* Breadcrumb + header */}
      <div>
        <nav className="flex items-center gap-2 text-xs text-muted-foreground mb-3">
          <Link
            href="/dashboard"
            className="hover:text-foreground transition-colors">
            Dashboard
          </Link>
          <span>/</span>
          <Link
            href="/motor-parks"
            className="hover:text-foreground transition-colors">
            Motor Parks
          </Link>
          <span>/</span>
          <span className="text-foreground truncate max-w-[200px]">
            {park.businessName}
          </span>
        </nav>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1
              className="text-2xl font-bold text-foreground"
              style={{ fontFamily: "var(--font-display)" }}>
              {park.businessName}
            </h1>
            {park.transportCompanyName && (
              <p className="text-sm text-muted-foreground">
                {park.transportCompanyName}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {park.locationAddress}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-2">
              {isApprovedPark && canManageParkStaffRole && (
                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="border-border text-xs">
                  <Link href={`/motor-parks/${park.id}/staff`}>
                    <Users className="w-3.5 h-3.5 mr-1.5" />
                    Manage Staff {staffCount > 0 ? `(${staffCount})` : ""}
                  </Link>
                </Button>
              )}
              {[
                "ADMIN",
                "SYSTEM_ADMIN",
                "HOD_PARKS",
                "HOD_TRANSPORT_OPS",
                "HOD_PARKS_REVALIDATION",
                "COMMISSIONER",
                "PERMANENT_SECRETARY",
                "ENUMERATOR",
              ].includes(session.role) && (
                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="border-border text-xs">
                  <Link href={`/motor-parks/${park.id}/edit`}>
                    <FileText className="w-3.5 h-3.5 mr-1.5" />
                    Edit Application
                  </Link>
                </Button>
              )}
              <StatusPill status={park.applicationStatus} />
            </div>
            {park.permitStatus && (
              <span className="text-xs text-muted-foreground">
                Permit: <StatusPill status={park.permitStatus} />
              </span>
            )}
          </div>
        </div>
      </div>

      {capture?.applicationStatus === "DRAFT" && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          <strong className="font-semibold">Draft — not yet submitted.</strong>{" "}
          This was captured in the field and is not in the approval chain. It
          becomes an application once the owner details are filled in and it is
          submitted below.
        </div>
      )}

      {showCompletion && capture && (
        <OwnerCompletionPanel
          kind="park"
          entityId={park.id}
          status={capture.applicationStatus}
          capturedBy={
            capturer ? `${capturer.firstName} ${capturer.lastName}` : null
          }
          owner={{
            contactPerson: capture.contactPerson,
            contactPhone: capture.contactPhone,
            contactEmail: capture.contactEmail,
            managerResidentialAddress: capture.managerResidentialAddress,
            hasAccount: !!capture.contactUserId,
          }}
        />
      )}

      {/* Action bar — role-gated */}
      <ActionBar
        park={park}
        role={session.role}
        currentUserId={session.userId}
        revalidationId={revalidationOrigin?.id ?? null}
      />

      <MotorParkInspectionTeam
        parkId={park.id}
        team={park.inspectorTeam}
        currentUserId={session.userId}
      />

      {/* Sequential Executive Workflow Actions */}
      <MotorParkWorkflowActions
        parkId={park.id}
        status={park.applicationStatus}
        role={session.role}
        initialMonthlyLevyKobo={park.monthlyLevyAmount}
      />

      {/* Signatures & Executive Approvals timeline card */}
      <Card className="my-2">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-primary" /> Signatures &
            Executive Approvals
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-3 rounded-lg border bg-card">
            <span className="text-xs text-muted-foreground block mb-1">
              HOD Parks Sign-off
            </span>
            <p className="font-semibold text-xs text-foreground">
              {park.hodApprovedAt
                ? `✓ Signed on ${fmt(park.hodApprovedAt)}`
                : "⏳ Pending Signature"}
            </p>
          </div>
          <div className="p-3 rounded-lg border bg-card">
            <span className="text-xs text-muted-foreground block mb-1">
              Permanent Secretary
            </span>
            <p className="font-semibold text-xs text-foreground">
              {park.psApprovedAt
                ? `✓ Signed on ${fmt(park.psApprovedAt)}`
                : "⏳ Pending Signature"}
            </p>
          </div>
          <div className="p-3 rounded-lg border bg-card">
            <span className="text-xs text-muted-foreground block mb-1">
              Hon. Commissioner
            </span>
            <p className="font-semibold text-xs text-foreground">
              {park.commissionerApprovedAt
                ? `✓ Signed on ${fmt(park.commissionerApprovedAt)}`
                : "⏳ Pending Signature"}
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Temporal approval banner */}
      {park.applicationStatus === "TEMPORAL_APPROVAL" && (
        <Card className="border-green-500/30 bg-green-500/5">
          <CardHeader className="pb-2">
            <CardTitle className="text-base text-green-700 dark:text-green-400 flex items-center gap-2">
              <span>Temporary Approval Issued</span>
            </CardTitle>
            <CardDescription>
              Your loading bay has been granted temporary approval to commence
              operations.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4 flex-wrap pt-1">
            <p className="text-xs text-muted-foreground max-w-xl">
              Please download the official certificate as sign-off proof. Note
              that you must improve facilities within three (3) months as
              specified in the certificate guidelines.
            </p>
            <Button
              asChild
              size="sm"
              className="bg-green-600 hover:bg-green-700 text-white">
              <Link
                href={
                  revalidationOrigin
                    ? `/revalidation/${revalidationOrigin.id}/certificate`
                    : `/motor-parks/${park.id}/temporal-certificate`
                }
                target="_blank">
                <Download className="w-4 h-4 mr-2" /> Download Certificate (PDF)
              </Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Permit info — shown when permit exists */}
      {park.permitNumber && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Permit Details</CardTitle>
          </CardHeader>
          <CardContent>
            <Row label="Permit Number" value={park.permitNumber} />
            <Row label="Issued" value={fmt(park.permitIssuedAt)} />
            <Row label="Expires" value={fmt(park.permitExpiresAt)} />
            {park.nextRevalidationDue && (
              <Row
                label="Next Revalidation"
                value={fmt(park.nextRevalidationDue)}
              />
            )}
            {park.assessedFeeAmount && (
              <Row label="Annual Fee" value={naira(park.assessedFeeAmount)} />
            )}
            {park.monthlyLevyAmount && (
              <Row label="Monthly Levy" value={naira(park.monthlyLevyAmount)} />
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Application details */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Application Details</CardTitle>
            <CardDescription>Submitted {fmt(park.appliedAt)}</CardDescription>
          </CardHeader>
          <CardContent>
            <Row label="Business Name" value={park.businessName} />
            <Row label="Transport Company" value={park.transportCompanyName} />
            <Row label="CAC Reg. No." value={park.cacRegistrationNumber} />
            <Row label="ANSSID Number" value={park.anssidNumber} />
            <Row label="Location" value={park.locationAddress} />
            {park.gpsCoordinates && (
              <Row label="GPS Coordinates" value={park.gpsCoordinates} />
            )}
            {park.approvedAt && (
              <Row label="Approved" value={fmt(park.approvedAt)} />
            )}
            {park.revokedAt && (
              <>
                <Row label="Revoked" value={fmt(park.revokedAt)} />
                <Row label="Reason" value={park.revocationReason} />
              </>
            )}
          </CardContent>
        </Card>

        {/* Contact details */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Contact Details</CardTitle>
            <CardDescription>
              {park.applicant
                ? `Applicant: ${park.applicant.firstName} ${park.applicant.lastName}`
                : "No applicant account linked"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Row label="Park Manager" value={park.contactPerson} />
            <Row label="Phone" value={park.contactPhone} />
            <Row label="Email" value={park.contactEmail} />
            <Separator className="my-3" />
            <p className="text-xs text-muted-foreground font-medium mb-2">
              Applicant Account
            </p>
            {park.applicant ? (
              <>
                <Row
                  label="Name"
                  value={`${park.applicant.firstName} ${park.applicant.lastName}`}
                />
                <Row label="Email" value={park.applicant.email || "—"} />
              </>
            ) : (
              <p className="text-xs text-muted-foreground italic">
                No applicant account linked (e.g. field capture or government park)
              </p>
            )}
          </CardContent>
        </Card>

        {/* Park Staff Directory Card */}
        {isApprovedPark && (
          <Card className="lg:col-span-2 border-border/80">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div className="space-y-1">
                <CardTitle className="text-base flex items-center gap-2">
                  <Users className="w-4 h-4 text-primary" />
                  Park Staff Directory
                </CardTitle>
                <CardDescription>
                  {staffCount === 0
                    ? "No staff members have been onboarded yet."
                    : `${staffCount} verified staff member${staffCount > 1 ? "s" : ""} on record with security codes and digital ID cards.`}
                </CardDescription>
              </div>
              {canManageParkStaffRole && (
                <Button asChild size="sm" variant="outline">
                  <Link href={`/motor-parks/${park.id}/staff`}>
                    <Users className="w-3.5 h-3.5 mr-1.5" />
                    Manage Park Staff
                  </Link>
                </Button>
              )}
            </CardHeader>
          </Card>
        )}
      </div>

      {/* Documents */}
      {park.documents && Object.values(park.documents).some(Boolean) && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Uploaded Documents</CardTitle>
            <CardDescription>
              Documents submitted during application
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {park.documents.cac && (
                <div className="flex flex-col p-4 border border-border/50 rounded-lg bg-secondary/20 justify-between gap-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 overflow-hidden">
                      <FileText className="w-5 h-5 text-primary shrink-0" />
                      <div className="flex flex-col overflow-hidden">
                        <span className="text-sm font-medium">
                          CAC Certificate
                        </span>
                        <span className="text-xs text-muted-foreground truncate">
                          {park.documents.cac.fileName}
                        </span>
                      </div>
                    </div>
                    <Button
                      asChild
                      variant="ghost"
                      size="sm"
                      className="shrink-0">
                      <a
                        href={park.documents.cac.fileUrl}
                        target="_blank"
                        rel="noreferrer">
                        <Download className="w-4 h-4 mr-2" /> View
                      </a>
                    </Button>
                  </div>

                  {/* Review / Verification Status */}
                  <div className="pt-3 border-t border-border/50 flex flex-col gap-2">
                    {park.documents.cac.verifiedAt ? (
                      <div className="bg-green-500/10 text-green-700 dark:text-green-400 p-2.5 rounded border border-green-500/20 text-xs">
                        <div className="flex items-center justify-between font-semibold mb-1">
                          <span>✅ Reviewed & Verified</span>
                          <span>{fmt(park.documents.cac.verifiedAt)}</span>
                        </div>
                        {park.documents.cac.verificationNotes && (
                          <p className="text-[11px] text-muted-foreground mt-1">
                            <strong>Comment:</strong>{" "}
                            {park.documents.cac.verificationNotes}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="bg-amber-500/5 text-amber-700 dark:text-amber-400 p-2.5 rounded border border-amber-500/10 text-xs flex items-center justify-between">
                        <span>⏳ Pending HOD Review</span>
                      </div>
                    )}

                    {park.documents.cac.reviews &&
                      park.documents.cac.reviews.length > 0 && (
                        <div className="mt-2 flex flex-col gap-1.5 border-t border-border/30 pt-2">
                          <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                            Review Comments History
                          </span>
                          <div className="flex flex-col gap-1.5">
                            {park.documents.cac.reviews.map((rev) => (
                              <div
                                key={rev.id}
                                className="p-2 rounded bg-secondary/30 border border-border/20 text-[11px]">
                                <div className="flex items-center justify-between font-semibold mb-0.5 text-[10px] text-muted-foreground">
                                  <span>
                                    {rev.reviewerName} (
                                    {rev.reviewerRole.replace(/_/g, " ")})
                                  </span>
                                  <span
                                    className={
                                      rev.isApproved
                                        ? "text-green-600 dark:text-green-400"
                                        : "text-destructive"
                                    }>
                                    {rev.isApproved ? "Verified" : "Rejected"}
                                  </span>
                                </div>
                                {rev.notes && (
                                  <p className="text-foreground leading-relaxed">
                                    {rev.notes}
                                  </p>
                                )}
                                <span className="text-[9px] text-muted-foreground/85 block mt-0.5">
                                  {fmt(rev.reviewedAt)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    {canApproveDocs && (
                      <form
                        action={async (formData) => {
                          "use server";
                          const approved = formData.get("approved") === "true";
                          const notes = formData.get("notes") as string;
                          await verifyDocument(
                            park.documents.cac!.id,
                            approved,
                            notes,
                          );
                          redirect(`/motor-parks/${park.id}`);
                        }}
                        className="flex flex-col gap-2 mt-2 bg-background p-3 rounded border border-border">
                        <span className="text-[10px] font-bold text-muted-foreground">
                          Verification Panel
                        </span>
                        <textarea
                          name="notes"
                          placeholder="Add comments or issues observed..."
                          rows={2}
                          className="w-full text-xs p-2 rounded border bg-secondary/10"
                          required
                        />
                        <div className="flex gap-2 justify-end">
                          <button
                            type="submit"
                            name="approved"
                            value="false"
                            className="text-[10px] bg-destructive hover:bg-destructive/90 text-white font-semibold py-1 px-2.5 rounded transition-colors">
                            Reject Document
                          </button>
                          <button
                            type="submit"
                            name="approved"
                            value="true"
                            className="text-[10px] bg-primary hover:bg-primary/95 text-white font-semibold py-1 px-2.5 rounded transition-colors">
                            Approve & Verify
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              )}
              {park.documents.land && (
                <div className="flex flex-col p-4 border border-border/50 rounded-lg bg-secondary/20 justify-between gap-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 overflow-hidden">
                      <FileText className="w-5 h-5 text-primary shrink-0" />
                      <div className="flex flex-col overflow-hidden">
                        <span className="text-sm font-medium">
                          Land Ownership/Lease
                        </span>
                        <span className="text-xs text-muted-foreground truncate">
                          {park.documents.land.fileName}
                        </span>
                      </div>
                    </div>
                    <Button
                      asChild
                      variant="ghost"
                      size="sm"
                      className="shrink-0">
                      <a
                        href={park.documents.land.fileUrl}
                        target="_blank"
                        rel="noreferrer">
                        <Download className="w-4 h-4 mr-2" /> View
                      </a>
                    </Button>
                  </div>

                  {/* Review / Verification Status */}
                  <div className="pt-3 border-t border-border/50 flex flex-col gap-2">
                    {park.documents.land.verifiedAt ? (
                      <div className="bg-green-500/10 text-green-700 dark:text-green-400 p-2.5 rounded border border-green-500/20 text-xs">
                        <div className="flex items-center justify-between font-semibold mb-1">
                          <span>✅ Reviewed & Verified</span>
                          <span>{fmt(park.documents.land.verifiedAt)}</span>
                        </div>
                        {park.documents.land.verificationNotes && (
                          <p className="text-[11px] text-muted-foreground mt-1">
                            <strong>Comment:</strong>{" "}
                            {park.documents.land.verificationNotes}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="bg-amber-500/5 text-amber-700 dark:text-amber-400 p-2.5 rounded border border-amber-500/10 text-xs flex items-center justify-between">
                        <span>⏳ Pending HOD Review</span>
                      </div>
                    )}

                    {park.documents.land.reviews &&
                      park.documents.land.reviews.length > 0 && (
                        <div className="mt-2 flex flex-col gap-1.5 border-t border-border/30 pt-2">
                          <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                            Review Comments History
                          </span>
                          <div className="flex flex-col gap-1.5">
                            {park.documents.land.reviews.map((rev) => (
                              <div
                                key={rev.id}
                                className="p-2 rounded bg-secondary/30 border border-border/20 text-[11px]">
                                <div className="flex items-center justify-between font-semibold mb-0.5 text-[10px] text-muted-foreground">
                                  <span>
                                    {rev.reviewerName} (
                                    {rev.reviewerRole.replace(/_/g, " ")})
                                  </span>
                                  <span
                                    className={
                                      rev.isApproved
                                        ? "text-green-600 dark:text-green-400"
                                        : "text-destructive"
                                    }>
                                    {rev.isApproved ? "Verified" : "Rejected"}
                                  </span>
                                </div>
                                {rev.notes && (
                                  <p className="text-foreground leading-relaxed">
                                    {rev.notes}
                                  </p>
                                )}
                                <span className="text-[9px] text-muted-foreground/85 block mt-0.5">
                                  {fmt(rev.reviewedAt)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    {canApproveDocs && (
                      <form
                        action={async (formData) => {
                          "use server";
                          const approved = formData.get("approved") === "true";
                          const notes = formData.get("notes") as string;
                          await verifyDocument(
                            park.documents.land!.id,
                            approved,
                            notes,
                          );
                          redirect(`/motor-parks/${park.id}`);
                        }}
                        className="flex flex-col gap-2 mt-2 bg-background p-3 rounded border border-border">
                        <span className="text-[10px] font-bold text-muted-foreground">
                          Verification Panel
                        </span>
                        <textarea
                          name="notes"
                          placeholder="Add comments or issues observed..."
                          rows={2}
                          className="w-full text-xs p-2 rounded border bg-secondary/10"
                          required
                        />
                        <div className="flex gap-2 justify-end">
                          <button
                            type="submit"
                            name="approved"
                            value="false"
                            className="text-[10px] bg-destructive hover:bg-destructive/90 text-white font-semibold py-1 px-2.5 rounded transition-colors">
                            Reject Document
                          </button>
                          <button
                            type="submit"
                            name="approved"
                            value="true"
                            className="text-[10px] bg-primary hover:bg-primary/95 text-white font-semibold py-1 px-2.5 rounded transition-colors">
                            Approve & Verify
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              )}
              {park.documents.asin && (
                <div className="flex flex-col p-4 border border-border/50 rounded-lg bg-secondary/20 justify-between gap-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 overflow-hidden">
                      <FileText className="w-5 h-5 text-primary shrink-0" />
                      <div className="flex flex-col overflow-hidden">
                        <span className="text-sm font-medium">
                          Corporate ASIN
                        </span>
                        <span className="text-xs text-muted-foreground truncate">
                          {park.documents.asin.fileName}
                        </span>
                      </div>
                    </div>
                    <Button
                      asChild
                      variant="ghost"
                      size="sm"
                      className="shrink-0">
                      <a
                        href={park.documents.asin.fileUrl}
                        target="_blank"
                        rel="noreferrer">
                        <Download className="w-4 h-4 mr-2" /> View
                      </a>
                    </Button>
                  </div>

                  {/* Review / Verification Status */}
                  <div className="pt-3 border-t border-border/50 flex flex-col gap-2">
                    {park.documents.asin.verifiedAt ? (
                      <div className="bg-green-500/10 text-green-700 dark:text-green-400 p-2.5 rounded border border-green-500/20 text-xs">
                        <div className="flex items-center justify-between font-semibold mb-1">
                          <span>✅ Reviewed & Verified</span>
                          <span>{fmt(park.documents.asin.verifiedAt)}</span>
                        </div>
                        {park.documents.asin.verificationNotes && (
                          <p className="text-[11px] text-muted-foreground mt-1">
                            <strong>Comment:</strong>{" "}
                            {park.documents.asin.verificationNotes}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="bg-amber-500/5 text-amber-700 dark:text-amber-400 p-2.5 rounded border border-amber-500/10 text-xs flex items-center justify-between">
                        <span>⏳ Pending HOD Review</span>
                      </div>
                    )}

                    {park.documents.asin.reviews &&
                      park.documents.asin.reviews.length > 0 && (
                        <div className="mt-2 flex flex-col gap-1.5 border-t border-border/30 pt-2">
                          <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
                            Review Comments History
                          </span>
                          <div className="flex flex-col gap-1.5">
                            {park.documents.asin.reviews.map((rev) => (
                              <div
                                key={rev.id}
                                className="p-2 rounded bg-secondary/30 border border-border/20 text-[11px]">
                                <div className="flex items-center justify-between font-semibold mb-0.5 text-[10px] text-muted-foreground">
                                  <span>
                                    {rev.reviewerName} (
                                    {rev.reviewerRole.replace(/_/g, " ")})
                                  </span>
                                  <span
                                    className={
                                      rev.isApproved
                                        ? "text-green-600 dark:text-green-400"
                                        : "text-destructive"
                                    }>
                                    {rev.isApproved ? "Verified" : "Rejected"}
                                  </span>
                                </div>
                                {rev.notes && (
                                  <p className="text-foreground leading-relaxed">
                                    {rev.notes}
                                  </p>
                                )}
                                <span className="text-[9px] text-muted-foreground/85 block mt-0.5">
                                  {fmt(rev.reviewedAt)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    {canApproveDocs && (
                      <form
                        action={async (formData) => {
                          "use server";
                          const approved = formData.get("approved") === "true";
                          const notes = formData.get("notes") as string;
                          await verifyDocument(
                            park.documents.asin!.id,
                            approved,
                            notes,
                          );
                          redirect(`/motor-parks/${park.id}`);
                        }}
                        className="flex flex-col gap-2 mt-2 bg-background p-3 rounded border border-border">
                        <span className="text-[10px] font-bold text-muted-foreground">
                          Verification Panel
                        </span>
                        <textarea
                          name="notes"
                          placeholder="Add comments or issues observed..."
                          rows={2}
                          className="w-full text-xs p-2 rounded border bg-secondary/10"
                          required
                        />
                        <div className="flex gap-2 justify-end">
                          <button
                            type="submit"
                            name="approved"
                            value="false"
                            className="text-[10px] bg-destructive hover:bg-destructive/90 text-white font-semibold py-1 px-2.5 rounded transition-colors">
                            Reject Document
                          </button>
                          <button
                            type="submit"
                            name="approved"
                            value="true"
                            className="text-[10px] bg-primary hover:bg-primary/95 text-white font-semibold py-1 px-2.5 rounded transition-colors">
                            Approve & Verify
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Facility Photos Grid */}
      {park.documents &&
        (park.documents.toilet ||
          park.documents.waitingArea ||
          park.documents.signage ||
          park.documents.waterFacility) && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                Facility Infrastructure Photos
              </CardTitle>
              <CardDescription>
                Evidence of compliance with Ministry site standards
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                {park.documents.toilet && (
                  <div className="relative group border border-border/50 rounded-lg overflow-hidden bg-background">
                    <div className="aspect-[4/3] w-full bg-muted relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={park.documents.toilet.fileUrl}
                        alt="Toilet/Convenience"
                        className="object-cover w-full h-full"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                        <a
                          href={park.documents.toilet.fileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-full bg-white/20 hover:bg-white/40 text-white transition-colors"
                          title="Open in new tab">
                          <Eye className="w-4 h-4" />
                        </a>
                      </div>
                    </div>
                    <div className="p-2 border-t border-border/50 flex justify-between items-center bg-secondary/10">
                      <span className="text-xs font-semibold truncate">
                        Toilet / Urinal
                      </span>
                      <a
                        href={park.documents.toilet.fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[10px] text-primary font-medium hover:underline flex items-center gap-0.5">
                        View <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    </div>
                  </div>
                )}

                {park.documents.waitingArea && (
                  <div className="relative group border border-border/50 rounded-lg overflow-hidden bg-background">
                    <div className="aspect-4/3 w-full bg-muted relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={park.documents.waitingArea.fileUrl}
                        alt="Waiting Lounge"
                        className="object-cover w-full h-full"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                        <a
                          href={park.documents.waitingArea.fileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-full bg-white/20 hover:bg-white/40 text-white transition-colors"
                          title="Open in new tab">
                          <Eye className="w-4 h-4" />
                        </a>
                      </div>
                    </div>
                    <div className="p-2 border-t border-border/50 flex justify-between items-center bg-secondary/10">
                      <span className="text-xs font-semibold truncate">
                        Waiting Area
                      </span>
                      <a
                        href={park.documents.waitingArea.fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[10px] text-primary font-medium hover:underline flex items-center gap-0.5">
                        View <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    </div>
                  </div>
                )}

                {park.documents.signage && (
                  <div className="relative group border border-border/50 rounded-lg overflow-hidden bg-background">
                    <div className="aspect-[4/3] w-full bg-muted relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={park.documents.signage.fileUrl}
                        alt="Signage"
                        className="object-cover w-full h-full"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                        <a
                          href={park.documents.signage.fileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-full bg-white/20 hover:bg-white/40 text-white transition-colors"
                          title="Open in new tab">
                          <Eye className="w-4 h-4" />
                        </a>
                      </div>
                    </div>
                    <div className="p-2 border-t border-border/50 flex justify-between items-center bg-secondary/10">
                      <span className="text-xs font-semibold truncate">
                        Signage
                      </span>
                      <a
                        href={park.documents.signage.fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[10px] text-primary font-medium hover:underline flex items-center gap-0.5">
                        View <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    </div>
                  </div>
                )}

                {park.documents.waterFacility && (
                  <div className="relative group border border-border/50 rounded-lg overflow-hidden bg-background">
                    <div className="aspect-[4/3] w-full bg-muted relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={park.documents.waterFacility.fileUrl}
                        alt="Water Facility"
                        className="object-cover w-full h-full"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                        <a
                          href={park.documents.waterFacility.fileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-full bg-white/20 hover:bg-white/40 text-white transition-colors"
                          title="Open in new tab">
                          <Eye className="w-4 h-4" />
                        </a>
                      </div>
                    </div>
                    <div className="p-2 border-t border-border/50 flex justify-between items-center bg-secondary/10">
                      <span className="text-xs font-semibold truncate">
                        Water Supply
                      </span>
                      <a
                        href={park.documents.waterFacility.fileUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[10px] text-primary font-medium hover:underline flex items-center gap-0.5">
                        View <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        )}

      {/* Inspection history */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Inspection History</CardTitle>
          <CardDescription>
            {park.inspections.length} inspection
            {park.inspections.length !== 1 ? "s" : ""} recorded
          </CardDescription>
        </CardHeader>
        <CardContent>
          <InspectionHistory
            inspections={park.inspections}
            proximity={{
              nearPublicPark: park.nearPublicPark,
              publicParkDistanceM: park.publicParkDistanceM,
              nearMajorRoad: park.nearMajorRoad,
              majorRoadDistanceM: park.majorRoadDistanceM,
              nearIntersection: park.nearIntersection,
              intersectionDistanceM: park.intersectionDistanceM,
              proximityVerdict: park.proximityVerdict,
              proximityNotes: park.proximityNotes,
            }}
          />
        </CardContent>
      </Card>

      {/* Fee history */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Fee Assessments</CardTitle>
          <CardDescription>
            {park.fees.length} assessment{park.fees.length !== 1 ? "s" : ""}{" "}
            recorded
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FeeHistory fees={park.fees} />
        </CardContent>
      </Card>

      {DEACTIVATION_ROLES.includes(session.role) && (
        <DeactivateRecord kind="park" id={park.id} name={park.businessName} />
      )}
    </div>
  );
}
