import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {BrightnessQueue} from './brightnessQueue.js';
import {
    DISPLAY_CONFIG, DISPLAY_PATH, parseBrightness, readDdcBuses, readDisplays, runDdc,
} from './displays.js';

class DisplayRow {
    constructor(display, menu) {
        const {label, builtin, refresh, variable} = display;
        this.display = display;
        this.cancellable = new Gio.Cancellable();

        this.item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this.item.add_style_class_name('monitor-brightness-row');
        menu.addMenuItem(this.item);

        const icon = new St.Icon({
            icon_name: builtin ? 'shell-display-built-in-only-symbolic' : 'video-display-symbolic',
            style_class: 'monitor-brightness-icon',
            y_align: Clutter.ActorAlign.START,
        });
        this.item.add_child(icon);

        const content = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'monitor-brightness-content',
            x_expand: true,
        });
        this.item.add_child(content);

        const title = new St.BoxLayout({style_class: 'monitor-brightness-title'});
        const name = new St.Label({text: label, x_expand: true});
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        title.add_child(name);
        title.add_child(new St.Label({
            text: `${refresh} Hz${variable ? ' · VRR' : ''}`,
            style_class: 'monitor-brightness-rate',
        }));
        content.add_child(title);

        this._controls = new St.BoxLayout({style_class: 'monitor-brightness-controls'});
        this._slider = new Slider(0);
        this._slider.accessible_name = `${label} brightness`;
        this._controls.add_child(this._slider);
        this._percentage = new St.Label({
            style_class: 'monitor-brightness-percentage',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._controls.add_child(this._percentage);
        content.add_child(this._controls);

        this._status = new St.Label({style_class: 'monitor-brightness-status'});
        this._status.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        content.add_child(this._status);
        this._sliderValueSignal = this._slider.connect('notify::value', () => {
            this._showPercentage();
            if (!this._syncing)
                this._setBrightness?.(this._slider.value, !this._dragging);
        });
        this._sliderDragBeginSignal = this._slider.connect('drag-begin', () => {
            this._dragging = true;
        });
        this._sliderDragEndSignal = this._slider.connect('drag-end', () => {
            this._dragging = false;
            this._queue?.request(Math.round(this._slider.value * this._maximum), true);
        });
        this.showStatus('Reading brightness…');
    }

    _showPercentage() {
        this._percentage.text = `${Math.round(this._slider.value * 100)}%`;
    }

    _showBrightness(value) {
        this._syncing = true;
        this._slider.value = value;
        this._syncing = false;
        this._showPercentage();
        this._status.hide();
        this._controls.show();
    }

    showStatus(text) {
        this._controls.hide();
        this._status.text = text;
        this._status.show();
    }

    bindLaptop(scales) {
        const scale = scales.find(candidate => {
            const monitors = candidate.monitor.get_monitors();
            const backlights = monitors.filter(monitor => monitor.is_active() && monitor.get_backlight());
            return backlights.length === 1 &&
                backlights[0].get_connector() === this.display.connector;
        });

        if (!scale) {
            this.showStatus('Laptop brightness unavailable');
            return;
        }

        this._setBrightness = value => {
            scale.value = value;
        };
        scale.connectObject('notify::value', () => this._showBrightness(scale.value), this.item);
        this._showBrightness(scale.value);
    }

    async refreshExternal(binary, bus) {
        if (this.cancellable.is_cancelled() || this._reading || this._dragging || this._queue?.busy)
            return;

        this._queue?.stop();
        this._queue = null;
        this._setBrightness = null;
        if (!binary || bus == null) {
            this.showStatus(binary ? 'No DDC/CI route' : 'Install ddcutil to control brightness');
            return;
        }

        this._reading = true;
        // Keep the last value visible during a refresh, with input suspended
        // until the hardware range is known again.
        this._slider.reactive = false;
        this._slider.can_focus = false;
        try {
            const output = await runDdc(binary, bus, ['--terse', 'getvcp', '10'], this.cancellable);
            const {current, maximum} = parseBrightness(output);
            if (this.cancellable.is_cancelled())
                return;

            this._maximum = maximum;
            this._queue = new BrightnessQueue(
                value => runDdc(binary, bus, ['--skip-ddc-checks', 'setvcp', '10', String(value)],
                    this.cancellable),
                error => this._ddcError(error, 'Brightness update failed'),
                current);
            this._setBrightness = (value, final) => {
                this._queue.request(Math.round(value * this._maximum), final);
            };
            this._slider.reactive = true;
            this._slider.can_focus = true;
            this._showBrightness(current / maximum);
        } catch (error) {
            this._ddcError(error, 'DDC/CI brightness unavailable');
        } finally {
            this._reading = false;
        }
    }

    _ddcError(error, status) {
        if (this.cancellable.is_cancelled())
            return;

        this._setBrightness = null;
        this.showStatus(status);
        console.debug(`Monitor Brightness (${this.display.connector}): ${error.message}`);
    }

    destroy() {
        this._queue?.stop();
        this._queue = null;
        this.cancellable.cancel();
        this._slider.disconnect(this._sliderValueSignal);
        this._slider.disconnect(this._sliderDragBeginSignal);
        this._slider.disconnect(this._sliderDragEndSignal);
        this._percentage.destroy();
        this._slider.destroy();
        this._controls.destroy();
        this._status.destroy();
        this.item.destroy();
        this._sliderValueSignal = 0;
        this._sliderDragBeginSignal = 0;
        this._sliderDragEndSignal = 0;
        this._setBrightness = null;
        this._percentage = null;
        this._slider = null;
        this._controls = null;
        this._status = null;
        this.item = null;
        this.display = null;
    }
}

export default class MonitorBrightnessExtension extends Extension {
    enable() {
        this._rows = [];
        this._manager = Main.brightnessManager;
        this._stylesheet = this.dir.get_child('stylesheet.css');
        Main.themeManager.loadStylesheet(this._stylesheet);

        this._button = new PanelMenu.Button(0.5, 'Monitor Brightness');
        this._button.add_child(new St.Icon({
            icon_name: 'display-brightness-symbolic',
            style_class: 'system-status-icon',
        }));
        this._menu = this._button.menu;
        this._menu.actor.add_style_class_name('monitor-brightness-popup');
        this._placeholder = new PopupMenu.PopupMenuItem('Reading displays…', {reactive: false});
        this._menu.addMenuItem(this._placeholder);
        this._menuOpenSignal = this._menu.connect('open-state-changed', (_menu, open) => {
            if (!open || this._layoutRequest)
                return;
            if (this._displayReadFailed)
                this._reloadDisplays();
            else
                void this._refreshExternal();
        });
        Main.panel.addToStatusArea(this.uuid, this._button, 0, 'right');

        this._displaySignal = Gio.DBus.session.signal_subscribe(
            DISPLAY_CONFIG, DISPLAY_CONFIG, 'MonitorsChanged', DISPLAY_PATH,
            null, Gio.DBusSignalFlags.NONE, () => this._reloadDisplays());
        this._reloadDisplays();
    }

    _reloadDisplays() {
        if (!this._button)
            return;

        this._layoutRequest?.cancel();
        this._externalRequest?.cancel();
        this._externalRequest = null;
        this._clearRows();
        this._placeholder.label.text = 'Reading displays…';
        this._placeholder.show();

        const request = new Gio.Cancellable();
        this._layoutRequest = request;
        void this._loadDisplays(request);
    }

    async _loadDisplays(request) {
        try {
            const displays = await readDisplays(request);
            if (request.is_cancelled())
                return;

            this._displayReadFailed = false;
            this._rows = displays.map(display => new DisplayRow(display, this._menu));
            for (const row of this._rows) {
                if (row.display.builtin)
                    row.bindLaptop(this._manager.scales);
                else
                    row.showStatus('Checking DDC/CI…');
            }
            this._placeholder.visible = this._rows.length === 0;
            this._placeholder.label.text = 'No active displays';
            if (this._menu.isOpen)
                void this._refreshExternal();
        } catch (error) {
            if (!request.is_cancelled()) {
                this._displayReadFailed = true;
                this._clearRows();
                this._placeholder.label.text = 'Display information unavailable';
                this._placeholder.show();
                console.debug(`Monitor Brightness: ${error.message}`);
            }
        } finally {
            if (this._layoutRequest === request)
                this._layoutRequest = null;
        }
    }

    async _refreshExternal() {
        const rows = this._rows.filter(row => !row.display.builtin);
        if (rows.length === 0 || this._externalRequest)
            return;

        const request = new Gio.Cancellable();
        this._externalRequest = request;
        try {
            const binary = GLib.find_program_in_path('ddcutil');
            const connectors = rows.map(row => row.display.connector);
            const buses = binary ? await readDdcBuses(connectors, request) : new Map();
            if (!request.is_cancelled())
                await Promise.all(rows.map(row => row.refreshExternal(binary, buses.get(row.display.connector))));
        } catch (error) {
            if (!request.is_cancelled()) {
                for (const row of rows)
                    row.showStatus('DDC/CI route unavailable');
                console.debug(`Monitor Brightness: ${error.message}`);
            }
        } finally {
            if (this._externalRequest === request)
                this._externalRequest = null;
        }
    }

    _clearRows() {
        for (const row of this._rows)
            row.destroy();
        this._rows = [];
    }

    disable() {
        Gio.DBus.session.signal_unsubscribe(this._displaySignal);
        this._displaySignal = 0;
        this._layoutRequest?.cancel();
        this._layoutRequest = null;
        this._externalRequest?.cancel();
        this._externalRequest = null;
        this._clearRows();
        this._menu.disconnect(this._menuOpenSignal);
        this._menuOpenSignal = 0;
        this._placeholder.destroy();
        this._button.destroy();
        this._button = null;
        this._menu = null;
        this._placeholder = null;
        this._manager = null;
        Main.themeManager.unloadStylesheet(this._stylesheet);
        this._stylesheet = null;
    }
}
