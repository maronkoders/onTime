const db = require('../config/db');

const BEHAVIORS = {
  STANDARD: 'standard',
  BARBER_VARIATIONS: 'barber_variations',
};

function slugify(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140) || 'service-provider';
}

function normalizeBehavior(behavior) {
  return behavior === BEHAVIORS.BARBER_VARIATIONS
    ? BEHAVIORS.BARBER_VARIATIONS
    : BEHAVIORS.STANDARD;
}

async function getAll({ includeInactive = true } = {}) {
  const result = await db.query(
    `SELECT * FROM service_provider_types
     ${includeInactive ? '' : 'WHERE is_active = TRUE'}
     ORDER BY is_active DESC, sort_order ASC, name ASC`
  );
  return result.rows;
}

async function getActive() {
  return getAll({ includeInactive: false });
}

async function findById(id) {
  const result = await db.query(
    'SELECT * FROM service_provider_types WHERE id = $1',
    [id]
  );
  return result.rows[0] || null;
}

async function findBySlug(slug) {
  const result = await db.query(
    'SELECT * FROM service_provider_types WHERE slug = $1',
    [String(slug || '').toLowerCase()]
  );
  return result.rows[0] || null;
}

async function create({ name, behavior = BEHAVIORS.STANDARD, isActive = true, sortOrder = 0 }) {
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 120) {
    throw new Error('Provider type name must be between 2 and 120 characters');
  }

  const result = await db.query(
    `INSERT INTO service_provider_types (name, slug, behavior, is_active, sort_order)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [cleanName, slugify(cleanName), normalizeBehavior(behavior), !!isActive, Number(sortOrder) || 0]
  );
  return result.rows[0];
}

async function update(id, { name, behavior, isActive, sortOrder }) {
  const updates = [];
  const values = [];
  let param = 1;

  if (name !== undefined) {
    const cleanName = String(name || '').trim();
    if (cleanName.length < 2 || cleanName.length > 120) {
      throw new Error('Provider type name must be between 2 and 120 characters');
    }
    updates.push(`name = $${param++}`);
    values.push(cleanName);
    updates.push(`slug = $${param++}`);
    values.push(slugify(cleanName));
  }
  if (behavior !== undefined) {
    updates.push(`behavior = $${param++}`);
    values.push(normalizeBehavior(behavior));
  }
  if (isActive !== undefined) {
    updates.push(`is_active = $${param++}`);
    values.push(!!isActive);
  }
  if (sortOrder !== undefined) {
    updates.push(`sort_order = $${param++}`);
    values.push(Number(sortOrder) || 0);
  }

  if (updates.length === 0) return findById(id);

  updates.push(`updated_at = NOW()`);
  values.push(id);
  const result = await db.query(
    `UPDATE service_provider_types SET ${updates.join(', ')} WHERE id = $${param} RETURNING *`,
    values
  );
  return result.rows[0] || null;
}

async function countTenantsUsing(id) {
  const result = await db.query(
    'SELECT COUNT(*)::int AS count FROM tenants WHERE service_provider_type_id = $1',
    [id]
  );
  return result.rows[0]?.count || 0;
}

async function remove(id) {
  const usage = await countTenantsUsing(id);
  if (usage > 0) {
    const err = new Error(`Cannot delete provider type: ${usage} salon(s) still use it.`);
    err.code = 'IN_USE';
    throw err;
  }
  const result = await db.query(
    'DELETE FROM service_provider_types WHERE id = $1 RETURNING *',
    [id]
  );
  return result.rows[0] || null;
}

module.exports = {
  BEHAVIORS,
  getAll,
  getActive,
  findById,
  findBySlug,
  create,
  update,
  remove,
  countTenantsUsing,
};
