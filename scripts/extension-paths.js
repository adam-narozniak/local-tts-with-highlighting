const path = require("node:path");
const { name } = require("../package.json");

// Both builds replace their output directories. Keep each inside dist, even
// when contributors build from a differently named checkout or source archive.
if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name) || name === "release") {
  throw new Error("Expected an unscoped extension directory name in package.json");
}

const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");
const developmentDir = path.join(dist, name);
module.exports = {
  developmentDir,
  releaseDir: path.join(dist, "release", name),
  releaseZipPath: version => path.join(dist, `${name}-${version}.zip`)
};

// Worktree sync needs the same relative path in both checkouts.
if (require.main === module) console.log(path.relative(root, developmentDir));
