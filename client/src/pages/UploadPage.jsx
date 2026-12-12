import React, { useState, useRef, useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Upload, FileText, FileType, File, Image, X, CheckCircle,
  AlertCircle, Loader, RefreshCw, ArrowRight,
} from 'lucide-react';
import { uploadDocument, getDocument } from '../api/documentApi';
import Button from '../components/common/Button';
import Card from '../components/common/Card';
import toast from 'react-hot-toast';

const ACCEPTED_TYPES = {
  'application/pdf': { ext: '.pdf', label: 'PDF', icon: FileText },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: '.docx', label: 'DOCX', icon: FileType },
  'text/plain': { ext: '.txt', label: 'TXT', icon: File },
  'image/jpeg': { ext: '.jpg', label: 'JPG', icon: Image },
  'image/png': { ext: '.png', label: 'PNG', icon: Image },
};

const MAX_FILE_SIZE = 50 * 1024 * 1024;

const formatSize = (bytes) => {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const UploadPage = () => {
  const [queue, setQueue] = useState([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef(null);
  const navigate = useNavigate();

  const validateFile = (f) => {
    if (!ACCEPTED_TYPES[f.type]) {
      return `File type "${f.type || 'unknown'}" is not supported. Allowed: PDF, DOCX, TXT, JPG, PNG`;
    }
    if (f.size > MAX_FILE_SIZE) {
      return `File is too large (${formatSize(f.size)}). Maximum size is ${formatSize(MAX_FILE_SIZE)}.`;
    }
    return null;
  };

  const addFilesToQueue = (fileList) => {
    if (!fileList || fileList.length === 0) return;

    setQueue((prevQueue) => {
      const newItems = [];
      Array.from(fileList).forEach((f) => {
        const alreadyInQueue = prevQueue.some(
          (q) => q.name === f.name && q.size === f.size && q.status !== 'failed'
        );
        if (alreadyInQueue) return;

        const validationError = validateFile(f);
        newItems.push({
          id: `queue-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          file: f,
          name: f.name,
          size: f.size,
          type: f.type,
          status: validationError ? 'failed' : 'pending',
          progress: 0,
          error: validationError,
          docId: null,
          result: null,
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
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const processBatch = async (itemsToUpload) => {
    if (itemsToUpload.length === 0) return;
    setIsUploading(true);

    let successCount = 0;
    let failCount = 0;

    for (const item of itemsToUpload) {
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id ? { ...q, status: 'uploading', progress: 0, error: null } : q
        )
      );

      const formData = new FormData();
      formData.append('document', item.file);

      try {
        const res = await uploadDocument(formData, (event) => {
          if (event.total) {
            const pct = Math.round((event.loaded * 100) / event.total);
            setQueue((prev) =>
              prev.map((q) => (q.id === item.id ? { ...q, progress: pct } : q))
            );
          }
        });

        const doc = res.data?.data || res.data;
        successCount++;
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: doc.status === 'processed' || doc.status === 'completed' ? 'completed' : 'processing',
                  progress: 100,
                  docId: doc._id,
                  result: doc,
                  error: null,
                }
              : q
          )
        );
      } catch (err) {
        failCount++;
        const msg = err.response?.data?.message || 'Upload failed. Please try again.';
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id ? { ...q, status: 'failed', error: msg, progress: 0 } : q
          )
        );
      }
    }

    setIsUploading(false);

    if (failCount === 0) {
      toast.success(`Uploaded ${successCount} document${successCount !== 1 ? 's' : ''}`);
    } else if (successCount > 0) {
      toast(`${successCount} uploaded, ${failCount} failed`);
    } else {
      toast.error(`Upload failed for all ${failCount} documents`);
    }
  };

  const handleUploadAll = async () => {
    if (isUploading) return;
    const pendingItems = queue.filter((item) => item.status === 'pending' || item.status === 'failed');
    if (pendingItems.length === 0) {
      toast('No pending files to upload');
      return;
    }
    await processBatch(pendingItems);
  };

  const handleRetryItem = async (item) => {
    if (isUploading) return;
    await processBatch([item]);
  };

  useEffect(() => {
    const processingItems = queue.filter(
      (item) => item.status === 'processing' && item.docId
    );

    if (processingItems.length === 0) return;

    const interval = setInterval(async () => {
      for (const item of processingItems) {
        try {
          const res = await getDocument(item.docId);
          const updatedDoc = res.data?.data || res.data;
          if (updatedDoc.status === 'processed' || updatedDoc.status === 'completed') {
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id ? { ...q, status: 'completed', result: updatedDoc } : q
              )
            );
          } else if (updatedDoc.status === 'failed') {
            setQueue((prev) =>
              prev.map((q) =>
                q.id === item.id
                  ? {
                      ...q,
                      status: 'failed',
                      error: updatedDoc.processingError || 'Processing failed',
                      result: updatedDoc,
                    }
                  : q
              )
            );
          }
        } catch {
          // Silent catch for background polling
        }
      }
    }, 3500);

    return () => clearInterval(interval);
  }, [queue]);

  const totalCount = queue.length;
  const pendingCount = queue.filter((i) => i.status === 'pending').length;
  const uploadingCount = queue.filter((i) => i.status === 'uploading').length;
  const processingCount = queue.filter((i) => i.status === 'processing').length;
  const completedCount = queue.filter((i) => i.status === 'completed').length;
  const failedCount = queue.filter((i) => i.status === 'failed').length;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Upload documents</h2>
        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
          Queue one or more files for OCR extraction, classification, and hybrid search indexing
        </p>
      </div>

      {/* Multi-File Drop Zone */}
      <div
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onClick={() => fileInputRef.current?.click()}
        className={`border border-dashed rounded-xl p-8 sm:p-10 text-center cursor-pointer transition-[border-color,background-color] duration-150 ${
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
          {Object.values(ACCEPTED_TYPES).map((t) => (
            <span
              key={t.label}
              className="px-2 py-0.5 rounded-md border border-[#1F1B16]/10 bg-[#EFE9DF]/70 dark:border-[#E6EBF2]/12 dark:bg-[#1C2533] font-mono text-xs text-[#5E554A] dark:text-[#A5B1C2]"
            >
              {t.label}
            </span>
          ))}
        </div>
        <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] mt-3 tabular-nums">
          Max file size: {formatSize(MAX_FILE_SIZE)} per file
        </p>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          accept=".pdf,.docx,.txt,.jpg,.jpeg,.png"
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
                {failedCount > 0 && <span className="text-[#B91C1C] dark:text-[#F88B8B]">{failedCount} failed</span>}
              </div>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end flex-wrap">
              {failedCount > 0 && (
                <Button
                  onClick={handleUploadAll}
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
            const typeInfo = ACCEPTED_TYPES[item.type];
            const FileIcon = typeInfo?.icon || File;

            return (
              <Card key={item.id} className="p-4">
                <div className="flex items-start gap-3">
                  <div className="h-10 w-10 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center flex-shrink-0 text-[#5E554A] dark:text-[#A5B1C2]">
                    <FileIcon className="h-4 w-4" strokeWidth={1.5} />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] text-sm truncate" title={item.name}>
                        {item.name}
                      </p>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {item.status === 'completed' && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#15803D] bg-[#ECFDF3] border-[#15803D]/20 dark:text-[#5CD693] dark:bg-[#132920] dark:border-[#34D399]/25 px-2 py-0.5 rounded-md border">
                            <CheckCircle className="h-3.5 w-3.5" strokeWidth={1.5} /> Ready
                          </span>
                        )}
                        {item.status === 'processing' && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1E40AF] bg-[#EEF2FA] border-[#1E40AF]/20 dark:text-[#7FA4F0] dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 px-2 py-0.5 rounded-md border">
                            <Loader className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} /> Processing
                          </span>
                        )}
                        {item.status === 'uploading' && (
                          <span className="inline-flex items-center gap-1 text-xs font-mono text-[#1E40AF] bg-[#EEF2FA] border-[#1E40AF]/20 dark:text-[#7FA4F0] dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 px-2 py-0.5 rounded-md border tabular-nums">
                            <Loader className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} /> {item.progress}%
                          </span>
                        )}
                        {item.status === 'pending' && (
                          <span className="text-xs font-medium text-[#5E554A] bg-[#EFE9DF] border-[#1F1B16]/10 dark:text-[#A5B1C2] dark:bg-[#1C2533] dark:border-[#E6EBF2]/12 px-2 py-0.5 rounded-md border">
                            Pending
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
                      <span>{typeInfo?.label || 'File'}</span>
                      <span>·</span>
                      <span>{formatSize(item.size)}</span>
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

                    {/* Individual Upload Progress Bar */}
                    {item.status === 'uploading' && (
                      <div className="mt-2.5">
                        <div className="w-full bg-[#EFE9DF] dark:bg-[#1C2533] rounded-sm h-1.5 overflow-hidden">
                          <div
                            className="bg-[#1E40AF] dark:bg-[#3B63B8] h-1.5 origin-left transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
                            style={{ transform: `scaleX(${Math.max(0, Math.min(1, item.progress / 100))})` }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Error message and retry */}
                    {item.status === 'failed' && item.error && (
                      <div className="mt-2 text-xs text-[#B91C1C] bg-[#FEF2F2] border-[#B91C1C]/15 dark:text-[#F88B8B] dark:bg-[#2C1619] dark:border-[#F87171]/25 border p-2.5 rounded-lg flex items-start justify-between gap-2">
                        <span>{item.error}</span>
                        {!validateFile(item.file) && !isUploading && (
                          <button
                            onClick={() => handleRetryItem(item)}
                            className="text-xs font-medium text-[#B91C1C] dark:text-[#F88B8B] hover:underline flex items-center gap-1 flex-shrink-0"
                          >
                            <RefreshCw className="h-3 w-3" strokeWidth={1.5} /> Retry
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
