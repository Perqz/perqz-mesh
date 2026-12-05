# Perqz.Mesh for .NET

.NET 8, one dependency (BouncyCastle.Cryptography, for Ed25519; AES-GCM and SHA-256 come from the runtime).
Works in ASP.NET, MAUI (Android/iOS), Unity (with .NET Standard 2.1 retargeting, not yet tested) and console apps.

Covers content IDs, canonical JSON, identities and signed objects, sealing, files and storage proofs,
encrypted single-writer logs, the protobuf frame codec, and clients over HTTP and TCP frames.

```csharp
var me = Mesh.Identity.Generate();
var mesh = new HttpMeshClient(["http://localhost:4931"], me);
var key = Mesh.RandomKey();
var file = Files.AddFile(mesh, "hello"u8.ToArray(), key);
var back = Files.ReadFile(mesh, file.Root, key);
```

## Test

```sh
cd tests/PerqzMesh.Tests && dotnet run -- ../../../spec/vectors.json
# live node: from the repo root, scripts/live-node.sh with PM_LIVE_HOST_HTTP/PM_LIVE_HOST_TCP set to 127.0.0.1
```

Not yet published to NuGet (`dotnet pack src/PerqzMesh` builds the package).
