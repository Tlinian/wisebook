import { z } from 'zod';
import { centsSchema, chinaDate, dateSchema } from './domain.ts';
import type { Catalog } from './domain.ts';
import { AppError } from './errors.ts';

const recognizedRow = z.object({
  type: z.number().int(), time: z.number().int().safe().optional(),
  categoryId: z.string().optional(), sourceAccountId: z.string().optional(),
  sourceAmount: centsSchema.min(1).optional(), comment: z.string().max(255).optional()
});

export function recognitionDraft(raw: unknown, catalog: Catalog, now = new Date()) {
  const parsed = recognizedRow.safeParse(raw);
  if (!parsed.success) throw new AppError(502, 'AI_RESULT_INVALID', '识别结果不完整或金额异常，请重试或手工录入');
  const row = parsed.data;
  if (row.type !== 2 && row.type !== 3) throw new AppError(422, 'UNSUPPORTED_DRAFT', '当前只支持单笔收入或支出，请手工录入这笔记录');
  const type = row.type === 3 ? 'expense' : 'income';
  const account = catalog.accounts.find(a => a.id === row.sourceAccountId && a.currency === 'CNY' && !a.hidden);
  const category = catalog.categories.find(c => c.id === row.categoryId && !c.hidden && c.type === (type === 'expense' ? 2 : 1));
  const warnings: string[] = [];
  if (row.sourceAmount === undefined) warnings.push('未识别金额，请补充');
  if (!account) warnings.push('未匹配到可用人民币账户，请选择');
  if (!category) warnings.push('未匹配到对应的收支分类，请选择');
  let date = chinaDate(now);
  const recognizedDate = row.time && row.time > 0 && row.time < 4133980800 ? chinaDate(new Date(row.time * 1000)) : '';
  if (dateSchema.safeParse(recognizedDate).success) date = recognizedDate;
  else warnings.push('日期未识别，已使用今天，请核对');
  return {
    draft: { type, amountCents: row.sourceAmount ?? null, date, accountId: account?.id ?? '',
      categoryId: category?.id ?? '', note: row.comment ?? '' },
    warnings, needsConfirmation: true
  };
}
