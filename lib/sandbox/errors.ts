export class SandboxError extends Error {
  readonly extra: Record<string, unknown>;

  constructor(
    message: string,
    readonly status = 400,
    readonly code = "sandbox_error",
    extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "SandboxError";
    this.extra = extra;
  }
}
