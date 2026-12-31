export type TourCalendarState = "unavailable" | "disconnected" | "connected";

export type TourFacts = {
  organizationName: string;
  extensionConnected: boolean;
  calendar: TourCalendarState;
  elevenLabsOn: boolean;
  isAdmin: boolean;
  needsAiKey: boolean;
};

type TourAction = { label: string; href: string; main?: boolean };

export type TourStep = { id: string; target: string | null; title: string; body: string; action?: TourAction };

function computerSteps({ organizationName, extensionConnected, calendar, elevenLabsOn, isAdmin, needsAiKey }: TourFacts): TourStep[] {
  const steps: TourStep[] = [
    {
      id: "boas-vindas",
      target: null,
      title: "Boas-vindas ao ZumZum",
      body: `O ZumZum é o caderno de reuniões da ${organizationName}. Ele grava a reunião, guarda a transcrição e escreve as notas com IA. Não entra nenhum bot na chamada. Veja em um minuto o que cada parte faz.`,
    },
    {
      id: "gravar",
      target: "nova-gravacao",
      title: "Grave qualquer reunião",
      body: "Clique em Nova gravação. O ZumZum grava pelo microfone e pelo som da aba do navegador. Funciona com Meet, Zoom, Teams ou uma conversa na sala. Ao parar, as notas ficam prontas em poucos minutos.",
    },
    {
      id: "extensao",
      target: extensionConnected ? null : "extensao-status",
      title: "A extensão é opcional",
      body: extensionConnected
        ? "Sua extensão já está conectada. Nas reuniões do Meet que você grava, ela dá a cada fala o nome de quem falou."
        : "Você não precisa da extensão para usar o ZumZum. Com ela, as reuniões do Meet que você grava saem com o nome de quem fala. Durante a gravação, ela lê a legenda do Meet sem mostrar a legenda na chamada. Chrome e Firefox.",
      action: extensionConnected ? undefined : { label: "Ver a extensão", href: "/configuracoes/extensao" },
    },
  ];
  if (calendar === "disconnected") {
    steps.push({
      id: "agenda",
      target: "agenda-convite",
      title: "Conecte sua agenda",
      body: "Com a agenda do Google conectada, as reuniões de hoje aparecem no Início e você entra em cada uma com um clique. O ZumZum só lê os eventos, não muda nada.",
      action: { label: "Conectar agenda", href: "/api/calendar/connect" },
    });
  }
  if (calendar === "connected") {
    steps.push({
      id: "agenda",
      target: "agenda-de-hoje",
      title: "Sua agenda de hoje",
      body: "Sua agenda do Google já está conectada. As reuniões de hoje com chamada aparecem aqui, com o botão para entrar.",
    });
  }
  if (elevenLabsOn) {
    steps.push({
      id: "elevenlabs",
      target: "nav-configuracoes",
      title: "Cada fala com o nome de quem falou",
      body: "A transcrição pela ElevenLabs já vem ligada. Ao parar a gravação, o som da aba é separado por pessoa e o ZumZum tenta dar o nome de cada uma. Você troca isso em Configurações.",
    });
  }
  if (needsAiKey) {
    steps.push({
      id: "chave-de-ia",
      target: "nav-configuracoes",
      title: "Configure sua chave de IA",
      body: "Ponha a sua chave da Anthropic para as suas notas e respostas saírem por ela. Leva dois minutos: crie a chave no console e cole em Configurações.",
      action: { label: "Configurar minha chave", href: "/configuracoes/chave-de-ia", main: true },
    });
  }
  steps.push(
    {
      id: "times",
      target: "times",
      title: "Compartilhe com o seu time",
      body: isAdmin
        ? "Cada reunião começa só sua. Na nota, compartilhe com um time ou por link. Como admin, você cria os times, escolhe quem está em cada um e define se o time é público ou privado em Gerenciar times."
        : "Cada reunião começa só sua. Na nota, compartilhe com um time ou por link. Time público: toda a empresa lê. Time privado: só quem está nele.",
    },
    {
      id: "perguntar",
      target: "perguntar",
      title: "Pergunte e busque",
      body: "Pergunte qualquer coisa sobre as suas reuniões, por exemplo \"o que decidimos sobre o piloto?\". A busca no alto acha palavras nas notas e nas transcrições.",
    },
    {
      id: "pronto",
      target: null,
      title: "Pronto para a primeira reunião",
      body: "Para ver este tour de novo, clique em Como o ZumZum funciona, na barra lateral.",
    },
  );
  return steps;
}

function phoneWords({ extensionConnected, calendar, isAdmin }: TourFacts): Record<string, Partial<TourStep>> {
  return {
    gravar: {
      target: "gravar",
      body: "Toque em Gravar. O ZumZum grava pelo microfone do celular, numa conversa na sala ou com a chamada no viva-voz. Ao parar, a reunião vai para o ZumZum e a IA escreve as notas.",
    },
    extensao: {
      target: null,
      title: "A extensão é do computador",
      body: extensionConnected
        ? "Sua extensão já está conectada. Nas reuniões do Meet que você grava no computador, ela dá a cada fala o nome de quem falou."
        : "Você não precisa da extensão para usar o ZumZum. Com ela, as reuniões do Meet que você grava no computador saem com o nome de quem fala. Chrome e Firefox.",
    },
    agenda:
      calendar === "disconnected"
        ? { target: "agenda-conectar", body: "Com a agenda do Google conectada, a próxima reunião aparece no Início e você entra nela com um toque. O ZumZum só lê os eventos, não muda nada." }
        : { target: "abrir-agenda", body: "Sua agenda do Google já está conectada. A próxima reunião com chamada aparece no Início, com o botão para entrar. As outras ficam na Agenda." },
    elevenlabs: {
      target: "conta",
      body: "A transcrição pela ElevenLabs já vem ligada. Nas reuniões que você grava no computador, o som da aba é separado por pessoa e o ZumZum tenta dar o nome de cada uma. Você troca isso em Gravação, na sua conta.",
    },
    "chave-de-ia": {
      target: "conta",
      body: "Ponha a sua chave da Anthropic para as suas notas e respostas saírem por ela. Leva dois minutos: crie a chave no console e cole em Chave de IA, na sua conta.",
    },
    times: {
      target: null,
      body: isAdmin
        ? "Cada reunião começa só sua. Na nota, compartilhe com um time ou por link. Como admin, você cria os times, escolhe quem está em cada um e define se o time é público ou privado em Times, na sua conta."
        : "Cada reunião começa só sua. Na nota, compartilhe com um time ou por link. Time público: toda a empresa lê. Time privado: só quem está nele.",
    },
    perguntar: {
      target: "buscar",
      body: "Toque na lupa para achar palavras nas notas e nas transcrições. Ali você também pergunta qualquer coisa sobre as suas reuniões, por exemplo \"o que decidimos sobre o piloto?\".",
    },
    pronto: { body: "Para ver este tour de novo, toque na sua foto e depois em Como o ZumZum funciona." },
  };
}

export function tourSteps(facts: TourFacts, onPhone: boolean): TourStep[] {
  const steps = computerSteps(facts);
  if (!onPhone) return steps;
  const words = phoneWords(facts);
  return steps.map((step) => ({ ...step, ...words[step.id] }));
}
