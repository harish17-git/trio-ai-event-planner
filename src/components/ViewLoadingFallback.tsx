import React from 'react';
import { Loader2 } from 'lucide-react';

interface ViewLoadingFallbackProps {
  label?: string;
}

/** Accessible Suspense fallback rendered while a lazy-loaded workspace view loads. */
export const ViewLoadingFallback: React.FC<ViewLoadingFallbackProps> = React.memo(
  ({ label = 'Loading view...' }) => (
    <div
      role="status"
      aria-live="polite"
      className="bg-white border border-[#E6E1D9] rounded-xl p-10 flex items-center justify-center gap-2.5 text-sm text-[#665E57]"
    >
      <Loader2 className="w-4 h-4 text-[#7A1F2B] animate-spin shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
);

ViewLoadingFallback.displayName = 'ViewLoadingFallback';
