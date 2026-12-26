import { load, save, activeProfile } from './store.js';
import * as auth from './auth.js';
import { call, callWith } from './api.js';
import { h, field, errText, closeAllSheets, fill, toast } from './ui.js';
import * as S from './state.js';
import { paintHome, paintHistory } from './history.js';
import { openEntry } from './entry.js';
import { paintBudget } from './budget.js';
import { paintStats } from './stats.js';
import { paintAssets } from './assets.js';
import { paintGoals } from './goals.js';
import { paintMemo } from './memo.js';
import { syncOutbox } from './queue.js';
import { transactionsCsv, assetsCsv, download } from './csv.js';
import { today } from './period.js';
import { openCategoryManager } from './categories.js';

/** 読み込んだ画面(index.html)の版。style.css?v=N の N（sw.js の CACHE と同じ番号で更新している） */
const appVersion = () => {
  const m = (document.querySelector('link[rel="stylesheet"]')?.getAttribute('href') || '').match(/[?&]v=(\d+)/);
  return m ? `v${m[1]}` : '不明';
};

const root = document.getElementById('app');
const render = (...nodes) => fill(root, ...nodes);

/* ---------- 画面の振り分け ---------- */
function route() {
  const p = activeProfile();
  if (!p) return viewSetup({ first: true });
  if (!auth.isUnlocked()) return viewLock(p);
  return viewMain(lastTab);
}

/* ---------- セットアップ（家計簿の登録 / 合言葉更新） ---------- */
function viewSetup({ first = false, updateProfile = null } = {}) {
  const isUpdate = !!updateProfile;
  const msg = h('p', { class: 'msg', role: 'alert' });
  const name = h('input', { type: 'text', name: 'username', autocomplete: 'username', maxlength: 30, value: updateProfile?.name || '', placeholder: '例: わが家の家計簿' });
  const url = h('input', { type: 'url', inputmode: 'url', autocomplete: 'off', placeholder: 'https://script.google.com/macros/s/…/exec', value: updateProfile?.url || '' });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', minlength: auth.MIN_LENGTH, placeholder: `${auth.MIN_LENGTH}文字以上の英数字` });
  const user = h('input', { type: 'text', autocomplete: 'off', maxlength: 20, placeholder: '例: ゆうき（あとで変更できます）' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, isUpdate ? '合言葉を更新' : '接続して始める');

  const form = h('form', {
    class: 'card form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      msg.textContent = '';
      const problem = auth.validatePassphrase(pass.value);
      if (problem) { msg.textContent = problem; return; }
      if (!name.value.trim()) { msg.textContent = '名前を入力してください'; return; }
      btn.disabled = true; btn.textContent = '接続中…';
      try {
        const u = url.value.trim();
        const info = await callWith(u, pass.value, 'auth.check');
        if (!info.initialized) {
          await callWith(u, pass.value, 'setup.init', { user_name: user.value.trim() });
        }
        const verifier = await auth.makeVerifier(pass.value);
        const s = load();
        if (isUpdate) {
          Object.assign(updateProfile, { name: name.value.trim(), url: u, ...verifier });
        } else {
          const profile = { id: crypto.randomUUID(), name: name.value.trim(), url: u, ...verifier };
          s.profiles.push(profile);
          s.activeId = profile.id;
        }
        save();
        auth.setToken(pass.value);
        S.resetBoot();
        viewMain('home');
      } catch (e) {
        msg.textContent = errText(e);
        btn.disabled = false; btn.textContent = isUpdate ? '合言葉を更新' : '接続して始める';
      }
    }
  },
    field('家計簿の名前', name, 'この端末で見分けるための名前です。あとから変えられます'),
    field('GAS の Web アプリ URL', url, 'スプレッドシートの Apps Script をデプロイして発行された URL'),
    field('合言葉', pass, 'GAS のスクリプトプロパティ API_TOKEN と同じもの。パスワード管理アプリの自動入力が使えます'),
    !isUpdate && field('あなたの表示名（はじめて家計簿を作る人だけ）', user, 'すでにある家計簿につなぐ場合は空欄のままで大丈夫です。あとで設定から自分の名前を追加できます'),
    msg, btn,
    !first && h('button', { class: 'btn ghost', type: 'button', onclick: () => (activeProfile() ? viewMain('settings') : route()) }, 'キャンセル')
  );

  render(h('main', { class: 'center' },
    h('h1', { class: 'logo' }, '🌿 家計簿'),
    h('p', { class: 'lead' }, isUpdate ? '新しい合言葉を入力してください' : 'はじめに、あなたのスプレッドシート（GAS）につなぎます'),
    form,
    h('p', { class: 'note' }, '銀行・証券のIDやパスワード、カード番号は入力しないでください。')
  ));
}

/* ---------- ロック画面 ---------- */
function viewLock(profile) {
  const msg = h('p', { class: 'msg', role: 'alert' });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', placeholder: '合言葉', autofocus: true });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'ひらく');
  const store = load();

  const form = h('form', {
    class: 'card form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      msg.textContent = '';
      btn.disabled = true;
      try {
        if (await auth.unlock(profile, pass.value)) { viewMain(lastTab); return; }
        msg.textContent = '合言葉が違います';
      } finally { btn.disabled = false; pass.select(); }
    }
  },
    // パスワード管理アプリが保存/補完できるよう、ユーザー名欄を同梱
    h('input', { type: 'text', name: 'username', autocomplete: 'username', value: profile.name, class: 'sr-only', tabindex: -1, 'aria-hidden': 'true', readonly: true }),
    field('合言葉', pass), msg, btn,
    store.profiles.length > 1 && h('button', { class: 'btn ghost', type: 'button', onclick: () => switchMenu() }, '別の家計簿に切り替える')
  );

  const switchMenu = () => {
    const list = h('div', { class: 'card list' }, store.profiles.map((p) =>
      h('button', { class: 'btn ghost', type: 'button', onclick: () => { store.activeId = p.id; save(); route(); } }, p.name)));
    render(h('main', { class: 'center' }, h('h1', { class: 'logo' }, '🌿 家計簿'), list));
  };

  render(h('main', { class: 'center' }, h('h1', { class: 'logo' }, '🌿 家計簿'), h('p', { class: 'lead' }, `「${profile.name}」を開きます`, h('br'), '合言葉を入力してください'), form));
  pass.focus();
}

/* ---------- メイン（タブ） ---------- */
const TABS = [
  { id: 'home', label: 'ホーム', icon: '🏠' },
  { id: 'history', label: '履歴', icon: '📒' },
  { id: 'budget', label: '予算', icon: '🎯' },
  { id: 'stats', label: '統計', icon: '📊' },
  { id: 'assets', label: '資産', icon: '💰' },
  { id: 'goals', label: '目標', icon: '🌱' },
  { id: 'memo', label: 'メモ', icon: '🗒️' },
  { id: 'settings', label: '設定', icon: '⚙️' }
];
let lastTab = 'home';

let currentRefresh = () => {};
let entered = false;   // ロック解除後の初回表示で、未送信の送信やショートカット処理を1回だけ行う

function viewMain(tab) {
  lastTab = tab;
  const body = h('div', { class: 'content' });
  const refresh = () => paintTab(tab, body);
  currentRefresh = refresh;
  const nav = h('nav', { class: 'nav', 'aria-label': 'メイン' }, TABS.map((t) =>
    h('button', { class: 'nav-item' + (t.id === tab ? ' active' : ''), type: 'button', 'aria-current': t.id === tab ? 'page' : false, onclick: () => viewMain(t.id) },
      h('span', { class: 'nav-icon', 'aria-hidden': 'true' }, t.icon), h('span', {}, t.label))));
  const fab = !['settings', 'assets', 'goals', 'memo'].includes(tab) && h('button', {
    class: 'fab', type: 'button', 'aria-label': '収支を入力',
    onclick: async () => {
      try { await S.ensureBoot(); } catch (e) { toast(errText(e)); return; }
      openEntry({ onSaved: refresh });
    }
  }, h('span', { class: 'fab-plus', 'aria-hidden': 'true' }, '＋'), h('span', {}, '入力'));
  render(h('div', { class: 'shell' }, nav, h('main', { class: 'main' }, body), fab));
  refresh();
  if (!entered) { entered = true; onEnter(); }
}

/** 未送信の入力を送信（通信できるとき）。送信できたら表示を更新 */
async function runSync() {
  if (!auth.isUnlocked()) return;
  try {
    const r = await syncOutbox();
    if (r.sent) { toast(`保存待ちの ${r.sent} 件を送信しました`); currentRefresh(); }
    else if (r.failed) currentRefresh();
  } catch { /* 次回の機会に再試行 */ }
}

async function onEnter() {
  runSync();
  setTimeout(() => { if (auth.isUnlocked()) S.prefetchLists(); }, 1500);   // 各タブの初回表示を速くする先読み
  // ホーム画面のショートカット（?new=1）から開いたときは、そのまま入力画面を開く
  const params = new URLSearchParams(location.search);
  if (params.get('new') === '1') {
    history.replaceState(null, '', location.pathname);
    try { await S.ensureBoot(); openEntry({ onSaved: currentRefresh }); } catch (e) { toast(errText(e)); }
  }
}

function paintTab(tab, body) {
  if (tab === 'settings') return paintSettings(body);
  if (tab === 'history') return paintHistory(body);
  if (tab === 'budget') return paintBudget(body);
  if (tab === 'stats') return paintStats(body);
  if (tab === 'assets') return paintAssets(body);
  if (tab === 'goals') return paintGoals(body);
  if (tab === 'memo') return paintMemo(body);
  return paintHome(body);
}

/* ---------- 設定 ---------- */
function paintSettings(body) {
  const s = load();
  const p = activeProfile();
  const status = h('p', { class: 'muted', role: 'status' });
  const exportStatus = h('p', { class: 'muted small-text', role: 'status' });

  // 自動バックアップ（スプレッドシートのコピーをドライブに保存）。PCを使わず、ここで有効化・実行できる
  const bkInfo = h('p', {}, '確認中…');
  const bkMsg = h('p', { class: 'muted small-text', role: 'status' });
  const bkEnable = h('button', { class: 'btn small primary', type: 'button', id: 'bk-enable', hidden: true }, '自動バックアップを有効にする');
  const bkRun = h('button', { class: 'btn small', type: 'button', id: 'bk-run' }, '今すぐバックアップ');
  // Google の権限承認が済んでいないとき（初回のみ）は、対処法を添える
  const bkErr = (e) => {
    const m = errText(e);
    return /権限|permission|authoriz|承認/i.test(m) ? `${m}　→ 初回だけ、PCで Apps Script のエディタを開き、関数「setupWeeklyBackup」を選んで「実行」し、権限を承認してください（案内は導入ガイド6）。` : m;
  };
  const paintBackup = (r) => {
    fill(bkInfo,
      h('strong', {}, r.enabled ? '自動バックアップ：有効（毎週日曜の深夜）' : '自動バックアップ：まだ有効になっていません'), h('br'),
      r.last_at ? `最新のコピー：${r.last_at}（${r.count}件を保管。最大${r.keep}件）` : 'コピーはまだありません');
    bkEnable.hidden = !!r.enabled;
  };
  const bkCall = async (action, busyLabel, btn, okMsg) => {
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = busyLabel; bkMsg.textContent = '';
    try { paintBackup(await call(action, {}, { user_id: S.currentUserId() })); bkMsg.textContent = okMsg; }
    catch (e) { bkMsg.textContent = bkErr(e); }
    finally { btn.disabled = false; btn.textContent = label; }
  };
  bkEnable.addEventListener('click', () => bkCall('backup.setup', '設定中…', bkEnable, '自動バックアップを有効にしました'));
  bkRun.addEventListener('click', () => bkCall('backup.run', '作成中…（数秒かかります）', bkRun, 'バックアップを作成しました'));
  call('backup.status', {}, { user_id: S.currentUserId() }).then(paintBackup).catch((e) => { fill(bkInfo, bkErr(e)); });
  async function exportData(kind) {
    exportStatus.textContent = '書き出し中…';
    try {
      const data = await call('data.export', {}, { user_id: S.currentUserId() });
      const stamp = today().replace(/-/g, '');
      if (kind === 'tx') download(`kakeibo-収支-${stamp}.csv`, transactionsCsv(data));
      else if (kind === 'asset') download(`kakeibo-資産-${stamp}.csv`, assetsCsv(data));
      else download(`kakeibo-全データ-${stamp}.json`, JSON.stringify(data, null, 2), 'application/json');
      exportStatus.textContent = `保存しました（収支 ${data.Transactions.length} 件）`;
    } catch (e) { exportStatus.textContent = errText(e); }
  }

  const profiles = h('div', { class: 'card' }, h('h3', {}, 'つないでいる家計簿'),
    s.profiles.map((x) =>
      h('div', { class: 'row' },
        h('span', {}, (x.id === s.activeId ? '● ' : '○ ') + x.name),
        x.id !== s.activeId && h('button', { class: 'btn small', type: 'button', onclick: () => { s.activeId = x.id; save(); auth.lock(); } }, '切替')
      )),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', type: 'button', onclick: () => viewSetup({}) }, '＋ 別の家計簿をつなぐ'),
      h('button', { class: 'btn small', type: 'button', onclick: () => viewSetup({ updateProfile: p }) }, '合言葉を更新')));

  const test = h('button', { class: 'btn small', type: 'button', onclick: async () => {
    status.textContent = '確認中…';
    try { const r = await call('auth.check'); status.textContent = `接続OK（schema v${r.schema_version}）`; }
    catch (e) { status.textContent = errText(e); }
  } }, '接続テスト');

  const mins = h('select', { onchange: (e) => { s.lockMinutes = Number(e.target.value); save(); } },
    [1, 5, 15, 30].map((m) => h('option', { value: m, selected: s.lockMinutes === m }, `${m} 分`)));

  const userSel = h('select', { onchange: (e) => { s.defaultUserId[s.activeId] = e.target.value; save(); } }, h('option', {}, '読み込み中…'));
  const paintUsers = (b) => {
    const cur = s.defaultUserId[s.activeId] || b.users[0]?.id;
    fill(userSel, b.users.map((u) => h('option', { value: u.id, selected: u.id === cur }, u.name)));
  };
  const newUser = h('input', { type: 'text', maxlength: 20, placeholder: '例: パートナーの名前', 'aria-label': '追加する入力者の名前' });
  const userMsg = h('p', { class: 'muted small-text', role: 'status' });
  const USER_COLORS = ['#8FA998', '#8FA7B8', '#D4B067', '#C97B6B', '#A58FB8'];
  const addUser = async () => {
    const name = newUser.value.trim();
    if (!name) { userMsg.textContent = '名前を入力してください'; return; }
    userMsg.textContent = '追加中…';
    try {
      const b = await S.ensureBoot();
      if (b.users.some((u) => u.name === name)) { userMsg.textContent = 'その名前はすでにあります。上の一覧から選んでください'; return; }
      const r = await call('master.upsert', { entity: 'user', item: { name, sort: b.users.length + 1, color: USER_COLORS[b.users.length % USER_COLORS.length] } }, { user_id: S.currentUserId() });
      b.users.push(r);
      s.defaultUserId[s.activeId] = r.id;     // この端末の入力者として選ぶ
      save(); paintUsers(b); newUser.value = '';
      userMsg.textContent = `「${name}」を追加して、この端末の入力者にしました`;
    } catch (e) { userMsg.textContent = errText(e); }
  };
  S.ensureBoot().then(paintUsers).catch(() => fill(userSel, h('option', {}, '（取得できません）')));

  fill(body, 
    h('h2', {}, '設定'),
    profiles,
    h('div', { class: 'card' }, h('h3', {}, '接続'), p && h('p', { class: 'muted break' }, p.url), test, status),
    h('div', { class: 'card' }, h('h3', {}, 'ロック'),
      field('無操作で自動ロックするまで', mins),
      h('button', { class: 'btn small', type: 'button', onclick: () => auth.lock() }, '今すぐロック')),
    h('div', { class: 'card' }, h('h3', {}, 'この端末の入力者'),
      field('この端末で入力する人', userSel, '端末ごとに保存されます（家族それぞれのスマホで選びます）'),
      field('自分の名前が無いとき', newUser, '一覧に自分の名前が無ければ、ここで追加できます'),
      h('button', { class: 'btn small', type: 'button', onclick: addUser }, '＋ 追加して、この端末の入力者にする'), userMsg),
    h('div', { class: 'card' }, h('h3', {}, 'カテゴリ'),
      h('p', { class: 'muted small-text' }, 'カテゴリやサブカテゴリの追加・名前の変更・並べ替え・非表示ができます。非表示にしても過去の記録は残ります。'),
      h('button', { class: 'btn small', type: 'button', id: 'open-categories', onclick: () => openCategoryManager() }, 'カテゴリを管理する')),
    h('div', { class: 'card' }, h('h3', {}, 'バックアップ（自動）'),
      h('p', { class: 'muted small-text' }, 'データが壊れたり消えたりしたときのために、スプレッドシートのコピーを、Googleドライブの「家計簿バックアップ」フォルダに保存します。'),
      bkInfo, h('div', { class: 'row-left' }, bkEnable, bkRun), bkMsg),
    h('div', { class: 'card' }, h('h3', {}, 'バックアップ（書き出し）'),
      h('p', { class: 'muted small-text' }, 'データは常にあなたのスプレッドシートにあります。ここでは Excel などで開ける CSV を保存できます。'),
      h('div', { class: 'row-left' },
        h('button', { class: 'btn small', type: 'button', onclick: () => exportData('tx') }, '収支をCSVで保存'),
        h('button', { class: 'btn small', type: 'button', onclick: () => exportData('asset') }, '資産の残高をCSVで保存'),
        h('button', { class: 'btn small', type: 'button', onclick: () => exportData('json') }, '全データ(JSON)')),
      exportStatus,
      h('p', { class: 'muted small-text' }, '週1回の自動バックアップ（スプレッドシートのコピー）は、導入ガイドの手順で設定できます。')),
    h('div', { class: 'card' }, h('h3', {}, 'アプリのバージョン'),
      h('p', {}, appVersion()),
      h('p', { class: 'muted small-text' }, '更新したのに反映されないときは、アプリを一度完全に終了してから開き直してください（2回繰り返すと確実です）。')),
    h('div', { class: 'card' }, h('h3', {}, 'データについて'),
      h('p', { class: 'muted' }, 'データはあなたのGoogleスプレッドシートに保存されます。この端末には接続先URLと合言葉の検証用ハッシュのみ保存し、合言葉そのものは保存しません。'))
  );
}

/* ---------- 起動 ---------- */
auth.onLock(() => {
  entered = false;
  S.resetBoot();
  closeAllSheets();   // 入力途中のシート・領収書表示を確実に閉じる
  route();
});
auth.startIdleLock();
route();
document.addEventListener('goto-tab', (e) => { if (auth.isUnlocked()) viewMain(e.detail); });

// オフライン表示と、復帰時の自動送信
const netbar = h('div', { class: 'offline-bar', role: 'status', hidden: true }, 'オフラインです。入力は端末に保存され、接続後に自動で送信されます');
document.body.append(netbar);
const paintNet = () => { netbar.hidden = navigator.onLine; };
window.addEventListener('online', () => { paintNet(); runSync(); });
window.addEventListener('offline', paintNet);
paintNet();

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  // 新しいバージョンに切り替わった: 入力中に勝手に再読み込みしない（ロック中だけ即反映、操作中は次回起動で反映）
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (!auth.isUnlocked()) location.reload();
    else toast('アプリを更新しました。次に開いたときから新しくなります');
  });
}
