import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  initialReason?: string;
  saving?: boolean;
  error?: string | null;
  onConfirm: (reason?: string) => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  requireReason = false,
  reasonLabel = 'Reason',
  reasonPlaceholder = 'Enter reason',
  initialReason = '',
  saving = false,
  error = null,
  onConfirm,
  onCancel,
}) => {
  const [reason, setReason] = useState(initialReason);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setReason(initialReason);
      setLocalError(null);
    }
  }, [open, initialReason]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (requireReason && !reason.trim()) {
      setLocalError('Please enter a reason before continuing.');
      return;
    }
    setLocalError(null);
    void onConfirm(requireReason ? reason.trim() : undefined);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/45 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-[16px] border border-[#EBE1D4] bg-white p-6">
        <div className="flex items-start justify-between gap-4">
          <h3 className="font-display text-[20px] font-semibold text-[#3B2A22]">{title}</h3>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-[10px] p-1.5 text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22] disabled:opacity-50"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-3 space-y-4">
          <p className="text-[15px] leading-relaxed text-[#3B2A22]">{message}</p>

          {requireReason && (
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-[#3B2A22]">
                {reasonLabel} <span className="text-[#8F3A26]">*</span>
              </label>
              <textarea
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={reasonPlaceholder}
                className="w-full rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-2 text-[15px] text-[#3B2A22] focus:border-[#3B2A22] focus:outline-none"
                required
              />
            </div>
          )}

          {(localError || error) && (
            <div className="rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC] px-3.5 py-2.5 text-[14px] font-medium text-[#3B2A22]">
              {localError || error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={saving}
              className="rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF] disabled:opacity-50"
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={saving}
              className={`rounded-[10px] px-4 py-2 text-[14px] font-semibold disabled:opacity-60 ${
                tone === 'danger'
                  ? 'border border-[#E6BFB1] bg-[#F3D6CC] text-[#3B2A22] hover:bg-[#EBC4B6]'
                  : 'bg-[#3B2A22] text-white hover:bg-[#2D201A]'
              }`}
            >
              {saving ? 'Saving...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
