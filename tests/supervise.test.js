const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { sandbox, waitFor, sleep } = require("./harness.js")

const SPEAKERS = { index: 1, name: "speakers" }
const MIRROR = { index: 2, name: "doubletake" }
const HEADPHONES = { index: 3, name: "headphones" }
const browser = (sink) => ({ index: 5, sink, properties: { "application.name": "Firefox" } })
const tuning = { index: 6, sink: 1, properties: { "media.name": "speaker tuning output" } }
const mirrorTo = (extra = {}) => ({ streams: [{ device: "TV", device_ip: "10.0.0.9", state: "streaming", has_audio: true, ...extra }] })

const sinkOf = (box, input) => box.sound().inputs.find((entry) => entry.index === input).sink
const routedTo = (box, name) => () => box.sound().default === name
const stopped = (box) => () => !box.alive("unit.pid") && !box.alive("doubletake.pid")
// A service stopped on request waits out the notice window first, in case the
// mirror was dropped. Tests of that stop cannot wait out the harness's long one.
const SHORT_NOTICE = { OMARCHY_AIRPLAY_NOTICE: "0.2" }
const wakeups = (pid) => Number(fs.readFileSync("/proc/" + pid + "/status", "utf8").match(/^voluntary_ctxt_switches:\s+(\d+)/m)[1])

function start(t, env = {}) {
  const box = sandbox(t)
  box.setSound({ default: "speakers", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(1), tuning] })
  assert.deepEqual(box.ctl(["up"], "", env).json, { ok: true })
  box.pick("10.0.0.9")
  return box
}

async function mirroringWithSound(t, env = {}) {
  const box = start(t, env)
  box.setDaemon(mirrorTo())
  await waitFor(routedTo(box, "doubletake"), "sound to follow the mirror")
  await waitFor(() => sinkOf(box, 5) === 2, "the browser to move to the TV")
  return box
}

test("sound follows the mirror to the TV, leaving audio processing where it is", async (t) => {
  const box = await mirroringWithSound(t)
  assert.equal(sinkOf(box, 5), 2)
  assert.equal(sinkOf(box, 6), 1)
})

test("sound returns to the previous output when mirroring stops", async (t) => {
  const box = await mirroringWithSound(t)
  box.setDaemon({ streams: [] })
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(() => sinkOf(box, 5) === 1, "the browser to return")
})

test("sound returns even when doubletake has already removed its output", async (t) => {
  const box = await mirroringWithSound(t)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, HEADPHONES], inputs: [browser(3), tuning] })
  box.setDaemon({ streams: [] })
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(() => sinkOf(box, 5) === 1, "the browser to return")
})

test("an output picked by hand while mirroring is kept afterwards", async (t) => {
  const box = await mirroringWithSound(t, SHORT_NOTICE)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(3), tuning] })
  await box.checked()
  assert.deepEqual(box.ctl(["down"]).json, { ok: true })
  box.setDaemon({ streams: [] })
  await waitFor(stopped(box), "the service to stop")
  assert.equal(box.sound().default, "headphones")
  assert.equal(sinkOf(box, 5), 3)
})

test("sound returns when the TV's output vanishes while still mirroring", async (t) => {
  const box = await mirroringWithSound(t)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, HEADPHONES], inputs: [browser(3), tuning] })
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(() => sinkOf(box, 5) === 1, "the browser to return")
})

test("an output picked by hand while mirroring is kept when the TV's output then vanishes", async (t) => {
  const box = await mirroringWithSound(t)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(3), tuning] })
  await box.checked()
  box.setSound({ default: "headphones", sinks: [SPEAKERS, HEADPHONES], inputs: [browser(3), tuning] })
  await box.checked()
  assert.equal(box.sound().default, "headphones")
  assert.equal(sinkOf(box, 5), 3)
})

test("a mirror without audio leaves sound alone", async (t) => {
  const box = start(t)
  box.setDaemon(mirrorTo({ has_audio: false }))
  await box.checked()
  assert.equal(box.sound().default, "speakers")
  assert.equal(sinkOf(box, 5), 1)
})

test("sound is left alone when it is unclear which output is doubletake's", async (t) => {
  const box = sandbox(t)
  const second = { index: 4, name: "doubletake_0123456789abcdef" }
  box.setSound({ default: "speakers", sinks: [SPEAKERS, MIRROR, second], inputs: [browser(1)] })
  box.ctl(["up"])
  box.setDaemon(mirrorTo())
  await box.checked()
  assert.equal(box.sound().default, "speakers")
})

test("stopping the service restores sound and ends the daemon", async (t) => {
  const box = await mirroringWithSound(t)
  box.signal("unit.pid", "SIGTERM")
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(stopped(box), "the service to stop")
  assert.equal(sinkOf(box, 5), 1)
})

test("sound is restored when doubletake dies", async (t) => {
  const box = await mirroringWithSound(t)
  box.signal("doubletake.pid", "SIGKILL")
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(() => !box.alive("unit.pid"), "the service to stop")
})

test("restore-audio puts sound back after the service was killed outright", async (t) => {
  const box = await mirroringWithSound(t)
  box.signal("unit.pid", "SIGKILL")
  await waitFor(() => !box.alive("unit.pid"), "the service to die")
  assert.equal(box.sound().default, "doubletake")

  assert.deepEqual(box.ctl(["restore-audio"]).json, { ok: true })
  assert.equal(box.sound().default, "speakers")
  assert.equal(sinkOf(box, 5), 1)

  box.setSound({ ...box.sound(), default: "headphones" })
  assert.deepEqual(box.ctl(["restore-audio"]).json, { ok: true })
  assert.equal(box.sound().default, "headphones")
})

test("a restore the sound server refuses is kept for the next attempt", async (t) => {
  const box = await mirroringWithSound(t)
  box.signal("unit.pid", "SIGKILL")
  await waitFor(() => !box.alive("unit.pid"), "the service to die")

  box.setSound({ ...box.sound(), fail: ["set-default-sink"] })
  assert.equal(box.ctl(["restore-audio"]).json.ok, false)
  box.setSound({ ...box.sound(), fail: [] })
  assert.deepEqual(box.ctl(["restore-audio"]).json, { ok: true })
  assert.equal(box.sound().default, "speakers")
})

test("starting the service first puts back sound left over from an unclean stop", async (t) => {
  const box = await mirroringWithSound(t)
  box.signal("unit.pid", "SIGKILL")
  box.signal("doubletake.pid", "SIGKILL")
  await waitFor(stopped(box), "everything to die")
  box.setDaemon({ streams: [] })
  assert.deepEqual(box.ctl(["up"]).json, { ok: true })
  await waitFor(routedTo(box, "speakers"), "sound to return")
})

test("the service stops itself once nothing has been mirrored for a while", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_IDLE: "0.5" })
  await waitFor(stopped(box), "the service to stop")
})

test("the service keeps running while a receiver is being mirrored to", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_IDLE: "1.5" })
  box.setDaemon(mirrorTo({ state: "pin_required", has_audio: false }))
  await sleep(3000)
  assert.equal(box.alive("unit.pid"), true)
  assert.equal(box.ctl(["status"]).json.daemon, true)
})

test("the service sleeps between checks instead of polling", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_TICK: "1", OMARCHY_AIRPLAY_IDLE: "60" })
  const unit = box.pid("unit.pid")
  await box.checked(1)
  const before = wakeups(unit)
  const began = Date.now()
  await box.checked(3)
  const woke = wakeups(unit) - before
  const took = Date.now() - began
  // Three more checks span at least two ticks, however late this test wakes.
  assert.ok(took >= 2000, "3 checks came in " + took + " ms")
  // A check costs a wakeup or two, and a few more each second it is stalled on
  // a loaded machine; polling the daemon through the tick costs over twenty a second.
  assert.ok(woke < took / 100, "woke " + woke + " times in " + took + " ms")
})

test("while sound stays on the TV, each check asks the sound server one question", async (t) => {
  const box = await mirroringWithSound(t)
  await box.checked()
  // Both counts from one moment: no check may land between reading the two.
  const counts = () => waitFor(() => {
    const checks = box.statusChecks()
    const asked = box.calls("pactl").length
    return box.statusChecks() === checks && { checks, asked }
  }, "a moment between checks")
  const before = await counts()
  await box.checked(6)
  const after = await counts()
  const checks = after.checks - before.checks
  const asked = after.asked - before.asked
  assert.ok(asked >= checks - 1 && asked <= checks + 1, asked + " sound server calls for " + checks + " checks")
})

test("once the last panel has closed, the service stops as soon as mirroring ends", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_IDLE: "60", ...SHORT_NOTICE })
  box.setDaemon(mirrorTo({ has_audio: false }))
  assert.deepEqual(box.ctl(["down"]).json, { ok: true })
  await box.checked()
  assert.equal(box.alive("unit.pid"), true)
  box.setDaemon({ streams: [] })
  await waitFor(stopped(box), "the service to stop")
})

test("opening a panel again keeps the service up after mirroring ends", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_IDLE: "60", ...SHORT_NOTICE })
  box.setDaemon(mirrorTo({ has_audio: false }))
  assert.deepEqual(box.ctl(["down"]).json, { ok: true })
  assert.deepEqual(box.ctl(["up"]).json, { ok: true })
  box.setDaemon({ streams: [] })
  // Long enough for a stop still asked for to have been acted on.
  await sleep(600)
  await box.checked()
  assert.equal(box.alive("unit.pid"), true)
  assert.equal(box.ctl(["status"]).json.daemon, true)
})

const FELL_BEHIND = "2026/12/12 10:10:16 [daemon] stream error for 10.0.0.9: read h264 capture: broadcast sink backlog limit exceeded"
const connects = (box) => box.calls("requests").filter((request) => request.cmd === "connect")
const mirrorIsBack = (box, count) => () => connects(box).length === count && box.daemon().streams.length === 1

test("a mirror doubletake dropped for falling behind is started again, with sound still on the TV", async (t) => {
  const box = await mirroringWithSound(t)
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await waitFor(mirrorIsBack(box, 1), "the mirror to come back")
  assert.deepEqual(connects(box), [{ cmd: "connect", target: "10.0.0.9", port: 7000 }])
  // Sound is routed afresh once the mirror is back, in case doubletake made a new output.
  const routings = () => box.calls("pactl").filter((call) => call.join(" ") === "move-sink-input 5 doubletake").length
  await waitFor(() => routings() === 2, "sound to be routed to the TV again")
  await waitFor(() => sinkOf(box, 5) === 2, "the browser to be back on the TV")
  assert.equal(box.sound().default, "doubletake")
})

test("a dropped mirror comes back after the last panel has closed", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_IDLE: "60" })
  box.setDaemon(mirrorTo({ has_audio: false }))
  assert.deepEqual(box.ctl(["down"]).json, { ok: true })
  await box.checked()
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await waitFor(mirrorIsBack(box, 1), "the mirror to come back")
  await box.checked()
  assert.equal(box.alive("unit.pid"), true)
})

test("a mirror the receiver ended, or one that was stopped, is not started again", async (t) => {
  const box = await mirroringWithSound(t)
  box.setDaemon({ streams: [], log: "2026/12/12 09:54:52 [daemon] stream error for 10.0.0.9: video data channel closed: EOF" })
  await waitFor(routedTo(box, "speakers"), "sound to return")
  box.setDaemon(mirrorTo())
  await box.checked()
  box.setDaemon({ streams: [] })
  await box.checked()
  assert.deepEqual(connects(box), [])
})

test("a dropped mirror that was stopped before it could be started again stays stopped", async (t) => {
  const box = await mirroringWithSound(t)
  box.setDaemon({ streams: [] })
  assert.deepEqual(box.ctl(["disconnect"]).json, { ok: true })
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await box.checked()
  assert.deepEqual(connects(box), [])

  assert.deepEqual(box.ctl(["connect", "10.0.0.9", "60000-60010"]).json, { ok: true })
  await box.checked()
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await waitFor(mirrorIsBack(box, 2), "a mirror picked again to be resumed")
})

test("a log line about a receiver that was not being mirrored to starts nothing", async (t) => {
  const box = start(t)
  box.setDaemon({ ...mirrorTo({ has_audio: false }), log: FELL_BEHIND.replace("10.0.0.9", "10.0.0.66") })
  await box.checked()
  box.setDaemon({ streams: [], log: "2026/12/12 10:10:16 [daemon] connected to stream error for 10.0.0.9: backlog limit exceeded" })
  await box.checked()
  assert.deepEqual(connects(box), [])
})

test("an output picked by hand is kept when a dropped mirror comes back", async (t) => {
  const box = await mirroringWithSound(t)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(3), tuning] })
  await box.checked()
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await waitFor(mirrorIsBack(box, 1), "the mirror to come back")
  await box.checked()
  assert.equal(box.sound().default, "headphones")
  assert.equal(sinkOf(box, 5), 3)
})

test("a resumed mirror whose receiver asks for a code is ended, and sound returns", async (t) => {
  const box = await mirroringWithSound(t)
  // The receiver asks as soon as the mirror is started again: were the code
  // asked for by a later change of state, the service might first see it streaming.
  box.setDaemon({ streams: [], log: FELL_BEHIND, connect_as: { state: "pin_required", has_audio: false } })
  await waitFor(() => connects(box).length === 1, "the mirror to be started again")
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(() => box.calls("requests").some((request) => request.cmd === "disconnect"), "the waiting receiver to be let go")
  assert.deepEqual(box.calls("requests").filter((request) => request.cmd === "disconnect"), [{ cmd: "disconnect", target: "10.0.0.9" }])
  await waitFor(() => box.daemon().streams.length === 0, "the receiver to be gone")
})

test("stopping another receiver does not keep a dropped mirror from coming back", async (t) => {
  const box = start(t)
  box.setDaemon(mirrorTo({ has_audio: false }))
  assert.deepEqual(box.ctl(["disconnect", "10.0.0.8"]).json, { ok: true })
  await box.checked()
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await waitFor(mirrorIsBack(box, 1), "the mirror to come back")
})

test("picking another receiver ends any claim of the one that dropped", async (t) => {
  const box = start(t)
  box.setDaemon(mirrorTo({ has_audio: false }))
  await box.checked()
  box.pick("10.0.0.4")
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await box.checked()
  assert.deepEqual(connects(box), [])
})

test("a dropped mirror stays stopped when another receiver is stopped after it", async (t) => {
  const box = start(t)
  box.setDaemon(mirrorTo({ has_audio: false }))
  await box.checked()
  box.setDaemon({ streams: [] })
  assert.deepEqual(box.ctl(["disconnect", "10.0.0.9"]).json, { ok: true })
  assert.deepEqual(box.ctl(["disconnect", "10.0.0.8"]).json, { ok: true })
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await box.checked()
  assert.deepEqual(connects(box), [])
})

test("an output picked by hand just before the drop is kept when the mirror comes back", async (t) => {
  const box = await mirroringWithSound(t, { OMARCHY_AIRPLAY_TICK: "0.4" })
  box.setSound({ default: "headphones", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(3), tuning] })
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await waitFor(mirrorIsBack(box, 1), "the mirror to come back")
  await box.checked()
  assert.equal(box.sound().default, "headphones")
  assert.equal(sinkOf(box, 5), 3)
})

test("a service that has not settled yet adds what its first scan found to the receivers remembered", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_SETTLE: "60", FAKE_NO_DEVICES: "1" })
  box.remember([{ name: "Bedroom", model: "AppleTV11,1", ip: "10.0.0.7", device_id: "CC:DD" }])
  await sleep(200)
  box.setDaemon({ devices: [{ name: "Living Room", model: "AppleTV14,1", ip: "10.0.0.9", device_id: "AA:BB" }] })
  await waitFor(() => box.remembered().length === 2, "the first scan to be remembered")
  assert.deepEqual(box.remembered().map((device) => device.name), ["Living Room", "Bedroom"])
})

test("a dropped mirror is left stopped once discovery lists another receiver at its address", async (t) => {
  const box = start(t)
  fs.writeFileSync(box.socketPath.replace("daemon.sock", "picked"), JSON.stringify({ address: "10.0.0.9", device_id: "AA:BB" }))
  box.setDaemon({ ...mirrorTo({ has_audio: false }), devices: [{ name: "Other", ip: "10.0.0.9", device_id: "EE:FF" }] })
  await box.checked()
  box.setDaemon({ streams: [], log: FELL_BEHIND, devices: [{ name: "Other", ip: "10.0.0.9", device_id: "EE:FF" }] })
  await box.checked()
  assert.deepEqual(connects(box), [])
})

test("a mirror that keeps falling behind is given up on", async (t) => {
  const box = start(t)
  box.setDaemon(mirrorTo({ has_audio: false }))
  await box.checked()
  for (let attempt = 1; attempt <= 5; attempt++) {
    box.setDaemon({ streams: [], log: FELL_BEHIND })
    await waitFor(mirrorIsBack(box, attempt), "attempt " + attempt)
    await box.checked()
  }
  box.setDaemon({ streams: [], log: FELL_BEHIND })
  await box.checked()
  assert.equal(connects(box).length, 5)
})

test("a settled service remembers the receivers it found for next time", async (t) => {
  const box = start(t, { OMARCHY_AIRPLAY_SETTLE: "0.2", FAKE_NO_DEVICES: "1" })
  assert.equal(box.remembered(), null)
  box.setDaemon({ devices: [{ name: "Living Room", model: "AppleTV14,1", ip: "10.0.0.9", port: 7000 }, { name: "Host", ip: "tv.local" }] })
  await waitFor(() => box.remembered(), "the receivers to be remembered")
  assert.deepEqual(box.remembered(), [{ name: "Living Room", model: "AppleTV14,1", ip: "10.0.0.9", device_id: "", port: 7000, screen: true }])
})

// A resumed mirror that does not come back whole. The drop is given the shipped
// time to be noticed, so a loaded machine does not miss it.
const NOTICED = { OMARCHY_AIRPLAY_NOTICE: "3" }
const droppedThenResumedAs = async (box, connectAs) => {
  box.setDaemon({ streams: [], log: FELL_BEHIND, connect_as: connectAs })
  await waitFor(mirrorIsBack(box, 1), "the mirror to be started again")
}

test("a resumed mirror that never starts streaming is ended, sound returns, and the service idles out", async (t) => {
  const box = await mirroringWithSound(t, { ...NOTICED, OMARCHY_AIRPLAY_RESUME_WAIT: "0.5", OMARCHY_AIRPLAY_IDLE: "1.5" })
  await droppedThenResumedAs(box, { state: "connecting", has_audio: false })
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(() => sinkOf(box, 5) === 1, "the browser to return")
  await waitFor(() => box.daemon().streams.length === 0, "the stuck mirror to be let go")
  await waitFor(stopped(box), "the service to stop itself")
  assert.equal(connects(box).length, 1)
})

test("a resumed mirror still connecting is given time to start, with sound left on the TV", async (t) => {
  const box = await mirroringWithSound(t, { ...NOTICED, OMARCHY_AIRPLAY_RESUME_WAIT: "30" })
  await droppedThenResumedAs(box, { state: "connecting", has_audio: false })
  await sleep(500)
  assert.equal(box.sound().default, "doubletake")
  assert.equal(box.daemon().streams.length, 1)
})

test("a resumed mirror that comes back without audio returns sound to the previous output", async (t) => {
  const box = await mirroringWithSound(t, NOTICED)
  await droppedThenResumedAs(box, { state: "connecting", has_audio: false })
  await sleep(300)
  assert.equal(box.sound().default, "doubletake")
  box.setDaemon(mirrorTo({ has_audio: false }))
  await waitFor(routedTo(box, "speakers"), "sound to return")
  await waitFor(() => sinkOf(box, 5) === 1, "the browser to return")
  assert.equal(box.daemon().streams.length, 1)
})

test("a receiver picked again by hand is not ended by the wait of the resume before it", async (t) => {
  // Checks are slow enough for the stop and the new pick to fall between two of them.
  const box = await mirroringWithSound(t, { ...NOTICED, OMARCHY_AIRPLAY_TICK: "0.8", OMARCHY_AIRPLAY_RESUME_WAIT: "1" })
  await droppedThenResumedAs(box, { state: "connecting", has_audio: false })
  assert.deepEqual(box.ctl(["disconnect"]).json, { ok: true })
  assert.deepEqual(box.ctl(["connect", "10.0.0.9", "60000-60010"]).json, { ok: true })
  await sleep(2500)
  assert.equal(box.daemon().streams.length, 1)
})

test("an output picked by hand while a resume is pending is kept when the TV's output then vanishes", async (t) => {
  const box = await mirroringWithSound(t, { ...NOTICED, OMARCHY_AIRPLAY_RESUME_WAIT: "1" })
  await droppedThenResumedAs(box, { state: "connecting", has_audio: false })
  box.setSound({ default: "headphones", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(3), tuning] })
  await sleep(300)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, HEADPHONES], inputs: [browser(3), tuning] })
  await waitFor(() => box.daemon().streams.length === 0, "the stuck mirror to be let go")
  await sleep(300)
  assert.equal(box.sound().default, "headphones")
  assert.equal(sinkOf(box, 5), 3)
})

test("an output picked by hand is kept when a dropped mirror comes back without audio", async (t) => {
  const box = await mirroringWithSound(t, NOTICED)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(3), tuning] })
  await sleep(300)
  await droppedThenResumedAs(box, { has_audio: false })
  await sleep(500)
  assert.equal(box.sound().default, "headphones")
  assert.equal(sinkOf(box, 5), 3)
})

test("an output picked by hand is kept when a resumed mirror's audio starts after its video", async (t) => {
  const box = await mirroringWithSound(t, NOTICED)
  box.setSound({ default: "headphones", sinks: [SPEAKERS, MIRROR, HEADPHONES], inputs: [browser(3), tuning] })
  await sleep(300)
  await droppedThenResumedAs(box, { has_audio: false })
  await sleep(300)
  box.setDaemon(mirrorTo())
  await sleep(600)
  assert.equal(box.sound().default, "headphones")
  assert.equal(sinkOf(box, 5), 3)
})

test("the supervisor publishes live, bounded status and removes it when the daemon dies", async (t) => {
  const env = { FAKE_NO_DEVICES: "1", OMARCHY_AIRPLAY_SETTLE: "60" }
  const box = start(t, env)
  const file = path.join(path.dirname(box.socketPath), "status.json")
  box.remember([{ name: "Den", ip: "10.0.0.5" }])
  box.setDaemon({
    ...mirrorTo({ has_audio: false, credential: "private" }),
    devices: [{ name: "T".repeat(1000), ip: "10.0.0.9" }]
  })
  await box.checked()
  const { sampledAt, ...snapshot } = JSON.parse(fs.readFileSync(file, "utf8"))
  assert.ok(sampledAt > 0 && sampledAt <= Date.now())
  assert.deepEqual(snapshot, box.ctl(["status"], "", env).json)
  assert.equal("credential" in snapshot.streams[0], false)
  assert.deepEqual(snapshot.devices.map(d => d.name), ["T".repeat(160), "Den"])
  box.signal("doubletake.pid", "SIGKILL")
  await waitFor(stopped(box), "the supervisor to exit")
  assert.equal(fs.existsSync(file), false)
})

test("a failed discovery invalidates the snapshot while an empty scan is still published", async (t) => {
  const box = start(t, { FAKE_NO_DEVICES: "1" })
  const file = path.join(path.dirname(box.socketPath), "status.json")
  await waitFor(() => fs.existsSync(file), "the first snapshot")
  box.setDaemon({ devices: null })
  await box.checked()
  assert.equal(fs.existsSync(file), false)
  box.setDaemon({ devices: [] })
  await box.checked()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).devices, [])
})
