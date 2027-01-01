/**
 * Tracks in-process async document ingestion workers per owner so user deletion
 * can cancel/drain active work cleanly before final cleanup verification.
 */

class IngestionTracker {
  constructor() {
    this._activeByOwner = new Map(); // ownerId -> Set<Promise>
    this._activeDocuments = new Set(); // documentIds currently running in-process
    this._deletedDocuments = new Set(); // documentIds deleted during inline processing
    this._docIdleWaiters = new Map(); // documentId -> Array<(ok: boolean) => void>
    this._blockedOwners = new Set(); // ownerIds being deleted or already deleted
    this._idleWaiters = new Map();   // ownerId -> Array<() => void>
  }

  tryBeginDocument(documentId) {
    if (!documentId) return false;
    const key = String(documentId);
    if (this._deletedDocuments.has(key) || this._activeDocuments.has(key)) {
      return false;
    }
    this._activeDocuments.add(key);
    return true;
  }

  finishDocument(documentId) {
    if (!documentId) return;
    const key = String(documentId);
    this._activeDocuments.delete(key);
    const waiters = this._docIdleWaiters.get(key);
    if (waiters) {
      this._docIdleWaiters.delete(key);
      waiters.forEach((resolve) => resolve(true));
    }
  }

  markDocumentDeleted(documentId) {
    if (!documentId) return;
    this._deletedDocuments.add(String(documentId));
  }

  clearDocumentDeleted(documentId) {
    if (!documentId) return;
    this._deletedDocuments.delete(String(documentId));
  }

  isDocumentDeleted(documentId) {
    if (!documentId) return false;
    return this._deletedDocuments.has(String(documentId));
  }

  async waitForDocumentIdle(documentId, timeoutMs = 15000) {
    const key = String(documentId || '');
    if (!key || !this._activeDocuments.has(key)) {
      return true;
    }
    return await new Promise((resolve) => {
      const waiters = this._docIdleWaiters.get(key) || [];
      let settled = false;
      const onDone = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => {
        const list = this._docIdleWaiters.get(key);
        if (list) {
          const filtered = list.filter((w) => w !== onDone);
          if (filtered.length > 0) this._docIdleWaiters.set(key, filtered);
          else this._docIdleWaiters.delete(key);
        }
        onDone(false);
      }, timeoutMs);
      waiters.push(onDone);
      this._docIdleWaiters.set(key, waiters);
    });
  }

  isDocumentActive(documentId) {
    if (!documentId) return false;
    return this._activeDocuments.has(String(documentId));
  }

  markOwnerBlocked(ownerId) {
    if (!ownerId) return;
    this._blockedOwners.add(String(ownerId));
  }

  isOwnerBlocked(ownerId) {
    if (!ownerId) return false;
    return this._blockedOwners.has(String(ownerId));
  }

  getActiveCount(ownerId) {
    const active = this._activeByOwner.get(String(ownerId));
    return active ? active.size : 0;
  }

  track(ownerId, fn) {
    const key = String(ownerId);
    if (this._blockedOwners.has(key)) {
      return Promise.resolve({ skipped: true, reason: 'owner_blocked' });
    }

    let set = this._activeByOwner.get(key);
    if (!set) {
      set = new Set();
      this._activeByOwner.set(key, set);
    }

    const runPromise = (async () => {
      try {
        return await fn();
      } finally {
        const ownerSet = this._activeByOwner.get(key);
        if (ownerSet) {
          ownerSet.delete(runPromise);
          if (ownerSet.size === 0) {
            this._activeByOwner.delete(key);
            const waiters = this._idleWaiters.get(key);
            if (waiters) {
              this._idleWaiters.delete(key);
              waiters.forEach((resolve) => resolve(true));
            }
          }
        }
      }
    })();

    set.add(runPromise);
    return runPromise;
  }

  async waitForOwnerIdle(ownerId, timeoutMs = 15000) {
    const key = String(ownerId);
    if (this.getActiveCount(key) === 0) {
      return true;
    }

    return await new Promise((resolve) => {
      const waiters = this._idleWaiters.get(key) || [];
      let settled = false;

      const onDone = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };

      const timer = setTimeout(() => {
        const list = this._idleWaiters.get(key);
        if (list) {
          const filtered = list.filter((w) => w !== onDone);
          if (filtered.length > 0) {
            this._idleWaiters.set(key, filtered);
          } else {
            this._idleWaiters.delete(key);
          }
        }
        onDone(false);
      }, timeoutMs);

      waiters.push(onDone);
      this._idleWaiters.set(key, waiters);
    });
  }
}

export { IngestionTracker };
export default new IngestionTracker();
