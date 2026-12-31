"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client-api";
import type { Recipe } from "@/lib/recipes";
import type { PhoneIconName } from "../icon-paths";
import { NameSheet } from "../NameSheet";
import { PhoneIcon } from "../PhoneIcon";

const FOLDER_NAME_CHARS = 60;

export type Shelf = { id: string; name: string; count: number };
export type TeamShelves = { first: Shelf[]; others: Shelf[] };

function ShelfRow({ href, icon, shelf, dataEl }: { href: string; icon: PhoneIconName; shelf: Shelf; dataEl: string }) {
  return (
    <Link href={href} className="ph-op" data-el={dataEl}>
      <PhoneIcon name={icon} />
      <span className="ph-grow ph-cut">{shelf.name}</span>
      <em className="ph-num">
        {shelf.count}
        <PhoneIcon name="caret-right" size={14} />
      </em>
    </Link>
  );
}

function Folders({ folders }: { folders: Shelf[] }) {
  const router = useRouter();
  const [naming, setNaming] = useState(false);
  async function create(name: string) {
    const { id } = await api<{ id: string }>("/api/personal-folders", { body: { name } });
    router.push(`/pastas/${id}`);
  }
  return (
    <section aria-labelledby="suas-pastas">
      <div className="ph-sec">
        <h2 id="suas-pastas">Pastas</h2>
        {folders.length > 0 ? (
          <button type="button" aria-label="Nova pasta" aria-haspopup="dialog" data-el="nova-pasta" onClick={() => setNaming(true)}>
            Nova
          </button>
        ) : null}
      </div>
      <div className="ph-group-box">
        {folders.map((folder) => (
          <ShelfRow key={folder.id} href={`/pastas/${folder.id}`} icon="folder" shelf={folder} dataEl="abrir-pasta" />
        ))}
        {folders.length === 0 ? (
          <button type="button" className="ph-op" aria-haspopup="dialog" data-el="nova-pasta" onClick={() => setNaming(true)}>
            <PhoneIcon name="folder-simple-plus" />
            <span className="ph-grow">Nova pasta</span>
          </button>
        ) : null}
      </div>
      {naming ? <NameSheet title="Nova pasta" label="Nome da pasta" submit="Criar" maxChars={FOLDER_NAME_CHARS} dataEl="folha-nova-pasta" onSave={create} onClose={() => setNaming(false)} /> : null}
    </section>
  );
}

function Teams({ teams }: { teams: TeamShelves }) {
  const [all, setAll] = useState(teams.first.length === 0);
  const shown = all ? [...teams.first, ...teams.others] : teams.first;
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby="seus-times">
      <h2 id="seus-times" className="ph-sec">
        Times
      </h2>
      <div className="ph-group-box">
        {shown.map((team) => (
          <ShelfRow key={team.id} href={`/times/${team.id}`} icon="users-three" shelf={team} dataEl="abrir-time" />
        ))}
        {all || teams.others.length === 0 ? null : (
          <button type="button" className="ph-op" data-el="ver-todos-os-times" onClick={() => setAll(true)}>
            <PhoneIcon name="caret-down" size={20} />
            <span className="ph-grow">Ver todos os times</span>
            <em className="ph-num">{teams.first.length + teams.others.length}</em>
          </button>
        )}
      </div>
    </section>
  );
}

function Questions({ questions, onAsk, onOpen }: { questions: Pick<Recipe, "id" | "title" | "prompt">[]; onAsk: (question: string) => void; onOpen: () => void }) {
  return (
    <section aria-labelledby="pergunte-a-todas">
      <h2 id="pergunte-a-todas" className="ph-sec">
        Pergunte a todas
      </h2>
      <div className="ph-group-box">
        {questions.map((question) => (
          <button key={question.id} type="button" className="ph-op" aria-haspopup="dialog" data-el="pergunta-pronta" onClick={() => onAsk(question.prompt)}>
            <PhoneIcon name="chat-circle-text" />
            <span className="ph-grow">{question.title}</span>
          </button>
        ))}
        <button type="button" className="ph-op" aria-haspopup="dialog" data-el="fazer-pergunta" onClick={onOpen}>
          <PhoneIcon name="chat-circle-text" />
          <span className="ph-grow">{questions.length === 0 ? "Fazer uma pergunta" : "Fazer outra pergunta"}</span>
        </button>
      </div>
    </section>
  );
}

type SearchShelvesProps = { folders: Shelf[]; teams: TeamShelves; questions: Pick<Recipe, "id" | "title" | "prompt">[] | null; onAsk: (question: string) => void; onOpenAsk: () => void };

export function SearchShelves({ folders, teams, questions, onAsk, onOpenAsk }: SearchShelvesProps) {
  return (
    <>
      <Folders folders={folders} />
      <Teams teams={teams} />
      {questions ? <Questions questions={questions} onAsk={onAsk} onOpen={onOpenAsk} /> : null}
    </>
  );
}
