'use strict';

const drop = document.getElementById('drop');
const pickBtn = document.getElementById('pick');
const input = document.getElementById('file');
const list = document.getElementById('list');

const OK_EXT = ['.musicxml', '.xml', '.mxl', '.musx', '.mus'];

function extOf(name) {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}

function fmtSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- 选择 / 拖放 ---------------- */

pickBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  input.click();
});
drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    input.click();
  }
});

input.addEventListener('change', () => {
  if (input.files && input.files.length) handleFiles([...input.files]);
  input.value = '';
});

['dragenter', 'dragover'].forEach((ev) =>
  drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  })
);
['dragleave', 'drop'].forEach((ev) =>
  drop.addEventListener(ev, (e) => {
    e.preventDefault();
    if (ev === 'dragleave' && drop.contains(e.relatedTarget)) return;
    drop.classList.remove('over');
  })
);
drop.addEventListener('drop', (e) => {
  const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
  if (files.length) handleFiles(files);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/* ---------------- 主流程 ---------------- */

function handleFiles(files) {
  for (const f of files) {
    if (!OK_EXT.includes(extOf(f.name))) {
      addCard(f, { preError: '只支持 .musicxml / .xml / .mxl / .musx / .mus' });
      continue;
    }
    if (f.size > 80 * 1024 * 1024) {
      addCard(f, { preError: '文件超过 80 MB 上限' });
      continue;
    }
    const card = addCard(f, {});
    upload(f, card);
  }
}

function addCard(file, opts) {
  const el = document.createElement('div');
  el.className = 'card';
  el.innerHTML = `
    <div class="row">
      <span class="name" title="${esc(file.name)}">${esc(file.name)}</span>
      <span class="size">${fmtSize(file.size)}</span>
      <span class="badge ${opts.preError ? 'err' : 'wait'}">${opts.preError ? '跳过' : '等待'}</span>
    </div>
    <div class="bar"><i></i></div>
    <div class="meta">${opts.preError ? esc(opts.preError) : '准备中…'}</div>
    <div class="acts"></div>
    <div class="samples hidden"></div>`;
  list.prepend(el);
  return el;
}

function setBar(card, ratio, cls) {
  const bar = card.querySelector('.bar');
  const fill = bar.querySelector('i');
  fill.style.width = Math.max(3, Math.min(100, ratio * 100)) + '%';
  bar.className = 'bar' + (cls ? ' ' + cls : '');
}

function setBadge(card, cls, text) {
  const b = card.querySelector('.badge');
  b.className = 'badge ' + cls;
  b.textContent = text;
}

function upload(file, card) {
  setBadge(card, 'run', '转换中');
  card.querySelector('.meta').textContent = '正在上传…';
  setBar(card, 0.04);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', 'api/convert?name=' + encodeURIComponent(file.name));
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');

  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const r = (e.loaded / e.total) * 0.85;
      setBar(card, r + 0.04);
      if (e.loaded < e.total) card.querySelector('.meta').textContent = '正在上传… ' + Math.round((e.loaded / e.total) * 100) + '%';
      else card.querySelector('.meta').textContent = '正在转换…';
    }
  };

  xhr.onload = () => {
    let data = null;
    try {
      data = JSON.parse(xhr.responseText);
    } catch {
      data = null;
    }
    if (xhr.status !== 200 || !data || !data.ok) {
      const msg = (data && data.error) || `服务器返回 ${xhr.status}`;
      setBadge(card, 'err', '失败');
      setBar(card, 1, 'fail');
      const meta = card.querySelector('.meta');
      meta.className = 'meta err';
      meta.textContent = msg;
      return;
    }
    render(card, data);
  };

  xhr.onerror = () => {
    setBadge(card, 'err', '失败');
    setBar(card, 1, 'fail');
    const meta = card.querySelector('.meta');
    meta.className = 'meta err';
    meta.textContent = '网络错误，请重试';
  };

  xhr.send(file);
}

function render(card, d) {
  setBar(card, 1, 'done');

  if (d.report) {
    setBadge(card, 'warn', '仅诊断');
    card.querySelector('.meta').innerHTML =
      `${esc(d.detail || '')} · ${d.ms} ms · 报告 <b>${esc(d.outName)}</b>`;
  } else if (!d.changed) {
    setBadge(card, 'warn', '无需修改');
    card.querySelector('.meta').innerHTML =
      `源编码 <b>${esc(d.srcEncoding)}</b> · 未发现 Latin-1 乱码 · 内容已是正确编码`;
  } else {
    setBadge(card, 'ok', '已修复');
    const parts = [`源编码 <b>${esc(d.srcEncoding)}</b>`];
    if (d.chars > 0) parts.push(`还原 <b>${d.pairs}</b> 处乱码 → <b>${d.chars}</b> 个汉字/中文标点`);
    if (d.declFixed) parts.push('XML 声明已改为 UTF-8');
    parts.push(`${d.ms} ms`);
    parts.push(`${fmtSize(d.sizeIn)} → ${fmtSize(d.sizeOut)}`);
    if (d.detail) parts.push(esc(d.detail));
    parts.push(`输出 <b>${esc(d.outName)}</b>`);
    card.querySelector('.meta').innerHTML = parts.join(' · ');
  }

  const acts = card.querySelector('.acts');
  acts.innerHTML = '';

  const a = document.createElement('a');
  a.className = 'btn small primary';
  a.href = d.downloadUrl;
  a.setAttribute('download', d.outName);
  a.title = d.outName;
  a.textContent = d.report ? '下载诊断报告' : '下载文件';
  acts.appendChild(a);

  if (d.samples && d.samples.length) {
    const btn = document.createElement('button');
    btn.className = 'btn small ghost';
    btn.type = 'button';
    btn.textContent = '查看对照';
    const box = card.querySelector('.samples');
    btn.addEventListener('click', () => {
      box.classList.toggle('hidden');
      btn.textContent = box.classList.contains('hidden') ? '查看对照' : '收起对照';
    });
    acts.appendChild(btn);

    const rows = d.samples
      .map(([raw, fixed]) => `<tr><td>${esc(raw)}</td><td class="arrow">→</td><td>${esc(fixed)}</td></tr>`)
      .join('');
    box.innerHTML = `<table>${rows}</table>`;
  }
}

/* 版本号 */
fetch('api/health')
  .then((r) => r.json())
  .then((d) => {
    if (d && d.version) document.getElementById('ver').textContent = d.version;
  })
  .catch(() => {});
