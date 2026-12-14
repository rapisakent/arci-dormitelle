import { Building2 } from 'lucide-react';
import { getAppName } from '../lib/config';

interface BrandMarkProps {
  variant?: 'horizontal' | 'compact';
  lightText?: boolean;
  appName?: string;
  className?: string;
}

const DEFAULT_LOGO_URL = '/assets/aistudio/arcis-logo-transparent_6715f29a.png';
const CUSTOM_LOGO_URL = (
  ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_APP_LOGO_URL || '').trim()
);

export function BrandMark({
  variant = 'horizontal',
  lightText = false,
  appName,
  className = '',
}: BrandMarkProps) {
  const displayName = (appName || getAppName()).trim();
  const logoSrc = CUSTOM_LOGO_URL || DEFAULT_LOGO_URL;

  if (logoSrc) {
    const heightClass = variant === 'compact' ? 'h-9 sm:h-10' : 'h-11 sm:h-12';
    return (
      <span
        className={`inline-flex shrink-0 items-center whitespace-nowrap ${
          lightText ? 'rounded-[10px] bg-white/95 px-2.5 py-1' : ''
        } ${className}`}
      >
        <img
          src={logoSrc}
          alt={displayName}
          referrerPolicy="no-referrer"
          className={`${heightClass} w-auto shrink-0 object-contain`}
        />
      </span>
    );
  }

  return (
    <span className={`inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap ${className}`}>
      <span
        className={`flex shrink-0 items-center justify-center rounded-[10px] ${
          variant === 'compact' ? 'h-9 w-9' : 'h-10 w-10'
        } ${lightText ? 'bg-white/15 text-white' : 'bg-[#3B2A22] text-[#FBF8F3]'}`}
      >
        <Building2 className={variant === 'compact' ? 'h-4 w-4' : 'h-5 w-5'} />
      </span>
      <span
        className={`font-display font-semibold tracking-tight ${
          variant === 'compact' ? 'text-[17px]' : 'text-[19px]'
        } ${lightText ? 'text-white' : 'text-[#3B2A22]'}`}
      >
        {displayName}
      </span>
    </span>
  );
}
