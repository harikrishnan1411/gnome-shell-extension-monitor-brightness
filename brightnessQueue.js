import GLib from 'gi://GLib';

const PREVIEW_INTERVAL_MS = 250;

// Integer hardware values enter the queue. Keep the latest request while the
// monitor is busy and let a release bypass the preview timer.
export class BrightnessQueue {
    constructor(write, onError, initialValue) {
        this._write = write;
        this._onError = onError;
        this._applied = initialValue;
        this._pending = null;
        this._running = false;
        this._timer = 0;
        this._lastStart = -Infinity;
        this._stopped = false;
    }

    get busy() {
        return this._running || this._pending !== null;
    }

    request(value, final) {
        if (this._stopped)
            return;

        this._pending = {value, final};
        this._dispatch();
    }

    stop() {
        this._stopped = true;
        this._pending = null;
        this._clearTimer();
    }

    _clearTimer() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
    }

    _dispatch() {
        if (this._running || this._pending === null)
            return;

        this._clearTimer();
        const {value, final} = this._pending;
        if (value === this._applied) {
            this._pending = null;
            return;
        }

        const now = GLib.get_monotonic_time() / 1000;
        const wait = Math.ceil(PREVIEW_INTERVAL_MS - (now - this._lastStart));
        if (!final && wait > 0) {
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
                this._timer = 0;
                this._dispatch();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        this._pending = null;
        this._lastStart = now;
        void this._commit(value);
    }

    async _commit(value) {
        this._running = true;
        try {
            await this._write(value);
            this._applied = value;
        } catch (error) {
            if (!this._stopped) {
                this.stop();
                this._onError(error);
            }
        } finally {
            this._running = false;
            this._dispatch();
        }
    }
}
