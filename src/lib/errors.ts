export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export function badRequest(message: string, code = "bad-request"): HttpError {
  return new HttpError(400, code, message);
}

export function notFound(message = "Não encontrei o que você pediu."): HttpError {
  return new HttpError(404, "not-found", message);
}

export function forbidden(message = "Você não pode fazer isso."): HttpError {
  return new HttpError(403, "forbidden", message);
}
