export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    /** رسالة عربية آمنة للعرض */
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}
