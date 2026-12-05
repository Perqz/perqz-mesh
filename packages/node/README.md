# @perqz/mesh-node

The HTTP node, a client that replicates across nodes, and the `perqz-mesh` command.

Part of [Perqz Mesh](https://github.com/sankar2389/perqz-mesh): content-addressed storage, checked compute and
encrypted database replicas across many nodes. Apache-2.0.

```sh
npm install @perqz/mesh-node
```

```sh
npm install -g @perqz/mesh-node
perqz-mesh id
perqz-mesh node --port 4801 --data ./n1 --publisher <public key> --compute
perqz-mesh put file.bin --encrypt --peer http://127.0.0.1:4801
```
