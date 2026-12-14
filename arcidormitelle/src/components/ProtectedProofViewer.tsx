import React, { useEffect, useState } from 'react';
import { FileText, X } from 'lucide-react';

interface ProtectedProofViewerProps {
  proofUrl: string | null | undefined;
  token: string | null | undefined;
  alt?: string;
}

export const ProtectedProofViewer: React.FC<ProtectedProofViewerProps> = ({
  proofUrl,
  token,
  alt = 'Payment proof',
}) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [isPdf, setIsPdf] = useState(false);
  const [error, setError] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  useEffect(() => {
    if (!proofUrl) {
      setBlobUrl(null);
      return;
    }
    const isProtectedPath =
      proofUrl.startsWith('/api/files/proofs/') || proofUrl.startsWith('/uploads/proofs/');
    setIsPdf(proofUrl.toLowerCase().endsWith('.pdf'));

    if (!isProtectedPath) {
      setBlobUrl(proofUrl);
      return;
    }
    if (!token) {
      setError(true);
      return;
    }

    let revoked = false;
    let localUrl: string | null = null;
    setError(false);

    fetch(proofUrl, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load receipt');
        const contentType = res.headers.get('content-type') || '';
        const blob = await res.blob();
        if (contentType.includes('pdf') || blob.type === 'application/pdf') {
          setIsPdf(true);
        }
        localUrl = URL.createObjectURL(blob);
        if (!revoked) setBlobUrl(localUrl);
      })
      .catch(() => {
        if (!revoked) setError(true);
      });

    return () => {
      revoked = true;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [proofUrl, token]);

  if (!proofUrl) return null;
  if (error) {
    return (
      <span className="text-[13px] font-medium text-[#3B2A22]">Receipt preview unavailable</span>
    );
  }
  if (!blobUrl) {
    return <span className="text-[13px] text-[#3B2A22]">Loading receipt...</span>;
  }

  if (isPdf) {
    return (
      <a
        href={blobUrl}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-3 py-1.5 text-[13px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
      >
        <FileText className="h-3.5 w-3.5 text-[#8A6249]" />
        Open PDF receipt
      </a>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setZoomOpen(true)}
        className="group relative overflow-hidden rounded-[10px] border border-[#EBE1D4] bg-[#FBF8F3] text-left"
      >
        <img
          src={blobUrl}
          alt={alt}
          className="h-20 w-28 object-cover transition-opacity group-hover:opacity-90"
        />
        <span className="block bg-white px-2 py-1 text-[12px] font-medium text-[#3B2A22]">
          View receipt
        </span>
      </button>

      {zoomOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#3B2A22]/65 p-4"
          onClick={() => setZoomOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="relative max-h-[90vh] max-w-2xl overflow-hidden rounded-[16px] border border-[#EBE1D4] bg-white p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between border-b border-[#EBE1D4] pb-2.5">
              <span className="font-display text-[18px] font-semibold text-[#3B2A22]">{alt}</span>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                className="rounded-[10px] p-1.5 text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
                aria-label="Close receipt preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={blobUrl}
              alt={alt}
              className="max-h-[75vh] w-auto rounded-[10px] object-contain"
            />
          </div>
        </div>
      )}
    </>
  );
};
