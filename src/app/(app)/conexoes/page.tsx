import { redirect } from "next/navigation";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function MovedPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  if (typeof params.erro !== "string") redirect("/configuracoes/agenda");
  const item = params.erro.startsWith("granola-") ? "granola" : "agenda";
  redirect(`/configuracoes/${item}?erro=${encodeURIComponent(params.erro)}`);
}
