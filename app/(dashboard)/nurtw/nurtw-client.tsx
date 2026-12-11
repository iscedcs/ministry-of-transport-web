"use client";

import { useState, useTransition } from "react";
import { Camera, CheckCircle2, Search, SearchX, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CvrStickerScannerModal } from "@/components/cvr/cvr-sticker-scanner-modal";
import { verifyWithNurtw } from "@/app/actions/nurtw";
import type { NurtwCheck, NurtwResult } from "@/lib/nurtw";

const CHECKS: { type: NurtwCheck["type"]; label: string; help: string }[] = [
  {
    type: "plate",
    label: "Plate number",
    help: "Is this vehicle on the NURTW register?",
  },
  {
    type: "sticker",
    label: "Sticker",
    help: "Is this NURTW sticker genuine and active?",
  },
  {
    type: "combined",
    label: "Plate + sticker",
    help: "Does this sticker belong to this vehicle? Catches a sticker moved from another one.",
  },
  {
    type: "membership",
    label: "Member",
    help: "Is this a member in good standing? Use the number printed on their card.",
  },
];

export default function NurtwClient() {
  const [type, setType] = useState<NurtwCheck["type"]>("plate");
  const [plateNumber, setPlateNumber] = useState("");
  const [stickerCode, setStickerCode] = useState("");
  const [number, setNumber] = useState("");
  const [result, setResult] = useState<NurtwResult | null>(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  const needsPlate = type === "plate" || type === "combined";
  const needsSticker = type === "sticker" || type === "combined";
  const ready =
    (!needsPlate || plateNumber.trim()) &&
    (!needsSticker || stickerCode.trim()) &&
    (type !== "membership" || number.trim());

  // An old answer must never sit beside newly typed details.
  const edit = (set: (v: string) => void) => (value: string) => {
    set(value);
    setResult(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || isPending) return;
    setResult(null);
    startTransition(async () => {
      try {
        setResult(await verifyWithNurtw({ type, plateNumber, stickerCode, number }));
      } catch {
        setResult({ ok: false, error: "The check did not go through. Please try again." });
      }
    });
  };

  return (
    <div className="max-w-2xl mx-auto py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          NURTW Verification
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Check a vehicle, sticker or member against the records of the National
          Union of Road Transport Workers.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {CHECKS.map((c) => (
          <button
            key={c.type}
            type="button"
            disabled={isPending}
            aria-pressed={type === c.type}
            onClick={() => {
              setType(c.type);
              setResult(null);
            }}
            className={`px-4 py-2 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
              type === c.type
                ? "bg-primary text-primary-foreground"
                : "bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}>
            {c.label}
          </button>
        ))}
      </div>

      <Card className="border-border/60 bg-card">
        <CardContent className="p-5">
          <form onSubmit={handleSubmit} className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {CHECKS.find((c) => c.type === type)?.help}
            </p>

            {needsPlate && (
              <div className="space-y-1.5">
                <Label htmlFor="nurtwPlate">Plate number</Label>
                <Input
                  id="nurtwPlate"
                  value={plateNumber}
                  onChange={(e) => edit(setPlateNumber)(e.target.value)}
                  placeholder="e.g. ABC 123 XY"
                  autoComplete="off"
                  className="font-mono uppercase"
                />
              </div>
            )}

            {needsSticker && (
              <div className="space-y-1.5">
                <Label htmlFor="nurtwSticker">Sticker code</Label>
                <div className="flex gap-2">
                  <Input
                    id="nurtwSticker"
                    value={stickerCode}
                    onChange={(e) => edit(setStickerCode)(e.target.value)}
                    placeholder="Scan the QR code or type the sticker number"
                    autoComplete="off"
                    className="font-mono"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsScannerOpen(true)}
                    className="gap-1.5 cursor-pointer">
                    <Camera className="w-4 h-4" /> Scan
                  </Button>
                </div>
              </div>
            )}

            {type === "membership" && (
              <div className="space-y-1.5">
                <Label htmlFor="nurtwNumber">Membership or card number</Label>
                <Input
                  id="nurtwNumber"
                  value={number}
                  onChange={(e) => edit(setNumber)(e.target.value)}
                  placeholder="As printed on the card"
                  autoComplete="off"
                  className="font-mono"
                />
              </div>
            )}

            <Button
              type="submit"
              disabled={!ready || isPending}
              className="gap-2 w-full cursor-pointer">
              <Search className="w-4 h-4" />
              {isPending ? "Checking with NURTW..." : "Verify"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <div aria-live="polite">
        {result && !result.ok && (
          <div className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 p-4">
            <AlertCircle className="w-5 h-5 text-destructive shrink-0" />
            <div className="text-sm">
              <p className="text-foreground font-medium">{result.error}</p>
              {result.reference && (
                <p className="text-xs text-muted-foreground mt-1 font-mono break-all">
                  Reference: {result.reference}
                </p>
              )}
            </div>
          </div>
        )}

        {result?.ok && (
          <div
            className={`rounded-2xl border p-5 space-y-4 ${
              result.answer.found
                ? "border-emerald-500/40 bg-emerald-500/10"
                : "border-amber-500/40 bg-amber-500/10"
            }`}>
            <div className="flex items-start gap-3">
              {result.answer.found ? (
                <CheckCircle2 className="w-6 h-6 text-emerald-500 shrink-0" />
              ) : (
                <SearchX className="w-6 h-6 text-amber-500 shrink-0" />
              )}
              <div>
                <h2 className="text-lg font-bold text-foreground">
                  {result.answer.found ? "NURTW record found" : "No NURTW record found"}
                </h2>
                <p className="text-sm text-muted-foreground mt-0.5">
                  {result.answer.statement}
                </p>
              </div>
            </div>

            {result.answer.fields.length > 0 && (
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-background/60 border border-border/60 p-4">
                {result.answer.fields.map((f) => (
                  <div key={f.label}>
                    <dt className="text-[11px] text-muted-foreground">{f.label}</dt>
                    <dd className="text-sm font-semibold text-foreground break-words">
                      {f.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}

            {!result.answer.found && (
              <p className="text-sm text-foreground">
                NURTW does not say why. Check what you entered against the
                vehicle or card
                {type === "combined" &&
                  ", and note that the sticker may belong to a different vehicle"}
                .
              </p>
            )}

            <div className="text-xs text-muted-foreground space-y-1 border-t border-border/60 pt-3">
              <p>
                {result.answer.limitation ||
                  "A match confirms only that an NURTW record exists. It is not evidence of ownership, roadworthiness, licensing or insurance."}
              </p>
              <p className="font-mono break-all">
                {result.answer.verifiedAt &&
                  `Checked ${new Date(result.answer.verifiedAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos" })} · `}
                Reference: {result.answer.requestId}
              </p>
            </div>
          </div>
        )}
      </div>

      <CvrStickerScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScanSuccess={edit(setStickerCode)}
        title="Scan NURTW Sticker"
        placeholder="Sticker number"
      />
    </div>
  );
}
