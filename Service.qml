import QtQuick
import QtCore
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

  readonly property var prompt: firstWith(["pin_required"])
  readonly property string promptKind: prompt && prompt.credentialKind === "password" ? "password" : "pin"
  readonly property int promptMaxLength: Model.credentialMaxLength(promptKind)

  // "" when the last action worked, its reason otherwise.
  property string lastError: ""
  readonly property string error: lastError !== "" ? lastError : snapshot.error

  property string portRange: "60000-60010"
  property string bitrate: "12000"
  property string latency: "1000"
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
  function applyStatus(text, since) {
    var parsed = Model.parseStatus(String(text || ""), since)
    if (!parsed.ok) return false
    loaded = true
    var key = JSON.stringify(parsed)
    if (key === snapshotKey) return true
    snapshotKey = key
    snapshot = parsed
    return true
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
    if (statusProcess.running) statusProcess.refreshAfterExit = true
    else refresh()
    Qt.callLater(pump)
  }

  // What the daemon is started with. A running daemon keeps what it has.
  function configure(ports, rate, lag) {
    if (ports) portRange = String(ports)
    if (rate !== undefined) bitrate = String(rate)
    if (lag !== undefined) latency = String(lag)
  }

  function watch(ports, rate, lag) {
    configure(ports, rate, lag)
    watchers += 1
    lastError = ""
    enqueue(["up", portRange, bitrate, latency])
    refresh()
  }

  function unwatch() {
    watchers = Math.max(0, watchers - 1)
    if (watchers === 0) enqueue(["down"], "", true)
  }

  // The device id is the one the row was drawn with: by the time it is
  // picked, another receiver may hold the address.
  function connectTo(ip, ports, rate, lag, deviceId) {
    if (!Model.validTarget(ip)) return
    configure(ports, rate, lag)
    busyIp = ip
    enqueue(["connect", ip, portRange, bitrate, latency].concat(deviceId ? [String(deviceId)] : []))
  }

  function toggleReceiver(row, ports, rate, lag) {
    if (!row) return
    if (row.state === "idle") connectTo(row.ip, ports, rate, lag, row.id)
    else disconnectFrom(row.ip)
  }

  function answer(value) {
    if (!prompt || !Model.credentialValid(promptKind, value)) return false
    busyIp = prompt.ip
    return enqueue(["answer", prompt.ip], value)
  }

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

  FileView {
    id: statusFile
    objectName: "statusFile"
    path: StandardPaths.writableLocation(StandardPaths.RuntimeLocation) + "/omarchy-airplay/status.json"
    printErrors: false
    blockAllReads: true
  }

  Timer {
    objectName: "poll"
    interval: root.watchers > 0 ? 2000 : 5000
    repeat: true
    running: root.watchers > 0 || root.daemon
    onTriggered: {
      if (statusProcess.running) return
      statusFile.reload()
      if (!root.applyStatus(statusFile.text(), statusProcess.lastReply)) root.refresh()
    }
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
    property bool refreshAfterExit: false
    property double lastReply: 0
    onExited: {
      if (!refreshAfterExit) return
      refreshAfterExit = false
      Qt.callLater(root.refresh)
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        // A sample taken while Python was starting can predate the live answer.
        statusProcess.lastReply = Date.now()
        root.applyStatus(text)
      }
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
