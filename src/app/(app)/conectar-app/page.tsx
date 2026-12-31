import { redirect } from "next/navigation";

export default function MovedPage() {
  redirect("/configuracoes/app?conectar=1");
}
