import { redirect } from "next/navigation";

export default async function EditRteanVehicleRedirectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/rtean/${id}?edit=true`);
}
