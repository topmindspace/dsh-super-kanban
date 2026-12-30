import assert from "node:assert/strict";
import test from "node:test";
import { inspectHost, latestDshTag } from "../scripts/check-dsh-host.mjs";
import { readFileSync } from "node:fs";
import { dshReleaseRangeProblem } from "../scripts/validate.mjs";

test("the checkout pins both reviewed DSH tags without promoting them to the market", () => {
  const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
  const pkg = read("package.json");
  const market = read("docs/index.json").plugins[0].versions.find(item => item.version === "0.13.1");
  const pins = ["0.4.0-rc.2", "0.4.1-alpha.1"];
  assert.equal(pkg.engines.dsh, [market.engines.dsh, ...pins].join(" || "));
  for (const pin of pins) {
    assert.ok(!market.engines.dsh.includes(pin));
    assert.equal(dshReleaseRangeProblem({ ...pkg, engines: { dsh: pin } }), null);
  }
  for (const pin of ["0.4.0-rc.3", "0.4.0", "0.4.1-alpha.2", "0.4.1-rc.1", "0.4.1", ">=0.4.0-rc.2"]) {
    assert.ok(dshReleaseRangeProblem({ ...pkg, engines: { dsh: pin } }), pin);
  }
});

test("highest DSH tag uses SemVer order and ignores unrelated or malformed refs", () => {
  const sha = "a".repeat(40);
  const tag = version => sha + "\trefs/tags/dsh-v" + version;
  const refs = [tag("0.4.0-rc.10"), tag("0.4.0-rc.2"), tag("0.4.0-alpha.20"), tag("0.4.0-rc.011"),
    tag("00.5.0"), tag("0.6"), tag("1.0.0^{}"), sha + "\trefs/tags/cli-v2.0.0", "abc refs/tags/dsh-v9.0.0"];
  assert.deepEqual(latestDshTag(refs.join("\n")), { version: "0.4.0-rc.10", sha });
  assert.equal(latestDshTag([...refs, tag("0.4.0")].join("\r\n")).version, "0.4.0");
  assert.throws(() => latestDshTag(""), /No official/);
});

function sample() {
  const version = "0.4.0-rc.1", name = "example";
  const source = { name, version: "1.0.0", engines: { dsh: version } };
  const index = { plugins: [{ name, versions: [{ version: "1.0.0", engines: { dsh: "0.4.0-alpha.2" } }] }] };
  const boot = {
    getDshRuntimeVersion: () => version,
    evaluatePluginCompatibility(manifest, exemptions, runtime) {
      assert.deepEqual(exemptions, {});
      assert.equal(runtime, version);
      assert.equal(manifest.name, name);
      return manifest.engines.dsh === runtime ? undefined : { exempted: false };
    },
  };
  return { boot, version, source, index };
}

test("same plugin version has separate source and published admission decisions", () => {
  const data = sample();
  assert.deepEqual(inspectHost(data), { ok: true,
    checkout: { version: "1.0.0", admitted: true }, market: { version: "1.0.0", admitted: false } });
  assert.equal(inspectHost({ ...data, latest: { version: data.version } }).ok, true);
  assert.equal(inspectHost({ ...data, latest: { version: "0.4.0-rc.2" } }).ok, false);
  data.source.engines.dsh = "0.4.0-alpha.2";
  assert.equal(inspectHost(data).ok, false);
});

test("a missing declaration or a mismatched app-boot cannot pass", () => {
  const data = sample();
  assert.throws(() => inspectHost({ ...data, version: "0.4.0" }), /differ/);
  assert.throws(() => inspectHost({ ...data, index: { plugins: [] } }), /Missing/);
  delete data.source.engines;
  assert.throws(() => inspectHost(data), /Missing/);
});
