/** The arithmetic of the Expenses page, kept apart from the database so it can be tested. Days are YYYY-MM-DD; weeks run Monday to Sunday. */
import { ExpenseCategory } from '@prisma/client';
import { shiftDateKey } from '../daily-report/daily-report.window';
import { weekStart } from '../sales-report/sales-report.metrics';

export type ExpenseFact = { day: string; category: ExpenseCategory; amount: number; count: number };
export type Totals = Record<ExpenseCategory, number>;
export type ExpenseWeek = { start: string; from: string; to: string; total: number; byCategory: Totals };

export const CATEGORIES = Object.values(ExpenseCategory);
const round2 = (n: number) => Math.round(n * 100) / 100;
const noTotals = () => Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Totals;

/** A day that exists on the calendar: 2026-02-30 does not. */
export const isRealDay = (key: string) => {
  const at = new Date(`${key}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === key;
};

/** Eight weeks: this one and the seven before it. */
export const defaultFrom = (today: string) => shiftDateKey(weekStart(today), -49);

/** Every week in the range is listed, newest first, so a week with nothing keyed in shows as a gap rather than disappearing. */
export function summarise(facts: ExpenseFact[], from: string, to: string) {
  const weeks = new Map<string, ExpenseWeek>();
  for (let start = weekStart(from); start <= to; start = shiftDateKey(start, 7)) {
    const end = shiftDateKey(start, 6);
    weeks.set(start, { start, from: start < from ? from : start, to: end > to ? to : end, total: 0, byCategory: noTotals() });
  }
  const byCategory = noTotals();
  let total = 0;
  let count = 0;
  for (const fact of facts) {
    const week = weeks.get(weekStart(fact.day));
    if (!week || fact.day < from || fact.day > to) continue;
    week.byCategory[fact.category] = round2(week.byCategory[fact.category] + fact.amount);
    week.total = round2(week.total + fact.amount);
    byCategory[fact.category] = round2(byCategory[fact.category] + fact.amount);
    total = round2(total + fact.amount);
    count += fact.count;
  }
  return { from, to, total, count, byCategory, weeks: [...weeks.values()].reverse() };
}
