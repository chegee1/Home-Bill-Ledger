/* CHEGE Home Bill Ledger: front end (plain JavaScript + Supabase) */
const APP_NAME = 'CHEGE Home Bill Ledger';
const C = window.APP_CONFIG || {};
if (!C.SUPABASE_URL || C.SUPABASE_URL.includes('YOUR-PROJECT') || !C.SUPABASE_ANON_KEY || C.SUPABASE_ANON_KEY.includes('YOUR-')) {
  document.getElementById('app').innerHTML =
    '<div class="wrap"><div class="card"><h3>Setup needed</h3><p>Open <b>site/config.js</b>, paste your Supabase project URL and key, then upload the site again. See the README, Part 3.</p></div></div>';
  throw new Error('Missing Supabase config');
}
const sb = supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);

/* ---------------- state ---------------- */
const localMonth = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 7);
const st = { session: null, me: null, profiles: [], periods: [], pays: [], bills: [], audit: [],
             month: localMonth(), tab: 'overview', portal: 'member', authMode: 'signin',
             adminExists: null, dbError: false, loginCheck: false, armed: null, dirty: false, ch: null };

/* ---------------- helpers ---------------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: C.CURRENCY || 'RWF', maximumFractionDigits: 2 }).format(n); }
  catch (e) { return (C.CURRENCY || '') + ' ' + Number(n).toFixed(2); }
};
const fmt = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const sumAmt = a => a.reduce((s, x) => s + Number(x.amount), 0);
const nm = id => (st.profiles.find(p => p.id === id) || {}).name || 'Someone';
const isAdmin = () => !!st.me && st.me.role === 'admin' && st.me.active;
const toast = t => { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => e.hidden = true, 4200); };
const modal = h => { $('#mbox').innerHTML = h + '<p><button data-act="close">Close</button></p>'; $('#modal').hidden = false; };
const closeModal = () => { $('#modal').hidden = true; $('#mbox').innerHTML = ''; if (st.dirty) refresh(); };
const dupOf = p => !!p.proof_hash && st.pays.some(x => x.id !== p.id && x.proof_hash === p.proof_hash && x.status !== 'rejected');

/* ---------------- data ---------------- */
async function loadAll() {
  const uid = st.session.user.id;
  const [pr, pe, pa, bi, au] = await Promise.all([
    sb.from('profiles').select('*').order('created_at'),
    sb.from('periods').select('*').order('month'),
    sb.from('payments').select('*').order('created_at', { ascending: false }),
    sb.from('bill_payments').select('*').order('created_at', { ascending: false }),
    sb.from('audit_log').select('*').order('at', { ascending: false }).limit(200)
  ]);
  const bad = [pr, pe, pa, bi, au].find(r => r.error);
  if (bad) toast(bad.error.message);
  st.profiles = pr.data || []; st.periods = pe.data || []; st.pays = pa.data || [];
  st.bills = bi.data || []; st.audit = au.data || [];
  st.me = st.profiles.find(p => p.id === uid) || null;
}
async function refresh() { st.dirty = false; await loadAll(); renderApp(); }

function monthStats(m) {
  const per = st.periods.find(p => p.month === m);
  const F = per ? Number(per.fixed_amount) : 0;
  const members = st.profiles.filter(p => p.active);
  const rows = members.map(p => {
    const mine = st.pays.filter(x => x.member_id === p.id && x.month === m);
    const ap = sumAmt(mine.filter(x => x.status === 'approved'));
    const pe = sumAmt(mine.filter(x => x.status === 'pending'));
    return { p, ap, pe, out: Math.max(0, F - ap) };
  });
  const collected = sumAmt(st.pays.filter(x => x.month === m && x.status === 'approved'));
  const spent = sumAmt(st.bills.filter(b => b.month === m));
  return { per, F, rows, expected: F * members.length, collected, spent, remainder: collected - spent };
}
function history() {
  const months = new Set([...st.periods.map(p => p.month), ...st.bills.map(b => b.month), ...st.pays.map(p => p.month)]);
  let run = 0;
  return [...months].sort().map(m => {
    const s = monthStats(m); run += s.remainder;
    return { m, collected: s.collected, spent: s.spent, remainder: s.remainder, balance: run };
  }).reverse();
}

/* ---------------- files ---------------- */
function shrink(f) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(f), img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1400 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(b => b ? res(b) : rej(new Error('Could not process the image.')), 'image/jpeg', 0.78);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read this image. Try a screenshot or a PDF.')); };
    img.src = url;
  });
}
async function sha(blob) {
  const b = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function prepFile(f) {
  if (!f || !f.size) throw new Error('Choose a proof file first.');
  if (f.size > 12e6) throw new Error('File is too large (12 MB max).');
  let blob = f, ext = 'pdf';
  if (f.type.startsWith('image/')) { blob = await shrink(f); ext = 'jpg'; }
  else if (f.type !== 'application/pdf') throw new Error('Upload an image or a PDF.');
  if (blob.size > 4e6) throw new Error('File is too large after processing (4 MB max).');
  return { blob, ext, hash: await sha(blob) };
}
async function uploadProof(folder, prep) {
  const path = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${prep.ext}`;
  const { error } = await sb.storage.from('proofs').upload(path, prep.blob, { contentType: prep.blob.type || 'application/octet-stream' });
  if (error) throw error;
  return path;
}
async function loadProofInto(path) {
  const { data, error } = await sb.storage.from('proofs').createSignedUrl(path, 300);
  const el = $('#pf'); if (!el) return;
  if (error) { el.textContent = 'Could not load the proof: ' + error.message; return; }
  el.outerHTML = path.endsWith('.pdf')
    ? `<iframe src="${data.signedUrl}" title="Proof of payment"></iframe><p><a href="${data.signedUrl}" target="_blank" rel="noopener">Open the PDF in a new tab</a></p>`
    : `<img src="${data.signedUrl}" alt="Proof of payment">`;
}
function showProof(path, title, sub) {
  modal(`<h3>${esc(title)}</h3><small>${esc(sub || '')}</small><p id="pf" class="mu">Loading proof…</p>`);
  loadProofInto(path);
}

/* ---------------- sign-in screen (member and admin portals) ---------------- */
function shell(body) {
  const me = st.me;
  const role = me ? (me.role === 'admin' ? 'Admin portal' : 'Member portal') : '';
  return `<header class="bar"><div class="wrap bar-in">
      <div class="brand"><img src="logo-mark.png" alt="" width="40" height="40"><div><b>${APP_NAME}</b><small>${role}</small></div></div>
      <div class="who">${me ? `<small>${esc(me.name)}</small>` : ''}<button data-act="signout">Sign out</button></div>
    </div></header><div class="wrap">${body}</div>`;
}
async function renderAuth() {
  if (st.adminExists === null) {
    try { const { data, error } = await sb.rpc('admin_exists'); st.dbError = !!error; st.adminExists = error ? null : !!data; }
    catch (e) { st.dbError = true; }
  }
  drawAuth();
}
function drawAuth() {
  const admin = st.portal === 'admin';
  const setup = admin && st.adminExists === false;      // first-time admin creation
  const up = !admin && st.authMode === 'signup';         // member self-registration
  const title = setup ? 'Set up the admin account' : admin ? 'Admin login' : up ? 'Create a member account' : 'Member login';
  const hint = setup ? 'First-time setup. You need the secret setup code you saved in Supabase.'
    : admin ? 'For the person who manages the household bills.'
    : up ? 'The admin must activate your account before you can use it.'
    : 'Sign in to see the bills and send your proof of payment.';
  const cta = setup ? 'Create admin account' : up ? 'Create account' : 'Sign in';
  $('#app').innerHTML = `<div class="auth">
    <div class="auth-logo"><img src="logo.png" alt="CHEGE Visuals logo"><b>${APP_NAME}</b></div>
    <div class="seg"><button class="${admin ? '' : 'on'}" data-act="portal" data-v="member">Member login</button><button class="${admin ? 'on' : ''}" data-act="portal" data-v="admin">Admin login</button></div>
    <div class="card"><h3>${title}</h3><small>${hint}</small>
      ${st.dbError ? '<p class="bd">Cannot reach the database. Check site/config.js and that supabase/schema.sql was run.</p>' : ''}
      <form id="fauth">
        ${setup || up ? '<label>Your name<input name="name" required autocomplete="name"></label>' : ''}
        <label>Email<input name="email" type="email" required autocomplete="email"></label>
        <label>Password<input name="password" type="password" minlength="6" required autocomplete="${setup || up ? 'new-password' : 'current-password'}"></label>
        ${setup ? '<label>Admin setup code<input name="code" type="password" required autocomplete="off"></label>' : ''}
        <button class="pri">${cta}</button>
      </form>
      ${!admin ? `<p><button data-act="authmode">${up ? 'I already have an account' : 'Create a member account'}</button></p>` : ''}
    </div></div>`;
}
async function doSignIn(email, password, portal) {
  st.loginCheck = true;                                  // hold the app back until the role is checked
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) { st.loginCheck = false; throw error; }
  const { data: prof, error: e2 } = await sb.from('profiles').select('role').eq('id', data.user.id).maybeSingle();
  if (e2 || !prof || prof.role !== portal) {
    await sb.auth.signOut();
    st.loginCheck = false;
    throw new Error(portal === 'admin' ? 'This account is not an admin. Use the Member login.' : 'This is an admin account. Use the Admin login.');
  }
  st.loginCheck = false; st.session = data.session;
  await start();
}

/* ---------------- app views ---------------- */
function renderApp() {
  if (!st.me) { $('#app').innerHTML = shell('<div class="card empty">Your profile was not found. Sign out and sign in again.</div>'); return; }
  if (!st.me.active) {
    $('#app').innerHTML = shell(`<div class="card empty"><h3>Waiting for activation</h3><p>Hi ${esc(st.me.name)}, the admin needs to activate your account before you can see or add anything.</p>
      <button class="pri" data-act="refresh">Check again</button></div>`);
    return;
  }
  const admin = isAdmin();
  const pend = admin ? st.pays.filter(p => p.status === 'pending').length : 0;
  const tabs = [['overview', 'Overview'], ['payments', 'Payments' + (pend ? `<span class="badge">${pend}</span>` : '')], ['bills', 'Bills paid']];
  if (admin) tabs.push(['members', 'Members']);
  tabs.push(['audit', 'Audit log']);
  if (!tabs.some(t => t[0] === st.tab)) st.tab = 'overview';
  const view = { overview: vOverview, payments: vPayments, bills: vBills, members: vMembers, audit: vAudit }[st.tab]();
  $('#app').innerHTML = shell(`<div class="tabs">${tabs.map(([t, n]) => `<button class="tab ${t === st.tab ? 'on' : ''}" data-act="tab" data-v="${t}">${n}</button>`).join('')}</div>${view}`);
}

function monthPicker() {
  return `<label style="max-width:200px">Month<input type="month" id="month" value="${st.month}"></label>`;
}

function vOverview() {
  const s = monthStats(st.month), admin = isAdmin();
  const setup = admin
    ? `<form class="card form" id="fperiod"><label>Fixed amount each person pays for ${esc(st.month)}<input name="amt" type="number" min="0" step="any" required value="${s.per ? s.F : ''}"></label><button class="pri">${s.per ? 'Update amount' : 'Set amount'}</button></form>`
    : (s.per ? '' : '<div class="card empty">The admin has not set the amount for this month yet.</div>');
  const status = r => {
    if (!s.per) return '<span class="mu">Not set</span>';
    if (r.ap >= s.F) return '<span class="chip ok">Paid</span>';
    if (r.pe > 0) return '<span class="chip no">Awaiting review</span>';
    if (r.ap > 0) return '<span class="chip no">Partly paid</span>';
    return '<span class="chip bd">Unpaid</span>';
  };
  const rows = s.rows.map(r => `<tr><td>${esc(r.p.name)}</td><td class="num">${money(s.F)}</td><td class="num">${money(r.ap)}</td><td class="num">${money(r.pe)}</td><td class="num">${money(r.out)}</td><td>${status(r)}</td></tr>`).join('');
  const hist = history();
  const total = hist.length ? hist[0].balance : 0;
  return `${monthPicker()}${setup}
  <div class="stats">
    <div class="stat"><small>Expected from members</small><b>${money(s.expected)}</b></div>
    <div class="stat"><small>Collected (approved)</small><b>${money(s.collected)}</b></div>
    <div class="stat"><small>Bills paid by admin</small><b>${money(s.spent)}</b></div>
    <div class="stat key"><small>Remainder this month</small><b class="${s.remainder < 0 ? 'bd' : ''}">${money(s.remainder)}</b></div>
    <div class="stat"><small>Fund balance, all months</small><b class="${total < 0 ? 'bd' : ''}">${money(total)}</b></div>
  </div>
  <h2>Who has paid for ${esc(st.month)}</h2>
  <div class="card scroll">${rows ? `<table><tr><th>Member</th><th class="num">Due</th><th class="num">Approved</th><th class="num">Pending</th><th class="num">Outstanding</th><th>Status</th></tr>${rows}</table>` : '<div class="empty">No active members yet.</div>'}</div>
  <h2>Month by month</h2>
  <div class="card scroll">${hist.length ? `<table><tr><th>Month</th><th class="num">Collected</th><th class="num">Bills paid</th><th class="num">Remainder</th><th class="num">Running balance</th></tr>${hist.map(h => `<tr><td>${h.m}</td><td class="num">${money(h.collected)}</td><td class="num">${money(h.spent)}</td><td class="num ${h.remainder < 0 ? 'bd' : ''}">${money(h.remainder)}</td><td class="num ${h.balance < 0 ? 'bd' : ''}">${money(h.balance)}</td></tr>`).join('')}</table>` : '<div class="empty">Nothing recorded yet.</div>'}</div>`;
}

function vPayments() {
  const admin = isAdmin(), me = st.me.id;
  const mine = monthStats(st.month).rows.find(r => r.p.id === me);
  const defAmt = mine && mine.out > 0 ? mine.out : '';
  let list = admin ? st.pays.slice() : st.pays.filter(p => p.member_id === me);
  const rank = { pending: 0, approved: 1, rejected: 2 };
  list.sort((a, b) => (admin ? rank[a.status] - rank[b.status] : 0) || new Date(b.created_at) - new Date(a.created_at));
  const chip = p => p.status === 'approved' ? '<span class="chip ok">Approved</span>' : p.status === 'rejected' ? '<span class="chip bd">Rejected</span>' : '<span class="chip no">Pending</span>';
  const rows = list.map(p => `<div class="row"><div><b>${esc(nm(p.member_id))}</b> <small>${esc(p.month)} · ${money(p.amount)} · ${esc(fmt(p.created_at))}</small>
      ${p.note ? `<br><small>${esc(p.note)}</small>` : ''}${p.reject_reason ? `<br><small class="bd">Rejected: ${esc(p.reject_reason)}</small>` : ''}</div>
      <div class="acts">${dupOf(p) ? '<span class="chip bd" title="Same file used on another payment">Reused proof</span>' : ''}${chip(p)}
      ${admin ? `<button class="${p.status === 'pending' ? 'pri' : ''}" data-act="review" data-id="${p.id}">${p.status === 'pending' ? 'Review' : 'Open'}</button>` : `<button data-act="viewpay" data-id="${p.id}">Proof</button>`}
      ${!admin && p.status === 'pending' ? `<button class="dng" data-act="withdraw" data-id="${p.id}">Withdraw</button>` : ''}</div></div>`).join('');
  return `<h2>Submit a payment</h2>
  <form class="card form" id="fpay">
    <label>Month<input type="month" name="month" required value="${st.month}"></label>
    <label>Amount you paid<input type="number" name="amount" min="0.01" step="any" required value="${defAmt}"></label>
    <label>Reference or note (optional)<input name="note" maxlength="140"></label>
    <label>Proof (image or PDF)<input type="file" name="file" accept="image/*,application/pdf" required></label>
    <button class="pri">Submit for approval</button>
  </form>
  <small>A payment counts as paid only after the admin approves the proof.</small>
  <h2>${admin ? 'All payments' : 'Your payments'}</h2>
  <div class="card">${rows || '<div class="empty">No payments yet.</div>'}</div>`;
}

function vBills() {
  const admin = isAdmin();
  const form = admin ? `<form class="card form" id="fbill">
    <label>Month<input type="month" name="month" required value="${st.month}"></label>
    <label>Bill (for example Electricity)<input name="label" required maxlength="80"></label>
    <label>Amount paid<input type="number" name="amount" min="0.01" step="any" required></label>
    <label>Proof of payment<input type="file" name="file" accept="image/*,application/pdf" required></label>
    <button class="pri">Record bill</button></form>` : '';
  const rows = st.bills.map(b => `<div class="row"><div><b>${esc(b.label)}</b> <small>${esc(b.month)} · ${money(b.amount)} · recorded ${esc(fmt(b.created_at))}</small></div>
    <div class="acts"><button data-act="viewbill" data-id="${b.id}">Proof</button>
    ${admin ? `<button class="dng" data-act="delbill" data-id="${b.id}">${st.armed === 'bill:' + b.id ? 'Tap again' : 'Delete'}</button>` : ''}</div></div>`).join('');
  return `${admin ? '<h2>Record a paid bill</h2>' + form : ''}<h2>Bills paid</h2><div class="card">${rows || '<div class="empty">No bills recorded yet.</div>'}</div>`;
}

function vMembers() {
  const rows = st.profiles.map(p => `<div class="row"><div><b>${esc(p.name)}</b> <small>${esc(p.email || '')}</small></div>
    <div class="acts"><span class="chip ${p.active ? 'ok' : 'no'}">${p.active ? 'Active' : 'Waiting'}</span><span class="chip">${p.role}</span>
    ${p.id !== st.me.id ? `<button class="${p.active ? '' : 'pri'}" data-act="mem" data-id="${p.id}" data-f="active" data-v="${p.active ? 0 : 1}">${p.active ? 'Deactivate' : 'Activate'}</button>
    <button data-act="mem" data-id="${p.id}" data-f="role" data-v="${p.role === 'admin' ? 'member' : 'admin'}">${p.role === 'admin' ? 'Make member' : 'Make admin'}</button>` : ''}</div></div>`).join('');
  return `<h2>Household members</h2><div class="card">${rows || '<div class="empty">No members.</div>'}</div>
    <small>People create their own account on the Member login screen. They appear here as “Waiting” until you activate them.</small>`;
}

function auditText(a) {
  const who = a.actor ? nm(a.actor) : 'System', d = a.details || {};
  const n = d.new || d, o = d.old || {};
  if (a.table_name === 'payments') {
    if (a.action === 'INSERT') return `${who} submitted ${money(n.amount)} for ${n.month}, waiting for review.`;
    if (a.action === 'DELETE') return `${who} withdrew a pending payment of ${money(n.amount)} for ${n.month}.`;
    if (o.status !== n.status) return `${who} ${n.status} ${nm(n.member_id)}’s payment for ${n.month}${Number(o.amount) !== Number(n.amount) ? ` (amount changed from ${money(o.amount)} to ${money(n.amount)})` : ` of ${money(n.amount)}`}${n.reject_reason ? `. Reason: ${n.reject_reason}` : ''}.`;
    return `${who} edited ${nm(n.member_id)}’s payment for ${n.month}.`;
  }
  if (a.table_name === 'bill_payments') {
    if (a.action === 'INSERT') return `${who} recorded the bill “${n.label}” of ${money(n.amount)} for ${n.month}.`;
    if (a.action === 'DELETE') return `${who} deleted the bill “${n.label}” of ${money(n.amount)} for ${n.month}.`;
    return `${who} edited the bill “${n.label}” for ${n.month}.`;
  }
  if (a.table_name === 'periods') {
    if (a.action === 'UPDATE') return `${who} changed the fixed amount for ${n.month} from ${money(o.fixed_amount)} to ${money(n.fixed_amount)}.`;
    if (a.action === 'DELETE') return `${who} removed the fixed amount for ${n.month}.`;
    return `${who} set the fixed amount for ${n.month} to ${money(n.fixed_amount)}.`;
  }
  if (a.table_name === 'profiles') {
    if (a.action === 'INSERT') return `${n.name} created ${n.role === 'admin' ? 'the admin account' : 'an account and is waiting for activation'}.`;
    if (a.action === 'UPDATE') {
      const bits = [];
      if (o.active !== n.active) bits.push(n.active ? 'activated' : 'deactivated');
      if (o.role !== n.role) bits.push('made ' + n.role);
      return `${who} ${bits.join(' and ') || 'edited'} ${n.name}.`;
    }
    return `${who} removed ${n.name}.`;
  }
  return `${who} ${a.action} ${a.table_name}`;
}
function vAudit() {
  return `<h2>Audit log</h2><div class="card">${st.audit.map(a => `<div class="log"><small>${esc(fmt(a.at))}</small><br>${esc(auditText(a))}</div>`).join('') || '<div class="empty">Every action will appear here.</div>'}</div>
  <small>The log is written by the database and cannot be edited from the app.</small>`;
}

/* ---------------- review (admin) ---------------- */
function openReview(id) {
  const p = st.pays.find(x => x.id === id); if (!p) return;
  modal(`<h3>${esc(nm(p.member_id))} · ${esc(p.month)}</h3>
    <small>Submitted ${esc(fmt(p.created_at))}${p.note ? ' · ' + esc(p.note) : ''} · currently ${p.status}</small>
    ${dupOf(p) ? '<p class="bd"><b>Warning:</b> this exact file was used on another payment.</p>' : ''}
    <p id="pf" class="mu">Loading proof…</p>
    <div class="form"><label>Amount to approve<input id="ramt" type="number" step="any" min="0.01" value="${p.amount}"></label>
    <label>Reason (needed to reject)<input id="rrea" maxlength="140" value="${esc(p.reject_reason || '')}"></label></div>
    <p class="acts"><button class="pri" data-act="approve" data-id="${p.id}">Approve</button><button class="dng" data-act="reject" data-id="${p.id}">Reject</button></p>`);
  loadProofInto(p.proof_path);
}
async function decide(id, status) {
  const amt = Number($('#ramt').value), reason = $('#rrea').value.trim();
  if (status === 'approved' && !(amt > 0)) return toast('Enter a valid amount.');
  if (status === 'rejected' && !reason) return toast('Add a reason for rejecting.');
  const patch = status === 'approved' ? { status, amount: amt, reject_reason: null } : { status, reject_reason: reason };
  const { error } = await sb.from('payments').update(patch).eq('id', id);
  if (error) return toast(error.message);
  st.dirty = false; $('#modal').hidden = true; await refresh(); toast(status === 'approved' ? 'Payment approved.' : 'Payment rejected.');
}

/* ---------------- events ---------------- */
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act, id = t.dataset.id;
  try {
    if (a === 'tab') { st.tab = t.dataset.v; st.armed = null; renderApp(); }
    else if (a === 'close') closeModal();
    else if (a === 'signout') await sb.auth.signOut();
    else if (a === 'portal') { st.portal = t.dataset.v; st.authMode = 'signin'; drawAuth(); }
    else if (a === 'authmode') { st.authMode = st.authMode === 'signin' ? 'signup' : 'signin'; drawAuth(); }
    else if (a === 'refresh') await refresh();
    else if (a === 'review') openReview(id);
    else if (a === 'approve') await decide(id, 'approved');
    else if (a === 'reject') await decide(id, 'rejected');
    else if (a === 'viewpay') { const p = st.pays.find(x => x.id === id); showProof(p.proof_path, `${nm(p.member_id)} · ${p.month}`, money(p.amount)); }
    else if (a === 'viewbill') { const b = st.bills.find(x => x.id === id); showProof(b.proof_path, b.label, `${b.month} · ${money(b.amount)}`); }
    else if (a === 'withdraw') {
      const p = st.pays.find(x => x.id === id);
      const { error } = await sb.from('payments').delete().eq('id', id).eq('status', 'pending');
      if (error) return toast(error.message);
      await sb.storage.from('proofs').remove([p.proof_path]);
      await refresh(); toast('Payment withdrawn.');
    }
    else if (a === 'delbill') {
      if (st.armed !== 'bill:' + id) { st.armed = 'bill:' + id; renderApp(); return; }
      st.armed = null;
      const { error } = await sb.from('bill_payments').delete().eq('id', id);
      if (error) return toast(error.message);
      await refresh(); toast('Bill deleted. It stays in the audit log.');
    }
    else if (a === 'mem') {
      const f = t.dataset.f, v = t.dataset.v;
      const { error } = await sb.from('profiles').update(f === 'active' ? { active: v === '1' } : { role: v }).eq('id', id);
      if (error) return toast(error.message);
      await refresh();
    }
  } catch (err) { toast(err.message || 'Something went wrong.'); }
});

document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, d = new FormData(f), btn = f.querySelector('button.pri');
  if (btn) btn.disabled = true;
  try {
    if (f.id === 'fauth') {
      const email = d.get('email').trim(), password = d.get('password');
      const admin = st.portal === 'admin';
      const setup = admin && st.adminExists === false, up = !admin && st.authMode === 'signup';
      if (setup || up) {
        const meta = { name: d.get('name').trim() };
        if (setup) meta.admin_code = d.get('code').trim();
        const { data, error } = await sb.auth.signUp({ email, password, options: { data: meta } });
        if (error) throw new Error(setup ? 'Could not create the admin account. Check the setup code. An admin may already exist.' : error.message);
        if (setup) st.adminExists = true;
        if (!data.session) {
          st.authMode = 'signin'; drawAuth();
          toast('Account created. Confirm your email if asked, then sign in.');
        }
      } else {
        await doSignIn(email, password, st.portal);
      }
    }
    else if (f.id === 'fperiod') {
      const { error } = await sb.from('periods').upsert({ month: st.month, fixed_amount: Number(d.get('amt')) });
      if (error) throw error;
      await refresh(); toast('Amount saved.');
    }
    else if (f.id === 'fpay') {
      const prep = await prepFile(d.get('file'));
      const path = await uploadProof(st.me.id, prep);
      const { error } = await sb.from('payments').insert({
        member_id: st.me.id, month: d.get('month'), amount: Number(d.get('amount')),
        note: d.get('note').trim() || null, proof_path: path, proof_hash: prep.hash });
      if (error) { await sb.storage.from('proofs').remove([path]); throw error; }
      st.month = d.get('month');
      await refresh(); toast('Submitted. The admin will review it.');
    }
    else if (f.id === 'fbill') {
      const prep = await prepFile(d.get('file'));
      const path = await uploadProof('bills', prep);
      const { error } = await sb.from('bill_payments').insert({
        month: d.get('month'), label: d.get('label').trim(), amount: Number(d.get('amount')), proof_path: path });
      if (error) { await sb.storage.from('proofs').remove([path]); throw error; }
      st.month = d.get('month');
      await refresh(); toast('Bill recorded.');
    }
  } catch (err) { toast(err.message || 'Something went wrong.'); if (btn) btn.disabled = false; }
});

document.addEventListener('change', e => {
  if (e.target.id === 'month' && e.target.value) { st.month = e.target.value; renderApp(); }
});
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

/* ---------------- live updates ---------------- */
function subscribe() {
  if (st.ch) return;
  st.ch = sb.channel('household').on('postgres_changes', { event: '*', schema: 'public' }, () => {
    clearTimeout(subscribe.t);
    subscribe.t = setTimeout(() => {
      const el = document.activeElement, typing = el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
      if (!$('#modal').hidden || typing) st.dirty = true; else refresh();
    }, 500);
  }).subscribe();
}
document.addEventListener('focusout', () => { if (st.dirty && $('#modal').hidden) setTimeout(() => { if (st.dirty) refresh(); }, 300); });

/* ---------------- boot ---------------- */
async function start() {
  if (st.loginCheck) return;
  if (st.ch) { sb.removeChannel(st.ch); st.ch = null; }
  if (!st.session) { st.me = null; await renderAuth(); return; }
  await loadAll(); renderApp(); subscribe();
}
let lastUid;
sb.auth.onAuthStateChange((ev, session) => {
  const uid = session && session.user ? session.user.id : null;
  if (uid === lastUid) return;
  lastUid = uid; st.session = session;
  setTimeout(start, 0);   // never await Supabase calls inside this callback
});
