import { PhoneSearchSkeleton } from "@/components/phone/PhoneSkeleton";
import { SkeletonList, SkeletonPage } from "@/components/Skeleton";
import { usesPhoneLayout } from "@/lib/session";

export default async function Loading() {
  if (await usesPhoneLayout()) return <PhoneSearchSkeleton />;
  return (
    <SkeletonPage>
      <SkeletonList />
    </SkeletonPage>
  );
}
