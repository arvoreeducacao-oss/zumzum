import { describe, expect, it } from "vitest";
import { applyDictionary, countWords, dictationPrompt, expandSnippets, finishDictation, speaksForItself, stripWrapping, type DictationModel } from "@/lib/dictation/cleanup";
import { categoryOfApp, DEFAULT_DICTATION_PREFERENCES, parseDictationPatch, parseDictationPreferences } from "@/lib/dictation/preferences";
import { HttpError } from "@/lib/errors";

const preferences = { ...DEFAULT_DICTATION_PREFERENCES, dictionary: ["HubSpot", "OMS"], snippets: [{ trigger: "meu link", text: "https://cal.com/lia" }] };

function fakeModel(answer: string | Error): DictationModel & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    id: "fake",
    prompts,
    async write({ prompt }) {
      prompts.push(prompt);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

describe("ditado", () => {
  it("expande atalho de texto falado, sozinho ou no meio da frase", () => {
    expect(expandSnippets("Meu link.", preferences.snippets)).toBe("https://cal.com/lia");
    expect(expandSnippets("Pode marcar aqui: meu link. Valeu", preferences.snippets)).toBe("Pode marcar aqui: https://cal.com/lia Valeu");
    expect(expandSnippets("meu linkedin", preferences.snippets)).toBe("meu linkedin");
  });

  it("corrige a grafia pelo dicionário sem mexer em parte de palavra", () => {
    expect(applyDictionary("o hubspot e o oms; omsx fica", preferences.dictionary)).toBe("o HubSpot e o OMS; omsx fica");
  });

  it("sabe que tipo de app recebe o texto", () => {
    expect(categoryOfApp("Slack")).toBe("messages");
    expect(categoryOfApp("WhatsApp")).toBe("messages");
    expect(categoryOfApp("Mail")).toBe("email");
    expect(categoryOfApp("Notion")).toBe("documents");
    expect(categoryOfApp("Cursor")).toBe("code");
    expect(categoryOfApp("Google Chrome")).toBe("other");
    expect(categoryOfApp("")).toBe("other");
  });

  it("o prompt leva o estilo do tipo de app e o dicionário", () => {
    const prompt = dictationPrompt({ raw: "é tipo manda pro hubspot", app: "Slack", preferences, ownerName: "Lia" });
    expect(prompt).toContain("Tom casual");
    expect(prompt).toContain("<dicionario>\nHubSpot\nOMS\n</dicionario>");
    expect(prompt).toContain("<fala>\né tipo manda pro hubspot\n</fala>");
    expect(dictationPrompt({ raw: "x", app: "Cursor", preferences, ownerName: "J" })).toContain("app de programação");
  });

  it("limpa pelo modelo e cai para o texto cru quando o modelo falha", async () => {
    const model = fakeModel('"Manda pro hubspot, meu link"');
    expect(await finishDictation({ raw: "é manda pro hubspot meu link", mode: "dictate", selection: "", app: "Slack", ownerName: "J", preferences, model })).toBe("Manda pro HubSpot, https://cal.com/lia");
    const broken = fakeModel(new Error("fora do ar"));
    expect(await finishDictation({ raw: "manda pro hubspot", mode: "dictate", selection: "", app: "Slack", ownerName: "J", preferences, model: broken })).toBe("manda pro HubSpot");
  });

  it("sem limpeza, não chama o modelo", async () => {
    const model = fakeModel("não devia");
    const text = await finishDictation({ raw: "oi oms", mode: "dictate", selection: "", app: "", ownerName: "J", preferences: { ...preferences, cleanup: "none" }, model });
    expect(text).toBe("oi OMS");
    expect(model.prompts).toEqual([]);
  });

  it("modo comando reescreve a seleção e nunca cola a instrução por cima dela", async () => {
    const model = fakeModel("Texto curto.");
    expect(await finishDictation({ raw: "deixa mais curto", mode: "command", selection: "Um texto bem comprido.", app: "Mail", ownerName: "J", preferences, model })).toBe("Texto curto.");
    expect(model.prompts[0]).toContain("<texto_selecionado>\nUm texto bem comprido.\n</texto_selecionado>");
    await expect(finishDictation({ raw: "x", mode: "command", selection: "y", app: "", ownerName: "J", preferences, model: fakeModel("") })).rejects.toBeInstanceOf(HttpError);
    await expect(finishDictation({ raw: "x", mode: "command", selection: "y", app: "", ownerName: "J", preferences, model: null })).rejects.toMatchObject({ code: "no-key" });
  });

  it("tira cerca e aspas que o modelo às vezes devolve e conta palavras", () => {
    expect(stripWrapping("```\noi\n```")).toBe("oi");
    expect(countWords("Oi, tudo bem? — 3 itens")).toBe(5);
  });
});

describe("ditado curto", () => {
  it("fala de até três palavras sem formatação ditada não passa pelo modelo", async () => {
    expect(speaksForItself("Pode ser")).toBe(true);
    expect(speaksForItself("Valeu, obrigado")).toBe(true);
    expect(speaksForItself("ok vírgula valeu")).toBe(false);
    expect(speaksForItself("Pode marcar amanhã cedo")).toBe(false);
    const model: DictationModel = { id: "falso", write: async () => "NÃO DEVIA" };
    const text = await finishDictation({ raw: "Pode ser", mode: "dictate", selection: "", app: "Slack", ownerName: "Lia", preferences: DEFAULT_DICTATION_PREFERENCES, model });
    expect(text).toBe("Pode ser");
  });
});

describe("preferências do ditado", () => {
  it("lê o guardado e completa o que falta com o padrão", () => {
    const parsed = parseDictationPreferences({ dictation: { cleanup: "medium", dictionary: ["OMS", "oms", " ", 3], snippets: [{ trigger: "assinatura", text: "Abraço" }, { trigger: "", text: "x" }], styles: { email: "casual", inventado: "formal" } } });
    expect(parsed.cleanup).toBe("medium");
    expect(parsed.dictionary).toEqual(["OMS"]);
    expect(parsed.snippets).toEqual([{ trigger: "assinatura", text: "Abraço" }]);
    expect(parsed.styles.email).toBe("casual");
    expect(parsed.styles.messages).toBe("casual");
    expect(parseDictationPreferences(null)).toEqual(DEFAULT_DICTATION_PREFERENCES);
  });

  it("recusa mudança inválida", () => {
    expect(() => parseDictationPatch({ cleanup: "total" })).toThrow(HttpError);
    expect(() => parseDictationPatch({ styles: { email: "gritando" } })).toThrow(HttpError);
    expect(parseDictationPatch({ styles: { code: "formal" } }).styles?.code).toBe("formal");
  });
});
