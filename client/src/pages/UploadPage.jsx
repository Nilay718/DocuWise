import React, { useState, useRef, useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Upload, File, X, CheckCircle, AlertCircle, Loader,
  RefreshCw, ArrowRight, Copy,
} from 'lucide-react';
import {
  uploadDocument, getDocumentStatus, reprocessDocument,
} from '../api/documentApi';
import {
  ACCEPTED_FILE_EXTENSIONS,
  MAX_UPLOAD_FILE_SIZE,
  UPLOAD_FORMAT_PILLS,
  PROCESSING_STAGE_STEPS,
  detectFileType,
  formatFileSize,
  getFileIconComponent,
  getProcessingStageLabel,
  getStageIndex,
  validateUploadFileClient,
} from '../utils/fileFormatUtils';
import Button from '../components/common/Button';
import Card from '../components/common/Card';
import toast from 'react-hot-toast';

const UPLOAD_TRACKER_STORAGE_KEY = 'docuwise_upload_tracker_v1';

const loadSavedTrackerDocs = () => {
  if (typeof window === 'undefined' || !window.sessionStorage) return [];
  try {
    const raw = window.sessionStorage.getItem(UPLOAD_TRACKER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((d) => d && d.docId) : [];
  } catch {
    return [];
  }
};

const saveTrackerDocs = (items) => {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const persistable = items
      .filter((q) => q.docId && q.status !== 'duplicate')
      .slice(0, 20)
      .map((q) => ({
        id: q.id,
        name: q.name,
        size: q.size,
        fileType: q.fileType,
        docId: q.docId,
        status: q.status,
        processingStage: q.processingStage || 'queued',
        error: q.error || null,
      }));
    if (persistable.length === 0) {
      window.sessionStorage.removeItem(UPLOAD_TRACKER_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(UPLOAD_TRACKER_STORAGE_KEY, JSON.stringify(persistable));
    }
  } catch {
    // Ignore storage quota / privacy errors
  }
};

const UploadPage = () => {
  const [queue, setQueue] = useState([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [retryingIds, setRetryingIds] = useState({});
  const [liveStatusAnnouncement, setLiveStatusAnnouncement] = useState('');
  const fileInputRef = useRef(null);
  const restoredOnceRef = useRef(false);
  const queueRef = useRef(queue);
  const navigate = useNavigate();

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  // Restore active/tracked upload jobs after page refresh cleanly
  useEffect(() => {
    if (restoredOnceRef.current) return;
    restoredOnceRef.current = true;

    const saved = loadSavedTrackerDocs();
    if (saved.length === 0) return;

    setQueue(saved.map((entry) => ({
      ...entry,
      file: null,
      type: '',
      progress: 100,
    })));
  }, []);

  useEffect(() => {
    if (restoredOnceRef.current) {
      saveTrackerDocs(queue);
    }
  }, [queue]);

  const addFilesToQueue = (fileList) => {
    if (!fileList || fileList.length === 0) return;

    setQueue((prevQueue) => {
      const newItems = [];
      Array.from(fileList).forEach((f) => {
        const alreadyInQueue = prevQueue.some(
          (q) => q.name === f.name && q.size === f.size && !['failed', 'duplicate'].includes(q.status)
        );
        if (alreadyInQueue) return;

        const validationError = validateUploadFileClient(f);
        newItems.push({
          id: `queue-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          file: f,
          name: f.name,
          size: f.size,
          type: f.type,
          fileType: detectFileType(f),
          status: validationError ? 'failed' : 'pending',
          processingStage: validationError ? 'failed' : 'queued',
          progress: 0,
          error: validationError,
          docId: null,
          duplicateDoc: null,
        });
      });

      if (newItems.length === 0) {
        toast('Selected files are already in the queue');
        return prevQueue;
      }
      return [...prevQueue, ...newItems];
    });

    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFilesToQueue(e.dataTransfer.files);
    }
  }, []);

  const handleDragOver = useCallback((e) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e) => {
    e.preventDefault();
    setIsDragOver(false);
  }, []);

  const removeQueueItem = (id) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
  };

  const clearCompleted = () => {
    setQueue((prev) => prev.filter((item) => item.status !== 'completed'));
  };

  const clearAll = () => {
    if (isUploading) return;
    setQueue([]);
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(UPLOAD_TRACKER_STORAGE_KEY);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const processBatch = async (itemsToUpload) => {
    if (itemsToUpload.length === 0) return;
    setIsUploading(true);

    let successCount = 0;
    let duplicateCount = 0;
    let failCount = 0;

    for (const item of itemsToUpload) {
      if (!item.file) {
        failCount++;
        continue;
      }

      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? { ...q, status: 'uploading', processingStage: 'uploading', progress: 0, error: null, duplicateDoc: null }
            : q
        )
      );

      const formData = new FormData();
      formData.append('document', item.file);

      try {
        const res = await uploadDocument(formData, (event) => {
          if (event.total) {
            const pct = Math.min(100, Math.max(0, Math.round((event.loaded * 100) / event.total)));
            setQueue((prev) =>
              prev.map((q) => (q.id === item.id ? { ...q, progress: pct } : q))
            );
          }
        });

        const doc = res.data?.data || res.data;
        const done = doc.status === 'processed' || doc.status === 'completed';
        successCount++;
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: done ? 'completed' : 'processing',
                  processingStage: done ? 'completed' : (doc.processingStage || 'queued'),
                  progress: 100,
                  docId: doc._id,
                  fileType: doc.fileType || q.fileType,
                  error: null,
                  duplicateDoc: null,
                }
              : q
          )
        );
      } catch (err) {
        const statusCode = err.response?.status;
        const errorCode = err.response?.data?.errorCode;
        if (statusCode === 409 && errorCode === 'DUPLICATE_DOCUMENT') {
          duplicateCount++;
          const existingDoc = err.response?.data?.data?.existingDocument || null;
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    status: 'duplicate',
                    processingStage: existingDoc?.processingStage || existingDoc?.status || 'completed',
                    progress: 0,
                    error: err.response?.data?.message || 'File already exists in this workspace.',
                    duplicateDoc: existingDoc,
                  }
                : q
            )
          );
        } else {
          failCount++;
          const msg = err.response?.data?.message || 'Upload failed. Please try again.';
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? { ...q, status: 'failed', processingStage: 'failed', error: msg, progress: 0 }
                : q
            )
          );
        }
      }
    }

    setIsUploading(false);

    if (duplicateCount > 0 && successCount === 0 && failCount === 0) {
      toast(`${duplicateCount} duplicate file${duplicateCount !== 1 ? 's' : ''} already in workspace`);
    } else if (failCount === 0 && duplicateCount === 0) {
      toast.success(`Uploaded ${successCount} document${successCount !== 1 ? 's' : ''}`);
    } else {
      const parts = [];
      if (successCount > 0) parts.push(`${successCount} uploaded`);
      if (duplicateCount > 0) parts.push(`${duplicateCount} duplicate`);
      if (failCount > 0) parts.push(`${failCount} failed`);
      toast(parts.join(', '));
    }
  };

  const handleUploadAll = async () => {
    if (isUploading) return;
    const pendingItems = queue.filter((item) => item.status === 'pending');
    if (pendingItems.length === 0) {
      toast('No pending files to upload');
      return;
    }
    await processBatch(pendingItems);
  };

  const handleRetryProcessing = async (docId, queueItemId = null) => {
    if (!docId || retryingIds[docId]) return;
    setRetryingIds((prev) => ({ ...prev, [docId]: true }));
    try {
      const res = await reprocessDocument(docId);
      const updated = res.data?.data || res.data;
      toast.success('Re-queued document for processing');
      setQueue((prev) =>
        prev.map((q) => {
          if (q.id === queueItemId || q.docId === docId) {
            return {
              ...q,
              status: 'processing',
              processingStage: updated?.processingStage || 'queued',
              error: null,
              docId,
            };
          }
          if (q.duplicateDoc?._id === docId) {
            return {
              ...q,
              status: 'processing',
              processingStage: 'queued',
              docId,
              error: null,
              duplicateDoc: { ...q.duplicateDoc, status: 'uploaded' },
            };
          }
          return q;
        })
      );
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to retry processing');
    } finally {
      setRetryingIds((prev) => {
        const next = { ...prev };
        delete next[docId];
        return next;
      });
    }
  };

  const handleRetryItem = async (item) => {
    if (item.docId) {
      await handleRetryProcessing(item.docId, item.id);
      return;
    }
    if (isUploading || !item.file) return;
    await processBatch([item]);
  };

  const handleRetryAllFailed = async () => {
    const failedWithDoc = queue.filter((item) => item.status === 'failed' && item.docId);
    const failedUploadOnly = queue.filter((item) => item.status === 'failed' && !item.docId && item.file && !validateUploadFileClient(item.file));

    for (const item of failedWithDoc) {
      await handleRetryProcessing(item.docId, item.id);
    }
    if (failedUploadOnly.length > 0 && !isUploading) {
      await processBatch(failedUploadOnly);
    }
  };

  const processingDocIdsKey = queue
    .filter((item) => item.status === 'processing' && item.docId)
    .map((item) => item.docId)
    .join(',');

  // Poll live background processing stages cleanly (parallel, visibility-aware, non-overlapping)
  useEffect(() => {
    if (!processingDocIdsKey) return undefined;
    let inFlight = false;

    const pollStatuses = async () => {
      if (inFlight || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        return;
      }
      const activeItems = (queueRef.current || []).filter((item) => item.status === 'processing' && item.docId);
      if (activeItems.length === 0) return;

      inFlight = true;
      try {
        await Promise.all(
          activeItems.map(async (item) => {
            try {
              const res = await getDocumentStatus(item.docId);
              const statusData = res.data?.data || res.data;
              if (!statusData) return;

              if (statusData.status === 'processed' || statusData.status === 'completed') {
                setLiveStatusAnnouncement(`"${item.name}" finished processing and is ready.`);
                setQueue((prev) =>
                  prev.map((q) =>
                    q.id === item.id
                      ? { ...q, status: 'completed', processingStage: 'completed', error: null }
                      : q
                  )
                );
              } else if (statusData.status === 'failed') {
                setLiveStatusAnnouncement(`"${item.name}" failed processing.`);
                setQueue((prev) =>
                  prev.map((q) =>
                    q.id === item.id
                      ? {
                          ...q,
                          status: 'failed',
                          processingStage: 'failed',
                          error: statusData.processingError || 'Background processing failed',
                        }
                      : q
                  )
                );
              } else if (statusData.processingStage) {
                setQueue((prev) =>
                  prev.map((q) =>
                    q.id === item.id && q.processingStage !== statusData.processingStage
                      ? { ...q, processingStage: statusData.processingStage }
                      : q
                  )
                );
              }
            } catch {
              // Non-fatal background polling skip
            }
          })
        );
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        pollStatuses();
      }
    };

    pollStatuses();
    const interval = setInterval(pollStatuses, 2000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [processingDocIdsKey]);

  const totalCount = queue.length;
  const pendingCount = queue.filter((i) => i.status === 'pending').length;
  const uploadingCount = queue.filter((i) => i.status === 'uploading').length;
  const processingCount = queue.filter((i) => i.status === 'processing').length;
  const completedCount = queue.filter((i) => i.status === 'completed').length;
  const duplicateCount = queue.filter((i) => i.status === 'duplicate').length;
  const failedCount = queue.filter((i) => i.status === 'failed').length;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Upload documents</h2>
        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
          Upload documents, spreadsheets, presentations, Markdown, CSV, or images for extraction and indexing
        </p>
      </div>

      {/* Screen reader status announcements */}
      <div className="sr-only" role="status" aria-live="polite">
        {liveStatusAnnouncement}
      </div>

      {/* Multi-File Drop Zone */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Drop documents here or press Enter or Space to browse files"
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onClick={() => fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        className={`border border-dashed rounded-xl p-8 sm:p-10 text-center cursor-pointer transition-[border-color,background-color] duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]/45 dark:focus-visible:ring-[#6B93EA]/55 ${
          isDragOver
            ? 'border-[#1E40AF] bg-[#EEF2FA] dark:border-[#7FA4F0] dark:bg-[#1E2E4A]'
            : 'border-[#1F1B16]/20 bg-[#FDFBF7] hover:border-[#1E40AF]/45 hover:bg-[#EFE9DF]/35 dark:border-[#E6EBF2]/18 dark:bg-[#161D27] dark:hover:border-[#7FA4F0]/50 dark:hover:bg-[#1C2533]/70'
        }`}
      >
        <div className="h-11 w-11 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] mx-auto mb-4 flex items-center justify-center">
          <Upload
            className={`h-5 w-5 ${isDragOver ? 'text-[#1E40AF] dark:text-[#7FA4F0]' : 'text-[#5E554A] dark:text-[#A5B1C2]'}`}
            strokeWidth={1.5}
          />
        </div>
        <p className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
          {isDragOver ? 'Drop files to add to queue' : 'Drop documents here or click to browse'}
        </p>
        <div className="flex items-center justify-center gap-2 mt-4 flex-wrap">
          {UPLOAD_FORMAT_PILLS.map((label) => (
            <span
              key={label}
              className="px-2 py-0.5 rounded-md border border-[#1F1B16]/10 bg-[#EFE9DF]/70 dark:border-[#E6EBF2]/12 dark:bg-[#1C2533] font-mono text-xs text-[#5E554A] dark:text-[#A5B1C2]"
            >
              {label}
            </span>
          ))}
        </div>
        <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] mt-3 tabular-nums">
          Max file size: {formatFileSize(MAX_UPLOAD_FILE_SIZE)} per file
        </p>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          accept={ACCEPTED_FILE_EXTENSIONS}
          onChange={(e) => e.target.files && addFilesToQueue(e.target.files)}
        />
      </div>

      {/* Queue Toolbar & Summary */}
      {totalCount > 0 && (
        <Card className="p-4 bg-[#EFE9DF]/60 dark:bg-[#1C2533] border-[#1F1B16]/10 dark:border-[#E6EBF2]/12">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <p className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] text-sm font-mono tabular-nums">
                Queue: {totalCount} file{totalCount !== 1 ? 's' : ''}
              </p>
              <div className="flex items-center gap-3 mt-1 text-xs font-mono text-[#5E554A] dark:text-[#A5B1C2] flex-wrap tabular-nums">
                {pendingCount > 0 && <span className="text-[#B45309] dark:text-[#F5B951]">{pendingCount} pending</span>}
                {uploadingCount > 0 && <span className="text-[#1E40AF] dark:text-[#7FA4F0]">{uploadingCount} uploading</span>}
                {processingCount > 0 && <span className="text-[#1E40AF] dark:text-[#7FA4F0]">{processingCount} processing</span>}
                {completedCount > 0 && <span className="text-[#15803D] dark:text-[#5CD693]">{completedCount} ready</span>}
                {duplicateCount > 0 && <span className="text-[#B45309] dark:text-[#F5B951]">{duplicateCount} duplicate</span>}
                {failedCount > 0 && <span className="text-[#B91C1C] dark:text-[#F88B8B]">{failedCount} failed</span>}
              </div>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end flex-wrap">
              {failedCount > 0 && (
                <Button
                  onClick={handleRetryAllFailed}
                  disabled={isUploading}
                  variant="outline"
                  size="sm"
                  leftIcon={<RefreshCw className={`h-3.5 w-3.5 ${isUploading ? 'animate-spin' : ''}`} strokeWidth={1.5} />}
                >
                  Retry failed ({failedCount})
                </Button>
              )}
              {pendingCount > 0 && (
                <Button
                  onClick={handleUploadAll}
                  disabled={isUploading}
                  variant="primary"
                  size="sm"
                  leftIcon={isUploading ? <Loader className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : <Upload className="h-4 w-4" strokeWidth={1.5} />}
                >
                  {isUploading ? 'Uploading' : `Upload all (${pendingCount})`}
                </Button>
              )}
              {completedCount > 0 && (
                <Button onClick={clearCompleted} variant="ghost" size="sm" disabled={isUploading}>
                  Clear completed
                </Button>
              )}
              <Button
                onClick={clearAll}
                variant="ghost"
                size="sm"
                disabled={isUploading}
                className="text-[#7B7266] hover:text-[#B91C1C] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B]"
              >
                Clear all
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Queue Items List */}
      {queue.length > 0 && (
        <div className="space-y-3">
          {queue.map((item) => {
            const FileIcon = getFileIconComponent(item.fileType) || File;
            const stageLabel = getProcessingStageLabel(item.processingStage, item.status);
            const activeStageIdx = getStageIndex(item.processingStage, item.status);
            const canRetryItem = item.status === 'failed' && (Boolean(item.docId) || (item.file && !validateUploadFileClient(item.file)));
            const isRetryingThis = Boolean(item.docId && retryingIds[item.docId]);

            return (
              <Card key={item.id} className="p-4">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center flex-shrink-0 text-[#5E554A] dark:text-[#A5B1C2]">
                    <FileIcon className="h-4 w-4" strokeWidth={1.5} />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <p className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] text-sm truncate" title={item.name}>
                        {item.name}
                      </p>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {item.status === 'completed' && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#15803D] bg-[#ECFDF3] border-[#15803D]/20 dark:text-[#5CD693] dark:bg-[#132920] dark:border-[#34D399]/25 px-2 py-0.5 rounded-md border">
                            <CheckCircle className="h-3.5 w-3.5" strokeWidth={1.5} /> Completed
                          </span>
                        )}
                        {item.status === 'processing' && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1E40AF] bg-[#EEF2FA] border-[#1E40AF]/20 dark:text-[#7FA4F0] dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 px-2 py-0.5 rounded-md border">
                            <Loader className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} /> {stageLabel}
                          </span>
                        )}
                        {item.status === 'uploading' && (
                          <span className="inline-flex items-center gap-1 text-xs font-mono text-[#1E40AF] bg-[#EEF2FA] border-[#1E40AF]/20 dark:text-[#7FA4F0] dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 px-2 py-0.5 rounded-md border tabular-nums">
                            <Loader className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} /> Uploading {item.progress}%
                          </span>
                        )}
                        {item.status === 'pending' && (
                          <span className="text-xs font-medium text-[#5E554A] bg-[#EFE9DF] border-[#1F1B16]/10 dark:text-[#A5B1C2] dark:bg-[#1C2533] dark:border-[#E6EBF2]/12 px-2 py-0.5 rounded-md border">
                            Ready to upload
                          </span>
                        )}
                        {item.status === 'duplicate' && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B45309] bg-[#FEF3C7] border-[#B45309]/25 dark:text-[#F5B951] dark:bg-[#2A2112] dark:border-[#F59E0B]/25 px-2 py-0.5 rounded-md border">
                            <Copy className="h-3.5 w-3.5" strokeWidth={1.5} /> Duplicate
                          </span>
                        )}
                        {item.status === 'failed' && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B91C1C] bg-[#FEF2F2] border-[#B91C1C]/20 dark:text-[#F88B8B] dark:bg-[#2C1619] dark:border-[#F87171]/25 px-2 py-0.5 rounded-md border">
                            <AlertCircle className="h-3.5 w-3.5" strokeWidth={1.5} /> Failed
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 mt-1 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                      <span>{(item.fileType || 'file').toUpperCase()}</span>
                      <span>·</span>
                      <span>{formatFileSize(item.size)}</span>
                      {item.docId && (
                        <>
                          <span>·</span>
                          <button
                            onClick={() => navigate(`/documents/${item.docId}`)}
                            className="font-sans text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] font-medium inline-flex items-center gap-1"
                          >
                            View details <ArrowRight className="h-3 w-3" strokeWidth={1.5} />
                          </button>
                        </>
                      )}
                    </div>

                    {/* Determinate HTTP Byte Transfer Progress */}
                    {item.status === 'uploading' && (
                      <div className="mt-2.5">
                        <progress
                          value={item.progress}
                          max={100}
                          aria-label={`Upload progress for ${item.name}`}
                          className="w-full h-1.5 rounded-sm overflow-hidden accent-[#1E40AF] dark:accent-[#3B63B8]"
                        />
                      </div>
                    )}

                    {/* Honest Stage-Based Background Processing Indicator */}
                    {item.status === 'processing' && (
                      <div className="mt-3 space-y-1.5">
                        <div className="grid grid-cols-6 gap-1" aria-label={`Processing stage: ${stageLabel}`}>
                          {PROCESSING_STAGE_STEPS.map((step, idx) => {
                            const isDone = idx < activeStageIdx;
                            const isCurrent = idx === activeStageIdx;
                            return (
                              <div key={step.key} className="space-y-1">
                                <div
                                  className={`h-1 rounded-sm transition-colors ${
                                    isDone
                                      ? 'bg-[#15803D] dark:bg-[#34D399]'
                                      : isCurrent
                                        ? 'bg-[#1E40AF] dark:bg-[#7FA4F0] animate-pulse'
                                        : 'bg-[#EFE9DF] dark:bg-[#1C2533]'
                                  }`}
                                />
                                <p
                                  className={`text-[10px] truncate ${
                                    isCurrent
                                      ? 'font-medium text-[#1E40AF] dark:text-[#7FA4F0]'
                                      : isDone
                                        ? 'text-[#15803D] dark:text-[#5CD693]'
                                        : 'text-[#7B7266] dark:text-[#7D8A9C]'
                                  }`}
                                  title={step.label}
                                >
                                  {step.label}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Duplicate Notice */}
                    {item.status === 'duplicate' && (
                      <div className="mt-2 text-xs text-[#78350F] bg-[#FEF3C7]/70 border-[#B45309]/25 dark:text-[#F5B951] dark:bg-[#2A2112] dark:border-[#F59E0B]/25 border p-2.5 rounded-lg flex flex-wrap items-center justify-between gap-2">
                        <span>{item.error}</span>
                        {item.duplicateDoc?._id && (
                          <div className="flex items-center gap-3 flex-shrink-0">
                            <button
                              type="button"
                              onClick={() => navigate(`/documents/${item.duplicateDoc._id}`)}
                              className="font-medium text-[#1E40AF] dark:text-[#7FA4F0] hover:underline inline-flex items-center gap-1"
                            >
                              Open existing <ArrowRight className="h-3 w-3" strokeWidth={1.5} />
                            </button>
                            {item.duplicateDoc.status === 'failed' && (
                              <button
                                type="button"
                                disabled={Boolean(retryingIds[item.duplicateDoc._id])}
                                onClick={() => handleRetryProcessing(item.duplicateDoc._id, item.id)}
                                className="font-medium text-[#B45309] dark:text-[#F5B951] hover:underline inline-flex items-center gap-1"
                              >
                                <RefreshCw className="h-3 w-3" strokeWidth={1.5} /> Retry failed doc
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Error message and idempotent retry */}
                    {item.status === 'failed' && item.error && (
                      <div className="mt-2 text-xs text-[#B91C1C] bg-[#FEF2F2] border-[#B91C1C]/15 dark:text-[#F88B8B] dark:bg-[#2C1619] dark:border-[#F87171]/25 border p-2.5 rounded-lg flex items-start justify-between gap-2">
                        <span>{item.error}</span>
                        {canRetryItem && !isUploading && (
                          <button
                            type="button"
                            disabled={isRetryingThis}
                            onClick={() => handleRetryItem(item)}
                            className="text-xs font-medium text-[#B91C1C] dark:text-[#F88B8B] hover:underline flex items-center gap-1 flex-shrink-0 disabled:opacity-60"
                          >
                            <RefreshCw className={`h-3 w-3 ${isRetryingThis ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                            {isRetryingThis ? 'Retrying' : 'Retry'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {!isUploading && item.status !== 'uploading' && (
                    <button
                      onClick={() => removeQueueItem(item.id)}
                      className="p-1.5 text-[#7B7266] hover:text-[#B91C1C] hover:bg-[#FEF2F2] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] dark:hover:bg-[#2C1619] transition-colors duration-150 rounded-md"
                      title="Remove from queue"
                      aria-label="Remove from queue"
                    >
                      <X className="h-4 w-4" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Quick Navigation when documents are ready */}
      {completedCount > 0 && (
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 p-4 bg-[#ECFDF3] border border-[#15803D]/20 dark:bg-[#132920] dark:border-[#34D399]/25 rounded-xl text-sm">
          <div className="flex items-center gap-2 text-[#15803D] dark:text-[#5CD693]">
            <CheckCircle className="h-4 w-4 flex-shrink-0" strokeWidth={1.5} />
            <span>
              <strong className="font-mono tabular-nums">{completedCount}</strong> document
              {completedCount !== 1 ? 's' : ''} processed and indexed
            </span>
          </div>
          <Button
            onClick={() => navigate('/documents')}
            variant="primary"
            size="sm"
            rightIcon={<ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />}
          >
            Go to documents
          </Button>
        </div>
      )}
    </div>
  );
};

export default UploadPage;
