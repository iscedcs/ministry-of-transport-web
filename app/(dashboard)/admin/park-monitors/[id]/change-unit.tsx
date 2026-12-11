"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ENFORCEMENT_TYPES } from "@/lib/enforcement-type";
import { changeEnforcementUnit } from "@/app/actions/park-monitor";

/** Move an approved member to another unit. Shown to approvers only. */
export function ChangeUnit({
  applicationId,
  currentUnit,
}: {
  applicationId: string;
  currentUnit: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [unit, setUnit] = useState(currentUnit);

  const save = () => {
    startTransition(async () => {
      const res = await changeEnforcementUnit(applicationId, unit);
      if (res.success) {
        toast.success("Unit changed. Reprint the ID card if it was already printed.");
        router.refresh();
      } else {
        toast.error(res.error || "Failed to change unit");
      }
    });
  };

  return (
    <div className="space-y-2">
      <span className="text-muted-foreground block text-xs">Change unit</span>
      <Select value={unit} onValueChange={setUnit} disabled={pending}>
        <SelectTrigger>
          <SelectValue placeholder="Choose a unit" />
        </SelectTrigger>
        <SelectContent>
          {ENFORCEMENT_TYPES.map((t) => (
            <SelectItem key={t.value} value={t.value}>
              {t.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        variant="outline"
        className="w-full"
        disabled={pending || unit === currentUnit}
        onClick={save}>
        {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Save unit
      </Button>
    </div>
  );
}
