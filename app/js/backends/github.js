function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || '').replace(/\s/g, '');
  if (!clean) return '';
  const binary = atob(clean);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const runWorker = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

export class GitHubBackend {
  constructor({ token, owner, repo, branch = 'main', fetchImpl = globalThis.fetch.bind(globalThis) }) {
    this.token = String(token || '').trim();
    this.owner = String(owner || '').trim();
    this.repo = String(repo || '').trim();
    this.branch = String(branch || 'main').trim() || 'main';
    this.fetchImpl = fetchImpl;
    this.baseUrl = `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  async _request(subPath, options = {}) {
    const url = subPath.startsWith('http') ? subPath : `${this.baseUrl}${subPath}`;
    const res = await this.fetchImpl(url, {
      ...options,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });

    if (!res.ok) {
      let apiMsg = '';
      try {
        const body = await res.json();
        apiMsg = body?.message || '';
      } catch {
        // ignorieren
      }
      let msg = apiMsg || `GitHub API Fehler (${res.status})`;
      if (res.status === 401) {
        msg = 'Token ungültig oder abgelaufen';
      } else if (res.status === 404 && (subPath === '' || subPath === '/')) {
        msg = 'Repo nicht gefunden oder Token hat keinen Zugriff';
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }

    if (res.status === 204) return null;
    return res.json();
  }

  async testConnection() {
    const data = await this._request('');
    return {
      private: Boolean(data.private),
      fullName: data.full_name || `${this.owner}/${this.repo}`,
    };
  }

  async loadRemote(prevRemote = { commitSha: null, treeSha: null, paths: {}, files: {} }) {
    let ref;
    try {
      ref = await this._request(`/git/ref/heads/${encodeURIComponent(this.branch)}`);
    } catch (err) {
      if (err.status === 404 || err.status === 409) {
        return { commitSha: null, treeSha: null, paths: {}, files: {} };
      }
      throw err;
    }

    const commitSha = ref.object.sha;
    if (prevRemote?.commitSha && prevRemote.commitSha === commitSha) {
      return prevRemote;
    }

    const commit = await this._request(`/git/commits/${commitSha}`);
    const treeSha = commit.tree.sha;
    const treeData = await this._request(`/git/trees/${treeSha}?recursive=1`);

    const relevantBlobs = (treeData.tree || []).filter(
      (entry) =>
        entry.type === 'blob' &&
        (entry.path.startsWith('themen/') ||
          entry.path === 'data/progress.json' ||
          entry.path === 'data/stats.json' ||
          entry.path === 'data/settings.json')
    );

    const paths = {};
    const files = {};
    const toFetch = [];

    for (const blob of relevantBlobs) {
      paths[blob.path] = blob.sha;
      if (
        prevRemote?.paths?.[blob.path] === blob.sha &&
        Object.prototype.hasOwnProperty.call(prevRemote.files || {}, blob.path)
      ) {
        files[blob.path] = prevRemote.files[blob.path];
      } else {
        toFetch.push(blob);
      }
    }

    await runWithConcurrency(toFetch, 6, async (blob) => {
      const data = await this._request(`/git/blobs/${blob.sha}`);
      files[blob.path] = data.encoding === 'base64' ? decodeBase64Utf8(data.content) : String(data.content || '');
    });

    return { commitSha, treeSha, paths, files };
  }

  async commit(remote, changes, message) {
    let activeRemote = remote;
    if (!activeRemote?.commitSha) {
      await this._request('/contents/README.md', {
        method: 'PUT',
        body: JSON.stringify({
          message: 'Initialisierung',
          content: encodeBase64Utf8('# Karteikarten — Private Daten\n'),
          branch: this.branch,
        }),
      });
      activeRemote = await this.loadRemote();
    }

    const treeEntries = [];
    for (const [p, content] of Object.entries(changes.writes || {})) {
      treeEntries.push({
        path: p,
        mode: '100644',
        type: 'blob',
        content: String(content),
      });
    }

    for (const p of changes.deletes || []) {
      if (Object.prototype.hasOwnProperty.call(activeRemote.paths || {}, p)) {
        treeEntries.push({
          path: p,
          mode: '100644',
          type: 'blob',
          sha: null,
        });
      }
    }

    if (treeEntries.length === 0) {
      return activeRemote.commitSha;
    }

    const createdTree = await this._request('/git/trees', {
      method: 'POST',
      body: JSON.stringify({
        base_tree: activeRemote.treeSha,
        tree: treeEntries,
      }),
    });

    const createdCommit = await this._request('/git/commits', {
      method: 'POST',
      body: JSON.stringify({
        message,
        tree: createdTree.sha,
        parents: [activeRemote.commitSha],
      }),
    });

    await this._request(`/git/refs/heads/${encodeURIComponent(this.branch)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        sha: createdCommit.sha,
        force: false,
      }),
    });

    return createdCommit.sha;
  }
}
