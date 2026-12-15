import { TEMPLATES } from "../state/templates";
import { useEscape } from "./useEscape";
import { startFromTemplate } from "../state/fileCommands";

export function TemplateDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/10 pt-16" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()} role="dialog" aria-label="New from template">
        <div className="flex w-[420px] max-w-[calc(100vw-24px)] flex-col gap-2 p-4">
          <b>New from template</b>
          <p className="text-[12px] text-[#333]">Starts a new drawing. The one you have open is left alone if it still has unsaved changes and you cancel.</p>
          <ul className="flex flex-col gap-1">
            {TEMPLATES.map((t) => (
              <li key={t.id}>
                <button
                  className="w-full border border-black px-2 py-1.5 text-left hover:bg-black hover:text-white"
                  onClick={() => {
                    void startFromTemplate(t.id).then((ok) => ok && onClose());
                  }}
                >
                  <span className="block font-bold">{t.label}</span>
                  <span className="block text-[11px] opacity-80">{t.blurb}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
