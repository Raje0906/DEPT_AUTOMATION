/**
 * Password hashing wrapper preferring native C++ `bcrypt` (libuv thread pool)
 * with graceful fallback to pure-JS `bcryptjs`.
 */
const passwordHash = (() => {
  try {
    return require('bcrypt');
  } catch {
    return require('bcryptjs');
  }
})();

module.exports = passwordHash;
