DELETE FROM speaker_turns
WHERE speaker ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)+$'
   OR speaker IN ('person', 'mic', 'videocam', 'keep', 'close', 'chat', 'devices', 'domain', 'visibility', 'info', 'lock', 'group', 'people', 'badge');
