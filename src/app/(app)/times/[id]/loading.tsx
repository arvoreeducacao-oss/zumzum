import { PhonePlaceSkeleton } from "@/components/phone/PhoneSkeleton";
import { SkeletonList, SkeletonPage } from "@/components/Skeleton";
import { usesPhoneLayout } from "@/lib/session";

export default async function Loading() {
  if (await usesPhoneLayout()) return <PhonePlaceSkeleton />;
  return (
    <SkeletonPage title={200}>
      <SkeletonList rows={4} />
    </SkeletonPage>
  );
}
