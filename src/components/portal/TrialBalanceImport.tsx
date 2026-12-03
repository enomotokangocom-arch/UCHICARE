"use client";

import { ChangeEvent, useState } from "react";
import { usePortalStore } from "@/lib/portal/store";
import { pct, yen } from "@/lib/portal/logic";
import { BUSINESS_UNITS, unitName } from "@/lib/portal/defaults";
import { readCsvFile } from "@/lib/portal/salesImport";
import { BusinessUnitId, FinanceMonthly } from "@/lib/portal/types";
import { newId } from "@/lib/portal/util";
import {
  SectionSummary,
  TextItem,
  TrialBalance,
  monthKeys,
  parseTrialBalanceFromPdfItems,
  parseTrialBalanceFromRows,
  summarizeSection,
  guessUnit,
} from "@/lib/portal/trialBalance";
import { Card, Field, buttonClass, inputClass } from "./ui";

const PDF_VERSION = "5.4.394";

export interface TrialBalanceApply {
  /** 事業所ごとの固定費(月額の平均) */
  fixedByUnit: Partial<Record<BusinessUnitId, { name: string; amount: number }[]>>;
  /** 事業所ごとの賞与の総額(1回あたり。前回の支給額) */
  bonusByUnit: Partial<Record<BusinessUnitId, number>>;
  welfareRate: number | null;
}

/** PDF の文字を座標つきで取り出す(このブラウザの中だけで読む) */
async function readPdfItems(file: File): Promise<TextItem[][]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = `/pdfjs/pdf.worker-${PDF_VERSION}.min.mjs`;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const pages: TextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    pages.push(
      tc.items.flatMap((t) => {
        if (!("str" in t)) return [];
        const m = pdfjs.Util.transform(vp.transform, t.transform);
        return [{ str: t.str, x: m[4], y: m[5], w: t.width }];
      })
    );
  }
  await doc.destroy();
  return pages;
}

const monthName = (key: string) => (key ? `${Number(key.slice(5))}月` : "");
const avg = (vals: number[], idx: number[]) => (idx.length ? Math.round(idx.reduce((a, i) => a + (vals[i] ?? 0), 0) / idx.length) : 0);
const total = (vals: number[], idx: number[]) => idx.reduce((a, i) => a + (vals[i] ?? 0), 0);

/**
 * 残高試算表(年間推移)を読み込み、固定費・法定福利費の率・賞与の総額を利益ラインの表に入れる。
 * 経営数値(月次の売上・人件費・その他経費)にも取り込める。
 */
export function TrialBalanceImport({ onApply }: { onApply: (a: TrialBalanceApply) => void }) {
  const finance = usePortalStore((s) => s.finance);
  const financeIsSample = usePortalStore((s) => s.financeIsSample);
  const replaceCollection = usePortalStore((s) => s.replaceCollection);
  const [tb, setTb] = useState<TrialBalance | null>(null);
  const [startYear, setStartYear] = useState(0);
  const [units, setUnits] = useState<Record<string, BusinessUnitId | "">>({});
  const [opts, setOpts] = useState({ fixed: true, welfare: true, bonus: true });
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setMessage(null);
    setBusy(true);
    try {
      let parsed: TrialBalance | null;
      if (/\.pdf$/i.test(file.name)) {
        parsed = parseTrialBalanceFromPdfItems(await readPdfItems(file));
      } else if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import("read-excel-file/browser");
        const sheet = (await readSheet(file)) as unknown[][];
        parsed = parseTrialBalanceFromRows(sheet.map((r) => r.map((c) => (c === null || c === undefined ? "" : String(c)))));
      } else {
        parsed = parseTrialBalanceFromRows(await readCsvFile(file));
      }
      if (!parsed) throw new Error("「6月度」「7月度」などの月の見出しと勘定科目が見つかりませんでした。残高試算表(年間推移)の損益計算書のファイルか確認してください。");
      setTb(parsed);
      setStartYear(parsed.startYear ?? new Date().getFullYear());
      setUnits(Object.fromEntries(parsed.sections.map((s) => [s.name, guessUnit(s.name)])));
      setFileName(file.name);
    } catch (err) {
      setTb(null);
      setMessage(`⚠ 読み込めませんでした: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const months = tb ? monthKeys(tb.monthLabels, startYear) : [];
  const summaries: SectionSummary[] = tb ? tb.sections.map(summarizeSection) : [];
  const mapped = summaries.filter((s) => units[s.section.name]);
  // 法定福利費の率: 全体(合計)の部門があればそれ、なければ取り込む部門の合計から
  const overall = summaries.find((s) => /合計|全社/.test(s.section.name));
  const welfareRate = (() => {
    const src = overall ? [overall] : mapped;
    const base = src.reduce((a, s) => a + total(s.salary, s.filled) + total(s.bonus, s.filled) + total(s.exec, s.filled), 0);
    const w = src.reduce((a, s) => a + total(s.welfare, s.filled), 0);
    return base > 0 && w > 0 ? w / base : null;
  })();

  function apply() {
    const fixedByUnit: TrialBalanceApply["fixedByUnit"] = {};
    const bonusByUnit: TrialBalanceApply["bonusByUnit"] = {};
    for (const s of mapped) {
      const u = units[s.section.name] as BusinessUnitId;
      if (opts.fixed) fixedByUnit[u] = [...(fixedByUnit[u] ?? []), ...s.fixedItems];
      const last = s.bonusPayments[s.bonusPayments.length - 1];
      if (opts.bonus && last) bonusByUnit[u] = (bonusByUnit[u] ?? 0) + last.amount;
    }
    onApply({ fixedByUnit, bonusByUnit, welfareRate: opts.welfare ? welfareRate : null });
    setMessage("利益ラインの表に入れました。内容を確認して、下の「保存して利益ラインを計算し直す」を押すと保存されます。");
  }

  function importFinance() {
    const list: FinanceMonthly[] = financeIsSample ? [] : [...finance];
    let count = 0;
    for (const s of mapped) {
      const u = units[s.section.name] as BusinessUnitId;
      for (const i of s.filled) {
        const month = months[i];
        if (!month) continue;
        const labor = (s.exec[i] ?? 0) + (s.salary[i] ?? 0) + (s.bonus[i] ?? 0) + (s.welfare[i] ?? 0);
        const other = (s.sga[i] ?? 0) - labor;
        const patch = { revenue: s.revenue[i] ?? 0, laborCost: labor, otherCost: other };
        const k = list.findIndex((f) => f.unitId === u && f.month === month);
        if (k >= 0) list[k] = { ...list[k], ...patch };
        else list.push({ id: newId("fin"), unitId: u, month, revenueTarget: null, notes: "残高試算表から取り込み", ...patch });
        count++;
      }
    }
    if (!count) return;
    if (
      !confirm(
        `${mapped.map((s) => unitName(units[s.section.name] as BusinessUnitId)).join("・")}の${count}か月分の売上・人件費・その他経費を、経営数値(月次)に上書きします。${financeIsSample ? "表示中のサンプルの月次の数字は消えます。" : ""}よろしいですか?`
      )
    )
      return;
    replaceCollection("finance", list);
    setMessage(`経営数値(月次)に${count}か月分を取り込みました。「月次入力」「サマリー」で確認できます。`);
  }

  return (
    <Card className="border-gold-300">
      <h2 className="text-sm font-bold text-slate-900">🧾 残高試算表(年間推移)から読み込む</h2>
      <p className="mt-0.5 text-xs text-slate-500">
        税理士さんから届く「残高試算表(年間推移)」の PDF(または CSV・Excel)を選ぶと、部門ごとの賞与・給料・法定福利費・固定費を読み取ります。
        ファイルはこのブラウザの中だけで読み取り、どこにも送りません。
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className={`${buttonClass.primary} cursor-pointer ${busy ? "pointer-events-none opacity-60" : ""}`}>
          {busy ? "読み込み中…" : "📄 試算表のファイルを選ぶ"}
          <input type="file" accept=".pdf,.xlsx,.csv,application/pdf,text/csv" className="hidden" onChange={onFile} aria-label="残高試算表のファイル" />
        </label>
        {fileName && <span className="text-xs text-slate-600">{fileName}</span>}
      </div>

      {tb && (
        <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-end gap-3 text-xs text-slate-600">
            <span>
              {tb.fiscalLabel || "年度不明"}・{tb.monthLabels[0]}〜{tb.monthLabels[tb.monthLabels.length - 1]}
            </span>
            <Field label="年度の始まりの年(西暦)">
              <input type="number" className={`${inputClass} w-24 py-1`} value={startYear} onChange={(e) => setStartYear(Number(e.target.value) || startYear)} />
            </Field>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[920px] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr className="text-right">
                  <th className="px-2 py-1.5 text-left">部門</th>
                  <th className="px-2 py-1.5 text-left">取り込む事業所</th>
                  <th className="px-2 py-1.5">数字のある月</th>
                  <th className="px-2 py-1.5">売上(月平均)</th>
                  <th className="px-2 py-1.5">給料手当(月平均)</th>
                  <th className="px-2 py-1.5">賞与</th>
                  <th className="px-2 py-1.5">給与の何か月分</th>
                  <th className="px-2 py-1.5">法定福利費の率</th>
                  <th className="px-2 py-1.5">固定費(月平均)</th>
                  <th className="px-2 py-1.5">営業利益(累計)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-right">
                {summaries.map((s) => {
                  const avgSalary = avg(s.salary, s.filled);
                  return (
                    <tr key={s.section.name}>
                      <td className="whitespace-nowrap px-2 py-1.5 text-left font-medium">{s.section.name}</td>
                      <td className="px-2 py-1 text-left">
                        <select
                          className={`${inputClass} w-36 py-1 text-xs`}
                          value={units[s.section.name] ?? ""}
                          onChange={(e) => setUnits((u) => ({ ...u, [s.section.name]: e.target.value as BusinessUnitId | "" }))}
                          aria-label={`${s.section.name} の事業所`}
                        >
                          <option value="">(取り込まない)</option>
                          {BUSINESS_UNITS.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-xs">
                        {s.filled.length ? `${monthName(months[s.filled[0]])}〜${monthName(months[s.filled[s.filled.length - 1]])}(${s.filled.length}か月)` : "なし"}
                      </td>
                      <td className="px-2 py-1.5 font-mono text-xs">{yen(avg(s.revenue, s.filled))}</td>
                      <td className="px-2 py-1.5 font-mono text-xs">{yen(avgSalary)}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-mono text-xs">
                        {s.bonusPayments.length
                          ? s.bonusPayments.map((b) => (
                              <span key={b.index} className="block">
                                {monthName(months[b.index])} {yen(b.amount)}
                              </span>
                            ))
                          : "-"}
                      </td>
                      <td className="px-2 py-1.5 text-xs">
                        {s.bonusPayments.length && avgSalary ? `${(s.bonusPayments[s.bonusPayments.length - 1].amount / avgSalary).toFixed(2)}か月` : "-"}
                      </td>
                      <td className="px-2 py-1.5 text-xs">{pct(s.welfareRate)}</td>
                      <td className="px-2 py-1.5 font-mono text-xs">{yen(s.fixedItems.reduce((a, f) => a + f.amount, 0))}</td>
                      <td className={`px-2 py-1.5 font-mono text-xs ${total(s.operatingProfit, s.filled) < 0 ? "text-rose-600" : ""}`}>{yen(total(s.operatingProfit, s.filled))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500">
            固定費 = 販売管理費のうち、給料手当・賞与・法定福利費(職員の給与から計算する分)を除いた科目の月平均(役員報酬を含む)。
            法定福利費の率 = 法定福利費 ÷ (給料手当 + 賞与 + 役員報酬)。
          </p>

          <div className="space-y-1.5 rounded-lg bg-slate-50 p-3 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={opts.fixed} onChange={(e) => setOpts({ ...opts, fixed: e.target.checked })} />
              事業所の固定費を、試算表の月平均(科目ごと)に置き換える
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={opts.bonus} onChange={(e) => setOpts({ ...opts, bonus: e.target.checked })} />
              賞与の総額(1回あたり)を、前回の支給額にする
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={opts.welfare} disabled={welfareRate === null} onChange={(e) => setOpts({ ...opts, welfare: e.target.checked })} />
              法定福利費などの率を {pct(welfareRate)} にする{overall ? `(${overall.section.name}の数字)` : ""}
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={buttonClass.primary} disabled={mapped.length === 0} onClick={apply}>
              利益ラインの表に入れる
            </button>
            <button type="button" className={buttonClass.secondary} disabled={mapped.length === 0} onClick={importFinance}>
              経営数値(月次)にも取り込む
            </button>
            <button type="button" className={buttonClass.ghost} onClick={() => setTb(null)}>
              やめる
            </button>
            {mapped.length === 0 && <span className="text-xs text-amber-700">取り込む事業所を選んでください。</span>}
          </div>
        </div>
      )}
      {message && <p className={`mt-3 rounded-lg px-3 py-2 text-sm ${message.startsWith("⚠") ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"}`}>{message}</p>}
    </Card>
  );
}
