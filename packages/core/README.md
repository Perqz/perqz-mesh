# @perqz/mesh-core

Content IDs (`pm1` + base32 SHA-256), ed25519 identities and signed objects, AES-256-GCM sealing, chunking and file manifests, canonical JSON.

Part of [Perqz Mesh](https://github.com/sankar2389/perqz-mesh): content-addressed storage, checked compute and
encrypted database replicas across many nodes. Apache-2.0.

```sh
npm install @perqz/mesh-core
```

```ts
import { cidOf, generateIdentity, signObject, verifyObject, seal, open, randomKey } from "@perqz/mesh-core";
const id = generateIdentity();
const signed = signObject(id, { hello: "world" });
verifyObject(signed); // true
```
