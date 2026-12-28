const $ = s => document.querySelector(s);
const feed = $('#feed'), input = $('#input'), model = $('#model');
let db, chats = [], current = null, pending = [], abort = null;
let guided = localStorage.getItem('motu.guided') === '1';
const token = () => localStorage.getItem('motu.token');
const MIMES = ['image/jpeg', 'application/pdf', 'text/plain'];

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

/* Storage: IndexedDB, one record per chat, so one tab never overwrites the whole history. */
const tx = (mode, fn) => new Promise((ok, no) => {
  const t = db.transaction('chats', mode), req = fn(t.objectStore('chats'));
  t.oncomplete = () => ok(req.result);
  t.onabort = t.onerror = () => no(t.error);
});
const put = c => tx('readwrite', s => s.put(c)).catch(() => alert("Couldn't save this chat on this device. Export a backup and free some space."));
async function load() {
  chats = (await tx('readonly', s => s.getAll())).sort((a, b) => b.time - a.time);
  current = chats.find(c => c.id === current?.id) || null;
}
function normalize(c, i) {
  return {
    id: Number(c.id) || Date.now() + i, title: String(c.title || 'Chat'), time: Number(c.time) || Date.now(), pinned: !!c.pinned,
    messages: c.messages.filter(m => m.role === 'user' || m.role === 'model').map(m => ({
      role: m.role, text: String(m.text || ''),
      files: (m.files || (m.images || []).map(data => ({ name: 'image.jpg', mime: 'image/jpeg', data })))
        .filter(f => MIMES.includes(f.mime) && typeof f.data === 'string')
    }))
  };
}
async function merge(list) {
  let n = 0;
  for (const c of list.map(normalize)) {
    const mine = chats.find(x => x.id === c.id);
    if (mine && mine.time >= c.time) continue;
    await tx('readwrite', s => s.put(c)); n++;
  }
  await load();
  return n;
}
async function init() {
  try {
    db = await new Promise((ok, no) => {
      const r = indexedDB.open('motu', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('chats', { keyPath: 'id' });
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
    });
    await load();
    const v1 = localStorage.getItem('motu.chats');
    if (v1) { await merge(JSON.parse(v1)); localStorage.removeItem('motu.chats'); } // removed only after a successful copy
    navigator.storage?.persist?.();
  } catch { alert("Chat storage couldn't be opened, so new chats may not be saved."); }
}

/* Lock: stays unlocked until "Lock App". */
function lock(msg = '') {
  abort?.abort();
  localStorage.removeItem('motu.token');
  pending = []; input.value = ''; current = null;
  for (const s of ['#feed', '#previews', '#list', '#modalBody']) $(s).replaceChildren();
  $('#modal').close(); $('#ctx').hidden = true; $('#search').value = ''; drawer(false);
  $('#app').hidden = true; $('#lock').hidden = false; $('#lockError').textContent = msg;
}
function unlock() {
  $('#lock').hidden = true; $('#app').hidden = false;
  render(); history_();
}
$('#lockForm').onsubmit = async e => {
  e.preventDefault();
  try {
    const r = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode: $('#pass').value }) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.detail);
    localStorage.setItem('motu.token', data.token);
    $('#pass').value = '';
    unlock();
  } catch (err) {
    $('#lockError').textContent = err instanceof TypeError ? "Can't reach Motu. Check your connection." : err.message;
  }
};
$('#lockBtn').onclick = () => lock();
addEventListener('storage', () => { if (!token() && !$('#app').hidden) lock(); });
document.addEventListener('visibilitychange', async () => {
  if (!document.hidden && db && !abort) { await load(); if (token()) history_(); }
});

/* Rendering */
function markdown(node, text) {
  const math = [];
  // Hide math from the Markdown parser (code is left alone), then restore for KaTeX.
  const safe = text.replace(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)|(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)(?:\\.|[^$\\\n])+?\$)/g,
    (m, code) => code || `@@M${math.push(m) - 1}@@`);
  const html = DOMPurify.sanitize(marked.parse(safe, { breaks: true }), { FORBID_TAGS: ['img', 'style', 'form'] });
  node.innerHTML = html.replace(/@@M(\d+)@@/g, (_, i) => (math[i] || '').replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  renderMathInElement(node, {
    delimiters: [['$$', '$$', true], ['\\[', '\\]', true], ['\\(', '\\)', false], ['$', '$', false]]
      .map(([left, right, display]) => ({ left, right, display })),
    throwOnError: false
  });
}

const COPY = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/></svg>';
function copyButton(text) {
  const b = el('button', { className: 'copy', innerHTML: COPY, ariaLabel: 'Copy message', title: 'Copy' });
  b.onclick = async () => {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const t = el('textarea', { value: text });
      document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
    }
    b.textContent = '✓ Copied';
    setTimeout(() => b.innerHTML = COPY, 1500);
  };
  return b;
}

/* Files */
const src = f => `data:${f.mime};base64,${f.data}`;
const bytes = f => Uint8Array.from(atob(f.data), c => c.charCodeAt(0));
function modal(title, ...nodes) {
  $('#modalTitle').textContent = title;
  $('#modalBody').replaceChildren(...nodes);
  if (!$('#modal').open) $('#modal').showModal();
}
function openFile(f) {
  if (f.mime === 'image/jpeg') modal(f.name, el('img', { src: src(f), alt: f.name }));
  else if (f.mime === 'text/plain') modal(f.name, el('pre', { textContent: new TextDecoder().decode(bytes(f)) }));
  else modal(f.name, el('a', { className: 'gold', textContent: 'Open PDF', target: '_blank', download: f.name,
    href: URL.createObjectURL(new Blob([bytes(f)], { type: f.mime })) }));
}
const thumb = (f, onclick = () => openFile(f)) => f.mime === 'image/jpeg'
  ? el('img', { src: src(f), alt: f.name, onclick })
  : el('button', { className: 'doc', textContent: '📄 ' + f.name, onclick });

function bubble(m) {
  const n = el('div', { className: 'msg ' + m.role });
  if (m.role === 'model') markdown(n, m.text);
  else n.append(...(m.files || []).map(f => thumb(f)), m.text);
  const turn = el('div', { className: 'turn ' + m.role }, n);
  if (m.text) turn.append(copyButton(m.text));
  feed.append(turn);
  return n;
}

const CHIPS = {
  'Solve Step-by-Step': 'Solve this step by step: ',
  'Explain Concept Simply': 'Explain this concept simply: ',
  'Check My Solution': 'Check my solution and point out any mistakes: ',
  'Give Practice Question': 'Give me one practice question on: '
};
function render() {
  feed.replaceChildren();
  if (current?.messages.length) current.messages.forEach(bubble);
  else {
    const chips = el('div', { className: 'chips' });
    for (const [label, text] of Object.entries(CHIPS))
      chips.append(el('button', { textContent: label, onclick: () => { input.value = text; grow(); input.focus(); } }));
    feed.append(el('div', { className: 'hero' },
      el('img', { src: '/static/icons/icon-192.png', width: 96, height: 96, alt: '' }),
      el('h2', { textContent: 'What are we solving, Shorya?' }), chips));
  }
  feed.scrollTop = feed.scrollHeight;
}

/* Sidebar */
function drawer(open) { $('#side').classList.toggle('open', open); $('#shade').hidden = !open; if (!open) $('#ctx').hidden = true; }
function openChat(c) { abort?.abort(); current = c; render(); history_(); drawer(false); }
function history_() {
  const q = $('#search').value.trim().toLowerCase();
  const found = chats.filter(c => !q || c.title.toLowerCase().includes(q) || c.messages.some(m => m.text.toLowerCase().includes(q)));
  const row = c => el('li', { className: c === current ? 'active' : '' },
    el('button', { className: 'open-chat', onclick: () => openChat(c) }, c.title,
      el('small', { textContent: new Date(c.time).toLocaleDateString('en-IN', { dateStyle: 'medium' }) })),
    el('button', { className: 'dots', textContent: '⋮', ariaLabel: 'Chat options', onclick: e => menu(e, c) }));
  const section = (label, items) => items.length ? [el('li', { className: 'label', textContent: label }), ...items.map(row)] : [];
  $('#list').replaceChildren(...section('📌 Pinned', found.filter(c => c.pinned)), ...section('Recent', found.filter(c => !c.pinned)));
  if (!found.length) $('#list').append(el('li', { className: 'label', textContent: q ? 'No matching chats' : 'No chats yet' }));
}
function menu(e, c) {
  e.stopPropagation();
  const m = $('#ctx'), r = e.currentTarget.getBoundingClientRect();
  const item = (label, fn) => el('button', { textContent: label, onclick: () => { m.hidden = true; fn(); } });
  m.replaceChildren(
    item(c.pinned ? '📌 Unpin' : '📌 Pin', () => { c.pinned = !c.pinned; put(c); history_(); }),
    item('✏️ Rename', () => {
      const t = prompt('Rename chat', c.title)?.trim();
      if (t) { c.title = t; put(c); history_(); }
    }),
    item('🗑️ Delete', async () => {
      if (!confirm(`Delete "${c.title}"?`)) return;
      if (c === current) { abort?.abort(); current = null; render(); }
      chats = chats.filter(x => x !== c); history_();
      await tx('readwrite', s => s.delete(c.id));
    }));
  m.hidden = false;
  m.style.top = Math.min(r.bottom, innerHeight - m.offsetHeight - 8) + 'px';
  m.style.left = Math.max(8, r.right - m.offsetWidth) + 'px';
}
$('#list').onscroll = () => $('#ctx').hidden = true;
$('#menu').onclick = () => { history_(); drawer(true); };
$('#shade').onclick = $('#closeSide').onclick = () => drawer(false);
$('#new').onclick = () => { abort?.abort(); current = null; pending = []; previews(); render(); history_(); drawer(false); };
$('#searchBtn').onclick = () => {
  const s = $('#search'); s.hidden = !s.hidden;
  if (s.hidden) { s.value = ''; history_(); } else s.focus();
};
$('#search').oninput = history_;
$('#libBtn').onclick = () => {
  const items = chats.flatMap(c => c.messages.flatMap(m => (m.files || []).map(f => el('div', {}, thumb(f),
    el('button', { textContent: 'Go to chat', onclick: () => { $('#modal').close(); openChat(c); } })))));
  drawer(false);
  modal('Library', items.length ? el('div', { className: 'grid' }, ...items) : el('p', { textContent: 'Images and documents you send will appear here.' }));
};
$('#modalClose').onclick = () => $('#modal').close();
$('#export').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'motu', version: 2, chats })], { type: 'application/json' });
  el('a', { href: URL.createObjectURL(blob), download: `motu-chats-${new Date().toISOString().slice(0, 10)}.json` }).click();
};
$('#import').onclick = () => $('#importFile').click();
$('#importFile').onchange = async e => {
  try {
    const n = await merge(JSON.parse(await e.target.files[0].text()).chats);
    history_(); alert(`Imported ${n} chat(s).`);
  } catch { alert("That file isn't a valid Motu backup."); }
  e.target.value = '';
};

/* Attachments */
async function compress(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = el('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.75).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}
const base64 = file => new Promise((ok, no) => {
  const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = no; r.readAsDataURL(file);
});
async function addFiles(list) {
  for (const f of list) {
    if (pending.length >= 4) { alert('Up to 4 files per message.'); break; }
    try {
      let item;
      if (f.type.startsWith('image/')) item = { name: f.name || 'screenshot.jpg', mime: 'image/jpeg', data: await compress(f) };
      else if (/\.pdf$/i.test(f.name) && f.size <= 10e6) item = { name: f.name, mime: 'application/pdf', data: await base64(f) };
      else if (/\.(txt|md|csv|py|js|html)$/i.test(f.name) && f.size <= 3e5) item = { name: f.name, mime: 'text/plain', data: await base64(f) };
      else { alert(`${f.name}: use images, PDFs up to 10 MB, or text and code files up to 300 KB.`); continue; }
      if (pending.reduce((s, p) => s + p.data.length, item.data.length) > 14e6) { alert('These files are too large to send together.'); break; }
      pending.push(item);
    } catch { alert("That file couldn't be read."); }
  }
  previews();
}
function previews() {
  $('#previews').replaceChildren(...pending.map((f, i) => {
    const n = thumb(f, () => { pending.splice(i, 1); previews(); });
    n.title = 'Tap to remove';
    return n;
  }));
}
function setGuided(on) {
  guided = on;
  localStorage.setItem('motu.guided', on ? '1' : '0');
  $('#guideChip').hidden = !on;
  $('#guideBtn').textContent = '💡 Guided Learning Mode' + (on ? ' ✓' : '');
}
$('#guideBtn').onclick = () => { setGuided(!guided); $('#attach').hidden = true; };
$('#guideChip').onclick = () => setGuided(false);
$('#plus').onclick = e => { e.stopPropagation(); $('#attach').hidden = !$('#attach').hidden; };
addEventListener('click', e => {
  if (!$('#attach').contains(e.target)) $('#attach').hidden = true;
  if (!$('#ctx').contains(e.target)) $('#ctx').hidden = true;
});
document.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { $('#attach').hidden = true; $('#' + b.dataset.pick).click(); });
for (const id of ['#camera', '#files']) $(id).onchange = async e => { await addFiles([...e.target.files]); e.target.value = ''; };
addEventListener('paste', e => {
  if ($('#app').hidden || $('#modal').open) return;
  const images = [...e.clipboardData.items].filter(i => i.kind === 'file' && i.type.startsWith('image/')).map(i => i.getAsFile());
  if (!images.length) return;
  if (!e.clipboardData.getData('text/plain')) e.preventDefault();
  addFiles(images);
});

/* Voice */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
$('#mic').onclick = () => {
  if (!SR) return alert("Voice input isn't supported here. Use your keyboard's mic.");
  if (rec) return rec.stop();
  const base = input.value ? input.value + ' ' : '';
  rec = new SR();
  rec.lang = 'en-IN'; rec.interimResults = true; rec.continuous = true;
  rec.onresult = e => { input.value = base + [...e.results].map(r => r[0].transcript).join(''); grow(); };
  rec.onend = () => { rec = null; $('#mic').classList.remove('on'); };
  $('#mic').classList.add('on');
  rec.start();
};

/* Chat */
function grow() { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; }
input.oninput = grow;
function payload(chat) {
  let count = 8, size = 14e6; // newest attachments first
  const keep = model.value === 'motu-starch-1' ? 31 : 13;
  return chat.messages.slice(-keep).reverse().map(m => {
    const all = m.files || [];
    const files = all.filter(f => count > 0 && f.data.length <= size && (count--, size -= f.data.length, true));
    const note = files.length < all.length ? '\n[Earlier attachment not re-sent]' : '';
    return { role: m.role, text: m.text.slice(0, 59000) + note, files };
  }).reverse();
}

async function send() {
  const text = input.value.trim();
  if (abort || (!text && !pending.length)) return;
  rec?.abort();
  if (!current) {
    current = { id: Date.now(), title: text.slice(0, 40) || pending[0].name, time: Date.now(), messages: [] };
    chats.unshift(current);
  }
  const chat = current;
  chat.messages.push({ role: 'user', text, files: pending });
  chat.time = Date.now();
  chats = [chat, ...chats.filter(c => c !== chat)];
  pending = []; input.value = ''; grow(); previews(); put(chat); render(); history_();

  const node = bubble({ role: 'model', text: '' });
  node.textContent = 'Motu is thinking…';
  const ctl = abort = new AbortController();
  $('#send').textContent = '■'; $('#send').ariaLabel = 'Stop';
  let answer = '', error = '', done = false, frame = 0;
  const paint = () => {
    frame = 0;
    const stick = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    markdown(node, answer);
    if (stick) feed.scrollTop = feed.scrollHeight;
  };
  try {
    const r = await fetch('/api/chat', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
      body: JSON.stringify({ model: model.value, guided, messages: payload(chat) })
    });
    if (r.status === 401) { lock('Enter your passcode again, then resend.'); return; }
    if (!r.ok) throw new Error('Request failed (' + r.status + ')');
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const events = (buffer += chunk.value).split('\n\n');
      buffer = events.pop();
      for (const ev of events) {
        const d = JSON.parse(ev.slice(6));
        if (d.t) { answer += d.t; frame ||= requestAnimationFrame(paint); }
        if (d.error) error = d.error;
        if (d.done) done = true;
      }
    }
    if (!done && !error) error = 'The connection dropped. Send again to retry.';
  } catch (err) {
    if (err.name !== 'AbortError') error = "Couldn't get a reply. Check your connection and retry.";
  } finally {
    cancelAnimationFrame(frame);
    if (answer && chats.includes(chat)) { chat.messages.push({ role: 'model', text: answer }); put(chat); if (node.isConnected) node.after(copyButton(answer)); }
    if (abort === ctl) { abort = null; $('#send').textContent = '↑'; $('#send').ariaLabel = 'Send'; }
    if (node.isConnected) {
      markdown(node, answer);
      if (error) node.append(el('p', { className: 'error', textContent: error }));
    }
  }
}
$('#send').onclick = () => abort ? abort.abort() : send();
input.onkeydown = e => { // Enter sends on desktop; on phones it adds a new line
  if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer:fine)').matches) { e.preventDefault(); send(); }
};

setGuided(guided);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
init().then(() => token() ? unlock() : lock());
