/** What the Expenses page works with: the shape the API sends, and the words used for each category. */
import { addDays, fmt, monday, monthFirst } from '../sales-report/periods';

export type ExpenseCategory = 'WAGES' | 'RIDER' | 'INTERNET' | 'AIRTIME' | 'WELFARE_WEEKLY' | 'WELFARE_IRREGULAR' | 'OTHER';

/** `full` is what the form offers; `short` fits a tile or a table heading. */
export const CATEGORIES: Array<{ value: ExpenseCategory; full: string; short: string }> = [
  { value: 'WAGES', full: 'Shop attendants’ weekly wages', short: 'Wages' },
  { value: 'RIDER', full: 'Rider: orders and stock delivery', short: 'Riders' },
  { value: 'INTERNET', full: 'Internet', short: 'Internet' },
  { value: 'AIRTIME', full: 'Airtime and bundles', short: 'Airtime' },
  { value: 'WELFARE_WEEKLY', full: 'Welfare group: weekly contribution', short: 'Welfare (weekly)' },
  { value: 'WELFARE_IRREGULAR', full: 'Welfare: irregular contribution', short: 'Welfare (irregular)' },
  { value: 'OTHER', full: 'Other', short: 'Other' },
];
export const fullLabel = (value: ExpenseCategory) => CATEGORIES.find((c) => c.value === value)?.full ?? value;

export type Expense = {
  id: string; spentOn: string; category: ExpenseCategory; amountKes: number; note: string | null;
  bankAccountId: string | null; pettyCashBoxId: string | null; paidFrom: string | null;
  storeId: string | null; storeName: string | null; entryNumber: string | null;
  createdBy: string; enteredBy: string; createdAt: string;
};

export type ExpenseOptions = {
  bankAccounts: Array<{ id: string; name: string; isDefault: boolean }>;
  pettyCashBoxes: Array<{ id: string; name: string; storeId: string | null }>;
  stores: Array<{ id: string; name: string }>;
};

/** One list offers both bank accounts and petty cash boxes, so each choice says which it is: `bank:<id>` or `box:<id>`. */
export const paidFromKey = (row: Pick<Expense, 'bankAccountId' | 'pettyCashBoxId'>) =>
  row.pettyCashBoxId ? `box:${row.pettyCashBoxId}` : row.bankAccountId ? `bank:${row.bankAccountId}` : '';
export const paidFromFields = (key: string) => ({
  bankAccountId: key.startsWith('bank:') ? key.slice(5) : null,
  pettyCashBoxId: key.startsWith('box:') ? key.slice(4) : null,
});
export type ExpenseWeek = { start: string; from: string; to: string; total: number; byCategory: Record<ExpenseCategory, number> };
export type ExpenseSummary = {
  today: string; from: string; to: string; total: number; count: number;
  byCategory: Record<ExpenseCategory, number>; weeks: ExpenseWeek[];
};

export type Period = 'WEEKS_8' | 'THIS_WEEK' | 'LAST_WEEK' | 'THIS_MONTH' | 'THIS_YEAR' | 'CUSTOM';
export const PERIODS: Array<{ value: Period; label: string }> = [
  { value: 'WEEKS_8', label: 'Last 8 weeks' },
  { value: 'THIS_WEEK', label: 'This week' },
  { value: 'LAST_WEEK', label: 'Last week' },
  { value: 'THIS_MONTH', label: 'This month' },
  { value: 'THIS_YEAR', label: 'This year' },
  { value: 'CUSTOM', label: 'Choose dates' },
];

export function rangeOf(period: Period, today: string, customFrom: string, customTo: string): { from: string; to: string } {
  const week = monday(today);
  if (period === 'THIS_WEEK') return { from: week, to: today };
  if (period === 'LAST_WEEK') return { from: addDays(week, -7), to: addDays(week, -1) };
  if (period === 'THIS_MONTH') return { from: monthFirst(today), to: today };
  if (period === 'THIS_YEAR') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  if (period === 'CUSTOM' && customFrom && customTo) return customFrom <= customTo ? { from: customFrom, to: customTo } : { from: customTo, to: customFrom };
  return { from: addDays(week, -49), to: today };
}

const dayMonth = (key: string) => fmt(key, { day: 'numeric', month: 'short' });
export const weekLabel = (w: { from: string; to: string }) => (w.from === w.to ? dayMonth(w.from) : `${dayMonth(w.from)} – ${dayMonth(w.to)}`);
export const dayLabel = (key: string) => fmt(key, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
