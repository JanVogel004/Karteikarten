import { SEED_FILES } from '../seed.js';

function fakeSha(text) {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${s.length}-${(h >>> 0).toString(16)}`;
}

export class LocalBackend {
  constructor(storage = globalThis.localStorage, storageKey = 'kk:localrepo') {
    this.storage = storage || null;
    this.storageKey = storageKey;
    this._memState = null;
  }

  _readRepo() {
    if (this.storage) {
      try {
        const raw = this.storage.getItem(this.storageKey);
        if (raw) return JSON.parse(raw);
      } catch {
        // Fallback auf Memory
      }
    }
    if (this._memState) return this._memState;

    const initial = {
      commitCounter: 1,
      files: { ...SEED_FILES },
    };
    this._writeRepo(initial);
    return initial;
  }

  _writeRepo(repoState) {
    this._memState = repoState;
    if (this.storage) {
      try {
        this.storage.setItem(this.storageKey, JSON.stringify(repoState));
      } catch {
        // ignorieren
      }
    }
  }

  async testConnection() {
    return { private: true, fullName: 'Nur dieses Gerät' };
  }

  async loadRemote() {
    const repo = this._readRepo();
    const paths = {};
    for (const [p, content] of Object.entries(repo.files || {})) {
      paths[p] = fakeSha(content);
    }
    return {
      commitSha: `local-${repo.commitCounter}`,
      treeSha: `tree-${repo.commitCounter}`,
      paths,
      files: { ...(repo.files || {}) },
    };
  }

  async commit(_remote, changes) {
    const repo = this._readRepo();
    const files = { ...(repo.files || {}) };
    for (const [p, content] of Object.entries(changes.writes || {})) {
      files[p] = String(content);
    }
    for (const p of changes.deletes || []) {
      delete files[p];
    }
    const nextCounter = (repo.commitCounter || 0) + 1;
    this._writeRepo({ commitCounter: nextCounter, files });
    return `local-${nextCounter}`;
  }
}
