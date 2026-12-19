import QtQuick
import QtTest

TestCase {
  name: "Service"

  readonly property string tv: "10.0.0.9"
  readonly property string ok: '{"ok": true}'

  property var service: null
  property var status: null
  property var action: null
  property var watchdog: null

  function init() {
    var component = Qt.createComponent(Qt.resolvedUrl("../Service.qml"))
    verify(component.status === Component.Ready, component.errorString())
    service = component.createObject(null)
    status = findChild(service, "statusProcess")
    action = findChild(service, "actionProcess")
    watchdog = findChild(service, "watchdog")
    verify(status, "statusProcess found")
    verify(action, "actionProcess found")
    verify(watchdog, "watchdog found")
  }

  function cleanup() {
    service.destroy()
    service = status = action = watchdog = null
  }

  function completeAndAwaitNext(text) {
    var started = action.runs.length
    action.complete(text === undefined ? ok : text)
    tryVerify(function() { return action.runs.length === started + 1 }, 1000, "next action started")
  }

  function report(streams, devices) {
    status.complete(JSON.stringify({ installed: true, daemon: true, devices: devices || [], streams: streams }))
    service.refresh()
  }

  function test_the_first_waiting_receiver_is_the_prompt_and_gets_the_answer() {
    report([
      { device: "Living Room", device_ip: tv, state: "streaming" },
      { device: "Kitchen", device_ip: "10.0.0.6", state: "connecting" },
      { device: "Den", device_ip: "10.0.0.7", state: "pin_required", credential_kind: "pin" },
      { device: "Office", device_ip: "10.0.0.8", state: "pin_required", credential_kind: "password" }
    ])
    compare(service.prompt.ip, "10.0.0.7")
    compare(service.prompt.name, "Den")
    compare(service.promptKind, "pin")
    compare(service.promptMaxLength, 4)
    verify(service.answer("6842"))
    compare(service.busyIp, "10.0.0.7")
    compare(action.runs, [["answer", "10.0.0.7"]])
    tryVerify(function() { return action.stdin[0] === "6842\n" }, 1000, "code sent")
  }

  function test_a_password_prompt_takes_one_line_of_up_to_128_characters() {
    report([{ device: "Living Room", device_ip: tv, state: "pin_required", credential_kind: "password" }])
    compare(service.promptKind, "password")
    compare(service.promptMaxLength, 128)
    var longest = new Array(129).join("x")
    compare(service.answer(longest + "x"), false)
    compare(service.answer("open\nsesame"), false)
    verify(service.answer(longest))
    compare(action.runs, [["answer", tv]])
  }

  function test_a_receiver_that_names_no_kind_is_asked_for_a_pin() {
    report([{ device: "Living Room", device_ip: tv, state: "pin_required" }])
    compare(service.promptKind, "pin")
    compare(service.promptMaxLength, 4)
    compare(service.answer("hunter2"), false)
    verify(service.answer("6842"))
  }

  function test_a_queued_code_still_goes_to_its_receiver_after_another_starts_waiting() {
    report([{ device: "Living Room", device_ip: tv, state: "pin_required", credential_kind: "pin" }])
    service.disconnectAll()
    verify(service.answer("6842"))
    report([
      { device: "Den", device_ip: "10.0.0.7", state: "pin_required", credential_kind: "pin" },
      { device: "Living Room", device_ip: tv, state: "pin_required", credential_kind: "pin" }
    ])
    compare(service.prompt.ip, "10.0.0.7")
    completeAndAwaitNext()
    compare(action.runs[1], ["answer", tv])
    tryVerify(function() { return action.stdin[1] === "6842\n" }, 1000, "code sent")
    action.complete(ok)
    service.cancelPrompt()
    tryVerify(function() { return action.runs.length === 3 }, 1000, "cancel started")
    compare(action.runs[2], ["disconnect", "10.0.0.7"])
  }

  function test_cancelling_with_nothing_waiting_does_nothing() {
    report([{ device: "Living Room", device_ip: tv, state: "streaming" }])
    compare(service.prompt, null)
    service.cancelPrompt()
    wait(50)
    compare(action.runs, [])
  }

  function test_toggling_connects_an_idle_receiver_and_drops_any_other() {
    service.toggleReceiver({ ip: tv, id: "AA:BB", state: "idle" }, "61000-61010", "8000")
    compare(action.runs, [["connect", tv, "61000-61010", "8000", "1000", "AA:BB"]])
    var live = ["discovering", "connecting", "pin_required", "streaming"]
    for (var i = 0; i < live.length; i++) service.toggleReceiver({ ip: "10.0.0." + (i + 1), state: live[i] })
    for (var n = 0; n < live.length; n++) completeAndAwaitNext()
    action.complete(ok)
    compare(action.runs.slice(1), [
      ["disconnect", "10.0.0.1"], ["disconnect", "10.0.0.2"], ["disconnect", "10.0.0.3"], ["disconnect", "10.0.0.4"]
    ])
    service.toggleReceiver(null)
    wait(50)
    compare(action.runs.length, 5)
  }

  function test_toggling_acts_on_the_row_as_drawn_even_after_a_newer_status() {
    report([], [{ name: "Living Room", ip: tv }])
    var drawn = service.rows[0]
    compare(drawn.state, "idle")
    report([{ device: "Living Room", device_ip: tv, state: "streaming" }], [{ name: "Living Room", ip: tv }])
    compare(service.rows[0].state, "streaming")
    service.toggleReceiver(drawn, "61000-61010", "8000")
    compare(action.runs, [["connect", tv, "61000-61010", "8000", "1000"]])
  }

  function test_status_probe_fills_the_panel_and_survives_an_unreadable_answer() {
    compare(status.runs, [["status"]])
    compare(service.loaded, false)

    status.complete(JSON.stringify({
      installed: true, daemon: true,
      devices: [{ name: "Living Room", ip: tv }, { name: "Den", ip: "10.0.0.7" }],
      streams: [
        { device: "Living Room", device_ip: tv, state: "streaming" },
        { device: "Den", device_ip: "10.0.0.7", state: "connecting" }
      ]
    }))
    compare(service.loaded, true)
    compare(service.installed, true)
    compare(service.daemon, true)
    compare(service.rows.length, 2)
    compare(service.mirroring, true)
    compare(service.mirrorName, "Living Room")
    compare(service.pending, true)

    service.refresh()
    compare(status.runs.length, 2)
    status.complete("not json")
    compare(service.loaded, true)
    compare(service.daemon, true)
    compare(service.rows.length, 2)
    compare(service.mirrorName, "Living Room")
    compare(service.pending, true)
  }

  function test_actions_run_one_at_a_time_in_order() {
    service.connectTo(tv, "61000-61010")
    service.disconnectFrom(tv)
    service.disconnectAll()
    compare(action.runs, [["connect", tv, "61000-61010", "12000", "1000"]])
    compare(service.busyIp, tv)
    completeAndAwaitNext()
    compare(service.busyIp, tv)
    completeAndAwaitNext()
    action.complete(ok)
    compare(service.busyIp, "")
    compare(action.runs, [["connect", tv, "61000-61010", "12000", "1000"], ["disconnect", tv], ["disconnect"]])
  }

  function test_at_most_eight_actions_wait_behind_the_running_one() {
    service.disconnectAll()
    for (var i = 1; i <= 9; i++) service.disconnectFrom("10.0.0." + i)
    for (var n = 0; n < 8; n++) completeAndAwaitNext()
    action.complete(ok)
    wait(50)
    compare(action.runs.length, 9)
    compare(action.runs[1], ["disconnect", "10.0.0.1"])
    compare(action.runs[8], ["disconnect", "10.0.0.8"])
  }

  function test_a_code_the_full_queue_drops_is_not_reported_as_sent() {
    report([{ device: "Living Room", device_ip: tv, state: "pin_required", credential_kind: "pin" }])
    service.disconnectAll()
    for (var i = 1; i <= 8; i++) service.disconnectFrom("10.0.0." + i)
    compare(service.answer("6842"), false)
    for (var n = 0; n < 8; n++) completeAndAwaitNext()
    action.complete(ok)
    wait(50)
    compare(action.runs.length, 9)
    compare(action.runs[8], ["disconnect", "10.0.0.8"])
    compare(action.stdin.join(""), "")
  }

  function test_result_waits_for_both_output_and_exit() {
    service.connectTo(tv)
    action.endOutput('{"ok": false, "error": "receiver refused"}')
    compare(service.error, "")
    action.exitWith(1)
    compare(service.error, "receiver refused")
  }

  function test_result_waits_for_both_in_the_unobserved_exit_first_order() {
    service.connectTo(tv)
    action.exitWith(1)
    compare(service.error, "")
    action.endOutput("")
    compare(service.error, "failed")
  }

  function test_a_bitrate_and_latency_from_the_panel_reach_the_helper_and_stick() {
    service.watch("61000-61010", "0", "250")
    compare(action.runs, [["up", "61000-61010", "0", "250"]])
    action.complete(ok)
    service.connectTo(tv)
    tryVerify(function() { return action.runs.length === 2 }, 1000, "connect started")
    compare(action.runs[1], ["connect", tv, "61000-61010", "0", "250"])
  }

  function test_daemon_runs_while_any_panel_is_open_and_stops_quietly() {
    service.watch("61000-61010")
    service.watch("61000-61010")
    compare(service.watchers, 2)
    compare(action.runs, [["up", "61000-61010", "12000", "1000"]])
    completeAndAwaitNext('{"ok": false, "error": "port busy"}')
    compare(service.error, "port busy")
    action.complete(ok)
    compare(service.error, "")

    service.connectTo(tv)
    action.complete('{"ok": false, "error": "receiver refused"}')
    service.unwatch()
    compare(service.watchers, 1)
    wait(50)
    compare(action.runs.length, 3)
    service.unwatch()
    compare(service.watchers, 0)
    compare(action.runs[3], ["down"])
    action.complete('{"ok": false, "error": "down failed"}')
    compare(service.error, "receiver refused")
  }

  function test_code_goes_to_its_own_run_over_stdin_never_argv() {
    report([{ device: "Living Room", device_ip: tv, state: "pin_required", credential_kind: "pin" }])
    service.disconnectAll()
    service.disconnectFrom("10.0.0.7")
    verify(service.answer("6842"))
    compare(service.busyIp, tv)
    service.disconnectFrom(tv)
    completeAndAwaitNext()
    completeAndAwaitNext()
    compare(action.runs[2], ["answer", tv])
    tryVerify(function() { return action.stdin[2] === "6842\n" }, 1000, "code sent")
    completeAndAwaitNext()
    action.complete(ok)
    compare(action.stdin, ["", "", "6842\n", ""])
  }

  function test_invalid_requests_never_reach_the_helper() {
    service.connectTo("10.0.0.999")
    compare(service.answer("6842"), false, "nothing is waiting for a code")
    report([{ device: "Living Room", device_ip: tv, state: "pin_required", credential_kind: "pin" }])
    compare(service.answer("12345"), false)
    compare(service.answer("68a2"), false)
    compare(service.busyIp, "")
    compare(action.runs, [])
  }

  function test_stuck_action_is_stopped_and_the_next_waits_for_it_to_exit() {
    service.connectTo(tv)
    service.disconnectAll()
    verify(watchdog.running)
    watchdog.triggered()
    verify(action.stopRequested)
    compare(service.error, "failed")
    wait(50)
    compare(action.runs.length, 1)
    action.endOutput("")
    action.exitWith(15, true)
    tryVerify(function() { return action.runs.length === 2 }, 1000)
    compare(action.runs[1], ["disconnect"])
  }

  function test_action_finishing_during_a_probe_gets_a_new_live_answer() {
    service.disconnectAll()
    action.complete(ok)
    status.complete('{"installed":true,"daemon":true,"streams":[]}')
    tryCompare(status, "running", true)
    compare(status.runs.length, 2)
  }

  function test_poll_uses_only_fresh_supervisor_status() {
    var file = findChild(service, "statusFile")
    var timer = findChild(service, "poll")
    verify(file && timer)
    var idle = '{"installed":true,"daemon":true,"streams":[],"devices":[]}'
    status.complete(idle)
    wait(10)
    var live = { installed: true, daemon: true, devices: [], sampledAt: Date.now(),
                 streams: [{ device_ip: tv, state: "pin_required" }] }
    file.contents = JSON.stringify(live)
    timer.triggered()
    compare(status.runs.length, 1)
    compare(service.prompt.ip, tv)

    service.cancelPrompt()
    action.complete(ok)
    compare(status.runs.length, 2)
    wait(10)
    live.sampledAt = Date.now()
    file.contents = JSON.stringify(live)
    wait(10)
    status.complete(idle)
    timer.triggered()
    compare(service.prompt, null)
    verify(status.running)
    status.complete(idle)

    file.contents = "not json"
    timer.triggered()
    verify(status.running)
    compare(service.prompt, null)
  }
}
