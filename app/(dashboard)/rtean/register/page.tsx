import { redirect } from "next/navigation";
import { getSession, authorize } from "@/lib/auth";
import { getRteanWriteRoles } from "@/lib/rtean-roles";
import { getRteanLgasAndTowns } from "@/app/actions/rtean";
import RegisterClient from "./register-client";

export const metadata = {
  title: "Register RTEAN Vehicle — Ministry of Transport",
};

export default async function RegisterRteanVehiclePage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) redirect("/unauthorized");

  const lgasRes = await getRteanLgasAndTowns();
  const lgas = lgasRes.success ? lgasRes.lgas : [];

  return <RegisterClient lgas={lgas} userRole={session.role} />;
}
