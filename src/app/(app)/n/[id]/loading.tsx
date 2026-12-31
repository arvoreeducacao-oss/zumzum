import { PhoneRouteSkeleton } from "@/components/phone/PhoneRouteSkeleton";
import { SkeletonNote, SkeletonTop } from "@/components/Skeleton";
import { usesPhoneLayout } from "@/lib/session";

export default async function Loading() {
  if (await usesPhoneLayout()) return <PhoneRouteSkeleton />;
  return (
    <main className="main" aria-busy="true">
      <span className="sr-only" role="status">
        Carregando a reunião
      </span>
      <SkeletonTop />
      <div className="body">
        <div className="col note">
          <SkeletonNote />
        </div>
      </div>
    </main>
  );
}
