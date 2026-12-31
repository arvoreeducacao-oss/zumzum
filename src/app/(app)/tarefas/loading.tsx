import { PhoneRouteSkeleton } from "@/components/phone/PhoneRouteSkeleton";
import { SkeletonList, SkeletonPage } from "@/components/Skeleton";
import { usesPhoneLayout } from "@/lib/session";

export default async function Loading() {
  if (await usesPhoneLayout()) return <PhoneRouteSkeleton />;
  return (
    <SkeletonPage title={220} top={false}>
      <SkeletonList rows={5} />
    </SkeletonPage>
  );
}
