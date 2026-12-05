# Perqz Mesh for Java and Kotlin

Java 17+, no dependencies (JDK `Ed25519`, `AES/GCM`, `java.net.http`). Works from Kotlin and on Android
(API 33+ for the JDK Ed25519 provider).

Covers content IDs, canonical JSON, identities and signed objects, sealing, files and storage proofs,
encrypted single-writer logs, the protobuf frame codec, and clients over HTTP and TCP frames.

```java
Mesh.Identity me = Mesh.Identity.generate();
Clients.Http mesh = new Clients.Http(List.of("http://localhost:4931"), me);
byte[] key = Mesh.randomKey();
Files.Added f = Files.addFile(mesh, "hello".getBytes(), key);
byte[] back = Files.readFile(mesh, f.root, key);
```

## Test

```sh
javac -d out src/main/java/in/perqz/mesh/*.java src/test/java/in/perqz/mesh/*.java
java -cp out in.perqz.mesh.VectorsTest ../spec/vectors.json
# against a live node (from the repo root):
PM_LIVE_HOST_HTTP=http://127.0.0.1:4931 PM_LIVE_HOST_TCP=tcp://127.0.0.1:4932 scripts/live-node.sh java -cp java/out in.perqz.mesh.LiveTest
```

`pom.xml` builds a jar with `mvn package`. Until it is on Maven Central, use JitPack: add the repository
`https://jitpack.io` and the dependency `com.github.sankar2389:perqz-mesh:main-SNAPSHOT` (or a tag).
