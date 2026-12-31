DROP TABLE meeting_connector_wraps;

UPDATE device_tokens SET revoked_at = now()
 WHERE revoked_at IS NULL
   AND id IN (SELECT token_id FROM connector_keys WHERE token_id IS NOT NULL);

DELETE FROM connector_keys;

UPDATE connector_requests SET status = 'denied', connector_id = NULL WHERE status IN ('waiting', 'approved');

ALTER TABLE connector_keys DROP COLUMN public_key;

ALTER TABLE connector_requests DROP COLUMN sealed_secret;

ALTER TABLE connector_requests ADD CHECK (status <> 'approved' OR connector_id IS NOT NULL);
