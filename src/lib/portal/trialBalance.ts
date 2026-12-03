/**
 * 残高試算表(年間推移・損益計算書)の読み取りと集計
 *
 * 会計ソフトが出力する「残高試算表(年間推移)」の PDF / CSV / Excel から、
 * 部門(事業所(合計)・訪問看護・居宅支援 など)ごとに、勘定科目 × 月 の金額を取り出す。
 * ファイルはブラウザの中だけで読み取る(サーバーには送らない)。
 */

export interface TbAccount {
  name: string;
  /** months と同じ順の金額 */
  values: number[];
}

export interface TbSection {
  /** 部門名(例: 事業所(合計) / 訪問看護 / 居宅支援) */
  name: string;
  accounts: TbAccount[];
}

export interface TrialBalance {
  /** 年度の表記(例: 令和 8年度) */
  fiscalLabel: string;
  /** 年度の始まりの年(西暦。例: 2026) */
  startYear: number | null;
  /** 月の見出し(例: 6月度 … 5月度)と、それぞれの YYYY-MM */
  monthLabels: string[];
  months: string[];
  sections: TbSection[];
}

export interface TextItem {
  str: string;
  x: number;
  y: number;
  w: number;
}

const clean = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");
const NUM = /^[-△▲]?[\d,]+$/;
const toNum = (s: string) => {
  const t = s.normalize("NFKC").replace(/[,\s円¥]/g, "");
  const neg = /^[-△▲]/.test(t);
  const n = Number(t.replace(/^[-△▲]/, ""));
  return Number.isNaN(n) ? 0 : neg ? -n : n;
};
const MONTH_LABEL = /^(\d{1,2})月度?$/;

/** 「令和 8年度」「2026年度」→ 西暦の年 */
export function fiscalStartYear(label: string): number | null {
  const t = label.normalize("NFKC");
  const r = t.match(/令和\s*(\d+|元)\s*年/);
  if (r) return 2018 + (r[1] === "元" ? 1 : Number(r[1]));
  const w = t.match(/(20\d{2})\s*年/);
  return w ? Number(w[1]) : null;
}

/** 月の見出しを YYYY-MM に。最初の月より小さい月は翌年 */
export function monthKeys(labels: string[], startYear: number | null): string[] {
  const nums = labels.map((l) => Number(clean(l).match(MONTH_LABEL)?.[1] ?? 0));
  const first = nums[0] || 1;
  const y = startYear ?? new Date().getFullYear();
  return nums.map((m) => (m ? `${m < first ? y + 1 : y}-${String(m).padStart(2, "0")}` : ""));
}

/** 表の行(文字列の配列)から、ある部門の科目と金額を取り出す */
function parseTable(rows: string[][]): { monthLabels: string[]; accounts: TbAccount[] } | null {
  const hi = rows.findIndex((r) => r.filter((c) => MONTH_LABEL.test(clean(c))).length >= 2);
  if (hi < 0) return null;
  const header = rows[hi].map(clean);
  const monthCols = header.map((c, i) => (MONTH_LABEL.test(c) ? i : -1)).filter((i) => i >= 0);
  const nameCol = Math.max(0, header.findIndex((c) => /勘定科目|科目/.test(c)));
  const accounts: TbAccount[] = [];
  for (const r of rows.slice(hi + 1)) {
    const name = clean(r[nameCol] ?? "");
    if (!name || NUM.test(name) || MONTH_LABEL.test(name)) continue;
    const vals = monthCols.map((i) => (r[i] && NUM.test(clean(r[i])) ? toNum(r[i]) : 0));
    if (!monthCols.some((i) => r[i] && NUM.test(clean(r[i])))) continue;
    accounts.push({ name, values: vals });
  }
  return { monthLabels: monthCols.map((i) => header[i]), accounts };
}

/** 部門ごとに同じ科目をまとめる(PDFの2ページ目などの続き) */
function addSection(sections: TbSection[], name: string, accounts: TbAccount[]) {
  const s = sections.find((x) => x.name === name);
  if (!s) {
    sections.push({ name, accounts });
    return;
  }
  for (const a of accounts) if (!s.accounts.some((x) => x.name === a.name)) s.accounts.push(a);
}

/** PDF のページごとの文字(座標つき)から試算表を組み立てる */
export function parseTrialBalanceFromPdfItems(pages: TextItem[][]): TrialBalance | null {
  let fiscalLabel = "";
  let monthLabels: string[] = [];
  const sections: TbSection[] = [];
  for (const items of pages) {
    const words = items.filter((t) => t.str.trim() !== "");
    // 行にまとめる(y が近いもの)
    const lines: TextItem[][] = [];
    for (const t of [...words].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const line = lines.find((l) => Math.abs(l[0].y - t.y) < 2.5);
      if (line) line.push(t);
      else lines.push([t]);
    }
    lines.forEach((l) => l.sort((a, b) => a.x - b.x));
    if (!fiscalLabel) {
      const f = words.find((t) => /年度/.test(t.str));
      if (f) fiscalLabel = f.str.trim();
    }
    const hi = lines.findIndex((l) => l.filter((t) => MONTH_LABEL.test(clean(t.str))).length >= 2);
    if (hi < 0) continue;
    const headerCells = lines[hi].filter((t) => MONTH_LABEL.test(clean(t.str)) || /合計/.test(t.str));
    const centers = headerCells.map((t) => t.x + t.w / 2);
    const firstX = Math.min(...centers) - 30;
    // 部門名: 見出しの直前の行の左端(「単位」「損益計算書」などを除く)
    let section = "";
    for (let i = hi - 1; i >= 0 && !section; i--) {
      const left = lines[i].find((t) => !/単位|損益計算書|貸借|頁|年度|株式会社|試算表/.test(t.str) && t.x < firstX && clean(t.str).length >= 2);
      if (left) section = clean(left.str);
    }
    const rows: string[][] = [];
    for (const l of lines.slice(hi)) {
      const nameText = l.filter((t) => t.x + t.w / 2 < firstX).map((t) => t.str).join("");
      const cells: string[] = headerCells.map(() => "");
      for (const t of l) {
        const c = t.x + t.w / 2;
        if (c < firstX) continue;
        const s = clean(t.str);
        if (l === lines[hi]) continue;
        if (!NUM.test(s)) continue;
        // 数字は右寄せ: 右端に最も近い列
        const right = t.x + t.w;
        let best = 0;
        let bestD = Infinity;
        headerCells.forEach((h, i) => {
          const d = Math.abs(h.x + h.w - right) + Math.abs(centers[i] - c) * 0.2;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
        cells[best] = s;
      }
      rows.push(l === lines[hi] ? ["勘定科目", ...headerCells.map((h) => clean(h.str))] : [nameText, ...cells]);
    }
    const table = parseTable(rows);
    if (!table) continue;
    if (!monthLabels.length) monthLabels = table.monthLabels;
    addSection(sections, section || `部門${sections.length + 1}`, table.accounts);
  }
  if (!sections.length) return null;
  const startYear = fiscalStartYear(fiscalLabel);
  return { fiscalLabel, startYear, monthLabels, months: monthKeys(monthLabels, startYear), sections };
}

/** CSV / Excel の行から試算表を組み立てる(部門の見出し行があれば部門ごとに分ける) */
export function parseTrialBalanceFromRows(rows: string[][], fallbackName = "事業所(合計)"): TrialBalance | null {
  const fiscalCell = rows.slice(0, 10).flat().find((c) => /年度/.test(c)) ?? "";
  const sections: TbSection[] = [];
  let monthLabels: string[] = [];
  // 見出し行ごとに区切る
  const heads = rows.map((r, i) => (r.filter((c) => MONTH_LABEL.test(clean(c))).length >= 2 ? i : -1)).filter((i) => i >= 0);
  heads.forEach((h, k) => {
    const end = heads[k + 1] ?? rows.length;
    // 部門名: 見出しの直前にある短い文字
    let name = "";
    for (let i = h - 1; i >= (heads[k - 1] ?? -1) + 1 && i >= h - 4 && !name; i--) {
      const c = rows[i].map(clean).find((x) => x && !/単位|損益計算書|年度|株式会社|試算表|頁/.test(x));
      if (c) name = c;
    }
    const table = parseTable(rows.slice(h, end));
    if (!table) return;
    if (!monthLabels.length) monthLabels = table.monthLabels;
    addSection(sections, name || (k === 0 ? fallbackName : `部門${k + 1}`), table.accounts);
  });
  if (!sections.length) return null;
  const startYear = fiscalStartYear(fiscalCell);
  return { fiscalLabel: fiscalCell.trim(), startYear, monthLabels, months: monthKeys(monthLabels, startYear), sections };
}

/* ───────── 集計 ───────── */

/** 人件費として職員の給与で計算する科目(固定費には入れない) */
export const SALARY_ACCOUNTS = ["給料手当", "給与手当", "給料", "賃金", "雑給"];
export const BONUS_ACCOUNTS = ["賞与", "賞与手当"];
export const WELFARE_ACCOUNTS = ["法定福利費"];
export const EXEC_ACCOUNTS = ["役員報酬"];
/** 販売管理費の合計など、集計行(固定費の費目にしない) */
const TOTAL_ROW = /合計|総損益|損益金額|^合計$|売上原価|棚卸高|仕入高/;
const REVENUE_ROW = /収益|売上高|返戻|雑収入|受取利息/;

export const accountValues = (s: TbSection, names: string[]) => {
  const a = s.accounts.find((x) => names.includes(x.name));
  return a?.values ?? [];
};
const at = (vals: number[], i: number) => vals[i] ?? 0;

/** 数字が入っている月(売上高合計 または 販売管理費計が0でない月)の位置 */
export function filledMonthIndexes(s: TbSection): number[] {
  const sales = accountValues(s, ["売上高合計"]);
  const sga = accountValues(s, ["販売管理費計", "販売費及び一般管理費計", "販売費及び一般管理費合計"]);
  const n = Math.max(sales.length, sga.length);
  return Array.from({ length: n }, (_, i) => i).filter((i) => at(sales, i) !== 0 || at(sga, i) !== 0);
}

export interface SectionSummary {
  section: TbSection;
  filled: number[];
  /** 月ごとの売上高合計 */
  revenue: number[];
  salary: number[];
  bonus: number[];
  welfare: number[];
  exec: number[];
  /** 販売管理費計 */
  sga: number[];
  operatingProfit: number[];
  /** 賞与を支給した月(位置)と金額 */
  bonusPayments: { index: number; amount: number }[];
  /** 法定福利費 ÷ (給料手当 + 賞与 + 役員報酬) */
  welfareRate: number | null;
  /** 固定費の候補(人件費以外の販売管理費。数字のある月の平均) */
  fixedItems: { name: string; amount: number }[];
}

export function summarizeSection(s: TbSection): SectionSummary {
  const filled = filledMonthIndexes(s);
  const pick = (names: string[]) => accountValues(s, names);
  const revenue = pick(["売上高合計"]);
  const salary = pick(SALARY_ACCOUNTS);
  const bonus = pick(BONUS_ACCOUNTS);
  const welfare = pick(WELFARE_ACCOUNTS);
  const exec = pick(EXEC_ACCOUNTS);
  const sga = pick(["販売管理費計", "販売費及び一般管理費計", "販売費及び一般管理費合計"]);
  const operatingProfit = pick(["営業損益金額", "営業利益"]);
  const sumOf = (vals: number[]) => filled.reduce((a, i) => a + at(vals, i), 0);
  const base = sumOf(salary) + sumOf(bonus) + sumOf(exec);
  const welfareRate = base > 0 && sumOf(welfare) > 0 ? sumOf(welfare) / base : null;
  // 固定費の候補: 販売管理費の科目のうち、給料・賞与・法定福利費以外(売上・集計行・営業外は除く)
  const sgaStart = s.accounts.findIndex((a) => EXEC_ACCOUNTS.includes(a.name) || SALARY_ACCOUNTS.includes(a.name));
  const sgaEnd = s.accounts.findIndex((a) => /販売管理費計|販売費及び一般管理費/.test(a.name));
  const sgaAccounts = sgaStart >= 0 && sgaEnd > sgaStart ? s.accounts.slice(sgaStart, sgaEnd) : [];
  const skip = [...SALARY_ACCOUNTS, ...BONUS_ACCOUNTS, ...WELFARE_ACCOUNTS];
  const fixedItems = filled.length
    ? sgaAccounts
        .filter((a) => !skip.includes(a.name) && !TOTAL_ROW.test(a.name) && !REVENUE_ROW.test(a.name))
        .map((a) => ({ name: a.name, amount: Math.round(sumOf(a.values) / filled.length) }))
        .filter((a) => a.amount > 0)
    : [];
  const bonusPayments = filled.filter((i) => at(bonus, i) > 0).map((i) => ({ index: i, amount: at(bonus, i) }));
  return { section: s, filled, revenue, salary, bonus, welfare, exec, sga, operatingProfit, bonusPayments, welfareRate, fixedItems };
}

/** 部門名から事業所を推定する */
export function guessUnit(name: string): "houkan" | "kyotaku" | "uchinowa" | "uchiwell" | "" {
  const n = clean(name);
  if (/合計|全社|全体/.test(n)) return "";
  if (/訪問看護|訪看/.test(n)) return "houkan";
  if (/居宅/.test(n)) return "kyotaku";
  if (/UCHINOWA|うちのわ/i.test(n)) return "uchinowa";
  if (/UchiWell|ウェル/i.test(n)) return "uchiwell";
  return "";
}
