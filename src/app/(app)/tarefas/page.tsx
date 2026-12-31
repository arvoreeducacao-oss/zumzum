import type { Metadata } from "next";
import { MyTasks } from "@/components/MyTasks";
import { PhoneTasks } from "@/components/phone/tasks/PhoneTasks";
import { getPool } from "@/lib/db";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";
import { listMyTasks } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Minhas tarefas" };

export default async function MyTasksPage() {
  const user = await requireCurrentUser();
  if (await usesPhoneLayout()) return <PhoneTasks user={user} />;
  const groups = await listMyTasks(getPool(), { id: user.id, email: user.email, name: user.name });
  return (
    <main className="main">
      <div className="body">
        <div className="col note">
          <h1>Minhas tarefas</h1>
          <p className="muted" style={{ marginTop: 8 }}>
            O que ficou com você nas reuniões dos últimos 90 dias que você pode ler.
          </p>
          <MyTasks groups={groups} />
        </div>
      </div>
    </main>
  );
}
