import { requireRole } from "@/lib/auth";
import { NURTW_VERIFY_ROLES } from "@/lib/nurtw-roles";
import NurtwClient from "./nurtw-client";

export const metadata = {
  title: "NURTW Verification — Ministry of Transport",
};

export default async function NurtwPage() {
  await requireRole(NURTW_VERIFY_ROLES);
  return <NurtwClient />;
}
