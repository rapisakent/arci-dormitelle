import React from 'react';

interface PaginationControlsProps {
  page: number;
  pageSize?: number;
  totalItems: number;
  onPageChange: (nextPage: number) => void;
}

export const PaginationControls: React.FC<PaginationControlsProps> = ({
  page,
  pageSize = 10,
  totalItems,
  onPageChange,
}) => {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems <= pageSize) return null;

  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EBE1D4] px-4 py-3 text-[13px] text-[#3B2A22]">
      <span className="font-mono tabular-nums">
        Showing {start}–{end} of {totalItems}
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPageChange(safePage - 1)}
          disabled={safePage <= 1}
          className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-medium text-[#3B2A22] hover:bg-[#F3EADF] disabled:cursor-not-allowed disabled:opacity-45"
        >
          Previous
        </button>
        <span className="px-1 font-mono text-[13px] font-medium tabular-nums text-[#3B2A22]">
          {safePage}/{totalPages}
        </span>
        <button
          type="button"
          onClick={() => onPageChange(safePage + 1)}
          disabled={safePage >= totalPages}
          className="rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-medium text-[#3B2A22] hover:bg-[#F3EADF] disabled:cursor-not-allowed disabled:opacity-45"
        >
          Next
        </button>
      </div>
    </div>
  );
};
