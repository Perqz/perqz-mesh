# perqz-mesh (Python)

Python implementation of the [Perqz Mesh protocol](https://github.com/sankar2389/perqz-mesh/blob/main/spec/PROTOCOL.md):
content IDs, ed25519 identities, sealing, files, storage proofs, encrypted single-writer logs, the protobuf
frame codec, and clients for nodes over HTTP and TCP frames. Apache-2.0.

```sh
pip install perqz-mesh
```

```python
from perqz_mesh import Identity, HttpClient, add_file, read_file, random_key

me = Identity.generate()
node = HttpClient(["http://127.0.0.1:4801"], identity=me)
key = random_key()
root = add_file(node, b"hello", key=key)["root"]
assert read_file(node, root, key=key) == b"hello"
```

Checked against the shared test vectors (`spec/vectors.json`) and a live Node.js node.
