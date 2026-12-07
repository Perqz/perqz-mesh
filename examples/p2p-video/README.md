# P2P procedural video — generation on checked CPU compute, no GPU

This example generates a short video on **Perqz Mesh compute** instead of a GPU. Each frame is produced
by a tiny WebAssembly program that runs inside the mesh's `pm-wasm-1` sandbox, is executed on several
independent **node identities**, and is accepted only when those nodes **agree** on the same output —
the mesh's "checked results" model (ADR-015 Layer 3). No single node is trusted; agreement is.

```
node examples/p2p-video/generator.mjs      # self-test the WASM against a JS reference
node examples/p2p-video/render.mjs          # render examples/p2p-video/p2p-video.mp4
```

## How it works

- **`generator.mjs`** emits a `pm-wasm-1` module programmatically (a few hundred bytes). It exports
  `run(inputLength) -> outputLength`: it reads 8 style/motion bytes from memory and writes `w*h*3` RGB
  bytes for **one** frame. Integer-only, no floats, no host imports — everything the sandbox forbids.
  Running it directly self-tests the emitted bytes against a JS reference at probe pixels.

  Per pixel `p` (`x = p%w`, `y = p/w`):

  ```
  r = (x*rFreq     + frame*rSpeed) & 255
  g = (y*gFreq     + frame*gSpeed) & 255
  b = ((x+y)*bFreq + frame*bSpeed) & 255
  ```

  `frame` + the six speed/frequency bytes are the controllable input, so the same module animates many
  different looks. Change them with flags (`--rFreq 11 --bSpeed 3 …`).

- **`render.mjs`** addresses the module and each frame's input by content ID, builds a `JobSpec` per
  frame, runs it on `--quorum` separate node identities (round-robin over `--nodes`), and calls
  `agree()` to accept the frame only if the peers produced byte-identical output. Accepted RGB frames
  are muxed into an mp4 with ffmpeg (CPU). A frame that fails to reach quorum aborts the render.

```
--w 128 --h 72       frame size (w*h*3 must fit one 64KiB wasm page)
--frames 96 --fps 24 length
--scale 4            nearest-neighbour upscale for the mp4
--nodes 3 --quorum 2 how many peers run each frame, and how many must agree
--rSpeed/--gSpeed/--bSpeed/--rFreq/--gFreq/--bFreq   motion + color
```

## Scope — what this is and isn't

This is **procedural / parametric** generation: the picture is a deterministic function of a few
parameters, so it is reproducible and verifiable across untrusted peers, and runs on ordinary CPUs.
That is the class of video generation the mesh can do today with checked results.

It is **not** neural / prompt-to-video (diffusion, Veo, and the like). Those are non-deterministic and
GPU-bound, so they can't be cross-checked by agreement and don't belong in `pm-wasm-1`. In the Perqz
hybrid pipeline the GPU still renders those; the mesh content-addresses, verifies, and serves the
result (see `perqz-studio/workers/mesh_publish.py` and perqz-platform ADR-016).
