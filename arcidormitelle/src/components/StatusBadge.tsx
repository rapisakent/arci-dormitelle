import React from 'react';

type BadgeTone = 'success' | 'waiting' | 'problem' | 'neutral' | 'primary';

const TONE_CLASSES: Record<BadgeTone, string> = {
  success: 'border-[#D2DEC0] bg-[#E3EAD3] text-[#3B2A22]',
  waiting: 'border-[#E8CE9F] bg-[#F6E3C2] text-[#3B2A22]',
  problem: 'border-[#E6BFB1] bg-[#F3D6CC] text-[#3B2A22]',
  neutral: 'border-[#DDD0BF] bg-[#EADCCB] text-[#3B2A22]',
  primary: 'border-[#DDD0BF] bg-[#EADCCB] text-[#3B2A22]',
};

interface StatusBadgeProps {
  label: string;
  tone?: BadgeTone;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ label, tone = 'neutral' }) => {
  return (
    <span
      className={`inline-flex items-center rounded-[99px] border px-2.5 py-0.5 text-[12px] font-semibold tracking-[0.01em] whitespace-nowrap ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
};

export function getRoomStatusBadge(status: string, bedsFree: number): { label: string; tone: BadgeTone } {
  if (status === 'closed') return { label: 'Archived', tone: 'neutral' };
  if (status === 'maintenance') return { label: 'Under maintenance', tone: 'waiting' };
  if (bedsFree <= 0) return { label: 'Full', tone: 'neutral' };
  return { label: 'Available', tone: 'success' };
}

export function getApplicationStatusBadge(status: string): { label: string; tone: BadgeTone } {
  if (status === 'approved') return { label: 'Approved', tone: 'success' };
  if (status === 'rejected') return { label: 'Rejected', tone: 'problem' };
  if (status === 'cancelled') return { label: 'Cancelled', tone: 'neutral' };
  return { label: 'Pending', tone: 'waiting' };
}

export function getBillStatusBadge(status: string): { label: string; tone: BadgeTone } {
  if (status === 'paid') return { label: 'Paid', tone: 'success' };
  if (status === 'partial') return { label: 'Partial', tone: 'waiting' };
  if (status === 'for_verification') return { label: 'Pending', tone: 'waiting' };
  if (status === 'overdue') return { label: 'Overdue', tone: 'problem' };
  if (status === 'void') return { label: 'Void', tone: 'neutral' };
  return { label: 'Unpaid', tone: 'neutral' };
}

export function getProofStatusBadge(status: string): { label: string; tone: BadgeTone } {
  if (status === 'approved') return { label: 'Approved', tone: 'success' };
  if (status === 'rejected') return { label: 'Rejected', tone: 'problem' };
  if (status === 'voided') return { label: 'Voided', tone: 'neutral' };
  return { label: 'Pending', tone: 'waiting' };
}

export function getTicketStatusBadge(status: string): { label: string; tone: BadgeTone } {
  if (status === 'in_progress') return { label: 'In progress', tone: 'waiting' };
  if (status === 'resolved' || status === 'closed') return { label: 'Resolved', tone: 'success' };
  if (status === 'cancelled') return { label: 'Cancelled', tone: 'neutral' };
  return { label: 'Open', tone: 'primary' };
}
