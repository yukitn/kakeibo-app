// ホーム（月次サマリ）と履歴（検索・編集・削除）
import { call } from './api.js';
import { getPeriod, shiftPeriod, periodOfKey, today } from './period.js';
import { h, chip, errText, openSheet, toast, yen, dateLabel, fill } from './ui.js';
import { openEntry } from './entry.js';
import { alerts, resolveBudget, level, spentMaps, monthlyTops } from './budget-calc.js';
import { bar, remainText } from './budget.js';
import { ring } from './charts.js';
import { buildCalendar } from './calendar.js';
import { pending, removeItem, syncOutbox, cacheGet, cachePut } from './queue.js';
import { activeProfile } from './store.js';
import * as S from './state.js';

const sum = (items, type) => items.filter((t) => t.type === type).reduce((a, t) => a + Number(t.amount), 0);

function periodLabel(p) { return `${p.from.replace(/-/g, '/')} 〜 ${p.to.replace(/-/g, '/')}`; }

function txTitle(t) {
  const c = S.catById(t.category_id);
  const sub = t.subcategory_id ? S.catById(t.subcategory_id) : null;
  return { icon: c?.icon || (t.type === 'income' ? '💰' : '🧾'), name: c ? c.name + (sub ? ` ＞ ${sub.name}` : '') : '（不明）' };
}

function txRow(t, onOpen) {
  const { icon, name } = txTitle(t);
  const tagNames = t.tags ? String(t.tags).split(';').map((id) => S.tagById(id)?.name).filter(Boolean) : [];
  return h('button', { type: 'button', class: 'tx', onclick: () => onOpen(t) },
    h('span', { class: 'tx-icon', 'aria-hidden': 'true' }, icon),
    h('span', { class: 'tx-main' },
      h('span', { class: 'tx-name' }, name),
      h('span', { class: 'tx-sub muted' }, [S.accById(t.account_id)?.name, t.memo, ...tagNames.map((n) => '#' + n)].filter(Boolean).join(' ・ '))),
    h('span', { class: 'tx-amt ' + t.type }, (t.type === 'income' ? '+' : '−') + yen(t.amount)));
}

/** 取引の詳細（領収書表示・編集・削除） */
export function openDetail(t, onChanged) {
  const { icon, name } = txTitle(t);
  const imgBox = h('div', { class: 'receipt' });
  const msg = h('p', { class: 'msg', role: 'alert' });
  const del = h('button', { type: 'button', class: 'btn small danger', onclick: async () => {
    if (!confirm('この記録を削除しますか？（シート上は削除済みとして残ります）')) return;
    del.disabled = true;
    try {
      await call('tx.delete', { id: t.id }, { user_id: S.currentUserId() });
      toast('削除しました'); close(); onChanged();
    } catch (e) { msg.textContent = errText(e); del.disabled = false; }
  } }, '削除');
  const edit = h('button', { type: 'button', class: 'btn small', onclick: () => { close(); openEntry({ tx: t, onSaved: onChanged }); } }, '編集');
  const user = (S.getBoot().users || []).find((u) => u.id === t.user_id);

  const rows = [
    ['日付', dateLabel(t.date)],
    ['支払い方法/入金先', S.accById(t.account_id)?.name || '—'],
    ['タグ', t.tags ? String(t.tags).split(';').map((id) => S.tagById(id)?.name).filter(Boolean).map((n) => '#' + n).join(' ') || '—' : '—'],
    ['備考', t.memo || '—'],
    S.getBoot().users.length > 1 && ['入力者', user?.name || '—']
  ].filter(Boolean);

  const close = openSheet(h('div', { class: 'detail' },
    h('div', { class: 'sheet-head' }, h('h2', {}, `${icon} ${name}`),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => close(), 'aria-label': '閉じる' }, '✕')),
    h('p', { class: 'big-amt ' + t.type }, (t.type === 'income' ? '+' : '−') + yen(t.amount)),
    h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    imgBox, msg,
    h('div', { class: 'row' }, del, edit)), { label: '取引の詳細' });

  if (t.receipt_file_id) {
    imgBox.append(h('p', { class: 'muted' }, '領収書を読み込み中…'));
    call('image.get', { file_id: t.receipt_file_id }, { user_id: S.currentUserId() }).then((r) => {
      fill(imgBox, h('img', { src: `data:${r.mime};base64,${r.data_base64}`, alt: '領収書' }));
    }).catch((e) => fill(imgBox, h('p', { class: 'msg' }, '領収書を読み込めません: ' + errText(e))));
  }
}

/** 端末に保存済みの未送信入力のカード。無ければ null */
async function pendingCard(body) {
  try {
    const p = activeProfile();
    const q = p ? await pending(p.id) : [];
    if (!q.length) return null;
    const run = async () => {
      const r = await syncOutbox();
      toast(r.sent ? `${r.sent} 件を送信しました` : r.offline ? 'まだ通信できません' : '送信できなかった入力があります');
      paintHome(body);
    };
    return h('div', { class: 'card pending', role: 'status' },
      h('h3', {}, `📤 未送信の入力 ${q.length} 件`),
      h('p', { class: 'muted small-text' }, '通信できなかった入力は、この端末に保存されています。接続すると自動で送信されます。'),
      q.map((x) => h('div', { class: 'row tight hist' },
        h('span', {}, `${x.payload.date.replace(/-/g, '/')}　${yen(x.payload.amount)}`),
        x.failed ? h('span', { class: 'msg small-text' }, '送信できません: ' + x.failed) : h('span', { class: 'muted small-text' }, '送信待ち'),
        x.failed && h('button', { type: 'button', class: 'btn small danger', onclick: async () => { if (confirm('この入力を破棄しますか？')) { await removeItem(x.qid); paintHome(body); } } }, '破棄'))),
      h('button', { type: 'button', class: 'btn small primary', onclick: run }, '今すぐ送信'));
  } catch { return null; }
}

/* ---------- ホーム ---------- */
const goTab = (id) => document.dispatchEvent(new CustomEvent('goto-tab', { detail: id }));

/**
 * ホーム: 1回の通信(dashboard)で全部取得する。前回取得した内容が端末にあれば先に表示し、届き次第、最新に差し替える
 * （GAS の応答待ちで真っ白な時間を作らない）。
 */
export async function paintHome(body) {
  fill(body, h('h2', {}, 'ホーム'), h('p', { class: 'muted' }, '読み込み中…'));
  const pendCard = await pendingCard(body);
  const prof = activeProfile();
  let period;
  try {
    await S.ensureBoot();
    period = getPeriod(today(), S.startDay());
  } catch (e) {
    fill(body, h('h2', {}, 'ホーム'), pendCard, offlineOrError(e));
    return;
  }
  const key = `dash:${prof.id}:${period.key}`;
  const cached = await cacheGet(key).catch(() => null);
  if (cached) renderHome(body, cached, period, pendCard, '更新中…');
  try {
    const d = await call('dashboard', { from: period.from, to: period.to }, { user_id: S.currentUserId() });
    cachePut(key, d).catch(() => {});
    renderHome(body, d, period, pendCard, '');
  } catch (e) {
    if (cached) renderHome(body, cached, period, pendCard, e.code === 'NETWORK' ? 'オフラインのため、最後に取得した内容を表示しています' : errText(e));
    else fill(body, h('h2', {}, 'ホーム'), pendCard, offlineOrError(e));
  }
}

const offlineOrError = (e) => h('p', { class: e.code === 'NETWORK' ? 'muted' : 'msg' },
  e.code === 'NETWORK' ? 'オフラインのため、集計を表示できません。入力は保存でき、接続後に送信されます。' : errText(e));

/** 描画に失敗しても白紙にしない（原因が分かるよう、エラー内容を表示する） */
function renderHome(body, d, period, pendCard, note) {
  try { renderHomeInner(body, d, period, pendCard, note); }
  catch (e) {
    fill(body, h('h2', {}, 'ホーム'), pendCard,
      h('p', { class: 'msg' }, 'ホームの表示でエラーが起きました。他のタブは使えます。内容: ' + (e && e.message ? e.message : e)));
  }
}

function renderHomeInner(body, d, period, pendCard, note) {
  const { income, expense } = d.totals;
  const { top: spentTop } = spentMaps(d.by_category);
  const tops = S.topCategories('expense');

  // 支出の大カテゴリ別内訳（上位5）
  const topRows = tops.map((c) => ({ name: c.name, icon: c.icon || '', amt: spentTop.get(c.id) || 0 })).filter((r) => r.amt > 0).sort((a, b) => b.amt - a.amt).slice(0, 5);
  const max = topRows[0]?.amt || 1;

  // 予算の進捗: 予算のある大カテゴリを、使用率の高い順に
  const mTops = monthlyTops(tops, d.budgets);
  const rows = mTops.map((c) => ({ c, b: resolveBudget(d.budgets, c.id, period.key), used: spentTop.get(c.id) || 0 }))
    .filter((r) => r.b).sort((x, y) => y.used / y.b.amount - x.used / x.b.amount);
  const totalBudget = rows.reduce((a, r) => a + r.b.amount, 0);
  const totalUsed = rows.reduce((a, r) => a + r.used, 0);
  const pct = goalPctSafe(totalUsed, totalBudget);
  const lv = level(totalUsed, totalBudget);
  const al = alerts(mTops, d.budgets, spentTop, period.key);

  const budgetCard = rows.length
    ? h('div', { class: 'card' },
      h('div', { class: 'row tight' }, h('h3', {}, '今月の予算'), h('button', { type: 'button', class: 'btn small ghost', onclick: () => goTab('budget') }, 'くわしく ›')),
      h('div', { class: 'budget-hero' },
        ring(pct, { size: 96, label: '予算の使用率', tone: lv }),
        h('div', { class: 'budget-hero-text' },
          h('div', { class: 'goal-amt' }, `${yen(totalUsed)} / ${yen(totalBudget)}`),
          h('div', { class: 'small-text ' + (lv === 'over' ? 'expense' : 'muted') }, remainText(totalUsed, totalBudget)))),
      rows.slice(0, 6).map(({ c, b, used }) => h('div', { class: 'home-bud' },
        h('div', { class: 'row tight' }, h('span', {}, `${c.icon || ''} ${c.name}`), h('span', { class: 'bud-amt' }, `${yen(used)} / ${yen(b.amount)}`)),
        bar(used, b.amount))),
      rows.length > 6 && h('p', { class: 'note' }, `ほか ${rows.length - 6} 件は「予算」画面で見られます`))
    : h('div', { class: 'card' }, h('h3', {}, '今月の予算'),
      h('p', { class: 'muted' }, 'まだ予算が設定されていません。カテゴリごとに月の予算を決めると、ここで使いすぎを一目で確認できます。'),
      h('button', { type: 'button', class: 'btn small primary', onclick: () => goTab('budget') }, '予算を設定する'));

  fill(body,
    h('h2', {}, 'ホーム'),
    h('p', { class: 'muted' }, `今月（${periodLabel(period)}）`, note && h('span', { class: 'stale-note' }, '　' + note)),
    pendCard,
    al.length > 0 && h('div', { class: 'card alert', role: 'status' }, al.map((a) =>
      h('p', {}, (a.level === 'over' ? '⚠️ ' : '🔔 ') + `${a.category.name}：` +
        (a.level === 'over' ? `予算を ${yen(a.used - a.budget)} 超えています` : `予算の ${Math.round((a.used / a.budget) * 100)}% に達しました`)))),
    h('div', { class: 'summary' },
      h('div', { class: 'card stat' }, h('span', { class: 'muted' }, '収入'), h('strong', { class: 'income' }, yen(income))),
      h('div', { class: 'card stat' }, h('span', { class: 'muted' }, '支出'), h('strong', { class: 'expense' }, yen(expense))),
      h('div', { class: 'card stat' }, h('span', { class: 'muted' }, '収支'), h('strong', { class: income - expense >= 0 ? 'income' : 'expense' }, (income - expense < 0 ? '−' : '') + yen(Math.abs(income - expense))))),
    homeCalendar(body, d, period),
    budgetCard,
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h3', {}, '支出の内訳'),
        topRows.length ? topRows.map((c) => h('div', { class: 'bar-row' },
          h('span', { class: 'bar-label' }, `${c.icon} ${c.name}`),
          h('span', { class: 'bar' }, h('span', { class: 'bar-fill', style: `width:${Math.max(4, Math.round((c.amt / max) * 100))}%` })),
          h('span', { class: 'bar-val' }, yen(c.amt)))) : h('p', { class: 'muted' }, 'まだ支出がありません。右下の「＋ 入力」から入力できます。')),
      h('div', { class: 'card' }, h('h3', {}, '最近の入力'),
        d.recent.length ? h('div', { class: 'tx-list' }, d.recent.map((t) => txRow(t, (x) => openDetail(x, () => paintHome(body)))))
          : h('p', { class: 'muted' }, 'まだ入力がありません。'))));
}

/** ホームの入力カレンダー。ここで何かが失敗しても、ホーム全体は表示し続ける */
function homeCalendar(body, d, period) {
  if (!d.days) return null;
  try {
    return h('div', { class: 'card' },
      h('div', { class: 'row tight' }, h('h3', {}, '入力カレンダー'), h('button', { type: 'button', class: 'btn small ghost', onclick: () => goTab('history') }, 'くわしく ›')),
      h('p', { class: 'muted small-text' }, '● は入力のある日です。日付をタップすると、その日の確認と入力ができます。'),
      buildCalendar(period, d.days, (date) => openDay(date, () => paintHome(body)), { compact: true, todayStr: today() }));
  } catch { return null; }
}

const goalPctSafe = (used, budget) => (budget > 0 ? Math.round((used / budget) * 100) : 0);

/** ある日の入力の確認と、その日付での新規入力 */
export function openDay(date, onChanged = () => {}) {
  const box = h('div', {}, h('p', { class: 'muted' }, '読み込み中…'));
  const close = openSheet(h('div', { class: 'detail' },
    h('div', { class: 'sheet-head' }, h('h2', {}, dateLabel(date)),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => close(), 'aria-label': '閉じる' }, '✕')),
    box,
    h('button', { type: 'button', class: 'btn primary', onclick: () => { close(); openEntry({ date, onSaved: onChanged }); } }, '＋ この日に入力する')), { label: 'この日の入力' });
  call('tx.list', { from: date, to: date, limit: 200 }, { user_id: S.currentUserId() }).then((r) => {
    fill(box, r.items.length
      ? h('div', { class: 'tx-list' }, r.items.map((t) => txRow(t, (x) => { close(); openDetail(x, onChanged); })))
      : h('p', { class: 'muted' }, 'この日の入力はありません'));
  }).catch((e) => fill(box, h('p', { class: 'msg' }, errText(e))));
}

/* ---------- 履歴 ---------- */
const hist = { key: null, keyword: '', type: '', category: '', tag: '', view: 'list', open: new Set() };
const VIEWS = [['list', 'リスト'], ['cal', 'カレンダー'], ['year', '年間']];

export async function paintHistory(body) {
  await S.ensureBoot().catch(() => {});
  if (!hist.key) hist.key = getPeriod(today(), S.startDay()).key;
  const period = periodOfKey(hist.key, S.startDay());
  const year = hist.key.slice(0, 4);
  const yearMode = hist.view === 'year';

  const list = h('div', { class: 'tx-groups' }, h('p', { class: 'muted' }, '読み込み中…'));
  const summary = h('p', { class: 'muted' });
  const reload = () => paintHistory(body);
  const step = (n) => { hist.key = shiftPeriod(hist.key, yearMode ? n * 12 : n, S.startDay()).key; reload(); };

  const kw = h('input', { type: 'search', placeholder: '備考で検索', value: hist.keyword, 'aria-label': '備考で検索',
    onkeydown: (e) => { if (e.key === 'Enter') { hist.keyword = e.target.value.trim(); reload(); } },
    onchange: (e) => { hist.keyword = e.target.value.trim(); reload(); } });
  const catTypes = yearMode && hist.type ? [hist.type] : ['expense', 'income'];
  const catSel = h('select', { 'aria-label': 'カテゴリで絞り込み', onchange: (e) => { hist.category = e.target.value; reload(); } },
    h('option', { value: '' }, 'すべてのカテゴリ'),
    catTypes.flatMap((k) => S.topCategories(k)).map((c) => h('option', { value: c.id, selected: hist.category === c.id }, c.name)));
  const tagSel = h('select', { 'aria-label': 'タグで絞り込み', onchange: (e) => { hist.tag = e.target.value; reload(); } },
    h('option', { value: '' }, 'すべてのタグ'),
    S.tags().map((t) => h('option', { value: t.id, selected: hist.tag === t.id }, '#' + t.name)));

  fill(body,
    h('h2', {}, '履歴'),
    h('div', { class: 'seg small', role: 'group', 'aria-label': '表示の切り替え' },
      VIEWS.map(([k, l]) => h('button', { type: 'button', class: 'seg-btn' + (hist.view === k ? ' on' : ''), 'aria-pressed': String(hist.view === k), onclick: () => { hist.view = k; reload(); } }, l))),
    h('div', { class: 'month-nav' },
      h('button', { type: 'button', class: 'btn small', 'aria-label': yearMode ? '前の年' : '前の月', onclick: () => step(-1) }, '‹'),
      h('strong', {}, yearMode ? `${year}年` : `${hist.key.replace('-', '年')}月`),
      h('button', { type: 'button', class: 'btn small', 'aria-label': yearMode ? '次の年' : '次の月', onclick: () => step(1) }, '›')),
    !yearMode && h('p', { class: 'muted center-text' }, periodLabel(period)),
    h('div', { class: 'seg small', role: 'group', 'aria-label': '収支で絞り込み' },
      [['', 'すべて'], ['expense', '支出'], ['income', '収入']].map(([k, l]) =>
        h('button', { type: 'button', class: 'seg-btn' + (hist.type === k ? ' on' : ''), 'aria-pressed': String(hist.type === k), onclick: () => { hist.type = k; if (yearMode) hist.category = ''; reload(); } }, l))),
    h('div', { class: 'filters' }, yearMode ? catSel : [kw, catSel, tagSel]),
    summary, list);

  try {
    if (yearMode) { await paintYear(list, summary, year, reload); return; }
    const q = { from: period.from, to: period.to, limit: 1000 };
    if (hist.type) q.type = hist.type;
    if (hist.keyword) q.keyword = hist.keyword;
    await S.swr('tx.list', q, (res) => {
      let items = res.items;
      // カテゴリ・タグは端末側で絞り込み（取引の category_id は大カテゴリ、サブは subcategory_id に入る）
      if (hist.category) items = items.filter((t) => t.category_id === hist.category);
      if (hist.tag) items = items.filter((t) => String(t.tags).split(';').includes(hist.tag));

      summary.textContent = `${items.length}件　収入 ${yen(sum(items, 'income'))} ／ 支出 ${yen(sum(items, 'expense'))}`;
      if (hist.view === 'cal') {
        const info = {};
        items.forEach((t) => { const o = info[t.date] || (info[t.date] = { n: 0, amt: 0 }); o.n++; if (t.type === 'expense') o.amt += Number(t.amount); });
        fill(list, h('div', { class: 'card' }, buildCalendar(period, info, (date) => openDay(date, reload), { todayStr: today() }),
          h('p', { class: 'ymat-note' }, '入力のある日は白いマスで、支出の合計（または件数）が出ます。日付をタップすると、その日の確認と入力ができます。上の絞り込み（カテゴリ・タグ・備考）も反映されます。')));
        return;
      }
      if (!items.length) { fill(list, h('p', { class: 'muted' }, '該当する記録はありません')); return; }
      const groups = new Map();
      items.forEach((t) => groups.set(t.date, [...(groups.get(t.date) || []), t]));
      fill(list, ...[...groups].map(([date, arr]) =>
        h('section', { class: 'card' },
          h('h3', { class: 'day' }, dateLabel(date)),
          h('div', { class: 'tx-list' }, arr.map((t) => txRow(t, (x) => openDetail(x, reload)))))));
    });
  } catch (e) {
    fill(list, h('p', { class: 'msg' }, errText(e)));
  }
}

/** 年間表: カテゴリ × 1〜12月。「その月に入力があるか」を一覧する */
async function paintYear(list, summary, year, reload) {
  const nowKey = getPeriod(today(), S.startDay()).key;
  const lastIdx = year === nowKey.slice(0, 4) ? Number(nowKey.slice(5)) : year < nowKey.slice(0, 4) ? 12 : 0;   // この月までを「入力もれ」判定の対象にする
  await S.swr('tx.matrix', { from: `${year}-01-01`, to: `${year}-12-31` }, ({ rows }) => {
    const types = hist.type ? [hist.type] : ['expense', 'income'];
    summary.textContent = '';
    const cards = types.map((type) => yearCard(type, rows.filter((r) => r.type === type && String(r.key).slice(0, 4) === year), year, lastIdx, reload)).filter(Boolean);
    fill(list, ...(cards.length ? cards : [h('p', { class: 'muted' }, '該当する記録はありません')]),
      h('p', { class: 'ymat-note' }, '薄い黄色のマスは、そのカテゴリで他の月には入力があるのに、その月だけ入力がない月です（3か月以上入力があるカテゴリが対象）。金額のマスをタップすると、その月のリストが開きます。カテゴリ名をタップすると、内訳（サブカテゴリ）が開きます。'));
  });
}

function yearCard(type, rows, year, lastIdx, reload) {
  const blank = () => ({ amt: Array(12).fill(0), cnt: Array(12).fill(0) });
  const tops = new Map(), subs = new Map();   // カテゴリID → 月別配列
  rows.forEach((r) => {
    const i = Number(String(r.key).slice(5)) - 1;
    if (!(i >= 0 && i < 12)) return;
    const t = tops.get(r.category_id) || tops.set(r.category_id, blank()).get(r.category_id);
    t.amt[i] += r.amount; t.cnt[i] += r.count;
    if (r.subcategory_id) {
      const s2 = subs.get(r.subcategory_id) || subs.set(r.subcategory_id, blank()).get(r.subcategory_id);
      s2.amt[i] += r.amount; s2.cnt[i] += r.count;
    }
  });
  // 現在のカテゴリ（表示順）＋ 過去に使われた非表示カテゴリ
  let cats = S.topCategories(type);
  const known = new Set(cats.map((c) => c.id));
  [...tops.keys()].filter((id) => !known.has(id)).forEach((id) => { const c = S.catById(id); if (c) cats = [...cats, c]; });
  if (hist.category) cats = cats.filter((c) => c.id === hist.category);
  if (!cats.length) return null;

  const fmt = (n) => Number(n).toLocaleString('ja-JP');
  const cellOf = (arr, i, catId) => {
    const has = arr.cnt[i] > 0;
    const months = arr.cnt.slice(0, lastIdx).filter((n) => n > 0).length;
    const gap = !has && i < lastIdx && months >= 3;
    return h('td', {
      class: 'ym-cell' + (gap ? ' ym-gap' : '') + (has ? '' : ' ym-zero'),
      onclick: () => { hist.view = 'list'; hist.key = `${year}-${String(i + 1).padStart(2, '0')}`; hist.category = catId; reload(); },
      'aria-label': `${i + 1}月${has ? ' ' + fmt(arr.amt[i]) + '円' : gap ? ' 入力なし（もれの可能性）' : ' 入力なし'}`
    }, has ? fmt(arr.amt[i]) : gap ? '未' : '·');
  };
  const total = (arr) => arr.amt.reduce((a, b) => a + b, 0);
  const trs = [];
  const colTotal = Array(12).fill(0);
  cats.forEach((c) => {
    const arr = tops.get(c.id) || blank();
    arr.amt.forEach((a, i) => { colTotal[i] += a; });
    const kids = S.subCategories(c.id).filter((sc) => subs.has(sc.id) || hist.category === c.id);
    const open = kids.length > 0 && (hist.category === c.id || hist.open.has(c.id));
    trs.push(h('tr', {}, h('th', { scope: 'row', class: 'ym-name' },
      kids.length ? h('button', { type: 'button', 'aria-expanded': String(open), onclick: () => { hist.open.has(c.id) ? hist.open.delete(c.id) : hist.open.add(c.id); reload(); } }, `${open ? '▾' : '▸'} ${c.icon || ''}${c.name}`) : `${c.icon || ''}${c.name}`),
      arr.amt.map((_, i) => cellOf(arr, i, c.id)), h('td', { class: 'ym-sum' }, fmt(total(arr)))));
    if (open) kids.forEach((sc) => {
      const sa = subs.get(sc.id) || blank();
      trs.push(h('tr', { class: 'ym-sub' }, h('th', { scope: 'row', class: 'ym-name' }, sc.name),
        sa.amt.map((_, i) => cellOf(sa, i, c.id)), h('td', { class: 'ym-sum' }, fmt(total(sa)))));
    });
  });
  const head = h('tr', {}, h('th', { class: 'ym-name' }, ''),
    Array.from({ length: 12 }, (_, i) => h('th', { scope: 'col', class: i + 1 === lastIdx ? 'now' : '' }, `${i + 1}月`)), h('th', {}, '合計'));
  const foot = h('tr', { class: 'ym-total' }, h('th', { class: 'ym-name' }, '合計'), colTotal.map((a) => h('td', {}, a ? fmt(a) : '·')), h('td', { class: 'ym-sum' }, fmt(colTotal.reduce((a, b) => a + b, 0))));
  return h('section', { class: 'card' },
    h('h3', {}, `${year}年 ${type === 'income' ? '収入' : '支出'}`),
    h('div', { class: 'ymat-wrap' }, h('table', { class: 'ymat' }, h('thead', {}, head), h('tbody', {}, trs, hist.category ? null : foot))));
}
