# Perqz Mesh for Go

```sh
go get github.com/sankar2389/perqz-mesh/go
```

Standard library only. Implements the [Perqz Mesh protocol](../spec/PROTOCOL.md): content IDs, canonical JSON,
ed25519 identities, sealing, files, storage proofs, encrypted single-writer logs, the protobuf frame codec,
and clients for nodes over HTTP and TCP frames.

```go
me := mesh.GenerateIdentity()
c := mesh.NewHTTPClient([]string{"http://127.0.0.1:4801"}, &me)
key := mesh.RandomKey()
added, _ := mesh.AddFile(c, []byte("hello"), mesh.FileOptions{Key: key})
data, _ := mesh.ReadFile(c, added.Root, key)
```

Tests check the shared vectors (`spec/vectors.json`) and a live Node.js node: `go test ./...`.
