import { useEffect, useRef, useState } from 'react';
import {
  Highlighter,
  StickyNote,
  Square,
  MousePointer,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Trash2,
  Download,
  Loader,
} from 'lucide-react';
import Button from '../common/Button';
import { viewDocumentFile } from '../../api/documentApi';
import {
  createPdfAnnotation,
  deletePdfAnnotation,
  updatePdfAnnotation,
} from '../../api/studioApi';
import toast from 'react-hot-toast';

const COLORS = [
  { hex: '#FEF08A', label: 'Yellow' },
  { hex: '#BBF7D0', label: 'Green' },
  { hex: '#BFDBFE', label: 'Blue' },
  { hex: '#FBCFE8', label: 'Pink' },
  { hex: '#FED7AA', label: 'Orange' },
];

const PdfAnnotationViewer = ({
  documentId,
  annotations = [],
  onAnnotationsChange,
  onExportAnnotatedPdf,
  exporting = false,
}) => {
  const [pdfDoc, setPdfDoc] = useState(null);
  const [numPages, setNumPages] = useState(1);
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(0.95);
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [pdfError, setPdfError] = useState('');

  const [tool, setTool] = useState('highlight'); // 'select' | 'highlight' | 'area' | 'text'
  const [color, setColor] = useState('#FEF08A');
  const [draftComment, setDraftComment] = useState('');
  const [dragBox, setDragBox] = useState(null);
  const [editingAnnId, setEditingAnnId] = useState(null);
  const [editingCommentText, setEditingCommentText] = useState('');

  const canvasRef = useRef(null);
  const overlayRef = useRef(null);
  const dragStartRef = useRef(null);
  const renderTaskRef = useRef(null);

  useEffect(() => {
    let active = true;
    let loadingTask = null;

    const loadPdf = async () => {
      if (typeof window === 'undefined') return;
      setLoadingPdf(true);
      setPdfError('');
      try {
        const [pdfjsLib, fileRes] = await Promise.all([
          import('pdfjs-dist'),
          viewDocumentFile(documentId),
        ]);
        if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
            'pdfjs-dist/build/pdf.worker.min.mjs',
            import.meta.url
          ).toString();
        }
        const arrayBuf = await fileRes.data.arrayBuffer();
        loadingTask = pdfjsLib.getDocument({ data: arrayBuf });
        const doc = await loadingTask.promise;
        if (!active) {
          doc.destroy().catch(() => {});
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages || 1);
      } catch (err) {
        if (active) {
          setPdfError(err?.message || 'Unable to load PDF preview');
        }
      } finally {
        if (active) setLoadingPdf(false);
      }
    };

    loadPdf();
    return () => {
      active = false;
      if (loadingTask && typeof loadingTask.destroy === 'function') {
        loadingTask.destroy().catch(() => {});
      }
    };
  }, [documentId]);

  useEffect(() => {
    return () => {
      if (pdfDoc && typeof pdfDoc.destroy === 'function') {
        pdfDoc.destroy().catch(() => {});
      }
    };
  }, [pdfDoc]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return undefined;
    let cancelled = false;

    const renderPage = async () => {
      try {
        if (renderTaskRef.current && typeof renderTaskRef.current.cancel === 'function') {
          renderTaskRef.current.cancel();
        }
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled || !canvasRef.current) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const task = page.render({ canvasContext: context, viewport });
        renderTaskRef.current = task;
        await task.promise;
      } catch (err) {
        if (err?.name !== 'RenderingCancelledException' && !cancelled) {
          setPdfError(err?.message || 'PDF page render failed');
        }
      }
    };

    renderPage();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, scale]);

  const toNormalizedPoint = (clientX, clientY) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const handleOverlayMouseDown = (e) => {
    if (tool === 'select') return;
    const pt = toNormalizedPoint(e.clientX, e.clientY);
    if (tool === 'text') {
      handleSaveNewAnnotation({
        type: 'text',
        coordinates: { x: pt.x, y: pt.y, width: 0.04, height: 0.03 },
        comment: draftComment.trim() || 'Note',
      });
      return;
    }
    dragStartRef.current = pt;
    setDragBox({ x: pt.x, y: pt.y, width: 0.005, height: 0.005 });
  };

  const handleOverlayMouseMove = (e) => {
    if (!dragStartRef.current) return;
    const pt = toNormalizedPoint(e.clientX, e.clientY);
    const start = dragStartRef.current;
    const x = Math.min(start.x, pt.x);
    const y = Math.min(start.y, pt.y);
    const width = Math.max(0.008, Math.abs(pt.x - start.x));
    const height = Math.max(0.008, Math.abs(pt.y - start.y));
    setDragBox({ x, y, width, height });
  };

  const handleOverlayMouseUp = () => {
    if (!dragStartRef.current || !dragBox) {
      dragStartRef.current = null;
      return;
    }
    const finalBox = { ...dragBox };
    dragStartRef.current = null;
    setDragBox(null);
    if (finalBox.width < 0.01 && finalBox.height < 0.01) return;

    handleSaveNewAnnotation({
      type: tool === 'area' ? 'area' : 'highlight',
      coordinates: {
        ...finalBox,
        rects: [finalBox],
      },
      comment: draftComment.trim(),
    });
  };

  const handleSaveNewAnnotation = async ({ type, coordinates, comment = '', selectedText = '' }) => {
    try {
      const res = await createPdfAnnotation(documentId, {
        pageNumber,
        type,
        color,
        coordinates,
        selectedText,
        comment,
      });
      const created = res.data?.data?.annotation;
      if (created && onAnnotationsChange) {
        onAnnotationsChange([...annotations, created]);
      }
      setDraftComment('');
      toast.success('Annotation saved');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to save annotation');
    }
  };

  const handleSaveEditedComment = async (annId) => {
    try {
      const res = await updatePdfAnnotation(documentId, annId, {
        comment: editingCommentText,
      });
      const updated = res.data?.data;
      if (updated && onAnnotationsChange) {
        onAnnotationsChange(annotations.map((a) => (a._id === annId ? updated : a)));
      }
      setEditingAnnId(null);
      toast.success('Comment updated');
    } catch {
      toast.error('Failed to update comment');
    }
  };

  const handleDeleteAnnotation = async (annId) => {
    try {
      await deletePdfAnnotation(documentId, annId);
      if (onAnnotationsChange) {
        onAnnotationsChange(annotations.filter((a) => a._id !== annId));
      }
      toast.success('Annotation deleted');
    } catch {
      toast.error('Failed to delete annotation');
    }
  };

  const pageAnnotations = annotations.filter((a) => Number(a.pageNumber) === Number(pageNumber));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div className="lg:col-span-2 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl overflow-hidden shadow-sm">
        {/* PDF Annotation Toolbar */}
        <div
          role="toolbar"
          aria-label="PDF annotation tools"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10"
        >
          <div role="group" aria-label="Annotation tools" className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setTool('select')}
              aria-pressed={tool === 'select' ? 'true' : 'false'}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
                tool === 'select' ? 'bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]' : 'text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]'
              }`}
            >
              <MousePointer className="h-3.5 w-3.5" aria-hidden="true" />
              Select
            </button>
            <button
              type="button"
              onClick={() => setTool('highlight')}
              aria-pressed={tool === 'highlight' ? 'true' : 'false'}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
                tool === 'highlight' ? 'bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]' : 'text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]'
              }`}
            >
              <Highlighter className="h-3.5 w-3.5" aria-hidden="true" />
              Highlight
            </button>
            <button
              type="button"
              onClick={() => setTool('area')}
              aria-pressed={tool === 'area' ? 'true' : 'false'}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
                tool === 'area' ? 'bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]' : 'text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]'
              }`}
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              Area
            </button>
            <button
              type="button"
              onClick={() => setTool('text')}
              aria-pressed={tool === 'text' ? 'true' : 'false'}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
                tool === 'text' ? 'bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]' : 'text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]'
              }`}
            >
              <StickyNote className="h-3.5 w-3.5" aria-hidden="true" />
              Note
            </button>
          </div>

          <div role="group" aria-label="Highlight color" className="flex items-center gap-1.5">
            {COLORS.map((c) => (
              <button
                key={c.hex}
                type="button"
                onClick={() => setColor(c.hex)}
                aria-label={`${c.label} color`}
                aria-pressed={color === c.hex ? 'true' : 'false'}
                style={{ backgroundColor: c.hex }}
                className={`h-5 w-5 rounded-full border ${
                  color === c.hex ? 'ring-2 ring-[#1E40AF] border-[#1F1B16]' : 'border-[#1F1B16]/25'
                }`}
              />
            ))}
          </div>

          <div role="group" aria-label="Page and zoom" className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
              disabled={pageNumber <= 1}
              aria-label="Previous PDF page"
              className="p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F] disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="text-xs font-mono text-[#1F1B16] dark:text-[#E8EDF4] tabular-nums">
              {pageNumber} / {numPages}
            </span>
            <button
              type="button"
              onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
              disabled={pageNumber >= numPages}
              aria-label="Next PDF page"
              className="p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F] disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))}
              aria-label="Zoom out"
              className="p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
            >
              <ZoomOut className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setScale((s) => Math.min(2.0, +(s + 0.15).toFixed(2)))}
              aria-label="Zoom in"
              className="p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
            >
              <ZoomIn className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="px-3 py-2 bg-[#EFE9DF]/45 dark:bg-[#111720] border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={draftComment}
            onChange={(e) => setDraftComment(e.target.value)}
            placeholder={tool === 'text' ? 'Type note text before clicking PDF page...' : 'Optional comment to attach to your next highlight/area...'}
            maxLength={2000}
            aria-label="Draft annotation comment"
            className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
          />
          {tool !== 'select' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                handleSaveNewAnnotation({
                  type: tool,
                  coordinates:
                    tool === 'text'
                      ? { x: 0.72, y: 0.14, width: 0.04, height: 0.03 }
                      : { x: 0.1, y: 0.14, width: 0.45, height: 0.05, rects: [{ x: 0.1, y: 0.14, width: 0.45, height: 0.05 }] },
                  comment: draftComment.trim() || (tool === 'text' ? 'Note' : `${tool} annotation`),
                })
              }
            >
              Add {tool} on page {pageNumber}
            </Button>
          )}
          {onExportAnnotatedPdf && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={exporting}
              onClick={onExportAnnotatedPdf}
              leftIcon={<Download className="h-3.5 w-3.5" />}
            >
              {exporting ? 'Exporting...' : 'Export annotated PDF'}
            </Button>
          )}
        </div>

        <div className="p-4 bg-[#E7E0D3]/45 dark:bg-[#0B0F15] overflow-auto max-h-[660px]">
          {loadingPdf ? (
            <div className="py-20 flex items-center justify-center gap-2 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
              <Loader className="h-4 w-4 animate-spin" />
              Rendering PDF canvas...
            </div>
          ) : pdfError ? (
            <div className="py-12 text-center text-sm text-[#B91C1C] dark:text-[#F88B8B]">{pdfError}</div>
          ) : (
            <div
              className="relative mx-auto w-fit shadow-md bg-white select-none"
              style={{ cursor: tool === 'select' ? 'default' : 'crosshair' }}
            >
              <canvas ref={canvasRef} className="block" />
              <div
                ref={overlayRef}
                role="region"
                tabIndex={0}
                aria-label={`PDF page ${pageNumber} annotation canvas`}
                onMouseDown={handleOverlayMouseDown}
                onMouseMove={handleOverlayMouseMove}
                onMouseUp={handleOverlayMouseUp}
                className="absolute inset-0 focus:outline-none"
              >
                {pageAnnotations.map((ann) => {
                  const box = ann.coordinates || {};
                  const style = {
                    left: `${(box.x || 0) * 100}%`,
                    top: `${(box.y || 0) * 100}%`,
                    width: `${(box.width || 0.04) * 100}%`,
                    height: `${(box.height || 0.03) * 100}%`,
                    backgroundColor: ann.type === 'area' ? `${ann.color}40` : `${ann.color}88`,
                    border: ann.type === 'area' ? `2px solid ${ann.color}` : '1px solid rgba(31,27,22,0.2)',
                  };
                  return (
                    <div
                      key={ann._id}
                      style={style}
                      title={ann.comment || ann.selectedText || `${ann.type} annotation`}
                      className="absolute rounded-sm pointer-events-none"
                    >
                      {ann.type === 'text' && (
                        <span className="inline-flex items-center justify-center h-5 w-5 rounded-full bg-[#1F1B16] text-white text-[10px] font-bold">
                          N
                        </span>
                      )}
                    </div>
                  );
                })}
                {dragBox && (
                  <div
                    style={{
                      left: `${dragBox.x * 100}%`,
                      top: `${dragBox.y * 100}%`,
                      width: `${dragBox.width * 100}%`,
                      height: `${dragBox.height * 100}%`,
                      backgroundColor: `${color}66`,
                      border: `1.5px dashed #1E40AF`,
                    }}
                    className="absolute pointer-events-none"
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Annotations Sidebar */}
      <aside
        aria-label="PDF annotations list"
        className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-4 space-y-3 shadow-sm h-fit"
      >
        <div className="flex items-center justify-between border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 pb-2">
          <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
            Annotations ({annotations.length})
          </h3>
          <span className="text-[11px] text-[#7B7266] dark:text-[#7D8A9C]">Original PDF preserved</span>
        </div>

        {annotations.length === 0 ? (
          <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] leading-relaxed">
            Select Highlight, Area, or Note above and drag/click on the PDF page to add persistent annotations.
          </p>
        ) : (
          <ul className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
            {annotations.map((ann) => (
              <li
                key={ann._id}
                className="p-3 rounded-xl bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setPageNumber(ann.pageNumber || 1)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1E40AF] dark:text-[#7FA4F0] hover:underline"
                  >
                    <span
                      style={{ backgroundColor: ann.color || '#FEF08A' }}
                      className="h-3 w-3 rounded-full border border-[#1F1B16]/25"
                    />
                    Page {ann.pageNumber} · {ann.type}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteAnnotation(ann._id)}
                    aria-label="Delete annotation"
                    className="p-1 text-[#7B7266] hover:text-[#B91C1C] dark:hover:text-[#F88B8B]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {editingAnnId === ann._id ? (
                  <div className="space-y-1.5">
                    <textarea
                      value={editingCommentText}
                      onChange={(e) => setEditingCommentText(e.target.value)}
                      rows={2}
                      className="w-full p-2 rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
                    />
                    <div className="flex gap-1.5">
                      <Button type="button" size="sm" onClick={() => handleSaveEditedComment(ann._id)}>
                        Save
                      </Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setEditingAnnId(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <p className="text-xs text-[#1F1B16] dark:text-[#E8EDF4] whitespace-pre-wrap">
                      {ann.comment || <span className="italic text-[#7B7266]">No comment</span>}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAnnId(ann._id);
                        setEditingCommentText(ann.comment || '');
                      }}
                      className="text-[11px] text-[#5E554A] hover:underline dark:text-[#A5B1C2] mt-1"
                    >
                      Edit comment
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
};

export default PdfAnnotationViewer;
