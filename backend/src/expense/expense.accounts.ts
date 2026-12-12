import { ExpenseCategory } from '@prisma/client';

/**
 * Where each kind of expense lands in the chart of accounts, and so which line of the profit and loss it shows on. All of them sit under
 * 5400 Shop Operating Costs. The two welfare categories share one account; the entry's memo says which it was.
 */
export const EXPENSE_ACCOUNT_CODES: Record<ExpenseCategory, string> = {
  WAGES: '5410',
  RIDER: '5440',
  INTERNET: '5450',
  AIRTIME: '5460',
  WELFARE_WEEKLY: '5470',
  WELFARE_IRREGULAR: '5470',
  OTHER: '5430',
};

/** How the ledger and the petty cash book describe it. */
export const EXPENSE_LABELS: Record<ExpenseCategory, string> = {
  WAGES: 'Shop attendants’ weekly wages',
  RIDER: 'Rider: orders and stock delivery',
  INTERNET: 'Internet',
  AIRTIME: 'Airtime and bundles',
  WELFARE_WEEKLY: 'Welfare group: weekly contribution',
  WELFARE_IRREGULAR: 'Welfare: irregular contribution',
  OTHER: 'Other expense',
};
