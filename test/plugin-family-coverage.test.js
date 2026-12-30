/**
 * Every module type is accounted for: each `PluginFamily` member, each harness
 * family, each `$CCT` capability class and each page of the generated site
 * agree with one another. Read through the public API, the published SDS
 * bindings and the files the site serves.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { capabilityClass } from "spacedatastandards.org/lib/js/CCT/capabilityClass.js";
import { pluginCategory } from "spacedatastandards.org/lib/js/PLG/pluginCategory.js";
import {
  HARNESS_FAMILIES,
  HARNESS_FAMILY_GROUPS,
  HARNESS_FAMILY_STATUSES,
  UnknownPluginFamilyError,
  decodePluginManifest,
  encodePluginManifest,
  getHarnessFamily,
  harnessFamilyForPluginFamily,
  normalizePluginFamily,
  pluginFamilyByName,
  sdsCapabilityClassByFamily,
  sdsPluginCategoryByFamily,
} from "../src/index.js";

const docs = new URL("../docs/", import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, docs), "utf8");

// The wire contract. Append only: a published manifest carries these numbers.
const MEMBERS = [
  "sensor", "propagator", "renderer", "analysis", "data_source", "comms",
  "shader", "sdf", "infrastructure", "flow", "bridge", "maneuver",
  "orbit_determination", "foundation", "parser", "validator", "exporter",
  "publisher", "basilisk", "data_proxy", "rf_decoder", "dynamics",
  "propulsion", "attitude", "gnc", "resources", "environment", "signature",
  "obstruction", "breakup", "reentry", "conjunction", "ew", "scheduler",
  "behavior", "scenario", "storage", "licensing", "catalog",
];
const ORDINALS = MEMBERS.map((_, ordinal) => ordinal);
const enumNames = (values) => Object.keys(values).filter((name) => !/^\d+$/.test(name));

test("the schema and the bindings hold the 39 members in their fixed order", () => {
  const schema = fs.readFileSync(
    fileURLToPath(new URL("../schemas/PluginManifest.fbs", import.meta.url)),
    "utf8",
  );
  const body = schema.match(/enum PluginFamily[^{]*\{([\s\S]*?)\n\}/)[1];
  const declared = [...body.replace(/\/\/.*$/gm, "").matchAll(/([A-Z_]+)\s*=\s*(\d+)/g)].map(
    ([, name, ordinal]) => [name.toLowerCase(), Number(ordinal)],
  );
  assert.deepEqual(declared, MEMBERS.map((name, ordinal) => [name, ordinal]));
  assert.equal(MEMBERS.length, 39);
});

test("every member normalizes from its name, in any case, and from its number", () => {
  for (const [ordinal, name] of MEMBERS.entries()) {
    assert.equal(normalizePluginFamily(name), ordinal, name);
    assert.equal(normalizePluginFamily(name.toUpperCase()), ordinal, name);
    assert.equal(normalizePluginFamily(ordinal), ordinal, name);
    assert.equal(pluginFamilyByName[name], ordinal, name);
  }
  assert.deepEqual([...new Set(Object.values(pluginFamilyByName))].sort((a, b) => a - b), ORDINALS);
});

test("a name outside the vocabulary is refused, never turned into analysis", () => {
  for (const value of ["", "analytics-ish", "effects", 39, -1, null, undefined]) {
    assert.throws(() => normalizePluginFamily(value), UnknownPluginFamilyError, String(value));
    assert.throws(() => harnessFamilyForPluginFamily(value), UnknownPluginFamilyError, String(value));
  }
});

test("every member has a published $CCT class and a published $PLG category", () => {
  const classes = new Set(enumNames(capabilityClass));
  const categories = new Set(enumNames(pluginCategory));
  for (const map of [sdsCapabilityClassByFamily, sdsPluginCategoryByFamily]) {
    assert.deepEqual(Object.keys(map).map(Number).sort((a, b) => a - b), ORDINALS);
  }
  for (const ordinal of ORDINALS) {
    assert.ok(classes.has(sdsCapabilityClassByFamily[ordinal]), MEMBERS[ordinal]);
    assert.notEqual(sdsCapabilityClassByFamily[ordinal], "UNSPECIFIED", MEMBERS[ordinal]);
    assert.ok(categories.has(sdsPluginCategoryByFamily[ordinal]), MEMBERS[ordinal]);
  }
});

test("only basilisk projects onto the category SDS forbids on new manifests", () => {
  const forbidden = MEMBERS.filter((_, ordinal) => sdsPluginCategoryByFamily[ordinal] === "Basilisk");
  assert.deepEqual(forbidden, ["basilisk"]);
  assert.equal(harnessFamilyForPluginFamily("basilisk").id, "dynamics");
});

test("the registry holds 35 families in 7 groups and covers every member and class", () => {
  assert.equal(HARNESS_FAMILIES.length, 35);
  assert.deepEqual(HARNESS_FAMILY_GROUPS.map((group) => group.families.length), [7, 7, 4, 3, 5, 4, 5]);
  assert.deepEqual(
    HARNESS_FAMILY_GROUPS.flatMap((group) => group.families),
    HARNESS_FAMILIES.map((family) => family.id),
  );

  const owned = HARNESS_FAMILIES.flatMap((family) => family.pluginFamilies);
  assert.deepEqual([...owned].sort((a, b) => a - b), ORDINALS, "each member has exactly one page");
  for (const [ordinal, name] of MEMBERS.entries()) {
    const family = harnessFamilyForPluginFamily(name);
    assert.ok(family.pluginFamilies.includes(ordinal), name);
    assert.ok(family.capabilityClasses.includes(sdsCapabilityClassByFamily[ordinal]), name);
  }

  const published = enumNames(capabilityClass).filter((name) => name !== "UNSPECIFIED").sort();
  const covered = [...new Set(HARNESS_FAMILIES.flatMap((family) => family.capabilityClasses))].sort();
  assert.deepEqual(covered, published, "each $CCT class is reached from a page");
});

test("statuses are the literal ones the taxonomy records", () => {
  const byStatus = Object.fromEntries(
    HARNESS_FAMILY_STATUSES.map((status) => [
      status,
      HARNESS_FAMILIES.filter((family) => family.status === status).map((family) => family.id).sort(),
    ]),
  );
  assert.deepEqual(byStatus.shipped, ["data-proxy", "data-source", "estimation", "propagator"]);
  assert.deepEqual(byStatus.experimental, ["analytics", "dynamics", "flow", "maneuver", "renderer", "rf-decoder"]);
  assert.deepEqual(byStatus.designed, ["conjunction", "obstruction", "rf"]);
  assert.equal(byStatus.planned.length, 22);
});

test("the site serves one page per family, with its status, and links it from the landing page", () => {
  const pages = fs.readdirSync(new URL("families/", docs)).filter((file) => file.endsWith(".html"));
  assert.deepEqual(
    pages.map((file) => `families/${file}`).sort(),
    HARNESS_FAMILIES.map((family) => family.docOut).sort(),
  );
  const landing = read("index.html");
  const llms = read("llms.txt");
  assert.match(landing, /Thirty-five module types, one interface each/);
  for (const family of HARNESS_FAMILIES) {
    const html = read(family.docOut);
    const label = new RegExp(`Status: (?:${family.status}|RATIFIED)`, "i");
    assert.ok(fs.existsSync(new URL(family.docSrc, docs)), family.docSrc);
    assert.ok(landing.includes(family.docOut), `landing links ${family.docOut}`);
    assert.ok(llms.includes(`${family.docOut})`), `llms.txt links ${family.docOut}`);
    for (const ordinal of family.pluginFamilies) {
      assert.ok(html.includes(MEMBERS[ordinal]), `${family.docOut} names ${MEMBERS[ordinal]}`);
    }
    // The propagator and data-source pages render an ABI document of their own.
    if (family.docSrc.startsWith("families/")) assert.match(html, label, family.id);
  }
});

test("no family page still says nothing is implemented", () => {
  for (const family of HARNESS_FAMILIES) {
    const source = read(family.docSrc);
    for (const stale of [/nothing is\s+implemented/i, /## What exists today\s+Nothing\b/]) {
      assert.ok(!stale.test(source), `${family.docSrc} matches ${stale}`);
    }
  }
});

test("the matrix table states the page, class and category of every member", () => {
  const rows = [...read("harness-family-matrix.md").matchAll(
    /^\| (\d+) \| `([A-Z_]+)` \| \[([^\]]+)\]\(([^)]+)\) \| `([A-Z_]+)` \| `(\w+)` \|$/gm,
  )].map((match) => match.slice(1));
  assert.deepEqual(
    rows,
    MEMBERS.map((name, ordinal) => {
      const family = harnessFamilyForPluginFamily(ordinal);
      return [
        String(ordinal),
        name.toUpperCase(),
        family.title,
        family.docOut,
        sdsCapabilityClassByFamily[ordinal],
        sdsPluginCategoryByFamily[ordinal],
      ];
    }),
  );
});

test("a manifest of every family survives the embedded $PLG record", () => {
  for (const name of MEMBERS) {
    const manifest = {
      pluginId: `com.example.${name.replaceAll("_", "-")}`,
      name,
      version: "1.0.0",
      pluginFamily: name,
      methods: [],
      capabilities: [],
    };
    const decoded = decodePluginManifest(encodePluginManifest(manifest));
    assert.equal(decoded.pluginId, manifest.pluginId);
    // The record's older PLUGIN_TYPE is coarser than the enum, so the family it
    // decodes to need not be the one declared; it is always a known one.
    assert.doesNotThrow(() => normalizePluginFamily(decoded.pluginFamily), name);
  }
});

test("getHarnessFamily answers by id and gives null for a stranger", () => {
  assert.equal(getHarnessFamily("resources").title, "Resources");
  assert.equal(getHarnessFamily("no-such-family"), null);
});
