# omarchy-airplay

An [Omarchy](https://omarchy.org/) bar widget that mirrors your desktop to an Apple TV or other AirPlay receiver. Click the cast icon in the bar, pick a receiver, and your screen and sound go to the TV. Pick it again, or right-click the icon, to stop.

It wraps [doubletake](https://github.com/omarroth/doubletake), which does the AirPlay mirroring.

<img src="docs/screenshot.png" alt="The AirPlay panel open from the bar, mirroring to Living Room, with Bedroom and Studio listed as other receivers" width="453">

## Requirements

- Omarchy 4.5 or later
- doubletake 0.7 and the GStreamer plugins it needs:

  ```sh
  yay -S doubletake-bin
  sudo pacman -S --needed gst-plugin-va gst-plugins-ugly gst-libav gst-plugin-pipewire
  ```

- Your firewall must let the receiver connect back on the widget's port range (default `60000-60010`, TCP and UDP). With ufw, replace the address with your Apple TV's:

  ```sh
  sudo ufw allow proto tcp from 192.0.2.10 to any port 60000:60010
  sudo ufw allow proto udp from 192.0.2.10 to any port 60000:60010
  ```

## Install

```sh
omarchy plugin add https://github.com/aryan-binazir/omarchy-airplay.git --enable
omarchy bar move aryan-binazir.airplay --section right
```

The widget is part of the Omarchy shell, so it is there after every login.

## Use

- **Left click** opens the receiver list. Click a receiver to mirror to it; click it again to stop. Picking a different receiver moves the mirror there.
- **Right click** stops mirroring.
- The first time you mirror to an Apple TV it shows a 4-digit code; type it into the panel.
- Each time you start mirroring, a screen-share picker asks what to share: a screen, a window or a region.
- The TV plays about a second behind your screen, so a Wi-Fi stall does not end the mirror. If doubletake still drops it for falling behind, the widget starts it again by itself; after starting it again five times in five minutes it leaves it stopped. If the restarted mirror has not begun within 30 seconds, for instance because the screen picker is waiting for you again, the widget stops it and sound returns to your previous output; so does sound when the mirror comes back without audio. A mirror the TV ends is left stopped.
- Only receivers that take a screen are listed, once each; speakers that only take audio are left out. doubletake now and then reports a TV as a speaker for a few seconds; a receiver the widget has remembered stays listed through that.
- The panel lists the receivers it found last time straight away, and corrects the list once the search has run. A receiver picked before then is mirrored to once the search has found it at the same address.
- While mirroring, sound plays on the TV only. When mirroring stops, sound goes back to the output you had before. If you pick another output while mirroring, that choice is kept.

The doubletake daemon runs only while the panel is open or something is being mirrored, in a user unit named `omarchy-airplay.service`. Once the panel is closed it stops as soon as mirroring ends, and in any case after five minutes without mirroring. If doubletake's own `doubletake.service` is running, the widget leaves it alone and asks you to stop it.

## Settings

They live in the widget's entry in `~/.config/omarchy/shell.json`:

- `portRange` sets the local ports the receiver connects back to (at least three ports).
- `bitrate` is the video bitrate in kbps, 12000 by default; lower it on a weak network. `0` lets doubletake adapt it to the network, which on Wi-Fi tends to settle near 1000 and look soft. A change applies the next time the daemon starts.
- `latency` is how far the TV plays behind your screen, in milliseconds, 1000 by default and at most 2000. doubletake drops a mirror once the receiver falls further behind than this, so a lower value is more responsive and a higher one survives longer stalls. `0` is doubletake's own 250. A change applies the next time the daemon starts.

## Development

```sh
make test
```

This parses `manifest.json` and `i18n/en.json` with `jq`, then runs the node tests. The tests run the real helper against fake `doubletake`, `pactl` and `systemd` programs, so they never touch a receiver or your sound settings. Last, `Service.qml` runs under Qt 6's `qmltestrunner` (from `qt6-declarative`) against a fake `Quickshell.Io` in `tests/qml`, offscreen, so no window opens.

## License

MIT
