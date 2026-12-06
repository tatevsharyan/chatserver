-- Step 11: unread counts start now. Existing memberships count as read up to
-- the newest message, so nobody gets "99+" of old history after the upgrade.
UPDATE "chat_members" AS cm
SET "last_read_message_id" = (SELECT max(m."id") FROM "messages" m WHERE m."chat_id" = cm."chat_id")
WHERE cm."last_read_message_id" IS NULL;
