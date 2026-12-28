const superAdminModel = require('../models/superAdmin');
const logger = require('../utils/logger');

// Middleware to check if user is authenticated as super admin
function requireSuperAdmin(req, res, next) {
  if (req.session && req.session.isSuperAdmin) {
    return next();
  }
  // Not authenticated, redirect to login
  return res.redirect('/admin/login');
}

// Function to check credentials (email or username + password) against database
// Returns the admin record on success, or null on failure (truthy/falsy compatible)
async function authenticateSuperAdmin(identifier, password) {
  try {
    const admin = typeof superAdminModel.findByIdentifier === 'function'
      ? await superAdminModel.findByIdentifier(identifier)
      : await superAdminModel.findByUsername(identifier);
    if (!admin) {
      return null;
    }

    const ok = await superAdminModel.verifyPassword(admin, password);
    return ok ? admin : null;
  } catch (err) {
    logger.error(`Authentication error: ${err.message}`);
    return null;
  }
}

module.exports = {
  requireSuperAdmin,
  authenticateSuperAdmin,
};
