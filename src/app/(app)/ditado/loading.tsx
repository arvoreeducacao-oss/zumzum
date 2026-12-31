import { PhoneRouteSkeleton } from "@/components/phone/PhoneRouteSkeleton";
import { SkeletonLines, SkeletonList, SkeletonPage } from "@/components/Skeleton";
import { usesPhoneLayout } from "@/lib/session";

export default async function Loading() {
  if (await usesPhoneLayout()) return <PhoneRouteSkeleton />;
  return (
    <SkeletonPage title={120} top={false}>
      <SkeletonLines rows={3} />
      <SkeletonList rows={4} />
    </SkeletonPage>
  );
}
