-- A lifter's daily write budget (D-24, security audit lead 4) counts their operation receipts
-- in a rolling window on every write; this index keeps that count from scanning their history.
CREATE INDEX operation_receipt_recent ON operation_receipt (user_id, created_at);
