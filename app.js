"use strict";
/* TEAM MONEY - 配布用 Webアプリ
   データの保存先:
   - config.js に Supabase の URL と anon key が入っていれば Supabase（みんなで共有）
   - 空っぽなら localStorage のお試しモード（この端末の中だけ）
*/
const CFG = window.TEAM_MONEY_CONFIG || { SUPABASE_URL: "", SUPABASE_ANON_KEY: "" };
const USE_SUPABASE = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);
const LS_KEY = "team_money_data_v1";
const LS_MEMBER = "team_money_member_id";

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(36).slice(2, 9));
const yen = (n) => "¥" + Number(n || 0).toLocaleString("ja-JP");
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const todayStr = () => new Date().toISOString().slice(0, 10);

let state = null; // {settings:{passcode,currentSeasonId}, seasons:[], members:[], charges:[], payments:[], incomes:[], expenses:[], messages:[]}
let ui = { mode: "member", memberTab: "home", adminTab: "home", adminUnlocked: sessionStorage.getItem("tm_admin") === "1", threadMemberId: null, editChargeId: null, editIncomeId: null, editExpenseId: null, error: "" };

function defaultData() {
  const sid = uid();
  return {
    settings: { passcode: "", currentSeasonId: sid },
    seasons: [{ id: sid, name: new Date().getFullYear() + "年度", opening_balance: 0 }],
    members: [], charges: [], payments: [], incomes: [], expenses: [], messages: []
  };
}

/* ---------- localStorage モード ---------- */
function localLoad() {
  try { const raw = localStorage.getItem(LS_KEY); if (raw) return JSON.parse(raw); } catch (e) { /* ignore */ }
  const d = defaultData(); localSave(d); return d;
}
function localSave(d) { localStorage.setItem(LS_KEY, JSON.stringify(d)); }

/* ---------- Supabase モード (REST) ---------- */
async function sb(path, opts) {
  opts = opts || {};
  const res = await fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/" + path, {
    method: opts.method || "GET",
    headers: Object.assign({
      apikey: CFG.SUPABASE_ANON_KEY,
      Authorization: "Bearer " + CFG.SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
      Prefer: opts.prefer || "return=representation"
    }, opts.headers || {}),
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  if (!res.ok) throw new Error("Supabase error " + res.status + ": " + (await res.text()));
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
async function sbLoad() {
  const [settingsRows, seasons, members, charges, payments, incomes, expenses, messages] = await Promise.all([
    sb("app_settings?select=key,value"), sb("seasons?select=*&order=created_at.asc"), sb("members?select=*&order=created_at.asc"),
    sb("charges?select=*&order=created_at.asc"), sb("payments?select=*&order=created_at.asc"),
    sb("incomes?select=*&order=created_at.asc"), sb("expenses?select=*&order=created_at.asc"),
    sb("messages?select=*&order=created_at.asc")
  ]);
  const settings = { passcode: "", currentSeasonId: "" };
  settingsRows.forEach((r) => { if (r.key === "passcode") settings.passcode = r.value; if (r.key === "current_season_id") settings.currentSeasonId = r.value; });
  const d = { settings, seasons, members, charges, payments, incomes, expenses, messages };
  if (!d.seasons.length) {
    const s = { id: uid(), name: new Date().getFullYear() + "年度", opening_balance: 0 };
    await sb("seasons", { method: "POST", body: s }); d.seasons = [s];
    await sbSetSetting("current_season_id", s.id); d.settings.currentSeasonId = s.id;
  }
  if (!d.settings.currentSeasonId) d.settings.currentSeasonId = d.seasons[d.seasons.length - 1].id;
  return d;
}
async function sbSetSetting(key, value) {
  await sb("app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates,return=representation", body: { key, value } });
}

/* ---------- データ操作（両モード共通の入口） ---------- */
async function loadAll() { state = USE_SUPABASE ? await sbLoad() : localLoad(); }
async function insertRow(table, row) {
  if (USE_SUPABASE) { await sb(table, { method: "POST", body: row }); state[table === "app_settings" ? "settings" : table].push(row); }
  else { state[table].push(row); localSave(state); }
}
async function updateRow(table, id, patch) {
  if (USE_SUPABASE) await sb(table + "?id=eq." + encodeURIComponent(id), { method: "PATCH", body: patch });
  const arr = state[table]; const i = arr.findIndex((r) => r.id === id);
  if (i >= 0) Object.assign(arr[i], patch);
  if (!USE_SUPABASE) localSave(state);
}
async function deleteRow(table, id) {
  if (USE_SUPABASE) await sb(table + "?id=eq." + encodeURIComponent(id), { method: "DELETE", prefer: "return=minimal" });
  state[table] = state[table].filter((r) => r.id !== id);
  if (table === "members") {
    state.charges = state.charges.filter((c) => c.member_id !== id);
    state.messages = state.messages.filter((m) => m.member_id !== id);
  }
  if (table === "charges") state.payments = state.payments.filter((p) => p.charge_id !== id);
  if (!USE_SUPABASE) localSave(state);
}
async function setSetting(key, value) {
  if (key === "passcode") state.settings.passcode = value;
  if (key === "current_season_id") state.settings.currentSeasonId = value;
  if (USE_SUPABASE) await sbSetSetting(key === "currentSeasonId" ? "current_season_id" : key, value);
  else localSave(state);
}

/* ---------- 計算 ---------- */
const curSeason = () => state.seasons.find((s) => s.id === state.settings.currentSeasonId) || state.seasons[state.seasons.length - 1];
const seasonCharges = () => state.charges.filter((c) => c.season_id === curSeason().id);
const seasonIncomes = () => state.incomes.filter((i) => i.season_id === curSeason().id);
const seasonExpenses = () => state.expenses.filter((e) => e.season_id === curSeason().id);
const paidFor = (chargeId) => state.payments.filter((p) => p.charge_id === chargeId).reduce((a, p) => a + Number(p.amount), 0);
const chargeStatus = (c) => (paidFor(c.id) >= Number(c.amount) ? "支払済み" : "未払い");
const isOverdue = (c) => chargeStatus(c) === "未払い" && c.due_date && c.due_date < todayStr();
function overview() {
  const ch = seasonCharges();
  const total = ch.reduce((a, c) => a + Number(c.amount), 0);
  const collected = ch.reduce((a, c) => a + Math.min(paidFor(c.id), Number(c.amount)), 0);
  const otherIncome = seasonIncomes().reduce((a, i) => a + Number(i.amount), 0);
  const expenses = seasonExpenses().reduce((a, e) => a + Number(e.amount), 0);
  const opening = Number(curSeason().opening_balance || 0);
  return { total, collected, otherIncome, expenses, opening, remaining: total - collected, usable: opening + collected + otherIncome - expenses, rate: total ? Math.round((collected / total) * 100) : 0 };
}
function unpaidMembers() {
  const map = new Map();
  seasonCharges().filter((c) => chargeStatus(c) === "未払い").forEach((c) => {
    const m = state.members.find((x) => x.id === c.member_id);
    if (!m) return;
    if (!map.has(m.id)) map.set(m.id, { member: m, count: 0, total: 0, earliestDue: "", hasOverdue: false });
    const e = map.get(m.id); const rest = Number(c.amount) - paidFor(c.id);
    e.count++; e.total += rest;
    if (c.due_date && (!e.earliestDue || c.due_date < e.earliestDue)) e.earliestDue = c.due_date;
    if (isOverdue(c)) e.hasOverdue = true;
  });
  return [...map.values()];
}
const memberById = (id) => state.members.find((m) => m.id === id);
const myMemberId = () => localStorage.getItem(LS_MEMBER) || "";

/* ---------- 画面描画 ---------- */
const app = document.getElementById("app");
const tabbar = document.getElementById("tabbar");

function homeHTML(showReminderButtons) {
  const o = overview();
  const unpaid = unpaidMembers();
  const overdueCount = seasonCharges().filter(isOverdue).length;
  let h = "";
  h += '<section class="card"><div class="label">' + esc(curSeason().name) + ' ・ チームが使えるお金</div><div class="big-money">' + yen(o.usable) + '</div>';
  if (o.opening) h += '<div class="row"><span>前年度からの繰越</span><span>' + yen(o.opening) + '</span></div>';
  h += '<div class="row"><span>部員からの回収</span><span>' + yen(o.collected) + '</span></div>';
  h += '<div class="row"><span>その他の収入</span><span>' + yen(o.otherIncome) + '</span></div>';
  h += '<div class="row"><span>支出</span><span>−' + yen(o.expenses) + '</span></div></section>';
  h += '<section class="card"><div class="row"><span>請求総額</span><span>' + yen(o.total) + '</span></div>';
  h += '<div class="row"><span>回収済み</span><span>' + yen(o.collected) + '</span></div>';
  h += '<div class="row"><span>未回収</span><span>' + yen(o.remaining) + '</span></div>';
  h += '<div class="row"><span>回収率</span><span>' + o.rate + '%</span></div>';
  if (overdueCount) h += '<p class="overdue">期限切れの未払いが ' + overdueCount + ' 件あります</p>';
  h += '</section>';
  h += '<section class="card"><h2>未払いの部員</h2>';
  if (!unpaid.length) h += '<p class="empty">未払いの人はいません</p>';
  unpaid.forEach((u) => {
    h += '<div class="row"><span>' + esc(u.member.name) + (u.hasOverdue ? ' <span class="badge red">期限切れ</span>' : '') + '</span><span>' + u.count + '件 / ' + yen(u.total) + '</span></div>';
    if (showReminderButtons) h += '<button class="sub small" type="button" data-remind="' + u.member.id + '">催促をコピー</button>';
  });
  h += '</section>';
  return h;
}

function chargesListHTML(list, admin) {
  if (!list.length) return '<p class="empty">請求はまだありません</p>';
  return list.map((c) => {
    const paid = paidFor(c.id); const rest = Number(c.amount) - paid; const st = chargeStatus(c);
    const pays = state.payments.filter((p) => p.charge_id === c.id);
    let h = '<div class="card"><div class="row"><strong>' + esc(c.item) + '</strong><span class="' + (isOverdue(c) ? "overdue" : "") + '">' + yen(c.amount) + '</span></div>';
    const m = memberById(c.member_id);
    h += '<div class="row"><span>' + esc(m ? m.name : "") + '</span><span class="badge' + (st === "未払い" ? " red" : "") + '">' + st + '</span></div>';
    h += '<div class="row"><span>期限 ' + esc(c.due_date || "なし") + (isOverdue(c) ? ' <span class="overdue">期限切れ</span>' : "") + '</span><span>' + esc(c.payment_method) + '</span></div>';
    h += '<div class="row"><span>入金済み ' + yen(paid) + '</span><span>残り ' + yen(rest) + '</span></div>';
    if (c.memo) h += '<div class="label">メモ: ' + esc(c.memo) + '</div>';
    if (pays.length) h += '<div class="label">入金履歴: ' + pays.map((p) => esc(p.pay_date || "") + " " + yen(p.amount)).join(" / ") + '</div>';
    if (admin) {
      h += '<form data-payform="' + c.id + '"><label>入金日</label><input type="date" name="pay_date" value="' + todayStr() + '" required><label>入金額</label><input type="number" name="amount" min="1" required><button class="sub small" type="submit">入金を記録</button></form>';
      h += '<div class="row"><button class="sub small" type="button" data-editcharge="' + c.id + '">編集</button><button class="danger small" type="button" data-delcharge="' + c.id + '">削除</button></div>';
    }
    return h + "</div>";
  }).join("");
}

function render() {
  document.getElementById("season-label").textContent = state ? curSeason().name : "";
  document.getElementById("demo-badge").hidden = USE_SUPABASE;
  document.getElementById("mode-member-btn").classList.toggle("active", ui.mode === "member");
  document.getElementById("mode-admin-btn").classList.toggle("active", ui.mode === "admin");
  if (!state) return;
  if (ui.mode === "admin") renderAdmin(); else renderMember();
  bindEvents();
}

function setTabs(tabs, active, attr) {
  tabbar.innerHTML = tabs.map((t) => '<button type="button" data-' + attr + '="' + t.id + '" class="' + (active === t.id ? "active" : "") + '">' + t.label + '</button>').join("");
}

/* ---------- 部員モード ---------- */
function renderMember() {
  setTabs([{ id: "home", label: "ホーム" }, { id: "charges", label: "自分の請求" }, { id: "messages", label: "メッセージ" }], ui.memberTab, "mtab");
  let h = ui.error ? '<div class="error">' + esc(ui.error) + "</div>" : "";
  if (ui.memberTab === "home") { app.innerHTML = h + homeHTML(false); return; }
  const me = memberById(myMemberId());
  if (!me) {
    // 入室（初回だけコード入力。以後はこの端末に固定）
    const candidates = state.members.filter((m) => !m.hidden);
    h += '<section class="card"><h2>入室</h2><p class="label">管理者から教えてもらった6桁の入室コードを入れてください。入室は最初の1回だけです。</p>';
    h += '<form id="claim-form"><label>自分の名前</label><select name="member_id" required><option value="">選んでください</option>';
    candidates.forEach((m) => { h += '<option value="' + m.id + '"' + (m.claimed ? " disabled" : "") + '>' + esc(m.name) + (m.claimed ? "（別の端末で入室中）" : (m.entry_code ? "" : "（コード未発行）")) + "</option>"; });
    h += '</select><label>入室コード（6桁）</label><input name="code" inputmode="numeric" maxlength="6" required><button class="primary" type="submit">入室する</button></form></section>';
    app.innerHTML = h; return;
  }
  if (ui.memberTab === "charges") {
    const mine = seasonCharges().filter((c) => c.member_id === me.id);
    const myUnpaid = mine.filter((c) => chargeStatus(c) === "未払い").reduce((a, c) => a + Number(c.amount) - paidFor(c.id), 0);
    h += '<section class="card"><div class="label">' + esc(me.name) + ' さんの未払い合計</div><div class="big-money">' + yen(myUnpaid) + "</div></section>";
    h += chargesListHTML(mine, false);
    app.innerHTML = h; return;
  }
  // messages
  const msgs = state.messages.filter((m) => m.member_id === me.id);
  h += '<section class="card"><h2>管理者とのメッセージ</h2><p class="label">他の部員には見えません。</p>';
  h += msgs.length ? msgs.map((m) => '<div class="msg ' + m.sender + '">' + esc(m.body) + "</div>").join("") : '<p class="empty">まだメッセージはありません</p>';
  h += '<form id="msg-form"><label>メッセージ（払えない理由など）</label><textarea name="body" rows="3" required></textarea><button class="primary" type="submit">管理者に送る</button></form></section>';
  app.innerHTML = h;
}

/* ---------- 管理者モード ---------- */
function renderAdmin() {
  if (!state.settings.passcode) {
    setTabs([], "", "atab");
    app.innerHTML = '<section class="card"><h2>管理者の暗証番号を決めてください</h2><p class="label">4〜8桁の数字。次回から管理者画面に入る時に必要です。</p><form id="pass-set-form"><label>暗証番号</label><input name="passcode" inputmode="numeric" minlength="4" maxlength="8" required><button class="primary" type="submit">設定する</button></form></section>';
    return;
  }
  if (!ui.adminUnlocked) {
    setTabs([], "", "atab");
    app.innerHTML = (ui.error ? '<div class="error">' + esc(ui.error) + "</div>" : "") + '<section class="card"><h2>管理者ログイン</h2><form id="pass-form"><label>暗証番号</label><input name="passcode" inputmode="numeric" maxlength="8" required><button class="primary" type="submit">管理者画面を開く</button></form></section>';
    return;
  }
  setTabs([{ id: "home", label: "ホーム" }, { id: "charges", label: "請求" }, { id: "members", label: "部員" }, { id: "incomes", label: "収入" }, { id: "expenses", label: "支出" }, { id: "messages", label: "メッセージ" }], ui.adminTab, "atab");
  let h = ui.error ? '<div class="error">' + esc(ui.error) + "</div>" : "";
  const t = ui.adminTab;
  if (t === "home") {
    h += homeHTML(true);
    h += '<details class="card"><summary>暗証番号の変更</summary><form id="pass-change-form"><label>今の暗証番号</label><input name="old" inputmode="numeric" required><label>新しい暗証番号（4〜8桁）</label><input name="next" inputmode="numeric" minlength="4" maxlength="8" required><button class="sub" type="submit">変更する</button></form></details>';
  } else if (t === "charges") {
    h += '<details class="card" open><summary>請求を作る</summary><form id="charge-form">';
    h += '<label>請求項目（自由入力）</label><input name="item" required placeholder="例：部費、遠征費、合宿費など">';
    h += '<label>金額</label><input name="amount" type="number" min="1" required>';
    h += '<label>支払期限</label><input name="due_date" type="date">';
    h += '<label>支払方法</label><select name="payment_method"><option>現金</option><option>銀行振込</option></select>';
    h += '<label>メモ</label><input name="memo">';
    h += '<label>請求する部員</label><label class="checkline"><input type="checkbox" id="select-all"> 全員を選択</label><div id="member-checks">';
    state.members.filter((m) => !m.hidden).forEach((m) => { h += '<label class="checkline"><input type="checkbox" name="member_ids" value="' + m.id + '"> ' + esc(m.name) + "</label>"; });
    h += '</div><div class="label"><span id="sel-count">0</span>人 選択中</div><button class="primary" type="submit">選んだ全員分を一回で作成</button></form></details>';
    if (ui.editChargeId) {
      const c = state.charges.find((x) => x.id === ui.editChargeId);
      if (c) h += '<section class="card"><h2>請求の編集</h2><form id="charge-edit-form"><label>請求項目</label><input name="item" value="' + esc(c.item) + '" required><label>金額</label><input name="amount" type="number" min="1" value="' + c.amount + '" required><label>支払期限</label><input name="due_date" type="date" value="' + esc(c.due_date || "") + '"><label>支払方法</label><select name="payment_method"><option' + (c.payment_method === "現金" ? " selected" : "") + '>現金</option><option' + (c.payment_method === "銀行振込" ? " selected" : "") + '>銀行振込</option></select><label>メモ</label><input name="memo" value="' + esc(c.memo) + '"><button class="primary" type="submit">保存する</button></form></section>';
    }
    h += chargesListHTML(seasonCharges(), true);
  } else if (t === "members") {
    h += '<section class="card"><h2>部員を追加</h2><form id="member-add-form"><label>名前</label><input name="name" required><button class="primary" type="submit">追加する</button></form></section>';
    h += '<section class="card"><h2>部員一覧</h2>';
    state.members.forEach((m) => {
      h += '<div class="row"><span>' + esc(m.name) + (m.hidden ? ' <span class="badge">非表示（卒業など）</span>' : "") + (m.claimed ? ' <span class="badge">入室済み</span>' : "") + '</span></div>';
      h += '<div class="row"><button class="sub small" type="button" data-issue="' + m.id + '">入室コードを発行</button>' + (m.claimed ? '<button class="danger small" type="button" data-reset="' + m.id + '">入室をリセット</button>' : "") + '<button class="danger small" type="button" data-delmember="' + m.id + '">削除</button></div>';
      h += '<form data-rename="' + m.id + '"><label>名前の変更</label><input name="name" value="' + esc(m.name) + '"><button class="sub small" type="submit">変更</button></form>';
    });
    h += '</section>';
    h += '<details class="card"><summary>年度の切り替え</summary><form id="rollover-form"><label>新しい年度名</label><input name="season_name" value="' + (new Date().getFullYear() + 1) + '年度" required><p class="label">今の「使えるお金」が新しい年度の繰越金になります。卒業する部員は選んでください（非表示になります。過去の記録は残ります）。</p>';
    state.members.filter((m) => !m.hidden).forEach((m) => { h += '<label class="checkline"><input type="checkbox" name="grad_ids" value="' + m.id + '"> ' + esc(m.name) + "</label>"; });
    h += '<button class="primary" type="submit">新しい年度を始める</button></form></details>';
  } else if (t === "incomes" || t === "expenses") {
    const isInc = t === "incomes";
    const list = isInc ? seasonIncomes() : seasonExpenses();
    h += '<section class="card"><h2>' + (isInc ? "収入" : "支出") + 'を追加</h2><form id="money-form"><label>項目（自由入力）</label><input name="item" required placeholder="' + (isInc ? "例：スポンサー、学校、OB会寄付など" : "例：バス代、大会参加費など") + '"><label>日付</label><input name="d" type="date" value="' + todayStr() + '" required><label>金額</label><input name="amount" type="number" min="1" required><label>メモ</label><input name="memo"><button class="primary" type="submit">追加する</button></form></section>';
    h += list.map((r) => '<div class="card"><div class="row"><strong>' + esc(r.item) + '</strong><span>' + yen(r.amount) + '</span></div><div class="label">' + esc(isInc ? r.income_date : r.expense_date) + (r.memo ? " / " + esc(r.memo) : "") + '</div><form data-moneyedit="' + r.id + '" data-kind="' + t + '"><label>項目</label><input name="item" value="' + esc(r.item) + '" required><label>金額</label><input name="amount" type="number" min="1" value="' + r.amount + '" required><label>メモ</label><input name="memo" value="' + esc(r.memo) + '"><button class="sub small" type="submit">保存</button> <button class="danger small" type="button" data-moneydel="' + r.id + '" data-kind="' + t + '">削除</button></form></div>').join("") || '<p class="empty">まだありません</p>';
  } else if (t === "messages") {
    const threads = state.members.filter((m) => state.messages.some((x) => x.member_id === m.id));
    h += '<section class="card"><h2>メッセージ</h2>';
    if (!threads.length) h += '<p class="empty">まだメッセージはありません</p>';
    threads.forEach((m) => { const last = state.messages.filter((x) => x.member_id === m.id).slice(-1)[0]; h += '<div class="row"><span>' + esc(m.name) + '</span><button class="sub small" type="button" data-thread="' + m.id + '">開く</button></div><div class="label">' + esc(last ? last.body.slice(0, 40) : "") + "</div>"; });
    h += "</section>";
    if (ui.threadMemberId) {
      const m = memberById(ui.threadMemberId);
      if (m) {
        const msgs = state.messages.filter((x) => x.member_id === m.id);
        h += '<section class="card"><h2>' + esc(m.name) + ' さんとのやり取り</h2>' + msgs.map((x) => '<div class="msg ' + x.sender + '">' + esc(x.body) + "</div>").join("");
        h += '<form id="admin-msg-form"><label>返信</label><textarea name="body" rows="3" required></textarea><button class="primary" type="submit">返信する</button></form></section>';
      }
    }
  }
  app.innerHTML = h;
}

/* ---------- イベント ---------- */
async function act(fn) { ui.error = ""; try { await fn(); } catch (e) { ui.error = "うまくいきませんでした: " + e.message; } render(); }
function bindEvents() {
  document.querySelectorAll("[data-mtab]").forEach((b) => b.onclick = () => { ui.memberTab = b.dataset.mtab; render(); });
  document.querySelectorAll("[data-atab]").forEach((b) => b.onclick = () => { ui.adminTab = b.dataset.atab; render(); });
  document.querySelectorAll("[data-remind]").forEach((b) => b.onclick = async () => {
    const u = unpaidMembers().find((x) => x.member.id === b.dataset.remind); if (!u) return;
    const text = u.member.name + "さん、未払いのお知らせです。\n未払い: " + u.count + "件 / 合計 " + yen(u.total) + "\n期限: " + (u.earliestDue || "なし") + (u.hasOverdue ? "（期限を過ぎています）" : "") + "\nお支払いをお願いします。";
    try { await navigator.clipboard.writeText(text); b.textContent = "コピーしました"; }
    catch (e) { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); b.textContent = "コピーしました"; }
  });
  const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
  on("claim-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); act(async () => {
    const m = memberById(f.get("member_id"));
    if (!m) throw new Error("名前を選んでください");
    if (m.claimed) throw new Error("その名前は別の端末で入室中です");
    if (!m.entry_code) throw new Error("まだ入室コードが発行されていません。管理者に聞いてください");
    if (String(f.get("code")).trim() !== String(m.entry_code)) throw new Error("コードが違います");
    await updateRow("members", m.id, { claimed: true });
    localStorage.setItem(LS_MEMBER, m.id);
  }); });
  on("msg-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); act(async () => {
    await insertRow("messages", { id: uid(), member_id: myMemberId(), sender: "member", body: String(f.get("body")).trim(), created_at: new Date().toISOString() });
  }); });
  on("pass-set-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); act(async () => {
    await setSetting("passcode", String(f.get("passcode")).trim()); ui.adminUnlocked = true; sessionStorage.setItem("tm_admin", "1");
  }); });
  on("pass-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target);
    if (String(f.get("passcode")).trim() === state.settings.passcode) { ui.adminUnlocked = true; sessionStorage.setItem("tm_admin", "1"); ui.error = ""; } else ui.error = "暗証番号が違います";
    render();
  });
  on("pass-change-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); act(async () => {
    if (String(f.get("old")).trim() !== state.settings.passcode) throw new Error("今の暗証番号が違います");
    await setSetting("passcode", String(f.get("next")).trim());
  }); });
  on("member-add-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); act(async () => {
    await insertRow("members", { id: uid(), name: String(f.get("name")).trim(), hidden: false, claimed: false, entry_code: null });
  }); });
  document.querySelectorAll("[data-rename]").forEach((form) => form.addEventListener("submit", (e) => { e.preventDefault(); const f = new FormData(form); act(async () => updateRow("members", form.dataset.rename, { name: String(f.get("name")).trim() })); }));
  document.querySelectorAll("[data-issue]").forEach((b) => b.onclick = () => act(async () => {
    const m = memberById(b.dataset.issue); if (m.claimed) throw new Error("入室済みです。先にリセットしてください");
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await updateRow("members", m.id, { entry_code: code });
    alert(m.name + " さんの入室コードは\n\n" + code + "\n\nです。本人にだけ教えてください。");
  }));
  document.querySelectorAll("[data-reset]").forEach((b) => b.onclick = () => { if (!confirm("この人の入室だけをリセットしますか？（他の部員には影響しません）")) return; act(async () => updateRow("members", b.dataset.reset, { claimed: false, entry_code: null })); });
  document.querySelectorAll("[data-delmember]").forEach((b) => b.onclick = () => { if (!confirm("この部員を削除しますか？請求とメッセージも消えます。")) return; act(async () => { await deleteRow("members", b.dataset.delmember); if (myMemberId() === b.dataset.delmember) localStorage.removeItem(LS_MEMBER); }); });
  const selAll = document.getElementById("select-all");
  if (selAll) selAll.onchange = () => { document.querySelectorAll('input[name="member_ids"]').forEach((c) => { c.checked = selAll.checked; }); updateSelCount(); };
  document.querySelectorAll('input[name="member_ids"]').forEach((c) => c.onchange = updateSelCount);
  function updateSelCount() { const el = document.getElementById("sel-count"); if (el) el.textContent = document.querySelectorAll('input[name="member_ids"]:checked').length; }
  on("charge-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); const ids = [...document.querySelectorAll('input[name="member_ids"]:checked')].map((c) => c.value); act(async () => {
    if (!String(f.get("item")).trim()) throw new Error("請求項目を入力してください");
    if (!ids.length) throw new Error("請求する部員を選んでください");
    for (const mid of ids) await insertRow("charges", { id: uid(), member_id: mid, item: String(f.get("item")).trim(), amount: Number(f.get("amount")), due_date: f.get("due_date") || null, payment_method: f.get("payment_method"), memo: String(f.get("memo") || ""), season_id: curSeason().id });
  }); });
  on("charge-edit-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); const id = ui.editChargeId; act(async () => {
    await updateRow("charges", id, { item: String(f.get("item")).trim(), amount: Number(f.get("amount")), due_date: f.get("due_date") || null, payment_method: f.get("payment_method"), memo: String(f.get("memo") || "") }); ui.editChargeId = null;
  }); });
  document.querySelectorAll("[data-editcharge]").forEach((b) => b.onclick = () => { ui.editChargeId = b.dataset.editcharge; render(); window.scrollTo(0, 0); });
  document.querySelectorAll("[data-delcharge]").forEach((b) => b.onclick = () => { if (!confirm("この請求を削除しますか？")) return; act(async () => deleteRow("charges", b.dataset.delcharge)); });
  document.querySelectorAll("[data-payform]").forEach((form) => form.addEventListener("submit", (e) => { e.preventDefault(); const f = new FormData(form); act(async () => {
    await insertRow("payments", { id: uid(), charge_id: form.dataset.payform, pay_date: f.get("pay_date"), amount: Number(f.get("amount")) });
  }); }));
  on("money-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); const isInc = ui.adminTab === "incomes"; act(async () => {
    if (!String(f.get("item")).trim()) throw new Error("項目を入力してください");
    if (isInc) await insertRow("incomes", { id: uid(), item: String(f.get("item")).trim(), income_date: f.get("d"), amount: Number(f.get("amount")), memo: String(f.get("memo") || ""), season_id: curSeason().id });
    else await insertRow("expenses", { id: uid(), item: String(f.get("item")).trim(), expense_date: f.get("d"), amount: Number(f.get("amount")), memo: String(f.get("memo") || ""), season_id: curSeason().id });
  }); });
  document.querySelectorAll("[data-moneyedit]").forEach((form) => form.addEventListener("submit", (e) => { e.preventDefault(); const f = new FormData(form); const table = form.dataset.kind; act(async () => updateRow(table, form.dataset.moneyedit, { item: String(f.get("item")).trim(), amount: Number(f.get("amount")), memo: String(f.get("memo") || "") })); }));
  document.querySelectorAll("[data-moneydel]").forEach((b) => b.onclick = () => { if (!confirm("削除しますか？")) return; act(async () => deleteRow(b.dataset.kind, b.dataset.moneydel)); });
  document.querySelectorAll("[data-thread]").forEach((b) => b.onclick = () => { ui.threadMemberId = b.dataset.thread; render(); });
  on("admin-msg-form", "submit", (e) => { e.preventDefault(); const f = new FormData(e.target); act(async () => {
    await insertRow("messages", { id: uid(), member_id: ui.threadMemberId, sender: "admin", body: String(f.get("body")).trim(), created_at: new Date().toISOString() });
  }); });
  on("rollover-form", "submit", (e) => { e.preventDefault(); if (!confirm("新しい年度を始めますか？")) return; const f = new FormData(e.target); const grads = [...document.querySelectorAll('input[name="grad_ids"]:checked')].map((c) => c.value); act(async () => {
    const usable = overview().usable;
    const s = { id: uid(), name: String(f.get("season_name")).trim(), opening_balance: usable };
    await insertRow("seasons", s);
    for (const gid of grads) await updateRow("members", gid, { hidden: true });
    await setSetting("current_season_id", s.id);
  }); });
}

document.getElementById("mode-member-btn").onclick = () => { ui.mode = "member"; render(); };
document.getElementById("mode-admin-btn").onclick = () => { ui.mode = "admin"; render(); };

(async function init() {
  try { await loadAll(); } catch (e) { app.innerHTML = '<div class="error">読み込みに失敗しました: ' + esc(e.message) + "</div>"; return; }
  render();
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) { navigator.serviceWorker.register("./sw.js").catch(() => {}); }
})();
