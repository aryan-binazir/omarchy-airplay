const test = require("node:test")
const assert = require("node:assert/strict")
const { spawnSync } = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")
const { sandbox } = require("./harness.js")

const manifest = require("../manifest.json")

test("up says at once when the installed doubletake is older than 0.7, and starts nothing", (t) => {
  const box = sandbox(t)
  for (const args of [["up", "60000-60010", "12000", "1000"], ["connect", "10.0.0.9", "60000-60010"]]) {
    const result = box.ctl(args, "", { FAKE_DOUBLETAKE_OLD: "1" })
    assert.equal(result.status, 1, args[0])
    assert.equal(result.json.ok, false, args[0])
    assert.match(result.json.error, /doubletake is too old.*0\.7 or later/, args[0])
  }
  assert.equal(box.calls("systemd-run").length, 0)
})

test("a runtime directory that is missing or cannot be written to is reported as an error, not a traceback", (t) => {
  const box = sandbox(t)
  const readOnly = path.join(box.cache, "read-only")
  fs.mkdirSync(readOnly, { mode: 0o500 })
  for (const runtime of [readOnly, "/proc/omarchy-airplay-missing"]) {
    for (const args of [["up"], ["down"], ["connect", "10.0.0.9", "60000-60010"], ["disconnect"]]) {
      const label = args[0] + " with " + runtime
      const result = box.ctl(args, "", { XDG_RUNTIME_DIR: runtime })
      assert.equal(result.status, 1, label)
      assert.equal(result.json && result.json.ok, false, label + ": " + result.stdout)
      assert.match(result.json.error, /omarchy-airplay/, label)
      assert.equal(result.stdout.trim().split("\n").length, 1, label)
    }
  }
})

test("answer with no stdin at all refuses the code", (t) => {
  const box = sandbox(t)
  const result = spawnSync("/bin/sh", ["-c", 'exec "$0" "$@" <&-', box.ctlPath, "answer", "10.0.0.9"],
    { env: { XDG_RUNTIME_DIR: box.cache }, encoding: "utf8", timeout: 20000 })
  assert.equal(result.status, 1)
  assert.deepEqual(JSON.parse(result.stdout), { ok: false, error: "that code cannot be used" })
})

test("remembered receivers nested too deep to parse are ignored", (t) => {
  const box = sandbox(t)
  fs.mkdirSync(path.join(box.cache, "omarchy-airplay"))
  fs.writeFileSync(path.join(box.cache, "omarchy-airplay", "receivers.json"), "[".repeat(100000))
  const result = box.ctl(["status"])
  assert.equal(result.status, 0)
  assert.deepEqual(result.json, { installed: true, daemon: false, devices: [] })
})

test("every bitrate the settings can produce is one the helper takes", (t) => {
  const box = sandbox(t, { without: ["doubletake"] })
  const setting = manifest.barWidget.schema.find((entry) => entry.key === "bitrate")
  for (let value = setting.min; value <= setting.max; value += setting.step) {
    assert.equal(box.ctl(["up", "60000-60010", String(value)]).json.error, "doubletake is not installed", "bitrate " + value)
  }
})

test("a helper failure while reading the status is no status, so the panel keeps the last one", () => {
  const Model = require("../Model.js")
  assert.equal(Model.parseStatus('{"ok": false, "error": "the AirPlay helper failed: RecursionError"}').ok, false)
})

test("a helper failure names what went wrong and leaves stderr alone", (t) => {
  const box = sandbox(t)
  const result = box.ctl(["up"], "", { XDG_RUNTIME_DIR: "/proc/omarchy-airplay-missing" })
  assert.match(result.json.error, /^the AirPlay helper failed: FileNotFoundError: /)
  assert.equal(result.stderr, "")
})
