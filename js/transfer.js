// Wireless PC -> headset transfer of models (and their CMF settings).
//
// Pairing: the PC shows a 6-digit code (the PC stays awake; a headset taken off goes to sleep).
// The headset enters it and, through the PeerJS signalling server, hands the PC a random channel
// id and a random AES-256 key. Data then goes over HTTPS through a piping relay (ppng.io), which
// only passes bytes from one side to the other and stores nothing. Everything is encrypted in the
// browser with that key first, so the relay only ever sees ciphertext.
// HTTPS works on networks that block direct device-to-device (WebRTC) connections.

const PEER_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/+esm';
const RELAY = 'https://ppng.io';
const PREFIX = 'motovr-cmf-';

let peerModule = null;
async function PeerClass() {
  if (!peerModule) peerModule = await import(PEER_URL);
  return peerModule.Peer;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newCode = () => String(Math.floor(100000 + Math.random() * 900000));
export const fmtCode = (c) => `${c.slice(0, 3)} ${c.slice(3)}`;
const baseName = (n) => String(n).split('/').pop();
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const MB = (n) => (n / 1048576).toFixed(1);

function peerErrorText(e) {
  const t = e && e.type;
  if (t === 'peer-unavailable') return '找不到這個配對碼：請確認電腦上顯示的配對碼，且電腦的傳送畫面還開著。';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return '無法連到配對伺服器：請確認有連上網路。';
  if (t === 'browser-incompatible') return '這個瀏覽器不支援無線傳送。';
  return '連線錯誤：' + ((e && (e.message || e.type)) || e);
}

/** One XHR to the relay. PUT resolves once the other side has received everything. */
function xhr(method, url, body, onProgress, abortSignal) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.responseType = 'arraybuffer';
    const prog = (e) => onProgress && onProgress(e.loaded, e.lengthComputable ? e.total : 0);
    if (method === 'PUT') x.upload.onprogress = prog;
    else x.onprogress = prog;
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve(x.response) : reject(new Error('轉送伺服器回應 ' + x.status)));
    x.onerror = () => reject(new Error('無法連到轉送伺服器'));
    x.onabort = () => reject(Object.assign(new Error('已取消'), { aborted: true }));
    if (abortSignal) abortSignal.addEventListener('abort', () => x.abort(), { once: true });
    x.send(body ?? null);
  });
}

/** Encrypted, ordered message channel over the piping relay. Message = JSON header + optional binary.
 *  The sender always starts its upload first and then pings the receiver (`notify`, over the PeerJS
 *  signalling connection); the receiver only starts downloading after the ping. A download that is
 *  already waiting when the upload starts gets held up ~20 s by the relay, so we never do that. */
class RelayChannel {
  constructor(id, keyBytes, role, notify) {
    this.id = id;
    this.keyP = crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
    this.out = role === 'pc' ? 'd' : 'u';
    this.in = role === 'pc' ? 'u' : 'd';
    this.notify = notify;
    this.sendSeq = 0;
    this.recvSeq = 0;
    this.ready = new Set(); // sequence numbers the other side has announced
    this.waiter = null;
    this.abort = new AbortController();
  }

  /** Called when the other side announces message n. */
  notified(n) {
    this.ready.add(n);
    if (this.waiter && this.ready.has(this.recvSeq)) this.waiter();
  }

  waitReady() {
    if (this.ready.has(this.recvSeq)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiter = () => {
        this.waiter = null;
        resolve();
      };
      this.abort.signal.addEventListener('abort', () => reject(Object.assign(new Error('已取消'), { aborted: true })), { once: true });
    });
  }

  url(dir, n) {
    return `${RELAY}/${this.id}-${dir}-${n}`;
  }

  async send(header, data, onProgress) {
    const h = new TextEncoder().encode(JSON.stringify(header));
    const plain = new Uint8Array(4 + h.length + (data ? data.byteLength : 0));
    new DataView(plain.buffer).setUint32(0, h.length);
    plain.set(h, 4);
    if (data) plain.set(new Uint8Array(data), 4 + h.length);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.keyP, plain);
    const n = this.sendSeq++;
    const put = xhr('PUT', this.url(this.out, n), new Blob([iv, ct]), onProgress, this.abort.signal);
    // announce once the upload is under way (a large upload is held by the relay until the
    // receiver arrives; a small one may complete straight away) — exactly once either way
    let announced = false;
    const announce = () => {
      if (!announced) {
        announced = true;
        this.notify(n);
      }
    };
    const ping = setTimeout(announce, 300);
    try {
      await put;
    } finally {
      clearTimeout(ping);
    }
    announce();
  }

  /** Wait for the next message. Retries a dropped download on the same sequence number. */
  async recv(onProgress) {
    await this.waitReady();
    for (;;) {
      if (this.abort.signal.aborted) throw Object.assign(new Error('已取消'), { aborted: true });
      let buf;
      try {
        buf = await xhr('GET', this.url(this.in, this.recvSeq), null, onProgress, this.abort.signal);
      } catch (e) {
        if (e.aborted) throw e;
        await sleep(1500);
        continue;
      }
      this.recvSeq++;
      const bytes = new Uint8Array(buf);
      let plain;
      try {
        plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, await this.keyP, bytes.subarray(12)));
      } catch {
        throw new Error('資料驗證失敗（檔案損毀或配對錯誤），請重新配對');
      }
      const hl = new DataView(plain.buffer).getUint32(0);
      const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + hl)));
      return { header, data: plain.subarray(4 + hl) };
    }
  }

  close() {
    this.abort.abort();
  }
}

/** Tiny "message n is ready" signal, carried as metadata of a PeerJS connection request through
 *  the signalling server (no direct device-to-device link is needed or used). */
function ping(peer, target, n) {
  if (!peer || peer.destroyed) return;
  const c = peer.connect(target, { metadata: { n }, serialization: 'raw' });
  c.on('error', () => {});
  setTimeout(() => c.close(), 5000);
}

function takeMetadata(conn) {
  conn.on('error', () => {});
  setTimeout(() => conn.close(), 5000);
  return conn.metadata || {};
}

/** PC side: show a code, wait for the headset, send files to it. */
export class Sender {
  constructor(onState) {
    this.onState = onState; // ({ code, text, progress, connected, error, done, closed })
    this.peer = null;
    this.chan = null;
  }

  get connected() {
    return !!this.chan;
  }

  async start() {
    const Peer = await PeerClass();
    for (let attempt = 0; attempt < 4 && !this.peer; attempt++) {
      const code = newCode();
      const res = await new Promise((resolve) => {
        const peer = new Peer(PREFIX + code, { debug: 0 });
        peer.on('open', () => resolve(peer));
        peer.on('error', (e) => {
          if (this.peer !== peer) {
            peer.destroy();
            resolve(e.type === 'unavailable-id' ? null : e);
          }
        });
      });
      if (res && res.type && !res.id) throw new Error(peerErrorText(res));
      if (res) {
        this.peer = res;
        this.code = code;
      }
    }
    if (!this.peer) throw new Error('無法建立配對碼，請再試一次。');
    this.peer.on('disconnected', () => this.peer && !this.peer.destroyed && this.peer.reconnect());
    this.peer.on('connection', (conn) => this.onHeadset(conn));
    this.peer.on('error', (e) => console.warn('pairing server:', e.type || e));
    this.onState({ code: this.code, text: '等待頭盔輸入配對碼 …' });
  }

  async onHeadset(conn) {
    const m = takeMetadata(conn);
    if (m.n != null) return this.chan?.notified(m.n); // "message ready" ping from the headset
    if (m.v !== 2 || !m.relay || !m.key) return;
    this.chan?.close();
    const headset = conn.peer;
    const chan = new RelayChannel(m.relay, unb64(m.key), 'pc', (n) => ping(this.peer, headset, n));
    this.chan = null;
    this.onState({ code: this.code, text: '頭盔已連上，確認連線 …' });
    try {
      await chan.send({ t: 'hello' });
      this.chan = chan;
      this.onState({ code: this.code, text: '✓ 已連線到頭盔，可以傳送了', connected: true });
    } catch (e) {
      if (!e.aborted) this.onState({ code: this.code, text: '連線失敗：' + e.message, error: true });
    }
  }

  async request(header, data, label, size) {
    const chan = this.chan;
    if (!chan) throw new Error('尚未連線到頭盔');
    const t0 = performance.now();
    await chan.send(header, data, (loaded, total) => {
      const t = total || size || loaded;
      const mbps = loaded / 1048576 / Math.max(0.001, (performance.now() - t0) / 1000);
      this.onState({ code: this.code, text: `傳送 ${label} … ${MB(loaded)} / ${MB(t)} MB（${mbps.toFixed(1)} MB/s）`, progress: t ? loaded / t : 0, connected: true });
    });
    this.onState({ code: this.code, text: `等待頭盔儲存 ${label} …`, progress: 1, connected: true });
    const reply = await chan.recv();
    if (reply.header.t === 'error') throw new Error('頭盔：' + reply.header.message);
  }

  async sendFile(name, blob, settings) {
    name = baseName(name);
    const data = await blob.arrayBuffer();
    await this.request({ t: 'file', name, size: data.byteLength, settings: settings || null }, data, name, data.byteLength);
    this.onState({ code: this.code, text: `✓ 已傳送 ${name}，頭盔已開啟這台車`, connected: true, done: true });
  }

  async sendSettings(model, data) {
    await this.request({ t: 'settings', model: baseName(model), data }, null, '設定');
    this.onState({ code: this.code, text: `✓ 已傳送「${baseName(model)}」的設定`, connected: true, done: true });
  }

  close() {
    this.chan?.close();
    this.chan = null;
    this.peer?.destroy();
    this.peer = null;
  }
}

/** Headset side: enter the PC's code, then receive and store whatever the PC sends. */
export class Receiver {
  constructor(app, onState) {
    this.app = app;
    this.onState = onState; // ({ text, progress, connected, error, done })
    this.peer = null;
    this.chan = null;
  }

  async connect(code) {
    this.stop();
    code = String(code).replace(/\D/g, '');
    if (code.length !== 6) throw new Error('配對碼是 6 位數字');
    const Peer = await PeerClass();
    this.onState({ text: '配對中 …' });
    const relay = 'motovr-' + hex(crypto.getRandomValues(new Uint8Array(16)));
    const key = crypto.getRandomValues(new Uint8Array(32));
    const pc = PREFIX + code;
    const peer = (this.peer = new Peer({ debug: 0 }));
    const chan = (this.chan = new RelayChannel(relay, key, 'hmd', (n) => ping(peer, pc, n)));
    peer.on('connection', (conn) => {
      const m = takeMetadata(conn);
      if (m.n != null) chan.notified(m.n); // "message ready" ping from the PC
    });
    peer.on('disconnected', () => !peer.destroyed && peer.reconnect());
    // first message from the PC proves the pairing worked; a wrong code errors out instead
    const hello = chan.recv();
    let paired = false;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('配對逾時：請確認電腦上的傳送畫面還開著，並再試一次。')), 30000);
      peer.on('error', (e) => {
        if (paired) return console.warn('pairing server:', e.type || e);
        clearTimeout(timer);
        reject(new Error(peerErrorText(e)));
      });
      peer.on('open', () => {
        const conn = peer.connect(pc, { metadata: { v: 2, relay, key: b64(key) }, serialization: 'raw' });
        conn.on('error', () => {}); // the direct link itself is not used
        setTimeout(() => conn.close(), 5000);
      });
      hello.then(() => {
        paired = true;
        clearTimeout(timer);
        resolve();
      }, reject);
    });
    this.onState({ text: '✓ 已連線到電腦，在電腦上按傳送即可', connected: true });
    this.loop(chan);
  }

  async loop(chan) {
    while (this.chan === chan) {
      let msg;
      try {
        msg = await chan.recv((loaded, total) => {
          if (total > 1048576) this.onState({ text: `接收中 … ${MB(loaded)} / ${MB(total)} MB`, progress: loaded / total, connected: true });
        });
      } catch (e) {
        if (e.aborted) return;
        this.onState({ text: '接收失敗：' + e.message, error: true, connected: true });
        await chan.send({ t: 'error', message: e.message }).catch(() => {});
        continue;
      }
      try {
        await this.handle(msg);
        await chan.send({ t: 'done' });
      } catch (e) {
        console.error(e);
        this.onState({ text: '接收失敗：' + (e.message || e), error: true, connected: true });
        await chan.send({ t: 'error', message: e.message || String(e) }).catch(() => {});
      }
    }
  }

  async handle({ header: h, data }) {
    if (h.t === 'file') {
      const name = baseName(h.name);
      if (data.byteLength !== h.size) throw new Error(`檔案不完整（${data.byteLength} / ${h.size} bytes）`);
      this.onState({ text: `儲存 ${name} 到此裝置 …`, progress: 1, connected: true });
      if (h.settings) this.storeSettings(name, h.settings);
      await this.app.addDeviceModels([new File([data], name, { type: 'model/gltf-binary' })]);
      this.onState({ text: `✓ 已收到並開啟 ${name}`, connected: true, done: true });
    } else if (h.t === 'settings') {
      const name = baseName(h.model);
      const app = this.app;
      if (app.modelKey === name) {
        app.applyRemoteData(h.data);
        app.save();
      } else this.storeSettings(name, h.data);
      this.onState({ text: `✓ 已收到「${name}」的設定`, connected: true, done: true });
    }
  }

  storeSettings(name, data) {
    try {
      localStorage.setItem('motovr.data.' + name, JSON.stringify(data));
    } catch (e) {
      console.warn('settings not stored', e);
    }
  }

  stop() {
    this.chan?.close();
    this.chan = null;
    this.peer?.destroy();
    this.peer = null;
  }
}
