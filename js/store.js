// Per-model data (CMF, presets, annotations, measurements, setup) stored on the PC server
// as data/<model>.json, and polled so the PC and the headset stay in sync.

export function defaultData() {
  return {
    rev: 0,
    unit: 'auto',
    rot: [0, 0, 0],
    seat: null,
    eyeAboveSeat: 0.75,
    exposure: 1,
    cmf: {},
    activePreset: null,
    presets: [],
    annotations: [],
    measurements: [],
  };
}

export class Store {
  constructor(app) {
    this.app = app;
    this.key = null;
    this.timer = null;
    this.pending = false;
    this.inflight = false;
    this.polling = false;
    this.saveSeq = 0;
    this.lastRev = 0;
    this.id = Math.random().toString(36).slice(2, 10);
    this.online = true;
  }

  url(key = this.key) {
    return '/api/data/' + encodeURIComponent(key);
  }

  get local() {
    return this.app.mode !== 'server';
  }

  localKey(key = this.key) {
    return 'motovr.data.' + key;
  }

  async load(key) {
    clearTimeout(this.timer);
    if (this.pending) await this.flush();
    this.key = key;
    let d = null;
    try {
      if (this.local) {
        d = JSON.parse(localStorage.getItem(this.localKey()) || 'null');
      } else {
        const r = await fetch(this.url(), { cache: 'no-store' });
        if (r.ok) d = await r.json();
      }
    } catch (e) {
      console.warn('load data failed', e);
    }
    const data = Object.assign(defaultData(), d || {});
    this.lastRev = data.rev;
    return data;
  }

  save() {
    if (!this.key) return;
    this.pending = true;
    this.saveSeq++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }

  async flush() {
    if (!this.key || !this.pending) return;
    this.pending = false;
    const d = this.app.data;
    d.rev = Date.now();
    d.by = this.id;
    this.lastRev = d.rev;
    if (this.local) {
      try {
        localStorage.setItem(this.localKey(), JSON.stringify(d));
      } catch (e) {
        this.app.ui?.setStatus('儲存失敗：裝置儲存空間不足', true);
      }
      return;
    }
    this.inflight = true;
    try {
      const r = await fetch(this.url(), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(d),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      this.setOnline(true);
    } catch (e) {
      this.setOnline(false);
    } finally {
      this.inflight = false;
    }
  }

  setOnline(v) {
    if (v === this.online) return;
    this.online = v;
    this.app.emit('online', v);
  }

  /** Poll the server for changes made by another device (PC <-> headset). */
  startPolling(onRemote) {
    setInterval(async () => {
      if (this.local || !this.key || this.pending || this.inflight || this.polling) return;
      this.polling = true;
      const key = this.key;
      const seq = this.saveSeq;
      try {
        const r = await fetch(this.url(key), { cache: 'no-store' });
        if (r.ok) {
          const d = await r.json();
          this.setOnline(true);
          const stale = key !== this.key || seq !== this.saveSeq || this.pending || this.inflight;
          if (!stale && d && d.rev && d.rev !== this.lastRev && d.by !== this.id) {
            this.lastRev = d.rev;
            onRemote(d);
          }
        }
      } catch (e) {
        this.setOnline(false);
      } finally {
        this.polling = false;
      }
    }, 1500);
  }
}
