/**
 * The harness-family registry: every module type of the Space Data Network, in
 * its groups. This is the one home of the taxonomy. The docs site
 * (`scripts/build-docs.mjs`), `docs/llms.txt`, the capability graph
 * (`src/graph/capabilityGraph.js`) and the public API all read it.
 *
 * A harness family is a page on the site and, once ratified, a WASM ABI. A
 * `PluginFamily` member is what a manifest declares. Every member belongs to
 * exactly one harness family; one page may own several members, or none
 * (`effects`).
 *
 * `status` is literal. It rates the family's CONTRACT, not whether modules of
 * that kind exist: modules ship today under families that are still `planned`,
 * through the generic invoke envelope, and each page lists them.
 */
import { PluginFamily } from "../generated/orbpro/manifest/plugin-family.js";
import { normalizePluginFamily } from "./normalize.js";

export const HARNESS_FAMILY_STATUSES = Object.freeze([
  "shipped",
  "experimental",
  "designed",
  "planned",
]);

const GROUPS = [
  {
    id: "motion",
    title: "Motion, dynamics and control",
    blurb:
      "How a vehicle's state evolves: propagation, vehicle dynamics, burns, thrust, orientation, closed-loop control, and the power and heat that limit them.",
    families: [
      {
        id: "propagator",
        title: "Propagator",
        status: "shipped",
        pluginFamilies: [PluginFamily.PROPAGATOR],
        capabilityClasses: ["PROPAGATION"],
        blurb:
          "Advance a vehicle state to a requested epoch. The reference family: generated header, conformance kit, reference module.",
        docSrc: "propagator-abi.md",
      },
      {
        id: "dynamics",
        title: "Dynamics",
        status: "experimental",
        pluginFamilies: [PluginFamily.DYNAMICS, PluginFamily.BASILISK],
        capabilityClasses: ["PROPAGATION"],
        blurb:
          "Vehicles as bodies with parts: launch ascent, rovers, aircraft, piloted spacecraft, contact and docking. Replaces the deprecated basilisk family name.",
      },
      {
        id: "maneuver",
        title: "Maneuver",
        status: "experimental",
        pluginFamilies: [PluginFamily.MANEUVER],
        capabilityClasses: ["MANEUVER_PLANNING"],
        blurb:
          "Apply an impulsive or finite burn to a state and report the resulting trajectory change.",
      },
      {
        id: "propulsion",
        title: "Propulsion",
        status: "planned",
        pluginFamilies: [PluginFamily.PROPULSION],
        capabilityClasses: ["MANEUVER_PLANNING"],
        blurb:
          "Model thrust production and propellant consumption as a supplier to the maneuver family.",
      },
      {
        id: "attitude",
        title: "Attitude",
        status: "planned",
        pluginFamilies: [PluginFamily.ATTITUDE],
        capabilityClasses: ["ATTITUDE_AND_POINTING"],
        blurb:
          "Produce body orientation over time, independent of translational state.",
      },
      {
        id: "gnc",
        title: "GNC",
        status: "planned",
        pluginFamilies: [PluginFamily.GNC],
        capabilityClasses: ["ATTITUDE_AND_POINTING"],
        blurb:
          "Closed-loop guidance, navigation and control that commands the maneuver and attitude families.",
      },
      {
        id: "resources",
        title: "Resources",
        status: "planned",
        pluginFamilies: [PluginFamily.RESOURCES],
        capabilityClasses: ["MISSION_DESIGN_AND_ANALYSIS"],
        blurb:
          "Spacecraft power, heat, cryogenic propellant and solar arrays, evaluated together against a schedule.",
      },
    ],
  },
  {
    id: "sensing",
    title: "RF, sensing, signatures and environment",
    blurb:
      "How a vehicle meets its surroundings: radio frequency, electronic warfare, sensing, observable signature, environment models, and what blocks the line of sight.",
    families: [
      {
        id: "rf",
        title: "RF",
        status: "designed",
        pluginFamilies: [PluginFamily.COMMS],
        capabilityClasses: ["RF_AND_COMMUNICATIONS"],
        blurb:
          "Link budgets, coverage and interference. Records-in/records-out RF needs no harness; the harness exists for RF that writes scene state.",
      },
      {
        id: "rf-decoder",
        title: "RF decoder",
        status: "experimental",
        pluginFamilies: [PluginFamily.RF_DECODER],
        capabilityClasses: ["RF_AND_COMMUNICATIONS"],
        blurb:
          "Turn captured IQ or telemetry frames into RF observations and decoded frames, with no I/O capability at all. Ships a template.",
      },
      {
        id: "ew",
        title: "Electronic warfare",
        status: "planned",
        pluginFamilies: [PluginFamily.EW],
        capabilityClasses: ["ELECTRONIC_WARFARE"],
        blurb:
          "Interference, jamming, spoofing and countermeasures, and finding the emitter behind them.",
      },
      {
        id: "sensor",
        title: "Sensor",
        status: "planned",
        pluginFamilies: [PluginFamily.SENSOR],
        capabilityClasses: ["SENSORS_AND_COVERAGE"],
        blurb:
          "Detection geometry and sensor tasking: what an instrument can see, when.",
      },
      {
        id: "signature",
        title: "Signature",
        status: "planned",
        pluginFamilies: [PluginFamily.SIGNATURE],
        capabilityClasses: ["SENSORS_AND_COVERAGE"],
        blurb:
          "Observable signature models: radar cross section, optical magnitude, thermal, plume.",
      },
      {
        id: "environment",
        title: "Environment",
        status: "planned",
        pluginFamilies: [PluginFamily.ENVIRONMENT],
        capabilityClasses: ["SPACE_ENVIRONMENT"],
        blurb:
          "Atmosphere, gravity field, magnetic field, and radiation environment models consumed by other families.",
      },
      {
        id: "obstruction",
        title: "Obstruction",
        status: "designed",
        pluginFamilies: [PluginFamily.OBSTRUCTION],
        capabilityClasses: ["SENSORS_AND_COVERAGE"],
        blurb:
          "Line-of-sight occlusion against terrain and 3D geometry with per-material electromagnetic properties.",
      },
    ],
  },
  {
    id: "events",
    title: "Event physics and safety",
    blurb:
      "Discrete events that create or destroy state: fragmentation, atmospheric reentry, close approaches, and their visual effects.",
    families: [
      {
        id: "breakup",
        title: "Breakup",
        status: "planned",
        pluginFamilies: [PluginFamily.BREAKUP],
        capabilityClasses: ["REENTRY_AND_BREAKUP"],
        blurb:
          "Fragmentation events producing a debris population that must match the standard breakup model.",
      },
      {
        id: "reentry",
        title: "Reentry",
        status: "planned",
        pluginFamilies: [PluginFamily.REENTRY],
        capabilityClasses: ["REENTRY_AND_BREAKUP"],
        blurb:
          "Atmospheric reentry: heating, survivability, heat shields, parachutes and ground footprint.",
      },
      {
        id: "conjunction",
        title: "Conjunction",
        status: "designed",
        pluginFamilies: [PluginFamily.CONJUNCTION],
        capabilityClasses: ["CONJUNCTION_ASSESSMENT"],
        blurb:
          "Close-approach screening and probability of collision over a catalog.",
      },
      {
        id: "effects",
        title: "Effects",
        status: "planned",
        pluginFamilies: [],
        capabilityClasses: ["VISUALIZATION_AND_RENDERING"],
        blurb: "Visual and volumetric effects driven by an event physics family.",
      },
    ],
  },
  {
    id: "estimation",
    title: "Estimation, analytics and catalog",
    blurb:
      "Turning observations into state, state into figures of merit, and many sources into one catalog.",
    families: [
      {
        id: "estimation",
        title: "Estimation",
        status: "shipped",
        pluginFamilies: [PluginFamily.ORBIT_DETERMINATION],
        capabilityClasses: ["ORBIT_DETERMINATION", "TRACKING_AND_OBSERVATION"],
        blurb:
          "Orbit determination and filtering: observations in, estimated state and covariance out.",
      },
      {
        id: "analytics",
        title: "Analytics",
        status: "experimental",
        pluginFamilies: [PluginFamily.ANALYSIS],
        capabilityClasses: ["MISSION_DESIGN_AND_ANALYSIS"],
        blurb:
          "Derived figures of merit computed over a scenario. The event-location sub-harness is shaped and measured; the rest is planned.",
      },
      {
        id: "catalog",
        title: "Catalog",
        status: "planned",
        pluginFamilies: [PluginFamily.CATALOG],
        capabilityClasses: ["CATALOG_AND_IDENTITY"],
        blurb:
          "Curate object catalogs, resolve identifiers across them, and index what every module can do.",
      },
    ],
  },
  {
    id: "data",
    title: "Data ingest, codecs and delivery",
    blurb:
      "Bringing outside data in, reading and checking it, and writing it out in the formats other tools expect.",
    families: [
      {
        id: "data-source",
        title: "Data source",
        status: "shipped",
        statusNote:
          "Shipped contract with a template and shipping modules. There is no separate data-source conformance kit.",
        pluginFamilies: [PluginFamily.DATA_SOURCE],
        capabilityClasses: ["DATA_SOURCES_AND_INGEST"],
        blurb:
          "Fetch, parse and normalize external provider data into standards records inside the module.",
        docSrc: "provider-access-abi.md",
      },
      {
        id: "data-proxy",
        title: "Data proxy",
        status: "shipped",
        statusNote:
          "Shipped contract: five fixed methods, enforced by SDK compliance and flow checks, with a template and shipping modules. It is an invoke contract, so it has no ABI header or conformance kit.",
        pluginFamilies: [PluginFamily.DATA_PROXY],
        capabilityClasses: ["DATA_SOURCES_AND_INGEST"],
        blurb:
          "Serve one external source by pass-through: requests go upstream, records stream back, nothing is stored but the source's metadata.",
      },
      {
        id: "parser",
        title: "Parser",
        status: "planned",
        pluginFamilies: [PluginFamily.PARSER],
        capabilityClasses: ["DATA_SOURCES_AND_INGEST"],
        blurb:
          "Read a file or wire format into canonical records, with no network and no storage.",
      },
      {
        id: "validator",
        title: "Validator",
        status: "planned",
        pluginFamilies: [PluginFamily.VALIDATOR],
        capabilityClasses: ["DATA_VALIDATION_AND_QUALITY"],
        blurb:
          "Check records for integrity, physical bounds, continuity and signature before anything relies on them.",
      },
      {
        id: "exporter",
        title: "Exporter",
        status: "planned",
        pluginFamilies: [PluginFamily.EXPORTER],
        capabilityClasses: ["DATA_SOURCES_AND_INGEST"],
        blurb:
          "Write canonical records out as the files and reports other tools read.",
      },
    ],
  },
  {
    id: "orchestration",
    title: "Orchestration, scheduling and behavior",
    blurb:
      "Deciding what happens next, when, and in what order, and composing modules into one running graph.",
    families: [
      {
        id: "scheduler",
        title: "Scheduler",
        status: "planned",
        pluginFamilies: [PluginFamily.SCHEDULER],
        capabilityClasses: [
          "MISSION_DESIGN_AND_ANALYSIS",
          "GROUND_SEGMENT_AND_HARDWARE",
        ],
        blurb: "Ordering and tasking of activities across a scenario timeline.",
      },
      {
        id: "behavior",
        title: "Behavior",
        status: "planned",
        pluginFamilies: [PluginFamily.BEHAVIOR],
        capabilityClasses: ["MISSION_DESIGN_AND_ANALYSIS"],
        blurb:
          "Scripted or reactive decision logic that drives other families.",
      },
      {
        id: "scenario",
        title: "Scenario",
        status: "planned",
        pluginFamilies: [PluginFamily.SCENARIO],
        capabilityClasses: ["MISSION_DESIGN_AND_ANALYSIS"],
        blurb:
          "Run a whole scenario, campaign or trade study so that it can be repeated exactly.",
      },
      {
        id: "flow",
        title: "Flow",
        status: "experimental",
        pluginFamilies: [PluginFamily.FLOW],
        capabilityClasses: ["FLOW_AND_COMPOSITION"],
        blurb:
          "Many modules composed into one signed artifact, wired port to port and run by one host.",
      },
    ],
  },
  {
    id: "foundation",
    title: "Rendering, foundation and node infrastructure",
    blurb:
      "What everything else stands on: drawing, shared math, storage, licensing, and the node's own plumbing.",
    families: [
      {
        id: "renderer",
        title: "Renderer",
        status: "experimental",
        pluginFamilies: [
          PluginFamily.RENDERER,
          PluginFamily.SHADER,
          PluginFamily.SDF,
        ],
        capabilityClasses: ["VISUALIZATION_AND_RENDERING"],
        blurb:
          "Produce what a scene draws: GPU compute, shaders, signed distance fields, splats and point tiles.",
      },
      {
        id: "foundation",
        title: "Foundation",
        status: "planned",
        pluginFamilies: [PluginFamily.FOUNDATION],
        capabilityClasses: ["FOUNDATION_AND_MATH", "REFERENCE_FRAMES_AND_TIME"],
        blurb:
          "Shared math that other modules consume: frames, time scales, attitude kinematics, numerics.",
      },
      {
        id: "storage",
        title: "Storage",
        status: "planned",
        pluginFamilies: [PluginFamily.STORAGE],
        capabilityClasses: ["DATA_STORAGE_AND_QUERY"],
        blurb: "Persist, index, archive and query records.",
      },
      {
        id: "licensing",
        title: "Licensing",
        status: "planned",
        pluginFamilies: [PluginFamily.LICENSING],
        capabilityClasses: ["COMMERCE_AND_LICENSING", "SECURITY_AND_IDENTITY"],
        blurb:
          "Protect a module, grant it to a licensee, and open it on their side.",
      },
      {
        id: "infrastructure",
        title: "Infrastructure",
        status: "planned",
        pluginFamilies: [
          PluginFamily.INFRASTRUCTURE,
          PluginFamily.BRIDGE,
          PluginFamily.PUBLISHER,
        ],
        capabilityClasses: ["NODE_INFRASTRUCTURE"],
        blurb:
          "The node's connectors and plumbing: host capabilities as flow nodes, bridges and publication.",
      },
    ],
  },
];

/** The groups, in site order, each with the ids of its families. */
export const HARNESS_FAMILY_GROUPS = Object.freeze(
  GROUPS.map(({ families, ...group }) =>
    Object.freeze({
      ...group,
      families: Object.freeze(families.map((family) => family.id)),
    }),
  ),
);

/**
 * Every harness family, in site order. `docSrc` (the Markdown source) and
 * `docOut` (the generated page) are relative to `docs/`.
 */
export const HARNESS_FAMILIES = Object.freeze(
  GROUPS.flatMap((group) =>
    group.families.map((family) =>
      Object.freeze({
        id: family.id,
        title: family.title,
        group: group.id,
        status: family.status,
        ...(family.statusNote ? { statusNote: family.statusNote } : {}),
        pluginFamilies: Object.freeze([...family.pluginFamilies]),
        capabilityClasses: Object.freeze([...family.capabilityClasses]),
        blurb: family.blurb,
        docSrc: family.docSrc ?? `families/${family.id}.md`,
        docOut: `families/${family.id}.html`,
      }),
    ),
  ),
);

const familyById = new Map(HARNESS_FAMILIES.map((family) => [family.id, family]));
const familyByPluginFamily = new Map(
  HARNESS_FAMILIES.flatMap((family) =>
    family.pluginFamilies.map((member) => [member, family]),
  ),
);

/** The harness family with this id, or `null`. */
export function getHarnessFamily(id) {
  return familyById.get(id) ?? null;
}

/**
 * The harness family that documents a manifest's `pluginFamily`.
 *
 * @param {string|number} pluginFamily - a manifest string or enum value
 * @throws {UnknownPluginFamilyError} when it is not in the vocabulary
 */
export function harnessFamilyForPluginFamily(pluginFamily) {
  return familyByPluginFamily.get(normalizePluginFamily(pluginFamily)) ?? null;
}
