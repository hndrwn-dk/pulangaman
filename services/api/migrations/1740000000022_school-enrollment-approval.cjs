/**
 * A roster entry counts only after the child's parent approves it, and a child
 * has at most one approved school. The current school of every enrolled child
 * stays approved; entries for any other school wait for the parent.
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.up = (pgm) => {
  pgm.addColumns('school_roster', {
    status: {
      type: 'text',
      notNull: true,
      default: 'pending',
      check: "status IN ('pending', 'approved', 'declined')",
    },
    requested_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    decided_at: { type: 'timestamptz' },
  });
  pgm.sql(`
    INSERT INTO school_roster (school_id, child_id, grade)
    SELECT school_id, user_id, grade FROM child_profiles WHERE school_id IS NOT NULL
    ON CONFLICT (school_id, child_id) DO NOTHING
  `);
  pgm.sql(`
    UPDATE school_roster sr
    SET status = 'approved', decided_at = now()
    FROM child_profiles cp
    WHERE cp.user_id = sr.child_id AND cp.school_id = sr.school_id
  `);
  pgm.createIndex('school_roster', 'child_id', {
    name: 'school_roster_one_approved',
    unique: true,
    where: "status = 'approved'",
  });
};

/**
 * Entries without an approval are removed, because the old code would treat
 * them as enrolled.
 * @type {import('node-pg-migrate').MigrationBuilder}
 */
exports.down = (pgm) => {
  pgm.sql(`DELETE FROM school_roster WHERE status <> 'approved'`);
  pgm.dropIndex('school_roster', 'child_id', { name: 'school_roster_one_approved' });
  pgm.dropColumns('school_roster', ['status', 'requested_at', 'decided_at']);
};
