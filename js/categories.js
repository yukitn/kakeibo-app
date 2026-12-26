// カテゴリの管理: 追加・名前/アイコンの変更・並べ替え・非表示と再表示・まとめて追加。
// 削除はしない（非表示=is_active:false）。過去の記録と、そのカテゴリを含む集計はそのまま残る。
import { call } from './api.js';
import { h, field, errText, openSheet, toast, fill } from './ui.js';
import * as S from './state.js';
import { isActive, parseCategoryText, planCategoryChanges, summarizeOps, reorderPatch } from './category-calc.js';

const bySort = (a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0);
const client = () => ({ user_id: S.currentUserId() });
const upsert = (item) => call('master.upsert', { entity: 'category', item }, client());
const archive = (id) => call('master.archive', { entity: 'category', id }, client());

const EXAMPLE = `# 支出
🍚 食費
💡 光熱費: 電気代, ガス代, 水道代
📱 通信費
# 収入
給料(夫)
給料(妻)
児童手当`;

export function openCategoryManager() {
  const st = { kind: 'expense' };
  const body = h('div', {});
  const close = openSheet(body, { label: 'カテゴリの管理' });

  const all = () => S.getBoot()?.categories || [];
  const refresh = async () => { await S.ensureBoot(true); paint(); };
  const guard = async (fn, okMsg) => {
    try { await fn(); if (okMsg) toast(okMsg); await refresh(); } catch (e) { toast(errText(e)); }
  };

  function move(list, idx, dir) {
    const patches = reorderPatch(list, idx, dir);
    if (!patches.length) return;
    guard(async () => {
      for (const p of patches) { const c = list.find((x) => x.id === p.id); await upsert({ id: p.id, name: c.name, sort: p.sort }); }
    });
  }

  function row(c, list, idx, { sub = false } = {}) {
    return h('div', { class: 'cat-row' + (sub ? ' cat-sub' : '') },
      h('span', { class: 'cat-name' }, sub ? c.name : `${c.icon || ''} ${c.name}`),
      h('span', { class: 'cat-actions' },
        h('button', { type: 'button', class: 'btn small ghost', 'aria-label': '上へ', disabled: idx === 0 || null, onclick: () => move(list, idx, -1) }, '↑'),
        h('button', { type: 'button', class: 'btn small ghost', 'aria-label': '下へ', disabled: idx === list.length - 1 || null, onclick: () => move(list, idx, +1) }, '↓'),
        h('button', { type: 'button', class: 'btn small', onclick: () => openEditor(c) }, '編集')));
  }

  function paint() {
    const cats = all();
    const tops = cats.filter((c) => !c.parent_id && c.kind === st.kind && isActive(c)).sort(bySort);
    const hidden = cats.filter((c) => c.kind === st.kind && !isActive(c)).sort(bySort);
    fill(body,
      h('div', { class: 'sheet-head' }, h('h2', {}, 'カテゴリの管理'),
        h('button', { type: 'button', class: 'btn ghost small', onclick: () => close(), 'aria-label': '閉じる' }, '✕')),
      h('div', { class: 'seg small', role: 'group', 'aria-label': '種別' },
        [['expense', '支出'], ['income', '収入']].map(([k, l]) =>
          h('button', { type: 'button', class: 'seg-btn' + (st.kind === k ? ' on' : ''), 'aria-pressed': String(st.kind === k), onclick: () => { st.kind = k; paint(); } }, l))),
      h('p', { class: 'muted small-text' }, '非表示にしても過去の記録は消えません。名前を変えると、過去の記録の表示も新しい名前になります。'),
      tops.map((c) => {
        const subs = cats.filter((s) => s.parent_id === c.id && isActive(s)).sort(bySort);
        return h('div', { class: 'card cat-block' },
          row(c, tops, tops.indexOf(c)),
          subs.map((s, i) => row(s, subs, i, { sub: true })),
          h('button', { type: 'button', class: 'btn small ghost', onclick: () => openEditor(null, { kind: st.kind, parent: c }) }, `＋ ${c.name} のサブカテゴリ`));
      }),
      h('button', { type: 'button', class: 'btn small primary', onclick: () => openEditor(null, { kind: st.kind }) }, '＋ カテゴリを追加'),
      hidden.length > 0 && h('div', { class: 'card' }, h('h3', {}, '非表示のカテゴリ'),
        hidden.map((c) => {
          const parent = c.parent_id ? cats.find((x) => x.id === c.parent_id) : null;
          return h('div', { class: 'cat-row' },
            h('span', { class: 'cat-name muted' }, (parent ? `${parent.name} › ` : '') + c.name),
            h('button', { type: 'button', class: 'btn small', onclick: () => guard(async () => {
              if (parent && !isActive(parent)) await upsert({ id: parent.id, name: parent.name, is_active: true });
              await upsert({ id: c.id, name: c.name, is_active: true });
            }, `「${c.name}」を表示に戻しました`) }, '表示に戻す'));
        })),
      h('div', { class: 'card' }, h('h3', {}, 'まとめて追加'),
        h('button', { type: 'button', class: 'btn small', onclick: () => openBulk() }, 'テキストで一括登録'),
        h('p', { class: 'muted small-text' }, '新しい年の構成を、まとめて作り直したいときに使います。')));
  }

  /** 追加 / 編集 */
  function openEditor(cat, ctx = {}) {
    const name = h('input', { type: 'text', maxlength: 40, value: cat?.name || '', placeholder: '例: 食費' });
    const icon = h('input', { type: 'text', maxlength: 4, value: cat?.icon || '', placeholder: '絵文字（任意）', 'aria-label': 'アイコン' });
    const msg = h('p', { class: 'msg', role: 'status' });
    const isSub = cat ? !!cat.parent_id : !!ctx.parent;
    const closeEd = openSheet(h('div', {},
      h('div', { class: 'sheet-head' }, h('h2', {}, cat ? 'カテゴリを編集' : isSub ? `${ctx.parent.name} にサブカテゴリを追加` : 'カテゴリを追加'),
        h('button', { type: 'button', class: 'btn ghost small', onclick: () => closeEd(), 'aria-label': '閉じる' }, '✕')),
      field('名前', name),
      !isSub && field('アイコン', icon),
      msg,
      h('div', { class: 'row' },
        cat && h('button', { type: 'button', class: 'btn', onclick: () => {
          const n = all().filter((s) => s.parent_id === cat.id && isActive(s)).length;
          if (n && !confirm(`「${cat.name}」と、そのサブカテゴリ ${n} 件を非表示にします。過去の記録は残ります。`)) return;
          closeEd();
          guard(async () => {
            for (const s of all().filter((x) => x.parent_id === cat.id && isActive(x))) await archive(s.id);
            await archive(cat.id);
          }, `「${cat.name}」を非表示にしました`);
        } }, '非表示にする'),
        h('button', { type: 'button', class: 'btn primary', onclick: async () => {
          const nm = name.value.trim();
          if (!nm) { msg.textContent = '名前を入力してください'; return; }
          const same = all().some((c) => c.id !== cat?.id && c.kind === (cat?.kind || ctx.kind) && (c.parent_id || '') === (cat ? cat.parent_id || '' : ctx.parent?.id || '') && c.name === nm && isActive(c));
          if (same) { msg.textContent = '同じ名前がすでにあります'; return; }
          msg.textContent = '保存中…';
          try {
            if (cat) {
              await upsert({ id: cat.id, name: nm, ...(isSub ? {} : { icon: icon.value.trim() }) });
            } else {
              const siblings = all().filter((c) => (c.parent_id || '') === (ctx.parent?.id || '') && c.kind === ctx.kind);
              await upsert({ name: nm, kind: ctx.kind, parent_id: ctx.parent?.id || '', icon: isSub ? '' : icon.value.trim(), sort: siblings.length + 1, is_active: true });
            }
            closeEd(); toast('保存しました'); await refresh();
          } catch (e) { msg.textContent = errText(e); }
        } }, '保存'))), { label: 'カテゴリの編集' });
  }

  /** テキストでまとめて追加（確認 → 反映） */
  function openBulk() {
    const ta = h('textarea', { rows: 12, placeholder: EXAMPLE, 'aria-label': 'カテゴリの一覧' });
    const hide = h('input', { type: 'checkbox' });
    const out = h('div', {});
    let ops = [];
    const closeB = openSheet(h('div', {},
      h('div', { class: 'sheet-head' }, h('h2', {}, 'カテゴリをまとめて追加'),
        h('button', { type: 'button', class: 'btn ghost small', onclick: () => closeB(), 'aria-label': '閉じる' }, '✕')),
      h('p', { class: 'muted small-text' }, '1行に1つ。「アイコン 名前: サブ1, サブ2」の形です（アイコンとサブは省略できます）。「# 収入」「# 支出」の行で種別を切り替えます。同じ名前がすでにあれば、新しく作らず、そのまま使います。'),
      ta,
      h('label', { class: 'check' }, hide, '一覧に無いカテゴリは非表示にする（過去の記録は残ります）'),
      h('button', { type: 'button', class: 'btn', onclick: () => {
        const parsed = parseCategoryText(ta.value);
        if (!parsed.length) { fill(out, h('p', { class: 'msg' }, 'カテゴリが読み取れませんでした')); return; }
        ops = planCategoryChanges(all(), parsed, { hideOthers: hide.checked });
        const n = summarizeOps(ops);
        if (!ops.length) { fill(out, h('p', { class: 'muted' }, '変更はありません（すべて登録済みです）')); return; }
        fill(out,
          h('div', { class: 'card' }, h('strong', {}, `追加 ${n.追加} ／ 再表示 ${n.再表示} ／ 並び・アイコン更新 ${n.更新} ／ 非表示 ${n.非表示}`),
            h('ul', { class: 'plan-list' }, ops.filter((o) => o.change !== '更新').slice(0, 60).map((o) =>
              h('li', {}, `${o.change}：${o.parentName ? o.parentName + ' › ' : ''}${o.name}`)))),
          h('button', { type: 'button', class: 'btn primary', id: 'bulk-go', onclick: (e) => run(e.target) }, 'この内容で反映する'));
      } }, '内容を確認'),
      out), { label: 'カテゴリのまとめて追加' });

    async function run(btn) {
      btn.disabled = true;
      const refs = new Map();
      let done = 0;
      try {
        for (const o of ops) {
          btn.textContent = `反映中… ${done}/${ops.length}`;
          if (o.type === 'create') {
            const pid = o.parent ? (o.parent.id || refs.get(o.parent.ref) || '') : '';
            const r = await upsert({ name: o.name, kind: o.kind, parent_id: pid, icon: o.icon || '', sort: o.sort, is_active: true });
            if (o.ref) refs.set(o.ref, r.id);
          } else if (o.type === 'update') {
            await upsert({ id: o.id, name: o.name, ...o.patch });
          } else {
            await archive(o.id);
          }
          done++;
        }
        closeB(); toast(`カテゴリを反映しました（${done}件）`); await refresh();
      } catch (e) {
        // 同じ一覧でもう一度「確認→反映」すれば、済んだ分は飛ばして続きから反映される
        btn.disabled = false; btn.textContent = 'この内容で反映する';
        fill(out, h('p', { class: 'msg' }, `${done}/${ops.length}件で止まりました：${errText(e)}　もう一度「内容を確認」から実行すると続きから反映されます`));
        await S.ensureBoot(true).catch(() => {});
      }
    }
  }

  S.ensureBoot(true).then(paint).catch(() => paint());
  paint();
  return close;
}
