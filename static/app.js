const $ = s => document.querySelector(s);
const feed = $('#feed'), input = $('#input'), model = $('#model');
let chats = [];
try { chats = JSON.parse(localStorage.getItem('motu.chats')) || []; } catch {}
let current = null, pending = [], abort = null, hiddenAt = 0;
const token = () => sessionStorage.getItem('motu.token');

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

function save() {
  for (;;) {
    try { return localStorage.setItem('motu.chats', JSON.stringify(chats)); }
    catch {
      // Storage full: drop the oldest stored image, then retry.
      const m = [...chats].reverse().flatMap(c => c.messages).find(m => m.images?.length);
      if (!m) return;
      m.images = [];
    }
  }
}

/* Lock */
function lock(msg = '') {
  abort?.abort();
  sessionStorage.removeItem('motu.token');
  pending = []; input.value = ''; current = null;
  feed.replaceChildren(); $('#previews').replaceChildren(); $('#list').replaceChildren();
  drawer(false);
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
    sessionStorage.setItem('motu.token', data.token);
    $('#pass').value = '';
    unlock();
  } catch (err) {
    $('#lockError').textContent = err instanceof TypeError ? "Can't reach Motu. Check your connection." : err.message;
  }
};
$('#lockBtn').onclick = () => lock();
// Auto-lock after 2 minutes in the background.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (token() && hiddenAt && Date.now() - hiddenAt > 120000) lock('Locked while you were away.');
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

function bubble(m) {
  const n = el('div', { className: 'msg ' + m.role });
  if (m.role === 'model') markdown(n, m.text);
  else {
    for (const b of m.images || []) n.append(el('img', { src: 'data:image/jpeg;base64,' + b, alt: 'Attached image' }));
    n.append(m.text);
  }
  feed.append(n);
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

/* History */
function drawer(open) { $('#side').classList.toggle('open', open); $('#shade').hidden = !open; }
function history_() {
  $('#list').replaceChildren(...chats.map(c => el('li', { className: c === current ? 'active' : '' },
    el('button', { className: 'open-chat', onclick: () => { abort?.abort(); current = c; render(); history_(); drawer(false); } },
      c.title, el('small', { textContent: new Date(c.time).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) })),
    el('button', { textContent: '✎', ariaLabel: 'Rename', onclick: () => {
      const t = prompt('Rename chat', c.title)?.trim();
      if (t) { c.title = t; save(); history_(); }
    } }),
    el('button', { textContent: '🗑', ariaLabel: 'Delete', onclick: () => {
      if (!confirm(`Delete "${c.title}"?`)) return;
      if (c === current) { abort?.abort(); current = null; render(); }
      chats = chats.filter(x => x !== c); save(); history_();
    } }))));
}
$('#menu').onclick = () => { history_(); drawer(true); };
$('#shade').onclick = () => drawer(false);
$('#new').onclick = () => { abort?.abort(); current = null; pending = []; previews(); render(); };

/* Images */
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
function previews() {
  $('#previews').replaceChildren(...pending.map((b, i) => el('img', {
    src: 'data:image/jpeg;base64,' + b, alt: 'Tap to remove', title: 'Tap to remove',
    onclick: () => { pending.splice(i, 1); previews(); }
  })));
}
$('#plus').onclick = () => $('#attach').hidden = !$('#attach').hidden;
document.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { $('#attach').hidden = true; $('#' + b.dataset.pick).click(); });
for (const id of ['#camera', '#gallery']) $(id).onchange = async e => {
  for (const f of [...e.target.files].slice(0, 4 - pending.length)) {
    try { pending.push(await compress(f)); } catch { alert("That image format couldn't be read. Try a JPEG or PNG."); }
  }
  e.target.value = '';
  previews();
};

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
  let budget = 8; // newest images only, to save mobile data
  const keep = model.value === 'motu-starch-1' ? 31 : 13;
  return chat.messages.slice(-keep).reverse().map(m => {
    const images = (m.images || []).slice(0, budget);
    budget -= images.length;
    return { role: m.role, text: m.text.slice(0, 60000), images };
  }).reverse();
}

async function send() {
  const text = input.value.trim();
  if (abort || (!text && !pending.length)) return;
  rec?.abort();
  if (!current) {
    current = { id: Date.now(), title: text.slice(0, 40) || 'Image question', time: Date.now(), messages: [] };
    chats.unshift(current);
  }
  const chat = current;
  chat.messages.push({ role: 'user', text, images: pending });
  chat.time = Date.now();
  chats = [chat, ...chats.filter(c => c !== chat)];
  pending = []; input.value = ''; grow(); previews(); save(); render(); history_();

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
      body: JSON.stringify({ model: model.value, messages: payload(chat) })
    });
    if (r.status === 401) { lock('Session expired. Unlock again, then resend.'); return; }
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
    if (answer && chats.includes(chat)) { chat.messages.push({ role: 'model', text: answer }); save(); }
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

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
token() ? unlock() : lock();
