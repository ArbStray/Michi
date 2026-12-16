-- A Today item's work whose conversation never began (services/companion/itemWork.ts): the user's ✦
-- answers once the conversation exists and its session opens after (owner, 2026-12-11), so a session
-- that did not open says why on the item's row. The conversation itself was removed.
ALTER TABLE companion_item_work ADD COLUMN start_error TEXT;
