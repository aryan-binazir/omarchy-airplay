// doubletake 0.7 marks a receiver that takes a screen as audio-only for a scan
// now and then, and lists one that has two addresses once per address.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { sandbox, waitFor, sleep } = require("./harness.js")
const Model = require("../Model.js")

const PORTS = "61000-61010"
const TV = { name: "Living Room", model: "AppleTV14,1", ip: "10.0.0.9", port: 7000, device_id: "AA:BB", screen: true }
const BEDROOM = { name: "Bedroom", model: "AppleTV11,1", ip: "10.0.0.7", port: 7000, device_id: "CC:DD", screen: true }
const SPEAKER = { name: "Kitchen", model: "AudioAccessory5,1", ip: "10.0.0.3", port: 7000, device_id: "EE:FF", audio_only: true }
const flapped = (device) => ({ ...device, audio_only: true })
const SETTLED = { OMARCHY_AIRPLAY_SETTLE: "0.1" }
const FELL_BEHIND = "2026/12/12 10:10:16 [daemon] stream error for 10.0.0.9: read h264 capture: broadcast sink backlog limit exceeded"

const names = (box, env) => box.ctl(["status"], "", env).json.devices.map((device) => device.name)
const connects = (box) => box.calls("requests").filter((request) => request.cmd === "connect")

async function settledDaemon(t, remembered, devices) {
  const box = sandbox(t)
  box.remember(remembered)
  await box.startDaemon({ devices })
  await sleep(150)
  return box
}

function service(t, env) {
  const box = sandbox(t)
  assert.deepEqual(box.ctl(["up"], "", { FAKE_NO_DEVICES: "1", ...env }).json, { ok: true })
  return box
}

test("a receiver known to take a screen stays listed through scans that mark it audio-only", async (t) => {
  const box = await settledDaemon(t, [TV], [SPEAKER, TV, BEDROOM])
  assert.deepEqual(names(box, SETTLED), ["Living Room", "Bedroom"])
  box.setDaemon({ devices: [SPEAKER, flapped(TV), BEDROOM] })
  assert.deepEqual(names(box, SETTLED), ["Living Room", "Bedroom"])
  box.setDaemon({ devices: [SPEAKER, flapped(TV), flapped(BEDROOM)] })
  assert.deepEqual(names(box, SETTLED), ["Living Room"])
})

test("a receiver never seen to take a screen stays hidden while it is audio-only", async (t) => {
  const nameless = { name: "Den", model: "AudioAccessory6,1", ip: "10.0.0.4", port: 7000, device_id: "", audio_only: true }
  const box = await settledDaemon(t, [TV, { ...BEDROOM, device_id: "" }], [SPEAKER, nameless, TV])
  assert.deepEqual(names(box, SETTLED), ["Living Room"])
  assert.match(box.ctl(["connect", SPEAKER.ip, PORTS, "8000", "1000", SPEAKER.device_id]).json.error, /not found/)
  assert.match(box.ctl(["connect", nameless.ip, PORTS]).json.error, /not found/)
  assert.deepEqual(connects(box), [])
})

test("a row picked during such a scan is mirrored to, and still only as the receiver it named", async (t) => {
  const box = await settledDaemon(t, [TV], [SPEAKER, flapped(TV)])
  const other = box.ctl(["connect", TV.ip, PORTS, "8000", "1000", "CC:DD"], "", SETTLED)
  assert.match(other.json.error, /another receiver/)
  assert.deepEqual(box.ctl(["connect", TV.ip, PORTS, "8000", "1000", TV.device_id], "", SETTLED).json, { ok: true })
  assert.deepEqual(connects(box), [{ cmd: "connect", target: TV.ip, device_id: TV.device_id, port: 7000 }])
})

test("a dropped mirror is started again during such a scan", async (t) => {
  const box = service(t, { OMARCHY_AIRPLAY_SETTLE: "60" })
  box.remember([TV])
  fs.writeFileSync(box.socketPath.replace("daemon.sock", "picked"), JSON.stringify({ address: TV.ip, device_id: TV.device_id }))
  const stream = { device: "TV", device_ip: TV.ip, state: "streaming", has_audio: false }
  box.setDaemon({ streams: [stream], devices: [TV] })
  await sleep(300)
  box.setDaemon({ streams: [], log: FELL_BEHIND, devices: [flapped(TV)] })
  await waitFor(() => connects(box).length === 1 && box.daemon().streams.length === 1, "the mirror to come back")
  assert.deepEqual(connects(box), [{ cmd: "connect", target: TV.ip, device_id: TV.device_id, port: 7000 }])
})

test("such a scan does not thin the receivers remembered", async (t) => {
  const box = service(t, { OMARCHY_AIRPLAY_SETTLE: "0.2", OMARCHY_AIRPLAY_REMEMBER: "0.2" })
  box.setDaemon({ devices: [SPEAKER, TV, BEDROOM] })
  await waitFor(() => (box.remembered() || []).length === 2, "both receivers to be remembered")
  box.setDaemon({ devices: [SPEAKER, flapped(TV)] })
  await waitFor(() => box.remembered().length === 1, "the receiver that is gone to be forgotten")
  assert.deepEqual(box.remembered().map((device) => device.name), ["Living Room"])
})

test("a receiver is remembered as soon as it is first seen to take a screen", async (t) => {
  const box = service(t, { OMARCHY_AIRPLAY_SETTLE: "0.2" })
  box.setDaemon({ devices: [TV] })
  await waitFor(() => box.remembered(), "the first receiver to be remembered")
  await sleep(300)
  box.setDaemon({ devices: [TV, SPEAKER, BEDROOM] })
  await waitFor(() => box.remembered().length === 2, "the second receiver to be remembered")
  box.setDaemon({ devices: [TV, SPEAKER, flapped(BEDROOM)] })
  assert.deepEqual(names(box), ["Living Room", "Bedroom"])
})

test("a receiver whose address changed is listed once, at the address discovery found", async (t) => {
  const box = sandbox(t)
  box.remember([TV, BEDROOM])
  await box.startDaemon({ devices: [{ ...TV, ip: "10.0.0.40" }] })
  const result = box.ctl(["status"])
  assert.deepEqual(result.json.devices.map((device) => [device.name, device.ip]), [["Living Room", "10.0.0.40"], ["Bedroom", "10.0.0.7"]])
  assert.equal(Model.rows(Model.parseStatus(result.stdout)).length, 2)
})

test("a receiver discovery lists at two addresses is listed once", async (t) => {
  const box = await settledDaemon(t, [], [TV, { ...TV, ip: "10.0.0.40" }, BEDROOM])
  assert.deepEqual(box.ctl(["status"], "", SETTLED).json.devices.map((device) => device.ip), ["10.0.0.9", "10.0.0.7"])
})

test("the snapshot follows the mirror while the cache keeps discovery order", async (t) => {
  const env = { OMARCHY_AIRPLAY_SETTLE: "60" }
  const box = service(t, env)
  const second = { ...TV, ip: "10.0.0.40" }
  const old = { ...TV, name: "Den", device_id: "11:22" }
  box.remember([old, BEDROOM])
  const temporary = path.join(box.cache, "omarchy-airplay", "receivers.json.tmp")
  fs.mkdirSync(temporary)
  box.setDaemon({ devices: [TV, second], streams: [{ state: "streaming", device_ip: second.ip }] })

  async function check(addresses, remembered) {
    await box.checked()
    const file = path.join(path.dirname(box.socketPath), "status.json")
    const { sampledAt, ...snapshot } = JSON.parse(fs.readFileSync(file))
    assert.deepEqual(snapshot, box.ctl(["status"], "", env).json)
    assert.deepEqual(snapshot.devices.map(device => device.ip), addresses)
    assert.deepEqual(box.remembered(), remembered)
  }

  await check([second.ip, old.ip, BEDROOM.ip], [old, BEDROOM])
  fs.rmdirSync(temporary)
  await check([second.ip, BEDROOM.ip], [TV, BEDROOM])
})

test("receivers remembered by a version that also remembered speakers are not taken for screens", async (t) => {
  const { screen, ...legacyTv } = TV
  const { audio_only, ...legacySpeaker } = SPEAKER
  const box = await settledDaemon(t, [legacyTv, legacySpeaker], [SPEAKER, flapped(TV)])
  assert.deepEqual(names(box, SETTLED), [])
  assert.match(box.ctl(["connect", SPEAKER.ip, PORTS, "8000", "1000", SPEAKER.device_id], "", SETTLED).json.error, /not found/)
  assert.deepEqual(connects(box), [])
})

test("a receiver listed at two addresses can be mirrored to at either, and its row follows the mirror", async (t) => {
  const second = { ...TV, ip: "10.0.0.40" }
  const box = await settledDaemon(t, [], [{ ...TV, ip: "fe80::1%wlan0" }, TV, second])
  assert.deepEqual(box.ctl(["status"], "", SETTLED).json.devices.map((device) => device.ip), [TV.ip])
  assert.deepEqual(box.ctl(["connect", second.ip, PORTS, "8000", "1000", TV.device_id], "", SETTLED).json, { ok: true })
  const result = box.ctl(["status"], "", SETTLED)
  assert.deepEqual(Model.rows(Model.parseStatus(result.stdout)).map((row) => [row.ip, row.id, row.state]), [[second.ip, TV.device_id, "streaming"]])
})

test("a receiver without a device id is not hidden by a remembered one of the same name", async (t) => {
  const box = sandbox(t)
  box.remember([TV])
  await box.startDaemon({ devices: [{ name: TV.name, ip: "10.0.0.40", port: 7000 }] })
  assert.deepEqual(box.ctl(["status"]).json.devices.map((device) => device.ip), ["10.0.0.40", TV.ip])
})

test("a second entry for a receiver that lacks its device id is left out", async (t) => {
  const partial = { name: TV.name, ip: "10.0.0.40", port: 7000 }
  const den = { name: "Den", ip: "10.0.0.4", port: 7000 }
  const box = await settledDaemon(t, [], [partial, den, { ...den, ip: "10.0.0.5" }, TV])
  assert.deepEqual(box.ctl(["status"], "", SETTLED).json.devices.map((device) => device.ip), ["10.0.0.4", "10.0.0.5", "10.0.0.9"])
})

test("the widget shows one row per receiver even when a status lists it at two addresses", () => {
  const status = Model.parseStatus(JSON.stringify({
    installed: true, daemon: true, state: "idle", error: "", streams: [],
    devices: [
      { name: "iMac", model: "Mac16,3", ip: "10.0.0.33", id: "AA:BB" },
      { name: "iMac", model: "Mac16,3", ip: "10.0.0.40", id: "AA:BB" },
      { name: "Den", model: "", ip: "10.0.0.4", id: "" },
      { name: "Loft", model: "", ip: "10.0.0.5", id: "" },
      { name: "Odd", model: "", ip: "10.0.0.6", id: "constructor" }
    ]
  }))
  assert.deepEqual(Model.rows(status).map((row) => row.ip), ["10.0.0.33", "10.0.0.4", "10.0.0.5", "10.0.0.6"])
})
