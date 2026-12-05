# @perqz/mesh-storage

Block stores (memory, filesystem), files split into verified chunks (optionally sealed), and storage proofs.

Part of [Perqz Mesh](https://github.com/sankar2389/perqz-mesh): content-addressed storage, checked compute and
encrypted database replicas across many nodes. Apache-2.0.

```sh
npm install @perqz/mesh-storage
```

```ts
import { FsBlockStore, addFile, readFile } from "@perqz/mesh-storage";
const store = new FsBlockStore("./blocks");
const { root } = await addFile(store, bytes, { key });
const back = await readFile(store, root, { key });
```
