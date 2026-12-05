/** Every failure the mesh raises, with a short stable `code`. */
export class MeshError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "MeshError";
  }
}
