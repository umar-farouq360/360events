-- Append-only guard: financial history and policies are never edited or deleted (business rules §15.3).
-- Corrections are new rows (reversals/adjustments). TRUNCATE is deliberately not blocked so the
-- test database can be reset; production roles should not be granted TRUNCATE.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on "%" is not allowed: this table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER fee_configs_append_only BEFORE UPDATE OR DELETE ON fee_configs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER settlement_configs_append_only BEFORE UPDATE OR DELETE ON settlement_configs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- Double-entry guard: at COMMIT, every journal group touched must have debits = credits.
-- Deferred so a journal can be inserted as several rows inside one transaction.
CREATE FUNCTION assert_journal_balanced() RETURNS trigger AS $$
DECLARE
  total_debit bigint;
  total_credit bigint;
BEGIN
  SELECT COALESCE(SUM(debit_kobo), 0), COALESCE(SUM(credit_kobo), 0)
    INTO total_debit, total_credit
    FROM ledger_entries
   WHERE journal_group_id = NEW.journal_group_id;
  IF total_debit <> total_credit THEN
    RAISE EXCEPTION 'Unbalanced journal %: debits % <> credits %',
      NEW.journal_group_id, total_debit, total_credit;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_journal_balanced();
