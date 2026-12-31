/**
 * An alert is stored even when the phone has no position.
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.alterColumn('panic_alerts', 'triggered_location', { notNull: false });
};

/**
 * Alerts without a position get the placeholder that older versions stored.
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.down = (pgm) => {
  pgm.sql(`
    UPDATE panic_alerts
    SET triggered_location = ST_SetSRID(ST_MakePoint(106.8, -6.2), 4326)::geography
    WHERE triggered_location IS NULL
  `);
  pgm.alterColumn('panic_alerts', 'triggered_location', { notNull: true });
};
