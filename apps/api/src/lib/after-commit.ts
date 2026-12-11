/**
 * Side effects (queue jobs, notifications) that must only happen AFTER the database transaction
 * commits, and must never undo it if they fail (§17: a failed email cannot undo a valid payment).
 * Anything an effect would have done is also recoverable by the sweep/reconcile jobs.
 */
export class AfterCommit {
  private readonly effects: (() => Promise<void>)[] = [];

  add(effect: () => Promise<void>): void {
    this.effects.push(effect);
  }

  async run(logger: { error(obj: Record<string, unknown>, msg: string): void }): Promise<void> {
    for (const effect of this.effects.splice(0)) {
      try {
        await effect();
      } catch (error: unknown) {
        logger.error({ err: error }, 'after-commit effect failed');
      }
    }
  }
}
