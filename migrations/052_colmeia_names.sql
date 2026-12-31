ALTER TABLE enxame_deliveries RENAME TO colmeia_deliveries;
CREATE VIEW enxame_deliveries AS SELECT * FROM colmeia_deliveries;

ALTER TABLE enxame_audio_requests RENAME TO colmeia_audio_requests;
CREATE VIEW enxame_audio_requests AS SELECT * FROM colmeia_audio_requests;

ALTER TABLE enxame_resend_runs RENAME TO colmeia_resend_runs;
CREATE VIEW enxame_resend_runs AS SELECT * FROM colmeia_resend_runs;

ALTER TABLE enxame_audio_parts RENAME TO colmeia_audio_parts;
CREATE VIEW enxame_audio_parts AS SELECT * FROM colmeia_audio_parts;

ALTER TABLE enxame_audio_files RENAME TO colmeia_audio_files;
CREATE VIEW enxame_audio_files AS SELECT * FROM colmeia_audio_files;

ALTER INDEX enxame_deliveries_retry RENAME TO colmeia_deliveries_retry;
ALTER INDEX enxame_deliveries_queued RENAME TO colmeia_deliveries_queued;
ALTER INDEX enxame_audio_requests_open RENAME TO colmeia_audio_requests_open;
ALTER INDEX enxame_audio_parts_received RENAME TO colmeia_audio_parts_received;
ALTER INDEX enxame_audio_files_received RENAME TO colmeia_audio_files_received;
