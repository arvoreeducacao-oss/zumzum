export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export type ApiInit = { method?: string; body?: unknown; headers?: Record<string, string> };

export async function api<Result = unknown>(path: string, init: ApiInit = {}): Promise<Result> {
  const headers = { ...(init.body === undefined ? {} : { "content-type": "application/json" }), ...init.headers };
  const response = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
  });
  return answerOf<Result>(response);
}

export async function answerOf<Result>(response: Response): Promise<Result> {
  if (!response.ok) {
    let code = "error";
    let message = "Não consegui terminar agora. Tente de novo.";
    try {
      const payload = (await response.json()) as { error?: string; message?: string };
      code = payload.error ?? code;
      message = payload.message ?? message;
    } catch {}
    throw new ApiError(response.status, code, message);
  }
  return (await response.json()) as Result;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "Sem conexão. Tente de novo quando a internet voltar.";
  return "Não consegui terminar agora. Tente de novo.";
}
