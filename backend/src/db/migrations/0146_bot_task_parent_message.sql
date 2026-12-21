-- The message a task was dispatched from: {"nodeId","messageId"} of the reply
-- whose open_task or handoff call opened it, so the task's source line opens
-- the dispatching conversation at that message. Null for tasks no reply
-- dispatched and for tasks opened before this column.
ALTER TABLE bot_tasks ADD COLUMN parent_message TEXT CHECK (parent_message IS NULL OR json_valid(parent_message));
