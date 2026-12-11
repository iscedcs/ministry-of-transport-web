"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deactivateRecord, reactivateRecord } from "@/app/actions/deactivation";
import type { DeactivationKind } from "@/lib/deactivation-roles";

const CONSEQUENCES: Record<DeactivationKind, string[]> = {
  park: [
    "It disappears from lists, totals and public verification, and any permit on it stops being valid.",
    "Unpaid fees and pending inspections are cancelled.",
    "Its ASIN can be used for a new application.",
  ],
  company: [
    "It disappears from lists, totals and public verification, and any permit on it stops being valid.",
    "Its terminals, the parks created from them, its vehicles and its drivers go with it.",
    "Unpaid fees and pending inspections are cancelled.",
    "Its ASIN, CAC number, plates and driver licences can be used again.",
  ],
};

export function DeactivateRecord({
  kind,
  id,
  name,
}: {
  kind: DeactivationKind;
  id: string;
  name: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [isPending, startTransition] = useTransition();
  const what = kind === "park" ? "motor park" : "mass transit company";

  const confirm = () =>
    startTransition(async () => {
      const res = await deactivateRecord(kind, id, reason);
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      toast.success(`${name} has been deactivated.`);
      setOpen(false);
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-sm font-semibold text-foreground">Created by mistake?</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          Deactivate this {what} so the operator can apply again. Nothing is deleted.
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen(true)}
        className="border-destructive/50 text-destructive hover:bg-destructive/10 cursor-pointer">
        Deactivate
      </Button>

      <Dialog open={open} onOpenChange={(next) => !isPending && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deactivate {name}?</DialogTitle>
            <DialogDescription>You can reactivate it later if this was wrong.</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {CONSEQUENCES[kind].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <div className="space-y-1.5">
            <Label htmlFor="deactivationReason">Reason (required)</Label>
            <Textarea
              id="deactivationReason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Applied as a motor park by mistake; this is a mass transit operator."
              maxLength={500}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isPending || reason.trim().length < 10}
              onClick={confirm}>
              {isPending ? "Deactivating..." : "Deactivate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function ReactivateButton({ kind, id }: { kind: DeactivationKind; id: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  return (
    <Button
      type="button"
      variant="outline"
      disabled={isPending}
      className="cursor-pointer"
      onClick={() => {
        if (!window.confirm("Reactivate this record and put it back in use?")) return;
        startTransition(async () => {
          const res = await reactivateRecord(kind, id);
          if (!res.success) {
            toast.error(res.error);
            return;
          }
          toast.success("Reactivated.");
          router.refresh();
        });
      }}>
      {isPending ? "Reactivating..." : "Reactivate"}
    </Button>
  );
}
