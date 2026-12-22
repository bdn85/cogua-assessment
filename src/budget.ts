/**
 * Process-wide daily spend cap. Requests are refused once today's spend
 * reaches the limit, so a bug, a retry storm or abuse can't run up a bill.
 *
 * In-memory is fine for one process; with several instances this moves to
 * Redis (INCRBYFLOAT on a per-day key) or the provider's own spend limit.
 */
export class DailyBudget {
  private day = today();
  private spent = 0;

  constructor(readonly limitUsd: number) {}

  private roll(): void {
    const d = today();
    if (d !== this.day) {
      this.day = d;
      this.spent = 0;
    }
  }

  canSpend(): boolean {
    this.roll();
    return this.spent < this.limitUsd;
  }

  add(usd: number): void {
    this.roll();
    this.spent += usd;
  }

  status() {
    this.roll();
    return { day: this.day, spentUsd: this.spent, limitUsd: this.limitUsd };
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}
