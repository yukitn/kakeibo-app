// 資産・目標の計算（DOM非依存の純粋関数）。資産は収支と連動せず、残高の記録(スナップショット)だけで推移を作る。

export const ASSET_KINDS = {
  bank: { label: '銀行', icon: '🏦' },
  securities: { label: '証券', icon: '📈' },
  investment: { label: '投資', icon: '💹' },
  cash: { label: '現金', icon: '💴' },
  other: { label: 'その他', icon: '📦' }
};

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** 口座ごとの最新残高 Map(accountId -> {balance, date}) */
export function latestBalances(snapshots) {
  const m = new Map();
  [...snapshots].sort(byDate).forEach((s) => m.set(s.asset_account_id, { balance: Number(s.balance), date: s.date, id: s.id }));
  return m;
}

/**
 * 総資産の推移。記録のある日付ごとに、各口座の「その日までの最新残高」を合算（記録が無い口座は直前値を引き継ぐ）。
 * accountIds を渡すと、その口座(非表示にしていない口座)だけを集計する。
 */
export function totalsByDate(snapshots, accountIds = null) {
  const allow = accountIds ? new Set(accountIds) : null;
  const rows = snapshots.filter((s) => !allow || allow.has(s.asset_account_id)).sort(byDate);
  const dates = [...new Set(rows.map((s) => s.date))];
  const cur = new Map();
  let i = 0;
  return dates.map((date) => {
    while (i < rows.length && rows[i].date <= date) { cur.set(rows[i].asset_account_id, Number(rows[i].balance)); i++; }
    let total = 0;
    cur.forEach((v) => { total += v; });
    return { date, total };
  });
}

/** 'yyyy-MM-dd' の n か月前 */
export function monthsAgo(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 - n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  const pad = (x) => String(x).padStart(2, '0');
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

/** 範囲絞り込み。months=0 は全期間。範囲の直前の値を先頭に補い、折れ線が途中から始まらないようにする */
export function clipRange(points, today, months) {
  if (!months) return points;
  const from = monthsAgo(today, months);
  const inside = points.filter((p) => p.date >= from);
  const before = points.filter((p) => p.date < from).pop();
  return before ? [{ ...before, date: from }, ...inside] : inside;
}

/** 資産構成比: プラス残高のみ円グラフ対象。マイナス(負債)は別に返す */
export function composition(accounts, latest) {
  const pos = [], neg = [];
  accounts.forEach((a) => {
    const l = latest.get(a.id);
    if (!l || l.balance === 0) return;
    (l.balance > 0 ? pos : neg).push({ account: a, value: Math.abs(l.balance), balance: l.balance });
  });
  pos.sort((x, y) => y.value - x.value);
  return { pos, neg };
}

/** 日付 → 通算日数(線グラフのX軸用) */
export function toDays(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

/* ---------- 目標 ---------- */

export function goalPct(current, target) {
  if (!(target > 0)) return 0;
  return Math.max(0, Math.round((current / target) * 100));
}

/** 期限までの残り月数(切り上げ)。期限なし→null、期限切れ→0 */
export function monthsLeft(deadline, today) {
  if (!deadline) return null;
  if (deadline <= today) return 0;
  const [y1, m1, d1] = today.split('-').map(Number);
  const [y2, m2, d2] = deadline.split('-').map(Number);
  let n = (y2 - y1) * 12 + (m2 - m1);
  if (d2 > d1) n += 1;
  return Math.max(1, n);
}

/** 期限までに毎月いくら積み立てれば届くか。達成済み/期限なし/期限切れは null */
export function monthlyNeeded(current, target, deadline, today) {
  const left = monthsLeft(deadline, today);
  const remain = target - current;
  if (left === null || left === 0 || remain <= 0) return null;
  return Math.ceil(remain / left);
}

/* ---------- 純資産・総資産・投資 ---------- */

/** 投資として扱う口座の種類（純資産には含めず、総資産にだけ含める） */
export const isInvestKind = (k) => k === 'investment' || k === 'securities';

/** 純資産=投資以外の口座の合計、投資=投資口座の評価額の合計、総資産=その合計。latest は latestBalances の結果 */
export function wealthSummary(accounts, latest) {
  let net = 0, invest = 0;
  accounts.forEach((a) => {
    const l = latest.get(a.id);
    if (!l) return;
    if (isInvestKind(a.kind)) invest += l.balance; else net += l.balance;
  });
  return { net, invest, total: net + invest };
}

/** 目標に対する達成率(%)。目標が未設定(0/空)なら null */
export const targetPct = (value, target) => (Number(target) > 0 ? Math.round((value / Number(target)) * 100) : null);

const hasPrincipal = (s) => s.principal !== '' && s.principal != null && Number.isFinite(Number(s.principal));

/**
 * 投資口座の最新の評価額・元本・損益・利回り・今年の元本の増加分。記録が無ければ null。
 * 元本が未入力なら、損益・利回り・増加分は null。
 * 今年の増加分 = 最新の元本 − 前年末までの最後の元本（無ければ今年の最初の元本）。今年まだ記録が無ければ 0。
 */
export function investStats(snapshots, accountId, year) {
  const mine = snapshots.filter((s) => s.asset_account_id === accountId).sort(byDate);
  if (!mine.length) return null;
  const last = mine[mine.length - 1];
  const value = Number(last.balance);
  const principal = hasPrincipal(last) ? Number(last.principal) : null;
  const gain = principal === null ? null : value - principal;
  const rate = principal > 0 ? gain / principal : null;
  let contrib = null;
  if (principal !== null) {
    const ys = `${year}-01-01`;
    if (last.date < ys) contrib = 0;
    else {
      const prev = mine.filter((s) => s.date < ys && hasPrincipal(s)).pop();
      const first = mine.find((s) => s.date >= ys && hasPrincipal(s));
      const base = prev ? Number(prev.principal) : first ? Number(first.principal) : null;
      contrib = base === null ? null : principal - base;
    }
  }
  return { value, principal, gain, rate, contrib, date: last.date };
}

/** 入力欄の金額文字列 → 整数（全角数字・カンマ・円記号を許容）。空は null、数字が無ければ NaN */
export function parseAmount(str) {
  const s = String(str ?? '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[,，\s¥￥円]/g, '');
  if (s === '') return null;
  return /^\d+$/.test(s) ? Number(s) : NaN;
}
