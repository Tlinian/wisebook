import { z } from 'zod';

export const MAX_CENTS = 1_000_000_000;
export const centsSchema = z.number().int().min(0).max(MAX_CENTS);
export const monthSchema = z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/);
export const dateSchema = z.string().regex(/^(20\d{2}|2100)-\d{2}-\d{2}$/).refine(value => {
  const d = new Date(`${value}T12:00:00+08:00`);
  return Number.isFinite(d.getTime()) && chinaDate(d) === value;
}, '日期无效');
export const idSchema = z.string().regex(/^[1-9]\d{0,18}$/);
export const transactionSchema = z.object({
  type: z.enum(['expense', 'income']),
  amountCents: centsSchema.min(1),
  date: dateSchema,
  accountId: idSchema,
  categoryId: idSchema,
  note: z.string().trim().max(255).default(''),
}).strict();
export type TransactionInput = z.infer<typeof transactionSchema>;
export type Transaction = TransactionInput & { id: string };
export type Account = { id: string; name: string; currency: string; hidden?: boolean; subAccounts?: Account[] };
export type Category = { id: string; name: string; type: number; hidden?: boolean; subCategories?: Category[] };
export type Catalog = { accounts: Account[]; categories: Category[] };

export function chinaDate(date = new Date()): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
export function toUnix(date: string): number {
  return Math.floor(new Date(`${date}T12:00:00+08:00`).getTime() / 1000);
}
export function flattenAccounts(accounts: Account[], includeHidden = false): Account[] {
  return accounts.flatMap(a => a.hidden && !includeHidden ? [] : a.subAccounts?.length
    ? flattenAccounts(a.subAccounts, includeHidden) : a.currency === 'CNY' ? [a] : []);
}
export function flattenCategories(categories: Category[], includeHidden = false): Category[] {
  return categories.flatMap(c => c.hidden && !includeHidden ? [] : c.subCategories?.length
    ? flattenCategories(c.subCategories, includeHidden) : [c]);
}
export function summarize(items: Transaction[], month: string, budgetCents: number | null, now = new Date()) {
  const today = chinaDate(now);
  const rows = items.filter(t => t.date.startsWith(`${month}-`));
  const expenseCents = rows.filter(t => t.type === 'expense').reduce((s, t) => s + t.amountCents, 0);
  const incomeCents = rows.filter(t => t.type === 'income').reduce((s, t) => s + t.amountCents, 0);
  const todayExpenseCents = rows.filter(t => t.type === 'expense' && t.date === today)
    .reduce((s, t) => s + t.amountCents, 0);
  const remainingCents = budgetCents === null ? null : budgetCents - expenseCents;
  const [year, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const remainingDays = month === today.slice(0, 7) ? days - Number(today.slice(8)) + 1 : null;
  return { month, currency: 'CNY', expenseCents, incomeCents, todayExpenseCents,
    budgetCents, remainingCents, remainingDays,
    dailyAvailableCents: remainingCents === null || remainingDays === null
      ? null : Math.max(0, Math.floor(remainingCents / remainingDays)) };
}
