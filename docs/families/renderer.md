# Renderer

**Status: EXPERIMENTAL.** The GPU module ABI is written, its C header and a
template ship in this SDK, and first-party renderers ship. The two have not met
yet: no renderer declares the GPU capability. The ABI is not frozen, it has no
conformance kit, and the typed `$PLG` record has no value for the capability.

## Scope

Produce what a scene draws: GPU compute, shader programs, signed distance fields,
Gaussian splats, point tiles and meshes. Three manifest families meet here,
`renderer`, `shader` and `sdf`, because they share one contract with the engine:
buffers on a device the host owns.

A visual effect driven by an event belongs to [effects](effects.html). Writing a
file for another tool belongs to an [exporter](exporter.html).

## What exists today

- **[GPU module ABI](../gpu-module-abi.html):** the `gpu_compute` capability, the
  layout header `space_data_gpu_abi.h`, dispatch by the host, and shared buffers
  between modules (`webgpu.v2`).
- `templates/gpu-module`: that header and a starter manifest. It is a layout to
  copy, not a runnable module, and `init` does not scaffold it.
- `analysis/place-3d` in the first-party `space-data-network-modules` repository:
  a place in 3D from imagery, as Gaussian-splat tiles and building meshes, with
  no GPU of its own. It hands the engine data to draw.
- Three closed first-party modules, two renderers and one shader module, that
  do not declare the GPU capability either.
- Two modules of other families, `analysis/conjunction-assessment` and
  `propagator/sdn-ap`, that declare `gpu_compute` for their numerical work. They
  are the capability's real users today.

Two rules hold for every module of the family. The artifact at
`dist/isomorphic/module.wasm` must run with no GPU at all, so a missing adapter
means a slower answer and never a partial one. A GPU broad phase may report extra
candidates and must never drop one.

## Live displays: OEL v1.9.0

Orbital Engineering Lab (OEL) v1.9.0 added live display kits for Blender, Godot,
Unity and Unreal, and camera images returned to flight software with timestamps.
On the Space Data Network a display is a client that reads the records a module
puts out, and any of those engines can be one. This SDK ships no starter kit for
them. Images returned to a control loop are covered on the
[GNC](gnc.html) page.

## Declaring it

Declare `"pluginFamily": "renderer"`, `"shader"` or `"sdf"`. No module declares
`sdf` yet.

## What remains before Shipped

- A `.fbs` source for the GPU layouts, in place of a header written by hand, with
  a drift gate.
- A value for the GPU capability in the typed `$PLG` record.
- A conformance kit that compares the GPU path with the CPU path and catches a
  planted defect, and a reference module that runs both.
- A stated parity envelope. GPU arithmetic is not byte-identical between devices,
  so this family will need a tolerance where others need equality.
