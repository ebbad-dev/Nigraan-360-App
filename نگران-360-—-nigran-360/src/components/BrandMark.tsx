import React from 'react';

interface BrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
  inverted?: boolean;
}

/**
 * Official Nigran 360 brand mark:
 * - "نگران" in proper RTL Urdu shaping
 * - "360" numerical in crisp geometric display numerals
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ size = 'md', inverted = false }) => {
  const iconSize = size === 'sm' ? 28 : size === 'lg' ? 40 : 32;
  const urduClass =
    size === 'sm'
      ? 'text-[19px] leading-none'
      : size === 'lg'
        ? 'text-[30px] leading-none'
        : 'text-[23px] leading-none';
  const numClass =
    size === 'sm'
      ? 'text-[16px] leading-none'
      : size === 'lg'
        ? 'text-[24px] leading-none'
        : 'text-[19px] leading-none';

  return (
    <span className="inline-flex items-center gap-2.5 select-none whitespace-nowrap shrink-0">
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 40 40"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          width="40"
          height="40"
          rx="10"
          fill={inverted ? '#0D7377' : '#161B22'}
        />
        <circle
          cx="20"
          cy="20"
          r="11.5"
          stroke={inverted ? '#E6F3F3' : '#53C6C9'}
          strokeWidth="2.4"
          strokeDasharray="54 18"
          strokeLinecap="round"
        />
        <circle cx="20" cy="20" r="4" fill={inverted ? '#FFFFFF' : '#F6F5F2'} />
      </svg>
      <span
        className={`inline-flex items-baseline gap-1.5 font-bold tracking-tight ${
          inverted ? 'text-white' : 'text-[#161B22]'
        }`}
      >
        <span dir="rtl" lang="ur" className={`font-urdu font-bold ${urduClass}`}>
          نگران
        </span>
        <span
          dir="ltr"
          className={`font-display font-extrabold tabular-nums tracking-tight ${
            inverted ? 'text-[#6AD1D4]' : 'text-[#0D7377]'
          } ${numClass}`}
        >
          360
        </span>
      </span>
    </span>
  );
};
