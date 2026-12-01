import QtQuick
import Quickshell.Io
import "Model.js" as Model

// One instance per shell, shared by the widget on every monitor, so a click is
// carried out once and the daemon is polled once. Everything that changes the
// system goes through bin/airplay-ctl, one action at a time; this object only
// reads its answers.
Item {
  id: root

  readonly property string helper: decodeURIComponent(String(Qt.resolvedUrl("bin/airplay-ctl")).replace(/^file:\/\//, ""))

  // False until the helper has answered once.
  property bool loaded: false
  property var snapshot: Model.parseStatus("{}")
  property string snapshotKey: ""
  readonly property var rows: Model.rows(snapshot)
  readonly property bool installed: snapshot.installed
  readonly property bool daemon: snapshot.daemon
  readonly property bool mirroring: firstWith(["streaming"]) !== null
  readonly property bool pending: firstWith(["connecting", "pin_required"]) !== null
  readonly property string mirrorName: {
    var row = firstWith(["streaming"])
    return row ? row.name : ""
  }

  // The receiver waiting for a code, if any. A receiver that does not say
  // which kind it wants is asked for an on-screen PIN.
  readonly property var prompt: firstWith(["pin_required"])
  readonly property string promptKind: prompt && prompt.credentialKind === "password" ? "password" : "pin"
  readonly property int promptMaxLength: Model.credentialMaxLength(promptKind)

  // "" when the last action worked, its reason otherwise.
  property string lastError: ""
  readonly property string error: lastError !== "" ? lastError : snapshot.error

  property string portRange: "60000-60010"
  property string bitrate: "12000"
  // Open panels. The daemon is only kept up while one is open or a receiver
  // is being mirrored to.
  property int watchers: 0
  property var queue: []
  property string busyIp: ""

  function firstWith(states) {
    for (var i = 0; i < rows.length; i++)
      if (states.indexOf(rows[i].state) !== -1) return rows[i]
    return null
  }

  function refresh() {
    if (!statusProcess.running) statusProcess.running = true
  }

  // An unreadable answer leaves the last known state in place. An unchanged
  // one is dropped, so the panel's rows are not rebuilt on every poll.
  function applyStatus(text) {
    var parsed = Model.parseStatus(String(text || ""))
    if (!parsed.ok) return
    loaded = true
    var key = JSON.stringify(parsed)
    if (key === snapshotKey) return
    snapshotKey = key
    snapshot = parsed
  }

  function enqueue(args, secret, quiet) {
    if (queue.length >= 8) return false
    queue = queue.concat([{ args: args, secret: secret || "", quiet: quiet === true }])
    pump()
    return true
  }

  function pump() {
    if (actionProcess.running || queue.length === 0) return
    var next = queue[0]
    queue = queue.slice(1)
    actionProcess.quiet = next.quiet
    actionProcess.secret = next.secret
    actionProcess.exitSeen = false
    actionProcess.outputSeen = false
    actionProcess.output = ""
    actionProcess.command = [helper].concat(next.args)
    actionProcess.running = true
    watchdog.restart()
  }

  // Exit and end-of-output arrive in no fixed order; wait for both.
  function settle() {
    if (!actionProcess.exitSeen || !actionProcess.outputSeen) return
    finish(Model.actionError(actionProcess.output))
  }

  function finish(problem) {
    watchdog.stop()
    actionProcess.exitSeen = false
    actionProcess.outputSeen = false
    actionProcess.secret = ""
    if (!actionProcess.quiet) lastError = problem
    if (queue.length === 0) busyIp = ""
    refresh()
    Qt.callLater(pump)
  }

  // What the daemon is started with. A running daemon keeps what it has.
  function configure(ports, rate) {
    if (ports) portRange = String(ports)
    if (rate !== undefined) bitrate = String(rate)
  }

  function watch(ports, rate) {
    configure(ports, rate)
    watchers += 1
    lastError = ""
    enqueue(["up", portRange, bitrate])
    refresh()
  }

  function unwatch() {
    watchers = Math.max(0, watchers - 1)
    if (watchers === 0) enqueue(["down"], "", true)
  }

  function connectTo(ip, ports, rate) {
    if (!Model.validTarget(ip)) return
    configure(ports, rate)
    busyIp = ip
    enqueue(["connect", ip, portRange, bitrate])
  }

  // Acts on the row as the panel drew it, so a click is never turned around
  // by a status that arrived after it.
  function toggleReceiver(row, ports, rate) {
    if (!row) return
    if (row.state === "idle") connectTo(row.ip, ports, rate)
    else disconnectFrom(row.ip)
  }

  // False when the code was not taken, so the panel keeps what was typed.
  function answer(value) {
    if (!prompt || !Model.credentialValid(promptKind, value)) return false
    busyIp = prompt.ip
    return enqueue(["answer", prompt.ip], value)
  }

  // Declining a code drops the receiver that asked for it.
  function cancelPrompt() {
    if (prompt) disconnectFrom(prompt.ip)
  }

  function disconnectFrom(ip) {
    if (!Model.validTarget(ip)) return
    enqueue(["disconnect", ip])
  }

  function disconnectAll() {
    enqueue(["disconnect"])
  }

  // A probe on load finds a mirror that outlived a shell restart.
  Component.onCompleted: refresh()

  Timer {
    interval: root.watchers > 0 ? 2000 : 5000
    repeat: true
    running: root.watchers > 0 || root.daemon
    onTriggered: root.refresh()
  }

  Timer {
    id: watchdog
    objectName: "watchdog"
    interval: 30000
    onTriggered: {
      if (actionProcess.running) actionProcess.running = false
      root.finish("failed")
    }
  }

  Process {
    id: statusProcess
    objectName: "statusProcess"
    command: [root.helper, "status"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.applyStatus(text)
    }
  }

  Process {
    id: actionProcess
    objectName: "actionProcess"

    property string secret: ""
    property bool quiet: false
    property bool exitSeen: false
    property bool outputSeen: false
    property string output: ""

    // A code goes over stdin, never argv.
    stdinEnabled: true
    onStarted: {
      if (secret !== "") write(secret + "\n")
      secret = ""
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        actionProcess.output = text
        actionProcess.outputSeen = true
        root.settle()
      }
    }
    onExited: function(exitCode) {
      actionProcess.exitSeen = true
      root.settle()
    }
  }
}
