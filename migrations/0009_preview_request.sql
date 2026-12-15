-- What a generated draft was asked for (D-42), so Lifters Ledger can draft another version of it
-- from the same answers instead of from what a card or an assistant remembers. JSON as the tool
-- took it: { generate, edit_active }. Null for the lifter's own plan, which has no other version,
-- and for drafts made before this column.
ALTER TABLE program_preview ADD COLUMN request_json TEXT;
