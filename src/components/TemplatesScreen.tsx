import { getPool } from "@/lib/db";
import { loadSidebar } from "@/lib/meetings";
import { granolaTemplateIds } from "@/lib/preferences";
import { requireCurrentUser } from "@/lib/session";
import { listTemplatesForUser } from "@/lib/templates";
import { TemplatesDialog } from "./TemplatesDialog";
import { TemplatesEditor } from "./TemplatesEditor";

type TemplatesParams = Promise<Record<string, string | string[] | undefined>>;

export async function TemplatesPanel({ searchParams }: { searchParams: TemplatesParams }) {
  const user = await requireCurrentUser();
  const pool = getPool();
  const [templates, sidebar, granolaIds, params] = await Promise.all([
    listTemplatesForUser(pool, user.id),
    loadSidebar(pool, { id: user.id, email: user.email }),
    granolaTemplateIds(pool, user.id),
    searchParams,
  ]);
  const requested = typeof params.modelo === "string" ? params.modelo : null;
  return (
    <TemplatesEditor
      templates={templates}
      folders={sidebar.folders.filter((folder) => folder.isMember).map((folder) => ({ id: folder.id, name: folder.name }))}
      userId={user.id}
      granolaIds={granolaIds}
      initialId={templates.some((template) => template.id === requested) ? requested : null}
    />
  );
}

export function TemplatesScreen({ searchParams, overlay }: { searchParams: TemplatesParams; overlay: boolean }) {
  return (
    <TemplatesDialog overlay={overlay}>
      <TemplatesPanel searchParams={searchParams} />
    </TemplatesDialog>
  );
}
