import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useGraftStore } from "../store/useGraftStore";
import type { ToastTone } from "../store/slices/uiSlice";

const TONE_ICON: Record<ToastTone, typeof Info> = { info: Info, success: CircleCheck, error: CircleAlert };

/** Non-blocking notifications, bottom-right. Errors stay longer. */
export function Toasts() {
  const toasts = useGraftStore((s) => s.toasts);
  const dismissToast = useGraftStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;

  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = TONE_ICON[toast.tone];
        return (
          <div key={toast.id} className={`toast toast--${toast.tone}`}>
            <Icon size={16} className="toast__icon" />
            <div className="toast__content">
              <div className="toast__message">{toast.message}</div>
              {toast.detail && <pre className="toast__detail">{toast.detail}</pre>}
            </div>
            <button className="icon-button icon-button--xs" title="Dismiss" onClick={() => dismissToast(toast.id)}>
              <X size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
