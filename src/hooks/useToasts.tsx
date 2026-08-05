import { useToasts as useToastsContext } from '@app/context/ToastContext';

/**
 * Default-export shim over our inline toast implementation.
 *
 * Upstream uses `react-hot-toast` behind `import useToasts from '@app/hooks/useToasts'`.
 * We keep our own provider (see `@app/context/ToastContext`) to avoid the extra
 * dependency, but expose the same default-import shape so upstream call sites
 * merge cleanly. The returned object is a superset of upstream's — it also
 * carries `toasts`, which our ToastContainer renders.
 */
const useToasts = () => useToastsContext();

export default useToasts;
