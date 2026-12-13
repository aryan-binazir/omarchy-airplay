// Runs the real helper in a sandbox: PATH holds only the fakes, so no test can
// reach the installed doubletake, the sound server, or systemd.
const { spawn, spawnSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const CTL = path.join(__dirname, "..", "bin", "airplay-ctl")
const FAKES = path.join(__dirname, "fakes")

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// The timeout only bounds a failure: it is long so that a loaded machine,
// where one check can stall for seconds, does not turn slow into failed.
async function waitFor(check, what, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() > deadline) throw new Error("timed out waiting for " + what)
    await sleep(20)
  }
}

function sandbox(t, { without = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "airplay-"))
  const dir = (name) => {
    const made = path.join(root, name)
    fs.mkdirSync(made, { mode: 0o700 })
    return made
  }
  const run = dir("run")
  const log = dir("log")
  const bin = dir("bin")
  const config = dir("config")
  const cache = dir("cache")
  for (const fake of fs.readdirSync(FAKES)) {
    if (!without.includes(fake)) fs.symlinkSync(path.join(FAKES, fake), path.join(bin, fake))
  }

  const daemonState = path.join(root, "daemon.json")
  const pactlState = path.join(root, "pactl.json")
  const activeUnits = path.join(root, "units")
  fs.writeFileSync(daemonState, "{}")
  fs.writeFileSync(pactlState, JSON.stringify({ default: "speakers", sinks: [{ index: 1, name: "speakers" }], inputs: [] }))
  fs.writeFileSync(activeUnits, "")

  const env = {
    PATH: bin,
    XDG_RUNTIME_DIR: run,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
    FAKE_LOG: log,
    FAKE_DAEMON_STATE: daemonState,
    FAKE_PACTL_STATE: pactlState,
    FAKE_ACTIVE_UNITS: activeUnits,
    FAKE_SPAWN: "1",
    OMARCHY_AIRPLAY_TICK: "0.05",
    // Long, so a loaded machine cannot idle a service out from under a test.
    OMARCHY_AIRPLAY_IDLE: "60",
    OMARCHY_AIRPLAY_READY: "3",
    // A dropped mirror is resumed only if the service saw it streaming within
    // this window. A short one loses to a stalled check on a loaded machine.
    OMARCHY_AIRPLAY_NOTICE: "60",
    OMARCHY_AIRPLAY_CONFIRM: "0.6"
  }
  const socketPath = path.join(run, "omarchy-airplay", "daemon.sock")
  const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"))
  const pid = (name) => {
    try { return Number(fs.readFileSync(path.join(log, name), "utf8")) } catch (e) { return 0 }
  }
  // A pid of 0 or 1 would address this process group or init, so a missing or
  // malformed pid file must never reach process.kill.
  const signal = (name, sig) => {
    const target = pid(name)
    if (!Number.isInteger(target) || target <= 1) return false
    try { process.kill(target, sig); return true } catch (e) { return false }
  }
  const alive = (name) => signal(name, 0)
  // How often each log line was handed to the daemon, to tell when the
  // service has read them all.
  const logLines = {}
  const journal = () => {
    try { return fs.readFileSync(path.join(log, "unit.err"), "utf8") } catch (e) { return "" }
  }
  const logRelayed = () => Object.entries(logLines).every(([line, times]) => journal().split(line).length > times)

  t.after(() => {
    for (const name of ["unit.pid", "doubletake.pid"]) signal(name, "SIGKILL")
    fs.rmSync(root, { recursive: true, force: true })
  })

  return {
    config,
    cache,
    socketPath,
    alive,
    signal,
    pid,
    ctlPath: CTL,
    ctl(args, input = "", extraEnv = {}) {
      const result = spawnSync(CTL, args, { env: { ...env, ...extraEnv }, input, encoding: "utf8", timeout: 20000 })
      let json = null
      try { json = JSON.parse(result.stdout) } catch (e) { /* left null */ }
      return { status: result.status, json, stdout: result.stdout, stderr: result.stderr }
    },
    // Like the shell does it: the code is written to a stdin that stays open.
    ctlKeepingStdinOpen(args, input) {
      return new Promise((resolve) => {
        const child = spawn(CTL, args, { env, stdio: ["pipe", "pipe", "ignore"] })
        let stdout = ""
        let timedOut = false
        const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL") }, 3000)
        child.stdout.on("data", (chunk) => { stdout += chunk })
        child.on("close", () => {
          clearTimeout(timer)
          let json = null
          try { json = JSON.parse(stdout) } catch (e) { /* left null */ }
          resolve({ timedOut, json })
        })
        child.stdin.write(input)
      })
    },
    async startDaemon(state = {}) {
      fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 })
      spawn(path.join(bin, "doubletake"), ["-daemonize", "-socket", socketPath], { env, stdio: "ignore" }).unref()
      await waitFor(() => fs.existsSync(socketPath), "the fake daemon's socket")
      fs.writeFileSync(daemonState, JSON.stringify(state))
    },
    daemon: () => readJson(daemonState),
    // What `connect` leaves behind, for tests that fake a mirror in the daemon's state.
    pick(address) {
      fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(path.join(path.dirname(socketPath), "picked"), JSON.stringify({ address, device_id: "" }))
    },
    remembered() {
      try { return readJson(path.join(cache, "omarchy-airplay", "receivers.json")) } catch (e) { return null }
    },
    remember(devices) {
      fs.mkdirSync(path.join(cache, "omarchy-airplay"), { recursive: true })
      fs.writeFileSync(path.join(cache, "omarchy-airplay", "receivers.json"), JSON.stringify(devices))
    },
    // Renamed into place, so the daemon never reads a half-written state as an empty one.
    setDaemon(state) {
      if (state.log) logLines[state.log] = (logLines[state.log] || 0) + 1
      fs.writeFileSync(daemonState + ".new", JSON.stringify(state))
      fs.renameSync(daemonState + ".new", daemonState)
    },
    sound: () => readJson(pactlState),
    setSound: (state) => fs.writeFileSync(pactlState, JSON.stringify(state)),
    setActiveUnits: (units) => fs.writeFileSync(activeUnits, units.join("\n")),
    calls(name) {
      try {
        return fs.readFileSync(path.join(log, name + ".jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
      } catch (e) {
        return []
      }
    },
    statusChecks() {
      return this.calls("requests").filter((request) => request.cmd === "status").length
    },
    // Resolves once the service has acted on the daemon's and the sound
    // server's state as they are now, and on every log line the daemon was
    // given: its log reaches the service apart from its answers, and may
    // trail them. One check asks for the status at most
    // twice, so of five requests the first two may predate that state, the
    // next two belong to a check that saw it, and the fifth shows that check
    // is over. Pass a count to wait for that many requests instead.
    async checked(count = 5) {
      await waitFor(logRelayed, "the service to read the daemon's log")
      const target = this.statusChecks() + count
      await waitFor(() => this.statusChecks() >= target, "the service to check on the daemon")
    },
    daemonArgv: () => readJson(path.join(log, "doubletake.argv"))
  }
}

module.exports = { sandbox, waitFor, sleep }
