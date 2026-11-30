# Monitor Brightness

A GNOME Shell 51 Wayland extension for controlling laptop and external display brightness from the top bar. The sun icon opens a list of active displays with their applied refresh rates and individual brightness controls. If a display uses variable refresh, the widget shows the selected mode's rate with a VRR label.

## Install

Run from this directory in your GNOME session as your regular user.

```sh
uuid="$(python3 -c 'import json; print(json.load(open("metadata.json"))["uuid"])')"
extension_dir="$HOME/.local/share/gnome-shell/extensions/$uuid"
install -d "$extension_dir"
install -m 644 metadata.json extension.js displays.js brightnessQueue.js stylesheet.css "$extension_dir/"
```

Log out and back in so GNOME Shell loads the new extension or updated code, then run:

```sh
gnome-extensions enable "$(python3 -c 'import json; print(json.load(open("metadata.json"))["uuid"])')"
```

The laptop uses GNOME's per-display brightness control. External brightness requires `ddcutil` 3 and a DDC/CI-capable connection. Enable DDC/CI in the monitor's on-screen settings if the monitor has that option. Check external brightness from a regular terminal in your GNOME session:

```sh
ddcutil detect
ddcutil --bus 2 --terse getvcp 10
```

Replace `2` with the I²C bus number for your monitor from `ddcutil detect`. If the device is missing, check whether the system exposes the `i2c-dev` device nodes. If access is denied, check that your distribution's ddcutil udev rules grant your desktop session access to the GPU's I²C device. The widget uses the connector's kernel-provided DDC bus mapping. Some dock, adapter, and monitor combinations expose no usable route.

## Check behavior

- Open the sun menu and compare each refresh rate with **Settings → Displays**. Change the active mode and check that the value updates.
- Use the laptop's brightness keys with the popup open. Drag the laptop slider and confirm that brightness changes.
- Drag an external slider and release it. Confirm that the monitor previews the change and reaches the final value. Repeat with two monitors and check that each slider controls its own display.
- Unplug or reconnect a monitor while the popup is open. Reopen the popup after restoring DDC/CI if a row shows brightness unavailable.
- Try Tab, the arrow keys, Escape, and click-away dismissal.

## Disable and remove

```sh
uuid="$(python3 -c 'import json; print(json.load(open("metadata.json"))["uuid"])')"
gnome-extensions disable "$(python3 -c 'import json; print(json.load(open("metadata.json"))["uuid"])')"
gnome-extensions uninstall "$(python3 -c 'import json; print(json.load(open("metadata.json"))["uuid"])')"
```

## Build a GNOME Extensions submission

Set `url` in `metadata.json` to the public GitHub repository and use a UUID namespace you control. Keep `shell-version` limited to GNOME Shell releases you have tested. Then run:

```sh
./package.sh
```

The submission archive is written to `dist/<uuid>.zip` with the extension files at the archive root. Upload that ZIP at <https://extensions.gnome.org/upload/>.
