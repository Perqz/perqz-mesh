package in.perqz.mesh;

/** Every error carries a stable code shared by all Perqz Mesh implementations. */
public class MeshException extends RuntimeException {
  public final String code;

  public MeshException(String code, String message) {
    super(message == null || message.isEmpty() ? code : code + ": " + message);
    this.code = code;
  }
}
