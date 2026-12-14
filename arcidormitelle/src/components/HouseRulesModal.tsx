import { useEffect, useState } from 'react';
import { FileText, Scale, ShieldCheck, X } from 'lucide-react';
import type { DormitorySettings } from '../types';
import { getAppName } from '../lib/config';

interface HouseRulesModalProps {
  open: boolean;
  initialSection?: 'rules' | 'privacy';
  settings?: DormitorySettings | null;
  onClose: () => void;
}

export function HouseRulesModal({
  open,
  initialSection = 'rules',
  settings,
  onClose,
}: HouseRulesModalProps) {
  const [section, setSection] = useState<'rules' | 'privacy'>(initialSection);

  useEffect(() => {
    if (open) {
      setSection(initialSection);
    }
  }, [open, initialSection]);

  if (!open) return null;

  const businessName = settings?.businessName || getAppName();
  const address = settings?.address || '';
  const contactEmail = settings?.email || '';
  const contactNumber = settings?.contactNumber || '';
  const dueDay = settings?.dueDay || 5;

  const parsedHouseRules = (
    settings?.houseRules ||
    '1. Quiet hours run from 10:00 PM to 6:00 AM.\n2. Visitors are welcome in common areas from 8:00 AM to 8:00 PM.\n3. Smoking, vaping, and unauthorized appliances are prohibited.'
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#3B2A22]/55 p-0 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Resident Occupancy Agreement, House Rules, and Privacy Notice"
        className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[16px] border border-[#EBE1D4] bg-white sm:max-w-2xl sm:rounded-[16px]"
      >
        {/* Document Masthead */}
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[#EBE1D4] bg-[#FBF8F3] px-6 py-5">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 rounded-[99px] border border-[#DDD0BF] bg-[#EADCCB] px-2.5 py-0.5 text-[12px] font-semibold text-[#3B2A22]">
              <Scale className="h-3.5 w-3.5 text-[#8A6249]" />
              Official Residency Policy
            </div>
            <h2 className="mt-2 font-display text-[22px] font-semibold text-[#3B2A22]">
              Resident Occupancy Agreement &amp; House Rules
            </h2>
            <p className="mt-0.5 text-[13px] text-[#3B2A22]">
              {businessName}
              {address ? ` · ${address}` : ''}
              {contactNumber ? (
                <>
                  {' '}
                  · <span className="font-mono">{contactNumber}</span>
                </>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-[10px] border border-[#EBE1D4] bg-white text-[#8A6249] hover:bg-[#F3EADF] hover:text-[#3B2A22]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Section Switcher */}
        <div className="shrink-0 border-b border-[#EBE1D4] bg-white px-6 py-3">
          <div className="grid grid-cols-2 gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] p-1">
            <button
              type="button"
              onClick={() => setSection('rules')}
              className={`flex min-h-[38px] items-center justify-center gap-2 rounded-[99px] px-3 py-1.5 text-[13px] font-semibold transition-colors ${
                section === 'rules'
                  ? 'bg-white text-[#3B2A22]'
                  : 'text-[#3B2A22] hover:bg-white/50'
              }`}
            >
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#8A6249]" />
              House Rules
            </button>
            <button
              type="button"
              onClick={() => setSection('privacy')}
              className={`flex min-h-[38px] items-center justify-center gap-2 rounded-[99px] px-3 py-1.5 text-[13px] font-semibold transition-colors ${
                section === 'privacy'
                  ? 'bg-white text-[#3B2A22]'
                  : 'text-[#3B2A22] hover:bg-white/50'
              }`}
            >
              <FileText className="h-4 w-4 shrink-0 text-[#8A6249]" />
              Terms &amp; Privacy Notice
            </button>
          </div>
        </div>

        {/* Document Body */}
        <div className="pb-safe space-y-5 overflow-y-auto bg-white p-6 text-[15px] leading-relaxed text-[#3B2A22]">
          {section === 'rules' ? (
            <div className="space-y-4">
              <div className="rounded-[16px] border border-[#EBE1D4] bg-[#FBF8F3] p-5">
                <h3 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                  Standard Property Conduct &amp; Quiet Hours
                </h3>
                <p className="mt-1 text-[13px] text-[#8A6249]">
                  Applicable to all studios, dormitories, shared corridors, and study areas.
                </p>
                <ol className="mt-4 divide-y divide-[#EBE1D4] border-t border-[#EBE1D4]">
                  {parsedHouseRules.map((line, index) => (
                    <li key={index} className="flex items-baseline gap-3 py-3 text-[15px] text-[#3B2A22]">
                      <span className="font-mono text-[13px] font-medium tabular-nums text-[#8A6249]">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span>{line.replace(/^\d+[.)]\s*/, '')}</span>
                    </li>
                  ))}
                </ol>
              </div>
              {settings?.paymentInstructions && (
                <div className="rounded-[16px] border border-[#EBE1D4] bg-white p-5">
                  <h3 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                    Official Payment Channels
                  </h3>
                  <p className="mt-2 whitespace-pre-line text-[15px] leading-relaxed text-[#3B2A22]">
                    {settings.paymentInstructions}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-[10px] border border-[#EBE1D4] bg-[#F3EADF] px-4 py-3 text-[13px] text-[#3B2A22]">
                This Resident Occupancy Agreement governs room applications, residency conduct, billing obligations, and personal data handling under Republic Act No. 10173 (Philippine Data Privacy Act of 2012).
              </div>

              <div className="divide-y divide-[#EBE1D4] rounded-[16px] border border-[#EBE1D4] bg-white">
                <div className="p-5">
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-mono text-[13px] font-medium text-[#8A6249]">ART. 01</span>
                    <h4 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Eligibility, Verification &amp; Account Accuracy
                    </h4>
                  </div>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-[#3B2A22]">
                    Applicants affirm that all submitted identification details, active mobile numbers, email addresses, and emergency contacts are complete and truthful. Residents under eighteen (18) years of age must provide verified parent or legal guardian contact details prior to check-in.
                  </p>
                </div>

                <div className="p-5">
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-mono text-[13px] font-medium text-[#8A6249]">ART. 02</span>
                    <h4 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Applications, Pre-Registration &amp; Bed Assignment
                    </h4>
                  </div>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-[#3B2A22]">
                    Submitting an online room application does not establish a binding lease until reviewed and approved by management. Bed assignments are strictly non-transferable; subleasing or unauthorized room changes are prohibited.
                  </p>
                </div>

                <div className="p-5">
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-mono text-[13px] font-medium text-[#8A6249]">ART. 03</span>
                    <h4 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Monthly Rent, Utilities &amp; Payment Verification
                    </h4>
                  </div>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-[#3B2A22]">
                    Rent and shared electricity charges fall due according to the active 30-day cycle or monthly billing schedule (due day <span className="font-mono font-medium">{dueDay}</span>). Electronic transfers require clear receipt uploads showing the reference number and remain pending until verified by administration.
                  </p>
                </div>

                <div className="p-5">
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-mono text-[13px] font-medium text-[#8A6249]">ART. 04</span>
                    <h4 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Security Deposit &amp; Move-Out Clearance
                    </h4>
                  </div>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-[#3B2A22]">
                    Security deposits and advance credits are applied toward unpaid balances or documented fixture damages. Eligible refunds are settled only after formal move-out notice, physical room clearance, and key return.
                  </p>
                </div>

                <div className="p-5">
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-mono text-[13px] font-medium text-[#8A6249]">ART. 05</span>
                    <h4 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Safety, Appliances &amp; Resident Conduct
                    </h4>
                  </div>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-[#3B2A22]">
                    Residents must observe posted quiet hours, visitor limits, sanitation standards, and electrical safety rules. Repeated or severe breaches may result in termination of tenancy.
                  </p>
                </div>

                <div className="p-5">
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-mono text-[13px] font-medium text-[#8A6249]">ART. 06</span>
                    <h4 className="font-display text-[18px] font-semibold text-[#3B2A22]">
                      Data Privacy Notice (Republic Act No. 10173)
                    </h4>
                  </div>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-[#3B2A22]">
                    Personal records, verification codes, receipts, and maintenance images are held strictly confidential for residency, billing, and safety administration.
                    {contactEmail
                      ? ` For privacy requests, contact ${contactEmail}.`
                      : ' For privacy requests, contact property management through your resident portal.'}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end border-t border-[#EBE1D4] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-[10px] bg-[#3B2A22] px-5 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
