import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { databaseConfig } from "./lib/database-config.mjs";
import { runMigrations } from "./lib/migration-runner.mjs";

if (process.env.NODE_ENV === "production") {
  console.error("O seed de desenvolvimento não roda em produção.");
  process.exit(2);
}
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("Defina DATABASE_URL.");
  process.exit(2);
}

const TEAM_TEMPLATE = "00000000-0000-4000-8000-000000000001";
const INTERVIEW_TEMPLATE = "00000000-0000-4000-8000-000000000002";
const devEmail = (process.env.AVEIA_DEV_EMAIL ?? "lia.moreira@exemplo.com").toLowerCase();

const pool = new pg.Pool({ ...databaseConfig(connectionString), max: 2 });

async function user(email, name) {
  const result = await pool.query(
    "INSERT INTO users (email, name) VALUES ($1, $2) ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id",
    [email, name],
  );
  return result.rows[0].id;
}

async function folder(name, color, creator, members) {
  const result = await pool.query("INSERT INTO folders (name, color, created_by) VALUES ($1, $2, $3) RETURNING id", [name, color, creator]);
  const id = result.rows[0].id;
  for (const member of members) {
    await pool.query("INSERT INTO folder_members (folder_id, user_id, added_by) VALUES ($1, $2, $3)", [id, member, creator]);
  }
  return id;
}

function at(daysAgo, hour, minute) {
  const now = new Date();
  const local = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000);
  const dayInSaoPaulo = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(local);
  return new Date(`${dayInSaoPaulo}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00-03:00`);
}

function task(owner, text, { kind = "explicit", mine = false } = {}) {
  return { id: createHash("sha256").update(text.toLowerCase()).digest("hex").slice(0, 16), text, owner, kind, mine };
}

let meetingSequence = 0;

async function meeting(input) {
  meetingSequence += 1;
  const id = `seed${String(meetingSequence).padStart(2, "0")}${Math.random().toString(36).slice(2, 10)}`.replace(/[^a-z0-9]/g, "x");
  const ended = new Date(input.startedAt.getTime() + input.minutes * 60_000);
  await pool.query(
    `INSERT INTO meetings (id, owner_id, title, state, source, audio_sources, visibility, folder_id, share_transcript,
                           template_id, started_at, ended_at, seconds, last_beat_at, ended_reason, summary_error)
     VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8, $9, $10, $11, $12, $13, $12, 'stopped', $14)`,
    [
      id,
      input.owner,
      input.title,
      input.state ?? "ready",
      input.source ?? "captions",
      input.audioSources ?? [],
      input.visibility ?? "private",
      input.folder ?? null,
      input.shareTranscript ?? true,
      input.template ?? TEAM_TEMPLATE,
      input.startedAt,
      ended,
      input.minutes * 60,
      input.state === "summary-failed" ? "no-key" : null,
    ],
  );
  let offset = 0;
  for (const [index, [speaker, text]] of (input.lines ?? []).entries()) {
    offset += 17_000;
    await pool.query(
      "INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, $3, $4, $5, $6)",
      [id, `seed-${index}`, new Date(input.startedAt.getTime() + offset), input.source === "audio" ? "mic" : "caption", speaker, text],
    );
  }
  await pool.query("INSERT INTO notes (meeting_id, my_notes, generated, template_id, generated_at) VALUES ($1, $2, $3::jsonb, $4, $5)", [
    id,
    input.myNotes ?? "",
    input.generated ? JSON.stringify({ ...input.generated, templateName: input.templateName ?? "Reunião de time", model: "seed" }) : null,
    input.generated ? (input.template ?? TEAM_TEMPLATE) : null,
    input.generated ? ended : null,
  ]);
  return id;
}

try {
  const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
  await runMigrations({ pool, directory });
  const lia = await user(devEmail, "Lia Moreira");
  const already = await pool.query("SELECT count(*)::int AS total FROM meetings WHERE owner_id = $1", [lia]);
  if (already.rows[0].total > 0) {
    console.log("Este banco já tem reuniões da pessoa de desenvolvimento. Nada foi semeado.");
    process.exit(0);
  }
  const caio = await user("caio.tavares@exemplo.com", "Caio Tavares");
  const bruna = await user("bruna.reis@exemplo.com", "Bruna Reis");
  const rafa = await user("rafa.lima@exemplo.com", "Rafa Lima");
  const dani = await user("dani.prado@parceira.com.br", "Dani Prado");

  const produto = await folder("Produto", "a", lia, [lia, caio, bruna, rafa, dani]);
  const engenharia = await folder("Engenharia", "b", caio, [caio, lia, rafa]);
  const lojas = await folder("Conversas com lojas", "c", lia, [lia, bruna, dani]);

  const section = (title, instruction) => ({ title, instruction });
  await pool.query(
    "INSERT INTO templates (owner_id, name, context, sections, title_keywords) VALUES ($1, $2, $3, $4::jsonb, $5::text[])",
    [
      lia,
      "1:1",
      "Sou a Lia, líder de produto. Esta é uma conversa quinzenal individual com uma pessoa do meu time. O foco não é o trabalho do dia a dia: é carreira, bem-estar e evolução. Não resuma demais, preserve o que foi dito e como foi dito.",
      JSON.stringify([
        section("Como a pessoa está", "Registre como a pessoa descreveu o próprio momento, no profissional e no pessoal, se foi trazido."),
        section("Temas de desenvolvimento discutidos", "Que temas de crescimento apareceram, e o que cada lado disse. Preserve a conversa, não só a conclusão."),
        section("Desafios e dificuldades", "O que foi sinalizado como difícil ou travado, há quanto tempo, e o que já foi tentado."),
        section("Próximos passos", "O que ficou combinado, com dono e prazo quando houver. O que ficou em aberto entra também."),
      ]),
      ["1:1", "one on one"],
    ],
  );
  for (const name of ["Checkpoint", "Retrospectiva"]) {
    await pool.query("INSERT INTO templates (owner_id, name, context, sections) VALUES ($1, $2, '', $3::jsonb)", [
      lia,
      name,
      JSON.stringify([section("O que andou", "O que foi entregue desde a última vez."), section("O que travou", "Impedimentos e riscos."), section("Combinados", "O que cada pessoa leva.")]),
    ]);
  }
  await pool.query(
    "INSERT INTO templates (owner_id, folder_id, name, context, sections, title_keywords) VALUES ($1, $2, $3, $4, $5::jsonb, $6::text[])",
    [
      lia,
      lojas,
      "Devolutiva de loja",
      "Conversa com a equipe de uma loja da Northwind sobre como foi o período.",
      JSON.stringify([section("O que a loja contou", "Fatos e percepções trazidos pela loja."), section("Pedidos", "O que pediram, com quem pediu."), section("Próximos passos", "Quem faz o quê, com prazo.")]),
      ["devolutiva"],
    ],
  );

  await meeting({
    owner: lia,
    title: "Planejamento do trimestre",
    startedAt: at(0, 14, 0),
    minutes: 52,
    visibility: "folder",
    folder: produto,
    myNotes: "assinatura de café entra primeiro\npiloto em 5 lojas, começa dia 20\nrelatório: planilha sim, pdf não",
    lines: [
      ["Caio Tavares", "Eu começaria pela assinatura de café, é o que as lojas mais pedem desde agosto."],
      ["Bruna Reis", "Concordo, e a tela é pequena. Consigo desenhar nesta semana."],
      ["Rafa Lima", "Só preciso saber quantos gerentes abrem o relatório hoje, senão a gente mede no escuro."],
      ["Você", "Fechado. Piloto em cinco lojas, começando dia vinte."],
      ["Dani Prado", "E o relatório sai em planilha ou a gente ainda quer o PDF?"],
      ["Você", "Planilha sim, PDF não nesta versão."],
    ],
    generated: {
      summary: "O time fechou as três apostas do trimestre e adiou a vitrine nova para fevereiro.",
      sections: [
        {
          title: "Decisões",
          items: [
            { text: "**A assinatura de café entra primeiro**, com piloto em 5 lojas a partir do dia 20.", mine: true },
            { text: "A vitrine nova fica para fevereiro: depende do redesenho da busca.", mine: false },
            { text: "O relatório da loja ganha exportação em planilha, sem PDF nesta versão.", mine: true },
          ],
        },
        {
          title: "Próximos passos",
          items: [
            { text: "**Caio** fecha a lista das 5 lojas do piloto até sexta.", mine: false },
            { text: "**Bruna** desenha a tela da assinatura até quinta.", mine: false },
            { text: "**Rafa** mede quantos gerentes abrem o relatório hoje.", mine: false },
            { text: "**Lia** avisa as lojas sobre a data do piloto.", mine: false },
          ],
        },
        { title: "Ficou em aberto", items: [{ text: "Quem responde pelo suporte do piloto na primeira semana.", mine: false }] },
      ],
      tasks: [
        task("Caio Tavares", "Fechar a lista das 5 lojas do piloto até sexta"),
        task("Bruna Reis", "Desenhar a tela da assinatura até quinta"),
        task("Rafa Lima", "Medir quantos gerentes abrem o relatório hoje"),
        task("Lia Moreira", "Avisar as lojas sobre a data do piloto", { mine: true }),
      ],
    },
  });

  await meeting({
    owner: lia,
    title: "Conversa de corredor sobre o cadastro",
    startedAt: at(0, 11, 20),
    minutes: 9,
    source: "audio",
    audioSources: ["mic"],
    lines: [["Lia Moreira", "A ideia é encurtar o cadastro no aplicativo para três passos, sem pedir o endereço logo de cara."]],
    generated: {
      summary: "Ideia falada sobre encurtar o cadastro no aplicativo.",
      sections: [
        { title: "Decisões", items: [] },
        { title: "Próximos passos", items: [] },
        { title: "Ficou em aberto", items: [{ text: "Se dá para pedir o endereço só na primeira entrega.", mine: false }] },
      ],
    },
  });

  await meeting({
    owner: lia,
    title: "1:1 com Caio",
    startedAt: at(0, 9, 30),
    minutes: 31,
    state: "summarizing",
    lines: [["Caio Tavares", "Queria falar de como dividir meu tempo entre o piloto e a revisão semanal."]],
  });

  await meeting({
    owner: lia,
    title: "Devolutiva da loja piloto",
    startedAt: at(1, 16, 0),
    minutes: 47,
    visibility: "folder",
    folder: lojas,
    shareTranscript: false,
    lines: [
      ["Você", "Obrigada por receberem a gente. Como foi o primeiro mês?"],
      ["Marina Couto", "A equipe gostou, mas o treinamento em três encontros ficou pesado."],
      ["Gerente da loja", "Um encontro só resolveria, de preferência antes de abrir."],
      ["Barista convidado", "Com a assinatura, a gente saberia quantos cafés preparar de manhã."],
      ["Bruna Reis", "Anotado. A gente leva a assinatura para o próximo ciclo."],
    ],
    generated: {
      summary: "A loja segue no piloto e pediu um treinamento mais curto.",
      sections: [
        { title: "Decisões", items: [{ text: "A loja segue no piloto até dezembro.", mine: false }, { text: "O treinamento da equipe vira um encontro só.", mine: false }] },
        {
          title: "Próximos passos",
          items: [
            { text: "**Bruna** manda a proposta do encontro único até quarta.", mine: false },
            { text: "**Lia** leva o pedido da assinatura para o planejamento.", mine: false },
          ],
        },
        { title: "Ficou em aberto", items: [] },
      ],
      tasks: [
        task("Bruna Reis", "Mandar a proposta do encontro único até quarta"),
        task("Lia Moreira", "Levar o pedido da assinatura para o planejamento", { mine: true }),
      ],
    },
  });

  await meeting({
    owner: caio,
    title: "Revisão semanal de engenharia",
    startedAt: at(1, 10, 0),
    minutes: 58,
    visibility: "folder",
    folder: engenharia,
    lines: [
      ["Caio Tavares", "A fila de deploy voltou ao normal depois da troca dos runners."],
      ["Rafa Lima", "Falta medir o tempo de build com o cache novo."],
      ["Lia Moreira", "Do lado de produto, o piloto começa dia vinte."],
    ],
    generated: {
      summary: "Deploy estabilizado e piloto da assinatura confirmado para o dia 20.",
      sections: [
        { title: "Decisões", items: [{ text: "Os runners novos ficam.", mine: false }, { text: "O cache de build entra em teste por uma semana.", mine: false }, { text: "Nada de deploy na véspera do piloto.", mine: false }] },
        { title: "Próximos passos", items: [{ text: "**Rafa** mede o tempo de build com o cache novo.", mine: false }, { text: "**Lia** confirma a data do piloto com as lojas.", mine: false }] },
        { title: "Ficou em aberto", items: [] },
      ],
      tasks: [
        task("Rafa Lima", "Medir o tempo de build com o cache novo"),
        task("Lia Moreira", "Confirmar a data do piloto com as lojas", { kind: "inferred" }),
      ],
    },
  });

  await meeting({
    owner: lia,
    title: "Entrevista com cliente da assinatura",
    startedAt: at(1, 8, 30),
    minutes: 38,
    visibility: "link",
    template: INTERVIEW_TEMPLATE,
    templateName: "Entrevista",
    lines: [
      ["Você", "Como você escolhe o café da semana?"],
      ["Cliente entrevistada", "Eu provo três na loja e levo um, senão o pacote fica pela metade."],
    ],
    generated: {
      summary: "A cliente prova três cafés na loja antes de escolher o da semana.",
      sections: [
        { title: "Quem é a pessoa", items: [{ text: "Cliente que compra café toda semana na mesma loja.", mine: false }] },
        { title: "O que ela contou", items: [{ text: "Prova três cafés e leva o que mais gostou.", mine: false }] },
        { title: "Dores e pedidos", items: [{ text: "Quer pacotes menores para variar mais.", mine: false }] },
        { title: "Frases para guardar", items: [{ text: "\"Senão o pacote fica pela metade.\"", mine: false }] },
      ],
    },
  });

  await meeting({
    owner: lia,
    title: "Alinhamento com as lojas",
    startedAt: at(3, 15, 0),
    minutes: 24,
    state: "summary-failed",
    lines: [["Dani Prado", "Preciso da lista das lojas do piloto para avisar os gerentes."]],
    myNotes: "avisar os gerentes até sexta",
  });

  console.log(`Seed pronto. Pessoa de desenvolvimento: ${devEmail}`);
} finally {
  await pool.end();
}
