import { PhoneRouteSkeleton } from "@/components/phone/PhoneRouteSkeleton";
import { SkeletonLines, SkeletonPage } from "@/components/Skeleton";
import { usesPhoneLayout } from "@/lib/session";

export default async function Loading() {
  if (await usesPhoneLayout()) return <PhoneRouteSkeleton />;
  return (
    <SkeletonPage title={260} top={false} narrow>
      <SkeletonLines rows={4} />
    </SkeletonPage>
  );
}
