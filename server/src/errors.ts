export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class UpstreamError extends AppError {
  definitive: boolean;
  constructor(message: string, definitive = false) {
    super(502, 'LEDGER_UNAVAILABLE', message);
    this.definitive = definitive;
  }
}
