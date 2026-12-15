// TaleVault Server: the few fs-extra calls the copied scanner code makes, on node:fs/promises.
const fs = require('fs/promises')
module.exports = {
  readFile: (p, ...a) => fs.readFile(p, ...a),
  writeFile: (p, ...a) => fs.writeFile(p, ...a),
  readdir: (p, ...a) => fs.readdir(p, ...a),
  stat: (p, ...a) => fs.stat(p, ...a),
  pathExists: (p) => fs.access(p).then(() => true, () => false),
  ensureDir: (p) => fs.mkdir(p, { recursive: true }),
  remove: (p) => fs.rm(p, { recursive: true, force: true }),
  move: async (from, to, o = {}) => {
    if (!o.overwrite && (await fs.access(to).then(() => true, () => false))) throw new Error('dest already exists.')
    try {
      await fs.rename(from, to)
    } catch (err) {
      if (err.code !== 'EXDEV') throw err
      await fs.copyFile(from, to)
      await fs.rm(from, { force: true })
    }
  }
}
