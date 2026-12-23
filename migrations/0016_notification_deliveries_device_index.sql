-- A push device row is deleted when its APNs token moves to another account
-- or installation, and when a user goes over the retained-device limit.
-- notification_deliveries.device_id references push_devices(id) ON DELETE
-- CASCADE, and SQLite finds the dependent rows through an index that starts
-- with the foreign-key column. No such index existed, so each device delete
-- read the whole table. (shared_plan_notification_deliveries already has
-- shared_plan_notification_deliveries_device_open for the same purpose.)
--
-- Additive: no column, constraint or existing index changes.
CREATE INDEX notification_deliveries_device
  ON notification_deliveries (device_id);
