// 予算の解決・使用率判定（DOM非依存の純粋関数）。
// 予算は「1か月あたりの金額」。解決順: 該当月(month) → 該当年(year) → 基本(default)。

/** 期間キー(yyyy-MM)に適用される予算。無ければ null。source: month|year|default */
export function resolveBudget(budgets, categoryId, periodKey) {
  const mine = budgets.filter((b) => b.category_id === categoryId);
  const year = periodKey.slice(0, 4);
  const pick = (type, key) => mine.find((b) => b.period_type === type && String(b.period_key) === key);
  const hit = pick('month', periodKey) || pick('year', year) || pick('default', '');
  if (!hit) return null;
  return { id: hit.id, amount: Number(hit.amount), source: hit.period_type };
}

/** 使用率の段階: none(予算なし) / ok / warn(80%以上) / over(100%超) */
export function level(used, budget) {
  if (!budget || !(budget > 0)) return 'none';
  const r = used / budget;
  if (r > 1) return 'over';
  if (r >= 0.8) return 'warn';
  return 'ok';
}

/** 使用率(0〜100に丸めたバー幅用) */
export function ratioPct(used, budget) {
  if (!budget || !(budget > 0)) return 0;
  return Math.min(100, Math.round((used / budget) * 100));
}

/** by_category(統計APIの支出行)から、大カテゴリ別・サブ別の使用額を集計 */
export function spentMaps(byCategory) {
  const top = new Map(), sub = new Map();
  byCategory.filter((r) => r.type === 'expense').forEach((r) => {
    top.set(r.category_id, (top.get(r.category_id) || 0) + r.amount);
    if (r.subcategory_id) sub.set(r.subcategory_id, (sub.get(r.subcategory_id) || 0) + r.amount);
  });
  return { top, sub };
}

/** 予算超過・上限間近の大カテゴリ一覧（サブカテゴリ単位のアラートは出さない） */
export function alerts(topCats, budgets, spentTop, periodKey) {
  const out = [];
  topCats.forEach((c) => {
    const b = resolveBudget(budgets, c.id, periodKey);
    if (!b) return;
    const used = spentTop.get(c.id) || 0;
    const lv = level(used, b.amount);
    if (lv === 'over' || lv === 'warn') out.push({ category: c, used, budget: b.amount, level: lv });
  });
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'over' ? -1 : 1));
}

/* ---------- 予算の一括登録（貼り付けテキスト） ---------- */

const toHalf = (s) => String(s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
const norm = (s) => String(s).replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '');

/**
 * 1行に「カテゴリ名 金額」。区切りは空白・タブ・コロン・カンマのどれでもよい（表計算からの貼り付けも可）。
 * サブカテゴリは「親/子」「親>子」。「#」以降はコメント。金額は ¥・カンマ・円・全角数字を許容。
 * @return {{line:string, name?:string, parent?:string, sub?:string, amount?:number, error?:string}[]}
 */
export function parseBudgetText(text) {
  const rows = [];
  String(text || '').split(/\r?\n/).forEach((raw) => {
    const line = raw.replace(/[#＃].*$/, '').trim();
    if (!line) return;
    const m = line.match(/^(.*?\S)[\s:：,，]+[¥￥]?([0-9０-９][0-9０-９,，]*)\s*円?$/);
    if (!m) { rows.push({ line, error: '金額が読み取れません' }); return; }
    const parts = m[1].split(/\s*[/>›＞]\s*/).map((s) => s.trim()).filter(Boolean);
    rows.push({ line, name: parts[parts.length - 1], parent: parts.length > 1 ? parts[0] : '', amount: Number(toHalf(m[2]).replace(/[,，]/g, '')) });
  });
  return rows;
}

const isOn = (c) => c.is_active !== false && c.is_active !== 'FALSE';

/**
 * 解析した行を、現在（表示中）の支出カテゴリに対応づける。annual が真なら金額を年額とみなして月額=年額÷12（四捨五入）。
 * status: ok | unknown(該当カテゴリなし) | zero(0円) | error(解析失敗)
 */
export function matchBudgetRows(rows, categories, { annual = false } = {}) {
  const activeIds = new Set(categories.filter(isOn).map((c) => c.id));
  const cats = categories.filter((c) => c.kind === 'expense' && isOn(c) && (!c.parent_id || activeIds.has(c.parent_id)));   // 非表示の親の下のサブも対象外
  const tops = cats.filter((c) => !c.parent_id);
  const subsOf = (id) => cats.filter((c) => c.parent_id === id);
  const find = (list, name) => list.find((c) => norm(c.name) === norm(name))
    || (norm(name) === '投資' ? list.find((c) => norm(c.name) === '投資(積立)') : undefined);
  return rows.map((r) => {
    if (r.error) return { ...r, status: 'error' };
    let cat = null;
    if (r.parent) { const p = find(tops, r.parent); cat = p ? find(subsOf(p.id), r.name) || null : null; }
    else {
      cat = find(tops, r.name) || null;
      if (!cat) { const hits = cats.filter((c) => c.parent_id && norm(c.name) === norm(r.name)); if (hits.length === 1) cat = hits[0]; }
    }
    const monthly = annual ? Math.round(r.amount / 12) : r.amount;
    const label = (r.parent ? `${r.parent} › ` : '') + r.name;
    if (!cat) return { ...r, label, status: 'unknown', monthly };
    if (!(monthly > 0)) return { ...r, label, cat, status: 'zero', monthly };
    return { ...r, label, cat, status: 'ok', monthly };
  });
}

/* ---------- 年間枠（臨時支出用。金額は「その年の合計」。月次の予算・警告には含めない） ---------- */

/** 年間枠が1つでも設定されているカテゴリID（どの年でも可）。これらは月次の予算計算から外す */
export function annualCategoryIds(budgets) {
  return new Set(budgets.filter((b) => b.period_type === 'annual').map((b) => b.category_id));
}

/** 指定年の年間枠。無ければ null */
export function annualBudget(budgets, categoryId, year) {
  const hit = budgets.find((b) => b.category_id === categoryId && b.period_type === 'annual' && String(b.period_key) === String(year));
  return hit ? { id: hit.id, amount: Number(hit.amount) } : null;
}

/** 月次の予算で扱う大カテゴリ（年間枠のものを除く） */
export function monthlyTops(tops, budgets) {
  const a = annualCategoryIds(budgets);
  return tops.filter((c) => !a.has(c.id));
}

/** その年の毎月の予算の合計（月ごとに 該当月→該当年→基本 の順で解決）。upTo=12 以外なら 1〜upTo月まで。予算が無ければ 0 */
export function yearBudgetTotal(budgets, categoryId, year, upTo = 12) {
  let sum = 0;
  for (let m = 1; m <= upTo; m++) {
    const b = resolveBudget(budgets, categoryId, `${year}-${String(m).padStart(2, '0')}`);
    if (b) sum += b.amount;
  }
  return sum;
}
