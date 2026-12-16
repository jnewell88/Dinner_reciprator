// An error a local route returns as { detail } with an HTTP status, like FastAPI's HTTPException.
export class HttpError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}
