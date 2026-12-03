"use client";

import { useMemo, useState } from "react";
import { usePortalStore } from "@/lib/portal/store";
import { hoursLabel, pct, yen } from "@/lib/portal/logic";
import { BUSINESS_UNITS, unitName } from "@/lib/portal/defaults";
import { computeUnitProfit, defaultStaffCost, hourTarget, isBonusItem, resolveProfitSettings, unitSalesPerHour } from "@/lib/portal/profit";
import { BusinessUnitId, FixedCost, PersonalSales, ProfitSettings, StaffCost } from "@/lib/portal/types";
import { newId, nowIsoLocal, todayString } from "@/lib/portal/util";
import { businessDays } from "@/lib/portal/workdays";
import { Card, Field, buttonClass, inputClass } from "./ui";
import { SaveBar, useDraftList, useUnsavedWarning } from "./useDraft";
import { SalaryImport } from "./SalaryImport";
import { TrialBalanceApply, TrialBalanceImport } from "./TrialBalanceImport";

type CostEdit = Partial<Pick<StaffCost, "monthlySalary" | "fte" | "revenueGenerating" | "bonusOverride">>;
const cell = `${inputClass} py-1 text-right font-mono`;
const numOrNull = (v: string) => (v === "" ? null : Number(v));
const bonusItemId = (u: BusinessUnitId) => `bonus-${u}`;

/** 個人の毎月の目標売上(利益ライン)。給与・賞与・固定費から計算する */
export function ProfitLineTab({ units, canEdit }: { units: BusinessUnitId[]; canEdit: boolean }) {
  const staff = usePortalStore((s) => s.staff);
  const savedCosts = usePortalStore((s) => s.staffCosts);
  const savedSettings = usePortalStore((s) => s.profitSettings);
  const setProfitSettings = usePortalStore((s) => s.setProfitSettings);
  const replaceCollection = usePortalStore((s) => s.replaceCollection);
  const personalSales = usePortalStore((s) => s.personalSales);
  const applyMonthlySales = usePortalStore((s) => s.applyMonthlySales);

  const [unitId, setUnitId] = useState<BusinessUnitId>(units[0] ?? "houkan");
  const fixed = useDraftList("fixedCosts");
  const [settingsDraft, setSettingsDraft] = useState<ProfitSettings | null>(null);
  const settings = resolveProfitSettings(settingsDraft ?? savedSettings);
  const [bonusMonthsText, setBonusMonthsText] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, CostEdit>>({});
  const dirty = fixed.dirty || settingsDraft !== null || Object.keys(edits).length > 0;
  useUnsavedWarning(dirty);
  const setSetting = (patch: Partial<ProfitSettings>) => setSettingsDraft({ ...settings, ...patch });

  // 下書きを反映した人件費
  const costs: StaffCost[] = useMemo(() => {
    const list = [...savedCosts];
    for (const [staffId, e] of Object.entries(edits)) {
      const i = list.findIndex((c) => c.staffId === staffId);
      const s = staff.find((x) => x.id === staffId);
      const base: StaffCost =
        i >= 0
          ? list[i]
          : {
              id: staffId,
              staffId,
              monthlySalary: null,
              ...(s ? defaultStaffCost(s) : { fte: 1, revenueGenerating: true }),
              profitLine: null,
              targetSales: null,
              updatedAt: "",
            };
      const next = { ...base, ...e };
      if (i >= 0) list[i] = next;
      else list.push(next);
    }
    return list;
  }, [savedCosts, edits, staff]);

  const result = computeUnitProfit(unitId, staff, costs, fixed.items, settings);
  const unitFixed = fixed.items.filter((f) => f.unitId === unitId && !isBonusItem(f));
  const bonusItem = fixed.items.find((f) => f.unitId === unitId && isBonusItem(f));
  const month = todayString().slice(0, 7);
  const salesOf = (staffId: string) =>
    personalSales.filter((p) => p.staffId === staffId && p.month <= month && p.revenue !== null).sort((a, b) => b.month.localeCompare(a.month))[0];
  const setEdit = (staffId: string, patch: CostEdit) => setEdits((e) => ({ ...e, [staffId]: { ...e[staffId], ...patch } }));

  /** 時間の目標(今月の営業日で計算)。1時間あたりの売上は直近の実績 */
  const hourOf = (r: (typeof result.rows)[number]) => {
    const t = hourTarget(r.staff, month, undefined, { ...(r.cost as StaffCost), fte: r.fte }, settings, null);
    if (!t) return null;
    const last = salesOf(r.staff.id);
    const own = last?.revenue != null && last.visitMinutes ? last.revenue / (last.visitMinutes / 60) : null;
    const fallback = last ? unitSalesPerHour(personalSales.filter((p) => p.month === last.month && staff.find((s) => s.id === p.staffId)?.unitId === unitId)) : null;
    const perHour = own ?? fallback;
    return { ...t, salesPerHour: perHour === null ? null : Math.round(perHour), monthSales: perHour === null ? null : Math.round((t.monthMinutes / 60) * perHour) };
  };

  function setBonusPool(amount: number) {
    if (bonusItem) fixed.update(bonusItem.id, { amount });
    else fixed.add({ id: bonusItemId(unitId), unitId, name: "賞与(1回あたりの総額)", amount, kind: "bonus" } as FixedCost, true);
  }

  /** 試算表の数字を下書きに入れる */
  function applyTrialBalance(a: TrialBalanceApply) {
    let list = [...fixed.items];
    for (const [u, items] of Object.entries(a.fixedByUnit) as [BusinessUnitId, { name: string; amount: number }[]][]) {
      list = [
        ...list.filter((f) => f.unitId !== u || isBonusItem(f)),
        ...items.map((it) => ({ id: newId("fc"), unitId: u, name: it.name, amount: it.amount, kind: "fixed" as const })),
      ];
    }
    for (const [u, amount] of Object.entries(a.bonusByUnit) as [BusinessUnitId, number][]) {
      const i = list.findIndex((f) => f.unitId === u && isBonusItem(f));
      if (i >= 0) list[i] = { ...list[i], amount };
      else list.push({ id: bonusItemId(u), unitId: u, name: "賞与(1回あたりの総額)", amount, kind: "bonus" });
    }
    fixed.setAll(list);
    if (a.welfareRate !== null) setSetting({ welfareRate: Math.round(a.welfareRate * 1000) / 1000 });
  }

  /** 保存: 設定・固定費・賞与・人件費を保存し、全事業所の利益ラインを計算し直して記録する */
  function save() {
    if (settingsDraft) setProfitSettings(settings);
    if (fixed.dirty) fixed.save();
    const fixedItems = fixed.items;
    const stamp = nowIsoLocal();
    const next = [...costs];
    for (const u of BUSINESS_UNITS) {
      const r = computeUnitProfit(u.id, staff, next, fixedItems, settings);
      for (const row of r.rows) {
        const i = next.findIndex((c) => c.staffId === row.staff.id);
        if (i < 0) continue;
        const c = next[i];
        if (c.profitLine !== row.profitLine || c.targetSales !== row.targetSales || (c.bonus ?? null) !== row.bonus || edits[c.staffId]) {
          next[i] = {
            ...c,
            fte: row.fte,
            revenueGenerating: row.revenueGenerating,
            bonus: row.bonus,
            profitLine: row.profitLine,
            targetSales: row.targetSales,
            updatedAt: stamp,
          };
        }
      }
    }
    replaceCollection("staffCosts", next);
    setEdits({});
    setSettingsDraft(null);
    setBonusMonthsText(null);
  }

  function reset() {
    fixed.reset();
    setEdits({});
    setSettingsDraft(null);
    setBonusMonthsText(null);
  }

  /** 目標売上・利益ライン・時間の目標の売上を、指定の月の個人の目標にする */
  function applyToTargets(kind: "targetSales" | "profitLine" | "hours") {
    const m = prompt("どの月の個人の目標に反映しますか?(例: 2026-12)", month);
    if (!m || !/^\d{4}-\d{2}$/.test(m)) return;
    const values = result.rows
      .map((r) => {
        if (kind !== "hours") return { id: r.staff.id, value: r[kind] };
        const h = hourOf(r);
        // 反映する月の営業日数で計算し直す
        const v = h && h.salesPerHour !== null ? Math.round(h.perDay * businessDays(m) * h.fte * h.salesPerHour) : null;
        return { id: r.staff.id, value: v };
      })
      .filter((x): x is { id: string; value: number } => x.value !== null);
    const label =
      kind === "targetSales" ? "目標売上" : kind === "profitLine" ? "利益ライン" : `時間の目標(看護${settings.targetHoursNurse}時間・リハ${settings.targetHoursRehab}時間/日)の売上`;
    if (!values.length) {
      alert("反映できる職員がいません(給与または訪問時間の実績が必要です)。");
      return;
    }
    if (!confirm(`${unitName(unitId)}の${values.length}名の${m.replace("-", "年")}月の目標を「${label}」にします。よろしいですか?`)) return;
    const next: PersonalSales[] = [...personalSales];
    for (const v of values) {
      const i = next.findIndex((p) => p.staffId === v.id && p.month === m);
      if (i >= 0) next[i] = { ...next[i], target: v.value };
      else next.push({ id: newId("ps"), staffId: v.id, month: m, revenue: null, target: v.value, visits: null });
    }
    applyMonthlySales(next);
    alert("個人の目標に反映しました。");
  }

  const bonusMonthsLabel = settings.bonusMonths.length ? settings.bonusMonths.map((m) => `${m}月`).join("・") : "なし";
  const salaryTotal = result.rows.reduce((a, r) => a + (r.salary ?? 0), 0);

  return (
    <div className="space-y-4">
      <Card>
        <h2 className="text-sm font-bold text-slate-900">個人の毎月の目標売上(利益ライン)とは</h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-600">
          <strong>利益ライン</strong> = 本人の人件費(給与 + 賞与の月割り + 法定福利費など) + 事業所の固定費と事務などの人件費の按分(常勤換算の割合)。この売上を下回ると赤字です。
          <br />
          <strong>目標売上</strong> = 利益ライン ÷ (1 − 目標利益率)。目標の利益を確保するための売上です。
          <br />
          <strong>時間の目標</strong> = 営業日1日あたり 看護師 {settings.targetHoursNurse}時間・リハビリ職 {settings.targetHoursRehab}時間 × 月の営業日数 × 常勤換算。
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          {units.length > 1 && (
            <Field label="事業所">
              <select className={inputClass} value={unitId} onChange={(e) => setUnitId(e.target.value as BusinessUnitId)}>
                {units.map((u) => (
                  <option key={u} value={u}>
                    {unitName(u)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="法定福利費など(給与に対する%)" hint="社会保険・労働保険の会社負担など">
            <input
              type="number"
              step="0.1"
              min="0"
              className={`${inputClass} w-28`}
              disabled={!canEdit}
              value={Math.round(settings.welfareRate * 1000) / 10}
              onChange={(e) => setSetting({ welfareRate: (Number(e.target.value) || 0) / 100 })}
              aria-label="法定福利費などの率"
            />
          </Field>
          <Field label="目標利益率(売上に対する%)">
            <input
              type="number"
              step="0.5"
              min="0"
              max="90"
              className={`${inputClass} w-28`}
              disabled={!canEdit}
              value={Math.round(settings.marginRate * 1000) / 10}
              onChange={(e) => setSetting({ marginRate: (Number(e.target.value) || 0) / 100 })}
              aria-label="目標利益率"
            />
          </Field>
          <Field label="賞与の支給月" hint="カンマ区切り(例 7,12)">
            <input
              className={`${inputClass} w-28`}
              disabled={!canEdit}
              value={bonusMonthsText ?? settings.bonusMonths.join(",")}
              onChange={(e) => {
                setBonusMonthsText(e.target.value);
                const ms = [
                  ...new Set(
                    e.target.value
                      .normalize("NFKC")
                      .split(/[,、\s]+/)
                      .map(Number)
                      .filter((n) => n >= 1 && n <= 12)
                  ),
                ].sort((a, b) => a - b);
                setSetting({ bonusMonths: ms });
              }}
              aria-label="賞与の支給月"
            />
          </Field>
          <Field label="看護師の目標(時間/営業日)">
            <input
              type="number"
              step="0.5"
              min="0"
              max="12"
              className={`${inputClass} w-24`}
              disabled={!canEdit}
              value={settings.targetHoursNurse}
              onChange={(e) => setSetting({ targetHoursNurse: Number(e.target.value) || 0 })}
              aria-label="看護師の目標時間"
            />
          </Field>
          <Field label="リハビリの目標(時間/営業日)" hint="理学・作業療法士、言語聴覚士">
            <input
              type="number"
              step="0.5"
              min="0"
              max="12"
              className={`${inputClass} w-24`}
              disabled={!canEdit}
              value={settings.targetHoursRehab}
              onChange={(e) => setSetting({ targetHoursRehab: Number(e.target.value) || 0 })}
              aria-label="リハビリの目標時間"
            />
          </Field>
        </div>
      </Card>

      {canEdit && <TrialBalanceImport onApply={applyTrialBalance} />}

      {canEdit && (
        <SalaryImport
          onApply={(e) =>
            setEdits((prev) => {
              const next = { ...prev };
              for (const [id, patch] of Object.entries(e)) next[id] = { ...next[id], ...patch };
              return next;
            })
          }
        />
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="text-sm font-bold text-slate-900">🏢 {unitName(unitId)}の固定費(月額)</h2>
          <p className="mt-0.5 text-[11px] text-slate-500">家賃・駐車場・車両リース・ガソリン・保険・システム利用料・通信費・役員報酬など</p>
          <ul className="mt-2 max-h-80 space-y-1.5 overflow-y-auto">
            {unitFixed.map((f) => (
              <li key={f.id} className="flex items-center gap-1.5">
                <input
                  className={`${inputClass} py-1 text-xs`}
                  value={f.name}
                  disabled={!canEdit}
                  onChange={(e) => fixed.update(f.id, { name: e.target.value })}
                  aria-label="費目"
                />
                <input
                  type="number"
                  className={`${cell} w-28 text-xs`}
                  value={f.amount || ""}
                  disabled={!canEdit}
                  onChange={(e) => fixed.update(f.id, { amount: Number(e.target.value) || 0 })}
                  aria-label={`${f.name} 金額`}
                />
                {canEdit && (
                  <button type="button" className={buttonClass.ghost} onClick={() => fixed.remove(f.id)} aria-label="削除">
                    ✕
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            <button
              type="button"
              className={`${buttonClass.secondary} mt-2`}
              onClick={() => fixed.add({ id: newId("fc"), unitId, name: "", amount: 0, kind: "fixed" } as FixedCost, true)}
            >
              ＋ 費目を追加
            </button>
          )}
          <dl className="mt-3 space-y-1 border-t border-slate-100 pt-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">固定費の合計</dt>
              <dd className="font-mono font-bold">{yen(result.fixedTotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">売上を上げない職員の人件費</dt>
              <dd className="font-mono">{yen(result.overheadLabor)}</dd>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-1">
              <dt className="font-bold text-slate-700">事業所の利益ライン(月)</dt>
              <dd className="font-mono font-bold text-brand-700">{yen(result.unitProfitLine)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">目標売上(利益率{pct(settings.marginRate)})</dt>
              <dd className="font-mono">{yen(result.unitTargetSales)}</dd>
            </div>
          </dl>
        </Card>

        <Card>
          <h2 className="text-sm font-bold text-slate-900">🎁 {unitName(unitId)}の賞与</h2>
          <p className="mt-0.5 text-[11px] text-slate-500">
            支給月: {bonusMonthsLabel}(年{result.bonusTimes}回)。1回あたりの総額を、職員の給与の割合で分けます(個人ごとに下の表で手入力もできます)。
          </p>
          <div className="mt-3">
            <Field label="賞与の総額(1回あたり)" hint="試算表の「賞与」の前回の支給額など">
              <input
                type="number"
                className={`${cell} w-40`}
                disabled={!canEdit}
                value={bonusItem?.amount || ""}
                placeholder="未入力"
                onChange={(e) => setBonusPool(Number(e.target.value) || 0)}
                aria-label="賞与の総額(1回あたり)"
              />
            </Field>
          </div>
          <dl className="mt-3 space-y-1 border-t border-slate-100 pt-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-slate-500">年間の賞与(× {result.bonusTimes}回)</dt>
              <dd className="font-mono font-bold">{yen(result.bonusPool * result.bonusTimes)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">毎月の積み立て(月割り)</dt>
              <dd className="font-mono">{yen(result.bonusMonthlyTotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">月割り + 法定福利費({pct(settings.welfareRate)})</dt>
              <dd className="font-mono">{yen(Math.round(result.bonusMonthlyTotal * (1 + settings.welfareRate)))}</dd>
            </div>
            {salaryTotal > 0 && result.bonusPool > 0 && (
              <div className="flex justify-between">
                <dt className="text-slate-500">給与の何か月分(1回)</dt>
                <dd className="font-mono">{(result.bonusPool / salaryTotal).toFixed(2)}か月</dd>
              </div>
            )}
          </dl>
          {result.bonusPool > 0 && result.rows.some((r) => r.bonus) && (
            <div className="mt-3 max-h-48 overflow-y-auto border-t border-slate-100 pt-2">
              <p className="mb-1 text-[11px] font-semibold text-slate-600">1回({bonusMonthsLabel})あたりの1人ごとの見込み</p>
              <ul className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs">
                {result.rows
                  .filter((r) => r.bonus)
                  .map((r) => (
                    <li key={r.staff.id} className="flex justify-between gap-2">
                      <span className="truncate">{r.staff.name}</span>
                      <span className="font-mono">{yen(r.bonus)}</span>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          {result.bonusPool > 0 && salaryTotal === 0 && <p className="mt-2 text-xs text-amber-700">職員の給与を入力すると、1人ごとの賞与を計算します。</p>}
          {result.bonusPool > 0 && salaryTotal > 0 && result.rows.some((r) => r.salary === null) && (
            <p className="mt-2 text-xs text-amber-700">
              給与が入力されているのは{result.rows.filter((r) => r.salary !== null).length}名だけです({result.rows.length}名中)。全員の給与を入れると、1人ごとの賞与が正しく分けられます。
            </p>
          )}
        </Card>
      </div>

      <Card className="p-0 sm:p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
          <h2 className="text-sm font-bold text-slate-900">👤 個人の利益ライン・時間の目標</h2>
          {canEdit && (
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={buttonClass.secondary} disabled={dirty} onClick={() => applyToTargets("targetSales")}>
                目標売上を個人の目標に反映
              </button>
              <button type="button" className={buttonClass.ghost} disabled={dirty} onClick={() => applyToTargets("profitLine")}>
                利益ラインを目標に反映
              </button>
              <button type="button" className={buttonClass.ghost} disabled={dirty} onClick={() => applyToTargets("hours")}>
                時間の目標の売上を目標に反映
              </button>
            </div>
          )}
        </div>
        <div className="overflow-x-auto p-2">
          <table className="w-full min-w-[1280px] text-sm">
            <thead className="text-xs text-slate-500">
              <tr className="whitespace-nowrap text-right">
                <th className="px-1.5 py-1.5 text-left font-semibold">氏名</th>
                <th className="px-1.5 py-1.5 font-semibold">月の給与</th>
                <th className="px-1.5 py-1.5 font-semibold">常勤換算</th>
                <th className="px-1.5 py-1.5 text-center font-semibold">売上を上げる</th>
                <th className="px-1.5 py-1.5 font-semibold">賞与(1回)</th>
                <th className="px-1.5 py-1.5 font-semibold">賞与の月割り</th>
                <th className="px-1.5 py-1.5 font-semibold">人件費(福利込)</th>
                <th className="px-1.5 py-1.5 font-semibold">固定費などの按分</th>
                <th className="px-1.5 py-1.5 font-semibold">利益ライン</th>
                <th className="px-1.5 py-1.5 font-semibold">目標売上</th>
                <th className="px-1.5 py-1.5 font-semibold">時間の目標({Number(month.slice(5))}月)</th>
                <th className="px-1.5 py-1.5 font-semibold">時間の目標の売上</th>
                <th className="px-1.5 py-1.5 font-semibold">直近の売上</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-right">
              {result.rows.map((r) => {
                const last = salesOf(r.staff.id);
                const diff = last?.revenue != null && r.profitLine !== null ? last.revenue - r.profitLine : null;
                const h = hourOf(r);
                return (
                  <tr key={r.staff.id} className={r.revenueGenerating ? "" : "bg-slate-50 text-slate-500"}>
                    <td className="whitespace-nowrap px-1.5 py-1.5 text-left">
                      <span className="font-medium text-slate-800">{r.staff.name}</span>
                      <span className="ml-1 text-[11px] text-slate-400">{r.staff.role}</span>
                    </td>
                    <td className="px-1.5 py-1">
                      <input
                        type="number"
                        className={`${cell} w-28`}
                        disabled={!canEdit}
                        value={r.salary ?? ""}
                        placeholder="未入力"
                        onChange={(e) => setEdit(r.staff.id, { monthlySalary: numOrNull(e.target.value) })}
                        aria-label={`${r.staff.name} 月の給与`}
                      />
                    </td>
                    <td className="px-1.5 py-1">
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        max="1.5"
                        className={`${cell} w-16`}
                        disabled={!canEdit}
                        value={r.fte}
                        onChange={(e) => setEdit(r.staff.id, { fte: Number(e.target.value) || 0 })}
                        aria-label={`${r.staff.name} 常勤換算`}
                      />
                    </td>
                    <td className="px-1.5 py-1 text-center">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-brand-600"
                        disabled={!canEdit}
                        checked={r.revenueGenerating}
                        onChange={(e) => setEdit(r.staff.id, { revenueGenerating: e.target.checked })}
                        aria-label={`${r.staff.name} 売上を上げる`}
                      />
                    </td>
                    <td className="px-1.5 py-1">
                      <input
                        type="number"
                        className={`${cell} w-32 ${r.bonusManual ? "bg-gold-50" : ""}`}
                        disabled={!canEdit}
                        value={r.bonusManual ? (r.bonus ?? "") : ""}
                        placeholder={r.bonus !== null ? `自動 ${r.bonus.toLocaleString()}` : "-"}
                        onChange={(e) => setEdit(r.staff.id, { bonusOverride: numOrNull(e.target.value) })}
                        aria-label={`${r.staff.name} 賞与`}
                        title="空欄なら、賞与の総額を給与の割合で分けた額(自動)"
                      />
                    </td>
                    <td className="px-1.5 py-1.5 font-mono text-xs">{yen(r.bonusMonthly)}</td>
                    <td className="px-1.5 py-1.5 font-mono text-xs">{yen(r.labor === null ? null : Math.round(r.labor))}</td>
                    <td className="px-1.5 py-1.5 font-mono text-xs">{r.revenueGenerating ? yen(r.share) : "按分する側"}</td>
                    <td className="px-1.5 py-1.5 font-mono font-bold text-brand-700">{yen(r.profitLine)}</td>
                    <td className="px-1.5 py-1.5 font-mono font-bold">{yen(r.targetSales)}</td>
                    <td className="whitespace-nowrap px-1.5 py-1.5 text-xs">
                      {h ? (
                        <>
                          {hoursLabel(h.monthMinutes)}
                          <span className="block text-[10px] text-slate-400">
                            {h.perDay}時間 × {businessDays(month)}日{h.fte !== 1 ? ` × ${h.fte}` : ""}
                          </span>
                        </>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="whitespace-nowrap px-1.5 py-1.5 font-mono text-xs">
                      {h?.monthSales != null ? (
                        <>
                          {yen(h.monthSales)}
                          <span className="block text-[10px] text-slate-400">1時間 {yen(h.salesPerHour)}</span>
                        </>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="whitespace-nowrap px-1.5 py-1.5 font-mono text-xs">
                      {last ? (
                        <>
                          {yen(last.revenue)}
                          <span className="ml-1 text-[10px] text-slate-400">{Number(last.month.slice(5))}月</span>
                          {diff !== null && (
                            <span className={`block text-[10px] ${diff >= 0 ? "text-emerald-700" : "text-rose-600"}`}>
                              {diff >= 0 ? "＋" : "−"}
                              {yen(Math.abs(diff))}
                            </span>
                          )}
                        </>
                      ) : (
                        "-"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="px-2 pt-2 text-[11px] text-slate-400">
            ※ 給与は手当を含む総支給額(賞与は含めず、賞与欄で月割りして足します)。給与・賞与は経営者・統括部長と、その事業所の管理者・本人だけが見られます。
            給与が未入力の人は計算に入りません。売上を上げない職員(事務など)の人件費は、売上を上げる職員で分け合います。
            時間の目標の売上 = 月の目標時間 × 本人の直近の1時間あたり売上(訪問時間の実績がなければ事業所の平均)。
          </p>
        </div>
      </Card>

      {canEdit ? (
        <SaveBar dirty={dirty} onSave={save} onReset={reset} label="保存して利益ラインを計算し直す" />
      ) : (
        <p className="text-[11px] text-slate-400">給与・賞与・固定費の入力は経営者・統括部長が行います。</p>
      )}
    </div>
  );
}
