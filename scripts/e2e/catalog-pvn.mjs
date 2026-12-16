// Exercise the packed runtime against the canonical CAT, OMM, OCM and SRG schemas.
// flatc produces synthetic binary fixtures. Independent generated readers
// check the original catalog references and provenance after durable reopen.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { ByteBuffer } from 'flatbuffers';
import { SRG } from 'spacedatastandards.org/lib/js/SRG/SRG.js';
import { CAT } from 'spacedatastandards.org/lib/js/CAT/CAT.js';
import { catalogProductKind } from 'spacedatastandards.org/lib/js/CAT/catalogProductKind.js';
import { meanElementSource } from 'spacedatastandards.org/lib/js/OCM/meanElementSource.js';
import { OMM } from 'spacedatastandards.org/lib/js/OMM/OMM.js';
import { OCM } from 'spacedatastandards.org/lib/js/OCM/OCM.js';
import { pvnSourceKind, pvnLicenseClass } from 'spacedatastandards.org/lib/js/PVN/main.js';

const schemaRoot = new URL('../../node_modules/spacedatastandards.org/schema/', import.meta.url);

async function schemaFor(flatc, name) {
  const entry = name + '/main.fbs';
  const files = {};
  async function mount(file) {
    if (Object.hasOwn(files, file)) return;
    const text = await readFile(new URL(file, schemaRoot), 'utf8');
    files[file] = text;
    flatc.mountFile('/' + file, text);
    for (const [, relative] of text.matchAll(/^\s*include\s+"([^"]+)";/gm)) {
      await mount(posix.join(posix.dirname(file), relative));
    }
  }
  await mount(entry);
  const out = '/out/' + name;
  flatc.mountFile(out + '/.keep', '');
  const result = flatc.runCommand(['--binary', '--schema', '-o', out, '/' + entry]);
  assert.equal(result.code, 0, result.stderr);
  const spec = { name, fileIdentifier: '$' + name, bfbs: flatc.readFile(out + '/main.bfbs').slice() };
  function encode(row) {
    return flatc.generateBinary({ entry, files }, JSON.stringify(row), { sizePrefix: true, strictJson: true }).slice();
  }
  return { spec, encode };
}

function capture(version, retrieved) {
  const bytes = Buffer.from('sdk capture ' + version);
  return {
    RETRIEVED_AT: retrieved,
    SOURCE_SHA256: createHash('sha256').update(bytes).digest('hex'),
    SOURCE_BYTES: bytes.length,
    SOURCE_URL: 'https://example.invalid/pvn/' + version,
    SOURCE_VERSION: version,
  };
}

export async function catalogFixtures(flatc, createCidV1Raw) {
  const omm = await schemaFor(flatc, 'OMM');
  const ocm = await schemaFor(flatc, 'OCM');
  const cat = await schemaFor(flatc, 'CAT');
  const schemas = [omm.spec, ocm.spec, cat.spec];
  const products = [];
  const first = capture('a', '2025-01-01T00:01:02.123Z');
  const second = capture('revision-b', '2025-01-02T00:01:02.456Z');
  const source = {
    SOURCE_ID: 'sdk-e2e', SOURCE_KIND: 'Ephemeris', ORIGINATOR: 'Source',
    PROVIDER_ID: 'sdk', PRODUCER: 'Processor', LICENSE_CLASS: 'CiteOnly',
    LICENSE_ID: 'example-terms', LINEAGE: 'sdk-e2e/series',
  };
  const epoch = '2025-01-01T00:00:00.000Z';
  const asOf = '2025-01-02T01:00:00.000Z';
  const series = { RETRIEVED_AT: second.RETRIEVED_AT, SOURCE_RECEIPTS: [first, second] };
  for (const [norad, designator, evidence] of [[99991, '2025-001A', first], [99992, '2025-001B', series]]) {
    const refs = [];
    for (const [schema, theory, kind] of [
      [omm, 'SGP4', 'Sgp4Elements'],
      [ocm, 'SGP4XP', 'Sgp4XpElements'],
      [ocm, 'AP', 'ApElements'],
    ]) {
      const elements = { MEAN_ELEMENT_THEORY: theory, EPOCH: epoch };
      const fields = schema === omm
        ? { OBJECT_ID: designator, NORAD_CAT_ID: norad, ...elements }
        : { METADATA: { INTERNATIONAL_DESIGNATOR: designator, NORAD_CAT_ID: norad }, MEAN_ELEMENTS: elements };
      const frame = schema.encode({ ...fields, PROVENANCE: { ...source, ...evidence } });
      const cid = await createCidV1Raw(frame);
      refs.push({ KIND: kind, RECORD_CID: cid, SOURCE_ID: source.SOURCE_ID, EPOCH: epoch });
      products.push({
        frame, schemaFileId: schema.spec.fileIdentifier,
        async check(payload) {
          assert.deepEqual(payload, frame.slice(4));
          const restored = new Uint8Array(payload.length + 4);
          new DataView(restored.buffer).setUint32(0, payload.length, true);
          restored.set(payload, 4);
          assert.equal(await createCidV1Raw(restored), cid);
          const buffer = new ByteBuffer(payload);
          const message = schema === omm ? OMM.getRootAsOMM(buffer) : OCM.getRootAsOCM(buffer);
          const object = schema === omm ? message : message.METADATA();
          const mean = schema === omm ? message : message.MEAN_ELEMENTS();
          assert.equal(mean.MEAN_ELEMENT_THEORY(), meanElementSource[theory]);
          assert.equal(mean.EPOCH(), epoch);
          assert.equal(object.NORAD_CAT_ID(), norad);
          assert.equal(schema === omm ? object.OBJECT_ID() : object.INTERNATIONAL_DESIGNATOR(), designator);
          const pvn = message.PROVENANCE();
          assert.equal(pvn.SOURCE_KIND(), pvnSourceKind.Ephemeris);
          assert.equal(pvn.LICENSE_CLASS(), pvnLicenseClass.CiteOnly);
          for (const key of ['SOURCE_ID', 'ORIGINATOR', 'PROVIDER_ID', 'PRODUCER', 'LICENSE_ID', 'LINEAGE']) {
            assert.equal(pvn[key](), source[key]);
          }
          assert.equal(pvn.RETRIEVED_AT(), evidence.RETRIEVED_AT);
          assert.equal(pvn.sourceReceiptsLength(), evidence.SOURCE_RECEIPTS?.length ?? 0);
          checkReceipt(pvn, evidence);
          evidence.SOURCE_RECEIPTS?.forEach((item, i) => checkReceipt(pvn.SOURCE_RECEIPTS(i), item));
        },
      });
    }
    const frame = cat.encode({ NORAD_CAT_ID: norad, PRODUCTS: refs, PRODUCTS_AS_OF: asOf });
    products.push({
      frame, schemaFileId: cat.spec.fileIdentifier,
      check(payload) {
        assert.deepEqual(payload, frame.slice(4));
        const record = CAT.getRootAsCAT(new ByteBuffer(payload));
        assert.equal(record.NORAD_CAT_ID(), norad);
        assert.equal(record.PRODUCTS_AS_OF(), asOf);
        assert.equal(record.productsLength(), refs.length);
        refs.forEach((expected, i) => {
          const ref = record.PRODUCTS(i);
          assert.equal(ref.KIND(), catalogProductKind[expected.KIND]);
          for (const key of ['RECORD_CID', 'SOURCE_ID', 'EPOCH']) assert.equal(ref[key](), expected[key]);
        });
      },
    });
  }
  const srg = await schemaFor(flatc, 'SRG');
  schemas.push(srg.spec);
  const resource = (name) => ({
    SOURCE_ID: 'example', RESOURCE_ID: name, URL: 'https://example.org/' + name,
  });
  const prediction = { AGENCY: 'EXM', ILRS_ID: '0012345' };
  const queue = [
    { ...resource('ordinary.oem'), FORMAT: 'oem' },
    { ...resource('dated.cpf'), FORMAT: 'cpf',
      COVERAGE: { TEMPORAL: { START_EPOCH: epoch, END_EPOCH: asOf } },
      CPF2_PREDICTION: { ...prediction, EPHEMERIS_SEQUENCE: 348, DAILY_SEQUENCE: 0 } },
    { ...resource('unknown.cpf'), FORMAT: 'cpf', CPF2_PREDICTION: prediction },
  ];
  const frame = srg.encode({ RESOURCES: queue });
  products.push({
    frame, schemaFileId: srg.spec.fileIdentifier,
    async check(payload) {
      assert.deepEqual(payload, frame.slice(4));
      const restored = SRG.getRootAsSRG(new ByteBuffer(payload));
      assert.equal(restored.resourcesLength(), queue.length);
      for (const [index, expected] of queue.entries()) {
        const item = restored.RESOURCES(index);
        for (const field of ['SOURCE_ID', 'RESOURCE_ID', 'URL', 'FORMAT']) {
          assert.equal(item[field](), expected[field]);
        }
        const header = item.CPF2_PREDICTION();
        if (!expected.CPF2_PREDICTION) {
          assert.equal(header, null);
          continue;
        }
        const cpf = expected.CPF2_PREDICTION;
        assert.equal(header.AGENCY(), cpf.AGENCY);
        assert.equal(header.ILRS_ID(), cpf.ILRS_ID);
        assert.equal(header.EPHEMERIS_SEQUENCE(), cpf.EPHEMERIS_SEQUENCE ?? -1);
        assert.equal(header.DAILY_SEQUENCE(), cpf.DAILY_SEQUENCE ?? -1);
      }
      const span = restored.RESOURCES(1).COVERAGE().TEMPORAL();
      assert.equal(span.START_EPOCH(), epoch);
      assert.equal(span.END_EPOCH(), asOf);
    },
  });
  return { schemas, products };
}

function checkReceipt(actual, expected) {
  for (const key of ['RETRIEVED_AT', 'SOURCE_SHA256', 'SOURCE_URL', 'SOURCE_VERSION']) {
    assert.equal(actual[key](), expected[key] ?? null, key);
  }
  assert.equal(actual.SOURCE_BYTES(), BigInt(expected.SOURCE_BYTES ?? 0));
}
