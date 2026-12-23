import { SquareTerminal } from 'lucide-react';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

/**
 * Product emblem.
 * In SkyNet, renders a 120°-symmetric Cyberdyne triad framing a T-800 optical sensor core.
 * In Classic and Aesthetic, renders the standard terminal mark.
 */
export function BrandMark({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  const theme = useTheme();
  const box = size === 'md' ? 'h-8 w-8' : 'h-7 w-7';
  const icon = size === 'md' ? 'h-5 w-5' : 'h-[1.125rem] w-[1.125rem]';

  return (
    <span className={cn('brand-mark shrink-0', box)} aria-hidden>
      {theme === 'skynet' ? (
        <svg viewBox="0 0 24 24" className={icon} fill="none">
          {/* 120° rotationally symmetric Cyberdyne delta triad around (12, 13.2) */}
          <path d="M12 3.4L15.3 9.7L12 8.7L8.7 9.7L12 3.4Z" fill="currentColor" />
          <path d="M20.49 18.1L13.38 17.81L15.9 15.45L16.68 12.09L20.49 18.1Z" fill="currentColor" />
          <path d="M3.51 18.1L10.62 17.81L8.1 15.45L7.32 12.09L3.51 18.1Z" fill="currentColor" />
          {/* T-800 optical reticle ring & sensor core */}
          <circle cx="12" cy="13.2" r="2.25" stroke="currentColor" strokeWidth="1.2" opacity="0.78" />
          <circle cx="12" cy="13.2" r="1" fill="currentColor" />
        </svg>
      ) : (
        <SquareTerminal className={size === 'md' ? 'h-6 w-6' : 'h-5 w-5'} />
      )}
    </span>
  );
}
