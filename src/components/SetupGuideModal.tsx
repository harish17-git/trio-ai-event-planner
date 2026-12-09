import React from 'react';
import { X } from 'lucide-react';

interface SetupGuideModalProps {
  open: boolean;
  aiAvailable: boolean;
  onClose: () => void;
}

/** Accessible modal displaying local setup commands, environment variables, and external services. */
export const SetupGuideModal: React.FC<SetupGuideModalProps> = React.memo(
  ({ open, aiAvailable, onClose }) => {
    if (!open) return null;

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-guide-title"
      >
        <div className="bg-white border border-[#E6E1D9] rounded-xl max-w-xl w-full max-h-[85vh] overflow-y-auto p-6 space-y-5">
          <div className="flex items-start justify-between gap-4 pb-3 border-b border-[#E6E1D9]">
            <div>
              <h2 id="setup-guide-title" className="text-lg font-bold text-[#1C1917]">
                Setup & Environment
              </h2>
              <p className="text-xs text-[#665E57] mt-0.5">
                Local commands, environment keys, and external services.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close setup guide"
              className="p-1.5 text-[#665E57] hover:text-[#1C1917] rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-4 text-xs text-[#1C1917] leading-relaxed">
            <div>
              <h3 className="font-semibold text-sm text-[#7A1F2B]">Run</h3>
              <pre className="mt-1.5 p-3 bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg font-mono text-[11px] overflow-x-auto">
{`npm install
npm run dev      # Express API + Vite on port 3000
npm run build    # Build dist/
npm start        # Run production server`}
              </pre>
            </div>

            <div>
              <h3 className="font-semibold text-sm text-[#7A1F2B]">Environment</h3>
              <ul className="mt-1.5 space-y-1.5 list-disc list-inside text-[#665E57]">
                <li>
                  <strong className="text-[#1C1917] font-mono">GEMINI_API_KEY</strong> (server-only): Live Gemini agents. Status:{' '}
                  <strong className="text-[#1C1917]">{aiAvailable ? 'Configured' : 'Not set — using Demo Mode'}</strong>.
                </li>
                <li>
                  <strong className="text-[#1C1917] font-mono">PORT</strong> (optional, default <span className="font-mono">3000</span>): HTTP server port.
                </li>
              </ul>
            </div>

            <div>
              <h3 className="font-semibold text-sm text-[#7A1F2B]">Services</h3>
              <ul className="mt-1.5 space-y-1.5 list-disc list-inside text-[#665E57]">
                <li>
                  <strong className="text-[#1C1917]">Demo Mode:</strong> Deterministic local planner when Live AI is unavailable or deselected.
                </li>
                <li>
                  <strong className="text-[#1C1917]">Outdoor Weather (Open-Meteo):</strong> Opt-in forecast lookup (up to 15 days); manual fallback if unavailable.
                </li>
              </ul>
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#7A1F2B] hover:bg-[#5F1620] rounded-lg"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }
);

SetupGuideModal.displayName = 'SetupGuideModal';
