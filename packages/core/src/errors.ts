/** Every error the library throws on purpose carries a stable `code`. */
export class MeshError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "MeshError";
  }
}
