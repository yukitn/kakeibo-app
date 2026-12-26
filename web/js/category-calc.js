// カテゴリの「まとめて追加」: 貼り付けテキストの解析と、既存カテゴリとの差分計画（どちらも純粋関数）。
// 既存と同じ名前（同じ種別・同じ親）は新規作成せず再利用する＝過去の記録はそのまま紐づく。
// 一覧に無いカテゴリを「非表示」にするときも、削除はしない（is_active=false）。過去の記録・集計には残る。

export const isActive = (c) => c.is_active !== false && c.is_active !== 'FALSE' && c.is_active !== 'false';

const ICON_RE = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*/u;
const MAX_NAME = 40;

/**
 * 1行に1カテゴリ。「🍚 食費: 食料品, 外食」の形（アイコンとサブカテゴリは省略可）。
 * 「# 収入」「# 支出」の行で種別を切り替える（最初は支出）。
 * @return {{kind:string, icon:string, name:string, subs:string[], explicitSubs:boolean}[]}
 */
export function parseCategoryText(text) {
  const out = [];
  const seen = new Set();
  let kind = 'expense';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (/収入/.test(line)) kind = 'income';
      else if (/支出/.test(line)) kind = 'expense';
      continue;
    }
    const m = line.match(/^([^:：]*)[:：]?(.*)$/s);
    const hasColon = /[:：]/.test(line);
    let head = m[1].trim();
    let icon = '';
    const im = head.match(ICON_RE);
    if (im) { icon = im[1]; head = head.slice(im[0].length).trim(); }
    const name = head.slice(0, MAX_NAME);
    if (!name) continue;
    const key = kind + '|' + name;
    if (seen.has(key)) continue;
    seen.add(key);
    const subs = [...new Set(m[2].split(/[,、，]/).map((s) => s.trim().slice(0, MAX_NAME)).filter(Boolean))];
    out.push({ kind, icon, name, subs, explicitSubs: hasColon });
  }
  return out;
}

const bySort = (a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0);

/**
 * 差分の計画を返す。op.type: create | update | archive。op.change は画面表示用（追加/再表示/更新/非表示）。
 * 並びは貼り付けた順（sort）に揃える。hideOthers が真のとき、同じ種別で一覧に無い大カテゴリと、
 * 「:」でサブを書いた行に無いサブを非表示にする。
 */
export function planCategoryChanges(existing, parsed, { hideOthers = false } = {}) {
  const ops = [];
  const kinds = [...new Set(parsed.map((p) => p.kind))];
  for (const kind of kinds) {
    const tops = existing.filter((c) => !c.parent_id && c.kind === kind);
    const listed = parsed.filter((p) => p.kind === kind);
    const keep = new Set();
    listed.forEach((p, idx) => {
      const order = idx + 1;
      const ref = `${kind}|${p.name}`;
      const found = tops.filter((c) => c.name === p.name).sort((a, b) => Number(isActive(b)) - Number(isActive(a)))[0];
      if (!found) {
        ops.push({ type: 'create', change: '追加', kind, name: p.name, icon: p.icon, sort: order, ref });
      } else {
        keep.add(found.id);
        const patch = {};
        if (Number(found.sort) !== order) patch.sort = order;
        if (p.icon && found.icon !== p.icon) patch.icon = p.icon;
        const restore = !isActive(found);
        if (restore) patch.is_active = true;
        if (Object.keys(patch).length) {
          ops.push({ type: 'update', change: restore ? '再表示' : '更新', kind, id: found.id, name: found.name, patch });
        }
      }
      const parent = found ? { id: found.id } : { ref };
      const subsOf = found ? existing.filter((c) => c.parent_id === found.id) : [];
      const keepSub = new Set();
      p.subs.forEach((s, i) => {
        const sf = subsOf.filter((c) => c.name === s).sort((a, b) => Number(isActive(b)) - Number(isActive(a)))[0];
        if (!sf) { ops.push({ type: 'create', change: '追加', kind, name: s, sort: i + 1, parent, parentName: p.name }); return; }
        keepSub.add(sf.id);
        const patch = {};
        if (Number(sf.sort) !== i + 1) patch.sort = i + 1;
        const restore = !isActive(sf);
        if (restore) patch.is_active = true;
        if (Object.keys(patch).length) ops.push({ type: 'update', change: restore ? '再表示' : '更新', kind, id: sf.id, name: sf.name, patch, parentName: p.name });
      });
      if (hideOthers && p.explicitSubs) {
        subsOf.filter((c) => isActive(c) && !keepSub.has(c.id)).sort(bySort)
          .forEach((c) => ops.push({ type: 'archive', change: '非表示', kind, id: c.id, name: c.name, parentName: p.name }));
      }
    });
    if (hideOthers) {
      tops.filter((c) => isActive(c) && !keep.has(c.id)).sort(bySort).forEach((c) => {
        ops.push({ type: 'archive', change: '非表示', kind, id: c.id, name: c.name });
        existing.filter((s) => s.parent_id === c.id && isActive(s)).sort(bySort)
          .forEach((s) => ops.push({ type: 'archive', change: '非表示', kind, id: s.id, name: s.name, parentName: c.name }));
      });
    }
  }
  return ops;
}

export function summarizeOps(ops) {
  const n = { 追加: 0, 再表示: 0, 更新: 0, 非表示: 0 };
  ops.forEach((o) => { n[o.change]++; });
  return n;
}

/** 並べ替え: list（sort順の兄弟）の idx を dir(-1/+1) 動かしたときに sort を書き換えるべき項目 [{id, sort}] */
export function reorderPatch(list, idx, dir) {
  const j = idx + dir;
  if (j < 0 || j >= list.length) return [];
  const order = [...list];
  [order[idx], order[j]] = [order[j], order[idx]];
  return order.map((c, i) => ({ id: c.id, sort: i + 1 })).filter((x, i) => Number(order[i].sort) !== x.sort);
}
