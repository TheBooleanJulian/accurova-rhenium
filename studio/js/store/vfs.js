// OPFS virtual file system for browser projects. Layout mirrors studio.py's projects/<name>/:
//   rhenium/projects/<name>/preset.json, meta.json, notes.md, src/..., work/..., exports/...
// Media bytes are never copied here: they are referenced by file handles (see handles.js).

const ROOT_DIR = 'rhenium';
const PROJECTS_DIR = 'projects';
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export function validProjectName(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

// Safe project-relative path (no absolute paths, no '..' segments).
export function safeRelPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.startsWith('/')) throw new Error('Bad path');
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '.' || p === '..' || p.includes(':'))) throw new Error('Bad path');
  return parts.join('/');
}

// Suggest a valid project name from a human title, and make it unique among existing names.
export function suggestProjectName(title, existing = []) {
  let base = String(title || 'project').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '').replace(/--+/g, '-').slice(0, 60) || 'project';
  if (!/^[A-Za-z0-9]/.test(base)) base = 'p-' + base;
  if (!validProjectName(base)) base = 'project';
  const taken = new Set((existing || []).map(n => String(n).toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 10000; i++) {
    const suffix = '-' + i;
    const cand = base.slice(0, 80 - suffix.length) + suffix;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  throw new Error('Could not pick a free project name');
}

async function getDir(parent, name, create = false) {
  return parent.getDirectoryHandle(name, { create });
}

async function getFileHandle(parent, rel, create = false) {
  const parts = safeRelPath(rel).split('/');
  let dir = parent;
  for (const part of parts.slice(0, -1)) dir = await getDir(dir, part, create);
  return dir.getFileHandle(parts[parts.length - 1], { create });
}

export class Vfs {
  constructor(root) {
    this.root = root;                       // FileSystemDirectoryHandle for rhenium/
  }

  static async open(storage = globalThis.navigator?.storage) {
    if (!storage || typeof storage.getDirectory !== 'function') throw new Error('On-device storage (OPFS) is not available in this browser');
    const base = await storage.getDirectory();
    const root = await base.getDirectoryHandle(ROOT_DIR, { create: true });
    await root.getDirectoryHandle(PROJECTS_DIR, { create: true });
    return new Vfs(root);
  }

  async projectsDir() { return this.root.getDirectoryHandle(PROJECTS_DIR, { create: true }); }

  async projectDir(name) {
    if (!validProjectName(name)) throw new Error('Invalid project name');
    return (await this.projectsDir()).getDirectoryHandle(name);
  }

  async createProjectDir(name) {
    if (!validProjectName(name)) throw new Error('Invalid project name');
    return (await this.projectsDir()).getDirectoryHandle(name, { create: true });
  }

  async existsProject(name) {
    try { await this.projectDir(name); return true; } catch { return false; }
  }

  async writeText(name, rel, text) {
    const dir = await this.projectDir(name);
    const fh = await getFileHandle(dir, rel, true);
    const w = await fh.createWritable();
    await w.write(String(text));
    await w.close();
  }

  async readText(name, rel) {
    const dir = await this.projectDir(name);
    const fh = await getFileHandle(dir, rel, false);
    return await (await fh.getFile()).text();
  }

  async readFile(name, rel) {
    const dir = await this.projectDir(name);
    const fh = await getFileHandle(dir, rel, false);
    return await fh.getFile();
  }

  async writeBytes(name, rel, bytes) {
    const dir = await this.projectDir(name);
    const fh = await getFileHandle(dir, rel, true);
    const w = await fh.createWritable();
    await w.write(bytes);
    await w.close();
  }

  async existsFile(name, rel) {
    try { await this.readText(name, rel); return true; } catch { return false; }
  }

  async writeJson(name, rel, value) {
    await this.writeText(name, rel, JSON.stringify(value, null, 2) + '\n');
  }

  async readJson(name, rel) {
    return JSON.parse(await this.readText(name, rel));
  }

  async listProjectNames() {
    const dir = await this.projectsDir();
    const names = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'directory' && validProjectName(name)) names.push(name);
    }
    return names.sort((a, b) => a.localeCompare(b));
  }

  async deleteProject(name) {
    const dir = await this.projectsDir();
    await dir.removeEntry(name, { recursive: true });
  }

  async listFiles(name, relDir = '', out = []) {
    const dir = await this.projectDir(name);
    let cur = dir;
    if (relDir) {
      for (const part of relDir.split('/').filter(Boolean)) cur = await cur.getDirectoryHandle(part);
    }
    for await (const [fname, handle] of cur.entries()) {
      const path = relDir ? `${relDir}/${fname}` : fname;
      if (handle.kind === 'file') out.push(path);
      else await this.listFiles(name, path, out);
    }
    return out;
  }
}

// Same core as studio.py's kind_of(): interview/presentation when the preset says so, else a reel-style project.
export function kindOfPreset(preset) {
  const f = preset && preset.format;
  return f === 'interview' || f === 'presentation' ? f : 'reel';
}
