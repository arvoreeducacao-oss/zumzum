import Link from "next/link";
import { usesPhoneLayout } from "@/lib/session";

const TITLE = "Não encontrei essa página";
const WHY = "A reunião pode ter ido para a lixeira, ou quem gravou ainda não compartilhou com você.";

export default async function NotFound() {
  if (await usesPhoneLayout()) {
    return (
      <main className="ph-page" data-el="nao-encontrei">
        <div className="ph-empty">
          <i className="ph-glyph" aria-hidden="true" />
          <h1>{TITLE}</h1>
          <p>{WHY}</p>
          <Link href="/" className="ph-bt w">
            Voltar para o início
          </Link>
        </div>
      </main>
    );
  }
  return (
    <main className="main">
      <div className="body">
        <div className="col narrow">
          <h1>{TITLE}</h1>
          <p className="muted" style={{ marginTop: 8 }}>
            {WHY}
          </p>
          <p style={{ marginTop: 18 }}>
            <Link href="/" className="btn">
              Voltar para o início
            </Link>
          </p>
        </div>
      </div>
    </main>
  );
}
