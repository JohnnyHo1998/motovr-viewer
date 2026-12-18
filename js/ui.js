// Desktop (PC / Quest 2D browser) side panel.
import * as THREE from 'three';
import { PALETTE, FINISHES } from './cmf.js';
import { TOOL_HINTS } from './tools.js';
import { fmtMM, fmtMM1 } from './util.js';
import { Receiver, Sender, fmtCode } from './transfer.js';
import { library } from './library.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export class DesktopUI {
  constructor(app) {
    this.app = app;
    this.bind();
    this.bindTransfer();
    this.checkXR();
    app.on('models-listed', () => this.renderModelSelect());
    app.on('model-loaded', () => {
      this.renderModelSelect();
      this.renderAll();
    });
    app.on('data-changed', () => this.renderAll());
    app.on('cmf-changed', () => this.renderCmf());
    app.on('selection-changed', () => this.renderCmf());
    app.on('tool-changed', () => this.renderTools());
    app.on('xr-changed', () => this.renderTools());
  }

  setStatus(text, error = false) {
    const s = $('status');
    s.textContent = text;
    s.classList.toggle('error', !!error);
  }

  bind() {
    const app = this.app;
    $('sidebar-toggle').onclick = () => document.body.classList.toggle('collapsed');

    $('model-select').onchange = (e) => {
      const entry = app.modelEntries.find((x) => x.id === e.target.value);
      if (entry) app.loadEntry(entry);
    };
    $('btn-refresh').onclick = () => app.refreshModelList();
    $('file-input').onchange = (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      if (files.length) app.addDeviceModels(files);
    };
    $('btn-remove-model').onclick = () => {
      const entry = app.modelEntries.find((x) => x.id === app.modelId);
      if (entry && entry.device && confirm(`從此裝置刪除「${entry.label}」？（設定檔會保留）`)) app.removeDeviceModel(entry);
    };
    $('data-export').onclick = () => this.exportSettings();
    $('data-import').onchange = async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (f) this.importSettings(f);
    };
    $('unit-select').onchange = (e) => app.setUnit(e.target.value);
    document.querySelectorAll('[data-rot]').forEach((b) => (b.onclick = () => app.rotate(+b.dataset.rot)));
    $('btn-rot-reset').onclick = () => app.resetRotation();
    $('exposure').oninput = (e) => app.setExposure(+e.target.value);
    document.querySelectorAll('[data-scene]').forEach((b) => (b.onclick = () => app.setSceneKind(b.dataset.scene)));
    const renderScene = () => document.querySelectorAll('[data-scene]').forEach((b) => b.classList.toggle('active', b.dataset.scene === app.sceneKind));
    app.on('scene-changed', renderScene);
    renderScene();

    $('btn-vr').onclick = () => this.enterXR('immersive-vr');
    $('btn-mr').onclick = () => this.enterXR('immersive-ar');

    document.querySelectorAll('[data-tool]').forEach((b) => (b.onclick = () => app.setTool(b.dataset.tool)));
    $('btn-ride-desktop').onclick = () => app.desktopRideView();
    $('btn-view-reset').onclick = () => app.frameDesktopCamera();

    // CMF
    const sel = () => app.cmf.selected;
    $('cmf-color').oninput = (e) => sel() && app.cmf.set(sel(), { color: e.target.value });
    $('cmf-metal').oninput = (e) => sel() && app.cmf.set(sel(), { metalness: +e.target.value });
    $('cmf-rough').oninput = (e) => sel() && app.cmf.set(sel(), { roughness: +e.target.value });
    $('cmf-clear').oninput = (e) => sel() && app.cmf.set(sel(), { clearcoat: +e.target.value });
    $('cmf-reset-one').onclick = () => sel() && app.cmf.resetOne(sel());
    $('cmf-reset-all').onclick = () => confirm('把所有材質還原成模型原始設定？') && app.cmf.resetAll();
    $('preset-save').onclick = () => {
      app.cmf.savePreset($('preset-name').value);
      $('preset-name').value = '';
    };
    $('mat-filter').oninput = () => this.renderMatList();

    const palette = $('palette');
    palette.innerHTML = PALETTE.map(([n, hex]) => `<button title="${n} ${hex}" data-hex="${hex}" style="background:${hex}"></button>`).join('');
    palette.onclick = (e) => {
      const hex = e.target.dataset.hex;
      if (!hex) return;
      if (!sel()) return this.setStatus('請先選取材質', true);
      app.cmf.set(sel(), { color: hex });
    };
    const fin = $('finishes');
    fin.innerHTML = Object.entries(FINISHES).map(([k, f]) => `<button data-fin="${k}">${f.label}</button>`).join('');
    fin.onclick = (e) => {
      const k = e.target.dataset.fin;
      if (!k) return;
      if (!sel()) return this.setStatus('請先選取材質', true);
      app.cmf.setFinish(sel(), k);
    };

    $('mat-list').onclick = (e) => {
      const row = e.target.closest('[data-mat]');
      if (row) app.cmf.select(row.dataset.mat);
    };
    $('preset-list').onclick = (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const name = b.dataset.name;
      if (b.dataset.act === 'apply') app.cmf.applyPreset(name);
      if (b.dataset.act === 'del' && confirm(`刪除配色方案「${name}」？`)) app.cmf.deletePreset(name);
    };

    // measurements / annotations
    $('measure-list').onclick = (e) => {
      const b = e.target.closest('[data-del]');
      if (b) app.tools.deleteMeasurement(b.dataset.del);
    };
    $('measure-clear').onclick = () => app.data.measurements.length && confirm('清除全部量測？') && app.tools.clear('measurements');
    $('anno-list').onclick = (e) => {
      const b = e.target.closest('[data-del]');
      if (b && confirm('刪除這個標註？')) app.tools.deleteAnnotation(b.dataset.del);
    };
    $('anno-list').oninput = (e) => {
      const id = e.target.dataset.note;
      if (id) app.tools.setNote(id, e.target.value);
    };
    $('anno-clear').onclick = () => app.data.annotations.length && confirm('清除全部標註？此動作無法復原。') && app.tools.clear('annotations');
    $('anno-export').onclick = () => this.exportCsv();

    $('eye-height').onchange = (e) => {
      const v = parseFloat(e.target.value);
      if (v > 0.2 && v < 1.5) {
        app.data.eyeAboveSeat = v;
        app.save();
      }
    };
  }

  // ------------------------------------------------------------------ wireless transfer
  bindTransfer() {
    const app = this.app;
    const show = (id, on) => ($(id).hidden = !on);
    const setMsg = (prefix, s) => {
      const st = $(`xfer-${prefix}-status`);
      if (s.text != null) st.textContent = s.text;
      st.classList.toggle('error', !!s.error);
      st.classList.toggle('ok', !!s.done);
      const pr = $(`xfer-${prefix}-prog`);
      pr.hidden = s.progress == null || s.done || s.error;
      if (s.progress != null) pr.value = s.progress;
    };

    // headset: enter the PC's code, then receive
    $('xfer-recv').onclick = () => {
      this.closeSender();
      show('xfer-recv-box', true);
      if (!this.receiver) setMsg('recv', { text: '先在電腦上按「在電腦上：傳送到頭盔」，畫面會顯示配對碼。' });
    };
    // on-page number pad: the headset's own keyboard is not needed
    $('xfer-keypad').onclick = (e) => {
      const k = e.target.dataset?.k;
      if (!k) return;
      const inp = $('xfer-code-in');
      let v = inp.value.replace(/\D/g, '');
      if (k === 'clear') v = '';
      else if (k === 'back') v = v.slice(0, -1);
      else if (v.length < 6) v += k;
      inp.value = v.length > 3 ? v.slice(0, 3) + ' ' + v.slice(3) : v;
      if (v.length === 6) connect();
    };
    const connect = async () => {
      this.receiver?.stop();
      $('xfer-connect').disabled = true;
      this.receiver = new Receiver(app, (s) => setMsg('recv', s));
      try {
        await this.receiver.connect($('xfer-code-in').value);
        $('xfer-connect').textContent = '重新配對';
      } catch (e) {
        console.error(e);
        setMsg('recv', { text: e.message || String(e), error: true });
        this.receiver?.stop();
        this.receiver = null;
      }
      $('xfer-connect').disabled = false;
    };
    $('xfer-connect').onclick = connect;
    $('xfer-code-in').onkeydown = (e) => e.key === 'Enter' && connect();
    this.closeReceiver = () => {
      this.receiver?.stop();
      this.receiver = null;
      $('xfer-connect').textContent = '連線';
      show('xfer-recv-box', false);
    };
    $('xfer-recv-stop').onclick = () => this.closeReceiver();

    // PC: show a code, wait for the headset, send
    const setConnected = (on) => {
      $('xfer-send-cur').disabled = !on || !this.currentEntry() || this.currentEntry().demo;
      $('xfer-send-settings').disabled = !on || !app.modelKey || app.modelKey === '__demo__';
      $('xfer-pick').disabled = !on;
      $('xfer-pick-label').classList.toggle('disabled', !on);
    };
    this.refreshSendButtons = () => setConnected(!!this.sender?.connected);
    $('xfer-send').onclick = async () => {
      this.closeReceiver();
      show('xfer-send-box', true);
      if (this.sender) return;
      setConnected(false);
      $('xfer-code').textContent = '… … …';
      setMsg('send', { text: '建立配對碼 …' });
      this.sender = new Sender((s) => {
        if (s.code) $('xfer-code').textContent = fmtCode(s.code);
        setMsg('send', s);
        if (!this.xferBusy && s.connected != null) setConnected(!!this.sender?.connected);
      });
      try {
        await this.sender.start();
      } catch (e) {
        console.error(e);
        setMsg('send', { text: e.message || String(e), error: true });
        this.sender?.close();
        this.sender = null;
      }
    };
    const run = async (fn) => {
      for (const id of ['xfer-send-cur', 'xfer-send-settings', 'xfer-pick']) $(id).disabled = true;
      $('xfer-pick-label').classList.add('disabled');
      this.xferBusy = true;
      try {
        await fn();
      } catch (e) {
        console.error(e);
        setMsg('send', { text: '傳送失敗：' + (e.message || e), error: true });
      }
      this.xferBusy = false;
      setConnected(!!this.sender?.connected);
    };
    $('xfer-send-cur').onclick = () =>
      run(async () => {
        const entry = this.currentEntry();
        setMsg('send', { text: `讀取 ${entry.label} …`, connected: true });
        const blob = entry.device ? await library.get(entry.key) : await (await fetch(entry.url)).blob();
        if (!blob) throw new Error('找不到模型檔');
        await this.sender.sendFile(entry.key, blob, this.settingsPayload());
      });
    $('xfer-send-settings').onclick = () => run(() => this.sender.sendSettings(app.modelKey, this.settingsPayload()));
    $('xfer-pick').onchange = (e) => {
      const files = [...e.target.files].filter((f) => /\.glb$/i.test(f.name));
      e.target.value = '';
      run(async () => {
        for (const f of files) await this.sender.sendFile(f.name, f, null);
      });
    };
    this.closeSender = () => {
      this.sender?.close();
      this.sender = null;
      show('xfer-send-box', false);
    };
    $('xfer-send-stop').onclick = () => this.closeSender();
    app.on('model-loaded', () => this.refreshSendButtons());
  }

  currentEntry() {
    return this.app.modelEntries.find((x) => x.id === this.app.modelId) || null;
  }

  settingsPayload() {
    const { rev, by, ...data } = this.app.data;
    return data;
  }

  async checkXR() {
    const hint = $('xr-hint');
    const origin = location.origin;
    if (!window.isSecureContext) {
      hint.innerHTML = `需要 HTTPS 網址才能進入 VR。`;
      return;
    }
    if (!navigator.xr) {
      hint.innerHTML = `這個瀏覽器不支援 WebXR。請在 <b>Quest 瀏覽器</b>開啟檢視器網址。`;
      return;
    }
    const [vr, ar] = await Promise.all([
      navigator.xr.isSessionSupported('immersive-vr').catch(() => false),
      navigator.xr.isSessionSupported('immersive-ar').catch(() => false),
    ]);
    $('btn-vr').disabled = !vr;
    $('btn-mr').disabled = !ar;
    if (!vr && !ar) hint.innerHTML = `這台裝置沒有頭盔。電腦上可以預覽、設定 CMF；要進入 VR 請在 Quest 瀏覽器開啟檢視器網址。`;
    else if (!ar) hint.innerHTML = `可進入 VR。透視（MR）模式需在 Quest 瀏覽器中使用。`;
    else hint.innerHTML = `VR：虛擬展間；MR：在真實空間看到機車（可在選單切換）。`;
  }

  async enterXR(mode) {
    try {
      await this.app.xr.enter(mode);
    } catch (e) {
      console.error(e);
      this.setStatus('無法進入頭盔模式：' + (e.message || e), true);
    }
  }

  // ------------------------------------------------------------------ rendering
  renderAll() {
    this.renderModel();
    this.renderTools();
    this.renderCmf();
    this.renderMeasurements();
    this.renderAnnotations();
  }

  renderModelSelect() {
    const app = this.app;
    const s = $('model-select');
    const entries = [...app.modelEntries];
    const group = (title, list) =>
      list.length
        ? `<optgroup label="${title}">` +
          list.map((e) => `<option value="${esc(e.id)}">${esc(e.label)}${e.size ? `（${(e.size / 1048576).toFixed(1)} MB）` : ''}</option>`).join('') +
          '</optgroup>'
        : '';
    s.innerHTML =
      group('此裝置', entries.filter((e) => e.device)) +
      group('電腦 models 資料夾', entries.filter((e) => e.url && !e.device)) +
      group('範例', entries.filter((e) => e.demo));
    if (app.modelId) s.value = app.modelId;
    const cur = entries.find((e) => e.id === app.modelId);
    $('btn-remove-model').disabled = !(cur && cur.device);
    $('btn-refresh').hidden = app.mode !== 'server';
    $('mode-hint').innerHTML =
      app.mode === 'server'
        ? '電腦模式：讀取 models 資料夾，設定存在電腦的 data 資料夾。'
        : '獨立模式：模型與設定都存在<b>這台裝置</b>的瀏覽器裡，不會上傳到網路。';
    $('data-hint').textContent =
      app.mode === 'server'
        ? '設定自動存在電腦 data 資料夾。匯出的檔案可以帶到頭盔匯入。'
        : '設定自動存在此裝置。要和電腦或其他頭盔交換時，用匯出／匯入（檔案在「下載」資料夾）。';
  }

  exportSettings() {
    const app = this.app;
    if (!app.modelKey) return;
    const payload = { format: 'motovr-settings', version: 1, model: app.modelKey, exported: new Date().toISOString(), ...app.data };
    const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${app.modelKey.replace(/\.glb$/i, '').replace(/[\\/:*?"<>|]/g, '_')}_設定.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    this.setStatus(`已匯出 ${a.download}`);
  }

  async importSettings(file) {
    const app = this.app;
    let d;
    try {
      d = JSON.parse(await file.text());
    } catch {
      return this.setStatus('這不是有效的設定檔', true);
    }
    if (!d || d.format !== 'motovr-settings') return this.setStatus('這不是 VR 檢視器的設定檔', true);
    const base = (n) => String(n || '').replace(/(_完整|_Quest)?\.glb$/i, '');
    if (base(d.model) !== base(app.modelKey) && !confirm(`這個設定檔屬於「${d.model}」，目前模型是「${app.modelKey}」。仍要套用嗎？`)) return;
    if (!confirm('匯入會取代目前模型的 CMF 方案、標註和量測。確定嗎？')) return;
    const { format, version, model, exported, ...data } = d;
    app.applyRemoteData(data);
    app.save();
    this.setStatus(`已匯入設定（${data.presets?.length || 0} 個方案、${data.annotations?.length || 0} 個標註）`);
  }

  renderModel() {
    const app = this.app;
    const d = app.data;
    const { L, W, H } = app.dims;
    $('dims').innerHTML = app.modelRoot
      ? `長（前後）<b>${fmtMM(L)}</b>　寬 <b>${fmtMM(W)}</b>　高 <b>${fmtMM(H)}</b> mm<br>` +
        `<span class="hint">模型單位：${app.unitName()}　${Math.round((app.triangles || 0) / 1000).toLocaleString()} k 面　旋轉 X${d.rot[0]}° Y${d.rot[1]}° Z${d.rot[2]}°</span>`
      : '';
    $('unit-select').value = d.unit;
    $('unit-hint').textContent = d.unit === 'auto' ? `判定為 ${app.unitName(app.unitAuto)}` : '';
    $('exposure').value = d.exposure;
    $('exposure-val').textContent = d.exposure.toFixed(2);
    if (document.activeElement !== $('eye-height')) $('eye-height').value = d.eyeAboveSeat.toFixed(2);
  }

  renderTools() {
    const t = this.app.tool;
    document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    $('tool-hint').textContent = TOOL_HINTS[t] || '';
  }

  renderCmf() {
    const app = this.app;
    const cmf = app.cmf;
    const name = cmf.selected;
    const box = $('cmf-selected');
    const eff = name ? cmf.effective(name) : null;
    if (name) {
      box.innerHTML = `材質：<b>${esc(name)}</b>${cmf.isEdited(name) ? ' <span class="tag" style="color:#7fb0ff">（已修改）</span>' : ''}` +
        `<br><span class="hint">共 ${cmf.groups.get(name).mats.size} 個材質實例</span>`;
    } else {
      box.textContent = '尚未選擇材質（用「選材質」工具點機車，或從下方清單選）';
    }
    const dis = !name;
    for (const id of ['cmf-color', 'cmf-metal', 'cmf-rough', 'cmf-clear', 'cmf-reset-one']) $(id).disabled = dis;
    if (eff) {
      if (document.activeElement !== $('cmf-color') && eff.color) $('cmf-color').value = eff.color;
      if (eff.metalness != null) $('cmf-metal').value = eff.metalness;
      if (eff.roughness != null) $('cmf-rough').value = eff.roughness;
      $('cmf-clear').disabled = eff.clearcoat == null;
      if (eff.clearcoat != null) $('cmf-clear').value = eff.clearcoat;
    }
    const d = app.data;
    $('preset-list').innerHTML = d.presets
      .map((p) => `<div class="item ${d.activePreset === p.name ? 'sel' : ''}">
        <span class="name">${esc(p.name)} <span class="hint">（${Object.keys(p.mats).length} 個材質）</span></span>
        <button data-act="apply" data-name="${esc(p.name)}">套用</button>
        <button data-act="del" data-name="${esc(p.name)}" class="danger">刪除</button></div>`)
      .join('');
    this.renderMatList();
  }

  renderMatList() {
    const cmf = this.app.cmf;
    const q = $('mat-filter').value.trim().toLowerCase();
    const names = cmf.names().filter((n) => !q || n.toLowerCase().includes(q));
    $('mat-list').innerHTML = names
      .map((n) => {
        const e = cmf.effective(n);
        return `<div class="item clickable ${n === cmf.selected ? 'sel' : ''}" data-mat="${esc(n)}">
          <span class="dot" style="background:${e.color || '#000'}"></span>
          <span class="name" title="${esc(n)}">${esc(n)}</span>
          ${cmf.isEdited(n) ? '<span class="tag">已修改</span>' : ''}</div>`;
      })
      .join('');
    const list = $('mat-list');
    const selEl = list.querySelector('.sel');
    if (selEl) {
      const top = selEl.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + selEl.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top - list.clientHeight / 2;
    }
  }

  renderMeasurements() {
    const d = this.app.data;
    $('measure-list').innerHTML = d.measurements
      .map((m, i) => {
        const a = new THREE.Vector3().fromArray(m.a), b = new THREE.Vector3().fromArray(m.b);
        const dv = b.clone().sub(a);
        return `<div class="item"><span class="name"><b>M${i + 1}</b>　${fmtMM1(a.distanceTo(b))} mm
          <span class="hint">（前後 ${fmtMM1(Math.abs(dv.z))}・左右 ${fmtMM1(Math.abs(dv.x))}・高低 ${fmtMM1(Math.abs(dv.y))}）</span></span>
          <button data-del="${m.id}" class="danger">✕</button></div>`;
      })
      .join('');
  }

  renderAnnotations() {
    const list = $('anno-list');
    if (list.contains(document.activeElement)) return; // don't clobber typing
    const d = this.app.data;
    list.innerHTML = d.annotations
      .map((a) => `<div class="item"><b>#${a.n}</b>
        <input data-note="${a.id}" value="${esc(a.note || '')}" placeholder="輸入註記…">
        <button data-del="${a.id}" class="danger">✕</button></div>`)
      .join('');
  }

  exportCsv() {
    const app = this.app;
    const d = app.data;
    const rows = [['類型', '編號', '內容', '距離(mm)', 'X(mm)', 'Y(mm)', 'Z(mm)', 'X2(mm)', 'Y2(mm)', 'Z2(mm)']];
    const mm = (v) => (v * 1000).toFixed(1);
    d.annotations.forEach((a) => rows.push(['標註', '#' + a.n, a.note || '', '', mm(a.p[0]), mm(a.p[1]), mm(a.p[2]), '', '', '']));
    d.measurements.forEach((m, i) => {
      const a = new THREE.Vector3().fromArray(m.a), b = new THREE.Vector3().fromArray(m.b);
      rows.push(['量測', 'M' + (i + 1), '', mm(a.distanceTo(b)), mm(a.x), mm(a.y), mm(a.z), mm(b.x), mm(b.y), mm(b.z)]);
    });
    const csv = '\ufeff' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(app.modelLabel || 'model').replace(/[\\/:*?"<>|]/g, '_')}_標註量測.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
