// Wireless PC -> headset transfer of models (and their CMF settings), browser to browser.
// The headset shows a 6-digit code; the PC connects with that code and streams the file over a
// WebRTC data channel. The file goes directly between the two devices (encrypted); only the
// pairing handshake passes through the free PeerJS signalling server. Nothing is stored online.
import { library } from './library.js';

const PEER_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/+esm';
const PREFIX = 'motovr-cmf-';
const CHUNK = 64 * 1024;
const HIGH_WATER = 4 * 1024 * 1024;
const CONNECT_TIMEOUT = 25000;

let peerModule = null;
async function PeerClass() {
  if (!peerModule) peerModule = await import(PEER_URL);
  return peerModule.Peer;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newCode = () => String(Math.floor(100000 + Math.random() * 900000));
export const fmtCode = (c) => `${c.slice(0, 3)} ${c.slice(3)}`;
const baseName = (n) => String(n).split('/').pop();

function peerErrorText(e) {
  const t = e && e.type;
  if (t === 'peer-unavailable') return '找不到這個配對碼：請確認頭盔上的配對碼，且頭盔的接收畫面還開著。';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return '無法連到配對伺服器：請確認有連上網路。';
  if (t === 'browser-incompatible') return '這個瀏覽器不支援無線傳送。';
  return '連線錯誤：' + ((e && (e.message || e.type)) || e);
}

/** Headset side: wait for a PC to connect, save received models into this device's library. */
export class Receiver {
  constructor(app, onState) {
    this.app = app;
    this.onState = onState; // ({ code, text, progress, error, done })
    this.peer = null;
  }

  async start() {
    const Peer = await PeerClass();
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = newCode();
      const ok = await new Promise((resolve) => {
        const peer = new Peer(PREFIX + code, { debug: 0 });
        peer.on('open', () => {
          this.peer = peer;
          this.code = code;
          resolve(true);
        });
        peer.on('error', (e) => {
          if (!this.peer) {
            peer.destroy();
            resolve(e.type === 'unavailable-id' ? false : e);
          } else this.onState({ text: peerErrorText(e), error: true });
        });
      });
      if (ok === true) break;
      if (ok !== false) throw new Error(peerErrorText(ok));
    }
    if (!this.peer) throw new Error('無法建立配對碼，請再試一次。');
    this.peer.on('connection', (conn) => this.handle(conn));
    this.peer.on('disconnected', () => {
      // lost the signalling server (e.g. Wi-Fi blip): reconnect so the code keeps working
      if (this.peer && !this.peer.destroyed) this.peer.reconnect();
    });
    this.onState({ code: this.code, text: '等待電腦連線 …' });
  }

  handle(conn) {
    let cur = null;
    conn.on('open', () => this.onState({ code: this.code, text: '電腦已連線，等待傳送 …' }));
    conn.on('close', () => this.onState({ code: this.code, text: '電腦已中斷連線。可再次連線傳送。' }));
    conn.on('data', async (msg) => {
      try {
        if (typeof msg === 'string') {
          const m = JSON.parse(msg);
          if (m.t === 'file') {
            cur = { name: baseName(m.name), size: m.size, settings: m.settings || null, parts: [], got: 0 };
            this.onState({ code: this.code, text: `接收 ${cur.name} …`, progress: 0 });
          } else if (m.t === 'end' && cur) {
            const file = cur;
            cur = null;
            if (file.got !== file.size) throw new Error(`檔案不完整（${file.got} / ${file.size} bytes）`);
            this.onState({ code: this.code, text: `儲存 ${file.name} 到此裝置 …`, progress: 1 });
            if (file.settings) this.storeSettings(file.name, file.settings);
            await this.app.addDeviceModels([new File(file.parts, file.name, { type: 'model/gltf-binary' })]);
            conn.send(JSON.stringify({ t: 'done', name: file.name }));
            this.onState({ code: this.code, text: `已收到並開啟 ${file.name}`, done: true });
          } else if (m.t === 'settings') {
            this.applySettings(baseName(m.model), m.data);
            conn.send(JSON.stringify({ t: 'done', name: m.model }));
            this.onState({ code: this.code, text: `已收到「${baseName(m.model)}」的設定`, done: true });
          }
        } else if (cur) {
          const buf = msg instanceof ArrayBuffer ? msg : msg.buffer ? msg : new Uint8Array(msg);
          cur.parts.push(buf);
          cur.got += buf.byteLength;
          this.onState({ code: this.code, text: `接收 ${cur.name} … ${(cur.got / 1048576).toFixed(1)} / ${(cur.size / 1048576).toFixed(1)} MB`, progress: cur.got / cur.size });
        }
      } catch (e) {
        console.error(e);
        cur = null;
        conn.send(JSON.stringify({ t: 'error', message: e.message || String(e) }));
        this.onState({ code: this.code, text: '接收失敗：' + (e.message || e), error: true });
      }
    });
  }

  storeSettings(name, data) {
    try {
      localStorage.setItem('motovr.data.' + name, JSON.stringify(data));
    } catch (e) {
      console.warn('settings not stored', e);
    }
  }

  applySettings(name, data) {
    const app = this.app;
    if (app.modelKey === name) {
      app.applyRemoteData(data);
      app.save();
    } else {
      this.storeSettings(name, data);
    }
  }

  stop() {
    this.peer?.destroy();
    this.peer = null;
  }
}

/** PC side: connect to a headset's code and send files. */
export class Sender {
  constructor(onState) {
    this.onState = onState;
    this.peer = null;
    this.conn = null;
    this.waiters = [];
  }

  get connected() {
    return !!(this.conn && this.conn.open);
  }

  async connect(code) {
    this.close();
    code = String(code).replace(/\D/g, '');
    if (code.length !== 6) throw new Error('配對碼是 6 位數字');
    const Peer = await PeerClass();
    this.onState({ text: '連線中 …' });
    const peer = (this.peer = new Peer({ debug: 0 }));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('連線逾時：請確認電腦和頭盔都有連上網路，再試一次。')), CONNECT_TIMEOUT);
      peer.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(peerErrorText(e)));
      });
      peer.on('open', () => {
        const conn = peer.connect(PREFIX + code, { serialization: 'raw', reliable: true });
        conn.on('open', () => {
          clearTimeout(timer);
          this.conn = conn;
          resolve();
        });
        conn.on('error', (e) => {
          clearTimeout(timer);
          reject(new Error(peerErrorText(e)));
        });
        conn.on('data', (msg) => {
          let m;
          try {
            m = JSON.parse(msg);
          } catch {
            return;
          }
          const w = this.waiters.shift();
          if (w) m.t === 'error' ? w.reject(new Error(m.message)) : w.resolve(m);
        });
        conn.on('close', () => {
          this.conn = null;
          for (const w of this.waiters.splice(0)) w.reject(new Error('頭盔已中斷連線'));
          this.onState({ text: '已中斷連線', closed: true });
        });
      });
    });
    this.onState({ text: '已連線到頭盔', connected: true });
  }

  reply(timeout = 120000) {
    return new Promise((resolve, reject) => {
      const w = { resolve, reject };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          reject(new Error('頭盔沒有回應'));
        }
      }, timeout);
    });
  }

  async sendFile(name, blob, settings) {
    if (!this.connected) throw new Error('尚未連線到頭盔');
    const conn = this.conn;
    const dc = conn.dataChannel;
    name = baseName(name);
    conn.send(JSON.stringify({ t: 'file', name, size: blob.size, settings: settings || null }));
    const buf = await blob.arrayBuffer();
    const t0 = performance.now();
    for (let off = 0; off < buf.byteLength; off += CHUNK) {
      while (dc.bufferedAmount + (conn.bufferSize || 0) * CHUNK > HIGH_WATER) {
        if (!this.connected) throw new Error('傳送中斷');
        await sleep(15);
      }
      conn.send(buf.slice(off, off + CHUNK));
      const sent = Math.min(off + CHUNK, buf.byteLength);
      const mbps = sent / 1048576 / Math.max(0.001, (performance.now() - t0) / 1000);
      this.onState({ text: `傳送 ${name} … ${(sent / 1048576).toFixed(1)} / ${(buf.byteLength / 1048576).toFixed(1)} MB（${mbps.toFixed(1)} MB/s）`, progress: sent / buf.byteLength, connected: true });
    }
    const ack = this.reply();
    conn.send(JSON.stringify({ t: 'end' }));
    this.onState({ text: `等待頭盔儲存 ${name} …`, progress: 1, connected: true });
    await ack;
    this.onState({ text: `✓ 已傳送 ${name}，頭盔已開啟這台車`, connected: true, done: true });
  }

  async sendSettings(model, data) {
    if (!this.connected) throw new Error('尚未連線到頭盔');
    const ack = this.reply(30000);
    this.conn.send(JSON.stringify({ t: 'settings', model: baseName(model), data }));
    await ack;
    this.onState({ text: `✓ 已傳送「${baseName(model)}」的設定`, connected: true, done: true });
  }

  close() {
    this.conn?.close();
    this.peer?.destroy();
    this.conn = null;
    this.peer = null;
  }
}
