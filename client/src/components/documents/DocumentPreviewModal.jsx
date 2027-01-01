import React, { useState, useEffect } from 'react';
import {
  X, Download, ExternalLink, FileText, Image as ImageIcon,
  FileType, File, AlertCircle, Maximize2, Minimize2, ZoomIn, ZoomOut,
} from 'lucide-react';
import { viewDocumentFile, downloadDocument } from '../../api/documentApi';
import { getFileIconComponent } from '../../utils/fileFormatUtils';
import Button from '../common/Button';
import LoadingSpinner from '../common/LoadingSpinner';
import toast from 'react-hot-toast';

const SUPPORTED_INLINE_TYPES = ['pdf', 'jpg', 'jpeg', 'png', 'txt', 'md', 'csv', 'docx', 'xlsx', 'pptx'];
const TEXT_INLINE_TYPES = ['txt', 'md', 'csv'];
const EXTRACTED_INLINE_TYPES = ['docx', 'xlsx', 'pptx'];

const DocumentPreviewModal = ({ isOpen, onClose, doc, initialPage, highlightedChunk }) => {
  const isExtractedFormat = EXTRACTED_INLINE_TYPES.includes(doc?.fileType);
  const isSupportedFormat = SUPPORTED_INLINE_TYPES.includes(doc?.fileType);
  const [loading, setLoading] = useState(isSupportedFormat && !isExtractedFormat);
  const [error, setError] = useState(null);
  const [blobUrl, setBlobUrl] = useState(null);
  const [textContent, setTextContent] = useState(
    isExtractedFormat
      ? (doc?.extractedText || `No text extracted from this ${doc?.fileType?.toUpperCase()} document.`)
      : ''
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [imageScale, setImageScale] = useState(1);

  useEffect(() => {
    if (!isOpen || !doc?._id) return;

    let activeBlobUrl = null;
    let isSubscribed = true;

    const fetchFile = async () => {
      setError(null);
      setImageScale(1);

      if (!SUPPORTED_INLINE_TYPES.includes(doc.fileType)) {
        setLoading(false);
        return;
      }

      setLoading(true);

      if (EXTRACTED_INLINE_TYPES.includes(doc.fileType)) {
        setTextContent(
          doc.extractedText || `No text extracted from this ${doc.fileType?.toUpperCase()} document.`
        );
        setLoading(false);
        return;
      }

      try {
        const res = await viewDocumentFile(doc._id);
        if (!isSubscribed) return;

        const blob = new Blob([res.data], {
          type: res.headers['content-type'] || 'application/octet-stream',
        });

        if (TEXT_INLINE_TYPES.includes(doc.fileType)) {
          const text = await blob.text();
          if (isSubscribed) {
            setTextContent(text);
          }
        }

        activeBlobUrl = window.URL.createObjectURL(blob);
        if (isSubscribed) {
          setBlobUrl(activeBlobUrl);
        }
      } catch (err) {
        if (!isSubscribed) return;
        const status = err.response?.status;
        if (status === 404) {
          setError('Document file was not found on server disk.');
        } else if (status === 403) {
          setError('You are not authorized to view this document.');
        } else {
          setError('Failed to load document preview. Please try downloading the file.');
        }
      } finally {
        if (isSubscribed) {
          setLoading(false);
        }
      }
    };

    fetchFile();

    return () => {
      isSubscribed = false;
      if (activeBlobUrl) {
        window.URL.revokeObjectURL(activeBlobUrl);
      }
      setBlobUrl(null);
      setTextContent('');
    };
  }, [isOpen, doc?._id, doc?.fileType, doc?.extractedText]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen || !doc) return null;

  const handleDownload = async () => {
    try {
      const res = await downloadDocument(doc._id);
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.originalFilename || doc.title || 'document';
      a.click();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error('Download failed');
    }
  };

  const handleOpenNewTab = () => {
    if (blobUrl) {
      window.open(blobUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const isPdf = doc.fileType === 'pdf';
  const isImage = ['jpg', 'jpeg', 'png'].includes(doc.fileType);
  const isTextFormat = TEXT_INLINE_TYPES.includes(doc.fileType);
  const isExtractedView = EXTRACTED_INLINE_TYPES.includes(doc.fileType);
  const FormatIcon = getFileIconComponent(doc.fileType);

  const pdfViewUrl = isPdf && blobUrl ? (initialPage ? `${blobUrl}#page=${initialPage}` : blobUrl) : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1F1B16]/55 dark:bg-black/70 flex items-center justify-center p-2 sm:p-4 overflow-hidden"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${doc.title || doc.originalFilename || 'document'}`}
        className={`bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl shadow-[0_8px_24px_rgba(31,27,22,0.16)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.5)] flex flex-col w-full transition-[height,max-width] duration-200 overflow-hidden ${
          isFullscreen ? 'h-full max-h-screen' : 'h-[90vh] max-w-5xl'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-3 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE] dark:bg-[#1C2533]">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="h-8 w-8 rounded-lg bg-[#EFE9DF] dark:bg-[#232E3F] text-[#5E554A] dark:text-[#A5B1C2] flex items-center justify-center flex-shrink-0">
              {isPdf ? <FileText className="h-4 w-4" strokeWidth={1.5} /> :
                isImage ? <ImageIcon className="h-4 w-4" strokeWidth={1.5} /> :
                <FormatIcon className="h-4 w-4" strokeWidth={1.5} />}
            </div>
            <div className="min-w-0">
              <h3
                className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] text-sm sm:text-base truncate"
                title={doc.title || doc.originalFilename}
              >
                {doc.title || doc.originalFilename}
              </h3>
              <div className="flex items-center gap-2 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                <span className="text-[#1E40AF] dark:text-[#7FA4F0]">{doc.fileType?.toUpperCase()}</span>
                {initialPage && (
                  <>
                    <span>·</span>
                    <span className="bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 px-1.5 py-0.5 rounded">
                      {doc.fileType === 'pptx' ? `Slide ${initialPage}` : `p. ${initialPage}`}
                    </span>
                  </>
                )}
                {doc.pageCount && doc.pageCount > 1 && (
                  <>
                    <span>·</span>
                    <span>
                      {doc.pageCount} {doc.fileType === 'pptx' ? 'slides' : doc.fileType === 'xlsx' ? 'sections' : 'pages'}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 flex-shrink-0">
            {isImage && blobUrl && !loading && (
              <div className="flex items-center gap-0.5 sm:gap-1 mr-1 sm:mr-2 bg-[#EFE9DF] dark:bg-[#161D27] rounded-lg p-0.5 border border-[#1F1B16]/8 dark:border-[#E6EBF2]/12">
                <button
                  onClick={() => setImageScale((s) => Math.max(0.5, s - 0.25))}
                  className="p-1 hover:bg-[#FDFBF7] dark:hover:bg-[#232E3F] rounded text-[#5E554A] dark:text-[#A5B1C2] transition-colors duration-150"
                  title="Zoom out"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
                <span className="text-xs font-mono px-1 sm:px-1.5 text-[#1F1B16] dark:text-[#E8EDF4] tabular-nums">
                  {Math.round(imageScale * 100)}%
                </span>
                <button
                  onClick={() => setImageScale((s) => Math.min(3, s + 0.25))}
                  className="p-1 hover:bg-[#FDFBF7] dark:hover:bg-[#232E3F] rounded text-[#5E554A] dark:text-[#A5B1C2] transition-colors duration-150"
                  title="Zoom in"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
            )}

            {blobUrl && (
              <span className="hidden sm:inline-flex">
                <Button
                  onClick={handleOpenNewTab}
                  variant="ghost"
                  size="sm"
                  leftIcon={<ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />}
                  title="Open file in new tab"
                >
                  Popout
                </Button>
              </span>
            )}

            <Button
              onClick={handleDownload}
              variant="outline"
              size="sm"
              className="px-2 sm:px-3"
              aria-label="Download original file"
              title="Download original file"
            >
              <Download className="h-3.5 w-3.5 sm:mr-1.5" strokeWidth={1.5} />
              <span className="hidden sm:inline">Download</span>
            </Button>

            <button
              onClick={() => setIsFullscreen(!isFullscreen)}
              className="p-1.5 text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] rounded-lg hover:bg-[#EFE9DF] dark:hover:bg-[#232E3F] transition-colors duration-150"
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <Maximize2 className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>

            <button
              onClick={onClose}
              className="p-1.5 text-[#7B7266] hover:text-[#B91C1C] rounded-lg hover:bg-[#FEF2F2] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] dark:hover:bg-[#2C1619] transition-colors duration-150 ml-1"
              title="Close viewer"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Cited Snippet Alert */}
        {highlightedChunk && (
          <div className="bg-[#FEF3C7]/70 border-b border-[#B45309]/20 px-5 py-2 text-xs text-[#78350F] dark:bg-[#2A2112] dark:border-[#F59E0B]/25 dark:text-[#F5B951] flex items-start gap-2">
            <span className="font-medium flex-shrink-0">Cited excerpt:</span>
            <span className="truncate">&quot;{highlightedChunk}&quot;</span>
          </div>
        )}

        {/* Viewer Body */}
        <div className="flex-1 overflow-auto bg-[#EFE9DF]/60 dark:bg-[#0F141B] flex items-center justify-center p-3 sm:p-4">
          {loading && (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <LoadingSpinner size="lg" />
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">Loading document preview</p>
            </div>
          )}

          {!loading && error && (
            <div className="max-w-md p-6 bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#B91C1C]/20 dark:border-[#F87171]/25 shadow-sm text-center space-y-3">
              <AlertCircle className="h-8 w-8 text-[#B91C1C] dark:text-[#F88B8B] mx-auto" strokeWidth={1.5} />
              <h4 className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Preview unavailable</h4>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">{error}</p>
              <div className="pt-2 flex justify-center gap-2">
                <Button
                  onClick={handleDownload}
                  variant="primary"
                  size="sm"
                  leftIcon={<Download className="h-4 w-4" strokeWidth={1.5} />}
                >
                  Download file
                </Button>
                <Button onClick={onClose} variant="outline" size="sm">
                  Dismiss
                </Button>
              </div>
            </div>
          )}

          {!loading && !error && (
            <>
              {isPdf && pdfViewUrl && (
                <iframe
                  src={pdfViewUrl}
                  title={doc.title || 'PDF Preview'}
                  className="w-full h-full rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12"
                />
              )}

              {isImage && blobUrl && (
                <div className="w-full h-full flex items-center justify-center overflow-auto p-4">
                  <img
                    src={blobUrl}
                    alt={doc.title || 'Document Image'}
                    className="max-h-full max-w-full object-contain rounded-lg shadow-sm transition-transform duration-150"
                    style={{ transform: `scale(${imageScale})` }}
                  />
                </div>
              )}

              {isTextFormat && (
                <div className="w-full h-full bg-[#1F1B16] dark:bg-[#0B0F15] rounded-lg p-5 overflow-auto border border-transparent dark:border-[#E6EBF2]/10">
                  <pre className="text-[#F7F4EE] dark:text-[#E8EDF4] font-mono text-xs sm:text-sm whitespace-pre-wrap leading-relaxed select-text">
                    {textContent || doc.extractedText || 'Empty text document.'}
                  </pre>
                </div>
              )}

              {isExtractedView && (
                <div className="w-full h-full max-w-4xl bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-6 flex flex-col">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 mb-4 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
                    <div className="flex items-center gap-2 text-xs text-[#1E40AF] bg-[#EEF2FA] border-[#1E40AF]/20 dark:text-[#7FA4F0] dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 px-3 py-1.5 rounded-lg border">
                      <FileType className="h-4 w-4 flex-shrink-0" strokeWidth={1.5} />
                      <span>
                        Extracted text view. Download the original {doc.fileType?.toUpperCase()} to inspect full formatting and layout.
                      </span>
                    </div>
                    <Button
                      onClick={handleDownload}
                      variant="outline"
                      size="sm"
                      leftIcon={<Download className="h-3.5 w-3.5" strokeWidth={1.5} />}
                    >
                      Download {doc.fileType?.toUpperCase()}
                    </Button>
                  </div>
                  <div className="flex-1 overflow-auto bg-[#F7F4EE] dark:bg-[#0F141B] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 p-4 rounded-lg">
                    <pre className="text-[#1F1B16] dark:text-[#E8EDF4] font-sans text-sm whitespace-pre-wrap leading-relaxed select-text">
                      {textContent}
                    </pre>
                  </div>
                </div>
              )}

              {!isPdf && !isImage && !isTextFormat && !isExtractedView && (
                <div className="max-w-lg p-6 bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 text-center space-y-3">
                  <File className="h-8 w-8 text-[#7B7266] dark:text-[#7D8A9C] mx-auto" strokeWidth={1.5} />
                  <h4 className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                    Inline preview not supported for {doc.fileType?.toUpperCase() || 'this format'}
                  </h4>
                  <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                    {doc.extractedText
                      ? doc.extractedText.slice(0, 400) + (doc.extractedText.length > 400 ? '...' : '')
                      : 'Download the original file to inspect it on your device.'}
                  </p>
                  <div className="pt-2 flex justify-center gap-2">
                    <Button
                      onClick={handleDownload}
                      variant="primary"
                      size="sm"
                      leftIcon={<Download className="h-4 w-4" strokeWidth={1.5} />}
                    >
                      Download file
                    </Button>
                    <Button onClick={onClose} variant="outline" size="sm">
                      Close
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default DocumentPreviewModal;
