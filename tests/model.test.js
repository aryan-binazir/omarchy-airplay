const test = require("node:test")
const assert = require("node:assert/strict")
const Model = require("../Model.js")

test("malformed, failed and oversized status replies are rejected", () => {
  for (const text of ["not json", "[]", "null", '{"ok":false}', JSON.stringify({ error: "x".repeat(300000) })]) {
    assert.equal(Model.parseStatus(text).ok, false, text.slice(0, 40))
  }
})

test("a supervisor sample must be recent even when the last live probe was long ago", () => {
  const sample = { installed: true, daemon: true, devices: [], streams: [] }
  const now = Date.now()
  for (const sampledAt of [undefined, now - 10000, now + 10000, String(now)]) {
    assert.equal(Model.parseStatus(JSON.stringify({ ...sample, sampledAt }), 0).ok, false)
  }
  assert.equal(Model.parseStatus(JSON.stringify({ ...sample, sampledAt: now }), 0).ok, true)
})

test("receiver names and daemon errors are flattened to bounded plain text", () => {
  const status = Model.parseStatus(JSON.stringify({
    installed: true,
    daemon: true,
    error: "capture failed:\n" + "e".repeat(500),
    devices: [{ name: "Living\n\tRoom  ‮1" + "z".repeat(200), ip: "10.0.0.5" }]
  }))
  assert.equal(status.devices[0].name, ("Living Room 1" + "z".repeat(200)).slice(0, 80))
  assert.equal(status.error, ("capture failed: " + "e".repeat(500)).slice(0, 200))
})

test("only literal addresses and safe device ids reach the panel", () => {
  const status = Model.parseStatus(JSON.stringify({
    installed: true,
    daemon: true,
    devices: [
      { ip: "192.168.1.20", id: "--pair; reboot" },
      { ip: "fe80::1c2d:3e4f", id: "AA:BB" },
      { name: "host", ip: "tv.local" },
      { name: "flag", ip: "-socket" },
      { name: "range", ip: "999.1.1.1" },
      { name: "none" }
    ],
    streams: [{ device: "x", device_ip: "$(reboot)", state: "streaming" }]
  }))
  assert.deepEqual(status.devices.map((d) => [d.ip, d.id]), [["192.168.1.20", ""], ["fe80::1c2d:3e4f", "AA:BB"]])
  assert.deepEqual(status.streams, [])
})

test("an unknown state is treated as idle and the list sizes are capped", () => {
  const devices = []
  for (let i = 0; i < 100; i++) devices.push({ name: "tv" + i, ip: "10.0.0." + (i + 1) })
  const streams = [{ device: "TV", device_ip: "10.0.0.9", state: "exploding" }]
  const status = Model.parseStatus(JSON.stringify({ installed: true, daemon: true, devices, streams }))
  assert.equal(status.streams[0].state, "idle")
  assert.equal(status.devices.length, 32)
})

test("streams stay first even when discovery loses a receiver or repeats an address", () => {
  const devices = [{ ip: "10.0.0.4" }, { name: "dup", ip: "10.0.0.4" }, { name: "TV", ip: "10.0.0.9" }]
  const streams = [{ device: "Den", device_ip: "10.0.0.7" }, { device_ip: "10.0.0.9", state: "streaming" }]
  const status = Model.parseStatus(JSON.stringify({ devices, streams }))
  assert.deepEqual(Model.rows(status).map(row => row.name), ["Den", "TV", "10.0.0.4"])
})

test("a failed action reports the helper's reason as bounded plain text", () => {
  assert.equal(Model.actionError('{"ok":false}'), "failed")
  assert.equal(Model.actionError('{"ok":false,"error":"doubletake is not\\ninstalled"}'), "doubletake is not installed")
  assert.equal(Model.actionError('{"ok":false,"error":"' + "e".repeat(500) + '"}').length, 200)
})
