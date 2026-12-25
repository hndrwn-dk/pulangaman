/**
 * An installation id is chosen by the client, so it identifies a device only
 * together with the child that reported it.
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.dropConstraint('child_devices', 'child_devices_installation_id_key');
  pgm.addConstraint('child_devices', 'child_devices_child_installation_unique', {
    unique: ['child_id', 'installation_id'],
  });
};

/**
 * Fails when two children share an installation id; resolve those rows first.
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.down = (pgm) => {
  pgm.dropConstraint('child_devices', 'child_devices_child_installation_unique');
  pgm.addConstraint('child_devices', 'child_devices_installation_id_key', {
    unique: ['installation_id'],
  });
};
