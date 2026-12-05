# @perqz/mesh-db

Single-writer change logs: entries are encrypted, signed and hash-chained, so replicas can store and serve them but cannot read or forge them. Includes recovery and a small key-value database.

Part of [Perqz Mesh](https://github.com/sankar2389/perqz-mesh): content-addressed storage, checked compute and
encrypted database replicas across many nodes. Apache-2.0.

```sh
npm install @perqz/mesh-db
```

```ts
import { createLog, MeshDatabase, LogReplica, materialize } from "@perqz/mesh-db";
const { genesis, key } = createLog(me, "orders");
const replica = new LogReplica(genesis);          // no key
const db = new MeshDatabase({ identity: me, genesis, key, onEntry: (e) => replica.append([e]) });
await db.put("orders", "o1", { total: 562 });
materialize(genesis, replica.entries, key);        // rebuild state with the key
```
