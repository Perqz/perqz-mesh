# perqz-mesh (Rust)

Rust implementation of the [Perqz Mesh protocol](https://github.com/sankar2389/perqz-mesh/blob/main/spec/PROTOCOL.md):
content IDs, canonical JSON, ed25519 identities, sealing, files, storage proofs, encrypted single-writer logs,
the protobuf frame codec, and clients for nodes over HTTP and TCP frames. Apache-2.0.

```rust
use perqz_mesh::*;
let me = Identity::generate();
let client = HttpClient::new(vec!["http://127.0.0.1:4801".into()], Some(me.clone()));
let key = random_key();
let added = add_file(&client, b"hello", &FileOptions { key: Some(key), ..Default::default() })?;
assert_eq!(read_file(&client, &added.root, Some(&key))?, b"hello");
```

Tests check the shared vectors (`spec/vectors.json`); set `PM_LIVE_HTTP`, `PM_LIVE_TCP` and `PM_LIVE_SEED`
to also test against a running node.
