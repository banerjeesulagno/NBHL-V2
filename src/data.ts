export interface Plan {
  dailyDeposit: number;
  periodDays: number;
  totalDeposit: number;
  maturityAmount: number;
}

export const SAVINGS_PLANS: Plan[] = [
  { dailyDeposit: 25, periodDays: 365, totalDeposit: 9125, maturityAmount: 10000 },
  { dailyDeposit: 50, periodDays: 365, totalDeposit: 18250, maturityAmount: 20000 },
  { dailyDeposit: 75, periodDays: 365, totalDeposit: 27375, maturityAmount: 30000 },
  { dailyDeposit: 100, periodDays: 365, totalDeposit: 36500, maturityAmount: 40000 },
  { dailyDeposit: 200, periodDays: 365, totalDeposit: 73000, maturityAmount: 80000 },
];
