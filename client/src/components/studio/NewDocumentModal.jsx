import { useState } from 'react';
import { FileText, FileSpreadsheet, FileCode, FilePlus2, Table } from 'lucide-react';
import Modal from '../common/Modal';
import Button from '../common/Button';
import { createStudioDocument } from '../../api/studioApi';
import toast from 'react-hot-toast';

const FORMAT_OPTIONS = [
  {
    id: 'docx',
    label: 'Rich Document (.docx)',
    description: 'Headings, formatting, tables, lists, and DOCX/PDF export',
    icon: FileText,
  },
  {
    id: 'md',
    label: 'Markdown (.md)',
    description: 'Structured writing with live split preview',
    icon: FileCode,
  },
  {
    id: 'txt',
    label: 'Plain Text (.txt)',
    description: 'Clean distraction-free notes and drafts',
    icon: FilePlus2,
  },
  {
    id: 'csv',
    label: 'CSV Table (.csv)',
    description: 'Structured tabular grid with CSV/XLSX export',
    icon: Table,
  },
  {
    id: 'xlsx',
    label: 'Spreadsheet (.xlsx)',
    description: 'Multi-sheet workbook editor with formula preservation',
    icon: FileSpreadsheet,
  },
];

const NewDocumentModal = ({ isOpen, onClose, folders = [], onCreated }) => {
  const [title, setTitle] = useState('');
  const [fileType, setFileType] = useState('docx');
  const [folderId, setFolderId] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = title.trim() || 'Untitled Document';
    setCreating(true);
    setError('');
    try {
      const res = await createStudioDocument({
        title: trimmed,
        fileType,
        ...(folderId ? { folderId } : {}),
      });
      const createdDoc = res.data?.data?.document;
      toast.success('Document created');
      setTitle('');
      setFolderId('');
      if (onCreated && createdDoc) {
        onCreated(createdDoc);
      }
      if (onClose) onClose();
    } catch (err) {
      const msg = err?.response?.data?.message || 'Failed to create document';
      setError(msg);
      toast.error(msg);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Create new document" size="md">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="studio-new-title"
            className="block text-[13px] font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-1.5"
          >
            Document title
          </label>
          <input
            id="studio-new-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., Q3 Research Notes"
            maxLength={200}
            className="w-full px-3.5 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
          />
        </div>

        <div>
          <span className="block text-[13px] font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-1.5">
            Format
          </span>
          <div className="grid grid-cols-1 gap-2">
            {FORMAT_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const selected = fileType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFileType(opt.id)}
                  className={`flex items-start gap-3 p-3 rounded-xl border text-left transition-colors ${
                    selected
                      ? 'bg-[#EEF2FA] border-[#1E40AF]/35 dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/45'
                      : 'bg-[#F7F4EE] border-[#1F1B16]/10 hover:bg-[#EFE9DF] dark:bg-[#1C2533] dark:border-[#E6EBF2]/12 dark:hover:bg-[#232E3F]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 mt-0.5 flex-shrink-0 ${
                      selected ? 'text-[#1E40AF] dark:text-[#7FA4F0]' : 'text-[#7B7266] dark:text-[#7D8A9C]'
                    }`}
                    strokeWidth={1.5}
                  />
                  <div>
                    <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{opt.label}</p>
                    <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-0.5">{opt.description}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {folders.length > 0 && (
          <div>
            <label
              htmlFor="studio-new-folder"
              className="block text-[13px] font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-1.5"
            >
              Folder (optional)
            </label>
            <select
              id="studio-new-folder"
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
              className="w-full px-3.5 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4]"
            >
              <option value="">Unfiled</option>
              {folders.map((f) => (
                <option key={f._id} value={f._id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {error && (
          <p className="text-xs text-[#B91C1C] dark:text-[#F88B8B]">{error}</p>
        )}

        <div className="flex justify-end gap-2.5 pt-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={creating}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={creating}>
            {creating ? 'Creating...' : 'Create & open Studio'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

export default NewDocumentModal;
