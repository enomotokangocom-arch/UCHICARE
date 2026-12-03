/**
 * 個人の毎月の目標売上(利益ライン)の計算
 *
 *  賞与(1回)    = 手入力の額、なければ 事業所の賞与総額(1回) × その人の給与 ÷ 事業所の給与の合計
 *  賞与の月割り  = 賞与(1回) × 年の支給回数(7月・12月なら2回) ÷ 12
 *  人件費        = (月の給与 + 賞与の月割り) × (1 + 法定福利費などの率)
 *  分け合う費用  = 事業所の固定費 + 売上を上げない職員(事務など)の人件費
 *  按分          = 分け合う費用 × その人の常勤換算 ÷ 売上を上げる職員の常勤換算の合計
 *  利益ライン    = 人件費 + 按分                (この売上で赤字にならない = 損益分岐)
 *  目標売上      = 利益ライン ÷ (1 − 目標利益率)  (目標の利益率を確保できる売上)
 *
 * 時間の目標: 営業日1日あたり 看護師 4時間・リハビリ職 4.5時間(設定で変更可) × 営業日数 × 常勤換算
 */
import { businessDays } from "./workdays";
import { BusinessUnitId, FixedCost, PersonalSales, ProfitSettings, Staff, StaffCost } from "./types";

export const PROFIT_DEFAULTS: Required<ProfitSettings> = {
  welfareRate: 0.16,
  marginRate: 0.1,
  bonusMonths: [7, 12],
  targetHoursNurse: 4,
  targetHoursRehab: 4.5,
};

/** 保存済みの設定に、あとから増えた項目の既定値を補う */
export function resolveProfitSettings(s: ProfitSettings | null | undefined): Required<ProfitSettings> {
  return {
    ...PROFIT_DEFAULTS,
    ...(s ?? {}),
    bonusMonths: Array.isArray(s?.bonusMonths) ? s.bonusMonths : PROFIT_DEFAULTS.bonusMonths,
    targetHoursNurse: s?.targetHoursNurse ?? PROFIT_DEFAULTS.targetHoursNurse,
    targetHoursRehab: s?.targetHoursRehab ?? PROFIT_DEFAULTS.targetHoursRehab,
  };
}

export interface ProfitRow {
  staff: Staff;
  cost: StaffCost | undefined;
  salary: number | null;
  fte: number;
  revenueGenerating: boolean;
  /** 賞与(1回あたり)の見込み */
  bonus: number | null;
  /** 賞与を手入力しているか */
  bonusManual: boolean;
  /** 賞与の月割り */
  bonusMonthly: number | null;
  /** 人件費(賞与の月割り・法定福利費など込み) */
  labor: number | null;
  /** 固定費などの按分 */
  share: number | null;
  profitLine: number | null;
  targetSales: number | null;
}

export interface UnitProfit {
  unitId: BusinessUnitId;
  fixedTotal: number;
  /** 事業所の賞与の総額(1回あたり) */
  bonusPool: number;
  /** 年の賞与の支給回数 */
  bonusTimes: number;
  /** 賞与の月割りの合計(法定福利費は含まない) */
  bonusMonthlyTotal: number;
  /** 売上を上げない職員の人件費の合計 */
  overheadLabor: number;
  /** 事業所全体の利益ライン(人件費 + 固定費) */
  unitProfitLine: number;
  unitTargetSales: number;
  rows: ProfitRow[];
}

export function defaultStaffCost(s: Staff): Pick<StaffCost, "fte" | "revenueGenerating"> {
  return { fte: 1, revenueGenerating: !["事務", "店舗スタッフ"].includes(s.role) };
}

export const isBonusItem = (f: FixedCost) => f.kind === "bonus";

export function computeUnitProfit(
  unitId: BusinessUnitId,
  staff: Staff[],
  costs: StaffCost[],
  fixedCosts: FixedCost[],
  rawSettings: ProfitSettings
): UnitProfit {
  const settings = resolveProfitSettings(rawSettings);
  const people = staff.filter((s) => s.active && s.unitId === unitId);
  const unitItems = fixedCosts.filter((f) => f.unitId === unitId);
  const fixedTotal = unitItems.filter((f) => !isBonusItem(f)).reduce((a, f) => a + (f.amount || 0), 0);
  const bonusPool = unitItems.filter(isBonusItem).reduce((a, f) => a + (f.amount || 0), 0);
  const bonusTimes = settings.bonusMonths.length;

  const pre = people.map((s) => {
    const cost = costs.find((c) => c.staffId === s.id);
    const def = defaultStaffCost(s);
    const salary = cost?.monthlySalary ?? null;
    const manual = cost?.bonusOverride ?? null;
    return { staff: s, cost, salary, manual, fte: cost?.fte ?? def.fte, revenueGenerating: cost?.revenueGenerating ?? def.revenueGenerating };
  });
  // 賞与の総額から手入力の分を引いた残りを、手入力していない人の給与の割合で分ける
  const manualTotal = pre.reduce((a, p) => a + (p.manual ?? 0), 0);
  const autoSalaryTotal = pre.filter((p) => p.manual === null && p.salary !== null).reduce((a, p) => a + (p.salary ?? 0), 0);
  const remaining = Math.max(bonusPool - manualTotal, 0);

  const base = pre.map((p) => {
    const bonus = p.manual !== null ? p.manual : p.salary !== null && autoSalaryTotal > 0 ? Math.round((remaining * p.salary) / autoSalaryTotal) : p.salary !== null ? 0 : null;
    const bonusMonthly = bonus === null ? null : (bonus * bonusTimes) / 12;
    const labor = p.salary === null ? null : (p.salary + (bonusMonthly ?? 0)) * (1 + settings.welfareRate);
    return { staff: p.staff, cost: p.cost, salary: p.salary, fte: p.fte, revenueGenerating: p.revenueGenerating, bonus, bonusManual: p.manual !== null, bonusMonthly, labor };
  });
  const overheadLabor = base.filter((b) => !b.revenueGenerating).reduce((a, b) => a + (b.labor ?? 0), 0);
  const earners = base.filter((b) => b.revenueGenerating && b.labor !== null);
  const fteTotal = earners.reduce((a, b) => a + (b.fte || 0), 0);
  const shared = fixedTotal + overheadLabor;
  const keep = 1 - Math.min(Math.max(settings.marginRate, 0), 0.9);

  const rows: ProfitRow[] = base.map((b) => {
    const bonusMonthly = b.bonusMonthly === null ? null : Math.round(b.bonusMonthly);
    if (!b.revenueGenerating || b.labor === null || !fteTotal) {
      return { ...b, bonusMonthly, share: null, profitLine: null, targetSales: null };
    }
    const share = (shared * (b.fte || 0)) / fteTotal;
    const profitLine = Math.round(b.labor + share);
    return { ...b, bonusMonthly, share: Math.round(share), profitLine, targetSales: Math.round(profitLine / keep) };
  });
  const unitProfitLine = Math.round(base.reduce((a, b) => a + (b.labor ?? 0), 0) + fixedTotal);
  const bonusMonthlyTotal = Math.round(base.reduce((a, b) => a + (b.bonusMonthly ?? 0), 0));
  return { unitId, fixedTotal, bonusPool, bonusTimes, bonusMonthlyTotal, overheadLabor, unitProfitLine, unitTargetSales: Math.round(unitProfitLine / keep), rows };
}

/* ───────── 時間の目標(営業日1日あたり 看護師4時間・リハビリ4.5時間) ───────── */

const NURSE_ROLES = ["看護師", "准看護師", "保健師", "助産師"];
const REHAB_ROLES = ["理学療法士", "作業療法士", "言語聴覚士"];

/** 職種ごとの、営業日1日あたりの目標の訪問時間(時間)。対象外の職種は null */
export function targetHoursPerDay(s: Pick<Staff, "role">, settings: ProfitSettings): number | null {
  const r = resolveProfitSettings(settings);
  if (NURSE_ROLES.includes(s.role)) return r.targetHoursNurse;
  if (REHAB_ROLES.includes(s.role)) return r.targetHoursRehab;
  return null;
}

export interface HourTarget {
  /** 1日あたりの目標(時間) */
  perDay: number;
  /** 常勤換算 */
  fte: number;
  /** 月の目標(分)= 1日あたり × 月の営業日数 × 常勤換算 */
  monthMinutes: number;
  /** 集計の最終日までの目標(分)。月の途中のデータなら、その日までの営業日数で計算 */
  toDateMinutes: number;
  /** 実績の訪問時間(分) */
  actualMinutes: number | null;
  /** 達成率(実績 ÷ 集計の最終日までの目標) */
  ratio: number | null;
  /** 1時間あたりの売上(本人の実績。なければ null) */
  salesPerHour: number | null;
  /** 時間の目標を売上にした目安(月) = 月の目標時間 × 1時間あたりの売上 */
  monthSales: number | null;
}

export function hourTarget(
  s: Pick<Staff, "id" | "role">,
  month: string,
  rec: PersonalSales | undefined,
  cost: StaffCost | undefined,
  settings: ProfitSettings,
  fallbackSalesPerHour: number | null = null
): HourTarget | null {
  const perDay = targetHoursPerDay(s, settings);
  if (perDay === null) return null;
  const fte = cost?.fte ?? 1;
  const monthMinutes = Math.round(perDay * 60 * businessDays(month) * fte);
  const toDateMinutes = rec?.periodEnd ? Math.round(perDay * 60 * businessDays(month, rec.periodEnd) * fte) : monthMinutes;
  const actualMinutes = rec?.visitMinutes ?? null;
  const own = rec?.revenue != null && rec.visitMinutes ? rec.revenue / (rec.visitMinutes / 60) : null;
  const salesPerHour = own ?? fallbackSalesPerHour;
  return {
    perDay,
    fte,
    monthMinutes,
    toDateMinutes,
    actualMinutes,
    ratio: actualMinutes !== null && toDateMinutes > 0 ? actualMinutes / toDateMinutes : null,
    salesPerHour: salesPerHour === null ? null : Math.round(salesPerHour),
    monthSales: salesPerHour === null ? null : Math.round((monthMinutes / 60) * salesPerHour),
  };
}

/** 事業所・月の、1時間あたりの売上の平均(訪問時間のある人の合計から) */
export function unitSalesPerHour(records: PersonalSales[]): number | null {
  const withTime = records.filter((r) => r.revenue != null && r.visitMinutes);
  const minutes = withTime.reduce((a, r) => a + (r.visitMinutes ?? 0), 0);
  const revenue = withTime.reduce((a, r) => a + (r.revenue ?? 0), 0);
  return minutes > 0 ? revenue / (minutes / 60) : null;
}
