-- A Shared Plan alert is either routine (silent, one summary per plan) or
-- personal: somebody made this recipient a buyer, or removed an item that
-- this recipient asked for. The fanout decides it per recipient. Deliveries
-- that exist before this migration stay routine.
ALTER TABLE shared_plan_notification_deliveries
  ADD COLUMN personal INTEGER NOT NULL DEFAULT 0
  CHECK (personal IN (0, 1));

-- A delivery is sent together with the other open deliveries of its device.
CREATE INDEX shared_plan_notification_deliveries_device_open
  ON shared_plan_notification_deliveries (device_id, status, id);
