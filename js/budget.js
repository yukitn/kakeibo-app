// 予算画面: 大カテゴリ/サブカテゴリ別の使用率バーと、基本・特定月・特定年の予算設定
import { call } from './api.js';
import { getPeriod, shiftPeriod, periodOfKey, today } from './period.js';
import { h, field, chip, errText, openSheet, toast, yen, fill } from './ui.js';
import { createKeypad, evaluate } from './keypad.js';
import { resolveBudget, level, ratioPct, spentMaps, alerts, parseBudgetText, matchBudgetRows, annualCategoryIds, annualBudget, monthlyTops, yearBudgetTotal } from './budget-calc.js';
import * as S from './state.js';

const st = { key: null, view: 'month', open: new Set() };
const SRC_LABEL = { month: 'この月だけ', year: 'この年', default: '' };
const yearOf = (key) => String(key).slice(0, 4);

export function bar(used, budget, { sub = false } = {}) {
  let lv = level(used, budget);
  if (sub && lv === 'warn') lv = 'ok';                 // サブ単位は強い警告を出さない
  const cls = sub && lv === 'over' ? 'caution' : lv;   // サブの超過は注意色止まり
  return h('div', { class: 'pbar ' + cls, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100,
    'aria-valuenow': ratioPct(used, budget), 'aria-label': '予算の使用率' },
  h('span', { class: 'pbar-fill', style: `width:${ratioPct(used, budget)}%` }));
}

export function remainText(used, budget) {
  const r = budget - used;
  return r >= 0 ? `残り ${yen(r)}` : `${yen(-r)} オーバー`;
}

export async function paintBudget(body) {
  await S.ensureBoot().catch(() => {});
  if (!st.key) st.key = getPeriod(today(), S.startDay()).key;
  const period = periodOfKey(st.key, S.startDay());
  const yearMode = st.view === 'year';
  const year = yearOf(st.key);
  const reload = () => paintBudget(body);
  const step = (n) => { st.key = shiftPeriod(st.key, yearMode ? n * 12 : n, S.startDay()).key; reload(); };
  const list = h('div', {}, h('p', { class: 'muted' }, '読み込み中…'));

  fill(body,
    h('h2', {}, '予算'),
    h('div', { class: 'seg small', role: 'group', 'aria-label': '表示の切り替え' },
      [['month', '月ごと'], ['year', '年間']].map(([k, l]) => h('button', { type: 'button', class: 'seg-btn' + (st.view === k ? ' on' : ''), 'aria-pressed': String(st.view === k), onclick: () => { st.view = k; reload(); } }, l))),
    h('div', { class: 'month-nav' },
      h('button', { type: 'button', class: 'btn small', 'aria-label': yearMode ? '前の年' : '前の月', onclick: () => step(-1) }, '‹'),
      h('strong', {}, yearMode ? `${year}年` : `${st.key.replace('-', '年')}月`),
      h('button', { type: 'button', class: 'btn small', 'aria-label': yearMode ? '次の年' : '次の月', onclick: () => step(1) }, '›')),
    !yearMode && h('p', { class: 'muted center-text' }, `${period.from.replace(/-/g, '/')} 〜 ${period.to.replace(/-/g, '/')}`),
    h('div', { class: 'row-left' }, h('button', { type: 'button', class: 'btn small', id: 'bud-bulk', onclick: () => openBulkBudget(reload) }, '予算をまとめて登録')),
    list);

  try {
    const client = { user_id: S.currentUserId() };
    await S.swrFn(`budget:${st.key}`, async () => {
      const y = yearOf(st.key);
      const [bl, stats, yStats] = await Promise.all([
        call('budget.list', {}, client),
        call('tx.stats', { from: period.from, to: period.to }, client),
        call('tx.stats', { from: `${y}-01-01`, to: `${y}-12-31` }, client)   // 年間表示・年間枠の「今年の使用額」用
      ]);
      return { bl, stats, yStats };
    }, ({ bl, stats, yStats }) => {
      const budgets = bl.items;
      const { top: spentTop, sub: spentSub } = spentMaps(stats.by_category);
      const { top: yTop, sub: ySub } = spentMaps(yStats.by_category);
      const allTops = S.topCategories('expense');
      const tops = monthlyTops(allTops, budgets);                          // 毎月の予算: 年間枠のカテゴリは除く
      const annualTops = allTops.filter((c) => annualCategoryIds(budgets).has(c.id));
      const note = h('p', { class: 'note' }, 'カテゴリ名をタップして予算を設定できます。「▸ 内訳」でサブカテゴリを開けます（サブの予算は別枠で、警告は大カテゴリの合計のみ）。臨時支出のカテゴリは、設定の範囲で「年間枠」を選ぶと「年間枠」欄で年の合計として管理できます。');

      if (yearMode) {
        const cur = getPeriod(today(), S.startDay()).key;
        const upTo = year === cur.slice(0, 4) ? Number(cur.slice(5)) : year < cur.slice(0, 4) ? 12 : 0;
        const ctx = { mode: 'year', budgets, spentTop: yTop, spentSub: ySub, reload, year, upTo };
        let tb = 0, tu = 0, tp = 0;
        tops.forEach((c) => { const b = yearBudgetTotal(budgets, c.id, year); if (b > 0) { tb += b; tu += yTop.get(c.id) || 0; tp += yearBudgetTotal(budgets, c.id, year, upTo); } });
        annualTops.forEach((c) => { const b = annualBudget(budgets, c.id, year); if (b) { tb += b.amount; tu += yTop.get(c.id) || 0; tp += b.amount; } });
        fill(list,
          tb > 0 && h('div', { class: 'card' },
            h('div', { class: 'row tight' }, h('strong', {}, `${year}年の予算の合計`), h('span', { class: 'muted' }, `${yen(tu)} / ${yen(tb)}`)),
            bar(tu, tb), h('p', { class: 'muted small-text' }, remainText(tu, tb)),
            upTo > 0 && upTo < 12 && h('p', { class: 'muted small-text ' + (tu > tp ? 'expense' : '') }, `${upTo}月までの予算 ${yen(tp)}（年間枠は全額を含む）に対し ${tu > tp ? yen(tu - tp) + ' 多い' : yen(tp - tu) + ' 少ない'}`)),
          h('div', { class: 'card' }, h('strong', {}, '毎月の予算（年間の状況）'), tops.map((c) => categoryBlock(c, ctx))),
          annualTops.length > 0 && annualCard(annualTops, budgets, yTop, reload),
          note);
        return;
      }

      // 月ごと: 大カテゴリごとの月の支出状況（サブカテゴリは「内訳」を開いたときだけ表示）
      const ctx = { mode: 'month', budgets, spentTop, spentSub, reload };
      let totalBudget = 0, totalUsed = 0;
      tops.forEach((c) => {
        const b = resolveBudget(budgets, c.id, st.key);
        if (b) { totalBudget += b.amount; totalUsed += spentTop.get(c.id) || 0; }
      });
      const al = alerts(tops, budgets, spentTop, st.key);
      fill(list,
        al.length > 0 && h('div', { class: 'card alert', role: 'status' },
          al.map((a) => h('p', {}, (a.level === 'over' ? '⚠️ ' : '🔔 ') + `${a.category.name}：` +
            (a.level === 'over' ? `予算を ${yen(a.used - a.budget)} 超えています` : `予算の ${Math.round((a.used / a.budget) * 100)}% に達しました`)))),
        totalBudget > 0 && h('div', { class: 'card' },
          h('div', { class: 'row tight' }, h('strong', {}, '予算の合計'), h('span', { class: 'muted' }, `${yen(totalUsed)} / ${yen(totalBudget)}`)),
          bar(totalUsed, totalBudget), h('p', { class: 'muted small-text' }, remainText(totalUsed, totalBudget))),
        h('div', { class: 'card' }, h('strong', {}, '毎月の予算'), tops.map((c) => categoryBlock(c, ctx))),
        annualTops.length > 0 && annualCard(annualTops, budgets, yTop, reload),
        note);
    });
  } catch (e) {
    fill(list, h('p', { class: 'msg' }, errText(e)));
  }
}

/** 年間枠カード: 臨時支出などを「今年の合計」で管理（月次の予算・警告には含めない） */
function annualCard(cats, budgets, yearSpent, reload) {
  const year = yearOf(st.key);
  let tb = 0, tu = 0;
  const rows = cats.map((c) => {
    const b = annualBudget(budgets, c.id, year);
    const used = yearSpent.get(c.id) || 0;
    if (b) { tb += b.amount; tu += used; }
    return h('button', { type: 'button', class: 'bud-head', onclick: () => openBudgetEditor(c, budgets, reload, null, 'annual') },
      h('div', { class: 'row tight' },
        h('span', { class: 'bud-name' }, `${c.icon || ''} ${c.name}`),
        h('span', { class: 'bud-amt' }, b ? `${yen(used)} / ${yen(b.amount)}` : `${yen(used)}　年間枠 未設定`)),
      b ? [bar(used, b.amount), h('span', { class: 'muted small-text ' + (level(used, b.amount) === 'over' ? 'expense' : '') }, remainText(used, b.amount))] : null);
  });
  return h('div', { class: 'card', id: 'annual-card' },
    h('div', { class: 'row tight' }, h('strong', {}, `${year}年の年間枠（臨時支出）`), tb > 0 && h('span', { class: 'muted' }, `${yen(tu)} / ${yen(tb)}`)),
    tb > 0 && bar(tu, tb),
    h('p', { class: 'muted small-text' }, '1月からの合計で管理します。月ごとの予算や警告には含まれません。'),
    rows);
}

/** 大カテゴリ1つ分。ctx.mode: month=この月の予算、year=年の予算（毎月の予算の12か月合計）と今年の使用額 */
function categoryBlock(cat, ctx) {
  const { budgets, spentTop, spentSub, reload, mode } = ctx;
  const isYear = mode === 'year';
  const budgetOf = (c) => isYear ? (yearBudgetTotal(budgets, c.id, ctx.year) || null) : (resolveBudget(budgets, c.id, st.key)?.amount ?? null);
  const src = isYear ? null : resolveBudget(budgets, cat.id, st.key);
  const amount = budgetOf(cat);
  const used = spentTop.get(cat.id) || 0;
  const subs = S.subCategories(cat.id);
  const open = st.open.has(cat.id);
  const pace = isYear && ctx.upTo > 0 && ctx.upTo < 12 && amount ? yearBudgetTotal(budgets, cat.id, ctx.year, ctx.upTo) : 0;
  const head = h('button', { type: 'button', class: 'bud-head', onclick: () => openBudgetEditor(cat, budgets, reload) },
    h('div', { class: 'row tight' },
      h('span', { class: 'bud-name' }, `${cat.icon || ''} ${cat.name}`, src && src.source !== 'default' && h('span', { class: 'badge' }, SRC_LABEL[src.source])),
      h('span', { class: 'bud-amt' }, amount ? `${yen(used)} / ${yen(amount)}` : `${yen(used)}　予算未設定`)),
    amount ? [bar(used, amount), h('span', { class: 'muted small-text ' + (level(used, amount) === 'over' ? 'expense' : '') }, remainText(used, amount) + (pace ? `　（${ctx.upTo}月までの予算 ${yen(pace)}）` : ''))] : null);

  const subRows = open ? subs.map((s) => {
    const sa = budgetOf(s);
    const su = spentSub.get(s.id) || 0;
    if (!sa && !su) return h('button', { type: 'button', class: 'bud-sub muted', onclick: () => openBudgetEditor(s, budgets, reload, cat) }, `└ ${s.name}　予算未設定`);
    return h('button', { type: 'button', class: 'bud-sub', onclick: () => openBudgetEditor(s, budgets, reload, cat) },
      h('div', { class: 'row tight' }, h('span', {}, `└ ${s.name}`), h('span', { class: 'bud-amt' }, sa ? `${yen(su)} / ${yen(sa)}` : yen(su))),
      sa && bar(su, sa, { sub: true }));
  }) : null;
  const toggle = subs.length > 0 && h('button', { type: 'button', class: 'bud-toggle', 'aria-expanded': String(open),
    onclick: () => { open ? st.open.delete(cat.id) : st.open.add(cat.id); reload(); } }, `${open ? '▾' : '▸'} 内訳（サブカテゴリ ${subs.length}）`);
  return h('div', { class: 'bud-block' }, head, toggle, open && h('div', { class: 'bud-subs' }, subRows));
}

/** 予算エディタ: 設定範囲（毎月/この月だけ/この年）を選び、テンキーで金額入力 */
function openBudgetEditor(cat, budgets, reload, parent = null, initial = null) {
  const year = st.key.slice(0, 4);
  const [, mm] = st.key.split('-');
  const eff = resolveBudget(budgets, cat.id, st.key);
  const scopes = [
    { type: 'default', key: '', label: '毎月（基本）' },
    { type: 'month', key: st.key, label: `${year}年${Number(mm)}月だけ` },
    { type: 'year', key: year, label: `${year}年は毎月` },
    { type: 'annual', key: year, label: '年間枠' }
  ];
  const isAnnualCat = annualCategoryIds(budgets).has(cat.id);
  let scope = scopes.find((s) => (initial || (isAnnualCat ? 'annual' : eff && eff.source)) === s.type) || scopes[0];
  const existing = () => budgets.find((b) => b.category_id === cat.id && b.period_type === scope.type && String(b.period_key) === scope.key);

  const amountEl = h('div', { class: 'amount' });
  const exprEl = h('div', { class: 'expr muted' });
  const msg = h('p', { class: 'msg', role: 'alert' });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '設定する範囲' });
  const note = h('p', { class: 'muted small-text' });
  const unit = h('p', { class: 'muted small-text' });
  const delBtn = h('button', { type: 'button', class: 'btn small danger', onclick: () => doDelete() }, 'この設定を削除');
  const saveBtn = h('button', { type: 'button', class: 'btn primary save', onclick: () => doSave() }, '保存する');
  const kp = createKeypad('', (e) => { expr = e; paintAmount(); });
  let expr = '';

  const paintAmount = () => {
    const v = evaluate(expr);
    amountEl.textContent = v === null ? 'エラー' : yen(v);
    exprEl.textContent = /[+\-×÷]/.test(expr) ? expr : '';
  };
  const paintScope = () => {
    fill(seg, ...scopes.map((s) => h('button', {
      type: 'button', class: 'seg-btn' + (s === scope ? ' on' : ''), 'aria-pressed': String(s === scope),
      onclick: () => { scope = s; const e = existing(); kp.set(e ? String(e.amount) : ''); paintScope(); }
    }, s.label)));
    const e = existing();
    delBtn.hidden = !e;
    unit.textContent = scope.type === 'annual' ? `金額は「${year}年の合計」です。` : '金額は「1か月あたり」です。';
    note.textContent = scope.type === 'annual' ? '大型家電などの臨時支出用。1月からの合計で管理し、月の予算・警告・ホームの月合計には含まれません（このカテゴリは月の予算から外れます）。'
      : scope.type === 'default' ? '特別な設定がない月に使われます。'
      : scope.type === 'month' ? 'この月だけ基本の予算を上書きします（月の予算が最優先）。'
        : `${year}年の毎月に適用します（基本より優先、月の設定より後）。`;
  };

  async function doSave() {
    msg.textContent = '';
    const amount = evaluate(expr);
    if (amount === null || !(amount > 0)) { msg.textContent = '金額を入力してください（0にしたい場合は「削除」を使います）'; return; }
    saveBtn.disabled = true;
    try {
      await call('budget.upsert', { category_id: cat.id, period_type: scope.type, period_key: scope.key, amount }, { user_id: S.currentUserId() });
      toast('予算を保存しました'); close(); reload();
    } catch (e) { msg.textContent = errText(e); saveBtn.disabled = false; }
  }
  async function doDelete() {
    const e = existing();
    if (!e || !confirm(`「${scope.label}」の予算設定を削除しますか？`)) return;
    try {
      await call('budget.delete', { id: e.id }, { user_id: S.currentUserId() });
      toast('削除しました'); close(); reload();
    } catch (err) { msg.textContent = errText(err); }
  }

  const close = openSheet(h('div', { class: 'budget-edit' },
    h('div', { class: 'sheet-head' },
      h('h2', {}, `${parent ? parent.name + ' ＞ ' : ''}${cat.name} の予算`),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => close(), 'aria-label': '閉じる' }, '✕')),
    unit,
    seg, note, exprEl, amountEl, kp.el, msg,
    h('div', { class: 'row' }, delBtn, saveBtn)), { label: '予算の設定' });

  const e0 = existing() || (eff && eff.source === scope.type ? existing() : null);
  kp.set(e0 ? String(e0.amount) : '');
  paintScope();
}

/** 予算の一括登録: 「カテゴリ名 金額」の一覧を貼り付け → 確認 → 反映（適用先: 基本 / 今年 / 来年。年額・月額どちらでも） */
function openBulkBudget(reload) {
  const y = Number(today().slice(0, 4));
  const scopes = [['default', '', '基本（毎月・すべての月）'], ['year', String(y), `${y}年（毎月）`], ['year', String(y + 1), `${y + 1}年（毎月）`],
    ['annual', String(y), `${y}年の年間枠（年の合計）`], ['annual', String(y + 1), `${y + 1}年の年間枠（年の合計）`]];
  let scopeIdx = 2, annual = true;
  const scopeSel = h('select', { 'aria-label': '適用先', onchange: (e) => { scopeIdx = Number(e.target.value); paintMode(); } },
    scopes.map((sc, i) => h('option', { value: i, selected: i === scopeIdx }, sc[2])));
  const modeBox = h('div', { class: 'chips' });
  const isAnnualScope = () => scopes[scopeIdx][0] === 'annual';
  const paintMode = () => isAnnualScope() ? fill(modeBox, h('p', { class: 'muted small-text' }, '年間枠は、書いた金額がそのまま「年の合計」になります。')) : fill(modeBox, chip('年額で入力', { selected: annual, onclick: () => { annual = true; paintMode(); } }), chip('月額で入力', { selected: !annual, onclick: () => { annual = false; paintMode(); } }));
  const ta = h('textarea', { rows: 12, placeholder: '食費 540000\n光熱費 216000\n光熱費/電気代 66000\n夫お小遣い 195000', 'aria-label': '予算の一覧' });
  const out = h('div', {});
  let ready = [];
  const close = openSheet(h('div', {},
    h('div', { class: 'sheet-head' }, h('h2', {}, '予算をまとめて登録'),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => close(), 'aria-label': '閉じる' }, '✕')),
    h('p', { class: 'muted small-text' }, '1行に「カテゴリ名 金額」。表計算からそのまま貼り付けられます。サブカテゴリは「光熱費/電気代」の形です。「#」以降はコメントです。同じ適用先の予算は上書きされます。'),
    field('適用先', scopeSel, '「2027年（毎月）」は2027年の毎月の予算、「年間枠」は特別経費・予備費など臨時支出の年の合計です'), modeBox, ta,
    h('button', { type: 'button', class: 'btn', onclick: () => {
      const rows = matchBudgetRows(parseBudgetText(ta.value), S.getBoot()?.categories || [], { annual: annual && !isAnnualScope() });
      if (!rows.length) { fill(out, h('p', { class: 'msg' }, '読み取れる行がありません')); return; }
      ready = rows.filter((r) => r.status === 'ok');
      const NG = { unknown: '該当するカテゴリがありません', error: '金額が読み取れません', zero: '0円のため登録しません' };
      fill(out, h('div', { class: 'card' },
        h('strong', {}, `登録できる行 ${ready.length}件`, rows.length > ready.length && `／ 登録しない行 ${rows.length - ready.length}件`),
        h('ul', { class: 'plan-list' }, rows.map((r) => h('li', { class: r.status === 'ok' ? '' : 'expense' },
          r.status === 'ok' ? (isAnnualScope() ? `${r.label}：年間枠 ${yen(r.monthly)}` : `${r.label}：月 ${yen(r.monthly)}（年 ${yen(r.monthly * 12)}）`) : `${r.label || r.line}：${NG[r.status]}`)))),
      ready.length > 0 && h('button', { type: 'button', class: 'btn primary', onclick: (e) => apply(e.target) }, `この内容で ${ready.length} 件を登録する`));
    } }, '内容を確認'),
    out), { label: '予算の一括登録' });

  async function apply(btn) {
    const sc = scopes[scopeIdx];
    btn.disabled = true; btn.textContent = '登録中…';
    try {
      await call('budget.bulk', { items: ready.map((r) => ({ category_id: r.cat.id, period_type: sc[0], period_key: sc[1], amount: r.monthly })) }, { user_id: S.currentUserId() });
      close(); toast(`${ready.length}件の予算を登録しました（${sc[2]}）`); reload();
    } catch (e) { btn.disabled = false; btn.textContent = '登録する'; fill(out, h('p', { class: 'msg' }, errText(e))); }
  }
  paintMode();
}
