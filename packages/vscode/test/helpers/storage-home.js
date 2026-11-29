// The extension keeps its cache and per-user files under ~/.yamori (YAMORI_HOME).
// A test's fake global storage folder doubles as that home, so each test still sees
// only its own cache, at <storage>/cache as before. Returns the folder unchanged.
module.exports = function storageHome(dir) {
  process.env.YAMORI_HOME = dir;
  return dir;
};
