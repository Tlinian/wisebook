import { chinaDate, summarize } from './domain.ts';
import type { Category, Transaction } from './domain.ts';

export function monthlyReport(items: Transaction[], categories: Category[], month: string, budgetCents: number | null, now = new Date()) {
  const rows = items.filter(t => t.date.startsWith(month + '-'));
  const expenses = rows.filter(t => t.type === 'expense');
  const summary = summarize(rows, month, budgetCents, now);
  const names = new Map(categories.map(c => [c.id, c.name]));
  const amounts = new Map<string, number>();
  for (const t of expenses) amounts.set(t.categoryId, (amounts.get(t.categoryId) || 0) + t.amountCents);
  const ranked = [...amounts].map(([id, amountCents]) => ({ id, name: names.get(id) || '未分类', amountCents }))
    .sort((a, b) => b.amountCents - a.amountCents || a.id.localeCompare(b.id));
  const groups = ranked.slice(0, 5);
  if (ranked.length > 5) groups.push({ id: 'other', name: '其他分类', amountCents: ranked.slice(5).reduce((sum, c) => sum + c.amountCents, 0) });
  // Allocate whole percentage points so displayed shares add to exactly 100%.
  const shares = groups.map((c, index) => ({ ...c, index,
    percent: Math.floor(c.amountCents * 100 / summary.expenseCents),
    remainder: c.amountCents * 100 % summary.expenseCents }));
  let left = 100 - shares.reduce((sum, c) => sum + c.percent, 0);
  for (const c of [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (left-- > 0) c.percent++;
  }
  const today = chinaDate(now);
  const [year, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const endDay = month === today.slice(0, 7) ? Number(today.slice(8)) : lastDay;
  const daily = [];
  for (let d = Math.max(1, endDay - 6); d <= endDay; d++) {
    const date = month + '-' + String(d).padStart(2, '0');
    daily.push({ date, amountCents: expenses.filter(t => t.date === date).reduce((sum, t) => sum + t.amountCents, 0) });
  }
  const max = [...expenses].sort((a, b) => b.amountCents - a.amountCents || b.date.localeCompare(a.date) || a.id.localeCompare(b.id))[0];
  return { ...summary, netCents: summary.incomeCents - summary.expenseCents,
    transactionCount: rows.length, expenseCount: expenses.length, incomeCount: rows.length - expenses.length,
    budgetUsedPercent: budgetCents !== null && budgetCents > 0 ? Math.floor(summary.expenseCents * 100 / budgetCents) : null,
    categories: shares.map(({ id, name, amountCents, percent }) => ({ id, name, amountCents, percent })),
    daily, topCategory: ranked[0] ? { name: ranked[0].name, amountCents: ranked[0].amountCents } : null,
    largestExpense: max ? { amountCents: max.amountCents, date: max.date, categoryName: names.get(max.categoryId) || '未分类' } : null
  };
}
