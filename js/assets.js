// 資産画面: 純資産・総資産と目標・推移グラフ・構成比・口座別残高・投資(評価額/元本/損益)の更新（収支とは連動しない独立入力）
import { call } from './api.js';
import { today } from './period.js';
import { h, chip, field, errText, openSheet, toast, yen, fill } from './ui.js';
import { createKeypad, evaluate } from './keypad.js';
import { donut, lineChart, colorAt } from './charts.js';
import { ASSET_KINDS, latestBalances, totalsByDate, clipRange, composition, toDays, isInvestKind, wealthSummary, targetPct, investStats, parseAmount } from './asset-calc.js';
import * as S from './state.js';

const st = { months: 12, series: 'total' };   // 推移の表示範囲: 6 / 12 / 0(全期間)、系列: total / net / invest
const RANGES = [[6, '6か月'], [12, '1年'], [0, '全期間']];
const SERIES = [['total', '総資産'], ['net', '純資産'], ['invest', '投資']];
const compact = (v) => (Math.abs(v) >= 10000 ? `${(v / 10000).toLocaleString('ja-JP', { maximumFractionDigits: 1 })}万` : String(v));
const signed = (n) => (n < 0 ? '−' : '') + yen(Math.abs(n));
const plusMinus = (n) => (n < 0 ? '−' : '+') + yen(Math.abs(n));
const kind = (k) => ASSET_KINDS[k] || ASSET_KINDS.other;
const isActive = (a) => a.is_active !== false && a.is_active !== 'FALSE';
const bySort = (a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0);
const pctText = (r) => (r === null ? '' : `${r >= 0 ? '+' : '−'}${Math.abs(r * 100).toFixed(1)}%`);

/** 目標に対する進み具合のバー（100%を超えても赤にしない） */
const progress = (pct) => h('div', { class: 'pbar ok', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.min(100, pct), 'aria-label': '目標の達成率' },
  h('span', { class: 'pbar-fill', style: `width:${Math.max(0, Math.min(100, pct))}%` }));

export async function paintAssets(body) {
  await S.ensureBoot().catch(() => {});
  const reload = () => paintAssets(body);
  const content = h('div', {}, h('p', { class: 'muted' }, '読み込み中…'));
  fill(body, h('h2', {}, '資産'), content);

  try {
    await S.swr('asset.list', {}, ({ accounts: all, snapshots }) => {
    const accounts = all.filter(isActive).sort(bySort);
    const ids = accounts.map((a) => a.id);
    const snaps = snapshots.filter((s) => ids.includes(s.asset_account_id));
    const latest = latestBalances(snaps);
    const { net, invest, total } = wealthSummary(accounts, latest);
    const settings = S.getBoot()?.settings || {};
    const tNet = Number(settings.target_net_worth) || 0, tTotal = Number(settings.target_total_assets) || 0;

    const timeline = totalsByDate(snapshots, ids);
    const prev = timeline.length > 1 ? timeline[timeline.length - 2] : null;
    const diff = prev ? timeline[timeline.length - 1].total - prev.total : null;

    // --- 総資産・純資産と目標 ---
    const goalBlock = (title, sub, value, target) => {
      const pct = targetPct(value, target);
      return h('div', { class: 'wealth' },
        h('p', { class: 'muted', style: 'margin:0' }, title),
        h('p', { class: 'big-amt ' + (value >= 0 ? '' : 'expense') }, signed(value)),
        h('p', { class: 'muted small-text', style: 'margin:0' }, sub),
        pct !== null ? [progress(pct), h('p', { class: 'small-text' }, `目標 ${yen(target)} ／ 達成率 `, h('strong', {}, `${pct}%`))]
          : h('p', { class: 'muted small-text' }, '目標は未設定'));
    };
    const totalCard = h('div', { class: 'card' },
      h('div', { class: 'wealth-grid' },
        goalBlock('総資産', '投資の評価額を含む', total, tTotal),
        goalBlock('純資産', '投資を除く（預貯金・現金など）', net, tNet)),
      prev && h('p', { class: 'muted small-text' }, `前回の記録（${prev.date.replace(/-/g, '/')}）から、総資産は `,
        h('strong', { class: diff >= 0 ? 'income' : 'expense' }, (diff >= 0 ? '+' : '−') + yen(Math.abs(diff)))),
      !timeline.length && h('p', { class: 'muted' }, 'まだ残高が記録されていません。下の口座をタップして、いまの残高を入力してください。'),
      h('button', { type: 'button', class: 'btn small', onclick: () => openTargetEditor(tNet, tTotal, reload) }, '全体の目標を設定'));

    // --- 推移（総資産 / 純資産 / 投資） ---
    const idsOf = (s) => (s === 'total' ? ids : accounts.filter((a) => (s === 'invest') === isInvestKind(a.kind)).map((a) => a.id));
    const series = totalsByDate(snapshots, idsOf(st.series));
    const pts = clipRange(series, today(), st.months).map((p) => ({ date: p.date, value: p.total }));
    const serName = SERIES.find(([k]) => k === st.series)[1];
    const trendCard = timeline.length > 0 && h('div', { class: 'card' }, h('h3', {}, '資産の推移'),
      h('div', { class: 'seg small', role: 'group', 'aria-label': '表示する資産' },
        SERIES.map(([k, l]) => h('button', { type: 'button', class: 'seg-btn' + (st.series === k ? ' on' : ''), 'aria-pressed': String(st.series === k),
          onclick: () => { st.series = k; reload(); } }, l))),
      h('div', { class: 'seg small', role: 'group', 'aria-label': '表示期間' },
        RANGES.map(([m, l]) => h('button', { type: 'button', class: 'seg-btn' + (st.months === m ? ' on' : ''), 'aria-pressed': String(st.months === m),
          onclick: () => { st.months = m; reload(); } }, l))),
      pts.length > 1
        ? lineChart(pts, { label: `${serName}の推移`, fmt: (v) => `¥${compact(v)}`, toDays })
        : h('p', { class: 'muted' }, 'グラフには2回以上の記録が必要です（残高を更新するたびに推移が残ります）'));

    // --- 構成比 ---
    const { pos, neg } = composition(accounts, latest);
    const posTotal = pos.reduce((a, r) => a + r.value, 0);
    const segs = pos.map((r, i) => ({ label: r.account.name, value: r.value, color: colorAt(i) }));
    const compCard = (pos.length > 0) && h('div', { class: 'card' }, h('h3', {}, '資産の構成'),
      h('div', { class: 'donut-wrap' },
        donut(segs, { center: yen(posTotal), sub: 'プラス残高の合計', label: `資産の構成（${yen(posTotal)}）` }),
        h('ul', { class: 'legend' }, segs.map((s) => h('li', {}, h('div', { class: 'legend-row' },
          h('span', { class: 'dot', style: `background:${s.color}`, 'aria-hidden': 'true' }),
          h('span', { class: 'legend-name' }, s.label), h('span', { class: 'legend-val' }, yen(s.value)),
          h('span', { class: 'legend-pct muted' }, `${Math.round((s.value / posTotal) * 100)}%`)))))),
      neg.length > 0 && h('p', { class: 'muted small-text' }, 'マイナス残高: ' + neg.map((r) => `${r.account.name} ${signed(r.balance)}`).join('、')));

    // --- 口座ごと ---
    const year = Number(today().slice(0, 4));
    const row = (a) => {
      const l = latest.get(a.id);
      const pct = targetPct(l ? l.balance : 0, a.target_amount);
      const inv = isInvestKind(a.kind) ? investStats(snapshots, a.id, year) : null;
      return h('button', { type: 'button', class: 'tx acc-tx', onclick: () => openBalanceEditor(a, snapshots, reload) },
        h('span', { class: 'tx-icon', 'aria-hidden': 'true' }, kind(a.kind).icon),
        h('span', { class: 'tx-main' }, h('span', { class: 'tx-name' }, a.name),
          h('span', { class: 'tx-sub muted' }, [a.place, l ? `${l.date.replace(/-/g, '/')} 時点` : '未入力　タップして入力'].filter(Boolean).join('　')),
          inv && inv.principal !== null && h('span', { class: 'tx-sub muted' },
            `元本 ${yen(inv.principal)}　損益 `, h('strong', { class: inv.gain >= 0 ? 'income' : 'expense' }, `${plusMinus(inv.gain)}${inv.rate === null ? '' : `（${pctText(inv.rate)}）`}`),
            inv.contrib !== null && `　今年の積立 ${yen(inv.contrib)}`),
          inv && inv.principal === null && h('span', { class: 'tx-sub muted' }, '元本が未入力です（入れると損益が出ます）'),
          pct !== null && h('span', { class: 'tx-goal' }, progress(pct), h('span', { class: 'small-text muted' }, `目標 ${yen(a.target_amount)}　${pct}%`))),
        h('span', { class: 'tx-amt ' + (l && l.balance < 0 ? 'expense' : '') }, l ? signed(l.balance) : '—'));
    };
    const cashAcc = accounts.filter((a) => !isInvestKind(a.kind)), invAcc = accounts.filter((a) => isInvestKind(a.kind));
    const cashCard = h('div', { class: 'card' }, h('h3', {}, '預貯金・現金など'),
      cashAcc.length ? cashAcc.map(row) : h('p', { class: 'muted' }, '口座がありません。「口座を管理」から追加してください。'));
    const invTotals = invAcc.map((a) => investStats(snapshots, a.id, year)).filter((x) => x && x.principal !== null);
    const invPrincipal = invTotals.reduce((s, x) => s + x.principal, 0), invValue = invTotals.reduce((s, x) => s + x.value, 0);
    const invCard = invAcc.length > 0 && h('div', { class: 'card' }, h('h3', {}, '投資'),
      invTotals.length > 0 && h('p', { class: 'small-text' }, `評価額 ${yen(invest)}　元本 ${yen(invPrincipal)}　損益 `,
        h('strong', { class: invValue - invPrincipal >= 0 ? 'income' : 'expense' }, plusMinus(invValue - invPrincipal)),
        invPrincipal > 0 ? `（${pctText((invValue - invPrincipal) / invPrincipal)}）` : '',
        h('span', { class: 'muted' }, '　※元本を入力した口座のみ')),
      invAcc.map(row),
      h('p', { class: 'note' }, '残高の記録のとき「元本（入金した合計）」も入れておくと、損益と利回りが分かります。一括投資や個別株は、ここの評価額と元本で管理します（支出には含めません）。'));
    const manage = h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small', onclick: () => openAccountManager(all, reload) }, '口座を管理'));

    fill(content, totalCard, trendCard, compCard, cashCard, invCard, manage,
      h('p', { class: 'note' }, '資産は日々の収支とは連動しません。残高を確認したときに入力すると、推移が残ります。積立の投資は支出（投資(積立)）、一括投資や個別株は資産の元本・評価額で管理します。'));
    });
  } catch (e) {
    fill(content, h('p', { class: 'msg' }, errText(e)));
  }
}

/** 総資産・純資産の目標（空欄で解除） */
function openTargetEditor(tNet, tTotal, reload) {
  const net = h('input', { type: 'text', inputmode: 'numeric', value: tNet || '', placeholder: '例: 20000000', 'aria-label': '純資産の目標' });
  const tot = h('input', { type: 'text', inputmode: 'numeric', value: tTotal || '', placeholder: '例: 30000000', 'aria-label': '総資産の目標' });
  const msg = h('p', { class: 'msg', role: 'alert' });
  const close = openSheet(h('div', {},
    h('div', { class: 'sheet-head' }, h('h2', {}, '全体の目標'),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => close(), 'aria-label': '閉じる' }, '✕')),
    field('総資産の目標（円）', tot, '投資の評価額を含みます'),
    field('純資産の目標（円）', net, '投資を除く、預貯金・現金などの合計です'),
    msg,
    h('div', { class: 'row' }, h('span'), h('button', { type: 'button', class: 'btn primary', onclick: async (e) => {
      const a = parseAmount(tot.value), b = parseAmount(net.value);
      if (Number.isNaN(a) || Number.isNaN(b)) { msg.textContent = '金額は数字で入力してください'; return; }
      e.target.disabled = true;
      try {
        const client = { user_id: S.currentUserId() };
        await call('settings.set', { key: 'target_total_assets', value: a ?? '' }, client);
        await call('settings.set', { key: 'target_net_worth', value: b ?? '' }, client);
        await S.ensureBoot(true);
        close(); toast('目標を保存しました'); reload();
      } catch (er) { msg.textContent = errText(er); e.target.disabled = false; }
    } }, '保存'))), { label: '全体の目標' });
}

/** 残高の記録（日付・金額・マイナス可。投資口座は元本も）と、この口座の直近の記録 */
function openBalanceEditor(account, snapshots, reload) {
  const mine = snapshots.filter((s) => s.asset_account_id === account.id).sort((a, b) => (a.date < b.date ? 1 : -1));
  const last = mine[0];
  const invest = isInvestKind(account.kind);
  let expr = last ? String(Math.abs(Number(last.balance))) : '';
  let negative = last ? Number(last.balance) < 0 : false;
  let date = today();

  const amountEl = h('div', { class: 'amount' });
  const exprEl = h('div', { class: 'expr muted' });
  const msg = h('p', { class: 'msg', role: 'alert' });
  const note = h('input', { type: 'text', maxlength: 100, placeholder: 'メモ（任意）' });
  const lastP = mine.find((s) => s.principal !== '' && s.principal != null);
  const principal = h('input', { type: 'text', inputmode: 'numeric', value: lastP ? String(lastP.principal) : '', placeholder: '例: 1500000', 'aria-label': '元本' });
  const paint = () => {
    const v = evaluate(expr);
    amountEl.textContent = v === null ? 'エラー' : (negative && v > 0 ? '−' : '') + yen(v);
    amountEl.className = 'amount' + (negative ? ' expense' : '');
    exprEl.textContent = /[+\-×÷]/.test(expr) ? expr : '';
  };
  const kp = createKeypad(expr, (e) => { expr = e; paint(); });
  const saveBtn = h('button', { type: 'button', class: 'btn primary save', onclick: () => doSave() }, '記録する');
  const history = h('div', {});

  const paintHistory = () => fill(history,
    mine.length > 0 && h('h3', { class: 'sub-h' }, '最近の記録'),
    mine.slice(0, 6).map((s) => h('div', { class: 'row tight hist' },
      h('span', {}, s.date.replace(/-/g, '/')), h('strong', {}, signed(Number(s.balance))),
      invest && h('span', { class: 'muted small-text' }, s.principal !== '' && s.principal != null ? `元本 ${yen(s.principal)}` : ''),
      h('button', { type: 'button', class: 'btn small danger', onclick: () => doDelete(s) }, '削除'))));

  async function doSave() {
    msg.textContent = '';
    if (!expr) { msg.textContent = '金額を入力してください（0円なら 0 を入力）'; return; }
    const v = evaluate(expr);
    if (v === null) { msg.textContent = '計算できない式です'; return; }
    const p = invest ? parseAmount(principal.value) : null;
    if (Number.isNaN(p)) { msg.textContent = '元本は数字で入力してください'; return; }
    saveBtn.disabled = true;
    try {
      await call('asset.snapshot', { asset_account_id: account.id, date, balance: negative ? -v : v, principal: p ?? '', note: note.value }, { user_id: S.currentUserId() });
      toast(`${account.name} の残高を記録しました`); close(); reload();
    } catch (e) { msg.textContent = errText(e); saveBtn.disabled = false; }
  }
  async function doDelete(s) {
    if (!confirm(`${s.date.replace(/-/g, '/')} の記録（${signed(Number(s.balance))}）を削除しますか？`)) return;
    try { await call('asset.delete', { id: s.id }, { user_id: S.currentUserId() }); toast('削除しました'); close(); reload(); }
    catch (e) { msg.textContent = errText(e); }
  }

  const dateIn = h('input', { type: 'date', value: date, class: 'date-input', 'aria-label': '残高の日付', onchange: (e) => { if (e.target.value) date = e.target.value; } });
  const negIn = h('input', { type: 'checkbox', checked: negative, onchange: (e) => { negative = e.target.checked; paint(); } });

  const close = openSheet(h('div', { class: 'budget-edit' },
    h('div', { class: 'sheet-head' }, h('h2', {}, `${kind(account.kind).icon} ${account.name}`),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => close(), 'aria-label': '閉じる' }, '✕')),
    last && h('p', { class: 'muted small-text' }, `前回: ${signed(Number(last.balance))}（${last.date.replace(/-/g, '/')}）`),
    h('div', { class: 'row-left' }, h('label', { class: 'check' }, negIn, 'マイナス残高（借入など）'), dateIn),
    exprEl, amountEl, kp.el,
    invest && field('元本（入金した合計・任意）', principal, '評価額との差が損益になります。分からなければ空欄でOK'),
    field('メモ', note), msg,
    h('div', { class: 'row' }, h('span'), saveBtn), history), { label: '残高の記録' });
  paint(); paintHistory();
}

/** 資産口座の追加・編集（名前・種類・目標金額・場所）・非表示 */
function openAccountManager(allAccounts, reload) {
  const msg = h('p', { class: 'msg', role: 'alert' });
  const listEl = h('div', {});
  const client = () => ({ user_id: S.currentUserId() });

  const paintList = () => fill(listEl, allAccounts.filter(isActive).sort(bySort).map((a) =>
    h('div', { class: 'row tight acc-row' },
      h('span', { 'aria-hidden': 'true' }, kind(a.kind).icon),
      h('span', { class: 'acc-name' }, a.name, (a.place || a.target_amount) && h('span', { class: 'muted small-text' }, ' ' + [a.place, a.target_amount ? `目標 ${yen(a.target_amount)}` : ''].filter(Boolean).join('／'))),
      h('button', { type: 'button', class: 'btn small', onclick: () => openAccountEditor(a, () => paintList()) }, '編集'),
      h('button', { type: 'button', class: 'btn small danger', onclick: async () => {
        if (!confirm(`「${a.name}」を非表示にしますか？（記録は残り、総資産の集計から外れます）`)) return;
        try { await call('master.archive', { entity: 'asset_account', id: a.id }, client()); a.is_active = false; toast('非表示にしました'); paintList(); }
        catch (e) { msg.textContent = errText(e); }
      } }, '非表示'))));

  function openAccountEditor(acc, done) {
    let k = acc?.kind || 'bank';
    const name = h('input', { type: 'text', maxlength: 30, value: acc?.name || '', placeholder: '例: 生活費(メイン) / 新つみたてNISA' });
    const target = h('input', { type: 'text', inputmode: 'numeric', value: acc?.target_amount || '', placeholder: '例: 10000000（任意）', 'aria-label': '目標金額' });
    const place = h('input', { type: 'text', maxlength: 40, value: acc?.place || '', placeholder: '例: ○○銀行（夫）（任意）' });
    const kindBox = h('div', { class: 'chips' });
    const m = h('p', { class: 'msg', role: 'alert' });
    const paintKinds = () => fill(kindBox, Object.entries(ASSET_KINDS).map(([key, v]) =>
      chip(v.label, { icon: v.icon, selected: k === key, onclick: () => { k = key; paintKinds(); } })));
    const closeEd = openSheet(h('div', {},
      h('div', { class: 'sheet-head' }, h('h2', {}, acc ? '口座を編集' : '口座を追加'),
        h('button', { type: 'button', class: 'btn ghost small', onclick: () => closeEd(), 'aria-label': '閉じる' }, '✕')),
      field('名前', name), // ボタン(チップ)を label の中に入れない（Safari で、どのチップを押しても先頭のチップが選ばれてしまう）
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '種類'), kindBox, h('span', { class: 'hint' }, '「投資」「証券」は総資産にだけ含め、純資産には含めません')),
      field('目標金額（円）', target, '達成率を表示します'), field('場所・メモ', place, '預けている金融機関など。共有・公開するときはご注意ください'),
      m,
      h('div', { class: 'row' }, h('span'), h('button', { type: 'button', class: 'btn primary', onclick: async (e) => {
        const nm = name.value.trim(); const t = parseAmount(target.value);
        if (!nm) { m.textContent = '名前を入力してください'; return; }
        if (Number.isNaN(t)) { m.textContent = '目標金額は数字で入力してください'; return; }
        e.target.disabled = true;
        try {
          const item = { name: nm, kind: k, target_amount: t ?? '', place: place.value.trim() };
          if (acc) item.id = acc.id; else item.sort = allAccounts.length + 1;
          const r = await call('master.upsert', { entity: 'asset_account', item }, client());
          if (acc) Object.assign(acc, r); else allAccounts.push(r);
          closeEd(); toast('保存しました'); done();
        } catch (er) { m.textContent = errText(er); e.target.disabled = false; }
      } }, '保存'))), { label: '口座の編集' });
    paintKinds();
  }

  const close = openSheet(h('div', {},
    h('div', { class: 'sheet-head' }, h('h2', {}, '口座を管理'),
      h('button', { type: 'button', class: 'btn ghost small', onclick: () => { close(); }, 'aria-label': '閉じる' }, '✕')),
    listEl, msg,
    h('div', { class: 'row' }, h('span'), h('button', { type: 'button', class: 'btn primary', onclick: () => openAccountEditor(null, () => paintList()) }, '＋ 口座を追加'))),
  { label: '口座の管理', onClose: reload });
  paintList();
}
