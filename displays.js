import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.DBusConnection.prototype, 'call');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

export const DISPLAY_CONFIG = 'org.gnome.Mutter.DisplayConfig';
export const DISPLAY_PATH = '/org/gnome/Mutter/DisplayConfig';

function property(properties, name) {
    return properties[name]?.deepUnpack();
}

export function parseDisplays(monitors) {
    const displays = [];
    for (const [[connector, , product], modes, properties] of monitors) {
        const mode = modes.find(entry => property(entry[6], 'is-current'));
        if (!mode)
            continue;

        const builtin = property(properties, 'is-builtin') ?? false;
        const name = property(properties, 'display-name') ||
            (builtin ? 'Laptop display' : product || connector);
        const refresh = Number(mode[3].toFixed(2));
        const variable = property(mode[6], 'refresh-rate-mode') === 'variable';
        displays.push({connector, builtin, name, refresh, variable});
    }

    for (const display of displays) {
        const duplicate = displays.filter(other => other.name === display.name).length > 1;
        display.label = duplicate ? `${display.name} · ${display.connector}` : display.name;
    }
    return displays.sort((a, b) =>
        Number(b.builtin) - Number(a.builtin) || a.connector.localeCompare(b.connector));
}

export async function readDisplays(cancellable) {
    const result = await Gio.DBus.session.call(
        DISPLAY_CONFIG, DISPLAY_PATH, DISPLAY_CONFIG, 'GetCurrentState',
        null, null, Gio.DBusCallFlags.NONE, 3000, cancellable);
    return parseDisplays(result.deepUnpack()[1]);
}

export async function readDdcBuses(connectors, cancellable) {
    const root = Gio.File.new_for_path('/sys/class/drm');
    const enumerator = await root.enumerate_children_async(
        'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_DEFAULT, cancellable);
    const buses = new Map();
    try {
        for (;;) {
            const files = await enumerator.next_files_async(32, GLib.PRIORITY_DEFAULT, cancellable);
            if (files.length === 0)
                break;

            for (const info of files) {
                const name = info.get_name();
                const kernelName = name.match(/^card\d+-(.+)$/)?.[1];
                // Mutter uses HDMI-1 where DRM commonly uses HDMI-A-1.
                const connector = connectors.find(output =>
                    output === kernelName || output === kernelName?.replace(/^HDMI-A-/, 'HDMI-'));
                if (!connector)
                    continue;

                const link = root.get_child(name).get_child('ddc');
                let bus = null;
                try {
                    const linkInfo = await link.query_info_async(
                        'standard::symlink-target', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                        GLib.PRIORITY_DEFAULT, cancellable);
                    bus = linkInfo.get_symlink_target()?.match(/(?:^|\/)i2c-(\d+)\/?$/)?.[1] ?? null;
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                        throw error;
                }
                // Duplicate connector names across GPUs cannot be routed safely.
                buses.set(connector, buses.has(connector) ? null : bus);
            }
        }
    } finally {
        await enumerator.close_async(GLib.PRIORITY_DEFAULT, null);
    }

    const used = [...buses.values()];
    for (const [connector, bus] of buses) {
        if (bus !== null && used.filter(other => other === bus).length > 1)
            buses.set(connector, null);
    }
    return buses;
}

export function parseBrightness(output) {
    const match = output.match(/^VCP\s+10\s+C\s+(\d+)\s+(\d+)\s*$/im);
    const current = Number(match?.[1]);
    const maximum = Number(match?.[2]);
    if (!Number.isSafeInteger(maximum) || maximum < 1 || current > maximum)
        throw new Error('DDC brightness unavailable');
    return {current, maximum};
}

export async function runDdc(binary, bus, args, cancellable) {
    const device = Gio.File.new_for_path(`/dev/i2c-${bus}`);
    await device.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT, cancellable);
    if (cancellable.is_cancelled())
        throw new Error('DDC command cancelled');

    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    launcher.setenv('LC_ALL', 'C', true);
    const process = launcher.spawnv([binary, '--bus', bus, ...args]);

    const cancelId = cancellable.connect(() => process.force_exit());
    let timedOut = false;
    let timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4000, () => {
        timeout = 0;
        timedOut = true;
        process.force_exit();
        return GLib.SOURCE_REMOVE;
    });
    try {
        const [out, err] = await process.communicate_utf8_async(null, null);
        if (timedOut || cancellable.is_cancelled() || !process.get_successful())
            throw new Error(timedOut ? 'DDC command timed out' : (err.trim() || out.trim()));
        return out;
    } finally {
        if (timeout)
            GLib.source_remove(timeout);
        if (cancelId)
            cancellable.disconnect(cancelId);
    }
}
