import { History, RotateCcw, RefreshCw, CheckCircle, AlertCircle, Clock, X } from 'lucide-react';
import Button from '../common/Button';

const SOURCE_LABELS = {
  upload: 'Uploaded',
  create: 'Created',
  edit: 'Edited',
  restore: 'Restored',
};

const formatSize = (bytes) => {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const VersionHistoryDrawer = ({
  revisions = [],
  currentRevisionNumber = 1,
  restoringRevision = null,
  retryingIndex = false,
  onRestore,
  onRetryIndex,
  onClose,
}) => {
  return (
    <aside
      aria-label="Version history"
      className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-4 space-y-4 shadow-sm"
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
          <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Version history</h3>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close version history"
            className="p-1.5 rounded-lg text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        )}
      </div>

      {revisions.length === 0 ? (
        <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">No saved revisions yet.</p>
      ) : (
        <ul className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
          {revisions.map((rev) => {
            const isCurrent = rev.revisionNumber === currentRevisionNumber;
            const status = rev.indexingStatus || 'pending';
            return (
              <li
                key={rev._id || rev.revisionNumber}
                className={`p-3 rounded-xl border transition-colors ${
                  isCurrent
                    ? 'bg-[#EEF2FA]/65 border-[#1E40AF]/25 dark:bg-[#1E2E4A]/65 dark:border-[#7FA4F0]/30'
                    : 'bg-[#F7F4EE] border-[#1F1B16]/10 dark:bg-[#1C2533] dark:border-[#E6EBF2]/10'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-medium px-2 py-0.5 rounded bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 text-[#1F1B16] dark:text-[#E8EDF4]">
                      v{rev.revisionNumber}
                    </span>
                    <span className="text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                      {SOURCE_LABELS[rev.source] || rev.source}
                    </span>
                    {isCurrent && (
                      <span className="text-[11px] font-medium text-[#1E40AF] dark:text-[#7FA4F0]">
                        Active
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                    {formatSize(rev.fileSize)}
                  </span>
                </div>

                {rev.changeSummary && (
                  <p className="text-xs text-[#1F1B16] dark:text-[#E8EDF4] mt-1.5 leading-snug">
                    {rev.changeSummary}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 mt-2 text-[11px] text-[#7B7266] dark:text-[#7D8A9C]">
                  <span>
                    {rev.createdAt
                      ? new Date(rev.createdAt).toLocaleString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })
                      : ''}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    {status === 'indexed' && (
                      <>
                        <CheckCircle className="h-3 w-3 text-[#15803D] dark:text-[#5CD693]" />
                        <span className="text-[#15803D] dark:text-[#5CD693]">AI Indexed</span>
                      </>
                    )}
                    {status === 'failed' && (
                      <>
                        <AlertCircle className="h-3 w-3 text-[#B91C1C] dark:text-[#F88B8B]" />
                        <span className="text-[#B91C1C] dark:text-[#F88B8B]">Index Failed</span>
                      </>
                    )}
                    {(status === 'pending' || status === 'indexing') && (
                      <>
                        <Clock className="h-3 w-3 text-[#B45309] dark:text-[#F5B951]" />
                        <span className="text-[#B45309] dark:text-[#F5B951]">Syncing AI</span>
                      </>
                    )}
                  </span>
                </div>

                {status === 'failed' && rev.indexingError && (
                  <p className="text-[11px] text-[#B91C1C] dark:text-[#F88B8B] mt-1 break-words">
                    {rev.indexingError}
                  </p>
                )}

                <div className="flex items-center gap-2 mt-2.5">
                  {!isCurrent && onRestore && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={restoringRevision === rev.revisionNumber}
                      onClick={() => onRestore(rev.revisionNumber)}
                      leftIcon={<RotateCcw className="h-3 w-3" strokeWidth={1.5} />}
                    >
                      {restoringRevision === rev.revisionNumber ? 'Restoring...' : 'Restore as new'}
                    </Button>
                  )}
                  {isCurrent && status === 'failed' && onRetryIndex && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={retryingIndex}
                      onClick={() => onRetryIndex(rev.revisionNumber)}
                      leftIcon={<RefreshCw className="h-3 w-3" strokeWidth={1.5} />}
                    >
                      {retryingIndex ? 'Retrying...' : 'Retry index'}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
};

export default VersionHistoryDrawer;
