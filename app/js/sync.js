import {
  addStats,
  emptyPending,
  isPendingEmpty,
  isStatsDeltaEmpty,
  mergeProgress,
  parseProgressJson,
  parseStatsJson,
} from './model.js';

export class SyncManager {
  constructor(store, backend, { debounceMs = 15000, onStatus } = {}) {
    this.store = store;
    this.backend = backend;
    this.debounceMs = debounceMs;
    this.onStatus = onStatus || (() => {});
    this._timer = null;
    this._inFlight = null;
    this.status = {
      state: 'ok',
      pendingCount: store.getPendingCount(),
      message: 'Synchronisiert',
    };
  }

  _emit(state, message) {
    this.status = {
      state,
      pendingCount: this.store.getPendingCount(),
      message,
    };
    this.onStatus(this.status);
  }

  schedule() {
    const count = this.store.getPendingCount();
    this._emit('pending', `${count} ${count === 1 ? 'Änderung' : 'Änderungen'} ausstehend`);
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this.sync().catch(() => {});
    }, this.debounceMs);
  }

  _buildCommitMessage(pending) {
    const writes = Object.keys(pending.fileWrites || {});
    const deletes = pending.fileDeletes || [];
    const deckWrite = writes.find((p) => p.startsWith('themen/') && p.endsWith('.json'));
    if (deckWrite) {
      return `Karten geändert: ${deckWrite.slice('themen/'.length)}`;
    }
    if (writes.length > 0 || deletes.length > 0) {
      return 'Ordner oder Dateien aktualisiert';
    }
    const reviews = pending.statsDelta?.totalReviews || 0;
    if (reviews > 0) {
      return `Lernstand: ${reviews} ${reviews === 1 ? 'Wiederholung' : 'Wiederholungen'}`;
    }
    return 'Lernstand aktualisiert';
  }

  async sync() {
    clearTimeout(this._timer);
    this._timer = null;

    if (this._inFlight) {
      return this._inFlight;
    }

    this._inFlight = this._runSync();
    try {
      return await this._inFlight;
    } finally {
      this._inFlight = null;
    }
  }

  async _runSync() {
    this._emit('syncing', 'Synchronisiere…');

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const remote = await this.backend.loadRemote(this.store.remote);

        if (!this.store.hasPendingChanges()) {
          this.store.applyRemote(remote);
          this._emit('ok', 'Synchronisiert');
          return { synced: true, committed: false };
        }

        const pending = this.store.pending;
        const writes = { ...(pending.fileWrites || {}) };
        const deletes = [...(pending.fileDeletes || [])];

        if (Object.keys(pending.progressDirty || {}).length > 0) {
          const remoteProg = parseProgressJson(remote.files['data/progress.json']);
          const mergedProg = mergeProgress(remoteProg, pending.progressDirty);
          writes['data/progress.json'] = JSON.stringify(mergedProg, null, 2);
        }

        if (!isStatsDeltaEmpty(pending.statsDelta)) {
          const remoteStats = parseStatsJson(remote.files['data/stats.json']);
          const mergedStats = addStats(remoteStats, pending.statsDelta);
          writes['data/stats.json'] = JSON.stringify(mergedStats, null, 2);
        }

        const message = this._buildCommitMessage(pending);
        const newCommitSha = await this.backend.commit(remote, { writes, deletes }, message);

        // Pending leeren und frischen Remote-Stand (inkl. neuem treeSha & blob SHAs) laden
        this.store.clearPending();
        let nextRemote;
        try {
          nextRemote = await this.backend.loadRemote();
        } catch {
          const updatedFiles = { ...(remote.files || {}), ...writes };
          for (const d of deletes) delete updatedFiles[d];
          nextRemote = {
            commitSha: newCommitSha,
            treeSha: null,
            paths: {},
            files: updatedFiles,
          };
        }

        this.store.applyRemote(nextRemote);
        if (isPendingEmpty(this.store.pending)) {
          this._emit('ok', 'Synchronisiert');
        } else {
          this.schedule();
        }
        return { synced: true, committed: true, commitSha: newCommitSha };
      } catch (err) {
        if ((err.status === 422 || err.status === 409) && attempt < 3) {
          continue;
        }
        if (err instanceof TypeError || err.name === 'TypeError') {
          this._emit('offline', 'Offline – Änderungen lokal gespeichert');
          return { synced: false, offline: true };
        }
        if (err.status === 401 || err.status === 403 || err.status === 404) {
          this._emit('error', err.message);
          return { synced: false, error: err.message };
        }
        this._emit('error', err.message || 'Sync fehlgeschlagen');
        return { synced: false, error: err.message };
      }
    }

    this._emit('error', 'Sync nach Konflikt fehlgeschlagen');
    return { synced: false, error: 'Sync nach Konflikt fehlgeschlagen' };
  }
}
