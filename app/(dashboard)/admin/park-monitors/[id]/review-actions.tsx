"use client";

import { useState, useTransition } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2 } from "lucide-react";
import { ANAMBRA_LGAS } from "@/lib/consts";
import { ENFORCEMENT_TYPES, enforcementTypeLabel } from "@/lib/enforcement-type";
import {
  reviewParkMonitorApplication,
  issueParkMonitorId,
} from "@/app/actions/park-monitor";
import { toast } from "sonner";

export function ReviewActions({
  applicationId,
  canReview,
  canIssueId,
  hasPhoto,
  suggestedLga,
  requestedLga,
  requestedUnit,
}: {
  applicationId: string;
  canReview: boolean;
  /** Approved under the old flow and never issued a card. */
  canIssueId: boolean;
  hasPhoto: boolean;
  /** Pre-selected Local Government of Operation ("" when there is no sensible default). */
  suggestedLga: string;
  /** What the applicant typed/asked for, shown so the HOD can see when they change it. */
  requestedLga: string | null;
  /** The unit on the application, shown as a hint — the approver still chooses. */
  requestedUnit: string;
}) {
  const [isPending, startTransition] = useTransition();
  const [notes, setNotes] = useState("");
  const [operationLga, setOperationLga] = useState(suggestedLga);
  // Deliberately starts empty: pre-filling it would put everyone back on the
  // default unit with a single click.
  const [unit, setUnit] = useState("");
  const [actionType, setActionType] = useState<
    "APPROVED" | "REJECTED" | "WAITLISTED" | "ISSUE" | null
  >(null);

  const handleReview = (status: "APPROVED" | "REJECTED" | "WAITLISTED") => {
    if (status === "APPROVED" && !hasPhoto) {
      toast.error(
        "Add the applicant's passport photograph first — the ID card is printed with it.",
      );
      return;
    }
    if (status === "APPROVED" && !unit) {
      toast.error("Assign a unit first.");
      return;
    }
    if (status === "APPROVED" && !operationLga) {
      toast.error("Choose the Local Government of Operation first.");
      return;
    }
    if ((status === "REJECTED" || status === "WAITLISTED") && !notes.trim()) {
      toast.error("Please provide a reason for this action.");
      return;
    }

    setActionType(status);
    startTransition(async () => {
      const res = await reviewParkMonitorApplication(
        applicationId,
        status,
        notes,
        operationLga,
        unit,
      );
      if (res.success) {
        toast.success(
          status === "APPROVED"
            ? "Application approved. The ID card has been generated."
            : `Application ${status.toLowerCase()} successfully.`,
        );
        setNotes("");
      } else {
        toast.error(res.error || "Failed to review application");
      }
      setActionType(null);
    });
  };

  const handleIssueId = () => {
    if (!unit) {
      toast.error("Assign a unit first.");
      return;
    }
    setActionType("ISSUE");
    startTransition(async () => {
      const res = await issueParkMonitorId(applicationId, operationLga, unit);
      if (res.success) {
        toast.success("ID card issued.");
      } else {
        toast.error(res.error || "Failed to issue ID card");
      }
      setActionType(null);
    });
  };

  const unitPicker = (
    <div className="space-y-2">
      <label className="text-sm font-medium">Assign Unit</label>
      <Select value={unit} onValueChange={setUnit} disabled={isPending}>
        <SelectTrigger>
          <SelectValue placeholder="Choose this member's unit" />
        </SelectTrigger>
        <SelectContent>
          {ENFORCEMENT_TYPES.map((t) => (
            <SelectItem key={t.value} value={t.value}>
              {t.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        Applicant chose{" "}
        <span className="font-medium">{enforcementTypeLabel(requestedUnit)}</span>.
        The unit you assign is printed on the ID card.
      </p>
    </div>
  );

  // The HOD's choice is final: it overrides the applicant's request and is what
  // the ID card and the ID number carry.
  const lgaPicker = (
    <div className="space-y-2">
      <label className="text-sm font-medium">Local Government of Operation</label>
      <Select value={operationLga} onValueChange={setOperationLga} disabled={isPending}>
        <SelectTrigger>
          <SelectValue placeholder="Choose where this member will operate" />
        </SelectTrigger>
        <SelectContent>
          {ANAMBRA_LGAS.map((l) => (
            <SelectItem key={l} value={l}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {requestedLga ? (
          <>
            Applicant asked for <span className="font-medium">{requestedLga}</span>.{" "}
          </>
        ) : null}
        Your choice is final — it appears on the ID card and in the ID number.
      </p>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{canReview ? "Review Application" : "Issue ID Card"}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {canReview && (
          <>
            {!hasPhoto && (
              <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
                No passport photograph yet. Add one in the Passport Photograph
                box before approving.
              </p>
            )}
            {unitPicker}
            {lgaPicker}
            <div className="space-y-2">
              <label className="text-sm font-medium">
                Notes / Reason (Required for Reject/Waitlist)
              </label>
              <Textarea
                placeholder="Enter any notes..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={isPending}
                rows={3}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Button
                onClick={() => handleReview("APPROVED")}
                disabled={isPending}
                className="bg-green-600 hover:bg-green-700 text-white">
                {isPending && actionType === "APPROVED" ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : null}
                Approve &amp; Generate ID Card
              </Button>
              <div className="flex gap-2">
                <Button
                  onClick={() => handleReview("WAITLISTED")}
                  disabled={isPending}
                  variant="outline"
                  className="flex-1 border-amber-500 text-amber-600 hover:bg-amber-50">
                  {isPending && actionType === "WAITLISTED" ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : null}
                  Waitlist
                </Button>
                <Button
                  onClick={() => handleReview("REJECTED")}
                  disabled={isPending}
                  variant="outline"
                  className="flex-1 border-red-500 text-red-600 hover:bg-red-50">
                  {isPending && actionType === "REJECTED" ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : null}
                  Reject
                </Button>
              </div>
            </div>
          </>
        )}

        {canIssueId && (
          <div className="space-y-3 text-sm">
            {unitPicker}
            {lgaPicker}
            <p className="text-muted-foreground">
              This application was approved before ID cards were generated
              automatically. Click below to generate the ID card now.
            </p>
            <Button
              onClick={handleIssueId}
              disabled={isPending || !hasPhoto}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white">
              {isPending && actionType === "ISSUE" ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : null}
              Generate ID Card
            </Button>
            {!hasPhoto && (
              <p className="text-xs text-amber-700">
                Add the passport photograph first.
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
