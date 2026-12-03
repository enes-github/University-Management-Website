import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

// ---- Toast notifications ----

const ToastContext = createContext(null);
let nextToastId = 1;

export function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);

  const dismiss = useCallback((id) => setToasts((list) => list.filter((t) => t.id !== id)), []);

  const show = useCallback(
    (type, text) => {
      const id = nextToastId++;
      setToasts((list) => [...list.slice(-3), { id, type, text }]);
      setTimeout(() => dismiss(id), type === 'error' ? 6000 : 3500);
    },
    [dismiss],
  );

  const toast = useRef({ success: (t) => show('success', t), error: (t) => show('error', t), info: (t) => show('info', t) });

  const confirm = useCallback(
    (options) => new Promise((resolve) => setDialog({ ...options, resolve })),
    [],
  );
  const close = (answer) => {
    dialog.resolve(answer);
    setDialog(null);
  };

  return (
    <ToastContext.Provider value={{ toast: toast.current, confirm }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <button key={t.id} className={`toast toast-${t.type}`} onClick={() => dismiss(t.id)}>
            <span className="toast-icon">{t.type === 'error' ? '!' : t.type === 'success' ? '✓' : 'i'}</span>
            {t.text}
          </button>
        ))}
      </div>
      {dialog && (
        <Modal title={dialog.title} onClose={() => close(false)} size="small">
          <p>{dialog.message}</p>
          <div className="modal-actions">
            <button className="button" onClick={() => close(false)}>
              Cancel
            </button>
            <button className={`button ${dialog.danger ? 'danger-solid' : 'primary'}`} onClick={() => close(true)} autoFocus>
              {dialog.confirmLabel ?? 'Confirm'}
            </button>
          </div>
        </Modal>
      )}
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext).toast;

/** Returns confirm({ title, message, confirmLabel, danger }) → Promise<boolean>. */
export const useConfirm = () => useContext(ToastContext).confirm;

// ---- Modal ----

// Open modals, oldest first: Escape closes only the top one, and the page scrolls again after the last.
const openModals = [];

export function Modal({ title, onClose, children, size = 'medium' }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && openModals.at(-1) === closeRef && closeRef.current();
    openModals.push(closeRef);
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      openModals.splice(openModals.indexOf(closeRef), 1);
      document.removeEventListener('keydown', onKey);
      if (!openModals.length) document.body.classList.remove('modal-open');
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal modal-${size}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
