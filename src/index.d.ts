import type { ModuleDeploymentPlan } from "./deployment/index.js";
import type {
  HarnessInputFrame,
  ModuleHarness,
  RuntimeHostTestModuleDefinition,
} from "./testing/index.js";

// --- Manifest ---

export type PayloadWireFormat = "flatbuffer" | "aligned-binary";
export type InvokeSurface = "direct" | "command";
export type ProtocolTransportKindName =
  | "libp2p"
  | "http"
  | "ws"
  | "wasi-pipe";
export type ProtocolRoleName = "handle" | "dial" | "both";

export interface PayloadTypeRef {
  schemaName?: string;
  fileIdentifier?: string;
  schemaVersion?: string;
  schemaHash?: string | number[] | Uint8Array;
  acceptsAnyFlatbuffer?: boolean;
  wireFormat?: PayloadWireFormat;
  rootTypeName?: string;
  fixedStringLength?: number;
  byteLength?: number;
  requiredAlignment?: number;
}

export function clonePayloadTypeRef(
  value?: PayloadTypeRef | null | Record<string, unknown>,
): PayloadTypeRef;

export function normalizePayloadWireFormatName(
  value?: PayloadWireFormat | string | null,
): PayloadWireFormat | null;

export function getPayloadTypeWireFormat(
  typeRef?: PayloadTypeRef | null,
): PayloadWireFormat;

export function payloadTypeRefsMatch(
  expectedTypeRef?: PayloadTypeRef | null,
  actualTypeRef?: PayloadTypeRef | null,
): boolean;

export function payloadSchemaIdentitiesEqual(
  leftTypeRef?: PayloadTypeRef | null,
  rightTypeRef?: PayloadTypeRef | null,
): boolean;

export function alignedPayloadLayoutsCompatible(
  leftTypeRef?: PayloadTypeRef | null,
  rightTypeRef?: PayloadTypeRef | null,
): boolean;

export function selectPreferredPayloadTypeRef(
  port?: { acceptedTypeSets?: Array<{ allowedTypes?: PayloadTypeRef[] }> } | null,
  options?: { preferredWireFormat?: PayloadWireFormat | string | null },
): PayloadTypeRef;

export type AllowedType = PayloadTypeRef;

export interface AcceptedTypeSet {
  setId: string;
  allowedTypes: PayloadTypeRef[];
  allowedWireFormats?: PayloadWireFormat[];
}

export interface PortManifest {
  portId: string;
  acceptedTypeSets: AcceptedTypeSet[];
  minStreams: number;
  maxStreams: number;
  required: boolean;
}

export interface MethodManifest {
  methodId: string;
  displayName?: string;
  inputPorts: PortManifest[];
  outputPorts: PortManifest[];
  maxBatch: number;
  drainPolicy: string;
}

export interface ExternalInterface {
  interfaceId: string;
  kind: string;
  direction: string;
  capability?: string;
}

export interface HostCapabilityManifest {
  capability: string;
  scope?: string;
  required?: boolean;
  description?: string;
}

export interface TimerSpec {
  timerId: string;
  methodId: string;
  inputPortId?: string | null;
  defaultIntervalMs?: number | bigint;
  description?: string | null;
}

export interface ProtocolSpec {
  protocolId: string;
  methodId: string;
  inputPortId?: string | null;
  outputPortId?: string | null;
  description?: string | null;
  wireId?: string | null;
  transportKind?: ProtocolTransportKindName | string | null;
  role?: ProtocolRoleName | string | null;
  specUri?: string | null;
  autoInstall?: boolean;
  advertise?: boolean;
  discoveryKey?: string | null;
  defaultPort?: number;
  requireSecureTransport?: boolean;
}

export interface BuildArtifact {
  artifactId: string;
  kind?: string | null;
  path: string;
  target?: string | null;
  entrySymbol?: string | null;
}

export interface PluginFlowNode {
  nodeId: string;
  pluginId: string;
  methodId?: string | null;
  kind?: string | null;
  dispatchModel?: string | null;
  config?: Uint8Array | number[];
  uiX?: number;
  uiY?: number;
}

export interface PluginFlowEdge {
  edgeId?: string | null;
  fromNodeId: string;
  fromPortId: string;
  toNodeId: string;
  toPortId: string;
}

export interface PluginFlowTrigger {
  triggerId: string;
  kind?: string | null;
  source?: string | null;
  defaultIntervalMs?: number | bigint;
  httpPath?: string | null;
}

export interface PluginFlowTriggerBinding {
  triggerId: string;
  targetNodeId: string;
  targetPortId: string;
}

export interface PluginManifest {
  pluginId: string;
  name: string;
  version: string;
  pluginFamily: string;
  capabilities?: Array<string | HostCapabilityManifest>;
  invokeSurfaces?: InvokeSurface[];
  runtimeTargets?: string[];
  externalInterfaces?: ExternalInterface[];
  methods: MethodManifest[];
  timers?: TimerSpec[];
  protocols?: ProtocolSpec[];
  schemasUsed?: PayloadTypeRef[];
  buildArtifacts?: BuildArtifact[];
  flowNodes?: PluginFlowNode[];
  flowEdges?: PluginFlowEdge[];
  flowTriggers?: PluginFlowTrigger[];
  flowTriggerBindings?: PluginFlowTriggerBinding[];
  abiVersion?: number;
}

export function encodePluginManifest(manifest: PluginManifest): Uint8Array;
export function decodePluginManifest(
  data: Uint8Array | ArrayBuffer | ArrayBufferView,
): PluginManifest;
/** The family a manifest's `pluginFamily` declares (`schemas/PluginManifest.fbs`). */
export { PluginFamily } from "./generated/orbpro/manifest/plugin-family.js";
/** Every accepted `pluginFamily` string and its enum value. */
export const pluginFamilyByName: Readonly<Record<string, number>>;
/** Every accepted `pluginFamily` string, sorted. */
export const PluginFamilyNames: readonly string[];
/** `PluginFamily` value → legacy SDS `pluginCategory` member name. */
export const sdsPluginCategoryByFamily: Readonly<Record<number, string>>;
/** `PluginFamily` value → `$CCT` `capabilityClass` member name. */
export const sdsCapabilityClassByFamily: Readonly<Record<number, string>>;
export class UnknownPluginFamilyError extends Error {
  readonly code: "unknown-plugin-family";
  readonly value: unknown;
  readonly validFamilies: readonly string[];
  constructor(value: unknown);
}
/** @throws {UnknownPluginFamilyError} when the value is not in the vocabulary. */
export function normalizePluginFamily(value: string | number): number;

export type HarnessFamilyStatus = "shipped" | "experimental" | "designed" | "planned";
export interface HarnessFamily {
  readonly id: string;
  readonly title: string;
  /** Id of its {@link HarnessFamilyGroup}. */
  readonly group: string;
  /** The state of the family's contract, not of the modules that ship under it. */
  readonly status: HarnessFamilyStatus;
  readonly statusNote?: string;
  /** `PluginFamily` values this family documents. */
  readonly pluginFamilies: readonly number[];
  /** `$CCT` `capabilityClass` member names. */
  readonly capabilityClasses: readonly string[];
  readonly blurb: string;
  /** Markdown source, relative to `docs/`. */
  readonly docSrc: string;
  /** Generated page, relative to `docs/`. */
  readonly docOut: string;
}
export interface HarnessFamilyGroup {
  readonly id: string;
  readonly title: string;
  readonly blurb: string;
  readonly families: readonly string[];
}
export const HARNESS_FAMILY_STATUSES: readonly HarnessFamilyStatus[];
export const HARNESS_FAMILIES: readonly HarnessFamily[];
export const HARNESS_FAMILY_GROUPS: readonly HarnessFamilyGroup[];
export function getHarnessFamily(id: string): HarnessFamily | null;
/** @throws {UnknownPluginFamilyError} when the value is not in the vocabulary. */
export function harnessFamilyForPluginFamily(
  pluginFamily: string | number,
): HarnessFamily | null;

// --- Capability graph (docs/capability-graph.md) ---

export interface CapabilityGraphType {
  fileIdentifier?: string;
  schemaName?: string;
  rootTypeName?: string;
  wireFormat?: string;
  requiredAlignment?: number;
  [field: string]: unknown;
}
export interface CapabilityGraphPort {
  portId: string;
  required: boolean;
  /** The port takes any FlatBuffer, so it states no contract to link by. */
  acceptsAny: boolean;
  types: CapabilityGraphType[];
}
export interface CapabilityGraphMethod {
  methodId: string;
  description?: string;
  inputPorts: CapabilityGraphPort[];
  outputPorts: CapabilityGraphPort[];
}
export interface CapabilityGraphModule {
  /** `pluginId`, or `<pluginId>@<path>` when several manifests share it. */
  id: string;
  pluginId: string;
  /** `<root directory name>/<path under the root>`. */
  path: string;
  name: string;
  version: string | null;
  description?: string;
  pluginFamily: string | null;
  harnessFamily: string | null;
  capabilityClass: string | null;
  legacyPluginCategory: string | null;
  familyError?: string;
  threadModel: string | null;
  capabilities: unknown[];
  methods: CapabilityGraphMethod[];
}
export interface CapabilityGraphSchema {
  /** The file identifier, or the schema name when a type states no identifier. */
  id: string;
  schemaNames: string[];
  rootTypeNames: string[];
  producers: string[];
  consumers: string[];
}
export interface CapabilityGraph {
  modules: CapabilityGraphModule[];
  unreadable: Array<{ path: string; reason: string }>;
  families: Array<{ id: string; status: HarnessFamilyStatus; modules: string[] }>;
  schemas: CapabilityGraphSchema[];
}
export interface CapabilityGraphPortRef {
  module: string;
  method: string;
  port: string;
}
export interface CapabilityGraphTypedPort extends CapabilityGraphPortRef {
  path: string;
  required?: boolean;
  type: CapabilityGraphType;
}
export function buildCapabilityGraph(options: { roots: string[] }): CapabilityGraph;
export function searchGraph(
  graph: CapabilityGraph,
  query: string,
  options?: { limit?: number },
): Array<{
  kind: "schema" | "family" | "module" | "method";
  id: string;
  title: string;
  matched: number;
  score: number;
}>;
export function explainNode(
  graph: CapabilityGraph,
  id: string,
): ({ kind: "module" | "family" | "schema"; id: string } & Record<string, unknown>) | null;
export function findSchemaProducers(
  graph: CapabilityGraph,
  schema: string,
): CapabilityGraphTypedPort[];
export function findSchemaConsumers(
  graph: CapabilityGraph,
  schema: string,
): CapabilityGraphTypedPort[];
export function composeModules(
  graph: CapabilityGraph,
  ids: string[],
): {
  ok: boolean;
  modules: string[];
  missing: string[];
  links: Array<{ schema: string; from: CapabilityGraphPortRef; to: CapabilityGraphPortRef }>;
  openInputs: Array<
    CapabilityGraphPortRef & { required: boolean; schemas: string[]; acceptsAny?: true }
  >;
  incompatible: Array<{
    schema: string;
    from: CapabilityGraphPortRef;
    to: CapabilityGraphPortRef;
    reason: string;
  }>;
  isolated: string[];
};
export function findSchemaPath(
  graph: CapabilityGraph,
  fromSchema: string,
  toSchema: string,
  options?: { maxDepth?: number },
): {
  found: boolean;
  from: string;
  to: string;
  reason?: string;
  steps: Array<{
    module: string;
    path: string;
    method: string;
    inputPort: string;
    consumes: string;
    outputPort: string;
    produces: string;
    otherRequiredInputs: Array<{ port: string; schemas: string[] }>;
  }>;
};
export function findImpact(
  graph: CapabilityGraph,
  target: string,
  options?: { depth?: number },
): {
  target: { kind: "module" | "schema"; id: string };
  depth: number;
  total: number;
  hops: Array<{
    hop: number;
    modules: Array<{ id: string; path: string; harnessFamily: string | null; via: string[] }>;
  }>;
};
export function auditCoverage(graph: CapabilityGraph): {
  totalModules: number;
  accountedModules: number;
  unaccountedModules: Array<{ id?: string; path: string; reason: string }>;
  byFamily: Record<string, number>;
  byHarnessFamily: Record<string, number>;
  byCapabilityClass: Record<string, number>;
  /** Modules that still declare `basilisk`, which `dynamics` replaces. */
  deprecatedModules: string[];
};

export function toEmbeddedPluginManifest(manifest: PluginManifest): {
  manifest: unknown;
  warnings: string[];
};
export function generateEmbeddedManifestSource(options: {
  manifest: unknown;
}): string;
export function writeEmbeddedManifestArtifacts(options: {
  manifest: unknown;
  outputDir: string;
}): Promise<{ sourcePath: string; headerPath: string }>;

// --- Invoke ---

export interface InvokeArenaTransferToken {}

export interface InvokeArenaLease {
  readonly arena: Uint8Array;
  readonly generation: number;
  readonly closed: boolean;
  advance(
    nextArena?: Uint8Array | ArrayBuffer | ArrayBufferView,
  ): number;
  close(): void;
  createTransferToken(
    frame: InvokeFrame,
    options?: {
      ownership?: number | string;
      mutability?: number | string;
    },
  ): InvokeArenaTransferToken;
}

export function createInvokeArenaLease(
  arena: Uint8Array | ArrayBuffer | ArrayBufferView,
  options?: { generation?: number },
): InvokeArenaLease;

export interface InvokeFrame {
  portId?: string | null;
  typeRef?: PayloadTypeRef | null;
  alignment?: number;
  offset?: number;
  size?: number;
  ownership?: number | string;
  arenaLease?: InvokeArenaLease;
  arenaGeneration?: number;
  generation?: number;
  mutability?: number | string;
  frameId?: bigint | number | string;
  traceId?: bigint | number | string;
  streamId?: number;
  sequence?: bigint | number | string;
  endOfStream?: boolean;
  payload?: Uint8Array | ArrayBuffer | ArrayBufferView | null;
}

export interface PluginInvokeRequestEnvelope {
  methodId: string;
  inputs?: InvokeFrame[];
  inputFrames?: InvokeFrame[];
  externalArena?: Uint8Array | ArrayBuffer | ArrayBufferView;
  payloadArena?: Uint8Array;
  traceId?: bigint | number | string;
  outputStreamCap?: number;
}

export interface PluginInvokeResponseEnvelope {
  statusCode?: number;
  status?: number;
  yielded?: boolean;
  backlogRemaining?: number;
  outputs?: InvokeFrame[];
  outputFrames?: InvokeFrame[];
  externalArena?: Uint8Array | ArrayBuffer | ArrayBufferView;
  payloadArena?: Uint8Array;
  errorCode?: string | null;
  errorMessage?: string | null;
  traceId?: bigint | number | string;
}

export interface DecodedPluginInvokeRequestEnvelope
  extends PluginInvokeRequestEnvelope {
  envelope: "PIV";
  arenaLease: InvokeArenaLease;
}

export interface DecodedPluginInvokeResponseEnvelope
  extends PluginInvokeResponseEnvelope {
  envelope: "PIV";
  arenaLease: InvokeArenaLease;
}

export interface DecodePluginInvokeEnvelopeOptions {
  externalArena?: Uint8Array | ArrayBuffer | ArrayBufferView;
  arenaLease?: InvokeArenaLease;
}

export function encodePluginInvokeRequest(
  request: PluginInvokeRequestEnvelope,
): Uint8Array;
export function writePluginInvokeRequestToArena(
  request: PluginInvokeRequestEnvelope,
  arena: Uint8Array | ArrayBuffer | ArrayBufferView,
): Uint8Array;
export function decodePluginInvokeRequest(
  data: Uint8Array | ArrayBuffer | ArrayBufferView,
  options?: DecodePluginInvokeEnvelopeOptions,
): DecodedPluginInvokeRequestEnvelope;
export function encodePluginInvokeResponse(
  response: PluginInvokeResponseEnvelope,
): Uint8Array;
export function decodePluginInvokeResponse(
  data: Uint8Array | ArrayBuffer | ArrayBufferView,
  options?: DecodePluginInvokeEnvelopeOptions,
): DecodedPluginInvokeResponseEnvelope;
/**
 * Alignment (bytes) guaranteed for the payload arena base of every encoded
 * invoke envelope, as an absolute address at every host<->module hop.
 */
export const INVOKE_ARENA_ALIGNMENT: number;
export function assertAlignedInvokeBuffer(
  bytes: Uint8Array,
  arenaArray: Uint8Array | null,
  kind: "request" | "response",
  arenaAlignment?: number,
): void;
/**
 * Zero-copy module-to-module hop: reuse a decoded output frame (payload view
 * and type metadata) as an input frame for the next invocation without any
 * decode/re-serialize round-trip.
 */
export function forwardOutputFrameAsInput(
  outputFrame: InvokeFrame,
  overrides?: Partial<InvokeFrame> & {
    copyCanonical?: boolean;
    arenaTransfer?: InvokeArenaTransferToken;
  },
): InvokeFrame;
export function normalizeInvokeSurfaceName(
  value: InvokeSurface | number | string | null | undefined,
): InvokeSurface | null;
export function normalizeInvokeSurfaces(
  value: Array<InvokeSurface | number | string> | null | undefined,
): InvokeSurface[];

// --- Compliance ---

export interface ComplianceIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  location?: string;
}

export interface ComplianceReport {
  ok: boolean;
  sourceName: string;
  manifest: PluginManifest;
  issues: ComplianceIssue[];
  errors: ComplianceIssue[];
  warnings: ComplianceIssue[];
  checkedArtifact: boolean;
  exportNames: string[];
}

export const RecommendedCapabilityIds: readonly string[];
export const StandaloneWasiCapabilityIds: readonly string[];

export function validatePluginManifest(
  manifest: unknown,
  options?: { sourceName?: string },
): ComplianceReport;

export function validatePluginArtifact(options: {
  manifest: PluginManifest;
  manifestPath?: string;
  wasmPath?: string;
  exportNames?: string[];
  sourceName?: string;
}): Promise<ComplianceReport>;

export function validateManifestWithStandards(
  manifest: PluginManifest,
  options?: { sourceName?: string; catalog?: StandardsEntry[]; standardsRoot?: string },
): Promise<ComplianceReport>;

export function validateArtifactWithStandards(options: {
  manifest: PluginManifest;
  manifestPath?: string;
  wasmPath?: string;
  exportNames?: string[];
  sourceName?: string;
  catalog?: StandardsEntry[];
  standardsRoot?: string;
}): Promise<ComplianceReport>;

export function loadManifestFromFile(manifestPath: string): Promise<PluginManifest>;
export function findManifestFiles(rootDirectory: string): Promise<string[]>;
export function resolveManifestFiles(rootDirectory: string): Promise<string[]>;
export function loadComplianceConfig(
  rootDirectory: string,
): Promise<{ path: string; config: Record<string, unknown> } | null>;
export function getWasmExportNames(wasmBytes: Uint8Array): string[];

// --- Runtime Host ---

export interface RowHandle {
  schemaFileId: string;
  rowId: number;
}

export interface RuntimeRowView {
  handle: RowHandle;
  payload: Uint8Array;
}

export interface RuntimeRowQueryResult {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
}

export interface FlatBufferStreamIngestStats {
  bytesReceived: number;
  chunksReceived: number;
  framesDecoded: number;
  framesAppended: number;
  framesRouted: number;
  parseErrors: number;
}

export interface FlatBufferStreamIngestContext {
  rawFileIdentifier: string;
  schemaFileId: string;
  rows: FlatSqlRuntimeStore;
  stats: FlatBufferStreamIngestStats;
}

export type FlatSqlQueryParam = null | boolean | number | bigint | string | Uint8Array;
export interface FlatSqlRuntimeStoreOptions {
  engine?: import("flatsql").FlatSQLOptions;
  database?: import("flatsql").FlatSQL;
  schemas?: import("flatsql").BinarySchema[];
  resolveSchema?: (fileIdentifier: string) => import("flatsql").BinarySchema | Promise<import("flatsql").BinarySchema>;
}
export interface FlatSqlRuntimeStore {
  registerSchema(schema: import("flatsql").BinarySchema): Promise<void>;
  appendRow(options: { schemaFileId: string; payload: Uint8Array }): Promise<RowHandle>;
  listRows(schemaFileId?: string | null): Promise<RuntimeRowView[]>;
  query(sql: string, params?: FlatSqlQueryParam[], limits?: import("flatsql").QueryOptions): Promise<RuntimeRowQueryResult>;
  resolveRow(handle: RowHandle): Promise<RuntimeRowView | null>;
  close(): Promise<void>;
}
export function encodeFlatSqlQuery(sql: string, parameters?: FlatSqlQueryParam[]): Uint8Array;
export function decodeFlatSqlResult(bytes: Uint8Array): RuntimeRowQueryResult;

export interface FlatBufferStreamIngestor {
  rows: FlatSqlRuntimeStore;
  stats: FlatBufferStreamIngestStats;
  pushBytes(data: Uint8Array | ArrayBuffer | ArrayBufferView): Promise<number>;
  finish(): Promise<0>;
}

export interface RuntimeRegionDescriptor {
  regionId: number;
  layoutId: string;
  recordByteLength: number;
  alignment: number;
  recordCount: number;
  kind?: "owned" | "external" | "contiguous";
  shared?: boolean;
  generation?: number;
  byteLength?: number;
  activeConsumers?: number;
  invalidated?: boolean;
  metadata?: unknown;
}

export interface RuntimeRegionArena {
  regionId: number;
  buffer: ArrayBufferLike;
  byteOffset: number;
  byteLength: number;
  bytes: Uint8Array;
  shared: boolean;
  alignment: number;
  generation: number;
  recordCount: number;
  recordByteLength: number;
}

export interface RuntimeRegionConsumerLease {
  readonly leaseId: number;
  readonly regionId: number;
  readonly consumerId: string;
  readonly mode: "read-only";
  readonly roleMask: number | null;
  readonly generation: number;
  isCurrent(): boolean;
  assertCurrent(): boolean;
  detach(): boolean;
}

export interface RuntimeRegionRecord {
  regionId: number;
  recordIndex: number;
  layoutId: string;
  recordByteLength: number;
  alignment: number;
  byteLength: number;
  bytes: Uint8Array;
}

export interface RuntimeRegionExternalRecordView {
  regionId: number;
  recordIndex: number;
  layoutId: string;
  recordByteLength: number;
  alignment: number;
  byteOffset?: number;
  buffer?: ArrayBufferLike;
  shared?: boolean;
  generation?: number;
  bytes?: Uint8Array;
  elementType?: string;
  elementCount?: number;
  strideElements?: number;
  [key: string]: unknown;
}

export interface RuntimeRegionRecordViewRequest {
  regionId: number;
  recordIndex: number;
}

export interface RuntimeRegionStore {
  allocateRegion(options: {
    layoutId: string;
    recordByteLength: number;
    alignment?: number;
    initialRecords?: Array<Uint8Array | ArrayBuffer | ArrayBufferView | null | undefined>;
  }): RuntimeRegionDescriptor;
  allocateContiguousRegion(options: {
    layoutId: string;
    recordByteLength: number;
    alignment?: number;
    recordCount?: number;
    shared?: boolean;
    initialBytes?: Uint8Array | ArrayBuffer | ArrayBufferView | null;
    metadata?: unknown;
  }): RuntimeRegionDescriptor;
  registerExternalRegion(options: {
    layoutId: string;
    recordByteLength: number;
    alignment?: number;
    recordCount?: number;
    getRecordCount?: (regionId: number) => number;
    resolveRecordView?: (query: {
      regionId: number;
      recordIndex: number;
      layoutId: string;
      recordByteLength: number;
      alignment: number;
    }) =>
      | Omit<
          RuntimeRegionExternalRecordView,
          "regionId" | "recordIndex" | "layoutId" | "recordByteLength" | "alignment"
        >
      | null
      | undefined;
  }): RuntimeRegionDescriptor;
  setRegionRecordCount(regionId: number, recordCount: number): RuntimeRegionDescriptor | null;
  describeRegion(regionId: number): RuntimeRegionDescriptor | null;
  getRegionArena(regionId: number): RuntimeRegionArena | null;
  updateContiguousRecord(options: {
    regionId: number;
    recordIndex: number;
    bytes: Uint8Array | ArrayBuffer | ArrayBufferView | null | undefined;
    bumpGeneration?: boolean;
  }): {
    regionId: number;
    recordIndex: number;
    generation: number;
    byteLength: number;
  };
  resizeContiguousRegion(
    regionId: number,
    newRecordCount: number,
    options?: { shared?: boolean },
  ): RuntimeRegionDescriptor | null;
  bumpRegionGeneration(regionId: number): number | null;
  invalidateRegion(regionId: number): boolean;
  attachRegionConsumer(
    regionId: number,
    options: {
      consumerId: string;
      mode?: "read-only";
      roleMask?: number | null;
    },
  ): RuntimeRegionConsumerLease;
  detachRegionConsumer(regionId: number, leaseId: number): boolean;
  listRegionConsumers(regionId: number): Array<{
    leaseId: number;
    regionId: number;
    consumerId: string;
    mode: "read-only";
    roleMask: number | null;
    generation: number;
    attachedAt: number;
  }>;
  resolveRecord(options: RuntimeRegionRecordViewRequest): RuntimeRegionRecord | null;
  resolveRecordView(
    options: RuntimeRegionRecordViewRequest,
  ): RuntimeRegionRecord | RuntimeRegionExternalRecordView | null;
}

export type DeclaredOrbitTheory = "SGP4" | "SGP4XP" | "AP";

export interface EphemerisCatalogRecord {
  id?: string | number;
  ID?: string | number;
  OBJECT_ID?: string;
  NORAD_CAT_ID?: number;
  declaredTheory?: DeclaredOrbitTheory | string;
  MEAN_ELEMENT_THEORY?: DeclaredOrbitTheory | string;
  theory?: DeclaredOrbitTheory | string;
  propagatorId?: string;
  [key: string]: unknown;
}

export interface RoutedCatalogRecord {
  index: number;
  recordId: string;
  declaredTheory: DeclaredOrbitTheory;
  propagatorId: string;
  record: EphemerisCatalogRecord;
}

export interface PropagatorGridContext {
  records: EphemerisCatalogRecord[];
  routedRecords: RoutedCatalogRecord[];
  updatedIndices?: number[];
  statesView: Float32Array;
  bandsView: Float32Array;
  firstStep: number;
  stepCount: number;
  objectCount: number;
  windowStart: number;
  windowEnd: number;
  stepS: number;
  frame: string;
  propagatorId: string;
}

export interface PropagatorRecordContext {
  record: EphemerisCatalogRecord;
  objectIndex: number;
  declaredTheory: DeclaredOrbitTheory;
  propagatorId: string;
  statesView: Float32Array;
  bandsView: Float32Array;
  firstStep: number;
  stepCount: number;
  objectCount: number;
  windowStart: number;
  windowEnd: number;
  stepS: number;
  frame: string;
}

export interface PropagatorAdapter {
  supportedTheories?: Iterable<DeclaredOrbitTheory | string> | null;
  strict?: boolean;
  supportsTheory?: (theory: DeclaredOrbitTheory) => boolean;
  propagateGrid?: (
    context: PropagatorGridContext,
  ) => { excludedIndices?: number[] } | void;
  propagateRecord?: (
    context: PropagatorRecordContext,
  ) => { excluded?: boolean } | void;
  [key: string]: unknown;
}

export interface RegisteredPropagatorAdapter extends PropagatorAdapter {
  propagatorId: string;
  supportedTheories: Set<DeclaredOrbitTheory> | null;
  supportsTheory(theory: DeclaredOrbitTheory | string): boolean;
}

export interface PropagatorRegistry {
  defaultPropagatorId: string;
  supportedPropagatorIds: readonly string[];
  registerPropagator(id: string, adapter: PropagatorAdapter): RegisteredPropagatorAdapter;
  getPropagator(id?: string): RegisteredPropagatorAdapter | null;
  hasPropagator(id?: string): boolean;
  listPropagators(): string[];
  unregisterPropagator(id: string): boolean;
}

export interface EphemerisGridDescriptor {
  readonly regionId: number;
  readonly roleMask: number;
  readonly propagatorId: string;
  readonly catalogRevision: string;
  readonly windowStart: number;
  readonly windowEnd: number;
  readonly stepS: number;
  readonly frame: string;
  readonly firstStep: number;
  readonly stepCount: number;
  readonly objectCount: number;
  readonly generation: number;
}

export interface PopulateEphemerisGridSpec {
  propagatorId?: string;
  catalogRevision: string | number;
  windowStart: number;
  windowEnd: number;
  stepS: number;
  frame?: string;
  firstStep?: number;
  stepCount?: number;
  roleMask?: number;
  roles?: Uint8Array | number[] | null;
  records?: EphemerisCatalogRecord[];
  objectCount?: number;
  shared?: boolean;
  allowMixedRouting?: boolean;
  populateFn?: (
    context: PropagatorGridContext,
  ) => { excludedIndices?: number[] } | void;
}

export interface PopulateEphemerisGridResult {
  descriptor: EphemerisGridDescriptor;
  regionId: number;
  cacheHit: boolean;
  propagationCount: number;
  propagatedObjectCount: number;
  excludedIndices: number[];
}

export interface EphemerisGridStatus {
  descriptor: EphemerisGridDescriptor;
  regionId: number;
  shared: boolean;
  generation: number;
  byteLength: number;
  statesByteLength: number;
  bandsByteLength: number;
  propagationCount: number;
  propagatedObjectCount: number;
  spliceCount: number;
  activeConsumers: number;
  invalidated: boolean;
  excludedIndices: number[];
}

export interface GridAttachLease {
  readonly leaseId: number;
  readonly regionId: number;
  readonly moduleId: string;
  readonly mode: "read-only";
  readonly shared: boolean;
  readonly generation: number;
  readonly descriptor: EphemerisGridDescriptor;
  readonly arenaBytes: Uint8Array;
  getStatesView(): Float32Array;
  getBandsView(): Float32Array;
  getRolesView(): Uint8Array;
  encodeAlignedExternalFrame(options?: {
    portId?: string;
    typeRef?: PayloadTypeRef;
  }): InvokeFrame & { shared: boolean; regionId: number };
  encodeScrGridFrame(): Uint8Array;
  isCurrent(): boolean;
  assertCurrent(): boolean;
  detach(): boolean;
}

export interface SpliceEphemerisGridSpec {
  regionId: number;
  newCatalogRevision: string | number;
  updatedIndices: number[];
  records?: EphemerisCatalogRecord[];
  excludedIndices?: number[];
  allowMixedRouting?: boolean;
  populateFn?: (
    context: PropagatorGridContext & { updatedIndices: number[] },
  ) => { excludedIndices?: number[] } | void;
}

export interface InvalidateEphemerisGridFilter {
  regionId?: number;
  propagatorId?: string;
  catalogRevision?: string | number;
  windowStart?: number;
  windowEnd?: number;
  stepS?: number;
  frame?: string;
  all?: boolean;
}

export interface SharedEphemerisGridManager {
  populateGrid(spec: PopulateEphemerisGridSpec): PopulateEphemerisGridResult;
  getGrid(regionId: number): EphemerisGridStatus | null;
  attachGridModule(
    regionId: number,
    options: {
      moduleId: string;
      roleMask?: number;
      roles?: Uint8Array | number[] | null;
      mode?: "read-only";
    },
  ): GridAttachLease;
  spliceGridObjects(spec: SpliceEphemerisGridSpec): {
    descriptor: EphemerisGridDescriptor;
    regionId: number;
    generation: number;
    updatedIndices: number[];
    propagatedObjectCount: number;
  };
  invalidateGrid(filter: number | InvalidateEphemerisGridFilter): {
    invalidatedRegionIds: number[];
    count: number;
  };
}

export const SCR_GRID_STATE_FLOATS: number;
export const SCR_GRID_STATE_BYTES: number;
export const SCR_RADIUS_BAND_FLOATS: number;
export const SCR_RADIUS_BAND_BYTES: number;
export const SCR_ROLE: Readonly<{ SECONDARY: 0; PRIMARY: 1; SKIP: 2 }>;
export const SCR_ROLE_MASK_ALL: number;
export const SCR_GRID_LAYOUT_ID: string;
export const DEFAULT_PROPAGATOR_ID: string;
export const SUPPORTED_PROPAGATOR_IDS: readonly string[];
export const DECLARED_ORBIT_THEORIES: readonly DeclaredOrbitTheory[];

export class TheoryMismatchError extends Error {
  code: string;
  recordId: string | null;
  declaredTheory: string | null;
  propagatorId: string | null;
}

export class StaleGridLeaseError extends Error {
  code: string;
  regionId: number | null;
  moduleId: string | null;
  attachedGeneration: number | null;
  currentGeneration: number | null;
}

export function isSharedBuffer(buffer: unknown): buffer is SharedArrayBuffer;
export function createArenaBuffer(
  byteLength: number,
  options?: { shared?: boolean },
): ArrayBuffer | SharedArrayBuffer;
export function resolvePropagatorId(id?: string): string;
export function normalizeDeclaredTheory(
  value: unknown,
  recordLabel?: string,
): DeclaredOrbitTheory;
export function createPropagatorRegistry(
  initialAdapters?:
    | Map<string, PropagatorAdapter>
    | Record<string, PropagatorAdapter>,
): PropagatorRegistry;
export function routeCatalogRecordsByTheory(
  records: EphemerisCatalogRecord[],
  options?: {
    propagatorId?: string;
    registry?: PropagatorRegistry | null;
    allowMixedRouting?: boolean;
  },
): RoutedCatalogRecord[];
export function gridCacheKey(spec: {
  propagatorId?: string;
  catalogRevision: string | number;
  windowStart: number;
  windowEnd: number;
  stepS: number;
  frame?: string;
}): string;
export function encodeScrGridFlatBuffer(spec: {
  firstStep?: number;
  stepCount: number;
  objectCount: number;
  frame?: string;
  stepS?: number;
  statesView: Float32Array;
  bandsView: Float32Array;
}): Uint8Array;
export function decodeScrGridFlatBuffer(bytes: Uint8Array): {
  firstStep: number;
  stepCount: number;
  objectCount: number;
  frame: string;
  stepS: number;
  statesView: Float32Array;
  bandsView: Float32Array;
};
export function createSharedEphemerisGridManager(options?: {
  regions?: RuntimeRegionStore;
  propagators?: PropagatorRegistry;
}): SharedEphemerisGridManager;

export interface InstalledRuntimeModule {
  moduleId: string;
  metadata: unknown;
  methodIds: string[];
}

export interface RuntimeModuleRegistry {
  installModule(definition: {
    moduleId: string;
    methods?: Record<string, (...args: unknown[]) => unknown>;
    metadata?: unknown;
  }): InstalledRuntimeModule;
  invokeModule(
    moduleId: string,
    methodId: string,
    ...args: unknown[]
  ): Promise<unknown>;
  listModules(): InstalledRuntimeModule[];
  loadModule(moduleId: string): {
    moduleId: string;
    methods: Record<string, (...args: unknown[]) => unknown>;
    metadata: unknown;
  } | null;
  unloadModule(moduleId: string): boolean;
}

export interface RuntimeHost {
  readonly storage: HostStorage;
  rows: FlatSqlRuntimeStore;
  regions: RuntimeRegionStore;
  moduleRegistry: RuntimeModuleRegistry;
  propagators: PropagatorRegistry;
  ephemerisGrids: SharedEphemerisGridManager;
  registerPropagator(id: string, adapter: PropagatorAdapter): RegisteredPropagatorAdapter;
  listPropagators(): string[];
  populateEphemerisGrid(spec: PopulateEphemerisGridSpec): PopulateEphemerisGridResult;
  getEphemerisGrid(regionId: number): EphemerisGridStatus | null;
  attachEphemerisGrid(
    regionId: number,
    options: {
      moduleId: string;
      roleMask?: number;
      roles?: Uint8Array | number[] | null;
      mode?: "read-only";
    },
  ): GridAttachLease;
  detachEphemerisGrid(lease: GridAttachLease): boolean;
  spliceEphemerisGrid(spec: SpliceEphemerisGridSpec): {
    descriptor: EphemerisGridDescriptor;
    regionId: number;
    generation: number;
    updatedIndices: number[];
    propagatedObjectCount: number;
  };
  invalidateEphemerisGrid(filter: number | InvalidateEphemerisGridFilter): {
    invalidatedRegionIds: number[];
    count: number;
  };
  listCapabilities(): string[];
  listSupportedCapabilities(): string[];
  listOperations(): string[];
  hasCapability(capability: string): boolean;
  getCapability(capability: "storage" | "storage_query" | "storage_write" | "storage_ingest"): StorageAdapter | null;
  getCapability(capability: string): Record<string, (...args: any[]) => unknown> | null;
  registerCapability<T extends HostServiceAdapter | StorageAdapter>(capability: string, adapter: T): T;
  unregisterCapability(capability: string): boolean;
  invokeCapability(operation: string, params?: Record<string, any>): Promise<unknown>;
  invoke(operation: string, params?: Record<string, any>): Promise<unknown>;
}

export function createFlatBufferStreamIngestor(options?: {
  store?: FlatSqlRuntimeStoreOptions;
  maxFrameBytes?: number;
  rows?: FlatSqlRuntimeStore;
  frameRouter?:
    | ((
        payload: Uint8Array,
        context: FlatBufferStreamIngestContext,
      ) => boolean | void | Promise<boolean | void>)
    | Record<
        string,
        (
          payload: Uint8Array,
          context: FlatBufferStreamIngestContext,
        ) => boolean | void | Promise<boolean | void>
      >;
  appendFrame?: (
    payload: Uint8Array,
    context: FlatBufferStreamIngestContext,
  ) => void | Promise<void>;
}): FlatBufferStreamIngestor;
export function createFlatSqlRuntimeStore(options?: FlatSqlRuntimeStoreOptions): FlatSqlRuntimeStore;
export function createRuntimeRegionStore(): RuntimeRegionStore;
export function createModuleRegistry(): RuntimeModuleRegistry;
export function createRuntimeHost(options?: {
  /** Registration grants access to the registered operations. Storage uses one service or separate read/write/ingest services. */
  capabilities?: HostCapabilityAdapters | Map<string, HostServiceAdapter | StorageAdapter>;
  rowStore?: FlatSqlRuntimeStoreOptions;
  rows?: FlatSqlRuntimeStore;
  regions?: RuntimeRegionStore;
  moduleRegistry?: RuntimeModuleRegistry;
  propagators?: PropagatorRegistry;
  propagatorAdapters?:
    | Map<string, PropagatorAdapter>
    | Record<string, PropagatorAdapter>;
  ephemerisGrids?: SharedEphemerisGridManager;
}): RuntimeHost;
export function getWasmExportNamesFromFile(wasmPath: string): Promise<string[]>;

// --- Auth ---

export interface DeploymentTarget {
  kind?: string;
  id?: string | null;
  audience?: string | null;
  url?: string | null;
}

export interface DeploymentAuthorization {
  version: number;
  action: string;
  artifactId: string;
  programId: string;
  graphHash: string | null;
  manifestHash: string | null;
  target: DeploymentTarget;
  capabilities: string[];
  issuedAt: number;
  expiresAt: number;
  nonce: string;
  constraints: unknown;
}

export interface SignedEnvelope {
  protected: {
    algorithm: string;
    curve: string | null;
    publicKeyHex: string | null;
    derivationPath: string | null;
    keyId: string | null;
  };
  payload: DeploymentAuthorization;
  signatureHex: string;
}

export interface Signer {
  algorithm: string;
  curve: string;
  publicKeyHex: string;
  derivationPath: string | null;
  keyId: string | null;
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

export interface Verifier {
  verify(
    bytes: Uint8Array,
    signature: Uint8Array,
    header: Record<string, unknown>,
    payload: DeploymentAuthorization,
  ): Promise<boolean>;
}

export function createDeploymentAuthorization(options?: {
  artifactId?: string;
  programId?: string;
  graphHash?: string;
  manifestHash?: string;
  target?: string | DeploymentTarget;
  capabilities?: string[];
  issuedAt?: number;
  ttlMs?: number;
  nonce?: string;
  constraints?: unknown;
}): Promise<DeploymentAuthorization>;

export function signAuthorization(options: {
  authorization: DeploymentAuthorization;
  signer: Signer;
}): Promise<SignedEnvelope>;

export function verifyAuthorization(options: {
  envelope: SignedEnvelope;
  verifier: Verifier;
  now?: number;
}): Promise<boolean>;

export function assertDeploymentAuthorization(options: {
  envelope: SignedEnvelope;
  artifact?: {
    artifactId?: string;
    programId?: string;
    graphHash?: string;
    manifestHash?: string;
  };
  target?: string | DeploymentTarget;
  requiredCapabilities?: string[];
  now?: number;
}): boolean;

/** signDigest signs the 32-byte digest as given (no further hashing). */
export function createHdWalletSigner(options: {
  signDigest: (digest: Uint8Array) => Promise<Uint8Array>;
  publicKeyHex: string;
  derivationPath?: string;
  keyId?: string;
  algorithm?: string;
  curve?: string;
}): Signer;

/** verifyDigest checks a signature over sha256(canonical bytes) as given (no further hashing). */
export function createHdWalletVerifier(options: {
  verifyDigest: (
    digest: Uint8Array,
    signature: Uint8Array,
    header: Record<string, unknown>,
    payload: DeploymentAuthorization,
  ) => Promise<boolean>;
}): Verifier;

export function stableStringify(value: unknown): string;
export function canonicalBytes(value: unknown): Uint8Array;
export function hashCanonicalValue(value: unknown): Promise<Uint8Array>;

// --- Transport ---

export interface X25519Keypair {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
}

export interface EncRecord {
  version: number;
  keyExchange: string;
  symmetric: string;
  keyDerivation: string;
  ephemeralPublicKey: Uint8Array | null;
  nonceStart: Uint8Array | null;
  recipientKeyId: Uint8Array | null;
  context: string | null;
  schemaHash: Uint8Array | null;
  rootType: string | null;
  timestamp: number;
}

export interface PublicationNotice {
  multiformatAddress: string | null;
  publishTimestamp: string | null;
  cid: string | null;
  fileName: string | null;
  fileId: string | null;
  signature: string | null;
  timestampSignature: string | null;
  signatureType: string | null;
  timestampSignatureType: string | null;
}

export interface PublicationRecordEntry {
  standard: string | null;
  recordType: number;
  value: EncRecord | PublicationNotice | unknown;
}

export interface PublicationRecordCollection {
  version: string;
  records: PublicationRecordEntry[];
  enc: EncRecord | null;
  pnm: PublicationNotice | null;
  recordCollectionBytes: Uint8Array;
}

export interface ExtractedPublicationRecordCollection
  extends PublicationRecordCollection {
  payloadBytes: Uint8Array;
  protectedBytes: Uint8Array;
  footerBytes: Uint8Array;
  footerMagic: string;
  recordCollectionLength: number;
}

export interface EncryptedEnvelope {
  version: number;
  scheme: string;
  context: string;
  protectedBlobBase64?: string | null;
  recordCollectionBase64?: string | null;
  ciphertextBase64?: string | null;
  senderPublicKeyBase64?: string | null;
  nonceStartBase64?: string | null;
  recipientKeyIdBase64?: string | null;
  encRecordBase64?: string | null;
  pnmRecordBase64?: string | null;
  /** The $ENC KEM_CIPHERTEXT (1088-byte ML-KEM-768 ciphertext), base64. */
  kemCiphertextBase64?: string | null;
}

export function generateX25519Keypair(): Promise<X25519Keypair>;

/** A protected-delivery recipient: privateKey is the 96-byte hybrid seed, publicKey 1216 bytes (X25519 || ML-KEM-768). */
export interface X25519Mlkem768Keypair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}
export function generateX25519Mlkem768Keypair(): Promise<X25519Mlkem768Keypair>;

export const PROTECTED_DELIVERY_SCHEME: "x25519-mlkem768-hkdf-aes-256-gcm-rec";
export const REMOVED_PROTECTED_DELIVERY_SCHEMES: readonly string[];
export const MARKETPLACE_KEY_WRAP_ALGORITHM: "X25519-MLKEM768-HKDF-SHA256-AES-256-GCM-KMF";

export class ProtectedDeliveryError extends Error {
  code:
    | "classical_delivery_refused"
    | "missing_enc_record"
    | "unsupported_key_exchange"
    | "unsupported_symmetric_algorithm"
    | "unsupported_key_derivation"
    | "invalid_enc_record"
    | "invalid_recipient_public_key"
    | "invalid_recipient_private_key"
    | "unsupported_key_wrap_algorithm"
    | "unsupported_delivery_scheme"
    | "invalid_envelope";
}

export type PublicKeyMaterialKind = "x25519-ml-kem-768" | "ml-dsa-65";
export function encodePublicKeyMaterial(options: {
  kind: PublicKeyMaterialKind;
  keyId?: string;
  publicKey: Uint8Array | string;
  expiresAtMs?: number;
}): Uint8Array;
export function decodePublicKeyMaterial(bytes: Uint8Array): {
  kind: PublicKeyMaterialKind;
  keyId: string;
  publicKey: Uint8Array;
  expiresAtMs: number;
};

export interface MarketplaceArtifactBinding {
  listingId: string;
  moduleId: string;
  version: string;
  encryptedCid: string;
  encryptedHash: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | string;
  providerId: string;
  policyId: string;
  keyEpoch: string;
  manifestHash: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | string;
  contentKeyId?: string;
}

export interface MarketplaceContentRecipient {
  recipientPeerId: string;
  recipientKeyId: string;
  publicKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | string;
  grantId: string;
  scope: string;
  expiresAtMs?: number;
}

export interface MarketplaceContentKeyWrap {
  algorithm: string;
  contentKeyId: string;
  recipientPeerId: string;
  recipientKeyId: string;
  providerId: string;
  encryptedCid: string;
  grantId: string;
  scope: string;
  expiresAtMs: number;
  providerEphemeralPublicKey: Uint8Array;
  /** 1088-byte ML-KEM-768 ciphertext of the hybrid encapsulation. */
  kemCiphertext: Uint8Array;
  nonce: Uint8Array;
  aad: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
}

export interface MarketplaceProtectedContent {
  algorithm: "AES-256-GCM";
  contentKeyId: string;
  artifact: {
    listingId: string;
    moduleId: string;
    version: string;
    encryptedCid: string;
    encryptedHash: string;
    providerId: string;
    policyId: string;
    keyEpoch: string;
    manifestHash: string;
    contentKeyId: string;
  };
  aad: Uint8Array;
  encryptedPayload: {
    algorithm: "AES-256-GCM";
    nonce: Uint8Array;
    aad: Uint8Array;
    ciphertext: Uint8Array;
    tag: Uint8Array;
  };
  wrappedKeys: MarketplaceContentKeyWrap[];
}

export function createMarketplaceContentAad(
  artifact: MarketplaceArtifactBinding,
): Uint8Array;

export function protectMarketplaceContent(options: {
  plaintext: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
  artifact: MarketplaceArtifactBinding;
  recipients: MarketplaceContentRecipient[];
  contentKey?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null;
  contentNonce?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null;
  /** 64-byte encapsulation randomness, for known-answer tests only. */
  encapsulationSeed?: Uint8Array | null;
  wrapNonce?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null;
}): Promise<MarketplaceProtectedContent>;

/** Resolves the 32-byte X-Wing shared secret behind the caller's custody boundary. */
export type KeyDecapsulationProvider = (params: {
  keyExchange: "X25519_MLKEM768";
  x25519EphemeralPublicKey: Uint8Array;
  kemCiphertext: Uint8Array;
  context: string;
}) => Promise<Uint8Array>;

export function decryptMarketplaceContentKeyWrap(options: {
  wrap: MarketplaceContentKeyWrap;
  recipientPrivateKey?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | string;
  keyDecapsulation?: KeyDecapsulationProvider;
}): Promise<Uint8Array>;

export function encryptBytesForRecipient(options: {
  plaintext: Uint8Array | ArrayBuffer;
  /** 1216-byte hybrid X25519+ML-KEM-768 public key; a 32-byte X25519 key is refused. */
  recipientPublicKey: Uint8Array | string;
  context?: string;
  recipientKeyId?: Uint8Array | ArrayBuffer | string | null;
  schemaHash?: Uint8Array | ArrayBuffer | string | null;
  rootType?: string | null;
  /** 64-byte encapsulation randomness, for known-answer tests only. */
  encapsulationSeed?: Uint8Array | null;
  nonceStart?: Uint8Array | null;
  timestamp?: number | null;
}): Promise<EncryptedEnvelope>;

export function decryptProtectedBytes(options: {
  protectedBytes: Uint8Array | ArrayBuffer;
  recipientPrivateKey?: Uint8Array | string;
  keyDecapsulation?: KeyDecapsulationProvider;
}): Promise<Uint8Array>;

export function decryptBytesFromEnvelope(options: {
  envelope: EncryptedEnvelope;
  recipientPrivateKey?: Uint8Array | string;
  keyDecapsulation?: KeyDecapsulationProvider;
}): Promise<Uint8Array>;

export function encryptJsonForRecipient(options: {
  payload: unknown;
  recipientPublicKey: Uint8Array | string;
  context?: string;
}): Promise<EncryptedEnvelope>;

export function decryptJsonFromEnvelope(options: {
  envelope: EncryptedEnvelope;
  recipientPrivateKey: Uint8Array | string;
}): Promise<unknown>;

export function decryptPublicationRecordCollection(options: {
  protectedBytes: Uint8Array | ArrayBuffer;
  recipientPrivateKey: Uint8Array | string;
}): Promise<{
  payloadBytes: Uint8Array;
  decryptedBytes: Uint8Array;
  publication: ExtractedPublicationRecordCollection | null;
}>;

export const TRAILER_MAGIC_TEXT: string;
export const TRAILER_FOOTER_LENGTH: number;

export function createCidV1Raw(
  payloadBytes: Uint8Array | ArrayBuffer,
): Promise<string>;

export function encodeEncRecord(record?: Partial<EncRecord>): Uint8Array;
export function decodeEncRecord(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): EncRecord;
export function encodePnmRecord(
  record?: Partial<PublicationNotice>,
): Uint8Array;
export function decodePnmRecord(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): PublicationNotice;
export function encodePublicationRecordCollection(options: {
  version?: string;
  enc?: Partial<EncRecord> | null;
  pnm?: Partial<PublicationNotice> | null;
}): Uint8Array;
export function decodePublicationRecordCollection(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): PublicationRecordCollection;
export function appendPublicationRecordCollection(
  payloadBytes: Uint8Array | ArrayBuffer,
  recordCollectionBytes: Uint8Array | ArrayBuffer,
): Uint8Array;
export function extractPublicationRecordCollection(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): ExtractedPublicationRecordCollection | null;
export function stripPublicationRecordCollection(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): Uint8Array;
export function createPublicationNotice(options: {
  payloadBytes: Uint8Array | ArrayBuffer;
  cid?: string | null;
  publishTimestamp?: string | null;
  publishTimestampMs?: number;
  fileName?: string | null;
  fileId?: string | null;
  artifactId?: string | null;
  programId?: string | null;
  multiformatAddress?: string | null;
  signature?: string | null;
  timestampSignature?: string | null;
  signatureType?: string | null;
  timestampSignatureType?: string | null;
  signer?: Signer | null;
}): Promise<PublicationNotice>;
export function createEncryptedEnvelopePayload(options: {
  protectedBlobBytes: Uint8Array | ArrayBuffer;
  parsedProtectedBlob?: ExtractedPublicationRecordCollection | null;
  enc?: EncRecord | null;
  context?: string | null;
  scheme?: string | null;
  version?: number;
}): EncryptedEnvelope;
export function decodeProtectedBlobBase64(
  base64: string,
): ExtractedPublicationRecordCollection | null;

// --- Compiler ---

export interface CompilationResult {
  compiler: string;
  language: string;
  threadModel: ModuleThreadModelName;
  /**
   * The explicit `outputPath`, or the artifact inside `tempDir` when the
   * caller passed `keepTempDir: true`. `null` otherwise: the compile's temp
   * dir has already been removed, so use `wasmBytes`.
   */
  outputPath: string | null;
  /**
   * Non-null only with `keepTempDir: true`. The caller owns it and frees it
   * with `cleanupCompilation(result)`.
   */
  tempDir: string | null;
  wasmBytes: Uint8Array;
  guestLink: GuestLinkArtifact | null;
  /**
   * How the emitted artifact uses WebAssembly SIMD, as the artifact guard read
   * it. Always present: `requested: false, used: false` for a module that did
   * not opt in with `simd128: true` and carries no SIMD.
   */
  simd128: Simd128Report;
  /**
   * Build warnings (not manifest warnings): today, the SIMD an artifact carries without
   * the build having passed `simd128: true`, with what to do about it. Empty otherwise.
   */
  warnings: string[];
  /** Which compile steps the content cache answered. */
  compileCache?: CompileCacheReport;
  manifestWarnings: string[];
  report: ComplianceReport;
}

export interface Simd128Report {
  /** The module opted in with `simd128: true` (compiled with -msimd128). */
  requested: boolean;
  /**
   * The artifact carries SIMD but the build did not pass `simd128: true` (a module built by its
   * own clang driver with -msimd128, or a per-function target("simd128") attribute). It is
   * recorded as if declared (`guestLink.simd128`), a warning is added to `CompilationResult.warnings`
   * and emitted as the process warning SDM_SIMD128_UNDECLARED, and the artifact is not refused
   * yet: undeclared SIMD will become an error in a later release.
   */
  undeclared: boolean;
  /** `simd128` is listed as used in the artifact's target_features section; null when it has none. */
  declared: boolean | null;
  /** `relaxed-simd` is listed in target_features; always false or null in an artifact that shipped. */
  declaredRelaxed: boolean | null;
  /** The code section holds fixed-width SIMD instructions. */
  used: boolean;
  /** Fixed-width SIMD (0xFD) instructions in the code section. */
  instructionCount: number;
  /** Relaxed-SIMD instructions; always 0 in an artifact that shipped (the guard refuses them). */
  relaxedInstructionCount: number;
  /** Function bodies the scanner could not decode; their instructions are not counted. */
  undecodableFunctions: number;
}

export interface GuestLinkArtifact {
  format: "wasm-object";
  language: string;
  symbolPrefix: string;
  methodSymbols: Record<string, string>;
  threadModel: ModuleThreadModelName;
  capabilities: string[];
  /** Present (true) only for a module that uses WebAssembly SIMD, declared with `simd128: true` or not. */
  simd128?: true;
  /** Present only when the module declared an explicit link-time stack size in bytes. */
  stackSize?: number;
  objectBytes: Uint8Array;
  /** Present when the compile linked source or prebuilt libraries. */
  libraries?: GuestLinkLibrary[];
}

/**
 * The three legitimate thread models.
 *
 * `"wasi-sequential"` was missing here while `src/compiler/compileModule.js`
 * has accepted it since the model was introduced, so every TypeScript consumer
 * that declared the model the propagator and event-locator families call for
 * failed to typecheck against a compiler that would have accepted it. Adding
 * it is a declaration repair, not a new capability.
 *
 * `"single-thread"` is the LEGACY EMSCRIPTEN profile and routes to `em++`. It
 * is not a synonym for "this guest does not thread" — a guest that provably
 * never spawns declares `"wasi-sequential"`, which is built by the sanctioned
 * clang `wasm32-wasip1-threads` toolchain and requires
 * `manifest.sequentialJustification`.
 */
export type ModuleThreadModelName =
  | "single-thread"
  | "wasi-threads"
  /** @deprecated Alias of "wasi-threads", accepted through 0.22.x and normalized to it. */
  | "emscripten-pthreads"
  | "wasi-sequential";

export const ModuleThreadModel: {
  readonly SINGLE_THREAD: "single-thread";
  /** Real threads: clang wasm32-wasip1-threads over a shared imported memory (the wasi-threads contract). */
  readonly WASI_THREADS: "wasi-threads";
  /** @deprecated Alias of WASI_THREADS, accepted through 0.22.x; compiles and reports as "wasi-threads". */
  readonly EMSCRIPTEN_PTHREADS: "emscripten-pthreads";
  readonly WASI_SEQUENTIAL: "wasi-sequential";
};

export interface ProtectedArtifact {
  mnemonic: string;
  signingPublicKeyHex: string;
  signingPath: string;
  payload: {
    version: number;
    format: string;
    artifactId: string;
    programId: string;
    manifest: PluginManifest;
    manifestBase64: string;
    wasmBase64: string;
    wasmHashHex: string;
    manifestHashHex: string;
    authorization: SignedEnvelope;
  };
  publicationNotice: PublicationNotice | null;
  publicationRecordsBytes: Uint8Array | null;
  protectedArtifactBytes: Uint8Array;
  protectedArtifactBase64: string;
  encrypted: boolean;
  encryptedEnvelope: EncryptedEnvelope | null;
  singleFileBundle: { wasmBytes: Uint8Array } | null;
  bundledWasmBytes: Uint8Array | null;
}

export function compileModuleFromSource(options: {
  manifest: PluginManifest;
  sourceCode: string;
  language?: string;
  threadModel?: ModuleThreadModelName;
  outputPath?: string;
  /**
   * Keep the compile's temp dir (toolchain scratch, intermediate objects, and
   * the artifact when no `outputPath` is given) after a successful compile.
   * Default `false`: it is removed before the promise settles, on success and
   * on failure. A failed compile always removes it.
   */
  keepTempDir?: boolean;
  /**
   * Opt in to WebAssembly SIMD: the module's own code and its `libraries` are
   * compiled with -msimd128 (so `__wasm_simd128__` is defined and the compiler may
   * vectorize), and the artifact guard records the use in `CompilationResult.simd128`
   * and the guest-link metadata. Default `false`: a module that does not opt in is
   * compiled with exactly the flags it always was. An artifact that carries SIMD
   * anyway (the module's own clang driver passes -msimd128, or a per-function
   * target("simd128") attribute) is recorded as if declared and warned about, not
   * refused yet; undeclared SIMD will become an error in a later release.
   * Relaxed-SIMD is always refused: its results are implementation-defined. Needs
   * `threadModel` "wasi-sequential" or "wasi-threads" (the clang
   * wasm32-wasip1-threads toolchain).
   */
  simd128?: boolean;
  importedMemory?: boolean;
  sharedMemory?: boolean;
  initialMemoryBytes?: number;
  maximumMemoryBytes?: number;
  /** Explicit wasm shadow stack size in bytes (multiple of 16, 64 KiB..1 GiB). */
  stackSize?: number;
  emscriptenRoot?: string;
  allowUndefinedImports?: boolean;
  guestLinkCapabilities?: string[];
  catalog?: StandardsEntry[];
  standardsRoot?: string;
  /**
   * The content-addressed compile cache. Default on, at
   * SPACE_DATA_MODULE_SDK_CACHE_DIR, else $XDG_CACHE_HOME/space-data-module-sdk,
   * else ~/.cache/space-data-module-sdk. `false` (or the environment
   * SPACE_DATA_MODULE_SDK_COMPILE_CACHE=0) compiles everything; `{ dir }`
   * names another cache directory.
   */
  compileCache?: boolean | { dir?: string };
  /**
   * Shared libraries compiled once into their own objects and linked by the
   * module (and once per flow): see GuestLinkLibrary. The module source
   * declares their functions; the library sources define them.
   */
  libraries?: ModuleLibrarySource[];
  /** Hash-verified inputs in link order, with producer-owned symbols. */
  prebuiltLibraries?: (GuestLinkLibrary & { kind: "wasm-object" | "archive" })[];
}): Promise<CompilationResult>;

export interface ModuleLibrarySource {
  /** Letters, digits, '.', '_', '-'; starts with a letter. */
  name: string;
  /** Letters, digits, '.', '_', '-' (e.g. "3.1.2", "vallado-2020"). */
  version: string;
  sourceCode: string;
  /** Default "c". */
  language?: "c" | "c++";
  /** NAME or NAME=VALUE, for this library's compile only. */
  defines?: string[];
}

/**
 * A guest-link library. Source libraries have SDK-namespaced symbols;
 * prebuilt libraries preserve the producer's symbols. A flow links identical
 * names and hashes once and refuses conflicting bytes for a name or namespace.
 */
export interface GuestLinkLibrary {
  name: string;
  version: string;
  language: "c" | "c++" | "fortran";
  /** Omitted in legacy source-library metadata (wasm-object). */
  kind?: "wasm-object" | "archive";
  namespace: string;
  sha256: string;
  objectBytes: Uint8Array;
}

/**
 * Write a compilation's guest-link files into `dir` (dist/guest-link):
 * module-link.o, libraries/<name>-<version>-<sha12>.o and metadata.json
 * (version 1 without libraries, 2 with a `libraries` list). `metadata` adds
 * fields to metadata.json.
 */
export function writeGuestLinkFiles(
  compilation: CompilationResult,
  dir: string,
  metadata?: Record<string, unknown>,
): Promise<Record<string, unknown>>;

/**
 * Write a module's dist/build-provenance.json (the SDK, SDS pin and families,
 * compiler lane, thread model, digests, signer) in the SDK's canonical encoding
 * (keys sorted, one trailing newline). Returns the bytes written.
 */
export function writeBuildProvenance(
  file: string,
  provenance: Record<string, unknown>,
): Promise<Uint8Array>;

export interface CompileCacheReport {
  enabled: boolean;
  dir: string | null;
  /** Steps answered from the cache: "module", "manifest", "invoke", "link". */
  hits: string[];
  /** Steps that ran the toolchain. */
  misses: string[];
  /** Wall time of each step that ran, in ms. */
  stepMs: Record<string, number>;
}

export function pruneCompileCache(options?: {
  dir?: string;
  maxBytes?: number;
}): Promise<{ removedEntries: number; removedBytes: number; keptBytes: number }>;

export function resolveCompileCacheRoot(dir?: string): string;

export function cleanupCompilation(
  result: CompilationResult,
): Promise<void>;

/**
 * The guest-link object of a compiled module object (module.o): every strong,
 * global symbol it defines with a C identifier for a name, and every manifest
 * method id, renamed to `<symbolPrefix><name>` in the object's symbol table.
 * compileModuleFromSource derives `guestLink.objectBytes` this way from its one
 * module compile.
 */
export function deriveGuestLinkObject(options: {
  objectBytes: Uint8Array;
  pluginId: string;
  methodIds?: string[];
}): {
  symbolPrefix: string;
  methodSymbols: Record<string, string>;
  renamedSymbols: string[];
  objectBytes: Uint8Array;
};

export function protectModuleArtifact(options: {
  manifest: PluginManifest;
  wasmBytes?: Uint8Array;
  wasmBase64?: string;
  artifactId?: string;
  recipientPublicKeyHex?: string;
  mnemonic?: string;
  publishTimestamp?: string;
  publishTimestampMs?: number;
  target?: string | DeploymentTarget;
  targetUrl?: string;
  capabilities?: string[];
  singleFileBundle?: boolean;
  bundleEntries?: Array<Record<string, unknown>>;
  guestLink?: GuestLinkArtifact | null;
}): Promise<ProtectedArtifact>;

export function createRecipientKeypairHex(): Promise<{
  publicKeyHex: string;
  privateKeyHex: string;
}>;

export function getFlatbuffersCppRuntimeHeaders(): Promise<
  Record<string, string>
>;

export function getInvokeCppSchemaHeaders(): Promise<Record<string, string>>;

/**
 * The C++ object-API header (C++17: scoped enums) for the SDS families a
 * module uses and every family they include, each generated once, in
 * dependency order, inside one anonymous namespace; byte-identical to the
 * modules repository's generateSdsHeaders. `families` is in dependency order.
 */
export function generateSdsCppHeaders(
  codes: string[],
  options?: { standardsRoot?: string },
): Promise<{ header: string; families: string[] }>;

export type {
  EmceptionCommandResult,
  SharedEmceptionFileContent,
  SharedEmceptionHandle,
  SharedEmceptionSession,
} from "./compiler/emception.js";

export {
  createIsolatedEmceptionSession,
  createSharedEmceptionSession,
  loadSharedEmception,
  withSharedEmception,
} from "./compiler/emception.js";

export type {
  CapabilityRuntimeSurface,
  HarnessInputFrame,
  HarnessInvokeScenario,
  HarnessRawScenario,
  ManifestHarnessPlan,
  ModuleHarness,
  ModuleHarnessRuntimeDescriptor,
  PublicationProtectionDemoAlignedType,
  PublicationProtectionDemoSummary,
  PluginInvokeProcessClient,
  PluginInvokeProcessLaunchPlan,
  WasmEdgeRunnerBuildPlan,
} from "./testing/index.js";

export {
  buildWasmEdgeEmscriptenPthreadRunner,
  buildWasmEdgeSpawnEnv,
  createPublicationProtectionDemoManifest,
  createPublicationProtectionDemoSummary,
  createModuleHarness,
  createPluginInvokeProcessClient,
  createWasmEdgeStreamProcessClient,
  describeCapabilityRuntimeSurface,
  generateManifestHarnessPlan,
  materializeHarnessScenario,
  resolveModuleHarnessLaunchPlan,
  resolveWasmEdgeRunnerBuildPlan,
  resolveWasmEdgeRunnerSourcePath,
  resolveWasmEdgePluginLaunchPlan,
  serializeHarnessPlan,
} from "./testing/index.js";

export type {
  AuthPolicy,
  DeploymentPlanIssue,
  DeploymentPlanValidationReport,
  DeploymentBindingModeName,
  InputBinding,
  InputBindingSourceKindName,
  ModuleDeploymentPlan,
  PublicationBinding,
  ResolvedProtocolInstallation,
  ScheduleBinding,
  ScheduleBindingKindName,
  ServiceBinding,
} from "./deployment/index.js";

export {
  DEPLOYMENT_PLAN_FORMAT_VERSION,
  DeploymentBindingMode,
  InputBindingSourceKind,
  ScheduleBindingKind,
  createDeploymentPlanBundleEntry,
  findDeploymentPlanEntry,
  normalizeDeploymentBindingModeName,
  normalizeDeploymentPlan,
  normalizeInputBindingSourceKindName,
  normalizeProtocolRoleName,
  normalizeProtocolTransportKindName,
  normalizeScheduleBindingKindName,
  readDeploymentPlanFromBundle,
  validateDeploymentPlan,
} from "./deployment/index.js";

// --- Standards ---

export interface StandardsEntry {
  schemaCode: string;
  schemaName: string;
  fileIdentifier: string | null;
  hash: string | null;
  version: string | null;
  files: string[];
  rootTypeName?: string | null;
  idl?: string;
  source?: string;
}

export function loadStandardsCatalog(options?: {
  standardsRoot?: string;
}): Promise<StandardsEntry[]>;
export function loadKnownTypeCatalog(options?: {
  standardsRoot?: string;
}): Promise<StandardsEntry[]>;
export function resolveStandardsTypeRef(
  typeRef: PayloadTypeRef,
  catalog?: StandardsEntry[],
): StandardsEntry | null;
export function validateManifestAgainstStandardsCatalog(
  manifest: PluginManifest,
  options?: { sourceName?: string; catalog?: StandardsEntry[]; standardsRoot?: string },
): Promise<{ catalog: StandardsEntry[]; issues: ComplianceIssue[] }>;

// --- Bundle ---

export const SDS_MBL_CONTAINER_NAME: string;
export const DEFAULT_HASH_ALGORITHM: string;
export const SDS_GUEST_LINK_OBJECT_ENTRY_ID: string;
export const SDS_GUEST_LINK_METADATA_ENTRY_ID: string;
export const SDS_GUEST_LINK_SECTION_NAME: string;
export const SDS_GUEST_LINK_MEDIA_TYPE: string;

export function createSingleFileBundle(options: {
  wasmBytes: Uint8Array;
  manifest: PluginManifest;
  authorization?: SignedEnvelope | unknown;
  transportEnvelope?: EncryptedEnvelope | null;
  deploymentPlan?: ModuleDeploymentPlan;
  entries?: Array<Record<string, unknown>>;
}): Promise<{ wasmBytes: Uint8Array }>;

export interface ParsedSingleFileBundle {
  wasmBytes: Uint8Array;
  protectedArtifactBytes: Uint8Array | null;
  publicationRecords: ExtractedPublicationRecordCollection | null;
  bundleBytes: Uint8Array;
  bundle: unknown;
  entries: Array<Record<string, unknown>>;
  manifest: PluginManifest | null;
  deploymentPlan: ModuleDeploymentPlan | null;
  customSections: Array<Record<string, unknown>>;
  canonicalWasmBytes: Uint8Array;
  canonicalModuleHash: Uint8Array;
  canonicalModuleHashHex: string;
}

export function parseSingleFileBundle(
  wasmBytes: Uint8Array,
): Promise<ParsedSingleFileBundle>;

export const NON_ESSENTIAL_WASM_CUSTOM_SECTION_NAMES: readonly string[];
export const NON_ESSENTIAL_WASM_CUSTOM_SECTION_PREFIXES: readonly string[];

export function isNonEssentialWasmCustomSectionName(name: string): boolean;

export interface StripNonEssentialWasmSectionsResult {
  wasmBytes: Uint8Array;
  removedSections: string[];
  removedBytes: number;
}

export function stripNonEssentialWasmSections(
  wasmBytes: Uint8Array | ArrayBuffer | ArrayBufferView,
  options?: Record<string, unknown>,
): StripNonEssentialWasmSectionsResult;

export function parseWasmModuleSections(
  bytes: Uint8Array,
): { id: number; payload: Uint8Array }[];

export function encodeUnsignedLeb128(value: number): Uint8Array;
export function decodeUnsignedLeb128(
  bytes: Uint8Array,
  offset?: number,
): { value: number; bytesRead: number };

// --- Host ---

export interface CronField {
  source: string;
  values: number[];
  hasWildcard: boolean;
}

export interface CronSchedule {
  expression: string;
  minute: CronField;
  hour: CronField;
  dayOfMonth: CronField;
  month: CronField;
  dayOfWeek: CronField;
}

export interface NodeHostContextStore {
  get(scope: string, key: string): Promise<unknown>;
  set(scope: string, key: string, value: unknown): Promise<void>;
  delete(scope: string, key: string): Promise<boolean>;
  listKeys(scope: string): Promise<string[]>;
  listScopes(): Promise<string[]>;
}

export interface NodeHostHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Uint8Array | ArrayBuffer | ArrayBufferView | string | null;
  responseType?: "bytes" | "text" | "json";
  timeoutMs?: number;
  signal?: unknown;
}

export interface NodeHostHttpResponse<TBody = unknown> {
  url: string;
  status: number;
  statusText: string;
  ok: boolean;
  headers: Record<string, string>;
  body: TBody;
}

/** One http.request_batch item: the answer, or the failure in its place (stack #2391). */
export type HttpBatchItem =
  | { url: string; status: number; headers: Record<string, string>; body: Uint8Array; retrievedMs: number }
  | { url: string; error: { code: string; message: string }; retrievedMs: number };

export interface NodeHostFilesystemEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
}

export interface NodeHostFilesystemStat {
  path: string;
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  ctimeMs: number;
  mtimeMs: number;
}

export interface NodeHostSocketResponse<TBody = Uint8Array | string> {
  host: string;
  port: number;
  localAddress: string | null;
  localPort: number | null;
  remoteAddress: string;
  remotePort: number;
  body: TBody;
}

export interface NodeHostTlsResponse<TBody = Uint8Array | string>
  extends NodeHostSocketResponse<TBody> {
  authorized: boolean;
  authorizationError: string | null;
}

export interface NodeHostWebSocketResponse<TBody = Uint8Array | string | unknown> {
  url: string;
  protocol: string;
  extensions: string;
  closeCode: number | null;
  closeReason: string;
  body: TBody | null;
}

export interface NodeHostMqttPublishResult {
  host: string;
  port: number;
  clientId: string;
  topic: string;
  payloadBytes: number;
}

export interface NodeHostMqttMessage<TBody = Uint8Array | string | unknown> {
  host: string;
  port: number;
  clientId: string;
  topic: string;
  body: TBody;
}

export interface HostcallBridge {
  moduleName: string;
  imports: Record<string, Record<string, (...args: number[]) => number>>;
  getLastEnvelope(): unknown;
  getLastResponseBytes(): Uint8Array;
  getLastResponseEnvelope(): unknown;
}

export interface BrowserFilesystemShim {
  filesystemRoot?: string;
  resolvePath(path?: string): string;
  readFile(
    path: string,
    options?: { encoding?: string | null },
  ): Promise<string | Uint8Array>;
  writeFile(
    path: string,
    value: Uint8Array | ArrayBuffer | ArrayBufferView | string,
    options?: { encoding?: string | null },
  ): Promise<{ path: string }>;
  appendFile(
    path: string,
    value: Uint8Array | ArrayBuffer | ArrayBufferView | string,
    options?: { encoding?: string | null },
  ): Promise<{ path: string }>;
  deleteFile(path: string): Promise<{ path: string }>;
  mkdir(
    path: string,
    options?: { recursive?: boolean },
  ): Promise<{ path: string }>;
  readdir(path?: string): Promise<NodeHostFilesystemEntry[]>;
  stat(path: string): Promise<NodeHostFilesystemStat>;
  rename(
    fromPath: string,
    toPath: string,
  ): Promise<{ from: string; to: string }>;
}

export interface BrowserEdgeShims {
  fetch?: (...args: any[]) => Promise<any>;
  WebSocket?: any;
  crypto?: any;
  performance?: {
    now(): number;
    timeOrigin: number;
  };
  network?: Record<string, (...args: any[]) => unknown> | null;
  ipfs?: Record<string, (...args: any[]) => unknown> | null;
  walletSign?: Record<string, (...args: any[]) => unknown> | null;
  protocolHandle?: Record<string, (...args: any[]) => unknown> | null;
  protocolDial?: Record<string, (...args: any[]) => unknown> | null;
  filesystem?: BrowserFilesystemShim;
  filesystemRoot?: string;
  capabilityAdapters?: Record<string, Record<string, (...args: any[]) => unknown>>;
}

/** An embedder's capability adapter: methods (sync or async) or plain values by operation method, or invoke(). */
export type HostServiceAdapter = Record<string, unknown>;

/** Handler-level storage values. The typed guest bridge carries binary records as Uint8Array. */
export interface StorageRecord {
  CID: string;
  Data: Uint8Array;
  RowID?: number | bigint;
  PeerID?: string;
  Timestamp?: number | bigint | string | Date;
  MaterializedAt?: number | bigint | string | Date;
  SourceTags?: { ProviderID?: string; SourceName?: string; BatchID?: string; ProducerPeerID?: string; License?: string };
}
/** The aligned HostOps.Provenance fields and the original ordered attribute list. */
export interface StorageProvenance {
  source: string;
  record: {
    SOURCE_URL: string | null;
    HTTP_STATUS: number;
    ETAG: string | null;
    LAST_MODIFIED: string | null;
    CONTENT_TYPE: string | null;
    RETRIEVED_MS: bigint;
    PARSER: string | null;
    PARSER_VERSION: string | null;
    SOURCE_SHA256: string | null;
    NORMALIZED_SHA256: string | null;
    NORMALIZED_COUNT: bigint;
    FROM_CACHE: boolean;
  } | null;
  attributes: readonly { NAME: string | null; VALUE: string | null }[];
}
export type StorageSqlValue<Integer extends bigint | number | string = bigint> =
  | { t: "null"; v?: null }
  | { t: "bool"; v: boolean }
  | { t: "i64"; v: Integer }
  | { t: "f64"; v: number }
  | { t: "str"; v: string }
  | { t: "bytes"; v: Uint8Array };
export interface StorageSqlRequest {
  sql: string;
  params?: readonly StorageSqlValue<number | string>[];
  deliver?: "ref";
}
/** SQL projection order, with rows * columns.length tagged values in row-major order. */
export interface StorageSqlRows {
  kind: "rows";
  rows: number;
  columns: readonly string[];
  cells: readonly StorageSqlValue[];
}
export interface StoragePage {
  rows: number;
  columns: number;
  stream: Uint8Array;
}
export type StorageStream = StoragePage | {
  rows: number;
  columns: number;
  ref: { token: number | bigint; size: number | bigint; frames?: number; fnv1a64: string };
};

/** Corresponds to the adapter inputs and replies in host/typedDispatch.js. */
export interface StorageOperations {
  write: [{ schema: string; data: Uint8Array }, { cid: string }];
  query: [
    { schema: string; day?: string; entity_id?: string; norad_cat_id?: number; limit?: number },
    readonly StorageRecord[] | { records: readonly StorageRecord[] },
  ];
  delete: [{ schema: string; cid: string }, void | boolean];
  expire: [
    { schema: string; provider_id?: string; source_name?: string; before_ms?: number; batch?: number; max_deletes?: number },
    { deleted: number | bigint; missing: number | bigint; capped: boolean },
  ];
  ingest_with_source: [
    {
      schema: string; records: Uint8Array;
      provider_id?: string; source_name?: string; batch_id?: string; source_url?: string;
      content_key_id?: string; source_peer?: string; license?: string; license_url?: string;
      citation?: string; share_alike?: boolean; reconcile?: "duplicates" | "none" | "current";
      archive?: { source: string; name: string; raw: Uint8Array };
      provenance?: StorageProvenance;
    },
    {
      inserted: number | bigint; schema?: string; batch_id?: string; archived?: string;
      reconciled_duplicates?: number | bigint; reconciled_old_batches?: number | bigint;
      provenance?: string; provenance_file?: string;
    },
  ];
  /** A bare SDS $QRP request. The returned stream includes its size-prefixed page header. */
  index_page: [{ request: Uint8Array }, StoragePage];
  flatsql_query_stream: [StorageSqlRequest, StorageStream];
  flatsql_epoch_stream: [
    { schema: string; source?: string; profile?: string; epoch: number; limit?: number; deliver?: "ref" },
    StorageStream,
  ];
  query_sandboxed: [
    StorageSqlRequest & { want?: "stream" | "rows" | "auto" },
    (StorageStream & { kind?: "stream" }) | StorageSqlRows,
  ];
  query_surface: [
    Record<string, never>,
    {
      tables: readonly {
        name: string; kind?: string; source?: string; records?: number | bigint;
        columns: readonly (string | { name: string; placeholder?: boolean })[];
      }[];
      caps?: { timeout_ms?: number; max_rows?: number; max_bytes?: number };
    },
  ];
  flatsql_cache_key: [
    StorageSqlRequest & { schema_name: string; schema_version?: string; format?: string; publish_event_key?: string; projection?: readonly string[] },
    { key: string },
  ];
}
export type StorageMethod = keyof StorageOperations;
export type StorageAdapter = {
  [K in StorageMethod]?: StorageOperations[K][1] |
    ((params: StorageOperations[K][0]) => StorageOperations[K][1] | Promise<StorageOperations[K][1]>);
} & { invoke?(method: StorageMethod, params: StorageOperations[StorageMethod][0]): unknown };

/** Methods are always present. Missing services and denied grants reject at call time. */
export type HostStorage = {
  readonly [K in StorageMethod]: (...args: K extends "query_surface"
    ? [params?: StorageOperations[K][0]] : [params: StorageOperations[K][0]]) => Promise<StorageOperations[K][1]>;
};

export type HostCapabilityAdapters = Record<string, HostServiceAdapter | StorageAdapter> & {
  storage?: StorageAdapter;
  storage_query?: StorageAdapter;
  storage_write?: StorageAdapter;
  storage_ingest?: StorageAdapter;
};

export interface BrowserHostOptions {
  capabilities?: string[];
  edgeShims?: BrowserEdgeShims;
  contextStore?: Map<string, Map<string, unknown>>;
  wasmWallet?: unknown;
  fetch?: (...args: any[]) => Promise<any>;
  WebSocket?: any;
  crypto?: any;
  performance?: {
    now(): number;
    timeOrigin: number;
  };
  filesystem?: BrowserFilesystemShim;
  filesystemRoot?: string;
  network?: Record<string, (...args: any[]) => unknown> | null;
  ipfs?: Record<string, (...args: any[]) => unknown> | null;
  walletSign?: Record<string, (...args: any[]) => unknown> | null;
  protocolHandle?: Record<string, (...args: any[]) => unknown> | null;
  protocolDial?: Record<string, (...args: any[]) => unknown> | null;
  /** The Go node's capability handlers (secrets, storage, p2p, node), bytes as Uint8Array. */
  secrets?: HostServiceAdapter | null;
  /** One storage service, or use capabilityAdapters.storage, or separate storage_query, storage_write and storage_ingest adapters. */
  storage?: StorageAdapter | null;
  p2p?: HostServiceAdapter | null;
  node?: HostServiceAdapter | null;
  capabilityAdapters?: HostCapabilityAdapters;
  /** The module's config, served by plugin.getConfig (default {}). */
  config?: Record<string, unknown>;
  /** http.request_batch: requests in flight at once (default 8). */
  httpBatchConcurrency?: number;
}

export interface NodeHostOptions {
  manifest?: PluginManifest;
  grantedCapabilities?: string[];
  capabilities?: string[];
  filesystemRoot?: string;
  fsRoot?: string;
  allowedHttpOrigins?: string[];
  allowedWebSocketOrigins?: string[];
  allowedCommands?: string[];
  allowedMqttHosts?: string[];
  allowedMqttPorts?: number[];
  allowedTcpHosts?: string[];
  allowedTcpPorts?: number[];
  allowedUdpHosts?: string[];
  allowedUdpPorts?: number[];
  allowedTlsHosts?: string[];
  allowedTlsPorts?: number[];
  contextFilePath?: string;
  contextStore?: NodeHostContextStore;
  fetch?: (...args: any[]) => Promise<any>;
  WebSocket?: any;
  filesystem?: {
    resolvePath(path: string): string;
    readFile(
      path: string,
      options?: { encoding?: string | null },
    ): Promise<string | Uint8Array>;
    writeFile(
      path: string,
      value: Uint8Array | ArrayBuffer | ArrayBufferView | string,
      options?: { encoding?: string | null },
    ): Promise<{ path: string }>;
    appendFile(
      path: string,
      value: Uint8Array | ArrayBuffer | ArrayBufferView | string,
      options?: { encoding?: string | null },
    ): Promise<{ path: string }>;
    deleteFile(path: string): Promise<{ path: string }>;
    mkdir(
      path: string,
      options?: { recursive?: boolean },
    ): Promise<{ path: string }>;
    readdir(path?: string): Promise<NodeHostFilesystemEntry[]>;
    stat(path: string): Promise<NodeHostFilesystemStat>;
    rename(
      fromPath: string,
      toPath: string,
    ): Promise<{ from: string; to: string }>;
  } | null;
  network?: Record<string, (...args: any[]) => unknown> | null;
  ipfs?: Record<string, (...args: any[]) => unknown> | null;
  walletSign?: Record<string, (...args: any[]) => unknown> | null;
  protocolHandle?: Record<string, (...args: any[]) => unknown> | null;
  protocolDial?: Record<string, (...args: any[]) => unknown> | null;
  /** The Go node's capability handlers (secrets, storage, p2p, node), bytes as Uint8Array. */
  secrets?: HostServiceAdapter | null;
  /** One storage service, or use capabilityAdapters.storage, or separate storage_query, storage_write and storage_ingest adapters. */
  storage?: StorageAdapter | null;
  p2p?: HostServiceAdapter | null;
  node?: HostServiceAdapter | null;
  capabilityAdapters?: HostCapabilityAdapters;
  /** The module's config, served by plugin.getConfig (default {}). */
  config?: Record<string, unknown>;
  /** http.request_batch: requests in flight at once (default 8). */
  httpBatchConcurrency?: number;
}

export class HostCapabilityError extends Error {
  code: string;
  capability: string | null;
  operation: string | null;
}

export class HostFilesystemScopeError extends Error {
  code: string;
  requestedPath: string | null;
  filesystemRoot: string | null;
}

export class BrowserFilesystemScopeError extends Error {
  code: string;
  requestedPath: string | null;
  filesystemRoot: string | null;
}

export class NodeHost {
  readonly storage: HostStorage;
  runtimeTarget: string;
  filesystemRoot: string;
  allowedHttpOrigins: Set<string> | null;
  allowedWebSocketOrigins: Set<string> | null;
  allowedCommands: Set<string> | null;
  allowedMqttHosts: Set<string> | null;
  allowedMqttPorts: Set<number> | null;
  allowedTcpHosts: Set<string> | null;
  allowedTcpPorts: Set<number> | null;
  allowedUdpHosts: Set<string> | null;
  allowedUdpPorts: Set<number> | null;
  allowedTlsHosts: Set<string> | null;
  allowedTlsPorts: Set<number> | null;
  WebSocket: any;
  clock: {
    now(): number;
    monotonicNow(): number;
    nowIso(): string;
  };
  random: {
    bytes(length: number): Uint8Array;
  };
  timers: {
    delay(ms: number, options?: { signal?: unknown }): Promise<void>;
    setTimeout(callback: (...args: any[]) => void, ms: number, ...args: any[]): unknown;
    clearTimeout(handle: unknown): void;
    setInterval(callback: (...args: any[]) => void, ms: number, ...args: any[]): unknown;
    clearInterval(handle: unknown): void;
  };
  schedule: {
    parse(expression: string): CronSchedule;
    matches(expression: string | CronSchedule, date?: Date | number | string): boolean;
    next(expression: string | CronSchedule, from?: Date | number | string): Date;
  };
  http: {
    request<TBody = unknown>(
      options: NodeHostHttpRequest,
    ): Promise<NodeHostHttpResponse<TBody>>;
    /** At most httpBatchConcurrency requests in flight, started and answered in request order. */
    requestBatch(params: { requests: NodeHostHttpRequest[] }): Promise<HttpBatchItem[]>;
  };
  websocket: {
    exchange<TBody = unknown>(options: {
      url: string;
      protocols?: string | string[];
      message?: Uint8Array | ArrayBuffer | ArrayBufferView | string | null;
      responseType?: "bytes" | "utf8" | "json";
      timeoutMs?: number;
      expectResponse?: boolean;
      WebSocketImpl?: any;
    }): Promise<NodeHostWebSocketResponse<TBody>>;
  };
  mqtt: {
    publish(options: {
      host: string;
      port: number;
      clientId?: string;
      topic: string;
      payload?: Uint8Array | ArrayBuffer | ArrayBufferView | string | null;
      username?: string;
      password?: string;
      keepAliveSeconds?: number;
      timeoutMs?: number;
    }): Promise<NodeHostMqttPublishResult>;
    subscribeOnce<TBody = unknown>(options: {
      host: string;
      port: number;
      clientId?: string;
      topic: string;
      username?: string;
      password?: string;
      keepAliveSeconds?: number;
      timeoutMs?: number;
      responseType?: "bytes" | "utf8" | "json";
      packetId?: number;
    }): Promise<NodeHostMqttMessage<TBody>>;
  };
  filesystem: {
    resolvePath(path: string): string;
    readFile(
      path: string,
      options?: { encoding?: string | null },
    ): Promise<string | Uint8Array>;
    writeFile(
      path: string,
      value: Uint8Array | ArrayBuffer | ArrayBufferView | string,
      options?: { encoding?: string | null },
    ): Promise<{ path: string }>;
    appendFile(
      path: string,
      value: Uint8Array | ArrayBuffer | ArrayBufferView | string,
      options?: { encoding?: string | null },
    ): Promise<{ path: string }>;
    deleteFile(path: string): Promise<{ path: string }>;
    mkdir(
      path: string,
      options?: { recursive?: boolean },
    ): Promise<{ path: string }>;
    readdir(path?: string): Promise<NodeHostFilesystemEntry[]>;
    stat(path: string): Promise<NodeHostFilesystemStat>;
    rename(
      fromPath: string,
      toPath: string,
    ): Promise<{ from: string; to: string }>;
  };
  tcp: {
    request(options: {
      host: string;
      port: number;
      data?: Uint8Array | ArrayBuffer | ArrayBufferView | string | null;
      timeoutMs?: number;
      responseEncoding?: "utf8" | "bytes";
    }): Promise<NodeHostSocketResponse<string | Uint8Array>>;
  };
  udp: {
    request(options: {
      host: string;
      port: number;
      data: Uint8Array | ArrayBuffer | ArrayBufferView | string;
      timeoutMs?: number;
      responseEncoding?: "utf8" | "bytes";
      bindAddress?: string;
      bindPort?: number;
      type?: "udp4" | "udp6";
      expectResponse?: boolean;
    }): Promise<NodeHostSocketResponse<string | Uint8Array>>;
  };
  tls: {
    request(options: {
      host: string;
      port: number;
      data?: Uint8Array | ArrayBuffer | ArrayBufferView | string | null;
      timeoutMs?: number;
      responseEncoding?: "utf8" | "bytes";
      ca?:
        | string
        | Uint8Array
        | ArrayBuffer
        | ArrayBufferView
        | Array<string | Uint8Array | ArrayBuffer | ArrayBufferView>;
      cert?: string | Uint8Array | ArrayBuffer | ArrayBufferView;
      key?: string | Uint8Array | ArrayBuffer | ArrayBufferView;
      rejectUnauthorized?: boolean;
      servername?: string;
    }): Promise<NodeHostTlsResponse<string | Uint8Array>>;
  };
  exec: {
    execFile(options: {
      file: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      input?: Uint8Array | ArrayBuffer | ArrayBufferView | string | null;
      timeoutMs?: number;
      encoding?: "utf8" | "bytes";
    }): Promise<{
      exitCode: number | null;
      signal: string | null;
      stdout: string | Uint8Array;
      stderr: string | Uint8Array;
    }>;
  };
  context: {
    get(scope: string, key: string): Promise<unknown>;
    set(scope: string, key: string, value: unknown): Promise<void>;
    delete(scope: string, key: string): Promise<boolean>;
    listKeys(scope?: string): Promise<string[]>;
    listScopes(): Promise<string[]>;
  };
  crypto: {
    sha256(
      value: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
    ): Promise<Uint8Array>;
    sha512(
      value: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
    ): Promise<Uint8Array>;
    hkdf(options: {
      ikm: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      salt: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      info?: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      length: number;
    }): Promise<Uint8Array>;
    aesGcmEncrypt(options: {
      key: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      plaintext: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      iv: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      aad?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null;
    }): Promise<{ ciphertext: Uint8Array; tag: Uint8Array }>;
    aesGcmDecrypt(options: {
      key: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      ciphertext: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      tag: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      iv: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      aad?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null;
    }): Promise<Uint8Array>;
    generateX25519Keypair(): Promise<X25519Keypair>;
    x25519PublicKey(
      privateKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
    ): Promise<Uint8Array>;
    x25519SharedSecret(
      privateKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      publicKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
    ): Promise<Uint8Array>;
    encryptForRecipient(options: {
      plaintext: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      /** 1216-byte hybrid X25519+ML-KEM-768 public key. */
      recipientPublicKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      context?: string;
    }): Promise<EncryptedEnvelope>;
    decryptFromEnvelope(options: {
      envelope: EncryptedEnvelope;
      recipientPrivateKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
    }): Promise<Uint8Array>;
    secp256k1: {
      publicKeyFromPrivate(
        privateKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<Uint8Array>;
      signDigest(
        digest: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        privateKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<Uint8Array>;
      verifyDigest(
        digest: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        signature: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        publicKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<boolean>;
    };
    ed25519: {
      publicKeyFromSeed(
        seed: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<Uint8Array>;
      sign(
        message: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        seed: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<Uint8Array>;
      verify(
        message: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        signature: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        publicKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<boolean>;
    };
  };
  constructor(options?: NodeHostOptions);
  listCapabilities(): string[];
  listSupportedCapabilities(): string[];
  listOperations(): string[];
  hasCapability(capability: string): boolean;
  assertCapability(capability: string, operation?: string | null): string;
  plugin: { getConfig(): Record<string, unknown> };
  node: { peerId(): unknown; publicKey(): unknown };
  serveAdapterOperation(operation: string, params?: Record<string, any>): unknown;
  invoke(operation: string, params?: Record<string, any>): Promise<any>;
}

export class BrowserHost {
  readonly storage: HostStorage;
  runtimeTarget: string;
  filesystemRoot: string;
  clock: {
    now(): number;
    monotonicNow(): number;
    nowIso(): string;
  };
  random: {
    bytes(length: number): Uint8Array;
  };
  timers: {
    delay(ms: number): Promise<void>;
  };
  schedule: {
    parse(expression: string): CronSchedule;
    matches(expression: string | CronSchedule, date?: Date | number | string): boolean;
    next(expression: string | CronSchedule, from?: Date | number | string): Date;
  };
  http: {
    request<TBody = unknown>(options: NodeHostHttpRequest): Promise<NodeHostHttpResponse<TBody>>;
    /** At most httpBatchConcurrency requests in flight, started and answered in request order. */
    requestBatch(params: { requests: NodeHostHttpRequest[] }): Promise<HttpBatchItem[]>;
  };
  websocket: {
    exchange<TBody = unknown>(options: {
      url: string;
      protocols?: string | string[];
      message?: Uint8Array | ArrayBuffer | ArrayBufferView | string | null;
      responseType?: "bytes" | "utf8" | "json";
      timeoutMs?: number;
      expectResponse?: boolean;
    }): Promise<NodeHostWebSocketResponse<TBody>>;
  };
  context: {
    get(scope: string, key: string): unknown;
    set(scope: string, key: string, value: unknown): void;
    delete(scope: string, key: string): void;
    listKeys(scope: string): string[];
    listScopes(): string[];
  };
  crypto: {
    sha256(data: Uint8Array | ArrayBuffer | ArrayBufferView | string): Promise<Uint8Array>;
    sha512(data: Uint8Array | ArrayBuffer | ArrayBufferView | string): Promise<Uint8Array>;
    hkdf(options: {
      ikm: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      salt: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      info?: Uint8Array | ArrayBuffer | ArrayBufferView | number[];
      length: number;
    }): Promise<Uint8Array>;
    aesGcmEncrypt(options: {
      key: Uint8Array | ArrayBuffer | ArrayBufferView;
      plaintext: Uint8Array | ArrayBuffer | ArrayBufferView;
      iv?: Uint8Array | ArrayBuffer | ArrayBufferView;
      aad?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null;
    }): Promise<{
      ciphertext: Uint8Array;
      tag: Uint8Array;
      iv: Uint8Array | ArrayBuffer | ArrayBufferView;
    }>;
    aesGcmDecrypt(options: {
      key: Uint8Array | ArrayBuffer | ArrayBufferView;
      ciphertext: Uint8Array | ArrayBuffer | ArrayBufferView;
      tag: Uint8Array | ArrayBuffer | ArrayBufferView;
      iv: Uint8Array | ArrayBuffer | ArrayBufferView;
      aad?: Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null;
    }): Promise<Uint8Array>;
    generateX25519Keypair(): Promise<X25519Keypair>;
    x25519PublicKey(
      privateKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
    ): Promise<Uint8Array>;
    x25519SharedSecret(
      privateKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      publicKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
    ): Promise<Uint8Array>;
    ed25519: {
      publicKeyFromSeed(
        seed: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<Uint8Array>;
      sign(
        message: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        seed: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<Uint8Array>;
      verify(
        message: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        signature: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
        publicKey: Uint8Array | ArrayBuffer | ArrayBufferView | number[],
      ): Promise<boolean>;
    };
  };
  filesystem: BrowserFilesystemShim;
  constructor(options?: BrowserHostOptions);
  listCapabilities(): string[];
  listSupportedCapabilities(): string[];
  listOperations(): string[];
  hasCapability(capability: string): boolean;
  assertCapability(capability: string, operation?: string | null): void;
  plugin: { getConfig(): Record<string, unknown> };
  node: { peerId(): unknown; publicKey(): unknown };
  serveAdapterOperation(operation: string, params?: Record<string, any>): unknown;
}

export const NodeHostSupportedCapabilities: readonly string[];
export const NodeHostSupportedOperations: readonly string[];
export const BrowserHostSupportedCapabilities: readonly string[];
export const BrowserHostSupportedOperations: readonly string[];
export const DEFAULT_HOSTCALL_IMPORT_MODULE: string;
export const HOSTCALL_STATUS_OK: number;
export const HOSTCALL_STATUS_ERROR: number;
export const NodeHostSyncHostcallOperations: readonly string[];

export function createNodeHost(options?: NodeHostOptions): NodeHost;
export function createBrowserHost(options?: BrowserHostOptions): BrowserHost;
export function createMemoryFilesystemEdgeShim(options?: {
  filesystemRoot?: string;
}): BrowserFilesystemShim;
export function createBrowserEdgeShims(options?: {
  fetch?: (...args: any[]) => Promise<any>;
  WebSocket?: any;
  crypto?: any;
  performance?: {
    now(): number;
    timeOrigin: number;
  };
  filesystem?: BrowserFilesystemShim;
  filesystemRoot?: string;
}): BrowserEdgeShims;
export function parseCronExpression(expression: string): CronSchedule;
export function matchesCronExpression(
  expression: string | CronSchedule,
  date?: Date | number | string,
): boolean;
export function nextCronOccurrence(
  expression: string | CronSchedule,
  from?: Date | number | string,
): Date;
export function dispatchNodeHostSyncOperation(
  host: NodeHost,
  operation: string,
  params?: unknown,
): unknown;
export function createNodeHostSyncDispatcher(
  host: NodeHost,
): (operation: string, params?: unknown) => unknown;
export function createHostcallBridge(options: {
  dispatch: (operation: string, params?: unknown) => unknown;
  getMemory: () => { buffer: ArrayBuffer | SharedArrayBuffer };
  moduleName?: string;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
}): HostcallBridge;
export function createNodeHostSyncHostcallBridge(options: {
  host: NodeHost;
  getMemory: () => { buffer: ArrayBuffer | SharedArrayBuffer };
  moduleName?: string;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
}): HostcallBridge;
export class WasiExitError extends Error {
  code: number;
  stderr?: string;
}
export interface CommandErrorSummary {
  name: "PluginInvokeError";
  message: string;
  exitCode: number;
  statusCode: number;
  errorCode: string | null;
  errorMessage: string | null;
}
export class PluginInvokeError extends Error {
  constructor(options: { exitCode: number; response: DecodedPluginInvokeResponseEnvelope });
  name: "PluginInvokeError";
  exitCode: number;
  statusCode: number;
  errorCode: string | null;
  errorMessage: string | null;
  response: DecodedPluginInvokeResponseEnvelope;
  toJSON(): CommandErrorSummary;
}
export function invokeErrorFromCommandRun(
  exitCode: number | null,
  stdout: Uint8Array | ArrayBufferView | ArrayBuffer,
): PluginInvokeError | null;
export interface BrowserWasiShim {
  imports: Record<string, Record<string, (...args: number[]) => number>>;
  setMemory(mem: { buffer: ArrayBuffer | SharedArrayBuffer }): void;
  getMemory(): { buffer: ArrayBuffer | SharedArrayBuffer } | null;
  flushOutput(): void;
  stdout: Uint8Array;
  stderr: Uint8Array;
}
export function createBrowserWasiShim(options?: {
  args?: string[];
  env?: Record<string, string>;
  stdinBytes?: Uint8Array | ArrayBuffer | ArrayBufferView;
  logOutput?: boolean;
  performance?: {
    now(): number;
    timeOrigin: number;
  };
}): BrowserWasiShim;
export interface BrowserModuleHarness {
  /** Pool workers requested and armed; excludes the calling thread. Null for non-threaded artifacts.
   * Command calls report the most recent invocation, including after its pool is terminated.
   * Node starts workers on demand; requested is null without an explicit pool size.
   */
  readonly wasiThreadPoolReport: Readonly<{ requested: number | null; armed: number }> | null;
  runtime: {
    kind: "browser";
    profile: string;
    surface: string;
  };
  instance: WebAssembly.Instance;
  module: WebAssembly.Module;
  host: BrowserHost;
  bridge: HostcallBridge | null;
  wasi: BrowserWasiShim;
  callHost(operation: string, params?: Record<string, any>): Promise<unknown>;
  invokeRaw(
    requestBytes: Uint8Array | ArrayBuffer | ArrayBufferView,
  ): Promise<Uint8Array>;
  invokeDirect(request: {
    methodId?: string | null;
    /**
     * Browser direct invoke requires this to be a full view of the active
     * SharedArrayBuffer-backed module memory; foreign arenas and
     * payload-bearing frames are rejected.
     */
    externalArena?: Uint8Array | ArrayBuffer | ArrayBufferView;
    inputs?: HarnessInputFrame[];
  }): Promise<{
    statusCode: number;
    errorCode?: string | null;
    errorMessage?: string | null;
    outputs: HarnessInputFrame[];
  }>;
  invoke(request: {
    methodId?: string | null;
    /**
     * Browser direct invoke requires this to be a full view of the active
     * SharedArrayBuffer-backed module memory; foreign arenas and
     * payload-bearing frames are rejected.
     */
    externalArena?: Uint8Array | ArrayBuffer | ArrayBufferView;
    inputs?: HarnessInputFrame[];
  }): Promise<{
    statusCode: number;
    errorCode?: string | null;
    errorMessage?: string | null;
    outputs: HarnessInputFrame[];
  }>;
  readManifest(): Uint8Array | null;
  destroy(): void;
}
export function detectArtifactProfile(wasmModule: WebAssembly.Module): string;
export function createBrowserModuleHarness(options?: {
  wasmSource: Uint8Array | ArrayBuffer | string | Response | WebAssembly.Module | unknown;
  // `true` uses env/global-configured trust; an object sets it explicitly;
  // `false` disables verification. Ignored for a precompiled WebAssembly.Module
  // (unverifiable — pass bytes/URL/Response when verification is required).
  verifySignature?: boolean | { trustedPublicKeys?: string[]; requireSignature?: boolean };
  host?: BrowserHost | RuntimeHost | Record<string, unknown>;
  hostOptions?: BrowserHostOptions;
  args?: string[];
  env?: Record<string, string>;
  manifest?: PluginManifest | Record<string, unknown>;
  surface?: "direct" | "command";
  performance?: {
    now(): number;
    timeOrigin: number;
  };
  wasmMemory?: WebAssembly.Memory;
  memory?: WebAssembly.Memory;
  sharedMemory?: boolean;
  allowRawInvoke?: boolean;
  initialMemoryBytes?: number;
  maximumMemoryBytes?: number;
  // Upper bound on guest wasi-threads spawns; sizes the browser warm worker
  // pool (defaults to hardware concurrency). No effect on a non-threaded guest.
  maxThreads?: number;
  // How long a guest spawn that finds every pooled thread busy waits for one to
  // finish before pthread_create fails (createWasiThreadSpawn spawnWaitMs).
  wasiThreadSpawnWaitMs?: number;
  // Explicit wasi-threads pool size (createWasiThreadSpawn poolSize).
  wasiThreadPoolSize?: number;
  /** Positive finite browser pool arming deadline in milliseconds. Default 1500. */
  wasiThreadProbeTimeoutMs?: number;
  // Request-isolated BroadcastChannel descriptor a nested pthread hostcall
  // dispatches over; supplied by createWorkerModuleHarness for the in-worker
  // harness instance, not something a top-level caller usually sets by hand.
  threadHostcallChannel?: {
    channelName: string;
    token: string;
    maxResponseBytes?: number;
    timeoutMs?: number;
  };
  // Explicit successful cross-origin-isolation negotiation for wasi-threads
  // guests; defaults to true. See docs/browser-wasmedge-isomorphic.md's
  // cross-origin-isolation section for when this is required.
  enableBrowserWasiThreads?: boolean;
  // Capacity of the module-memory arena a direct-invoke request is written
  // into (bytes). Defaults to 64 KiB.
  directInvokeRequestArenaBytes?: number;
  logOutput?: boolean;
  hostcallDispatch?: (operation: string, params: unknown) => unknown;
}): Promise<BrowserModuleHarness>;

// --- Async in-WASM host bridge (WS6.1): worker harness + SAB channel ---
export interface WorkerModuleHarness {
  runtime: { kind: "worker"; inner?: unknown };
  host: unknown;
  buffer: SharedArrayBuffer;
  exports: string[];
  callExport(name: string, ...args: unknown[]): Promise<unknown>;
  invoke(request: unknown): Promise<unknown>;
  invokeRaw(requestBytes: Uint8Array): Promise<unknown>;
  readMemory(ptr: number, length: number): Promise<Uint8Array>;
  readManifest(): Promise<Uint8Array | null>;
  destroy(): Promise<void>;
}
export function createWorkerModuleHarness(options: {
  // A precompiled WebAssembly.Module is preferred: it skips a redundant
  // compile and is structured-cloned to the worker directly (no plaintext
  // bytes cross the postMessage boundary at all). Uint8Array/ArrayBuffer is
  // compiled once on the controlling thread before the worker is spawned.
  wasmSource: WebAssembly.Module | Uint8Array | ArrayBuffer;
  host?: unknown;
  hostOptions?: BrowserHostOptions;
  dispatchHost?: (operation: string, params: unknown) => Promise<unknown>;
  maxHostcallResponseBytes?: number;
  hostcallTimeoutMs?: number;
  workerUrl?: URL | string;
  harnessOptions?: Record<string, unknown>;
}): Promise<WorkerModuleHarness>;
export function createSabHostcallBuffer(options?: {
  maxResponseBytes?: number;
}): SharedArrayBuffer;
export type SabHostcallRequest =
  | { operation: string; params?: unknown; typed?: false }
  | { operation: string; params: Uint8Array; typed: true };
export function createSabHostcallClientDispatch(options: {
  buffer: SharedArrayBuffer;
  postRequest: (request: SabHostcallRequest & { params: unknown }) => void;
  timeoutMs?: number;
}): {
  (operation: string, params?: unknown): unknown;
  typedHostCall(operation: string, params: Uint8Array): Uint8Array;
};
export function createSabHostcallServer(options: {
  buffer: SharedArrayBuffer;
  dispatch: (operation: string, params: unknown) => Promise<unknown> | unknown;
}): { handleRequest(request: SabHostcallRequest): Promise<void> };

// --- FlatSQL partition store host I/O (T9; docs/isomorphic-pthreads.md) ---
export const DEFAULT_FLATSQL_IO_CHUNK_BYTES: number;
export const DEFAULT_FLATSQL_IO_SPIN_MICROS: number;
export const DEFAULT_SAB_IO_CLIENT_SPIN_MICROS: number;
export const DEFAULT_SAB_IO_DATA_BYTES: number;
export const DEFAULT_SAB_IO_MAX_INSTANCES: number;
export const DEFAULT_SAB_IO_SLOTS: number;
export const FLATSQL_IO_CREATE: number;
export const FLATSQL_IO_CREATE_PARENTS: number;
export const FLATSQL_IO_DELETE_ON_CLOSE: number;
export const FLATSQL_IO_ERR_ACCESS: number;
export const FLATSQL_IO_ERR_BADHANDLE: number;
export const FLATSQL_IO_ERR_BUSY: number;
export const FLATSQL_IO_ERR_GENERIC: number;
export const FLATSQL_IO_ERR_IO: number;
export const FLATSQL_IO_ERR_NOENT: number;
export const FLATSQL_IO_ERR_NOSPACE: number;
export const FLATSQL_IO_EXCL: number;
export const FLATSQL_IO_MAX_PATH_BYTES: number;
export const FLATSQL_IO_OK: number;
export const FLATSQL_IO_OPEN_DEFERRED: number;
export const FLATSQL_IO_PROBE: number;
export const FLATSQL_IO_READ: number;
export const FLATSQL_IO_SERVER_CREATE_FLAGS: number;
export const FLATSQL_IO_TRUNC: number;
export const FLATSQL_IO_UNLINK: number;
export const FLATSQL_IO_UNLINK_IF_UNUSED: number;
export const FLATSQL_IO_WRITE: number;
export const NODE_SYNC_FS_ANONYMOUS_INSTANCE: number;
export const SAB_IO_DATA_MEMORY: number;
export const SAB_IO_DATA_SLOT: number;
export const SAB_IO_DOORBELL_ATOMICS: number;
export const SAB_IO_DOORBELL_MESSAGE: number;
export const SAB_IO_H_CHANNEL_ID: number;
export const SAB_IO_H_CLAIM_HINT: number;
export const SAB_IO_H_DATA_BYTES: number;
export const SAB_IO_H_DOORBELL: number;
export const SAB_IO_H_DOORBELL_MODE: number;
export const SAB_IO_H_MAGIC: number;
export const SAB_IO_H_MAX_INSTANCES: number;
export const SAB_IO_H_SERVED: number;
export const SAB_IO_H_SERVER_EPOCH: number;
export const SAB_IO_H_SERVER_STATE: number;
export const SAB_IO_H_SLOT_BYTES: number;
export const SAB_IO_H_SLOT_COUNT: number;
export const SAB_IO_H_SLOT_RELEASES: number;
export const SAB_IO_H_VERSION: number;
export const SAB_IO_INSTANCE_ATTACHED: number;
export const SAB_IO_INSTANCE_NONE: number;
export const SAB_IO_INSTANCE_REVOKED: number;
export const SAB_IO_INSTANCE_REVOKING: number;
export const SAB_IO_MAGIC: number;
export const SAB_IO_NOTIFY_ATOMICS: number;
export const SAB_IO_NOTIFY_MESSAGE: number;
export const SAB_IO_OP_CLOSE: number;
export const SAB_IO_OP_OPEN: number;
export const SAB_IO_OP_READ: number;
export const SAB_IO_OP_SIZE: number;
export const SAB_IO_OP_SYNC: number;
export const SAB_IO_OP_TRUNCATE: number;
export const SAB_IO_OP_WRITE: number;
export const SAB_IO_SCRATCH_INSTANCE: number;
export const SAB_IO_SERVER_DEAD: number;
export const SAB_IO_SERVER_NOT_STARTED: number;
export const SAB_IO_SERVER_RUNNING: number;
export const SAB_IO_SERVER_STOPPED: number;
export const SAB_IO_SLOT_DONE: number;
export const SAB_IO_SLOT_FREE: number;
export const SAB_IO_SLOT_IDLE: number;
export const SAB_IO_SLOT_PENDING: number;
export const SAB_IO_SLOT_SERVICING: number;
export const SAB_IO_STATUS_DEAD: number;
export const SAB_IO_STATUS_REVOKED: number;
export const SAB_IO_S_DATA_MODE: number;
export const SAB_IO_S_DONE_SEQ: number;
export const SAB_IO_S_F64_OFFSET: number;
export const SAB_IO_S_F64_RESULT: number;
export const SAB_IO_S_FLAGS: number;
export const SAB_IO_S_HANDLE: number;
export const SAB_IO_S_INSTANCE: number;
export const SAB_IO_S_LEN: number;
export const SAB_IO_S_NOTIFY: number;
export const SAB_IO_S_OP: number;
export const SAB_IO_S_OWNER: number;
export const SAB_IO_S_PATH_LEN: number;
export const SAB_IO_S_PTR: number;
export const SAB_IO_S_SEQ: number;
export const SAB_IO_S_STATE: number;
export const SAB_IO_S_STATUS: number;
export const SAB_IO_VERSION: number;
export const SAB_IO_WAIT_SLICE_MS: number;
export const FLATSQL_IO_IMPORT_MODULE: string;
export const FLATSQL_IO_PROVIDER_DESCRIPTOR: string;
export const FLATSQL_IO_WORKER_FILENAME: string;
export const NODE_SYNC_FS_PROVIDER_DESCRIPTOR: string;
export const OPFS_SHARED_HANDLE_MODE: string;
export const FLATSQL_IO_FLAGS: Readonly<Record<string, number>>;
export const FLATSQL_IO_STATUS: Readonly<Record<string, number>>;
export const FLATSQL_IO_IMPORT_NAMES: readonly string[];
export const FLATSQL_IO_TRACE_OPS: Readonly<Record<string, number>>;

/** Synchronous provider behind the seven env.flatsql_io_* imports. */
export interface FlatsqlIoProvider {
  open(path: Uint8Array | string, flags: number): number;
  read(handle: number, ptr: number, len: number, offset: number): number;
  write(handle: number, ptr: number, len: number, offset: number): number;
  truncate(handle: number, size: number): number;
  sync(handle: number): number;
  size(handle: number): number;
  close(handle: number): number;
}
export interface FlatsqlIoSyncClient extends FlatsqlIoProvider {
  readonly instanceId: number;
  readonly requests: number;
  readInto(handle: number, view: Uint8Array, offset: number): number;
  writeFrom(handle: number, view: Uint8Array, offset: number): number;
  release(): void;
}
export interface FlatsqlIoAsyncClient {
  readonly instanceId: number;
  open(path: Uint8Array | string, flags: number): Promise<number>;
  read(handle: number, length: number, offset: number): Promise<Uint8Array | number>;
  write(handle: number, bytes: Uint8Array, offset: number): Promise<number>;
  truncate(handle: number, size: number): Promise<number>;
  sync(handle: number): Promise<number>;
  size(handle: number): Promise<number>;
  close(handle: number): Promise<number>;
  close$(): void;
}
export interface FlatsqlIoBackendFile {
  read(view: Uint8Array, options?: { at?: number }): number;
  write(view: Uint8Array, options?: { at?: number }): number;
  truncate(size: number): void;
  flush(): void;
  getSize(): number;
  close(): void;
}
export interface FlatsqlIoBackend {
  kind: string;
  init?(): Promise<Record<string, unknown>>;
  openFile(path: string, components: string[], flags: number): FlatsqlIoBackendFile | Promise<FlatsqlIoBackendFile>;
  exists(path: string, components: string[]): boolean | Promise<boolean>;
  remove(path: string, components: string[]): void | Promise<void>;
}
export interface FlatsqlIoMirrorOptions {
  buffer: SharedArrayBuffer;
  suffixes?: string[];
  write?: boolean;
}
export type FlatsqlIoExtraImport =
  | { provider: "flatsql-io"; instanceId?: number; channels: SharedArrayBuffer[]; mirror?: FlatsqlIoMirrorOptions; trace?: { buffer: SharedArrayBuffer } }
  | { provider: "flatsql-io-node"; root: string; table: SharedArrayBuffer; instanceId?: number; mirror?: FlatsqlIoMirrorOptions; trace?: { buffer: SharedArrayBuffer } }
  | { moduleUrl: string; exportName?: string; config?: unknown };

export class FlatsqlIoStatusError extends Error {
  constructor(status: number, message?: string);
  status: number;
}
export function flatsqlIoStatusForError(error: unknown, options?: { during?: "open" }): number;
export function flatsqlIoStatusOf(error: unknown, options?: { during?: "open" }): number;
export function splitFlatsqlIoPath(path: string): string[] | number;
export function decodeFlatsqlIoPath(bytes: Uint8Array): string | number;
export function hashFlatsqlIoPath(bytes: Uint8Array): number;

export function createSabIoChannelBuffer(options?: { slots?: number; dataBytes?: number; maxInstances?: number }): SharedArrayBuffer;
export function describeSabIoChannel(buffer: SharedArrayBuffer): Record<string, unknown>;
export function sabIoDoorbellChannelName(channelId: number): string;
export function sabIoCompletionChannelName(channelId: number): string;
export function createSabIoClient(options: { buffer: SharedArrayBuffer; instanceId?: number; getMemory?: () => WebAssembly.Memory | null; spinMicros?: number }): FlatsqlIoSyncClient;
export function createSabIoAsyncClient(options: { buffer: SharedArrayBuffer; instanceId?: number; forceMessages?: boolean }): FlatsqlIoAsyncClient;
export function sabIoInstanceState(buffer: SharedArrayBuffer, instanceId: number): number;
export function revokeSabIoInstance(buffer: SharedArrayBuffer, instanceId: number, options?: { pollMs?: number }): Promise<void>;
export function resetSabIoInstance(buffer: SharedArrayBuffer, instanceId: number): void;
export function failPendingSabIoRequests(buffer: SharedArrayBuffer, status?: number): number;
export function reclaimSabIoSlots(buffer: SharedArrayBuffer, instanceId: number): number;
export function completeSabIoSlot(layout: unknown, slot: unknown, status: number, f64Result?: number): void;

export function createSabIoMirrorBuffer(options?: { entries?: number; entryBytes?: number; maxPathBytes?: number }): SharedArrayBuffer;
export function sabIoMirrorEntryBytes(buffer: SharedArrayBuffer): number;
export function findSabIoMirrorEntry(buffer: SharedArrayBuffer, path: string | Uint8Array): number;
export function updateSabIoMirror(buffer: SharedArrayBuffer, path: string | Uint8Array, offset: number, bytes: Uint8Array, options?: { truncateTo?: number }): boolean;
export function clearSabIoMirror(buffer: SharedArrayBuffer, path: string | Uint8Array): void;
export function readSabIoMirror(buffer: SharedArrayBuffer, path: string | Uint8Array, dst: Uint8Array, offset: number): number;
export function readSabIoMirrorEntry(buffer: SharedArrayBuffer, index: number, dst: Uint8Array, offset: number): number;
export function createSabIoMirrorMatcher(suffixes?: string[]): (path: string) => boolean;

export function createFlatsqlIoImports(options: {
  getMemory: () => WebAssembly.Memory;
  provider: FlatsqlIoProvider | FlatsqlIoProvider[];
  mirror?: FlatsqlIoMirrorOptions;
  trace?: { buffer: SharedArrayBuffer };
}): { env: Record<string, (...args: number[]) => number> };
export function resolveFlatsqlIoDescriptor(descriptor: FlatsqlIoExtraImport, ctx: { getMemory: () => WebAssembly.Memory }): { imports: WebAssembly.Imports; close(): void };
export function resolveExtraImports(extraImports: Array<FlatsqlIoExtraImport | ((ctx: unknown) => unknown)>, ctx: { memory: WebAssembly.Memory; getMemory: () => WebAssembly.Memory; tid?: number | null; workerIndex?: number | null }): { fragments: WebAssembly.Imports[]; close(): void };
export function mergeImportFragments(imports: WebAssembly.Imports, fragments: WebAssembly.Imports[]): WebAssembly.Imports;
export function createFlatsqlIoTraceBuffer(capacity?: number): SharedArrayBuffer;
export function readFlatsqlIoTrace(buffer: SharedArrayBuffer): { recorded: number; capacity: number; samples: Array<{ op: number; micros: number }> };

export interface FlatsqlIoServer {
  readonly doorbellMode: number;
  readonly stats: Record<string, number | boolean>;
  start(): Promise<void>;
  stop(): Promise<void>;
  attachMemory(instanceId: number, memory: WebAssembly.Memory | SharedArrayBuffer): boolean;
  detachMemory(instanceId: number): void;
  preopen(paths: string[], flags?: number): Promise<number[]>;
  releasePreopen(paths: string[]): void;
  inventory(): { files: Array<{ path: string; refs: number; pins: number; opening: boolean; openStatus: number }>; handles: number };
}
export function createFlatsqlIoServer(options: {
  buffer: SharedArrayBuffer;
  backend: FlatsqlIoBackend;
  chunkBytes?: number;
  doorbell?: "auto" | "atomics" | "message";
  mirror?: { buffer: SharedArrayBuffer; match(path: string): boolean; write?: boolean };
  spinMicros?: number;
  onEvent?: (event: Record<string, unknown>) => void;
}): FlatsqlIoServer;
export function createFlatsqlIoMemoryBackend(options?: { maxBytes?: number }): FlatsqlIoBackend & {
  reset(): void;
  usage(): { files: number; allocatedBytes: number };
  list(): string[];
};
export function createOpfsIoBackend(options?: {
  rootDirectory?: string;
  handleMode?: "auto" | "shared" | "exclusive";
  openDelayMs?: (path: string) => number;
  root?: unknown;
  busyRetry?: { attempts: number; baseMs?: number };
}): FlatsqlIoBackend & { readonly sharedModes: boolean; readonly sharedViews: boolean | null; clear(): Promise<void> };
export function probeOpfsSharedHandleModes(root: unknown, name?: string): Promise<{ supported: boolean; detail: string }>;
export function probeOpfsSharedViews(root: unknown, name?: string): Promise<boolean>;

export class FlatsqlIoWorkerStartError extends Error {
  lockUnavailable?: boolean;
}
export interface FlatsqlIoWorkerController {
  readonly buffer: SharedArrayBuffer;
  readonly info: Record<string, unknown> | null;
  readonly dead: boolean;
  readonly restarts: number;
  readonly worker: unknown;
  attachMemory(instanceId: number, memory: WebAssembly.Memory | SharedArrayBuffer): Promise<boolean>;
  detachMemory(instanceId: number): void;
  revoke(instanceId: number): Promise<void>;
  preopen(paths: string[], flags?: number): Promise<number[]>;
  releasePreopen(paths: string[]): void;
  stats(): Promise<Record<string, unknown>>;
  reset(): Promise<void>;
  clear(): Promise<unknown>;
  stop(): Promise<void>;
  kill(): void;
}
export function createFlatsqlIoWorker(options?: {
  buffer?: SharedArrayBuffer;
  channel?: { slots?: number; dataBytes?: number; maxInstances?: number };
  backend?: "opfs" | "memory";
  role?: "writer" | "reader";
  chunkBytes?: number;
  doorbell?: "auto" | "atomics" | "message";
  mirror?: FlatsqlIoMirrorOptions;
  rootDirectory?: string;
  handleMode?: "auto" | "shared" | "exclusive";
  memoryMaxBytes?: number;
  openDelay?: { pattern: string; ms: number } | null;
  lock?: { name: string; ifAvailable?: boolean } | null;
  busyRetry?: { attempts: number; baseMs?: number } | null;
  workerUrl?: string | URL;
  workerType?: "module" | "classic";
  onError?: (error: unknown, info: { restarted: boolean; failedRequests: number }) => void;
  restart?: boolean;
}): Promise<FlatsqlIoWorkerController>;

export const FLATSQL_IO_CONFORMANCE_CASES: ReadonlyArray<{ name: string; run(io: unknown, dir: string): Promise<void> }>;
export function runFlatsqlIoConformance(io: unknown, options?: { prefix?: string; skip?: string[] }): Promise<{ passed: string[]; failed: Array<{ name: string; error: string }>; skipped: string[] }>;
export function conformanceAdapterForAsyncClient(client: FlatsqlIoAsyncClient): unknown;

export function probeWorkerCapabilities(): Promise<Record<string, unknown>>;
export function workerCapabilityProbeSource(): string;
export function probeBrowserCapabilities(options?: { timeoutMs?: number }): Promise<{
  page: Record<string, unknown>;
  worker: Record<string, unknown> | null;
  localStore: { supported: boolean; missing: string[]; doorbell: "atomics" | "message"; transfer: "direct" | "scratch" };
}>;
export function flatsqlLocalStoreGate(matrix: { page: Record<string, unknown>; worker: Record<string, unknown> | null }): {
  supported: boolean;
  missing: string[];
  doorbell: "atomics" | "message";
  transfer: "direct" | "scratch";
};

export function createNodeSyncFsIoTable(options?: { maxHandles?: number; maxPathBytes?: number; maxInstances?: number }): SharedArrayBuffer;
export function createNodeSyncFsIo(options: {
  root: string;
  table: SharedArrayBuffer;
  instanceId?: number;
  getMemory?: () => WebAssembly.Memory | null;
  interpose?: (op: string, fn: (...args: unknown[]) => unknown, args: unknown[]) => unknown;
}): FlatsqlIoProvider & {
  readInto(handle: number, view: Uint8Array, offset: number): number;
  writeFrom(handle: number, view: Uint8Array, offset: number): number;
  closeLocalFds(): void;
  liveHandles(): number;
  localFdCount(): number;
};
export function revokeNodeSyncFsIoInstance(table: SharedArrayBuffer, instanceId: number): void;
export function resetNodeSyncFsIoInstance(table: SharedArrayBuffer, instanceId: number): void;
export function resolveNodeFlatsqlIoDescriptors(entries: unknown[]): unknown[];

export interface WasiThreadSpawnReport {
  poolSize: number | null;
  armed: number;
  failedToArm: number;
  spawned: number;
  /** Spawns that found every pool thread busy and got one by waiting (spawnWaitMs). */
  waited: number;
  declined: number;
  declinedByReason: Record<string, number>;
  lastDeclineReason: string | null;
  active: number;
  idle?: number;
  /** Node: pool workers started (each its own OS thread). */
  workers?: number;
}
export function isWasiThreadsModule(wasmModule: WebAssembly.Module): boolean;
export function createWasiThreadSpawn(options: {
  wasmModule: WebAssembly.Module;
  memory: WebAssembly.Memory;
  requestedThreads?: number;
  poolSize?: number;
  extraImports?: FlatsqlIoExtraImport[];
  instanceId?: number;
  onGuestError?: (instanceId: number | null, tid: number | null, error: unknown) => void;
  onSpawnDeclined?: (event: { reason: string; poolSize: number | null; declined: number }) => void;
  probeTimeoutMs?: number;
  hostcallChannel?: unknown;
  processState?: unknown;
  requiresHostcalls?: boolean;
  enableBrowserThreads?: boolean;
  browserWorkerBaseUrl?: string | URL;
  browserWorkerUrl?: string | URL;
  browserWorkerType?: "module" | "classic";
  /**
   * How long a spawn that finds every pool thread busy waits for one to
   * finish before it is declined. Default 250; 0 never waits. A Node pool
   * with room to grow waits at most 2 ms, then starts another worker.
   */
  spawnWaitMs?: number;
}): Promise<{
  threadSpawn(startArg: number): number;
  activeThreadCount(): number;
  spawnCount(): number;
  distinctOsThreadCount(): number;
  spawnReport(): WasiThreadSpawnReport;
  terminateAll(): Promise<void>;
}>;

// --- Browser cron/timer driver (WS6.3) ---
export interface ModuleTimerRunRecord {
  timerId: string;
  methodId: string;
  trigger: "scheduled" | "manual";
  status: "running" | "ok" | "error" | "skipped";
  startedAt: number;
  finishedAt?: number;
  message?: string;
}
export interface ModuleTimerInfo {
  timerId: string;
  methodId: string;
  description: string;
  defaultIntervalMs: number;
  intervalMs: number;
  enabled: boolean;
  scheduled: boolean;
}
export interface ModuleTimerDriver {
  listTimers(): ModuleTimerInfo[];
  runHistory(timerId: string): ModuleTimerRunRecord[];
  start(): ModuleTimerInfo[];
  runNow(timerId: string): Promise<unknown>;
  stop(): void;
}
export function createModuleTimerDriver(options: {
  harness?: { invoke(request: unknown): Promise<unknown> };
  invoke?: (request: { methodId: string; inputs: unknown[] }) => Promise<unknown>;
  manifestBytes?: Uint8Array;
  manifest?: Record<string, unknown>;
  timers?: Array<Record<string, unknown>>;
  schedules?: Record<string, { enabled?: boolean; intervalMs?: number }>;
  minIntervalMs?: number;
  maxRunHistory?: number;
  setIntervalImpl?: (fn: () => void, ms: number) => unknown;
  clearIntervalImpl?: (handle: unknown) => void;
  now?: () => number;
  onRun?: (run: ModuleTimerRunRecord) => void;
}): ModuleTimerDriver;

// --- JS flow-runtime host (WS3.2 / Phase 3 routing ABI) ---
export type FlowFrameOwnership =
  | "host-owned"
  | "plugin-owned"
  | "transferred"
  | "unknown";
export type FlowFrameMutability =
  | "immutable"
  | "single-writer-mutable"
  | "append-only"
  | "unknown";

export interface FlowFrameData {
  portId: string;
  bytes: Uint8Array;
  typeRef: PayloadTypeRef | null;
  wireFormat: PayloadWireFormat;
  alignment: number;
  ownership: FlowFrameOwnership;
  mutability: FlowFrameMutability;
  frameId: bigint;
  arenaGeneration: number;
  streamId: number;
  sequence: number;
  endOfStream: boolean;
}

export interface FlowTriggerFrameOptions {
  portId?: string;
  bytes?: Uint8Array | ArrayBuffer;
  typeRef?: PayloadTypeRef | null;
  wireFormat?: PayloadWireFormat | 0 | 1;
  alignment?: number;
  ownership?:
    | Exclude<FlowFrameOwnership, "unknown">
    | "producer-owned"
    | "borrowed"
    | "shared"
    | 0
    | 1
    | 2;
  mutability?:
    | Exclude<FlowFrameMutability, "unknown">
    | "mutable"
    | 0
    | 1
    | 2;
  frameId?: bigint | number | string;
  traceToken?: bigint | number | string;
  streamId?: number;
  sequence?: number;
  endOfStream?: boolean;
}

export interface FlowOutputFrame extends FlowTriggerFrameOptions {
  bytes?: Uint8Array | ArrayBuffer;
}

export interface FlowNodeDispatchDescriptor {
  nodeIdPtr: number;
  nodeIndex: number;
  dependencyIdPtr: number;
  dependencyIndex: number;
  pluginIdPtr: number;
  methodIdPtr: number;
  dispatchModelPtr: number;
  entrypointPtr: number;
  manifestBytesSymbolPtr: number;
  manifestSizeSymbolPtr: number;
  initSymbolPtr: number;
  destroySymbolPtr: number;
  mallocSymbolPtr: number;
  freeSymbolPtr: number;
  streamInvokeSymbolPtr: number;
  nodeId: string;
  dependencyId: string;
  pluginId: string;
  methodId: string;
  dispatchModel: string;
}

export interface FlowDependencyDescriptor {
  dependencyIdPtr: number;
  pluginIdPtr: number;
  versionPtr: number;
  sha256Ptr: number;
  signaturePtr: number;
  signerPublicKeyPtr: number;
  entrypointPtr: number;
  manifestBytesSymbolPtr: number;
  manifestSizeSymbolPtr: number;
  initSymbolPtr: number;
  destroySymbolPtr: number;
  mallocSymbolPtr: number;
  freeSymbolPtr: number;
  streamInvokeSymbolPtr: number;
  wasmBytesPtr: number;
  wasmSize: number;
  manifestBytesPtr: number;
  manifestSize: number;
  dependencyId: string;
  pluginId: string;
  version: string;
  sha256: string | null;
  signature: string | null;
  signerPublicKey: string | null;
}

export interface FlowEdgeDescriptor {
  fromNode: number;
  fromPortPtr: number;
  toNode: number;
  toPortPtr: number;
  schemaNamePtr: number;
  fileIdentifierPtr: number;
  schemaVersionPtr: number;
  schemaHashPtr: number;
  schemaHashSize: number;
  rootTypeNamePtr: number;
  canonicalFallbackAvailable: number;
  alignedEligible: number;
  alignedLayoutFields: number;
  alignedByteLength: number;
  alignedFixedStringLength: number;
  alignedRequiredAlignment: number;
  /** OPAQUE byte route (SDS $PLG 1.0.13): no SDS identity, no aligned layout. */
  opaque: number;
  fromPort: string;
  toPort: string;
  schemaName: string;
  fileIdentifier: string;
  schemaVersion: string | null;
  schemaHash: Uint8Array;
  rootTypeName: string;
}

export interface FlowRoutingState {
  alignedSharedRoutes: bigint;
  alignedCopiedRoutes: bigint;
  canonicalRoutes: bigint;
  rejectedFrames: bigint;
}

export interface FlowNodeState {
  invocationCount: bigint;
  consumedFrames: bigint;
  queuedFrames: number;
  backlogRemaining: number;
  lastStatus: number;
  ready: boolean;
  yielded: boolean;
}

export interface FlowIngressState {
  /** Trigger fires accepted (one per fire, whatever its binding count). */
  totalReceived: bigint;
  totalDropped: bigint;
  /**
   * This trigger's frames still in node queues (one per binding) that no invocation has taken yet. A drained run
   * leaves 0; non-zero after a drain is residue no node could take (a required port still empty).
   */
  queuedFrames: number;
}

export interface FlowEngineBodyReference {
  token: bigint;
  generation: bigint;
  fnv1a64: bigint;
  enginePtr: number;
  size: number;
  frames: number;
  used: number;
  bytes: Uint8Array;
}

export interface FlowHandlerInvocation {
  nodeIndex: number;
  pluginId: string;
  methodId: string;
  dependencyId: string;
  nodeId: string;
  frames: FlowFrameData[];
}

export interface FlowHandlerResult {
  statusCode?: number;
  backlogRemaining?: number;
  yielded?: boolean;
  outputs?: FlowOutputFrame[];
  errorCode?: string | null;
  errorMessage?: string | null;
  error?: unknown;
}

export type FlowHandler = (
  invocation: FlowHandlerInvocation,
) => Promise<FlowHandlerResult | void> | FlowHandlerResult | void;
export type FlowHandlerMap = Record<string, FlowHandler>;

export interface FlowDrainOptions {
  maxIterations?: number;
  frameBudget?: number;
}

export interface FlowDrainResult {
  iterations: number;
  nodesInvoked: number;
  handlersSkipped: number;
}

export interface FlowRuntimeHost {
  instance: WebAssembly.Instance;
  memory: WebAssembly.Memory;
  nodeCount: number;
  /** Number of real route edges in the compiled graph. */
  edgeCount: number;
  /** Number of all type descriptor rows, including trigger-only identities. */
  typeDescriptorCount: number;
  triggerCount: number;
  dependencyCount: number;
  resetState(): void;
  readCString(ptr: number, maxLength?: number): string;
  getNodeDispatchDescriptor(index: number): FlowNodeDispatchDescriptor;
  getDependencyDescriptor(index: number): FlowDependencyDescriptor;
  getEdgeDescriptor(index: number): FlowEdgeDescriptor;
  getTypeDescriptor(index: number): FlowEdgeDescriptor | null;
  getRoutingState(): FlowRoutingState;
  getNodeState(index: number): FlowNodeState;
  getIngressState(index: number): FlowIngressState;
  resolveEngineBodyRef(
    token: bigint | number | string,
  ): FlowEngineBodyReference | null;
  enqueueTrigger(triggerIndex: number): void;
  enqueueTriggerFrame(
    triggerIndex: number,
    frame?: FlowTriggerFrameOptions,
  ): number;
  drain(
    handlers?: FlowHandlerMap,
    options?: FlowDrainOptions,
  ): Promise<FlowDrainResult>;
}

export interface FlowRuntimeHostOptions {
  wasmSource?: Uint8Array | ArrayBuffer;
  wasmBytes?: Uint8Array | ArrayBuffer;
  wasmModule?: WebAssembly.Module;
  args?: string[];
  env?: Record<string, string>;
  logOutput?: boolean;
  extraImports?: WebAssembly.Imports;
  legacyHostImportCompat?: boolean;
  engineLink?: {
    exports: WebAssembly.Exports & { memory: WebAssembly.Memory };
  } | null;
  /**
   * The runtime leg this host stands for. A composed flow DERIVES its
   * runtimeTargets from its parts, so a single-leg artifact exists and must be
   * refused by name on any other leg. Omit and a real browser is detected and
   * gated; pass `null` to opt out explicitly.
   */
  runtimeTarget?: string | null;
  /** Caller-side manifest; the artifact's embedded record wins on conflict. */
  manifest?: PluginManifest | Record<string, unknown>;
}

export declare class RuntimeTargetError extends Error {
  code: "runtime-target-out-of-scope";
  declaredTargets: string[];
  leg: string;
  declarationSource: "embedded" | "caller";
}

/**
 * Does a declared target set admit this leg? `wasi` is the portability
 * baseline and admits either leg, but only when `capabilities` carries nothing
 * that leg cannot serve.
 */
export function runtimeTargetSatisfies(
  targets: string[] | undefined,
  leg: string,
  capabilities?: Array<string | { capabilityId?: string; name?: string }>,
): boolean;

/** The artifact's own declared targets, read from its embedded `$PLG`. */
export function embeddedRuntimeTargets(wasmModule: WebAssembly.Module): string[];

/**
 * Which declaration refuses this leg, if either does. The artifact's embedded
 * record wins over a caller-supplied manifest.
 */
export function resolveRuntimeTargetRefusal(options: {
  wasmModule?: WebAssembly.Module;
  manifest?: PluginManifest | Record<string, unknown>;
  embeddedManifest?: PluginManifest | Record<string, unknown> | null;
  leg: string;
}): { targets: string[]; source: "embedded" | "caller" } | null;

/** Throws a RuntimeTargetError when the artifact does not target the browser. */
export function assertBrowserRuntimeTarget(
  wasmModule: WebAssembly.Module,
  manifest?: PluginManifest | Record<string, unknown>,
): void;

export const FLOW_INVALID_INDEX: number;
export function createFlowRuntimeHost(
  options: FlowRuntimeHostOptions,
): Promise<FlowRuntimeHost>;

export interface ModuleSignatureVerificationPolicy {
  trustedPublicKeys?: string[] | string;
  requireSignature?: boolean;
}

export interface IsomorphicFlowChildOptions {
  pluginId: string;
  wasmSource: Uint8Array | ArrayBuffer | ArrayBufferView;
  manifest?: PluginManifest | Record<string, unknown>;
  surface?: "direct" | "command";
  verifySignature?: false | ModuleSignatureVerificationPolicy;
  host?: BrowserHost | RuntimeHost | Record<string, unknown>;
  hostcallDispatch?: (operation: string, params: unknown) => unknown;
  imports?: WebAssembly.Imports;
}

export interface IsomorphicFlowChildRecord {
  nodeId: string;
  pluginId: string;
  sha256: string;
  descriptor: FlowDependencyDescriptor;
  config: Uint8Array;
  configInputPortId: string | null;
  harness: BrowserModuleHarness;
}

export interface IsomorphicFlowDrainOptions extends FlowDrainOptions {
  handlers?: FlowHandlerMap;
}

export interface IsomorphicFlowRuntimeHost
  extends Omit<FlowRuntimeHost, "drain"> {
  parent: FlowRuntimeHost;
  children: Map<string, IsomorphicFlowChildRecord>;
  drain(options?: IsomorphicFlowDrainOptions): Promise<FlowDrainResult>;
  destroy(): void;
}

export interface IsomorphicFlowRuntimeHostOptions
  extends FlowRuntimeHostOptions {
  /** Exact signed artifact bytes are required; precompiled modules are rejected. */
  wasmModule?: never;
  verifySignature?: false | ModuleSignatureVerificationPolicy;
  children?: IsomorphicFlowChildOptions[];
}

export function createIsomorphicFlowRuntimeHost(
  options: IsomorphicFlowRuntimeHostOptions,
): Promise<IsomorphicFlowRuntimeHost>;

export interface WasmEdgeRuntimeDetection {
  available: boolean;
  platform: string;
  arch: string;
  version: string | null;
  wasmedgeDir: string | null;
  includeDir: string | null;
  libDir: string | null;
  sharedLibraryPath: string | null;
  cliPath: string | null;
  compilerCommand: string | null;
  reason: string | null;
}

export interface WasmEdgeRuntimeDetectOptions {
  wasmedgeDir?: string;
  wasmedgeIncludeDir?: string;
  wasmedgeLibDir?: string;
  bridgeBinary?: string;
}

export interface WasmEdgeFlowChildHarness {
  runtime: {
    kind: "wasmedge";
    surface: "direct";
    wasmedgeVersion: string;
  };
  instanceId: number;
  readManifest(): Uint8Array | null;
  invokeRaw(requestBytes: Uint8Array | ArrayBufferView): Promise<Uint8Array>;
  invoke(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  destroy(): void;
}

export interface WasmEdgeFlowChildRecord {
  nodeId: string;
  pluginId: string;
  sha256: string;
  descriptor: FlowDependencyDescriptor;
  config: Uint8Array;
  configInputPortId: string | null;
  harness: WasmEdgeFlowChildHarness;
}

export interface WasmEdgeFlowRunOptions extends IsomorphicFlowDrainOptions {
  triggerIndex?: number;
  frame?: FlowTriggerFrameOptions;
  frames?: FlowTriggerFrameOptions[];
}

export interface WasmEdgeFlowRuntimeHostOptions
  extends IsomorphicFlowRuntimeHostOptions,
    WasmEdgeRuntimeDetectOptions {
  trustedPublicKeys?: string[] | string;
  requireSignature?: boolean;
  host?: BrowserHost | RuntimeHost | Record<string, unknown>;
  hostcallDispatch?: (operation: string, params: unknown) => unknown;
}

export interface WasmEdgeFlowRuntimeHost
  extends Omit<FlowRuntimeHost, "instance" | "memory" | "resolveEngineBodyRef" | "drain"> {
  runtime: "wasmedge";
  wasmedgeVersion: string;
  children: Map<string, WasmEdgeFlowChildRecord>;
  readManifest(): Uint8Array | null;
  readMemory(ptr: number, length: number): Uint8Array;
  writeMemory(ptr: number, bytes: Uint8Array | ArrayBufferView): void;
  getMemoryByteLength(): number;
  reset(): void;
  drainLinked(maxIterations?: number): number;
  getReadyNodeIndex(): number;
  beginNodeInvocation(nodeIndex: number, frameBudget?: number): number;
  getCurrentInvocationDescriptor(): {
    nodeIndex: number;
    dispatchDescriptorIdx: number;
    pluginIdPtr: number;
    methodIdPtr: number;
    framesPtr: number;
    frameCount: number;
  } | null;
  applyNodeInvocationResult(
    nodeIndex: number,
    statusCode: number,
    backlogRemaining: number,
    yielded: boolean,
    framesPtr: number,
    frameCount: number,
  ): number;
  completeNodeInvocation(nodeIndex: number): void;
  drain(
    handlersOrOptions?: FlowHandlerMap | IsomorphicFlowDrainOptions,
    options?: FlowDrainOptions,
  ): Promise<FlowDrainResult>;
  run(
    triggerOrOptions?: number | WasmEdgeFlowRunOptions,
    frameOrHandlers?: FlowTriggerFrameOptions | null,
    drainOptions?: FlowHandlerMap | IsomorphicFlowDrainOptions,
    extraDrainOptions?: FlowDrainOptions,
  ): Promise<FlowDrainResult>;
  destroy(): void;
}

export function detectWasmEdgeRuntime(
  options?: WasmEdgeRuntimeDetectOptions,
): WasmEdgeRuntimeDetection;
export function isWasmEdgeAvailable(
  options?: WasmEdgeRuntimeDetectOptions,
): boolean;
export function resolveWasmEdgeFlowHostBridge(
  options?: WasmEdgeRuntimeDetectOptions,
): Promise<string>;
export function createWasmEdgeFlowRuntimeHost(
  options: WasmEdgeFlowRuntimeHostOptions,
): Promise<WasmEdgeFlowRuntimeHost>;

export interface ModuleFlatBufferStreamPumpStats {
  bytesReceived: number;
  chunksReceived: number;
  framesDecoded: number;
  framesInvoked: number;
  invokes: number;
  parseErrors: number;
}
export interface ModuleFlatBufferStreamPumpContext {
  rawFileIdentifier: string;
  schemaFileId: string;
  methodId: string;
  portId: string;
  streamId: number;
  sequence: number;
  stats: ModuleFlatBufferStreamPumpStats;
}
export interface ModuleFlatBufferStreamPump {
  stats: ModuleFlatBufferStreamPumpStats;
  lastResponse: PluginInvokeResponseEnvelope | null;
  pushBytes(data: Uint8Array | ArrayBuffer | ArrayBufferView): Promise<number>;
  finish(): Promise<PluginInvokeResponseEnvelope | null>;
}
export function createModuleFlatBufferStreamPump(options: {
  harness?: {
    invoke(
      request: PluginInvokeRequestEnvelope,
    ): Promise<PluginInvokeResponseEnvelope>;
  };
  invoke?: (
    request: PluginInvokeRequestEnvelope,
  ) => Promise<PluginInvokeResponseEnvelope>;
  methodId: string;
  portId: string;
  maxFramesPerInvoke?: number;
  streamId?: number;
  sequenceStart?: number;
  typeResolver?: (
    payload: Uint8Array,
    context: ModuleFlatBufferStreamPumpContext,
  ) => PayloadTypeRef | null | undefined;
  frameTemplate?:
    | Partial<InvokeFrame>
    | ((
        payload: Uint8Array,
        context: ModuleFlatBufferStreamPumpContext,
      ) => Partial<InvokeFrame> | null | undefined);
  onResponse?: (
    response: PluginInvokeResponseEnvelope,
    context: {
      methodId: string;
      portId: string;
      frames: InvokeFrame[];
      isFinalBatch: boolean;
      stats: ModuleFlatBufferStreamPumpStats;
    },
  ) => void | Promise<void>;
}): ModuleFlatBufferStreamPump;
export function loadModule(options?: {
  wasmSource: Uint8Array | ArrayBuffer | string | WebAssembly.Module | unknown;
  host?: BrowserHost | RuntimeHost | Record<string, unknown>;
  hostOptions?: BrowserHostOptions;
  args?: string[];
  env?: Record<string, string | undefined>;
  surface?: "direct" | "command";
  runtimeKind?: "wasmedge" | "process";
  wasmEdgeBinary?: string;
  wasmEdgeRunnerBinary?: string;
  enableThreads?: boolean;
  hostProfile?: "runtime-host";
  modules?: RuntimeHostTestModuleDefinition[];
  defaultModuleId?: string;
  metadata?: unknown;
  command?: string;
  cwd?: string;
  /**
   * WasmEdge: answer the module's typed hostcalls live, relayed from the runner to `hostcallDispatch`, else to
   * an async dispatcher over `host` (stack #2391). Without it the runner answers only staged replies.
   */
  serveHostcalls?: boolean;
  hostcallDispatch?: (operation: string, params: unknown) => unknown;
}): Promise<BrowserModuleHarness | ModuleHarness>;
export function inspectModule(source: Uint8Array | ArrayBuffer | WebAssembly.Module): Promise<{
  profile: string;
  exports: string[];
  imports: WebAssembly.ModuleImportDescriptor[];
}>;

// --- Licensing ---
// Post-quantum only (spacedatanetwork-stack#1652): 1216 B hybrid
// X25519||ML-KEM-768 requester encryption key, 1952 B ML-DSA-65 signing /
// verifier keys, 3309 B pure ML-DSA-65 signatures, $LGR wrapped content key
// under X25519_MLKEM768 + HKDF_SHA256 + AES_256_GCM. Classical sizes refused.

export const LICENSING_SIGNING_PUBLIC_KEY_LENGTH: 1952;
export const LICENSING_SIGNATURE_LENGTH: 3309;
export const LICENSING_ENCRYPTION_PUBLIC_KEY_LENGTH: 1216;
export const LICENSING_CONTENT_KEY_LENGTH: 96;
export const LICENSING_WRAPPED_CONTENT_KEY_SCHEME: "x25519-mlkem768-hkdf-sha256-aes-256-gcm-rec";

export class LicensingProtocolError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export interface LicensingChallengeMessage {
  messageType: string;
  role: string;
  reqId: string;
  moduleId: string;
  moduleVersion?: string;
  requesterPeerId?: string;
  requesterXpub?: string;
  requesterSigningPublicKey?: Uint8Array;
  requesterEphemeralPublicKey?: Uint8Array;
  requestedDomain?: string;
  requestedTimeoutMs?: number;
  requestedAtMs?: number;
  challengeNonce?: Uint8Array;
  expiresAtMs?: number;
  providerPeerId?: string;
  errorCode?: string;
  errorMessage?: string;
  rawBytes: Uint8Array;
}

export interface LicensingProofMessage {
  messageType: string;
  reqId: string;
  moduleId: string;
  moduleVersion?: string;
  requesterPeerId?: string;
  requesterXpub?: string;
  requestedDomain?: string;
  requestedTimeoutMs: number;
  requesterEphemeralPublicKey: Uint8Array;
  challengeNonce: Uint8Array;
  challengeExpiresAtMs: number;
  providerPeerId?: string;
  signature: Uint8Array;
  requesterSigningPublicKey: Uint8Array;
  timestampMs: number;
  rejectionCode?: string;
  rejectionMessage?: string;
  rawBytes: Uint8Array;
}

export interface LicensingGrantModuleDescriptor {
  cid: string;
  contentHash: Uint8Array;
  sizeBytes: number;
  moduleId: string;
  moduleVersion?: string;
  requiredScope?: string;
  keyId?: string;
  allowedXpubs: string[];
  maxGrantTimeoutMs: number;
  encrypted: boolean;
}

export interface LicensingWrappedContentKeyHeader {
  version: number;
  keyExchange: string;
  symmetric: string;
  keyDerivation: string;
  ephemeralPublicKey: Uint8Array;
  nonceStart: Uint8Array;
  recipientKeyId: Uint8Array;
  context?: string;
  schemaHash: Uint8Array;
  rootType?: string;
  /** ML-KEM-768 ciphertext, 1088 bytes. */
  kemCiphertext: Uint8Array;
  /** AES-256-GCM tag, 16 bytes. */
  authTag: Uint8Array;
  timestamp?: number;
}

export interface LicensingKeyMaterial {
  keyId?: string;
  role: number;
  roleName: string;
  algorithm: number;
  algorithmName: string;
  encoding: number;
  encodingName: string;
  /** The 96-byte HybridX25519MlKem768Seed content key. */
  keyBytes: Uint8Array;
  version: number;
  expiresAtMs: number;
}

export interface LicensingWrappedContentKey {
  wrappingAlgorithm: string;
  contentKeyId?: string;
  contentKeyRole?: string;
  contentKeyAlgorithm?: string;
  contentKeyEncoding?: string;
  keyBytes: Uint8Array;
  contentKeyVersion?: number;
  recipientKeyId?: string;
  requesterEphemeralPublicKey: Uint8Array;
  providerEphemeralPublicKey: Uint8Array;
  hkdfSalt: Uint8Array;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
  kemCiphertext: Uint8Array;
  expiresAtMs: number;
  recipientPublicKey: Uint8Array;
  ephemeralPublicKey: Uint8Array;
  nonce: Uint8Array;
  header: LicensingWrappedContentKeyHeader;
  encryptedPayload: Uint8Array;
  recipientKeyIdBytes: Uint8Array;
  schemaHash: Uint8Array;
  keyMaterialRootType?: string;
}

export interface LicensingGrantMessage {
  messageType: string;
  reqId: string;
  moduleId: string;
  moduleVersion?: string;
  requesterPeerId?: string;
  requesterXpub?: string;
  requestedDomain?: string;
  requestedTimeoutMs: number;
  grantedDomain?: string;
  grantedTimeoutMs: number;
  expiresAtMs: number;
  requiredScope?: string;
  grantStatus?: string;
  denialReason?: string;
  capabilityToken: Uint8Array;
  grantVerifierPublicKey: Uint8Array;
  providerSignature: Uint8Array;
  moduleDescriptor: LicensingGrantModuleDescriptor | null;
  wrappedContentKey: LicensingWrappedContentKey | null;
  rawBytes: Uint8Array;
}

export function encodeLicensingChallengeRequest(options: {
  reqId: string;
  moduleId: string;
  moduleVersion?: string;
  requesterPeerId: string;
  requesterXpub?: string;
  requesterSigningPublicKey: Uint8Array;
  requesterEphemeralPublicKey: Uint8Array;
  requesterDomain: string;
  requestedTimeoutMs: number;
  requestedAtMs: number;
  providerPeerId: string;
  /** The requester's $EPM FlatBuffer; an allowlisted module requires it. */
  requesterEpm?: Uint8Array;
}): Uint8Array;

export function decodeLicensingChallengeMessage(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): LicensingChallengeMessage;

export function encodeLicensingProof(options: {
  reqId: string;
  moduleId: string;
  moduleVersion?: string;
  requesterPeerId: string;
  requesterXpub?: string;
  requesterDomain: string;
  requestedTimeoutMs: number;
  requesterEphemeralPublicKey: Uint8Array;
  challengeNonce: Uint8Array;
  challengeExpiresAtMs: number;
  providerPeerId: string;
  signature: Uint8Array;
  requesterSigningPublicKey: Uint8Array;
  timestampMs: number;
}): Uint8Array;

export function decodeLicensingProofMessage(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): LicensingProofMessage;

export function decodeLicensingGrant(
  bytes: Uint8Array | ArrayBuffer | ArrayBufferView,
): LicensingGrantMessage;

export function validateLicensingGrant(
  grant: LicensingGrantMessage,
  options?: {
    reqId?: string;
    moduleId?: string;
    moduleVersion?: string;
    expectedDomain?: string;
    requestedTimeoutMs?: number;
  },
): LicensingGrantMessage;

export function encodeUnsignedLicensingGrantForProviderSignature(
  grant: LicensingGrantMessage,
): Uint8Array;

export function verifyLicensingGrantProviderSignature(
  grant: LicensingGrantMessage,
  options?: {
    requestedAtMs?: number;
    /** Overrides the default hd-wallet-wasm pure ML-DSA-65 verifier. */
    verify?(
      publicKey: Uint8Array,
      payload: Uint8Array,
      signature: Uint8Array,
    ): boolean | Promise<boolean>;
  },
): Promise<LicensingGrantMessage>;

export function signLicensingGrant(
  grantBytes: Uint8Array | ArrayBuffer | ArrayBufferView,
  options: {
    /** 32-byte ML-DSA-65 seed. */
    signingSeed?: Uint8Array;
    sign?(message: Uint8Array): Uint8Array | Promise<Uint8Array>;
  },
): Promise<Uint8Array>;

export function signLicensingChallenge(options: {
  challengeBytes: Uint8Array | ArrayBuffer | ArrayBufferView;
  /** 32-byte ML-DSA-65 seed. */
  signingSeed?: Uint8Array;
  sign?(message: Uint8Array): Uint8Array | Promise<Uint8Array>;
}): Promise<Uint8Array>;

export function verifyLicensingProofSignature(
  proof: LicensingProofMessage,
  options: { challengeBytes: Uint8Array | ArrayBuffer | ArrayBufferView },
): Promise<LicensingProofMessage>;

export function wrapLicensingContentKey(options: {
  /** 96-byte HybridX25519MlKem768Seed content key. */
  contentKey: Uint8Array;
  contentKeyId?: string;
  /** 1216-byte hybrid X25519 || ML-KEM-768 public key. */
  recipientPublicKey: Uint8Array;
  context: string;
  recipientKeyId?: Uint8Array | null;
  expiresAtMs?: number;
  timestamp?: number | null;
  encapsulationSeed?: Uint8Array | null;
  nonceStart?: Uint8Array | null;
}): Promise<{ header: Record<string, unknown>; encryptedPayload: Uint8Array }>;

export function unwrapLicensingContentKey(
  grant: LicensingGrantMessage,
  options: {
    /** 96-byte hybrid seed. */
    recipientPrivateKey?: Uint8Array;
    keyDecapsulation?(input: {
      keyExchange: "X25519_MLKEM768";
      x25519EphemeralPublicKey: Uint8Array;
      kemCiphertext: Uint8Array;
      context: string;
    }): Uint8Array | Promise<Uint8Array>;
  },
): Promise<LicensingKeyMaterial>;

export function encodeUnsignedFieldStreamPolicyForProviderSignature(
  policy: unknown,
): Uint8Array;

export function verifyFieldStreamPolicyProviderSignature(
  policy: unknown,
  options: {
    providerPublicKey: Uint8Array | ArrayBuffer | ArrayBufferView;
    verify(
      publicKey: Uint8Array,
      payload: Uint8Array,
      signature: Uint8Array,
    ): boolean | Promise<boolean>;
  },
): Promise<unknown>;

export function encodeUnsignedFieldStreamMessageForProviderSignature(
  message: unknown,
): Uint8Array;

export function verifyFieldStreamMessageProviderSignature(
  message: unknown,
  options: {
    providerPublicKey: Uint8Array | ArrayBuffer | ArrayBufferView;
    verify(
      publicKey: Uint8Array,
      payload: Uint8Array,
      signature: Uint8Array,
    ): boolean | Promise<boolean>;
  },
): Promise<unknown>;

export function extractGrantModuleDescriptor(
  grant: LicensingGrantMessage,
): LicensingGrantModuleDescriptor;

export function extractWrappedContentKey(
  grant: LicensingGrantMessage,
): LicensingWrappedContentKey;

// --- Runtime constants ---

export const DefaultManifestExports: {
  pluginBytesSymbol: string;
  pluginSizeSymbol: string;
  flowBytesSymbol: string;
  flowSizeSymbol: string;
};

export const DefaultInvokeExports: {
  invokeSymbol: string;
  allocSymbol: string;
  freeSymbol: string;
  commandSymbol: string;
  reactorInitializeSymbol: string;
  constructorsSymbol: string;
};

export const DrainPolicy: {
  SINGLE_SHOT: string;
  DRAIN_UNTIL_YIELD: string;
  DRAIN_TO_EMPTY: string;
};

export const ExternalInterfaceDirection: {
  INPUT: string;
  OUTPUT: string;
  BIDIRECTIONAL: string;
};

export const ExternalInterfaceKind: {
  CLOCK: string;
  RANDOM: string;
  TIMER: string;
  SCHEDULE: string;
  PUBSUB: string;
  PROTOCOL: string;
  HTTP: string;
  WEBSOCKET: string;
  MQTT: string;
  TCP: string;
  UDP: string;
  TLS: string;
  FILESYSTEM: string;
  PIPE: string;
  NETWORK: string;
  DATABASE: string;
  EXEC: string;
  CRYPTO: string;
  CONTEXT: string;
  LOCAL_RUNTIME: string;
  HOST_SERVICE: string;
};

export const InvokeSurface: {
  DIRECT: string;
  COMMAND: string;
};

export const ProtocolTransportKind: {
  LIBP2P: ProtocolTransportKindName;
  HTTP: ProtocolTransportKindName;
  WS: ProtocolTransportKindName;
  WASI_PIPE: ProtocolTransportKindName;
};

export const ProtocolRole: {
  HANDLE: ProtocolRoleName;
  DIAL: ProtocolRoleName;
  BOTH: ProtocolRoleName;
};

export const RuntimeTarget: {
  NODE: string;
  BROWSER: string;
  WASI: string;
  WASMEDGE: string;
  SERVER: string;
  DESKTOP: string;
  EDGE: string;
};
