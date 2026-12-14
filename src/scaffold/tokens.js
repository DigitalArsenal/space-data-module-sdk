/**
 * Token vocabulary for `space-data-module init`.
 *
 * These are the ONLY tokens the scaffold engine substitutes. They are matched
 * as whole `__NAME__` runs so a token can never partially match inside a
 * longer identifier that happens to share a prefix.
 */
import { readFileSync } from "node:fs";

export const SCAFFOLD_TOKEN_NAMES = Object.freeze([
  "MODULE_NAME",
  "MODULE_FAMILY",
  "PLUGIN_ID",
  "PACKAGE_NAME",
  "FLOW_ID_PREFIX",
  "MODULE_NAME_SNAKE",
  "MODULE_NAME_CAMEL",
  // Exact pins. The SDK pins itself (its own package.json version); the rest
  // come from templates/pins.json, the releases current when this SDK was
  // released. esbuild (the parity harness's browser lane) is this SDK's own
  // dependency, so a scaffold neither pins nor can lose it.
  "SDK_VERSION",
  "SDS_VERSION",
  "FLATBUFFERS_VERSION",
]);

const sdkPackage = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);
const templatePins = JSON.parse(
  readFileSync(new URL("../../templates/pins.json", import.meta.url), "utf8"),
);
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

const TOKEN_PATTERN = new RegExp(
  `__(${SCAFFOLD_TOKEN_NAMES.join("|")})__`,
  "g",
);

const MODULE_NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * Validate a `--name` value against the kebab-case shape every derived token
 * assumes. Refuses loudly rather than silently mangling an unexpected name
 * into something that merely looks plausible.
 */
export function assertValidModuleName(name) {
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new Error("--name is required and must be a non-empty string.");
  }
  if (!MODULE_NAME_PATTERN.test(name)) {
    throw new Error(
      `--name ${JSON.stringify(name)} is not valid. Module names must be ` +
        `lowercase kebab-case: start with a letter, then letters, digits, or ` +
        `single hyphens (e.g. "keplerian-reference").`,
    );
  }
}

/** `foo-bar` -> `foo_bar` */
export function toSnakeCase(name) {
  return name.replace(/-/g, "_");
}

/** `foo-bar` -> `fooBar` */
export function toCamelCase(name) {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part, index) =>
      index === 0
        ? part.toLowerCase()
        : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
    )
    .join("");
}

/** `data_source` or `data-source` -> `data-source`: the CLI and directory spelling. */
export function toFamilyKebab(family) {
  return String(family ?? "").trim().toLowerCase().replace(/_/g, "-");
}

/**
 * `com.digitalarsenal.<family>.<name>` — the default `--plugin-id`, the
 * convention of the space-data-network-modules repository, where the module
 * lives at `<family>/<name>/` (`com.digitalarsenal.data-source.dsn-now-source`
 * at `data-source/dsn-now-source`). A module published elsewhere passes its own
 * `--plugin-id`.
 */
export function defaultPluginId(name, family) {
  const kebab = toFamilyKebab(family);
  if (!kebab) throw new Error("defaultPluginId needs the module family.");
  return `com.digitalarsenal.${kebab}.${name}`;
}

/** `@digitalarsenal/sdn-module-<family>-<name>`, as the modules repository names its packages. */
export function defaultPackageName(name, family) {
  return `@digitalarsenal/sdn-module-${toFamilyKebab(family)}-${name}`;
}

/**
 * The prefix of the scaffold's flow program ids: the plugin id's first two
 * reverse-DNS segments, then `flows.<name>`. A template names each flow
 * `__FLOW_ID_PREFIX__-<role>`: `com.digitalarsenal.flows.dsn-now-ingest` for a
 * data-source, `-proxy` and `-probe` for a data-proxy, as the modules
 * repository names them.
 */
export function defaultFlowIdPrefix(name, pluginId) {
  const org = String(pluginId).split(".").slice(0, 2).join(".");
  return `${org}.flows.${name}`;
}

function exactPin(dependency) {
  const pin = templatePins[dependency];
  if (typeof pin !== "string" || !EXACT_VERSION.test(pin)) {
    throw new Error(`templates/pins.json must pin ${dependency} to an exact version, not ${JSON.stringify(pin)}.`);
  }
  return pin;
}

/**
 * Build the full token -> replacement-string map for one scaffold run.
 */
export function buildTokenMap({ family, name, pluginId }) {
  assertValidModuleName(name);
  const resolvedPluginId =
    typeof pluginId === "string" && pluginId.trim().length > 0
      ? pluginId.trim()
      : defaultPluginId(name, family);
  return {
    MODULE_NAME: name,
    MODULE_FAMILY: toFamilyKebab(family),
    PLUGIN_ID: resolvedPluginId,
    PACKAGE_NAME: defaultPackageName(name, family),
    FLOW_ID_PREFIX: defaultFlowIdPrefix(name, resolvedPluginId),
    MODULE_NAME_SNAKE: toSnakeCase(name),
    MODULE_NAME_CAMEL: toCamelCase(name),
    SDK_VERSION: sdkPackage.version,
    SDS_VERSION: exactPin("spacedatastandards.org"),
    FLATBUFFERS_VERSION: exactPin("flatbuffers"),
  };
}

/** Substitute every `__TOKEN__` occurrence in `text` using `tokens`. */
export function substituteTokens(text, tokens) {
  return text.replace(TOKEN_PATTERN, (match, key) =>
    key in tokens ? tokens[key] : match,
  );
}
